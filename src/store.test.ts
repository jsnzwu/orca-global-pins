import type { JsonValue } from 'orca/host'
import { assert, hostError, mockHost, mountWorker, test, type MockHost, type TestWorker } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  estimateJsonByteSize,
  MAX_ENVELOPE_BYTES,
  MAX_ID_LENGTH,
  MAX_SNAPSHOT_NAME_LENGTH,
  PIN_STORAGE_KEY,
  type PinRecord,
  type PinSnapshot,
  type SessionTarget,
  type TerminalTarget
} from './pins'
import {
  createPinsStore,
  mapStorageErrorToReasonCode,
  type PinsStorage,
  type PinsStore
} from './store'

const SESSION_A: SessionTarget = {
  kind: 'session',
  hostId: 'local',
  workspaceId: 'ws-alpha',
  agent: 'claude',
  sessionId: 'sess-alpha-001'
}

const SESSION_NULL_HOST: SessionTarget = {
  kind: 'session',
  hostId: null,
  workspaceId: 'ws-folder',
  agent: 'codex',
  sessionId: 'sess-folder-002'
}

const TERMINAL_B: TerminalTarget = {
  kind: 'terminal',
  hostId: 'ssh:build-1',
  workspaceId: 'ws-beta',
  terminalId: 'term-beta-001'
}

const SNAP_A: PinSnapshot = { workspaceName: 'feat/store', projectName: 'orca-global-pins' }
const SNAP_NULL: PinSnapshot = { workspaceName: 'local-folder' }
const SNAP_B: PinSnapshot = { workspaceName: 'build-main', projectName: 'infra' }

async function mountStoreHarness(host: MockHost): Promise<{ worker: TestWorker; store: PinsStore }> {
  const holder: { store?: PinsStore } = {}
  const worker = await mountWorker(
    {
      default(orca: OrcaWorkerApi) {
        holder.store = createPinsStore(orca.storage)
      }
    },
    { host }
  )
  if (!holder.store) {
    assert.fail('worker activate should create PinsStore')
  }
  return { worker, store: holder.store }
}

test('missing pins key reads as empty v1 revision 0 and ignores unrelated scaffold keys like total', async () => {
  const host = mockHost({ storage: { total: 42 } })
  const { worker, store } = await mountStoreHarness(host)

  const initial = await store.read()
  assert.equal(initial.ok, true)
  if (initial.ok) {
    assert.deepEqual(initial.envelope, { version: 1, revision: 0, pins: [] })
  }
  assert.equal(host.callsOf('storage.set').length, 0)
  assert.deepEqual(host.data().storage, { total: 42 })

  const added = await store.add(SESSION_A, SNAP_A)
  assert.equal(added.ok, true)
  if (added.ok) {
    assert.equal(added.revision, 1)
    assert.equal(added.changed, true)
    assert.equal(added.added, true)
    assert.equal(added.envelope.pins.length, 1)
  }

  // Scaffold `total` key remains untouched beside `pins`
  assert.equal(host.data().storage.total, 42)
  assert.deepEqual(host.data().storage[PIN_STORAGE_KEY], {
    version: 1,
    revision: 1,
    pins: [{ target: SESSION_A, snapshot: SNAP_A }]
  })
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('prune removes listed targets in one commit only while the expected revision still holds', async () => {
  const host = mockHost()
  const { worker, store } = await mountStoreHarness(host)
  await store.add(SESSION_A, SNAP_A)
  await store.add(SESSION_NULL_HOST, SNAP_NULL)
  await store.add(TERMINAL_B, SNAP_B)

  const stale = await store.prune([SESSION_A], 2)
  assert.deepEqual([stale.ok, stale.removed, stale.revision], [true, false, 3])

  const absent = await store.prune([{ ...TERMINAL_B, terminalId: 'term-other' }], 3)
  assert.deepEqual([absent.ok, absent.removed, absent.revision], [true, false, 3])
  const setsBefore = host.callsOf('storage.set').length

  const pruned = await store.prune([SESSION_A, TERMINAL_B], 3)
  assert.deepEqual([pruned.ok, pruned.removed, pruned.revision], [true, true, 4])
  assert.equal(host.callsOf('storage.set').length, setsBefore + 1)
  assert.deepEqual(host.data().storage[PIN_STORAGE_KEY], {
    version: 1,
    revision: 4,
    pins: [{ target: SESSION_NULL_HOST, snapshot: SNAP_NULL }]
  })
  await worker.deactivate()
})

test('prune refuses an overflowing revision and skips work cancelled while queued or during its read', async () => {
  const atMax = {
    version: 1,
    revision: Number.MAX_SAFE_INTEGER,
    pins: [{ target: SESSION_A, snapshot: SNAP_A }]
  }
  const host = mockHost({ storage: { [PIN_STORAGE_KEY]: atMax } })
  const { worker, store } = await mountStoreHarness(host)

  const overflow = await store.prune([SESSION_A], Number.MAX_SAFE_INTEGER)
  assert.deepEqual([overflow.ok, overflow.removed], [false, false])
  assert.equal(host.callsOf('storage.set').length, 0)
  assert.deepEqual(host.data().storage[PIN_STORAGE_KEY], atMax)
  await worker.deactivate()

  const host2 = mockHost()
  const { worker: worker2, store: store2 } = await mountStoreHarness(host2)
  await store2.add(SESSION_A, SNAP_A)
  const controller = new AbortController()
  const queuedAdd = store2.add(TERMINAL_B, SNAP_B)
  const queuedPrune = store2.prune([SESSION_A], 2, controller.signal)
  controller.abort()
  await queuedAdd
  const cancelled = await queuedPrune
  assert.deepEqual([cancelled.ok, cancelled.removed], [false, false])
  assert.equal((host2.data().storage[PIN_STORAGE_KEY] as { pins: unknown[] }).pins.length, 2)
  await worker2.deactivate()

  const stored = { version: 1, revision: 1, pins: [{ target: SESSION_A, snapshot: SNAP_A }] }
  const duringRead = new AbortController()
  let sets = 0
  const readAbortStore = createPinsStore({
    async get() {
      duringRead.abort()
      return stored
    },
    async set() {
      sets += 1
    }
  })
  const abortedDuringRead = await readAbortStore.prune([SESSION_A], 1, duringRead.signal)
  assert.deepEqual([abortedDuringRead.ok, abortedDuringRead.removed], [false, false])
  assert.equal(sets, 0)
})

test('append order, duplicate add no-op, remove, absent remove no-op, and remove then re-add moves to end', async () => {
  const host = mockHost()
  const { worker, store } = await mountStoreHarness(host)

  // Absent remove on empty storage is a write-free no-op
  const absentEmpty = await store.remove(SESSION_A)
  assert.equal(absentEmpty.ok, true)
  if (absentEmpty.ok) {
    assert.equal(absentEmpty.revision, 0)
    assert.equal(absentEmpty.changed, false)
    assert.equal(absentEmpty.removed, false)
    assert.deepEqual(absentEmpty.envelope.pins, [])
  }
  assert.equal(host.callsOf('storage.set').length, 0)

  // Append three distinct targets and preserve insertion order
  const r1 = await store.add(SESSION_A, SNAP_A)
  const r2 = await store.add(SESSION_NULL_HOST, SNAP_NULL)
  const r3 = await store.add(TERMINAL_B, SNAP_B)
  assert.equal(r1.ok && r1.revision === 1 && r1.changed && r1.added, true)
  assert.equal(r2.ok && r2.revision === 2 && r2.changed && r2.added, true)
  assert.equal(r3.ok && r3.revision === 3 && r3.changed && r3.added, true)
  assert.equal(host.callsOf('storage.set').length, 3)

  // Duplicate add is a no-op: no storage.set, no revision bump, original snapshot preserved
  const dup = await store.add({ ...SESSION_A }, { workspaceName: 'renamed-should-not-overwrite' })
  assert.equal(dup.ok, true)
  if (dup.ok) {
    assert.equal(dup.revision, 3)
    assert.equal(dup.changed, false)
    assert.equal(dup.added, false)
    assert.deepEqual(dup.envelope.pins.map((p) => p.target), [SESSION_A, SESSION_NULL_HOST, TERMINAL_B])
    assert.deepEqual(dup.envelope.pins[0]?.snapshot, SNAP_A)
  }
  assert.equal(host.callsOf('storage.set').length, 3)

  // Absent remove when populated is also a write-free no-op
  const absentPopulated = await store.remove({
    kind: 'terminal',
    hostId: 'local',
    workspaceId: 'ws-other',
    terminalId: 'term-missing'
  })
  assert.equal(absentPopulated.ok, true)
  if (absentPopulated.ok) {
    assert.equal(absentPopulated.revision, 3)
    assert.equal(absentPopulated.changed, false)
    assert.equal(absentPopulated.removed, false)
  }
  assert.equal(host.callsOf('storage.set').length, 3)

  // Remove first target -> revision 4, remaining order preserved
  const removed = await store.remove(SESSION_A)
  assert.equal(removed.ok, true)
  if (removed.ok) {
    assert.equal(removed.revision, 4)
    assert.equal(removed.changed, true)
    assert.equal(removed.removed, true)
    assert.deepEqual(removed.envelope.pins.map((p) => p.target), [SESSION_NULL_HOST, TERMINAL_B])
  }
  assert.equal(host.callsOf('storage.set').length, 4)

  // Re-adding removed target places it last -> revision 5
  const readded = await store.add(SESSION_A, SNAP_A)
  assert.equal(readded.ok, true)
  if (readded.ok) {
    assert.equal(readded.revision, 5)
    assert.equal(readded.changed, true)
    assert.equal(readded.added, true)
    assert.deepEqual(readded.envelope.pins.map((p) => p.target), [
      SESSION_NULL_HOST,
      TERMINAL_B,
      SESSION_A
    ])
  }
  assert.equal(host.callsOf('storage.set').length, 5)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('simultaneous add calls serialize with strictly monotonic revisions and no lost updates', async () => {
  const host = mockHost()
  const { worker, store } = await mountStoreHarness(host)

  const [a, b, c, dupB] = await Promise.all([
    store.add(SESSION_A, SNAP_A),
    store.add(SESSION_NULL_HOST, SNAP_NULL),
    store.add(TERMINAL_B, SNAP_B),
    store.add(SESSION_NULL_HOST, SNAP_NULL)
  ])

  assert.equal(a.ok && a.changed && a.added && a.revision === 1, true)
  assert.equal(b.ok && b.changed && b.added && b.revision === 2, true)
  assert.equal(c.ok && c.changed && c.added && c.revision === 3, true)
  assert.equal(dupB.ok && !dupB.changed && !dupB.added && dupB.revision === 3, true)

  const finalRead = await store.read()
  assert.equal(finalRead.ok, true)
  if (finalRead.ok) {
    assert.equal(finalRead.envelope.revision, 3)
    assert.deepEqual(finalRead.envelope.pins.map((p) => p.target), [
      SESSION_A,
      SESSION_NULL_HOST,
      TERMINAL_B
    ])
  }
  assert.equal(host.callsOf('storage.set').length, 3)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('concurrent add and remove serialize even when storage writes resolve with uneven async delays', async () => {
  let backing: JsonValue | null = null
  const trace: string[] = []
  let setCount = 0

  const delayedStorage: PinsStorage = {
    async get(key) {
      assert.equal(key, PIN_STORAGE_KEY)
      trace.push('get')
      await Promise.resolve()
      return backing === null ? null : (JSON.parse(JSON.stringify(backing)) as JsonValue)
    },
    async set(key, value) {
      assert.equal(key, PIN_STORAGE_KEY)
      const currentCall = ++setCount
      trace.push(`set:start:${currentCall}`)
      // First write takes longer than later writes; without queueing, later writes would race ahead.
      await new Promise((resolve) => setTimeout(resolve, currentCall === 1 ? 25 : 2))
      backing = JSON.parse(JSON.stringify(value)) as JsonValue
      trace.push(`set:end:${currentCall}`)
    }
  }

  const store = createPinsStore(delayedStorage)
  const [addA, addB, removeA, addC] = await Promise.all([
    store.add(SESSION_A, SNAP_A),
    store.add(TERMINAL_B, SNAP_B),
    store.remove(SESSION_A),
    store.add(SESSION_NULL_HOST, SNAP_NULL)
  ])

  assert.equal(addA.ok && addA.revision === 1 && addA.changed && addA.added, true)
  assert.equal(addB.ok && addB.revision === 2 && addB.changed && addB.added, true)
  assert.equal(removeA.ok && removeA.revision === 3 && removeA.changed && removeA.removed, true)
  assert.equal(addC.ok && addC.revision === 4 && addC.changed && addC.added, true)

  // Every write finished strictly before the next queued read began.
  assert.deepEqual(trace, [
    'get',
    'set:start:1',
    'set:end:1',
    'get',
    'set:start:2',
    'set:end:2',
    'get',
    'set:start:3',
    'set:end:3',
    'get',
    'set:start:4',
    'set:end:4'
  ])

  const finalState = await store.read()
  assert.equal(finalState.ok, true)
  if (finalState.ok) {
    assert.equal(finalState.envelope.revision, 4)
    assert.deepEqual(finalState.envelope.pins.map((p) => p.target), [TERMINAL_B, SESSION_NULL_HOST])
  }
})

test('remounting a fresh worker and store instance preserves pin order and revision', async () => {
  const host = mockHost()

  const first = await mountStoreHarness(host)
  await first.store.add(SESSION_A, SNAP_A)
  await first.store.add(TERMINAL_B, SNAP_B)
  await first.worker.deactivate()

  const second = await mountStoreHarness(host)
  const readAfterRemount = await second.store.read()
  assert.equal(readAfterRemount.ok, true)
  if (readAfterRemount.ok) {
    assert.equal(readAfterRemount.envelope.revision, 2)
    assert.deepEqual(readAfterRemount.envelope.pins, [
      { target: SESSION_A, snapshot: SNAP_A },
      { target: TERMINAL_B, snapshot: SNAP_B }
    ])
  }

  const nextAdd = await second.store.add(SESSION_NULL_HOST, SNAP_NULL)
  assert.equal(nextAdd.ok, true)
  if (nextAdd.ok) {
    assert.equal(nextAdd.revision, 3)
    assert.deepEqual(nextAdd.envelope.pins.map((p) => p.target), [
      SESSION_A,
      TERMINAL_B,
      SESSION_NULL_HOST
    ])
  }
  assert.deepEqual(second.worker.refusals, [])
  await second.worker.deactivate()
})

test('failed storage.set and storage.get map host errors, never advance revision or report changed, and recover cleanly', async () => {
  // Pure error mapping coverage
  assert.equal(mapStorageErrorToReasonCode(hostError('capability_denied', 'no storage')), 'permission_denied')
  assert.equal(mapStorageErrorToReasonCode(hostError('consent_required', 'need consent')), 'permission_denied')
  assert.equal(mapStorageErrorToReasonCode(hostError('not_permitted', 'surface denied')), 'permission_denied')
  assert.equal(mapStorageErrorToReasonCode(hostError('timeout', 'timed out')), 'timeout')
  assert.equal(mapStorageErrorToReasonCode(hostError('rate_limited', 'slow down', 500)), 'rate_limited')
  assert.equal(mapStorageErrorToReasonCode(hostError('cancelled', 'aborted')), 'cancelled')
  assert.equal(mapStorageErrorToReasonCode(hostError('unavailable', 'offline')), 'host_unavailable')
  assert.equal(mapStorageErrorToReasonCode(hostError('too_large', 'payload huge')), 'size_limit_exceeded')
  assert.equal(mapStorageErrorToReasonCode(hostError('conflict', 'unexpected')), 'action_failed')
  assert.equal(mapStorageErrorToReasonCode(new Error('raw /secret/path error')), 'action_failed')
  const abortErr = new Error('aborted')
  abortErr.name = 'AbortError'
  assert.equal(mapStorageErrorToReasonCode(abortErr), 'cancelled')

  // Stateful failure behavior with mockHost + mountWorker
  const persisted: Record<string, JsonValue> = {}
  let nextSetError: Error | null = null
  let nextGetError: Error | null = null

  const host = mockHost({
    results: {
      'storage.get': (params: { key: string }) => {
        if (nextGetError) {
          const err = nextGetError
          nextGetError = null
          throw err
        }
        const existing = persisted[params.key]
        return { value: existing !== undefined ? existing : null }
      },
      'storage.set': (params: { key: string; value: JsonValue }) => {
        if (nextSetError) {
          const err = nextSetError
          nextSetError = null
          throw err
        }
        persisted[params.key] = JSON.parse(JSON.stringify(params.value)) as JsonValue
        return { ok: true }
      }
    }
  })

  const { worker, store } = await mountStoreHarness(host)

  // Commit revision 1
  const first = await store.add(SESSION_A, SNAP_A)
  assert.equal(first.ok && first.revision === 1 && first.changed, true)

  // Fail storage.set with timeout -> revision stays 1, changed/added false
  nextSetError = hostError('timeout', 'disk timeout')
  const failedAdd = await store.add(TERMINAL_B, SNAP_B)
  assert.equal(failedAdd.ok, false)
  if (!failedAdd.ok) {
    assert.equal(failedAdd.reason, 'timeout')
    assert.equal(failedAdd.revision, 1)
    assert.equal(failedAdd.changed, false)
    assert.equal(failedAdd.added, false)
  }

  // Fail storage.set on remove with rate_limited -> revision stays 1, changed/removed false
  nextSetError = hostError('rate_limited', 'too fast', 1000)
  const failedRemove = await store.remove(SESSION_A)
  assert.equal(failedRemove.ok, false)
  if (!failedRemove.ok) {
    assert.equal(failedRemove.reason, 'rate_limited')
    assert.equal(failedRemove.revision, 1)
    assert.equal(failedRemove.changed, false)
    assert.equal(failedRemove.removed, false)
  }

  // Fail storage.get with capability_denied -> maps to permission_denied, revision stays 1
  nextGetError = hostError('capability_denied', 'missing storage:own')
  const failedRead = await store.read()
  assert.equal(failedRead.ok, false)
  if (!failedRead.ok) {
    assert.equal(failedRead.reason, 'permission_denied')
  }

  // After recovery, storage still has revision 1 and next write commits revision 2 cleanly
  const recovered = await store.add(TERMINAL_B, SNAP_B)
  assert.equal(recovered.ok, true)
  if (recovered.ok) {
    assert.equal(recovered.revision, 2)
    assert.equal(recovered.changed, true)
    assert.equal(recovered.added, true)
    assert.deepEqual(recovered.envelope.pins.map((p) => p.target), [SESSION_A, TERMINAL_B])
  }

  await worker.deactivate()
})

test('missing storage:own capability maps host refusal to permission_denied', async () => {
  const host = mockHost({ capabilities: [] })
  const { worker, store } = await mountStoreHarness(host)

  const readRes = await store.read()
  assert.equal(readRes.ok, false)
  if (!readRes.ok) {
    assert.equal(readRes.reason, 'permission_denied')
  }

  const addRes = await store.add(SESSION_A, SNAP_A)
  assert.equal(addRes.ok, false)
  if (!addRes.ok) {
    assert.equal(addRes.reason, 'permission_denied')
    assert.equal(addRes.revision, 0)
    assert.equal(addRes.changed, false)
    assert.equal(addRes.added, false)
  }

  assert.equal(worker.refusals.length > 0, true)
  assert.equal(worker.refusals[0]?.code, 'capability_denied')
  await worker.deactivate()
})

test('corrupt storage and unsupported version 2 preserve original bytes untouched and block mutations', async () => {
  const corruptValue: JsonValue = {
    version: 1,
    revision: -5,
    pins: 'broken-value',
    unexpected: true
  }
  const corruptHost = mockHost({ storage: { [PIN_STORAGE_KEY]: corruptValue } })
  const corruptHarness = await mountStoreHarness(corruptHost)

  const corruptRead = await corruptHarness.store.read()
  assert.equal(corruptRead.ok, false)
  if (!corruptRead.ok) {
    assert.equal(corruptRead.reason, 'corrupt_storage')
  }

  const corruptAdd = await corruptHarness.store.add(SESSION_A, SNAP_A)
  assert.equal(corruptAdd.ok, false)
  if (!corruptAdd.ok) {
    assert.equal(corruptAdd.reason, 'corrupt_storage')
    assert.equal(corruptAdd.changed, false)
    assert.equal(corruptAdd.added, false)
  }

  const corruptRemove = await corruptHarness.store.remove(SESSION_A)
  assert.equal(corruptRemove.ok, false)
  if (!corruptRemove.ok) {
    assert.equal(corruptRemove.reason, 'corrupt_storage')
    assert.equal(corruptRemove.changed, false)
    assert.equal(corruptRemove.removed, false)
  }

  assert.equal(corruptHost.callsOf('storage.set').length, 0)
  assert.deepEqual(corruptHost.data().storage[PIN_STORAGE_KEY], corruptValue)
  await corruptHarness.worker.deactivate()

  // Unsupported version 2
  const futureV2: JsonValue = {
    version: 2,
    revision: 9,
    pins: [{ target: { kind: 'future', id: 'f-1' }, meta: { v2: true } }],
    migratedBy: 'orca-global-pins@2.0.0'
  }
  const v2Host = mockHost({ storage: { [PIN_STORAGE_KEY]: futureV2 } })
  const v2Harness = await mountStoreHarness(v2Host)

  const v2Read = await v2Harness.store.read()
  assert.equal(v2Read.ok, false)
  if (!v2Read.ok) {
    assert.equal(v2Read.reason, 'unsupported_version')
  }

  const v2Add = await v2Harness.store.add(SESSION_A, SNAP_A)
  assert.equal(v2Add.ok, false)
  if (!v2Add.ok) {
    assert.equal(v2Add.reason, 'unsupported_version')
    assert.equal(v2Add.changed, false)
    assert.equal(v2Add.added, false)
  }

  const v2Remove = await v2Harness.store.remove(SESSION_A)
  assert.equal(v2Remove.ok, false)
  if (!v2Remove.ok) {
    assert.equal(v2Remove.reason, 'unsupported_version')
    assert.equal(v2Remove.changed, false)
    assert.equal(v2Remove.removed, false)
  }

  assert.equal(v2Host.callsOf('storage.set').length, 0)
  assert.deepEqual(v2Host.data().storage[PIN_STORAGE_KEY], futureV2)
  await v2Harness.worker.deactivate()
})

test('MAX_ENVELOPE_BYTES size refusal blocks oversizing write and preserves existing pins', async () => {
  const longWorkspace = 'w'.repeat(MAX_SNAPSHOT_NAME_LENGTH)
  const longProject = 'p'.repeat(MAX_SNAPSHOT_NAME_LENGTH)
  const makeLargePin = (index: number): PinRecord => {
    const suffix = String(index).padStart(6, '0')
    return {
      target: {
        kind: 'session',
        hostId: `ssh:${'h'.repeat(MAX_ID_LENGTH - 10)}${suffix}`,
        workspaceId: `ws:${'x'.repeat(MAX_ID_LENGTH - 9)}${suffix}`,
        agent: 'claude',
        sessionId: `sess:${'s'.repeat(MAX_ID_LENGTH - 11)}${suffix}`
      },
      snapshot: {
        workspaceName: longWorkspace,
        projectName: longProject
      }
    }
  }

  const pins: PinRecord[] = []
  let index = 0
  while (true) {
    const candidate = makeLargePin(index)
    const nextSize = estimateJsonByteSize({
      version: 1,
      revision: 10,
      pins: [...pins, candidate]
    })
    if (nextSize > MAX_ENVELOPE_BYTES) {
      break
    }
    pins.push(candidate)
    index++
  }

  assert.equal(pins.length > 0, true)
  const overflowPin = makeLargePin(index)
  const seeded: JsonValue = {
    version: 1,
    revision: 10,
    pins: pins.map((p): JsonValue => {
      const snapshot: { [key: string]: JsonValue } = { workspaceName: p.snapshot.workspaceName }
      if (p.snapshot.projectName !== undefined) {
        snapshot.projectName = p.snapshot.projectName
      }
      return {
        target: p.target,
        snapshot
      }
    })
  }
  assert.equal(estimateJsonByteSize(seeded) <= MAX_ENVELOPE_BYTES, true)

  const host = mockHost({ storage: { [PIN_STORAGE_KEY]: seeded } })
  const { worker, store } = await mountStoreHarness(host)

  const refused = await store.add(overflowPin.target, overflowPin.snapshot)
  assert.equal(refused.ok, false)
  if (!refused.ok) {
    assert.equal(refused.reason, 'size_limit_exceeded')
    assert.equal(refused.revision, 10)
    assert.equal(refused.changed, false)
    assert.equal(refused.added, false)
  }

  // Zero writes occurred and all existing pins remain intact
  assert.equal(host.callsOf('storage.set').length, 0)
  const after = await store.read()
  assert.equal(after.ok, true)
  if (after.ok) {
    assert.equal(after.envelope.revision, 10)
    assert.equal(after.envelope.pins.length, pins.length)
  }
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('invalid target or path-like snapshot is rejected with invalid_params without writing storage', async () => {
  const host = mockHost()
  const { worker, store } = await mountStoreHarness(host)

  const badAdd = await store.add(SESSION_A, { workspaceName: '/abs/path/disallowed' })
  assert.equal(badAdd.ok, false)
  if (!badAdd.ok) {
    assert.equal(badAdd.reason, 'invalid_params')
    assert.equal(badAdd.revision, 0)
    assert.equal(badAdd.changed, false)
    assert.equal(badAdd.added, false)
  }

  const badRemove = await store.remove({ ...TERMINAL_B, terminalId: '   ' })
  assert.equal(badRemove.ok, false)
  if (!badRemove.ok) {
    assert.equal(badRemove.reason, 'invalid_params')
    assert.equal(badRemove.revision, 0)
    assert.equal(badRemove.changed, false)
    assert.equal(badRemove.removed, false)
  }

  assert.equal(host.callsOf('storage.set').length, 0)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('reorder moves a saved pin with index clamping, revision guard, no-op handling, and snapshot preservation', async () => {
  const host = mockHost()
  const { worker, store } = await mountStoreHarness(host)
  const SNAP_NULL = { workspaceName: 'notes' }
  const SNAP_B = { workspaceName: 'build-1', projectName: 'infra' }

  await store.add(SESSION_A, SNAP_A)
  await store.add(SESSION_NULL_HOST, SNAP_NULL)
  await store.add(TERMINAL_B, SNAP_B)
  const setsBefore = host.callsOf('storage.set').length

  // Move last item to index 0
  const moveToStart = await store.reorder(TERMINAL_B, 0, 3)
  assert.equal(moveToStart.ok, true)
  if (moveToStart.ok) {
    assert.equal(moveToStart.changed, true)
    assert.equal(moveToStart.reordered, true)
    assert.equal(moveToStart.revision, 4)
    assert.deepEqual(moveToStart.envelope.pins, [
      { target: TERMINAL_B, snapshot: SNAP_B },
      { target: SESSION_A, snapshot: SNAP_A },
      { target: SESSION_NULL_HOST, snapshot: SNAP_NULL }
    ])
  }
  assert.equal(host.callsOf('storage.set').length, setsBefore + 1)

  // Move first item past end -> clamps to last index (2)
  const movePastEnd = await store.reorder(TERMINAL_B, 99, 4)
  assert.equal(movePastEnd.ok, true)
  if (movePastEnd.ok) {
    assert.equal(movePastEnd.changed, true)
    assert.equal(movePastEnd.reordered, true)
    assert.equal(movePastEnd.revision, 5)
    assert.deepEqual(
      movePastEnd.envelope.pins.map((p) => p.target),
      [SESSION_A, SESSION_NULL_HOST, TERMINAL_B]
    )
  }

  // Same-position move (including clamped no-op) does not write or bump revision
  const setsAfterMoves = host.callsOf('storage.set').length
  const samePos = await store.reorder(TERMINAL_B, 50, 5)
  assert.equal(samePos.ok, true)
  if (samePos.ok) {
    assert.equal(samePos.changed, false)
    assert.equal(samePos.reordered, false)
    assert.equal(samePos.revision, 5)
  }
  assert.equal(host.callsOf('storage.set').length, setsAfterMoves)

  // Stale revision does not write or bump revision
  const stale = await store.reorder(SESSION_A, 2, 4)
  assert.equal(stale.ok, true)
  if (stale.ok) {
    assert.equal(stale.changed, false)
    assert.equal(stale.reordered, false)
    assert.equal(stale.revision, 5)
  }
  assert.equal(host.callsOf('storage.set').length, setsAfterMoves)

  // Absent target returns not_saved without writing
  const missing = await store.reorder(
    { kind: 'terminal', hostId: 'local', workspaceId: 'ws-alpha', terminalId: 'term-absent' },
    0,
    5
  )
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.reason, 'not_saved')
    assert.equal(missing.changed, false)
    assert.equal(missing.reordered, false)
    assert.equal(missing.revision, 5)
  }

  // Invalid params rejected without writing
  const negIdx = await store.reorder(SESSION_A, -1, 5)
  const floatIdx = await store.reorder(SESSION_A, 1.5, 5)
  const negRev = await store.reorder(SESSION_A, 1, -1)
  const badTarget = await store.reorder({ ...TERMINAL_B, terminalId: '' }, 0, 5)
  for (const res of [negIdx, floatIdx, negRev, badTarget]) {
    assert.equal(res.ok, false)
    if (!res.ok) {
      assert.equal(res.reason, 'invalid_params')
    }
  }
  assert.equal(host.callsOf('storage.set').length, setsAfterMoves)

  // Aborted signal returns cancelled without writing
  const ac = new AbortController()
  ac.abort()
  const aborted = await store.reorder(SESSION_A, 2, 5, ac.signal)
  assert.equal(aborted.ok, false)
  if (!aborted.ok) {
    assert.equal(aborted.reason, 'cancelled')
  }
  assert.equal(host.callsOf('storage.set').length, setsAfterMoves)

  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('reorder blocks on corrupt storage, respects write errors, and serializes with concurrent mutations', async () => {
  // Corrupt storage untouched
  const corruptValue: JsonValue = { version: 1, revision: 'bad', pins: [] }
  const corruptHost = mockHost({ storage: { [PIN_STORAGE_KEY]: corruptValue } })
  const corruptHarness = await mountStoreHarness(corruptHost)
  const corruptRes = await corruptHarness.store.reorder(SESSION_A, 0, 0)
  assert.equal(corruptRes.ok, false)
  if (!corruptRes.ok) {
    assert.equal(corruptRes.reason, 'corrupt_storage')
  }
  assert.equal(corruptHost.callsOf('storage.set').length, 0)
  assert.deepEqual(corruptHost.data().storage[PIN_STORAGE_KEY], corruptValue)
  await corruptHarness.worker.deactivate()

  // Serialized reorder + concurrent add: add advances revision, reorder at stale rev is a safe no-op
  const host = mockHost()
  const { worker, store } = await mountStoreHarness(host)
  await store.add(SESSION_A, SNAP_A)
  await store.add(TERMINAL_B, { workspaceName: 'beta' })

  const [addRes, reorderRes] = await Promise.all([
    store.add(SESSION_NULL_HOST, { workspaceName: 'notes' }),
    store.reorder(TERMINAL_B, 0, 2)
  ])
  assert.equal(addRes.ok, true)
  assert.equal(reorderRes.ok, true)
  if (reorderRes.ok) {
    assert.equal(reorderRes.reordered, false)
    assert.equal(reorderRes.revision, 3)
  }
  const after = await store.read()
  assert.equal(after.ok, true)
  if (after.ok) {
    assert.deepEqual(
      after.envelope.pins.map((p) => p.target),
      [SESSION_A, TERMINAL_B, SESSION_NULL_HOST]
    )
  }
  await worker.deactivate()
})
