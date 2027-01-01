// Global Pins worker entry point. Orca starts it on the panel's first plugin.request and
// transpiles this file when it loads: no build step. Durable pin state lives in orca.storage
// under the `pins` key (storage:own), serialized through a single store instance.
import type { OrcaWorkerApi } from 'orca/worker'
import {
  discoverFocusedCandidates,
  listCandidates,
  listWorkspaces,
  type DiscoveryOptions
} from './discovery'
import { handlePinsFocus } from './focus'
import { createLocalTabTitles, type LocalTabTitles } from './local-tab-titles'
import {
  handlePinsAdd,
  handlePinsList,
  handlePinsPrune,
  handlePinsRemove,
  handlePinsReorder
} from './pin-handlers'
import {
  createInvalidParamsError,
  pinTargetKey,
  validatePinsCandidatesInput,
  validateScopeInput
} from './pins'
import './protocol'
import {
  createCliRemoteBridge,
  createSharedRemoteBridge,
  DISABLED_REMOTE_BRIDGE,
  type RemoteBridge
} from './remote-bridge'
import { createPinsStore } from './store'

export type WorkerActivationOptions = {
  /** Paired remote Orca Server CLI bridge. Defaults to CLI bridge in production and disabled under `node:test`. */
  remoteBridge?: RemoteBridge
  /** Local tab-title lookup. Defaults to the CLI in production and none under `node:test`. */
  localTabTitles?: LocalTabTitles
}

function isIsolatedTestProcess(): boolean {
  if (typeof process === 'undefined') {
    return false
  }
  if (process.env?.ORCA_GLOBAL_PINS_DISABLE_REMOTE_BRIDGE === '1') {
    return true
  }
  if (process.env?.NODE_TEST_CONTEXT !== undefined) {
    return true
  }
  if (Array.isArray(process.execArgv) && process.execArgv.includes('--test')) {
    return true
  }
  return false
}

function resolveDefaultRemoteBridge(): RemoteBridge {
  return isIsolatedTestProcess() ? DISABLED_REMOTE_BRIDGE : createCliRemoteBridge()
}

/**
 * Builds a worker activator with explicit dependency injection so unit and integration tests
 * can provide a mock or disabled `RemoteBridge` without ever spawning the live `orca` CLI.
 */
export function createWorkerActivator(
  options?: WorkerActivationOptions
): (orca: OrcaWorkerApi) => void {
  return function activateWithOptions(orca: OrcaWorkerApi): void {
    const store = createPinsStore(orca.storage)
    const remoteBridge = createSharedRemoteBridge(
      options?.remoteBridge ?? resolveDefaultRemoteBridge()
    )
    const discoveryOptions: DiscoveryOptions = { remoteBridge }
    const localTabTitles =
      options?.localTabTitles ?? (isIsolatedTestProcess() ? undefined : createLocalTabTitles())
    /** For the replies that show terminal titles. */
    const titledOptions: DiscoveryOptions = { ...discoveryOptions, localTabTitles }

    async function readPinnedTargetKeys(): Promise<Set<string> | undefined> {
      const stored = await store.read()
      return stored.ok
        ? new Set(stored.envelope.pins.map((pin) => pinTargetKey(pin.target)))
        : undefined
    }

    orca.panels.handle('pins.list', async (input, context) => {
      const validated = validateScopeInput(input)
      if (!validated.ok) {
        throw createInvalidParamsError(validated.message)
      }
      return handlePinsList(orca, store, context.signal, {
        ...titledOptions,
        localOnly: validated.value.local
      })
    })

    orca.panels.handle('pins.workspaces', async (input, context) => {
      const validated = validateScopeInput(input)
      if (!validated.ok) {
        throw createInvalidParamsError(validated.message)
      }
      if (validated.value.local) {
        return { ...(await listWorkspaces(orca, context.signal)), remotePending: true as const }
      }
      return listWorkspaces(orca, context.signal, discoveryOptions)
    })

    orca.panels.handle('pins.candidates', async (input, context) => {
      const validated = validatePinsCandidatesInput(input)
      if (!validated.ok) {
        throw createInvalidParamsError(validated.message)
      }
      return listCandidates(
        orca,
        validated.value,
        await readPinnedTargetKeys(),
        context.signal,
        titledOptions
      )
    })

    orca.panels.handle('pins.focused', async (input, context) => {
      const validated = validateScopeInput(input)
      if (!validated.ok) {
        throw createInvalidParamsError(validated.message)
      }
      const pinnedKeys = await readPinnedTargetKeys()
      if (validated.value.local) {
        return {
          ...(await discoverFocusedCandidates(
            orca,
            pinnedKeys,
            context.signal,
            { localTabTitles }
          )),
          remotePending: true as const
        }
      }
      return discoverFocusedCandidates(orca, pinnedKeys, context.signal, titledOptions)
    })

    orca.panels.handle('pins.add', async (input, context) => {
      return handlePinsAdd(orca, store, input, context.signal, discoveryOptions)
    })

    orca.panels.handle('pins.remove', async (input) => handlePinsRemove(orca, store, input))

    orca.panels.handle('pins.prune', async (input, context) =>
      handlePinsPrune(orca, store, input, context.signal)
    )

    orca.panels.handle('pins.reorder', async (input, context) =>
      handlePinsReorder(orca, store, input, context.signal)
    )

    orca.panels.handle('pins.focus', (input, context) =>
      handlePinsFocus(orca, store, input, context.signal, discoveryOptions)
    )
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  createWorkerActivator()(orca)
}
