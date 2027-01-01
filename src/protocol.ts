// The panel <-> worker contract, declared once: src/panel.ts and worker modules
// all import the same types from here.

import type {
  EnvelopeErrorCode,
  PinRecord,
  PinSnapshot,
  PinTarget,
  PinTargetKind,
  PinsAddInput,
  PinsCandidatesInput,
  PinsEnvelopeV1,
  PinsFocusInput,
  PinsPruneInput,
  PinsRemoveInput,
  PinsReorderInput,
  PinsTargetInput,
  SessionTarget,
  TerminalTarget
} from './pins'

export type {
  EnvelopeErrorCode,
  PinRecord,
  PinSnapshot,
  PinTarget,
  PinTargetKind,
  PinsAddInput,
  PinsCandidatesInput,
  PinsEnvelopeV1,
  PinsFocusInput,
  PinsPruneInput,
  PinsRemoveInput,
  PinsReorderInput,
  PinsTargetInput,
  SessionTarget,
  TerminalTarget
}

/**
 * Stable, non-localized reason codes returned by the worker and mapped to localized
 * explanations in the panel. Never embed raw paths or private host data in replies.
 */
export const PIN_REASON_CODES = [
  'invalid_params',
  'not_saved',
  'not_found',
  'workspace_missing',
  'no_live_terminal',
  'ambiguous_target',
  'truncated_lookup',
  'sessions_unsupported',
  'focus_unsupported',
  'focus_not_confirmed',
  'permission_denied',
  'timeout',
  'rate_limited',
  'host_unavailable',
  'corrupt_storage',
  'unsupported_version',
  'size_limit_exceeded',
  'cancelled',
  'action_failed'
] as const

export type PinReasonCode = (typeof PIN_REASON_CODES)[number]

const PIN_REASON_CODE_SET: ReadonlySet<string> = new Set(PIN_REASON_CODES)

export function isPinReasonCode(value: unknown): value is PinReasonCode {
  return typeof value === 'string' && PIN_REASON_CODE_SET.has(value)
}

/** Live resolution status of a saved pin. Only `'available'` enables one-click jump. */
export type PinAvailability = 'available' | 'unavailable' | 'unverified'

/** Live agent activity state mirrored from Orca's `agents.list`. */
export type AgentActivityState = 'working' | 'blocked' | 'waiting' | 'done'

/** One saved pin enriched with live display context and current availability. */
export type PinListItem = {
  target: PinTarget
  snapshot: PinSnapshot
  /** Safe bounded display label (never a raw path or full session ID). */
  label: string
  /** Current workspace name when resolved, otherwise `snapshot.workspaceName`. */
  workspaceName: string
  /** Current project name when resolved, otherwise `snapshot.projectName`. */
  projectName?: string
  /** Safe host label when known (for example `'local'` or host identifier). */
  hostLabel?: string
  /** Short distinguishing identifier shown when names collide or are missing. */
  disambiguator?: string
  availability: PinAvailability
  /** Present when `availability` is `'unavailable'` or `'unverified'`. */
  reason?: PinReasonCode
  /** Agent currently running in the pinned terminal; omitted for a plain shell. */
  agent?: string
  /** Live state of that agent when known. */
  agentState?: AgentActivityState
  /** Set on a local-scope reply for a paired-server pin whose live status was not looked up. */
  pending?: true
  /**
   * Set on a full-lookup reply when a complete, reliable lookup of a reachable workspace proves
   * the saved target is gone. The pin stays saved; the panel may offer to delete it.
   */
  confirmedGone?: true
  /** Set when `label` is a tab-bar title that pane-title events must not replace. */
  titleLocked?: true
}

/** Discovery health metadata accompanying `pins.list`. */
export type PinsDiscoveryStatus = {
  /** True when `workspace.list` or any `terminal.list` call was truncated. */
  truncated: boolean
  /** True when scoped `agents.list({ workspaceId })` is supported (Host API >= 1.10). */
  sessionsSupported: boolean
  /** True when `terminal.focus` is offered by this host. */
  focusSupported: boolean
  /** Non-fatal discovery error/warning while saved pins remain readable. */
  reason?: PinReasonCode
}

export type PinsListResult = {
  revision: number
  pins: PinListItem[]
  discoveryStatus?: PinsDiscoveryStatus
  /** Set when stored pins cannot be validated (`corrupt_storage` or `unsupported_version`). */
  storageError?: PinReasonCode
  /** Set on a local-scope reply: paired-server data was not looked up; a full request supplies it. */
  remotePending?: true
}

/** One workspace choice returned by `pins.workspaces` without activating it. */
export type WorkspaceChoice = {
  hostId: string | null
  workspaceId: string
  workspaceName: string
  projectName?: string
  hostLabel?: string
  kind?: 'worktree' | 'folder'
}

export type PinsWorkspacesResult = {
  workspaces: WorkspaceChoice[]
  truncated: boolean
  /** Optional error or partial-lookup reason code. */
  reason?: PinReasonCode
  /** Set on a local-scope reply: paired-server workspaces were not looked up. */
  remotePending?: true
}

/** One verified, pinnable live terminal inside a selected workspace. */
export type PinCandidate = {
  target: PinTarget
  kind: PinTargetKind
  /** Safe bounded display label (never a raw path or full session ID). */
  label: string
  /** Set when `label` is a tab-bar title that pane-title events must not replace. */
  titleLocked?: true
  /** Agent currently running in the terminal (for example `'claude'`, `'codex'`). */
  agent?: string
  /** Live state of that agent when known. */
  agentState?: AgentActivityState
  /** Short distinguishing identifier when labels collide or a title is missing. */
  disambiguator?: string
  /** True when this terminal, or a legacy session pin resolving to it, is already saved. */
  alreadyPinned?: boolean
  /** Key of the saved legacy session pin covering this terminal, when the terminal itself is not saved. */
  pinnedKey?: string
}

export type PinsCandidatesResult = {
  candidates: PinCandidate[]
  truncated: boolean
  sessionsSupported: boolean
  /** Reason code when lookup was partial, truncated, denied, or unsupported (< API 1.10). */
  partialReason?: PinReasonCode
}

export type PinsFocusedResult = {
  /** Verified currently focused workspace, or `null` when none is focused or resolvable. */
  workspace: WorkspaceChoice | null
  /** Live terminal candidates for the focused workspace (terminals running an agent first). */
  candidates: PinCandidate[]
  /** True when `workspace.list` or `terminal.list` was truncated. */
  truncated: boolean
  /** True when scoped `agents.list({ workspaceId })` is supported (Host API >= 1.10). */
  sessionsSupported: boolean
  /** Reason code when lookup was partial, truncated, ambiguous, denied, or unsupported. */
  partialReason?: PinReasonCode
  /** Set on a local-scope reply: paired-server workspaces were not looked up. */
  remotePending?: true
}

/**
 * Optional input of `pins.list`, `pins.workspaces` and `pins.focused`. `scope: 'local'` answers
 * from this machine only (Host API and local tab titles; no paired-server CLI, no `confirmedGone`
 * flags); no input is a full lookup.
 */
export type PinsScopeInput = { scope: 'local' }

export type PinsAddResult = {
  revision: number
  added: boolean
  /** Set when the add was refused or failed without mutating saved pins. */
  reason?: PinReasonCode
}

export type PinsRemoveResult = {
  revision: number
  removed: boolean
  /** Set when the removal was refused or failed without mutating saved pins. */
  reason?: PinReasonCode
}

export type PinsReorderResult = {
  revision: number
  reordered: boolean
  /** Set when the reorder was refused or failed without mutating saved pins. */
  reason?: PinReasonCode
}

export type PinsMutationResult = PinsAddResult | PinsRemoveResult | PinsReorderResult

export type PinsFocusResult =
  | { focused: true }
  | { focused: false; reason: PinReasonCode }

export type PinsChangedEvent = {
  revision: number
}

declare module 'orca' {
  interface PluginRequests {
    /** Lists saved pins in stored order, enriched with live display context and availability. */
    'pins.list': { input: PinsScopeInput | undefined; output: PinsListResult }
    /** Lists reachable workspaces across hosts without switching focus. */
    'pins.workspaces': { input: PinsScopeInput | undefined; output: PinsWorkspacesResult }
    /** Lists eligible live terminal candidates for one workspace. */
    'pins.candidates': { input: PinsCandidatesInput; output: PinsCandidatesResult }
    /** Resolves the currently focused workspace and its live candidates without changing focus. */
    'pins.focused': { input: PinsScopeInput | undefined; output: PinsFocusedResult }
    /** Validates against live candidates and appends one target (duplicate is a no-op). */
    'pins.add': { input: PinsAddInput; output: PinsAddResult }
    /** Removes one target by identity without requiring liveness (absent is a no-op). */
    'pins.remove': { input: PinsRemoveInput; output: PinsRemoveResult }
    /**
     * Removes the listed user-confirmed targets in one commit, only while the stored revision
     * still equals `revision`; otherwise nothing changes and `removed` is false.
     */
    'pins.prune': { input: PinsPruneInput; output: PinsRemoveResult }
    /**
     * Moves one saved target to `toIndex` in one commit, only while the stored revision
     * still equals `revision`; otherwise nothing changes and `reordered` is false.
     */
    'pins.reorder': { input: PinsReorderInput; output: PinsReorderResult }
    /** Revalidates one saved pin and asks Orca to focus its verified live terminal pane. */
    'pins.focus': { input: PinsFocusInput; output: PinsFocusResult }
  }
  interface PluginPanelEvents {
    /** Posted to every open panel after a committed pin membership or order change. */
    'pins.changed': PinsChangedEvent
  }
}
