// Standalone Orca CLI bridge for paired remote Orca Servers (`kind: "environment"`, `runtime:<envId>`).
// Keeps all CLI execution bounded, shell-free, strictly validated, and free of raw path or stderr leaks.
import { execFile } from 'node:child_process'
import { existsSync as fsExistsSync } from 'node:fs'
import path from 'node:path'
import {
  looksLikeFilePath,
  MAX_DISPLAY_LABEL_LENGTH,
  MAX_ID_LENGTH,
  MAX_SNAPSHOT_NAME_LENGTH,
  pinTargetKey,
  sanitizePinSnapshot,
  sanitizeSnapshotName,
  shortTargetId,
  type SessionTarget,
  type TerminalTarget
} from './pins'
import {
  isPinReasonCode,
  type PinCandidate,
  type PinReasonCode,
  type PinsFocusResult,
  type PinsWorkspacesResult,
  type WorkspaceChoice
} from './protocol'

export const PAIRED_HOST_ID_PREFIX = 'runtime:'
export const DEFAULT_CLI_TIMEOUT_MS = 15_000
export const MAX_CLI_TIMEOUT_MS = 30_000
export const DEFAULT_CLI_MAX_BUFFER_BYTES = 4 * 1024 * 1024
export const DEFAULT_PAIRED_ENVS_CACHE_TTL_MS = 8_000

export type CliRunnerOptions = {
  signal?: AbortSignal
  timeoutMs?: number
}

export type CliRunner = (args: string[], options?: CliRunnerOptions) => Promise<string>

export type RemoteBridgeOptions = {
  runner?: CliRunner
  signal?: AbortSignal
  timeoutMs?: number
}

export type PairedEnvironment = {
  envId: string
  runtimeHostId: string
  name: string
  envSelector: string
  /** True when `orca host list` reported multiple environment rows for this `envId`. */
  ambiguous?: boolean
}

export type RemoteLiveTerminal = {
  handle: string
  /** Sanitized, bounded, non-path title when available. */
  title?: string
  /** Sanitized, bounded, non-path pane title when available. */
  paneTitle?: string
  /** Validated agent identity when present (for example `'claude'`, `'codex'`, `'antigravity'`). */
  agentIdentity?: string
}

export type RemoteTerminalsResult = {
  terminals: RemoteLiveTerminal[]
  truncated: boolean
  reason?: PinReasonCode
  /** True only when every listed row was well-formed, so an absent handle proves absence. */
  complete?: boolean
  /** True when a fallback after `worktree_not_found` returned live matches but misses stay unverified. */
  partialUncertainty?: boolean
  /** Valid handles in this workspace skipped as disconnected or orphaned: never proof of absence. */
  unconfirmedHandles?: string[]
  /** Valid handles observed more than once before filtering (ambiguous). */
  ambiguousHandles?: string[]
  /** Valid `(handle, agentIdentity)` pairs observed on rows for any ambiguous handle. */
  ambiguousSessions?: { handle: string; agentIdentity: string }[]
}

export type RemoteBridge = {
  listPairedEnvironments(options?: RemoteBridgeOptions): Promise<PairedEnvironment[]>
  listRemoteWorkspaces(
    env: PairedEnvironment,
    options?: RemoteBridgeOptions
  ): Promise<PinsWorkspacesResult>
  listRemoteTerminals(
    env: PairedEnvironment,
    workspaceId: string,
    options?: RemoteBridgeOptions
  ): Promise<RemoteTerminalsResult>
  focusRemoteTerminal(
    env: PairedEnvironment,
    terminalHandle: string,
    options?: RemoteBridgeOptions
  ): Promise<PinsFocusResult>
}

type CliEnvelope = {
  ok: boolean
  result?: unknown
  error?: {
    code?: unknown
  }
}

type SanitizedCliError = Error & { code?: string }

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const ENV_SELECTOR_RE = /^--environment\s+(.+)$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isValidOpaqueId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_ID_LENGTH &&
    value.trim().length > 0 &&
    !CONTROL_CHAR_RE.test(value)
  )
}

/**
 * Validates values passed as `orca` CLI flag arguments (`--environment`, `--terminal`).
 * Rejects control characters, leading hyphens, leading/trailing whitespace, blanks, and oversized tokens.
 */
function isValidCliArg(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    value === value.trim() &&
    !CONTROL_CHAR_RE.test(value) &&
    !value.startsWith('-')
  )
}

const EMBEDDED_PATH_BOUNDARY_RE = /^(?![/\\.-])[\p{P}\p{S}\p{Cf}\uFE00-\uFE0F\u20E3\u{E0100}-\u{E01EF}]$/u
const TRAILING_PATH_DELIMITERS_RE = /(?:(?![/\\.~])[\p{P}\p{S}\p{Cf}\uFE00-\uFE0F\u20E3\u{E0100}-\u{E01EF}])+$/u
const SIMPLE_HTML_CLOSE_TAG_RE = /^\/[A-Za-z][A-Za-z0-9-]*>$/
const HTTP_SCHEME_PREFIX_RE = /(?:^|[\p{P}\p{S}\p{Cf}\uFE00-\uFE0F\u20E3\u{E0100}-\u{E01EF}])https?$/iu

/**
 * Shared path detector for display labels across local, SSH, and paired-remote flows.
 * Rejects direct file paths and paths embedded after any Unicode punctuation, symbol,
 * format character, or variation selector (iterating whole code points so supplementary
 * symbols such as `📂` and variation-selector sequences such as `🗂️` are never split),
 * while preserving ordinary branch names (`feat/global-pins`), `fix / review`,
 * HTML-like text (`Hotfix <b>#42</b>`), HTTP(S) URLs, and non-path key-value pairs.
 */
export function containsFilePath(value: string): boolean {
  if (looksLikeFilePath(value)) {
    return true
  }
  for (const token of value.split(/\s+/)) {
    if (token.length === 0 || token === '/') {
      continue
    }
    if (looksLikeFilePath(token)) {
      return true
    }
    let offset = 0
    for (const ch of token) {
      const nextOffset = offset + ch.length
      if (nextOffset >= token.length) {
        break
      }
      if (EMBEDDED_PATH_BOUNDARY_RE.test(ch)) {
        const isHttpScheme =
          ch === ':' &&
          token.startsWith('://', offset) &&
          HTTP_SCHEME_PREFIX_RE.test(token.slice(0, offset))
        if (!isHttpScheme) {
          const suffix = token.slice(nextOffset)
          if (
            suffix.length > 0 &&
            suffix !== '/' &&
            !(ch === '<' && SIMPLE_HTML_CLOSE_TAG_RE.test(suffix))
          ) {
            if (looksLikeFilePath(suffix)) {
              return true
            }
            const trimmedSuffix = suffix.replace(TRAILING_PATH_DELIMITERS_RE, '')
            if (
              trimmedSuffix.length > 0 &&
              trimmedSuffix !== '/' &&
              looksLikeFilePath(trimmedSuffix)
            ) {
              return true
            }
          }
        }
      }
      offset = nextOffset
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

function clampTimeoutMs(timeoutMs?: number): number {
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return DEFAULT_CLI_TIMEOUT_MS
  }
  return Math.min(Math.max(Math.floor(timeoutMs), 50), MAX_CLI_TIMEOUT_MS)
}

function createSanitizedError(message: string, code: string, name?: string): SanitizedCliError {
  const error = new Error(message) as SanitizedCliError
  error.code = code
  if (name !== undefined) {
    error.name = name
  }
  return error
}

function readErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code
    if (typeof code === 'string' && code.length > 0) {
      return code
    }
  }
  return undefined
}

function isAbortError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false
  }
  const name = 'name' in err ? (err as { name?: unknown }).name : undefined
  const code = readErrorCode(err)
  return name === 'AbortError' || code === 'ABORT_ERR' || code === 'cancelled'
}

function isTimeoutError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) {
    return false
  }
  const code = readErrorCode(err)
  if (code === 'ETIMEDOUT' || code === 'timeout') {
    return true
  }
  const killed = 'killed' in err ? (err as { killed?: unknown }).killed === true : false
  const signal = 'signal' in err ? (err as { signal?: unknown }).signal : undefined
  return killed && typeof signal === 'string' && signal.length > 0
}

function tryParseJsonErrorEnvelope(stdout: unknown): string | null {
  if (typeof stdout !== 'string') {
    return null
  }
  const trimmed = stdout.trim()
  if (!trimmed.startsWith('{')) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (isPlainObject(parsed) && parsed.ok === false) {
      return trimmed
    }
  } catch {
    // Non-JSON stdout falls through to generic sanitized error handling.
  }
  return null
}

function readEnvValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  let raw = env[key]
  if (raw === undefined) {
    const lowerKey = key.toLowerCase()
    for (const [entryKey, entryValue] of Object.entries(env)) {
      if (entryKey.toLowerCase() === lowerKey) {
        raw = entryValue
        break
      }
    }
  }
  if (typeof raw !== 'string') {
    return undefined
  }
  const trimmed = raw.trim()
  if (trimmed.length === 0 || CONTROL_CHAR_RE.test(trimmed)) {
    return undefined
  }
  return trimmed
}

function safeFileExists(existsSync: (filePath: string) => boolean, filePath: string): boolean {
  try {
    return existsSync(filePath) === true
  } catch {
    return false
  }
}

function resolveTargetPlatform(
  execPath: string,
  explicitPlatform?: NodeJS.Platform
): NodeJS.Platform {
  if (explicitPlatform !== undefined) {
    return explicitPlatform
  }
  if (/^[a-zA-Z]:[\\/]/.test(execPath) || execPath.startsWith('\\\\')) {
    return 'win32'
  }
  if (execPath.startsWith('/')) {
    if (execPath.includes('.app/')) {
      return 'darwin'
    }
    return process.platform === 'win32' ? 'linux' : process.platform
  }
  return process.platform
}

/**
 * Resolves the local `orca` CLI executable across Windows, macOS, and Linux so out-of-process
 * plugin workers can locate Orca's bundled CLI even when it is not on the inherited system `PATH`.
 *
 * Resolution order:
 * 1. `env.ORCA_CLI_PATH` (if non-empty and exists)
 * 2. Sibling paths relative to `execPath` (`process.execPath`)
 * 3. Standard per-user and system install locations for the target platform
 * 4. Bare `'orca'` on `PATH`
 */
export function resolveOrcaCliExecutable(
  env: NodeJS.ProcessEnv = process.env,
  execPath: string = process.execPath,
  existsSync: (filePath: string) => boolean = fsExistsSync,
  platform?: NodeJS.Platform
): string {
  const checked = new Set<string>()
  const probe = (candidate: string | undefined): string | null => {
    if (!candidate || checked.has(candidate)) {
      return null
    }
    checked.add(candidate)
    return safeFileExists(existsSync, candidate) ? candidate : null
  }

  const envOverride = readEnvValue(env, 'ORCA_CLI_PATH')
  const matchedEnv = probe(envOverride)
  if (matchedEnv !== null) {
    return matchedEnv
  }

  const trimmedExecPath =
    typeof execPath === 'string' && !CONTROL_CHAR_RE.test(execPath) ? execPath.trim() : ''
  const targetPlatform = resolveTargetPlatform(trimmedExecPath, platform)

  const candidates: string[] = []
  if (trimmedExecPath.length > 0) {
    if (targetPlatform === 'win32') {
      const execDir = path.win32.dirname(trimmedExecPath)
      candidates.push(
        path.win32.join(execDir, 'resources', 'bin', 'orca.exe'),
        path.win32.join(execDir, 'bin', 'orca.exe'),
        path.win32.join(execDir, '..', 'bin', 'orca.exe'),
        path.win32.join(execDir, '..', '..', 'bin', 'orca.exe'),
        path.win32.join(execDir, '..', 'resources', 'bin', 'orca.exe')
      )
    } else {
      const execDir = path.posix.dirname(trimmedExecPath)
      candidates.push(
        path.posix.join(execDir, 'resources', 'bin', 'orca'),
        path.posix.join(execDir, 'bin', 'orca'),
        path.posix.join(execDir, '..', 'Resources', 'bin', 'orca'),
        path.posix.join(execDir, '..', 'bin', 'orca'),
        path.posix.join(execDir, '..', '..', 'bin', 'orca')
      )
    }
  }

  if (targetPlatform === 'win32') {
    const localAppData = readEnvValue(env, 'LOCALAPPDATA')
    if (localAppData !== undefined) {
      candidates.push(path.win32.join(localAppData, 'Programs', 'orca', 'resources', 'bin', 'orca.exe'))
    }
    const programFiles = readEnvValue(env, 'ProgramFiles')
    if (programFiles !== undefined) {
      candidates.push(path.win32.join(programFiles, 'orca', 'resources', 'bin', 'orca.exe'))
    }
  } else if (targetPlatform === 'darwin') {
    candidates.push('/Applications/Orca.app/Contents/Resources/bin/orca')
    const home = readEnvValue(env, 'HOME')
    if (home !== undefined) {
      candidates.push(
        path.posix.join(home, 'Applications', 'Orca.app', 'Contents', 'Resources', 'bin', 'orca')
      )
    }
  } else {
    candidates.push('/usr/local/bin/orca', '/opt/orca/resources/bin/orca', '/usr/bin/orca')
  }

  for (const candidate of candidates) {
    const matched = probe(candidate)
    if (matched !== null) {
      return matched
    }
  }

  return 'orca'
}

/**
 * Default Node `CliRunner` backed by `child_process.execFile(resolveOrcaCliExecutable(), args, { shell: false })`.
 * Enforces bounded timeout, 4 MiB output cap, abort propagation, and stderr/path redaction.
 * When `orca --json` exits non-zero with a structured `{ ok: false, error: { code } }` JSON body
 * on stdout, resolves with that JSON string so callers can classify the exact Orca error code.
 */
export function createDefaultCliRunner(): CliRunner {
  return (args: string[], options?: CliRunnerOptions): Promise<string> => {
    if (options?.signal?.aborted) {
      return Promise.reject(createSanitizedError('Orca CLI request cancelled.', 'cancelled', 'AbortError'))
    }
    const executable = resolveOrcaCliExecutable()
    const timeout = clampTimeoutMs(options?.timeoutMs)
    return new Promise<string>((resolve, reject) => {
      execFile(
        executable,
        args,
        {
          shell: false,
          timeout,
          maxBuffer: DEFAULT_CLI_MAX_BUFFER_BYTES,
          encoding: 'utf8',
          windowsHide: true,
          ...(options?.signal ? { signal: options.signal } : {})
        },
        (err, stdout) => {
          if (!err) {
            resolve(typeof stdout === 'string' ? stdout : '')
            return
          }
          if (options?.signal?.aborted || isAbortError(err)) {
            reject(createSanitizedError('Orca CLI request cancelled.', 'cancelled', 'AbortError'))
            return
          }
          if (isTimeoutError(err)) {
            reject(createSanitizedError('Orca CLI request timed out.', 'timeout'))
            return
          }
          const code = readErrorCode(err)
          if (code === 'ENOENT') {
            reject(createSanitizedError('Orca CLI executable not found.', 'ENOENT'))
            return
          }
          if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
            reject(createSanitizedError('Orca CLI output exceeded buffer limit.', 'size_limit_exceeded'))
            return
          }
          const errorEnvelopeJson = tryParseJsonErrorEnvelope(stdout)
          if (errorEnvelopeJson !== null) {
            resolve(errorEnvelopeJson)
            return
          }
          reject(createSanitizedError('Orca CLI command failed.', code ?? 'cli_failed'))
        }
      )
    })
  }
}

export const defaultCliRunner: CliRunner = createDefaultCliRunner()

/**
 * Maps Orca CLI process errors, JSON error codes, timeouts, and aborts to stable `PinReasonCode`
 * values without ever inspecting or leaking raw stderr, stdout, or filesystem paths.
 */
export function mapCliErrorToReasonCode(errOrCode: unknown): PinReasonCode {
  if (typeof errOrCode === 'string') {
    return mapErrorCodeString(errOrCode)
  }
  if (isAbortError(errOrCode)) {
    return 'cancelled'
  }
  if (isTimeoutError(errOrCode)) {
    return 'timeout'
  }
  const code = readErrorCode(errOrCode)
  return code !== undefined ? mapErrorCodeString(code) : 'action_failed'
}

function mapErrorCodeString(code: string): PinReasonCode {
  switch (code) {
    case 'cancelled':
    case 'ABORT_ERR':
      return 'cancelled'
    case 'timeout':
    case 'ETIMEDOUT':
      return 'timeout'
    case 'ENOENT':
    case 'ECONNREFUSED':
    case 'connection_refused':
    case 'host_unavailable':
    case 'unavailable':
    case 'environment_not_found':
    case 'environment_unavailable':
    case 'not_connected':
    case 'runtime_unavailable':
      return 'host_unavailable'
    case 'terminal_handle_stale':
    case 'terminal_not_found':
    case 'not_found':
      return 'not_found'
    case 'worktree_not_found':
    case 'workspace_missing':
      return 'workspace_missing'
    case 'permission_denied':
    case 'capability_denied':
    case 'consent_required':
    case 'not_permitted':
    case 'unauthorized':
    case 'EACCES':
    case 'EPERM':
      return 'permission_denied'
    case 'rate_limited':
      return 'rate_limited'
    case 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER':
    case 'size_limit_exceeded':
    case 'too_large':
      return 'size_limit_exceeded'
    case 'invalid_params':
    case 'invalid_arguments':
      return 'invalid_params'
    default:
      return isPinReasonCode(code) ? code : 'action_failed'
  }
}

/**
 * Recognizes paired remote Orca Server host IDs (`runtime:<envId>`) and returns the validated
 * `<envId>` portion, or `null` for local, SSH, blank, or malformed host IDs.
 */
export function parsePairedHostId(hostId: string | null): string | null {
  if (typeof hostId !== 'string' || hostId.length > MAX_ID_LENGTH) {
    return null
  }
  if (!hostId.startsWith(PAIRED_HOST_ID_PREFIX)) {
    return null
  }
  const envId = hostId.slice(PAIRED_HOST_ID_PREFIX.length)
  if (!isValidCliArg(envId) || /\s/.test(envId)) {
    return null
  }
  return envId
}

function parseCliEnvelope(raw: string):
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; reason: PinReasonCode; errorCode?: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ok: false, reason: 'action_failed' }
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, reason: 'action_failed' }
  }
  const envelope = parsed as CliEnvelope
  if (envelope.ok !== true) {
    const errCode = isPlainObject(envelope.error) && typeof envelope.error.code === 'string'
      ? envelope.error.code
      : undefined
    return {
      ok: false,
      reason: errCode ? mapErrorCodeString(errCode) : 'action_failed',
      ...(errCode ? { errorCode: errCode } : {})
    }
  }
  return {
    ok: true,
    result: isPlainObject(envelope.result) ? envelope.result : {}
  }
}

async function runCliJson(
  args: string[],
  options?: RemoteBridgeOptions
): Promise<
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; reason: PinReasonCode; errorCode?: string }
> {
  if (options?.signal?.aborted) {
    return { ok: false, reason: 'cancelled' }
  }
  const runner = options?.runner ?? defaultCliRunner
  try {
    const raw = await runner(args, {
      ...(options?.signal ? { signal: options.signal } : {}),
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
    })
    if (options?.signal?.aborted) {
      return { ok: false, reason: 'cancelled' }
    }
    return parseCliEnvelope(raw)
  } catch (err) {
    return {
      ok: false,
      reason: options?.signal?.aborted ? 'cancelled' : mapCliErrorToReasonCode(err)
    }
  }
}

function extractEnvironmentSelector(row: Record<string, unknown>): string | null {
  if (typeof row.selector === 'string') {
    const trimmed = row.selector.trim()
    if (trimmed.length > 0) {
      const match = ENV_SELECTOR_RE.exec(trimmed)
      if (!match) {
        return null
      }
      let candidate = match[1]!.trim()
      if (
        (candidate.startsWith('"') && candidate.endsWith('"')) ||
        (candidate.startsWith("'") && candidate.endsWith("'"))
      ) {
        candidate = candidate.slice(1, -1)
      }
      return isValidCliArg(candidate) ? candidate : null
    }
  }
  if (isValidCliArg(row.name)) {
    return row.name
  }
  return null
}

/**
 * Resolves the immutable CLI `--environment` target for a paired environment.
 * Always validates both `envSelector` and `envId` (and consistency with `runtimeHostId`),
 * and routes by immutable `envId` so name reassignment within a cache TTL can never route
 * to a different paired server.
 */
function resolveEnvironmentCliTarget(env: PairedEnvironment): string | null {
  if (!isValidCliArg(env?.envSelector) || !isValidCliArg(env?.envId) || /\s/.test(env.envId)) {
    return null
  }
  const parsedHostEnvId = parsePairedHostId(env?.runtimeHostId ?? null)
  if (parsedHostEnvId === null || parsedHostEnvId !== env.envId) {
    return null
  }
  return env.envId
}

/**
 * Builds a validated `--worktree <selector>` argument for `orca terminal list` when `workspaceId`
 * matches a documented Orca worktree selector shape (`identity:...` or `<repoId>::<path>`).
 * Returns `null` for other opaque IDs, falling back to unscoped listing with exact filtering.
 */
function buildWorktreeCliSelector(workspaceId: string): string | null {
  if (workspaceId.startsWith('identity:') && isValidCliArg(workspaceId)) {
    return workspaceId
  }
  if (workspaceId.includes('::')) {
    const selector = `id:${workspaceId}`
    if (isValidCliArg(selector)) {
      return selector
    }
  }
  return null
}

/**
 * Explicit CLI error codes indicating that `--worktree <selector>` was rejected (not transport,
 * server, JSON-parse, or terminal errors) and may safely fall back once to an unscoped listing.
 */
const WORKTREE_SELECTOR_REJECTION_CODES: ReadonlySet<string> = new Set([
  'invalid_arguments',
  'invalid_params',
  'unknown_flag',
  'unknown_option',
  'unsupported_flag',
  'unsupported_option',
  'worktree_not_found'
])

/**
 * Lists paired remote Orca Servers (`kind === "environment"`) from `orca host list --json`.
 * Counts duplicate `envId` rows BEFORE selector/name filtering and marks them `ambiguous: true`
 * so downstream callers detect ambiguity rather than guessing even if a duplicate row lacks a selector.
 * Degrades gracefully to an empty array when `orca` is unavailable (`ENOENT`), fails, or is cancelled.
 */
export async function listPairedEnvironments(
  options?: RemoteBridgeOptions
): Promise<PairedEnvironment[]> {
  const response = await runCliJson(['host', 'list', '--json'], options)
  if (!response.ok) {
    return []
  }

  const rawHosts = Array.isArray(response.result.hosts) ? response.result.hosts : []
  const envIdCounts = new Map<string, number>()
  for (const row of rawHosts) {
    if (!isPlainObject(row) || row.kind !== 'environment') {
      continue
    }
    const envId = typeof row.id === 'string' ? row.id : ''
    if (!isValidCliArg(envId) || /\s/.test(envId)) {
      continue
    }
    const runtimeHostId = `${PAIRED_HOST_ID_PREFIX}${envId}`
    if (runtimeHostId.length > MAX_ID_LENGTH) {
      continue
    }
    envIdCounts.set(envId, (envIdCounts.get(envId) ?? 0) + 1)
  }

  const environments: PairedEnvironment[] = []
  const emittedEnvIds = new Set<string>()

  for (const row of rawHosts) {
    if (!isPlainObject(row) || row.kind !== 'environment') {
      continue
    }
    const envId = typeof row.id === 'string' ? row.id : ''
    if (!isValidCliArg(envId) || /\s/.test(envId)) {
      continue
    }
    const runtimeHostId = `${PAIRED_HOST_ID_PREFIX}${envId}`
    if (runtimeHostId.length > MAX_ID_LENGTH) {
      continue
    }
    const envSelector = extractEnvironmentSelector(row)
    if (envSelector === null) {
      continue
    }
    const safeName =
      sanitizeSafeLabel(row.name, MAX_SNAPSHOT_NAME_LENGTH) ??
      sanitizeSafeLabel(envSelector, MAX_SNAPSHOT_NAME_LENGTH) ??
      (shortTargetId(envId) || 'Remote')

    emittedEnvIds.add(envId)
    environments.push({
      envId,
      runtimeHostId,
      name: safeName,
      envSelector,
      ...((envIdCounts.get(envId) ?? 0) > 1 ? { ambiguous: true } : {})
    })
  }

  // Retain a non-routable ambiguous sentinel if EVERY duplicate row for an envId lacked a valid
  // selector/name, so focus and discovery still detect ambiguity instead of treating it as absent.
  for (const [envId, count] of envIdCounts) {
    if (count > 1 && !emittedEnvIds.has(envId)) {
      environments.push({
        envId,
        runtimeHostId: `${PAIRED_HOST_ID_PREFIX}${envId}`,
        name: shortTargetId(envId) || 'Remote',
        envSelector: '',
        ambiguous: true
      })
    }
  }

  return environments
}

function safeWorkspaceShortId(row: Record<string, unknown>, workspaceId: string): string {
  // Remote worktree IDs often encode `<repoId>::<path>`; derive fallback short IDs from the
  // non-path prefix so raw filesystem segments never leak into display labels.
  const separatorIdx = workspaceId.indexOf('::')
  const idPrefix = separatorIdx > 0 ? workspaceId.slice(0, separatorIdx) : workspaceId
  if (!containsFilePath(idPrefix)) {
    const short = shortTargetId(idPrefix)
    if (short.length > 0 && !containsFilePath(short)) {
      return short
    }
  }
  if (typeof row.repoId === 'string' && !containsFilePath(row.repoId)) {
    const short = shortTargetId(row.repoId)
    if (short.length > 0 && !containsFilePath(short)) {
      return short
    }
  }
  return ''
}

function resolveRemoteWorkspaceKind(
  row: Record<string, unknown>,
  safeBranch: string | undefined
): 'worktree' | 'folder' {
  if (row.kind === 'worktree' || row.kind === 'folder') {
    return row.kind
  }
  const git = isPlainObject(row.git) ? row.git : null
  const hasHead =
    (typeof row.head === 'string' && row.head.trim().length > 0) ||
    (git !== null && typeof git.head === 'string' && git.head.trim().length > 0)
  if (safeBranch !== undefined || hasHead || row.isMainWorktree === false) {
    return 'worktree'
  }
  return 'folder'
}

/**
 * Lists sanitized workspaces on one paired remote Orca Server via
 * `orca worktree list --environment <selector> --json`.
 * Never leaks raw filesystem paths in display names, project names, or fallback labels.
 */
export async function listRemoteWorkspaces(
  env: PairedEnvironment,
  options?: RemoteBridgeOptions
): Promise<PinsWorkspacesResult> {
  if (options?.signal?.aborted) {
    return { workspaces: [], truncated: false, reason: 'cancelled' }
  }
  const envTarget = resolveEnvironmentCliTarget(env)
  if (envTarget === null) {
    return { workspaces: [], truncated: false, reason: 'invalid_params' }
  }

  const response = await runCliJson(
    ['worktree', 'list', '--environment', envTarget, '--json'],
    options
  )
  if (!response.ok) {
    return { workspaces: [], truncated: false, reason: response.reason }
  }

  const hostLabel =
    sanitizeSafeLabel(env.name, MAX_SNAPSHOT_NAME_LENGTH) ??
    sanitizeSafeLabel(env.envSelector, MAX_SNAPSHOT_NAME_LENGTH)

  const rawWorktrees = Array.isArray(response.result.worktrees) ? response.result.worktrees : []
  const workspaces: WorkspaceChoice[] = []
  const seenIds = new Set<string>()

  for (const row of rawWorktrees) {
    if (!isPlainObject(row) || !isValidOpaqueId(row.id) || seenIds.has(row.id)) {
      continue
    }
    seenIds.add(row.id)

    const git = isPlainObject(row.git) ? row.git : null
    const safeDisplayName =
      sanitizeSafeLabel(row.displayName, MAX_SNAPSHOT_NAME_LENGTH) ??
      sanitizeSafeLabel(row.name, MAX_SNAPSHOT_NAME_LENGTH)
    const safeBranch =
      sanitizeSafeLabel(row.branch, MAX_SNAPSHOT_NAME_LENGTH) ??
      (git !== null ? sanitizeSafeLabel(git.branch, MAX_SNAPSHOT_NAME_LENGTH) : undefined)
    const safeProject =
      sanitizeSafeLabel(row.project, MAX_SNAPSHOT_NAME_LENGTH) ??
      sanitizeSafeLabel(row.projectName, MAX_SNAPSHOT_NAME_LENGTH) ??
      sanitizeSafeLabel(row.repoName, MAX_SNAPSHOT_NAME_LENGTH)

    const shortId = safeWorkspaceShortId(row, row.id)
    const fallbackName = safeBranch ?? (shortId.length > 0 ? `Workspace ${shortId}` : 'workspace')
    const snapshot = sanitizePinSnapshot(
      {
        workspaceName: safeDisplayName,
        projectName: safeProject
      },
      fallbackName
    )

    const choice: WorkspaceChoice = {
      hostId: env.runtimeHostId,
      workspaceId: row.id,
      workspaceName: snapshot.workspaceName,
      kind: resolveRemoteWorkspaceKind(row, safeBranch)
    }
    if (snapshot.projectName !== undefined) {
      choice.projectName = snapshot.projectName
    }
    if (hostLabel !== undefined) {
      choice.hostLabel = hostLabel
    }
    workspaces.push(choice)
  }

  const truncated = Boolean(response.result.truncated)
  return truncated
    ? { workspaces, truncated: true, reason: 'truncated_lookup' }
    : { workspaces, truncated: false }
}

/**
 * Lists connected, non-orphaned remote live terminals belonging strictly to `workspaceId` on `env`.
 * Scopes the CLI query via `--worktree <selector>` when valid so unrelated workspaces cannot
 * truncate or overflow the response, falling back once to an unscoped listing only if the server
 * rejects the selector, while always verifying exact `row.worktreeId === workspaceId` and preserving
 * duplicate-handle ambiguity before filtering.
 */
export async function listRemoteTerminals(
  env: PairedEnvironment,
  workspaceId: string,
  options?: RemoteBridgeOptions
): Promise<RemoteTerminalsResult> {
  if (options?.signal?.aborted) {
    return { terminals: [], truncated: false, reason: 'cancelled' }
  }
  const envTarget = resolveEnvironmentCliTarget(env)
  if (envTarget === null || !isValidOpaqueId(workspaceId)) {
    return { terminals: [], truncated: false, reason: 'invalid_params' }
  }

  const worktreeSelector = buildWorktreeCliSelector(workspaceId)
  let scopedQuery = worktreeSelector !== null
  let deniedAbsenceProof = false
  let response = await runCliJson(
    worktreeSelector !== null
      ? ['terminal', 'list', '--environment', envTarget, '--worktree', worktreeSelector, '--json']
      : ['terminal', 'list', '--environment', envTarget, '--json'],
    options
  )
  if (
    !response.ok &&
    worktreeSelector !== null &&
    !options?.signal?.aborted &&
    response.errorCode !== undefined &&
    WORKTREE_SELECTOR_REJECTION_CODES.has(response.errorCode.toLowerCase())
  ) {
    if (response.errorCode.toLowerCase() === 'worktree_not_found') {
      // Conflicting reachability (`worktree_not_found` after workspace listing): still allow
      // verified live matches from the unscoped fallback, but deny absence proof (`confirmedGone`).
      deniedAbsenceProof = true
    }
    scopedQuery = false
    response = await runCliJson(['terminal', 'list', '--environment', envTarget, '--json'], options)
  }
  if (!response.ok) {
    return { terminals: [], truncated: false, reason: response.reason }
  }

  let complete = !deniedAbsenceProof && Array.isArray(response.result.terminals)
  const rawTerminals: unknown[] = Array.isArray(response.result.terminals)
    ? (response.result.terminals as unknown[])
    : []

  // Count every valid handle across ALL rows before worktree/connection filtering so duplicate
  // handles (even across worktrees or mixed states) are always detected as ambiguous.
  const globalHandleCounts = new Map<string, number>()
  for (const row of rawTerminals) {
    if (isPlainObject(row) && isValidCliArg(row.handle)) {
      globalHandleCounts.set(row.handle, (globalHandleCounts.get(row.handle) ?? 0) + 1)
    }
  }

  const terminals: RemoteLiveTerminal[] = []
  const seenHandles = new Set<string>()
  const ambiguousHandles = new Set<string>()
  const ambiguousSessionKeys = new Set<string>()
  const ambiguousSessions: { handle: string; agentIdentity: string }[] = []
  const unconfirmedHandles: string[] = []
  let sawTargetWorktreeRow = false
  let sawOtherWorktreeRow = false

  for (const row of rawTerminals) {
    if (!isPlainObject(row)) {
      complete = false
      continue
    }
    if (typeof row.worktreeId !== 'string') {
      // A row of unknown workspace could be the target: the list cannot prove absence.
      complete = false
      continue
    }
    if (row.worktreeId !== workspaceId) {
      sawOtherWorktreeRow = true
      continue
    }
    sawTargetWorktreeRow = true
    if (!isValidCliArg(row.handle)) {
      complete = false
      continue
    }
    if ((globalHandleCounts.get(row.handle) ?? 0) > 1 || seenHandles.has(row.handle)) {
      ambiguousHandles.add(row.handle)
      if (isValidOpaqueId(row.agentIdentity) && !containsFilePath(row.agentIdentity)) {
        const pairKey = `${row.handle}\u0000${row.agentIdentity}`
        if (!ambiguousSessionKeys.has(pairKey)) {
          ambiguousSessionKeys.add(pairKey)
          ambiguousSessions.push({ handle: row.handle, agentIdentity: row.agentIdentity })
        }
      }
      complete = false
      continue
    }
    seenHandles.add(row.handle)
    if (row.connected === false || row.orphaned === true) {
      unconfirmedHandles.push(row.handle)
      continue
    }

    const terminal: RemoteLiveTerminal = { handle: row.handle }
    const safeTitle = sanitizeSafeLabel(row.title, MAX_DISPLAY_LABEL_LENGTH)
    if (safeTitle !== undefined) {
      terminal.title = safeTitle
    }
    const safePaneTitle = sanitizeSafeLabel(row.paneTitle, MAX_DISPLAY_LABEL_LENGTH)
    if (safePaneTitle !== undefined) {
      terminal.paneTitle = safePaneTitle
    }
    if (isValidOpaqueId(row.agentIdentity) && !containsFilePath(row.agentIdentity)) {
      terminal.agentIdentity = row.agentIdentity
    }
    terminals.push(terminal)
  }

  if (scopedQuery && sawOtherWorktreeRow && !sawTargetWorktreeRow) {
    // A `--worktree`-scoped response containing only rows for other worktrees indicates a
    // selector mismatch: propagate as a failed lookup so saved pins remain `unverified`
    // instead of rendering `unavailable`/`not_found` or `confirmedGone`.
    return { terminals: [], truncated: false, reason: 'action_failed', complete: false }
  }

  const filteredTerminals =
    ambiguousHandles.size > 0
      ? terminals.filter((t) => !ambiguousHandles.has(t.handle))
      : terminals
  if (deniedAbsenceProof && filteredTerminals.length === 0 && ambiguousHandles.size === 0) {
    // After `worktree_not_found`, an empty unscoped fallback cannot prove targets are gone or
    // unavailable: propagate as a failed lookup so saved pins stay `unverified`.
    return { terminals: [], truncated: false, reason: 'action_failed', complete: false }
  }
  const ambiguousList = ambiguousHandles.size > 0 ? Array.from(ambiguousHandles) : undefined
  const ambiguousSessionList = ambiguousSessions.length > 0 ? ambiguousSessions : undefined

  const truncated = Boolean(response.result.truncated)
  return truncated
    ? {
        terminals: filteredTerminals,
        truncated: true,
        reason: 'truncated_lookup',
        ...(deniedAbsenceProof ? { partialUncertainty: true } : {}),
        ...(ambiguousList ? { ambiguousHandles: ambiguousList } : {}),
        ...(ambiguousSessionList ? { ambiguousSessions: ambiguousSessionList } : {})
      }
    : {
        terminals: filteredTerminals,
        truncated: false,
        complete,
        ...(deniedAbsenceProof ? { partialUncertainty: true } : {}),
        unconfirmedHandles,
        ...(ambiguousList ? { ambiguousHandles: ambiguousList } : {}),
        ...(ambiguousSessionList ? { ambiguousSessions: ambiguousSessionList } : {})
      }
}

/**
 * Converts remote live terminals into `PinCandidate[]` matching `src/discovery.ts` conventions:
 * rows with a valid `agentIdentity` become `kind: 'session'` (`sessionId = handle`), plain rows
 * become `kind: 'terminal'` (`terminalId = handle`), sessions are listed before plain terminals,
 * and colliding or fallback labels receive a short handle disambiguator.
 */
export function buildRemotePinCandidates(
  hostId: string,
  workspaceId: string,
  terminals: readonly RemoteLiveTerminal[],
  pinnedTargetKeys?: ReadonlySet<string>
): PinCandidate[] {
  type DraftCandidate = {
    candidate: PinCandidate
    fallbackLabel: boolean
    shortId: string
  }

  const sessionDrafts: DraftCandidate[] = []
  const terminalDrafts: DraftCandidate[] = []

  for (const row of terminals) {
    if (!isValidCliArg(row.handle)) {
      continue
    }
    const resolvedTitle = row.title ?? row.paneTitle
    const shortId = shortTargetId(row.handle)

    if (
      typeof row.agentIdentity === 'string' &&
      isValidOpaqueId(row.agentIdentity) &&
      !containsFilePath(row.agentIdentity)
    ) {
      const safeAgentLabel = sanitizeSafeLabel(row.agentIdentity, MAX_DISPLAY_LABEL_LENGTH) ?? 'Agent'
      const target: SessionTarget = {
        kind: 'session',
        hostId,
        workspaceId,
        agent: row.agentIdentity,
        sessionId: row.handle
      }
      sessionDrafts.push({
        candidate: {
          target,
          kind: 'session',
          label: resolvedTitle ?? safeAgentLabel,
          agent: safeAgentLabel
        },
        fallbackLabel: resolvedTitle === undefined,
        shortId
      })
      continue
    }

    const target: TerminalTarget = {
      kind: 'terminal',
      hostId,
      workspaceId,
      terminalId: row.handle
    }
    terminalDrafts.push({
      candidate: {
        target,
        kind: 'terminal',
        label: resolvedTitle ?? 'Terminal'
      },
      fallbackLabel: resolvedTitle === undefined,
      shortId
    })
  }

  const drafts = [...sessionDrafts, ...terminalDrafts]
  const labelCounts = new Map<string, number>()
  for (const draft of drafts) {
    const key = draft.candidate.label.toLowerCase()
    labelCounts.set(key, (labelCounts.get(key) ?? 0) + 1)
  }

  return drafts.map(({ candidate, fallbackLabel, shortId }) => {
    const collides = (labelCounts.get(candidate.label.toLowerCase()) ?? 0) > 1
    const withDisambiguator: PinCandidate =
      (collides || fallbackLabel) && shortId.length > 0
        ? { ...candidate, disambiguator: shortId }
        : candidate
    if (pinnedTargetKeys && pinnedTargetKeys.has(pinTargetKey(withDisambiguator.target))) {
      return { ...withDisambiguator, alreadyPinned: true }
    }
    return withDisambiguator
  })
}

/**
 * Requests Orca to focus a remote terminal tab via
 * `orca terminal switch --environment <envId> --terminal <handle> --json`.
 * Requires positive focus confirmation (`focused`, `switched`, or `focus.navigated === true`)
 * while honoring any explicit `false` veto as `focus_not_confirmed`.
 */
export async function focusRemoteTerminal(
  env: PairedEnvironment,
  terminalHandle: string,
  options?: RemoteBridgeOptions
): Promise<PinsFocusResult> {
  if (options?.signal?.aborted) {
    return { focused: false, reason: 'cancelled' }
  }
  const envTarget = resolveEnvironmentCliTarget(env)
  if (envTarget === null || !isValidCliArg(terminalHandle)) {
    return { focused: false, reason: 'invalid_params' }
  }

  const response = await runCliJson(
    ['terminal', 'switch', '--environment', envTarget, '--terminal', terminalHandle, '--json'],
    options
  )
  if (!response.ok) {
    return { focused: false, reason: response.reason }
  }

  const focusObj = isPlainObject(response.result.focus) ? response.result.focus : null
  if (
    response.result.focused === false ||
    response.result.switched === false ||
    focusObj?.navigated === false
  ) {
    return { focused: false, reason: 'focus_not_confirmed' }
  }
  const confirmed =
    response.result.focused === true ||
    response.result.switched === true ||
    focusObj?.navigated === true
  return confirmed ? { focused: true } : { focused: false, reason: 'focus_not_confirmed' }
}

function mergeBridgeOptions(
  defaultRunner: CliRunner | undefined,
  options?: RemoteBridgeOptions
): RemoteBridgeOptions | undefined {
  if (defaultRunner === undefined) {
    return options
  }
  if (options === undefined) {
    return { runner: defaultRunner }
  }
  return options.runner !== undefined ? options : { ...options, runner: defaultRunner }
}

/**
 * Creates a `RemoteBridge` backed by the local `orca` CLI (or an injected `CliRunner`).
 */
export function createCliRemoteBridge(runner?: CliRunner): RemoteBridge {
  return {
    listPairedEnvironments: (options) =>
      listPairedEnvironments(mergeBridgeOptions(runner, options)),
    listRemoteWorkspaces: (env, options) =>
      listRemoteWorkspaces(env, mergeBridgeOptions(runner, options)),
    listRemoteTerminals: (env, workspaceId, options) =>
      listRemoteTerminals(env, workspaceId, mergeBridgeOptions(runner, options)),
    focusRemoteTerminal: (env, terminalHandle, options) =>
      focusRemoteTerminal(env, terminalHandle, mergeBridgeOptions(runner, options))
  }
}

type SharedCall = {
  promise: Promise<unknown>
  controller: AbortController
  waiters: number
  delivered: boolean
}

export type SharedRemoteBridgeOptions = {
  /** In-memory TTL in ms for successful non-empty `listPairedEnvironments` responses. Defaults to 8000 ms. */
  pairedEnvsTtlMs?: number
  /** Clock function for TTL checks; defaults to `Date.now`. */
  now?: () => number
}

/**
 * Wraps a bridge so concurrent inventory calls (`listPairedEnvironments`, and
 * `listRemoteWorkspaces` per environment) share one in-flight call, and successful non-empty
 * `listPairedEnvironments` responses are cached in memory for a short TTL only upon delivery
 * to at least one non-aborted caller (never caching errors, empty responses, or calls where
 * every caller aborted before delivery). `listRemoteWorkspaces` is never cached after settling.
 * A caller whose signal aborts resolves at once with the cancelled result; the shared call
 * itself is aborted only when every caller has aborted.
 */
export function createSharedRemoteBridge(
  bridge: RemoteBridge,
  bridgeOptions?: SharedRemoteBridgeOptions
): RemoteBridge {
  const inFlight = new Map<string, SharedCall>()
  const rawTtl = bridgeOptions?.pairedEnvsTtlMs
  const pairedEnvsTtlMs =
    typeof rawTtl === 'number' && Number.isFinite(rawTtl) && rawTtl >= 0
      ? rawTtl
      : DEFAULT_PAIRED_ENVS_CACHE_TTL_MS
  const now = bridgeOptions?.now ?? Date.now
  let cachedEnvs: { value: PairedEnvironment[]; expiresAt: number } | null = null

  function share<T>(
    key: string,
    options: RemoteBridgeOptions | undefined,
    cancelled: T,
    run: (options: RemoteBridgeOptions) => Promise<T>,
    onDeliver?: (value: T) => void
  ): Promise<T> {
    const signal = options?.signal
    if (signal?.aborted) {
      return Promise.resolve(cancelled)
    }
    let call = inFlight.get(key)
    if (call === undefined) {
      const controller = new AbortController()
      const created: SharedCall = {
        controller,
        waiters: 0,
        delivered: false,
        promise: run({ ...options, signal: controller.signal }).finally(() => {
          if (inFlight.get(key) === created) {
            inFlight.delete(key)
          }
        })
      }
      inFlight.set(key, created)
      call = created
    }
    const shared = call
    shared.waiters += 1
    if (signal === undefined) {
      return (shared.promise as Promise<T>).then((value) => {
        if (!shared.delivered) {
          shared.delivered = true
          onDeliver?.(value)
        }
        return value
      })
    }
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        shared.waiters -= 1
        if (shared.waiters === 0) {
          if (inFlight.get(key) === shared) {
            inFlight.delete(key)
          }
          shared.controller.abort()
        }
        resolve(cancelled)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      shared.promise.then(
        (value) => {
          signal.removeEventListener('abort', onAbort)
          if (signal.aborted) {
            return
          }
          if (!shared.delivered) {
            shared.delivered = true
            onDeliver?.(value as T)
          }
          resolve(value as T)
        },
        (err: unknown) => {
          signal.removeEventListener('abort', onAbort)
          if (signal.aborted) {
            return
          }
          reject(err)
        }
      )
    })
  }

  return {
    ...bridge,
    listPairedEnvironments: (options) => {
      if (options?.signal?.aborted) {
        return Promise.resolve([])
      }
      if (cachedEnvs !== null) {
        if (pairedEnvsTtlMs > 0 && now() < cachedEnvs.expiresAt) {
          return Promise.resolve(cachedEnvs.value.map((env) => ({ ...env })))
        }
        cachedEnvs = null
      }
      return share<PairedEnvironment[]>(
        'envs',
        options,
        [],
        (shared) => bridge.listPairedEnvironments(shared),
        (envs) => {
          if (envs.length > 0 && pairedEnvsTtlMs > 0) {
            cachedEnvs = {
              value: envs.map((env) => ({ ...env })),
              expiresAt: now() + pairedEnvsTtlMs
            }
          }
        }
      )
    },
    listRemoteWorkspaces: (env, options) =>
      share<PinsWorkspacesResult>(
        `workspaces:${env.runtimeHostId}`,
        options,
        { workspaces: [], truncated: false, reason: 'cancelled' },
        (shared) => bridge.listRemoteWorkspaces(env, shared)
      )
  }
}

/**
 * No-op `RemoteBridge` for isolated unit tests and checks; never spawns any subprocess.
 */
export const DISABLED_REMOTE_BRIDGE: RemoteBridge = {
  async listPairedEnvironments() {
    return []
  },
  async listRemoteWorkspaces() {
    return { workspaces: [], truncated: false, reason: 'host_unavailable' }
  },
  async listRemoteTerminals() {
    return { terminals: [], truncated: false, reason: 'host_unavailable' }
  },
  async focusRemoteTerminal() {
    return { focused: false, reason: 'host_unavailable' }
  }
}
