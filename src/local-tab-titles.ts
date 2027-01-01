// Tab-bar titles of local terminals, read from the local `orca` CLI: the Host API only reports pane
// titles, which can fall back to the directory name. Display only: every failure yields no titles.
import { defaultCliRunner, type CliRunner } from './remote-bridge'

/** Only coalesces one refresh: an older title would be shown, and locked, over a newer one. */
export const TAB_TITLES_TTL_MS = 500
/** Longer after a failed lookup, so a hung CLI is not waited for on every request. */
export const TAB_TITLES_FAILURE_TTL_MS = 5_000
export const TAB_TITLES_TIMEOUT_MS = 3_000

export type LocalTabTitles = {
  /** Tab titles by terminal handle; empty when the lookup fails or `signal` aborts. */
  read(signal?: AbortSignal): Promise<ReadonlyMap<string, string>>
}

const NO_TITLES: ReadonlyMap<string, string> = new Map()

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Tab groups sit at any depth of the split layout. */
function collectTabs(node: unknown): unknown[] {
  if (Array.isArray(node)) {
    return node.flatMap(collectTabs)
  }
  if (!isObject(node)) {
    return []
  }
  return Array.isArray(node.tabs) ? node.tabs : Object.values(node).flatMap(collectTabs)
}

function terminalHandles(pane: unknown): unknown[] {
  if (!isObject(pane)) {
    return []
  }
  return pane.type === 'terminal'
    ? [pane.handle]
    : [...terminalHandles(pane.first), ...terminalHandles(pane.second)]
}

/** Only single-pane tabs: in a split tab each pane keeps its own title. */
function parseTabTitles(raw: string): ReadonlyMap<string, string> {
  const envelope: unknown = JSON.parse(raw)
  const titles = new Map<string, string>()
  if (
    !isObject(envelope) ||
    envelope.ok !== true ||
    !isObject(envelope.result) ||
    !Array.isArray(envelope.result.visualLayouts)
  ) {
    return NO_TITLES
  }
  for (const layout of envelope.result.visualLayouts) {
    if (!isObject(layout)) {
      continue
    }
    const dirName =
      typeof layout.worktreePath === 'string'
        ? layout.worktreePath.split(/[\\/]/).filter(Boolean).pop()?.toLowerCase()
        : undefined
    for (const tab of collectTabs(layout.root)) {
      if (!isObject(tab) || typeof tab.title !== 'string') {
        continue
      }
      const handles = terminalHandles(tab.panes)
      const handle = handles[0]
      if (handles.length === 1 && typeof handle === 'string' && tab.title.trim().toLowerCase() !== dirName) {
        titles.set(handle, tab.title)
      }
    }
  }
  return titles
}

/**
 * One CLI call covers every local workspace; its result (empty on failure) is cached briefly, and
 * concurrent reads share the in-flight call.
 */
export function createLocalTabTitles(
  runner: CliRunner = defaultCliRunner,
  now: () => number = Date.now
): LocalTabTitles {
  let cached = NO_TITLES
  let expiresAt = 0
  let inFlight: Promise<ReadonlyMap<string, string>> | undefined

  async function lookup(): Promise<ReadonlyMap<string, string>> {
    try {
      const raw = await runner(
        ['terminal', 'list', '--environment', 'local', '--include-visual-layouts', '--json'],
        { timeoutMs: TAB_TITLES_TIMEOUT_MS }
      )
      return parseTabTitles(raw)
    } catch {
      return NO_TITLES
    }
  }

  return {
    read(signal) {
      if (signal?.aborted) {
        return Promise.resolve(NO_TITLES)
      }
      if (inFlight === undefined && now() < expiresAt) {
        return Promise.resolve(cached)
      }
      // The shared call takes no signal: one caller's abort must not fail the others.
      inFlight ??= lookup().then((titles) => {
        cached = titles
        expiresAt = now() + (titles === NO_TITLES ? TAB_TITLES_FAILURE_TTL_MS : TAB_TITLES_TTL_MS)
        inFlight = undefined
        return titles
      })
      const shared = inFlight
      if (signal === undefined) {
        return shared
      }
      return new Promise((resolve) => {
        const onAbort = () => resolve(NO_TITLES)
        signal.addEventListener('abort', onAbort, { once: true })
        void shared.then((titles) => {
          signal.removeEventListener('abort', onAbort)
          resolve(titles)
        })
      })
    }
  }
}
