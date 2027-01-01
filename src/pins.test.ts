import { assert, test } from 'orca/testing'
import {
  createEmptyPinsEnvelope,
  createInvalidParamsError,
  estimateJsonByteSize,
  looksLikeFilePath,
  MAX_ID_LENGTH,
  MAX_SNAPSHOT_NAME_LENGTH,
  parseStoredPins,
  PIN_STORAGE_KEY,
  PINS_SCHEMA_VERSION,
  pinTargetKey,
  samePinTarget,
  sanitizePinSnapshot,
  sanitizeSnapshotName,
  shortTargetId,
  validateNoInput,
  validatePinRecord,
  validatePinsAddInput,
  validatePinsCandidatesInput,
  validatePinsEnvelope,
  validatePinsFocusInput,
  validatePinSnapshot,
  validatePinsRemoveInput,
  validatePinTarget,
  type PinRecord,
  type PinsEnvelopeV1,
  type SessionTarget,
  type TerminalTarget
} from './pins'
import {
  isPinReasonCode,
  PIN_REASON_CODES,
  type PinReasonCode,
  type PinsAddResult,
  type PinsCandidatesResult,
  type PinsFocusResult,
  type PinsListResult,
  type PinsRemoveResult,
  type PinsWorkspacesResult
} from './protocol'

const SESSION_LOCAL: SessionTarget = {
  kind: 'session',
  hostId: 'local',
  workspaceId: 'ws-1',
  agent: 'claude',
  sessionId: 'sess-alpha-1234'
}

const SESSION_NULL_HOST: SessionTarget = {
  kind: 'session',
  hostId: null,
  workspaceId: 'ws-1',
  agent: 'claude',
  sessionId: 'sess-alpha-1234'
}

const TERMINAL_LOCAL: TerminalTarget = {
  kind: 'terminal',
  hostId: 'local',
  workspaceId: 'ws-1',
  terminalId: 'term-1'
}

test('exact target identity distinguishes hosts, workspaces, kinds, and null vs named/blank hostId', () => {
  assert.equal(samePinTarget(SESSION_LOCAL, { ...SESSION_LOCAL }), true)
  assert.equal(pinTargetKey(SESSION_LOCAL), pinTargetKey({ ...SESSION_LOCAL }))

  // hostId: null is strictly distinct from 'local', 'null', and ''
  assert.equal(samePinTarget(SESSION_NULL_HOST, SESSION_LOCAL), false)
  assert.notEqual(pinTargetKey(SESSION_NULL_HOST), pinTargetKey(SESSION_LOCAL))

  const sessionLiteralNullHost: SessionTarget = { ...SESSION_LOCAL, hostId: 'null' }
  const sessionBlankHost: SessionTarget = { ...SESSION_LOCAL, hostId: '' }
  assert.equal(samePinTarget(SESSION_NULL_HOST, sessionLiteralNullHost), false)
  assert.equal(samePinTarget(SESSION_NULL_HOST, sessionBlankHost), false)
  assert.equal(samePinTarget(SESSION_LOCAL, sessionBlankHost), false)
  assert.notEqual(pinTargetKey(SESSION_NULL_HOST), pinTargetKey(sessionLiteralNullHost))
  assert.notEqual(pinTargetKey(SESSION_NULL_HOST), pinTargetKey(sessionBlankHost))

  // Cross-host and cross-workspace isolation
  const sessionRemote: SessionTarget = { ...SESSION_LOCAL, hostId: 'ssh:build-box' }
  const sessionOtherWorkspace: SessionTarget = { ...SESSION_LOCAL, workspaceId: 'ws-2' }
  const sessionOtherAgent: SessionTarget = { ...SESSION_LOCAL, agent: 'codex' }
  const sessionOtherId: SessionTarget = { ...SESSION_LOCAL, sessionId: 'sess-beta-5678' }

  assert.equal(samePinTarget(SESSION_LOCAL, sessionRemote), false)
  assert.equal(samePinTarget(SESSION_LOCAL, sessionOtherWorkspace), false)
  assert.equal(samePinTarget(SESSION_LOCAL, sessionOtherAgent), false)
  assert.equal(samePinTarget(SESSION_LOCAL, sessionOtherId), false)

  // Session and terminal are never interchangeable even if IDs match
  const terminalMatchingId: TerminalTarget = {
    kind: 'terminal',
    hostId: SESSION_LOCAL.hostId,
    workspaceId: SESSION_LOCAL.workspaceId,
    terminalId: SESSION_LOCAL.sessionId
  }
  assert.equal(samePinTarget(SESSION_LOCAL, terminalMatchingId), false)
  assert.notEqual(pinTargetKey(SESSION_LOCAL), pinTargetKey(terminalMatchingId))
})

test('pinTargetKey avoids delimiter collisions across arbitrary opaque identifiers', () => {
  const t1: TerminalTarget = {
    kind: 'terminal',
    hostId: 'ssh:host',
    workspaceId: 'a:b',
    terminalId: 'c'
  }
  const t2: TerminalTarget = {
    kind: 'terminal',
    hostId: 'ssh:host',
    workspaceId: 'a',
    terminalId: 'b:c'
  }
  const s1: SessionTarget = {
    kind: 'session',
    hostId: null,
    workspaceId: 'ws|1',
    agent: 'claude/2',
    sessionId: 'x,y'
  }
  const s2: SessionTarget = {
    kind: 'session',
    hostId: null,
    workspaceId: 'ws',
    agent: '1|claude',
    sessionId: '2/x,y'
  }
  assert.notEqual(pinTargetKey(t1), pinTargetKey(t2))
  assert.notEqual(pinTargetKey(s1), pinTargetKey(s2))
})

test('validatePinTarget accepts valid targets and rejects blank, control-char, or extra fields', () => {
  const okSession = validatePinTarget(SESSION_LOCAL)
  assert.equal(okSession.ok, true)
  if (okSession.ok) {
    assert.deepEqual(okSession.value, SESSION_LOCAL)
  }

  const okNullHost = validatePinTarget(SESSION_NULL_HOST)
  assert.equal(okNullHost.ok, true)

  const okTerminal = validatePinTarget(TERMINAL_LOCAL)
  assert.equal(okTerminal.ok, true)

  const badTargets: unknown[] = [
    null,
    undefined,
    'ws-1',
    [],
    { kind: 'editor', hostId: 'local', workspaceId: 'ws-1', terminalId: 't-1' },
    // Missing or blank hostId / identifiers
    { kind: 'terminal', workspaceId: 'ws-1', terminalId: 't-1' },
    { kind: 'terminal', hostId: '', workspaceId: 'ws-1', terminalId: 't-1' },
    { kind: 'terminal', hostId: '   ', workspaceId: 'ws-1', terminalId: 't-1' },
    { kind: 'terminal', hostId: null, workspaceId: '', terminalId: 't-1' },
    { kind: 'terminal', hostId: null, workspaceId: 'ws-1', terminalId: ' \t ' },
    { kind: 'session', hostId: 'local', workspaceId: 'ws-1', agent: '', sessionId: 's-1' },
    { kind: 'session', hostId: 'local', workspaceId: 'ws-1', agent: 'claude', sessionId: '   ' },
    // Control characters and overlong identifiers
    { kind: 'terminal', hostId: 'local', workspaceId: 'ws\n1', terminalId: 't-1' },
    { kind: 'terminal', hostId: 'local', workspaceId: 'ws-1', terminalId: 't\u00001' },
    { kind: 'terminal', hostId: 'local', workspaceId: 'w'.repeat(MAX_ID_LENGTH + 1), terminalId: 't-1' },
    // Mixed variant fields or extra dangerous properties
    { ...SESSION_LOCAL, terminalId: 'term-1' },
    { ...TERMINAL_LOCAL, sessionId: 'sess-1' },
    { ...TERMINAL_LOCAL, method: 'terminal.close' },
    { ...SESSION_LOCAL, command: 'rm -rf /' },
    JSON.parse('{"kind":"terminal","hostId":null,"workspaceId":"ws-1","terminalId":"t-1","__proto__":{"polluted":true}}')
  ]

  for (const candidate of badTargets) {
    const result = validatePinTarget(candidate)
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.equal(result.code, 'invalid_params')
    }
  }
})

test('PinSnapshot validation and sanitization enforce bounds and reject paths or extra fields', () => {
  // Valid names including Git branch slashes and CJK
  const validWithProject = validatePinSnapshot({
    workspaceName: 'feat/global-pins',
    projectName: 'orca-global-pins'
  })
  assert.equal(validWithProject.ok, true)

  const validMinimal = validatePinSnapshot({ workspaceName: '主工作区' })
  assert.equal(validMinimal.ok, true)

  // File path detection
  assert.equal(looksLikeFilePath('/Users/alice/repo'), true)
  assert.equal(looksLikeFilePath('/'), true)
  assert.equal(looksLikeFilePath('~/projects/orca'), true)
  assert.equal(looksLikeFilePath('C:\\Users\\alice\\repo'), true)
  assert.equal(looksLikeFilePath('D:/work/repo'), true)
  assert.equal(looksLikeFilePath('\\\\fileserver\\share\\repo'), true)
  assert.equal(looksLikeFilePath('file:///tmp/repo'), true)
  assert.equal(looksLikeFilePath('../secret'), true)
  assert.equal(looksLikeFilePath('feat/global-pins'), false)
  assert.equal(looksLikeFilePath('orca-global-pins'), false)

  // Invalid snapshots
  const badSnapshots: unknown[] = [
    null,
    {},
    { workspaceName: '' },
    { workspaceName: '   ' },
    { workspaceName: 'line1\nline2' },
    { workspaceName: '/Users/alice/repo' },
    { workspaceName: 'C:\\Users\\alice\\repo' },
    { workspaceName: 'a'.repeat(MAX_SNAPSHOT_NAME_LENGTH + 1) },
    { workspaceName: 'main', projectName: '' },
    { workspaceName: 'main', projectName: null },
    { workspaceName: 'main', projectName: '/var/data' },
    { workspaceName: 'main', title: 'secret agent title' },
    { workspaceName: 'main', path: '/Users/alice/repo' },
    { workspaceName: 'main', prompt: 'do not store prompts' },
    { workspaceName: 'main', token: 'secret-token' }
  ]

  for (const candidate of badSnapshots) {
    const result = validatePinSnapshot(candidate)
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.equal(result.code, 'invalid_params')
    }
  }

  // Sanitization strips control chars and preserves surrogate pairs
  assert.equal(sanitizeSnapshotName('  hello\r\n\tworld\u0000!  '), 'hello world!')
  const emojiName = '🚀'.repeat(MAX_SNAPSHOT_NAME_LENGTH + 5)
  const boundedEmoji = sanitizeSnapshotName(emojiName)
  assert.equal(Array.from(boundedEmoji).length, MAX_SNAPSHOT_NAME_LENGTH)

  // sanitizePinSnapshot falls back safely on paths and drops path-like projectName
  assert.deepEqual(
    sanitizePinSnapshot(
      { workspaceName: 'C:\\Users\\alice\\repo', projectName: '/Users/alice/org' },
      'ws-short-1'
    ),
    { workspaceName: 'ws-short-1' }
  )
  assert.deepEqual(
    sanitizePinSnapshot({ workspaceName: '  feat/ui  ', projectName: '  Global Pins  ' }),
    { workspaceName: 'feat/ui', projectName: 'Global Pins' }
  )

  // shortTargetId bounds opaque identifiers to a short suffix
  assert.equal(shortTargetId('sess_1234567890abcdef', 8), '90abcdef')
  assert.equal(shortTargetId('short', 8), 'short')
})

test('parseStoredPins and validatePinsEnvelope distinguish missing key, corrupt_storage, and unsupported_version', () => {
  assert.equal(PIN_STORAGE_KEY, 'pins')
  assert.equal(PINS_SCHEMA_VERSION, 1)

  // Missing storage key (null) denotes empty v1 list at revision 0
  const missing = parseStoredPins(null)
  assert.equal(missing.ok, true)
  if (missing.ok) {
    assert.deepEqual(missing.value, createEmptyPinsEnvelope())
    assert.deepEqual(missing.value, { version: 1, revision: 0, pins: [] })
  }

  // validatePinsEnvelope(null) and parseStoredPins(undefined) never silently return empty
  const nullEnv = validatePinsEnvelope(null)
  assert.equal(nullEnv.ok, false)
  if (!nullEnv.ok) assert.equal(nullEnv.code, 'corrupt_storage')

  const undefStored = parseStoredPins(undefined)
  assert.equal(undefStored.ok, false)
  if (!undefStored.ok) assert.equal(undefStored.code, 'corrupt_storage')

  // Newer integer schema versions return unsupported_version even with unknown v2 fields
  for (const futureEnvelope of [
    { version: 2, revision: 0, pins: [] },
    { version: 2, revision: 7, pins: [{ futureShape: true }], extraMetadata: 'v2' },
    { version: 99 }
  ]) {
    const res = parseStoredPins(futureEnvelope)
    assert.equal(res.ok, false)
    if (!res.ok) {
      assert.equal(res.code, 'unsupported_version')
    }
  }

  // Corrupt envelopes return corrupt_storage
  const corruptCases: unknown[] = [
    'not-json-object',
    42,
    [],
    {},
    { version: 0, revision: 0, pins: [] },
    { version: -1, revision: 0, pins: [] },
    { version: 1.5, revision: 0, pins: [] },
    { version: '1', revision: 0, pins: [] },
    { version: 1, revision: -1, pins: [] },
    { version: 1, revision: 1.2, pins: [] },
    { version: 1, revision: Number.MAX_SAFE_INTEGER + 1, pins: [] },
    { version: 1, revision: 0, pins: 'not-array' },
    { version: 1, revision: 0, pins: [], extra: true },
    {
      version: 1,
      revision: 1,
      pins: [{ target: SESSION_LOCAL, snapshot: { workspaceName: '/abs/path' } }]
    }
  ]

  for (const bad of corruptCases) {
    const res = parseStoredPins(bad)
    assert.equal(res.ok, false)
    if (!res.ok) {
      assert.equal(res.code, 'corrupt_storage')
    }
  }
})

test('validatePinsEnvelope detects duplicate targets and supports lossless JSON round-trip', () => {
  const duplicateEnvelope = {
    version: 1,
    revision: 2,
    pins: [
      { target: SESSION_NULL_HOST, snapshot: { workspaceName: 'alpha' } },
      { target: { ...SESSION_NULL_HOST }, snapshot: { workspaceName: 'alpha-renamed' } }
    ]
  }
  const dupResult = validatePinsEnvelope(duplicateEnvelope)
  assert.equal(dupResult.ok, false)
  if (!dupResult.ok) {
    assert.equal(dupResult.code, 'corrupt_storage')
  }

  // Distinct targets (null host vs named host, session vs terminal) are all valid together
  const validRecords: PinRecord[] = [
    { target: SESSION_NULL_HOST, snapshot: { workspaceName: 'folder-ws' } },
    {
      target: SESSION_LOCAL,
      snapshot: { workspaceName: 'feat/global-pins', projectName: 'orca-global-pins' }
    },
    { target: TERMINAL_LOCAL, snapshot: { workspaceName: 'feat/global-pins' } }
  ]
  const envelope: PinsEnvelopeV1 = {
    version: 1,
    revision: 3,
    pins: validRecords
  }

  const roundTripped: unknown = JSON.parse(JSON.stringify(envelope))
  const parsed = parseStoredPins(roundTripped)
  assert.equal(parsed.ok, true)
  if (parsed.ok) {
    assert.deepEqual(parsed.value, envelope)
    assert.equal(parsed.value.pins[0]?.target.hostId, null)
    assert.equal(parsed.value.pins[1]?.target.hostId, 'local')
  }
  assert.equal(estimateJsonByteSize(envelope) > 0, true)
})

test('request input validators enforce strict schemas and reject dangerous fields', () => {
  for (const okEmpty of [undefined, null, {}, Object.create(null)]) {
    const res = validateNoInput(okEmpty)
    assert.equal(res.ok, true)
    if (res.ok) assert.equal(res.value, undefined)
  }

  for (const bad of [
    { method: 'workspace.list' },
    { a: undefined },
    JSON.parse('{"__proto__":{}}'),
    [],
    [null],
    '',
    'list',
    0,
    1,
    false,
    true,
    new Date()
  ]) {
    const badNoInput = validateNoInput(bad)
    assert.equal(badNoInput.ok, false)
    if (!badNoInput.ok) assert.equal(badNoInput.code, 'invalid_params')
  }

  const okCandidates = validatePinsCandidatesInput({ hostId: null, workspaceId: 'ws-1' })
  assert.equal(okCandidates.ok, true)
  if (okCandidates.ok) {
    assert.deepEqual(okCandidates.value, { hostId: null, workspaceId: 'ws-1' })
  }

  for (const bad of [
    null,
    { workspaceId: 'ws-1' },
    { hostId: '', workspaceId: 'ws-1' },
    { hostId: 'local', workspaceId: '' },
    { hostId: 'local', workspaceId: 'ws-1', method: 'agents.list' }
  ]) {
    const res = validatePinsCandidatesInput(bad)
    assert.equal(res.ok, false)
    if (!res.ok) assert.equal(res.code, 'invalid_params')
  }

  for (const validator of [validatePinsAddInput, validatePinsRemoveInput, validatePinsFocusInput]) {
    const ok = validator({ target: SESSION_LOCAL })
    assert.equal(ok.ok, true)

    for (const bad of [
      null,
      {},
      { target: { ...TERMINAL_LOCAL, hostId: '' } },
      { target: TERMINAL_LOCAL, method: 'terminal.close' },
      { target: TERMINAL_LOCAL, snapshot: { workspaceName: 'spoofed' } }
    ]) {
      const res = validator(bad)
      assert.equal(res.ok, false)
      if (!res.ok) assert.equal(res.code, 'invalid_params')
    }
  }

  const badRecord = validatePinRecord({
    target: TERMINAL_LOCAL,
    snapshot: { workspaceName: 'main' },
    extra: 1
  })
  assert.equal(badRecord.ok, false)

  const err = createInvalidParamsError('bad input')
  assert.equal(err.code, 'invalid_params')
  assert.equal(err.retryable, false)
  assert.equal(err.message, 'bad input')
})

test('protocol contract exports complete unique reason codes and well-typed payloads', () => {
  const uniqueCodes = new Set(PIN_REASON_CODES)
  assert.equal(uniqueCodes.size, PIN_REASON_CODES.length)

  const requiredCodes: PinReasonCode[] = [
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
  ]
  for (const code of requiredCodes) {
    assert.equal(isPinReasonCode(code), true)
  }
  assert.equal(isPinReasonCode('unknown_code'), false)
  assert.equal(isPinReasonCode(null), false)

  // Compile-time and shape checks for frozen protocol response contracts
  const listResult: PinsListResult = {
    revision: 1,
    pins: [
      {
        target: SESSION_LOCAL,
        snapshot: { workspaceName: 'main', projectName: 'orca-global-pins' },
        label: 'Claude',
        workspaceName: 'main',
        projectName: 'orca-global-pins',
        hostLabel: 'local',
        availability: 'available',
        agentState: 'working'
      }
    ],
    discoveryStatus: {
      truncated: false,
      sessionsSupported: true,
      focusSupported: true
    }
  }
  const workspacesResult: PinsWorkspacesResult = {
    workspaces: [{ hostId: null, workspaceId: 'ws-1', workspaceName: 'folder' }],
    truncated: false
  }
  const candidatesResult: PinsCandidatesResult = {
    candidates: [
      {
        target: TERMINAL_LOCAL,
        kind: 'terminal',
        label: 'Terminal',
        alreadyPinned: false
      }
    ],
    truncated: false,
    sessionsSupported: false,
    partialReason: 'sessions_unsupported'
  }
  const addResult: PinsAddResult = { revision: 2, added: true }
  const removeResult: PinsRemoveResult = { revision: 3, removed: true }
  const focusOk: PinsFocusResult = { focused: true }
  const focusFail: PinsFocusResult = { focused: false, reason: 'focus_not_confirmed' }

  assert.equal(listResult.pins.length, 1)
  assert.equal(workspacesResult.workspaces.length, 1)
  assert.equal(candidatesResult.candidates.length, 1)
  assert.equal(addResult.added, true)
  assert.equal(removeResult.removed, true)
  assert.equal(focusOk.focused, true)
  assert.equal(focusFail.focused, false)
})
