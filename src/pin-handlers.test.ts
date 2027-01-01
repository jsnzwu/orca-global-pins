import type { HostApi, HostApiVersion, HostMethodFor, HostResult, JsonValue } from 'orca/host'
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi, PanelRequestContext } from 'orca/worker'
import { listCandidates } from './discovery'
import { handlePinsFocus } from './focus'
import {
  handlePinsAdd,
  handlePinsList,
  handlePinsPrune,
  handlePinsRemove,
  handlePinsReorder,
  type PinHandlersOrcaApi
} from './pin-handlers'
import {
  MAX_ENVELOPE_BYTES,
  MAX_ID_LENGTH,
  PIN_STORAGE_KEY,
  pinTargetKey,
  shortTargetId,
  type PinRecord,
  type SessionTarget,
  type TerminalTarget
} from './pins'
import type {
  PinsAddResult,
  PinsCandidatesResult,
  PinsChangedEvent,
  PinsListResult,
  PinsRemoveResult
} from './protocol'
import { createCliRemoteBridge } from './remote-bridge'
import { createPinsStore, type PinsStorage } from './store'
import * as workerMain from './worker'

type MockHostHandlers = {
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
}

function createFakeOrca(options: {
  api?: HostApiVersion
  methods?: readonly string[]
  handlers?: MockHostHandlers
}): {
  orca: PinHandlersOrcaApi
  calls: { method: string; params: unknown; hasSignal: boolean }[]
  posts: { event: string; payload: unknown }[]
} {
  const api = options.api ?? { major: 1, minor: 10 }
  const available = new Set(options.methods ?? ['workspace.list', 'terminal.list', 'agents.list'])
  const handlers = options.handlers ?? {}
  const calls: { method: string; params: unknown; hasSignal: boolean }[] = []
  const posts: { event: string; payload: unknown }[] = []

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
      const handler = handlers[method as keyof MockHostHandlers] as
        | ((p: unknown, s?: AbortSignal) => unknown)
        | undefined
      if (!handler) {
        throw hostError('action_failed', `No mock handler for ${method}`)
      }
      return (await handler(params, callOpts?.signal)) as HostResult<M>
    }
  }

  const panels: OrcaWorkerApi['panels'] = {
    handle() {
      return { dispose() {} }
    },
    post(event: string, payload: unknown) {
      posts.push({ event, payload })
    }
  }

  return { orca: { api, host, panels }, calls, posts }
}

function createMemoryStorage(initial: Record<string, JsonValue> = {}): {
  storage: PinsStorage
  data: Record<string, JsonValue>
  setCalls: number
} {
  const state = {
    data: { ...initial } as Record<string, JsonValue>,
    setCalls: 0
  }
  const storage: PinsStorage = {
    async get(key: string): Promise<JsonValue | null> {
      return Object.hasOwn(state.data, key) ? state.data[key]! : null
    },
    async set(key: string, value: JsonValue): Promise<void> {
      state.setCalls += 1
      state.data[key] = value
    }
  }
  return {
    storage,
    get data() {
      return state.data
    },
    get setCalls() {
      return state.setCalls
    }
  }
}

function mountWorkerWithCustomOrca(options: {
  api?: HostApiVersion
  methods?: readonly string[]
  handlers?: MockHostHandlers
  storage?: PinsStorage
}): {
  invoke: <T = unknown>(name: string, input?: unknown, signal?: AbortSignal) => Promise<T>
  calls: { method: string; params: unknown; hasSignal: boolean }[]
  posts: { event: string; payload: unknown }[]
  storageData: Record<string, JsonValue>
} {
  const { orca, calls, posts } = createFakeOrca(options)
  const mem = createMemoryStorage()
  const activeStorage = options.storage ?? mem.storage
  const registered = new Map<
    string,
    (input: unknown, context: PanelRequestContext) => unknown | Promise<unknown>
  >()

  const fakeWorkerApi = {
    api: orca.api,
    host: orca.host,
    grantedCapabilities: ['storage:own', 'workspace:read', 'agent:read'],
    panels: {
      handle(name: string, handler: (input: unknown, context: PanelRequestContext) => unknown) {
        registered.set(name, handler)
        return { dispose() {} }
      },
      post(event: string, payload: unknown) {
        posts.push({ event, payload })
      }
    },
    storage: {
      get: (key: string) => activeStorage.get(key),
      set: (key: string, value: JsonValue) => activeStorage.set(key, value),
      async delete() {},
      async keys() {
        return []
      },
      onDidChange() {
        return { dispose() {} }
      }
    },
    commands: {
      register() {
        return { dispose() {} }
      }
    },
    events: {
      on() {
        return { dispose() {} }
      }
    },
    hooks: {
      on() {
        return { dispose() {} }
      }
    },
    settings: {
      async get() {
        return {}
      },
      async set() {},
      onDidChange() {
        return { dispose() {} }
      }
    },
    statusBar: {
      update() {}
    }
  } as unknown as OrcaWorkerApi

  workerMain.default(fakeWorkerApi)

  return {
    async invoke<T = unknown>(name: string, input?: unknown, signal?: AbortSignal): Promise<T> {
      const handler = registered.get(name)
      if (!handler) {
        throw new Error(`Handler not registered: ${name}`)
      }
      const controller = new AbortController()
      return (await handler(input, { signal: signal ?? controller.signal })) as T
    },
    calls,
    posts,
    storageData: mem.data
  }
}

const SESSION_A: SessionTarget = {
  kind: 'session',
  hostId: 'local',
  workspaceId: 'ws-alpha',
  agent: 'claude',
  sessionId: 'sess-alpha-11112222'
}

const TERMINAL_A: TerminalTarget = {
  kind: 'terminal',
  hostId: 'local',
  workspaceId: 'ws-alpha',
  terminalId: 'term-alpha-33334444'
}

const SESSION_NULL_HOST: SessionTarget = {
  kind: 'session',
  hostId: null,
  workspaceId: 'ws-folder',
  agent: 'codex',
  sessionId: 'sess-folder-55556666'
}

const TERMINAL_MISSING_WS: TerminalTarget = {
  kind: 'terminal',
  hostId: 'ssh:build-box',
  workspaceId: 'ws-deleted',
  terminalId: 'term-gone-77778888'
}

test('pins.list returns empty list without calling workspace.list when no pins are saved', async () => {
  const host = mockHost({
    results: {
      'workspace.list': { workspaces: [], truncated: false }
    }
  })
  const worker = await mountWorker(workerMain, { host })

  const result = (await worker.request('pins.list')) as PinsListResult
  assert.equal(result.revision, 0)
  assert.deepEqual(result.pins, [])
  assert.equal(result.storageError, undefined)
  assert.equal(result.discoveryStatus?.truncated, false)
  assert.equal(typeof result.discoveryStatus?.sessionsSupported, 'boolean')
  assert.equal(typeof result.discoveryStatus?.focusSupported, 'boolean')
  assert.equal(host.callsOf('workspace.list').length, 0)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('pins.list preserves exact stored order, deduplicates workspace queries, enriches live session/terminal names and states, and keeps removed-workspace pins visible', async () => {
  const storedPins: PinRecord[] = [
    {
      target: TERMINAL_MISSING_WS,
      snapshot: { workspaceName: 'old-release', projectName: 'infra' }
    },
    {
      target: SESSION_A,
      snapshot: { workspaceName: 'stale-alpha', projectName: 'old-proj' }
    },
    {
      target: TERMINAL_A,
      snapshot: { workspaceName: 'stale-alpha', projectName: 'old-proj' }
    },
    {
      target: SESSION_NULL_HOST,
      snapshot: { workspaceName: 'scratch-folder' }
    }
  ]

  const mem = createMemoryStorage({
    [PIN_STORAGE_KEY]: {
      version: 1,
      revision: 4,
      pins: storedPins as unknown as JsonValue
    }
  })

  const harness = mountWorkerWithCustomOrca({
    methods: ['workspace.list', 'terminal.list', 'agents.list', 'terminal.focus'],
    storage: mem.storage,
    handlers: {
      'workspace.list': () => ({
        truncated: false,
        workspaces: [
          {
            id: 'ws-alpha',
            kind: 'worktree',
            name: 'feat/global-pins',
            project: 'orca-global-pins',
            path: '/Users/dev/worktrees/orca-global-pins',
            branch: 'feat/global-pins',
            hostId: 'local'
          },
          {
            id: 'ws-folder',
            kind: 'folder',
            name: 'notes',
            project: null,
            path: '/Users/dev/notes',
            branch: null,
            hostId: null
          }
        ]
      }),
      'terminal.list': ({ workspaceId }) => {
        if (workspaceId === 'ws-alpha') {
          return {
            truncated: false,
            terminals: [
              { id: 'term-session-a', title: 'claude' },
              { id: TERMINAL_A.terminalId, title: 'Dev server' }
            ]
          }
        }
        return {
          truncated: false,
          terminals: [{ id: 'term-folder-1', title: null as unknown as string }]
        }
      },
      'agents.list': ({ workspaceId } = {}) => {
        if (workspaceId === 'ws-alpha') {
          return {
            agents: [
              {
                terminalId: 'term-session-a',
                title: 'Implement handlers',
                agent: 'claude',
                state: 'working',
                stateStartedAt: 1000,
                sessionId: SESSION_A.sessionId
              }
            ]
          }
        }
        return {
          agents: [
            {
              terminalId: 'term-folder-1',
              title: null,
              agent: 'codex',
              state: 'waiting',
              stateStartedAt: 2000,
              sessionId: SESSION_NULL_HOST.sessionId
            }
          ]
        }
      }
    }
  })

  const result = await harness.invoke<PinsListResult>('pins.list')
  assert.equal(result.revision, 4)
  assert.equal(result.storageError, undefined)
  assert.deepEqual(result.discoveryStatus, {
    truncated: false,
    sessionsSupported: true,
    focusSupported: true
  })

  // Exact stored order preserved
  assert.deepEqual(
    result.pins.map((item) => item.target),
    [TERMINAL_MISSING_WS, SESSION_A, TERMINAL_A, SESSION_NULL_HOST]
  )

  // Removed workspace pin stays visible with snapshot fallback and disambiguator
  const gone = result.pins[0]!
  assert.equal(gone.availability, 'unavailable')
  assert.equal(gone.reason, 'workspace_missing')
  assert.equal(gone.workspaceName, 'old-release')
  assert.equal(gone.projectName, 'infra')
  assert.equal(gone.hostLabel, 'ssh:build-box')
  assert.equal(gone.label, 'Terminal')
  assert.equal(gone.disambiguator, shortTargetId(TERMINAL_MISSING_WS.terminalId))

  // Live session enriched with live title, workspace/project, state, hostLabel
  const liveSession = result.pins[1]!
  assert.equal(liveSession.availability, 'available')
  assert.equal(liveSession.reason, undefined)
  assert.equal(liveSession.label, 'Implement handlers')
  assert.equal(liveSession.workspaceName, 'feat/global-pins')
  assert.equal(liveSession.projectName, 'orca-global-pins')
  assert.equal(liveSession.hostLabel, 'local')
  assert.equal(liveSession.agentState, 'working')
  assert.equal(liveSession.disambiguator, undefined)

  // Live terminal enriched with live title
  const liveTerminal = result.pins[2]!
  assert.equal(liveTerminal.availability, 'available')
  assert.equal(liveTerminal.reason, undefined)
  assert.equal(liveTerminal.label, 'Dev server')
  assert.equal(liveTerminal.workspaceName, 'feat/global-pins')
  assert.equal(liveTerminal.projectName, 'orca-global-pins')
  assert.equal(liveTerminal.hostLabel, 'local')
  assert.equal(liveTerminal.disambiguator, undefined)

  // Live session with null hostId and missing title uses generic agent label + shortTargetId disambiguator
  const nullHostSession = result.pins[3]!
  assert.equal(nullHostSession.availability, 'available')
  assert.equal(nullHostSession.label, 'codex')
  assert.equal(nullHostSession.workspaceName, 'notes')
  assert.equal(nullHostSession.hostLabel, undefined)
  assert.equal(nullHostSession.agentState, 'waiting')
  assert.equal(nullHostSession.disambiguator, shortTargetId(SESSION_NULL_HOST.sessionId))

  // Verify no raw paths or full session IDs leak into display fields
  const serialized = JSON.stringify(result.pins.map((p) => ({
    label: p.label,
    workspaceName: p.workspaceName,
    projectName: p.projectName,
    hostLabel: p.hostLabel,
    disambiguator: p.disambiguator
  })))
  assert.equal(serialized.includes('/Users/dev'), false)
  assert.equal(serialized.includes(SESSION_NULL_HOST.sessionId), false)

  // Workspace list called ONCE, ws-alpha queried ONCE despite two pins sharing it
  assert.equal(harness.calls.filter((c) => c.method === 'workspace.list').length, 1)
  assert.equal(
    harness.calls.filter((c) => c.method === 'terminal.list' && (c.params as { workspaceId: string }).workspaceId === 'ws-alpha').length,
    1
  )
  assert.equal(
    harness.calls.filter((c) => c.method === 'agents.list' && (c.params as { workspaceId: string }).workspaceId === 'ws-alpha').length,
    1
  )
})

test('pins.list adds disambiguators when two live pins share the same display label', async () => {
  const target1: TerminalTarget = {
    kind: 'terminal',
    hostId: 'local',
    workspaceId: 'ws-alpha',
    terminalId: 'term-aaa-11111111'
  }
  const target2: TerminalTarget = {
    kind: 'terminal',
    hostId: 'local',
    workspaceId: 'ws-alpha',
    terminalId: 'term-bbb-22222222'
  }
  const mem = createMemoryStorage({
    [PIN_STORAGE_KEY]: {
      version: 1,
      revision: 2,
      pins: [
        { target: target1, snapshot: { workspaceName: 'main' } },
        { target: target2, snapshot: { workspaceName: 'main' } }
      ]
    }
  })

  const { orca } = createFakeOrca({
    handlers: {
      'workspace.list': () => ({
        truncated: false,
        workspaces: [
          { id: 'ws-alpha', kind: 'worktree', name: 'main', project: 'app', path: '/repo', branch: 'main', hostId: 'local' }
        ]
      }),
      'terminal.list': () => ({
        truncated: false,
        terminals: [
          { id: target1.terminalId, title: 'Build' },
          { id: target2.terminalId, title: 'build' }
        ]
      }),
      'agents.list': () => ({ agents: [] })
    }
  })

  const result = await handlePinsList(orca, createPinsStore(mem.storage))
  assert.equal(result.pins[0]?.disambiguator, shortTargetId(target1.terminalId))
  assert.equal(result.pins[1]?.disambiguator, shortTargetId(target2.terminalId))
})

test('pins.list distinguishes available vs unavailable vs unverified across truncation, API < 1.10, ambiguity, no_live_terminal, and host errors without hiding saved pins', async () => {
  // 1) Truncated workspace list -> missing workspace is unverified (truncated_lookup), never unavailable
  {
    const mem = createMemoryStorage({
      [PIN_STORAGE_KEY]: {
        version: 1,
        revision: 1,
        pins: [{ target: TERMINAL_MISSING_WS, snapshot: { workspaceName: 'ws-del' } }]
      }
    })
    const { orca } = createFakeOrca({
      handlers: {
        'workspace.list': () => ({ truncated: true, workspaces: [] })
      }
    })
    const res = await handlePinsList(orca, createPinsStore(mem.storage))
    assert.equal(res.pins.length, 1)
    assert.equal(res.pins[0]?.availability, 'unverified')
    assert.equal(res.pins[0]?.reason, 'truncated_lookup')
    assert.equal(res.discoveryStatus?.truncated, true)
    assert.equal(res.discoveryStatus?.reason, 'truncated_lookup')
  }

  // 2) Truncated terminal list -> missing terminal and unattached session are unverified (truncated_lookup)
  {
    const mem = createMemoryStorage({
      [PIN_STORAGE_KEY]: {
        version: 1,
        revision: 2,
        pins: [
          { target: TERMINAL_A, snapshot: { workspaceName: 'alpha' } },
          { target: SESSION_A, snapshot: { workspaceName: 'alpha' } }
        ]
      }
    })
    const { orca } = createFakeOrca({
      handlers: {
        'workspace.list': () => ({
          truncated: false,
          workspaces: [
            { id: 'ws-alpha', kind: 'worktree', name: 'alpha', project: null, path: '/a', branch: 'main', hostId: 'local' }
          ]
        }),
        'terminal.list': () => ({ truncated: true, terminals: [] }),
        'agents.list': () => ({
          agents: [
            {
              terminalId: 'term-beyond-50',
              title: 'Busy session',
              agent: 'claude',
              state: 'working',
              stateStartedAt: 1,
              sessionId: SESSION_A.sessionId
            }
          ]
        })
      }
    })
    const res = await handlePinsList(orca, createPinsStore(mem.storage))
    assert.equal(res.pins[0]?.availability, 'unverified')
    assert.equal(res.pins[0]?.reason, 'truncated_lookup')
    assert.equal(res.pins[1]?.availability, 'unverified')
    assert.equal(res.pins[1]?.reason, 'truncated_lookup')
    assert.equal(res.discoveryStatus?.truncated, true)
    assert.equal(res.discoveryStatus?.reason, 'truncated_lookup')
  }

  // 3) Non-truncated lookup: missing terminal -> unavailable (not_found), unattached session -> unavailable (no_live_terminal),
  //    missing session -> unavailable (not_found), duplicate session -> unverified (ambiguous_target)
  {
    const unattachedSession: SessionTarget = {
      kind: 'session',
      hostId: 'local',
      workspaceId: 'ws-alpha',
      agent: 'claude',
      sessionId: 'sess-unattached'
    }
    const ambiguousSession: SessionTarget = {
      kind: 'session',
      hostId: 'local',
      workspaceId: 'ws-alpha',
      agent: 'claude',
      sessionId: 'sess-dup'
    }
    const missingSession: SessionTarget = {
      kind: 'session',
      hostId: 'local',
      workspaceId: 'ws-alpha',
      agent: 'claude',
      sessionId: 'sess-absent'
    }
    const mem = createMemoryStorage({
      [PIN_STORAGE_KEY]: {
        version: 1,
        revision: 4,
        pins: [
          { target: TERMINAL_A, snapshot: { workspaceName: 'alpha' } },
          { target: unattachedSession, snapshot: { workspaceName: 'alpha' } },
          { target: ambiguousSession, snapshot: { workspaceName: 'alpha' } },
          { target: missingSession, snapshot: { workspaceName: 'alpha' } }
        ]
      }
    })
    const { orca, posts } = createFakeOrca({
      handlers: {
        'workspace.list': () => ({
          truncated: false,
          workspaces: [
            { id: 'ws-alpha', kind: 'worktree', name: 'alpha', project: null, path: '/a', branch: 'main', hostId: 'local' }
          ]
        }),
        'terminal.list': () => ({
          truncated: false,
          terminals: [{ id: 'term-1', title: 'Other' }]
        }),
        'agents.list': () => ({
          agents: [
            {
              terminalId: null,
              title: 'Detached',
              agent: 'claude',
              state: 'done',
              stateStartedAt: 1,
              sessionId: unattachedSession.sessionId
            },
            {
              terminalId: 'term-1',
              title: 'Dup 1',
              agent: 'claude',
              state: 'working',
              stateStartedAt: 2,
              sessionId: ambiguousSession.sessionId
            },
            {
              terminalId: 'term-1',
              title: 'Dup 2',
              agent: 'claude',
              state: 'working',
              stateStartedAt: 3,
              sessionId: ambiguousSession.sessionId
            }
          ]
        })
      }
    })
    const res = await handlePinsList(orca, createPinsStore(mem.storage))
    // Closed terminal, session with no pane and absent session are confirmed gone on a complete
    // lookup and flagged, never removed; the ambiguous session is not flagged.
    assert.deepEqual(
      res.pins.map((p) => [p.availability, p.reason, p.confirmedGone]),
      [
        ['unavailable', 'not_found', true],
        ['unavailable', 'no_live_terminal', true],
        ['unverified', 'ambiguous_target', undefined],
        ['unavailable', 'not_found', true]
      ]
    )
    assert.equal(res.revision, 4)
    assert.deepEqual(posts, [])
    const stored = mem.data[PIN_STORAGE_KEY] as { revision: number; pins: { target: SessionTarget }[] }
    assert.equal(stored.revision, 4)
    assert.equal(stored.pins.length, 4)
  }

  // 4) Host API < 1.10 -> sessions_unsupported for session pins, terminal pins remain available
  {
    const mem = createMemoryStorage({
      [PIN_STORAGE_KEY]: {
        version: 1,
        revision: 2,
        pins: [
          { target: SESSION_A, snapshot: { workspaceName: 'alpha' } },
          { target: TERMINAL_A, snapshot: { workspaceName: 'alpha' } }
        ]
      }
    })
    const { orca, calls } = createFakeOrca({
      api: { major: 1, minor: 9 },
      handlers: {
        'workspace.list': () => ({
          truncated: false,
          workspaces: [
            { id: 'ws-alpha', kind: 'worktree', name: 'alpha', project: null, path: '/a', branch: 'main', hostId: 'local' }
          ]
        }),
        'terminal.list': () => ({
          truncated: false,
          terminals: [{ id: TERMINAL_A.terminalId, title: 'Shell' }]
        })
      }
    })
    const res = await handlePinsList(orca, createPinsStore(mem.storage))
    assert.equal(calls.some((c) => c.method === 'agents.list'), false)
    assert.equal(res.pins[0]?.availability, 'unverified')
    assert.equal(res.pins[0]?.reason, 'sessions_unsupported')
    assert.equal(res.pins[1]?.availability, 'available')
    assert.equal(res.pins[1]?.label, 'Shell')
    assert.equal(res.discoveryStatus?.sessionsSupported, false)
    assert.equal(res.discoveryStatus?.reason, 'sessions_unsupported')
  }

  // 5) Permission denied and timeout on discovery still return all saved pins with snapshot fallbacks
  for (const [errCode, expectedReason] of [
    ['capability_denied', 'permission_denied'],
    ['timeout', 'timeout']
  ] as const) {
    const mem = createMemoryStorage({
      [PIN_STORAGE_KEY]: {
        version: 1,
        revision: 3,
        pins: [{ target: SESSION_A, snapshot: { workspaceName: 'kept-safe', projectName: 'proj' } }]
      }
    })
    const { orca } = createFakeOrca({
      handlers: {
        'workspace.list': () => {
          throw hostError(errCode, 'denied or timed out')
        }
      }
    })
    const res = await handlePinsList(orca, createPinsStore(mem.storage))
    assert.equal(res.revision, 3)
    assert.equal(res.pins.length, 1)
    assert.equal(res.pins[0]?.availability, 'unverified')
    assert.equal(res.pins[0]?.reason, expectedReason)
    assert.equal(res.pins[0]?.workspaceName, 'kept-safe')
    assert.equal(res.pins[0]?.projectName, 'proj')
    assert.equal(res.discoveryStatus?.reason, expectedReason)
  }
})

test('pins.list surfaces storageError on corrupt or v2 storage without overwriting storage', async () => {
  for (const [rawValue, expectedError] of [
    [{ broken: true } as JsonValue, 'corrupt_storage'],
    [{ version: 2, revision: 9, pins: [] } as JsonValue, 'unsupported_version']
  ] as const) {
    const host = mockHost({ storage: { [PIN_STORAGE_KEY]: rawValue } })
    const worker = await mountWorker(workerMain, { host })

    const result = (await worker.request('pins.list')) as PinsListResult
    assert.deepEqual(result, {
      revision: 0,
      pins: [],
      storageError: expectedError
    })
    assert.equal(host.callsOf('storage.set').length, 0)
    assert.deepEqual(host.data().storage[PIN_STORAGE_KEY], rawValue)
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  }
})

test('pins.add validates live discovery, derives path-free snapshot, commits once, broadcasts one pins.changed, and handles duplicate no-ops', async () => {
  const host = mockHost({
    results: {
      'workspace.list': {
        truncated: false,
        workspaces: [
          {
            id: 'ws-alpha',
            kind: 'worktree',
            name: 'feat/pins',
            project: 'orca-global-pins',
            path: '/secret/home/path/orca-global-pins',
            branch: 'feat/pins',
            hostId: 'local'
          }
        ]
      },
      'terminal.list': {
        truncated: false,
        terminals: [
          { id: 'term-session-1', title: 'Agent pane' },
          { id: TERMINAL_A.terminalId, title: 'Dev server' }
        ]
      },
      'agents.list': {
        agents: [
          {
            terminalId: 'term-session-1',
            title: 'Code review',
            agent: 'claude',
            state: 'working',
            stateStartedAt: 1000,
            sessionId: SESSION_A.sessionId
          }
        ]
      }
    }
  })

  const worker = await mountWorker(workerMain, { host })

  const addedSession = (await worker.request('pins.add', { target: SESSION_A })) as PinsAddResult
  assert.deepEqual(addedSession, { revision: 1, added: true })
  assert.deepEqual(worker.posts, [{ event: 'pins.changed', payload: { revision: 1 } as PinsChangedEvent }])

  // Snapshot stored without raw paths or titles
  const saved = host.data().storage[PIN_STORAGE_KEY] as {
    version: number
    revision: number
    pins: PinRecord[]
  }
  assert.equal(saved.version, 1)
  assert.equal(saved.revision, 1)
  assert.deepEqual(saved.pins, [
    {
      target: SESSION_A,
      snapshot: { workspaceName: 'feat/pins', projectName: 'orca-global-pins' }
    }
  ])

  // Duplicate add is a no-op with NO new discovery call, NO storage.set, and NO pins.changed event
  const wsCallsBeforeDup = host.callsOf('workspace.list').length
  const setCallsBeforeDup = host.callsOf('storage.set').length
  const dup = (await worker.request('pins.add', { target: SESSION_A })) as PinsAddResult
  assert.deepEqual(dup, { revision: 1, added: false })
  assert.equal(host.callsOf('workspace.list').length, wsCallsBeforeDup)
  assert.equal(host.callsOf('storage.set').length, setCallsBeforeDup)
  assert.equal(worker.posts.length, 1)

  // Add terminal target -> revision 2 and one more pins.changed
  const addedTerminal = (await worker.request('pins.add', { target: TERMINAL_A })) as PinsAddResult
  assert.deepEqual(addedTerminal, { revision: 2, added: true })
  assert.deepEqual(worker.posts, [
    { event: 'pins.changed', payload: { revision: 1 } },
    { event: 'pins.changed', payload: { revision: 2 } }
  ])

  // pins.candidates marks saved targets as alreadyPinned: true
  const candidates = (await worker.request('pins.candidates', {
    hostId: 'local',
    workspaceId: 'ws-alpha'
  })) as PinsCandidatesResult
  assert.equal(candidates.candidates.length, 2)
  assert.equal(candidates.candidates[0]?.alreadyPinned, true)
  assert.equal(candidates.candidates[1]?.alreadyPinned, true)

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('pins.add rejects missing, unverified, unattached, ambiguous, and API < 1.10 targets without mutating storage or emitting pins.changed', async () => {
  const unattachedSession: SessionTarget = {
    kind: 'session',
    hostId: 'local',
    workspaceId: 'ws-alpha',
    agent: 'claude',
    sessionId: 'sess-unattached'
  }
  const ambiguousSession: SessionTarget = {
    kind: 'session',
    hostId: 'local',
    workspaceId: 'ws-alpha',
    agent: 'claude',
    sessionId: 'sess-dup'
  }
  const missingSession: SessionTarget = {
    kind: 'session',
    hostId: 'local',
    workspaceId: 'ws-alpha',
    agent: 'claude',
    sessionId: 'sess-missing'
  }
  const missingTerminal: TerminalTarget = {
    kind: 'terminal',
    hostId: 'local',
    workspaceId: 'ws-alpha',
    terminalId: 'term-missing'
  }

  const mem = createMemoryStorage()
  const store = createPinsStore(mem.storage)
  const { orca, posts } = createFakeOrca({
    handlers: {
      'workspace.list': () => ({
        truncated: false,
        workspaces: [
          { id: 'ws-alpha', kind: 'worktree', name: 'alpha', project: 'proj', path: '/a', branch: 'main', hostId: 'local' }
        ]
      }),
      'terminal.list': () => ({
        truncated: false,
        terminals: [{ id: 'term-1', title: 'Main' }]
      }),
      'agents.list': () => ({
        agents: [
          { terminalId: null, title: 'Detached', agent: 'claude', state: 'done', stateStartedAt: 1, sessionId: unattachedSession.sessionId },
          { terminalId: 'term-1', title: 'Dup A', agent: 'claude', state: 'working', stateStartedAt: 2, sessionId: ambiguousSession.sessionId },
          { terminalId: 'term-1', title: 'Dup B', agent: 'claude', state: 'working', stateStartedAt: 3, sessionId: ambiguousSession.sessionId }
        ]
      })
    }
  })

  assert.deepEqual(await handlePinsAdd(orca, store, { target: TERMINAL_MISSING_WS }), {
    revision: 0,
    added: false,
    reason: 'workspace_missing'
  })
  assert.deepEqual(await handlePinsAdd(orca, store, { target: unattachedSession }), {
    revision: 0,
    added: false,
    reason: 'no_live_terminal'
  })
  assert.deepEqual(await handlePinsAdd(orca, store, { target: ambiguousSession }), {
    revision: 0,
    added: false,
    reason: 'ambiguous_target'
  })
  assert.deepEqual(await handlePinsAdd(orca, store, { target: missingSession }), {
    revision: 0,
    added: false,
    reason: 'not_found'
  })
  assert.deepEqual(await handlePinsAdd(orca, store, { target: missingTerminal }), {
    revision: 0,
    added: false,
    reason: 'not_found'
  })

  // API < 1.10 rejects adding a session target with sessions_unsupported
  const legacy = createFakeOrca({
    api: { major: 1, minor: 9 },
    handlers: {
      'workspace.list': () => ({
        truncated: false,
        workspaces: [
          { id: 'ws-alpha', kind: 'worktree', name: 'alpha', project: 'proj', path: '/a', branch: 'main', hostId: 'local' }
        ]
      }),
      'terminal.list': () => ({
        truncated: false,
        terminals: [{ id: 'term-1', title: 'Main' }]
      })
    }
  })
  assert.deepEqual(await handlePinsAdd(legacy.orca, store, { target: SESSION_A }), {
    revision: 0,
    added: false,
    reason: 'sessions_unsupported'
  })

  // Aborted signal cancels without mutating
  const abortController = new AbortController()
  abortController.abort()
  assert.deepEqual(await handlePinsAdd(orca, store, { target: SESSION_A }, abortController.signal), {
    revision: 0,
    added: false,
    reason: 'cancelled'
  })

  assert.equal(mem.setCalls, 0)
  assert.deepEqual(posts, [])
  assert.deepEqual(legacy.posts, [])
})

test('pins.add emits no pins.changed on failed persistence, size limit refusal, or unreadable storage', async () => {
  const liveOrca = () =>
    createFakeOrca({
      handlers: {
        'workspace.list': () => ({
          truncated: false,
          workspaces: [
            { id: 'ws-alpha', kind: 'worktree', name: 'alpha', project: 'proj', path: '/a', branch: 'main', hostId: 'local' }
          ]
        }),
        'terminal.list': () => ({
          truncated: false,
          terminals: [{ id: TERMINAL_A.terminalId, title: 'Shell' }]
        }),
        'agents.list': () => ({ agents: [] })
      }
    })

  // 1) Failed storage.set
  {
    const { orca, posts } = liveOrca()
    const failingStorage: PinsStorage = {
      async get() {
        return null
      },
      async set() {
        throw hostError('timeout', 'disk stalled')
      }
    }
    const result = await handlePinsAdd(orca, createPinsStore(failingStorage), { target: TERMINAL_A })
    assert.deepEqual(result, { revision: 0, added: false, reason: 'timeout' })
    assert.deepEqual(posts, [])
  }

  // 2) Size limit exceeded
  {
    const { orca, posts } = liveOrca()
    const fillerPins: PinRecord[] = []
    const pad = 'x'.repeat(MAX_ID_LENGTH - 20)
    let index = 0
    while (JSON.stringify({ version: 1, revision: 1, pins: fillerPins }).length < MAX_ENVELOPE_BYTES - 150) {
      fillerPins.push({
        target: {
          kind: 'terminal',
          hostId: 'local',
          workspaceId: 'ws-alpha',
          terminalId: `term-${index}-${pad}`
        },
        snapshot: { workspaceName: 'alpha', projectName: 'proj' }
      })
      index += 1
    }
    const mem = createMemoryStorage({
      [PIN_STORAGE_KEY]: {
        version: 1,
        revision: 7,
        pins: fillerPins as unknown as JsonValue
      }
    })
    const result = await handlePinsAdd(orca, createPinsStore(mem.storage), { target: TERMINAL_A })
    assert.deepEqual(result, { revision: 7, added: false, reason: 'size_limit_exceeded' })
    assert.equal(mem.setCalls, 0)
    assert.deepEqual(posts, [])
  }

  // 3) Unreadable corrupt storage
  {
    const { orca, posts } = liveOrca()
    const mem = createMemoryStorage({ [PIN_STORAGE_KEY]: 'not-an-envelope' })
    const result = await handlePinsAdd(orca, createPinsStore(mem.storage), { target: TERMINAL_A })
    assert.deepEqual(result, { revision: 0, added: false, reason: 'corrupt_storage' })
    assert.equal(mem.setCalls, 0)
    assert.deepEqual(posts, [])
  }
})

test('pins.remove removes offline or missing-workspace pin without liveness checks, emits one pins.changed, and handles absent no-ops and write failures', async () => {
  const host = mockHost({
    storage: {
      [PIN_STORAGE_KEY]: {
        version: 1,
        revision: 3,
        pins: [
          { target: TERMINAL_MISSING_WS, snapshot: { workspaceName: 'deleted-ws' } },
          { target: SESSION_A, snapshot: { workspaceName: 'alpha' } }
        ]
      }
    }
  })

  const worker = await mountWorker(workerMain, { host })

  // Remove offline/deleted-workspace pin without any host discovery calls
  const removed = (await worker.request('pins.remove', { target: TERMINAL_MISSING_WS })) as PinsRemoveResult
  assert.deepEqual(removed, { revision: 4, removed: true })
  assert.equal(host.callsOf('workspace.list').length, 0)
  assert.equal(host.callsOf('terminal.list').length, 0)
  assert.equal(host.callsOf('agents.list').length, 0)
  assert.deepEqual(worker.posts, [{ event: 'pins.changed', payload: { revision: 4 } }])

  // Removing absent target is a no-op with NO storage write and NO pins.changed event
  const setCallsBeforeAbsent = host.callsOf('storage.set').length
  const absent = (await worker.request('pins.remove', { target: TERMINAL_MISSING_WS })) as PinsRemoveResult
  assert.deepEqual(absent, { revision: 4, removed: false })
  assert.equal(host.callsOf('storage.set').length, setCallsBeforeAbsent)
  assert.equal(worker.posts.length, 1)

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()

  // Failed storage.set emits no pins.changed
  const { orca, posts } = createFakeOrca({})
  const failingStorage: PinsStorage = {
    async get() {
      return {
        version: 1,
        revision: 5,
        pins: [{ target: SESSION_A, snapshot: { workspaceName: 'alpha' } }]
      } as unknown as JsonValue
    },
    async set() {
      throw hostError('action_failed', 'write error')
    }
  }
  const failed = await handlePinsRemove(orca, createPinsStore(failingStorage), { target: SESSION_A })
  assert.deepEqual(failed, { revision: 5, removed: false, reason: 'action_failed' })
  assert.deepEqual(posts, [])
})

test('pins.list, pins.add, pins.remove, and pins.prune reject malformed inputs with invalid_params and emit no pins.changed', async () => {
  const host = mockHost()
  const worker = await mountWorker(workerMain, { host })

  await assert.rejects(
    async () => {
      await (worker.request as (name: string, input?: unknown) => Promise<unknown>)('pins.list', { extra: true })
    },
    (err: unknown) => (err as { code?: unknown })?.code === 'invalid_params'
  )

  await assert.rejects(
    async () => {
      await (worker.request as (name: string, input?: unknown) => Promise<unknown>)('pins.add', {
        target: { kind: 'session', hostId: 'local', workspaceId: 'ws-1', agent: 'claude', sessionId: '   ' }
      })
    },
    (err: unknown) => (err as { code?: unknown })?.code === 'invalid_params'
  )

  await assert.rejects(
    async () => {
      await (worker.request as (name: string, input?: unknown) => Promise<unknown>)('pins.remove', {
        target: { kind: 'terminal', hostId: 'local', workspaceId: 'ws-1', terminalId: 't-1', extra: 1 }
      })
    },
    (err: unknown) => (err as { code?: unknown })?.code === 'invalid_params'
  )

  const terminal = { kind: 'terminal', hostId: 'local', workspaceId: 'ws-1', terminalId: 't-1' }
  for (const badInput of [
    undefined,
    { targets: [], revision: 1 },
    { targets: [terminal], revision: -1 },
    { targets: [terminal], revision: 1.5 },
    { targets: [{ ...terminal, terminalId: '' }], revision: 1 },
    { targets: [terminal], revision: 1, extra: true }
  ]) {
    await assert.rejects(
      async () => {
        await (worker.request as (name: string, input?: unknown) => Promise<unknown>)('pins.prune', badInput)
      },
      (err: unknown) => (err as { code?: unknown })?.code === 'invalid_params'
    )
  }

  assert.deepEqual(worker.posts, [])
  assert.equal(host.callsOf('storage.set').length, 0)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('pins.candidates marks only saved targets with alreadyPinned: true and tolerates corrupt storage', async () => {
  const host = mockHost({
    storage: {
      [PIN_STORAGE_KEY]: {
        version: 1,
        revision: 1,
        pins: [{ target: SESSION_A, snapshot: { workspaceName: 'alpha' } }]
      }
    },
    results: {
      'workspace.list': {
        truncated: false,
        workspaces: [
          { id: 'ws-alpha', kind: 'worktree', name: 'alpha', project: 'proj', path: '/a', branch: 'main', hostId: 'local' }
        ]
      },
      'terminal.list': {
        truncated: false,
        terminals: [
          { id: 'term-session-a', title: 'Agent pane' },
          { id: TERMINAL_A.terminalId, title: 'Shell' }
        ]
      },
      'agents.list': {
        agents: [
          {
            terminalId: 'term-session-a',
            title: 'Pinned agent',
            agent: 'claude',
            state: 'working',
            stateStartedAt: 100,
            sessionId: SESSION_A.sessionId
          }
        ]
      }
    }
  })

  const worker = await mountWorker(workerMain, { host })
  const res = (await worker.request('pins.candidates', {
    hostId: 'local',
    workspaceId: 'ws-alpha'
  })) as PinsCandidatesResult

  assert.equal(res.candidates.length, 2)
  assert.equal(res.candidates[0]?.kind, 'terminal')
  assert.equal(res.candidates[0]?.agent, 'claude')
  assert.equal(res.candidates[0]?.alreadyPinned, true)
  assert.equal(res.candidates[1]?.kind, 'terminal')
  assert.equal(res.candidates[1]?.alreadyPinned, undefined)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()

  // Corrupt storage does not break pins.candidates
  const corruptHost = mockHost({
    storage: { [PIN_STORAGE_KEY]: { broken: true } },
    results: {
      'workspace.list': {
        truncated: false,
        workspaces: [
          { id: 'ws-alpha', kind: 'worktree', name: 'alpha', project: 'proj', path: '/a', branch: 'main', hostId: 'local' }
        ]
      },
      'terminal.list': {
        truncated: false,
        terminals: [{ id: TERMINAL_A.terminalId, title: 'Shell' }]
      },
      'agents.list': { agents: [] }
    }
  })
  const corruptWorker = await mountWorker(workerMain, { host: corruptHost })
  const corruptCandidates = (await corruptWorker.request('pins.candidates', {
    hostId: 'local',
    workspaceId: 'ws-alpha'
  })) as PinsCandidatesResult
  assert.equal(corruptCandidates.candidates.length, 1)
  assert.equal(corruptCandidates.candidates[0]?.alreadyPinned, undefined)
  assert.deepEqual(corruptWorker.refusals, [])
  await corruptWorker.deactivate()
})

test('concurrent duplicate pins.add requests serialize and broadcast pins.changed only once', async () => {
  const mem = createMemoryStorage()
  const store = createPinsStore(mem.storage)
  const { orca, posts } = createFakeOrca({
    handlers: {
      'workspace.list': async () => {
        await Promise.resolve()
        return {
          truncated: false,
          workspaces: [
            { id: 'ws-alpha', kind: 'worktree', name: 'alpha', project: 'proj', path: '/a', branch: 'main', hostId: 'local' }
          ]
        }
      },
      'terminal.list': () => ({
        truncated: false,
        terminals: [{ id: TERMINAL_A.terminalId, title: 'Shell' }]
      }),
      'agents.list': () => ({ agents: [] })
    }
  })

  const [first, second] = await Promise.all([
    handlePinsAdd(orca, store, { target: TERMINAL_A }),
    handlePinsAdd(orca, store, { target: TERMINAL_A })
  ])

  const addedCount = Number(first.added) + Number(second.added)
  assert.equal(addedCount, 1)
  assert.equal(first.revision, 1)
  assert.equal(second.revision, 1)
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0], { event: 'pins.changed', payload: { revision: 1 } })
})

// --- Confirmed-gone pins: flagged by pins.list, deleted only through pins.prune ---

const PRUNE_WS = {
  id: 'ws-alpha',
  kind: 'worktree' as const,
  name: 'alpha',
  project: null,
  path: '/a',
  branch: 'main',
  hostId: 'local'
}

function seededPins(revision: number, targets: readonly (SessionTarget | TerminalTarget)[]) {
  return createMemoryStorage({
    [PIN_STORAGE_KEY]: {
      version: 1,
      revision,
      pins: targets.map((target) => ({ target, snapshot: { workspaceName: 'alpha' } }))
    }
  })
}

function storedTargets(data: Record<string, JsonValue>): { revision: number; targets: unknown[] } {
  const value = data[PIN_STORAGE_KEY] as { revision: number; pins: { target: unknown }[] }
  return { revision: value.revision, targets: value.pins.map((pin) => pin.target) }
}

test('pins.list keeps pins whenever absence is not proven by a complete reachable lookup', async () => {
  const cases: { name: string; handlers: MockHostHandlers; abort?: boolean }[] = [
    {
      name: 'workspace missing from a complete list',
      handlers: { 'workspace.list': () => ({ truncated: false, workspaces: [] }) }
    },
    {
      name: 'workspace list truncated',
      handlers: {
        'workspace.list': () => ({ truncated: true, workspaces: [PRUNE_WS] }),
        'terminal.list': () => ({ truncated: false, terminals: [] }),
        'agents.list': () => ({ agents: [] })
      }
    },
    {
      name: 'terminal list truncated',
      handlers: {
        'workspace.list': () => ({ truncated: false, workspaces: [PRUNE_WS] }),
        'terminal.list': () => ({ truncated: true, terminals: [] }),
        'agents.list': () => ({ agents: [] })
      }
    },
    {
      name: 'malformed terminal and agent rows',
      handlers: {
        'workspace.list': () => ({ truncated: false, workspaces: [PRUNE_WS] }),
        'terminal.list': () => ({ truncated: false, terminals: [{ id: '' }] }),
        'agents.list': () => ({
          agents: [{ terminalId: null, title: null, agent: 'claude', state: 'working', stateStartedAt: 1 }]
        })
      }
    },
    {
      name: 'required truncated flags missing',
      handlers: {
        'workspace.list': () => ({ workspaces: [PRUNE_WS] }) as unknown as HostResult<'workspace.list'>,
        'terminal.list': () => ({ terminals: [] }) as unknown as HostResult<'terminal.list'>,
        'agents.list': () => ({ agents: [] })
      }
    },
    {
      name: 'terminal list truncated flag missing',
      handlers: {
        'workspace.list': () => ({ truncated: false, workspaces: [PRUNE_WS] }),
        'terminal.list': () => ({ terminals: [] }) as unknown as HostResult<'terminal.list'>,
        'agents.list': () => ({ agents: [] })
      }
    },
    {
      name: 'terminal list failed',
      handlers: {
        'workspace.list': () => ({ truncated: false, workspaces: [PRUNE_WS] }),
        'terminal.list': () => {
          throw hostError('unavailable', 'host offline')
        }
      }
    },
    {
      name: 'workspace list denied',
      handlers: {
        'workspace.list': () => {
          throw hostError('capability_denied', 'denied')
        }
      }
    },
    {
      name: 'cancelled request',
      abort: true,
      handlers: {
        'workspace.list': () => ({ truncated: false, workspaces: [PRUNE_WS] }),
        'terminal.list': () => ({ truncated: false, terminals: [] }),
        'agents.list': () => ({ agents: [] })
      }
    }
  ]

  for (const c of cases) {
    const mem = seededPins(3, [TERMINAL_A, SESSION_A])
    const { orca, posts } = createFakeOrca({ handlers: c.handlers })
    const controller = new AbortController()
    if (c.abort) {
      controller.abort()
    }
    const res = await handlePinsList(orca, createPinsStore(mem.storage), controller.signal)
    assert.equal(res.pins.length, 2, c.name)
    assert.ok(res.pins.every((p) => p.confirmedGone === undefined), c.name)
    assert.deepEqual(storedTargets(mem.data), { revision: 3, targets: [TERMINAL_A, SESSION_A] }, c.name)
    assert.deepEqual(posts, [], c.name)
  }

  // Sessions are kept when agents.list is unsupported or failed, when the agent row points at a
  // pane missing from terminal.list (possible move), or when it is merely `done` with a live pane.
  const sessionCases: {
    name: string
    api?: HostApiVersion
    agents?: () => HostResult<'agents.list'>
  }[] = [
    { name: 'agents.list unsupported', api: { major: 1, minor: 9 } },
    {
      name: 'agents.list failed',
      agents: () => {
        throw hostError('timeout', 'slow')
      }
    },
    {
      name: 'pane moving',
      agents: () => ({
        agents: [
          { terminalId: 'term-new-pane', title: null, agent: 'claude', state: 'working', stateStartedAt: 1, sessionId: SESSION_A.sessionId }
        ]
      })
    },
    {
      name: 'terminalId field missing',
      agents: () =>
        ({
          agents: [{ title: null, agent: 'claude', state: 'working', stateStartedAt: 1, sessionId: SESSION_A.sessionId }]
        }) as unknown as HostResult<'agents.list'>
    },
    {
      name: 'done with live pane',
      agents: () => ({
        agents: [
          { terminalId: TERMINAL_A.terminalId, title: null, agent: 'claude', state: 'done', stateStartedAt: 1, sessionId: SESSION_A.sessionId }
        ]
      })
    }
  ]
  for (const c of sessionCases) {
    const mem = seededPins(3, [SESSION_A, TERMINAL_A])
    const { orca } = createFakeOrca({
      ...(c.api ? { api: c.api } : {}),
      handlers: {
        'workspace.list': () => ({ truncated: false, workspaces: [PRUNE_WS] }),
        'terminal.list': () => ({ truncated: false, terminals: [{ id: TERMINAL_A.terminalId }] }),
        ...(c.agents ? { 'agents.list': c.agents } : {})
      }
    })
    const res = await handlePinsList(orca, createPinsStore(mem.storage))
    assert.deepEqual(res.pins.map((p) => p.target), [SESSION_A, TERMINAL_A], c.name)
    assert.equal(res.pins[0]!.confirmedGone, undefined, c.name)
    assert.equal(storedTargets(mem.data).revision, 3, c.name)
  }
})

test('pins.prune deletes only the confirmed targets while the listed revision holds', async () => {
  const SESSION_B: SessionTarget = { ...SESSION_A, sessionId: 'sess-bravo-55556666' }
  const handlers: MockHostHandlers = {
    'workspace.list': () => ({ truncated: false, workspaces: [PRUNE_WS] }),
    'terminal.list': () => ({ truncated: false, terminals: [] }),
    'agents.list': () => ({ agents: [] })
  }

  // A change after the confirming list read wins: the prune writes nothing and posts nothing.
  {
    const mem = seededPins(7, [TERMINAL_A, SESSION_A])
    const store = createPinsStore(mem.storage)
    const { orca, posts } = createFakeOrca({ handlers })
    const listed = await handlePinsList(orca, store)
    const gone = listed.pins.filter((p) => p.confirmedGone).map((p) => p.target)
    assert.deepEqual(gone, [TERMINAL_A, SESSION_A])
    await store.add(SESSION_B, { workspaceName: 'alpha' })
    const stale = await handlePinsPrune(orca, store, { targets: gone, revision: listed.revision })
    assert.deepEqual(stale, { revision: 8, removed: false })
    assert.deepEqual(storedTargets(mem.data), { revision: 8, targets: [TERMINAL_A, SESSION_A, SESSION_B] })
    assert.deepEqual(posts, [])

    // Confirming the current revision removes exactly the listed targets in one commit.
    const pruned = await handlePinsPrune(orca, store, { targets: [TERMINAL_A], revision: 8 })
    assert.deepEqual(pruned, { revision: 9, removed: true })
    assert.deepEqual(storedTargets(mem.data), { revision: 9, targets: [SESSION_A, SESSION_B] })
    assert.deepEqual(posts, [{ event: 'pins.changed', payload: { revision: 9 } }])
  }

  // A failed write keeps every pin and the old revision and emits no change.
  {
    const mem = seededPins(2, [TERMINAL_A, SESSION_A])
    const failing: PinsStorage = {
      get: mem.storage.get,
      async set() {
        throw hostError('timeout', 'write timed out')
      }
    }
    const { orca, posts } = createFakeOrca({ handlers })
    const res = await handlePinsPrune(orca, createPinsStore(failing), {
      targets: [TERMINAL_A, SESSION_A],
      revision: 2
    })
    assert.deepEqual(res, { revision: 2, removed: false, reason: 'timeout' })
    assert.deepEqual(storedTargets(mem.data), { revision: 2, targets: [TERMINAL_A, SESSION_A] })
    assert.deepEqual(posts, [])
  }
})

test('pins.list flags a gone paired-remote terminal but not a disconnected one', async () => {
  const remoteTarget = (terminalId: string): TerminalTarget => ({
    kind: 'terminal',
    hostId: 'runtime:env-1',
    workspaceId: 'wt-1',
    terminalId
  })
  const live = remoteTarget('term_live')
  const offline = remoteTarget('term_offline')
  const gone = remoteTarget('term_gone')
  const bridge = createCliRemoteBridge(async (args) => {
    if (args[0] === 'host') {
      return JSON.stringify({
        ok: true,
        result: { hosts: [{ kind: 'environment', id: 'env-1', name: 'remote-box' }] }
      })
    }
    if (args[0] === 'worktree') {
      return JSON.stringify({ ok: true, result: { worktrees: [{ id: 'wt-1', displayName: 'srv' }] } })
    }
    return JSON.stringify({
      ok: true,
      result: {
        terminals: [
          { handle: 'term_live', worktreeId: 'wt-1', connected: true },
          { handle: 'term_offline', worktreeId: 'wt-1', connected: false }
        ]
      }
    })
  })
  const mem = seededPins(1, [live, offline, gone])
  const { orca, posts } = createFakeOrca({
    handlers: { 'workspace.list': () => ({ truncated: false, workspaces: [] }) }
  })
  const res = await handlePinsList(orca, createPinsStore(mem.storage), undefined, {
    remoteBridge: bridge
  })
  assert.deepEqual(res.pins.map((p) => [p.target, p.confirmedGone]), [
    [live, undefined],
    [offline, undefined],
    [gone, true]
  ])
  assert.deepEqual(storedTargets(mem.data), { revision: 1, targets: [live, offline, gone] })
  assert.deepEqual(posts, [])
})

test('a terminal pin follows its tab through /fork, agent exit, agent switch and closing', async () => {
  let terminals = [{ id: TERMINAL_A.terminalId, title: 'Tab title' }]
  let agents: HostResult<'agents.list'>['agents'] = []
  const agentRow = (
    agent: string,
    sessionId: string,
    title: string,
    state: 'working' | 'waiting' | 'done',
    stateStartedAt: number
  ) => ({ terminalId: TERMINAL_A.terminalId, title, agent, state, stateStartedAt, sessionId })
  const mem = createMemoryStorage()
  const store = createPinsStore(mem.storage)
  const focused: unknown[] = []
  const { orca } = createFakeOrca({
    methods: ['workspace.list', 'terminal.list', 'agents.list', 'terminal.focus'],
    handlers: {
      'workspace.list': () => ({ truncated: false, workspaces: [PRUNE_WS] }),
      'terminal.list': () => ({ truncated: false, terminals }),
      'agents.list': () => ({ agents }),
      ...{
        'terminal.focus': (params: unknown) => {
          focused.push(params)
          return { focused: true }
        }
      }
    }
  })
  const listed = async () => {
    const { pins } = await handlePinsList(orca, store)
    const { availability, label, agent, agentState, confirmedGone } = pins[0]!
    return { availability, label, agent, agentState, confirmedGone }
  }
  const shows = (label: string, agent?: string, agentState?: string) => ({
    availability: 'available',
    label,
    agent,
    agentState,
    confirmedGone: undefined
  })

  agents = [agentRow('antigravity', 'sess-s1', 'Before fork', 'working', 1)]
  assert.equal((await handlePinsAdd(orca, store, { target: TERMINAL_A })).added, true)
  assert.deepEqual(await listed(), shows('Before fork', 'antigravity', 'working'))

  // /fork: a new session ID on the same tab.
  agents = [agentRow('antigravity', 'sess-s2', 'After fork', 'waiting', 2)]
  assert.deepEqual(await listed(), shows('After fork', 'antigravity', 'waiting'))
  assert.deepEqual(await handlePinsFocus(orca, store, { target: TERMINAL_A }), { focused: true })
  assert.deepEqual(focused, [{ terminalId: TERMINAL_A.terminalId }])

  // An old done row next to the new working one is not ambiguous.
  agents = [
    agentRow('antigravity', 'sess-s2', 'Old row', 'done', 9),
    agentRow('antigravity', 'sess-s3', 'New row', 'working', 3)
  ]
  assert.deepEqual(await listed(), shows('New row', 'antigravity', 'working'))

  agents = [agentRow('claude', 'sess-s4', 'Claude task', 'working', 4)]
  assert.deepEqual(await listed(), shows('Claude task', 'claude', 'working'))

  agents = []
  assert.deepEqual(await listed(), shows('Tab title'))

  terminals = []
  assert.deepEqual(await listed(), {
    availability: 'unavailable',
    label: 'Terminal',
    agent: undefined,
    agentState: undefined,
    confirmedGone: true
  })
  assert.equal(mem.setCalls, 1)
})

test('a legacy session pin resolves without rewriting storage and marks its terminal candidate', async () => {
  const mem = seededPins(3, [SESSION_A])
  const stored = structuredClone(mem.data[PIN_STORAGE_KEY])
  const { orca } = createFakeOrca({
    handlers: {
      'workspace.list': () => ({ truncated: false, workspaces: [PRUNE_WS] }),
      'terminal.list': () => ({
        truncated: false,
        terminals: [
          { id: 'term-legacy', title: 'Agent pane' },
          { id: TERMINAL_A.terminalId, title: 'Shell' }
        ]
      }),
      'agents.list': () => ({
        agents: [
          {
            terminalId: 'term-legacy',
            title: 'Legacy task',
            agent: 'claude',
            state: 'working',
            stateStartedAt: 1,
            sessionId: SESSION_A.sessionId
          }
        ]
      })
    }
  })

  const [pin] = (await handlePinsList(orca, createPinsStore(mem.storage))).pins
  assert.deepEqual(
    [pin?.target, pin?.availability, pin?.label, pin?.agent, pin?.agentState],
    [SESSION_A, 'available', 'Legacy task', 'claude', 'working']
  )
  assert.equal(mem.setCalls, 0)
  assert.deepEqual(mem.data[PIN_STORAGE_KEY], stored)

  const { candidates } = await listCandidates(
    orca,
    { hostId: 'local', workspaceId: 'ws-alpha' },
    new Set([pinTargetKey(SESSION_A)])
  )
  assert.deepEqual(
    candidates.map((c) => [c.kind, c.alreadyPinned, c.pinnedKey]),
    [
      ['terminal', true, pinTargetKey(SESSION_A)],
      ['terminal', undefined, undefined]
    ]
  )
})

test('pins.reorder validates inputs, enforces revision guard, broadcasts once on change, and handles errors', async () => {
  const SESSION_B: SessionTarget = { ...SESSION_A, sessionId: 'sess-bravo-55556666' }
  const mem = seededPins(5, [TERMINAL_A, SESSION_A, SESSION_B])
  const store = createPinsStore(mem.storage)
  const { orca, posts } = createFakeOrca({})

  // Valid reorder commits and emits one pins.changed event
  const moved = await handlePinsReorder(orca, store, {
    target: SESSION_B,
    toIndex: 0,
    revision: 5
  })
  assert.deepEqual(moved, { revision: 6, reordered: true })
  assert.deepEqual(storedTargets(mem.data), {
    revision: 6,
    targets: [SESSION_B, TERMINAL_A, SESSION_A]
  })
  assert.deepEqual(posts, [{ event: 'pins.changed', payload: { revision: 6 } }])

  // Same-position no-op writes nothing and posts nothing
  posts.length = 0
  const noop = await handlePinsReorder(orca, store, {
    target: SESSION_B,
    toIndex: 0,
    revision: 6
  })
  assert.deepEqual(noop, { revision: 6, reordered: false })
  assert.deepEqual(posts, [])

  // Stale revision writes nothing and posts nothing
  const stale = await handlePinsReorder(orca, store, {
    target: SESSION_A,
    toIndex: 0,
    revision: 5
  })
  assert.deepEqual(stale, { revision: 6, reordered: false })
  assert.deepEqual(posts, [])

  // Missing target returns not_saved and posts nothing
  const missing = await handlePinsReorder(orca, store, {
    target: { kind: 'terminal', hostId: 'local', workspaceId: 'ws-alpha', terminalId: 'term-none' },
    toIndex: 0,
    revision: 6
  })
  assert.deepEqual(missing, { revision: 6, reordered: false, reason: 'not_saved' })
  assert.deepEqual(posts, [])

  // Invalid inputs reject with invalid_params
  for (const bad of [
    null,
    {},
    { target: SESSION_A, toIndex: -1, revision: 6 },
    { target: SESSION_A, toIndex: 0, revision: 6, extra: true },
    { target: { kind: 'invalid' }, toIndex: 0, revision: 6 }
  ]) {
    await assert.rejects(
      () => handlePinsReorder(orca, store, bad),
      (err: unknown) => (err as { code?: unknown })?.code === 'invalid_params'
    )
  }

  // Storage failure preserves order and emits no change
  const failing: PinsStorage = {
    get: mem.storage.get,
    async set() {
      throw hostError('timeout', 'write timed out')
    }
  }
  const failed = await handlePinsReorder(orca, createPinsStore(failing), {
    target: SESSION_A,
    toIndex: 0,
    revision: 6
  })
  assert.deepEqual(failed, { revision: 6, reordered: false, reason: 'timeout' })
  assert.deepEqual(posts, [])
})
