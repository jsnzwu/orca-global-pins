import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import type { HostApi, HostApiVersion, HostMethodFor, HostResult, JsonValue } from 'orca/host'
import type { OrcaWorkerApi, PanelRequestContext } from 'orca/worker'
import {
  discoverFocusedCandidates,
  discoverWorkspaceTargets,
  listCandidates,
  listWorkspaces,
  mapConcurrent,
  mapHostErrorToReasonCode,
  supportsScopedAgentsList,
  type DiscoveryOrcaApi
} from './discovery'
import {
  MAX_DISPLAY_LABEL_LENGTH,
  PIN_STORAGE_KEY,
  PINS_SCHEMA_VERSION,
  pinTargetKey,
  shortTargetId,
  type PinRecord
} from './pins'
import { handlePinsList, type PinHandlersOrcaApi } from './pin-handlers'
import {
  createCliRemoteBridge,
  DISABLED_REMOTE_BRIDGE,
  type CliRunner,
  type RemoteBridge
} from './remote-bridge'
import { createPinsStore, type PinsStore } from './store'
import * as workerMain from './worker'

type MockHostHandlers = {
  'workspace.readContext'?: (
    params?: unknown,
    signal?: AbortSignal
  ) => HostResult<'workspace.readContext'> | Promise<HostResult<'workspace.readContext'>>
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

function createFakeDiscoveryOrca(options: {
  api?: HostApiVersion
  methods?: readonly string[]
  handlers?: MockHostHandlers
}): {
  orca: DiscoveryOrcaApi
  calls: { method: string; params: unknown; hasSignal: boolean }[]
} {
  const api = options.api ?? { major: 1, minor: 10 }
  const available = new Set(
    options.methods ?? ['workspace.readContext', 'workspace.list', 'terminal.list', 'agents.list']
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
      const handler = handlers[method as keyof MockHostHandlers] as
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

function mountWorkerWithCustomOrca(discoveryOrca: DiscoveryOrcaApi): {
  invoke: (name: string, input: unknown, signal?: AbortSignal) => Promise<unknown>
} {
  const registered = new Map<
    string,
    (input: unknown, context: PanelRequestContext) => unknown | Promise<unknown>
  >()

  const fakeWorkerApi = {
    api: discoveryOrca.api,
    host: discoveryOrca.host,
    grantedCapabilities: ['storage:own', 'workspace:read', 'agent:read'],
    panels: {
      handle(name: string, handler: (input: unknown, context: PanelRequestContext) => unknown) {
        registered.set(name, handler)
        return { dispose() {} }
      },
      post() {}
    },
    storage: {
      async get() {
        return null
      },
      async set() {},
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
    secrets: {
      async get() {
        return null
      },
      async set() {},
      async delete() {},
      async protection() {
        return 'unavailable' as const
      }
    },
    log() {}
  } as unknown as OrcaWorkerApi

  workerMain.default(fakeWorkerApi)

  return {
    async invoke(name: string, input: unknown, signal?: AbortSignal): Promise<unknown> {
      const handler = registered.get(name)
      assert.ok(handler, `Handler ${name} must be registered`)
      const controller = new AbortController()
      return handler(input, {
        panel: { id: 'panel-1', surface: 'panel', contributionId: 'global-pins' },
        signal: signal ?? controller.signal
      })
    }
  }
}

test('pins.workspaces lists multi-host workspaces, preserves null hostId and truncation, sanitizes paths, and never opens workspaces', async () => {
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-folder-001',
            kind: 'folder',
            name: 'C:\\Users\\alice\\secret-folder',
            project: '/Users/alice/private-org',
            path: 'C:\\Users\\alice\\secret-folder',
            branch: null,
            hostId: null
          },
          {
            id: 'ws-wt-002',
            kind: 'worktree',
            name: '  feat/global-pins\r\n  ',
            project: 'orca-global-pins',
            path: '/Users/alice/dev/orca-global-pins',
            branch: 'feat/global-pins',
            hostId: 'local'
          },
          {
            id: 'ws-ssh-003',
            kind: 'worktree',
            name: 'work ~/secret/repo',
            project: 'remote-proj',
            path: '/srv/remote/repo',
            branch: 'release/v1',
            hostId: 'ssh:build-box'
          }
        ],
        truncated: true
      }
    }
  })

  const worker = await mountWorker(workerMain, { host })
  const result = await worker.request('pins.workspaces')

  assert.equal(result.truncated, true)
  assert.equal(result.reason, 'truncated_lookup')
  assert.equal(result.workspaces.length, 3)

  // First workspace: hostId null preserved, path-like name & project sanitized away
  assert.deepEqual(result.workspaces[0], {
    hostId: null,
    workspaceId: 'ws-folder-001',
    workspaceName: `Workspace ${shortTargetId('ws-folder-001')}`,
    kind: 'folder'
  })

  // Second workspace: branch-like name allowed, control chars collapsed, named host preserved
  assert.deepEqual(result.workspaces[1], {
    hostId: 'local',
    workspaceId: 'ws-wt-002',
    workspaceName: 'feat/global-pins',
    projectName: 'orca-global-pins',
    hostLabel: 'local',
    kind: 'worktree'
  })

  // Third workspace: embedded path in name falls back to safe non-path branch name
  assert.deepEqual(result.workspaces[2], {
    hostId: 'ssh:build-box',
    workspaceId: 'ws-ssh-003',
    workspaceName: 'release/v1',
    projectName: 'remote-proj',
    hostLabel: 'ssh:build-box',
    kind: 'worktree'
  })

  // Confirm raw filesystem paths never appear anywhere in serialized output
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes('alice'), false)
  assert.equal(serialized.includes('secret-folder'), false)
  assert.equal(serialized.includes('/srv/remote'), false)
  assert.equal(serialized.includes('~/secret'), false)

  // Confirm zero workspace.open calls and zero host refusals
  assert.deepEqual(host.callsOf('workspace.open'), [])
  assert.deepEqual(worker.refusals, [])

  await worker.deactivate()
})

test('pins.candidates on API 1.10+ scopes agents.list, deduplicates verified sessions, falls back on nullable fields, and disambiguates colliding labels', async () => {
  const longTitle = 'A'.repeat(MAX_DISPLAY_LABEL_LENGTH + 40)
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-main',
            kind: 'worktree',
            name: 'main',
            project: 'orca-global-pins',
            path: '/Users/alice/orca-global-pins',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'terminal.list': {
        terminals: [
          { id: 'term-sess-1', title: 'claude' },
          { id: 'term-sess-done', title: 'Codex Fallback Title' },
          { id: 'term-sess-notitle', title: '/Users/alice/secret-path' },
          { id: 'term-agent-no-session', title: 'Build' },
          { id: 'term-ordinary-build', title: 'Build' },
          { id: 'term-ordinary-blank' },
          { id: 'term-dup-a', title: 'Dup A' },
          { id: 'term-dup-b', title: 'Dup B' }
        ],
        truncated: false
      },
      'agents.list': {
        agents: [
          // Verified live session with task text that must never leak
          {
            terminalId: 'term-sess-1',
            title: longTitle,
            agent: 'claude',
            state: 'working',
            stateStartedAt: 1000,
            sessionId: 'sess-alpha-1111',
            task: { title: 'PRIVATE TASK PROMPT MUST NOT LEAK' }
          },
          // Verified session in 'done' state with null title -> falls back to live terminal title
          {
            terminalId: 'term-sess-done',
            title: null,
            agent: 'codex',
            state: 'done',
            stateStartedAt: 2000,
            sessionId: 'sess-done-2222'
          },
          // Verified session with null title and path-like terminal title -> falls back to agent + disambiguator
          {
            terminalId: 'term-sess-notitle',
            title: null,
            agent: 'gemini',
            state: 'waiting',
            stateStartedAt: 2500,
            sessionId: 'sess-notitle-3333'
          },
          // Agent lacking usable sessionId -> terminal-only fallback for term-agent-no-session
          {
            terminalId: 'term-agent-no-session',
            title: 'Unidentified Agent',
            agent: 'claude',
            state: 'working',
            stateStartedAt: 3000,
            sessionId: null
          },
          // Agent lacking agent kind -> ignored as session
          {
            terminalId: 'term-ordinary-build',
            title: 'Null Agent Kind',
            agent: null,
            state: 'working',
            stateStartedAt: 3100,
            sessionId: 'sess-null-agent'
          },
          // Agent with null terminalId or non-live terminalId -> excluded from candidates
          {
            terminalId: null,
            title: 'Detached Session',
            agent: 'claude',
            state: 'done',
            stateStartedAt: 3200,
            sessionId: 'sess-detached-4444'
          },
          {
            terminalId: 'term-nonexistent',
            title: 'Closed Pane Session',
            agent: 'codex',
            state: 'done',
            stateStartedAt: 3300,
            sessionId: 'sess-closed-5555'
          },
          // Ambiguous duplicate (agent, sessionId) across two terminals -> excluded from session candidates, terminals preserved
          {
            terminalId: 'term-dup-a',
            title: 'Ambiguous Session',
            agent: 'claude',
            state: 'working',
            stateStartedAt: 3400,
            sessionId: 'sess-ambig-6666'
          },
          {
            terminalId: 'term-dup-b',
            title: 'Ambiguous Session',
            agent: 'claude',
            state: 'working',
            stateStartedAt: 3401,
            sessionId: 'sess-ambig-6666'
          }
        ]
      }
    }
  })

  const worker = await mountWorker(workerMain, { host })
  const result = await worker.request('pins.candidates', {
    hostId: 'local',
    workspaceId: 'ws-main'
  })

  // Verify scoped agents.list({ workspaceId }) was called
  assert.deepEqual(host.callsOf('terminal.list'), [{ workspaceId: 'ws-main' }])
  assert.deepEqual(host.callsOf('agents.list'), [{ workspaceId: 'ws-main' }])
  assert.deepEqual(host.callsOf('workspace.open'), [])
  assert.deepEqual(worker.refusals, [])

  assert.equal(result.truncated, false)
  assert.equal(result.sessionsSupported, true)
  assert.equal(result.partialReason, undefined)

  // Exactly one terminal candidate per live terminal: 5 running an agent, then 3 without.
  assert.equal(result.candidates.length, 8)
  const terminalTarget = (terminalId: string) => ({
    kind: 'terminal',
    hostId: 'local',
    workspaceId: 'ws-main',
    terminalId
  })

  // Session 1: bounded label, no task leakage
  assert.deepEqual(result.candidates[0], {
    target: terminalTarget('term-sess-1'),
    kind: 'terminal',
    label: 'A'.repeat(MAX_DISPLAY_LABEL_LENGTH),
    agent: 'claude',
    agentState: 'working'
  })

  // Session 2: done state preserved, fell back to live terminal title
  assert.deepEqual(result.candidates[1], {
    target: terminalTarget('term-sess-done'),
    kind: 'terminal',
    label: 'Codex Fallback Title',
    agent: 'codex',
    agentState: 'done'
  })

  // Session 3: both titles unavailable/path-like -> agent label + shortTargetId disambiguator
  assert.deepEqual(result.candidates[2], {
    target: terminalTarget('term-sess-notitle'),
    kind: 'terminal',
    label: 'gemini',
    agent: 'gemini',
    agentState: 'waiting',
    disambiguator: shortTargetId('term-sess-notitle')
  })

  // A duplicated session key still describes each terminal it is attached to.
  for (const [index, terminalId] of [
    [3, 'term-dup-a'],
    [4, 'term-dup-b']
  ] as const) {
    assert.deepEqual(result.candidates[index], {
      target: terminalTarget(terminalId),
      kind: 'terminal',
      label: 'Ambiguous Session',
      agent: 'claude',
      agentState: 'working',
      disambiguator: shortTargetId(terminalId)
    })
  }

  // Colliding 'Build' terminal labels (one from agent fallback, one ordinary) both receive disambiguators
  assert.deepEqual(result.candidates[5], {
    target: {
      kind: 'terminal',
      hostId: 'local',
      workspaceId: 'ws-main',
      terminalId: 'term-agent-no-session'
    },
    kind: 'terminal',
    label: 'Build',
    disambiguator: shortTargetId('term-agent-no-session')
  })
  assert.deepEqual(result.candidates[6], {
    target: terminalTarget('term-ordinary-build'),
    kind: 'terminal',
    label: 'Build',
    disambiguator: shortTargetId('term-ordinary-build')
  })

  // Blank terminal title falls back to 'Terminal' + disambiguator
  assert.deepEqual(result.candidates[7], {
    target: terminalTarget('term-ordinary-blank'),
    kind: 'terminal',
    label: 'Terminal',
    disambiguator: shortTargetId('term-ordinary-blank')
  })

  // Private task data and raw paths never appear in response
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes('PRIVATE TASK PROMPT'), false)
  assert.equal(serialized.includes('secret-path'), false)

  await worker.deactivate()
})

test('discoverWorkspaceTargets exposes reusable maps and marks alreadyPinned in listCandidates', async () => {
  const { orca } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'feature-x',
            project: 'repo-a',
            path: '/tmp/repo-a',
            branch: 'feature-x',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'terminal.list': () => ({
        terminals: [
          { id: 't-1', title: 'Agent Term' },
          { id: 't-2', title: 'Shell' }
        ],
        truncated: true
      }),
      'agents.list': () => ({
        agents: [
          {
            terminalId: 't-1',
            title: 'Claude',
            agent: 'claude',
            state: 'blocked',
            stateStartedAt: 10,
            sessionId: 's-1'
          },
          {
            terminalId: null,
            title: 'Detached',
            agent: 'codex',
            state: 'done',
            stateStartedAt: 11,
            sessionId: 's-detached'
          },
          {
            terminalId: 't-2',
            title: 'Dup',
            agent: 'gemini',
            state: 'working',
            stateStartedAt: 12,
            sessionId: 's-dup'
          },
          {
            terminalId: 't-2',
            title: 'Dup',
            agent: 'gemini',
            state: 'working',
            stateStartedAt: 13,
            sessionId: 's-dup'
          }
        ]
      })
    }
  })

  const discovery = await discoverWorkspaceTargets(orca, { hostId: 'local', workspaceId: 'ws-1' })
  assert.equal(discovery.status, 'resolved')
  assert.deepEqual(discovery.snapshot, { workspaceName: 'feature-x', projectName: 'repo-a' })
  assert.equal(discovery.truncated, true)
  assert.equal(discovery.terminalsTruncated, true)
  assert.equal(discovery.partialReason, 'truncated_lookup')
  assert.equal(discovery.terminalsById.has('t-1'), true)
  assert.equal(discovery.terminalsById.has('t-2'), true)

  const sessionKey = pinTargetKey({
    kind: 'session',
    hostId: 'local',
    workspaceId: 'ws-1',
    agent: 'claude',
    sessionId: 's-1'
  })
  assert.equal(discovery.sessionsByKey.get(sessionKey)?.terminalId, 't-1')
  assert.equal(
    discovery.unattachedSessionKeys.has(
      pinTargetKey({
        kind: 'session',
        hostId: 'local',
        workspaceId: 'ws-1',
        agent: 'codex',
        sessionId: 's-detached'
      })
    ),
    true
  )
  assert.equal(
    discovery.ambiguousSessionKeys.has(
      pinTargetKey({
        kind: 'session',
        hostId: 'local',
        workspaceId: 'ws-1',
        agent: 'gemini',
        sessionId: 's-dup'
      })
    ),
    true
  )

  const pinnedSet = new Set([sessionKey])
  const candidatesRes = await listCandidates(
    orca,
    { hostId: 'local', workspaceId: 'ws-1' },
    pinnedSet
  )
  assert.equal(candidatesRes.truncated, true)
  assert.equal(candidatesRes.partialReason, 'truncated_lookup')
  assert.equal(candidatesRes.candidates[0]?.alreadyPinned, true)
  assert.equal(candidatesRes.candidates[0]?.pinnedKey, sessionKey)
  assert.equal(candidatesRes.candidates[1]?.alreadyPinned, undefined)

  // A saved terminal is its own pin, even when a legacy session pin also covers it.
  const terminalKey = pinTargetKey(candidatesRes.candidates[0]!.target)
  const both = await listCandidates(
    orca,
    { hostId: 'local', workspaceId: 'ws-1' },
    new Set([sessionKey, terminalKey])
  )
  assert.equal(both.candidates[0]?.alreadyPinned, true)
  assert.equal(both.candidates[0]?.pinnedKey, undefined)
})

test('pins.candidates rejects ambiguous workspace IDs and missing workspaces without querying terminals or agents', async () => {
  // Ambiguous workspaceId across hostId: null and hostId: 'local'
  const ambiguousHost = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-shared',
            kind: 'folder',
            name: 'local-folder',
            path: '/a',
            branch: null,
            hostId: null
          },
          {
            id: 'ws-shared',
            kind: 'worktree',
            name: 'local-wt',
            path: '/b',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }
    }
  })

  const ambigWorker = await mountWorker(workerMain, { host: ambiguousHost })
  const ambigRes = await ambigWorker.request('pins.candidates', {
    hostId: null,
    workspaceId: 'ws-shared'
  })
  assert.deepEqual(ambigRes, {
    candidates: [],
    truncated: false,
    sessionsSupported: true,
    partialReason: 'ambiguous_target'
  })
  assert.deepEqual(ambiguousHost.callsOf('terminal.list'), [])
  assert.deepEqual(ambiguousHost.callsOf('agents.list'), [])
  await ambigWorker.deactivate()

  // Missing workspace (different hostId does not match)
  const missingHost = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-only-local',
            kind: 'worktree',
            name: 'main',
            path: '/a',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }
    }
  })

  const missingWorker = await mountWorker(workerMain, { host: missingHost })
  const missingNullHost = await missingWorker.request('pins.candidates', {
    hostId: null,
    workspaceId: 'ws-only-local'
  })
  assert.deepEqual(missingNullHost, {
    candidates: [],
    truncated: false,
    sessionsSupported: true,
    partialReason: 'workspace_missing'
  })
  assert.deepEqual(missingHost.callsOf('terminal.list'), [])
  assert.deepEqual(missingHost.callsOf('agents.list'), [])
  await missingWorker.deactivate()

  // Absent from truncated workspace.list -> cannot prove missing, reports truncated_lookup
  const truncatedHost = mockHost({
    results: {
      'workspace.list': {
        workspaces: [],
        truncated: true
      }
    }
  })
  const truncWorker = await mountWorker(workerMain, { host: truncatedHost })
  const truncRes = await truncWorker.request('pins.candidates', {
    hostId: 'local',
    workspaceId: 'ws-maybe-truncated'
  })
  assert.deepEqual(truncRes, {
    candidates: [],
    truncated: true,
    sessionsSupported: true,
    partialReason: 'truncated_lookup'
  })
  assert.deepEqual(truncatedHost.callsOf('terminal.list'), [])
  await truncWorker.deactivate()
})

test('API < 1.10 (1.9) skips agents.list, reports sessionsSupported: false and sessions_unsupported, and returns verified terminal candidates', async () => {
  const { orca: orca19, calls } = createFakeDiscoveryOrca({
    api: { major: 1, minor: 9 },
    handlers: {
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-legacy',
            kind: 'worktree',
            name: 'legacy',
            path: '/tmp/legacy',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'terminal.list': () => ({
        terminals: [{ id: 'term-1', title: 'Shell 1' }],
        truncated: false
      }),
      'agents.list': () => {
        throw new Error('agents.list must never be called on API 1.9')
      }
    }
  })

  assert.equal(supportsScopedAgentsList(orca19), false)
  assert.equal(
    supportsScopedAgentsList(createFakeDiscoveryOrca({ api: { major: 1, minor: 10 } }).orca),
    true
  )
  assert.equal(
    supportsScopedAgentsList(createFakeDiscoveryOrca({ api: { major: 2, minor: 0 } }).orca),
    true
  )
  assert.equal(
    supportsScopedAgentsList(
      createFakeDiscoveryOrca({ api: { major: 1, minor: 10 }, methods: ['workspace.list', 'terminal.list'] })
        .orca
    ),
    false
  )

  const customWorker = mountWorkerWithCustomOrca(orca19)
  const result = await customWorker.invoke('pins.candidates', {
    hostId: 'local',
    workspaceId: 'ws-legacy'
  })

  assert.deepEqual(result, {
    candidates: [
      {
        target: {
          kind: 'terminal',
          hostId: 'local',
          workspaceId: 'ws-legacy',
          terminalId: 'term-1'
        },
        kind: 'terminal',
        label: 'Shell 1'
      }
    ],
    truncated: false,
    sessionsSupported: false,
    partialReason: 'sessions_unsupported'
  })

  assert.deepEqual(
    calls.map((c) => c.method),
    ['workspace.list', 'terminal.list']
  )
})

test('agents.list errors (permission_denied and timeout) preserve verified terminal candidates with appropriate partialReason', async () => {
  // Permission denied on agents.list via capability override
  const deniedHost = mockHost({
    capabilities: ['storage:own', 'workspace:read'],
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'main',
            path: '/repo',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'terminal.list': {
        terminals: [{ id: 'term-1', title: 'Dev Server' }],
        truncated: true
      }
    }
  })

  const deniedWorker = await mountWorker(workerMain, { host: deniedHost })
  const deniedRes = await deniedWorker.request('pins.candidates', {
    hostId: 'local',
    workspaceId: 'ws-1'
  })
  assert.equal(deniedRes.sessionsSupported, true)
  assert.equal(deniedRes.truncated, true)
  // Higher-priority permission_denied supersedes truncated_lookup
  assert.equal(deniedRes.partialReason, 'permission_denied')
  assert.equal(deniedRes.candidates.length, 1)
  assert.equal(deniedRes.candidates[0]?.kind, 'terminal')
  assert.equal(deniedRes.candidates[0]?.label, 'Dev Server')
  await deniedWorker.deactivate()

  // Timeout on agents.list
  const timeoutHost = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'main',
            path: '/repo',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'terminal.list': {
        terminals: [{ id: 'term-2', title: 'Tests' }],
        truncated: false
      },
      'agents.list': () => {
        throw hostError('timeout', 'Timed out reading /Users/alice/secret')
      }
    }
  })

  const timeoutWorker = await mountWorker(workerMain, { host: timeoutHost })
  const timeoutRes = await timeoutWorker.request('pins.candidates', {
    hostId: 'local',
    workspaceId: 'ws-1'
  })
  assert.equal(timeoutRes.partialReason, 'timeout')
  assert.equal(timeoutRes.candidates.length, 1)
  assert.equal(timeoutRes.candidates[0]?.label, 'Tests')
  assert.equal(JSON.stringify(timeoutRes).includes('alice'), false)
  await timeoutWorker.deactivate()
})

test('mapHostErrorToReasonCode normalizes host error codes and hides unknown errors', () => {
  assert.equal(mapHostErrorToReasonCode(hostError('capability_denied')), 'permission_denied')
  assert.equal(mapHostErrorToReasonCode(hostError('consent_required')), 'permission_denied')
  assert.equal(mapHostErrorToReasonCode(hostError('not_permitted')), 'permission_denied')
  assert.equal(mapHostErrorToReasonCode(hostError('timeout')), 'timeout')
  assert.equal(mapHostErrorToReasonCode(hostError('rate_limited')), 'rate_limited')
  assert.equal(mapHostErrorToReasonCode(hostError('unavailable')), 'host_unavailable')
  assert.equal(mapHostErrorToReasonCode(hostError('unknown_method')), 'host_unavailable')
  assert.equal(mapHostErrorToReasonCode(hostError('cancelled')), 'cancelled')
  assert.equal(mapHostErrorToReasonCode(hostError('too_large')), 'size_limit_exceeded')
  assert.equal(mapHostErrorToReasonCode(hostError('invalid_params')), 'invalid_params')
  assert.equal(mapHostErrorToReasonCode(hostError('conflict')), 'action_failed')
  assert.equal(mapHostErrorToReasonCode(new Error('/Users/alice/secret boom')), 'action_failed')

  const abortErr = new Error('aborted')
  abortErr.name = 'AbortError'
  assert.equal(mapHostErrorToReasonCode(abortErr), 'cancelled')
})

test('pins.workspaces and pins.candidates reject malformed inputs with invalid_params without calling host', async () => {
  const host = mockHost()
  const worker = await mountWorker(workerMain, { host })

  await assert.rejects(
    worker.request('pins.workspaces' as never, { extra: true } as never),
    (err: unknown) => (err as { code?: string })?.code === 'invalid_params'
  )

  const badCandidateInputs: unknown[] = [
    undefined,
    null,
    'ws-1',
    { workspaceId: 'ws-1' },
    { hostId: '', workspaceId: 'ws-1' },
    { hostId: 'local', workspaceId: '   ' },
    { hostId: 'local', workspaceId: 'ws-1', method: 'workspace.open' }
  ]

  for (const bad of badCandidateInputs) {
    await assert.rejects(
      worker.request('pins.candidates', bad as never),
      (err: unknown) => (err as { code?: string })?.code === 'invalid_params'
    )
  }

  assert.deepEqual(host.calls, [])
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('AbortSignal cancellation stops discovery before issuing further host calls', async () => {
  // 1. Pre-aborted signal makes zero host calls
  const preAborted = new AbortController()
  preAborted.abort()

  const { orca: orcaPre, calls: callsPre } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.list': () => {
        throw new Error('should not be called when already aborted')
      }
    }
  })

  const wsCancelled = await listWorkspaces(orcaPre, preAborted.signal)
  assert.deepEqual(wsCancelled, { workspaces: [], truncated: false, reason: 'cancelled' })

  const candCancelled = await listCandidates(
    orcaPre,
    { hostId: 'local', workspaceId: 'ws-1' },
    undefined,
    preAborted.signal
  )
  assert.deepEqual(candCancelled, {
    candidates: [],
    truncated: false,
    sessionsSupported: true,
    partialReason: 'cancelled'
  })
  assert.deepEqual(callsPre, [])

  // 2. Aborted after workspace.list prevents terminal.list and agents.list
  const midController = new AbortController()
  const { orca: orcaMid, calls: callsMid } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.list': () => {
        midController.abort()
        return {
          workspaces: [
            {
              id: 'ws-1',
              kind: 'worktree',
              name: 'main',
              path: '/repo',
              branch: 'main',
              hostId: 'local'
            }
          ],
          truncated: false
        }
      },
      'terminal.list': () => {
        throw new Error('terminal.list must not run after abort')
      }
    }
  })

  const customWorker = mountWorkerWithCustomOrca(orcaMid)
  const midRes = await customWorker.invoke(
    'pins.candidates',
    { hostId: 'local', workspaceId: 'ws-1' },
    midController.signal
  )
  assert.deepEqual(midRes, {
    candidates: [],
    truncated: false,
    sessionsSupported: true,
    partialReason: 'cancelled'
  })
  assert.deepEqual(
    callsMid.map((c) => c.method),
    ['workspace.list']
  )

  // 3. Aborted during parallel terminal.list + agents.list returns cancelled cleanly
  const termController = new AbortController()
  const { orca: orcaTerm, calls: callsTerm } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-1',
            kind: 'worktree',
            name: 'main',
            path: '/repo',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'terminal.list': () => {
        termController.abort()
        return { terminals: [{ id: 't-1', title: 'Shell' }], truncated: false }
      },
      'agents.list': () => ({ agents: [] })
    }
  })

  const termRes = await listCandidates(
    orcaTerm,
    { hostId: 'local', workspaceId: 'ws-1' },
    undefined,
    termController.signal
  )
  assert.deepEqual(termRes, {
    candidates: [],
    truncated: false,
    sessionsSupported: true,
    partialReason: 'cancelled'
  })
  assert.equal(callsTerm[0]?.method, 'workspace.list')
  assert.equal(callsTerm.every((c) => c.hasSignal), true)
})

test('discoverWorkspaceTargets runs terminal.list and scoped agents.list in parallel on API >= 1.10 and skips agents.list on API < 1.10', async () => {
  let releaseTerminals!: () => void
  const terminalsGate = new Promise<void>((resolve) => {
    releaseTerminals = resolve
  })
  let agentsStartedWhileTerminalsPending = false
  let terminalsFinished = false

  const { orca: parallelOrca } = createFakeDiscoveryOrca({
    api: { major: 1, minor: 10 },
    handlers: {
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-par',
            kind: 'worktree',
            name: 'main',
            project: 'App',
            projectId: 'p1',
            path: '/synthetic/app',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'terminal.list': async () => {
        await terminalsGate
        terminalsFinished = true
        return { terminals: [{ id: 't-par', title: 'claude' }], truncated: false }
      },
      'agents.list': () => {
        agentsStartedWhileTerminalsPending = !terminalsFinished
        releaseTerminals()
        return {
          agents: [
            {
              terminalId: 't-par',
              title: 'Parallel Session',
              agent: 'claude',
              state: 'working',
              stateStartedAt: 1000,
              sessionId: 'sess-par'
            }
          ]
        }
      }
    }
  })

  const parallelDiscovery = await discoverWorkspaceTargets(parallelOrca, {
    hostId: 'local',
    workspaceId: 'ws-par'
  })
  assert.equal(parallelDiscovery.status, 'resolved')
  assert.equal(agentsStartedWhileTerminalsPending, true)
  assert.equal(parallelDiscovery.sessions.length, 1)
  assert.equal(parallelDiscovery.sessions[0]?.label, 'Parallel Session')

  // Host API 1.9 must still never call agents.list.
  const { orca: legacyOrca, calls: legacyCalls } = createFakeDiscoveryOrca({
    api: { major: 1, minor: 9 },
    handlers: {
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-par',
            kind: 'worktree',
            name: 'main',
            project: 'App',
            projectId: 'p1',
            path: '/synthetic/app',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'terminal.list': () => ({
        terminals: [{ id: 't-par', title: 'Shell' }],
        truncated: false
      }),
      'agents.list': () => {
        throw new Error('agents.list must not be called on Host API 1.9')
      }
    }
  })
  const legacyDiscovery = await discoverWorkspaceTargets(legacyOrca, {
    hostId: 'local',
    workspaceId: 'ws-par'
  })
  assert.equal(legacyDiscovery.status, 'resolved')
  assert.equal(legacyDiscovery.sessionsSupported, false)
  assert.equal(
    legacyCalls.some((c) => c.method === 'agents.list'),
    false
  )
})

test('discoverFocusedCandidates resolves exact workspaceId match, orders sessions before uncovered terminals, marks pinned targets, and avoids raw path leaks', async () => {
  const { orca, calls } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.readContext': () => ({
        workspaceId: 'identity:wt2:local:ws-1',
        branch: 'main',
        displayName: 'D:\\secret\\orca-global-pins',
        terminals: [
          { id: 't-1', title: 'claude' },
          { id: 't-2', title: 'shell' }
        ]
      }),
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'identity:wt2:local:ws-1',
            kind: 'worktree',
            name: 'main',
            project: 'orca-global-pins',
            path: 'D:\\secret\\orca-global-pins',
            branch: 'main',
            hostId: 'local'
          },
          {
            id: 'identity:wt2:local:ws-2',
            kind: 'worktree',
            name: 'other',
            project: 'OtherProj',
            path: 'D:\\secret\\other',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'terminal.list': ({ workspaceId }) => {
        assert.equal(workspaceId, 'identity:wt2:local:ws-1')
        return {
          terminals: [
            { id: 't-1', title: 'claude' },
            { id: 't-2', title: 'dev server' }
          ],
          truncated: false
        }
      },
      'agents.list': ({ workspaceId } = {}) => {
        assert.equal(workspaceId, 'identity:wt2:local:ws-1')
        return {
          agents: [
            {
              terminalId: 't-1',
              title: 'Quick pin task',
              agent: 'claude',
              state: 'working',
              stateStartedAt: 1_700_000_000_000,
              sessionId: 'sess-qp-1'
            }
          ]
        }
      }
    }
  })

  const pinnedKeys = new Set([
    pinTargetKey({
      kind: 'session',
      hostId: 'local',
      workspaceId: 'identity:wt2:local:ws-1',
      agent: 'claude',
      sessionId: 'sess-qp-1'
    })
  ])

  const res = await discoverFocusedCandidates(orca, pinnedKeys)
  assert.deepEqual(res.workspace, {
    hostId: 'local',
    workspaceId: 'identity:wt2:local:ws-1',
    workspaceName: 'main',
    projectName: 'orca-global-pins',
    hostLabel: 'local',
    kind: 'worktree'
  })
  assert.equal(res.truncated, false)
  assert.equal(res.sessionsSupported, true)
  assert.equal(res.partialReason, undefined)
  assert.equal(res.candidates.length, 2)
  assert.equal(res.candidates[0].kind, 'terminal')
  assert.equal(res.candidates[0].agent, 'claude')
  assert.equal(res.candidates[0].label, 'Quick pin task')
  assert.equal(res.candidates[0].alreadyPinned, true)
  assert.equal(res.candidates[1].kind, 'terminal')
  assert.equal(res.candidates[1].label, 'dev server')
  assert.equal(res.candidates[1].alreadyPinned, undefined)
  assert.ok(!JSON.stringify(res).includes('D:\\\\secret'))
  assert.deepEqual(
    calls.map((c) => c.method),
    ['workspace.readContext', 'workspace.list', 'terminal.list', 'agents.list']
  )
})

test('discoverFocusedCandidates handles delimited ID fallback, live terminal-ID fallback, ambiguity, and never guesses from names', async () => {
  // 1. Delimited ID component (`identity:wt2:local:<uuid>`) verified by terminal.list without scanning unrelated hosts.
  const probedWorkspaces: string[] = []
  const { orca: orcaDelimited } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.readContext': () => ({
        workspaceId: '22222222-3333-4444-5555-666666666666',
        branch: 'main',
        displayName: 'orca-global-pins',
        terminals: [{ id: 'term-live-1', title: 'codex' }]
      }),
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'identity:wt2:ssh:offline:9999',
            kind: 'worktree',
            name: 'main',
            project: 'RemoteApp',
            path: '/srv/remote',
            branch: 'main',
            hostId: 'ssh:offline'
          },
          {
            id: 'identity:wt2:local:22222222-3333-4444-5555-666666666666',
            kind: 'worktree',
            name: 'main',
            project: 'orca-global-pins',
            path: 'D:\\repos\\orca-global-pins',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'terminal.list': ({ workspaceId }) => {
        probedWorkspaces.push(workspaceId)
        if (workspaceId === 'identity:wt2:local:22222222-3333-4444-5555-666666666666') {
          return { terminals: [{ id: 'term-live-1', title: 'codex' }], truncated: false }
        }
        throw hostError('host_unavailable', 'Offline host must not be probed first')
      },
      'agents.list': () => ({ agents: [] })
    }
  })

  const delimitedRes = await discoverFocusedCandidates(orcaDelimited)
  assert.equal(delimitedRes.workspace?.workspaceId, 'identity:wt2:local:22222222-3333-4444-5555-666666666666')
  assert.equal(delimitedRes.candidates.length, 1)
  assert.equal(delimitedRes.candidates[0].kind, 'terminal')
  assert.ok(!probedWorkspaces.includes('identity:wt2:ssh:offline:9999'))

  // 2. Folder `<uuid>::<path>` delimited ID with 0 terminals resolves uniquely when non-truncated.
  const { orca: orcaFolderZero } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.readContext': () => ({
        workspaceId: '11111111-2222-3333-4444-555555555555',
        branch: '',
        displayName: 'demo-folder',
        terminals: []
      }),
      'workspace.list': () => ({
        workspaces: [
          {
            id: '11111111-2222-3333-4444-555555555555::D:\\work\\demo-folder',
            kind: 'folder',
            name: 'demo-folder',
            project: 'demo-folder',
            path: 'D:\\work\\demo-folder',
            branch: null,
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'terminal.list': () => ({ terminals: [], truncated: false }),
      'agents.list': () => ({ agents: [] })
    }
  })

  const folderRes = await discoverFocusedCandidates(orcaFolderZero)
  assert.equal(
    folderRes.workspace?.workspaceId,
    '11111111-2222-3333-4444-555555555555::D:\\work\\demo-folder'
  )
  assert.deepEqual(folderRes.candidates, [])

  // 3. Missing context.workspaceId falls back to live terminal-ID matching while skipping failed workspaces.
  const { orca: orcaTermFallback } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.readContext': () => ({
        branch: 'main',
        displayName: 'SomeName',
        terminals: [{ id: 'term-owned-2', title: 'dev shell' }]
      }),
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-offline',
            kind: 'worktree',
            name: 'offline',
            path: '/offline',
            branch: 'main',
            hostId: 'ssh:down'
          },
          {
            id: 'ws-owner',
            kind: 'worktree',
            name: 'owner',
            project: 'OwnerProj',
            path: '/owner',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'terminal.list': ({ workspaceId }) => {
        if (workspaceId === 'ws-offline') {
          throw hostError('host_unavailable', 'Offline host')
        }
        return { terminals: [{ id: 'term-owned-2', title: 'dev shell' }], truncated: false }
      },
      'agents.list': () => ({ agents: [] })
    }
  })

  const termFallbackRes = await discoverFocusedCandidates(orcaTermFallback)
  assert.equal(termFallbackRes.workspace?.workspaceId, 'ws-owner')
  assert.equal(termFallbackRes.candidates.length, 1)
  assert.equal(termFallbackRes.candidates[0].label, 'dev shell')

  // 4. Ambiguous terminal ownership across workspaces returns null + ambiguous_target (never guesses).
  const { orca: orcaAmbiguous } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.readContext': () => ({
        branch: 'main',
        displayName: 'dup',
        terminals: [{ id: 'term-shared', title: 'shell' }]
      }),
      'workspace.list': () => ({
        workspaces: [
          { id: 'ws-a', kind: 'worktree', name: 'dup', path: '/a', branch: 'main', hostId: 'local' },
          { id: 'ws-b', kind: 'worktree', name: 'dup', path: '/b', branch: 'main', hostId: 'ssh:1' }
        ],
        truncated: false
      }),
      'terminal.list': () => ({ terminals: [{ id: 'term-shared', title: 'shell' }], truncated: false }),
      'agents.list': () => ({ agents: [] })
    }
  })

  const ambiguousRes = await discoverFocusedCandidates(orcaAmbiguous)
  assert.equal(ambiguousRes.workspace, null)
  assert.deepEqual(ambiguousRes.candidates, [])
  assert.equal(ambiguousRes.partialReason, 'ambiguous_target')

  // 5. No workspaceId and no terminals never guesses from matching displayName/branch alone.
  const { orca: orcaNoGuess } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.readContext': () => ({
        branch: 'main',
        displayName: 'alpha-main',
        terminals: []
      }),
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-alpha',
            kind: 'worktree',
            name: 'alpha-main',
            project: 'CoreApp',
            path: '/alpha',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      })
    }
  })

  const noGuessRes = await discoverFocusedCandidates(orcaNoGuess)
  assert.equal(noGuessRes.workspace, null)
  assert.deepEqual(noGuessRes.candidates, [])
  assert.equal(noGuessRes.partialReason, undefined)
})

test('discoverFocusedCandidates gracefully handles null context, unsupported host method, host errors, and abort', async () => {
  // 1. Null context (no workspace focused).
  const { orca: orcaNull, calls: nullCalls } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.readContext': () => null
    }
  })
  const nullRes = await discoverFocusedCandidates(orcaNull)
  assert.deepEqual(nullRes, {
    workspace: null,
    candidates: [],
    truncated: false,
    sessionsSupported: true
  })
  assert.deepEqual(
    nullCalls.map((c) => c.method),
    ['workspace.readContext']
  )

  // 2. Host lacks workspace.readContext.
  const { orca: orcaUnsupported, calls: unsupportedCalls } = createFakeDiscoveryOrca({
    methods: ['workspace.list', 'terminal.list', 'agents.list']
  })
  const unsupportedRes = await discoverFocusedCandidates(orcaUnsupported)
  assert.deepEqual(unsupportedRes, {
    workspace: null,
    candidates: [],
    truncated: false,
    sessionsSupported: true
  })
  assert.deepEqual(unsupportedCalls, [])

  // 3. Permission denied surfaces mapped reason without throwing.
  const { orca: orcaDenied } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.readContext': () => {
        throw hostError('capability_denied', 'Missing workspace:read')
      }
    }
  })
  const deniedRes = await discoverFocusedCandidates(orcaDenied)
  assert.deepEqual(deniedRes, {
    workspace: null,
    candidates: [],
    truncated: false,
    sessionsSupported: true,
    partialReason: 'permission_denied'
  })

  // 4. Pre-aborted signal returns cancelled without calling host.
  const aborted = new AbortController()
  aborted.abort()
  const { orca: orcaAborted, calls: abortedCalls } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.readContext': () => {
        throw new Error('must not be called')
      }
    }
  })
  const abortedRes = await discoverFocusedCandidates(orcaAborted, undefined, aborted.signal)
  assert.deepEqual(abortedRes, {
    workspace: null,
    candidates: [],
    truncated: false,
    sessionsSupported: true,
    partialReason: 'cancelled'
  })
  assert.deepEqual(abortedCalls, [])
})

test('known local/SSH targets resolve from the Host API alone and Host API duplicate IDs stay ambiguous', async () => {
  let bridgeCalls = 0
  const countingBridge: RemoteBridge = {
    ...DISABLED_REMOTE_BRIDGE,
    async listPairedEnvironments() {
      bridgeCalls += 1
      return []
    },
    async listRemoteWorkspaces() {
      bridgeCalls += 1
      return { workspaces: [], truncated: false }
    }
  }
  const row = (id: string, hostId: string) => ({
    id,
    kind: 'worktree' as const,
    name: id,
    project: 'P',
    projectId: 'p',
    path: `/synthetic/${id}`,
    branch: 'main',
    hostId
  })
  const { orca } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.list': () => ({
        workspaces: [row('ws-a', 'local'), row('ws-dup', 'local'), row('ws-dup', 'ssh-1')],
        truncated: false
      }),
      'terminal.list': () => ({ terminals: [{ id: 't1', title: 'shell' }], truncated: false }),
      'agents.list': () => ({ agents: [] })
    }
  })

  const resolved = await discoverWorkspaceTargets(
    orca,
    { hostId: 'local', workspaceId: 'ws-a' },
    undefined,
    undefined,
    { remoteBridge: countingBridge }
  )
  assert.equal(resolved.status, 'resolved')
  const ambiguous = await discoverWorkspaceTargets(
    orca,
    { hostId: 'ssh-1', workspaceId: 'ws-dup' },
    undefined,
    undefined,
    { remoteBridge: countingBridge }
  )
  assert.equal(ambiguous.status, 'ambiguous')
  assert.equal(bridgeCalls, 0)
})

test('mapConcurrent preserves order and never exceeds its concurrency limit', async () => {
  let running = 0
  let peak = 0
  const out = await mapConcurrent([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    running += 1
    peak = Math.max(peak, running)
    await new Promise((resolve) => setTimeout(resolve, 8 - n))
    running -= 1
    return n * 10
  })
  assert.deepEqual(out, [10, 20, 30, 40, 50, 60, 70])
  assert.equal(peak, 3)
})

test('session display label prefers non-generic desktop-renamed agents.list titles over stale terminal.list pane titles while falling back cleanly', async () => {
  const genericTitles = [
    'bash',
    'zsh',
    'sh',
    'fish',
    'pwsh',
    'powershell',
    'cmd',
    'cmd.exe',
    'powershell.exe',
    'pwsh.exe',
    'wsl',
    'wsl.exe',
    'terminal',
    'claude',
    'codex',
    'custom-agent'
  ]

  const terminals = [
    { id: 'term-renamed', title: 'Stale Pane Title' },
    { id: 'term-path-agent', title: 'Safe Terminal Title' },
    { id: 'term-embedded-path', title: 'Safe Fallback Pane' },
    { id: 'term-paren-path', title: 'Paren Fallback Pane' },
    { id: 'term-colon-path', title: 'Colon Fallback Pane' },
    { id: 'term-double-colon-path', title: 'Double Colon Fallback Pane' },
    { id: 'term-win-double-colon-path', title: 'Win Double Colon Fallback Pane' },
    { id: 'term-quoted-path', title: 'Quoted Fallback Pane' },
    { id: 'term-backtick-path', title: 'Backtick Fallback Pane' },
    { id: 'term-typo-quote-path', title: 'Typo Quote Fallback Pane' },
    { id: 'term-markdown-path', title: 'Markdown Fallback Pane' },
    { id: 'term-underscore-path', title: 'Underscore Fallback Pane' },
    { id: 'term-underscore-md-path', title: 'Underscore MD Fallback Pane' },
    { id: 'term-at-path', title: 'At Prefix Fallback Pane' },
    { id: 'term-fw-colon-path', title: 'Fullwidth Colon Fallback Pane' },
    { id: 'term-emoji-path', title: 'Emoji Fallback Pane' },
    { id: 'term-emoji-vs-path', title: 'Emoji VS Fallback Pane' },
    { id: 'term-safe-html', title: 'Stale Pane HTML' },
    { id: 'term-safe-kv', title: 'Stale Pane KV' },
    { id: 'term-safe-url', title: 'Stale Pane URL' },
    { id: 'term-generic-no-pane', title: '/Users/dev/private-repo' },
    { id: 'term-both-missing', title: '/Users/dev/private-repo' },
    ...genericTitles.map((title, i) => ({ id: `term-generic-${i}`, title: `Pane for ${title}` }))
  ]
  const agents = [
    {
      terminalId: 'term-renamed',
      title: 'Release Hotfix',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1000,
      sessionId: 'sess-renamed'
    },
    {
      terminalId: 'term-path-agent',
      title: '/Users/dev/private-repo',
      agent: 'claude',
      state: 'waiting' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-path'
    },
    {
      terminalId: 'term-embedded-path',
      title: 'Review cwd=/private/project',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-embedded-path'
    },
    {
      terminalId: 'term-paren-path',
      title: 'Review dir(/private/project)',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-paren-path'
    },
    {
      terminalId: 'term-colon-path',
      title: 'Review cwd:/private/project',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-colon-path'
    },
    {
      terminalId: 'term-double-colon-path',
      title: 'Review worktree=repo-123::/private/project',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-double-colon-path'
    },
    {
      terminalId: 'term-win-double-colon-path',
      title: 'Review worktree=repo-123::C:\\Users\\alice\\private',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-win-double-colon-path'
    },
    {
      terminalId: 'term-quoted-path',
      title: 'Inspect ("/Users/dev/secret")',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-quoted-path'
    },
    {
      terminalId: 'term-backtick-path',
      title: 'Review cwd=`/private/project`',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-backtick-path'
    },
    {
      terminalId: 'term-typo-quote-path',
      title: 'Review cwd=\u201c/private/project\u201d',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-typo-quote-path'
    },
    {
      terminalId: 'term-markdown-path',
      title: 'Review cwd=**/private/project**',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-markdown-path'
    },
    {
      terminalId: 'term-underscore-path',
      title: 'Review cwd=/__w/private/repo',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-underscore-path'
    },
    {
      terminalId: 'term-underscore-md-path',
      title: 'Review cwd=**/__w/private/repo**',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-underscore-md-path'
    },
    {
      terminalId: 'term-at-path',
      title: 'Review @/Users/dev/ClientA/repo',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-at-path'
    },
    {
      terminalId: 'term-fw-colon-path',
      title: 'Review dir\uff1a/Users/dev/ClientA/repo',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-fw-colon-path'
    },
    {
      terminalId: 'term-emoji-path',
      title: 'Review \u{1F4C2}/Users/dev/ClientA/repo',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-emoji-path'
    },
    {
      terminalId: 'term-emoji-vs-path',
      title: 'Review \u{1F5C2}\uFE0F/Users/dev/ClientA/repo',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-emoji-vs-path'
    },
    {
      terminalId: 'term-safe-html',
      title: 'Hotfix <b>#42</b>',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-safe-html'
    },
    {
      terminalId: 'term-safe-kv',
      title: 'Deploy env=prod/us-east',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-safe-kv'
    },
    {
      terminalId: 'term-safe-url',
      title: 'Docs https://example.com/guide',
      agent: 'claude',
      state: 'working' as const,
      stateStartedAt: 1001,
      sessionId: 'sess-safe-url'
    },
    {
      terminalId: 'term-generic-no-pane',
      title: 'claude',
      agent: 'claude',
      state: 'waiting' as const,
      stateStartedAt: 1002,
      sessionId: 'sess-generic-fallback'
    },
    {
      terminalId: 'term-both-missing',
      title: '/Users/dev/private-repo',
      agent: 'claude',
      state: 'waiting' as const,
      stateStartedAt: 1003,
      sessionId: 'sess-both-missing'
    },
    ...genericTitles.map((title, i) => ({
      terminalId: `term-generic-${i}`,
      title,
      agent: title === 'custom-agent' ? 'custom-agent' : 'claude',
      state: 'working' as const,
      stateStartedAt: 1010 + i,
      sessionId: `sess-generic-${i}`
    }))
  ]

  const { orca } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-rename',
            kind: 'worktree',
            name: 'main',
            project: 'App',
            projectId: 'p1',
            path: '/synthetic/app',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'terminal.list': () => ({ terminals, truncated: false }),
      'agents.list': () => ({ agents })
    }
  })

  const discovery = await discoverWorkspaceTargets(orca, {
    hostId: 'local',
    workspaceId: 'ws-rename'
  })
  assert.equal(discovery.status, 'resolved')

  // Desktop tab rename in agents.list wins over stale terminal.list paneTitle.
  const renamed = discovery.sessions.find((s) => s.target.sessionId === 'sess-renamed')
  assert.equal(renamed?.label, 'Release Hotfix')
  assert.equal(renamed?.fallbackLabel, false)

  // A bare path title falls back safely; prose ahead of an embedded path is kept.
  const pathSanitized = discovery.sessions.find((s) => s.target.sessionId === 'sess-path')
  assert.equal(pathSanitized?.label, 'Safe Terminal Title')
  assert.equal(pathSanitized?.fallbackLabel, false)

  for (const [sessionId, expected] of [
    ['sess-embedded-path', 'Review …'],
    ['sess-paren-path', 'Review …'],
    ['sess-colon-path', 'Review …'],
    ['sess-double-colon-path', 'Review …'],
    ['sess-win-double-colon-path', 'Review …'],
    ['sess-quoted-path', 'Inspect …'],
    ['sess-backtick-path', 'Review …'],
    ['sess-typo-quote-path', 'Review cwd=“…'],
    ['sess-markdown-path', 'Review …'],
    ['sess-underscore-path', 'Review …'],
    ['sess-underscore-md-path', 'Review …'],
    ['sess-at-path', 'Review …'],
    ['sess-fw-colon-path', 'Review …'],
    ['sess-emoji-path', 'Review \u{1F4C2}…'],
    ['sess-emoji-vs-path', 'Review \u{1F5C2}\uFE0F…']
  ]) {
    const session = discovery.sessions.find((s) => s.target.sessionId === sessionId)
    assert.equal(session?.label, expected, sessionId)
    assert.equal(session?.fallbackLabel, false)
  }

  const safeHtml = discovery.sessions.find((s) => s.target.sessionId === 'sess-safe-html')
  assert.equal(safeHtml?.label, 'Hotfix <b>#42</b>')
  assert.equal(safeHtml?.fallbackLabel, false)

  // Non-path assignment/slash values and URLs remain allowed.
  const safeKv = discovery.sessions.find((s) => s.target.sessionId === 'sess-safe-kv')
  assert.equal(safeKv?.label, 'Deploy env=prod/us-east')
  assert.equal(safeKv?.fallbackLabel, false)

  const safeUrl = discovery.sessions.find((s) => s.target.sessionId === 'sess-safe-url')
  assert.equal(safeUrl?.label, 'Docs https://example.com/guide')
  assert.equal(safeUrl?.fallbackLabel, false)

  // Generic agents.list title with missing/sanitized terminal.list title falls back to safeAgentTitle.
  const genericFallback = discovery.sessions.find(
    (s) => s.target.sessionId === 'sess-generic-fallback'
  )
  assert.equal(genericFallback?.label, 'claude')
  assert.equal(genericFallback?.fallbackLabel, false)

  // Missing/sanitized titles on both sides fall back to safeAgentName with fallbackLabel: true.
  const bothMissing = discovery.sessions.find((s) => s.target.sessionId === 'sess-both-missing')
  assert.equal(bothMissing?.label, 'claude')
  assert.equal(bothMissing?.fallbackLabel, true)

  // Every generic agents.list title yields to non-generic liveTerminal.title.
  for (let i = 0; i < genericTitles.length; i++) {
    const expected = `Pane for ${genericTitles[i]}`
    const session = discovery.sessions.find((s) => s.target.sessionId === `sess-generic-${i}`)
    assert.equal(
      session?.label,
      expected,
      `generic agent title ${genericTitles[i]} should yield to live terminal title`
    )
  }
})

test('discoverWorkspaceTargets catches synchronous host.call throws without leaking raw errors and preserves verified terminals', async () => {
  const ws = {
    id: 'ws-sync',
    kind: 'worktree' as const,
    name: 'main',
    project: 'App',
    projectId: 'p1',
    path: '/synthetic/app',
    branch: 'main',
    hostId: 'local'
  }

  // 1) Synchronous permission_denied in agents.list preserves verified terminals and maps partialReason.
  const syncAgentsOrca: DiscoveryOrcaApi = {
    api: { major: 1, minor: 10 },
    host: {
      has: () => true,
      call: ((method: string) => {
        if (method === 'workspace.list') {
          return Promise.resolve({ workspaces: [ws], truncated: false })
        }
        if (method === 'terminal.list') {
          return Promise.resolve({
            terminals: [{ id: 't-sync', title: 'Shell' }],
            truncated: false
          })
        }
        if (method === 'agents.list') {
          throw hostError('permission_denied', 'Denied reading /Users/secret/agents')
        }
        throw new Error(`unexpected ${method}`)
      }) as DiscoveryOrcaApi['host']['call']
    }
  }
  const partialRes = await discoverWorkspaceTargets(syncAgentsOrca, {
    hostId: 'local',
    workspaceId: 'ws-sync'
  })
  assert.equal(partialRes.status, 'resolved')
  assert.equal(partialRes.partialReason, 'permission_denied')
  assert.equal(partialRes.terminals.length, 1)
  assert.equal(partialRes.terminals[0]?.id, 't-sync')

  // 2) Synchronous permission_denied in terminal.list maps cleanly to error status without throwing.
  const syncTermOrca: DiscoveryOrcaApi = {
    api: { major: 1, minor: 10 },
    host: {
      has: () => true,
      call: ((method: string) => {
        if (method === 'workspace.list') {
          return Promise.resolve({ workspaces: [ws], truncated: false })
        }
        if (method === 'terminal.list') {
          throw hostError('permission_denied', 'Denied reading /Users/secret/terminals')
        }
        if (method === 'agents.list') {
          return Promise.resolve({ agents: [] })
        }
        throw new Error(`unexpected ${method}`)
      }) as DiscoveryOrcaApi['host']['call']
    }
  }
  const errRes = await discoverWorkspaceTargets(syncTermOrca, {
    hostId: 'local',
    workspaceId: 'ws-sync'
  })
  assert.equal(errRes.status, 'error')
  assert.equal(errRes.partialReason, 'permission_denied')
  assert.equal(JSON.stringify(errRes).includes('secret'), false)
})

test('discoverWorkspaceTargets propagates duplicate paired env IDs and duplicate remote handles as ambiguous (unverified)', async () => {
  let workspaceListCalls = 0
  const { orca: failingWsOrca } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.list': () => {
        workspaceListCalls += 1
        throw hostError('permission_denied', 'workspace.list must not run for ambiguous paired env')
      }
    }
  })

  // 1) Ambiguous paired envId rejects BEFORE workspace.list -> status: 'ambiguous' even if workspace.list would error.
  const dupEnvBridge = {
    async listPairedEnvironments() {
      return [
        {
          envId: 'env-dup',
          runtimeHostId: 'runtime:env-dup',
          name: 'box-a',
          envSelector: 'box-a',
          ambiguous: true
        }
      ]
    },
    async listRemoteWorkspaces() {
      return { workspaces: [], truncated: false }
    },
    async listRemoteTerminals() {
      return { terminals: [], truncated: false }
    },
    async focusRemoteTerminal() {
      return { focused: false as const, reason: 'ambiguous_target' as const }
    }
  }
  const envAmbig = await discoverWorkspaceTargets(
    failingWsOrca,
    { hostId: 'runtime:env-dup', workspaceId: 'repo::/srv/app' },
    undefined,
    undefined,
    { remoteBridge: dupEnvBridge }
  )
  assert.equal(envAmbig.status, 'ambiguous')
  assert.equal(envAmbig.partialReason, 'ambiguous_target')
  assert.equal(workspaceListCalls, 0)

  const { orca } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.list': () => ({ workspaces: [], truncated: false })
    }
  })

  // 2) Duplicate remote terminal handles alongside a unique verified target:
  // preserve unique target as available while marking ambiguous sessions (regardless of agentIdentity)
  // and blocking confirmedGone.
  const dupHandleBridge = {
    async listPairedEnvironments() {
      return [
        {
          envId: 'env-ok',
          runtimeHostId: 'runtime:env-ok',
          name: 'box-ok',
          envSelector: 'box-ok'
        }
      ]
    },
    async listRemoteWorkspaces() {
      return {
        workspaces: [
          {
            hostId: 'runtime:env-ok',
            workspaceId: 'repo::/srv/app',
            workspaceName: 'app',
            hostLabel: 'box-ok'
          }
        ],
        truncated: false
      }
    },
    async listRemoteTerminals() {
      return {
        terminals: [{ handle: 'term_unique_1', title: 'Clean Shell', agentIdentity: 'claude' }],
        truncated: false,
        complete: false,
        ambiguousHandles: ['term_dup_1', 'term_dup_no_agent'],
        ambiguousSessions: [{ handle: 'term_dup_1', agentIdentity: 'codex' }]
      }
    },
    async focusRemoteTerminal() {
      return { focused: false as const, reason: 'ambiguous_target' as const }
    }
  }
  const handleAmbig = await discoverWorkspaceTargets(
    orca,
    { hostId: 'runtime:env-ok', workspaceId: 'repo::/srv/app' },
    undefined,
    undefined,
    { remoteBridge: dupHandleBridge }
  )
  assert.equal(handleAmbig.status, 'resolved')
  assert.equal(handleAmbig.partialReason, 'ambiguous_target')
  assert.equal(handleAmbig.terminalsTruncated, true)
  assert.equal(handleAmbig.terminalsById.has('term_unique_1'), true)
  assert.equal(handleAmbig.terminalsById.has('term_dup_1'), false)
  assert.equal(handleAmbig.candidates.length, 1)
  assert.equal(
    handleAmbig.ambiguousSessionKeys.has(
      pinTargetKey({
        kind: 'session',
        hostId: 'runtime:env-ok',
        workspaceId: 'repo::/srv/app',
        agent: 'claude',
        sessionId: 'term_dup_1'
      })
    ),
    true
  )
  assert.equal(
    handleAmbig.ambiguousSessionKeys.has(
      pinTargetKey({
        kind: 'session',
        hostId: 'runtime:env-ok',
        workspaceId: 'repo::/srv/app',
        agent: 'claude',
        sessionId: 'term_dup_no_agent'
      })
    ),
    true
  )
  assert.equal(handleAmbig.absenceProof?.terminals, false)
  assert.equal(handleAmbig.absenceProof?.sessions, false)
  assert.equal(handleAmbig.absenceProof?.unconfirmedIds.has('term_dup_1'), true)

  // Verify end-to-end pins.list classification for saved session pins on duplicate handles with
  // missing or mismatched agentIdentity.
  const pinListOrca: PinHandlersOrcaApi = {
    ...orca,
    panels: {
      onRequest: () => () => {},
      broadcast: () => {}
    } as unknown as PinHandlersOrcaApi['panels']
  }
  const makeMemoryStore = (pins: PinRecord[]): PinsStore => {
    const stored = { version: PINS_SCHEMA_VERSION, revision: 1, pins } as unknown as JsonValue
    return createPinsStore({
      get: async (key) => (key === PIN_STORAGE_KEY ? stored : null),
      set: async () => {
        throw new Error('unexpected write')
      }
    })
  }
  const dupListRes = await handlePinsList(
    pinListOrca,
    makeMemoryStore([
      {
        target: {
          kind: 'session',
          hostId: 'runtime:env-ok',
          workspaceId: 'repo::/srv/app',
          agent: 'claude',
          sessionId: 'term_unique_1'
        },
        snapshot: { workspaceName: 'app' }
      },
      {
        target: {
          kind: 'session',
          hostId: 'runtime:env-ok',
          workspaceId: 'repo::/srv/app',
          agent: 'claude',
          sessionId: 'term_dup_1'
        },
        snapshot: { workspaceName: 'app' }
      },
      {
        target: {
          kind: 'session',
          hostId: 'runtime:env-ok',
          workspaceId: 'repo::/srv/app',
          agent: 'claude',
          sessionId: 'term_dup_no_agent'
        },
        snapshot: { workspaceName: 'app' }
      }
    ]),
    undefined,
    { remoteBridge: dupHandleBridge }
  )
  assert.equal(dupListRes.pins[0]?.availability, 'available')
  assert.equal(dupListRes.pins[1]?.availability, 'unverified')
  assert.equal(dupListRes.pins[1]?.reason, 'ambiguous_target')
  assert.equal(dupListRes.pins[1]?.confirmedGone, undefined)
  assert.equal(dupListRes.pins[2]?.availability, 'unverified')
  assert.equal(dupListRes.pins[2]?.reason, 'ambiguous_target')
  assert.equal(dupListRes.pins[2]?.confirmedGone, undefined)

  // 3) worktree_not_found fallback uncertainty in pins.list:
  // (a) empty fallback -> action_failed (unverified, never unavailable/not_found or confirmedGone)
  // (b) live fallback matches -> live pins available, missed session/terminal pins unverified/truncated_lookup
  const makeWtnfBridge = (liveRows: unknown[]) => {
    const runner: CliRunner = async (args) => {
      if (args[0] === 'host' && args[1] === 'list') {
        return JSON.stringify({
          ok: true,
          result: {
            hosts: [
              { kind: 'environment', id: 'env-ok', name: 'box-ok', selector: '--environment box-ok' }
            ]
          }
        })
      }
      if (args[0] === 'worktree' && args[1] === 'list') {
        return JSON.stringify({
          ok: true,
          result: {
            worktrees: [{ id: 'repo::/srv/app', name: 'app', branch: 'main' }]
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
          result: { terminals: liveRows, truncated: false }
        })
      }
      throw new Error(`unexpected cli args: ${args.join(' ')}`)
    }
    return createCliRemoteBridge(runner)
  }

  const wtnfSavedPins: PinRecord[] = [
    {
      target: {
        kind: 'session',
        hostId: 'runtime:env-ok',
        workspaceId: 'repo::/srv/app',
        agent: 'claude',
        sessionId: 'term_live'
      },
      snapshot: { workspaceName: 'app' }
    },
    {
      target: {
        kind: 'session',
        hostId: 'runtime:env-ok',
        workspaceId: 'repo::/srv/app',
        agent: 'claude',
        sessionId: 'term_missed_session'
      },
      snapshot: { workspaceName: 'app' }
    },
    {
      target: {
        kind: 'terminal',
        hostId: 'runtime:env-ok',
        workspaceId: 'repo::/srv/app',
        terminalId: 'term_missed_terminal'
      },
      snapshot: { workspaceName: 'app' }
    }
  ]

  const emptyWtnfList = await handlePinsList(
    pinListOrca,
    makeMemoryStore(wtnfSavedPins),
    undefined,
    {
      remoteBridge: makeWtnfBridge([])
    }
  )
  for (const item of emptyWtnfList.pins) {
    assert.equal(item.availability, 'unverified')
    assert.equal(item.reason, 'action_failed')
    assert.equal(item.confirmedGone, undefined)
  }

  const partialWtnfList = await handlePinsList(
    pinListOrca,
    makeMemoryStore(wtnfSavedPins),
    undefined,
    {
      remoteBridge: makeWtnfBridge([
      {
        handle: 'term_live',
        worktreeId: 'repo::/srv/app',
        title: 'Live Agent',
        agentIdentity: 'claude',
        connected: true,
        orphaned: false
      }
    ])
  })
  assert.equal(partialWtnfList.pins[0]?.availability, 'available')
  assert.equal(partialWtnfList.pins[0]?.label, 'Live Agent')
  assert.equal(partialWtnfList.pins[1]?.availability, 'unverified')
  assert.equal(partialWtnfList.pins[1]?.reason, 'truncated_lookup')
  assert.equal(partialWtnfList.pins[1]?.confirmedGone, undefined)
  assert.equal(partialWtnfList.pins[2]?.availability, 'unverified')
  assert.equal(partialWtnfList.pins[2]?.reason, 'truncated_lookup')
  assert.equal(partialWtnfList.pins[2]?.confirmedGone, undefined)

  // 4) Conflicting same-host Host API workspace.list rows stay ambiguous without calling terminal.list or agents.list.
  let scopedCallsOnDup = 0
  const { orca: dupSameHostOrca } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'identity:ws-dup',
            kind: 'worktree',
            name: 'repo-a',
            project: 'ProjA',
            projectId: 'proj-a',
            path: '/srv/a',
            branch: 'main',
            hostId: 'runtime:env-test'
          },
          {
            id: 'identity:ws-dup',
            kind: 'worktree',
            name: 'repo-b',
            project: 'ProjB',
            projectId: 'proj-b',
            path: '/srv/b',
            branch: 'main',
            hostId: 'runtime:env-test'
          }
        ],
        truncated: false
      }),
      'terminal.list': () => {
        scopedCallsOnDup += 1
        throw new Error('terminal.list must not run for duplicate same-host workspace rows')
      },
      'agents.list': () => {
        scopedCallsOnDup += 1
        throw new Error('agents.list must not run for duplicate same-host workspace rows')
      }
    }
  })
  const dupSameHostRes = await discoverWorkspaceTargets(dupSameHostOrca, {
    hostId: 'runtime:env-test',
    workspaceId: 'identity:ws-dup'
  })
  assert.equal(dupSameHostRes.status, 'ambiguous')
  assert.equal(dupSameHostRes.partialReason, 'ambiguous_target')
  assert.equal(scopedCallsOnDup, 0)
})

async function discoverTitles(
  rows: { title: string | null; task?: { title: string }; paneTitle?: string }[]
) {
  const { orca } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-titles',
            kind: 'worktree',
            name: 'main',
            project: 'App',
            projectId: 'p1',
            path: '/synthetic/app',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'terminal.list': () => ({
        terminals: rows.map((row, i) => ({ id: `term-${i}`, title: row.paneTitle ?? 'pwsh' })),
        truncated: false
      }),
      'agents.list': () => ({
        agents: rows.map((row, i) => ({
          terminalId: `term-${i}`,
          title: row.title,
          ...(row.task ? { task: row.task } : {}),
          agent: 'antigravity',
          state: 'working' as const,
          stateStartedAt: 1000 + i,
          sessionId: `sess-${i}`
        }))
      })
    }
  })
  const discovery = await discoverWorkspaceTargets(orca, {
    hostId: 'local',
    workspaceId: 'ws-titles'
  })
  return discovery.sessions
}

test('each terminal shows its latest session by state, then start time, then row order', async () => {
  type Row = { terminalId: string; sessionId: string; state: string; stateStartedAt?: unknown }
  const rows: Row[] = [
    // A new working row beats an older-started done row left by the same tab.
    { terminalId: 't-state', sessionId: 's-done', state: 'done', stateStartedAt: 900 },
    { terminalId: 't-state', sessionId: 's-working', state: 'working', stateStartedAt: 100 },
    // waiting and blocked tie, so the later start wins.
    { terminalId: 't-time', sessionId: 's-waiting', state: 'waiting', stateStartedAt: 100 },
    { terminalId: 't-time', sessionId: 's-blocked', state: 'blocked', stateStartedAt: 200 },
    // A missing or non-numeric start time counts as oldest.
    { terminalId: 't-missing', sessionId: 's-no-time', state: 'done' },
    { terminalId: 't-missing', sessionId: 's-text-time', state: 'done', stateStartedAt: '999' },
    { terminalId: 't-missing', sessionId: 's-timed', state: 'done', stateStartedAt: 1 },
    // Unknown states rank last; a full tie keeps the earlier row.
    { terminalId: 't-tie', sessionId: 's-unknown', state: 'idle', stateStartedAt: 900 },
    { terminalId: 't-tie', sessionId: 's-first', state: 'done', stateStartedAt: 5 },
    { terminalId: 't-tie', sessionId: 's-second', state: 'done', stateStartedAt: 5 }
  ]
  const { orca } = createFakeDiscoveryOrca({
    handlers: {
      'workspace.list': () => ({
        workspaces: [
          {
            id: 'ws-rank',
            kind: 'worktree',
            name: 'main',
            project: 'App',
            projectId: 'p1',
            path: '/synthetic/app',
            branch: 'main',
            hostId: 'local'
          }
        ],
        truncated: false
      }),
      'terminal.list': () => ({
        terminals: ['t-plain', 't-tie', 't-missing', 't-time', 't-state'].map((id) => ({
          id,
          title: id
        })),
        truncated: false
      }),
      'agents.list': () =>
        ({
          agents: rows.map((row) => ({ ...row, title: null, agent: 'claude' }))
        }) as unknown as HostResult<'agents.list'>
    }
  })

  const discovery = await discoverWorkspaceTargets(orca, { hostId: 'local', workspaceId: 'ws-rank' })
  assert.deepEqual(
    Array.from(discovery.sessionsByTerminalId.values(), (s) => [s.terminalId, s.target.sessionId]),
    [
      ['t-state', 's-working'],
      ['t-time', 's-blocked'],
      ['t-missing', 's-timed'],
      ['t-tie', 's-first']
    ]
  )
  assert.equal(discovery.ambiguousSessionKeys.size, 0)
  assert.deepEqual(
    discovery.candidates.map((c) => c.target.kind === 'terminal' && c.target.terminalId),
    ['t-state', 't-time', 't-missing', 't-tie', 't-plain']
  )
})

test('display titles keep slash commands and redact embedded paths without dropping the prose', async () => {
  const cases: [string, string][] = [
    [
      '/work-report 请核实 2026-12-15 的进展，生成中文日报写入 D:\\Worksp...',
      '/work-report 请核实 2026-12-15 的进展，生成中文日报写入 …'
    ],
    ['/plan 重构面板', '/plan 重构面板'],
    ['/compact keep the notes', '/compact keep the notes'],
    ['写入 D:\\Workspace\\reports\\daily 目录', '写入 …'],
    ['请把日志写入D:\\logs\\app', '请把日志写入…'],
    ['查看/home/alice/repo 的状态', '查看…'],
    ['Compare /Users/secret/a.ts with C:\\Users\\alice\\b.ts', 'Compare …'],
    ['/work-report 汇总 \\\\server\\share 和 ~/repo', '/work-report 汇总 …'],
    [
      'Read C:\\Users\\Alice\\Very Long Internal Project Folder\\Finance\\Budget.xlsx now',
      'Read …'
    ],
    ['检查/用户/张三/密钥', '检查…'],
    ['Read ~alice/.ssh/config', 'Read …'],
    ['Review ./private/docs', 'Review …'],
    ['请核实2026进展写入D:\\a b', '请核实2026进展写入…'],
    ['Check .\\secrets.env', 'Check …'],
    ['检查~/私密', '检查…'],
    ['检查 ~张三/私密', '检查 …'],
    ['Check ~alice@corp.example/payroll.csv', 'Check …'],
    ['Check ~2024alice/.env', 'Check …'],
    ['比较 UI/UX 与 读/写/执行 于 2026/12/28', '比较 UI/UX 与 读/写/执行 于 2026/12/28']
  ]
  const sessions = await discoverTitles(cases.map(([title]) => ({ title })))
  assert.deepEqual(
    sessions.map((session) => session.label),
    cases.map(([, expected]) => expected)
  )
})

test('display titles still reject bare filesystem and executable paths', async () => {
  const barePaths = [
    '/etc/passwd',
    '/usr/bin/zsh',
    '/work-report',
    '%APPDATA%\\private.ini',
    '/Program Files/PowerShell/7/pwsh.exe',
    '/Users/alice/My Secret/repo',
    'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
    'D:\\secret\\orca-global-pins',
    '~/repo',
    '\\\\server\\share'
  ]
  const sessions = await discoverTitles(barePaths.map((title) => ({ title, paneTitle: title })))
  assert.equal(sessions.length, barePaths.length)
  for (const session of sessions) {
    assert.equal(session.label, 'antigravity')
    assert.equal(session.fallbackLabel, true)
  }
})

test('agents.list task title backs up a missing, generic or path row title', async () => {
  const task = { title: 'Fix session titles' }
  const sessions = await discoverTitles([
    { title: null, task },
    { title: 'antigravity', task },
    { title: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe', task },
    { title: null, task, paneTitle: 'My renamed tab' },
    { title: 'Real title', task },
    { title: null, task: { title: 'agy' }, paneTitle: '~/repo' }
  ])
  assert.deepEqual(
    sessions.map((session) => session.label),
    [task.title, task.title, task.title, 'My renamed tab', 'Real title', 'antigravity']
  )
})

test('display titles skip generic names and session or terminal IDs', async () => {
  const task = { title: 'Fix session titles' }
  const sessions = await discoverTitles([
    { title: 'Session', task },
    { title: 'Windows PowerShell', task },
    { title: 'sess-2', task },
    { title: 'term-3', task },
    { title: 'sess-4' },
    { title: '/plan (sess-5)' },
    { title: '/plan 恢复会话sess-6的日志' }
  ])
  assert.deepEqual(
    sessions.map((session) => session.label),
    [task.title, task.title, task.title, task.title, 'pwsh', 'pwsh', 'pwsh']
  )
})
