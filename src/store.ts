// Worker-owned serialized storage:own persistence for Global Pins.

import type { JsonValue, StorageApi } from 'orca/host'
import {
  createEmptyPinsEnvelope,
  estimateJsonByteSize,
  MAX_ENVELOPE_BYTES,
  parseStoredPins,
  PIN_STORAGE_KEY,
  samePinTarget,
  validatePinRecord,
  validatePinsEnvelope,
  validatePinTarget,
  type PinRecord,
  type PinsEnvelopeV1,
  type PinSnapshot,
  type PinTarget
} from './pins'
import type { PinReasonCode } from './protocol'

/** Minimal storage surface required by PinsStore (satisfied by `orca.storage`). */
export type PinsStorage = Pick<StorageApi, 'get' | 'set'>

export type PinsStoreReadResult =
  | { ok: true; envelope: PinsEnvelopeV1 }
  | { ok: false; reason: PinReasonCode }

export type PinsStoreAddResult =
  | {
      ok: true
      envelope: PinsEnvelopeV1
      revision: number
      changed: boolean
      added: boolean
    }
  | {
      ok: false
      reason: PinReasonCode
      revision: number
      changed: false
      added: false
    }

export type PinsStoreRemoveResult =
  | {
      ok: true
      envelope: PinsEnvelopeV1
      revision: number
      changed: boolean
      removed: boolean
    }
  | {
      ok: false
      reason: PinReasonCode
      revision: number
      changed: false
      removed: false
    }

export type PinsStoreReorderResult =
  | {
      ok: true
      envelope: PinsEnvelopeV1
      revision: number
      changed: boolean
      reordered: boolean
    }
  | {
      ok: false
      reason: PinReasonCode
      revision: number
      changed: false
      reordered: false
    }

/**
 * Maps Orca host/storage errors to stable Global Pins reason codes without leaking raw error text.
 */
export function mapStorageErrorToReasonCode(error: unknown): PinReasonCode {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code
    if (typeof code === 'string') {
      switch (code) {
        case 'capability_denied':
        case 'consent_required':
        case 'not_permitted':
        case 'permission_denied':
          return 'permission_denied'
        case 'timeout':
          return 'timeout'
        case 'rate_limited':
          return 'rate_limited'
        case 'cancelled':
          return 'cancelled'
        case 'unavailable':
        case 'host_unavailable':
          return 'host_unavailable'
        case 'too_large':
        case 'size_limit_exceeded':
          return 'size_limit_exceeded'
        case 'invalid_params':
          return 'invalid_params'
        case 'corrupt_storage':
          return 'corrupt_storage'
        case 'unsupported_version':
          return 'unsupported_version'
        default:
          return 'action_failed'
      }
    }
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return 'cancelled'
  }
  return 'action_failed'
}

function pinRecordToJson(record: PinRecord): JsonValue {
  const snapshot: { [key: string]: JsonValue } = {
    workspaceName: record.snapshot.workspaceName
  }
  if (record.snapshot.projectName !== undefined) {
    snapshot.projectName = record.snapshot.projectName
  }

  const target: { [key: string]: JsonValue } =
    record.target.kind === 'session'
      ? {
          kind: record.target.kind,
          hostId: record.target.hostId,
          workspaceId: record.target.workspaceId,
          agent: record.target.agent,
          sessionId: record.target.sessionId
        }
      : {
          kind: record.target.kind,
          hostId: record.target.hostId,
          workspaceId: record.target.workspaceId,
          terminalId: record.target.terminalId
        }

  return { target, snapshot }
}

function envelopeToJson(envelope: PinsEnvelopeV1): JsonValue {
  return {
    version: envelope.version,
    revision: envelope.revision,
    pins: envelope.pins.map(pinRecordToJson)
  }
}

/**
 * Serializes durable Global Pins reads and membership mutations over Orca's private `pins` key.
 */
export class PinsStore {
  private readonly storage: PinsStorage
  private queue: Promise<void> = Promise.resolve()
  private lastKnownRevision = 0

  constructor(storage: PinsStorage) {
    this.storage = storage
  }

  /**
   * Reads and validates the stored `pins` envelope.
   * Missing keys (`null`) yield an empty v1 envelope at revision 0; unreadable or newer-version
   * values return an explicit reason code and are never overwritten.
   */
  async read(): Promise<PinsStoreReadResult> {
    let raw: JsonValue | null
    try {
      raw = await this.storage.get(PIN_STORAGE_KEY)
    } catch (error) {
      return { ok: false, reason: mapStorageErrorToReasonCode(error) }
    }

    if (raw === null) {
      const empty = createEmptyPinsEnvelope()
      this.lastKnownRevision = empty.revision
      return { ok: true, envelope: empty }
    }

    const parsed = parseStoredPins(raw)
    if (!parsed.ok) {
      return { ok: false, reason: parsed.code }
    }

    this.lastKnownRevision = parsed.value.revision
    return { ok: true, envelope: parsed.value }
  }

  /**
   * Appends one target to the end of the pin list and increments revision by 1 when absent.
   * Duplicate targets resolve as a write-free no-op; unreadable storage blocks mutation.
   */
  add(target: PinTarget, snapshot: PinSnapshot): Promise<PinsStoreAddResult> {
    const validated = validatePinRecord({ target, snapshot })
    if (!validated.ok) {
      return Promise.resolve({
        ok: false,
        reason: 'invalid_params',
        revision: this.lastKnownRevision,
        changed: false,
        added: false
      })
    }

    const record = validated.value
    return this.enqueue(async () => {
      const current = await this.read()
      if (!current.ok) {
        return {
          ok: false,
          reason: current.reason,
          revision: this.lastKnownRevision,
          changed: false,
          added: false
        }
      }

      const alreadyPresent = current.envelope.pins.some((pin) =>
        samePinTarget(pin.target, record.target)
      )
      if (alreadyPresent) {
        return {
          ok: true,
          envelope: current.envelope,
          revision: current.envelope.revision,
          changed: false,
          added: false
        }
      }

      const committed = await this.commit(current.envelope, [...current.envelope.pins, record])
      return committed.ok
        ? { ...committed, changed: true, added: true }
        : { ...committed, changed: false, added: false }
    })
  }

  /**
   * Removes one matching target by identity and increments revision by 1 when present.
   * Absent targets resolve as a write-free no-op; unreadable storage blocks mutation.
   */
  remove(target: PinTarget): Promise<PinsStoreRemoveResult> {
    const validated = validatePinTarget(target)
    if (!validated.ok) {
      return Promise.resolve({
        ok: false,
        reason: 'invalid_params',
        revision: this.lastKnownRevision,
        changed: false,
        removed: false
      })
    }

    const validatedTarget = validated.value
    return this.enqueue(async () => {
      const current = await this.read()
      if (!current.ok) {
        return {
          ok: false,
          reason: current.reason,
          revision: this.lastKnownRevision,
          changed: false,
          removed: false
        }
      }

      const index = current.envelope.pins.findIndex((pin) =>
        samePinTarget(pin.target, validatedTarget)
      )
      if (index === -1) {
        return {
          ok: true,
          envelope: current.envelope,
          revision: current.envelope.revision,
          changed: false,
          removed: false
        }
      }

      const committed = await this.commit(
        current.envelope,
        current.envelope.pins.filter((_, i) => i !== index)
      )
      return committed.ok
        ? { ...committed, changed: true, removed: true }
        : { ...committed, changed: false, removed: false }
    })
  }

  /**
   * Removes every listed target in one commit (revision + 1), preserving the order of the rest.
   * Writes nothing unless the stored revision still equals `expectedRevision`, so a concurrent
   * add, re-pin or removal since the caller's read always wins and nothing is removed.
   * Cancellation is checked before and after the storage read, so a cancelled prune never writes.
   */
  prune(
    targets: readonly PinTarget[],
    expectedRevision: number,
    signal?: AbortSignal
  ): Promise<PinsStoreRemoveResult> {
    return this.enqueue(async () => {
      const cancelled = (): PinsStoreRemoveResult => ({
        ok: false,
        reason: 'cancelled',
        revision: this.lastKnownRevision,
        changed: false,
        removed: false
      })
      if (signal?.aborted) {
        return cancelled()
      }
      const current = await this.read()
      if (signal?.aborted) {
        return cancelled()
      }
      if (!current.ok) {
        return {
          ok: false,
          reason: current.reason,
          revision: this.lastKnownRevision,
          changed: false,
          removed: false
        }
      }

      const remaining = current.envelope.pins.filter(
        (pin) => !targets.some((target) => samePinTarget(pin.target, target))
      )
      if (
        current.envelope.revision !== expectedRevision ||
        remaining.length === current.envelope.pins.length
      ) {
        return {
          ok: true,
          envelope: current.envelope,
          revision: current.envelope.revision,
          changed: false,
          removed: false
        }
      }

      const committed = await this.commit(current.envelope, remaining)
      return committed.ok
        ? { ...committed, changed: true, removed: true }
        : { ...committed, changed: false, removed: false }
    })
  }

  /**
   * Moves one matching saved target to `toIndex` (clamped to the current list bounds) in one
   * serialized commit (revision + 1), preserving all other pins and snapshots.
   * Writes nothing unless the stored revision still equals `expectedRevision` and the order
   * actually changes; absent targets return `not_saved` without writing.
   */
  reorder(
    target: PinTarget,
    toIndex: number,
    expectedRevision: number,
    signal?: AbortSignal
  ): Promise<PinsStoreReorderResult> {
    const validated = validatePinTarget(target)
    if (
      !validated.ok ||
      typeof toIndex !== 'number' ||
      !Number.isSafeInteger(toIndex) ||
      toIndex < 0 ||
      typeof expectedRevision !== 'number' ||
      !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 0
    ) {
      return Promise.resolve({
        ok: false,
        reason: 'invalid_params',
        revision: this.lastKnownRevision,
        changed: false,
        reordered: false
      })
    }

    const validatedTarget = validated.value
    return this.enqueue(async () => {
      const cancelled = (): PinsStoreReorderResult => ({
        ok: false,
        reason: 'cancelled',
        revision: this.lastKnownRevision,
        changed: false,
        reordered: false
      })
      if (signal?.aborted) {
        return cancelled()
      }
      const current = await this.read()
      if (signal?.aborted) {
        return cancelled()
      }
      if (!current.ok) {
        return {
          ok: false,
          reason: current.reason,
          revision: this.lastKnownRevision,
          changed: false,
          reordered: false
        }
      }

      if (current.envelope.revision !== expectedRevision) {
        return {
          ok: true,
          envelope: current.envelope,
          revision: current.envelope.revision,
          changed: false,
          reordered: false
        }
      }

      const fromIndex = current.envelope.pins.findIndex((pin) =>
        samePinTarget(pin.target, validatedTarget)
      )
      if (fromIndex === -1) {
        return {
          ok: false,
          reason: 'not_saved',
          revision: current.envelope.revision,
          changed: false,
          reordered: false
        }
      }

      const clampedIndex = Math.min(toIndex, current.envelope.pins.length - 1)
      if (clampedIndex === fromIndex) {
        return {
          ok: true,
          envelope: current.envelope,
          revision: current.envelope.revision,
          changed: false,
          reordered: false
        }
      }

      const nextPins = current.envelope.pins.slice()
      const [moved] = nextPins.splice(fromIndex, 1)
      nextPins.splice(clampedIndex, 0, moved!)

      const committed = await this.commit(current.envelope, nextPins)
      return committed.ok
        ? { ...committed, changed: true, reordered: true }
        : { ...committed, changed: false, reordered: false }
    })
  }

  /**
   * Validates the next envelope (revision + 1 must stay a safe integer), enforces the size limit and
   * awaits `storage.set`; on any failure nothing is written and the revision does not advance.
   */
  private async commit(
    current: PinsEnvelopeV1,
    pins: PinRecord[]
  ): Promise<
    | { ok: true; envelope: PinsEnvelopeV1; revision: number }
    | { ok: false; reason: PinReasonCode; revision: number }
  > {
    const checked = validatePinsEnvelope({
      version: current.version,
      revision: current.revision + 1,
      pins
    })
    if (!checked.ok) {
      return { ok: false, reason: 'action_failed', revision: current.revision }
    }

    const payload = envelopeToJson(checked.value)
    if (estimateJsonByteSize(payload) > MAX_ENVELOPE_BYTES) {
      return { ok: false, reason: 'size_limit_exceeded', revision: current.revision }
    }

    try {
      await this.storage.set(PIN_STORAGE_KEY, payload)
    } catch (error) {
      return { ok: false, reason: mapStorageErrorToReasonCode(error), revision: current.revision }
    }

    this.lastKnownRevision = checked.value.revision
    return { ok: true, envelope: checked.value, revision: checked.value.revision }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.queue.then(operation, operation)
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }
}

export function createPinsStore(storage: PinsStorage): PinsStore {
  return new PinsStore(storage)
}
