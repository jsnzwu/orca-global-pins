// Live workspace, terminal, and agent-session discovery against Orca's worker host API.
import type { HostResult } from 'orca/host'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  MAX_DISPLAY_LABEL_LENGTH,
  MAX_ID_LENGTH,
  MAX_SNAPSHOT_NAME_LENGTH,
  pinTargetKey,
  sanitizePinSnapshot,
  sanitizeSnapshotName,
  shortTargetId,
  type PinSnapshot,
  type PinsCandidatesInput,
  type SessionTarget,
  type TerminalTarget
} from './pins'
import type { LocalTabTitles } from './local-tab-titles'
import {
  isPinReasonCode,
  type AgentActivityState,
  type PinCandidate,
  type PinReasonCode,
  type PinsCandidatesResult,
  type PinsFocusedResult,
  type PinsWorkspacesResult,
  type WorkspaceChoice
} from './protocol'
import {
  containsFilePath,
  parsePairedHostId,
  type PairedEnvironment,
  type RemoteBridge
} from './remote-bridge'

export type DiscoveryOrcaApi = Pick<OrcaWorkerApi, 'api' | 'host'>

export type DiscoveryOptions = {
  remoteBridge?: RemoteBridge
  prefetchedPairedEnvs?: readonly PairedEnvironment[]
  /** Tab-bar titles for local terminals; omitted keeps Host API titles. */
  localTabTitles?: LocalTabTitles
}

export type LiveTerminal = {
  id: string
  /** Sanitized, bounded, non-path tab or pane title; omitted when missing or path-like. */
  title?: string
  /** True when `title` is a tab title differing from the pane title that events report. */
  titleLocked?: true
}

export type LiveVerifiedSession = {
  target: SessionTarget
  terminalId: string
  /** Sanitized, bounded, non-path display label (tab title -> non-generic agent title -> terminal title -> agent title -> agent). */
  label: string
  agent: string
  agentState?: AgentActivityState
  /** True when the label fell back to a generic name rather than a safe host title. */
  fallbackLabel: boolean
  /** True when `label` is a tab title differing from the pane title that events report. */
  titleLocked?: true
}

export type AbsenceProof = {
  terminals: boolean
  sessions: boolean
  unconfirmedIds: ReadonlySet<string>
}

export type WorkspaceDiscoveryStatus =
  | 'resolved'
  | 'missing'
  | 'ambiguous'
  | 'truncated'
  | 'error'

export type WorkspaceTargetsDiscovery = {
  status: WorkspaceDiscoveryStatus
  /** Verified workspace choice when `status === 'resolved'`. */
  workspace: WorkspaceChoice | null
  /** Derived safe snapshot for persisting a new pin when `status === 'resolved'`. */
  snapshot: PinSnapshot | null
  /** Verified live terminals in `terminal.list` order. */
  terminals: LiveTerminal[]
  /** Verified live terminals indexed by `terminalId`. */
  terminalsById: ReadonlyMap<string, LiveTerminal>
  /** Verified, unambiguous live sessions in `agents.list` order. */
  sessions: LiveVerifiedSession[]
  /** Verified live sessions indexed by `pinTargetKey(target)`. */
  sessionsByKey: ReadonlyMap<string, LiveVerifiedSession>
  /** The latest live session of each terminal that runs one, in source row order. */
  sessionsByTerminalId: ReadonlyMap<string, LiveVerifiedSession>
  /** Session target keys (`pinTargetKey`) that appeared ambiguously in `agents.list`. */
  ambiguousSessionKeys: ReadonlySet<string>
  /** Session target keys (`pinTargetKey`) that appeared without a verified live terminal pane. */
  unattachedSessionKeys: ReadonlySet<string>
  /** One terminal candidate per live terminal (those running an agent first), disambiguated. */
  candidates: PinCandidate[]
  /** True when `workspace.list` or `terminal.list` returned `truncated: true`. */
  truncated: boolean
  /** True when `workspace.list` returned `truncated: true`. */
  workspacesTruncated: boolean
  /** True when `terminal.list` returned `truncated: true`. */
  terminalsTruncated: boolean
  /** True when scoped `agents.list({ workspaceId })` is supported on this host. */
  sessionsSupported: boolean
  /** Highest-priority error or partial-lookup reason code, if any. */
  partialReason?: PinReasonCode
  /**
   * Present only on a `resolved` lookup. `terminals`/`sessions` are true when that list was
   * well-formed and complete, so an absent ID is confirmed gone; `unconfirmedIds` holds terminal or
   * session IDs that must never be treated as gone (disconnected, orphaned or mid-move panes).
   */
  absenceProof?: AbsenceProof
  /** Specific reason code when `agents.list` was unsupported or failed. */
  agentsReason?: PinReasonCode
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const VALID_AGENT_STATES: ReadonlySet<string> = new Set<AgentActivityState>([
  'working',
  'blocked',
  'waiting',
  'done'
])
/** Picks a terminal's current session among several rows; an unknown state ranks 0. */
const AGENT_STATE_RANK: Readonly<Record<AgentActivityState, number>> = {
  working: 3,
  waiting: 2,
  blocked: 2,
  done: 1
}

/**
 * Bare default shell, terminal, and agent CLI binary names. When `agents.list` reports a
 * non-generic title (including desktop tab renames), it wins over `terminal.list`'s `paneTitle`;
 * generic or missing agent titles fall back to `terminal.list` and then the agent name.
 */
const GENERIC_TERMINAL_TITLES: ReadonlySet<string> = new Set([
  'bash',
  'zsh',
  'sh',
  'fish',
  'dash',
  'ksh',
  'pwsh',
  'powershell',
  'cmd',
  'wsl',
  'terminal',
  'shell',
  'claude',
  'codex',
  'gemini',
  'aider',
  'antigravity',
  'agy',
  'opencode',
  'copilot',
  'cursor',
  'amp',
  'pi',
  'goose',
  'cline',
  'kiro',
  'kimi',
  'orca',
  'agent',
  'session',
  'command prompt',
  'windows powershell',
  'nushell',
  'nu',
  'ash',
  'csh',
  'tcsh',
  'tmux',
  'screen'
])

function isGenericTerminalTitle(title: string, agent?: string): boolean {
  const normalized = title.trim().toLowerCase().replace(/\.exe$/, '')
  if (normalized.length === 0 || GENERIC_TERMINAL_TITLES.has(normalized)) {
    return true
  }
  if (agent !== undefined) {
    const normalizedAgent = agent.trim().toLowerCase().replace(/\.exe$/, '')
    if (normalizedAgent.length > 0 && normalized === normalizedAgent) {
      return true
    }
  }
  return false
}

/** Drops a title that carries one of `ids`: an ID is not a label, alone or inside prose. */
function idStripper(ids: readonly string[]): (title: string | undefined) => string | undefined {
  const escapedIds = ids.map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const idRe = new RegExp(`(?<![A-Za-z0-9_-])(?:${escapedIds})(?![A-Za-z0-9_-])`, 'i')
  return (title) => (title !== undefined && ids.length > 0 && idRe.test(title) ? undefined : title)
}

function isValidOpaqueId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_ID_LENGTH &&
    value.trim().length > 0 &&
    !CONTROL_CHAR_RE.test(value)
  )
}

function isValidAgentState(value: unknown): value is AgentActivityState {
  return typeof value === 'string' && VALID_AGENT_STATES.has(value)
}

function extractRemoteSessionHandle(
  key: string,
  hostId: string | null,
  workspaceId: string
): string | null {
  try {
    const parsed: unknown = JSON.parse(key)
    if (
      Array.isArray(parsed) &&
      parsed.length === 5 &&
      parsed[0] === 'session' &&
      parsed[1] === hostId &&
      parsed[2] === workspaceId &&
      typeof parsed[3] === 'string' &&
      typeof parsed[4] === 'string'
    ) {
      return parsed[4]
    }
  } catch {
    // Non-JSON key cannot match a pinTargetKey session tuple.
  }
  return null
}

class RemoteAmbiguousSessionKeySet extends Set<string> {
  readonly #hostId: string | null
  readonly #workspaceId: string
  readonly #ambiguousHandles: ReadonlySet<string>

  constructor(hostId: string | null, workspaceId: string, ambiguousHandles: readonly string[]) {
    super()
    this.#hostId = hostId
    this.#workspaceId = workspaceId
    this.#ambiguousHandles = new Set(ambiguousHandles)
  }

  override has(key: string): boolean {
    if (super.has(key)) {
      return true
    }
    if (this.#ambiguousHandles.size === 0) {
      return false
    }
    const handle = extractRemoteSessionHandle(key, this.#hostId, this.#workspaceId)
    return handle !== null && this.#ambiguousHandles.has(handle)
  }
}

class RemoteUncertainSessionKeySet extends Set<string> {
  readonly #hostId: string | null
  readonly #workspaceId: string
  readonly #sessionsByKey: ReadonlyMap<string, LiveVerifiedSession>

  constructor(
    hostId: string | null,
    workspaceId: string,
    sessionsByKey: ReadonlyMap<string, LiveVerifiedSession>
  ) {
    super()
    this.#hostId = hostId
    this.#workspaceId = workspaceId
    this.#sessionsByKey = sessionsByKey
  }

  override has(key: string): boolean {
    if (super.has(key)) {
      return true
    }
    if (this.#sessionsByKey.has(key)) {
      return false
    }
    return extractRemoteSessionHandle(key, this.#hostId, this.#workspaceId) !== null
  }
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

/** A single-segment `/command`; capitalized names such as `/Program Files` are directories. */
const SLASH_COMMAND_RE = /^\/(?!\p{Lu})[\p{L}\p{N}_:-]+$/u
/** Drive, backslash, home, dot-relative and prose-glued paths that `containsFilePath` can miss. */
const LOOSE_PATH_RE =
  /(?<![A-Za-z])[A-Za-z]:[\\/]|\\|~(?!\d+\/)[^\s\\/]*\/|(?<![\w.])\.{1,2}\/|(?<=[^\x00-\x7f])\/[\w.-]+\//u

function isPathWord(word: string): boolean {
  const normalized = word.normalize('NFKC')
  if (containsFilePath(normalized) || LOOSE_PATH_RE.test(normalized)) {
    return true
  }
  // `a/b/c` is a path; dates, URLs and short non-Latin alternations are not.
  const separators = normalized.match(/[\\/]/g)?.length ?? 0
  return (
    separators >= 2 &&
    !normalized.includes('://') &&
    /\p{L}/u.test(normalized) &&
    (separators > 2 || /[A-Za-z]/.test(normalized))
  )
}

/**
 * In-memory display titles only: keeps the prose ahead of the first local path.
 * Returns undefined for a bare path. Persisted names must use the strict `sanitizeSafeLabel`.
 */
function sanitizeDisplayTitle(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const cleaned = sanitizeSnapshotName(value, MAX_DISPLAY_LABEL_LENGTH)
  const words = cleaned.split(' ')
  const commandWords = words.length > 1 && SLASH_COMMAND_RE.test(words[0]!) ? 1 : 0
  const start = words.findIndex((word, i) => i >= commandWords && isPathWord(word))
  if (start === -1) {
    return cleaned || undefined
  }
  // Paths may contain spaces, so nothing after the first path word is safe to keep.
  const word = words[start]!
  const prefix = word
    .slice(0, Math.max(0, word.search(/[~\\/／＼]/)))
    .replace(/[\x21-\x7e！-～]+$/, '')
  if (start === 0 && prefix === '') {
    return undefined
  }
  const title = [...words.slice(0, start), `${prefix}…`].join(' ')
  return /[\p{L}\p{N}]/u.test(title) ? title : undefined
}

function sanitizeWorkspaceChoice(
  row: HostResult<'workspace.list'>['workspaces'][number]
): WorkspaceChoice | null {
  if (!row || typeof row !== 'object' || !isValidOpaqueId(row.id)) {
    return null
  }
  let hostId: string | null
  if (row.hostId === null || row.hostId === undefined) {
    hostId = null
  } else if (isValidOpaqueId(row.hostId)) {
    hostId = row.hostId
  } else {
    return null
  }

  const safeName = sanitizeSafeLabel(row.name, MAX_SNAPSHOT_NAME_LENGTH)
  const safeProject = sanitizeSafeLabel(row.project, MAX_SNAPSHOT_NAME_LENGTH)
  const safeBranch = sanitizeSafeLabel(row.branch, MAX_SNAPSHOT_NAME_LENGTH)
  const shortId = shortTargetId(row.id)
  const fallbackName = safeBranch ?? (shortId.length > 0 ? `Workspace ${shortId}` : 'workspace')

  const snapshot = sanitizePinSnapshot(
    {
      workspaceName: safeName,
      projectName: safeProject
    },
    fallbackName
  )

  const choice: WorkspaceChoice = {
    hostId,
    workspaceId: row.id,
    workspaceName: snapshot.workspaceName
  }
  if (snapshot.projectName !== undefined) {
    choice.projectName = snapshot.projectName
  }
  if (hostId !== null) {
    const safeHostLabel = sanitizeSafeLabel(hostId, MAX_SNAPSHOT_NAME_LENGTH)
    if (safeHostLabel !== undefined) {
      choice.hostLabel = safeHostLabel
    }
  }
  if (row.kind === 'worktree' || row.kind === 'folder') {
    choice.kind = row.kind
  }
  return choice
}

function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name?: unknown }).name === 'AbortError'
  )
}

function readErrorCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code
    if (typeof code === 'string') {
      return code
    }
  }
  return undefined
}

/**
 * Returns true only when `agents.list` is offered by the host AND the host API
 * supports the scoped `{ workspaceId }` parameter (Host API >= 1.10).
 */
export function supportsScopedAgentsList(orca: DiscoveryOrcaApi): boolean {
  if (!orca.host.has('agents.list')) {
    return false
  }
  const { major, minor } = orca.api
  return major > 1 || (major === 1 && minor >= 10)
}

/**
 * Maps Orca host errors and abort errors to stable, non-localized `PinReasonCode` values.
 * Never inspects or propagates raw error messages that could contain file paths or private data.
 */
export function mapHostErrorToReasonCode(err: unknown): PinReasonCode {
  if (isAbortError(err)) {
    return 'cancelled'
  }
  const code = readErrorCode(err)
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
    case 'unavailable':
    case 'unknown_method':
    case 'host_unavailable':
      return 'host_unavailable'
    case 'cancelled':
      return 'cancelled'
    case 'too_large':
    case 'size_limit_exceeded':
      return 'size_limit_exceeded'
    case 'invalid_params':
      return 'invalid_params'
    default:
      if (code !== undefined && isPinReasonCode(code)) {
        return code
      }
      return 'action_failed'
  }
}

function workspaceTupleKey(hostId: string | null, workspaceId: string): string {
  return JSON.stringify([hostId, workspaceId])
}

async function resolvePairedEnvironments(
  remoteBridge: RemoteBridge,
  signal?: AbortSignal,
  prefetched?: readonly PairedEnvironment[]
): Promise<readonly PairedEnvironment[]> {
  if (prefetched !== undefined) {
    return prefetched
  }
  if (signal?.aborted) {
    return []
  }
  try {
    return await remoteBridge.listPairedEnvironments(signal ? { signal } : undefined)
  } catch {
    return []
  }
}

/** Upper bound on concurrent paired-server or per-workspace lookups started by one request. */
export const MAX_CONCURRENT_LOOKUPS = 4

/** Maps `items` through `fn` with at most `limit` calls in flight, preserving input order. */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  async function lane(): Promise<void> {
    while (next < items.length) {
      const index = next++
      results[index] = await fn(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane))
  return results
}

type PairedInventory = {
  envs: readonly PairedEnvironment[]
  results: (PinsWorkspacesResult | undefined)[]
}

async function listPairedInventory(
  remoteBridge: RemoteBridge,
  signal?: AbortSignal,
  prefetched?: readonly PairedEnvironment[]
): Promise<PairedInventory> {
  const envs = await resolvePairedEnvironments(remoteBridge, signal, prefetched)
  const hostIdCounts = new Map<string, number>()
  for (const env of envs) {
    hostIdCounts.set(env.runtimeHostId, (hostIdCounts.get(env.runtimeHostId) ?? 0) + 1)
  }
  const uniqueEnvs = envs.filter(
    (env) => hostIdCounts.get(env.runtimeHostId) === 1 && env.ambiguous !== true
  )
  const results = await mapConcurrent(uniqueEnvs, MAX_CONCURRENT_LOOKUPS, async (env) => {
    if (signal?.aborted) {
      return undefined
    }
    try {
      return await remoteBridge.listRemoteWorkspaces(env, signal ? { signal } : undefined)
    } catch {
      // Graceful degradation: remote CLI errors never fail primary Host API discovery.
      return undefined
    }
  })
  return { envs: uniqueEnvs, results }
}

/**
 * Lists reachable workspaces across all hosts without switching focus or leaking file paths.
 * Host API results remain primary for local and connected SSH hosts; when `remoteBridge` is
 * supplied, paired remote Orca Server workspaces (`runtime:<envId>`) are fetched concurrently
 * with the Host API, then merged and deduplicated after the Host API rows, degrading gracefully
 * if the CLI is unavailable or a paired server fails.
 */
export async function listWorkspaces(
  orca: DiscoveryOrcaApi,
  signal?: AbortSignal,
  options?: DiscoveryOptions
): Promise<PinsWorkspacesResult> {
  if (signal?.aborted) {
    return { workspaces: [], truncated: false, reason: 'cancelled' }
  }
  if (!orca.host.has('workspace.list')) {
    return { workspaces: [], truncated: false, reason: 'host_unavailable' }
  }

  const pairedInventory =
    options?.remoteBridge !== undefined
      ? listPairedInventory(options.remoteBridge, signal, options.prefetchedPairedEnvs)
      : undefined
  // A Host API failure returns before the paired lookup settles; never leave it unhandled.
  pairedInventory?.catch(() => undefined)

  try {
    const result = signal
      ? await orca.host.call('workspace.list', undefined, { signal })
      : await orca.host.call('workspace.list')

    if (signal?.aborted) {
      return { workspaces: [], truncated: false, reason: 'cancelled' }
    }

    const rawWorkspaces = Array.isArray(result?.workspaces) ? result.workspaces : []
    const workspaces: WorkspaceChoice[] = []
    const seenKeys = new Set<string>()
    for (const row of rawWorkspaces) {
      const choice = sanitizeWorkspaceChoice(row)
      if (choice !== null) {
        // Preserve duplicate Host API rows so exact `(hostId, workspaceId)` ambiguity checks in
        // discovery and focus never collapse conflicting rows into a false unique match; only
        // merged CLI remote results deduplicate against `seenKeys`.
        seenKeys.add(workspaceTupleKey(choice.hostId, choice.workspaceId))
        workspaces.push(choice)
      }
    }

    // A missing required `truncated` flag cannot establish that the list is complete.
    let truncated = typeof result?.truncated === 'boolean' ? result.truncated : true

    if (pairedInventory !== undefined) {
      const { envs: pairedEnvs, results: remoteResults } = await pairedInventory
      if (signal?.aborted) {
        return { workspaces: [], truncated: false, reason: 'cancelled' }
      }

      const envByHostId = new Map<string, PairedEnvironment>()
      for (const env of pairedEnvs) {
        envByHostId.set(env.runtimeHostId, env)
      }

      // Enrich Host API rows matching a paired server with the friendly host name (e.g. `remote-box`).
      for (let i = 0; i < workspaces.length; i++) {
        const current = workspaces[i]!
        if (current.hostId !== null) {
          const matchedEnv = envByHostId.get(current.hostId)
          if (
            matchedEnv !== undefined &&
            (current.hostLabel === undefined || current.hostLabel === current.hostId)
          ) {
            workspaces[i] = { ...current, hostLabel: matchedEnv.name }
          }
        }
      }

      for (const remoteResult of remoteResults) {
        if (remoteResult === undefined) {
          continue
        }
        if (remoteResult.truncated) {
          truncated = true
        }
        for (const remoteWorkspace of remoteResult.workspaces) {
          const key = workspaceTupleKey(remoteWorkspace.hostId, remoteWorkspace.workspaceId)
          if (!seenKeys.has(key)) {
            seenKeys.add(key)
            workspaces.push(remoteWorkspace)
          }
        }
      }
    }

    return truncated
      ? { workspaces, truncated: true, reason: 'truncated_lookup' }
      : { workspaces, truncated: false }
  } catch (err) {
    return {
      workspaces: [],
      truncated: false,
      reason: signal?.aborted ? 'cancelled' : mapHostErrorToReasonCode(err)
    }
  }
}

export function buildEmptyDiscovery(params: {
  status: WorkspaceDiscoveryStatus
  sessionsSupported: boolean
  truncated?: boolean
  workspacesTruncated?: boolean
  terminalsTruncated?: boolean
  partialReason?: PinReasonCode
  workspace?: WorkspaceChoice | null
  snapshot?: PinSnapshot | null
}): WorkspaceTargetsDiscovery {
  return {
    status: params.status,
    workspace: params.workspace ?? null,
    snapshot: params.snapshot ?? null,
    terminals: [],
    terminalsById: new Map(),
    sessions: [],
    sessionsByKey: new Map(),
    sessionsByTerminalId: new Map(),
    ambiguousSessionKeys: new Set(),
    unattachedSessionKeys: new Set(),
    candidates: [],
    truncated: Boolean(params.truncated),
    workspacesTruncated: Boolean(params.workspacesTruncated),
    terminalsTruncated: Boolean(params.terminalsTruncated),
    sessionsSupported: params.sessionsSupported,
    ...(params.partialReason ? { partialReason: params.partialReason } : {})
  }
}

function buildCandidatesWithDisambiguators(
  hostId: string | null,
  workspaceId: string,
  sessionsByTerminalId: ReadonlyMap<string, LiveVerifiedSession>,
  terminals: readonly LiveTerminal[]
): PinCandidate[] {
  type DraftCandidate = {
    candidate: PinCandidate
    fallbackLabel: boolean
    shortId: string
  }

  const drafts: DraftCandidate[] = []
  const addDraft = (
    terminalId: string,
    label: string,
    fallbackLabel: boolean,
    titleLocked?: true
  ): PinCandidate => {
    const target: TerminalTarget = { kind: 'terminal', hostId, workspaceId, terminalId }
    const candidate: PinCandidate = { target, kind: 'terminal', label }
    if (titleLocked) {
      candidate.titleLocked = true
    }
    drafts.push({ candidate, fallbackLabel, shortId: shortTargetId(terminalId) })
    return candidate
  }

  for (const [terminalId, session] of sessionsByTerminalId) {
    const candidate = addDraft(terminalId, session.label, session.fallbackLabel, session.titleLocked)
    candidate.agent = session.agent
    if (session.agentState !== undefined) {
      candidate.agentState = session.agentState
    }
  }

  for (const terminal of terminals) {
    if (!sessionsByTerminalId.has(terminal.id)) {
      addDraft(
        terminal.id,
        terminal.title ?? 'Terminal',
        terminal.title === undefined,
        terminal.titleLocked
      )
    }
  }

  const labelCounts = new Map<string, number>()
  for (const draft of drafts) {
    const key = draft.candidate.label.toLowerCase()
    labelCounts.set(key, (labelCounts.get(key) ?? 0) + 1)
  }

  return drafts.map(({ candidate, fallbackLabel, shortId }) => {
    const collides = (labelCounts.get(candidate.label.toLowerCase()) ?? 0) > 1
    if ((collides || fallbackLabel) && shortId.length > 0) {
      return { ...candidate, disambiguator: shortId }
    }
    return candidate
  })
}

/**
 * Resolves one workspace uniquely across hosts, lists its live terminals, and (only on Host API >= 1.10)
 * queries scoped `agents.list({ workspaceId })` to build verified session/terminal lookup tables and candidates.
 *
 * Reusable across `pins.candidates` (Wave 2B), `pins.list`/`pins.add` (Wave 3 ITM-4), and `pins.focus` (Wave 3 ITM-5).
 */
export async function discoverWorkspaceTargets(
  orca: DiscoveryOrcaApi,
  input: PinsCandidatesInput,
  signal?: AbortSignal,
  prefetchedWorkspaces?: PinsWorkspacesResult,
  options?: DiscoveryOptions
): Promise<WorkspaceTargetsDiscovery> {
  let sessionsSupported = supportsScopedAgentsList(orca)

  if (signal?.aborted) {
    return buildEmptyDiscovery({
      status: 'error',
      sessionsSupported,
      partialReason: 'cancelled'
    })
  }

  // A known local/SSH target resolves against the Host API catalog alone: Host API terminal and
  // agent lookups cannot reach CLI-only paired workspaces, while Host API duplicates stay ambiguous.
  const pairedTarget = parsePairedHostId(input.hostId) !== null
  const pairedEnvs =
    options?.remoteBridge !== undefined && pairedTarget
      ? await resolvePairedEnvironments(options.remoteBridge, signal, options.prefetchedPairedEnvs)
      : undefined

  if (signal?.aborted) {
    return buildEmptyDiscovery({
      status: 'error',
      sessionsSupported,
      partialReason: 'cancelled'
    })
  }

  // Reject duplicate/ambiguous paired environments immediately before querying `workspace.list`,
  // so host workspace errors or empty catalogs cannot mask `ambiguous_target`.
  if (pairedTarget && pairedEnvs !== undefined) {
    const matchedInputEnvs = pairedEnvs.filter((env) => env.runtimeHostId === input.hostId)
    if (matchedInputEnvs.length > 1 || matchedInputEnvs.some((env) => env.ambiguous === true)) {
      return buildEmptyDiscovery({
        status: 'ambiguous',
        sessionsSupported: true,
        partialReason: 'ambiguous_target'
      })
    }
  }

  const workspacesResult =
    prefetchedWorkspaces ??
    (await listWorkspaces(
      orca,
      signal,
      pairedTarget && options?.remoteBridge !== undefined
        ? { remoteBridge: options.remoteBridge, prefetchedPairedEnvs: pairedEnvs }
        : undefined
    ))

  if (signal?.aborted) {
    return buildEmptyDiscovery({
      status: 'error',
      sessionsSupported,
      partialReason: 'cancelled'
    })
  }

  const workspacesTruncated = workspacesResult.truncated
  if (workspacesResult.reason !== undefined && workspacesResult.reason !== 'truncated_lookup') {
    return buildEmptyDiscovery({
      status: 'error',
      sessionsSupported,
      truncated: workspacesTruncated,
      workspacesTruncated,
      partialReason: workspacesResult.reason
    })
  }

  // Match exact `{ hostId, workspaceId }` first, and verify `workspaceId` is unique across hosts
  // because `terminal.list` and `agents.list` take only `workspaceId`.
  const exactMatches = workspacesResult.workspaces.filter(
    (w) => w.workspaceId === input.workspaceId && w.hostId === input.hostId
  )
  const idMatches = workspacesResult.workspaces.filter((w) => w.workspaceId === input.workspaceId)

  if (exactMatches.length > 1 || (exactMatches.length === 1 && idMatches.length > 1)) {
    return buildEmptyDiscovery({
      status: 'ambiguous',
      sessionsSupported,
      truncated: workspacesTruncated,
      workspacesTruncated,
      partialReason: 'ambiguous_target'
    })
  }

  if (exactMatches.length === 0) {
    if (parsePairedHostId(input.hostId) !== null && pairedEnvs !== undefined) {
      const matchedInputEnvs = pairedEnvs.filter((env) => env.runtimeHostId === input.hostId)
      if (matchedInputEnvs.length > 1 || matchedInputEnvs.some((env) => env.ambiguous === true)) {
        return buildEmptyDiscovery({
          status: 'ambiguous',
          sessionsSupported: true,
          truncated: workspacesTruncated,
          workspacesTruncated,
          partialReason: 'ambiguous_target'
        })
      }
    }
    if (workspacesTruncated) {
      return buildEmptyDiscovery({
        status: 'truncated',
        sessionsSupported,
        truncated: true,
        workspacesTruncated: true,
        partialReason: 'truncated_lookup'
      })
    }
    return buildEmptyDiscovery({
      status: 'missing',
      sessionsSupported,
      partialReason: 'workspace_missing'
    })
  }

  const workspace = exactMatches[0]!
  const snapshot: PinSnapshot = workspace.projectName
    ? { workspaceName: workspace.workspaceName, projectName: workspace.projectName }
    : { workspaceName: workspace.workspaceName }

  if (signal?.aborted) {
    return buildEmptyDiscovery({
      status: 'error',
      sessionsSupported,
      truncated: workspacesTruncated,
      workspacesTruncated,
      workspace,
      snapshot,
      partialReason: 'cancelled'
    })
  }

  // Paired remote Orca Server (`runtime:<envId>`) discovery via the injected CLI bridge.
  if (parsePairedHostId(workspace.hostId) !== null && options?.remoteBridge !== undefined) {
    const matchedEnvs = pairedEnvs?.filter((env) => env.runtimeHostId === workspace.hostId) ?? []
    if (matchedEnvs.length > 1 || matchedEnvs.some((env) => env.ambiguous === true)) {
      return buildEmptyDiscovery({
        status: 'ambiguous',
        sessionsSupported: true,
        truncated: workspacesTruncated,
        workspacesTruncated,
        workspace,
        snapshot,
        partialReason: 'ambiguous_target'
      })
    }
    const matchedEnv = matchedEnvs[0]
    if (matchedEnv !== undefined) {
      const remoteResult = await options.remoteBridge.listRemoteTerminals(
        matchedEnv,
        workspace.workspaceId,
        signal ? { signal } : undefined
      )
      if (signal?.aborted) {
        return buildEmptyDiscovery({
          status: 'error',
          sessionsSupported: true,
          truncated: workspacesTruncated,
          workspacesTruncated,
          workspace,
          snapshot,
          partialReason: 'cancelled'
        })
      }
      const hasAmbiguousHandles = (remoteResult.ambiguousHandles?.length ?? 0) > 0
      const hasPartialUncertainty = remoteResult.partialUncertainty === true
      const terminalsTruncated =
        remoteResult.truncated || hasAmbiguousHandles || hasPartialUncertainty
      const truncated = workspacesTruncated || terminalsTruncated
      if (remoteResult.reason !== undefined && remoteResult.reason !== 'truncated_lookup') {
        return buildEmptyDiscovery({
          status: 'error',
          sessionsSupported: true,
          truncated,
          workspacesTruncated,
          terminalsTruncated,
          workspace,
          snapshot,
          partialReason: remoteResult.reason
        })
      }

      const terminals: LiveTerminal[] = []
      const terminalsById = new Map<string, LiveTerminal>()
      const sessions: LiveVerifiedSession[] = []
      const sessionsByKey = new Map<string, LiveVerifiedSession>()
      const sessionsByTerminalId = new Map<string, LiveVerifiedSession>()
      const remoteAmbiguousSessionKeys = new RemoteAmbiguousSessionKeySet(
        workspace.hostId,
        workspace.workspaceId,
        remoteResult.ambiguousHandles ?? []
      )
      for (const pair of remoteResult.ambiguousSessions ?? []) {
        remoteAmbiguousSessionKeys.add(
          pinTargetKey({
            kind: 'session',
            hostId: workspace.hostId,
            workspaceId: workspace.workspaceId,
            agent: pair.agentIdentity,
            sessionId: pair.handle
          })
        )
      }

      let remoteComplete =
        remoteResult.complete === true && !truncated && !hasAmbiguousHandles && !hasPartialUncertainty
      for (const row of remoteResult.terminals) {
        if (!isValidOpaqueId(row.handle)) {
          remoteComplete = false
          continue
        }
        if (terminalsById.has(row.handle)) {
          continue
        }
        const resolvedTitle = row.title ?? row.paneTitle
        const liveTerminal: LiveTerminal =
          resolvedTitle !== undefined ? { id: row.handle, title: resolvedTitle } : { id: row.handle }
        terminals.push(liveTerminal)
        terminalsById.set(liveTerminal.id, liveTerminal)

        if (isValidOpaqueId(row.agentIdentity) && !containsFilePath(row.agentIdentity)) {
          const safeAgentLabel =
            sanitizeSafeLabel(row.agentIdentity, MAX_DISPLAY_LABEL_LENGTH) ?? 'Agent'
          const target: SessionTarget = {
            kind: 'session',
            hostId: workspace.hostId,
            workspaceId: workspace.workspaceId,
            agent: row.agentIdentity,
            sessionId: row.handle
          }
          const key = pinTargetKey(target)
          if (!sessionsByKey.has(key)) {
            const verifiedSession: LiveVerifiedSession = {
              target,
              terminalId: row.handle,
              label: resolvedTitle ?? safeAgentLabel,
              agent: safeAgentLabel,
              fallbackLabel: resolvedTitle === undefined
            }
            sessions.push(verifiedSession)
            sessionsByKey.set(key, verifiedSession)
            sessionsByTerminalId.set(row.handle, verifiedSession)
          }
        }
      }

      const candidates = buildCandidatesWithDisambiguators(
        workspace.hostId,
        workspace.workspaceId,
        sessionsByTerminalId,
        terminals
      )
      const partialReason: PinReasonCode | undefined = hasAmbiguousHandles
        ? 'ambiguous_target'
        : truncated
          ? 'truncated_lookup'
          : undefined

      const remoteUnconfirmed = new Set<string>([
        ...(remoteResult.unconfirmedHandles ?? []),
        ...(remoteResult.ambiguousHandles ?? [])
      ])
      const unattachedSessionKeys: ReadonlySet<string> =
        hasPartialUncertainty || remoteResult.truncated
          ? new RemoteUncertainSessionKeySet(workspace.hostId, workspace.workspaceId, sessionsByKey)
          : new Set()

      return {
        status: 'resolved',
        workspace,
        snapshot,
        terminals,
        terminalsById,
        sessions,
        sessionsByKey,
        sessionsByTerminalId,
        ambiguousSessionKeys: remoteAmbiguousSessionKeys,
        unattachedSessionKeys,
        candidates,
        truncated,
        workspacesTruncated,
        terminalsTruncated,
        sessionsSupported: true,
        ...(partialReason ? { partialReason } : {}),
        absenceProof: {
          terminals: remoteComplete,
          sessions: remoteComplete,
          unconfirmedIds: remoteUnconfirmed
        }
      }
    }
  }

  if (!orca.host.has('terminal.list')) {
    return buildEmptyDiscovery({
      status: 'error',
      sessionsSupported,
      truncated: workspacesTruncated,
      workspacesTruncated,
      workspace,
      snapshot,
      partialReason: 'host_unavailable'
    })
  }

  type CallOutcome<T> = { ok: true; value: T } | { ok: false; err: unknown }
  async function captureCall<T>(fn: () => Promise<T>): Promise<CallOutcome<T>> {
    try {
      return { ok: true, value: await fn() }
    } catch (err: unknown) {
      return { ok: false, err }
    }
  }

  const terminalPromise = captureCall(() =>
    signal
      ? orca.host.call('terminal.list', { workspaceId: workspace.workspaceId }, { signal })
      : orca.host.call('terminal.list', { workspaceId: workspace.workspaceId })
  )

  // Run scoped `agents.list({ workspaceId })` in parallel with `terminal.list` on Host API >= 1.10;
  // on API < 1.10 (or when absent), never call unscoped `agents.list` or substitute focused agents.
  const agentsPromise: Promise<CallOutcome<HostResult<'agents.list'>>> | undefined =
    sessionsSupported
      ? captureCall(() =>
          signal
            ? orca.host.call('agents.list', { workspaceId: workspace.workspaceId }, { signal })
            : orca.host.call('agents.list', { workspaceId: workspace.workspaceId })
        )
      : undefined

  const tabTitlesPromise =
    parsePairedHostId(workspace.hostId) === null
      ? options?.localTabTitles?.read(signal)
      : undefined

  const [terminalsOutcome, agentsOutcome, tabTitles] = await Promise.all([
    terminalPromise,
    agentsPromise ?? Promise.resolve(undefined),
    tabTitlesPromise
  ])

  if (!terminalsOutcome.ok) {
    return buildEmptyDiscovery({
      status: 'error',
      sessionsSupported,
      truncated: workspacesTruncated,
      workspacesTruncated,
      workspace,
      snapshot,
      partialReason: signal?.aborted ? 'cancelled' : mapHostErrorToReasonCode(terminalsOutcome.err)
    })
  }
  const terminalsResult = terminalsOutcome.value

  if (signal?.aborted) {
    return buildEmptyDiscovery({
      status: 'error',
      sessionsSupported,
      truncated: workspacesTruncated,
      workspacesTruncated,
      workspace,
      snapshot,
      partialReason: 'cancelled'
    })
  }

  const terminalsTruncated = Boolean(terminalsResult?.truncated)
  const truncated = workspacesTruncated || terminalsTruncated
  // A paired runtime host without a matched paired environment is not reliably reachable here.
  // The required `truncated` flag must be present: a missing flag cannot prove the list is complete.
  let terminalsComplete =
    Array.isArray(terminalsResult?.terminals) &&
    typeof terminalsResult?.truncated === 'boolean' &&
    parsePairedHostId(workspace.hostId) === null
  const rawTerminals = Array.isArray(terminalsResult?.terminals) ? terminalsResult.terminals : []
  const terminals: LiveTerminal[] = []
  const terminalsById = new Map<string, LiveTerminal>()
  const paneTitles = new Map<string, string | undefined>()
  const usableTabTitles = new Map<string, string>()
  const workspaceNames = new Set(
    [workspace.workspaceName, workspace.projectName].map((name) => name?.toLowerCase())
  )

  for (const row of rawTerminals) {
    if (!row || typeof row !== 'object' || !isValidOpaqueId(row.id)) {
      terminalsComplete = false
      continue
    }
    if (terminalsById.has(row.id)) {
      continue
    }
    const paneTitle = sanitizeDisplayTitle(row.title)
    let tabTitle = idStripper([row.id])(sanitizeDisplayTitle(tabTitles?.get(row.id)))
    // Default and workspace-name tab titles say less than the pane title can.
    if (
      tabTitle !== undefined &&
      (isGenericTerminalTitle(tabTitle) ||
        /^terminal \d+$/i.test(tabTitle) ||
        workspaceNames.has(tabTitle.toLowerCase()))
    ) {
      tabTitle = undefined
    }
    const title = tabTitle ?? paneTitle
    const terminal: LiveTerminal = title !== undefined ? { id: row.id, title } : { id: row.id }
    if (tabTitle !== undefined) {
      usableTabTitles.set(row.id, tabTitle)
      if (tabTitle !== paneTitle) {
        terminal.titleLocked = true
      }
    }
    paneTitles.set(row.id, paneTitle)
    terminals.push(terminal)
    terminalsById.set(terminal.id, terminal)
  }

  const sessions: LiveVerifiedSession[] = []
  const sessionsByKey = new Map<string, LiveVerifiedSession>()
  const sessionsByTerminalId = new Map<string, LiveVerifiedSession>()
  const terminalSessionRanks = new Map<string, { state: number; startedAt: number }>()
  const ambiguousSessionKeys = new Set<string>()
  const unattachedSessionKeys = new Set<string>()
  const unconfirmedIds = new Set<string>()
  let sessionsComplete = false
  let agentsReason: PinReasonCode | undefined

  if (!sessionsSupported || agentsOutcome === undefined) {
    agentsReason = 'sessions_unsupported'
  } else if (!agentsOutcome.ok) {
    const err = agentsOutcome.err
    if (signal?.aborted) {
      return buildEmptyDiscovery({
        status: 'error',
        sessionsSupported,
        truncated,
        workspacesTruncated,
        terminalsTruncated,
        workspace,
        snapshot,
        partialReason: 'cancelled'
      })
    }
    const errCode = readErrorCode(err)
    if (errCode === 'unknown_method') {
      sessionsSupported = false
      agentsReason = 'sessions_unsupported'
    } else {
      const mapped = mapHostErrorToReasonCode(err)
      if (mapped === 'cancelled') {
        return buildEmptyDiscovery({
          status: 'error',
          sessionsSupported,
          truncated,
          workspacesTruncated,
          terminalsTruncated,
          workspace,
          snapshot,
          partialReason: 'cancelled'
        })
      }
      agentsReason = mapped
    }
  } else {
    const agentsResult = agentsOutcome.value
    const rawAgents = Array.isArray(agentsResult?.agents) ? agentsResult.agents : []
    sessionsComplete = Array.isArray(agentsResult?.agents)

    // Count occurrences of every identifiable `(agent, sessionId)` first so duplicates are detected
    // regardless of row ordering.
    const sessionKeyCounts = new Map<string, number>()
    for (const row of rawAgents) {
      if (!row || typeof row !== 'object') {
        continue
      }
      if (!isValidOpaqueId(row.agent) || !isValidOpaqueId(row.sessionId)) {
        continue
      }
      const key = pinTargetKey({
        kind: 'session',
        hostId: workspace.hostId,
        workspaceId: workspace.workspaceId,
        agent: row.agent,
        sessionId: row.sessionId
      })
      sessionKeyCounts.set(key, (sessionKeyCounts.get(key) ?? 0) + 1)
    }

    for (const row of rawAgents) {
      if (!row || typeof row !== 'object') {
        sessionsComplete = false
        continue
      }
      if (!isValidOpaqueId(row.agent) || !isValidOpaqueId(row.sessionId)) {
        sessionsComplete = false
        continue
      }
      const target: SessionTarget = {
        kind: 'session',
        hostId: workspace.hostId,
        workspaceId: workspace.workspaceId,
        agent: row.agent,
        sessionId: row.sessionId
      }
      const key = pinTargetKey(target)
      const duplicated = (sessionKeyCounts.get(key) ?? 0) > 1
      if (duplicated) {
        ambiguousSessionKeys.add(key)
      }

      if (!isValidOpaqueId(row.terminalId) || !terminalsById.has(row.terminalId)) {
        if (duplicated) {
          continue
        }
        unattachedSessionKeys.add(key)
        // Only an explicit `terminalId: null` proves "no live pane"; a missing field or an unknown
        // pane ID (possibly a move between the two lookups) is never proof.
        if (row.terminalId !== null) {
          unconfirmedIds.add(row.sessionId)
        }
        continue
      }

      const withoutId = idStripper(
        [row.sessionId, row.terminalId].flatMap((id) =>
          typeof id === 'string' && id.length > 0 ? [id] : []
        )
      )
      const safeAgentName = sanitizeSafeLabel(row.agent, MAX_DISPLAY_LABEL_LENGTH) ?? 'Agent'
      const safeAgentTitle = withoutId(sanitizeDisplayTitle(row.title))
      const paneTitle = withoutId(paneTitles.get(row.terminalId))
      const descriptive = (title: string | undefined): string | undefined =>
        title !== undefined && !isGenericTerminalTitle(title, safeAgentName) ? title : undefined
      const tabTitle = descriptive(withoutId(usableTabTitles.get(row.terminalId)))
      // The tab-bar title wins. Without it: desktop tab renames update `agents.list` `row.title`
      // immediately while `terminal.list` prefers stale `paneTitle`, so prioritize any sanitized
      // non-generic agent title.
      const resolvedTitle =
        tabTitle ??
        descriptive(safeAgentTitle) ??
        descriptive(paneTitle) ??
        descriptive(withoutId(sanitizeDisplayTitle(row.task?.title))) ??
        paneTitle ??
        safeAgentTitle
      const label = resolvedTitle ?? safeAgentName
      const fallbackLabel = resolvedTitle === undefined

      const verifiedSession: LiveVerifiedSession = {
        target,
        terminalId: row.terminalId,
        label,
        agent: safeAgentName,
        fallbackLabel
      }
      if (tabTitle !== undefined && tabTitle !== paneTitle) {
        verifiedSession.titleLocked = true
      }
      if (isValidAgentState(row.state)) {
        verifiedSession.agentState = row.state
      }

      // A terminal pin shows whatever runs there now, so duplicated session keys still compete.
      const rank = {
        state: verifiedSession.agentState ? AGENT_STATE_RANK[verifiedSession.agentState] : 0,
        startedAt: Number.isFinite(row.stateStartedAt) ? row.stateStartedAt : -Infinity
      }
      const best = terminalSessionRanks.get(row.terminalId)
      if (
        best === undefined ||
        rank.state > best.state ||
        (rank.state === best.state && rank.startedAt > best.startedAt)
      ) {
        terminalSessionRanks.set(row.terminalId, rank)
        // Re-insert so iteration follows the order of the chosen rows.
        sessionsByTerminalId.delete(row.terminalId)
        sessionsByTerminalId.set(row.terminalId, verifiedSession)
      }

      if (!duplicated) {
        sessions.push(verifiedSession)
        sessionsByKey.set(key, verifiedSession)
      }
    }
  }

  const candidates = buildCandidatesWithDisambiguators(
    workspace.hostId,
    workspace.workspaceId,
    sessionsByTerminalId,
    terminals
  )

  const partialReason: PinReasonCode | undefined =
    agentsReason ?? (truncated ? 'truncated_lookup' : undefined)

  return {
    status: 'resolved',
    workspace,
    snapshot,
    terminals,
    terminalsById,
    sessions,
    sessionsByKey,
    sessionsByTerminalId,
    ambiguousSessionKeys,
    unattachedSessionKeys,
    candidates,
    truncated,
    workspacesTruncated,
    terminalsTruncated,
    sessionsSupported,
    ...(partialReason ? { partialReason } : {}),
    ...(agentsReason ? { agentsReason } : {}),
    absenceProof: {
      terminals: terminalsComplete && !truncated,
      sessions: sessionsComplete && agentsReason === undefined,
      unconfirmedIds
    }
  }
}

function markPinnedCandidates(
  discovery: WorkspaceTargetsDiscovery,
  pinnedTargetKeys?: ReadonlySet<string>
): PinCandidate[] {
  const { candidates, workspace } = discovery
  if (!pinnedTargetKeys || pinnedTargetKeys.size === 0 || workspace === null) {
    return candidates
  }
  // A paired legacy session pin's ID is its terminal handle, whichever agent it recorded.
  const pinnedHandles = new Map<string, string>()
  if (parsePairedHostId(workspace.hostId) !== null) {
    for (const key of pinnedTargetKeys) {
      const handle = extractRemoteSessionHandle(key, workspace.hostId, workspace.workspaceId)
      if (handle !== null) {
        pinnedHandles.set(handle, key)
      }
    }
  }
  return candidates.map((candidate) => {
    const { target } = candidate
    if (target.kind !== 'terminal') {
      return candidate
    }
    if (pinnedTargetKeys.has(pinTargetKey(target))) {
      return { ...candidate, alreadyPinned: true }
    }
    const session = discovery.sessionsByTerminalId.get(target.terminalId)
    const sessionKey = session === undefined ? undefined : pinTargetKey(session.target)
    const pinnedKey =
      sessionKey !== undefined && pinnedTargetKeys.has(sessionKey)
        ? sessionKey
        : pinnedHandles.get(target.terminalId)
    return pinnedKey === undefined ? candidate : { ...candidate, alreadyPinned: true, pinnedKey }
  })
}

/**
 * Lists eligible live terminal candidates for one workspace,
 * optionally marking targets already saved in `pinnedTargetKeys`.
 */
export async function listCandidates(
  orca: DiscoveryOrcaApi,
  input: PinsCandidatesInput,
  pinnedTargetKeys?: ReadonlySet<string>,
  signal?: AbortSignal,
  options?: DiscoveryOptions
): Promise<PinsCandidatesResult> {
  const discovery = await discoverWorkspaceTargets(orca, input, signal, undefined, options)

  return {
    candidates: markPinnedCandidates(discovery, pinnedTargetKeys),
    truncated: discovery.truncated,
    sessionsSupported: discovery.sessionsSupported,
    ...(discovery.partialReason ? { partialReason: discovery.partialReason } : {})
  }
}

function matchesWorkspaceIdComponent(workspaceListId: string, contextWorkspaceId: string): boolean {
  return (
    workspaceListId.endsWith(`:${contextWorkspaceId}`) ||
    workspaceListId.startsWith(`${contextWorkspaceId}::`)
  )
}

async function probeWorkspacesForTerminals(
  orca: DiscoveryOrcaApi,
  workspaces: readonly WorkspaceChoice[],
  contextTerminalIds: ReadonlySet<string>,
  signal?: AbortSignal
): Promise<
  | { status: 'resolved'; workspace: WorkspaceChoice }
  | { status: 'ambiguous' }
  | { status: 'none' }
  | { status: 'cancelled' }
> {
  let matched: WorkspaceChoice | null = null

  for (const workspace of workspaces) {
    if (signal?.aborted) {
      return { status: 'cancelled' }
    }
    try {
      const result = signal
        ? await orca.host.call('terminal.list', { workspaceId: workspace.workspaceId }, { signal })
        : await orca.host.call('terminal.list', { workspaceId: workspace.workspaceId })
      if (signal?.aborted) {
        return { status: 'cancelled' }
      }
      const terminals = Array.isArray(result?.terminals) ? result.terminals : []
      const hasOverlap = terminals.some(
        (row) =>
          row &&
          typeof row === 'object' &&
          isValidOpaqueId(row.id) &&
          contextTerminalIds.has(row.id)
      )
      if (hasOverlap) {
        if (matched !== null) {
          return { status: 'ambiguous' }
        }
        matched = workspace
      }
    } catch (err) {
      if (signal?.aborted || mapHostErrorToReasonCode(err) === 'cancelled') {
        return { status: 'cancelled' }
      }
      // Skip unrelated workspace errors while probing for the focused workspace's terminals.
    }
  }

  return matched !== null ? { status: 'resolved', workspace: matched } : { status: 'none' }
}

/**
 * Resolves the currently focused workspace from `workspace.readContext` against `workspace.list`
 * and returns its verified live terminal candidates without leaking raw paths or guessing.
 *
 * Resolution order:
 * 1. Exact `workspaceId` match in `workspace.list`.
 * 2. Delimited ID component (`:<id>` or `<id>::`) verified via `terminal.list` when live terminals exist
 *    (or unique non-truncated match when no terminals are open).
 * 3. Live `context.terminals[].id` overlap across `workspace.list` when unambiguous.
 */
export async function discoverFocusedCandidates(
  orca: DiscoveryOrcaApi,
  pinnedTargetKeys?: ReadonlySet<string>,
  signal?: AbortSignal,
  options?: DiscoveryOptions
): Promise<PinsFocusedResult> {
  const sessionsSupported = supportsScopedAgentsList(orca)
  const empty = (
    overrides?: Partial<Pick<PinsFocusedResult, 'truncated' | 'sessionsSupported' | 'partialReason'>>
  ): PinsFocusedResult => ({
    workspace: null,
    candidates: [],
    truncated: overrides?.truncated ?? false,
    sessionsSupported: overrides?.sessionsSupported ?? sessionsSupported,
    ...(overrides?.partialReason ? { partialReason: overrides.partialReason } : {})
  })

  if (signal?.aborted) {
    return empty({ partialReason: 'cancelled' })
  }
  if (!orca.host.has('workspace.readContext')) {
    return empty()
  }

  let context: HostResult<'workspace.readContext'>
  try {
    context = signal
      ? await orca.host.call('workspace.readContext', undefined, { signal })
      : await orca.host.call('workspace.readContext')
  } catch (err) {
    if (signal?.aborted) {
      return empty({ partialReason: 'cancelled' })
    }
    if (readErrorCode(err) === 'unknown_method') {
      return empty()
    }
    return empty({ partialReason: mapHostErrorToReasonCode(err) })
  }

  if (signal?.aborted) {
    return empty({ partialReason: 'cancelled' })
  }
  if (!context || typeof context !== 'object') {
    return empty()
  }

  const pairedEnvs =
    options?.remoteBridge !== undefined
      ? await resolvePairedEnvironments(options.remoteBridge, signal, options.prefetchedPairedEnvs)
      : undefined
  if (signal?.aborted) {
    return empty({ partialReason: 'cancelled' })
  }
  const effectiveOptions: DiscoveryOptions | undefined =
    options?.remoteBridge !== undefined
      ? { ...options, prefetchedPairedEnvs: pairedEnvs }
      : options

  const workspacesResult = await listWorkspaces(orca, signal, effectiveOptions)
  if (signal?.aborted) {
    return empty({ partialReason: 'cancelled' })
  }
  if (workspacesResult.reason !== undefined && workspacesResult.reason !== 'truncated_lookup') {
    return empty({
      truncated: workspacesResult.truncated,
      partialReason: workspacesResult.reason
    })
  }

  const contextWorkspaceId = isValidOpaqueId(context.workspaceId) ? context.workspaceId : undefined
  const contextTerminalIds = new Set<string>()
  if (Array.isArray(context.terminals)) {
    for (const row of context.terminals) {
      if (row && typeof row === 'object' && isValidOpaqueId(row.id)) {
        contextTerminalIds.add(row.id)
      }
    }
  }

  let resolvedWorkspace: WorkspaceChoice | null = null

  if (contextWorkspaceId !== undefined) {
    const exactMatches = workspacesResult.workspaces.filter(
      (workspace) => workspace.workspaceId === contextWorkspaceId
    )
    if (exactMatches.length > 1) {
      return empty({
        truncated: workspacesResult.truncated,
        partialReason: 'ambiguous_target'
      })
    }
    if (exactMatches.length === 1) {
      resolvedWorkspace = exactMatches[0]!
    }
  }

  if (resolvedWorkspace === null) {
    const componentMatches =
      contextWorkspaceId !== undefined
        ? workspacesResult.workspaces.filter((workspace) =>
            matchesWorkspaceIdComponent(workspace.workspaceId, contextWorkspaceId)
          )
        : []

    if (contextTerminalIds.size > 0 && orca.host.has('terminal.list')) {
      if (componentMatches.length > 0) {
        const probe = await probeWorkspacesForTerminals(
          orca,
          componentMatches,
          contextTerminalIds,
          signal
        )
        if (probe.status === 'cancelled') {
          return empty({ truncated: workspacesResult.truncated, partialReason: 'cancelled' })
        }
        if (probe.status === 'ambiguous') {
          return empty({
            truncated: workspacesResult.truncated,
            partialReason: 'ambiguous_target'
          })
        }
        if (probe.status === 'resolved') {
          resolvedWorkspace = probe.workspace
        }
      }

      if (resolvedWorkspace === null) {
        const probedSet = new Set(componentMatches)
        const remaining =
          probedSet.size > 0
            ? workspacesResult.workspaces.filter((workspace) => !probedSet.has(workspace))
            : workspacesResult.workspaces
        const probe = await probeWorkspacesForTerminals(
          orca,
          remaining,
          contextTerminalIds,
          signal
        )
        if (probe.status === 'cancelled') {
          return empty({ truncated: workspacesResult.truncated, partialReason: 'cancelled' })
        }
        if (probe.status === 'ambiguous') {
          return empty({
            truncated: workspacesResult.truncated,
            partialReason: 'ambiguous_target'
          })
        }
        if (probe.status === 'resolved') {
          resolvedWorkspace = probe.workspace
        }
      }
    } else if (componentMatches.length > 1) {
      return empty({
        truncated: workspacesResult.truncated,
        partialReason: 'ambiguous_target'
      })
    } else if (componentMatches.length === 1 && !workspacesResult.truncated) {
      resolvedWorkspace = componentMatches[0]!
    }
  }

  if (resolvedWorkspace === null) {
    return empty({
      truncated: workspacesResult.truncated,
      ...(workspacesResult.truncated ? { partialReason: 'truncated_lookup' } : {})
    })
  }

  const discovery = await discoverWorkspaceTargets(
    orca,
    { hostId: resolvedWorkspace.hostId, workspaceId: resolvedWorkspace.workspaceId },
    signal,
    workspacesResult,
    effectiveOptions
  )

  if (discovery.status !== 'resolved' || discovery.workspace === null) {
    return empty({
      truncated: discovery.truncated,
      sessionsSupported: discovery.sessionsSupported,
      ...(discovery.partialReason ? { partialReason: discovery.partialReason } : {})
    })
  }

  return {
    workspace: discovery.workspace,
    candidates: markPinnedCandidates(discovery, pinnedTargetKeys),
    truncated: discovery.truncated,
    sessionsSupported: discovery.sessionsSupported,
    ...(discovery.partialReason ? { partialReason: discovery.partialReason } : {})
  }
}
