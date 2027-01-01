import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { discoverFocusedCandidates, discoverWorkspaceTargets, type DiscoveryOrcaApi } from './discovery'
import {
  createLocalTabTitles,
  TAB_TITLES_FAILURE_TTL_MS,
  TAB_TITLES_TIMEOUT_MS,
  TAB_TITLES_TTL_MS,
  type LocalTabTitles
} from './local-tab-titles'
import { PIN_STORAGE_KEY, PINS_SCHEMA_VERSION } from './pins'
import type { CliRunner } from './remote-bridge'
import * as workerMain from './worker'

// Every runner here is a fake: the real `orca` CLI is never spawned.

const WORKTREE_PATH = 'C:\\repos\\my-dir'

function leaf(handle: string) {
  return { type: 'terminal', handle, title: 'pane', paneTitle: 'my-dir' }
}

function tab(title: string, panes: unknown) {
  return { tabId: `tab-${title}`, title, panes }
}

function layoutJson(tabs: unknown[], extraGroupTabs: unknown[] = []): string {
  return JSON.stringify({
    ok: true,
    result: {
      visualLayouts: [
        {
          worktreeId: 'ws-1',
          worktreePath: WORKTREE_PATH,
          root: {
            type: 'split',
            first: { type: 'group', tabs },
            second: { type: 'group', tabs: extraGroupTabs }
          }
        }
      ]
    }
  })
}

function fakeRunner(output: () => string | Promise<string>) {
  const calls: { args: string[]; timeoutMs?: number }[] = []
  const runner: CliRunner = async (args, options) => {
    calls.push({ args, timeoutMs: options?.timeoutMs })
    return output()
  }
  return { runner, calls }
}

const WORKSPACES = {
  workspaces: [
    {
      id: 'ws-1',
      kind: 'worktree' as const,
      name: 'feature-space',
      project: 'CoreApp',
      path: WORKTREE_PATH,
      branch: 'main',
      hostId: 'local'
    }
  ],
  truncated: false
}

/** Every pane title has fallen back to the directory name, except where a test says otherwise. */
function hostResults(
  terminals: { id: string; title: string }[],
  agents: { terminalId: string; sessionId: string; title?: string }[] = []
) {
  return {
    'workspace.list': WORKSPACES,
    'workspace.readContext': {
      workspaceId: 'ws-1',
      branch: 'main',
      displayName: 'feature-space',
      terminals: []
    },
    'terminal.list': { terminals, truncated: false },
    'agents.list': {
      agents: agents.map((agent) => ({
        agent: 'claude',
        state: 'working',
        stateStartedAt: 1,
        title: null,
        task: null,
        ...agent
      }))
    }
  }
}

function fakeOrca(results: Record<string, unknown>): DiscoveryOrcaApi {
  return {
    api: { major: 1, minor: 10 },
    host: {
      has: (method: string) => method in results,
      call: async (method: string) => results[method]
    }
  } as unknown as DiscoveryOrcaApi
}

async function discover(
  results: Record<string, unknown>,
  localTabTitles?: LocalTabTitles,
  hostId = 'local'
) {
  return discoverWorkspaceTargets(
    fakeOrca(results),
    { hostId, workspaceId: 'ws-1' },
    undefined,
    undefined,
    localTabTitles === undefined ? {} : { localTabTitles }
  )
}

const labels = (candidates: readonly { label: string }[]) => candidates.map((c) => c.label)

test('the provider maps single-pane tabs from any layout depth and leaves split and directory-named tabs out', async () => {
  const { runner, calls } = fakeRunner(() =>
    layoutJson(
      [
        tab('Release notes', leaf('t1')),
        tab('Split tab', {
          type: 'pane-split',
          direction: 'vertical',
          first: leaf('t2'),
          second: leaf('t3')
        }),
        tab('MY-DIR', leaf('t4'))
      ],
      [tab('Other group', leaf('t5'))]
    )
  )
  const titles = await createLocalTabTitles(runner).read()

  assert.deepEqual(
    [...titles],
    [
      ['t1', 'Release notes'],
      ['t5', 'Other group']
    ]
  )
  assert.deepEqual(calls, [
    {
      args: ['terminal', 'list', '--environment', 'local', '--include-visual-layouts', '--json'],
      timeoutMs: TAB_TITLES_TIMEOUT_MS
    }
  ])
})

test('the provider skips malformed layouts and tabs', async () => {
  const { runner } = fakeRunner(() =>
    JSON.stringify({ ok: true, result: { visualLayouts: [null, { root: { tabs: [null] } }] } })
  )
  assert.equal((await createLocalTabTitles(runner).read()).size, 0)
})

test('the provider shares an in-flight lookup, caches a success briefly', async () => {
  let release!: (value: string) => void
  let time = 1_000
  const { runner, calls } = fakeRunner(
    () => new Promise<string>((resolve) => (release = resolve))
  )
  const provider = createLocalTabTitles(runner, () => time)

  const aborted = new AbortController()
  const first = provider.read(aborted.signal)
  const second = provider.read()
  aborted.abort()
  assert.equal((await first).size, 0)
  release(layoutJson([tab('Release notes', leaf('t1'))]))
  assert.equal((await second).get('t1'), 'Release notes')
  assert.equal(calls.length, 1)

  time += TAB_TITLES_TTL_MS - 1
  assert.equal((await provider.read()).get('t1'), 'Release notes')
  assert.equal(calls.length, 1)

  time += 1
  const third = provider.read()
  release(layoutJson([]))
  assert.equal((await third).size, 0)
  assert.equal(calls.length, 2)
})

test('CLI failure, timeout and malformed output silently keep Host API titles', async () => {
  const outputs: (() => string)[] = [
    () => JSON.stringify({ ok: false, error: { code: 'runtime_unavailable' } }),
    () => {
      throw Object.assign(new Error('Orca CLI request timed out.'), { code: 'timeout' })
    },
    () => 'not json',
    () => 'null',
    () => JSON.stringify({ ok: true, result: { visualLayouts: 'nope' } })
  ]
  for (const output of outputs) {
    const { runner, calls } = fakeRunner(output)
    let time = 1_000
    const provider = createLocalTabTitles(runner, () => time)
    const discovery = await discover(hostResults([{ id: 't1', title: 'my-dir' }]), provider)

    assert.equal(discovery.status, 'resolved')
    assert.equal(discovery.partialReason, undefined)
    assert.deepEqual(labels(discovery.candidates), ['my-dir'])
    assert.equal(discovery.candidates[0]!.titleLocked, undefined)
    // A failure is remembered longer than a success, so a hung CLI is not waited for each time.
    time += TAB_TITLES_FAILURE_TTL_MS - 1
    await provider.read()
    assert.equal(calls.length, 1)
    time += 1
    await provider.read()
    assert.equal(calls.length, 2)
  }
})

test('tab titles replace directory fallbacks and pre-rename titles for terminals and sessions', async () => {
  const { runner } = fakeRunner(() =>
    layoutJson([
      tab('Release notes', leaf('t1')),
      tab('Renamed agent tab', leaf('t2')),
      tab('Same title', leaf('t3')),
      tab('Split tab', {
        type: 'pane-split',
        direction: 'horizontal',
        first: leaf('t4'),
        second: leaf('t5')
      })
    ])
  )
  const discovery = await discover(
    hostResults(
      [
        { id: 't1', title: 'my-dir' },
        { id: 't2', title: 'my-dir' },
        { id: 't3', title: 'Same title' },
        { id: 't4', title: 'left pane' },
        { id: 't5', title: 'right pane' }
      ],
      [{ terminalId: 't2', sessionId: 'sess-2', title: 'Old agent title' }]
    ),
    createLocalTabTitles(runner)
  )

  const byId = new Map(
    discovery.candidates.map((c) => [c.target.kind === 'terminal' ? c.target.terminalId : '', c])
  )
  assert.deepEqual(
    ['t1', 't2', 't3', 't4', 't5'].map((id) => [byId.get(id)!.label, byId.get(id)!.titleLocked]),
    [
      ['Release notes', true],
      ['Renamed agent tab', true],
      ['Same title', undefined],
      ['left pane', undefined],
      ['right pane', undefined]
    ]
  )
  assert.equal(discovery.sessions[0]!.label, 'Renamed agent tab')
})

test('tab titles with paths, IDs or default names are sanitized or ignored', async () => {
  const titles = new Map([
    ['t1', 'Fix C:\\Users\\alice\\secret.txt'],
    ['t2', '/home/alice/private'],
    ['t3', 'Resume sess-3'],
    ['t4', 'Terminal 4'],
    ['t5', 'CoreApp'],
    ['t6', 'Claude'],
    ['t7', 'attach t7 now']
  ])
  const discovery = await discover(
    hostResults(
      [...titles.keys()].map((id) => ({ id, title: `pane ${id.slice(1)}a` })),
      [{ terminalId: 't3', sessionId: 'sess-3' }]
    ),
    { read: async () => titles }
  )

  const byId = new Map(
    discovery.candidates.map((c) => [c.target.kind === 'terminal' ? c.target.terminalId : '', c])
  )
  assert.equal(byId.get('t1')!.label, 'Fix …')
  for (const id of ['t2', 't3', 't4', 't5', 't6', 't7']) {
    assert.equal(byId.get(id)!.label, `pane ${id.slice(1)}a`, id)
    assert.equal(byId.get(id)!.titleLocked, undefined, id)
  }
  assert.equal(JSON.stringify(discovery.candidates).includes('alice'), false)
})

test('paired hosts and discovery without a provider never look tab titles up', async () => {
  let reads = 0
  const provider: LocalTabTitles = {
    read: async () => {
      reads += 1
      return new Map([['t1', 'Release notes']])
    }
  }
  const results = hostResults([{ id: 't1', title: 'my-dir' }])
  const paired = {
    ...results,
    'workspace.list': {
      workspaces: [{ ...WORKSPACES.workspaces[0]!, hostId: 'runtime:env-1' }],
      truncated: false
    }
  }

  assert.deepEqual(labels((await discover(paired, provider, 'runtime:env-1')).candidates), ['my-dir'])
  assert.equal(reads, 0)
  assert.deepEqual(labels((await discover(results)).candidates), ['my-dir'])

  const focused = await discoverFocusedCandidates(fakeOrca(results), undefined, undefined, {
    localTabTitles: provider,
    remoteBridge: { listPairedEnvironments: async () => [] } as never
  })
  assert.deepEqual(labels(focused.candidates), ['Release notes'])
  assert.equal(reads, 1)
})

test('the worker enriches full and local replies, and local replies never call the paired bridge', async () => {
  const host = mockHost({
    results: hostResults([{ id: 't1', title: 'my-dir' }]),
    storage: {
      [PIN_STORAGE_KEY]: {
        version: PINS_SCHEMA_VERSION,
        revision: 1,
        pins: [
          {
            target: { kind: 'terminal', hostId: 'local', workspaceId: 'ws-1', terminalId: 't1' },
            snapshot: { workspaceName: 'feature-space' }
          }
        ]
      }
    }
  })
  let title = 'Release notes'
  let time = 1_000
  let pairedCalls = 0
  const { runner, calls } = fakeRunner(() => layoutJson([tab(title, leaf('t1'))]))
  const remoteBridge = {
    listPairedEnvironments: async () => {
      pairedCalls += 1
      return []
    }
  } as never
  const worker = await mountWorker(
    {
      default: workerMain.createWorkerActivator({
        localTabTitles: createLocalTabTitles(runner, () => time),
        remoteBridge
      })
    },
    { host }
  )

  const local = await worker.request('pins.list', { scope: 'local' })
  assert.equal(local.pins[0]!.label, 'Release notes')
  assert.equal(local.pins[0]!.titleLocked, true)
  assert.deepEqual(labels((await worker.request('pins.focused', { scope: 'local' })).candidates), [
    'Release notes'
  ])
  assert.equal(pairedCalls, 0)
  assert.equal(calls.length, 1)

  // A rename shows as soon as the coalescing window has passed, in local replies too.
  title = 'Renamed tab'
  time += TAB_TITLES_TTL_MS
  assert.equal((await worker.request('pins.list', { scope: 'local' })).pins[0]!.label, 'Renamed tab')
  assert.equal((await worker.request('pins.list')).pins[0]!.label, 'Renamed tab')
  const candidates = await worker.request('pins.candidates', { hostId: 'local', workspaceId: 'ws-1' })
  assert.deepEqual(labels(candidates.candidates), ['Renamed tab'])
  assert.deepEqual(labels((await worker.request('pins.focused')).candidates), ['Renamed tab'])

  await worker.deactivate()
})

test('paired pins are looked up without waiting for local tab titles', async () => {
  const localIds = ['ws-1', 'ws-2', 'ws-3', 'ws-4']
  const pin = (hostId: string, workspaceId: string) => ({
    target: { kind: 'terminal', hostId, workspaceId, terminalId: 't1' },
    snapshot: { workspaceName: workspaceId }
  })
  const workspace = (id: string, hostId: string) => ({ ...WORKSPACES.workspaces[0]!, id, hostId })
  const host = mockHost({
    results: {
      ...hostResults([{ id: 't1', title: 'my-dir' }]),
      'workspace.list': {
        workspaces: [...localIds.map((id) => workspace(id, 'local')), workspace('ws-p', 'runtime:env-1')],
        truncated: false
      }
    },
    storage: {
      [PIN_STORAGE_KEY]: {
        version: PINS_SCHEMA_VERSION,
        revision: 1,
        pins: [...localIds.map((id) => pin('local', id)), pin('runtime:env-1', 'ws-p')]
      }
    }
  })
  let release!: () => void
  const held = new Promise<ReadonlyMap<string, string>>((resolve) => {
    release = () => resolve(new Map())
  })
  let pairedStarted = false
  const remoteBridge = {
    listPairedEnvironments: async () => [{ runtimeHostId: 'runtime:env-1', envId: 'env-1' }],
    listRemoteWorkspaces: async () => {
      throw new Error('not needed')
    },
    listRemoteTerminals: async () => {
      pairedStarted = true
      return { terminals: [], truncated: false }
    }
  } as never
  const worker = await mountWorker(
    { default: workerMain.createWorkerActivator({ localTabTitles: { read: () => held }, remoteBridge }) },
    { host }
  )

  const reply = worker.request('pins.list')
  for (let attempt = 0; attempt < 100 && !pairedStarted; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  const startedWhileHeld = pairedStarted
  release()
  await reply
  assert.equal(startedWhileHeld, true)

  await worker.deactivate()
})
