// Verified-only terminal focus handler for Global Pins.
import type { HostResult } from 'orca/host'
import {
  listWorkspaces,
  mapHostErrorToReasonCode,
  supportsScopedAgentsList,
  type DiscoveryOptions,
  type DiscoveryOrcaApi
} from './discovery'
import {
  createInvalidParamsError,
  MAX_ID_LENGTH,
  samePinTarget,
  validatePinsFocusInput,
  type PinTarget
} from './pins'
import type { PinsFocusResult } from './protocol'
import { parsePairedHostId, type PairedEnvironment, type RemoteBridge } from './remote-bridge'
import type { PinsStore } from './store'

export type FocusOrcaApi = DiscoveryOrcaApi
export type FocusPinsStore = Pick<PinsStore, 'read'>

type CallOutcome<T> = { ok: true; value: T } | { ok: false; err: unknown }

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/

function isValidOpaqueId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_ID_LENGTH &&
    value.trim().length > 0 &&
    !CONTROL_CHAR_RE.test(value)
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

async function captureCall<T>(fn: () => Promise<T>): Promise<CallOutcome<T>> {
  try {
    return { ok: true, value: await fn() }
  } catch (err: unknown) {
    return { ok: false, err }
  }
}

async function focusPairedRemoteTarget(
  target: PinTarget,
  remoteBridge: RemoteBridge,
  signal?: AbortSignal,
  prefetchedPairedEnvs?: readonly PairedEnvironment[]
): Promise<PinsFocusResult | null> {
  let pairedEnvs: readonly PairedEnvironment[]
  try {
    pairedEnvs =
      prefetchedPairedEnvs ??
      (await remoteBridge.listPairedEnvironments(signal ? { signal } : undefined))
  } catch {
    pairedEnvs = []
  }
  if (signal?.aborted) {
    return { focused: false, reason: 'cancelled' }
  }

  const matchedEnvs = pairedEnvs.filter((env) => env.runtimeHostId === target.hostId)
  if (matchedEnvs.length > 1 || matchedEnvs.some((env) => env.ambiguous === true)) {
    return { focused: false, reason: 'ambiguous_target' }
  }
  const matchedEnv = matchedEnvs[0]
  if (matchedEnv === undefined) {
    // Absent from CLI paired-environment inventory (e.g., CLI unavailable or Host-API-only runtime
    // workspace): let the caller fall through to exact Host API verification matching discovery.
    return null
  }

  let remoteResult
  try {
    remoteResult = await remoteBridge.listRemoteTerminals(
      matchedEnv,
      target.workspaceId,
      signal ? { signal } : undefined
    )
  } catch (err) {
    return {
      focused: false,
      reason: signal?.aborted ? 'cancelled' : mapHostErrorToReasonCode(err)
    }
  }
  if (signal?.aborted) {
    return { focused: false, reason: 'cancelled' }
  }
  if (remoteResult.reason !== undefined && remoteResult.reason !== 'truncated_lookup') {
    return { focused: false, reason: remoteResult.reason }
  }

  // `listRemoteTerminals` already enforces exact `worktreeId`, valid handle, `connected !== false`,
  // `orphaned !== true`, and duplicate-handle ambiguity detection; verify ambiguity and the exact
  // target handle here before switching. A session ID is its terminal handle, and the pin follows
  // that tab whichever agent (if any) runs there now.
  const targetHandle = target.kind === 'session' ? target.sessionId : target.terminalId
  if (remoteResult.ambiguousHandles?.includes(targetHandle)) {
    return { focused: false, reason: 'ambiguous_target' }
  }
  const matches = remoteResult.terminals.filter(
    (row) => isValidOpaqueId(row.handle) && row.handle === targetHandle
  )

  if (matches.length > 1) {
    return { focused: false, reason: 'ambiguous_target' }
  }
  const verified = matches[0]
  if (verified === undefined) {
    return {
      focused: false,
      reason:
        remoteResult.truncated || remoteResult.partialUncertainty === true
          ? 'truncated_lookup'
          : 'not_found'
    }
  }

  if (signal?.aborted) {
    return { focused: false, reason: 'cancelled' }
  }

  try {
    return await remoteBridge.focusRemoteTerminal(
      matchedEnv,
      verified.handle,
      signal ? { signal } : undefined
    )
  } catch (err) {
    return {
      focused: false,
      reason: signal?.aborted ? 'cancelled' : mapHostErrorToReasonCode(err)
    }
  }
}

/**
 * Revalidates one saved pin target afresh and requests Orca to focus its exact verified live
 * terminal pane at most once. Never focuses unsaved targets, opens workspaces, launches or
 * resumes processes, substitutes title matches, retries unconfirmed focus, or mutates storage.
 */
export async function handlePinsFocus(
  orca: FocusOrcaApi,
  store: FocusPinsStore,
  input: unknown,
  signal?: AbortSignal,
  options?: DiscoveryOptions
): Promise<PinsFocusResult> {
  const validated = validatePinsFocusInput(input)
  if (!validated.ok) {
    throw createInvalidParamsError(validated.message)
  }
  const { target } = validated.value

  if (signal?.aborted) {
    return { focused: false, reason: 'cancelled' }
  }

  const isPairedTarget =
    parsePairedHostId(target.hostId) !== null && options?.remoteBridge !== undefined

  if (!isPairedTarget && !orca.host.has('terminal.focus')) {
    return { focused: false, reason: 'focus_unsupported' }
  }

  const readResult = await store.read()
  if (signal?.aborted) {
    return { focused: false, reason: 'cancelled' }
  }
  if (!readResult.ok) {
    return { focused: false, reason: readResult.reason }
  }

  const isSaved = readResult.envelope.pins.some((pin) => samePinTarget(pin.target, target))
  if (!isSaved) {
    return { focused: false, reason: 'not_saved' }
  }

  if (isPairedTarget && options?.remoteBridge !== undefined) {
    const remoteOutcome = await focusPairedRemoteTarget(
      target,
      options.remoteBridge,
      signal,
      options.prefetchedPairedEnvs
    )
    if (remoteOutcome !== null) {
      return remoteOutcome
    }
    if (!orca.host.has('terminal.focus')) {
      return { focused: false, reason: 'focus_unsupported' }
    }
  }

  if (target.kind === 'session' && !supportsScopedAgentsList(orca)) {
    return { focused: false, reason: 'sessions_unsupported' }
  }

  if (!orca.host.has('workspace.list')) {
    return { focused: false, reason: 'host_unavailable' }
  }

  // Local and SSH targets verify through the Host API only (never calling remoteBridge).
  // Match the workspace ID and recorded host first before issuing workspace-scoped reads,
  // then run `terminal.list` and (for session pins only) `agents.list` in parallel.
  const workspacesResult = await listWorkspaces(orca, signal)
  if (signal?.aborted) {
    return { focused: false, reason: 'cancelled' }
  }

  if (workspacesResult.reason !== undefined && workspacesResult.reason !== 'truncated_lookup') {
    return { focused: false, reason: workspacesResult.reason }
  }

  const exactMatches = workspacesResult.workspaces.filter(
    (w) => w.workspaceId === target.workspaceId && w.hostId === target.hostId
  )
  const idMatches = workspacesResult.workspaces.filter((w) => w.workspaceId === target.workspaceId)
  if (exactMatches.length > 1 || (exactMatches.length === 1 && idMatches.length > 1)) {
    return { focused: false, reason: 'ambiguous_target' }
  }
  if (exactMatches.length === 0) {
    return {
      focused: false,
      reason: workspacesResult.truncated ? 'truncated_lookup' : 'workspace_missing'
    }
  }

  if (!orca.host.has('terminal.list')) {
    return { focused: false, reason: 'host_unavailable' }
  }

  const terminalPromise = captureCall(() =>
    signal
      ? orca.host.call('terminal.list', { workspaceId: target.workspaceId }, { signal })
      : orca.host.call('terminal.list', { workspaceId: target.workspaceId })
  )
  const agentsPromise: Promise<CallOutcome<HostResult<'agents.list'>> | undefined> =
    target.kind === 'session'
      ? captureCall(() =>
          signal
            ? orca.host.call('agents.list', { workspaceId: target.workspaceId }, { signal })
            : orca.host.call('agents.list', { workspaceId: target.workspaceId })
        )
      : Promise.resolve(undefined)

  const [terminalsOutcome, agentsOutcome] = await Promise.all([terminalPromise, agentsPromise])
  if (signal?.aborted) {
    return { focused: false, reason: 'cancelled' }
  }

  if (!terminalsOutcome.ok) {
    return {
      focused: false,
      reason: signal?.aborted ? 'cancelled' : mapHostErrorToReasonCode(terminalsOutcome.err)
    }
  }

  const rawTerminals = Array.isArray(terminalsOutcome.value?.terminals)
    ? terminalsOutcome.value.terminals
    : []
  const liveTerminalIds = new Set<string>()
  for (const row of rawTerminals) {
    if (row && typeof row === 'object' && isValidOpaqueId(row.id)) {
      liveTerminalIds.add(row.id)
    }
  }
  const terminalsTruncated = Boolean(terminalsOutcome.value?.truncated)

  let verifiedTerminalId: string
  if (target.kind === 'terminal') {
    if (!liveTerminalIds.has(target.terminalId)) {
      return {
        focused: false,
        reason: terminalsTruncated ? 'truncated_lookup' : 'not_found'
      }
    }
    verifiedTerminalId = target.terminalId
  } else if (parsePairedHostId(target.hostId) !== null && liveTerminalIds.has(target.sessionId)) {
    // A paired session ID is its terminal handle, as `pins.list` resolves it.
    verifiedTerminalId = target.sessionId
  } else {
    if (agentsOutcome === undefined) {
      return { focused: false, reason: 'sessions_unsupported' }
    }
    if (!agentsOutcome.ok) {
      if (readErrorCode(agentsOutcome.err) === 'unknown_method') {
        return { focused: false, reason: 'sessions_unsupported' }
      }
      return {
        focused: false,
        reason: signal?.aborted ? 'cancelled' : mapHostErrorToReasonCode(agentsOutcome.err)
      }
    }

    const rawAgents = Array.isArray(agentsOutcome.value?.agents) ? agentsOutcome.value.agents : []
    let matchCount = 0
    let matchedTerminalId: unknown
    for (const row of rawAgents) {
      if (
        row &&
        typeof row === 'object' &&
        row.agent === target.agent &&
        row.sessionId === target.sessionId
      ) {
        matchCount += 1
        matchedTerminalId = row.terminalId
      }
    }
    if (matchCount > 1) {
      return { focused: false, reason: 'ambiguous_target' }
    }
    if (matchCount === 0) {
      return { focused: false, reason: 'not_found' }
    }
    if (!isValidOpaqueId(matchedTerminalId) || !liveTerminalIds.has(matchedTerminalId)) {
      return {
        focused: false,
        reason: terminalsTruncated ? 'truncated_lookup' : 'no_live_terminal'
      }
    }
    verifiedTerminalId = matchedTerminalId
  }

  if (signal?.aborted) {
    return { focused: false, reason: 'cancelled' }
  }

  if (!orca.host.has('terminal.focus')) {
    return { focused: false, reason: 'focus_unsupported' }
  }

  try {
    const result = signal
      ? await orca.host.call('terminal.focus', { terminalId: verifiedTerminalId }, { signal })
      : await orca.host.call('terminal.focus', { terminalId: verifiedTerminalId })

    if (result?.focused === true) {
      return { focused: true }
    }
    if (signal?.aborted) {
      return { focused: false, reason: 'cancelled' }
    }
    return { focused: false, reason: 'focus_not_confirmed' }
  } catch (err) {
    if (signal?.aborted) {
      return { focused: false, reason: 'cancelled' }
    }
    if (readErrorCode(err) === 'unknown_method') {
      return { focused: false, reason: 'focus_unsupported' }
    }
    return { focused: false, reason: mapHostErrorToReasonCode(err) }
  }
}
