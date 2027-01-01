import { assert, test } from 'orca/testing'
import { MAX_ID_LENGTH, pinTargetKey } from './pins'
import {
  buildRemotePinCandidates,
  createCliRemoteBridge,
  createSharedRemoteBridge,
  DISABLED_REMOTE_BRIDGE,
  DEFAULT_CLI_TIMEOUT_MS,
  DEFAULT_PAIRED_ENVS_CACHE_TTL_MS,
  focusRemoteTerminal,
  listPairedEnvironments,
  listRemoteTerminals,
  listRemoteWorkspaces,
  mapCliErrorToReasonCode,
  PAIRED_HOST_ID_PREFIX,
  parsePairedHostId,
  resolveOrcaCliExecutable,
  type CliRunner,
  type PairedEnvironment,
  type RemoteBridgeOptions,
  type RemoteLiveTerminal
} from './remote-bridge'

const REMOTE_ENV: PairedEnvironment = {
  envId: '33333333-4444-5555-6666-777777777777',
  runtimeHostId: 'runtime:33333333-4444-5555-6666-777777777777',
  name: 'remote-box',
  envSelector: 'remote-box'
}

const SERVER_WORKSPACE_ID = '44444444-5555-6666-7777-888888888888::/home/dev/Server'

function makeError(code: string, message: string, extra?: Record<string, unknown>): Error {
  const error = new Error(message) as Error & Record<string, unknown>
  error.code = code
  if (extra) {
    Object.assign(error, extra)
  }
  return error
}

// --- parsePairedHostId ---

test('parsePairedHostId recognizes valid runtime:<envId> IDs and rejects invalid/non-paired IDs', () => {
  assert.equal(
    parsePairedHostId('runtime:33333333-4444-5555-6666-777777777777'),
    '33333333-4444-5555-6666-777777777777'
  )
  assert.equal(parsePairedHostId('runtime:remote-box'), 'remote-box')

  assert.equal(parsePairedHostId(null), null)
  assert.equal(parsePairedHostId(''), null)
  assert.equal(parsePairedHostId('local'), null)
  assert.equal(parsePairedHostId('ssh:ssh-123'), null)
  assert.equal(parsePairedHostId('runtime:'), null)
  assert.equal(parsePairedHostId('runtime:   '), null)
  assert.equal(parsePairedHostId('runtime:-leading-hyphen'), null)
  assert.equal(parsePairedHostId('runtime:has space'), null)
  assert.equal(parsePairedHostId('runtime:ctrl\nid'), null)
  assert.equal(
    parsePairedHostId(`${PAIRED_HOST_ID_PREFIX}${'a'.repeat(MAX_ID_LENGTH)}`),
    null
  )
})

// --- listPairedEnvironments ---

test('listPairedEnvironments filters local/ssh hosts and parses paired environment entries', async () => {
  const calls: string[][] = []
  const runner: CliRunner = async (args) => {
    calls.push(args)
    return JSON.stringify({
      ok: true,
      result: {
        hosts: [
          {
            kind: 'local',
            name: 'this machine',
            id: 'local',
            selector: '--host local'
          },
          {
            kind: 'ssh',
            name: 'remote-box',
            id: 'ssh-1000000000000-aaaaaa',
            selector: '--host ssh:ssh-1000000000000-aaaaaa',
            connected: false
          },
          {
            kind: 'environment',
            name: 'remote-box',
            id: '33333333-4444-5555-6666-777777777777',
            selector: '--environment remote-box'
          },
          {
            kind: 'environment',
            name: 'lab-box',
            id: 'env-lab-2'
            // selector omitted: falls back safely to name
          },
          {
            kind: 'environment',
            name: 'duplicate-remote-box',
            id: '33333333-4444-5555-6666-777777777777',
            selector: '--environment remote-box-dup'
          }
        ]
      }
    })
  }

  const envs = await listPairedEnvironments({ runner })
  assert.deepEqual(calls, [['host', 'list', '--json']])
  // Duplicate envId entries are preserved and marked ambiguous so downstream callers never guess.
  assert.deepEqual(envs, [
    {
      envId: '33333333-4444-5555-6666-777777777777',
      runtimeHostId: 'runtime:33333333-4444-5555-6666-777777777777',
      name: 'remote-box',
      envSelector: 'remote-box',
      ambiguous: true
    },
    {
      envId: 'env-lab-2',
      runtimeHostId: 'runtime:env-lab-2',
      name: 'lab-box',
      envSelector: 'lab-box'
    },
    {
      envId: '33333333-4444-5555-6666-777777777777',
      runtimeHostId: 'runtime:33333333-4444-5555-6666-777777777777',
      name: 'duplicate-remote-box',
      envSelector: 'remote-box-dup',
      ambiguous: true
    }
  ])

  // A duplicate envId whose second row lacks a valid selector still flags the surviving row ambiguous.
  const partialDupRunner: CliRunner = async () =>
    JSON.stringify({
      ok: true,
      result: {
        hosts: [
          {
            kind: 'environment',
            id: 'env-partial-dup',
            name: 'box-a',
            selector: '--environment box-a'
          },
          {
            kind: 'environment',
            id: 'env-partial-dup'
          }
        ]
      }
    })
  const partialDupEnvs = await listPairedEnvironments({ runner: partialDupRunner })
  assert.deepEqual(partialDupEnvs, [
    {
      envId: 'env-partial-dup',
      runtimeHostId: 'runtime:env-partial-dup',
      name: 'box-a',
      envSelector: 'box-a',
      ambiguous: true
    }
  ])

  // If BOTH duplicate envId rows lack selectors/names, retain a non-routable ambiguous sentinel.
  const bothSelectorlessRunner: CliRunner = async () =>
    JSON.stringify({
      ok: true,
      result: {
        hosts: [
          { kind: 'environment', id: 'env-both-bad' },
          { kind: 'environment', id: 'env-both-bad' }
        ]
      }
    })
  const bothSelectorlessEnvs = await listPairedEnvironments({ runner: bothSelectorlessRunner })
  assert.equal(bothSelectorlessEnvs.length, 1)
  assert.equal(bothSelectorlessEnvs[0]!.envId, 'env-both-bad')
  assert.equal(bothSelectorlessEnvs[0]!.ambiguous, true)
  assert.equal(bothSelectorlessEnvs[0]!.envSelector, '')
  // Sentinel is non-routable if passed directly to CLI helpers.
  let routed = false
  assert.deepEqual(
    await focusRemoteTerminal(bothSelectorlessEnvs[0]!, 'term_1', {
      runner: async () => {
        routed = true
        return '{}'
      }
    }),
    { focused: false, reason: 'invalid_params' }
  )
  assert.equal(routed, false)
})

test('listPairedEnvironments rejects unsafe selectors and path-like names cleanly', async () => {
  const runner: CliRunner = async () =>
    JSON.stringify({
      ok: true,
      result: {
        hosts: [
          {
            kind: 'environment',
            name: 'leading-flag',
            id: 'env-1',
            selector: '--environment --malicious'
          },
          {
            kind: 'environment',
            name: 'ctrl-char',
            id: 'env-2',
            selector: '--environment remote-box\n--evil'
          },
          {
            kind: 'environment',
            name: 'wrong-flag',
            id: 'env-3',
            selector: '--host ssh:something'
          },
          {
            kind: 'environment',
            name: 'oversized',
            id: 'env-4',
            selector: `--environment ${'x'.repeat(MAX_ID_LENGTH + 1)}`
          },
          {
            kind: 'environment',
            name: '-unsafe-name-fallback',
            id: 'env-5'
          },
          {
            kind: 'environment',
            name: '/home/dev/secret',
            id: 'env-6',
            selector: '--environment safe-alias'
          }
        ]
      }
    })

  const envs = await listPairedEnvironments({ runner })
  assert.deepEqual(envs, [
    {
      envId: 'env-6',
      runtimeHostId: 'runtime:env-6',
      name: 'safe-alias',
      envSelector: 'safe-alias'
    }
  ])
})

test('listPairedEnvironments degrades gracefully to empty list on ENOENT, abort, or invalid JSON', async () => {
  const enoentRunner: CliRunner = async () => {
    throw makeError('ENOENT', 'spawn orca ENOENT')
  }
  assert.deepEqual(await listPairedEnvironments({ runner: enoentRunner }), [])

  const badJsonRunner: CliRunner = async () => 'not json at all'
  assert.deepEqual(await listPairedEnvironments({ runner: badJsonRunner }), [])

  const controller = new AbortController()
  controller.abort()
  let invoked = false
  const neverCalledRunner: CliRunner = async () => {
    invoked = true
    return '{}'
  }
  assert.deepEqual(
    await listPairedEnvironments({ runner: neverCalledRunner, signal: controller.signal }),
    []
  )
  assert.equal(invoked, false)
})

// --- listRemoteWorkspaces ---

test('listRemoteWorkspaces sanitizes remote worktrees without leaking raw paths and handles truncation', async () => {
  const calls: string[][] = []
  const runner: CliRunner = async (args) => {
    calls.push(args)
    return JSON.stringify({
      ok: true,
      result: {
        worktrees: [
          {
            id: SERVER_WORKSPACE_ID,
            repoId: '44444444-5555-6666-7777-888888888888',
            hostId: 'local',
            path: '/home/dev/Server',
            head: '',
            branch: '',
            isMainWorktree: true,
            displayName: 'Server',
            git: { path: '/home/dev/Server', head: '', branch: '', isMainWorktree: true }
          },
          {
            id: 'repo-2::/home/dev/orca-app',
            repoId: 'repo-2',
            path: '/home/dev/orca-app',
            displayName: '/home/dev/orca-app',
            branch: 'feat/remote-pins',
            project: 'Orca App',
            head: 'abc1234',
            isMainWorktree: false
          },
          {
            id: '99887766-1122-3344-5566-778899aabbcc::/home/dev/private-dir',
            repoId: '99887766-1122-3344-5566-778899aabbcc',
            path: '/home/dev/private-dir',
            displayName: 'C:\\Users\\secret\\private-dir',
            branch: '../escape',
            project: '~/secret-project',
            isMainWorktree: true
          }
        ],
        truncated: true
      }
    })
  }

  const result = await listRemoteWorkspaces(REMOTE_ENV, { runner })
  assert.deepEqual(calls, [['worktree', 'list', '--environment', REMOTE_ENV.envId, '--json']])
  assert.equal(result.truncated, true)
  assert.equal(result.reason, 'truncated_lookup')
  assert.deepEqual(result.workspaces, [
    {
      hostId: REMOTE_ENV.runtimeHostId,
      hostLabel: 'remote-box',
      workspaceId: SERVER_WORKSPACE_ID,
      workspaceName: 'Server',
      kind: 'folder'
    },
    {
      hostId: REMOTE_ENV.runtimeHostId,
      hostLabel: 'remote-box',
      workspaceId: 'repo-2::/home/dev/orca-app',
      workspaceName: 'feat/remote-pins',
      projectName: 'Orca App',
      kind: 'worktree'
    },
    {
      hostId: REMOTE_ENV.runtimeHostId,
      hostLabel: 'remote-box',
      workspaceId: '99887766-1122-3344-5566-778899aabbcc::/home/dev/private-dir',
      workspaceName: 'Workspace 99aabbcc',
      kind: 'folder'
    }
  ])
  for (const ws of result.workspaces) {
    assert.equal(ws.workspaceName.includes('/home/dev'), false)
    assert.equal(ws.workspaceName.includes('private-dir'), false)
    assert.equal(ws.projectName?.includes('~') ?? false, false)
  }
})

test('listRemoteWorkspaces rejects invalid env selectors before invoking runner', async () => {
  let invoked = false
  const runner: CliRunner = async () => {
    invoked = true
    return '{}'
  }
  const badEnv: PairedEnvironment = {
    ...REMOTE_ENV,
    envSelector: '-flag'
  }
  const res = await listRemoteWorkspaces(badEnv, { runner })
  assert.deepEqual(res, { workspaces: [], truncated: false, reason: 'invalid_params' })
  assert.equal(invoked, false)
})

// --- listRemoteTerminals & buildRemotePinCandidates ---

test('listRemoteTerminals filters by worktreeId and connected/orphaned flags, and builds candidates with disambiguators', async () => {
  const calls: string[][] = []
  const runner: CliRunner = async (args) => {
    calls.push(args)
    return JSON.stringify({
      ok: true,
      result: {
        terminals: [
          {
            handle: 'term_1111aaaa',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Log Viewer TUI',
            connected: true,
            orphaned: false
          },
          {
            handle: 'term_2222bbbb',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Shared Title',
            connected: true,
            orphaned: false,
            agentIdentity: 'claude'
          },
          {
            handle: 'term_3333cccc',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Shared Title',
            connected: true,
            orphaned: false,
            agentIdentity: 'antigravity'
          },
          {
            handle: 'term_4444dddd',
            worktreeId: SERVER_WORKSPACE_ID,
            title: '/home/dev/Server',
            paneTitle: 'Build Shell',
            connected: true,
            orphaned: false
          },
          {
            handle: 'term_5555eeee',
            worktreeId: SERVER_WORKSPACE_ID,
            title: '/home/dev/Server',
            connected: true,
            orphaned: false
          },
          {
            handle: 'term_disconnected',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Offline Tab',
            connected: false,
            orphaned: false
          },
          {
            handle: 'term_orphaned',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Orphaned Tab',
            connected: true,
            orphaned: true
          },
          {
            handle: 'term_other_ws',
            worktreeId: 'other-worktree-id',
            title: 'Other Workspace Tab',
            connected: true,
            orphaned: false,
            agentIdentity: 'codex'
          },
          {
            handle: 'term_6666ffff',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Bad Agent Path',
            connected: true,
            orphaned: false,
            agentIdentity: '/usr/bin/claude'
          }
        ],
        truncated: false
      }
    })
  }

  const res = await listRemoteTerminals(REMOTE_ENV, SERVER_WORKSPACE_ID, { runner })
  assert.deepEqual(calls, [
    ['terminal', 'list', '--environment', REMOTE_ENV.envId, '--worktree', `id:${SERVER_WORKSPACE_ID}`, '--json']
  ])
  assert.equal(res.truncated, false)
  assert.equal(res.reason, undefined)
  assert.deepEqual(
    res.terminals.map((t) => t.handle),
    [
      'term_1111aaaa',
      'term_2222bbbb',
      'term_3333cccc',
      'term_4444dddd',
      'term_5555eeee',
      'term_6666ffff'
    ]
  )
  assert.equal(res.terminals[3]!.title, undefined)
  assert.equal(res.terminals[3]!.paneTitle, 'Build Shell')
  assert.equal(res.terminals[5]!.agentIdentity, undefined)
  // Disconnected/orphaned rows are reported as unconfirmed, never as absent.
  assert.equal(res.complete, true)
  assert.deepEqual(res.unconfirmedHandles, ['term_disconnected', 'term_orphaned'])

  const malformedRunner: CliRunner = async () =>
    JSON.stringify({ ok: true, result: { terminals: [null, { worktreeId: SERVER_WORKSPACE_ID }] } })
  const malformed = await listRemoteTerminals(REMOTE_ENV, SERVER_WORKSPACE_ID, { runner: malformedRunner })
  assert.equal(malformed.complete, false)
  const unknownWorkspaceRunner: CliRunner = async () =>
    JSON.stringify({ ok: true, result: { terminals: [{ handle: 'term_x', connected: true }] } })
  assert.equal(
    (await listRemoteTerminals(REMOTE_ENV, SERVER_WORKSPACE_ID, { runner: unknownWorkspaceRunner })).complete,
    false
  )
  const notArrayRunner: CliRunner = async () => JSON.stringify({ ok: true, result: { terminals: {} } })
  assert.equal(
    (await listRemoteTerminals(REMOTE_ENV, SERVER_WORKSPACE_ID, { runner: notArrayRunner })).complete,
    false
  )

  const pinned = new Set([
    pinTargetKey({
      kind: 'session',
      hostId: REMOTE_ENV.runtimeHostId,
      workspaceId: SERVER_WORKSPACE_ID,
      agent: 'claude',
      sessionId: 'term_2222bbbb'
    })
  ])
  const candidates = buildRemotePinCandidates(
    REMOTE_ENV.runtimeHostId,
    SERVER_WORKSPACE_ID,
    res.terminals,
    pinned
  )

  // Sessions first, then plain terminals
  assert.deepEqual(candidates, [
    {
      target: {
        kind: 'session',
        hostId: REMOTE_ENV.runtimeHostId,
        workspaceId: SERVER_WORKSPACE_ID,
        agent: 'claude',
        sessionId: 'term_2222bbbb'
      },
      kind: 'session',
      label: 'Shared Title',
      agent: 'claude',
      disambiguator: '2222bbbb',
      alreadyPinned: true
    },
    {
      target: {
        kind: 'session',
        hostId: REMOTE_ENV.runtimeHostId,
        workspaceId: SERVER_WORKSPACE_ID,
        agent: 'antigravity',
        sessionId: 'term_3333cccc'
      },
      kind: 'session',
      label: 'Shared Title',
      agent: 'antigravity',
      disambiguator: '3333cccc'
    },
    {
      target: {
        kind: 'terminal',
        hostId: REMOTE_ENV.runtimeHostId,
        workspaceId: SERVER_WORKSPACE_ID,
        terminalId: 'term_1111aaaa'
      },
      kind: 'terminal',
      label: 'Log Viewer TUI'
    },
    {
      target: {
        kind: 'terminal',
        hostId: REMOTE_ENV.runtimeHostId,
        workspaceId: SERVER_WORKSPACE_ID,
        terminalId: 'term_4444dddd'
      },
      kind: 'terminal',
      label: 'Build Shell'
    },
    {
      target: {
        kind: 'terminal',
        hostId: REMOTE_ENV.runtimeHostId,
        workspaceId: SERVER_WORKSPACE_ID,
        terminalId: 'term_5555eeee'
      },
      kind: 'terminal',
      label: 'Terminal',
      disambiguator: '5555eeee'
    },
    {
      target: {
        kind: 'terminal',
        hostId: REMOTE_ENV.runtimeHostId,
        workspaceId: SERVER_WORKSPACE_ID,
        terminalId: 'term_6666ffff'
      },
      kind: 'terminal',
      label: 'Bad Agent Path'
    }
  ])
})

test('buildRemotePinCandidates falls back to agent name with disambiguator when session has no safe title', () => {
  const terminals: RemoteLiveTerminal[] = [
    { handle: 'term_9999aaaa', agentIdentity: 'codex' }
  ]
  const candidates = buildRemotePinCandidates(REMOTE_ENV.runtimeHostId, SERVER_WORKSPACE_ID, terminals)
  assert.deepEqual(candidates, [
    {
      target: {
        kind: 'session',
        hostId: REMOTE_ENV.runtimeHostId,
        workspaceId: SERVER_WORKSPACE_ID,
        agent: 'codex',
        sessionId: 'term_9999aaaa'
      },
      kind: 'session',
      label: 'codex',
      agent: 'codex',
      disambiguator: '9999aaaa'
    }
  ])
})

// --- focusRemoteTerminal ---

test('focusRemoteTerminal rejects malformed selectors and handles without invoking runner', async () => {
  let invoked = false
  const runner: CliRunner = async () => {
    invoked = true
    return '{}'
  }
  const badHandles = ['', '   ', '-flag', 'term\n1', 'term\u0000x', 'a'.repeat(MAX_ID_LENGTH + 1)]
  for (const handle of badHandles) {
    assert.deepEqual(await focusRemoteTerminal(REMOTE_ENV, handle, { runner }), {
      focused: false,
      reason: 'invalid_params'
    })
  }
  assert.deepEqual(
    await focusRemoteTerminal({ ...REMOTE_ENV, envSelector: '--evil' }, 'term_ok', { runner }),
    { focused: false, reason: 'invalid_params' }
  )
  assert.equal(invoked, false)
})

test('focusRemoteTerminal handles success, unconfirmed focus, stale handle, invalid handle, and cancellation', async () => {
  const calls: string[][] = []
  const okRunner: CliRunner = async (args) => {
    calls.push(args)
    return JSON.stringify({ ok: true, result: { switched: true } })
  }

  assert.deepEqual(await focusRemoteTerminal(REMOTE_ENV, 'term_focus1', { runner: okRunner }), {
    focused: true
  })
  assert.deepEqual(calls, [
    ['terminal', 'switch', '--environment', REMOTE_ENV.envId, '--terminal', 'term_focus1', '--json']
  ])

  // Missing result or empty result object cannot confirm focus; explicit false vetoes win.
  const emptyOkRunner: CliRunner = async () => JSON.stringify({ ok: true })
  assert.deepEqual(
    await focusRemoteTerminal(REMOTE_ENV, 'term_focus1', { runner: emptyOkRunner }),
    { focused: false, reason: 'focus_not_confirmed' }
  )
  const emptyResultRunner: CliRunner = async () => JSON.stringify({ ok: true, result: {} })
  assert.deepEqual(
    await focusRemoteTerminal(REMOTE_ENV, 'term_focus1', { runner: emptyResultRunner }),
    { focused: false, reason: 'focus_not_confirmed' }
  )
  const vetoRunner: CliRunner = async () =>
    JSON.stringify({ ok: true, result: { switched: true, focus: { navigated: false } } })
  assert.deepEqual(
    await focusRemoteTerminal(REMOTE_ENV, 'term_focus1', { runner: vetoRunner }),
    { focused: false, reason: 'focus_not_confirmed' }
  )

  const unconfirmedRunner: CliRunner = async () =>
    JSON.stringify({ ok: true, result: { focused: false } })
  assert.deepEqual(
    await focusRemoteTerminal(REMOTE_ENV, 'term_focus1', { runner: unconfirmedRunner }),
    { focused: false, reason: 'focus_not_confirmed' }
  )

  const navigatedFalseRunner: CliRunner = async () =>
    JSON.stringify({
      ok: true,
      result: {
        focus: {
          handle: 'term_focus1',
          tabId: 'tab_1',
          worktreeId: SERVER_WORKSPACE_ID,
          navigated: false
        }
      }
    })
  assert.deepEqual(
    await focusRemoteTerminal(REMOTE_ENV, 'term_focus1', { runner: navigatedFalseRunner }),
    { focused: false, reason: 'focus_not_confirmed' }
  )

  const navigatedTrueRunner: CliRunner = async () =>
    JSON.stringify({
      ok: true,
      result: {
        focus: {
          handle: 'term_focus1',
          tabId: 'tab_1',
          worktreeId: SERVER_WORKSPACE_ID,
          navigated: true
        }
      }
    })
  assert.deepEqual(
    await focusRemoteTerminal(REMOTE_ENV, 'term_focus1', { runner: navigatedTrueRunner }),
    { focused: true }
  )

  const staleRunner: CliRunner = async () =>
    JSON.stringify({
      ok: false,
      error: { code: 'terminal_handle_stale', message: 'terminal_handle_stale' }
    })
  assert.deepEqual(await focusRemoteTerminal(REMOTE_ENV, 'term_focus1', { runner: staleRunner }), {
    focused: false,
    reason: 'not_found'
  })

  const enoentRunner: CliRunner = async () => {
    throw makeError('ENOENT', 'spawn orca ENOENT')
  }
  assert.deepEqual(await focusRemoteTerminal(REMOTE_ENV, 'term_focus1', { runner: enoentRunner }), {
    focused: false,
    reason: 'host_unavailable'
  })

  let invoked = false
  const guardRunner: CliRunner = async () => {
    invoked = true
    return '{}'
  }
  assert.deepEqual(await focusRemoteTerminal(REMOTE_ENV, '-bad-handle', { runner: guardRunner }), {
    focused: false,
    reason: 'invalid_params'
  })
  assert.deepEqual(
    await focusRemoteTerminal(REMOTE_ENV, 'term\r\ninject', { runner: guardRunner }),
    { focused: false, reason: 'invalid_params' }
  )
  assert.equal(invoked, false)

  const preAborted = new AbortController()
  preAborted.abort()
  assert.deepEqual(
    await focusRemoteTerminal(REMOTE_ENV, 'term_focus1', {
      runner: guardRunner,
      signal: preAborted.signal
    }),
    { focused: false, reason: 'cancelled' }
  )
  assert.equal(invoked, false)

  const badJsonRunner: CliRunner = async () => '<html>error</html>'
  assert.deepEqual(await focusRemoteTerminal(REMOTE_ENV, 'term_focus1', { runner: badJsonRunner }), {
    focused: false,
    reason: 'action_failed'
  })

  const timeoutRunner: CliRunner = async () => {
    throw makeError('ETIMEDOUT', 'timed out')
  }
  assert.deepEqual(await focusRemoteTerminal(REMOTE_ENV, 'term_focus1', { runner: timeoutRunner }), {
    focused: false,
    reason: 'timeout'
  })
})

test('listRemoteTerminals rejects invalid inputs without invoking runner and propagates truncation', async () => {
  let invoked = false
  const guardRunner: CliRunner = async () => {
    invoked = true
    return '{}'
  }
  assert.deepEqual(
    await listRemoteTerminals({ ...REMOTE_ENV, envSelector: '-bad' }, SERVER_WORKSPACE_ID, {
      runner: guardRunner
    }),
    { terminals: [], truncated: false, reason: 'invalid_params' }
  )
  assert.deepEqual(
    await listRemoteTerminals(REMOTE_ENV, 'ws\u0000bad', { runner: guardRunner }),
    { terminals: [], truncated: false, reason: 'invalid_params' }
  )
  assert.equal(invoked, false)

  const truncRunner: CliRunner = async () =>
    JSON.stringify({
      ok: true,
      result: {
        terminals: [],
        truncated: true
      }
    })
  assert.deepEqual(
    await listRemoteTerminals(REMOTE_ENV, SERVER_WORKSPACE_ID, { runner: truncRunner }),
    { terminals: [], truncated: true, reason: 'truncated_lookup' }
  )
})

// --- mapCliErrorToReasonCode ---

test('mapCliErrorToReasonCode maps process/CLI error codes without leaking raw error text', () => {
  assert.equal(mapCliErrorToReasonCode(makeError('ENOENT', '/usr/local/bin/orca missing')), 'host_unavailable')
  assert.equal(mapCliErrorToReasonCode(makeError('ETIMEDOUT', 'timeout')), 'timeout')
  assert.equal(
    mapCliErrorToReasonCode(makeError('SIGTERM', 'killed', { killed: true, signal: 'SIGTERM' })),
    'timeout'
  )
  assert.equal(mapCliErrorToReasonCode(makeError('ABORT_ERR', 'aborted')), 'cancelled')
  assert.equal(
    mapCliErrorToReasonCode(makeError('ERR_CHILD_PROCESS_STDIO_MAXBUFFER', 'too big')),
    'size_limit_exceeded'
  )
  assert.equal(mapCliErrorToReasonCode('terminal_handle_stale'), 'not_found')
  assert.equal(mapCliErrorToReasonCode('permission_denied'), 'permission_denied')
  assert.equal(mapCliErrorToReasonCode('rate_limited'), 'rate_limited')
  assert.equal(mapCliErrorToReasonCode('unexpected_stderr_code'), 'action_failed')
})

// --- resolveOrcaCliExecutable & DEFAULT_CLI_TIMEOUT_MS ---

test('DEFAULT_CLI_TIMEOUT_MS is 15000 ms for WAN paired remote calls', () => {
  assert.equal(DEFAULT_CLI_TIMEOUT_MS, 15_000)
})

test('resolveOrcaCliExecutable prioritizes ORCA_CLI_PATH when present and skips missing override', () => {
  const checked: string[] = []
  const existing = new Set(['C:\\custom\\orca.exe'])
  const existsSync = (filePath: string) => {
    checked.push(filePath)
    return existing.has(filePath)
  }

  assert.equal(
    resolveOrcaCliExecutable(
      { ORCA_CLI_PATH: '  C:\\custom\\orca.exe  ' },
      'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\Orca.exe',
      existsSync,
      'win32'
    ),
    'C:\\custom\\orca.exe'
  )
  assert.deepEqual(checked, ['C:\\custom\\orca.exe'])

  // Missing ORCA_CLI_PATH falls through to execPath sibling resolution
  const winExecSibling = 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
  assert.equal(
    resolveOrcaCliExecutable(
      { ORCA_CLI_PATH: 'C:\\missing\\orca.exe' },
      'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\Orca.exe',
      (p) => p === winExecSibling,
      'win32'
    ),
    winExecSibling
  )
})

test('resolveOrcaCliExecutable resolves Windows, macOS, and Linux process.execPath sibling paths', () => {
  // Windows sibling layouts
  const winTargets = [
    {
      execPath: 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\Orca.exe',
      expected: 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
    },
    {
      execPath: 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\worker.exe',
      expected: 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
    },
    {
      execPath: 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\app\\worker.exe',
      expected: 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
    },
    {
      execPath: 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\app\\sub\\worker.exe',
      expected: 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
    },
    {
      execPath: 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\app\\worker.exe',
      expected: 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
    }
  ]
  for (const { execPath, expected } of winTargets) {
    assert.equal(
      resolveOrcaCliExecutable({}, execPath, (p) => p === expected, 'win32'),
      expected
    )
  }

  // macOS app bundle sibling (works both with explicit platform and 3-arg inferred platform)
  const macExpected = '/Applications/Orca.app/Contents/Resources/bin/orca'
  assert.equal(
    resolveOrcaCliExecutable(
      {},
      '/Applications/Orca.app/Contents/MacOS/Orca',
      (p) => p === macExpected
    ),
    macExpected
  )

  // Linux execPath sibling layouts
  const linuxExpected = '/opt/orca/resources/bin/orca'
  assert.equal(
    resolveOrcaCliExecutable({}, '/opt/orca/orca', (p) => p === linuxExpected, 'linux'),
    linuxExpected
  )
  assert.equal(
    resolveOrcaCliExecutable(
      {},
      '/opt/orca/resources/app/worker',
      (p) => p === '/opt/orca/resources/bin/orca',
      'linux'
    ),
    '/opt/orca/resources/bin/orca'
  )
})

test('resolveOrcaCliExecutable resolves standard per-user and system install paths and falls back to bare orca', () => {
  // Windows %LOCALAPPDATA% (real Orca Desktop Windows install path when worker execPath is elsewhere)
  const localAppDataPath = 'C:\\Users\\alice\\AppData\\Local\\Programs\\orca\\resources\\bin\\orca.exe'
  assert.equal(
    resolveOrcaCliExecutable(
      { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' },
      'C:\\Program Files\\nodejs\\node.exe',
      (p) => p === localAppDataPath,
      'win32'
    ),
    localAppDataPath
  )

  // Windows %ProgramFiles% fallback
  const programFilesPath = 'C:\\Program Files\\orca\\resources\\bin\\orca.exe'
  assert.equal(
    resolveOrcaCliExecutable(
      { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local', ProgramFiles: 'C:\\Program Files' },
      '',
      (p) => p === programFilesPath,
      'win32'
    ),
    programFilesPath
  )

  // macOS ~/Applications standard install path
  const macUserApp = '/Users/alice/Applications/Orca.app/Contents/Resources/bin/orca'
  assert.equal(
    resolveOrcaCliExecutable(
      { HOME: '/Users/alice' },
      '',
      (p) => p === macUserApp,
      'darwin'
    ),
    macUserApp
  )

  // Linux standard install paths
  assert.equal(
    resolveOrcaCliExecutable({}, '', (p) => p === '/opt/orca/resources/bin/orca', 'linux'),
    '/opt/orca/resources/bin/orca'
  )

  // Fallback to bare 'orca' when nothing exists or existsSync throws
  assert.equal(
    resolveOrcaCliExecutable(
      { LOCALAPPDATA: 'C:\\Users\\alice\\AppData\\Local' },
      'C:\\Program Files\\nodejs\\node.exe',
      () => false,
      'win32'
    ),
    'orca'
  )
  assert.equal(
    resolveOrcaCliExecutable(
      { ORCA_CLI_PATH: 'C:\\inaccessible\\orca.exe' },
      'C:\\Orca\\Orca.exe',
      () => {
        throw new Error('EACCES')
      },
      'win32'
    ),
    'orca'
  )
})

// --- createSharedRemoteBridge ---

test('createSharedRemoteBridge caches non-empty paired environments for a short TTL, coalesces in-flight calls, and respects per-caller aborts', async () => {
  assert.equal(DEFAULT_PAIRED_ENVS_CACHE_TTL_MS, 8_000)

  let clock = 1_000
  const started: {
    signal?: AbortSignal
    resolve: (envs: PairedEnvironment[]) => void
    reject: (err: unknown) => void
  }[] = []
  const workspaceCalls: {
    signal?: AbortSignal
    resolve: (res: { workspaces: []; truncated: boolean }) => void
  }[] = []

  const bridge = createSharedRemoteBridge(
    {
      ...DISABLED_REMOTE_BRIDGE,
      listPairedEnvironments(options?: RemoteBridgeOptions) {
        return new Promise((resolve, reject) =>
          started.push({ signal: options?.signal, resolve, reject })
        )
      },
      listRemoteWorkspaces(_env, options?: RemoteBridgeOptions) {
        return new Promise((resolve) =>
          workspaceCalls.push({ signal: options?.signal, resolve })
        )
      }
    },
    { pairedEnvsTtlMs: 8_000, now: () => clock }
  )

  // Concurrent callers share one in-flight call.
  const first = bridge.listPairedEnvironments()
  const second = bridge.listPairedEnvironments()
  assert.equal(started.length, 1)
  started[0]!.resolve([REMOTE_ENV])
  assert.deepEqual(await first, [REMOTE_ENV])
  assert.deepEqual(await second, [REMOTE_ENV])

  // Within TTL, a subsequent call hits the short-TTL cache without invoking the underlying bridge.
  clock += 5_000
  assert.deepEqual(await bridge.listPairedEnvironments(), [REMOTE_ENV])
  assert.equal(started.length, 1)

  // A pre-aborted caller never receives cached environments.
  const preAborted = new AbortController()
  preAborted.abort()
  assert.deepEqual(await bridge.listPairedEnvironments({ signal: preAborted.signal }), [])
  assert.equal(started.length, 1)

  // Once TTL expires, a fresh underlying call is started.
  clock += 3_000
  const afterExpiry = bridge.listPairedEnvironments()
  assert.equal(started.length, 2)
  // Empty results are never cached.
  started[1]!.resolve([])
  assert.deepEqual(await afterExpiry, [])

  const afterEmpty = bridge.listPairedEnvironments()
  assert.equal(started.length, 3)
  // Rejected calls are never cached.
  started[2]!.reject(new Error('transient CLI error'))
  await assert.rejects(() => afterEmpty, /transient CLI error/)

  // One caller aborting resolves that caller only; the shared call continues for the other and caches.
  const a = new AbortController()
  const b = new AbortController()
  const aborted = bridge.listPairedEnvironments({ signal: a.signal })
  const kept = bridge.listPairedEnvironments({ signal: b.signal })
  assert.equal(started.length, 4)
  a.abort()
  assert.deepEqual(await aborted, [])
  assert.equal(started[3]!.signal?.aborted, false)
  started[3]!.resolve([REMOTE_ENV])
  assert.deepEqual(await kept, [REMOTE_ENV])
  assert.deepEqual(await bridge.listPairedEnvironments(), [REMOTE_ENV])
  assert.equal(started.length, 4)

  // Advance past TTL; when every caller aborts, the underlying call aborts and never caches.
  clock += 8_000
  const c = new AbortController()
  const last = bridge.listPairedEnvironments({ signal: c.signal })
  assert.equal(started.length, 5)
  c.abort()
  assert.deepEqual(await last, [])
  assert.equal(started[4]!.signal?.aborted, true)
  // Even if the aborted underlying promise later resolves with environments, it must not populate cache.
  started[4]!.resolve([REMOTE_ENV])
  await Promise.resolve()

  const afterAborted = bridge.listPairedEnvironments()
  assert.equal(started.length, 6)
  started[5]!.resolve([REMOTE_ENV])
  assert.deepEqual(await afterAborted, [REMOTE_ENV])

  // listRemoteWorkspaces coalesces in-flight calls but never caches settled results.
  const ws1 = bridge.listRemoteWorkspaces(REMOTE_ENV)
  const ws2 = bridge.listRemoteWorkspaces(REMOTE_ENV)
  assert.equal(workspaceCalls.length, 1)
  workspaceCalls[0]!.resolve({ workspaces: [], truncated: false })
  assert.deepEqual(await ws1, { workspaces: [], truncated: false })
  assert.deepEqual(await ws2, { workspaces: [], truncated: false })

  const ws3 = bridge.listRemoteWorkspaces(REMOTE_ENV)
  assert.equal(workspaceCalls.length, 2)
  workspaceCalls[1]!.resolve({ workspaces: [], truncated: false })
  assert.deepEqual(await ws3, { workspaces: [], truncated: false })
})

test('createSharedRemoteBridge never caches when an immediate inventory resolves but sole caller aborts via microtask', async () => {
  let calls = 0
  let clock = 10_000
  const bridge = createSharedRemoteBridge(
    {
      ...DISABLED_REMOTE_BRIDGE,
      listPairedEnvironments() {
        calls += 1
        return Promise.resolve([REMOTE_ENV])
      }
    },
    { pairedEnvsTtlMs: 8_000, now: () => clock }
  )

  const controller = new AbortController()
  const pending = bridge.listPairedEnvironments({ signal: controller.signal })
  queueMicrotask(() => controller.abort())
  assert.deepEqual(await pending, [])
  assert.equal(calls, 1)

  // Because the only caller aborted before delivery, cache must remain empty.
  const next = await bridge.listPairedEnvironments()
  assert.deepEqual(next, [REMOTE_ENV])
  assert.equal(calls, 2)
})

test('listRemoteTerminals scopes via --worktree with safe fallback, preserves duplicate-handle ambiguity, and routes by immutable envId', async () => {
  // 1) Scoped --worktree selector falls back once to unscoped listing when server rejects selector.
  const fallbackCalls: string[][] = []
  const fallbackRunner: CliRunner = async (args) => {
    fallbackCalls.push(args)
    if (args.includes('--worktree')) {
      return JSON.stringify({
        ok: false,
        error: { code: 'invalid_arguments', message: 'unsupported selector' }
      })
    }
    return JSON.stringify({
      ok: true,
      result: {
        terminals: [
          {
            handle: 'term_ok',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Fallback Shell',
            connected: true,
            orphaned: false
          }
        ],
        truncated: false
      }
    })
  }
  const fallbackRes = await listRemoteTerminals(REMOTE_ENV, SERVER_WORKSPACE_ID, {
    runner: fallbackRunner
  })
  assert.deepEqual(fallbackCalls, [
    ['terminal', 'list', '--environment', REMOTE_ENV.envId, '--worktree', `id:${SERVER_WORKSPACE_ID}`, '--json'],
    ['terminal', 'list', '--environment', REMOTE_ENV.envId, '--json']
  ])
  assert.deepEqual(fallbackRes.terminals.map((t) => t.handle), ['term_ok'])

  // 2) Timeout, malformed JSON, internal_error, and terminal_not_found do NOT trigger an unscoped fallback.
  let timeoutAttempts = 0
  const timeoutRunner: CliRunner = async () => {
    timeoutAttempts += 1
    throw makeError('ETIMEDOUT', 'timed out')
  }
  assert.deepEqual(
    await listRemoteTerminals(REMOTE_ENV, SERVER_WORKSPACE_ID, { runner: timeoutRunner }),
    { terminals: [], truncated: false, reason: 'timeout' }
  )
  assert.equal(timeoutAttempts, 1)

  for (const rawReply of [
    'not-json',
    JSON.stringify({ ok: false, error: { code: 'internal_error', message: 'boom' } }),
    JSON.stringify({ ok: false, error: { code: 'terminal_not_found', message: 'gone' } })
  ]) {
    let attempts = 0
    const noFallbackRunner: CliRunner = async () => {
      attempts += 1
      return rawReply
    }
    const res = await listRemoteTerminals(REMOTE_ENV, SERVER_WORKSPACE_ID, {
      runner: noFallbackRunner
    })
    assert.equal(attempts, 1)
    assert.deepEqual(res.terminals, [])
    assert.notEqual(res.reason, undefined)
  }

  // 2b) A --worktree-scoped response returning ONLY wrong-worktree rows propagates as a failed lookup.
  const wrongWorktreeRunner: CliRunner = async () =>
    JSON.stringify({
      ok: true,
      result: {
        terminals: [
          {
            handle: 'term_other',
            worktreeId: 'other-repo::/home/dev/Other',
            title: 'Other',
            connected: true,
            orphaned: false
          }
        ],
        truncated: false
      }
    })
  const wrongWorktreeRes = await listRemoteTerminals(REMOTE_ENV, SERVER_WORKSPACE_ID, {
    runner: wrongWorktreeRunner
  })
  assert.deepEqual(wrongWorktreeRes, {
    terminals: [],
    truncated: false,
    reason: 'action_failed',
    complete: false
  })

  // 2c) worktree_not_found fallback: empty result fails closed as action_failed (unverified), while
  // live matches remain available with partialUncertainty: true and complete: false (no absence proof).
  const wtNotFoundEmptyRunner: CliRunner = async (args) => {
    if (args.includes('--worktree')) {
      return JSON.stringify({
        ok: false,
        error: { code: 'worktree_not_found', message: 'not found' }
      })
    }
    return JSON.stringify({ ok: true, result: { terminals: [], truncated: false } })
  }
  const wtNotFoundEmptyRes = await listRemoteTerminals(REMOTE_ENV, SERVER_WORKSPACE_ID, {
    runner: wtNotFoundEmptyRunner
  })
  assert.deepEqual(wtNotFoundEmptyRes, {
    terminals: [],
    truncated: false,
    reason: 'action_failed',
    complete: false
  })

  const wtNotFoundLiveRunner: CliRunner = async (args) => {
    if (args.includes('--worktree')) {
      return JSON.stringify({
        ok: false,
        error: { code: 'worktree_not_found', message: 'not found' }
      })
    }
    return JSON.stringify({
      ok: true,
      result: {
        terminals: [
          {
            handle: 'term_live_after_wtnf',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Live Tab',
            connected: true,
            orphaned: false
          }
        ],
        truncated: false
      }
    })
  }
  const wtNotFoundLiveRes = await listRemoteTerminals(REMOTE_ENV, SERVER_WORKSPACE_ID, {
    runner: wtNotFoundLiveRunner
  })
  assert.deepEqual(wtNotFoundLiveRes.terminals.map((t) => t.handle), ['term_live_after_wtnf'])
  assert.equal(wtNotFoundLiveRes.complete, false)
  assert.equal(wtNotFoundLiveRes.partialUncertainty, true)

  // 3) Duplicate handles (mixed agentIdentity OR across different worktrees) are flagged ambiguous and stripped.
  const dupRunner: CliRunner = async () =>
    JSON.stringify({
      ok: true,
      result: {
        terminals: [
          {
            handle: 'term_dup',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Claude Pane',
            connected: true,
            orphaned: false,
            agentIdentity: 'claude'
          },
          {
            handle: 'term_dup',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Codex Pane',
            connected: true,
            orphaned: false,
            agentIdentity: 'codex'
          },
          {
            handle: 'term_cross_wt',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Target WT',
            connected: true,
            orphaned: false
          },
          {
            handle: 'term_cross_wt',
            worktreeId: 'other-repo::/home/dev/Other',
            title: 'Other WT',
            connected: true,
            orphaned: false
          },
          {
            handle: 'term_clean',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Clean Shell',
            connected: true,
            orphaned: false
          }
        ],
        truncated: false
      }
    })
  const dupRes = await listRemoteTerminals(REMOTE_ENV, SERVER_WORKSPACE_ID, { runner: dupRunner })
  assert.deepEqual(dupRes.terminals.map((t) => t.handle), ['term_clean'])
  assert.deepEqual(dupRes.ambiguousHandles, ['term_dup', 'term_cross_wt'])
  assert.deepEqual(dupRes.ambiguousSessions, [
    { handle: 'term_dup', agentIdentity: 'claude' },
    { handle: 'term_dup', agentIdentity: 'codex' }
  ])
  assert.equal(dupRes.complete, false)

  // 4) Reassigning a friendly server name within TTL still routes list/switch by immutable envId.
  const routedEnvArgs: string[] = []
  let activeNameOwner = 'env-id-1'
  const reassignmentRunner: CliRunner = async (args) => {
    if (args[0] === 'host' && args[1] === 'list') {
      return JSON.stringify({
        ok: true,
        result: {
          hosts: [
            {
              kind: 'environment',
              id: activeNameOwner,
              name: 'shared-alias',
              selector: '--environment shared-alias'
            }
          ]
        }
      })
    }
    const envIdx = args.indexOf('--environment')
    if (envIdx >= 0 && args[envIdx + 1]) {
      routedEnvArgs.push(args[envIdx + 1]!)
    }
    if (args[0] === 'terminal' && args[1] === 'list') {
      return JSON.stringify({
        ok: true,
        result: {
          terminals: [
            {
              handle: 'term_e1',
              worktreeId: SERVER_WORKSPACE_ID,
              connected: true,
              orphaned: false
            }
          ],
          truncated: false
        }
      })
    }
    return JSON.stringify({ ok: true, result: { focus: { navigated: true } } })
  }

  let clock = 1_000
  const sharedBridge = createSharedRemoteBridge(createCliRemoteBridge(reassignmentRunner), {
    pairedEnvsTtlMs: 8_000,
    now: () => clock
  })
  const initialEnvs = await sharedBridge.listPairedEnvironments()
  assert.equal(initialEnvs[0]!.envId, 'env-id-1')
  // Friendly alias is reassigned to env-id-2 within TTL; cached env still routes to env-id-1.
  activeNameOwner = 'env-id-2'
  clock += 2_000
  const cachedEnvs = await sharedBridge.listPairedEnvironments()
  await sharedBridge.listRemoteTerminals(cachedEnvs[0]!, SERVER_WORKSPACE_ID)
  await sharedBridge.focusRemoteTerminal(cachedEnvs[0]!, 'term_e1')
  assert.deepEqual(routedEnvArgs, ['env-id-1', 'env-id-1'])

  // 5) Remote sanitizer strips embedded paths after underscore, Markdown emphasis, @, and full-width colon boundaries while preserving safe pane titles.
  const embeddedPathRunner: CliRunner = async () =>
    JSON.stringify({
      ok: true,
      result: {
        terminals: [
          {
            handle: 'term_u1',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Review cwd=/__w/private/repo',
            paneTitle: 'Safe Pane 1',
            connected: true,
            orphaned: false
          },
          {
            handle: 'term_u2',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Review cwd=**/__w/private/repo**',
            paneTitle: 'Safe Pane 2',
            connected: true,
            orphaned: false
          },
          {
            handle: 'term_u3',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Review @/Users/dev/ClientA/repo',
            paneTitle: 'Safe Pane 3',
            connected: true,
            orphaned: false
          },
          {
            handle: 'term_u4',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Review dir\uff1a/Users/dev/ClientA/repo',
            paneTitle: 'Safe Pane 4',
            connected: true,
            orphaned: false
          },
          {
            handle: 'term_u5',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Review \u{1F4C2}/Users/dev/ClientA/repo',
            paneTitle: 'Safe Pane 5',
            connected: true,
            orphaned: false
          },
          {
            handle: 'term_u6',
            worktreeId: SERVER_WORKSPACE_ID,
            title: 'Review \u{1F5C2}\uFE0F/Users/dev/ClientA/repo',
            paneTitle: 'Safe Pane 6',
            connected: true,
            orphaned: false
          }
        ],
        truncated: false
      }
    })
  const embeddedPathRes = await listRemoteTerminals(REMOTE_ENV, SERVER_WORKSPACE_ID, {
    runner: embeddedPathRunner
  })
  assert.deepEqual(embeddedPathRes.terminals, [
    { handle: 'term_u1', paneTitle: 'Safe Pane 1' },
    { handle: 'term_u2', paneTitle: 'Safe Pane 2' },
    { handle: 'term_u3', paneTitle: 'Safe Pane 3' },
    { handle: 'term_u4', paneTitle: 'Safe Pane 4' },
    { handle: 'term_u5', paneTitle: 'Safe Pane 5' },
    { handle: 'term_u6', paneTitle: 'Safe Pane 6' }
  ])
})
