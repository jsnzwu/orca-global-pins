// Runs src/worker.ts's activate(orca) over a mock host to verify the integrated
// Global Pins worker lifecycle end-to-end.
import type { HostParams, HostResult, JsonValue } from 'orca/host'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { SessionTarget, TerminalTarget } from './protocol'
import type { PairedEnvironment, RemoteBridge } from './remote-bridge'
import * as main from './worker'
import { createWorkerActivator } from './worker'

function createIntegratedHost(seedStorage?: Record<string, JsonValue>) {
  return mockHost({
    storage: {
      // Legacy unrelated key must be ignored without deletion or modification.
      total: 42,
      ...seedStorage
    },
    results: {
      'workspace.readContext': (): HostResult<'workspace.readContext'> => ({
        workspaceId: 'ws-alpha',
        branch: 'main',
        displayName: 'alpha-main',
        terminals: [
          { id: 'term-a1', title: 'claude' },
          { id: 'term-a2', title: 'dev server' }
        ]
      }),
      'workspace.list': (): HostResult<'workspace.list'> => ({
        workspaces: [
          {
            id: 'ws-alpha',
            kind: 'worktree',
            name: 'alpha-main',
            project: 'CoreApp',
            projectId: 'proj-core',
            path: '/synthetic/core/alpha-main',
            branch: 'main',
            hostId: 'local'
          },
          {
            id: 'ws-beta',
            kind: 'folder',
            name: 'beta-ops',
            project: 'Billing',
            projectId: 'proj-billing',
            path: '/synthetic/billing/beta-ops',
            branch: null,
            hostId: 'ssh:prod-1'
          }
        ],
        truncated: false
      }),
      'terminal.list': (params: HostParams<'terminal.list'>): HostResult<'terminal.list'> => {
        if (params.workspaceId === 'ws-alpha') {
          return {
            terminals: [
              { id: 'term-a1', title: 'claude' },
              { id: 'term-a2', title: 'dev server' }
            ],
            truncated: false
          }
        }
        if (params.workspaceId === 'ws-beta') {
          return {
            terminals: [{ id: 'term-b1', title: 'deploy logs' }],
            truncated: false
          }
        }
        return { terminals: [], truncated: false }
      },
      'agents.list': (params: HostParams<'agents.list'>): HostResult<'agents.list'> => {
        if (params?.workspaceId === 'ws-alpha') {
          return {
            agents: [
              {
                terminalId: 'term-a1',
                title: 'Auth refactor',
                agent: 'claude',
                state: 'working',
                stateStartedAt: 1_700_000_000_000,
                sessionId: 'sess-alpha-001'
              }
            ]
          }
        }
        return { agents: [] }
      },
      'terminal.focus': (): HostResult<'terminal.focus'> => ({ focused: true })
    }
  })
}

test('runs full Global Pins worker lifecycle, broadcasts changes, preserves unrelated legacy storage, and survives remount', async () => {
  const host = createIntegratedHost()
  const worker = await mountWorker(main, { host })

  const sessionTarget: SessionTarget = {
    kind: 'session',
    hostId: 'local',
    workspaceId: 'ws-alpha',
    agent: 'claude',
    sessionId: 'sess-alpha-001'
  }
  const terminalTarget: TerminalTarget = {
    kind: 'terminal',
    hostId: 'ssh:prod-1',
    workspaceId: 'ws-beta',
    terminalId: 'term-b1'
  }

  // 1. Discover reachable workspaces without changing focus.
  const workspacesResult = await worker.request('pins.workspaces')
  assert.equal(workspacesResult.truncated, false)
  assert.equal(workspacesResult.workspaces.length, 2)
  assert.equal(workspacesResult.workspaces[0].workspaceId, 'ws-alpha')
  assert.equal(workspacesResult.workspaces[1].workspaceId, 'ws-beta')
  assert.deepEqual(host.callsOf('terminal.focus'), [])

  // 1b. Discover focused workspace and its live candidates without changing focus.
  const focusedBefore = await worker.request('pins.focused')
  assert.equal(focusedBefore.workspace?.workspaceId, 'ws-alpha')
  assert.equal(focusedBefore.truncated, false)
  assert.equal(focusedBefore.sessionsSupported, true)
  assert.equal(focusedBefore.candidates.length, 2)
  const agentTabTarget: TerminalTarget = {
    kind: 'terminal',
    hostId: 'local',
    workspaceId: 'ws-alpha',
    terminalId: 'term-a1'
  }
  assert.deepEqual(focusedBefore.candidates[0].target, agentTabTarget)
  assert.equal(focusedBefore.candidates[0].agent, 'claude')
  assert.equal(focusedBefore.candidates[0].alreadyPinned, undefined)
  assert.equal(focusedBefore.candidates[1].kind, 'terminal')

  // 2. Discover live candidates in each workspace.
  const alphaCandidates = await worker.request('pins.candidates', {
    hostId: 'local',
    workspaceId: 'ws-alpha'
  })
  assert.equal(alphaCandidates.truncated, false)
  assert.equal(alphaCandidates.sessionsSupported, true)
  assert.equal(alphaCandidates.candidates.length, 2)
  assert.deepEqual(alphaCandidates.candidates[0].target, agentTabTarget)
  assert.equal(alphaCandidates.candidates[0].alreadyPinned, undefined)
  assert.equal(alphaCandidates.candidates[1].kind, 'terminal')

  const betaCandidates = await worker.request('pins.candidates', {
    hostId: 'ssh:prod-1',
    workspaceId: 'ws-beta'
  })
  assert.equal(betaCandidates.candidates.length, 1)
  assert.deepEqual(betaCandidates.candidates[0].target, terminalTarget)
  assert.equal(betaCandidates.candidates[0].alreadyPinned, undefined)

  // 3. Add session pin, verify duplicate no-op, then add terminal pin.
  assert.deepEqual(await worker.request('pins.add', { target: sessionTarget }), {
    revision: 1,
    added: true
  })
  assert.deepEqual(await worker.request('pins.add', { target: sessionTarget }), {
    revision: 1,
    added: false
  })
  assert.deepEqual(await worker.request('pins.add', { target: terminalTarget }), {
    revision: 2,
    added: true
  })

  // Candidates and focused view now reflect saved membership.
  const alphaAfterAdd = await worker.request('pins.candidates', {
    hostId: 'local',
    workspaceId: 'ws-alpha'
  })
  assert.equal(alphaAfterAdd.candidates[0].alreadyPinned, true)
  const focusedAfterAdd = await worker.request('pins.focused')
  assert.equal(focusedAfterAdd.candidates[0].alreadyPinned, true)
  assert.equal(focusedAfterAdd.candidates[1].alreadyPinned, undefined)

  // 4. List returns saved pins in insertion order enriched with live availability.
  const listed = await worker.request('pins.list')
  assert.equal(listed.revision, 2)
  assert.equal(listed.storageError, undefined)
  assert.equal(listed.pins.length, 2)
  assert.deepEqual(listed.pins[0].target, sessionTarget)
  assert.equal(listed.pins[0].label, 'Auth refactor')
  assert.equal(listed.pins[0].workspaceName, 'alpha-main')
  assert.equal(listed.pins[0].projectName, 'CoreApp')
  assert.equal(listed.pins[0].availability, 'available')
  assert.equal(listed.pins[0].agentState, 'working')
  assert.deepEqual(listed.pins[1].target, terminalTarget)
  assert.equal(listed.pins[1].label, 'deploy logs')
  assert.equal(listed.pins[1].workspaceName, 'beta-ops')
  assert.equal(listed.pins[1].projectName, 'Billing')
  assert.equal(listed.pins[1].availability, 'available')

  // 5. Focus resolves each saved target afresh and calls terminal.focus with the exact terminal ID.
  assert.deepEqual(await worker.request('pins.focus', { target: sessionTarget }), {
    focused: true
  })
  assert.deepEqual(await worker.request('pins.focus', { target: terminalTarget }), {
    focused: true
  })
  assert.deepEqual(host.callsOf('terminal.focus'), [
    { terminalId: 'term-a1' },
    { terminalId: 'term-b1' }
  ])

  // 6. Remove session pin and verify absent-target no-op does not emit an extra event.
  assert.deepEqual(await worker.request('pins.remove', { target: sessionTarget }), {
    revision: 3,
    removed: true
  })
  assert.deepEqual(await worker.request('pins.remove', { target: sessionTarget }), {
    revision: 3,
    removed: false
  })

  const afterRemove = await worker.request('pins.list')
  assert.equal(afterRemove.revision, 3)
  assert.equal(afterRemove.pins.length, 1)
  assert.deepEqual(afterRemove.pins[0].target, terminalTarget)

  // 7. Verify pins.changed broadcasts, durable storage envelope, preserved legacy key, and zero refusals.
  assert.deepEqual(worker.posts, [
    { event: 'pins.changed', payload: { revision: 1 } },
    { event: 'pins.changed', payload: { revision: 2 } },
    { event: 'pins.changed', payload: { revision: 3 } }
  ])
  const stored = host.data().storage
  assert.equal(stored.total, 42)
  assert.deepEqual(stored.pins, {
    version: 1,
    revision: 3,
    pins: [
      {
        target: terminalTarget,
        snapshot: {
          workspaceName: 'beta-ops',
          projectName: 'Billing'
        }
      }
    ]
  })
  assert.deepEqual(worker.refusals, [])
  assert.deepEqual(host.refusals, [])

  await worker.deactivate()

  // 8. Remounting the worker on the same host reads persisted pins cleanly without touching legacy storage.
  const remounted = await mountWorker(main, { host })
  const remountedList = await remounted.request('pins.list')
  assert.equal(remountedList.revision, 3)
  assert.equal(remountedList.pins.length, 1)
  assert.deepEqual(remountedList.pins[0].target, terminalTarget)
  assert.equal(host.data().storage.total, 42)
  assert.deepEqual(remounted.refusals, [])
  await remounted.deactivate()
})

test('pins.list, pins.workspaces, and pins.focused accept undefined, null, and empty object JSON-RPC inputs while rejecting malformed payloads', async () => {
  const host = createIntegratedHost()
  const worker = await mountWorker(main, { host })
  const requestRaw = worker.request as (name: string, input?: unknown) => Promise<unknown>

  for (const emptyInput of [undefined, null, {}]) {
    const listResult = (await requestRaw('pins.list', emptyInput)) as {
      revision: number
      pins: unknown[]
      storageError?: string
    }
    assert.equal(listResult.revision, 0)
    assert.deepEqual(listResult.pins, [])
    assert.equal(listResult.storageError, undefined)

    const wsResult = (await requestRaw('pins.workspaces', emptyInput)) as {
      workspaces: { workspaceId: string }[]
      truncated: boolean
    }
    assert.equal(wsResult.truncated, false)
    assert.equal(wsResult.workspaces.length, 2)

    const focusedResult = (await requestRaw('pins.focused', emptyInput)) as {
      workspace: { workspaceId: string } | null
      candidates: unknown[]
      truncated: boolean
    }
    assert.equal(focusedResult.workspace?.workspaceId, 'ws-alpha')
    assert.equal(focusedResult.candidates.length, 2)
    assert.equal(focusedResult.truncated, false)
  }

  const workspaceCallsBeforeInvalid = host.callsOf('workspace.list').length

  for (const method of ['pins.list', 'pins.workspaces', 'pins.focused'] as const) {
    for (const badInput of [{ extra: true }, { method: 'workspace.list' }, [], '', 'x', 0, 1, false, true]) {
      await assert.rejects(
        () => requestRaw(method, badInput),
        (err: unknown) => (err as { code?: unknown })?.code === 'invalid_params'
      )
    }
  }

  assert.equal(host.callsOf('workspace.list').length, workspaceCallsBeforeInvalid)
  assert.deepEqual(worker.refusals, [])
  assert.deepEqual(host.refusals, [])
  await worker.deactivate()
})

test('worker integrates paired remote Orca Server discovery, candidates, list, add, focus, and graceful CLI fallback', async () => {
  const remoteEnv: PairedEnvironment = {
    envId: 'env-remote-box',
    runtimeHostId: 'runtime:env-remote-box',
    name: 'remote-box',
    envSelector: 'remote-box'
  }
  const focusedRemoteHandles: string[] = []
  let remoteSessionAlive = true
  let remoteAgent: string | undefined = 'claude'

  const mockRemoteBridge: RemoteBridge = {
    async listPairedEnvironments() {
      return [remoteEnv]
    },
    async listRemoteWorkspaces(env) {
      assert.equal(env.envId, 'env-remote-box')
      return {
        workspaces: [
          {
            hostId: env.runtimeHostId,
            workspaceId: 'repo-srv::/home/dev/Server',
            workspaceName: 'Server',
            projectName: 'Server',
            hostLabel: 'remote-box',
            kind: 'folder'
          }
        ],
        truncated: false
      }
    },
    async listRemoteTerminals(env, workspaceId) {
      assert.equal(env.envId, 'env-remote-box')
      assert.equal(workspaceId, 'repo-srv::/home/dev/Server')
      return {
        terminals: [
          ...(remoteSessionAlive
            ? [
                {
                  handle: 'remote-term-claude-1',
                  title: 'Remote Claude',
                  ...(remoteAgent ? { agentIdentity: remoteAgent } : {})
                }
              ]
            : []),
          {
            handle: 'remote-term-shell-2',
            title: 'Remote Shell'
          }
        ],
        truncated: false
      }
    },
    async focusRemoteTerminal(env, handle) {
      assert.equal(env.envId, 'env-remote-box')
      focusedRemoteHandles.push(handle)
      return { focused: true }
    }
  }

  const host = createIntegratedHost()
  const worker = await mountWorker(
    { default: createWorkerActivator({ remoteBridge: mockRemoteBridge }) },
    { host }
  )

  // 1. pins.workspaces merges local, SSH, and paired remote server workspaces cleanly.
  const wsResult = await worker.request('pins.workspaces')
  assert.equal(wsResult.workspaces.length, 3)
  const remoteWs = wsResult.workspaces.find((w) => w.hostId === 'runtime:env-remote-box')
  assert.ok(remoteWs)
  assert.equal(remoteWs.workspaceName, 'Server')
  assert.equal(remoteWs.hostLabel, 'remote-box')

  // 2. pins.candidates resolves paired remote session & plain terminal candidates.
  const candResult = await worker.request('pins.candidates', {
    hostId: 'runtime:env-remote-box',
    workspaceId: 'repo-srv::/home/dev/Server'
  })
  assert.equal(candResult.sessionsSupported, true)
  assert.equal(candResult.candidates.length, 2)
  assert.equal(candResult.candidates[0].kind, 'terminal')
  assert.equal(candResult.candidates[0].agent, 'claude')
  assert.equal(candResult.candidates[0].label, 'Remote Claude')
  assert.equal(candResult.candidates[1].kind, 'terminal')

  // A legacy session record, whose sessionId is the remote terminal handle.
  const remoteSessionTarget: SessionTarget = {
    kind: 'session',
    hostId: 'runtime:env-remote-box',
    workspaceId: 'repo-srv::/home/dev/Server',
    agent: 'claude',
    sessionId: 'remote-term-claude-1'
  }

  // 3. pins.add persists paired remote target with path-free snapshot and emits pins.changed.
  const addRes = await worker.request('pins.add', { target: remoteSessionTarget })
  assert.equal(addRes.added, true)
  assert.equal(addRes.revision, 1)

  // 4. pins.list enriches paired remote pin with friendly hostLabel and available state.
  const listRes = await worker.request('pins.list')
  assert.equal(listRes.pins.length, 1)
  assert.equal(listRes.pins[0].availability, 'available')
  assert.equal(listRes.pins[0].hostLabel, 'remote-box')
  assert.equal(listRes.pins[0].workspaceName, 'Server')
  assert.equal(listRes.pins[0].label, 'Remote Claude')

  // 5. pins.focus verifies liveness first and focuses via focusRemoteTerminal (never local terminal.focus).
  const focusRes = await worker.request('pins.focus', { target: remoteSessionTarget })
  assert.deepEqual(focusRes, { focused: true })
  assert.deepEqual(focusedRemoteHandles, ['remote-term-claude-1'])
  assert.equal(host.callsOf('terminal.focus').length, 0)

  // 6. The legacy pin follows its tab across an agent switch and an agent exit.
  for (const agent of ['codex', undefined]) {
    remoteAgent = agent
    const switched = await worker.request('pins.list')
    assert.equal(switched.pins[0].availability, 'available')
    assert.equal(switched.pins[0].label, 'Remote Claude')
    assert.equal(switched.pins[0].agent, agent)
    const marked = await worker.request('pins.candidates', {
      hostId: 'runtime:env-remote-box',
      workspaceId: 'repo-srv::/home/dev/Server'
    })
    assert.deepEqual(
      marked.candidates.map((c) => c.alreadyPinned),
      [true, undefined]
    )
    assert.ok(marked.candidates[0].pinnedKey?.includes(remoteSessionTarget.sessionId))
    assert.deepEqual(await worker.request('pins.focus', { target: remoteSessionTarget }), {
      focused: true
    })
  }

  // 7. When the remote tab disappears, pins.focus refuses with not_found and does not switch.
  remoteSessionAlive = false
  const deadFocus = await worker.request('pins.focus', { target: remoteSessionTarget })
  assert.deepEqual(deadFocus, { focused: false, reason: 'not_found' })
  assert.equal(focusedRemoteHandles.length, 3)

  await worker.deactivate()

  // 8. Graceful fallback when CLI remoteBridge throws/is unavailable: Host API workspaces still succeed.
  const failingBridge: RemoteBridge = {
    async listPairedEnvironments() {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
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

  const fallbackWorker = await mountWorker(
    { default: createWorkerActivator({ remoteBridge: failingBridge }) },
    { host: createIntegratedHost() }
  )
  const fallbackWs = await fallbackWorker.request('pins.workspaces')
  assert.equal(fallbackWs.reason, undefined)
  assert.equal(fallbackWs.workspaces.length, 2)
  assert.equal(fallbackWs.workspaces[0].workspaceId, 'ws-alpha')
  assert.equal(fallbackWs.workspaces[1].workspaceId, 'ws-beta')
  assert.deepEqual(fallbackWorker.refusals, [])
  await fallbackWorker.deactivate()
})

test('local scope answers from the Host API only, keeps paired pins pending, and never flags confirmed-gone pins', async () => {
  const remoteEnv: PairedEnvironment = {
    envId: 'env-remote-box',
    runtimeHostId: 'runtime:env-remote-box',
    name: 'remote-box',
    envSelector: 'remote-box'
  }
  const remoteTarget: SessionTarget = {
    kind: 'session',
    hostId: 'runtime:env-remote-box',
    workspaceId: 'repo-srv::/home/dev/Server',
    agent: 'claude',
    sessionId: 'remote-term-claude-1'
  }
  const goneLocal: TerminalTarget = {
    kind: 'terminal',
    hostId: 'local',
    workspaceId: 'ws-alpha',
    terminalId: 'term-closed'
  }
  let bridgeCalls = 0
  const countingBridge: RemoteBridge = {
    async listPairedEnvironments() {
      bridgeCalls += 1
      return [remoteEnv]
    },
    async listRemoteWorkspaces(env) {
      bridgeCalls += 1
      return {
        workspaces: [
          {
            hostId: env.runtimeHostId,
            workspaceId: 'repo-srv::/home/dev/Server',
            workspaceName: 'Server',
            kind: 'folder'
          }
        ],
        truncated: false
      }
    },
    async listRemoteTerminals() {
      bridgeCalls += 1
      return {
        terminals: [{ handle: 'remote-term-claude-1', title: 'Remote Claude', agentIdentity: 'claude' }],
        truncated: false,
        complete: true
      }
    },
    async focusRemoteTerminal() {
      return { focused: false, reason: 'host_unavailable' }
    }
  }
  // A paired pin plus a confirmed-gone local terminal pin that only a full lookup may flag.
  const host = createIntegratedHost({
    pins: {
      version: 1,
      revision: 1,
      pins: [
        { target: remoteTarget, snapshot: { workspaceName: 'Server' } },
        { target: goneLocal, snapshot: { workspaceName: 'alpha-main' } }
      ]
    }
  })
  const worker = await mountWorker(
    { default: createWorkerActivator({ remoteBridge: countingBridge }) },
    { host }
  )
  bridgeCalls = 0
  const requestRaw = worker.request as (name: string, input?: unknown) => Promise<unknown>

  const localList = (await requestRaw('pins.list', { scope: 'local' })) as {
    revision: number
    pins: {
      target: { hostId: string | null }
      availability: string
      pending?: true
      reason?: string
      confirmedGone?: true
    }[]
    remotePending?: true
  }
  assert.equal(localList.remotePending, true)
  assert.equal(localList.pins.length, 2)
  assert.equal(localList.pins[0]!.pending, true)
  assert.equal(localList.pins[0]!.availability, 'unverified')
  assert.equal(localList.pins[0]!.reason, undefined)
  assert.equal(localList.pins[1]!.availability, 'unavailable')
  assert.equal(localList.pins[1]!.confirmedGone, undefined)

  const localWs = (await requestRaw('pins.workspaces', { scope: 'local' })) as {
    workspaces: unknown[]
    remotePending?: true
  }
  assert.equal(localWs.remotePending, true)
  assert.equal(localWs.workspaces.length, 2)

  const localFocused = (await requestRaw('pins.focused', { scope: 'local' })) as {
    workspace: { workspaceId: string } | null
    remotePending?: true
  }
  assert.equal(localFocused.remotePending, true)
  assert.equal(localFocused.workspace?.workspaceId, 'ws-alpha')
  assert.equal(bridgeCalls, 0)
  assert.equal(worker.posts.length, 0)

  // The full lookup completes paired data and flags the gone local pin without deleting it.
  const fullList = (await requestRaw('pins.list')) as typeof localList
  assert.equal(fullList.remotePending, undefined)
  assert.equal(fullList.pins.length, 2)
  assert.equal(fullList.pins[0]!.availability, 'available')
  assert.equal(fullList.pins[0]!.pending, undefined)
  assert.equal(fullList.pins[0]!.confirmedGone, undefined)
  assert.equal(fullList.pins[1]!.confirmedGone, true)
  assert.equal(worker.posts.length, 0)

  // Only an explicit pins.prune deletes it, with one pins.changed.
  const pruned = await requestRaw('pins.prune', { targets: [goneLocal], revision: fullList.revision })
  assert.deepEqual(pruned, { revision: 2, removed: true })
  assert.deepEqual(worker.posts, [{ event: 'pins.changed', payload: { revision: 2 } }])

  for (const method of ['pins.list', 'pins.workspaces', 'pins.focused']) {
    for (const badInput of [{ scope: 'remote' }, { scope: 'local', extra: true }, { scope: null }]) {
      await assert.rejects(
        () => requestRaw(method, badInput),
        (err: unknown) => (err as { code?: unknown })?.code === 'invalid_params'
      )
    }
  }
  await worker.deactivate()
})

test('worker wires pins.reorder, persists new order across remount, and rejects malformed inputs', async () => {
  const pinA: TerminalTarget = {
    kind: 'terminal',
    hostId: 'local',
    workspaceId: 'ws-alpha',
    terminalId: 'term-a2'
  }
  const pinB: SessionTarget = {
    kind: 'session',
    hostId: 'local',
    workspaceId: 'ws-alpha',
    agent: 'claude',
    sessionId: 'sess-alpha-001'
  }
  const host = createIntegratedHost({
    pins: {
      version: 1,
      revision: 2,
      pins: [
        { target: pinA, snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' } },
        { target: pinB, snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' } }
      ]
    }
  })
  const worker = await mountWorker(main, { host })

  const res = await worker.request('pins.reorder', { target: pinB, toIndex: 0, revision: 2 })
  assert.deepEqual(res, { revision: 3, reordered: true })
  assert.deepEqual(worker.posts, [{ event: 'pins.changed', payload: { revision: 3 } }])

  const rawRequest = worker.request as (name: string, input?: unknown) => Promise<unknown>
  await assert.rejects(
    () => rawRequest('pins.reorder', { target: pinB, toIndex: -1, revision: 3 }),
    (err: unknown) => (err as { code?: unknown })?.code === 'invalid_params'
  )
  await worker.deactivate()

  // Remount fresh worker and verify persisted order
  const worker2 = await mountWorker(main, { host })
  const listed = await worker2.request('pins.list')
  assert.equal(listed.revision, 3)
  assert.deepEqual(
    listed.pins.map((p) => p.target),
    [pinB, pinA]
  )
  await worker2.deactivate()
})
