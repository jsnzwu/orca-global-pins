import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import type { HostApi, HostApiVersion, HostMethodFor, HostResult, JsonValue } from 'orca/host'
import { handlePinsFocus, type FocusOrcaApi, type FocusPinsStore } from './focus'
import { PIN_STORAGE_KEY, PINS_SCHEMA_VERSION, type PinRecord, type PinTarget } from './pins'
import type { PinsFocusResult } from './protocol'
import {
  createCliRemoteBridge,
  type CliRunner,
  type PairedEnvironment,
  type RemoteBridge,
  type RemoteTerminalsResult
} from './remote-bridge'
import { createPinsStore } from './store'
import * as workerMain from './worker'

type MockFocusHandlers = {
  'workspace.list'?: (
    params?: unknown,
    signal?: AbortSignal
  ) => HostResult<'workspace.list'> | Promise<HostResult<'workspace.list'>>
  'terminal.list'?: (
    params: { workspaceId: string },
    signal?: AbortSignal
  ) => HostResult<'terminal.list'> | Promise<HostResult<'terminal.list'>>
  'agents.list'?: (
    params?: { workspaceId?: string },
    signal?: AbortSignal
  ) => HostResult<'agents.list'> | Promise<HostResult<'agents.list'>>
  'terminal.focus'?: (
    params: { terminalId: string },
    signal?: AbortSignal
  ) => HostResult<'terminal.focus'> | Promise<HostResult<'terminal.focus'>>
}

function makeStoredPins(pins: readonly PinRecord[], revision: number = 1): JsonValue {
  return {
    version: PINS_SCHEMA_VERSION,
    revision,
    pins: pins.map((pin) => ({
      target:
        pin.target.kind === 'session'
          ? {
              kind: 'session',
              hostId: pin.target.hostId,
              workspaceId: pin.target.workspaceId,
              agent: pin.target.agent,
              sessionId: pin.target.sessionId
            }
          : {
              kind: 'terminal',
              hostId: pin.target.hostId,
              workspaceId: pin.target.workspaceId,
              terminalId: pin.target.terminalId
            },
      snapshot:
        pin.snapshot.projectName !== undefined
          ? { workspaceName: pin.snapshot.workspaceName, projectName: pin.snapshot.projectName }
          : { workspaceName: pin.snapshot.workspaceName }
    }))
  }
}

function makeFakeFocusOrca(options: {
  api?: HostApiVersion
  methods?: readonly string[]
  handlers?: MockFocusHandlers
}): {
  orca: FocusOrcaApi
  calls: { method: string; params: unknown; hasSignal: boolean }[]
} {
  const api = options.api ?? { major: 1, minor: 10 }
  const available = new Set(
    options.methods ?? ['workspace.list', 'terminal.list', 'agents.list', 'terminal.focus']
  )
  const handlers = options.handlers ?? {}
  const calls: { method: string; params: unknown; hasSignal: boolean }[] = []

  const host: HostApi<'worker'> = {
    has(method: string): boolean {
      return available.has(method)
    },
    async call<M extends HostMethodFor<'worker'>>(method: M, ...args: unknown[]): Promise<HostResult<M>> {
      const params = args[0]
      const callOpts = args[1] as { signal?: AbortSignal } | undefined
      calls.push({ method, params, hasSignal: Boolean(callOpts?.signal) })
      if (!available.has(method)) {
        throw hostError('unknown_method', `Method ${method} is not supported`)
      }
      const handler = handlers[method as keyof MockFocusHandlers] as
        | ((p: unknown, s?: AbortSignal) => unknown)
        | undefined
      if (!handler) {
        throw hostError('action_failed', `No mock handler for ${method}`)
      }
      return (await handler(params, callOpts?.signal)) as HostResult<M>
    }
  }

  return { orca: { api, host }, calls }
}

function makeInMemoryStore(rawValue: JsonValue | null): FocusPinsStore {
  return createPinsStore({
    async get() {
      return rawValue
    },
    async set() {
      throw new Error('pins.focus must never write to storage')
    }
  })
}

const SESSION_TARGET: PinTarget = {
  kind: 'session',
  hostId: 'local',
  workspaceId: 'ws-1',
  agent: 'claude',
  sessionId: 'sess-alpha-1111'
}

const TERMINAL_TARGET: PinTarget = {
  kind: 'terminal',
  hostId: 'local',
  workspaceId: 'ws-1',
  terminalId: 'term-1'
}

const NULL_HOST_TERMINAL_TARGET: PinTarget = {
  kind: 'terminal',
  hostId: null,
  workspaceId: 'ws-folder-1',
  terminalId: 'term-folder-1'
}

test('saved session moved from T1 to T2 while T1 runs another agent focuses only T2 once and never opens workspace or launches', async () => {
  const initialPins = makeStoredPins([
    { target: SESSION_TARGET, snapshot: { workspaceName: 'feat/global-pins', projectName: 'orca-global-pins' } }
  ])

  const host = mockHost({
    storage: { [PIN_STORAGE_KEY]: initialPins },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'feat/global-pins',
            project: 'orca-global-pins',
            path: '/Users/alice/dev/orca-global-pins',
            branch: 'feat/global-pins',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'terminal.list': {
        terminals: [
          { id: 'term-1', title: 'Moved Claude Session' },
          { id: 'term-2', title: 'Renamed Pane' }
        ],
        truncated: false
      },
      'agents.list': {
        agents: [
          // T1 now runs a completely different agent/session
          {
            terminalId: 'term-1',
            title: 'Moved Claude Session',
            agent: 'codex',
            state: 'working',
            stateStartedAt: 1000,
            sessionId: 'sess-other-9999'
          },
          // Saved session S moved to T2
          {
            terminalId: 'term-2',
            title: 'Renamed Pane',
            agent: 'claude',
            state: 'waiting',
            stateStartedAt: 2000,
            sessionId: 'sess-alpha-1111'
          }
        ]
      },
      'terminal.focus': { focused: true }
    }
  })

  const worker = await mountWorker(workerMain, { host })
  const result = await worker.request('pins.focus', { target: SESSION_TARGET })

  assert.deepEqual(result, { focused: true })
  assert.deepEqual(host.callsOf('terminal.focus'), [{ terminalId: 'term-2' }])
  assert.deepEqual(host.callsOf('workspace.open'), [])
  assert.deepEqual(host.callsOf('agent.launch'), [])
  assert.deepEqual(host.callsOf('agent.resume'), [])
  assert.deepEqual(host.callsOf('terminal.create'), [])
  assert.deepEqual(worker.refusals, [])
  assert.deepEqual(worker.posts, [])
  assert.deepEqual(host.data().storage[PIN_STORAGE_KEY], initialPins)

  await worker.deactivate()
})

test('saved terminal pin on T1 whose running command/agent changed focuses exact T1 once, including on API 1.9 and when agent:read is denied', async () => {
  const initialPins = makeStoredPins([
    { target: TERMINAL_TARGET, snapshot: { workspaceName: 'feat/global-pins', projectName: 'orca-global-pins' } },
    { target: SESSION_TARGET, snapshot: { workspaceName: 'feat/global-pins', projectName: 'orca-global-pins' } }
  ])

  // 1) Normal API 1.10 with changed agent running on term-1
  const host = mockHost({
    storage: { [PIN_STORAGE_KEY]: initialPins },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'feat/global-pins',
            project: 'orca-global-pins',
            path: '/Users/alice/dev/orca-global-pins',
            branch: 'feat/global-pins',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'terminal.list': {
        terminals: [{ id: 'term-1', title: 'Changed Command' }],
        truncated: false
      },
      'agents.list': {
        agents: [
          {
            terminalId: 'term-1',
            title: 'Different Agent',
            agent: 'codex',
            state: 'working',
            stateStartedAt: 3000,
            sessionId: 'sess-new-agent'
          }
        ]
      },
      'terminal.focus': { focused: true }
    }
  })

  const worker = await mountWorker(workerMain, { host })
  const res = await worker.request('pins.focus', { target: TERMINAL_TARGET })
  assert.deepEqual(res, { focused: true })
  assert.deepEqual(host.callsOf('terminal.focus'), [{ terminalId: 'term-1' }])
  assert.deepEqual(host.callsOf('workspace.open'), [])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()

  // 2) Host API 1.9 (sessionsSupported: false) -> terminal pin still works, session pin reports sessions_unsupported, zero agents.list calls
  const { orca: orca19, calls: calls19 } = makeFakeFocusOrca({
    api: { major: 1, minor: 9 },
    handlers: {
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'feat/global-pins',
            project: 'orca-global-pins',
            path: '/Users/alice/dev/orca-global-pins',
            branch: 'feat/global-pins',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'terminal.list': () => ({
        terminals: [{ id: 'term-1', title: 'Shell' }],
        truncated: false
      }),
      'agents.list': () => {
        throw new Error('agents.list must not be called on Host API 1.9')
      },
      'terminal.focus': () => ({ focused: true })
    }
  })

  const store19 = makeInMemoryStore(initialPins)
  const term19 = await handlePinsFocus(orca19, store19, { target: TERMINAL_TARGET })
  assert.deepEqual(term19, { focused: true })
  assert.deepEqual(
    calls19.filter((c) => c.method === 'terminal.focus').map((c) => c.params),
    [{ terminalId: 'term-1' }]
  )
  assert.equal(
    calls19.some((c) => c.method === 'agents.list'),
    false
  )

  const sess19 = await handlePinsFocus(orca19, store19, { target: SESSION_TARGET })
  assert.deepEqual(sess19, { focused: false, reason: 'sessions_unsupported' })
  assert.equal(
    calls19.filter((c) => c.method === 'terminal.focus').length,
    1
  )
  assert.equal(
    calls19.some((c) => c.method === 'agents.list'),
    false
  )

  // 3) agent:read denied -> terminal pin STILL works, session pin fails with permission_denied and zero focus calls
  const deniedAgentsHost = mockHost({
    capabilities: ['storage:own', 'workspace:read', 'workspace:write'],
    storage: { [PIN_STORAGE_KEY]: initialPins },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'feat/global-pins',
            project: 'orca-global-pins',
            path: '/Users/alice/dev/orca-global-pins',
            branch: 'feat/global-pins',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'terminal.list': {
        terminals: [{ id: 'term-1', title: 'Shell' }],
        truncated: false
      },
      'terminal.focus': { focused: true }
    }
  })

  const deniedAgentsWorker = await mountWorker(workerMain, { host: deniedAgentsHost })
  const termWithDeniedAgents = await deniedAgentsWorker.request('pins.focus', {
    target: TERMINAL_TARGET
  })
  assert.deepEqual(termWithDeniedAgents, { focused: true })
  assert.deepEqual(deniedAgentsHost.callsOf('terminal.focus'), [{ terminalId: 'term-1' }])

  const sessWithDeniedAgents = await deniedAgentsWorker.request('pins.focus', {
    target: SESSION_TARGET
  })
  assert.deepEqual(sessWithDeniedAgents, { focused: false, reason: 'permission_denied' })
  assert.equal(deniedAgentsHost.callsOf('terminal.focus').length, 1)
  await deniedAgentsWorker.deactivate()
})

test('reused pane, matching title on another terminal, unattached session, missing workspace, and null hostId mismatch produce zero terminal.focus calls', async () => {
  const unattachedSession: PinTarget = {
    kind: 'session',
    hostId: 'local',
    workspaceId: 'ws-1',
    agent: 'claude',
    sessionId: 'sess-headless-2222'
  }
  const missingWorkspacePin: PinTarget = {
    kind: 'terminal',
    hostId: 'local',
    workspaceId: 'ws-deleted',
    terminalId: 'term-9'
  }

  const initialPins = makeStoredPins([
    { target: SESSION_TARGET, snapshot: { workspaceName: 'feat/global-pins' } },
    { target: unattachedSession, snapshot: { workspaceName: 'feat/global-pins' } },
    { target: TERMINAL_TARGET, snapshot: { workspaceName: 'feat/global-pins' } },
    { target: missingWorkspacePin, snapshot: { workspaceName: 'old-branch' } },
    { target: NULL_HOST_TERMINAL_TARGET, snapshot: { workspaceName: 'folder-ws' } }
  ])

  const host = mockHost({
    storage: { [PIN_STORAGE_KEY]: initialPins },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'feat/global-pins',
            project: 'orca-global-pins',
            path: '/Users/alice/dev/orca-global-pins',
            branch: 'feat/global-pins',
            hostId: 'local'
          },
          // Same workspaceId as NULL_HOST_TERMINAL_TARGET but hostId is 'local', NOT null
          {
            id: 'ws-folder-1',
            kind: 'folder',
            name: 'folder-ws',
            project: null,
            path: '/Users/alice/folder-ws',
            branch: null,
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'terminal.list': {
        terminals: [
          // Different terminal ID with identical title must NOT match TERMINAL_TARGET ('term-1')
          { id: 'term-99', title: 'Same Title As Term 1' }
        ],
        truncated: false
      },
      'agents.list': {
        agents: [
          // Reused pane running a different session with same agent and title
          {
            terminalId: 'term-99',
            title: 'Same Title',
            agent: 'claude',
            state: 'working',
            stateStartedAt: 1000,
            sessionId: 'sess-different-8888'
          },
          // Matching session without any live terminalId
          {
            terminalId: null,
            title: 'Headless Session',
            agent: 'claude',
            state: 'done',
            stateStartedAt: 1200,
            sessionId: 'sess-headless-2222'
          }
        ]
      },
      'terminal.focus': { focused: true }
    }
  })

  const worker = await mountWorker(workerMain, { host })

  assert.deepEqual(await worker.request('pins.focus', { target: SESSION_TARGET }), {
    focused: false,
    reason: 'not_found'
  })
  assert.deepEqual(await worker.request('pins.focus', { target: unattachedSession }), {
    focused: false,
    reason: 'no_live_terminal'
  })
  assert.deepEqual(await worker.request('pins.focus', { target: TERMINAL_TARGET }), {
    focused: false,
    reason: 'not_found'
  })
  assert.deepEqual(await worker.request('pins.focus', { target: missingWorkspacePin }), {
    focused: false,
    reason: 'workspace_missing'
  })
  assert.deepEqual(await worker.request('pins.focus', { target: NULL_HOST_TERMINAL_TARGET }), {
    focused: false,
    reason: 'workspace_missing'
  })

  assert.deepEqual(host.callsOf('terminal.focus'), [])
  assert.deepEqual(host.callsOf('workspace.open'), [])
  assert.deepEqual(worker.refusals, [])
  assert.deepEqual(host.data().storage[PIN_STORAGE_KEY], initialPins)

  await worker.deactivate()
})

test('unsaved target returns not_saved with zero focus or discovery calls, and unreadable storage is preserved untouched', async () => {
  // 1) Unsaved target even when live in workspace
  const host = mockHost({
    storage: {
      [PIN_STORAGE_KEY]: makeStoredPins([
        { target: TERMINAL_TARGET, snapshot: { workspaceName: 'feat/global-pins' } }
      ])
    },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'feat/global-pins',
            project: 'orca-global-pins',
            path: '/Users/alice/dev/orca-global-pins',
            branch: 'feat/global-pins',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'terminal.list': { terminals: [{ id: 'term-1', title: 'Shell' }], truncated: false },
      'agents.list': {
        agents: [
          {
            terminalId: 'term-1',
            title: 'Claude',
            agent: 'claude',
            state: 'working',
            stateStartedAt: 1000,
            sessionId: 'sess-alpha-1111'
          }
        ]
      },
      'terminal.focus': { focused: true }
    }
  })

  const worker = await mountWorker(workerMain, { host })
  assert.deepEqual(await worker.request('pins.focus', { target: SESSION_TARGET }), {
    focused: false,
    reason: 'not_saved'
  })
  assert.deepEqual(host.callsOf('terminal.focus'), [])
  assert.deepEqual(host.callsOf('workspace.list'), [])
  await worker.deactivate()

  // 2) Corrupt storage preserved untouched
  const corruptRaw: JsonValue = { version: 1, revision: 'bad', pins: [] }
  const corruptHost = mockHost({
    storage: { [PIN_STORAGE_KEY]: corruptRaw }
  })
  const corruptWorker = await mountWorker(workerMain, { host: corruptHost })
  assert.deepEqual(await corruptWorker.request('pins.focus', { target: TERMINAL_TARGET }), {
    focused: false,
    reason: 'corrupt_storage'
  })
  assert.deepEqual(corruptHost.callsOf('terminal.focus'), [])
  assert.deepEqual(corruptHost.data().storage[PIN_STORAGE_KEY], corruptRaw)
  await corruptWorker.deactivate()

  // 3) Unsupported newer version preserved untouched
  const futureRaw: JsonValue = { version: 2, revision: 5, pins: [], futureField: true }
  const futureHost = mockHost({
    storage: { [PIN_STORAGE_KEY]: futureRaw }
  })
  const futureWorker = await mountWorker(workerMain, { host: futureHost })
  assert.deepEqual(await futureWorker.request('pins.focus', { target: TERMINAL_TARGET }), {
    focused: false,
    reason: 'unsupported_version'
  })
  assert.deepEqual(futureHost.callsOf('terminal.focus'), [])
  assert.deepEqual(futureHost.data().storage[PIN_STORAGE_KEY], futureRaw)
  await futureWorker.deactivate()
})

test('ambiguous session match and ambiguous workspace return ambiguous_target with zero terminal.focus calls', async () => {
  const initialPins = makeStoredPins([
    { target: SESSION_TARGET, snapshot: { workspaceName: 'feat/global-pins' } },
    { target: TERMINAL_TARGET, snapshot: { workspaceName: 'feat/global-pins' } }
  ])

  // 1) Ambiguous duplicate session across two terminals
  const ambigSessionHost = mockHost({
    storage: { [PIN_STORAGE_KEY]: initialPins },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'feat/global-pins',
            project: 'orca-global-pins',
            path: '/Users/alice/dev/orca-global-pins',
            branch: 'feat/global-pins',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'terminal.list': {
        terminals: [
          { id: 'term-1', title: 'Pane A' },
          { id: 'term-2', title: 'Pane B' }
        ],
        truncated: false
      },
      'agents.list': {
        agents: [
          {
            terminalId: 'term-1',
            title: 'Claude A',
            agent: 'claude',
            state: 'working',
            stateStartedAt: 1000,
            sessionId: 'sess-alpha-1111'
          },
          {
            terminalId: 'term-2',
            title: 'Claude B',
            agent: 'claude',
            state: 'working',
            stateStartedAt: 1001,
            sessionId: 'sess-alpha-1111'
          }
        ]
      },
      'terminal.focus': { focused: true }
    }
  })

  const ambigSessionWorker = await mountWorker(workerMain, { host: ambigSessionHost })
  assert.deepEqual(await ambigSessionWorker.request('pins.focus', { target: SESSION_TARGET }), {
    focused: false,
    reason: 'ambiguous_target'
  })
  assert.deepEqual(ambigSessionHost.callsOf('terminal.focus'), [])
  await ambigSessionWorker.deactivate()

  // 2) Ambiguous workspaceId across two hosts
  const ambigWsHost = mockHost({
    storage: { [PIN_STORAGE_KEY]: initialPins },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'feat/global-pins',
            project: 'orca-global-pins',
            path: '/Users/alice/dev/orca-global-pins',
            branch: 'feat/global-pins',
            hostId: 'local'
          },
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'feat/global-pins',
            project: 'orca-global-pins',
            path: '/srv/dev/orca-global-pins',
            branch: 'feat/global-pins',
            hostId: 'ssh:remote-box'
          }
        ],
        truncated: false
      },
      'terminal.focus': { focused: true }
    }
  })

  const ambigWsWorker = await mountWorker(workerMain, { host: ambigWsHost })
  assert.deepEqual(await ambigWsWorker.request('pins.focus', { target: TERMINAL_TARGET }), {
    focused: false,
    reason: 'ambiguous_target'
  })
  assert.deepEqual(ambigWsHost.callsOf('terminal.focus'), [])
  assert.deepEqual(ambigWsHost.callsOf('terminal.list'), [])
  assert.deepEqual(ambigWsHost.callsOf('agents.list'), [])
  await ambigWsWorker.deactivate()
})

test('truncated workspace or terminal lookup where target is not in page returns truncated_lookup with zero terminal.focus calls', async () => {
  const initialPins = makeStoredPins([
    { target: SESSION_TARGET, snapshot: { workspaceName: 'feat/global-pins' } },
    { target: TERMINAL_TARGET, snapshot: { workspaceName: 'feat/global-pins' } }
  ])

  // 1) Truncated workspace.list missing ws-1
  const truncWsHost = mockHost({
    storage: { [PIN_STORAGE_KEY]: initialPins },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-other',
            kind: 'worktree',
            name: 'other',
            project: 'other',
            path: '/tmp/other',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: true
      },
      'terminal.focus': { focused: true }
    }
  })

  const truncWsWorker = await mountWorker(workerMain, { host: truncWsHost })
  assert.deepEqual(await truncWsWorker.request('pins.focus', { target: TERMINAL_TARGET }), {
    focused: false,
    reason: 'truncated_lookup'
  })
  assert.deepEqual(truncWsHost.callsOf('terminal.focus'), [])
  await truncWsWorker.deactivate()

  // 2) Truncated terminal.list missing term-1 and session's term-51
  const truncTermHost = mockHost({
    storage: { [PIN_STORAGE_KEY]: initialPins },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'feat/global-pins',
            project: 'orca-global-pins',
            path: '/Users/alice/dev/orca-global-pins',
            branch: 'feat/global-pins',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'terminal.list': {
        terminals: [{ id: 'term-page-0', title: 'First Page' }],
        truncated: true
      },
      'agents.list': {
        agents: [
          {
            terminalId: 'term-51',
            title: 'Claude on Pane 51',
            agent: 'claude',
            state: 'working',
            stateStartedAt: 1000,
            sessionId: 'sess-alpha-1111'
          }
        ]
      },
      'terminal.focus': { focused: true }
    }
  })

  const truncTermWorker = await mountWorker(workerMain, { host: truncTermHost })
  assert.deepEqual(await truncTermWorker.request('pins.focus', { target: TERMINAL_TARGET }), {
    focused: false,
    reason: 'truncated_lookup'
  })
  assert.deepEqual(await truncTermWorker.request('pins.focus', { target: SESSION_TARGET }), {
    focused: false,
    reason: 'truncated_lookup'
  })
  assert.deepEqual(truncTermHost.callsOf('terminal.focus'), [])
  await truncTermWorker.deactivate()
})

test('denied workspace:write and host errors return mapped reason codes without leaking paths or mutating saved pins', async () => {
  const initialPins = makeStoredPins([
    { target: TERMINAL_TARGET, snapshot: { workspaceName: 'feat/global-pins' } }
  ])

  // 1) Denied workspace:write capability
  const deniedHost = mockHost({
    capabilities: ['storage:own', 'workspace:read', 'agent:read'],
    storage: { [PIN_STORAGE_KEY]: initialPins },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'feat/global-pins',
            project: 'orca-global-pins',
            path: '/Users/alice/dev/orca-global-pins',
            branch: 'feat/global-pins',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'terminal.list': { terminals: [{ id: 'term-1', title: 'Shell' }], truncated: false },
      'agents.list': { agents: [] }
    }
  })

  const deniedWorker = await mountWorker(workerMain, { host: deniedHost })
  const deniedResult = await deniedWorker.request('pins.focus', { target: TERMINAL_TARGET })
  assert.deepEqual(deniedResult, { focused: false, reason: 'permission_denied' })
  assert.equal(deniedHost.callsOf('terminal.focus').length, 1)
  assert.equal(
    deniedWorker.refusals.some(
      (r) => r.method === 'terminal.focus' && r.code === 'capability_denied'
    ),
    true
  )
  assert.deepEqual(deniedHost.data().storage[PIN_STORAGE_KEY], initialPins)
  await deniedWorker.deactivate()

  // 2) Timeout, rate_limited, and unknown host errors never leak raw messages or paths
  const errorCases: readonly { err: unknown; expected: string }[] = [
    { err: hostError('timeout', 'Timed out focusing /Users/alice/secret'), expected: 'timeout' },
    { err: hostError('rate_limited', 'Rate limit hit', 500), expected: 'rate_limited' },
    { err: new Error('Internal failure at C:\\Users\\alice\\private\\repo'), expected: 'action_failed' }
  ]

  for (const { err, expected } of errorCases) {
    const errHost = mockHost({
      storage: { [PIN_STORAGE_KEY]: initialPins },
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: 'ws-1',
              kind: 'worktree',
              name: 'feat/global-pins',
              project: 'orca-global-pins',
              path: '/Users/alice/dev/orca-global-pins',
              branch: 'feat/global-pins',
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'terminal.list': { terminals: [{ id: 'term-1', title: 'Shell' }], truncated: false },
        'agents.list': { agents: [] },
        'terminal.focus': () => {
          throw err
        }
      }
    })

    const errWorker = await mountWorker(workerMain, { host: errHost })
    const res = await errWorker.request('pins.focus', { target: TERMINAL_TARGET })
    assert.deepEqual(res, { focused: false, reason: expected })
    assert.equal(JSON.stringify(res).includes('alice'), false)
    assert.equal(errHost.callsOf('terminal.focus').length, 1)
    assert.deepEqual(errHost.data().storage[PIN_STORAGE_KEY], initialPins)
    await errWorker.deactivate()
  }
})

test('host returning focused: false returns focus_not_confirmed with exactly one call (no retry) and keeps saved pin intact', async () => {
  const initialPins = makeStoredPins([
    { target: TERMINAL_TARGET, snapshot: { workspaceName: 'feat/global-pins' } }
  ])

  const host = mockHost({
    storage: { [PIN_STORAGE_KEY]: initialPins },
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'feat/global-pins',
            project: 'orca-global-pins',
            path: '/Users/alice/dev/orca-global-pins',
            branch: 'feat/global-pins',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'terminal.list': { terminals: [{ id: 'term-1', title: 'Shell' }], truncated: false },
      'agents.list': { agents: [] },
      'terminal.focus': { focused: false }
    }
  })

  const worker = await mountWorker(workerMain, { host })
  const result = await worker.request('pins.focus', { target: TERMINAL_TARGET })

  assert.deepEqual(result, { focused: false, reason: 'focus_not_confirmed' })
  assert.deepEqual(host.callsOf('terminal.focus'), [{ terminalId: 'term-1' }])
  assert.deepEqual(worker.posts, [])
  assert.deepEqual(worker.refusals, [])
  assert.deepEqual(host.data().storage[PIN_STORAGE_KEY], initialPins)

  await worker.deactivate()
})

test('cancellation via AbortSignal before and during discovery returns cancelled with zero terminal.focus calls', async () => {
  const initialPins = makeStoredPins([
    { target: TERMINAL_TARGET, snapshot: { workspaceName: 'feat/global-pins' } }
  ])
  const store = makeInMemoryStore(initialPins)

  // 1) Pre-aborted signal -> zero host calls
  const preController = new AbortController()
  preController.abort()
  const { orca: preOrca, calls: preCalls } = makeFakeFocusOrca({})
  const preRes = await handlePinsFocus(
    preOrca,
    store,
    { target: TERMINAL_TARGET },
    preController.signal
  )
  assert.deepEqual(preRes, { focused: false, reason: 'cancelled' })
  assert.deepEqual(preCalls, [])

  // 2) Terminal pin aborted during terminal.list -> skips agents.list and makes zero terminal.focus calls
  const midController = new AbortController()
  const { orca: midOrca, calls: midCalls } = makeFakeFocusOrca({
    handlers: {
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'feat/global-pins',
            project: 'orca-global-pins',
            path: '/Users/alice/dev/orca-global-pins',
            branch: 'feat/global-pins',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'terminal.list': () => {
        midController.abort()
        return {
          terminals: [{ id: 'term-1', title: 'Shell' }],
          truncated: false
        }
      },
      'agents.list': () => {
        throw new Error('agents.list must not be called for terminal pins')
      },
      'terminal.focus': () => {
        throw new Error('terminal.focus must not be called after abort')
      }
    }
  })

  const midRes = await handlePinsFocus(
    midOrca,
    store,
    { target: TERMINAL_TARGET },
    midController.signal
  )
  assert.deepEqual(midRes, { focused: false, reason: 'cancelled' })
  assert.equal(
    midCalls.some((c) => c.method === 'agents.list'),
    false
  )
  assert.equal(
    midCalls.some((c) => c.method === 'terminal.focus'),
    false
  )

  // 3) Session pin aborted during agents.list -> zero terminal.focus calls
  const sessionStore = makeInMemoryStore(
    makeStoredPins([{ target: SESSION_TARGET, snapshot: { workspaceName: 'feat/global-pins' } }])
  )
  const sessController = new AbortController()
  const { orca: sessOrca, calls: sessCalls } = makeFakeFocusOrca({
    handlers: {
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'feat/global-pins',
            project: 'orca-global-pins',
            path: '/Users/alice/dev/orca-global-pins',
            branch: 'feat/global-pins',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'terminal.list': () => ({
        terminals: [{ id: 'term-1', title: 'Claude' }],
        truncated: false
      }),
      'agents.list': () => {
        sessController.abort()
        return {
          agents: [
            {
              terminalId: 'term-1',
              title: 'Claude',
              agent: 'claude',
              state: 'working',
              stateStartedAt: 1000,
              sessionId: 'sess-alpha-1111'
            }
          ]
        }
      },
      'terminal.focus': () => {
        throw new Error('terminal.focus must not be called after abort')
      }
    }
  })

  const sessRes = await handlePinsFocus(
    sessOrca,
    sessionStore,
    { target: SESSION_TARGET },
    sessController.signal
  )
  assert.deepEqual(sessRes, { focused: false, reason: 'cancelled' })
  assert.equal(
    sessCalls.some((c) => c.method === 'terminal.focus'),
    false
  )
})

test('host lacking terminal.focus returns focus_unsupported with zero terminal.focus calls', async () => {
  const initialPins = makeStoredPins([
    { target: TERMINAL_TARGET, snapshot: { workspaceName: 'feat/global-pins' } }
  ])
  const store = makeInMemoryStore(initialPins)

  const { orca, calls } = makeFakeFocusOrca({
    methods: ['workspace.list', 'terminal.list', 'agents.list']
  })

  const res = await handlePinsFocus(orca, store, { target: TERMINAL_TARGET })
  assert.deepEqual(res, { focused: false, reason: 'focus_unsupported' })
  assert.deepEqual(calls, [])
})

test('invalid params reject with invalid_params and issue zero terminal.focus calls', async () => {
  const host = mockHost({
    storage: {
      [PIN_STORAGE_KEY]: makeStoredPins([
        { target: TERMINAL_TARGET, snapshot: { workspaceName: 'feat/global-pins' } }
      ])
    }
  })
  const worker = await mountWorker(workerMain, { host })

  const malformedInputs: unknown[] = [
    undefined,
    null,
    {},
    { target: null },
    { target: TERMINAL_TARGET, method: 'terminal.focus' },
    { target: TERMINAL_TARGET, command: 'claude --resume' },
    { target: { kind: 'editor', hostId: 'local', workspaceId: 'ws-1', terminalId: 'term-1' } },
    { target: { kind: 'terminal', hostId: 'local', workspaceId: 'ws-1', terminalId: '   ' } },
    {
      target: {
        kind: 'session',
        hostId: 'local',
        workspaceId: 'ws-1',
        agent: 'claude',
        sessionId: 'sess\n1'
      }
    }
  ]

  for (const badInput of malformedInputs) {
    await assert.rejects(
      () => worker.request('pins.focus', badInput as never),
      (err: unknown) =>
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code?: unknown }).code === 'invalid_params'
    )
  }

  assert.deepEqual(host.callsOf('terminal.focus'), [])
  assert.deepEqual(host.callsOf('workspace.list'), [])
  await worker.deactivate()
})

test('paired remote focus skips workspace listing and focuses verified handles directly across paired environments', async () => {
  const envA: PairedEnvironment = {
    envId: 'env-a-1111',
    runtimeHostId: 'runtime:env-a-1111',
    name: 'server-alpha',
    envSelector: 'server-alpha'
  }
  const envB: PairedEnvironment = {
    envId: 'env-b-2222',
    runtimeHostId: 'runtime:env-b-2222',
    name: 'server-beta',
    envSelector: 'server-beta'
  }
  const remoteSessionA: PinTarget = {
    kind: 'session',
    hostId: envA.runtimeHostId,
    workspaceId: 'wt-a::/srv/alpha',
    agent: 'claude',
    sessionId: 'term_remote_a1'
  }
  const remoteTerminalB: PinTarget = {
    kind: 'terminal',
    hostId: envB.runtimeHostId,
    workspaceId: 'wt-b::/srv/beta',
    terminalId: 'term_remote_b1'
  }
  const missingEnvTarget: PinTarget = {
    kind: 'terminal',
    hostId: 'runtime:env-missing-9999',
    workspaceId: 'wt-x::/srv/missing',
    terminalId: 'term_missing'
  }

  const store = makeInMemoryStore(
    makeStoredPins([
      { target: remoteSessionA, snapshot: { workspaceName: 'alpha' } },
      { target: remoteTerminalB, snapshot: { workspaceName: 'beta' } },
      { target: missingEnvTarget, snapshot: { workspaceName: 'missing' } }
    ])
  )

  const { orca, calls: hostCalls } = makeFakeFocusOrca({
    methods: ['workspace.list', 'terminal.list', 'agents.list', 'terminal.focus'],
    handlers: {
      'workspace.list': () => {
        throw new Error('paired remote focus must not call Host API workspace.list')
      },
      'terminal.list': () => {
        throw new Error('paired remote focus must not call Host API terminal.list')
      },
      'agents.list': () => {
        throw new Error('paired remote focus must not call Host API agents.list')
      },
      'terminal.focus': () => {
        throw new Error('paired remote focus must not call Host API terminal.focus')
      }
    }
  })

  let envsToReturn: PairedEnvironment[] = [envA, envB]
  let terminalsHandler: (env: PairedEnvironment, workspaceId: string) => RemoteTerminalsResult = (
    env
  ) =>
    env.envId === envA.envId
      ? {
          terminals: [{ handle: 'term_remote_a1', title: 'Alpha Claude', agentIdentity: 'claude' }],
          truncated: false
        }
      : {
          terminals: [{ handle: 'term_remote_b1', title: 'Beta Shell', agentIdentity: 'codex' }],
          truncated: false
        }
  let focusHandler: (env: PairedEnvironment, handle: string) => PinsFocusResult = () => ({
    focused: true
  })

  const focusedCalls: { envId: string; handle: string }[] = []
  let listWorkspacesCalls = 0
  let listEnvsCalls = 0

  const remoteBridge: RemoteBridge = {
    async listPairedEnvironments() {
      listEnvsCalls += 1
      return envsToReturn
    },
    async listRemoteWorkspaces() {
      listWorkspacesCalls += 1
      throw new Error('paired remote focus must not call listRemoteWorkspaces')
    },
    async listRemoteTerminals(env, workspaceId) {
      return terminalsHandler(env, workspaceId)
    },
    async focusRemoteTerminal(env, handle) {
      focusedCalls.push({ envId: env.envId, handle })
      return focusHandler(env, handle)
    }
  }

  // 1) Paired session pin on envA focuses verified handle without workspace listing.
  assert.deepEqual(
    await handlePinsFocus(orca, store, { target: remoteSessionA }, undefined, { remoteBridge }),
    { focused: true }
  )
  // 2) Paired terminal pin on envB focuses verified handle even if an agent runs in that pane.
  assert.deepEqual(
    await handlePinsFocus(orca, store, { target: remoteTerminalB }, undefined, { remoteBridge }),
    { focused: true }
  )
  assert.deepEqual(focusedCalls, [
    { envId: envA.envId, handle: 'term_remote_a1' },
    { envId: envB.envId, handle: 'term_remote_b1' }
  ])
  assert.equal(listWorkspacesCalls, 0)
  assert.equal(listEnvsCalls, 2)
  assert.deepEqual(hostCalls, [])

  // 3) Missing paired environment (absent from CLI inventory and Host API) returns workspace_missing with zero focus calls.
  const { orca: emptyHostOrca } = makeFakeFocusOrca({
    methods: ['workspace.list', 'terminal.list', 'agents.list', 'terminal.focus'],
    handlers: {
      'workspace.list': () => ({ workspaces: [], truncated: false }),
      'terminal.focus': () => {
        throw new Error('missing paired environment must not call Host API terminal.focus')
      }
    }
  })
  assert.deepEqual(
    await handlePinsFocus(emptyHostOrca, store, { target: missingEnvTarget }, undefined, {
      remoteBridge
    }),
    { focused: false, reason: 'workspace_missing' }
  )

  // 4) A paired session pin follows its handle when the agent changed or exited.
  for (const agentIdentity of ['codex', undefined]) {
    terminalsHandler = () => ({
      terminals: [
        {
          handle: 'term_remote_a1',
          title: 'Alpha Tab',
          ...(agentIdentity ? { agentIdentity } : {})
        }
      ],
      truncated: false
    })
    assert.deepEqual(
      await handlePinsFocus(orca, store, { target: remoteSessionA }, undefined, { remoteBridge }),
      { focused: true }
    )
  }

  // 5) Truncated terminal listing missing target returns truncated_lookup with zero focus calls.
  terminalsHandler = () => ({ terminals: [], truncated: true })
  assert.deepEqual(
    await handlePinsFocus(orca, store, { target: remoteTerminalB }, undefined, { remoteBridge }),
    { focused: false, reason: 'truncated_lookup' }
  )

  // 6) Duplicate handles return ambiguous_target with zero focus calls.
  terminalsHandler = () => ({
    terminals: [
      { handle: 'term_remote_b1', title: 'Dup 1' },
      { handle: 'term_remote_b1', title: 'Dup 2' }
    ],
    truncated: false
  })
  assert.deepEqual(
    await handlePinsFocus(orca, store, { target: remoteTerminalB }, undefined, { remoteBridge }),
    { focused: false, reason: 'ambiguous_target' }
  )

  // 7) Remote list error propagates reason with zero focus calls.
  terminalsHandler = () => ({ terminals: [], truncated: false, reason: 'timeout' })
  assert.deepEqual(
    await handlePinsFocus(orca, store, { target: remoteTerminalB }, undefined, { remoteBridge }),
    { focused: false, reason: 'timeout' }
  )

  // 8) Duplicate environments return ambiguous_target with zero focus calls.
  envsToReturn = [envA, envA]
  assert.deepEqual(
    await handlePinsFocus(orca, store, { target: remoteSessionA }, undefined, { remoteBridge }),
    { focused: false, reason: 'ambiguous_target' }
  )

  assert.equal(focusedCalls.length, 4)

  // 9) Unconfirmed remote focus (e.g. navigated: false) returns focus_not_confirmed once without retry.
  envsToReturn = [envA, envB]
  terminalsHandler = () => ({
    terminals: [{ handle: 'term_remote_a1', title: 'Alpha Claude', agentIdentity: 'claude' }],
    truncated: false
  })
  focusHandler = () => ({ focused: false, reason: 'focus_not_confirmed' })
  assert.deepEqual(
    await handlePinsFocus(orca, store, { target: remoteSessionA }, undefined, { remoteBridge }),
    { focused: false, reason: 'focus_not_confirmed' }
  )
  assert.equal(focusedCalls.length, 5)
  assert.equal(listWorkspacesCalls, 0)
  assert.deepEqual(hostCalls, [])
})

test('local and SSH focus verifies unique workspace first, parallelizes terminal/agent IPC for sessions, skips agents.list for terminal pins, and never touches remoteBridge', async () => {
  const sshSessionTarget: PinTarget = {
    kind: 'session',
    hostId: 'ssh:dev-box',
    workspaceId: 'ws-ssh-1',
    agent: 'codex',
    sessionId: 'sess-ssh-1'
  }
  const sshTerminalTarget: PinTarget = {
    kind: 'terminal',
    hostId: 'ssh:dev-box',
    workspaceId: 'ws-ssh-1',
    terminalId: 'term-ssh-1'
  }
  const store = makeInMemoryStore(
    makeStoredPins([
      { target: TERMINAL_TARGET, snapshot: { workspaceName: 'local-ws' } },
      { target: SESSION_TARGET, snapshot: { workspaceName: 'local-ws' } },
      { target: sshTerminalTarget, snapshot: { workspaceName: 'ssh-ws' } },
      { target: sshSessionTarget, snapshot: { workspaceName: 'ssh-ws' } }
    ])
  )

  let bridgeCalls = 0
  const forbiddenBridge: RemoteBridge = {
    async listPairedEnvironments() {
      bridgeCalls += 1
      throw new Error('local/SSH focus must never call remoteBridge.listPairedEnvironments')
    },
    async listRemoteWorkspaces() {
      bridgeCalls += 1
      throw new Error('local/SSH focus must never call remoteBridge.listRemoteWorkspaces')
    },
    async listRemoteTerminals() {
      bridgeCalls += 1
      throw new Error('local/SSH focus must never call remoteBridge.listRemoteTerminals')
    },
    async focusRemoteTerminal() {
      bridgeCalls += 1
      throw new Error('local/SSH focus must never call remoteBridge.focusRemoteTerminal')
    }
  }

  // 1) Terminal pin (local & SSH): workspace.list resolves first, then terminal.list runs with zero agents.list calls.
  for (const target of [TERMINAL_TARGET, sshTerminalTarget]) {
    let workspaceFinished = false
    let terminalWaitedForWorkspace = false

    const { orca, calls } = makeFakeFocusOrca({
      handlers: {
        'workspace.list': async () => {
          await Promise.resolve()
          workspaceFinished = true
          return {
            workspaces: [
              {
                id: target.workspaceId,
                kind: 'worktree',
                name: 'ws',
                project: 'App',
                path: '/srv/app',
                branch: 'main',
                hostId: target.hostId ?? 'local'
              }
            ],
            truncated: false
          }
        },
        'terminal.list': () => {
          terminalWaitedForWorkspace = workspaceFinished
          return {
            terminals: [{ id: target.terminalId, title: 'Shell' }],
            truncated: false
          }
        },
        'agents.list': () => {
          throw new Error('agents.list must not be called for terminal pins')
        },
        'terminal.focus': () => ({ focused: true })
      }
    })

    const res = await handlePinsFocus(orca, store, { target }, undefined, {
      remoteBridge: forbiddenBridge
    })
    assert.deepEqual(res, { focused: true })
    assert.equal(terminalWaitedForWorkspace, true)
    assert.equal(
      calls.some((c) => c.method === 'agents.list'),
      false
    )
    assert.deepEqual(
      calls.filter((c) => c.method === 'terminal.focus').map((c) => c.params),
      [{ terminalId: target.terminalId }]
    )
  }

  // 2) Session pin (local & SSH): workspace.list resolves first, then terminal.list and agents.list run concurrently.
  for (const target of [SESSION_TARGET, sshSessionTarget]) {
    let workspaceFinished = false
    let startedAfterWorkspace = 0
    let releasePair!: () => void
    const barrier = new Promise<void>((resolve) => {
      releasePair = resolve
    })
    const markStarted = async () => {
      assert.equal(workspaceFinished, true)
      startedAfterWorkspace += 1
      if (startedAfterWorkspace === 2) {
        releasePair()
      }
      await barrier
    }

    const { orca, calls } = makeFakeFocusOrca({
      handlers: {
        'workspace.list': async () => {
          await Promise.resolve()
          workspaceFinished = true
          return {
            workspaces: [
              {
                id: target.workspaceId,
                kind: 'worktree',
                name: 'ws',
                project: 'App',
                path: '/srv/app',
                branch: 'main',
                hostId: target.hostId ?? 'local'
              }
            ],
            truncated: false
          }
        },
        'terminal.list': async () => {
          await markStarted()
          return {
            terminals: [{ id: 'term-session-live', title: 'Session Pane' }],
            truncated: false
          }
        },
        'agents.list': async () => {
          await markStarted()
          return {
            agents: [
              {
                terminalId: 'term-session-live',
                title: 'Live Session',
                agent: target.agent,
                state: 'working',
                stateStartedAt: 1000,
                sessionId: target.sessionId
              }
            ]
          }
        },
        'terminal.focus': () => ({ focused: true })
      }
    })

    const res = await handlePinsFocus(orca, store, { target }, undefined, {
      remoteBridge: forbiddenBridge
    })
    assert.deepEqual(res, { focused: true })
    assert.equal(startedAfterWorkspace, 2)
    assert.deepEqual(
      calls.filter((c) => c.method === 'terminal.focus').map((c) => c.params),
      [{ terminalId: 'term-session-live' }]
    )
  }

  assert.equal(bridgeCalls, 0)
})

test('createCliRemoteBridge focus rejects duplicate env IDs and duplicate handles (including mixed agents) as ambiguous_target with zero switch calls', async () => {
  const remoteTarget: PinTarget = {
    kind: 'session',
    hostId: 'runtime:env-dup-1',
    workspaceId: 'repo-1::/srv/app',
    agent: 'claude',
    sessionId: 'term_dup_handle'
  }
  const store = makeInMemoryStore(
    makeStoredPins([{ target: remoteTarget, snapshot: { workspaceName: 'app' } }])
  )
  const { orca } = makeFakeFocusOrca({})

  // 1) Duplicate envId in `orca host list` -> ambiguous_target, zero switch calls.
  let switchCalls = 0
  const dupEnvRunner: CliRunner = async (args) => {
    if (args[0] === 'host' && args[1] === 'list') {
      return JSON.stringify({
        ok: true,
        result: {
          hosts: [
            { kind: 'environment', id: 'env-dup-1', name: 'box-a', selector: '--environment box-a' },
            { kind: 'environment', id: 'env-dup-1', name: 'box-b', selector: '--environment box-b' }
          ]
        }
      })
    }
    if (args[0] === 'terminal' && args[1] === 'switch') {
      switchCalls += 1
    }
    return JSON.stringify({ ok: true, result: { terminals: [] } })
  }
  assert.deepEqual(
    await handlePinsFocus(orca, store, { target: remoteTarget }, undefined, {
      remoteBridge: createCliRemoteBridge(dupEnvRunner)
    }),
    { focused: false, reason: 'ambiguous_target' }
  )
  assert.equal(switchCalls, 0)

  // 1b) Duplicate envId where second row lacks name/selector -> still ambiguous_target, zero switch calls.
  const partialDupEnvRunner: CliRunner = async (args) => {
    if (args[0] === 'host' && args[1] === 'list') {
      return JSON.stringify({
        ok: true,
        result: {
          hosts: [
            { kind: 'environment', id: 'env-dup-1', name: 'box-a', selector: '--environment box-a' },
            { kind: 'environment', id: 'env-dup-1' }
          ]
        }
      })
    }
    if (args[0] === 'terminal' && args[1] === 'switch') {
      switchCalls += 1
    }
    return JSON.stringify({ ok: true, result: { terminals: [] } })
  }
  assert.deepEqual(
    await handlePinsFocus(orca, store, { target: remoteTarget }, undefined, {
      remoteBridge: createCliRemoteBridge(partialDupEnvRunner)
    }),
    { focused: false, reason: 'ambiguous_target' }
  )
  assert.equal(switchCalls, 0)

  // 1c) Duplicate envId where BOTH rows lack name/selector -> still ambiguous_target (not host_unavailable), zero switch calls.
  const bothSelectorlessRunner: CliRunner = async (args) => {
    if (args[0] === 'host' && args[1] === 'list') {
      return JSON.stringify({
        ok: true,
        result: {
          hosts: [
            { kind: 'environment', id: 'env-dup-1' },
            { kind: 'environment', id: 'env-dup-1' }
          ]
        }
      })
    }
    if (args[0] === 'terminal' && args[1] === 'switch') {
      switchCalls += 1
    }
    return JSON.stringify({ ok: true, result: { terminals: [] } })
  }
  assert.deepEqual(
    await handlePinsFocus(orca, store, { target: remoteTarget }, undefined, {
      remoteBridge: createCliRemoteBridge(bothSelectorlessRunner)
    }),
    { focused: false, reason: 'ambiguous_target' }
  )
  assert.equal(switchCalls, 0)

  // 2) Duplicate handle with mixed agentIdentity in `orca terminal list` -> ambiguous_target, zero switch calls.
  const dupHandleRunner: CliRunner = async (args) => {
    if (args[0] === 'host' && args[1] === 'list') {
      return JSON.stringify({
        ok: true,
        result: {
          hosts: [
            { kind: 'environment', id: 'env-dup-1', name: 'box-a', selector: '--environment box-a' }
          ]
        }
      })
    }
    if (args[0] === 'terminal' && args[1] === 'list') {
      return JSON.stringify({
        ok: true,
        result: {
          terminals: [
            {
              handle: 'term_dup_handle',
              worktreeId: 'repo-1::/srv/app',
              connected: true,
              orphaned: false,
              agentIdentity: 'claude'
            },
            {
              handle: 'term_dup_handle',
              worktreeId: 'repo-1::/srv/app',
              connected: true,
              orphaned: false,
              agentIdentity: 'codex'
            }
          ],
          truncated: false
        }
      })
    }
    if (args[0] === 'terminal' && args[1] === 'switch') {
      switchCalls += 1
    }
    return JSON.stringify({ ok: true, result: { focus: { navigated: true } } })
  }
  assert.deepEqual(
    await handlePinsFocus(orca, store, { target: remoteTarget }, undefined, {
      remoteBridge: createCliRemoteBridge(dupHandleRunner)
    }),
    { focused: false, reason: 'ambiguous_target' }
  )
  assert.equal(switchCalls, 0)

  // 2b) Duplicate handle across TWO different worktrees -> ambiguous_target, zero switch calls.
  const crossWtDupRunner: CliRunner = async (args) => {
    if (args[0] === 'host' && args[1] === 'list') {
      return JSON.stringify({
        ok: true,
        result: {
          hosts: [
            { kind: 'environment', id: 'env-dup-1', name: 'box-a', selector: '--environment box-a' }
          ]
        }
      })
    }
    if (args[0] === 'terminal' && args[1] === 'list') {
      return JSON.stringify({
        ok: true,
        result: {
          terminals: [
            {
              handle: 'term_dup_handle',
              worktreeId: 'repo-1::/srv/app',
              connected: true,
              orphaned: false,
              agentIdentity: 'claude'
            },
            {
              handle: 'term_dup_handle',
              worktreeId: 'repo-2::/srv/other',
              connected: true,
              orphaned: false,
              agentIdentity: 'claude'
            }
          ],
          truncated: false
        }
      })
    }
    if (args[0] === 'terminal' && args[1] === 'switch') {
      switchCalls += 1
    }
    return JSON.stringify({ ok: true, result: { focus: { navigated: true } } })
  }
  assert.deepEqual(
    await handlePinsFocus(orca, store, { target: remoteTarget }, undefined, {
      remoteBridge: createCliRemoteBridge(crossWtDupRunner)
    }),
    { focused: false, reason: 'ambiguous_target' }
  )
  assert.equal(switchCalls, 0)
})

test('handlePinsFocus catches synchronous host.call throws without leaking raw error text', async () => {
  const store = makeInMemoryStore(
    makeStoredPins([
      { target: TERMINAL_TARGET, snapshot: { workspaceName: 'ws-1' } },
      { target: SESSION_TARGET, snapshot: { workspaceName: 'ws-1' } }
    ])
  )
  const ws = {
    id: 'ws-1',
    kind: 'worktree' as const,
    name: 'ws-1',
    project: 'App',
    path: '/srv/app',
    branch: 'main',
    hostId: 'local'
  }

  const syncTermOrca: FocusOrcaApi = {
    api: { major: 1, minor: 10 },
    host: {
      has: () => true,
      call: ((method: string) => {
        if (method === 'workspace.list') {
          return Promise.resolve({ workspaces: [ws], truncated: false })
        }
        if (method === 'terminal.list') {
          throw hostError('permission_denied', 'Denied at /Users/secret/terminals')
        }
        throw new Error(`unexpected ${method}`)
      }) as FocusOrcaApi['host']['call']
    }
  }
  const termRes = await handlePinsFocus(syncTermOrca, store, { target: TERMINAL_TARGET })
  assert.deepEqual(termRes, { focused: false, reason: 'permission_denied' })
  assert.equal(JSON.stringify(termRes).includes('secret'), false)

  const syncAgentsOrca: FocusOrcaApi = {
    api: { major: 1, minor: 10 },
    host: {
      has: () => true,
      call: ((method: string) => {
        if (method === 'workspace.list') {
          return Promise.resolve({ workspaces: [ws], truncated: false })
        }
        if (method === 'terminal.list') {
          return Promise.resolve({ terminals: [{ id: 'term-1', title: 'Shell' }], truncated: false })
        }
        if (method === 'agents.list') {
          throw hostError('permission_denied', 'Denied at /Users/secret/agents')
        }
        throw new Error(`unexpected ${method}`)
      }) as FocusOrcaApi['host']['call']
    }
  }
  const sessRes = await handlePinsFocus(syncAgentsOrca, store, { target: SESSION_TARGET })
  assert.deepEqual(sessRes, { focused: false, reason: 'permission_denied' })
  assert.equal(JSON.stringify(sessRes).includes('secret'), false)
})

test('a paired legacy session pin without a CLI environment focuses its live handle through the Host API', async () => {
  const target: PinTarget = {
    kind: 'session',
    hostId: 'runtime:env-1',
    workspaceId: 'ws-remote',
    agent: 'claude',
    sessionId: 'term_handle_1'
  }
  const { orca, calls } = makeFakeFocusOrca({
    handlers: {
      'workspace.list': () => ({
        truncated: false,
        workspaces: [
          {
            id: 'ws-remote',
            kind: 'worktree',
            name: 'remote',
            path: '/remote/ws',
            branch: 'main',
            hostId: 'runtime:env-1'
          }
        ]
      }),
      'terminal.list': () => ({ truncated: false, terminals: [{ id: 'term_handle_1', title: 'tab' }] }),
      'agents.list': () => ({ agents: [] }),
      'terminal.focus': () => ({ focused: true })
    }
  })
  const store = makeInMemoryStore(makeStoredPins([{ target, snapshot: { workspaceName: 'remote' } }]))
  const remoteBridge = { listPairedEnvironments: async () => [] } as unknown as RemoteBridge
  assert.deepEqual(await handlePinsFocus(orca, store, { target }, undefined, { remoteBridge }), {
    focused: true
  })
  assert.deepEqual(calls.filter((call) => call.method === 'terminal.focus').map((call) => call.params), [
    { terminalId: 'term_handle_1' }
  ])
})

test('paired remote focus returns truncated_lookup on worktree_not_found partialUncertainty misses and follows a handle whose agent changed', async () => {
  const envId = 'env-wtnf-focus'
  const wsId = 'repo-1::/srv/app'
  const liveSession: PinTarget = {
    kind: 'session',
    hostId: `runtime:${envId}`,
    workspaceId: wsId,
    agent: 'claude',
    sessionId: 'term_live'
  }
  const missedSession: PinTarget = {
    kind: 'session',
    hostId: `runtime:${envId}`,
    workspaceId: wsId,
    agent: 'claude',
    sessionId: 'term_missed_session'
  }
  const missedTerminal: PinTarget = {
    kind: 'terminal',
    hostId: `runtime:${envId}`,
    workspaceId: wsId,
    terminalId: 'term_missed_terminal'
  }
  const switchedAgentSession: PinTarget = {
    kind: 'session',
    hostId: `runtime:${envId}`,
    workspaceId: wsId,
    agent: 'claude',
    sessionId: 'term_switched'
  }
  const store = makeInMemoryStore(
    makeStoredPins([
      { target: liveSession, snapshot: { workspaceName: 'app' } },
      { target: missedSession, snapshot: { workspaceName: 'app' } },
      { target: missedTerminal, snapshot: { workspaceName: 'app' } },
      { target: switchedAgentSession, snapshot: { workspaceName: 'app' } }
    ])
  )
  const orca: FocusOrcaApi = {
    api: { major: 1, minor: 10 },
    host: {
      has: () => true,
      call: async () => {
        throw new Error('paired remote focus must not call Host API')
      }
    }
  }

  let switchCalls = 0
  const runner: CliRunner = async (args) => {
    if (args[0] === 'host' && args[1] === 'list') {
      return JSON.stringify({
        ok: true,
        result: {
          hosts: [
            { kind: 'environment', id: envId, name: 'box-wtnf', selector: '--environment box-wtnf' }
          ]
        }
      })
    }
    if (args[0] === 'terminal' && args[1] === 'list' && args.includes('--worktree')) {
      return JSON.stringify({
        ok: false,
        error: { code: 'worktree_not_found', message: 'not found' }
      })
    }
    if (args[0] === 'terminal' && args[1] === 'list') {
      return JSON.stringify({
        ok: true,
        result: {
          terminals: [
            {
              handle: 'term_live',
              worktreeId: wsId,
              title: 'Live Agent',
              agentIdentity: 'claude',
              connected: true,
              orphaned: false
            },
            {
              handle: 'term_switched',
              worktreeId: wsId,
              title: 'Switched Agent',
              agentIdentity: 'codex',
              connected: true,
              orphaned: false
            }
          ],
          truncated: false
        }
      })
    }
    if (args[0] === 'terminal' && args[1] === 'switch') {
      switchCalls += 1
      return JSON.stringify({ ok: true, result: { focus: { navigated: true } } })
    }
    throw new Error(`unexpected args: ${args.join(' ')}`)
  }

  const bridge = createCliRemoteBridge(runner)

  // Missed session and missed terminal under worktree_not_found + live sibling return truncated_lookup with 0 switches.
  assert.deepEqual(
    await handlePinsFocus(orca, store, { target: missedSession }, undefined, { remoteBridge: bridge }),
    { focused: false, reason: 'truncated_lookup' }
  )
  assert.deepEqual(
    await handlePinsFocus(orca, store, { target: missedTerminal }, undefined, { remoteBridge: bridge }),
    { focused: false, reason: 'truncated_lookup' }
  )
  assert.equal(switchCalls, 0)

  // Exact live sibling still focuses cleanly, as does a handle now running another agent.
  for (const target of [liveSession, switchedAgentSession]) {
    assert.deepEqual(
      await handlePinsFocus(orca, store, { target }, undefined, { remoteBridge: bridge }),
      { focused: true }
    )
  }
  assert.equal(switchCalls, 2)
})

test('CLI-unavailable runtime target exposed via Host API stays consistent across candidates, add, list, and focus while preserving ambiguity checks', async () => {
  const runtimeHostId = 'runtime:env-test'
  const workspaceId = 'identity:ws-test'
  const paneId = 'pane1'

  const enoentRunner: CliRunner = async () => {
    const err = new Error('spawn orca ENOENT') as Error & { code?: string }
    err.code = 'ENOENT'
    throw err
  }
  const unavailableCliBridge = createCliRemoteBridge(enoentRunner)

  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: workspaceId,
            kind: 'worktree',
            name: 'test-ws',
            project: 'App',
            path: '/srv/test-ws',
            branch: 'main',
            hostId: runtimeHostId
          }
        ],
        truncated: false
      },
      'terminal.list': {
        terminals: [{ id: paneId, title: 'Remote Pane' }],
        truncated: false
      },
      'agents.list': {
        agents: []
      },
      'terminal.focus': { focused: true }
    }
  })

  const activator = workerMain.createWorkerActivator({ remoteBridge: unavailableCliBridge })
  const worker = await mountWorker({ default: activator }, { host })

  const candidatesRes = await worker.request('pins.candidates', {
    hostId: runtimeHostId,
    workspaceId
  })
  assert.equal(candidatesRes.candidates.length, 1)
  const candidateTarget = candidatesRes.candidates[0]!.target
  assert.deepEqual(candidateTarget, {
    kind: 'terminal',
    hostId: runtimeHostId,
    workspaceId,
    terminalId: paneId
  })

  const addRes = await worker.request('pins.add', { target: candidateTarget })
  assert.equal(addRes.added, true)

  const listRes = await worker.request('pins.list')
  assert.equal(listRes.pins.length, 1)
  assert.equal(listRes.pins[0]?.availability, 'available')

  const focusRes = await worker.request('pins.focus', { target: candidateTarget })
  assert.deepEqual(focusRes, { focused: true })
  assert.deepEqual(host.callsOf('terminal.focus'), [{ terminalId: paneId }])
  await worker.deactivate()

  // Duplicate Host API workspaceId across hosts still fails closed as ambiguous_target with 0 focus calls.
  const store = makeInMemoryStore(
    makeStoredPins([{ target: candidateTarget, snapshot: { workspaceName: 'test-ws' } }])
  )
  let ambigFocusCalls = 0
  const ambigHostOrca: FocusOrcaApi = {
    api: { major: 1, minor: 10 },
    host: {
      has: () => true,
      call: ((method: string) => {
        if (method === 'workspace.list') {
          return Promise.resolve({
            workspaces: [
              {
                id: workspaceId,
                kind: 'worktree',
                name: 'test-ws',
                path: '/srv/test-ws',
                branch: 'main',
                hostId: runtimeHostId
              },
              {
                id: workspaceId,
                kind: 'worktree',
                name: 'dup-local',
                path: '/local/test-ws',
                branch: 'main',
                hostId: 'local'
              }
            ],
            truncated: false
          })
        }
        if (method === 'terminal.focus') {
          ambigFocusCalls += 1
        }
        throw new Error(`unexpected ${method}`)
      }) as FocusOrcaApi['host']['call']
    }
  }
  assert.deepEqual(
    await handlePinsFocus(ambigHostOrca, store, { target: candidateTarget }, undefined, {
      remoteBridge: unavailableCliBridge
    }),
    { focused: false, reason: 'ambiguous_target' }
  )
  assert.equal(ambigFocusCalls, 0)

  // Conflicting same-host Host API workspace.list rows (same hostId & workspaceId, distinct projectId/path)
  // must fail closed as ambiguous_target with zero terminal.list, agents.list, or terminal.focus calls.
  let sameHostScopedOrFocusCalls = 0
  const sameHostDupOrca: FocusOrcaApi = {
    api: { major: 1, minor: 10 },
    host: {
      has: () => true,
      call: ((method: string) => {
        if (method === 'workspace.list') {
          return Promise.resolve({
            workspaces: [
              {
                id: workspaceId,
                kind: 'worktree',
                name: 'repo-a',
                project: 'ProjA',
                projectId: 'proj-a',
                path: '/srv/a',
                branch: 'main',
                hostId: runtimeHostId
              },
              {
                id: workspaceId,
                kind: 'worktree',
                name: 'repo-b',
                project: 'ProjB',
                projectId: 'proj-b',
                path: '/srv/b',
                branch: 'main',
                hostId: runtimeHostId
              }
            ],
            truncated: false
          })
        }
        sameHostScopedOrFocusCalls += 1
        throw new Error(`unexpected ${method}`)
      }) as FocusOrcaApi['host']['call']
    }
  }
  assert.deepEqual(
    await handlePinsFocus(sameHostDupOrca, store, { target: candidateTarget }, undefined, {
      remoteBridge: unavailableCliBridge
    }),
    { focused: false, reason: 'ambiguous_target' }
  )
  assert.equal(sameHostScopedOrFocusCalls, 0)

  // Duplicate CLI paired env still rejects immediately as ambiguous_target without falling back to Host API.
  const dupCliRunner: CliRunner = async (args) => {
    if (args[0] === 'host' && args[1] === 'list') {
      return JSON.stringify({
        ok: true,
        result: {
          hosts: [
            { kind: 'environment', id: 'env-test', name: 'box-1', selector: '--environment box-1' },
            { kind: 'environment', id: 'env-test', name: 'box-2', selector: '--environment box-2' }
          ]
        }
      })
    }
    throw new Error(`unexpected cli args: ${args.join(' ')}`)
  }
  let hostCalledOnDupCli = false
  const guardOrca: FocusOrcaApi = {
    api: { major: 1, minor: 10 },
    host: {
      has: () => true,
      call: (() => {
        hostCalledOnDupCli = true
        throw new Error('ambiguous CLI env must not fall back to Host API')
      }) as FocusOrcaApi['host']['call']
    }
  }
  assert.deepEqual(
    await handlePinsFocus(guardOrca, store, { target: candidateTarget }, undefined, {
      remoteBridge: createCliRemoteBridge(dupCliRunner)
    }),
    { focused: false, reason: 'ambiguous_target' }
  )
  assert.equal(hostCalledOnDupCli, false)
})
