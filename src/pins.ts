// Pin identity, version-1 storage envelope schema, snapshot sanitization, and runtime validators.

export const PIN_STORAGE_KEY = 'pins'
export const PINS_SCHEMA_VERSION = 1 as const
export const MAX_ID_LENGTH = 512
export const MAX_SNAPSHOT_NAME_LENGTH = 120
export const MAX_DISPLAY_LABEL_LENGTH = 160
/** Serialized envelope budget, kept well under Orca's 1 MiB bridge reply limit. */
export const MAX_ENVELOPE_BYTES = 256 * 1024

export type PinTargetKind = 'session' | 'terminal'

export type SessionTarget = {
  kind: 'session'
  hostId: string | null
  workspaceId: string
  agent: string
  sessionId: string
}

export type TerminalTarget = {
  kind: 'terminal'
  hostId: string | null
  workspaceId: string
  terminalId: string
}

export type PinTarget = SessionTarget | TerminalTarget

export type PinSnapshot = {
  workspaceName: string
  projectName?: string
}

export type PinRecord = {
  target: PinTarget
  snapshot: PinSnapshot
}

export type PinsEnvelopeV1 = {
  version: 1
  revision: number
  pins: PinRecord[]
}

export type PinsCandidatesInput = {
  hostId: string | null
  workspaceId: string
}

export type PinsTargetInput = {
  target: PinTarget
}

export type PinsAddInput = PinsTargetInput
export type PinsRemoveInput = PinsTargetInput
export type PinsFocusInput = PinsTargetInput

/** Saved targets the user confirmed for deletion, with the revision their lookup read. */
export type PinsPruneInput = {
  targets: PinTarget[]
  revision: number
}

/** Reorder request: move one saved target to `toIndex` while stored revision equals `revision`. */
export type PinsReorderInput = {
  target: PinTarget
  toIndex: number
  revision: number
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: 'invalid_params'; message: string }

export type EnvelopeErrorCode = 'corrupt_storage' | 'unsupported_version'

export type EnvelopeValidationResult =
  | { ok: true; value: PinsEnvelopeV1 }
  | { ok: false; code: EnvelopeErrorCode; message: string }

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const CONTROL_CHAR_GLOBAL_RE = /[\u0000-\u001f\u007f]+/g
const WHITESPACE_CONTROL_RE = /[\r\n\t]+/g
const MULTI_SPACE_RE = /\s+/g

const SESSION_TARGET_KEYS = new Set(['kind', 'hostId', 'workspaceId', 'agent', 'sessionId'])
const TERMINAL_TARGET_KEYS = new Set(['kind', 'hostId', 'workspaceId', 'terminalId'])
const SNAPSHOT_KEYS = new Set(['workspaceName', 'projectName'])
const RECORD_KEYS = new Set(['target', 'snapshot'])
const ENVELOPE_V1_KEYS = new Set(['version', 'revision', 'pins'])
const CANDIDATES_INPUT_KEYS = new Set(['hostId', 'workspaceId'])
const TARGET_INPUT_KEYS = new Set(['target'])
const PRUNE_INPUT_KEYS = new Set(['targets', 'revision'])
const REORDER_INPUT_KEYS = new Set(['target', 'toIndex', 'revision'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasOnlyAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      return false
    }
  }
  return true
}

function isValidOpaqueId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_ID_LENGTH &&
    value.trim().length > 0 &&
    !CONTROL_CHAR_RE.test(value)
  )
}

function isValidHostId(value: unknown): value is string | null {
  return value === null || isValidOpaqueId(value)
}

function invalidParams<T>(message: string): ValidationResult<T> {
  return { ok: false, code: 'invalid_params', message }
}

/**
 * Detects absolute, home-relative, UNC, drive-letter, file-URI, or traversal file paths
 * so display snapshots never persist filesystem paths while still allowing branch names
 * like `feat/global-pins`.
 */
export function looksLikeFilePath(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    return false
  }
  if (/^\/(?:$|[^\s])/.test(trimmed)) return true
  if (/^~(?:[\\/]|$)/.test(trimmed)) return true
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) return true
  if (/^\\\\[^\\]/.test(trimmed)) return true
  if (/^file:\/\//i.test(trimmed)) return true
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(trimmed)) return true
  return false
}

function isValidSnapshotString(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    Array.from(value).length <= MAX_SNAPSHOT_NAME_LENGTH &&
    !CONTROL_CHAR_RE.test(value) &&
    !looksLikeFilePath(value)
  )
}

/**
 * Strips control characters, collapses whitespace, and bounds length by Unicode code points
 * so surrogate pairs are never split.
 */
export function sanitizeSnapshotName(
  value: string,
  maxLength: number = MAX_SNAPSHOT_NAME_LENGTH
): string {
  if (maxLength <= 0) {
    return ''
  }
  const normalized = value
    .replace(WHITESPACE_CONTROL_RE, ' ')
    .replace(CONTROL_CHAR_GLOBAL_RE, '')
    .replace(MULTI_SPACE_RE, ' ')
    .trim()
  if (normalized.length === 0) {
    return ''
  }
  const codePoints = Array.from(normalized)
  if (codePoints.length <= maxLength) {
    return normalized
  }
  return codePoints.slice(0, maxLength).join('').trim()
}

/**
 * Returns a short, bounded distinguishing suffix for an opaque identifier without
 * exposing a full session or workspace ID.
 */
export function shortTargetId(value: string, length: number = 8): string {
  const cleaned = sanitizeSnapshotName(value, MAX_ID_LENGTH).replace(/\s+/g, '')
  if (cleaned.length === 0 || length <= 0) {
    return ''
  }
  const codePoints = Array.from(cleaned)
  if (codePoints.length <= length) {
    return cleaned
  }
  return codePoints.slice(-length).join('')
}

/**
 * Builds a bounded, path-free PinSnapshot from host-supplied display context.
 * Falls back to a safe non-path workspace name when the input is blank or path-like.
 */
export function sanitizePinSnapshot(
  raw: { workspaceName?: string | null; projectName?: string | null },
  fallbackWorkspaceName?: string
): PinSnapshot {
  const candidateWorkspace =
    typeof raw.workspaceName === 'string' ? sanitizeSnapshotName(raw.workspaceName) : ''
  const candidateFallback =
    typeof fallbackWorkspaceName === 'string' ? sanitizeSnapshotName(fallbackWorkspaceName) : ''

  let workspaceName = 'workspace'
  if (candidateWorkspace.length > 0 && !looksLikeFilePath(candidateWorkspace)) {
    workspaceName = candidateWorkspace
  } else if (candidateFallback.length > 0 && !looksLikeFilePath(candidateFallback)) {
    workspaceName = candidateFallback
  }

  const candidateProject =
    typeof raw.projectName === 'string' ? sanitizeSnapshotName(raw.projectName) : ''
  if (candidateProject.length > 0 && !looksLikeFilePath(candidateProject)) {
    return { workspaceName, projectName: candidateProject }
  }
  return { workspaceName }
}

/**
 * Structural exact equality for pin targets. Preserves `hostId: null` as distinct from
 * any named host string and never compares display titles, paths, or joined strings.
 */
export function samePinTarget(a: PinTarget, b: PinTarget): boolean {
  if (a.kind !== b.kind) {
    return false
  }
  if (a.hostId !== b.hostId || a.workspaceId !== b.workspaceId) {
    return false
  }
  if (a.kind === 'session' && b.kind === 'session') {
    return a.agent === b.agent && a.sessionId === b.sessionId
  }
  if (a.kind === 'terminal' && b.kind === 'terminal') {
    return a.terminalId === b.terminalId
  }
  return false
}

/**
 * Collision-free, injective key for Sets and Maps over PinTarget.
 * JSON-encoding the exact typed tuple keeps `hostId: null` distinct from `"null"` / `""`
 * and escapes arbitrary delimiters inside opaque IDs.
 */
export function pinTargetKey(target: PinTarget): string {
  if (target.kind === 'session') {
    return JSON.stringify([
      target.kind,
      target.hostId,
      target.workspaceId,
      target.agent,
      target.sessionId
    ])
  }
  return JSON.stringify([target.kind, target.hostId, target.workspaceId, target.terminalId])
}

export function createEmptyPinsEnvelope(): PinsEnvelopeV1 {
  return { version: PINS_SCHEMA_VERSION, revision: 0, pins: [] }
}

export function estimateJsonByteSize(value: unknown): number {
  const serialized = JSON.stringify(value)
  if (serialized === undefined) {
    return 0
  }
  return new TextEncoder().encode(serialized).byteLength
}

export function createInvalidParamsError(
  message: string
): Error & { code: 'invalid_params'; retryable: false } {
  const error = new Error(message) as Error & { code: 'invalid_params'; retryable: false }
  error.code = 'invalid_params'
  error.retryable = false
  return error
}

export function validatePinTarget(input: unknown): ValidationResult<PinTarget> {
  if (!isPlainObject(input)) {
    return invalidParams('Pin target must be a plain object.')
  }
  const kind = input.kind
  if (kind === 'session') {
    if (!hasOnlyAllowedKeys(input, SESSION_TARGET_KEYS)) {
      return invalidParams('Session target contains unsupported fields.')
    }
    if (!isValidHostId(input.hostId)) {
      return invalidParams('Session target hostId must be null or a nonblank string.')
    }
    if (!isValidOpaqueId(input.workspaceId)) {
      return invalidParams('Session target workspaceId must be a nonblank string.')
    }
    if (!isValidOpaqueId(input.agent)) {
      return invalidParams('Session target agent must be a nonblank string.')
    }
    if (!isValidOpaqueId(input.sessionId)) {
      return invalidParams('Session target sessionId must be a nonblank string.')
    }
    return {
      ok: true,
      value: {
        kind: 'session',
        hostId: input.hostId,
        workspaceId: input.workspaceId,
        agent: input.agent,
        sessionId: input.sessionId
      }
    }
  }

  if (kind === 'terminal') {
    if (!hasOnlyAllowedKeys(input, TERMINAL_TARGET_KEYS)) {
      return invalidParams('Terminal target contains unsupported fields.')
    }
    if (!isValidHostId(input.hostId)) {
      return invalidParams('Terminal target hostId must be null or a nonblank string.')
    }
    if (!isValidOpaqueId(input.workspaceId)) {
      return invalidParams('Terminal target workspaceId must be a nonblank string.')
    }
    if (!isValidOpaqueId(input.terminalId)) {
      return invalidParams('Terminal target terminalId must be a nonblank string.')
    }
    return {
      ok: true,
      value: {
        kind: 'terminal',
        hostId: input.hostId,
        workspaceId: input.workspaceId,
        terminalId: input.terminalId
      }
    }
  }

  return invalidParams('Pin target kind must be "session" or "terminal".')
}

export function validatePinSnapshot(input: unknown): ValidationResult<PinSnapshot> {
  if (!isPlainObject(input)) {
    return invalidParams('Pin snapshot must be a plain object.')
  }
  if (!hasOnlyAllowedKeys(input, SNAPSHOT_KEYS)) {
    return invalidParams('Pin snapshot contains unsupported fields.')
  }
  if (!isValidSnapshotString(input.workspaceName)) {
    return invalidParams(
      'Pin snapshot workspaceName must be a bounded, nonblank, non-path string.'
    )
  }
  if (Object.hasOwn(input, 'projectName') && input.projectName !== undefined) {
    if (!isValidSnapshotString(input.projectName)) {
      return invalidParams(
        'Pin snapshot projectName must be a bounded, nonblank, non-path string.'
      )
    }
    return {
      ok: true,
      value: {
        workspaceName: input.workspaceName,
        projectName: input.projectName
      }
    }
  }
  return {
    ok: true,
    value: {
      workspaceName: input.workspaceName
    }
  }
}

export function validatePinRecord(input: unknown): ValidationResult<PinRecord> {
  if (!isPlainObject(input)) {
    return invalidParams('Pin record must be a plain object.')
  }
  if (!hasOnlyAllowedKeys(input, RECORD_KEYS)) {
    return invalidParams('Pin record contains unsupported fields.')
  }
  const target = validatePinTarget(input.target)
  if (!target.ok) {
    return target
  }
  const snapshot = validatePinSnapshot(input.snapshot)
  if (!snapshot.ok) {
    return snapshot
  }
  return {
    ok: true,
    value: {
      target: target.value,
      snapshot: snapshot.value
    }
  }
}

/**
 * Strictly validates a version-1 pins envelope.
 * Checks `version` before v1 field allowlists so newer schema versions (`version > 1`)
 * are classified as `unsupported_version` rather than `corrupt_storage`.
 */
export function validatePinsEnvelope(input: unknown): EnvelopeValidationResult {
  if (!isPlainObject(input)) {
    return { ok: false, code: 'corrupt_storage', message: 'Stored pins envelope must be an object.' }
  }
  const version = input.version
  if (
    typeof version === 'number' &&
    Number.isSafeInteger(version) &&
    version > PINS_SCHEMA_VERSION
  ) {
    return {
      ok: false,
      code: 'unsupported_version',
      message: `Stored pins envelope version ${version} is newer than supported version ${PINS_SCHEMA_VERSION}.`
    }
  }
  if (version !== PINS_SCHEMA_VERSION) {
    return {
      ok: false,
      code: 'corrupt_storage',
      message: 'Stored pins envelope version must be 1.'
    }
  }
  if (!hasOnlyAllowedKeys(input, ENVELOPE_V1_KEYS)) {
    return {
      ok: false,
      code: 'corrupt_storage',
      message: 'Stored pins envelope contains unsupported fields.'
    }
  }
  const revision = input.revision
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    return {
      ok: false,
      code: 'corrupt_storage',
      message: 'Stored pins revision must be a nonnegative safe integer.'
    }
  }
  if (!Array.isArray(input.pins)) {
    return {
      ok: false,
      code: 'corrupt_storage',
      message: 'Stored pins list must be an array.'
    }
  }

  const pins: PinRecord[] = []
  const seen = new Set<string>()
  for (let index = 0; index < input.pins.length; index++) {
    const validated = validatePinRecord(input.pins[index])
    if (!validated.ok) {
      return {
        ok: false,
        code: 'corrupt_storage',
        message: `Stored pin at index ${index} is invalid: ${validated.message}`
      }
    }
    const key = pinTargetKey(validated.value.target)
    if (seen.has(key)) {
      return {
        ok: false,
        code: 'corrupt_storage',
        message: `Duplicate pin target at index ${index}.`
      }
    }
    seen.add(key)
    pins.push(validated.value)
  }

  return {
    ok: true,
    value: {
      version: PINS_SCHEMA_VERSION,
      revision,
      pins
    }
  }
}

/**
 * Parses the raw JSON value returned by `orca.storage.get('pins')`.
 * Only `null` (missing key) denotes an empty version-1 list at revision 0;
 * any other unreadable or newer value returns an explicit error and is never treated as empty.
 */
export function parseStoredPins(input: unknown): EnvelopeValidationResult {
  if (input === null) {
    return { ok: true, value: createEmptyPinsEnvelope() }
  }
  return validatePinsEnvelope(input)
}

export function validateNoInput(input: unknown): ValidationResult<undefined> {
  if (
    input === undefined ||
    input === null ||
    (isPlainObject(input) && Object.keys(input).length === 0)
  ) {
    return { ok: true, value: undefined }
  }
  return invalidParams('This request does not accept input parameters.')
}

/** Accepts no input (full lookup) or exactly `{ scope: 'local' }` (Host API only). */
export function validateScopeInput(input: unknown): ValidationResult<{ local: boolean }> {
  if (isPlainObject(input) && Object.keys(input).length === 1 && input.scope === 'local') {
    return { ok: true, value: { local: true } }
  }
  return validateNoInput(input).ok
    ? { ok: true, value: { local: false } }
    : invalidParams('This request accepts no input or { scope: "local" }.')
}

export function validatePinsCandidatesInput(
  input: unknown
): ValidationResult<PinsCandidatesInput> {
  if (!isPlainObject(input)) {
    return invalidParams('pins.candidates input must be a plain object.')
  }
  if (!hasOnlyAllowedKeys(input, CANDIDATES_INPUT_KEYS)) {
    return invalidParams('pins.candidates input contains unsupported fields.')
  }
  if (!Object.hasOwn(input, 'hostId') || !isValidHostId(input.hostId)) {
    return invalidParams('pins.candidates hostId must be null or a nonblank string.')
  }
  if (!isValidOpaqueId(input.workspaceId)) {
    return invalidParams('pins.candidates workspaceId must be a nonblank string.')
  }
  return {
    ok: true,
    value: {
      hostId: input.hostId,
      workspaceId: input.workspaceId
    }
  }
}

export function validatePinsTargetInput(input: unknown): ValidationResult<PinsTargetInput> {
  if (!isPlainObject(input)) {
    return invalidParams('Request input must be a plain object containing target.')
  }
  if (!hasOnlyAllowedKeys(input, TARGET_INPUT_KEYS)) {
    return invalidParams('Request input contains unsupported fields.')
  }
  const target = validatePinTarget(input.target)
  if (!target.ok) {
    return target
  }
  return {
    ok: true,
    value: {
      target: target.value
    }
  }
}

/** Accepts exactly `{ targets, revision }`: a non-empty list of valid targets and a stored revision. */
export function validatePinsPruneInput(input: unknown): ValidationResult<PinsPruneInput> {
  if (!isPlainObject(input) || !hasOnlyAllowedKeys(input, PRUNE_INPUT_KEYS)) {
    return invalidParams('pins.prune input must be exactly { targets, revision }.')
  }
  const { revision } = input
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    return invalidParams('pins.prune revision must be a non-negative safe integer.')
  }
  if (!Array.isArray(input.targets) || input.targets.length === 0) {
    return invalidParams('pins.prune targets must be a non-empty array.')
  }
  const targets: PinTarget[] = []
  for (const candidate of input.targets) {
    const target = validatePinTarget(candidate)
    if (!target.ok) {
      return target
    }
    targets.push(target.value)
  }
  return { ok: true, value: { targets, revision } }
}

/** Accepts exactly `{ target, toIndex, revision }`: a valid target, non-negative safe-integer index, and stored revision. */
export function validatePinsReorderInput(input: unknown): ValidationResult<PinsReorderInput> {
  if (!isPlainObject(input) || !hasOnlyAllowedKeys(input, REORDER_INPUT_KEYS)) {
    return invalidParams('pins.reorder input must be exactly { target, toIndex, revision }.')
  }
  const target = validatePinTarget(input.target)
  if (!target.ok) {
    return target
  }
  const { toIndex, revision } = input
  if (typeof toIndex !== 'number' || !Number.isSafeInteger(toIndex) || toIndex < 0) {
    return invalidParams('pins.reorder toIndex must be a non-negative safe integer.')
  }
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    return invalidParams('pins.reorder revision must be a non-negative safe integer.')
  }
  return { ok: true, value: { target: target.value, toIndex, revision } }
}

export const validatePinsAddInput = validatePinsTargetInput
export const validatePinsRemoveInput = validatePinsTargetInput
export const validatePinsFocusInput = validatePinsTargetInput
