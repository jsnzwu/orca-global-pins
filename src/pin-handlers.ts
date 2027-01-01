// Typed worker request handlers for pins.list, pins.add, pins.remove, and pins.changed broadcasts.
import type { OrcaWorkerApi } from 'orca/worker'
import {
  buildEmptyDiscovery,
  discoverWorkspaceTargets,
  listWorkspaces,
  mapConcurrent,
  MAX_CONCURRENT_LOOKUPS,
  supportsScopedAgentsList,
  type DiscoveryOptions,
  type LiveTerminal,
  type LiveVerifiedSession,
  type WorkspaceTargetsDiscovery
} from './discovery'
import {
  createInvalidParamsError,
  looksLikeFilePath,
  MAX_DISPLAY_LABEL_LENGTH,
  MAX_SNAPSHOT_NAME_LENGTH,
  pinTargetKey,
  samePinTarget,
  sanitizePinSnapshot,
  sanitizeSnapshotName,
  shortTargetId,
  validatePinsAddInput,
  validatePinsPruneInput,
  validatePinsRemoveInput,
  validatePinsReorderInput,
  type PinRecord,
  type PinTarget
} from './pins'
import type {
  AgentActivityState,
  PinAvailability,
  PinListItem,
  PinReasonCode,
  PinsAddResult,
  PinsDiscoveryStatus,
  PinsListResult,
  PinsRemoveResult,
  PinsReorderResult
} from './protocol'
import { parsePairedHostId, type PairedEnvironment } from './remote-bridge'
import type { PinsStore, PinsStoreRemoveResult } from './store'

export type PinHandlersOrcaApi = Pick<OrcaWorkerApi, 'api' | 'host' | 'panels'>

function containsFilePath(value: string): boolean {
  if (looksLikeFilePath(value)) {
    return true
  }
  for (const token of value.split(/\s+/)) {
    if (token.length > 0 && token !== '/' && looksLikeFilePath(token)) {
      return true
    }
  }
  return false
}

function sanitizeSafeLabel(
  value: unknown,
  maxLength: number = MAX_DISPLAY_LABEL_LENGTH
): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const cleaned = sanitizeSnapshotName(value, maxLength)
  if (cleaned.length === 0 || containsFilePath(cleaned)) {
    return undefined
  }
  return cleaned
}

function workspacePairKey(hostId: string | null, workspaceId: string): string {
  return JSON.stringify([hostId, workspaceId])
}

function reasonPriority(reason: PinReasonCode): number {
  switch (reason) {
    case 'cancelled':
      return 4
    case 'permission_denied':
    case 'timeout':
    case 'rate_limited':
    case 'host_unavailable':
    case 'action_failed':
    case 'ambiguous_target':
      return 3
    case 'sessions_unsupported':
      return 2
    case 'truncated_lookup':
      return 1
    default:
      return 0
  }
}

function pickHigherPriorityReason(
  current: PinReasonCode | undefined,
  candidate: PinReasonCode | undefined
): PinReasonCode | undefined {
  if (candidate === undefined || candidate === 'workspace_missing') {
    return current
  }
  if (current === undefined) {
    return candidate
  }
  return reasonPriority(candidate) > reasonPriority(current) ? candidate : current
}

function defaultTargetLabel(target: PinTarget): string {
  if (target.kind === 'session') {
    return sanitizeSafeLabel(target.agent, MAX_DISPLAY_LABEL_LENGTH) ?? 'Agent'
  }
  return 'Terminal'
}

function targetShortId(target: PinTarget): string {
  return target.kind === 'session'
    ? shortTargetId(target.sessionId)
    : shortTargetId(target.terminalId)
}

function resolveHostLabel(
  target: PinTarget,
  discovery: WorkspaceTargetsDiscovery
): string | undefined {
  if (discovery.workspace?.hostLabel !== undefined) {
    return discovery.workspace.hostLabel
  }
  if (target.hostId !== null) {
    return sanitizeSafeLabel(target.hostId, MAX_SNAPSHOT_NAME_LENGTH)
  }
  return undefined
}

type PinListDraft = {
  item: PinListItem
  fallbackLabel: boolean
  shortId: string
}

function resolvePinRecord(
  record: PinRecord,
  discovery: WorkspaceTargetsDiscovery
): PinListDraft {
  const { target, snapshot } = record
  const workspaceName = discovery.workspace?.workspaceName ?? snapshot.workspaceName
  const projectName = discovery.workspace?.projectName ?? snapshot.projectName
  const hostLabel = resolveHostLabel(target, discovery)

  let label = defaultTargetLabel(target)
  let fallbackLabel = true
  let availability: PinAvailability
  let reason: PinReasonCode | undefined
  let agent: string | undefined
  let agentState: AgentActivityState | undefined
  let titleLocked: true | undefined

  const showSession = (session: LiveVerifiedSession) => {
    label = session.label
    fallbackLabel = session.fallbackLabel
    agent = session.agent
    agentState = session.agentState
    titleLocked = session.titleLocked
  }
  /** Shows whatever runs in the terminal now: its latest session, else its own title. */
  const showTerminal = (terminal: LiveTerminal) => {
    const session = discovery.sessionsByTerminalId.get(terminal.id)
    if (session !== undefined) {
      showSession(session)
      return
    }
    label = terminal.title ?? 'Terminal'
    fallbackLabel = terminal.title === undefined
    titleLocked = terminal.titleLocked
  }

  if (discovery.status === 'missing') {
    availability = 'unavailable'
    reason = 'workspace_missing'
  } else if (discovery.status === 'truncated') {
    availability = 'unverified'
    reason = 'truncated_lookup'
  } else if (discovery.status === 'ambiguous') {
    availability = 'unverified'
    reason = 'ambiguous_target'
  } else if (discovery.status === 'error') {
    availability = 'unverified'
    reason = discovery.partialReason ?? 'action_failed'
  } else if (target.kind === 'terminal') {
    const liveTerminal = discovery.terminalsById.get(target.terminalId)
    if (liveTerminal !== undefined) {
      availability = 'available'
      showTerminal(liveTerminal)
    } else if (discovery.terminalsTruncated) {
      availability = 'unverified'
      reason = 'truncated_lookup'
    } else {
      availability = 'unavailable'
      reason = 'not_found'
    }
  } else {
    const key = pinTargetKey(target)
    if (discovery.agentsReason !== undefined) {
      availability = 'unverified'
      reason = discovery.agentsReason
    } else if (discovery.ambiguousSessionKeys.has(key)) {
      availability = 'unverified'
      reason = 'ambiguous_target'
    } else {
      const liveSession = discovery.sessionsByKey.get(key)
      // A paired session ID is its terminal handle, so the pin follows that tab across agents.
      const remoteTerminal =
        parsePairedHostId(target.hostId) !== null
          ? discovery.terminalsById.get(target.sessionId)
          : undefined
      if (liveSession !== undefined) {
        availability = 'available'
        showSession(liveSession)
      } else if (remoteTerminal !== undefined) {
        availability = 'available'
        showTerminal(remoteTerminal)
      } else if (discovery.unattachedSessionKeys.has(key)) {
        if (discovery.terminalsTruncated) {
          availability = 'unverified'
          reason = 'truncated_lookup'
        } else {
          availability = 'unavailable'
          reason = 'no_live_terminal'
        }
      } else {
        availability = 'unavailable'
        reason = 'not_found'
      }
    }
  }

  const item: PinListItem = {
    target,
    snapshot,
    label,
    workspaceName,
    ...(projectName !== undefined ? { projectName } : {}),
    ...(hostLabel !== undefined ? { hostLabel } : {}),
    availability,
    ...(reason !== undefined ? { reason } : {}),
    ...(agent !== undefined ? { agent } : {}),
    ...(agentState !== undefined ? { agentState } : {}),
    ...(titleLocked ? { titleLocked } : {})
  }

  return {
    item,
    fallbackLabel,
    shortId: targetShortId(target)
  }
}

/**
 * True only when the lookup proves the exact saved target is gone from a reachable workspace:
 * a resolved, untruncated, well-formed lookup that lacks the terminal, or lacks the session (or
 * lists it with no pane at all). Every uncertain case returns false so the pin is kept.
 */
function isConfirmedGone(record: PinRecord, discovery: WorkspaceTargetsDiscovery): boolean {
  const proof = discovery.absenceProof
  if (discovery.status !== 'resolved' || discovery.truncated || proof === undefined || !proof.terminals) {
    return false
  }
  const { target } = record
  if (target.kind === 'terminal') {
    return !proof.unconfirmedIds.has(target.terminalId) && !discovery.terminalsById.has(target.terminalId)
  }
  const key = pinTargetKey(target)
  return (
    proof.sessions &&
    !proof.unconfirmedIds.has(target.sessionId) &&
    !discovery.ambiguousSessionKeys.has(key) &&
    !discovery.sessionsByKey.has(key) &&
    // A paired-remote session ID is its terminal handle: a live handle running another agent is kept.
    !discovery.terminalsById.has(target.sessionId)
  )
}

export type PinsListOptions = DiscoveryOptions & {
  /**
   * Answers without looking up paired servers: their pins are returned `pending`, no pin is flagged
   * `confirmedGone`, and the reply carries `remotePending`.
   */
  localOnly?: boolean
}

/**
 * Reads saved pins in exact stored order and enriches each with live availability and display
 * context by querying each distinct `(hostId, workspaceId)` pair at most once.
 * Unreadable or newer-version storage surfaces `storageError` without overwriting storage.
 * Discovery failures never hide readable saved pins, and listing never writes storage: on a full,
 * uncancelled lookup, pins proven gone (see `isConfirmedGone`) are returned with `confirmedGone`.
 */
export async function handlePinsList(
  orca: PinHandlersOrcaApi,
  store: PinsStore,
  signal?: AbortSignal,
  options?: PinsListOptions
): Promise<PinsListResult> {
  const readResult = await store.read()
  if (!readResult.ok) {
    return {
      revision: 0,
      pins: [],
      storageError: readResult.reason
    }
  }

  const { revision, pins: storedPins } = readResult.envelope
  const focusSupported = orca.host.has('terminal.focus')
  let sessionsSupported = supportsScopedAgentsList(orca)

  if (storedPins.length === 0) {
    const discoveryStatus: PinsDiscoveryStatus = {
      truncated: false,
      sessionsSupported,
      focusSupported,
      ...(signal?.aborted ? { reason: 'cancelled' } : {})
    }
    return {
      revision,
      pins: [],
      discoveryStatus
    }
  }

  const distinctWorkspaces = new Map<string, { hostId: string | null; workspaceId: string }>()
  for (const record of storedPins) {
    const key = workspacePairKey(record.target.hostId, record.target.workspaceId)
    if (!distinctWorkspaces.has(key)) {
      distinctWorkspaces.set(key, {
        hostId: record.target.hostId,
        workspaceId: record.target.workspaceId
      })
    }
  }

  const localOnly = options?.localOnly === true
  // A local-scope reply drops the paired bridge but still reads local tab titles.
  let effectiveOptions: DiscoveryOptions | undefined = !localOnly
    ? options
    : options?.localTabTitles && { localTabTitles: options.localTabTitles }
  if (!localOnly && options?.remoteBridge !== undefined) {
    let pairedEnvs: readonly PairedEnvironment[]
    if (options.prefetchedPairedEnvs !== undefined) {
      pairedEnvs = options.prefetchedPairedEnvs
    } else {
      try {
        pairedEnvs = await options.remoteBridge.listPairedEnvironments(signal ? { signal } : undefined)
      } catch {
        pairedEnvs = []
      }
    }
    effectiveOptions = { ...options, prefetchedPairedEnvs: pairedEnvs }
  }

  const workspacesResult = await listWorkspaces(orca, signal, effectiveOptions)
  let truncated = workspacesResult.truncated
  let discoveryReason: PinReasonCode | undefined = pickHigherPriorityReason(
    undefined,
    workspacesResult.reason
  )

  // Local scope never looks up paired-server workspaces, so their pins stay pending.
  const isPending = (hostId: string | null) => localOnly && parsePairedHostId(hostId) !== null
  const lookups = Array.from(distinctWorkspaces).filter(([, pair]) => !isPending(pair.hostId))
  // Paired lookups start first: local ones can wait on the tab-title CLI while holding a slot.
  const startOrder = [...lookups].sort(
    ([, a], [, b]) =>
      Number(parsePairedHostId(a.hostId) === null) - Number(parsePairedHostId(b.hostId) === null)
  )
  const discoveries = new Map(
    await mapConcurrent(startOrder, MAX_CONCURRENT_LOOKUPS, async ([key, pair]) => {
      const discovery = await discoverWorkspaceTargets(
        orca,
        pair,
        signal,
        workspacesResult,
        effectiveOptions
      )
      return [key, discovery] as const
    })
  )
  lookups.forEach(([key]) => {
    const discovery = discoveries.get(key)!
    truncated = truncated || discovery.truncated
    sessionsSupported = sessionsSupported && discovery.sessionsSupported
    discoveryReason = pickHigherPriorityReason(discoveryReason, discovery.agentsReason)
    discoveryReason = pickHigherPriorityReason(discoveryReason, discovery.partialReason)
  })

  if (truncated) {
    discoveryReason = pickHigherPriorityReason(discoveryReason, 'truncated_lookup')
  }

  const flagGone = !localOnly && !signal?.aborted
  const drafts: PinListDraft[] = storedPins.map((record) => {
    if (isPending(record.target.hostId)) {
      const draft = resolvePinRecord(record, buildEmptyDiscovery({ status: 'error', sessionsSupported }))
      const { reason: _reason, ...item } = draft.item
      return { ...draft, item: { ...item, availability: 'unverified', pending: true } }
    }
    const key = workspacePairKey(record.target.hostId, record.target.workspaceId)
    const discovery = discoveries.get(key)!
    const draft = resolvePinRecord(record, discovery)
    return flagGone && isConfirmedGone(record, discovery)
      ? { ...draft, item: { ...draft.item, confirmedGone: true } }
      : draft
  })

  const labelCounts = new Map<string, number>()
  for (const draft of drafts) {
    const normalized = draft.item.label.toLowerCase()
    labelCounts.set(normalized, (labelCounts.get(normalized) ?? 0) + 1)
  }

  const pins: PinListItem[] = drafts.map(({ item, fallbackLabel, shortId }) => {
    const collides = (labelCounts.get(item.label.toLowerCase()) ?? 0) > 1
    if ((collides || fallbackLabel) && shortId.length > 0) {
      return { ...item, disambiguator: shortId }
    }
    return item
  })

  const discoveryStatus: PinsDiscoveryStatus = {
    truncated,
    sessionsSupported,
    focusSupported,
    ...(discoveryReason !== undefined ? { reason: discoveryReason } : {})
  }

  return {
    revision,
    pins,
    discoveryStatus,
    ...(localOnly ? { remotePending: true as const } : {})
  }
}

/**
 * Validates input, checks stored membership, revalidates new targets against live discovery,
 * derives a bounded path-free snapshot in the worker, commits via `PinsStore`, and broadcasts
 * `pins.changed` only after a committed addition.
 */
export async function handlePinsAdd(
  orca: PinHandlersOrcaApi,
  store: PinsStore,
  input: unknown,
  signal?: AbortSignal,
  options?: DiscoveryOptions
): Promise<PinsAddResult> {
  const validated = validatePinsAddInput(input)
  if (!validated.ok) {
    throw createInvalidParamsError(validated.message)
  }

  const { target } = validated.value
  const current = await store.read()
  if (!current.ok) {
    return {
      revision: 0,
      added: false,
      reason: current.reason
    }
  }

  if (current.envelope.pins.some((pin) => samePinTarget(pin.target, target))) {
    return {
      revision: current.envelope.revision,
      added: false
    }
  }

  if (signal?.aborted) {
    return {
      revision: current.envelope.revision,
      added: false,
      reason: 'cancelled'
    }
  }

  const discovery = await discoverWorkspaceTargets(
    orca,
    { hostId: target.hostId, workspaceId: target.workspaceId },
    signal,
    undefined,
    options
  )

  if (signal?.aborted) {
    return {
      revision: current.envelope.revision,
      added: false,
      reason: 'cancelled'
    }
  }

  if (discovery.status !== 'resolved' || discovery.workspace === null) {
    return {
      revision: current.envelope.revision,
      added: false,
      reason: discovery.partialReason ?? 'action_failed'
    }
  }

  if (target.kind === 'session') {
    if (discovery.agentsReason !== undefined) {
      return {
        revision: current.envelope.revision,
        added: false,
        reason: discovery.agentsReason
      }
    }
    const key = pinTargetKey(target)
    if (discovery.ambiguousSessionKeys.has(key)) {
      return {
        revision: current.envelope.revision,
        added: false,
        reason: 'ambiguous_target'
      }
    }
    if (!discovery.sessionsByKey.has(key)) {
      if (discovery.unattachedSessionKeys.has(key)) {
        return {
          revision: current.envelope.revision,
          added: false,
          reason: discovery.terminalsTruncated ? 'truncated_lookup' : 'no_live_terminal'
        }
      }
      return {
        revision: current.envelope.revision,
        added: false,
        reason: 'not_found'
      }
    }
  } else if (!discovery.terminalsById.has(target.terminalId)) {
    return {
      revision: current.envelope.revision,
      added: false,
      reason: discovery.terminalsTruncated ? 'truncated_lookup' : 'not_found'
    }
  }

  const snapshot = sanitizePinSnapshot(
    {
      workspaceName: discovery.workspace.workspaceName,
      projectName: discovery.workspace.projectName
    },
    discovery.snapshot?.workspaceName
  )

  if (signal?.aborted) {
    return {
      revision: current.envelope.revision,
      added: false,
      reason: 'cancelled'
    }
  }

  const addResult = await store.add(target, snapshot)
  if (!addResult.ok) {
    return {
      revision: addResult.revision,
      added: false,
      reason: addResult.reason
    }
  }

  if (addResult.added) {
    orca.panels.post('pins.changed', { revision: addResult.revision })
    return {
      revision: addResult.revision,
      added: true
    }
  }

  return {
    revision: addResult.revision,
    added: false
  }
}

/** Maps a store removal to the reply and broadcasts `pins.changed` only after a committed removal. */
function settleRemoval(
  orca: Pick<OrcaWorkerApi, 'panels'>,
  result: PinsStoreRemoveResult
): PinsRemoveResult {
  if (!result.ok) {
    return { revision: result.revision, removed: false, reason: result.reason }
  }
  if (result.removed) {
    orca.panels.post('pins.changed', { revision: result.revision })
  }
  return { revision: result.revision, removed: result.removed }
}

/** Validates input and removes one pin by exact identity without requiring liveness. */
export async function handlePinsRemove(
  orca: Pick<OrcaWorkerApi, 'panels'>,
  store: PinsStore,
  input: unknown
): Promise<PinsRemoveResult> {
  const validated = validatePinsRemoveInput(input)
  if (!validated.ok) {
    throw createInvalidParamsError(validated.message)
  }
  return settleRemoval(orca, await store.remove(validated.value.target))
}

/**
 * Validates input and removes the user-confirmed targets in one commit, only while the stored
 * revision still equals the one the confirming lookup read; any change since then wins.
 */
export async function handlePinsPrune(
  orca: Pick<OrcaWorkerApi, 'panels'>,
  store: PinsStore,
  input: unknown,
  signal?: AbortSignal
): Promise<PinsRemoveResult> {
  const validated = validatePinsPruneInput(input)
  if (!validated.ok) {
    throw createInvalidParamsError(validated.message)
  }
  const { targets, revision } = validated.value
  return settleRemoval(orca, await store.prune(targets, revision, signal))
}

/**
 * Validates input and moves one saved pin to `toIndex` in one commit while the stored
 * revision still equals `revision`, broadcasting `pins.changed` only when order changed.
 */
export async function handlePinsReorder(
  orca: Pick<OrcaWorkerApi, 'panels'>,
  store: PinsStore,
  input: unknown,
  signal?: AbortSignal
): Promise<PinsReorderResult> {
  const validated = validatePinsReorderInput(input)
  if (!validated.ok) {
    throw createInvalidParamsError(validated.message)
  }
  const { target, toIndex, revision } = validated.value
  const result = await store.reorder(target, toIndex, revision, signal)
  if (!result.ok) {
    return { revision: result.revision, reordered: false, reason: result.reason }
  }
  if (result.reordered) {
    orca.panels.post('pins.changed', { revision: result.revision })
  }
  return { revision: result.revision, reordered: result.reordered }
}
