// Unit and integration tests for the Plan C `ui: "html"` Global Pins sidebar panel.
// Exercises real `mountGlobalPinsPanel` backed by the real `src/worker.ts` (`mountWorker`)
// using a strict zero-innerHTML DOM harness.
import type { FrameEvents, FrameTheme } from 'orca/frame'
import type { HostParams, HostResult, JsonValue } from 'orca/host'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import {
  FOCUS_REQUEST_TIMEOUT_MS,
  mountGlobalPinsPanel,
  PIN_PAGE_SIZE,
  type MountedGlobalPinsPanel,
  type PanelFrameApi
} from './panel'
import type { PairedEnvironment, RemoteBridge } from './remote-bridge'
import { createWorkerActivator } from './worker'

type FakeEvent = {
  key?: string
  altKey?: boolean
  clientX?: number
  clientY?: number
  relatedTarget?: FakeElement | null
  target?: FakeElement
  dataTransfer?: {
    effectAllowed?: string
    dropEffect?: string
    setData?: (type: string, data: string) => void
    setDragImage?: (image: FakeElement, x: number, y: number) => void
  }
  preventDefault?: () => void
  stopPropagation?: () => void
}

type EventListenerFn = (event: FakeEvent) => void

/** Element most recently given focus through `FakeElement.focus()`. */
let focusedElement: FakeElement | null = null

class FakeClassList {
  private readonly set = new Set<string>()
  add(...tokens: string[]): void {
    for (const token of tokens) {
      if (token) this.set.add(token)
    }
  }
  remove(...tokens: string[]): void {
    for (const token of tokens) {
      this.set.delete(token)
    }
  }
  contains(token: string): boolean {
    return this.set.has(token)
  }
}

class FakeElement {
  readonly tagName: string
  readonly namespaceURI: string | null
  id = ''
  type = ''
  value = ''
  disabled = false
  draggable = false
  selected = false
  autofocus = false
  /** `<dialog>` state: open after `showModal()`, with the value `close()` received. */
  open = false
  returnValue = ''
  className = ''
  scrollTop = 0
  scrollLeft = 0
  replaceChildrenCount = 0
  resetScrollOnReplace: FakeElement[] = []
  readonly classList = new FakeClassList()
  readonly style: Record<string, string> = {}
  readonly attributes = new Map<string, string>()
  readonly children: FakeElement[] = []
  parentElement: FakeElement | null = null
  private _textContent = ''
  private readonly listeners = new Map<string, Set<EventListenerFn>>()
  rect = { top: 48, bottom: 96, left: 10, right: 270 }

  constructor(tagName: string, namespaceURI: string | null = null) {
    this.tagName = namespaceURI ? tagName : tagName.toUpperCase()
    this.namespaceURI = namespaceURI
  }

  get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent
    }
    return this._textContent + this.children.map((child) => child.textContent).join('')
  }

  set textContent(value: string) {
    this._textContent = String(value)
    this.children.length = 0
  }

  /** Strict XSS guard: panel must NEVER assign innerHTML on any element. */
  get innerHTML(): string {
    return ''
  }

  set innerHTML(_value: string) {
    throw new Error(`XSS violation: innerHTML assignment is forbidden on <${this.tagName}>`)
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value))
    if (name === 'id') this.id = String(value)
    if (name === 'class') this.className = String(value)
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  appendChild(child: FakeElement): FakeElement {
    child.parentElement = this
    this.children.push(child)
    return child
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      this.appendChild(node)
    }
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.replaceChildrenCount += 1
    for (const prev of this.children) {
      prev.parentElement = null
    }
    this.children.length = 0
    this._textContent = ''
    this.append(...nodes)
    for (const target of this.resetScrollOnReplace) {
      target.scrollTop = 0
      target.scrollLeft = 0
    }
  }

  remove(): void {
    const siblings = this.parentElement?.children ?? []
    const index = siblings.indexOf(this)
    if (index >= 0) siblings.splice(index, 1)
    this.parentElement = null
  }

  contains(target: FakeElement | null): boolean {
    if (!target) return false
    if (target === this) return true
    return this.children.some((child) => child.contains(target))
  }

  focus(_options?: { preventScroll?: boolean }): void {
    if (this.disabled) return
    focusedElement = this
    for (let node: FakeElement | null = this; node !== null; node = node.parentElement) {
      node.dispatch('focusin', { target: this })
    }
  }

  /** Like a native modal `<dialog>`: opens and focuses its `autofocus` descendant. */
  showModal(): void {
    this.open = true
    this.findAll((el) => el.autofocus)[0]?.focus()
  }

  /** Like a native `<dialog>`: records `returnValue` when given and fires `close` in a later task. */
  close(returnValue?: string): void {
    if (!this.open) return
    this.open = false
    if (returnValue !== undefined) this.returnValue = returnValue
    setImmediate(() => this.dispatch('close'))
  }

  /** Escape on an open modal `<dialog>`: `cancel`, then close without a return value. */
  pressEscape(): void {
    if (!this.open) return
    this.dispatch('cancel')
    this.close()
  }

  addEventListener(type: string, fn: EventListenerFn): void {
    let bucket = this.listeners.get(type)
    if (!bucket) {
      bucket = new Set()
      this.listeners.set(type, bucket)
    }
    bucket.add(fn)
  }

  removeEventListener(type: string, fn: EventListenerFn): void {
    this.listeners.get(type)?.delete(fn)
  }

  dispatch(type: string, payload: FakeEvent = {}): void {
    const bucket = this.listeners.get(type)
    if (!bucket) return
    const event: FakeEvent = {
      preventDefault() {},
      stopPropagation() {},
      ...payload,
      target: payload.target ?? this
    }
    for (const fn of Array.from(bucket)) {
      fn(event)
    }
  }

  click(): void {
    if (this.disabled) return
    this.dispatch('click')
  }

  getBoundingClientRect(): { top: number; bottom: number; left: number; right: number } {
    return this.rect
  }

  findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const matches: FakeElement[] = []
    const visit = (node: FakeElement): void => {
      if (predicate(node)) {
        matches.push(node)
      }
      for (const child of node.children) {
        visit(child)
      }
    }
    visit(this)
    return matches
  }

  findByTestId(testId: string): FakeElement | null {
    return this.findAll((el) => el.getAttribute('data-testid') === testId)[0] ?? null
  }
}

class FakeDocument {
  readonly documentElement = new FakeElement('html')
  readonly head = new FakeElement('head')
  readonly body = new FakeElement('body')
  get scrollingElement(): FakeElement {
    return this.documentElement
  }
  get activeElement(): FakeElement | null {
    return focusedElement && this.body.contains(focusedElement) ? focusedElement : null
  }
  focused = true
  readonly defaultView = {
    listeners: new Map<string, Set<EventListenerFn>>(),
    addEventListener(type: string, fn: EventListenerFn): void {
      let bucket = this.listeners.get(type)
      if (!bucket) {
        bucket = new Set()
        this.listeners.set(type, bucket)
      }
      bucket.add(fn)
    },
    removeEventListener(type: string, fn: EventListenerFn): void {
      this.listeners.get(type)?.delete(fn)
    },
    dispatch(type: string, payload: FakeEvent = {}): void {
      const bucket = this.listeners.get(type)
      if (!bucket) return
      for (const fn of Array.from(bucket)) {
        fn(payload)
      }
    }
  }
  private readonly listeners = new Map<string, Set<EventListenerFn>>()

  hasFocus(): boolean {
    return this.focused
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag)
  }

  createElementNS(namespaceURI: string, qualifiedName: string): FakeElement {
    return new FakeElement(qualifiedName, namespaceURI)
  }

  querySelector(selector: string): FakeElement | null {
    if (selector === 'style[data-global-pins-style="true"]') {
      return (
        this.head.findAll(
          (el) =>
            el.tagName === 'STYLE' && el.getAttribute('data-global-pins-style') === 'true'
        )[0] ?? null
      )
    }
    return null
  }

  addEventListener(type: string, fn: EventListenerFn): void {
    let bucket = this.listeners.get(type)
    if (!bucket) {
      bucket = new Set()
      this.listeners.set(type, bucket)
    }
    bucket.add(fn)
  }

  removeEventListener(type: string, fn: EventListenerFn): void {
    this.listeners.get(type)?.delete(fn)
  }
}

const hasClass = (el: FakeElement, name: string): boolean => el.className.split(' ').includes(name)
const isJumpButton = (el: FakeElement): boolean =>
  el.tagName === 'BUTTON' && hasClass(el, 'gp-pin-entry')
const isUnpinButton = (el: FakeElement): boolean =>
  el.tagName === 'BUTTON' && hasClass(el, 'gp-pin-unpin')

/** Names a `.gp-pin-top` child by role, for asserting the row's left-to-right order. */
function topRowPart(el: FakeElement): string {
  if (isJumpButton(el)) return 'entry'
  if (isUnpinButton(el)) return 'unpin'
  if (hasClass(el, 'gp-pin-status-slot')) return 'status'
  if (hasClass(el, 'gp-target-icon')) return 'target'
  if (hasClass(el, 'gp-pin-label-wrap')) return 'label'
  return `unknown:${el.className}`
}

async function flushMicrotasks(turns = 16): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

function createPanelHarness(options?: {
  locale?: string
  initialPins?: JsonValue
  workspaceNameOverride?: string
  sessionTitleOverride?: string
  /** Delivers worker posts to panel `plugin.on` handlers before the request that posted them answers. */
  deliverPosts?: boolean
}) {
  const remoteEnv: PairedEnvironment = {
    envId: 'env-remote-box',
    runtimeHostId: 'runtime:env-remote-box',
    name: 'remote-box',
    envSelector: 'remote-box'
  }
  const lookup = {
    terminalListTruncated: false,
    remoteOnline: true,
    /** Workspace id answered by `workspace.readContext`. */
    focusedWorkspaceId: 'ws-alpha',
    /** Lists a second local workspace, `ws-delta`. */
    deltaWorkspace: false,
    /** When set, `pins.list` answers with this read-only storage error. */
    storageError: null as 'corrupt_storage' | 'unsupported_version' | null,
    /** When true, the next full `pins.list` request rejects with a host error after bridgeGate. */
    failNextPinsList: false
  }
  const bridgeCalls: string[] = []
  const panelRequests: { name: string; input?: unknown; options?: unknown }[] = []
  let panelInFlight = 0
  // While set, every paired-bridge call waits for it (models a slow `orca` CLI deterministically).
  let bridgeGate: Promise<void> | null = null
  // Each entry delays the next answer to that request, computed before the wait.
  const nextReplyGates = new Map<string, Promise<void>>()
  // While set, `pins.remove` answers wait for it (models a delayed remove reply arriving after newer revisions).
  let removeGate: Promise<void> | null = null
  // While set for a request name, every answer to it waits.
  const heldReplies = new Map<string, Promise<void>>()
  const baseBridge: RemoteBridge = {
    async listPairedEnvironments() {
      return [remoteEnv]
    },
    async listRemoteWorkspaces(env) {
      if (!lookup.remoteOnline) {
        return { workspaces: [], truncated: false, reason: 'host_unavailable' }
      }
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
    async listRemoteTerminals() {
      return {
        terminals: [{ handle: 'remote-t1', title: 'Remote Claude', agentIdentity: 'claude' }],
        truncated: false
      }
    },
    async focusRemoteTerminal() {
      return { focused: true }
    }
  }
  const remoteBridge = Object.fromEntries(
    Object.entries(baseBridge).map(([name, method]) => [
      name,
      async (...args: unknown[]) => {
        bridgeCalls.push(name)
        await bridgeGate
        return (method as (...a: unknown[]) => Promise<unknown>)(...args)
      }
    ])
  ) as RemoteBridge

  const liveTerminals = [
    { id: 'term-a1', title: 'claude' },
    { id: 'term-a2', title: 'dev server' }
  ]
  const liveAgents: HostResult<'agents.list'>['agents'] = [
    {
      terminalId: 'term-a1',
      title: options?.sessionTitleOverride ?? 'Auth refactor',
      agent: 'claude',
      state: 'working',
      stateStartedAt: 1_700_000_000_000,
      sessionId: 'sess-alpha-001'
    }
  ]
  const focusContext = (workspaceId: string): HostResult<'workspace.readContext'> =>
    workspaceId === 'repo-srv::/home/dev/Server'
      ? {
          workspaceId,
          branch: 'main',
          displayName: 'Server',
          terminals: [{ id: 'remote-t1', title: 'Remote Claude' }]
        }
      : {
          workspaceId,
          branch: 'main',
          displayName:
            workspaceId === 'ws-delta' ? 'delta-feature' : (options?.workspaceNameOverride ?? 'alpha-main'),
          terminals: liveTerminals.map((terminal) => ({ ...terminal }))
        }
  const host = mockHost({
    storage: options?.initialPins ? { pins: options.initialPins } : {},
    results: {
      'workspace.readContext': (): HostResult<'workspace.readContext'> =>
        focusContext(lookup.focusedWorkspaceId),
      'workspace.list': (): HostResult<'workspace.list'> => ({
        workspaces: [
          {
            id: 'ws-alpha',
            kind: 'worktree',
            name: options?.workspaceNameOverride ?? 'alpha-main',
            project: 'CoreApp',
            projectId: 'proj-core',
            path: '/synthetic/core/alpha-main',
            branch: 'main',
            hostId: 'local'
          },
          ...(lookup.deltaWorkspace
            ? [
                {
                  id: 'ws-delta',
                  kind: 'worktree' as const,
                  name: 'delta-feature',
                  project: 'CoreApp',
                  projectId: 'proj-core',
                  path: '/synthetic/core/delta-feature',
                  branch: 'feature',
                  hostId: 'local'
                }
              ]
            : [])
        ],
        truncated: false
      }),
      'terminal.list': (): HostResult<'terminal.list'> => ({
        terminals: liveTerminals.map((terminal) => ({ ...terminal })),
        truncated: lookup.terminalListTruncated
      }),
      'agents.list': (): HostResult<'agents.list'> => ({
        agents: liveAgents.map((agent, idx) => ({
          ...agent,
          ...(idx === 0 && options?.sessionTitleOverride !== undefined
            ? { title: options.sessionTitleOverride }
            : {})
        }))
      }),
      'terminal.focus': (): HostResult<'terminal.focus'> => ({ focused: true })
    }
  })

  const frameListeners = new Map<string, Set<(payload: unknown) => void>>()
  const postListeners = new Map<string, Set<(payload: unknown) => void>>()
  const fakeDoc = new FakeDocument()

  return {
    host,
    liveTerminals,
    liveAgents,
    lookup,
    remoteBridge,
    bridgeCalls,
    panelRequests,
    focusContext,
    /** Holds every paired-bridge call until the returned release function runs. */
    holdBridge(): () => void {
      let release!: () => void
      bridgeGate = new Promise<void>((resolve) => {
        release = resolve
      })
      return () => {
        bridgeGate = null
        release()
      }
    },
    /** Holds the `pins.remove` reply (after the worker commits) until the returned release function runs. */
    holdRemoveReply(): () => void {
      let release!: () => void
      removeGate = new Promise<void>((resolve) => {
        release = resolve
      })
      return () => {
        removeGate = null
        release()
      }
    },
    /** Holds every reply to `name` until the returned release function runs. */
    holdReplies(name: string): () => void {
      let release!: () => void
      heldReplies.set(
        name,
        new Promise<void>((resolve) => {
          release = resolve
        })
      )
      return () => {
        heldReplies.delete(name)
        release()
      }
    },
    /** Holds only the next reply to `name` until the returned release function runs. */
    holdNextReply(name: string): () => void {
      let release!: () => void
      nextReplyGates.set(
        name,
        new Promise<void>((resolve) => {
          release = resolve
        })
      )
      return () => release()
    },
    panelIdle: () => panelInFlight === 0,
    fakeDoc,
    /** Delivers a worker post to the panel's `plugin.on` handlers. */
    emitPost(event: string, payload: unknown) {
      for (const fn of Array.from(postListeners.get(event) ?? [])) {
        fn(payload)
      }
    },
    emitFrameEvent<E extends keyof FrameEvents>(event: E, payload: FrameEvents[E]) {
      const set = frameListeners.get(event)
      if (!set) return
      for (const fn of Array.from(set)) {
        fn(payload)
      }
    },
    async mount(mountOptions?: { awaitReady?: boolean }) {
      const worker = await mountWorker(
        { default: createWorkerActivator({ remoteBridge }) },
        { host }
      )
      const frameApi: PanelFrameApi = {
        locale: options?.locale ?? 'en',
        on(event, handler) {
          let set = frameListeners.get(event)
          if (!set) {
            set = new Set()
            frameListeners.set(event, set)
          }
          set.add(handler as (payload: unknown) => void)
          return {
            dispose() {
              set?.delete(handler as (payload: unknown) => void)
            }
          }
        },
        plugin: {
          async request(name: string, input?: unknown, requestOptions?: unknown) {
            panelRequests.push({ name, input, options: requestOptions })
            panelInFlight += 1
            try {
              return await answer(name, input)
            } finally {
              panelInFlight -= 1
            }
          },
          on(event, handler) {
            let set = postListeners.get(event)
            if (!set) {
              set = new Set()
              postListeners.set(event, set)
            }
            set.add(handler as (payload: unknown) => void)
            return {
              dispose() {
                set?.delete(handler as (payload: unknown) => void)
              }
            }
          }
        }
      }
      async function answer(name: string, input?: unknown): Promise<never> {
            if (name === 'pins.list' && lookup.storageError !== null) {
              return { revision: 0, pins: [], storageError: lookup.storageError } as never
            }
            if (name === 'pins.list' && input === undefined && lookup.failNextPinsList) {
              lookup.failNextPinsList = false
              await bridgeGate
              throw Object.assign(new Error('host unavailable'), { code: 'host_unavailable' })
            }
            const rawReq = worker.request as (n: string, i?: unknown) => Promise<unknown>
            const postsBefore = worker.posts.length
            const gate = nextReplyGates.get(name)
            nextReplyGates.delete(name)
            const result = await rawReq(name, input)
            if (options?.deliverPosts) {
              for (const post of worker.posts.slice(postsBefore)) {
                for (const fn of Array.from(postListeners.get(post.event) ?? [])) {
                  fn(post.payload)
                }
              }
            }
            if (gate !== undefined) {
              await gate
            }
            if (name === 'pins.remove' && removeGate !== null) {
              await removeGate
            }
            await heldReplies.get(name)
            return result as never
      }

      const root = fakeDoc.createElement('div')
      fakeDoc.body.appendChild(root)
      const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, frameApi, {
        document: fakeDoc as unknown as Document
      })
      if (mountOptions?.awaitReady !== false) {
        await panel.ready
      }
      return { worker, panel, root }
    }
  }
}

test('HTML panel renders pinned list with remote host badge, Quick Pin, Browse picker, Jump, and Unpin', async () => {
  const initialPins: JsonValue = {
    version: 1,
    revision: 2,
    pins: [
      {
        target: {
          kind: 'session',
          hostId: 'runtime:env-remote-box',
          workspaceId: 'repo-srv::/home/dev/Server',
          agent: 'claude',
          sessionId: 'remote-t1'
        },
        snapshot: { workspaceName: 'Server', projectName: 'Server' }
      },
      {
        target: {
          kind: 'terminal',
          hostId: 'local',
          workspaceId: 'ws-alpha',
          terminalId: 'term-a2'
        },
        snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' }
      }
    ]
  }

  const harness = createPanelHarness({ initialPins })
  const { worker, panel, root } = await harness.mount()

  // Remote host badge `remote-box` appears on the paired remote server pin.
  const hostBadges = root.findAll((el) => el.getAttribute('data-testid') === 'remote-host-badge')
  assert.equal(hostBadges.length, 1)
  assert.equal(hostBadges[0].textContent, 'remote-box')

  // Current workspace and Add a pin start collapsed by default; expand them to interact.
  root.findByTestId('section-toggle-browse')!.click()
  root.findByTestId('section-toggle-quickPin')!.click()

  // Browse All Workspaces lists BOTH local CoreApp/alpha-main and paired remote Server · remote-box.
  const wsSelect = root.findByTestId('workspace-select')
  assert.ok(wsSelect)
  const optionLabels = wsSelect.children.map((opt) => opt.textContent)
  assert.ok(optionLabels.some((label) => label.includes('alpha-main')))
  assert.ok(optionLabels.some((label) => label.includes('Server') && label.includes('remote-box')))

  // Quick Pin section shows the unpinned local agent session (`Auth refactor`) with 1-click Pin.
  const quickSection = root.findByTestId('quick-pin-section')
  assert.ok(quickSection)
  assert.ok(quickSection.textContent.includes('Auth refactor'))

  // Pinning via Quick Pin adds it to the pinned list.
  const quickPinBtn = quickSection.findAll(
    (el) => el.tagName === 'BUTTON' && el.textContent === 'Pin'
  )[0]
  assert.ok(quickPinBtn)
  quickPinBtn.click()
  await flushMicrotasks(20)
  assert.equal(root.findAll((el) => (el.getAttribute('data-testid') ?? '').startsWith('pin-row-')).length, 3)

  // Jump on the local terminal pin calls terminal.focus.
  const terminalRow = root.findByTestId('pin-row-1')
  assert.ok(terminalRow)
  const jumpBtn = terminalRow.findAll(isJumpButton)[0]
  assert.ok(jumpBtn)
  jumpBtn.click()
  await flushMicrotasks(15)
  assert.equal(harness.host.callsOf('terminal.focus').length, 1)

  // Theme change updates html.dark / html.light cleanly.
  harness.emitFrameEvent('theme', { colorScheme: 'dark' } as FrameTheme)
  assert.equal(harness.fakeDoc.documentElement.classList.contains('dark'), true)
  harness.emitFrameEvent('theme', { colorScheme: 'light' } as FrameTheme)
  assert.equal(harness.fakeDoc.documentElement.classList.contains('light'), true)
  assert.equal(harness.fakeDoc.documentElement.classList.contains('dark'), false)

  panel.dispose()
  await worker.deactivate()
})

test('closing a pinned terminal in the focused workspace marks its pin unavailable and keeps it saved', async () => {
  const initialPins: JsonValue = {
    version: 1,
    revision: 2,
    pins: [
      {
        target: { kind: 'terminal', hostId: 'local', workspaceId: 'ws-alpha', terminalId: 'term-a2' },
        snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' }
      }
    ]
  }
  const harness = createPanelHarness({ initialPins })
  const { worker, panel, root } = await harness.mount()
  const pinRows = () =>
    root.findAll((el) => (el.getAttribute('data-testid') ?? '').startsWith('pin-row-')).length
  const context = () => ({
    context: {
      workspaceId: 'ws-alpha',
      branch: 'main',
      displayName: 'alpha-main',
      terminals: harness.liveTerminals.map((terminal) => ({ ...terminal }))
    }
  })

  harness.emitFrameEvent('workspace.changed', context())
  await flushMicrotasks(20)
  assert.equal(pinRows(), 1)

  harness.liveTerminals.splice(1, 1)
  assert.equal(pinRows(), 1)
  harness.emitFrameEvent('workspace.changed', context())
  await flushMicrotasks(30)
  assert.equal(pinRows(), 1)
  assert.equal(
    root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')!.getAttribute('aria-label'),
    'Unavailable'
  )
  assert.equal((harness.host.data().storage.pins as { revision: number }).revision, 2)
  assert.equal(root.findByTestId('prune-dialog'), null)

  panel.dispose()
  await worker.deactivate()
})

test('live session pin shows status, Jump and Unpin with no output preview or terminal output reads', async () => {
  const initialPins: JsonValue = {
    version: 1,
    revision: 2,
    pins: [
      {
        target: {
          kind: 'session',
          hostId: 'local',
          workspaceId: 'ws-alpha',
          agent: 'claude',
          sessionId: 'sess-alpha-001'
        },
        snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' }
      }
    ]
  }

  const harness = createPanelHarness({ initialPins })
  const { worker, panel, root } = await harness.mount()

  const sessionRow = root.findByTestId('pin-row-0')
  assert.ok(sessionRow)
  assert.equal(sessionRow.getAttribute('data-pin-kind'), 'session')
  assert.equal(sessionRow.textContent.includes('Available'), false)
  assert.equal(sessionRow.textContent.includes('Session'), false)
  assert.equal(sessionRow.findAll((el) => el.className === 'gp-badges').length, 0)
  assert.equal(sessionRow.findAll((el) => el.className === 'gp-pin-actions').length, 0)

  // The row entry jumps; Jump and Unpin are each named by matching aria-label and title.
  const body = sessionRow.findByTestId('pin-jump-0')!
  assert.equal(body, sessionRow.findAll(isJumpButton)[0])
  assert.equal(body.type, 'button')
  assert.ok(body.getAttribute('aria-label')!.startsWith('Jump'))
  assert.equal(body.getAttribute('title'), body.getAttribute('aria-label'))
  assert.equal(body.draggable, false)
  assert.ok(body.textContent.includes('alpha-main'))
  const icons: Array<[FakeElement, string, string[]]> = [
    [
      sessionRow.findAll(isUnpinButton)[0]!,
      'Unpin',
      [
        'M12 17v5',
        'M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89',
        'm2 2 20 20',
        'M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11'
      ]
    ]
  ]
  for (const [button, verb, paths] of icons) {
    assert.equal(button.textContent, '')
    assert.ok(button.getAttribute('aria-label')!.startsWith(verb))
    assert.equal(button.getAttribute('title'), button.getAttribute('aria-label'))
    assert.equal(button.draggable, false)
    const svg = button.children[0]!
    assert.equal(svg.tagName, 'svg')
    assert.equal(svg.getAttribute('width'), '13')
    assert.equal(svg.getAttribute('viewBox'), '0 0 24 24')
    assert.deepEqual(
      svg.children.map((el) => el.getAttribute('d')),
      paths
    )
  }

  const statusPill = sessionRow.findByTestId('pin-status-pill')
  assert.ok(statusPill)
  assert.equal(statusPill.getAttribute('data-status'), 'working')
  assert.equal(statusPill.textContent, '')
  assert.equal(statusPill.getAttribute('aria-label'), 'Working')
  assert.equal(statusPill.getAttribute('title'), 'Working')
  // Single pin has reordering disabled.
  assert.equal(sessionRow.findAll((el) => hasClass(el, 'gp-drag-handle')).length, 0)
  assert.equal(body.disabled, false)
  assert.equal(body.getAttribute('aria-disabled'), null)
  assert.equal(body.getAttribute('aria-keyshortcuts'), null)
  assert.equal(sessionRow.draggable, false)

  sessionRow.dispatch('mouseenter')
  await flushMicrotasks()
  assert.equal(root.textContent.includes('Last output'), false)
  assert.equal(
    harness.panelRequests.some((req) => req.name === 'pins.preview'),
    false
  )
  assert.equal(harness.host.callsOf('terminal.read').length, 0)

  panel.dispose()
  await worker.deactivate()
})

test('pinned row updates its status icon in place before the target icon and shows a spinner in the target icon or Unpin while busy', async () => {
  const fakeDoc = new FakeDocument()
  const root = fakeDoc.createElement('div')
  fakeDoc.body.appendChild(root)
  let onStatus!: (payload: FrameEvents['agent.status.changed']) => void
  // Focus and remove stay in flight, so their busy state remains on screen.
  let releaseFocus!: () => void
  let focusRequests = 0
  const frameApi: PanelFrameApi = {
    locale: 'en',
    on(event, handler) {
      if (event === 'agent.status.changed') onStatus = handler as typeof onStatus
      return { dispose() {} }
    },
    plugin: {
      async request(name: string) {
        if (name === 'pins.list') {
          return {
            revision: 1,
            pins: [
              {
                target: {
                  kind: 'session',
                  hostId: 'local',
                  workspaceId: 'ws-alpha',
                  agent: 'claude',
                  sessionId: 'sess-alpha-001'
                },
                snapshot: { workspaceName: 'alpha-main' },
                label: 'Auth refactor',
                workspaceName: 'alpha-main',
                availability: 'available'
              }
            ]
          } as never
        }
        if (name === 'pins.focus') {
          focusRequests += 1
          await new Promise<void>((resolve) => {
            releaseFocus = resolve
          })
          return { focused: true } as never
        }
        if (name === 'pins.remove') return new Promise<never>(() => {})
        if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
        return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
      },
      on() {
        return { dispose() {} }
      }
    }
  }
  const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, frameApi, {
    document: fakeDoc as unknown as Document
  })
  await panel.ready

  const topRow = () =>
    root.findByTestId('pin-row-0')!.findAll((el) => el.className === 'gp-pin-top')[0]!
  const order = ['entry', 'unpin']
  const bodyOrder = ['status', 'target', 'label']
  const rowBefore = topRow()
  const slot = rowBefore.children[0]!.children[0]!
  assert.deepEqual(rowBefore.children.map(topRowPart), order)
  assert.deepEqual(rowBefore.children[0]!.children.map(topRowPart), bodyOrder)
  assert.equal(rowBefore.children[0]!.getAttribute('aria-describedby'), slot.id)
  assert.equal(slot.children.length, 0)

  const emitState = (state: 'working' | 'waiting') =>
    onStatus({
      workspaceId: 'ws-alpha',
      workspaceListId: 'ws-alpha',
      paneKey: 'pane-1',
      terminalId: 'term-a1',
      sessionId: 'sess-alpha-001',
      state,
      receivedAt: Date.now()
    })

  emitState('working')
  const pill = slot.findByTestId('pin-status-pill')!
  assert.equal(pill.getAttribute('aria-label'), 'Working')
  emitState('waiting')
  assert.equal(topRow(), rowBefore, 'patched without a re-render')
  assert.equal(slot.findByTestId('pin-status-pill'), pill)
  assert.equal(pill.getAttribute('data-status'), 'waiting')
  assert.equal(pill.getAttribute('aria-label'), 'Waiting')
  assert.equal(pill.getAttribute('title'), 'Waiting')
  assert.equal(pill.textContent, '')
  assert.deepEqual(rowBefore.children.map(topRowPart), order)
  assert.deepEqual(rowBefore.children[0]!.children.map(topRowPart), bodyOrder)

  const assertBusy = (button: FakeElement, message: RegExp) => {
    assert.equal(button.textContent, '')
    assert.equal(button.children.length, 1)
    assert.equal(button.children[0]!.className, 'gp-spinner gp-btn-spinner')
    assert.match(button.getAttribute('aria-label')!, message)
    assert.equal(button.getAttribute('title'), button.getAttribute('aria-label'))
  }

  const targetIconChild = () =>
    topRow().findByTestId('pin-target-icon')!.children.map((el) => el.className || el.tagName)
  topRow().findAll(isJumpButton)[0]!.click()
  assert.deepEqual(targetIconChild(), ['gp-spinner'])
  const focusingBody = topRow().findAll(isJumpButton)[0]!
  assert.equal(focusingBody.disabled, true)
  assert.ok(focusingBody.getAttribute('aria-label')!.startsWith('Jumping to '))
  releaseFocus()
  await flushMicrotasks()
  assert.deepEqual(targetIconChild(), ['svg'])

  topRow().findAll(isUnpinButton)[0]!.click()
  assert.equal(focusRequests, 1, 'Unpin does not jump')
  root.findByTestId('unpin-confirm-btn')!.click()
  await flushMicrotasks()
  assertBusy(topRow().findAll(isUnpinButton)[0]!, /^Removing /)

  panel.dispose()
})

test('agent.status.changed updates the status of a titleLocked row and keeps its tab title', async () => {
  let sessionLabel = 'Session tab'
  const fakeDoc = new FakeDocument()
  const root = fakeDoc.createElement('div')
  fakeDoc.body.appendChild(root)
  let onStatus!: (payload: FrameEvents['agent.status.changed']) => void
  const row = (target: object, label: string, titleLocked?: true) => ({
    target: { hostId: 'local', workspaceId: 'ws-alpha', ...target },
    snapshot: { workspaceName: 'alpha-main' },
    label,
    ...(titleLocked ? { titleLocked } : {}),
    workspaceName: 'alpha-main',
    availability: 'available',
    agent: 'claude',
    agentState: 'working'
  })
  const frameApi: PanelFrameApi = {
    locale: 'en',
    on(event, handler) {
      if (event === 'agent.status.changed') onStatus = handler as typeof onStatus
      return { dispose() {} }
    },
    plugin: {
      async request(name: string) {
        if (name === 'pins.list') {
          return {
            revision: 1,
            pins: [
              row({ kind: 'session', agent: 'claude', sessionId: 'sess-1' }, sessionLabel, true),
              row({ kind: 'terminal', terminalId: 'term-2' }, 'Terminal tab', true),
              row({ kind: 'terminal', terminalId: 'term-3' }, 'Unlocked title')
            ]
          } as never
        }
        if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
        return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
      },
      on() {
        return { dispose() {} }
      }
    }
  }
  const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, frameApi, {
    document: fakeDoc as unknown as Document
  })
  await panel.ready

  const emit = (terminalId: string, sessionId: string) =>
    onStatus({
      workspaceId: 'ws-alpha',
      workspaceListId: 'ws-alpha',
      paneKey: `pane-${terminalId}`,
      terminalId,
      sessionId,
      title: 'Pane renamed',
      state: 'waiting',
      receivedAt: Date.now()
    })
  emit('term-1', 'sess-1')
  emit('term-2', 'sess-2')
  emit('term-3', 'sess-3')

  const expected = ['Session tab', 'Terminal tab', 'Pane renamed']
  expected.forEach((label, index) => {
    const pinRow = root.findByTestId(`pin-row-${index}`)!
    assert.ok(pinRow.textContent.includes(label), pinRow.textContent)
    assert.equal(pinRow.findByTestId('pin-status-pill')!.getAttribute('data-status'), 'waiting')
  })

  // A legacy session pin rereads its tab title through the local list.
  sessionLabel = 'Renamed session tab'
  await waitFor(() => root.findByTestId('pin-row-0')!.textContent.includes('Renamed session tab'))

  panel.dispose()
})

test('HTML panel prevents XSS with textContent-only rendering and supports zh-CN localization', async () => {
  const xssPayload = '<img src=x onerror=alert(1)><script>alert(2)</script>'
  const initialPins: JsonValue = {
    version: 1,
    revision: 1,
    pins: [
      {
        target: {
          kind: 'session',
          hostId: 'local',
          workspaceId: 'ws-alpha',
          agent: 'claude',
          sessionId: 'sess-alpha-001'
        },
        snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' }
      }
    ]
  }

  const harness = createPanelHarness({
    locale: 'zh-CN',
    initialPins,
    workspaceNameOverride: xssPayload,
    sessionTitleOverride: xssPayload
  })
  const { worker, panel, root } = await harness.mount()

  // zh-CN localized title and headings rendered cleanly.
  assert.ok(root.textContent.includes('全局置顶'))
  assert.ok(root.textContent.includes('已固定（1）'))
  assert.ok(root.textContent.includes('当前工作区'))
  assert.ok(root.textContent.includes('添加固定项'))

  // Host-supplied names containing markup render as plain text (FakeElement throws on any innerHTML write).
  assert.ok(root.findByTestId('pin-row-0')!.textContent.includes(xssPayload))

  // The confirmation dialog is localized and renders the same names as plain text.
  await worker.request('pins.add', { target: { kind: 'terminal', hostId: 'local', workspaceId: 'ws-alpha', terminalId: 'term-a2' } })
  harness.liveTerminals.splice(1, 1)
  await panel.refresh()
  const dialog = root.findByTestId('prune-dialog')!
  assert.ok(dialog.textContent.includes('未找到已固定的目标（1）'))
  assert.ok(dialog.textContent.includes('保留固定项'))
  assert.ok(dialog.textContent.includes('删除固定项'))
  assert.ok(dialog.findAll((el) => el.tagName === 'LI')[0]!.textContent.includes(xssPayload))

  panel.dispose()
  await worker.deactivate()
})

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = performance.now() + timeoutMs
  while (!predicate()) {
    if (performance.now() > deadline) {
      throw new Error('waitFor timed out')
    }
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

const MIXED_PINS: JsonValue = {
  version: 1,
  revision: 2,
  pins: [
    {
      target: {
        kind: 'session',
        hostId: 'runtime:env-remote-box',
        workspaceId: 'repo-srv::/home/dev/Server',
        agent: 'claude',
        sessionId: 'remote-t1'
      },
      snapshot: { workspaceName: 'Server', projectName: 'Server' }
    },
    {
      target: { kind: 'terminal', hostId: 'local', workspaceId: 'ws-alpha', terminalId: 'term-a2' },
      snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' }
    }
  ]
}

const pinRows = (root: FakeElement) =>
  root.findAll((el) => (el.getAttribute('data-testid') ?? '').startsWith('pin-row-'))
const sectionText = (root: FakeElement, testId: string) => root.findByTestId(testId)?.textContent ?? ''
const quickPinButtons = (root: FakeElement) =>
  root.findByTestId('quick-pin-section')?.findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Pin') ??
  []

test('held paired servers do not block local content, Pin, or Jump; remote data still completes without pin loss', async () => {
  const harness = createPanelHarness({ initialPins: MIXED_PINS, deliverPosts: true })
  const workspaceOptions = (root: FakeElement) =>
    root.findByTestId('workspace-select')?.children.map((opt) => opt.textContent) ?? []
  const fullPinsRequests = () =>
    harness.panelRequests.filter((r) => r.name === 'pins.list' && r.input === undefined).length

  // Initial load with every paired-bridge call held: expand collapsed sections and check local content.
  let release = harness.holdBridge()
  const { worker, panel, root } = await harness.mount({ awaitReady: false })
  root.findByTestId('section-toggle-quickPin')!.click()
  root.findByTestId('section-toggle-browse')!.click()
  await waitFor(
    () =>
      pinRows(root).length === 2 &&
      sectionText(root, 'pinned-section').includes('dev server') &&
      sectionText(root, 'quick-pin-section').includes('Auth refactor') &&
      workspaceOptions(root).some((label) => label.includes('alpha-main'))
  )
  const pinned = sectionText(root, 'pinned-section')
  assert.ok(!pinned.includes('Remote Claude'), 'paired data is still held')
  assert.ok(pinned.includes('Refreshing availability'), 'the pending paired pin shows loading')
  assert.ok(!pinned.includes('could not be verified'), 'no Refresh/Unpin guidance while pending')
  assert.ok(!workspaceOptions(root).some((label) => label.includes('remote-box')))
  release()
  await panel.ready
  await waitFor(
    () =>
      sectionText(root, 'pinned-section').includes('Remote Claude') &&
      workspaceOptions(root).some((label) => label.includes('remote-box')) &&
      harness.panelIdle()
  )
  assert.ok(harness.bridgeCalls.filter((name) => name === 'listPairedEnvironments').length <= 1)

  // Pin with paired servers held: the saved row appears first, then one full refresh round.
  harness.bridgeCalls.length = 0
  const fullBeforePin = fullPinsRequests()
  release = harness.holdBridge()
  quickPinButtons(root)[0]!.click()
  await waitFor(
    () => pinRows(root).length === 3 && sectionText(root, 'pinned-section').includes('Auth refactor')
  )
  release()
  await waitFor(
    () =>
      harness.panelIdle() &&
      sectionText(root, 'pinned-section').includes('Remote Claude') &&
      !sectionText(root, 'pinned-section').includes('Refreshing')
  )
  assert.equal(fullPinsRequests() - fullBeforePin, 1, 'one full refresh round per Pin')

  // Jump on the local pin with paired servers held: Orca confirms focus without the bridge.
  harness.bridgeCalls.length = 0
  release = harness.holdBridge()
  const localRow = pinRows(root).find((row) => row.textContent.includes('dev server'))!
  localRow.findAll(isJumpButton)[0]!.click()
  await waitFor(() => harness.host.callsOf('terminal.focus').length === 1)
  assert.equal(harness.bridgeCalls.length, 0)
  release()
  await waitFor(() => harness.panelIdle())
  assert.equal(pinRows(root).length, 3)
  panel.dispose()
  await worker.deactivate()

  // Remote failure: the paired pin stays listed (never pruned) once the paired server is offline.
  const offline = createPanelHarness({ initialPins: MIXED_PINS })
  offline.lookup.remoteOnline = false
  const offlineMount = await offline.mount()
  await offlineMount.panel.refresh()
  assert.equal(pinRows(offlineMount.root).length, 2)
  assert.equal(offlineMount.root.findByTestId('prune-dialog'), null)
  assert.ok(sectionText(offlineMount.root, 'pinned-section').includes('Server'))
  offlineMount.panel.dispose()
  await offlineMount.worker.deactivate()
})

test('a confirmed workspace switch replaces current-workspace targets before paired servers answer', async () => {
  const harness = createPanelHarness({ deliverPosts: true })
  harness.lookup.deltaWorkspace = true
  const { worker, panel, root } = await harness.mount()
  root.findByTestId('section-toggle-quickPin')!.click()
  const quickPin = () => sectionText(root, 'quick-pin-section')
  const switchTo = (workspaceId: string) => {
    harness.lookup.focusedWorkspaceId = workspaceId
    harness.emitFrameEvent('workspace.changed', { context: harness.focusContext(workspaceId) })
  }
  harness.emitFrameEvent('workspace.changed', { context: harness.focusContext('ws-alpha') })
  await waitFor(() => harness.panelIdle())
  assert.ok(quickPin().includes('alpha-main'))
  assert.ok(quickPinButtons(root).length > 0)

  // Local switch: old candidates disappear at once; the local reply shows delta while paired calls are held.
  let release = harness.holdBridge()
  switchTo('ws-delta')
  assert.equal(quickPinButtons(root).length, 0, 'old workspace targets are not pinnable after the switch')
  await waitFor(() => quickPin().includes('delta-feature') && quickPinButtons(root).length > 0)
  assert.ok(!quickPin().includes('alpha-main'))
  release()
  await waitFor(() => harness.panelIdle())
  assert.ok(quickPin().includes('delta-feature'))

  // Rapid switches: a reply for an earlier switch never overrides the latest one.
  release = harness.holdBridge()
  switchTo('ws-alpha')
  switchTo('ws-delta')
  switchTo('ws-alpha')
  await waitFor(() => quickPin().includes('alpha-main') && quickPinButtons(root).length > 0)
  await flushMicrotasks()
  assert.ok(!quickPin().includes('delta-feature'))
  release()
  await waitFor(() => harness.panelIdle())
  assert.ok(quickPin().includes('alpha-main'))

  // Switch to a paired workspace: the card stays loading (never the old targets) until the full reply.
  release = harness.holdBridge()
  switchTo('repo-srv::/home/dev/Server')
  await flushMicrotasks()
  assert.equal(quickPinButtons(root).length, 0)
  assert.ok(quickPin().includes('Loading current workspace targets'))
  release()
  await waitFor(() => harness.panelIdle() && quickPin().includes('Remote Claude'))

  // The same paired workspace refreshing: an empty local reply never clears the shown paired targets.
  release = harness.holdBridge()
  switchTo('repo-srv::/home/dev/Server')
  await flushMicrotasks()
  assert.ok(quickPin().includes('Remote Claude'))
  release()
  await waitFor(() => harness.panelIdle())
  assert.ok(quickPin().includes('Remote Claude'))
  panel.dispose()
  await worker.deactivate()
})

const GONE_TERMINAL = { kind: 'terminal', hostId: 'local', workspaceId: 'ws-alpha', terminalId: 'term-a2' }

test('only a manual Refresh asks to delete confirmed-gone pins; Keep and Escape keep them, Delete removes only them', async () => {
  const harness = createPanelHarness({ initialPins: MIXED_PINS })
  harness.liveTerminals.splice(1, 1)
  const { worker, panel, root } = await harness.mount()
  const dialog = () => root.findByTestId('prune-dialog')
  const storedRevision = () => (harness.host.data().storage.pins as { revision: number }).revision
  const pruneRequests = () => harness.panelRequests.filter((r) => r.name === 'pins.prune')

  // Initial load, pins.changed, and a focused-workspace terminal change never prompt or delete.
  assert.equal(dialog(), null)
  harness.emitFrameEvent('workspace.changed', { context: harness.focusContext('ws-alpha') })
  await waitFor(() => harness.panelIdle())
  await worker.request('pins.add', {
    target: { kind: 'session', hostId: 'local', workspaceId: 'ws-alpha', agent: 'claude', sessionId: 'sess-alpha-001' }
  })
  await worker.request('pins.remove', {
    target: { kind: 'session', hostId: 'local', workspaceId: 'ws-alpha', agent: 'claude', sessionId: 'sess-alpha-001' }
  })
  for (const post of worker.posts) {
    harness.emitPost(post.event, post.payload)
  }
  await waitFor(() => harness.panelIdle())
  assert.equal(dialog(), null)
  assert.equal(pinRows(root).length, 2)
  assert.equal(storedRevision(), 4)

  // A truncated lookup cannot confirm absence, so Refresh does not prompt.
  harness.lookup.terminalListTruncated = true
  await panel.refresh()
  assert.equal(dialog(), null)

  // A complete lookup lists only the gone local pin, never the offline paired one; Keep is focused.
  harness.lookup.terminalListTruncated = false
  harness.lookup.remoteOnline = false
  await panel.refresh()
  const opened = dialog()!
  assert.ok(opened.open)
  assert.equal(opened.tagName, 'DIALOG')
  const titleId = opened.getAttribute('aria-labelledby')!
  assert.ok(opened.findAll((el) => el.id === titleId)[0]!.textContent.includes('Pinned targets not found (1)'))
  assert.ok(opened.findAll((el) => el.id === opened.getAttribute('aria-describedby'))[0])
  const items = opened.findAll((el) => el.tagName === 'LI')
  assert.equal(items.length, 1)
  assert.ok(items[0]!.textContent.includes('Terminal'))
  assert.ok(items[0]!.textContent.includes('alpha-main'))
  assert.equal(focusedElement, root.findByTestId('prune-keep-btn'))

  root.findByTestId('prune-keep-btn')!.click()
  await flushMicrotasks()
  assert.equal(dialog(), null)
  assert.equal(focusedElement, root.findByTestId('refresh-btn'))
  assert.equal(pinRows(root).length, 2)

  // Each manual Refresh asks again; Escape keeps the pins.
  await panel.refresh()
  dialog()!.pressEscape()
  await flushMicrotasks()
  assert.equal(dialog(), null)
  assert.equal(pruneRequests().length, 0)
  assert.equal(storedRevision(), 4)

  // Delete removes exactly the listed target at the refreshed revision; the follow-up does not prompt.
  await panel.refresh()
  root.findByTestId('prune-delete-btn')!.click()
  await waitFor(() => harness.panelIdle() && pinRows(root).length === 1)
  assert.deepEqual(pruneRequests().map((r) => r.input), [{ targets: [GONE_TERMINAL], revision: 4 }])
  assert.equal(storedRevision(), 5)
  assert.ok(sectionText(root, 'pinned-section').includes('Server'))
  assert.ok(root.textContent.includes('Deleted pins that were not found (1).'))
  assert.equal(dialog(), null)

  panel.dispose()
  await worker.deactivate()
})

test('Refresh reconnects a recovered pin, and a confirmation older than a saved change deletes nothing', async () => {
  const harness = createPanelHarness({ initialPins: MIXED_PINS })
  const removed = harness.liveTerminals.splice(1, 1)
  const { worker, panel, root } = await harness.mount()
  const dialog = () => root.findByTestId('prune-dialog')
  const localRow = () => pinRows(root).find((row) => row.textContent.includes('alpha-main'))!

  await panel.refresh()
  dialog()!.findByTestId('prune-keep-btn')!.click()
  await flushMicrotasks()

  // The terminal comes back: the same Refresh button shows it available again with Jump and no redundant Available badge.
  harness.liveTerminals.push(...removed)
  await panel.refresh()
  assert.equal(dialog(), null)
  assert.equal(localRow().textContent.includes('Available'), false)
  assert.equal(localRow().textContent.includes('Unavailable'), false)
  assert.equal(localRow().findByTestId('pin-status-pill'), null)
  assert.ok(localRow().findAll((el) => isJumpButton(el) && !el.disabled)[0])

  // Saved pins change while the dialog is open: Delete leaves every pin and offers Refresh.
  harness.liveTerminals.splice(1, 1)
  await panel.refresh()
  await worker.request('pins.add', {
    target: { kind: 'session', hostId: 'local', workspaceId: 'ws-alpha', agent: 'claude', sessionId: 'sess-alpha-001' }
  })
  dialog()!.findByTestId('prune-delete-btn')!.click()
  await waitFor(() => harness.panelIdle() && root.textContent.includes('nothing was deleted'))
  const stored = harness.host.data().storage.pins as { revision: number; pins: unknown[] }
  assert.equal(stored.revision, 3)
  assert.equal(stored.pins.length, 3)

  panel.dispose()
  await worker.deactivate()
})

test('collapsible section headers default to only Pinned open, support keyboard toggling, and preserve state across re-renders', async () => {
  const harness = createPanelHarness({ initialPins: MIXED_PINS })
  const { worker, panel, root } = await harness.mount()

  const pinnedToggle = () => root.findByTestId('section-toggle-pinned')!
  const quickToggle = () => root.findByTestId('section-toggle-quickPin')!
  const browseToggle = () => root.findByTestId('section-toggle-browse')!

  // Default state on mount: only Pinned is expanded; Current workspace and Add a pin are collapsed.
  assert.equal(pinnedToggle().type, 'button')
  assert.equal(pinnedToggle().getAttribute('aria-expanded'), 'true')
  assert.equal(quickToggle().getAttribute('aria-expanded'), 'false')
  assert.equal(browseToggle().getAttribute('aria-expanded'), 'false')
  assert.equal(pinRows(root).length, 2)
  assert.equal(root.findByTestId('workspace-select'), null)
  assert.equal(quickPinButtons(root).length, 0)

  // Collapse Pinned via keyboard Space: title and count remain visible while rows hide.
  pinnedToggle().dispatch('keydown', { key: ' ' })
  assert.equal(pinnedToggle().getAttribute('aria-expanded'), 'false')
  assert.ok(pinnedToggle().textContent.includes('Pinned (2)'))
  assert.ok(pinnedToggle().textContent.includes('▸'))
  assert.equal(pinRows(root).length, 0)

  // Expand Current workspace via Enter and Add a pin via click.
  quickToggle().dispatch('keydown', { key: 'Enter' })
  browseToggle().click()
  assert.equal(quickToggle().getAttribute('aria-expanded'), 'true')
  assert.equal(browseToggle().getAttribute('aria-expanded'), 'true')
  assert.ok(root.findByTestId('workspace-select'))
  assert.ok(quickPinButtons(root).length > 0)

  // Choices survive Refresh, workspace.changed, and pin add.
  await panel.refresh()
  assert.equal(pinnedToggle().getAttribute('aria-expanded'), 'false')
  assert.equal(quickToggle().getAttribute('aria-expanded'), 'true')
  assert.equal(browseToggle().getAttribute('aria-expanded'), 'true')

  harness.emitFrameEvent('workspace.changed', { context: harness.focusContext('ws-alpha') })
  await waitFor(() => harness.panelIdle())
  assert.equal(pinnedToggle().getAttribute('aria-expanded'), 'false')
  assert.equal(quickToggle().getAttribute('aria-expanded'), 'true')
  assert.equal(browseToggle().getAttribute('aria-expanded'), 'true')

  quickPinButtons(root)[0]!.click()
  await waitFor(() => harness.panelIdle() && pinnedToggle().textContent.includes('Pinned (3)'))
  assert.equal(pinnedToggle().getAttribute('aria-expanded'), 'false')
  assert.equal(quickToggle().getAttribute('aria-expanded'), 'true')

  // Re-expanding Pinned shows all 3 pins cleanly.
  pinnedToggle().click()
  assert.equal(pinnedToggle().getAttribute('aria-expanded'), 'true')
  assert.equal(pinRows(root).length, 3)

  panel.dispose()
  await worker.deactivate()
})

test('manual terminal rename in focused workspace live-syncs saved pins and selected Browse candidates with XSS safety', async () => {
  const initialPins: JsonValue = {
    version: 1,
    revision: 2,
    pins: [
      {
        target: {
          kind: 'session',
          hostId: 'local',
          workspaceId: 'ws-alpha',
          agent: 'claude',
          sessionId: 'sess-alpha-001'
        },
        snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' }
      },
      {
        target: {
          kind: 'terminal',
          hostId: 'local',
          workspaceId: 'ws-alpha',
          terminalId: 'term-a2'
        },
        snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' }
      }
    ]
  }

  const harnessOptions: { initialPins: JsonValue; sessionTitleOverride?: string } = { initialPins }
  const harness = createPanelHarness(harnessOptions)
  const { worker, panel, root } = await harness.mount()

  // Seed initial workspace.changed snapshot and select ws-alpha in Browse section.
  harness.emitFrameEvent('workspace.changed', { context: harness.focusContext('ws-alpha') })
  await waitFor(() => harness.panelIdle())
  assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Auth refactor'))
  assert.ok(root.findByTestId('pin-row-1')!.textContent.includes('dev server'))

  root.findByTestId('section-toggle-browse')!.click()
  const wsSelect = root.findByTestId('workspace-select')!
  wsSelect.value = JSON.stringify(['local', 'ws-alpha'])
  wsSelect.dispatch('change')
  await waitFor(() => harness.panelIdle())

  const candidatesBefore = harness.panelRequests.filter((r) => r.name === 'pins.candidates').length

  // Manually rename both the session's terminal (including HTML characters) and the ordinary terminal.
  const xssTitle = 'Hotfix <b>#42</b>'
  harnessOptions.sessionTitleOverride = xssTitle
  harness.liveTerminals[0]!.title = xssTitle
  harness.liveTerminals[1]!.title = 'API Watcher'
  harness.emitFrameEvent('workspace.changed', { context: harness.focusContext('ws-alpha') })

  await waitFor(
    () =>
      harness.panelIdle() &&
      root.findByTestId('pin-row-0')!.textContent.includes(xssTitle) &&
      root.findByTestId('pin-row-1')!.textContent.includes('API Watcher')
  )
  // Browse candidates for the selected focused workspace also refreshed.
  const candidatesAfter = harness.panelRequests.filter((r) => r.name === 'pins.candidates').length
  assert.ok(candidatesAfter > candidatesBefore)

  panel.dispose()
  await worker.deactivate()
})

test('pinned items support drag-and-drop and keyboard reordering with indicators, pagination mapping, disabled guards, and error recovery', async () => {
  const initialPins: JsonValue = {
    version: 1,
    revision: 3,
    pins: [
      {
        target: {
          kind: 'session',
          hostId: 'local',
          workspaceId: 'ws-alpha',
          agent: 'claude',
          sessionId: 'sess-alpha-001'
        },
        snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' }
      },
      {
        target: {
          kind: 'terminal',
          hostId: 'local',
          workspaceId: 'ws-alpha',
          terminalId: 'term-a2'
        },
        snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' }
      },
      {
        target: {
          kind: 'session',
          hostId: 'runtime:env-remote-box',
          workspaceId: 'repo-srv::/home/dev/Server',
          agent: 'claude',
          sessionId: 'remote-t1'
        },
        snapshot: { workspaceName: 'Server', projectName: 'Server' }
      }
    ]
  }

  const harness = createPanelHarness({ initialPins, deliverPosts: true })
  const { worker, panel, root } = await harness.mount()

  const focusRequests = () => harness.panelRequests.filter((r) => r.name === 'pins.focus').length

  // Only the entry is draggable; the card and Unpin have no dragstart path.
  const row0 = root.findByTestId('pin-row-0')!
  const entry0 = root.findByTestId('pin-jump-0')!
  assert.equal(root.findAll((el) => hasClass(el, 'gp-drag-handle')).length, 0)
  assert.equal(entry0.draggable, true)
  assert.equal(entry0.getAttribute('draggable'), 'true')
  assert.equal(entry0.getAttribute('aria-keyshortcuts'), 'Alt+ArrowUp Alt+ArrowDown')
  for (const el of [row0, row0.findAll(isUnpinButton)[0]!]) {
    assert.equal(el.draggable, false)
    el.dispatch('dragstart')
  }
  assert.equal(row0.classList.contains('gp-pin-card-dragging'), false)

  entry0.click()
  await waitFor(() => harness.panelIdle())
  assert.equal(focusRequests(), 1)
  root.findByTestId('pin-row-0')!.findAll(isUnpinButton)[0]!.click()
  root.findByTestId('unpin-cancel-btn')!.click()
  await flushMicrotasks()
  assert.equal(focusRequests(), 1, 'Unpin does not jump')

  // Drag row 0 and drop after row 2 (bottom half of rect: midY = 72, clientY = 90).
  const draggedRow = root.findByTestId('pin-row-0')!
  const draggedEntry = root.findByTestId('pin-jump-0')!
  const row2 = root.findByTestId('pin-row-2')!
  const dragImages: Array<[FakeElement, number, number]> = []
  draggedEntry.dispatch('pointerdown')
  draggedEntry.dispatch('dragstart', {
    clientX: 16,
    clientY: 60,
    dataTransfer: { setData() {}, setDragImage: (...args) => dragImages.push(args) }
  })
  assert.deepEqual(dragImages, [[draggedRow, 6, 12]])
  assert.equal(draggedRow.classList.contains('gp-pin-card-dragging'), true)
  row2.dispatch('dragover', { clientY: 90, dataTransfer: {} })
  assert.equal(row2.classList.contains('gp-pin-card-drop-after'), true)
  row2.dispatch('drop', { clientY: 90 })
  draggedEntry.dispatch('dragend')
  draggedEntry.dispatch('click')

  await waitFor(
    () =>
      harness.panelIdle() &&
      root.findByTestId('pin-row-0')!.textContent.includes('dev server') &&
      root.findByTestId('pin-row-2')!.textContent.includes('Auth refactor')
  )
  assert.equal((harness.host.data().storage.pins as { revision: number }).revision, 4)
  assert.ok(root.findByTestId('live-status')!.textContent.includes('position 3 of 3'))
  assert.equal(focusRequests(), 1, 'a drag does not jump')

  // The click that follows a canceled drag is ignored while the panel is idle.
  const canceled = root.findByTestId('pin-jump-0')!
  canceled.dispatch('dragstart')
  canceled.dispatch('dragend')
  canceled.click()
  await waitFor(() => harness.panelIdle())
  assert.equal(focusRequests(), 1, 'the click after a drag does not jump')

  // The next press or key re-arms an entry whose drag never reported a click.
  for (const [rearm, payload] of [['pointerdown', {}], ['keydown', { key: 'Enter' }]] as const) {
    const entry = root.findByTestId('pin-jump-0')!
    entry.dispatch('dragstart')
    entry.dispatch('dragend')
    entry.dispatch(rearm, payload)
    entry.click()
    await waitFor(() => harness.panelIdle())
  }
  assert.equal(focusRequests(), 3)

  // Keyboard Alt+ArrowUp on row 2 moves it to index 1 and restores focus to its entry.
  const entry2 = root.findByTestId('pin-jump-2')!
  entry2.dispatch('keydown', { key: 'ArrowUp', altKey: true })
  await waitFor(
    () =>
      harness.panelIdle() &&
      root.findByTestId('pin-row-1')!.textContent.includes('Auth refactor')
  )
  assert.equal(focusedElement, root.findByTestId('pin-jump-1'))
  assert.equal((harness.host.data().storage.pins as { revision: number }).revision, 5)

  // Stale revision on reorder surfaces a recoverable notice without corrupting pins.
  await worker.request('pins.reorder', {
    target: { kind: 'terminal', hostId: 'local', workspaceId: 'ws-alpha', terminalId: 'term-a2' },
    toIndex: 2,
    revision: 5
  })
  // Panel still holds revision 5 because worker post was not emitted to it directly.
  root.findByTestId('pin-jump-1')!.dispatch('keydown', { key: 'ArrowUp', altKey: true })
  await waitFor(
    () => harness.panelIdle() && root.textContent.includes('Saved pins changed before this reorder')
  )

  // Reordering is disabled while a pendingAction is in flight.
  const holdJump = harness.holdBridge()
  const remoteRow = pinRows(root).find((row) => row.textContent.includes('Remote Claude'))!
  remoteRow.findAll(isJumpButton)[0]!.click()
  const busyEntry = root.findByTestId('pin-jump-0')!
  assert.equal(busyEntry.disabled, true)
  assert.equal(busyEntry.draggable, false)
  assert.equal(busyEntry.getAttribute('aria-keyshortcuts'), null)
  const reorderCount = () => harness.panelRequests.filter((r) => r.name === 'pins.reorder').length
  const reordersBefore = reorderCount()
  busyEntry.dispatch('keydown', { key: 'ArrowDown', altKey: true })
  assert.equal(reorderCount(), reordersBefore)
  holdJump()
  await waitFor(() => harness.panelIdle())

  panel.dispose()
  await worker.deactivate()

  // Reordering is disabled when storage is read-only (corrupt_storage).
  const corruptHarness = createPanelHarness({
    initialPins: { version: 1, revision: 'corrupt', pins: [] } as unknown as JsonValue
  })
  const corrupt = await corruptHarness.mount()
  assert.equal(corrupt.root.findByTestId('pin-jump-0'), null)
  assert.ok(corrupt.root.textContent.includes('Edits are disabled'))
  corrupt.panel.dispose()
  await corrupt.worker.deactivate()

  // Paginated reordering (page 2 -> global indices 25, 26) maps startIdx + idx accurately.
  const manyPins: JsonValue = {
    version: 1,
    revision: 1,
    pins: Array.from({ length: 27 }, (_, i) => ({
      target: {
        kind: 'terminal',
        hostId: 'local',
        workspaceId: 'ws-alpha',
        terminalId: `term-page-${i}`
      },
      snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' }
    }))
  }
  const pagedHarness = createPanelHarness({ initialPins: manyPins, deliverPosts: true })
  const paged = await pagedHarness.mount()
  const nextPageBtn = paged.root.findAll(
    (el) => el.tagName === 'BUTTON' && el.textContent === 'Next'
  )[0]!
  nextPageBtn.click()
  assert.ok(paged.root.findByTestId('pin-row-25'))
  assert.ok(paged.root.findByTestId('pin-row-26'))

  paged.root.findByTestId('pin-jump-26')!.dispatch('keydown', { key: 'ArrowUp', altKey: true })
  await waitFor(
    () =>
      pagedHarness.panelIdle() &&
      pagedHarness.panelRequests.some(
        (r) =>
          r.name === 'pins.reorder' &&
          (r.input as { toIndex?: number; target?: { terminalId?: string } }).toIndex === 25 &&
          (r.input as { target?: { terminalId?: string } }).target?.terminalId === 'term-page-26'
      )
  )
  const storedOrder = (
    pagedHarness.host.data().storage.pins as { pins: { target: { terminalId: string } }[] }
  ).pins
  assert.equal(storedOrder[25]!.target.terminalId, 'term-page-26')
  assert.equal(storedOrder[26]!.target.terminalId, 'term-page-25')

  paged.panel.dispose()
  await paged.worker.deactivate()
})

test('clicking Unpin opens an accessible confirmation dialog; Cancel and Escape keep the pin and restore focus, Confirm removes only that target', async () => {
  const harness = createPanelHarness({ initialPins: MIXED_PINS, deliverPosts: true })
  const { worker, panel, root } = await harness.mount()
  const unpinDialog = () => root.findByTestId('unpin-dialog')
  const removeRequests = () => harness.panelRequests.filter((r) => r.name === 'pins.remove')
  const storedRevision = () => (harness.host.data().storage.pins as { revision: number }).revision
  const unpinBtnAt = (idx: number) =>
    root
      .findByTestId(`pin-row-${idx}`)!
      .findAll(isUnpinButton)[0]!

  // Clicking Unpin on row 1 opens the modal and does NOT call pins.remove yet.
  unpinBtnAt(1).click()
  const opened = unpinDialog()!
  assert.ok(opened)
  assert.ok(opened.open)
  assert.equal(opened.tagName, 'DIALOG')
  assert.equal(removeRequests().length, 0)
  assert.equal(storedRevision(), 2)

  const titleId = opened.getAttribute('aria-labelledby')!
  const descId = opened.getAttribute('aria-describedby')!
  assert.equal(opened.findAll((el) => el.id === titleId)[0]!.textContent, 'Unpin this target?')
  assert.ok(opened.findAll((el) => el.id === descId)[0]!.textContent.includes('saved shortcut'))
  const itemText = opened.findAll((el) => el.tagName === 'LI')[0]!.textContent
  assert.ok(itemText.includes('dev server'))
  assert.ok(itemText.includes('CoreApp / alpha-main'))
  assert.equal(focusedElement, root.findByTestId('unpin-cancel-btn'))
  assert.ok(
    root
      .findByTestId('unpin-confirm-btn')!
      .getAttribute('aria-label')!
      .includes('dev server')
  )

  // Background re-render while open does not break trigger focus restoration on Cancel.
  harness.emitFrameEvent('workspace.changed', { context: harness.focusContext('ws-alpha') })
  await waitFor(() => harness.panelIdle())
  root.findByTestId('unpin-cancel-btn')!.click()
  await flushMicrotasks()
  assert.equal(unpinDialog(), null)
  assert.equal(removeRequests().length, 0)
  assert.equal(pinRows(root).length, 2)
  assert.equal(focusedElement, unpinBtnAt(1))

  // Pressing Escape closes the dialog without calling pins.remove and restores trigger focus.
  unpinBtnAt(1).click()
  assert.ok(unpinDialog()?.open)
  unpinDialog()!.pressEscape()
  await flushMicrotasks()
  assert.equal(unpinDialog(), null)
  assert.equal(removeRequests().length, 0)
  assert.equal(pinRows(root).length, 2)
  assert.equal(focusedElement, unpinBtnAt(1))

  // Clicking Confirm Unpin closes the dialog and removes that exact pin target.
  unpinBtnAt(1).click()
  root.findByTestId('unpin-confirm-btn')!.click()
  await waitFor(() => harness.panelIdle() && pinRows(root).length === 1)
  assert.equal(unpinDialog(), null)
  assert.deepEqual(
    removeRequests().map((r) => r.input),
    [
      {
        target: {
          kind: 'terminal',
          hostId: 'local',
          workspaceId: 'ws-alpha',
          terminalId: 'term-a2'
        }
      }
    ]
  )
  assert.equal(storedRevision(), 3)
  assert.ok(root.textContent.includes('Unpinned dev server.'))
  assert.ok(sectionText(root, 'pinned-section').includes('Remote Claude'))
  assert.equal(focusedElement, root.findByTestId('section-toggle-pinned'))

  panel.dispose()
  await worker.deactivate()
})

test('Unpin confirmation dialog supports zh-CN localization and renders XSS payloads strictly via textContent', async () => {
  const xssPayload = '<img src=x onerror=alert(1)><script>alert(2)</script>'
  const initialPins: JsonValue = {
    version: 1,
    revision: 1,
    pins: [
      {
        target: {
          kind: 'session',
          hostId: 'local',
          workspaceId: 'ws-alpha',
          agent: 'claude',
          sessionId: 'sess-alpha-001'
        },
        snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' }
      }
    ]
  }
  const harness = createPanelHarness({
    locale: 'zh-CN',
    initialPins,
    workspaceNameOverride: xssPayload,
    sessionTitleOverride: xssPayload
  })
  const { worker, panel, root } = await harness.mount()

  const unpinBtn = root
    .findByTestId('pin-row-0')!
    .findAll(isUnpinButton)[0]!
  unpinBtn.click()

  const dialog = root.findByTestId('unpin-dialog')!
  assert.ok(dialog.open)
  assert.ok(dialog.textContent.includes('取消固定此目标？'))
  assert.equal(root.findByTestId('unpin-cancel-btn')!.textContent, '取消')
  assert.equal(root.findByTestId('unpin-confirm-btn')!.textContent, '确认取消固定')
  assert.ok(dialog.findAll((el) => el.tagName === 'LI')[0]!.textContent.includes(xssPayload))
  assert.ok(
    root.findByTestId('unpin-confirm-btn')!.getAttribute('aria-label')!.includes(xssPayload)
  )

  // Cancelling keeps the pin.
  root.findByTestId('unpin-cancel-btn')!.click()
  await flushMicrotasks()
  assert.equal(root.findByTestId('unpin-dialog'), null)
  assert.equal(pinRows(root).length, 1)

  panel.dispose()
  await worker.deactivate()
})

test('Unpin dialog guards against stale state, overlapping modals, pending actions, read-only storage, and disposal', async () => {
  const harness = createPanelHarness({ initialPins: MIXED_PINS, deliverPosts: true })
  const { worker, panel, root } = await harness.mount()
  const removeRequests = () => harness.panelRequests.filter((r) => r.name === 'pins.remove')
  const unpinBtnAt = (idx: number) =>
    root
      .findByTestId(`pin-row-${idx}`)!
      .findAll(isUnpinButton)[0]!

  // 1. Overlapping modal guard: while unpin-dialog is open, Refresh with gone pins does not open prune-dialog.
  unpinBtnAt(1).click()
  assert.ok(root.findByTestId('unpin-dialog')?.open)
  harness.liveTerminals.splice(1, 1)
  await panel.refresh()
  assert.equal(root.findByTestId('prune-dialog'), null)
  assert.ok(root.findByTestId('unpin-dialog')?.open)

  // 2. Stale state guard: if the pin is removed externally while the dialog is open, Confirm does not send pins.remove.
  await worker.request('pins.remove', { target: GONE_TERMINAL })
  for (const post of worker.posts) {
    harness.emitPost(post.event, post.payload)
  }
  await waitFor(() => harness.panelIdle() && pinRows(root).length === 1)
  root.findByTestId('unpin-confirm-btn')!.click()
  await flushMicrotasks()
  assert.equal(removeRequests().length, 0)
  assert.ok(root.textContent.includes('no longer in your saved pins'))
  assert.equal(focusedElement, root.findByTestId('section-toggle-pinned'))

  // 3. Pending action guard: Unpin button is disabled while Jump is in flight and cannot open the dialog.
  const holdJump = harness.holdBridge()
  root
    .findByTestId('pin-row-0')!
    .findAll(isJumpButton)[0]!
    .click()
  assert.equal(unpinBtnAt(0).disabled, true)
  unpinBtnAt(0).click()
  assert.equal(root.findByTestId('unpin-dialog'), null)
  holdJump()
  await waitFor(() => harness.panelIdle())

  // 4. Read-only storage guard while dialog is open: Confirm does not send pins.remove.
  unpinBtnAt(0).click()
  assert.ok(root.findByTestId('unpin-dialog')?.open)
  harness.lookup.storageError = 'unsupported_version'
  await panel.refresh()
  assert.ok(root.textContent.includes('Edits are disabled'))
  root.findByTestId('unpin-confirm-btn')!.click()
  await flushMicrotasks()
  assert.equal(removeRequests().length, 0)
  assert.equal(focusedElement, root.findByTestId('section-toggle-pinned'))

  panel.dispose()
  await worker.deactivate()

  // 5. Disposal guard: disposing while unpin-dialog is open closes/removes it without calling pins.remove.
  const disposeHarness = createPanelHarness({ initialPins: MIXED_PINS })
  const d = await disposeHarness.mount()
  d.root
    .findByTestId('pin-row-1')!
    .findAll(isUnpinButton)[0]!
    .click()
  const openDialog = d.root.findByTestId('unpin-dialog')!
  assert.ok(openDialog.open)
  d.panel.dispose()
  assert.equal(openDialog.open, false)
  assert.equal(d.root.findByTestId('unpin-dialog'), null)
  await flushMicrotasks()
  assert.equal(
    disposeHarness.panelRequests.filter((r) => r.name === 'pins.remove').length,
    0
  )
  await d.worker.deactivate()
})

test('Unpin dialog preserves focus across in-flight renders (Cancel/Escape, disappearance fallback, and deliverPosts=false Confirm) and guards delayed remove replies', async () => {
  // 1. Escape while pins.focused is in flight keeps focus on the live Unpin button after shell replacement.
  const inFlightHarness = createPanelHarness({ initialPins: MIXED_PINS, deliverPosts: false })
  const inFlight = await inFlightHarness.mount()
  const unpinBtnAt = (root: FakeElement, idx: number) =>
    root
      .findByTestId(`pin-row-${idx}`)!
      .findAll(isUnpinButton)[0]!

  unpinBtnAt(inFlight.root, 1).click()
  const releaseBridge = inFlightHarness.holdBridge()
  inFlightHarness.emitFrameEvent('workspace.changed', {
    context: inFlightHarness.focusContext('ws-alpha')
  })
  inFlight.root.findByTestId('unpin-dialog')!.pressEscape()
  await flushMicrotasks()
  releaseBridge()
  await waitFor(() => inFlightHarness.panelIdle())
  assert.equal(focusedElement, unpinBtnAt(inFlight.root, 1))
  assert.equal(inFlight.root.contains(focusedElement), true)

  // 1b. If focus moves to another control inside the panel while a lookup is in flight,
  // late renders must NOT steal focus back to the Unpin button.
  unpinBtnAt(inFlight.root, 1).click()
  const releaseInnerFocusBridge = inFlightHarness.holdBridge()
  inFlightHarness.emitFrameEvent('workspace.changed', {
    context: inFlightHarness.focusContext('ws-alpha')
  })
  inFlight.root.findByTestId('unpin-dialog')!.pressEscape()
  await flushMicrotasks()
  const quickPinToggle = inFlight.root.findByTestId('section-toggle-quickPin')!
  quickPinToggle.focus()
  releaseInnerFocusBridge()
  await waitFor(() => inFlightHarness.panelIdle())
  assert.notEqual(focusedElement, unpinBtnAt(inFlight.root, 1))

  // 1c. If focus leaves the panel document while a lookup is in flight, late renders must
  // NOT pull keyboard focus back into the panel.
  unpinBtnAt(inFlight.root, 1).click()
  const releaseOutsideFocusBridge = inFlightHarness.holdBridge()
  inFlightHarness.emitFrameEvent('workspace.changed', {
    context: inFlightHarness.focusContext('ws-alpha')
  })
  inFlight.root.findByTestId('unpin-dialog')!.pressEscape()
  await flushMicrotasks()
  const outsideHostInput = new FakeElement('input')
  focusedElement = outsideHostInput
  inFlightHarness.fakeDoc.focused = false
  inFlightHarness.fakeDoc.defaultView.dispatch('blur')
  releaseOutsideFocusBridge()
  await waitFor(() => inFlightHarness.panelIdle())
  assert.equal(focusedElement, outsideHostInput)
  inFlightHarness.fakeDoc.focused = true

  // 1d. Opening Unpin while a keyboard reorder refresh is in flight clears pendingReorderFocusKey
  // so Cancel restores focus to Unpin (not the pin entry) and never steals host focus later.
  const releaseReorder1 = inFlightHarness.holdBridge()
  inFlight.root.findByTestId('pin-jump-1')!.dispatch('keydown', { key: 'ArrowUp', altKey: true })
  await waitFor(
    () =>
      inFlightHarness.panelRequests.some((r) => r.name === 'pins.reorder') &&
      inFlight.root.findByTestId('pin-row-0')!.textContent.includes('dev server')
  )
  unpinBtnAt(inFlight.root, 0).click()
  assert.ok(inFlight.root.findByTestId('unpin-dialog')?.open)
  inFlight.root.findByTestId('unpin-cancel-btn')!.click()
  await flushMicrotasks()
  releaseReorder1()
  await waitFor(() => inFlightHarness.panelIdle())
  assert.equal(focusedElement, unpinBtnAt(inFlight.root, 0))

  const releaseReorder2 = inFlightHarness.holdBridge()
  inFlight.root.findByTestId('pin-jump-0')!.dispatch('keydown', { key: 'ArrowDown', altKey: true })
  await waitFor(
    () =>
      inFlight.root.findByTestId('pin-row-1')!.textContent.includes('dev server')
  )
  unpinBtnAt(inFlight.root, 1).click()
  releaseReorder2()
  await waitFor(() => inFlightHarness.panelIdle())
  inFlight.root.findByTestId('unpin-cancel-btn')!.click()
  await flushMicrotasks()
  focusedElement = outsideHostInput
  inFlightHarness.fakeDoc.focused = false
  inFlightHarness.fakeDoc.defaultView.dispatch('blur')
  inFlightHarness.emitFrameEvent('workspace.changed', {
    context: inFlightHarness.focusContext('ws-alpha')
  })
  await waitFor(() => inFlightHarness.panelIdle())
  assert.equal(focusedElement, outsideHostInput)
  inFlightHarness.fakeDoc.focused = true

  // 1e. If an in-flight pins.list rejects after Cancel, the error render still restores focus to Unpin.
  const releaseFailedList = inFlightHarness.holdBridge()
  inFlightHarness.lookup.failNextPinsList = true
  const refreshPromise = inFlight.panel.refresh()
  await flushMicrotasks()
  unpinBtnAt(inFlight.root, 1).click()
  inFlight.root.findByTestId('unpin-cancel-btn')!.click()
  await flushMicrotasks()
  releaseFailedList()
  await refreshPromise
  await waitFor(() => inFlightHarness.panelIdle())
  assert.equal(focusedElement, unpinBtnAt(inFlight.root, 1))
  assert.equal(inFlight.root.contains(focusedElement), true)

  // 2. Escape after the target pin disappears externally falls back to the live Pinned toggle.
  unpinBtnAt(inFlight.root, 1).click()
  await inFlight.worker.request('pins.remove', { target: GONE_TERMINAL })
  for (const post of inFlight.worker.posts) {
    inFlightHarness.emitPost(post.event, post.payload)
  }
  await waitFor(() => inFlightHarness.panelIdle() && pinRows(inFlight.root).length === 1)
  inFlight.root.findByTestId('unpin-dialog')!.pressEscape()
  await flushMicrotasks()
  assert.equal(focusedElement, inFlight.root.findByTestId('section-toggle-pinned'))
  assert.equal(inFlight.root.contains(focusedElement), true)

  // 3. Confirm Unpin with deliverPosts=false preserves focus on the live Pinned toggle through refreshAfterWrite renders.
  unpinBtnAt(inFlight.root, 0).click()
  inFlight.root.findByTestId('unpin-confirm-btn')!.click()
  await waitFor(() => inFlightHarness.panelIdle() && pinRows(inFlight.root).length === 0)
  assert.equal(focusedElement, inFlight.root.findByTestId('section-toggle-pinned'))
  assert.equal(inFlight.root.contains(focusedElement), true)

  inFlight.panel.dispose()
  await inFlight.worker.deactivate()

  // 4. Delayed remove reply arriving after a newer revision re-adds the same target must not hide the re-added pin.
  const singlePin: JsonValue = {
    version: 1,
    revision: 1,
    pins: [
      {
        target: GONE_TERMINAL,
        snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' }
      }
    ]
  }
  const raceHarness = createPanelHarness({ initialPins: singlePin, deliverPosts: true })
  const race = await raceHarness.mount()

  unpinBtnAt(race.root, 0).click()
  const releaseRemove = raceHarness.holdRemoveReply()
  race.root.findByTestId('unpin-confirm-btn')!.click()
  // Wait for pins.remove to commit (revision 2) and deliver pins.changed rev 2.
  await waitFor(
    () => (raceHarness.host.data().storage.pins as { revision: number }).revision === 2
  )
  // Re-add the exact same target (revision 3) and deliver pins.changed rev 3 while the rev 3
  // full reply is still held (only the local reply rendered, so confirmedRevision has not reached 3).
  const holdReaddFull = raceHarness.holdBridge()
  const readd = await race.worker.request('pins.add', { target: GONE_TERMINAL })
  assert.equal(readd.revision, 3)
  raceHarness.emitPost('pins.changed', { revision: 3 })
  await waitFor(
    () =>
      pinRows(race.root).length === 1 &&
      sectionText(race.root, 'pinned-section').includes('dev server')
  )
  // Release the delayed revision 2 pins.remove reply while rev 3's full reply is still in flight.
  releaseRemove()
  await flushMicrotasks()
  assert.equal(pinRows(race.root).length, 1)
  assert.ok(sectionText(race.root, 'pinned-section').includes('dev server'))
  assert.equal(race.root.textContent.includes('Unpinned dev server.'), false)
  holdReaddFull()
  await waitFor(() => raceHarness.panelIdle())
  assert.equal(pinRows(race.root).length, 1)
  assert.ok(sectionText(race.root, 'pinned-section').includes('dev server'))
  assert.equal(race.root.textContent.includes('Unpinned dev server.'), false)
  assert.equal((raceHarness.host.data().storage.pins as { revision: number }).revision, 3)

  race.panel.dispose()
  await race.worker.deactivate()
})

test('pin cards keep status, target icon and label in the entry followed by Unpin, put the remote host badge in the meta line, drop Available/Session/Terminal badges, and style all 6 status pills in en and zh-CN', async () => {
  const SVG_NS = 'http://www.w3.org/2000/svg'

  async function mountWithStaticPins(
    locale: string,
    pins: Array<{
      target:
        | { kind: 'session'; hostId: string | null; workspaceId: string; agent: string; sessionId: string }
        | { kind: 'terminal'; hostId: string | null; workspaceId: string; terminalId: string }
      label: string
      workspaceName: string
      hostLabel?: string
      availability: 'available' | 'unavailable' | 'unverified'
      agentState?: 'working' | 'done' | 'waiting' | 'blocked'
      pending?: true
    }>
  ) {
    const fakeDoc = new FakeDocument()
    const root = fakeDoc.createElement('div')
    fakeDoc.body.appendChild(root)
    const requests: string[] = []
    const frameApi: PanelFrameApi = {
      locale,
      on() {
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          requests.push(name)
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: pins.map((pin) => ({
                ...pin,
                snapshot: { workspaceName: pin.workspaceName }
              }))
            } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [], truncated: false } as never
          }
          if (name === 'pins.focused') {
            return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
          }
          return {} as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, frameApi, {
      document: fakeDoc as unknown as Document
    })
    await panel.ready
    return { fakeDoc, root, panel, requests }
  }

  const samplePins = [
    {
      target: {
        kind: 'session' as const,
        hostId: 'runtime:env-remote-box',
        workspaceId: 'ws-1',
        agent: 'claude',
        sessionId: 's-work'
      },
      label: 'Working agent',
      workspaceName: 'repo-a',
      hostLabel: 'remote-box',
      availability: 'available' as const,
      agentState: 'working' as const
    },
    {
      target: {
        kind: 'session' as const,
        hostId: 'local',
        workspaceId: 'ws-1',
        agent: 'antigravity',
        sessionId: 's-done'
      },
      label: 'Done agent',
      workspaceName: 'repo-a',
      availability: 'available' as const,
      agentState: 'done' as const
    },
    {
      target: {
        kind: 'session' as const,
        hostId: 'local',
        workspaceId: 'ws-1',
        agent: 'codex',
        sessionId: 's-wait'
      },
      label: 'Waiting agent',
      workspaceName: 'repo-a',
      availability: 'available' as const,
      agentState: 'waiting' as const
    },
    {
      target: {
        kind: 'session' as const,
        hostId: 'local',
        workspaceId: 'ws-1',
        agent: 'gemini',
        sessionId: 's-block'
      },
      label: 'Blocked agent',
      workspaceName: 'repo-a',
      availability: 'available' as const,
      agentState: 'blocked' as const
    },
    {
      target: {
        kind: 'terminal' as const,
        hostId: 'local',
        workspaceId: 'ws-1',
        terminalId: 't-plain'
      },
      label: 'Plain shell',
      workspaceName: 'repo-a',
      availability: 'available' as const
    },
    {
      target: {
        kind: 'terminal' as const,
        hostId: 'runtime:env-remote-box',
        workspaceId: 'ws-1',
        terminalId: 't-remote'
      },
      label: 'Remote shell',
      workspaceName: 'repo-a',
      hostLabel: 'remote-box',
      availability: 'available' as const
    },
    {
      target: {
        kind: 'terminal' as const,
        hostId: 'local',
        workspaceId: 'ws-1',
        terminalId: 't-gone'
      },
      label: 'Closed shell',
      workspaceName: 'repo-a',
      availability: 'unavailable' as const
    },
    {
      target: {
        kind: 'session' as const,
        hostId: 'local',
        workspaceId: 'ws-1',
        agent: 'pi',
        sessionId: 's-unver'
      },
      label: 'Unverified agent',
      workspaceName: 'repo-a',
      availability: 'unverified' as const
    },
    {
      target: {
        kind: 'session' as const,
        hostId: 'runtime:env-remote-box',
        workspaceId: 'ws-1',
        agent: 'claude',
        sessionId: 's-pend'
      },
      label: 'Pending remote',
      workspaceName: 'repo-a',
      hostLabel: 'remote-box',
      availability: 'unverified' as const,
      pending: true as const
    }
  ]

  // English verification
  const en = await mountWithStaticPins('en', samplePins)
  const expectedEn: Array<{ status: string | null; text: string | null; hasHost: boolean }> = [
    { status: 'working', text: 'Working', hasHost: true },
    { status: 'done', text: 'Done', hasHost: false },
    { status: 'waiting', text: 'Waiting', hasHost: false },
    { status: 'blocked', text: 'Blocked', hasHost: false },
    { status: null, text: null, hasHost: false },
    { status: null, text: null, hasHost: true },
    { status: 'unavailable', text: 'Unavailable', hasHost: false },
    { status: 'unverified', text: 'Unverified', hasHost: false },
    { status: null, text: null, hasHost: true }
  ]

  expectedEn.forEach((exp, idx) => {
    const row = en.root.findByTestId(`pin-row-${idx}`)!
    // No separate badges or actions row and no Available/Session/Terminal text badges on pin cards.
    assert.equal(row.findAll((el) => el.className === 'gp-badges').length, 0)
    assert.equal(row.findAll((el) => el.className === 'gp-pin-actions').length, 0)
    assert.equal(row.textContent.includes('Available'), false)
    assert.equal(row.textContent.includes('Session'), false)
    assert.equal(row.textContent.includes('Terminal'), false)

    // Left to right: entry (status slot when any, target icon, label), Unpin.
    const topRow = row.findAll((el) => el.className === 'gp-pin-top')[0]!
    const hasSlot = idx !== 8
    assert.deepEqual(topRow.children.map(topRowPart), ['entry', 'unpin'])
    const body = topRow.children[0]!
    assert.deepEqual(body.children.map(topRowPart), [
      ...(hasSlot ? ['status'] : []),
      'target',
      'label'
    ])
    assert.equal(body.getAttribute('aria-describedby'), hasSlot ? body.children[0]!.id : null)

    const pill = row.findByTestId('pin-status-pill')
    if (exp.status === null) {
      assert.equal(pill, null, `row ${idx} should not render a status pill`)
      // An available target without agent state keeps an empty slot that CSS collapses.
      if (hasSlot) assert.equal(body.children[0]!.children.length, 0)
    } else {
      assert.ok(pill, `row ${idx} should render status pill ${exp.status}`)
      assert.equal(pill.getAttribute('data-status'), exp.status)
      assert.ok(pill.className.includes(`gp-status-${exp.status}`))
      // Icon only: the status text is carried by the accessible name and tooltip.
      assert.equal(pill.textContent, '')
      assert.equal(pill.getAttribute('role'), 'img')
      assert.equal(pill.getAttribute('aria-label'), exp.text)
      assert.equal(pill.getAttribute('title'), exp.text)
      const svg = pill.findAll((el) => el.tagName === 'svg')[0]
      const spinners = pill.findAll((el) => el.className === 'gp-status-spinner')
      if (exp.status === 'working') {
        // Orca's working mark: a 20-cell braille sprite stepped by CSS inside a 12px slot.
        assert.equal(spinners.length, 1)
        const frames = spinners[0]!.children[0]!
        assert.equal(frames.className, 'gp-braille-frames')
        assert.equal(frames.children[0], svg)
        assert.equal(svg!.namespaceURI, SVG_NS)
        assert.equal(svg!.getAttribute('viewBox'), '0 0 60 48')
        assert.equal(svg!.getAttribute('fill'), 'currentColor')
        assert.deepEqual(
          svg!.children.map((el) => [el.tagName, el.className, el.getAttribute('opacity')]),
          [
            ['path', 'gp-braille-lit', null],
            ['path', 'gp-braille-half', '0.5'],
            ['path', 'gp-braille-still', null]
          ]
        )
        // One `M` per dot: 34 across the ten frames plus 28 held into the in-betweens, 12 changing.
        const dots = svg!.children.map((el) => el.getAttribute('d')!.split('M').length - 1)
        assert.deepEqual(dots, [62, 12, 6])
        // The first dot is the top-left of cell 0.
        assert.ok(svg!.children[2]!.getAttribute('d')!.startsWith('M3.4 1.67h1.2a0.4 0.4 0 0 1 0.4 0.4'))
        // Lit dots follow the same cells: frame 10 (cell 18) has a third-row dot that its in-between (cell 19) lacks.
        const lit = svg!.children[0]!.getAttribute('d')!
        assert.ok(lit.includes('M39.4 44.33h1.2'))
        assert.ok(lit.includes('M51.4 37.67h1.2'))
        assert.ok(!lit.includes('M51.4 44.33h1.2'))
        // Half-lit dots sit in the odd cells: the first in cell 1, the last in cell 19 (column 5, row 4).
        const half = svg!.children[1]!.getAttribute('d')!
        assert.ok(half.startsWith('M15.4 5h1.2'))
        assert.ok(half.includes('M51.4 44.33h1.2'))
      } else {
        assert.equal(spinners.length, 0)
        assert.ok(svg)
        assert.equal(svg.namespaceURI, SVG_NS)
        assert.equal(svg.getAttribute('width'), '12')
        assert.equal(svg.getAttribute('height'), '12')
        assert.equal(svg.getAttribute('viewBox'), '0 0 24 24')
        const shapes = svg.children.map((el) => `${el.tagName}:${el.getAttribute('d') ?? ''}`)
        if (exp.status === 'done') {
          assert.deepEqual(shapes, ['path:M20 6 9 17l-5-5'])
        } else if (exp.status === 'waiting' || exp.status === 'blocked') {
          // Lucide MessageCircleQuestion, shared by both "needs you" states.
          assert.equal(shapes.length, 3)
          assert.ok(shapes[0]!.startsWith('path:M2.992 16.342'))
          assert.equal(shapes[1], 'path:M9 9.5a3 2.5 0 0 1 6 0c0 2-2 2-3 3.5')
        } else if (exp.status === 'unverified') {
          assert.equal(shapes.length, 8)
        } else {
          assert.deepEqual(shapes, ['circle:'])
        }
      }
      assert.equal(body.children[0]!.children[0], pill, `status pill on row ${idx} sits in the slot`)
    }

    const meta = row.findAll((el) => el.className === 'gp-pin-meta')[0]!
    const context = meta.children[0]!
    assert.equal(context.className, 'gp-pin-context')
    const hostBadge = row.findByTestId('remote-host-badge')
    if (exp.hasHost) {
      assert.ok(hostBadge, `row ${idx} should render inline remote host badge`)
      assert.equal(hostBadge.textContent, 'remote-box')
      assert.equal(meta.children[1], hostBadge)
      // The badge names the host, so only the tooltip and aria-labels repeat it.
      assert.equal(context.textContent, 'repo-a')
      assert.ok(context.getAttribute('title')!.includes('remote-box'))
      for (const button of [body, topRow.children[1]!]) {
        assert.ok(button.getAttribute('aria-label')!.includes('remote-box'))
      }
    } else {
      assert.equal(hostBadge, null)
      assert.equal(meta.children.length, 1)
    }
  })

  // Custom scrollbar and reduced-motion rules exist in PANEL_STYLES.
  const styleEl = en.fakeDoc.head.findAll(
    (el) => el.tagName === 'STYLE' && el.getAttribute('data-global-pins-style') === 'true'
  )[0]!
  assert.ok(styleEl)
  const css = styleEl.textContent
  assert.ok(css.includes('@supports not selector(::-webkit-scrollbar)'))
  assert.ok(css.includes('scrollbar-width: thin'))
  assert.ok(
    css.includes(
      'scrollbar-color: color-mix(in srgb, var(--orca-muted-foreground) 32%, transparent) transparent'
    )
  )
  assert.ok(css.includes('.gp-dialog-list::-webkit-scrollbar'))
  assert.ok(css.includes('html::-webkit-scrollbar-thumb:hover'))
  assert.ok(css.includes('html::-webkit-scrollbar-thumb:active'))
  assert.ok(css.includes('width: 6px'))
  assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'))

  // Colors come from Orca theme variables; only the agent status tokens, which Orca does not
  // forward to plugin panels, carry literal values.
  const literalTokens = /^ {2}--gp-agent-[\w-]+: #[0-9a-f]{6};$/gm
  assert.doesNotMatch(css.replace(literalTokens, ''), /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|hsl)a?\(/)
  for (const [, name] of css.matchAll(/var\(\s*(--[\w-]+)/g)) {
    assert.ok(/^--(?:orca|gp-agent)-/.test(name!), `unexpected CSS variable ${name}`)
  }

  // Flat list: no divider lines, boxes or cards at rest; a light surface on hover and focus.
  assert.equal(css.includes('gp-divider'), false)
  assert.equal(en.root.findAll((el) => el.className === 'gp-divider').length, 0)
  const ruleBody = (selector: string): string => {
    const open = `\n${selector} {\n`
    const from = css.indexOf(open)
    assert.ok(from >= 0, `missing rule ${selector}`)
    return css.slice(from + open.length, css.indexOf('}', from))
  }
  const borderDeclaration = /(?:^|\s)border(?:-(?:top|right|bottom|left))?(?:-(?:color|style|width))?\s*:/
  for (const selector of ['.gp-header', '.gp-pin-card', '.gp-card', '.gp-quick-row', '.gp-empty']) {
    assert.doesNotMatch(ruleBody(selector), borderDeclaration, `${selector} draws a border`)
    assert.doesNotMatch(ruleBody(selector), /(?:^|\s)background(?:-color)?\s*:/, `${selector} has a resting surface`)
  }
  for (const row of ['.gp-pin-card', '.gp-quick-row']) {
    assert.ok(css.includes(`${row}:hover,\n${row}:focus-within {\n  background: color-mix(`))
  }
  assert.ok(ruleBody('.gp-pin-card-drop-before').includes('var(--orca-primary)'))
  assert.ok(ruleBody('.gp-pin-card-drop-after').includes('var(--orca-primary)'))

  // Official Orca agent status colors for light (:root) and dark.
  const tokens = (selector: string) =>
    Object.fromEntries(
      [...ruleBody(selector).matchAll(/--gp-agent-([\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]])
    )
  assert.deepEqual(tokens(':root'), {
    'working-text': '#b45309',
    question: '#ea580c',
    'question-text': '#c2410c',
    unverified: '#b45309'
  })
  assert.deepEqual(tokens('html.dark'), {
    'working-text': '#facc15',
    question: '#f97316',
    'question-text': '#fdba74',
    unverified: '#f59e0b'
  })
  assert.ok(ruleBody('.gp-status-working').includes('color: var(--gp-agent-working-text)'))
  assert.ok(css.includes('.gp-status-waiting,\n.gp-status-blocked {\n  color: var(--gp-agent-question-text);'))
  assert.ok(
    css.includes('.gp-status-blocked .gp-status-icon {\n  color: var(--gp-agent-question);')
  )
  assert.ok(ruleBody('.gp-status-unverified').includes('color: var(--gp-agent-unverified)'))
  assert.ok(ruleBody('.gp-status-unavailable').includes('color: var(--orca-destructive)'))
  assert.ok(ruleBody('.gp-status-pill').includes('color: var(--orca-muted-foreground)'))
  assert.equal(/(?:^|\s)(?:background|border|padding)[\w-]*\s*:/.test(ruleBody('.gp-status-pill')), false)
  for (const declaration of ['position: relative;', 'overflow: hidden;', 'width: 12px;', 'height: 12px;']) {
    assert.ok(ruleBody('.gp-status-spinner').includes(declaration))
  }
  assert.ok(ruleBody('.gp-braille-frames').includes('width: 500%;'))
  assert.ok(ruleBody('.gp-braille-frames').includes('height: 400%;'))
  assert.ok(ruleBody('.gp-braille-frames').includes('animation: gp-braille-step 5s steps(5, jump-none) infinite;'))
  assert.ok(ruleBody('.gp-braille-still').includes('display: none;'))
  // Each row holds for a third of the loop: 0 to -80% along the row, then -25% down to the next.
  assert.ok(
    css.includes(
      [
        '@keyframes gp-braille-step {',
        '  0%, 33.3334%, 66.6667% { transform: translate(0, 0); }',
        '  8.3333%, 41.6666%, 75% { transform: translate(-80%, 0); animation-timing-function: step-end; }',
        '  8.3334%, 41.6667%, 75.0001% { transform: translate(0, -25%); }',
        '  16.6666%, 50%, 83.3333% { transform: translate(-80%, -25%); animation-timing-function: step-end; }',
        '  16.6667%, 50.0001%, 83.3334% { transform: translate(0, -50%); }',
        '  25%, 58.3333%, 91.6666% { transform: translate(-80%, -50%); animation-timing-function: step-end; }',
        '  25.0001%, 58.3334%, 91.6667% { transform: translate(0, -75%); }',
        '  33.3333%, 66.6666%, 100% { transform: translate(-80%, -75%); animation-timing-function: step-end; }',
        '}'
      ].join('\n')
    )
  )
  // The sprite fills its frames box instead of taking the 12px status glyph size.
  assert.ok(css.indexOf('\n.gp-braille-frames svg {') > css.indexOf('\n.gp-status-icon svg {'))
  assert.ok(ruleBody('.gp-braille-frames svg').includes('width: 100%;'))
  assert.ok(ruleBody('.gp-braille-frames svg').includes('height: 100%;'))
  assert.ok(
    css.includes(
      '@media (prefers-reduced-motion: reduce) {\n  .gp-spinner,\n  .gp-braille-frames {\n    animation: none;\n  }\n  .gp-braille-lit,\n  .gp-braille-half {\n    display: none;\n  }\n  .gp-braille-still {\n    display: inline;\n  }'
    )
  )

  // Type scale: title > section headings > pin label > meta.
  const fontSize = (selector: string): number =>
    Number(/font-size: ([\d.]+)px;/.exec(ruleBody(selector))![1])
  assert.equal(fontSize('.gp-title'), 16)
  for (const selector of ['.gp-section-title', '.gp-section-toggle']) {
    assert.equal(fontSize(selector), 14)
    assert.ok(ruleBody(selector).includes('font-weight: 600'))
    assert.ok(ruleBody(selector).includes('color: var(--orca-foreground)'))
    assert.equal(ruleBody(selector).includes('text-transform'), false)
  }
  assert.equal(fontSize('.gp-pin-label'), 12)
  assert.equal(fontSize('.gp-pin-context'), 11)
  assert.equal(fontSize('.gp-status-pill'), 11)
  assert.equal(fontSize('.gp-badge'), 10.5)

  // Primary actions are bordered, not filled, and keep the base accent hover.
  assert.ok(ruleBody('.gp-btn-primary').includes('background: transparent;'))
  assert.ok(ruleBody('.gp-btn-primary').includes('color: var(--orca-foreground);'))
  assert.ok(
    ruleBody('.gp-btn-primary').includes(
      'border-color: color-mix(in srgb, var(--orca-primary) 45%, var(--orca-border));'
    )
  )
  assert.equal(css.includes('.gp-btn-primary:hover'), false)
  // Unpin is bordered at rest and destructive on hover and focus; the row entry is flat with its own focus ring.
  assert.ok(ruleBody('.gp-pin-action').includes('border-color: var(--orca-border);'))
  assert.ok(css.includes('\n.gp-pin-unpin:hover:not(:disabled),\n.gp-pin-unpin:focus-visible {\n'))
  // ruleBody addresses a selector list by its last selector.
  const unpinRule = ruleBody('.gp-pin-unpin:focus-visible')
  assert.ok(unpinRule.includes('border-color: var(--orca-destructive);'))
  assert.ok(unpinRule.includes('background: color-mix(in srgb, var(--orca-destructive) 14%, transparent);'))
  assert.ok(unpinRule.includes('  color: var(--orca-destructive);'))
  for (const declaration of ['border: none;', 'background: transparent;', 'cursor: pointer;', 'min-width: 0;']) {
    assert.ok(ruleBody('.gp-pin-entry').includes(declaration))
  }
  assert.ok(ruleBody('.gp-pin-entry:focus-visible').includes('outline: 2px solid var(--orca-ring);'))
  // ruleBody addresses the disabled and aria-disabled list by its last selector.
  assert.ok(css.includes('\n.gp-pin-entry:disabled,\n.gp-pin-entry[aria-disabled="true"] {\n'))
  assert.equal(ruleBody('.gp-pin-entry[aria-disabled="true"]').trim(), 'cursor: default;')
  assert.equal(css.includes('gp-drag-handle'), false)
  assert.equal(css.includes('gp-jump'), false)
  assert.equal(css.includes('gp-pin-action-group'), false)
  assert.ok(ruleBody('.gp-pin-status-slot:empty').includes('display: none;'))
  assert.equal(css.includes('gp-pin-actions'), false)
  assert.equal(css.includes('gp-btn-danger'), false)

  // Unavailable and unverified entries cannot jump but stay enabled for drag and keyboard reordering.
  for (const idx of [6, 7]) {
    const entry = en.root.findByTestId(`pin-jump-${idx}`)!
    assert.equal(entry.getAttribute('aria-disabled'), 'true')
    assert.equal(entry.disabled, false)
    assert.equal(entry.draggable, true)
    entry.click()
    entry.dispatch('keydown', { key: 'ArrowUp', altKey: true })
    await flushMicrotasks()
  }
  en.root.findByTestId('pin-jump-6')!.dispatch('dragstart')
  en.root.findByTestId('pin-row-0')!.dispatch('drop', { clientY: 0 })
  await flushMicrotasks()
  assert.deepEqual(
    en.requests.filter((name) => name === 'pins.focus' || name === 'pins.reorder'),
    ['pins.reorder', 'pins.reorder', 'pins.reorder']
  )

  en.panel.dispose()

  // Simplified Chinese verification (explicitly preserving 等待中 and dropping 可用/会话/终端 text badges)
  const zh = await mountWithStaticPins('zh-CN', samplePins)
  const expectedZh: Array<string | null> = [
    '运行中',
    '已完成',
    '等待中',
    '已阻塞',
    null,
    null,
    '不可用',
    '未验证',
    null
  ]
  expectedZh.forEach((label, idx) => {
    const row = zh.root.findByTestId(`pin-row-${idx}`)!
    assert.equal(
      row.findAll((el) => el.textContent === '可用' || el.getAttribute('aria-label') === '可用').length,
      0
    )
    assert.equal(row.textContent.includes('会话'), false)
    assert.equal(row.textContent.includes('终端'), false)
    const pill = row.findByTestId('pin-status-pill')
    if (label === null) {
      assert.equal(pill, null)
    } else {
      assert.ok(pill)
      assert.equal(pill.textContent, '')
      assert.equal(pill.getAttribute('aria-label'), label)
      assert.equal(pill.getAttribute('title'), label)
    }
  })
  zh.panel.dispose()
})

test('pin cards render 14x14 createElementNS harness and terminal SVG icons with accessible labels and XSS safety', async () => {
  const SVG_NS = 'http://www.w3.org/2000/svg'
  const cases: Array<{
    target:
      | { kind: 'terminal'; hostId: string; workspaceId: string; terminalId: string }
      | { kind: 'session'; hostId: string; workspaceId: string; agent: string; sessionId: string }
    expectedIconKind: string
    expectedEnLabel: string
    expectedZhLabel: string
  }> = [
    {
      target: { kind: 'terminal', hostId: 'local', workspaceId: 'ws-1', terminalId: 't-1' },
      expectedIconKind: 'terminal',
      expectedEnLabel: 'Terminal',
      expectedZhLabel: '终端'
    },
    {
      target: { kind: 'session', hostId: 'local', workspaceId: 'ws-1', agent: 'claude-code', sessionId: 's-1' },
      expectedIconKind: 'claude',
      expectedEnLabel: 'Claude · Session',
      expectedZhLabel: 'Claude · 会话'
    },
    {
      target: { kind: 'session', hostId: 'local', workspaceId: 'ws-1', agent: 'Antigravity', sessionId: 's-2' },
      expectedIconKind: 'antigravity',
      expectedEnLabel: 'Antigravity · Session',
      expectedZhLabel: 'Antigravity · 会话'
    },
    {
      target: { kind: 'session', hostId: 'local', workspaceId: 'ws-1', agent: 'pi-coding-agent', sessionId: 's-3' },
      expectedIconKind: 'pi',
      expectedEnLabel: 'Pi · Session',
      expectedZhLabel: 'Pi · 会话'
    },
    {
      target: { kind: 'session', hostId: 'local', workspaceId: 'ws-1', agent: 'codex', sessionId: 's-4' },
      expectedIconKind: 'codex',
      expectedEnLabel: 'Codex · Session',
      expectedZhLabel: 'Codex · 会话'
    },
    {
      target: { kind: 'session', hostId: 'local', workspaceId: 'ws-1', agent: 'gemini-cli', sessionId: 's-5' },
      expectedIconKind: 'gemini',
      expectedEnLabel: 'Gemini · Session',
      expectedZhLabel: 'Gemini · 会话'
    },
    {
      target: { kind: 'session', hostId: 'local', workspaceId: 'ws-1', agent: 'open-code', sessionId: 's-6' },
      expectedIconKind: 'opencode',
      expectedEnLabel: 'OpenCode · Session',
      expectedZhLabel: 'OpenCode · 会话'
    },
    {
      target: { kind: 'session', hostId: 'local', workspaceId: 'ws-1', agent: 'cursor-agent', sessionId: 's-7' },
      expectedIconKind: 'cursor',
      expectedEnLabel: 'Cursor · Session',
      expectedZhLabel: 'Cursor · 会话'
    },
    {
      target: { kind: 'session', hostId: 'local', workspaceId: 'ws-1', agent: 'github-copilot', sessionId: 's-8' },
      expectedIconKind: 'copilot',
      expectedEnLabel: 'Copilot · Session',
      expectedZhLabel: 'Copilot · 会话'
    },
    {
      target: { kind: 'session', hostId: 'local', workspaceId: 'ws-1', agent: 'aider', sessionId: 's-9' },
      expectedIconKind: 'aider',
      expectedEnLabel: 'Aider · Session',
      expectedZhLabel: 'Aider · 会话'
    },
    {
      target: { kind: 'session', hostId: 'local', workspaceId: 'ws-1', agent: 'kiro', sessionId: 's-10' },
      expectedIconKind: 'kiro',
      expectedEnLabel: 'Kiro · Session',
      expectedZhLabel: 'Kiro · 会话'
    },
    {
      target: {
        kind: 'session',
        hostId: 'local',
        workspaceId: 'ws-1',
        agent: 'MyBot',
        sessionId: 's-11'
      },
      expectedIconKind: 'generic',
      expectedEnLabel: 'MyBot · Session',
      expectedZhLabel: 'MyBot · 会话'
    },
    {
      target: {
        kind: 'session',
        hostId: 'local',
        workspaceId: 'ws-1',
        agent: '/home/example/private-agent',
        sessionId: 's-12'
      },
      expectedIconKind: 'generic',
      expectedEnLabel: 'Session',
      expectedZhLabel: '会话'
    },
    {
      target: {
        kind: 'session',
        hostId: 'local',
        workspaceId: 'ws-1',
        agent: '<img onerror=alert(1)>',
        sessionId: 's-13'
      },
      expectedIconKind: 'generic',
      expectedEnLabel: 'Session',
      expectedZhLabel: '会话'
    },
    {
      target: {
        kind: 'session',
        hostId: 'local',
        workspaceId: 'ws-1',
        agent: '超'.repeat(310),
        sessionId: 's-14'
      },
      expectedIconKind: 'generic',
      expectedEnLabel: 'Session',
      expectedZhLabel: '会话'
    }
  ]

  for (const locale of ['en', 'zh-CN'] as const) {
    const fakeDoc = new FakeDocument()
    const root = fakeDoc.createElement('div')
    fakeDoc.body.appendChild(root)
    const frameApi: PanelFrameApi = {
      locale,
      on() {
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: cases.map((item, idx) => ({
                target: item.target,
                snapshot: { workspaceName: 'alpha' },
                label: `Item ${idx}`,
                workspaceName: 'alpha',
                availability: 'available'
              }))
            } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [], truncated: false } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, frameApi, {
      document: fakeDoc as unknown as Document
    })
    await panel.ready

    cases.forEach((item, idx) => {
      const row = root.findByTestId(`pin-row-${idx}`)!
      const topRow = row.findAll((el) => el.className === 'gp-pin-top')[0]!
      // Exact top row order; these pins are available, so each has a (here empty) status slot.
      assert.deepEqual(topRow.children.map(topRowPart), ['entry', 'unpin'])
      const body = topRow.children[0]!
      assert.deepEqual(body.children.map(topRowPart), ['status', 'target', 'label'])
      const iconWrap = body.children[1]!
      assert.equal(iconWrap.getAttribute('data-testid'), 'pin-target-icon')
      assert.equal(iconWrap.getAttribute('data-icon-kind'), item.expectedIconKind)
      assert.equal(iconWrap.getAttribute('role'), 'img')
      const expectedLabel = locale === 'en' ? item.expectedEnLabel : item.expectedZhLabel
      assert.equal(iconWrap.getAttribute('aria-label'), expectedLabel)
      assert.equal(iconWrap.getAttribute('title'), expectedLabel)

      const svg = iconWrap.children[0]!
      assert.equal(svg.tagName, 'svg')
      assert.equal(svg.namespaceURI, SVG_NS)
      assert.equal(svg.getAttribute('width'), '14')
      assert.equal(svg.getAttribute('height'), '14')
      assert.ok(svg.children.length > 0)
      if (item.expectedIconKind === 'codex') {
        // Orca's filled OpenAIIcon, not the former stroked hexagon.
        assert.equal(svg.getAttribute('viewBox'), '0 0 24 24')
        assert.equal(svg.children.length, 1)
        const mark = svg.children[0]!
        assert.equal(mark.tagName, 'path')
        assert.equal(mark.getAttribute('fill'), 'currentColor')
        assert.equal(mark.getAttribute('fill-rule'), 'evenodd')
        assert.equal(mark.getAttribute('stroke'), 'none')
        assert.ok(mark.getAttribute('d')!.startsWith('M9.205 8.658v-2.26'))
        assert.ok(mark.getAttribute('d')!.endsWith('a5.96 5.96 0 004.162 1.713z'))
      } else {
        assert.equal(svg.getAttribute('viewBox'), '0 0 16 16')
      }
      for (const shape of svg.children) {
        assert.equal(shape.namespaceURI, SVG_NS)
        assert.equal(shape.getAttribute('href'), null)
        assert.equal(shape.getAttribute('xlink:href'), null)
        assert.equal(shape.getAttribute('src'), null)
      }
    })

    panel.dispose()
  }
})

test('refreshing a previously Unverified paired remote pin hides stale Unverified pill and guidance while full lookup is pending', async () => {
  const remotePin = {
    target: {
      kind: 'session' as const,
      hostId: 'runtime:env-remote-box',
      workspaceId: 'repo-srv::/home/dev/Server',
      agent: 'claude',
      sessionId: 'remote-t1'
    },
    snapshot: { workspaceName: 'Server', projectName: 'Server' }
  }
  const fakeDoc = new FakeDocument()
  const root = fakeDoc.createElement('div')
  fakeDoc.body.appendChild(root)

  let fullCall = 0
  let releaseSecondFull!: () => void
  const secondFullGate = new Promise<void>((resolve) => {
    releaseSecondFull = resolve
  })

  const frameApi: PanelFrameApi = {
    locale: 'en',
    on() {
      return { dispose() {} }
    },
    plugin: {
      async request(name: string, input?: unknown) {
        if (name === 'pins.list') {
          const isLocal =
            input !== null &&
            typeof input === 'object' &&
            (input as { scope?: string }).scope === 'local'
          if (isLocal) {
            return {
              revision: 2,
              remotePending: true,
              pins: [
                {
                  ...remotePin,
                  label: 'Server',
                  workspaceName: 'Server',
                  projectName: 'Server',
                  hostLabel: 'remote-box',
                  availability: 'unverified',
                  pending: true
                }
              ]
            } as never
          }
          fullCall += 1
          if (fullCall === 1) {
            return {
              revision: 2,
              pins: [
                {
                  ...remotePin,
                  label: 'Remote Claude',
                  workspaceName: 'Server',
                  projectName: 'Server',
                  hostLabel: 'remote-box',
                  availability: 'unverified',
                  reason: 'truncated_lookup'
                }
              ]
            } as never
          }
          await secondFullGate
          return {
            revision: 2,
            pins: [
              {
                ...remotePin,
                label: 'Remote Claude',
                workspaceName: 'Server',
                projectName: 'Server',
                hostLabel: 'remote-box',
                availability: 'available',
                agentState: 'working'
              }
            ]
          } as never
        }
        if (name === 'pins.workspaces') {
          return { workspaces: [], truncated: false } as never
        }
        return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
      },
      on() {
        return { dispose() {} }
      }
    }
  }

  const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, frameApi, {
    document: fakeDoc as unknown as Document
  })
  await panel.ready

  // Initial full reply left the paired remote pin Unverified with guidance.
  const row0Before = root.findByTestId('pin-row-0')!
  assert.equal(row0Before.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'unverified')
  assert.ok(row0Before.textContent.includes('could not be verified'))

  // Trigger manual Refresh while the 2nd full pins.list reply is held:
  // the local reply arrives with pending:true and must suppress stale Unverified pill + guidance.
  const refreshPromise = panel.refresh()
  await waitFor(() => {
    const row0 = root.findByTestId('pin-row-0')
    return Boolean(row0 && row0.textContent.includes('Refreshing availability'))
  })
  const row0Pending = root.findByTestId('pin-row-0')!
  assert.ok(row0Pending.textContent.includes('Remote Claude'))
  assert.equal(row0Pending.findByTestId('pin-status-pill'), null)
  assert.equal(row0Pending.textContent.includes('could not be verified'), false)

  // Once the full lookup finishes, the live Working status pill renders cleanly.
  releaseSecondFull()
  await refreshPromise
  const row0After = root.findByTestId('pin-row-0')!
  assert.equal(row0After.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'working')
  assert.equal(row0After.textContent.includes('could not be verified'), false)

  panel.dispose()
})

test('failed or stale full pins.list clears pending on previously Unverified paired pins so settled guidance returns', async () => {
  const remotePin = {
    target: {
      kind: 'session' as const,
      hostId: 'runtime:env-remote-box',
      workspaceId: 'repo-srv::/home/dev/Server',
      agent: 'claude',
      sessionId: 'remote-t1'
    },
    snapshot: { workspaceName: 'Server', projectName: 'Server' }
  }

  for (const mode of ['timeout', 'stale-revision'] as const) {
    const fakeDoc = new FakeDocument()
    const root = fakeDoc.createElement('div')
    fakeDoc.body.appendChild(root)

    let fullCall = 0
    let releaseSecondFull!: () => void
    const secondFullGate = new Promise<void>((resolve) => {
      releaseSecondFull = resolve
    })

    const frameApi: PanelFrameApi = {
      locale: 'en',
      on() {
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          if (name === 'pins.list') {
            const isLocal =
              input !== null &&
              typeof input === 'object' &&
              (input as { scope?: string }).scope === 'local'
            if (isLocal) {
              return {
                revision: 2,
                remotePending: true,
                pins: [
                  {
                    ...remotePin,
                    label: 'Server',
                    workspaceName: 'Server',
                    projectName: 'Server',
                    hostLabel: 'remote-box',
                    availability: 'unverified',
                    pending: true
                  }
                ]
              } as never
            }
            fullCall += 1
            if (fullCall === 1) {
              return {
                revision: 2,
                pins: [
                  {
                    ...remotePin,
                    label: 'Remote Claude',
                    workspaceName: 'Server',
                    projectName: 'Server',
                    hostLabel: 'remote-box',
                    availability: 'unverified',
                    reason: 'truncated_lookup'
                  }
                ]
              } as never
            }
            await secondFullGate
            if (mode === 'timeout') {
              throw Object.assign(new Error('timed out'), { code: 'timeout' })
            }
            return {
              revision: 1,
              pins: []
            } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [], truncated: false } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }

    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, frameApi, {
      document: fakeDoc as unknown as Document
    })
    await panel.ready

    const refreshPromise = panel.refresh()
    await waitFor(() => {
      const row0 = root.findByTestId('pin-row-0')
      return Boolean(row0 && row0.textContent.includes('Refreshing availability'))
    })
    assert.equal(root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill'), null)

    // Non-success full settlement clears pending and restores the confirmed Unverified state + label.
    releaseSecondFull()
    await refreshPromise
    const settledRow = root.findByTestId('pin-row-0')!
    assert.equal(settledRow.textContent.includes('Refreshing availability'), false)
    assert.ok(settledRow.textContent.includes('Remote Claude'))
    assert.equal(settledRow.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'unverified')
    assert.ok(settledRow.textContent.includes('could not be verified'))

    panel.dispose()
  }
})

test('overlapping refreshes preserve cached Unverified display context across timeout or stale failure in card and Unpin dialog', async () => {
  const remotePin = {
    target: {
      kind: 'session' as const,
      hostId: 'runtime:env-remote-box',
      workspaceId: 'repo-srv::/home/dev/Server',
      agent: 'claude',
      sessionId: 'remote-t1'
    },
    snapshot: { workspaceName: 'Old name', projectName: 'Old project' }
  }

  for (const mode of ['timeout', 'stale-revision'] as const) {
    const fakeDoc = new FakeDocument()
    const root = fakeDoc.createElement('div')
    fakeDoc.body.appendChild(root)

    let fullCall = 0
    let releaseFullA!: () => void
    const gateFullA = new Promise<void>((resolve) => {
      releaseFullA = resolve
    })
    let releaseFullB!: () => void
    const gateFullB = new Promise<void>((resolve) => {
      releaseFullB = resolve
    })

    const frameApi: PanelFrameApi = {
      locale: 'en',
      on() {
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          if (name === 'pins.list') {
            const isLocal =
              input !== null &&
              typeof input === 'object' &&
              (input as { scope?: string }).scope === 'local'
            if (isLocal) {
              return {
                revision: 2,
                remotePending: true,
                pins: [
                  {
                    ...remotePin,
                    label: 'Old name',
                    workspaceName: 'Old name',
                    projectName: 'Old project',
                    hostLabel: 'runtime:env-remote-box',
                    availability: 'unverified',
                    pending: true
                  }
                ]
              } as never
            }
            fullCall += 1
            if (fullCall === 1) {
              return {
                revision: 2,
                pins: [
                  {
                    ...remotePin,
                    label: 'Remote Claude',
                    workspaceName: 'New name',
                    projectName: 'New project',
                    hostLabel: 'remote-box',
                    availability: 'unverified',
                    reason: 'truncated_lookup'
                  }
                ]
              } as never
            }
            if (fullCall === 2) {
              await gateFullA
              return {
                revision: 2,
                pins: [
                  {
                    ...remotePin,
                    label: 'Remote Claude',
                    workspaceName: 'New name',
                    projectName: 'New project',
                    hostLabel: 'remote-box',
                    availability: 'available',
                    agentState: 'done'
                  }
                ]
              } as never
            }
            await gateFullB
            if (mode === 'timeout') {
              throw Object.assign(new Error('timed out'), { code: 'timeout' })
            }
            return { revision: 1, pins: [] } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [], truncated: false } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }

    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, frameApi, {
      document: fakeDoc as unknown as Document
    })
    await panel.ready

    // Start Refresh A; wait for local reply to mark the cached Unverified row pending.
    const refreshA = panel.refresh()
    await waitFor(() => Boolean(root.findByTestId('pin-row-0')?.textContent.includes('Refreshing availability')))

    // Start overlapping Refresh B before A settles; B's local reply must preserve cached New name / remote-box.
    const refreshB = panel.refresh()
    await flushMicrotasks()
    const rowDuringB = root.findByTestId('pin-row-0')!
    assert.ok(rowDuringB.textContent.includes('New name'))
    assert.ok(rowDuringB.textContent.includes('remote-box'))
    assert.equal(rowDuringB.textContent.includes('Old name'), false)

    // B fails (timeout or stale revision); A settles late and is ignored by sequence guard.
    releaseFullB()
    await refreshB
    releaseFullA()
    await refreshA

    // Settled card and Unpin dialog still retain cached New name / remote-box and Unverified state.
    const settledRow = root.findByTestId('pin-row-0')!
    assert.equal(settledRow.textContent.includes('Refreshing availability'), false)
    assert.ok(settledRow.textContent.includes('Remote Claude'))
    assert.ok(settledRow.textContent.includes('New name'))
    assert.ok(settledRow.textContent.includes('remote-box'))
    assert.equal(settledRow.textContent.includes('Old name'), false)
    assert.equal(settledRow.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'unverified')

    const unpinBtn = settledRow.findAll(isUnpinButton)[0]!
    unpinBtn.click()
    const dialog = root.findByTestId('unpin-dialog')!
    assert.ok(dialog.open)
    const dialogItemText = dialog.findAll((el) => el.tagName === 'LI')[0]!.textContent
    assert.ok(dialogItemText.includes('Remote Claude'))
    assert.ok(dialogItemText.includes('New name'))
    assert.ok(dialogItemText.includes('remote-box'))
    assert.equal(dialogItemText.includes('Old name'), false)

    panel.dispose()
  }
})

test('agent.status.changed patches local session pins, lastFullPins, and candidates in memory with zero polling and filters generic/path titles', async () => {
  const harness = createPanelHarness({
    initialPins: {
      version: 1,
      revision: 2,
      pins: [
        {
          target: {
            kind: 'session',
            hostId: 'local',
            workspaceId: 'ws-alpha',
            agent: 'claude',
            sessionId: 'sess-alpha-001'
          },
          snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' }
        },
        {
          target: {
            kind: 'session',
            hostId: 'runtime:env-remote-box',
            workspaceId: 'repo-srv::/home/dev/Server',
            agent: 'claude',
            sessionId: 'remote-t1'
          },
          snapshot: { workspaceName: 'Server', projectName: 'Server' }
        }
      ]
    }
  })

  // Also offer a second unpinned local session in ws-alpha so Quick Pin and Browse candidate patching is exercised.
  harness.liveAgents.push({
    terminalId: 'term-a2',
    title: 'Second session',
    agent: 'codex',
    state: 'working',
    stateStartedAt: 1_700_000_000_000,
    sessionId: 'sess-alpha-002'
  })

  const { worker, panel, root } = await harness.mount()
  root.findByTestId('section-toggle-quickPin')!.click()
  root.findByTestId('section-toggle-browse')!.click()
  const wsSelect = root.findByTestId('workspace-select')!
  wsSelect.value = JSON.stringify(['local', 'ws-alpha'])
  wsSelect.dispatch('change')
  await waitFor(() => harness.panelIdle())

  const shellEl = root.findByTestId('global-pins-root')!
  const requestsBefore = harness.panelRequests.length

  // 1. Live push updates pin status + non-generic title (with HTML characters rendered safely via textContent) with ZERO RPC calls.
  const xssTitle = 'Release <img src=x> prep'
  harness.emitFrameEvent('agent.status.changed', {
    workspaceId: 'ws-alpha',
    workspaceListId: 'ws-alpha',
    paneKey: 'pane-1',
    terminalId: 'term-a1',
    sessionId: 'sess-alpha-001',
    title: `  ${xssTitle}  `,
    state: 'done',
    receivedAt: Date.now()
  })
  assert.equal(harness.panelRequests.length, requestsBefore, 'zero polling or extra RPC calls')
  const row0 = root.findByTestId('pin-row-0')!
  assert.equal(row0.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'done')
  assert.ok(row0.textContent.includes(xssTitle))

  // 2. Generic harness/shell placeholder titles, raw or wrapped file paths, and full IDs/UUIDs must not replace the pin label, while state still updates.
  for (const ignoredTitle of [
    'claude',
    'Claude.EXE',
    'bash',
    'pwsh',
    'terminal',
    '/Users/dev/project/app.ts',
    'C:\\repo\\src',
    'Check "/Users/dev/project"',
    'Inspect path="/Users/dev/project"',
    'Inspect (C:\\repo\\src\\panel.ts)',
    'sess-alpha-001',
    '[sess-alpha-001]',
    'term-a1',
    'pane-1',
    '123e4567-e89b-12d3-a456-426614174000'
  ]) {
    harness.emitFrameEvent('agent.status.changed', {
      workspaceId: 'ws-alpha',
      workspaceListId: 'ws-alpha',
      paneKey: 'pane-1',
      terminalId: 'term-a1',
      sessionId: 'sess-alpha-001',
      title: ignoredTitle,
      state: 'waiting',
      receivedAt: Date.now()
    })
  }
  assert.equal(root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'waiting')
  assert.ok(root.findByTestId('pin-row-0')!.textContent.includes(xssTitle))

  // 3. No-op push (same state, no valid title change) must NOT trigger a redundant render.
  const rendersBeforeNoOp = shellEl.replaceChildrenCount
  harness.emitFrameEvent('agent.status.changed', {
    workspaceId: 'ws-alpha',
    workspaceListId: 'ws-alpha',
    paneKey: 'pane-1',
    sessionId: 'sess-alpha-001',
    title: 'claude',
    state: 'waiting',
    receivedAt: Date.now()
  })
  assert.equal(shellEl.replaceChildrenCount, rendersBeforeNoOp)

  // 4. Invalid state payloads are ignored cleanly without rendering.
  harness.emitFrameEvent('agent.status.changed', {
    workspaceId: 'ws-alpha',
    workspaceListId: 'ws-alpha',
    paneKey: 'pane-1',
    sessionId: 'sess-alpha-001',
    state: 'invalid_state' as never,
    receivedAt: Date.now()
  })
  assert.equal(shellEl.replaceChildrenCount, rendersBeforeNoOp)

  // 5. Paired remote pins (runtime:*) must NEVER be patched by local agent.status.changed events.
  harness.emitFrameEvent('agent.status.changed', {
    workspaceId: 'repo-srv::/home/dev/Server',
    paneKey: 'pane-r1',
    sessionId: 'remote-t1',
    title: 'Spoofed Remote',
    state: 'blocked',
    receivedAt: Date.now()
  })
  const row1 = root.findByTestId('pin-row-1')!
  assert.equal(row1.textContent.includes('Spoofed Remote'), false)
  assert.equal(row1.findByTestId('pin-status-pill'), null)

  // 6. Matching session candidates in Quick Pin and Browse also update live in memory.
  harness.emitFrameEvent('agent.status.changed', {
    workspaceId: 'ws-alpha',
    workspaceListId: 'ws-alpha',
    paneKey: 'pane-2',
    terminalId: 'term-a2',
    sessionId: 'sess-alpha-002',
    title: 'Codex triage',
    state: 'blocked',
    receivedAt: Date.now()
  })
  assert.equal(harness.panelRequests.length, requestsBefore)
  const quickSection = root.findByTestId('quick-pin-section')!
  assert.ok(quickSection.textContent.includes('Codex triage'))
  const quickStatus = (label: string) =>
    quickSection
      .findAll((el) => el.className === 'gp-quick-row')
      .find((el) => el.textContent.includes(label))!
      .findByTestId('pin-status-pill')
      ?.getAttribute('data-status')
  assert.equal(quickStatus('Codex triage'), 'blocked')
  assert.equal(quickStatus(xssTitle), 'waiting', 'the pinned current-workspace row stays live')
  const candSelect = root.findByTestId('candidate-select')!
  assert.ok(candSelect.textContent.includes('Codex triage'))
  assert.ok(candSelect.textContent.includes('Blocked'))

  // 7. Verified terminalId mapping (when later push omits sessionId) enforces workspace consistency and mirrors into lastFullPins.
  const customDoc = new FakeDocument()
  const customRoot = customDoc.createElement('div')
  customDoc.body.appendChild(customRoot)
  const customHandlers: {
    onStatus?: (payload: FrameEvents['agent.status.changed']) => void
    onWorkspace?: (payload: FrameEvents['workspace.changed']) => void
  } = {}
  const customApi: PanelFrameApi = {
    locale: 'en',
    on(event, handler) {
      if (event === 'agent.status.changed') {
        customHandlers.onStatus = handler as (payload: FrameEvents['agent.status.changed']) => void
      } else if (event === 'workspace.changed') {
        customHandlers.onWorkspace = handler as (payload: FrameEvents['workspace.changed']) => void
      }
      return { dispose() {} }
    },
    plugin: {
      async request(name: string) {
        if (name === 'pins.list') {
          return {
            revision: 1,
            pins: [
              {
                target: {
                  kind: 'session',
                  hostId: 'local',
                  workspaceId: 'ws-alpha',
                  agent: 'claude',
                  sessionId: 'sess-alpha-001'
                },
                snapshot: { workspaceName: 'alpha-main' },
                label: 'Initial',
                workspaceName: 'alpha-main',
                availability: 'available',
                agentState: 'working'
              },
              {
                target: {
                  kind: 'session',
                  hostId: 'local',
                  workspaceId: 'ws-beta',
                  agent: 'claude',
                  sessionId: 'sess-alpha-001'
                },
                snapshot: { workspaceName: 'beta-main' },
                label: 'Beta Initial',
                workspaceName: 'beta-main',
                availability: 'available',
                agentState: 'working'
              }
            ]
          } as never
        }
        if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
        return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
      },
      on() {
        return { dispose() {} }
      }
    }
  }
  const customPanel = mountGlobalPinsPanel(customRoot as unknown as HTMLElement, customApi, {
    document: customDoc as unknown as Document
  })
  await customPanel.ready
  assert.ok(customHandlers.onStatus)

  // 7a. Ambiguous match (two workspaces share sessionId, payload omits workspaceId) updates neither pin.
  customHandlers.onStatus({
    workspaceId: null,
    paneKey: 'p-ambig',
    sessionId: 'sess-alpha-001',
    state: 'blocked',
    receivedAt: Date.now()
  })
  assert.equal(customRoot.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'working')
  assert.equal(customRoot.findByTestId('pin-row-1')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'working')

  // 7b. Workspace-scoped match (workspaceListId preferred over workspaceId) updates only ws-alpha and records terminalId -> sessionId.
  customHandlers.onStatus({
    workspaceId: 'ws-beta',
    workspaceListId: 'ws-alpha',
    paneKey: 'p-pair',
    terminalId: 'term-a1',
    sessionId: 'sess-alpha-001',
    state: 'waiting',
    receivedAt: Date.now()
  })
  assert.equal(customRoot.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'waiting')
  assert.equal(customRoot.findByTestId('pin-row-1')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'working')

  // 7c. Unmapped terminalId without sessionId does not match (never conflates terminalId with sessionId).
  customHandlers.onStatus({
    workspaceId: 'ws-alpha',
    workspaceListId: 'ws-alpha',
    paneKey: 'p-unmapped',
    terminalId: 'sess-alpha-001',
    state: 'blocked',
    receivedAt: Date.now()
  })
  assert.equal(customRoot.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'waiting')

  // 7d. Mapped terminalId with mismatched workspace does not match.
  customHandlers.onStatus({
    workspaceId: 'ws-beta',
    workspaceListId: 'ws-beta',
    paneKey: 'p-other',
    terminalId: 'term-a1',
    state: 'done',
    receivedAt: Date.now()
  })
  assert.equal(customRoot.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'waiting')
  assert.equal(customRoot.findByTestId('pin-row-1')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'working')

  // 7e. Mapped terminalId with matching workspaceListId resolves to sess-alpha-001 and mirrors into lastFullPins.
  customHandlers.onStatus({
    workspaceId: 'internal-id',
    workspaceListId: 'ws-alpha',
    paneKey: 'p-match',
    terminalId: 'term-a1',
    title: 'Live terminal title',
    state: 'done',
    receivedAt: Date.now()
  })
  assert.equal(customRoot.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'done')
  assert.ok(customRoot.findByTestId('pin-row-0')!.textContent.includes('Live terminal title'))
  assert.equal(customRoot.findByTestId('pin-row-1')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'working')

  // Overlapping local-scope reply marking this row pending must not revert live state/label from lastFullPins.
  let releaseCustomFull!: () => void
  const customFullGate = new Promise<void>((resolve) => {
    releaseCustomFull = resolve
  })
  const origRequest = customApi.plugin.request
  customApi.plugin.request = (async (name: string, input?: unknown) => {
    if (name === 'pins.list') {
      const isLocal =
        input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
      if (isLocal) {
        return {
          revision: 1,
          pins: [
            {
              target: {
                kind: 'session',
                hostId: 'local',
                workspaceId: 'ws-alpha',
                agent: 'claude',
                sessionId: 'sess-alpha-001'
              },
              snapshot: { workspaceName: 'alpha-main' },
              label: 'Stale',
              workspaceName: 'alpha-main',
              availability: 'available',
              agentState: 'working',
              pending: true
            }
          ]
        } as never
      }
      await customFullGate
      return {
        revision: 1,
        pins: [
          {
            target: {
              kind: 'session',
              hostId: 'local',
              workspaceId: 'ws-alpha',
              agent: 'claude',
              sessionId: 'sess-alpha-001'
            },
            snapshot: { workspaceName: 'alpha-main' },
            label: 'Live terminal title',
            workspaceName: 'alpha-main',
            availability: 'available',
            agentState: 'done'
          }
        ]
      } as never
    }
    return origRequest(name as never, input as never)
  }) as typeof customApi.plugin.request
  const customRefresh = customPanel.refresh()
  await flushMicrotasks()
  assert.equal(customRoot.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'done')
  assert.ok(customRoot.findByTestId('pin-row-0')!.textContent.includes('Live terminal title'))
  releaseCustomFull()
  await customRefresh

  // 7f. Closing term-a1 in workspace.changed prunes its liveTerminalSessions mapping.
  customHandlers.onWorkspace?.({
    context: {
      workspaceId: 'ws-alpha',
      branch: 'main',
      displayName: 'alpha-main',
      terminals: [{ id: 'term-a1', title: 'claude' }]
    }
  })
  customHandlers.onWorkspace?.({
    context: {
      workspaceId: 'ws-alpha',
      branch: 'main',
      displayName: 'alpha-main',
      terminals: []
    }
  })
  customHandlers.onStatus({
    workspaceId: 'ws-alpha',
    workspaceListId: 'ws-alpha',
    paneKey: 'p-after-close',
    terminalId: 'term-a1',
    state: 'blocked',
    receivedAt: Date.now()
  })
  assert.equal(customRoot.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'done')
  customPanel.dispose()

  // 8. Disposed panel ignores late events.
  panel.dispose()
  const rendersAfterDispose = shellEl.replaceChildrenCount
  harness.emitFrameEvent('agent.status.changed', {
    workspaceId: 'ws-alpha',
    paneKey: 'pane-1',
    sessionId: 'sess-alpha-001',
    state: 'done',
    receivedAt: Date.now()
  })
  assert.equal(shellEl.replaceChildrenCount, rendersAfterDispose)
  await worker.deactivate()
})

test('same-workspace workspace.changed refreshes saved pins even when paneTitle appears unchanged, while keeping initial/switch/null guarantees', async () => {
  let agentTitle = 'Initial session'
  const harness = createPanelHarness({
    initialPins: {
      version: 1,
      revision: 2,
      pins: [
        {
          target: {
            kind: 'session',
            hostId: 'local',
            workspaceId: 'ws-alpha',
            agent: 'claude',
            sessionId: 'sess-alpha-001'
          },
          snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' }
        }
      ]
    }
  })
  harness.lookup.deltaWorkspace = true
  harness.liveAgents[0]!.title = agentTitle

  const { worker, panel, root } = await harness.mount()
  const pinsListCount = () =>
    harness.panelRequests.filter((r) => r.name === 'pins.list' && r.input === undefined).length

  // Initial workspace.changed on subscribe must NOT trigger duplicate fetchPins.
  const countBeforeInitialEvent = pinsListCount()
  harness.emitFrameEvent('workspace.changed', { context: harness.focusContext('ws-alpha') })
  await waitFor(() => harness.panelIdle())
  assert.equal(pinsListCount(), countBeforeInitialEvent)

  // Select ws-alpha in Browse so we also confirm Browse candidates refresh on same-workspace rename.
  root.findByTestId('section-toggle-browse')!.click()
  const wsSelect = root.findByTestId('workspace-select')!
  wsSelect.value = JSON.stringify(['local', 'ws-alpha'])
  wsSelect.dispatch('change')
  await waitFor(() => harness.panelIdle())
  const candidatesBefore = harness.panelRequests.filter((r) => r.name === 'pins.candidates').length

  // Same-workspace workspace.changed with UNCHANGED context.terminals titles (stale paneTitle),
  // while agents.list now has the renamed title -> refreshes saved pins and Browse candidates.
  agentTitle = 'Renamed desktop tab'
  harness.liveAgents[0]!.title = agentTitle
  harness.emitFrameEvent('workspace.changed', { context: harness.focusContext('ws-alpha') })
  await waitFor(
    () =>
      harness.panelIdle() &&
      root.findByTestId('pin-row-0')!.textContent.includes('Renamed desktop tab')
  )
  assert.ok(pinsListCount() > countBeforeInitialEvent)
  assert.ok(harness.panelRequests.filter((r) => r.name === 'pins.candidates').length > candidatesBefore)

  // Adding a new terminal in the same workspace also refreshes saved pins.
  const countBeforeAdd = pinsListCount()
  harness.liveTerminals.push({ id: 'term-a3', title: 'new watcher' })
  harness.emitFrameEvent('workspace.changed', { context: harness.focusContext('ws-alpha') })
  await waitFor(() => harness.panelIdle())
  assert.ok(pinsListCount() > countBeforeAdd)

  // Switching to a different workspace still clears focused candidates immediately, and null clears focused workspace.
  root.findByTestId('section-toggle-quickPin')!.click()
  assert.ok(quickPinButtons(root).length > 0)
  const releaseBridge = harness.holdBridge()
  harness.lookup.focusedWorkspaceId = 'ws-delta'
  harness.emitFrameEvent('workspace.changed', { context: harness.focusContext('ws-delta') })
  assert.equal(quickPinButtons(root).length, 0)
  releaseBridge()
  await waitFor(() => harness.panelIdle())

  harness.emitFrameEvent('workspace.changed', { context: null })
  assert.ok(sectionText(root, 'quick-pin-section').includes('No workspace is currently focused'))

  panel.dispose()
  await worker.deactivate()
})

test('refresh causes zero layout-shifting loading rows after initial load, shows busy Refresh button + live-status, preserves Browse dropdowns and scroll offsets', async () => {
  const harness = createPanelHarness({ initialPins: MIXED_PINS })
  harness.lookup.deltaWorkspace = true
  const { worker, panel, root } = await harness.mount()

  // Expand Browse and load candidates for ws-alpha.
  root.findByTestId('section-toggle-browse')!.click()
  const wsSelect = root.findByTestId('workspace-select')!
  wsSelect.value = JSON.stringify(['local', 'ws-alpha'])
  wsSelect.dispatch('change')
  await waitFor(() => harness.panelIdle() && root.findByTestId('candidate-select') !== null)

  // Capture scroll offsets across scrollingElement/documentElement/body/root/shellEl and simulate browser reset on replaceChildren.
  const shellEl = root.findByTestId('global-pins-root')!
  harness.fakeDoc.documentElement.scrollTop = 180
  harness.fakeDoc.documentElement.scrollLeft = 12
  harness.fakeDoc.body.scrollTop = 95
  root.scrollTop = 64
  shellEl.scrollTop = 140
  shellEl.scrollLeft = 8
  shellEl.resetScrollOnReplace = [
    harness.fakeDoc.documentElement,
    harness.fakeDoc.body,
    root,
    shellEl
  ]

  // Hold paired bridge and trigger manual Refresh after initial load.
  const release = harness.holdBridge()
  const refreshPromise = panel.refresh()
  await flushMicrotasks()

  // 1. No height-shifting .gp-loading-row anywhere in Pinned (including settled paired remote pin) or Browse!
  const pinnedLoadingRows = root
    .findByTestId('pinned-section')!
    .findAll((el) => el.className.includes('gp-loading-row'))
  assert.equal(pinnedLoadingRows.length, 0, 'no loading row above pinned list or inside settled paired remote card')
  const browseLoadingRows = root
    .findByTestId('browse-section')!
    .findAll((el) => el.className.includes('gp-loading-row'))
  assert.equal(browseLoadingRows.length, 0, 'no loading row above loaded workspaces or already-loaded candidates')

  // 2. Refresh button shows aria-busy, .gp-refresh-busy, and inline spinner; live-status announces refreshing.
  const refreshBtn = root.findByTestId('refresh-btn')!
  assert.equal(refreshBtn.getAttribute('aria-busy'), 'true')
  assert.ok(refreshBtn.className.includes('gp-refresh-busy'))
  assert.equal(refreshBtn.findAll((el) => el.className.includes('gp-spinner')).length, 1)
  assert.ok(root.findByTestId('live-status')!.textContent.includes('Refreshing availability'))

  // 3. Browse workspace and candidate dropdowns stay rendered during refresh (no collapse/snap flicker).
  assert.ok(root.findByTestId('workspace-select'))
  assert.ok(root.findByTestId('candidate-select'))

  // 4. Scroll offsets were restored immediately after shellEl.replaceChildren.
  assert.equal(harness.fakeDoc.documentElement.scrollTop, 180)
  assert.equal(harness.fakeDoc.documentElement.scrollLeft, 12)
  assert.equal(harness.fakeDoc.body.scrollTop, 95)
  assert.equal(root.scrollTop, 64)
  assert.equal(shellEl.scrollTop, 140)
  assert.equal(shellEl.scrollLeft, 8)

  release()
  await refreshPromise
  await waitFor(() => harness.panelIdle())

  // Busy state clears after refresh completes, while scroll stays preserved.
  const settledRefreshBtn = root.findByTestId('refresh-btn')!
  assert.equal(settledRefreshBtn.getAttribute('aria-busy'), null)
  assert.equal(settledRefreshBtn.className.includes('gp-refresh-busy'), false)
  assert.equal(settledRefreshBtn.findAll((el) => el.className.includes('gp-spinner')).length, 0)
  assert.equal(harness.fakeDoc.documentElement.scrollTop, 180)
  assert.equal(shellEl.scrollTop, 140)

  // 5. Switching to a newly selected workspace (ws-delta) that has not loaded candidates yet DOES show loading.candidates while in flight.
  const wsSelectAfter = root.findByTestId('workspace-select')!
  wsSelectAfter.value = JSON.stringify(['local', 'ws-delta'])
  wsSelectAfter.dispatch('change')
  const deltaBrowseText = sectionText(root, 'browse-section')
  assert.ok(deltaBrowseText.includes('Loading live targets'))
  await waitFor(() => harness.panelIdle())

  // 6. Reduced-motion CSS rule still covers .gp-spinner (including inline .gp-btn-spinner).
  const styleText = harness.fakeDoc.querySelector('style[data-global-pins-style="true"]')!.textContent
  assert.ok(styleText.includes('.gp-refresh-busy'))
  assert.ok(styleText.includes('.gp-btn-spinner'))
  assert.ok(styleText.includes('@media (prefers-reduced-motion: reduce)'))

  panel.dispose()
  await worker.deactivate()
})

test('handleFocus passes explicit timeoutMs: 30_000 on pins.focus requests', async () => {
  assert.equal(FOCUS_REQUEST_TIMEOUT_MS, 30_000)

  const harness = createPanelHarness({ initialPins: MIXED_PINS })
  const { worker, panel, root } = await harness.mount()

  const localRow = pinRows(root).find((row) => row.textContent.includes('dev server'))!
  const jumpBtn = localRow.findAll(isJumpButton)[0]!
  jumpBtn.click()

  await waitFor(() => harness.panelRequests.some((r) => r.name === 'pins.focus') && harness.panelIdle())
  const focusReq = harness.panelRequests.find((r) => r.name === 'pins.focus')!
  const opts = focusReq.options as { signal?: AbortSignal; timeoutMs?: number } | undefined
  assert.ok(opts)
  assert.equal(opts.timeoutMs, 30_000)
  assert.ok(opts.signal instanceof AbortSignal)

  panel.dispose()
  await worker.deactivate()
})

test('live push survives older in-flight replies, respects manual tab renames, disambiguates colliding candidates, and preserves focus & live-status node', async () => {
  const fakeDoc = new FakeDocument()
  const root = fakeDoc.createElement('div')
  fakeDoc.body.appendChild(root)

  const handlers: {
    onStatus?: (payload: FrameEvents['agent.status.changed']) => void
    onWorkspace?: (payload: FrameEvents['workspace.changed']) => void
  } = {}

  const gates: {
    pinsFull?: () => void
    focusedFull?: () => void
    candidates?: () => void
    workspacesFull?: () => void
  } = {}
  const releaseGate = (key: keyof typeof gates): void => {
    const fn = gates[key]
    gates[key] = undefined
    fn?.()
  }
  let holdPinsFull = false
  let holdFocusedFull = false
  let holdCandidates = false
  let holdWorkspacesFull = true

  const wsAlpha = {
    hostId: 'local',
    workspaceId: 'ws-alpha',
    workspaceName: 'alpha-main',
    projectName: 'CoreApp'
  }
  const staleSessionPin = {
    target: {
      kind: 'session' as const,
      hostId: 'local',
      workspaceId: 'ws-alpha',
      agent: 'claude',
      sessionId: 'sess-alpha-001'
    },
    snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' },
    label: 'Auth refactor',
    workspaceName: 'alpha-main',
    projectName: 'CoreApp',
    availability: 'available' as const,
    agentState: 'working' as const
  }
  const candA = {
    kind: 'session' as const,
    target: {
      kind: 'session' as const,
      hostId: 'local',
      workspaceId: 'ws-alpha',
      agent: 'codex',
      sessionId: 'sess-c1-aaaa'
    },
    label: 'Triage A',
    disambiguator: 'aaaa',
    alreadyPinned: false,
    agentState: 'working' as const
  }
  const candB = {
    kind: 'session' as const,
    target: {
      kind: 'session' as const,
      hostId: 'local',
      workspaceId: 'ws-alpha',
      agent: 'codex',
      sessionId: 'sess-c2-bbbb'
    },
    label: 'Shared Task',
    disambiguator: 'bbbb',
    alreadyPinned: false,
    agentState: 'working' as const
  }

  let currentPinLabel = 'Auth refactor'
  let includeConfirmedGone = false

  const frameApi: PanelFrameApi = {
    locale: 'en',
    on(event, handler) {
      if (event === 'agent.status.changed') {
        handlers.onStatus = handler as (payload: FrameEvents['agent.status.changed']) => void
      } else if (event === 'workspace.changed') {
        handlers.onWorkspace = handler as (payload: FrameEvents['workspace.changed']) => void
      }
      return { dispose() {} }
    },
    plugin: {
      async request(name: string, input?: unknown) {
        const isLocal =
          input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
        if (name === 'pins.list') {
          if (isLocal) {
            return {
              revision: 2,
              pins: [{ ...staleSessionPin, label: currentPinLabel }]
            } as never
          }
          if (holdPinsFull) {
            holdPinsFull = false
            await new Promise<void>((resolve) => {
              gates.pinsFull = resolve
            })
          }
          return {
            revision: 2,
            pins: [
              { ...staleSessionPin, label: currentPinLabel },
              ...(includeConfirmedGone
                ? [
                    {
                      target: {
                        kind: 'terminal' as const,
                        hostId: 'local',
                        workspaceId: 'ws-alpha',
                        terminalId: 'term-gone'
                      },
                      snapshot: { workspaceName: 'alpha-main' },
                      label: 'Closed shell',
                      workspaceName: 'alpha-main',
                      availability: 'unavailable' as const,
                      confirmedGone: true
                    }
                  ]
                : [])
            ]
          } as never
        }
        if (name === 'pins.workspaces') {
          if (isLocal) {
            return { workspaces: [wsAlpha], truncated: false } as never
          }
          if (holdWorkspacesFull) {
            holdWorkspacesFull = false
            await new Promise<void>((resolve) => {
              gates.workspacesFull = resolve
            })
          }
          return { workspaces: [wsAlpha], truncated: false } as never
        }
        if (name === 'pins.focused') {
          if (isLocal) {
            return {
              workspace: wsAlpha,
              candidates: [candA, candB],
              truncated: false,
              sessionsSupported: true
            } as never
          }
          if (holdFocusedFull) {
            holdFocusedFull = false
            await new Promise<void>((resolve) => {
              gates.focusedFull = resolve
            })
          }
          return {
            workspace: wsAlpha,
            candidates: [candA, candB],
            truncated: false,
            sessionsSupported: true
          } as never
        }
        if (name === 'pins.candidates') {
          if (holdCandidates) {
            holdCandidates = false
            await new Promise<void>((resolve) => {
              gates.candidates = resolve
            })
          }
          return {
            candidates: [candA, candB],
            truncated: false,
            sessionsSupported: true
          } as never
        }
        return { focused: true } as never
      },
      on() {
        return { dispose() {} }
      }
    }
  }

  const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, frameApi, {
    document: fakeDoc as unknown as Document
  })
  await flushMicrotasks()

  // R1.F9: live-status is mounted once outside shellEl and stays the exact same DOM node across all renders.
  const initialLiveStatusEl = root.findByTestId('live-status')!
  assert.ok(initialLiveStatusEl)
  assert.equal(root.findByTestId('global-pins-root')!.contains(initialLiveStatusEl), false)

  // R1.F8 (part 1): Initial local-only workspaces show zero-height-shift inline partial indicator inside label + aria-busy on select, no .gp-loading-row.
  root.findByTestId('section-toggle-browse')!.click()
  await flushMicrotasks()
  assert.ok(root.findByTestId('workspaces-partial-status'))
  assert.equal(root.findByTestId('workspace-select')!.getAttribute('aria-busy'), 'true')
  assert.equal(root.findByTestId('refresh-btn')!.getAttribute('aria-busy'), 'true')
  assert.equal(
    root.findByTestId('browse-section')!.findAll((el) => el.className.includes('gp-loading-row')).length,
    0
  )
  releaseGate('workspacesFull')
  await panel.ready
  assert.equal(root.findByTestId('workspaces-partial-status'), null)
  assert.equal(root.findByTestId('workspace-select')!.getAttribute('aria-busy'), null)

  // Initial workspace.changed on subscribe seeds lastFocusedTerminals without issuing a duplicate pins.list.
  handlers.onWorkspace!({
    context: {
      workspaceId: 'ws-alpha',
      branch: 'main',
      displayName: 'alpha-main',
      terminals: [{ id: 'term-a1', title: 'claude' }]
    }
  })
  await flushMicrotasks()

  // Select ws-alpha in Browse and expand Quick Pin.
  root.findByTestId('section-toggle-quickPin')!.click()
  const wsSelect = root.findByTestId('workspace-select')!
  wsSelect.value = JSON.stringify(['local', 'ws-alpha'])
  wsSelect.dispatch('change')
  await flushMicrotasks()

  // R1.F10: Focus Browse candidate-select and confirm passive agent.status.changed push keeps keyboard focus attached to live control.
  const candSelectBefore = root.findByTestId('candidate-select')!
  candSelectBefore.focus()
  assert.equal(fakeDoc.activeElement, candSelectBefore)

  // R1.F3 + R1.F8 (part 2): Start manual refresh where pins.list, pins.focused, pins.candidates, and pins.workspaces are all in flight.
  holdPinsFull = true
  holdFocusedFull = true
  holdCandidates = true
  holdWorkspacesFull = true
  const refreshPromise = panel.refresh()
  await flushMicrotasks()

  // While requests started BEFORE push are in flight, emit newer agent.status.changed for both pin and candidate.
  handlers.onStatus!({
    workspaceId: 'ws-alpha',
    workspaceListId: 'ws-alpha',
    paneKey: 'pane-1',
    terminalId: 'term-a1',
    sessionId: 'sess-alpha-001',
    title: 'Fresh Pushed Pin',
    state: 'done',
    receivedAt: Date.now()
  })
  handlers.onStatus!({
    workspaceId: 'ws-alpha',
    workspaceListId: 'ws-alpha',
    paneKey: 'pane-c1',
    terminalId: 'term-c1',
    sessionId: 'sess-c1-aaaa',
    title: 'Shared Task',
    state: 'blocked',
    receivedAt: Date.now()
  })

  // Release pins.list, pins.focused, pins.candidates while pins.workspaces is STILL held.
  releaseGate('pinsFull')
  releaseGate('focusedFull')
  releaseGate('candidates')
  await flushMicrotasks()

  // R1.F8: Refresh button MUST remain busy while pins.workspaces is still in flight!
  assert.equal(root.findByTestId('refresh-btn')!.getAttribute('aria-busy'), 'true')
  releaseGate('workspacesFull')
  await refreshPromise

  // Busy clears once all refresh jobs settle.
  assert.equal(root.findByTestId('refresh-btn')!.getAttribute('aria-busy'), null)

  // R1.F3: Older in-flight replies MUST NOT revert the newer live pushed state or title on pins or candidates!
  assert.equal(root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'done')
  assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Fresh Pushed Pin'))
  assert.equal(root.findByTestId('quick-pin-section')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'blocked')

  // R1.F6: Live rename collision ('Shared Task' on both candA and candB) disambiguates Quick Pin, Browse options, and pinSelectedBtn aria-label.
  const quickText = sectionText(root, 'quick-pin-section')
  assert.ok(quickText.includes('Shared Task (aaaa)'))
  assert.ok(quickText.includes('Shared Task (bbbb)'))
  const candSelectAfter = root.findByTestId('candidate-select')!
  assert.ok(candSelectAfter.textContent.includes('Shared Task (aaaa)'))
  assert.ok(candSelectAfter.textContent.includes('Shared Task (bbbb)'))
  // R1.F10: Focus remained attached to the live candidate-select across renders!
  assert.equal(fakeDoc.activeElement, candSelectAfter)
  assert.equal(root.contains(candSelectAfter), true)

  candSelectAfter.value = JSON.stringify(['session', 'local', 'ws-alpha', 'codex', 'sess-c1-aaaa'])
  candSelectAfter.dispatch('change')
  assert.ok(root.findByTestId('pin-selected-btn')!.getAttribute('aria-label')!.includes('Shared Task (aaaa)'))

  // R1.F4: Manual terminal tab rename is NOT overwritten by stale agent.status.changed payload.title (while state still updates).
  currentPinLabel = 'Manual Custom Tab'
  handlers.onWorkspace!({
    context: {
      workspaceId: 'ws-alpha',
      branch: 'main',
      displayName: 'alpha-main',
      terminals: [{ id: 'term-a1', title: 'Manual Custom Tab' }]
    }
  })
  await flushMicrotasks()
  handlers.onStatus!({
    workspaceId: 'ws-alpha',
    workspaceListId: 'ws-alpha',
    paneKey: 'pane-1',
    terminalId: 'term-a1',
    sessionId: 'sess-alpha-001',
    title: 'Stale Agent Auto Title',
    state: 'waiting',
    receivedAt: Date.now()
  })
  assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Manual Custom Tab'))
  assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Stale Agent Auto Title'), false)
  assert.equal(root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'waiting')

  // R1.F10: Focus on Jump button survives push render, and does NOT steal focus when document is blurred.
  const jumpBtnBefore = root
    .findByTestId('pin-row-0')!
    .findAll(isJumpButton)[0]!
  jumpBtnBefore.focus()
  handlers.onStatus!({
    workspaceId: 'ws-alpha',
    workspaceListId: 'ws-alpha',
    paneKey: 'pane-1',
    terminalId: 'term-a1',
    sessionId: 'sess-alpha-001',
    state: 'working',
    receivedAt: Date.now()
  })
  const jumpBtnAfter = root
    .findByTestId('pin-row-0')!
    .findAll(isJumpButton)[0]!
  assert.equal(fakeDoc.activeElement, jumpBtnAfter)

  const hostInput = new FakeElement('input')
  focusedElement = hostInput
  fakeDoc.focused = false
  handlers.onStatus!({
    workspaceId: 'ws-alpha',
    workspaceListId: 'ws-alpha',
    paneKey: 'pane-1',
    terminalId: 'term-a1',
    sessionId: 'sess-alpha-001',
    state: 'done',
    receivedAt: Date.now()
  })
  assert.equal(focusedElement, hostInput)
  fakeDoc.focused = true

  // R1.F7: Manual Refresh confirmedGone prune dialog survives a superseding same-workspace workspace.changed pins.list round.
  includeConfirmedGone = true
  holdPinsFull = true
  const refreshWithGone = panel.refresh()
  await flushMicrotasks()
  // Superseding same-workspace event starts a newer pins.list while manual refresh is still held.
  handlers.onWorkspace!({
    context: {
      workspaceId: 'ws-alpha',
      branch: 'main',
      displayName: 'alpha-main',
      terminals: [{ id: 'term-a1', title: 'Manual Custom Tab' }]
    }
  })
  await flushMicrotasks()
  releaseGate('pinsFull')
  await refreshWithGone
  await flushMicrotasks()
  assert.ok(root.findByTestId('prune-dialog')?.open, 'confirmedGone prune dialog still opens after superseding workspace.changed')
  root.findByTestId('prune-keep-btn')!.click()
  await flushMicrotasks()

  // R1.F9: live-status element identity remained unchanged across the entire lifecycle.
  assert.equal(root.findByTestId('live-status'), initialLiveStatusEl)

  panel.dispose()
})

test('Round-2 regression probes: pre-load ambiguity, terminal move invalidation, same-turn prune race, post-switch/session-only manual tab, suffix-colliding candidates, banner focus, delimited workspace refresh, bounded caches, state-only title seq, and one-shot reorder live text', async () => {
  // Probe 1 (R1.F1): Push before initial load must NOT relabel two different agents sharing workspace + sessionId.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { pins?: () => void } = {}
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list' && !isLocal) {
            await new Promise<void>((resolve) => {
              gates.pins = resolve
            })
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-alpha', agent: 'claude', sessionId: 'shared-s1' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Claude Original',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                },
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-alpha', agent: 'codex', sessionId: 'shared-s1' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Codex Original',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.list') return { revision: 0, pins: [] } as never
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'ws-alpha',
      workspaceListId: 'ws-alpha',
      paneKey: 'p1',
      sessionId: 'shared-s1',
      title: 'Ambiguous Push',
      state: 'done',
      receivedAt: Date.now()
    })
    gates.pins?.()
    await panel.ready
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Claude Original'))
    assert.ok(root.findByTestId('pin-row-1')!.textContent.includes('Codex Original'))
    assert.equal(root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'working')
    assert.equal(root.findByTestId('pin-row-1')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'working')
    panel.dispose()
  }

  // Probes 2, 3, 4, 6, 10, 12, 13, 14, 15 in a focused synthetic panel harness.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: {
      onStatus?: (p: FrameEvents['agent.status.changed']) => void
      onWorkspace?: (p: FrameEvents['workspace.changed']) => void
    } = {}
    const gates: { pins?: () => void; focused?: () => void } = {}
    let holdPins = false
    let holdFocused = false
    let pinsFullCount = 0
    let pinsRevision = 3
    let serverLabel = 'Initial Label'
    let serverState: 'working' | 'done' | 'waiting' | 'blocked' = 'working'
    const wsDelimited = {
      hostId: 'local',
      workspaceId: 'repo::ws-alpha',
      workspaceName: 'alpha-main',
      projectName: 'CoreApp'
    }
    // R1.F6: two candidates with identical 8-char suffix and NO pre-seeded disambiguator.
    const suffixCand1 = {
      kind: 'session' as const,
      target: { kind: 'session' as const, hostId: 'local', workspaceId: 'repo::ws-alpha', agent: 'claude', sessionId: 'one-20261226' },
      label: 'First',
      alreadyPinned: false,
      agentState: 'working' as const
    }
    const suffixCand2 = {
      kind: 'session' as const,
      target: { kind: 'session' as const, hostId: 'local', workspaceId: 'repo::ws-alpha', agent: 'codex', sessionId: 'two-20261226' },
      label: 'Second',
      alreadyPinned: false,
      agentState: 'working' as const
    }

    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        } else if (event === 'workspace.changed') {
          handlers.onWorkspace = handler as (p: FrameEvents['workspace.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (isLocal) {
              return {
                revision: pinsRevision,
                pins: [
                  {
                    target: { kind: 'session', hostId: 'local', workspaceId: 'repo::ws-alpha', agent: 'claude', sessionId: 'sess-move' },
                    snapshot: { workspaceName: 'alpha-main' },
                    label: serverLabel,
                    workspaceName: 'alpha-main',
                    availability: 'available',
                    agentState: serverState
                  },
                  {
                    target: { kind: 'terminal', hostId: 'local', workspaceId: 'repo::ws-alpha', terminalId: 'term-plain' },
                    snapshot: { workspaceName: 'alpha-main' },
                    label: 'Plain Shell',
                    workspaceName: 'alpha-main',
                    availability: 'available'
                  }
                ]
              } as never
            }
            pinsFullCount += 1
            if (holdPins) {
              holdPins = false
              await new Promise<void>((resolve) => {
                gates.pins = resolve
              })
            }
            return {
              revision: pinsRevision,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::ws-alpha', agent: 'claude', sessionId: 'sess-move' },
                  snapshot: { workspaceName: 'alpha-main' },
                  label: serverLabel,
                  workspaceName: 'alpha-main',
                  availability: 'available',
                  agentState: serverState
                },
                {
                  target: { kind: 'terminal', hostId: 'local', workspaceId: 'repo::ws-alpha', terminalId: 'term-plain' },
                  snapshot: { workspaceName: 'alpha-main' },
                  label: 'Plain Shell',
                  workspaceName: 'alpha-main',
                  availability: 'available'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [wsDelimited], truncated: false } as never
          }
          if (name === 'pins.focused') {
            if (!isLocal && holdFocused) {
              holdFocused = false
              await new Promise<void>((resolve) => {
                gates.focused = resolve
              })
            }
            return {
              workspace: wsDelimited,
              candidates: [suffixCand1, suffixCand2],
              truncated: false,
              sessionsSupported: true
            } as never
          }
          if (name === 'pins.candidates') {
            return {
              candidates: [suffixCand1, suffixCand2],
              truncated: false,
              sessionsSupported: true
            } as never
          }
          if (name === 'pins.focus') {
            return { focused: false, reason: 'focus_not_confirmed' } as never
          }
          if (name === 'pins.reorder') {
            pinsRevision = 4
            return { reordered: true, revision: pinsRevision } as never
          }
          return { ok: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }

    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready

    // R1.F2: Session moves from t1 -> t2; stale t1-only push must NOT change Done to Blocked.
    handlers.onStatus!({
      workspaceId: 'repo::ws-alpha',
      workspaceListId: 'repo::ws-alpha',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 'sess-move',
      state: 'working',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'repo::ws-alpha',
      workspaceListId: 'repo::ws-alpha',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 'sess-move',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.equal(root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'done')
    handlers.onStatus!({
      workspaceId: 'repo::ws-alpha',
      workspaceListId: 'repo::ws-alpha',
      paneKey: 'p1',
      terminalId: 't1',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'done')

    // R1.F3: Older pins.list + newer pins.focused settling in same turn must NOT prune Blocked before pins.list merges.
    serverState = 'working'
    holdPins = true
    const oldRefresh = panel.refresh()
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'repo::ws-alpha',
      workspaceListId: 'repo::ws-alpha',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 'sess-move',
      state: 'blocked',
      receivedAt: Date.now()
    })
    holdFocused = true
    handlers.onWorkspace!({
      context: { workspaceId: 'ws-alpha', branch: 'main', displayName: 'alpha-main', terminals: [{ id: 't2', title: 'claude' }] }
    })
    await flushMicrotasks()
    // Release old pins.list and newer pins.focused in the same turn so focused resolves before pins.list resumes!
    gates.focused?.()
    gates.pins?.()
    await oldRefresh
    await flushMicrotasks()
    assert.equal(root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'blocked')

    // R1.F14: State-only push during refresh must NOT replay a pre-refresh pushed title over a newer worker label.
    handlers.onStatus!({
      workspaceId: 'repo::ws-alpha',
      workspaceListId: 'repo::ws-alpha',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 'sess-move',
      title: 'Pre-Refresh Pushed Title',
      state: 'waiting',
      receivedAt: Date.now()
    })
    serverLabel = 'Newer Worker Label'
    holdPins = true
    const refreshForTitleSeq = panel.refresh()
    await flushMicrotasks()
    // State-only push while refresh is in flight.
    handlers.onStatus!({
      workspaceId: 'repo::ws-alpha',
      workspaceListId: 'repo::ws-alpha',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 'sess-move',
      state: 'done',
      receivedAt: Date.now()
    })
    gates.pins?.()
    await refreshForTitleSeq
    await flushMicrotasks()
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Newer Worker Label'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Pre-Refresh Pushed Title'), false)
    assert.equal(root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'done')

    // R1.F12: Delimited workspace ID (raw ws-alpha vs pin repo::ws-alpha) triggers pins.list on same-workspace unchanged event.
    const countBeforeDelim = pinsFullCount
    handlers.onWorkspace!({
      context: { workspaceId: 'ws-alpha', branch: 'main', displayName: 'alpha-main', terminals: [{ id: 't2', title: 'claude' }] }
    })
    await flushMicrotasks()
    assert.ok(pinsFullCount > countBeforeDelim)

    // R1.F4: Manual tab rename survives BOTH workspace switch AND session-only push without terminalId.
    serverLabel = 'Manual Tab Name'
    handlers.onWorkspace!({
      context: { workspaceId: 'ws-alpha', branch: 'main', displayName: 'alpha-main', terminals: [{ id: 't2', title: 'Manual Tab Name' }] }
    })
    await flushMicrotasks()
    // Switch away to ws-beta.
    handlers.onWorkspace!({
      context: { workspaceId: 'ws-beta', branch: 'main', displayName: 'beta', terminals: [] }
    })
    await flushMicrotasks()
    // Session-only push (no terminalId) after switch must NOT overwrite Manual Tab Name.
    handlers.onStatus!({
      workspaceId: 'repo::ws-alpha',
      workspaceListId: 'repo::ws-alpha',
      paneKey: 'p2',
      sessionId: 'sess-move',
      title: 'Stale Agent Title After Switch',
      state: 'waiting',
      receivedAt: Date.now()
    })
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Manual Tab Name'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Stale Agent Title After Switch'), false)
    assert.equal(root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'waiting')

    // R1.F6: Suffix-colliding IDs (one-20261226 vs two-20261226) with no pre-seeded disambiguator render distinct labels in Quick Pin and Browse.
    root.findByTestId('section-toggle-quickPin')!.click()
    root.findByTestId('section-toggle-browse')!.click()
    const wsSel = root.findByTestId('workspace-select')!
    wsSel.value = JSON.stringify(['local', 'repo::ws-alpha'])
    wsSel.dispatch('change')
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'repo::ws-alpha',
      workspaceListId: 'repo::ws-alpha',
      paneKey: 'pc1',
      sessionId: 'one-20261226',
      title: 'Same Title',
      state: 'done',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'repo::ws-alpha',
      workspaceListId: 'repo::ws-alpha',
      paneKey: 'pc2',
      sessionId: 'two-20261226',
      title: 'Same Title',
      state: 'done',
      receivedAt: Date.now()
    })
    const quickLabels = root
      .findByTestId('quick-pin-section')!
      .findAll((el) => el.className.includes('gp-quick-row'))
      .map((row) => row.findAll((el) => el.className.includes('gp-pin-label'))[0]!.textContent)
    assert.equal(quickLabels.length, 2)
    assert.notEqual(quickLabels[0], quickLabels[1])
    const browseOptions = root
      .findByTestId('candidate-select')!
      .findAll((el) => el.tagName === 'OPTION' && el.value !== '')
      .map((el) => el.textContent)
    assert.equal(browseOptions.length, 2)
    assert.notEqual(browseOptions[0], browseOptions[1])

    // R1.F10: Retry button in notice banner (after focus_not_confirmed) keeps keyboard focus across passive agent.status.changed push.
    const jumpBtn = root
      .findByTestId('pin-row-0')!
      .findAll(isJumpButton)[0]!
    jumpBtn.click()
    await flushMicrotasks()
    const retryBtnBefore = root.findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Retry')[0]!
    assert.ok(retryBtnBefore)
    retryBtnBefore.focus()
    assert.equal(doc.activeElement, retryBtnBefore)
    handlers.onStatus!({
      workspaceId: 'repo::ws-alpha',
      workspaceListId: 'repo::ws-alpha',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 'sess-move',
      state: 'working',
      receivedAt: Date.now()
    })
    const retryBtnAfter = root.findAll((el) => el.tagName === 'BUTTON' && el.textContent === 'Retry')[0]!
    assert.equal(doc.activeElement, retryBtnAfter)

    // R1.F13: 512 unrelated pushes stay bounded and do not break live updates.
    for (let i = 0; i < 512; i += 1) {
      handlers.onStatus!({
        workspaceId: `ws-unrelated-${i}`,
        workspaceListId: `ws-unrelated-${i}`,
        paneKey: `p-u-${i}`,
        terminalId: `term-u-${i}`,
        sessionId: `sess-u-${i}`,
        title: `Unrelated Task ${i}`,
        state: 'done',
        receivedAt: Date.now()
      })
    }
    await panel.refresh()
    assert.ok(root.findByTestId('pin-row-0'))

    // R1.F15: Reorder announcement is NOT replayed after a subsequent manual Refresh.
    root.findByTestId('pin-jump-1')!.dispatch('keydown', { key: 'ArrowUp', altKey: true })
    await flushMicrotasks()
    assert.ok(root.findByTestId('live-status')!.textContent.includes('position 1 of 2'))
    await panel.refresh()
    assert.equal(root.findByTestId('live-status')!.textContent, '')

    panel.dispose()
  }
})

test('Round-3 regression probes: cross-collection ambiguity rollback, delimited terminal-move invalidation, delayed-focused manual tab protection, unicode/prefixed title sanitization, 4-way same-agent collision disambiguation, pins.changed remote pending clearing reorder live text, and active-target cache eviction protection', async () => {
  // Probe 1 (R1.F1): Pre-load push shared by Claude (in pins.list, settles first) and Codex (in pins.focused, settles second)
  // must revert Claude's optimistic live overlay in both rendered pins and lastFullPins once ambiguity is revealed.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { pinsFull?: () => void; focusedFull?: () => void } = {}
    const ws = { hostId: 'local', workspaceId: 'ws-alpha', workspaceName: 'alpha' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (isLocal) {
              return { revision: 0, pins: [] } as never
            }
            await new Promise<void>((resolve) => {
              gates.pinsFull = resolve
            })
            return {
              revision: 1,
              pins: [
                {
                  target: {
                    kind: 'session',
                    hostId: 'local',
                    workspaceId: 'ws-alpha',
                    agent: 'claude',
                    sessionId: 'shared-s1'
                  },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Claude Original',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.focused') {
            if (isLocal) {
              return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
            }
            await new Promise<void>((resolve) => {
              gates.focusedFull = resolve
            })
            return {
              workspace: ws,
              candidates: [
                {
                  kind: 'session',
                  target: {
                    kind: 'session',
                    hostId: 'local',
                    workspaceId: 'ws-alpha',
                    agent: 'claude',
                    sessionId: 'shared-s1'
                  },
                  label: 'Claude Original',
                  alreadyPinned: true,
                  agentState: 'working'
                },
                {
                  kind: 'session',
                  target: {
                    kind: 'session',
                    hostId: 'local',
                    workspaceId: 'ws-alpha',
                    agent: 'codex',
                    sessionId: 'shared-s1'
                  },
                  label: 'Codex Original',
                  alreadyPinned: false,
                  agentState: 'working'
                }
              ],
              truncated: false,
              sessionsSupported: true
            } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [ws], truncated: false } as never
          }
          return { ok: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'ws-alpha',
      workspaceListId: 'ws-alpha',
      paneKey: 'p1',
      sessionId: 'shared-s1',
      title: 'Ambiguous Push',
      state: 'done',
      receivedAt: Date.now()
    })
    // pins.list settles FIRST with only Claude (temporarily appears unambiguous).
    gates.pinsFull?.()
    await flushMicrotasks()
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    // pins.focused settles SECOND revealing both Claude and Codex sharing shared-s1 -> must revert Claude!
    gates.focusedFull?.()
    await panel.ready
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Claude Original'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Ambiguous Push'), false)
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    panel.dispose()
  }

  // Probe 2 (R1.F4): Delayed pins.focused (focusedWorkspace === null) + workspace.changed raw 'wa' manual tab
  // + first session-only push carrying workspaceId: 'wa', workspaceListId: 'repo::wa' must preserve manual tab label.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: {
      onStatus?: (p: FrameEvents['agent.status.changed']) => void
      onWorkspace?: (p: FrameEvents['workspace.changed']) => void
    } = {}
    const focusedResolvers: Array<() => void> = []
    let holdAllFocused = true
    const ws = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        } else if (event === 'workspace.changed') {
          handlers.onWorkspace = handler as (p: FrameEvents['workspace.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: {
                    kind: 'session',
                    hostId: 'local',
                    workspaceId: 'repo::wa',
                    agent: 'claude',
                    sessionId: 's1'
                  },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Custom tab',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.focused') {
            if (isLocal) {
              return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
            }
            if (holdAllFocused) {
              await new Promise<void>((resolve) => {
                focusedResolvers.push(resolve)
              })
            }
            return { workspace: ws, candidates: [], truncated: false, sessionsSupported: true } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [ws], truncated: false } as never
          }
          return { ok: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    handlers.onWorkspace!({
      context: {
        workspaceId: 'wa',
        branch: 'main',
        displayName: 'alpha',
        terminals: [{ id: 't1', title: 'Custom tab' }]
      }
    })
    await flushMicrotasks()
    // R1.F21: Verify BOTH initial and workspace.changed pins.focused calls are still held before push.
    assert.equal(focusedResolvers.length, 2)
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p1',
      sessionId: 's1',
      title: 'Stale Agent',
      state: 'waiting',
      receivedAt: Date.now()
    })
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Custom tab'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Stale Agent'), false)
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'waiting'
    )
    holdAllFocused = false
    for (const resolve of focusedResolvers.splice(0)) {
      resolve()
    }
    await panel.ready
    panel.dispose()
  }

  // Probes 3, 4, 5, 6, 7 (R1.F2, R1.F5, R1.F6, R1.F15, R1.F16)
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: {
      onStatus?: (p: FrameEvents['agent.status.changed']) => void
      onPinsChanged?: (p: { revision: number }) => void
    } = {}
    const gates: { pinsFull?: () => void } = {}
    let holdPinsFull = false
    let remotePendingOnLocal = false
    let revision = 2
    const ws = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
    const fourSameAgentCandidates = [
      {
        kind: 'session' as const,
        target: { kind: 'session' as const, hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 'aaaaaaaa-1-20261226' },
        label: 'A1',
        alreadyPinned: false,
        agentState: 'working' as const
      },
      {
        kind: 'session' as const,
        target: { kind: 'session' as const, hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 'aaaaaaaa-2-20261226' },
        label: 'A2',
        alreadyPinned: false,
        agentState: 'working' as const
      },
      {
        kind: 'session' as const,
        target: { kind: 'session' as const, hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 'bbbbbbbb-1-20261226' },
        label: 'B1',
        alreadyPinned: false,
        agentState: 'working' as const
      },
      {
        kind: 'session' as const,
        target: { kind: 'session' as const, hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 'bbbbbbbb-2-20261226' },
        label: 'B2',
        alreadyPinned: false,
        agentState: 'working' as const
      }
    ]
    const buildPins = (pendingRemote: boolean) => [
      {
        target: {
          kind: 'session' as const,
          hostId: 'local',
          workspaceId: 'repo::wa',
          agent: 'claude',
          sessionId: 'sess-alpha-001'
        },
        snapshot: { workspaceName: 'alpha' },
        label: 'Initial Pin',
        workspaceName: 'alpha',
        availability: 'available' as const,
        agentState: 'working' as const
      },
      {
        target: {
          kind: 'session' as const,
          hostId: 'runtime:env-remote',
          workspaceId: 'repo::remote',
          agent: 'claude',
          sessionId: 'sess-remote-1'
        },
        snapshot: { workspaceName: 'remote' },
        label: 'Remote Pin',
        workspaceName: 'remote',
        hostLabel: 'remote',
        availability: pendingRemote ? ('unverified' as const) : ('available' as const),
        ...(pendingRemote ? { pending: true as const } : { agentState: 'working' as const })
      }
    ]
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (isLocal) {
              return { revision, pins: buildPins(remotePendingOnLocal) } as never
            }
            if (holdPinsFull) {
              holdPinsFull = false
              await new Promise<void>((resolve) => {
                gates.pinsFull = resolve
              })
            }
            return { revision, pins: buildPins(false) } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [ws], truncated: false } as never
          }
          if (name === 'pins.focused') {
            return {
              workspace: ws,
              candidates: fourSameAgentCandidates,
              truncated: false,
              sessionsSupported: true
            } as never
          }
          if (name === 'pins.candidates') {
            return {
              candidates: fourSameAgentCandidates,
              truncated: false,
              sessionsSupported: true
            } as never
          }
          if (name === 'pins.reorder') {
            revision = 3
            return { reordered: true, revision } as never
          }
          return { ok: true } as never
        },
        on: ((event: string, handler: (payload: unknown) => void) => {
          if (event === 'pins.changed') {
            handlers.onPinsChanged = handler as (p: { revision: number }) => void
          }
          return { dispose() {} }
        }) as PanelFrameApi['plugin']['on']
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready

    // R1.F2: Bind t1 with workspaceListId 'repo::wa', move to t2 with ONLY workspaceId 'wa' -> updates to Done
    // and invalidates t1 so a subsequent t1-only push with workspaceListId 'repo::wa' and state 'blocked' is ignored.
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 'sess-alpha-001',
      state: 'working',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 'sess-alpha-001',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p1',
      terminalId: 't1',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )

    // R1.F5: Typographic quotes around path and prefixed session ID are rejected as live titles while state updates.
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 'sess-alpha-001',
      title: 'Inspect “/Users/dev/project”',
      state: 'waiting',
      receivedAt: Date.now()
    })
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Initial Pin'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('/Users/dev/project'), false)
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'waiting'
    )
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 'sess-alpha-001',
      title: '[session:sess-alpha-001]',
      state: 'working',
      receivedAt: Date.now()
    })
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Initial Pin'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('sess-alpha-001'), false)
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )

    // R1.F6: 4 same-agent candidates {aaaaaaaa,bbbbbbbb}-{1,2}-20261226 renamed to identical 'Same Title'
    // produce 4 strictly distinct labels in BOTH Quick Pin and Browse <select>.
    root.findByTestId('section-toggle-quickPin')!.click()
    root.findByTestId('section-toggle-browse')!.click()
    const wsSel = root.findByTestId('workspace-select')!
    wsSel.value = JSON.stringify(['local', 'repo::wa'])
    wsSel.dispatch('change')
    await flushMicrotasks()
    for (const sid of [
      'aaaaaaaa-1-20261226',
      'aaaaaaaa-2-20261226',
      'bbbbbbbb-1-20261226',
      'bbbbbbbb-2-20261226'
    ]) {
      handlers.onStatus!({
        workspaceId: 'wa',
        workspaceListId: 'repo::wa',
        paneKey: `p-${sid}`,
        sessionId: sid,
        title: 'Same Title',
        state: 'done',
        receivedAt: Date.now()
      })
    }
    const quickLabels = root
      .findByTestId('quick-pin-section')!
      .findAll((el) => el.className.includes('gp-quick-row'))
      .map((row) => row.findAll((el) => el.className.includes('gp-pin-label'))[0]!.textContent)
    assert.equal(quickLabels.length, 4)
    assert.equal(new Set(quickLabels).size, 4)
    const browseLabels = root
      .findByTestId('candidate-select')!
      .findAll((el) => el.tagName === 'OPTION' && el.value !== '')
      .map((el) => el.textContent)
    assert.equal(browseLabels.length, 4)
    assert.equal(new Set(browseLabels).size, 4)

    // R1.F15: After keyboard reorder, external pins.changed with a pending remote pin shows
    // Refreshing availability... and on settle clears live-status to '' instead of replaying Moved ...
    root.findByTestId('pin-jump-1')!.dispatch('keydown', { key: 'ArrowUp', altKey: true })
    await flushMicrotasks()
    assert.ok(root.findByTestId('live-status')!.textContent.includes('position 1 of 2'))
    revision = 4
    remotePendingOnLocal = true
    holdPinsFull = true
    handlers.onPinsChanged!({ revision })
    await flushMicrotasks()
    assert.ok(root.findByTestId('live-status')!.textContent.includes('Refreshing availability'))
    gates.pinsFull?.()
    await flushMicrotasks()
    await flushMicrotasks()
    assert.equal(root.findByTestId('live-status')!.textContent, '')
    remotePendingOnLocal = false

    // R1.F16: Held pins.list + push sets visible pin to Blocked + 150 unrelated session pushes
    // -> active pin patch is NOT evicted, so settling held pins.list (stale Working) preserves Blocked!
    holdPinsFull = true
    const heldRefresh = panel.refresh()
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 'sess-alpha-001',
      state: 'blocked',
      receivedAt: Date.now()
    })
    for (let i = 0; i < 150; i += 1) {
      handlers.onStatus!({
        workspaceId: `ws-burst-${i}`,
        workspaceListId: `ws-burst-${i}`,
        paneKey: `p-burst-${i}`,
        terminalId: `t-burst-${i}`,
        sessionId: `sess-burst-${i}`,
        title: `Burst ${i}`,
        state: 'done',
        receivedAt: Date.now()
      })
    }
    gates.pinsFull?.()
    await heldRefresh
    await flushMicrotasks()
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'blocked'
    )

    panel.dispose()
  }
})

test('Round-4 regression probes: active-original rollback past 128 entries, pre-load alias merge, unicode/fullwidth sanitization, strict explicit workspaceListId isolation, global unscoped ambiguity rollback, O(1) 512-pin eviction performance, and non-manual A->B->A title updates', async () => {
  // Probe 1 (R1.F1): 130 active pins all receive pushes (exceeding 128), then late pins.focused reveals
  // Claude+Codex ambiguity on pin 0 -> pin 0's original baseline was NOT evicted and reverts cleanly.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const focusedResolvers: Array<() => void> = []
    let holdFocused = true
    const ws = { hostId: 'local', workspaceId: 'ws-bulk', workspaceName: 'bulk' }
    const bulkPins = Array.from({ length: 130 }, (_, idx) => ({
      target: {
        kind: 'session' as const,
        hostId: 'local',
        workspaceId: 'ws-bulk',
        agent: 'claude',
        sessionId: `bulk-s-${idx}`
      },
      snapshot: { workspaceName: 'bulk' },
      label: `Bulk Pin ${idx}`,
      workspaceName: 'bulk',
      availability: 'available' as const,
      agentState: 'working' as const
    }))
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            return { revision: 1, pins: bulkPins } as never
          }
          if (name === 'pins.focused') {
            if (isLocal) {
              return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
            }
            if (holdFocused) {
              await new Promise<void>((resolve) => {
                focusedResolvers.push(resolve)
              })
            }
            return {
              workspace: ws,
              candidates: [
                {
                  kind: 'session',
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-bulk', agent: 'claude', sessionId: 'bulk-s-0' },
                  label: 'Bulk Pin 0',
                  alreadyPinned: true,
                  agentState: 'working'
                },
                {
                  kind: 'session',
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-bulk', agent: 'codex', sessionId: 'bulk-s-0' },
                  label: 'Codex Bulk 0',
                  alreadyPinned: false,
                  agentState: 'working'
                }
              ],
              truncated: false,
              sessionsSupported: true
            } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [ws], truncated: false } as never
          }
          return { ok: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    for (let i = 0; i < 130; i += 1) {
      handlers.onStatus!({
        workspaceId: 'ws-bulk',
        workspaceListId: 'ws-bulk',
        paneKey: `p-${i}`,
        sessionId: `bulk-s-${i}`,
        title: `Pushed ${i}`,
        state: 'blocked',
        receivedAt: Date.now()
      })
    }
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'blocked'
    )
    holdFocused = false
    for (const r of focusedResolvers.splice(0)) {
      r()
    }
    await panel.ready
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Bulk Pin 0'))
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    panel.dispose()
  }

  // Probe 2 (R1.F2): Hold BOTH pins.list and pins.workspaces while pins.focused returns only 'wb':
  // push t1 Waiting (workspaceListId: 'repo::wa'), then t2 Done (raw workspaceId: 'wa');
  // after releasing list/workspaces, pin settles as Done AND stale t1-only push is ignored!
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { pinsFull?: () => void; workspacesFull?: () => void } = {}
    let holdPins = true
    let holdWorkspaces = true
    const wsA = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
    const wsB = { hostId: 'local', workspaceId: 'wb', workspaceName: 'beta' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (isLocal) {
              return { revision: 0, pins: [] } as never
            }
            if (holdPins) {
              holdPins = false
              await new Promise<void>((resolve) => {
                gates.pinsFull = resolve
              })
            }
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-move-pre' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Move Pin',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            if (isLocal) {
              return { workspaces: [], truncated: false } as never
            }
            if (holdWorkspaces) {
              holdWorkspaces = false
              await new Promise<void>((resolve) => {
                gates.workspacesFull = resolve
              })
            }
            return { workspaces: [wsA, wsB], truncated: false } as never
          }
          return { workspace: wsB, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 's-move-pre',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-move-pre',
      state: 'done',
      receivedAt: Date.now()
    })
    gates.pinsFull?.()
    gates.workspacesFull?.()
    await panel.ready
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    // Stale t1-only push after load must be ignored because t1 was reconciled away in favor of t2.
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p1',
      terminalId: 't1',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    panel.dispose()
  }

  // Probe 3 (R1.F18): Null-workspace push patches Pin A in ws-a; late pins.focused reveals Candidate B
  // in ws-b sharing the same sessionId -> Pin A reverts to its original label and state!
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const focusedResolvers: Array<() => void> = []
    let holdFocused = true
    const wsA = { hostId: 'local', workspaceId: 'ws-a', workspaceName: 'alpha' }
    const wsB = { hostId: 'local', workspaceId: 'ws-b', workspaceName: 'beta' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-a', agent: 'claude', sessionId: 'shared-global' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Pin A Original',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.focused') {
            if (isLocal) {
              return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
            }
            if (holdFocused) {
              await new Promise<void>((resolve) => {
                focusedResolvers.push(resolve)
              })
            }
            return {
              workspace: wsB,
              candidates: [
                {
                  kind: 'session',
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-b', agent: 'claude', sessionId: 'shared-global' },
                  label: 'Candidate B',
                  alreadyPinned: false,
                  agentState: 'working'
                }
              ],
              truncated: false,
              sessionsSupported: true
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [wsA, wsB], truncated: false } as never
          return { ok: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    // Null-workspace push patches Pin A while pins.focused is still held.
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'p-unscoped',
      sessionId: 'shared-global',
      title: 'Unscoped Relabel',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Unscoped Relabel'))
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    // Late pins.focused settles revealing Candidate B in ws-b with same sessionId -> Pin A must revert!
    holdFocused = false
    for (const r of focusedResolvers.splice(0)) {
      r()
    }
    await panel.ready
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Pin A Original'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Unscoped Relabel'), false)
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    panel.dispose()
  }

  // Probes 4, 5, 6 (R1.F5, R1.F17, R1.F20)
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    let pinWaLabel = 'Workspace WA Pin'
    const wsPlain = { hostId: 'local', workspaceId: 'wa', workspaceName: 'wa' }
    const wsScoped = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'repo-wa' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'wa', agent: 'claude', sessionId: 'sess-alpha-001' },
                  snapshot: { workspaceName: 'wa' },
                  label: pinWaLabel,
                  workspaceName: 'wa',
                  availability: 'available',
                  agentState: 'working'
                },
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 'sess-alpha-001' },
                  snapshot: { workspaceName: 'repo-wa' },
                  label: 'Repo WA Pin',
                  workspaceName: 'repo-wa',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [wsPlain, wsScoped], truncated: false } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready

    // R1.F17: Bind t1 in explicit workspaceListId 'wa'; t1-only push with explicit workspaceListId 'repo::wa'
    // MUST NOT relabel or change state of repo::wa's pin!
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 'sess-alpha-001',
      state: 'working',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p1',
      terminalId: 't1',
      title: 'Cross Workspace Leak',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.ok(root.findByTestId('pin-row-1')!.textContent.includes('Repo WA Pin'))
    assert.equal(root.findByTestId('pin-row-1')!.textContent.includes('Cross Workspace Leak'), false)
    assert.equal(
      root.findByTestId('pin-row-1')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )

    // R1.F5: German/low quotes, fullwidth brackets, and fullwidth colon-prefixed ID are ALL rejected!
    for (const [badTitle, nextState] of [
      ['Inspect „/Users/dev/project“', 'waiting'],
      ['［/Users/dev/project］', 'done'],
      ['【session：sess-alpha-001】', 'blocked']
    ] as const) {
      handlers.onStatus!({
        workspaceId: 'wa',
        workspaceListId: 'wa',
        paneKey: 'p1',
        terminalId: 't1',
        sessionId: 'sess-alpha-001',
        title: badTitle,
        state: nextState,
        receivedAt: Date.now()
      })
      assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Workspace WA Pin'))
      assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('/Users/dev/project'), false)
      assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('sess-alpha-001'), false)
      assert.equal(
        root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
        nextState
      )
    }

    // R1.F20: Push A, refresh to B (without manual tab), push A again -> updates cleanly back to A!
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 'sess-alpha-001',
      title: 'Task Title A',
      state: 'working',
      receivedAt: Date.now()
    })
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Task Title A'))
    pinWaLabel = 'Task Title B'
    await panel.refresh()
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Task Title B'))
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 'sess-alpha-001',
      title: 'Task Title A',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Task Title A'))
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )

    panel.dispose()
  }

  // Probe 7 (R1.F19): 512 active pins with held pins.list + 32 unrelated pushes stays O(1) fast (< 50ms).
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { pinsFull?: () => void } = {}
    let holdPins = false
    const pins512 = Array.from({ length: 512 }, (_, idx) => ({
      target: {
        kind: 'session' as const,
        hostId: 'local',
        workspaceId: `ws-perf-${idx}`,
        agent: 'claude',
        sessionId: `perf-s-${idx}`
      },
      snapshot: { workspaceName: `perf-${idx}` },
      label: `Perf Pin ${idx}`,
      workspaceName: `perf-${idx}`,
      availability: 'available' as const,
      agentState: 'working' as const
    }))
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (!isLocal && holdPins) {
              holdPins = false
              await new Promise<void>((resolve) => {
                gates.pinsFull = resolve
              })
            }
            return { revision: 1, pins: pins512 } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    // Collapse Pinned section so unrelated pushes measure pure live-cache cost.
    root.findByTestId('section-toggle-pinned')!.click()
    for (let i = 0; i < 512; i += 1) {
      handlers.onStatus!({
        workspaceId: `ws-perf-${i}`,
        workspaceListId: `ws-perf-${i}`,
        paneKey: `p-${i}`,
        terminalId: `t-${i}`,
        sessionId: `perf-s-${i}`,
        state: 'done',
        receivedAt: Date.now()
      })
    }
    holdPins = true
    const heldRefresh = panel.refresh()
    await flushMicrotasks()
    const t0 = performance.now()
    for (let i = 0; i < 32; i += 1) {
      handlers.onStatus!({
        workspaceId: `ws-unrelated-${i}`,
        paneKey: `pu-${i}`,
        terminalId: `tu-${i}`,
        sessionId: `su-${i}`,
        title: `Unrelated ${i}`,
        state: 'waiting',
        receivedAt: Date.now()
      })
    }
    const elapsedMs = performance.now() - t0
    assert.ok(elapsedMs < 100, `expected 32 unrelated pushes with 512 active pins < 100ms, got ${elapsedMs.toFixed(2)}ms`)
    gates.pinsFull?.()
    await heldRefresh
    panel.dispose()
  }
})

test('Round-5 regression probes: localized path prefixes & # ID boundaries, unscoped rollback preserving scoped fields in both orders, unscoped active patch protection under bursts, and Browse empty-selection reindexing', async () => {
  // Probe 1 (R1.F5): Localized prefixes (工作目录：/Users/dev/project, 路径：C:\repo\src) and # ID boundary (session#sess-alpha-001) are rejected.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-loc', agent: 'claude', sessionId: 'sess-alpha-001' },
                  snapshot: { workspaceName: 'loc' },
                  label: 'Safe Title',
                  workspaceName: 'loc',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    for (const [badTitle, state] of [
      ['工作目录：/Users/dev/project', 'waiting'],
      ['路径：C:\\repo\\src', 'done'],
      ['session#sess-alpha-001', 'blocked']
    ] as const) {
      handlers.onStatus!({
        workspaceId: 'ws-loc',
        workspaceListId: 'ws-loc',
        paneKey: 'p1',
        sessionId: 'sess-alpha-001',
        title: badTitle,
        state,
        receivedAt: Date.now()
      })
      assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Safe Title'))
      assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('/Users/dev/project'), false)
      assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('C:\\repo\\src'), false)
      assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('sess-alpha-001'), false)
      assert.equal(
        root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
        state
      )
    }
    panel.dispose()
  }

  // Probe 2 (R1.F18): Unscoped rollback preserves valid explicit scoped fields in BOTH push orders.
  for (const order of ['unscoped-then-scoped', 'scoped-then-unscoped'] as const) {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const focusedResolvers: Array<() => void> = []
    let holdFocused = true
    const wsA = { hostId: 'local', workspaceId: 'ws-a', workspaceName: 'alpha' }
    const wsB = { hostId: 'local', workspaceId: 'ws-b', workspaceName: 'beta' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-a', agent: 'claude', sessionId: 'shared-order' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Original A',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.focused') {
            if (isLocal) {
              return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
            }
            if (holdFocused) {
              await new Promise<void>((resolve) => {
                focusedResolvers.push(resolve)
              })
            }
            return {
              workspace: wsB,
              candidates: [
                {
                  kind: 'session',
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-b', agent: 'claude', sessionId: 'shared-order' },
                  label: 'Candidate B',
                  alreadyPinned: false,
                  agentState: 'working'
                }
              ],
              truncated: false,
              sessionsSupported: true
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [wsA, wsB], truncated: false } as never
          return { ok: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    const sendUnscoped = () =>
      handlers.onStatus!({
        workspaceId: null,
        paneKey: 'pu',
        sessionId: 'shared-order',
        title: 'Unscoped Title',
        state: 'waiting',
        receivedAt: Date.now()
      })
    const sendScoped = () =>
      handlers.onStatus!({
        workspaceId: 'ws-a',
        workspaceListId: 'ws-a',
        paneKey: 'ps',
        sessionId: 'shared-order',
        title: 'Scoped Title',
        state: 'done',
        receivedAt: Date.now()
      })
    if (order === 'unscoped-then-scoped') {
      sendUnscoped()
      sendScoped()
    } else {
      sendScoped()
      sendUnscoped()
    }
    holdFocused = false
    for (const r of focusedResolvers.splice(0)) {
      r()
    }
    await panel.ready
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Scoped Title'), `${order}: keep scoped title`)
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done',
      `${order}: keep scoped state`
    )
    panel.dispose()
  }

  // Probe 3 (R1.F23): Held pins.list + null-workspace Blocked push on unique active pin + 150 unrelated pushes -> stays Blocked!
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { pinsFull?: () => void } = {}
    let holdPins = false
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (!isLocal && holdPins) {
              holdPins = false
              await new Promise<void>((resolve) => {
                gates.pinsFull = resolve
              })
            }
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-u', agent: 'claude', sessionId: 'unique-u1' },
                  snapshot: { workspaceName: 'u' },
                  label: 'Unique Pin',
                  workspaceName: 'u',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    holdPins = true
    const heldRefresh = panel.refresh()
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'pu-active',
      sessionId: 'unique-u1',
      state: 'blocked',
      receivedAt: Date.now()
    })
    for (let i = 0; i < 150; i += 1) {
      handlers.onStatus!({
        workspaceId: `ws-noise-${i}`,
        workspaceListId: `ws-noise-${i}`,
        paneKey: `p-noise-${i}`,
        sessionId: `s-noise-${i}`,
        state: 'done',
        receivedAt: Date.now()
      })
    }
    gates.pinsFull?.()
    await heldRefresh
    await flushMicrotasks()
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'blocked'
    )
    panel.dispose()
  }

  // Probe 4 (R1.F24): Browse Codex sharing workspace/session with pinned Claude, then select empty workspace ->
  // cleared candidate is removed from index so valid scoped push updates pinned Claude immediately!
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const ws = { hostId: 'local', workspaceId: 'ws-browse', workspaceName: 'browse-ws' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-browse', agent: 'claude', sessionId: 's-shared' },
                  snapshot: { workspaceName: 'browse-ws' },
                  label: 'Pinned Claude',
                  workspaceName: 'browse-ws',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [ws], truncated: false } as never
          if (name === 'pins.candidates') {
            return {
              candidates: [
                {
                  kind: 'session',
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-browse', agent: 'codex', sessionId: 's-shared' },
                  label: 'Browse Codex',
                  alreadyPinned: false,
                  agentState: 'working'
                }
              ],
              truncated: false,
              sessionsSupported: true
            } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    root.findByTestId('section-toggle-browse')!.click()
    const wsSel = root.findByTestId('workspace-select')!
    wsSel.value = JSON.stringify(['local', 'ws-browse'])
    wsSel.dispatch('change')
    await flushMicrotasks()
    // While Browse Codex is loaded, push is ambiguous -> ignored.
    handlers.onStatus!({
      workspaceId: 'ws-browse',
      workspaceListId: 'ws-browse',
      paneKey: 'p1',
      sessionId: 's-shared',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    // Select empty workspace in Browse -> clears candidates and reindexes immediately!
    const wsSelClear = root.findByTestId('workspace-select')!
    wsSelClear.value = ''
    wsSelClear.dispatch('change')
    await flushMicrotasks()
    // Valid scoped push now unambiguously updates Pinned Claude!
    handlers.onStatus!({
      workspaceId: 'ws-browse',
      workspaceListId: 'ws-browse',
      paneKey: 'p1',
      sessionId: 's-shared',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    panel.dispose()
  }
})

test('Round-6 regression probes: pre-load terminal-only full-ID filter, equal-to-reply unscoped rollback to scoped Done, ambiguous null-workspace binding preservation, late raw-alias ambiguity revocation, and Browse clear resetting candidatesLoading', async () => {
  // Probe 1 (R1.F5): Hold list, bind ta -> sess-alpha-001, then send ta-only title 'session#sess-alpha-001' ->
  // releasing list must NOT display the full session ID!
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { pinsFull?: () => void } = {}
    let holdPins = true
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (isLocal) return { revision: 0, pins: [] } as never
            if (holdPins) {
              holdPins = false
              await new Promise<void>((resolve) => {
                gates.pinsFull = resolve
              })
            }
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-a', agent: 'claude', sessionId: 'sess-alpha-001' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Original Safe Label',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'ws-a',
      workspaceListId: 'ws-a',
      paneKey: 'pa',
      terminalId: 'ta',
      sessionId: 'sess-alpha-001',
      state: 'working',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'ws-a',
      workspaceListId: 'ws-a',
      paneKey: 'pa',
      terminalId: 'ta',
      title: 'session#sess-alpha-001',
      state: 'done',
      receivedAt: Date.now()
    })
    gates.pinsFull?.()
    await panel.ready
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Original Safe Label'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('sess-alpha-001'), false)
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    panel.dispose()
  }

  // Probe 2 (R1.F18): Hold list & focused; send scoped A Done/title then null-workspace Working (no title);
  // release A list (Working) then focused B sharing ID -> A must restore BOTH Scoped Title AND Done!
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { pinsFull?: () => void; focusedFull?: () => void } = {}
    let holdPins = true
    let holdFocused = true
    const wsA = { hostId: 'local', workspaceId: 'ws-a', workspaceName: 'alpha' }
    const wsB = { hostId: 'local', workspaceId: 'ws-b', workspaceName: 'beta' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (isLocal) return { revision: 0, pins: [] } as never
            if (holdPins) {
              holdPins = false
              await new Promise<void>((resolve) => {
                gates.pinsFull = resolve
              })
            }
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-a', agent: 'claude', sessionId: 'shared-eq' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Original A',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.focused') {
            if (isLocal) return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
            if (holdFocused) {
              holdFocused = false
              await new Promise<void>((resolve) => {
                gates.focusedFull = resolve
              })
            }
            return {
              workspace: wsB,
              candidates: [
                {
                  kind: 'session',
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-b', agent: 'claude', sessionId: 'shared-eq' },
                  label: 'Candidate B',
                  alreadyPinned: false,
                  agentState: 'working'
                }
              ],
              truncated: false,
              sessionsSupported: true
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [wsA, wsB], truncated: false } as never
          return { ok: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'ws-a',
      workspaceListId: 'ws-a',
      paneKey: 'pa',
      sessionId: 'shared-eq',
      title: 'Scoped Title A',
      state: 'done',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'pu',
      sessionId: 'shared-eq',
      state: 'working',
      receivedAt: Date.now()
    })
    gates.pinsFull?.()
    await flushMicrotasks()
    gates.focusedFull?.()
    await panel.ready
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Scoped Title A'))
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    panel.dispose()
  }

  // Probe 3 (R1.F25): Bind same sessionId on A/ta and B/tb; ambiguous null-workspace ta+session MUST NOT
  // corrupt either binding: B/tb-only still updates B, and B/ta-only is rejected!
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-a', agent: 'claude', sessionId: 'dup-s' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Pin A',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                },
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-b', agent: 'claude', sessionId: 'dup-s' },
                  snapshot: { workspaceName: 'beta' },
                  label: 'Pin B',
                  workspaceName: 'beta',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    handlers.onStatus!({
      workspaceId: 'ws-a',
      workspaceListId: 'ws-a',
      paneKey: 'pa',
      terminalId: 'ta',
      sessionId: 'dup-s',
      state: 'working',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'ws-b',
      workspaceListId: 'ws-b',
      paneKey: 'pb',
      terminalId: 'tb',
      sessionId: 'dup-s',
      state: 'working',
      receivedAt: Date.now()
    })
    // Ambiguous null-workspace ta+session push MUST be rejected before mutating liveTerminalSessions!
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'pa',
      terminalId: 'ta',
      sessionId: 'dup-s',
      state: 'blocked',
      receivedAt: Date.now()
    })
    // B/tb-only MUST still work and update B to Done!
    handlers.onStatus!({
      workspaceId: 'ws-b',
      workspaceListId: 'ws-b',
      paneKey: 'pb',
      terminalId: 'tb',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-1')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    // B/ta-only MUST be rejected because ta belongs to explicit ws-a!
    handlers.onStatus!({
      workspaceId: 'ws-b',
      workspaceListId: 'ws-b',
      paneKey: 'pa',
      terminalId: 'ta',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-1')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    panel.dispose()
  }

  // Probe 4 (R1.F26): repo-a::wa pinned while focused repo-b::wa is delayed -> raw 'wa' push optimistically
  // updates A and binds t1; when repo-b::wa arrives making 'wa' ambiguous, BOTH the overlay on A AND the t1
  // binding are revoked so A reverts and a later null-workspace t1-only push is ignored!
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { focusedFull?: () => void } = {}
    let holdFocused = true
    const wsA = { hostId: 'local', workspaceId: 'repo-a::wa', workspaceName: 'repo-a' }
    const wsB = { hostId: 'local', workspaceId: 'repo-b::wa', workspaceName: 'repo-b' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo-a::wa', agent: 'claude', sessionId: 'alias-s' },
                  snapshot: { workspaceName: 'repo-a' },
                  label: 'Original Repo A',
                  workspaceName: 'repo-a',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.focused') {
            if (isLocal) return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
            if (holdFocused) {
              holdFocused = false
              await new Promise<void>((resolve) => {
                gates.focusedFull = resolve
              })
            }
            return {
              workspace: wsB,
              candidates: [
                {
                  kind: 'session',
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo-b::wa', agent: 'claude', sessionId: 'alias-s' },
                  label: 'Candidate Repo B',
                  alreadyPinned: false,
                  agentState: 'working'
                }
              ],
              truncated: false,
              sessionsSupported: true
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [wsA], truncated: false } as never
          return { ok: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'pa',
      terminalId: 't-alias',
      sessionId: 'alias-s',
      title: 'Raw Alias Title',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Raw Alias Title'))
    // Release focused repo-b::wa -> 'wa' becomes ambiguous -> revoke overlay AND t-alias binding!
    gates.focusedFull?.()
    await panel.ready
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Original Repo A'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Raw Alias Title'), false)
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    // Subsequent null-workspace t-alias-only push MUST be ignored!
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'pa',
      terminalId: 't-alias',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    panel.dispose()
  }

  // Probe 5 (R1.F27): Clearing Browse while pins.candidates is pending resets candidatesLoading so
  // keyboard reorder + focus Refresh does not steal focus back to the pin entry on next push.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { candidates?: () => void } = {}
    let holdCandidates = true
    let revision = 1
    const ws = { hostId: 'local', workspaceId: 'ws-c', workspaceName: 'c-ws' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-c', agent: 'claude', sessionId: 'c-1' },
                  snapshot: { workspaceName: 'c-ws' },
                  label: 'Pin 1',
                  workspaceName: 'c-ws',
                  availability: 'available',
                  agentState: 'working'
                },
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-c', agent: 'claude', sessionId: 'c-2' },
                  snapshot: { workspaceName: 'c-ws' },
                  label: 'Pin 2',
                  workspaceName: 'c-ws',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [ws], truncated: false } as never
          if (name === 'pins.candidates') {
            if (holdCandidates) {
              holdCandidates = false
              await new Promise<void>((resolve) => {
                gates.candidates = resolve
              })
            }
            return { candidates: [], truncated: false, sessionsSupported: true } as never
          }
          if (name === 'pins.reorder') {
            revision = 2
            return { reordered: true, revision } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    root.findByTestId('section-toggle-browse')!.click()
    const wsSel = root.findByTestId('workspace-select')!
    wsSel.value = JSON.stringify(['local', 'ws-c'])
    wsSel.dispatch('change')
    await flushMicrotasks()
    // Clear Browse while pins.candidates is still pending, then resolve the stale request.
    const wsSelClear = root.findByTestId('workspace-select')!
    wsSelClear.value = ''
    wsSelClear.dispatch('change')
    gates.candidates?.()
    await flushMicrotasks()
    // Keyboard reorder, then focus Refresh, then emit push -> Refresh must KEEP focus!
    root.findByTestId('pin-jump-1')!.dispatch('keydown', { key: 'ArrowUp', altKey: true })
    await flushMicrotasks()
    await flushMicrotasks()
    const refreshBtn = root.findByTestId('refresh-btn')!
    refreshBtn.focus()
    assert.equal(doc.activeElement, refreshBtn)
    handlers.onStatus!({
      workspaceId: 'ws-c',
      workspaceListId: 'ws-c',
      paneKey: 'p1',
      sessionId: 'c-1',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.equal(doc.activeElement, root.findByTestId('refresh-btn'))
    panel.dispose()
  }
})

test('Round-7 probes: R1.F5 em-dash/relative/arrow titles, R1.F18 raw fallback, R1.F25 ambiguous raw reject, R1.F28 explicit/raw key split, R1.F29 null-ws move, R1.F30 O(1) matching no-ops', async () => {
  // Probe 1 (R1.F5): em-dash ID, ./ relative path, arrow-prefixed path rejected; branch names allowed.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { listFull?: () => void } = {}
    let holdList = true
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (isLocal) return { revision: 0, pins: [] } as never
            if (holdList) {
              holdList = false
              await new Promise<void>((resolve) => {
                gates.listFull = resolve
              })
            }
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-1', agent: 'claude', sessionId: 'sess-alpha-001' },
                  snapshot: { workspaceName: 'repo' },
                  label: 'Original Title',
                  workspaceName: 'repo',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    // Pre-load bind ta -> sess-alpha-001, then ta-only em-dash ID title
    handlers.onStatus!({
      workspaceId: 'ws-1',
      workspaceListId: 'ws-1',
      paneKey: 'p1',
      terminalId: 'ta',
      sessionId: 'sess-alpha-001',
      state: 'working',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'ws-1',
      workspaceListId: 'ws-1',
      paneKey: 'p1',
      terminalId: 'ta',
      title: 'session—sess-alpha-001',
      state: 'done',
      receivedAt: Date.now()
    })
    gates.listFull?.()
    await panel.ready
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Original Title'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('sess-alpha-001'), false)
    // Post-load ta-only em-dash ID, ./ relative path, and arrow-prefixed path must all be rejected
    for (const bad of ['session—sess-alpha-001', './private/settings.json', 'cwd→/Users/dev/project']) {
      handlers.onStatus!({
        workspaceId: 'ws-1',
        workspaceListId: 'ws-1',
        paneKey: 'p1',
        terminalId: 'ta',
        title: bad,
        state: 'waiting',
        receivedAt: Date.now()
      })
      assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Original Title'))
    }
    // Branch name title must still be accepted
    handlers.onStatus!({
      workspaceId: 'ws-1',
      workspaceListId: 'ws-1',
      paneKey: 'p1',
      terminalId: 'ta',
      title: 'Fix feat/global-pins',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Fix feat/global-pins'))
    panel.dispose()
  }

  // Probe 2 (R1.F18): A=repo-a::wa in Pins + Quick Pin; raw wa Done/title then unscoped Waiting;
  // late repo-b::wb sharing ID reverts A to valid raw Done/title (not server Working).
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { browse?: () => void } = {}
    let holdBrowse = true
    const wsA = { hostId: 'local', workspaceId: 'repo-a::wa', workspaceName: 'repo-a' }
    const wsB = { hostId: 'local', workspaceId: 'repo-b::wb', workspaceName: 'repo-b' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo-a::wa', agent: 'claude', sessionId: 'shared-18' },
                  snapshot: { workspaceName: 'repo-a' },
                  label: 'Server A',
                  workspaceName: 'repo-a',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.focused') {
            return {
              workspace: wsA,
              candidates: [
                {
                  kind: 'session',
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo-a::wa', agent: 'claude', sessionId: 'shared-18-qp' },
                  label: 'Quick A',
                  alreadyPinned: false,
                  agentState: 'working'
                }
              ],
              truncated: false,
              sessionsSupported: true
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [wsA, wsB], truncated: false } as never
          if (name === 'pins.candidates') {
            if (holdBrowse) {
              holdBrowse = false
              await new Promise<void>((resolve) => {
                gates.browse = resolve
              })
            }
            return {
              candidates: [
                {
                  kind: 'session',
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo-b::wb', agent: 'claude', sessionId: 'shared-18' },
                  label: 'Server B',
                  alreadyPinned: false,
                  agentState: 'working'
                },
                {
                  kind: 'session',
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo-b::wb', agent: 'claude', sessionId: 'shared-18-qp' },
                  label: 'Server B QP',
                  alreadyPinned: false,
                  agentState: 'working'
                }
              ],
              truncated: false,
              sessionsSupported: true
            } as never
          }
          return { ok: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    root.findByTestId('section-toggle-quickPin')!.click()
    root.findByTestId('section-toggle-browse')!.click()
    const wsSel = root.findByTestId('workspace-select')!
    wsSel.value = JSON.stringify(['local', 'repo-b::wb'])
    wsSel.dispatch('change')
    await flushMicrotasks()
    // Raw wa Done + title, then unscoped Waiting (for both Pinned and Quick Pin!)
    for (const sid of ['shared-18', 'shared-18-qp']) {
      handlers.onStatus!({
        workspaceId: 'wa',
        paneKey: 'pa',
        sessionId: sid,
        title: 'Valid Raw Title',
        state: 'done',
        receivedAt: Date.now()
      })
      handlers.onStatus!({
        workspaceId: null,
        paneKey: 'pa',
        sessionId: sid,
        title: 'Unscoped Title',
        state: 'waiting',
        receivedAt: Date.now()
      })
    }
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'waiting'
    )
    assert.equal(
      root.findByTestId('quick-pin-section')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'waiting'
    )
    // Late repo-b::wb arrives sharing both IDs -> A must revert to valid raw Done + Valid Raw Title in BOTH Pinned & Quick Pin!
    gates.browse?.()
    await flushMicrotasks()
    await flushMicrotasks()
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Valid Raw Title'))
    const quickSec = root.findByTestId('quick-pin-section')!
    assert.ok(quickSec.textContent.includes('Valid Raw Title'))
    assert.equal(quickSec.findByTestId('pin-status-pill')?.getAttribute('data-status'), 'done')
    panel.dispose()
  }

  // Probe 3 (R1.F25): Known ambiguous raw alias 'wa' with ta+ID must be rejected before binding or caching.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const wsA = { hostId: 'local', workspaceId: 'repo-a::wa', workspaceName: 'repo-a' }
    const wsB = { hostId: 'local', workspaceId: 'repo-b::wa', workspaceName: 'repo-b' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo-a::wa', agent: 'claude', sessionId: 'dup-25' },
                  snapshot: { workspaceName: 'repo-a' },
                  label: 'Pin A',
                  workspaceName: 'repo-a',
                  availability: 'available',
                  agentState: 'working'
                },
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo-b::wa', agent: 'claude', sessionId: 'dup-25' },
                  snapshot: { workspaceName: 'repo-b' },
                  label: 'Pin B',
                  workspaceName: 'repo-b',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [wsA, wsB], truncated: false } as never
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    handlers.onStatus!({
      workspaceId: 'repo-a::wa',
      workspaceListId: 'repo-a::wa',
      paneKey: 'pa',
      terminalId: 'ta',
      sessionId: 'dup-25',
      state: 'working',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'repo-b::wa',
      workspaceListId: 'repo-b::wa',
      paneKey: 'pb',
      terminalId: 'tb',
      sessionId: 'dup-25',
      state: 'working',
      receivedAt: Date.now()
    })
    // Ambiguous raw wa+ta+ID must NOT replace ta's scoped binding!
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'pa',
      terminalId: 'ta',
      sessionId: 'dup-25',
      state: 'blocked',
      receivedAt: Date.now()
    })
    // Exact A/ta-only Done must STILL succeed!
    handlers.onStatus!({
      workspaceId: 'repo-a::wa',
      workspaceListId: 'repo-a::wa',
      paneKey: 'pa',
      terminalId: 'ta',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    assert.equal(
      root.findByTestId('pin-row-1')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    panel.dispose()
  }

  // Probe 4 (R1.F28): Explicit workspaceListId='wa' title must NEVER be inherited by raw workspaceId='wa' state-only push.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { listFull?: () => void } = {}
    let holdList = true
    const wsA = { hostId: 'local', workspaceId: 'repo-a::wa', workspaceName: 'repo-a' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (isLocal) return { revision: 0, pins: [] } as never
            if (holdList) {
              holdList = false
              await new Promise<void>((resolve) => {
                gates.listFull = resolve
              })
            }
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo-a::wa', agent: 'claude', sessionId: 's-28' },
                  snapshot: { workspaceName: 'repo-a' },
                  label: 'True A Label',
                  workspaceName: 'repo-a',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [wsA], truncated: false } as never
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'wa',
      paneKey: 'px',
      sessionId: 's-28',
      title: 'Not A',
      state: 'working',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'pa',
      sessionId: 's-28',
      state: 'done',
      receivedAt: Date.now()
    })
    gates.listFull?.()
    await panel.ready
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('True A Label'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Not A'), false)
    panel.dispose()
  }

  // Probe 5 (R1.F29): Unambiguous null-workspace move t1->t2 invalidates t1 and preserves scoped identity on t2.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo-a::wa', agent: 'claude', sessionId: 's-29' },
                  snapshot: { workspaceName: 'repo-a' },
                  label: 'Pin A',
                  workspaceName: 'repo-a',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    handlers.onStatus!({
      workspaceId: 'repo-a::wa',
      workspaceListId: 'repo-a::wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 's-29',
      state: 'working',
      receivedAt: Date.now()
    })
    // Same unique session moves to t2 via null-workspace push
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-29',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    // Stale null-workspace t1-only Blocked must be ignored!
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'p1',
      terminalId: 't1',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    // Matching explicit repo-a::wa confirms t2, and subsequent wrong-workspace repo-b::wb on t2-only is ignored!
    handlers.onStatus!({
      workspaceId: 'repo-a::wa',
      workspaceListId: 'repo-a::wa',
      paneKey: 'p2',
      terminalId: 't2',
      state: 'waiting',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'waiting'
    )
    handlers.onStatus!({
      workspaceId: 'repo-b::wb',
      workspaceListId: 'repo-b::wb',
      paneKey: 'p2',
      terminalId: 't2',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'waiting'
    )
    panel.dispose()
  }

  // Probe 6 (R1.F30): 32 matching no-op pushes over 512 pins perform O(1) target reads with zero renders/RPCs.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    let requestCount = 0
    let targetReads = 0
    const pinItems = Array.from({ length: 512 }, (_, idx) => {
      const target = {
        kind: 'session' as const,
        hostId: 'local',
        workspaceId: `ws-${idx}`,
        agent: 'claude',
        sessionId: `sess-noop-${idx}`
      }
      const item = {
        snapshot: { workspaceName: `repo-${idx}` },
        label: `Session ${idx}`,
        workspaceName: `repo-${idx}`,
        availability: 'available' as const,
        agentState: 'working' as const
      }
      Object.defineProperty(item, 'target', {
        enumerable: true,
        get() {
          targetReads += 1
          return target
        }
      })
      return item
    })
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          requestCount += 1
          if (name === 'pins.list') return { revision: 1, pins: pinItems } as never
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    const reqBefore = requestCount
    const readsBefore = targetReads
    for (let i = 0; i < 32; i += 1) {
      handlers.onStatus!({
        workspaceId: 'ws-0',
        workspaceListId: 'ws-0',
        paneKey: 'p0',
        sessionId: 'sess-noop-0',
        state: 'working',
        receivedAt: Date.now()
      })
    }
    assert.equal(requestCount, reqBefore)
    assert.ok(targetReads - readsBefore < 128, `expected O(1) target reads, got ${targetReads - readsBefore}`)
    panel.dispose()
  }
})

test('Round-8 probes: R1.F5 named-home paths, R1.F29 restore displaced scoped binding, R1.F30 O(1) 512 terminals & 512 shared-ID workspaces, R1.F31 settled empty Browse refresh', async () => {
  // Probe 1 (R1.F5): ~alex/.ssh/config and Open ~alex/.ssh/config rejected; feat/global-pins allowed.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-h', agent: 'claude', sessionId: 's-home' },
                  snapshot: { workspaceName: 'repo' },
                  label: 'Safe Title',
                  workspaceName: 'repo',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    for (const bad of ['~alex/.ssh/config', 'Open ~alex/.ssh/config', 'cwd→~root/secret']) {
      handlers.onStatus!({
        workspaceId: 'ws-h',
        workspaceListId: 'ws-h',
        paneKey: 'p1',
        sessionId: 's-home',
        title: bad,
        state: 'done',
        receivedAt: Date.now()
      })
      assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Safe Title'))
    }
    handlers.onStatus!({
      workspaceId: 'ws-h',
      workspaceListId: 'ws-h',
      paneKey: 'p1',
      sessionId: 's-home',
      title: 'feat/global-pins',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('feat/global-pins'))
    panel.dispose()
  }

  // Probe 2 (R1.F29): Bind A/t1 Done, send null t2+ID Waiting, then reveal B sharing ID via delayed focused reply ->
  // A rolls back to Done AND displaced A/t1 binding is restored so exact A/t1-only Blocked succeeds!
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { focusedFull?: () => void } = {}
    let holdFocused = true
    const wsB = { hostId: 'local', workspaceId: 'repo-b::wb', workspaceName: 'repo-b' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo-a::wa', agent: 'claude', sessionId: 's-move-29' },
                  snapshot: { workspaceName: 'repo-a' },
                  label: 'Pin A',
                  workspaceName: 'repo-a',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.focused') {
            if (isLocal) return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
            if (holdFocused) {
              holdFocused = false
              await new Promise<void>((resolve) => {
                gates.focusedFull = resolve
              })
            }
            return {
              workspace: wsB,
              candidates: [
                {
                  kind: 'session',
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo-b::wb', agent: 'claude', sessionId: 's-move-29' },
                  label: 'Cand B',
                  alreadyPinned: false,
                  agentState: 'working'
                }
              ],
              truncated: false,
              sessionsSupported: true
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { ok: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'repo-a::wa',
      workspaceListId: 'repo-a::wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 's-move-29',
      state: 'done',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-move-29',
      state: 'waiting',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'waiting'
    )
    // Delayed focused reply reveals B sharing s-move-29
    gates.focusedFull?.()
    await panel.ready
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    // Displaced A/t1 binding must be restored so exact A/t1-only Blocked succeeds!
    handlers.onStatus!({
      workspaceId: 'repo-a::wa',
      workspaceListId: 'repo-a::wa',
      paneKey: 'p1',
      terminalId: 't1',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'blocked'
    )
    // Revoked provisional t2 must remain ignored!
    handlers.onStatus!({
      workspaceId: 'repo-a::wa',
      workspaceListId: 'repo-a::wa',
      paneKey: 'p2',
      terminalId: 't2',
      state: 'working',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'blocked'
    )
    panel.dispose()
  }

  // Probe 3 (R1.F30): 32 scoped state-only no-ops with 512 workspace terminals AND 512 workspaces sharing one sessionId stay O(1).
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: {
      onStatus?: (p: FrameEvents['agent.status.changed']) => void
      onWs?: (p: FrameEvents['workspace.changed']) => void
    } = {}
    let sessionIdReads = 0
    const pinItems = Array.from({ length: 512 }, (_, idx) => {
      const target = {
        kind: 'session' as const,
        hostId: 'local',
        workspaceId: `ws-shared-${idx}`,
        agent: 'claude'
      }
      Object.defineProperty(target, 'sessionId', {
        enumerable: true,
        get() {
          sessionIdReads += 1
          return 'same-sess-id'
        }
      })
      return {
        target,
        snapshot: { workspaceName: `repo-${idx}` },
        label: `Session ${idx}`,
        workspaceName: `repo-${idx}`,
        availability: 'available' as const,
        agentState: 'working' as const
      }
    })
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        } else if (event === 'workspace.changed') {
          handlers.onWs = handler as (p: FrameEvents['workspace.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') return { revision: 1, pins: pinItems } as never
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    // Populate 512 terminals in ws-shared-0 via workspace.changed
    handlers.onWs!({
      context: {
        workspaceId: 'ws-shared-0',
        terminals: Array.from({ length: 512 }, (_, idx) => ({
          id: `term-${idx}`,
          title: `Manual Tab ${idx}`
        }))
      }
    } as never)
    await flushMicrotasks()
    const readsBefore = sessionIdReads
    for (let i = 0; i < 32; i += 1) {
      handlers.onStatus!({
        workspaceId: 'ws-shared-0',
        workspaceListId: 'ws-shared-0',
        paneKey: 'p0',
        sessionId: 'same-sess-id',
        state: 'working',
        receivedAt: Date.now()
      })
    }
    assert.ok(
      sessionIdReads - readsBefore < 256,
      `expected O(1) sessionId reads across 512 shared-ID workspaces, got ${sessionIdReads - readsBefore}`
    )
    panel.dispose()
  }

  // Probe 4 (R1.F31): Empty Browse keeps its settled empty message on Refresh without swapping in gp-loading-row.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    let holdWorkspaces = false
    const gates: { wsFull?: () => void } = {}
    const api: PanelFrameApi = {
      locale: 'en',
      on() {
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') return { revision: 1, pins: [] } as never
          if (name === 'pins.workspaces') {
            if (isLocal) return { workspaces: [], truncated: false } as never
            if (holdWorkspaces) {
              holdWorkspaces = false
              await new Promise<void>((resolve) => {
                gates.wsFull = resolve
              })
            }
            return { workspaces: [], truncated: false } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    root.findByTestId('section-toggle-browse')!.click()
    assert.equal(
      root.findByTestId('browse-section')!.findAll((el) => el.className.includes('gp-loading-row')).length,
      0
    )
    holdWorkspaces = true
    const refreshP = panel.refresh()
    await flushMicrotasks()
    assert.equal(
      root.findByTestId('browse-section')!.findAll((el) => el.className.includes('gp-loading-row')).length,
      0
    )
    gates.wsFull?.()
    await refreshP
    assert.equal(
      root.findByTestId('browse-section')!.findAll((el) => el.className.includes('gp-loading-row')).length,
      0
    )
    panel.dispose()
  }
})

test('Round-9 probes: R1.F5 Unicode home & trailing-slash paths, R1.F29 conflicting t2 reassignment, R1.F30 terminalId+sessionId O(1), R1.F32 t1 reuse invalidates displaced, R1.F33 O(1) unbind', async () => {
  // Probe 1 (R1.F5): ~joão/.ssh/config, Open ~alex/, and Open ./ rejected; feat/global-pins allowed.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-u', agent: 'claude', sessionId: 's-u' },
                  snapshot: { workspaceName: 'repo' },
                  label: 'Clean Label',
                  workspaceName: 'repo',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    for (const bad of ['~joão/.ssh/config', 'Open ~alex/', 'Open ./', 'cwd→~joão/']) {
      handlers.onStatus!({
        workspaceId: 'ws-u',
        workspaceListId: 'ws-u',
        paneKey: 'p1',
        sessionId: 's-u',
        title: bad,
        state: 'done',
        receivedAt: Date.now()
      })
      assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Clean Label'))
    }
    handlers.onStatus!({
      workspaceId: 'ws-u',
      workspaceListId: 'ws-u',
      paneKey: 'p1',
      sessionId: 's-u',
      title: 'feat/global-pins',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('feat/global-pins'))
    panel.dispose()
  }

  // Probe 2 (R1.F29): Bind A/t1 Done -> null/t2 Waiting -> explicit B/t2+S BEFORE delayed B/S focused reply ->
  // A reverts to Done AND A/t1 is restored so exact A/t1-only Blocked succeeds!
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { focusedFull?: () => void } = {}
    let holdFocused = true
    const wsB = { hostId: 'local', workspaceId: 'repo-b::wb', workspaceName: 'repo-b' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo-a::wa', agent: 'claude', sessionId: 's-conf' },
                  snapshot: { workspaceName: 'repo-a' },
                  label: 'Pin A',
                  workspaceName: 'repo-a',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.focused') {
            if (isLocal) return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
            if (holdFocused) {
              holdFocused = false
              await new Promise<void>((resolve) => {
                gates.focusedFull = resolve
              })
            }
            return {
              workspace: wsB,
              candidates: [
                {
                  kind: 'session',
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo-b::wb', agent: 'claude', sessionId: 's-conf' },
                  label: 'Cand B',
                  alreadyPinned: false,
                  agentState: 'working'
                }
              ],
              truncated: false,
              sessionsSupported: true
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { ok: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'repo-a::wa',
      workspaceListId: 'repo-a::wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 's-conf',
      state: 'done',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-conf',
      state: 'waiting',
      receivedAt: Date.now()
    })
    // Conflicting explicit B/t2+S arrives BEFORE delayed B/S focused reply!
    handlers.onStatus!({
      workspaceId: 'repo-b::wb',
      workspaceListId: 'repo-b::wb',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-conf',
      state: 'working',
      receivedAt: Date.now()
    })
    gates.focusedFull?.()
    await panel.ready
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    // A/t1 must have been restored on conflicting t2 reassignment -> exact A/t1-only Blocked succeeds!
    handlers.onStatus!({
      workspaceId: 'repo-a::wa',
      workspaceListId: 'repo-a::wa',
      paneKey: 'p1',
      terminalId: 't1',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'blocked'
    )
    panel.dispose()
  }

  // Probe 3 (R1.F32): Reusing t1 for A/X then vacating t1 to t3 before B/S appears must NOT revive t1 for A/S!
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { focusedFull?: () => void } = {}
    let holdFocused = true
    const wsB = { hostId: 'local', workspaceId: 'repo-b::wb', workspaceName: 'repo-b' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo-a::wa', agent: 'claude', sessionId: 's-main' },
                  snapshot: { workspaceName: 'repo-a' },
                  label: 'Pin S',
                  workspaceName: 'repo-a',
                  availability: 'available',
                  agentState: 'working'
                },
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo-a::wa', agent: 'claude', sessionId: 's-other' },
                  snapshot: { workspaceName: 'repo-a' },
                  label: 'Pin X',
                  workspaceName: 'repo-a',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.focused') {
            if (isLocal) return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
            if (holdFocused) {
              holdFocused = false
              await new Promise<void>((resolve) => {
                gates.focusedFull = resolve
              })
            }
            return {
              workspace: wsB,
              candidates: [
                {
                  kind: 'session',
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo-b::wb', agent: 'claude', sessionId: 's-main' },
                  label: 'Cand B',
                  alreadyPinned: false,
                  agentState: 'working'
                }
              ],
              truncated: false,
              sessionsSupported: true
            } as never
          }
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { ok: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'repo-a::wa',
      workspaceListId: 'repo-a::wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 's-main',
      state: 'done',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-main',
      state: 'waiting',
      receivedAt: Date.now()
    })
    // Reuse t1 for A/X, then move A/X to t3 vacating t1
    handlers.onStatus!({
      workspaceId: 'repo-a::wa',
      workspaceListId: 'repo-a::wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 's-other',
      state: 'working',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'repo-a::wa',
      workspaceListId: 'repo-a::wa',
      paneKey: 'p3',
      terminalId: 't3',
      sessionId: 's-other',
      state: 'working',
      receivedAt: Date.now()
    })
    // Reveal B/S -> provisional t2 revoked, but reused-then-vacated t1 must NOT revive for A/S!
    gates.focusedFull?.()
    await panel.ready
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    handlers.onStatus!({
      workspaceId: 'repo-a::wa',
      workspaceListId: 'repo-a::wa',
      paneKey: 'p1',
      terminalId: 't1',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    panel.dispose()
  }

  // Probe 4 (R1.F30 + R1.F33): 512 active same-ID workspaces with bound terminals -> 32 scoped no-ops WITH terminalId
  // and 3 unrelated terminal closures stay strictly O(1) without scanning all 512 bindings.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: {
      onStatus?: (p: FrameEvents['agent.status.changed']) => void
      onWs?: (p: FrameEvents['workspace.changed']) => void
    } = {}
    const pinItems = Array.from({ length: 512 }, (_, idx) => ({
      target: {
        kind: 'session' as const,
        hostId: 'local',
        workspaceId: `ws-bind-${idx}`,
        agent: 'claude',
        sessionId: 'shared-bind-id'
      },
      snapshot: { workspaceName: `repo-${idx}` },
      label: `Session ${idx}`,
      workspaceName: `repo-${idx}`,
      availability: 'available' as const,
      agentState: 'working' as const
    }))
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        } else if (event === 'workspace.changed') {
          handlers.onWs = handler as (p: FrameEvents['workspace.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') return { revision: 1, pins: pinItems } as never
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    const origMapSet = Map.prototype.set
    let bindingMap: Map<unknown, unknown> | null = null
    Map.prototype.set = function patchedSet(
      this: Map<unknown, unknown>,
      key: unknown,
      value: unknown
    ) {
      if (key === 't-1') {
        bindingMap = this
      }
      return origMapSet.call(this, key, value)
    }
    try {
      for (let idx = 0; idx < 512; idx += 1) {
        handlers.onStatus!({
          workspaceId: `ws-bind-${idx}`,
          workspaceListId: `ws-bind-${idx}`,
          paneKey: `p-${idx}`,
          terminalId: `t-${idx}`,
          sessionId: 'shared-bind-id',
          state: 'working',
          receivedAt: Date.now()
        })
      }
    } finally {
      Map.prototype.set = origMapSet
    }
    assert.ok(bindingMap !== null, 'expected to capture internal liveTerminalSessions map')
    const origMapGet = Map.prototype.get
    const origMapEntries = Map.prototype.entries
    let bindingGets = 0
    let bindingEntries = 0
    Map.prototype.get = function patchedGet(this: Map<unknown, unknown>, key: unknown) {
      if (this === bindingMap) {
        bindingGets += 1
      }
      return origMapGet.call(this, key)
    }
    Map.prototype.entries = function patchedEntries(this: Map<unknown, unknown>) {
      if (this === bindingMap) {
        bindingEntries += 1
      }
      return origMapEntries.call(this)
    }
    try {
      for (let i = 0; i < 32; i += 1) {
        handlers.onStatus!({
          workspaceId: 'ws-bind-0',
          workspaceListId: 'ws-bind-0',
          paneKey: 'p-0',
          terminalId: 't-0',
          sessionId: 'shared-bind-id',
          state: 'working',
          receivedAt: Date.now()
        })
      }
    } finally {
      Map.prototype.get = origMapGet
      Map.prototype.entries = origMapEntries
    }
    assert.ok(
      bindingGets <= 64 && bindingEntries === 0,
      `expected O(1) binding map ops for 32 scoped no-ops, got gets=${bindingGets} entries=${bindingEntries}`
    )
    // Also verify terminal move on ws-bind-0 invalidates t-0 without affecting ws-bind-1's t-1
    handlers.onStatus!({
      workspaceId: 'ws-bind-0',
      workspaceListId: 'ws-bind-0',
      paneKey: 'p-0-new',
      terminalId: 't-0-new',
      sessionId: 'shared-bind-id',
      state: 'done',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'ws-bind-1',
      workspaceListId: 'ws-bind-1',
      paneKey: 'p-1',
      terminalId: 't-1',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    assert.equal(
      root.findByTestId('pin-row-1')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'blocked'
    )
    // Unrelated closures via workspace.changed stay O(1) on bindingMap (both gets AND entries!)
    handlers.onWs!({
      context: {
        workspaceId: 'ws-unrelated',
        terminals: [
          { id: 'u1', title: 'U1' },
          { id: 'u2', title: 'U2' },
          { id: 'u3', title: 'U3' }
        ]
      }
    } as never)
    bindingGets = 0
    bindingEntries = 0
    let bindingEntriesYielded = 0
    Map.prototype.get = function patchedGet(this: Map<unknown, unknown>, key: unknown) {
      if (this === bindingMap) {
        bindingGets += 1
      }
      return origMapGet.call(this, key)
    }
    Map.prototype.entries = function patchedEntries(this: Map<unknown, unknown>) {
      const isBinding = this === bindingMap
      if (isBinding) {
        bindingEntries += 1
      }
      const inner = origMapEntries.call(this)
      if (!isBinding) {
        return inner
      }
      return {
        [Symbol.iterator]() {
          return this
        },
        next() {
          const step = inner.next()
          if (!step.done) {
            bindingEntriesYielded += 1
          }
          return step
        }
      } as MapIterator<[unknown, unknown]>
    }
    try {
      handlers.onWs!({
        context: { workspaceId: 'ws-unrelated', terminals: [] }
      } as never)
    } finally {
      Map.prototype.get = origMapGet
      Map.prototype.entries = origMapEntries
    }
    assert.ok(
      bindingGets <= 8 && bindingEntries === 0 && bindingEntriesYielded === 0,
      `expected O(1) closure unbind on bindingMap, got gets=${bindingGets} entries=${bindingEntries} yielded=${bindingEntriesYielded}`
    )
    panel.dispose()
  }

  // Probe 5 (R1.F34): Converging pre-discovery raw aliases (raw repo/t1 Waiting -> raw wa/t2 Done Moved Title ->
  // stale raw repo/t1-only Blocked Obsolete Label) when pins.list for repo::wa settles FIRST -> Moved Title & Done win!
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { pinsFull?: () => void; workspacesFull?: () => void } = {}
    let holdPins = true
    let holdWorkspaces = true
    const wsA = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
    const wsB = { hostId: 'local', workspaceId: 'other::wb', workspaceName: 'beta' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (isLocal) return { revision: 0, pins: [] } as never
            if (holdPins) {
              holdPins = false
              await new Promise<void>((resolve) => {
                gates.pinsFull = resolve
              })
            }
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-move-pre-34' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Move Pin',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            if (isLocal) return { workspaces: [], truncated: false } as never
            if (holdWorkspaces) {
              holdWorkspaces = false
              await new Promise<void>((resolve) => {
                gates.workspacesFull = resolve
              })
            }
            return { workspaces: [wsA, wsB], truncated: false } as never
          }
          return { workspace: wsB, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'repo',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 's-move-pre-34',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-move-pre-34',
      title: 'Moved Title',
      state: 'done',
      receivedAt: Date.now()
    })
    // Stale t1-only Blocked + valid non-ID title arrives BEFORE discovery replies settle!
    handlers.onStatus!({
      workspaceId: 'repo',
      paneKey: 'p1',
      terminalId: 't1',
      title: 'Obsolete Label',
      state: 'blocked',
      receivedAt: Date.now()
    })
    // Resolve pins.list FIRST (before workspaces) -> must still reconcile losing t1 before overlay!
    gates.pinsFull?.()
    await flushMicrotasks()
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Moved Title'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Obsolete Label'), false)
    gates.workspacesFull?.()
    await panel.ready
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Moved Title'))
    panel.dispose()
  }

  // Probe 6 (R1.F36): Chained raw moves (t1 -> raw t2 -> raw t3) and conflicting session reassignment on raw t2
  // preserve displaced explicit repo::wa/t1; two distinct explicit bindings before raw wa/t2 stay intact!
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { pinsFull?: () => void; workspacesFull?: () => void } = {}
    let holdPins = true
    let holdWorkspaces = true
    const wsA = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
    const wsOther = { hostId: 'local', workspaceId: 'other::wa', workspaceName: 'other' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (isLocal) return { revision: 0, pins: [] } as never
            if (holdPins) {
              holdPins = false
              await new Promise<void>((resolve) => {
                gates.pinsFull = resolve
              })
            }
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-chain-36' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Chain Pin',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                },
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-reassign-36' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Reassign Pin',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                },
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-multi-36' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Multi Explicit Pin',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            if (isLocal) return { workspaces: [], truncated: false } as never
            if (holdWorkspaces) {
              holdWorkspaces = false
              await new Promise<void>((resolve) => {
                gates.workspacesFull = resolve
              })
            }
            return { workspaces: [wsA, wsOther], truncated: false } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    // (a) Chained raw move: explicit repo::wa/t1 -> raw wa/t2 -> raw wa/t3
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 's-chain-36',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-chain-36',
      state: 'done',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p3',
      terminalId: 't3',
      sessionId: 's-chain-36',
      state: 'done',
      receivedAt: Date.now()
    })
    // (b) Explicit repo::wa/tr1 -> raw wa/tr2 -> tr2 reassigned to another session
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'pr1',
      terminalId: 'tr1',
      sessionId: 's-reassign-36',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'pr2',
      terminalId: 'tr2',
      sessionId: 's-reassign-36',
      state: 'done',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'other::wa',
      workspaceListId: 'other::wa',
      paneKey: 'pr2',
      terminalId: 'tr2',
      sessionId: 's-unrelated',
      state: 'working',
      receivedAt: Date.now()
    })
    // (c) Two distinct explicit bindings (repo::wa/tm1 and other::wa/tm2) before raw wa/tm3
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'pm1',
      terminalId: 'tm1',
      sessionId: 's-multi-36',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'other::wa',
      paneKey: 'pm2',
      terminalId: 'tm2',
      sessionId: 's-multi-36',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'pm3',
      terminalId: 'tm3',
      sessionId: 's-multi-36',
      state: 'done',
      receivedAt: Date.now()
    })
    // Discovery reveals BOTH repo::wa and other::wa -> raw 'wa' is ambiguous!
    gates.pinsFull?.()
    gates.workspacesFull?.()
    await panel.ready
    // All three explicit repo::wa terminal bindings (t1, tr1, tm1) must work for terminal-only Blocked!
    for (const [idx, tid] of [
      [0, 't1'],
      [1, 'tr1'],
      [2, 'tm1']
    ] as const) {
      handlers.onStatus!({
        workspaceId: 'repo::wa',
        workspaceListId: 'repo::wa',
        paneKey: `p-check-${idx}`,
        terminalId: tid,
        state: 'blocked',
        receivedAt: Date.now()
      })
      assert.equal(
        root.findByTestId(`pin-row-${idx}`)!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
        'blocked'
      )
    }
    panel.dispose()
  }

  // Probe 7 (R1.F37): Releasing pinsFull BEFORE explicit A/t1 -> raw wa/t2 -> delayed B::wa
  // must still retain displaced explicit bindings for known A across chained raw moves and reassignments.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { pinsFull?: () => void; workspacesFull?: () => void } = {}
    let holdPins = true
    let holdWorkspaces = true
    const wsA = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
    const wsOther = { hostId: 'local', workspaceId: 'other::wa', workspaceName: 'other' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (isLocal) return { revision: 0, pins: [] } as never
            if (holdPins) {
              holdPins = false
              await new Promise<void>((resolve) => {
                gates.pinsFull = resolve
              })
            }
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-chain-37' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Chain 37',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                },
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-reassign-37' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Reassign 37',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                },
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-multi-37' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Multi 37',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            if (isLocal) return { workspaces: [], truncated: false } as never
            if (holdWorkspaces) {
              holdWorkspaces = false
              await new Promise<void>((resolve) => {
                gates.workspacesFull = resolve
              })
            }
            return { workspaces: [wsA, wsOther], truncated: false } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    // Release pinsFull FIRST so repo::wa is already known while other::wa is still pending!
    gates.pinsFull?.()
    await flushMicrotasks()

    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 's-chain-37',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-chain-37',
      state: 'done',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p3',
      terminalId: 't3',
      sessionId: 's-chain-37',
      state: 'done',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'pr1',
      terminalId: 'tr1',
      sessionId: 's-reassign-37',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'pr2',
      terminalId: 'tr2',
      sessionId: 's-reassign-37',
      state: 'done',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'other::wa',
      workspaceListId: 'other::wa',
      paneKey: 'pr2',
      terminalId: 'tr2',
      sessionId: 's-unrelated-37',
      state: 'working',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'pm1',
      terminalId: 'tm1',
      sessionId: 's-multi-37',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'other::wa',
      paneKey: 'pm2',
      terminalId: 'tm2',
      sessionId: 's-multi-37',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'pm3',
      terminalId: 'tm3',
      sessionId: 's-multi-37',
      state: 'done',
      receivedAt: Date.now()
    })
    gates.workspacesFull?.()
    await panel.ready

    for (const [idx, tid] of [
      [0, 't1'],
      [1, 'tr1'],
      [2, 'tm1']
    ] as const) {
      handlers.onStatus!({
        workspaceId: 'repo::wa',
        workspaceListId: 'repo::wa',
        paneKey: `p-check-37-${idx}`,
        terminalId: tid,
        state: 'blocked',
        receivedAt: Date.now()
      })
      assert.equal(
        root.findByTestId(`pin-row-${idx}`)!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
        'blocked'
      )
    }
    panel.dispose()
  }

  // Probe 8 (R1.F38): Ambiguous raw alias after two distinct explicit bindings must be rejected
  // BEFORE caching a patch so truncated workspaces ([wsA]) cannot leak foreign Done/title onto wsA.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { pinsFull?: () => void; workspacesFull?: () => void } = {}
    let holdPins = true
    let holdWorkspaces = true
    const wsA = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (isLocal) return { revision: 0, pins: [] } as never
            if (holdPins) {
              holdPins = false
              await new Promise<void>((resolve) => {
                gates.pinsFull = resolve
              })
            }
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-leak-38' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Pin A',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            if (isLocal) return { workspaces: [], truncated: false } as never
            if (holdWorkspaces) {
              holdWorkspaces = false
              await new Promise<void>((resolve) => {
                gates.workspacesFull = resolve
              })
            }
            // Truncated workspace list omits other::wa!
            return { workspaces: [wsA], truncated: true } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'pm1',
      terminalId: 'tm1',
      sessionId: 's-leak-38',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'other::wa',
      paneKey: 'pm2',
      terminalId: 'tm2',
      sessionId: 's-leak-38',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'pm3',
      terminalId: 'tm3',
      sessionId: 's-leak-38',
      title: 'Foreign Ambiguous Title',
      state: 'done',
      receivedAt: Date.now()
    })
    gates.pinsFull?.()
    await flushMicrotasks()
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'waiting'
    )
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Foreign Ambiguous Title'), false)
    gates.workspacesFull?.()
    await panel.ready
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'waiting'
    )
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Foreign Ambiguous Title'), false)
    panel.dispose()
  }

  // Probe 9 (R1.F39): Reusing t1 for a different session before discovery still purges t1's
  // obsolete terminal-only patch in BOTH pins-first and workspaces-first resolution orders.
  for (const resolveWorkspacesFirst of [false, true]) {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { pinsFull?: () => void; workspacesFull?: () => void } = {}
    let holdPins = true
    let holdWorkspaces = true
    const wsA = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
    const wsB = { hostId: 'local', workspaceId: 'other::wb', workspaceName: 'beta' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (isLocal) return { revision: 0, pins: [] } as never
            if (holdPins) {
              holdPins = false
              await new Promise<void>((resolve) => {
                gates.pinsFull = resolve
              })
            }
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-reuse-39' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Reuse Pin',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            if (isLocal) return { workspaces: [], truncated: false } as never
            if (holdWorkspaces) {
              holdWorkspaces = false
              await new Promise<void>((resolve) => {
                gates.workspacesFull = resolve
              })
            }
            return { workspaces: [wsA, wsB], truncated: false } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'repo',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 's-reuse-39',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-reuse-39',
      title: 'Moved Title',
      state: 'done',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'repo',
      paneKey: 'p1',
      terminalId: 't1',
      title: 'Obsolete Label',
      state: 'blocked',
      receivedAt: Date.now()
    })
    // Reuse t1 for a different session BEFORE discovery settles!
    handlers.onStatus!({
      workspaceId: 'repo',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 'different-session',
      state: 'working',
      receivedAt: Date.now()
    })
    if (resolveWorkspacesFirst) {
      gates.workspacesFull?.()
      await flushMicrotasks()
      gates.pinsFull?.()
    } else {
      gates.pinsFull?.()
      await flushMicrotasks()
      gates.workspacesFull?.()
    }
    await panel.ready
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Moved Title'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Obsolete Label'), false)
    panel.dispose()
  }

  // Probe 10 (R1.F40): Opaque IDs containing NUL characters must not collide across (workspaceId, sessionId).
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: {
                    kind: 'session',
                    hostId: 'local',
                    workspaceId: 'A',
                    agent: 'claude',
                    sessionId: 'prefix\0suffix'
                  },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Safe Original',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'waiting'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return {
              workspaces: [{ hostId: 'local', workspaceId: 'A', workspaceName: 'alpha' }],
              truncated: false
            } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    handlers.onStatus!({
      workspaceId: 'A\0prefix',
      workspaceListId: 'A\0prefix',
      paneKey: 'p-nul',
      terminalId: 't-nul',
      sessionId: 'suffix',
      title: 'Foreign NUL Title',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'waiting'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Safe Original'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Foreign NUL Title'), false)
    panel.dispose()
  }

  // Probe 11 (R1.F41): Refreshing many rows sharing one sessionId must stay O(N) on liveSessionPatches,
  // not quadratic O(N^2).
  {
    const ROW_COUNT = 512
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const manyPins = Array.from({ length: ROW_COUNT }, (_, idx) => ({
      target: {
        kind: 'session' as const,
        hostId: 'local',
        workspaceId: `ws-perf-${idx}`,
        agent: 'claude',
        sessionId: 's-shared-41'
      },
      snapshot: { workspaceName: `W${idx}` },
      label: `Perf ${idx}`,
      workspaceName: `W${idx}`,
      availability: 'available' as const,
      agentState: 'working' as const
    }))
    const manyWorkspaces = Array.from({ length: ROW_COUNT }, (_, idx) => ({
      hostId: 'local',
      workspaceId: `ws-perf-${idx}`,
      workspaceName: `W${idx}`
    }))
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return { revision: 1, pins: manyPins } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: manyWorkspaces, truncated: false } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready

    let patchMapInstance: Map<unknown, unknown> | null = null
    const origMapSet = Map.prototype.set
    const origMapGet = Map.prototype.get
    Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
      if (
        patchMapInstance === null &&
        typeof key === 'string' &&
        key.startsWith('explicit:') &&
        key.includes('ws-perf-0')
      ) {
        patchMapInstance = this
      }
      return origMapSet.call(this, key, value)
    }
    try {
      for (let i = 0; i < ROW_COUNT; i += 1) {
        handlers.onStatus!({
          workspaceId: `ws-perf-${i}`,
          workspaceListId: `ws-perf-${i}`,
          paneKey: `p-${i}`,
          terminalId: `t-perf-${i}`,
          sessionId: 's-shared-41',
          state: 'done',
          receivedAt: Date.now()
        })
      }
    } finally {
      Map.prototype.set = origMapSet
    }
    assert.ok(patchMapInstance !== null, 'expected to capture internal liveSessionPatches map')

    let patchGets = 0
    Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
      if (this === patchMapInstance) {
        patchGets += 1
      }
      return origMapGet.call(this, key)
    }
    try {
      root.findByTestId('refresh-btn')!.click()
      await flushMicrotasks()
      await flushMicrotasks()
    } finally {
      Map.prototype.get = origMapGet
    }
    // Linear O(N): ~ROW_COUNT gets per overlay (<= ROW_COUNT * 8), far below quadratic 262,656!
    assert.ok(
      patchGets <= ROW_COUNT * 8,
      `expected O(N) liveSessionPatches gets during refresh, got ${patchGets} for ${ROW_COUNT} rows`
    )
    panel.dispose()
  }

  // Probe 12 (R1.F42): After settling with only repo::wa, explicit A/t1 Waiting -> raw wa/t2 Done+foreign title
  // -> explicit unmatched other::wa/t2 for same S must still prune ambiguous raw wa, revert A, and restore t1.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const wsA = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-42' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Pin A 42',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [wsA], truncated: true } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 's-42',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-42',
      title: 'Foreign Unmatched Leak',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    // Unmatched explicit other::wa/t2 arrives after initial load (trackLiveEntry is false for other::wa).
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'other::wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-42',
      state: 'working',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'waiting'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Pin A 42'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Foreign Unmatched Leak'), false)
    // Restored t1 still accepts terminal-only Blocked.
    handlers.onStatus!({
      workspaceId: 'repo::wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p1',
      terminalId: 't1',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'blocked'
    )
    panel.dispose()
  }

  // Probe 13 (R1.F43): Null-workspace push carrying both tb and S must respect tb's existing scope B
  // and must not relabel or mutate A/S.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'ws-a', agent: 'claude', sessionId: 's-43' },
                  snapshot: { workspaceName: 'A' },
                  label: 'Pin A 43',
                  workspaceName: 'A',
                  availability: 'available',
                  agentState: 'waiting'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return {
              workspaces: [{ hostId: 'local', workspaceId: 'ws-a', workspaceName: 'A' }],
              truncated: false
            } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    handlers.onStatus!({
      workspaceId: 'ws-b',
      workspaceListId: 'ws-b',
      paneKey: 'pb',
      terminalId: 'tb',
      sessionId: 's-43',
      state: 'working',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: null as unknown as string,
      paneKey: 'pb',
      terminalId: 'tb',
      sessionId: 's-43',
      title: 'Foreign B Title',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'waiting'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Pin A 43'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Foreign B Title'), false)
    panel.dispose()
  }

  // Probe 14 (R1.F44): Explicit A/t1/S followed by weaker raw wa/t1/S on the same terminal preserves
  // explicit scope so delayed other::wa does not evict t1.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { pinsFull?: () => void; workspacesFull?: () => void } = {}
    let holdPins = true
    let holdWorkspaces = true
    const wsA = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
    const wsOther = { hostId: 'local', workspaceId: 'other::wa', workspaceName: 'other' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (isLocal) return { revision: 0, pins: [] } as never
            if (holdPins) {
              holdPins = false
              await new Promise<void>((resolve) => {
                gates.pinsFull = resolve
              })
            }
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-44' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Same Term 44',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            if (isLocal) return { workspaces: [], truncated: false } as never
            if (holdWorkspaces) {
              holdWorkspaces = false
              await new Promise<void>((resolve) => {
                gates.workspacesFull = resolve
              })
            }
            return { workspaces: [wsA, wsOther], truncated: false } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    gates.pinsFull?.()
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 's-44',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 's-44',
      state: 'done',
      receivedAt: Date.now()
    })
    gates.workspacesFull?.()
    await panel.ready
    handlers.onStatus!({
      workspaceId: 'repo::wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p1',
      terminalId: 't1',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'blocked'
    )
    panel.dispose()
  }

  // Probe 15 (R1.F45): Invalidating a superseded terminal-only state must preserve valid session-derived
  // titles on that patch in BOTH resolution orders.
  for (const resolveWorkspacesFirst of [false, true]) {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const gates: { pinsFull?: () => void; workspacesFull?: () => void } = {}
    let holdPins = true
    let holdWorkspaces = true
    const wsA = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
    const wsB = { hostId: 'local', workspaceId: 'other::wb', workspaceName: 'beta' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (isLocal) return { revision: 0, pins: [] } as never
            if (holdPins) {
              holdPins = false
              await new Promise<void>((resolve) => {
                gates.pinsFull = resolve
              })
            }
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-45' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Original 45',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            if (isLocal) return { workspaces: [], truncated: false } as never
            if (holdWorkspaces) {
              holdWorkspaces = false
              await new Promise<void>((resolve) => {
                gates.workspacesFull = resolve
              })
            }
            return { workspaces: [wsA, wsB], truncated: false } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    handlers.onStatus!({
      workspaceId: 'repo',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 's-45',
      title: 'Valid Session Title',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-45',
      state: 'done',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'repo',
      paneKey: 'p1',
      terminalId: 't1',
      state: 'blocked',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'repo',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 'different-session-45',
      state: 'working',
      receivedAt: Date.now()
    })
    if (resolveWorkspacesFirst) {
      gates.workspacesFull?.()
      await flushMicrotasks()
      gates.pinsFull?.()
    } else {
      gates.pinsFull?.()
      await flushMicrotasks()
      gates.workspacesFull?.()
    }
    await panel.ready
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Valid Session Title'))
    panel.dispose()
  }

  // Probe 16 (R1.F46): Raw-alias refresh scaling across N repoI::waI pins sharing one sessionId
  // must stay O(N) on BOTH liveTerminalSessions AND liveSessionPatches (no quadratic scan).
  {
    const ROW_COUNT = 512
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const manyPins = Array.from({ length: ROW_COUNT }, (_, idx) => ({
      target: {
        kind: 'session' as const,
        hostId: 'local',
        workspaceId: `repo${idx}::wa${idx}`,
        agent: 'claude',
        sessionId: 's-raw-shared-46'
      },
      snapshot: { workspaceName: `R${idx}` },
      label: `Raw ${idx}`,
      workspaceName: `R${idx}`,
      availability: 'available' as const,
      agentState: 'working' as const
    }))
    const manyWorkspaces = Array.from({ length: ROW_COUNT }, (_, idx) => ({
      hostId: 'local',
      workspaceId: `repo${idx}::wa${idx}`,
      workspaceName: `R${idx}`
    }))
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return { revision: 1, pins: manyPins } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: manyWorkspaces, truncated: false } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready

    let terminalMapInstance: Map<unknown, unknown> | null = null
    let patchMapInstance: Map<unknown, unknown> | null = null
    const origMapSet = Map.prototype.set
    const origMapGet = Map.prototype.get
    Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
      if (terminalMapInstance === null && key === 't-raw-0') {
        terminalMapInstance = this
      }
      if (
        patchMapInstance === null &&
        typeof key === 'string' &&
        key.startsWith('raw:') &&
        key.includes('wa0')
      ) {
        patchMapInstance = this
      }
      return origMapSet.call(this, key, value)
    }
    try {
      for (let i = 0; i < ROW_COUNT; i += 1) {
        handlers.onStatus!({
          workspaceId: `wa${i}`,
          paneKey: `p-raw-${i}`,
          terminalId: `t-raw-${i}`,
          sessionId: 's-raw-shared-46',
          state: 'done',
          receivedAt: Date.now()
        })
        // Also seed one raw terminal-only push per row BEFORE refresh (R1.F55).
        handlers.onStatus!({
          workspaceId: `wa${i}`,
          paneKey: `p-raw-${i}`,
          terminalId: `t-raw-${i}`,
          state: 'done',
          receivedAt: Date.now()
        })
      }
    } finally {
      Map.prototype.set = origMapSet
    }
    assert.ok(terminalMapInstance !== null, 'expected to capture internal liveTerminalSessions map')
    assert.ok(patchMapInstance !== null, 'expected to capture internal liveSessionPatches map')

    // Probe 17 (R1.F51 & R1.F55): Explicit no-ops BEFORE refresh with 512 raw terminal-only patches sharing S
    // must stay O(1) on liveSessionPatches (no scan across all 512 rows).
    let explicitNoopPatchGets = 0
    Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
      if (this === patchMapInstance) {
        explicitNoopPatchGets += 1
      }
      return origMapGet.call(this, key)
    }
    try {
      for (let i = 0; i < 32; i += 1) {
        handlers.onStatus!({
          workspaceId: `repo${i}::wa${i}`,
          workspaceListId: `repo${i}::wa${i}`,
          paneKey: `p-raw-${i}`,
          terminalId: `t-raw-${i}`,
          sessionId: 's-raw-shared-46',
          state: 'done',
          receivedAt: Date.now()
        })
      }
    } finally {
      Map.prototype.get = origMapGet
    }
    assert.ok(
      explicitNoopPatchGets <= 128,
      `expected O(1) patch gets per explicit no-op before refresh with 512 terminal-only raw patches, got ${explicitNoopPatchGets}`
    )

    let terminalGets = 0
    let patchGets = 0
    Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
      if (this === terminalMapInstance) {
        terminalGets += 1
      } else if (this === patchMapInstance) {
        patchGets += 1
      }
      return origMapGet.call(this, key)
    }
    try {
      root.findByTestId('refresh-btn')!.click()
      await flushMicrotasks()
      await flushMicrotasks()
    } finally {
      Map.prototype.get = origMapGet
    }
    assert.ok(
      terminalGets <= ROW_COUNT * 10,
      `expected O(N) liveTerminalSessions gets during raw-alias refresh, got ${terminalGets} for ${ROW_COUNT} rows`
    )
    assert.ok(
      patchGets <= ROW_COUNT * 10,
      `expected O(N) liveSessionPatches gets during raw-alias refresh, got ${patchGets} for ${ROW_COUNT} rows`
    )
    panel.dispose()
  }

  // Probe 18 (R1.F47, R1.F52, R1.F53, R1.F54, R1.F57): Conflicting explicit other::wb/t2 (with AND without sessionId,
  // both unlisted AND listed in workspaces) revokes unscoped null/t2/S Done+foreign title, preserves prior explicit
  // A/t1-only Blocked+True A Title, restores t1, and ignores subsequent null/t2-only Waiting; no-op raw wa/t2 Waiting +
  // unmatched explicit B/t2 avoids redundant DOM shell render.
  for (const listWorkspaceB of [false, true]) {
    for (const includeSessionIdOnConflict of [true, false]) {
      const doc = new FakeDocument()
      const root = doc.createElement('div')
      doc.body.appendChild(root)
      const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
      const wsA = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
      const wsB = { hostId: 'local', workspaceId: 'other::wb', workspaceName: 'beta' }
      const api: PanelFrameApi = {
        locale: 'en',
        on(event, handler) {
          if (event === 'agent.status.changed') {
            handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
          }
          return { dispose() {} }
        },
        plugin: {
          async request(name: string) {
            if (name === 'pins.list') {
              return {
                revision: 1,
                pins: [
                  {
                    target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-47' },
                    snapshot: { workspaceName: 'alpha' },
                    label: 'Pin A 47',
                    workspaceName: 'alpha',
                    availability: 'available',
                    agentState: 'working'
                  },
                  {
                    target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-52' },
                    snapshot: { workspaceName: 'alpha' },
                    label: 'Pin A 52',
                    workspaceName: 'alpha',
                    availability: 'available',
                    agentState: 'waiting'
                  }
                ]
              } as never
            }
            if (name === 'pins.workspaces') {
              return {
                workspaces: listWorkspaceB ? [wsA, wsB] : [wsA],
                truncated: !listWorkspaceB
              } as never
            }
            return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
          },
          on() {
            return { dispose() {} }
          }
        }
      }
      const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
        document: doc as unknown as Document
      })
      await panel.ready
      handlers.onStatus!({
        workspaceId: 'repo::wa',
        workspaceListId: 'repo::wa',
        paneKey: 'p1',
        terminalId: 't1',
        sessionId: 's-47',
        state: 'waiting',
        receivedAt: Date.now()
      })
      // R1.F54: Explicit A/t1-only Blocked + True A Title must survive provisional null/t2/S rollback!
      handlers.onStatus!({
        workspaceId: 'repo::wa',
        workspaceListId: 'repo::wa',
        paneKey: 'p1',
        terminalId: 't1',
        title: 'True A Title 47',
        state: 'blocked',
        receivedAt: Date.now()
      })
      handlers.onStatus!({
        workspaceId: null as unknown as string,
        paneKey: 'p2',
        terminalId: 't2',
        sessionId: 's-47',
        title: 'Foreign Unscoped 47',
        state: 'done',
        receivedAt: Date.now()
      })
      assert.equal(
        root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
        'done'
      )
      // R1.F67: raw wa/t2-only Blocked + Wrong Title authored via provisional t2 must ALSO roll back on other::wb/t2 conflict!
      handlers.onStatus!({
        workspaceId: 'wa',
        paneKey: 'p2',
        terminalId: 't2',
        title: 'Wrong Raw Title 47',
        state: 'blocked',
        receivedAt: Date.now()
      })
      assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Wrong Raw Title 47'))
      handlers.onStatus!({
        workspaceId: 'other::wb',
        workspaceListId: 'other::wb',
        paneKey: 'p2',
        terminalId: 't2',
        ...(includeSessionIdOnConflict ? { sessionId: 's-47' } : {}),
        state: 'working',
        receivedAt: Date.now()
      })
      assert.equal(
        root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
        'blocked'
      )
      assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('True A Title 47'))
      assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Foreign Unscoped 47'), false)
      assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Wrong Raw Title 47'), false)
      // Subsequent null/t2-only Waiting must be ignored after t2 rollback (R1.F57)!
      handlers.onStatus!({
        workspaceId: null as unknown as string,
        paneKey: 'p2',
        terminalId: 't2',
        state: 'waiting',
        receivedAt: Date.now()
      })
      assert.equal(
        root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
        'blocked'
      )
      // Restored A/t1-only Waiting works again!
      handlers.onStatus!({
        workspaceId: 'repo::wa',
        workspaceListId: 'repo::wa',
        paneKey: 'p1',
        terminalId: 't1',
        state: 'waiting',
        receivedAt: Date.now()
      })
      assert.equal(
        root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
        'waiting'
      )
      assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Foreign Unscoped 47'), false)

      // R1.F52: raw wa/t2 Waiting (no-op on pin-row-1 already Waiting) + unmatched explicit other::wa/t2 does NOT replace DOM nodes!
      handlers.onStatus!({
        workspaceId: 'wa',
        paneKey: 'p52',
        terminalId: 't52',
        sessionId: 's-52',
        state: 'waiting',
        receivedAt: Date.now()
      })
      const row1Before = root.findByTestId('pin-row-1')
      handlers.onStatus!({
        workspaceId: 'other::wa',
        workspaceListId: 'other::wa',
        paneKey: 'p52',
        terminalId: 't52',
        sessionId: 's-52',
        state: 'working',
        receivedAt: Date.now()
      })
      assert.strictEqual(root.findByTestId('pin-row-1'), row1Before)
      panel.dispose()
    }
  }

  // Probe 19 (R1.F48 & R1.F54): Omitting sessionId on explicit other::wa/t2 still unbinds t2, revokes raw wa overlay,
  // preserves explicit A/t1-only Blocked+True A Title, restores t1, and ignores subsequent null/t2-only Working.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const wsA = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-48' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Pin A 48',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [wsA], truncated: true } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 's-48',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p1',
      terminalId: 't1',
      title: 'True A Title 48',
      state: 'blocked',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-48',
      title: 'Foreign No-Session 48',
      state: 'done',
      receivedAt: Date.now()
    })
    // Omit sessionId on explicit other::wa/t2!
    handlers.onStatus!({
      workspaceId: 'other::wa',
      workspaceListId: 'other::wa',
      paneKey: 'p2',
      terminalId: 't2',
      state: 'working',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'blocked'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('True A Title 48'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Foreign No-Session 48'), false)
    // Subsequent null/t2-only Working must NOT mutate A!
    handlers.onStatus!({
      workspaceId: null as unknown as string,
      paneKey: 'p2',
      terminalId: 't2',
      state: 'working',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'blocked'
    )
    panel.dispose()
  }

  // Probe 20 (R1.F49): Re-indexing explicit bindings when workspaces refresh truncates B prevents raw wa/t2/S leak onto A.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const wsA = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
    const wsB = { hostId: 'local', workspaceId: 'other::wa', workspaceName: 'beta' }
    let truncateWorkspaces = false
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-49' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Pin A 49',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'waiting'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return truncateWorkspaces
              ? ({ workspaces: [wsA], truncated: true } as never)
              : ({ workspaces: [wsA, wsB], truncated: false } as never)
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    handlers.onStatus!({
      workspaceId: 'repo::wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 's-49',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'other::wa',
      workspaceListId: 'other::wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-49',
      state: 'working',
      receivedAt: Date.now()
    })
    // Refresh returns truncated [wsA], dropping wsB from knownLocalWorkspaceIds!
    truncateWorkspaces = true
    root.findByTestId('refresh-btn')!.click()
    await flushMicrotasks()
    await flushMicrotasks()
    // Now raw wa/t2/S Done + foreign title must STILL be rejected because B/t2/S is re-indexed!
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-49',
      title: 'Foreign B 49',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'waiting'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Pin A 49'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Foreign B 49'), false)
    panel.dispose()
  }

  // Probe 21 (R1.F50): Direct rebind A/t2/S Done without title on a settled pin reconciles superseded
  // A/t1-only Old Title back to Valid Title.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const wsA = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-50' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Original 50',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [wsA], truncated: false } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    handlers.onStatus!({
      workspaceId: 'repo::wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p1',
      terminalId: 't1',
      sessionId: 's-50',
      title: 'Valid Title 50',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'repo::wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p1',
      terminalId: 't1',
      title: 'Old Title 50',
      state: 'working',
      receivedAt: Date.now()
    })
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Old Title 50'))
    handlers.onStatus!({
      workspaceId: 'repo::wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-50',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Valid Title 50'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Old Title 50'), false)
    panel.dispose()
  }

  // Probe 22 (R1.F56): With 512 pins sharing S where only pin 0 is explicitly patched Done,
  // 32 unmatched explicit B_i/t_i pushes sharing S must NOT scan livePatchedOriginals or re-render.
  {
    const ROW_COUNT = 512
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const manyPins = Array.from({ length: ROW_COUNT }, (_, idx) => ({
      target: {
        kind: 'session' as const,
        hostId: 'local',
        workspaceId: `repo${idx}::wa${idx}`,
        agent: 'claude',
        sessionId: 's-explicit-56'
      },
      snapshot: { workspaceName: `R${idx}` },
      label: `Explicit ${idx}`,
      workspaceName: `R${idx}`,
      availability: 'available' as const,
      agentState: 'working' as const
    }))
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') return { revision: 1, pins: manyPins } as never
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready

    let originalsMapInstance: Map<unknown, unknown> | null = null
    const origMapSet = Map.prototype.set
    const origMapGet = Map.prototype.get
    Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
      if (
        originalsMapInstance === null &&
        typeof key === 'string' &&
        key.startsWith('pin|') &&
        value !== null &&
        typeof value === 'object' &&
        'baselineLiveSeq' in value
      ) {
        originalsMapInstance = this
      }
      return origMapSet.call(this, key, value)
    }
    try {
      handlers.onStatus!({
        workspaceId: 'repo0::wa0',
        workspaceListId: 'repo0::wa0',
        paneKey: 'p-0',
        terminalId: 't-0',
        sessionId: 's-explicit-56',
        state: 'done',
        receivedAt: Date.now()
      })
    } finally {
      Map.prototype.set = origMapSet
    }
    assert.ok(originalsMapInstance !== null, 'expected to capture internal livePatchedOriginals object map')

    const row0Before = root.findByTestId('pin-row-0')
    let originalsGets = 0
    Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
      if (this === originalsMapInstance) {
        originalsGets += 1
      }
      return origMapGet.call(this, key)
    }
    try {
      for (let i = 0; i < 32; i += 1) {
        handlers.onStatus!({
          workspaceId: `other${i}::wb${i}`,
          workspaceListId: `other${i}::wb${i}`,
          paneKey: `p-foreign-${i}`,
          terminalId: `t-foreign-${i}`,
          sessionId: 's-explicit-56',
          state: 'working',
          receivedAt: Date.now()
        })
      }
    } finally {
      Map.prototype.get = origMapGet
    }
    assert.equal(originalsGets, 0, `expected 0 livePatchedOriginals.get calls, got ${originalsGets}`)
    assert.strictEqual(root.findByTestId('pin-row-0'), row0Before)
    panel.dispose()
  }

  // Probe 23 (R1.F58): 512 active pins with distinct sessionIds + 1 explicit Working no-op per pin + 32 foreign
  // explicit pushes stay strictly O(1) per push on activeSessionTargetsById (no quadratic eviction scan past 128).
  {
    const ROW_COUNT = 512
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const manyPins = Array.from({ length: ROW_COUNT }, (_, idx) => ({
      target: {
        kind: 'session' as const,
        hostId: 'local',
        workspaceId: `repo${idx}::wa${idx}`,
        agent: 'claude',
        sessionId: `sid-distinct-${idx}`
      },
      snapshot: { workspaceName: `R${idx}` },
      label: `Distinct ${idx}`,
      workspaceName: `R${idx}`,
      availability: 'available' as const,
      agentState: 'working' as const
    }))
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') return { revision: 1, pins: manyPins } as never
          if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    let activeTargetsByIdMap: Map<unknown, unknown> | null = null
    const origMapSet = Map.prototype.set
    const origMapHas = Map.prototype.has
    Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
      if (activeTargetsByIdMap === null && key === 'sid-distinct-0' && Array.isArray(value)) {
        activeTargetsByIdMap = this
      }
      return origMapSet.call(this, key, value)
    }
    let panel: MountedGlobalPinsPanel
    try {
      panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
        document: doc as unknown as Document
      })
      await panel.ready
    } finally {
      Map.prototype.set = origMapSet
    }
    assert.ok(activeTargetsByIdMap !== null, 'expected to capture activeSessionTargetsById map')

    let activeHasCalls = 0
    Map.prototype.has = function (this: Map<unknown, unknown>, key: unknown) {
      if (this === activeTargetsByIdMap) {
        activeHasCalls += 1
      }
      return origMapHas.call(this, key)
    }
    try {
      for (let i = 0; i < ROW_COUNT; i += 1) {
        handlers.onStatus!({
          workspaceId: `repo${i}::wa${i}`,
          workspaceListId: `repo${i}::wa${i}`,
          paneKey: `p-dist-${i}`,
          terminalId: `t-dist-${i}`,
          sessionId: `sid-distinct-${i}`,
          state: 'working',
          receivedAt: Date.now()
        })
      }
      for (let i = 0; i < 32; i += 1) {
        handlers.onStatus!({
          workspaceId: `foreign${i}::wb${i}`,
          workspaceListId: `foreign${i}::wb${i}`,
          paneKey: `p-fdist-${i}`,
          terminalId: `t-fdist-${i}`,
          sessionId: `sid-foreign-${i}`,
          state: 'working',
          receivedAt: Date.now()
        })
      }
    } finally {
      Map.prototype.has = origMapHas
    }
    assert.ok(
      activeHasCalls <= ROW_COUNT * 4,
      `expected O(N) activeSessionTargetsById.has calls across ${ROW_COUNT} distinct active + 32 foreign pushes, got ${activeHasCalls}`
    )
    panel.dispose()
  }

  // Probe 24 (R1.F60, R1.F62, R1.F63):
  // (a) Confirming raw-alias / provisional-unscoped terminal via explicit A/t2-only (with OR without prior t1)
  //     promotes binding to explicit so colliding explicit other::wa/t3/S cannot evict t2.
  // (b) Confirming provisional raw wa/t2/S via explicit A/t2-only Blocked without title cleans superseded
  //     A/t1-only Old Title back to Valid Title.
  for (const seedRawT1 of [true, false]) {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const wsA = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-60' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Pin A 60',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                },
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-63' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Original 63',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [wsA], truncated: true } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    if (seedRawT1) {
      handlers.onStatus!({
        workspaceId: 'wa',
        paneKey: 'p1',
        terminalId: 't1',
        sessionId: 's-60',
        state: 'working',
        receivedAt: Date.now()
      })
    }
    handlers.onStatus!({
      workspaceId: null as unknown as string,
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-60',
      state: 'done',
      receivedAt: Date.now()
    })
    // Explicit A/t2-only confirms t2 on repo::wa (promotes explicitListId=true and rekeys reverse index)
    handlers.onStatus!({
      workspaceId: 'repo::wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p2',
      terminalId: 't2',
      state: 'waiting',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'waiting'
    )
    // Colliding explicit other::wa/t3/S must NOT evict confirmed explicit A/t2!
    handlers.onStatus!({
      workspaceId: 'other::wa',
      workspaceListId: 'other::wa',
      paneKey: 'p3',
      terminalId: 't3',
      sessionId: 's-60',
      state: 'done',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'repo::wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p2',
      terminalId: 't2',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'blocked'
    )

    // R1.F63: A/t1/S Valid Title -> A/t1-only Old Title -> raw wa/t2/S Done -> explicit A/t2-only Blocked restores Valid Title!
    handlers.onStatus!({
      workspaceId: 'repo::wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p63-1',
      terminalId: 't63-1',
      sessionId: 's-63',
      title: 'Valid Title 63',
      state: 'waiting',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'repo::wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p63-1',
      terminalId: 't63-1',
      title: 'Old Title 63',
      state: 'working',
      receivedAt: Date.now()
    })
    assert.ok(root.findByTestId('pin-row-1')!.textContent.includes('Old Title 63'))
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p63-2',
      terminalId: 't63-2',
      sessionId: 's-63',
      state: 'done',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'repo::wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p63-2',
      terminalId: 't63-2',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-1')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'blocked'
    )
    assert.ok(root.findByTestId('pin-row-1')!.textContent.includes('Valid Title 63'))
    assert.equal(root.findByTestId('pin-row-1')!.textContent.includes('Old Title 63'), false)
    panel.dispose()
  }

  // Probe 24b (R1.F66): raw wa/t2/S Blocked Wrong Title followed by explicit workspaceListId='wa'/t2 Working
  // (with OR without sessionId) directly contradicts t2's raw alias and rolls repo::wa back to baseline!
  for (const includeSessionId of [true, false]) {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const wsA = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-66' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'True A 66',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [wsA], truncated: true } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-66',
      title: 'Wrong Title 66',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'blocked'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Wrong Title 66'))
    handlers.onStatus!({
      workspaceId: 'wa',
      workspaceListId: 'wa',
      paneKey: 'p2',
      terminalId: 't2',
      ...(includeSessionId ? { sessionId: 's-66' } : {}),
      state: 'working',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('True A 66'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Wrong Title 66'), false)
    // R1.F70: A subsequent raw wa/t2/S Done Foreign Again on the same terminal must be rejected
    // because t2 has explicit terminal-specific workspace evidence 'wa' (!== 'repo::wa').
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-66',
      title: 'Foreign Again',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('True A 66'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Foreign Again'), false)
    panel.dispose()
  }

  // Probe 24c (R1.F69): Provisional raw wa/t2 terminal-only Blocked + 'Terminal Only' followed by
  // explicit other::wb/t2 Working (different suffix, with OR without sessionId) must unbind t2 and clear
  // its terminal-owned fields so Pin A reverts immediately and ignores subsequent null/t2-only Waiting 'Late Title'.
  for (const includeSessionId of [false, true]) {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const wsA = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-69' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'True A 69',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [wsA], truncated: true } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-69',
      state: 'working',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p2',
      terminalId: 't2',
      title: 'Terminal Only',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'blocked'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Terminal Only'))
    handlers.onStatus!({
      workspaceId: 'other::wb',
      workspaceListId: 'other::wb',
      paneKey: 'p2',
      terminalId: 't2',
      ...(includeSessionId ? { sessionId: 's-69' } : {}),
      state: 'working',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('True A 69'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Terminal Only'), false)
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'p2',
      terminalId: 't2',
      title: 'Late Title',
      state: 'waiting',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('True A 69'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Late Title'), false)
    // R1.F72: Unscoped null/t2/S Done then null/t2-only Waiting must consult explicit terminal scope
    // ('other::wb') before unscoped matching and must NOT rebind t2 onto repo::wa or leak status.
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-69',
      state: 'done',
      receivedAt: Date.now()
    })
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'p2',
      terminalId: 't2',
      state: 'waiting',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('True A 69'))
    panel.dispose()
  }

  // Probe 24c-2 (R1.F75 & R1.F78): Settled repo::wa/S receives raw wa/t2/S Done 'Foreign Again',
  // optionally followed by raw wa/t3/S Waiting (no title, evicting t2 from liveTerminalSessions),
  // then explicit other::wb/t2 Working (with OR without S). Pin A must roll back t2-authored
  // provisional fields ('Foreign Again', and Done when t3 did not supersede) while preserving t3 Waiting!
  // R1.F81: Also covers intervening raw wc/t2/S moving liveTerminalSessions.get(t2) to wc before explicit other::wb/t2.
  for (const interveningRawWc of [false, true]) {
    for (const t3Supersedes of [false, true]) {
      for (const includeSessionId of [false, true]) {
        const doc = new FakeDocument()
        const root = doc.createElement('div')
        doc.body.appendChild(root)
        const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
        const wsA = { hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }
        const api: PanelFrameApi = {
          locale: 'en',
          on(event, handler) {
            if (event === 'agent.status.changed') {
              handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
            }
            return { dispose() {} }
          },
          plugin: {
            async request(name: string) {
              if (name === 'pins.list') {
                return {
                  revision: 1,
                  pins: [
                    {
                      target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-75' },
                      snapshot: { workspaceName: 'alpha' },
                      label: 'True A 75',
                      workspaceName: 'alpha',
                      availability: 'available',
                      agentState: 'working'
                    }
                  ]
                } as never
              }
              if (name === 'pins.workspaces') {
                return { workspaces: [wsA], truncated: true } as never
              }
              return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
            },
            on() {
              return { dispose() {} }
            }
          }
        }
        const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
          document: doc as unknown as Document
        })
        await panel.ready
        handlers.onStatus!({
          workspaceId: 'wa',
          paneKey: 'p2',
          terminalId: 't2',
          sessionId: 's-75',
          title: 'Foreign Again',
          state: 'done',
          receivedAt: Date.now()
        })
        assert.equal(
          root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
          'done'
        )
        assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Foreign Again'))
        if (t3Supersedes) {
          handlers.onStatus!({
            workspaceId: 'wa',
            paneKey: 'p3',
            terminalId: 't3',
            sessionId: 's-75',
            state: 'waiting',
            receivedAt: Date.now()
          })
          assert.equal(
            root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
            'waiting'
          )
          assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Foreign Again'))
        }
        if (interveningRawWc) {
          handlers.onStatus!({
            workspaceId: 'wc',
            paneKey: 'p2',
            terminalId: 't2',
            sessionId: 's-75',
            state: 'working',
            receivedAt: Date.now()
          })
        }
        handlers.onStatus!({
          workspaceId: 'other::wb',
          workspaceListId: 'other::wb',
          paneKey: 'p2',
          terminalId: 't2',
          ...(includeSessionId ? { sessionId: 's-75' } : {}),
          state: 'working',
          receivedAt: Date.now()
        })
        assert.equal(
          root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
          t3Supersedes ? 'waiting' : 'working',
          `interveningRawWc=${interveningRawWc} t3Supersedes=${t3Supersedes} includeSessionId=${includeSessionId} unexpected status after explicit other::wb/t2`
        )
        assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('True A 75'))
        assert.equal(
          root.findByTestId('pin-row-0')!.textContent.includes('Foreign Again'),
          false,
          `interveningRawWc=${interveningRawWc} t3Supersedes=${t3Supersedes} includeSessionId=${includeSessionId} retained Foreign Again after explicit other::wb/t2`
        )
        panel.dispose()
      }
    }
  }

  // Probe 24d (R1.F70, R1.F71, R1.F76, R1.F79, & R1.F82 true pre-discovery): With pins.workspaces returning []
  // and pins.list held (repo::wa completely unknown before settlement), verify all pre-discovery terminal-evidence
  // sequences — including consistent suffix explicit other::wa/t2 followed by 128 cache evictions — never leak
  // Done/'Foreign Again' onto repo::wa when pins.list resolves.
  for (const scenario of [
    'expWaThenRaw',
    'rawThenExpWaWithS',
    'rawThenExpWaNoS',
    'expWbThenRaw',
    'rawT2ThenRawT3ThenExpWaWithS',
    'rawT2ThenRawT3ThenExpWaNoS',
    'rawT2ThenRawT3ThenExpOtherWaWithS',
    'rawT2ThenRawT3ThenExpOtherWaNoS',
    'expOtherWaNoSThenRawT2',
    'rawT2ThenExpOtherWaNoS'
  ] as const) {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    let releaseList: (() => void) | undefined
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (isLocal) return { revision: 0, pins: [] } as never
            await new Promise<void>((resolve) => {
              releaseList = resolve
            })
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-70' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'True A 70',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [], truncated: true } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    if (scenario === 'expWaThenRaw') {
      handlers.onStatus!({
        workspaceId: 'wa',
        workspaceListId: 'wa',
        paneKey: 'p2',
        terminalId: 't2',
        sessionId: 's-70',
        state: 'working',
        receivedAt: Date.now()
      })
      handlers.onStatus!({
        workspaceId: 'wa',
        paneKey: 'p2',
        terminalId: 't2',
        sessionId: 's-70',
        title: 'Foreign Again',
        state: 'done',
        receivedAt: Date.now()
      })
    } else if (scenario === 'rawThenExpWaWithS' || scenario === 'rawThenExpWaNoS') {
      handlers.onStatus!({
        workspaceId: 'wa',
        paneKey: 'p2',
        terminalId: 't2',
        sessionId: 's-70',
        title: 'Foreign Again',
        state: 'done',
        receivedAt: Date.now()
      })
      handlers.onStatus!({
        workspaceId: 'wa',
        workspaceListId: 'wa',
        paneKey: 'p2',
        terminalId: 't2',
        ...(scenario === 'rawThenExpWaWithS' ? { sessionId: 's-70' } : {}),
        state: 'working',
        receivedAt: Date.now()
      })
    } else if (
      scenario === 'rawT2ThenRawT3ThenExpWaWithS' ||
      scenario === 'rawT2ThenRawT3ThenExpWaNoS'
    ) {
      handlers.onStatus!({
        workspaceId: 'wa',
        paneKey: 'p2',
        terminalId: 't2',
        sessionId: 's-70',
        title: 'Foreign Again',
        state: 'done',
        receivedAt: Date.now()
      })
      handlers.onStatus!({
        workspaceId: 'wa',
        paneKey: 'p3',
        terminalId: 't3',
        sessionId: 's-70',
        state: 'working',
        receivedAt: Date.now()
      })
      handlers.onStatus!({
        workspaceId: 'wa',
        workspaceListId: 'wa',
        paneKey: 'p2',
        terminalId: 't2',
        ...(scenario === 'rawT2ThenRawT3ThenExpWaWithS' ? { sessionId: 's-70' } : {}),
        state: 'working',
        receivedAt: Date.now()
      })
      // R1.F79: Flood 128 unrelated explicit terminal events (evicting t2 from explicitTerminalScopeById)
      // before pins.list settles; t2-authored 'Foreign Again' was invalidated immediately so it never reappears!
      for (let i = 0; i < 128; i += 1) {
        handlers.onStatus!({
          workspaceId: `unrelated${i}::ws${i}`,
          workspaceListId: `unrelated${i}::ws${i}`,
          paneKey: `p-evict-${i}`,
          terminalId: `t-evict-${i}`,
          state: 'working',
          receivedAt: Date.now()
        })
      }
    } else if (
      scenario === 'rawT2ThenRawT3ThenExpOtherWaWithS' ||
      scenario === 'rawT2ThenRawT3ThenExpOtherWaNoS' ||
      scenario === 'rawT2ThenExpOtherWaNoS' ||
      scenario === 'expOtherWaNoSThenRawT2'
    ) {
      // R1.F82: Pre-discovery consistent suffix explicit other::wa/t2 retains per-field explicit scope on t2's
      // raw fields so 128 unrelated explicit events evicting explicitTerminalScopeById never allow leak onto repo::wa.
      if (scenario === 'expOtherWaNoSThenRawT2') {
        handlers.onStatus!({
          workspaceId: 'other::wa',
          workspaceListId: 'other::wa',
          paneKey: 'p2',
          terminalId: 't2',
          state: 'working',
          receivedAt: Date.now()
        })
        handlers.onStatus!({
          workspaceId: 'wa',
          paneKey: 'p2',
          terminalId: 't2',
          sessionId: 's-70',
          title: 'Foreign Again',
          state: 'done',
          receivedAt: Date.now()
        })
      } else {
        handlers.onStatus!({
          workspaceId: 'wa',
          paneKey: 'p2',
          terminalId: 't2',
          sessionId: 's-70',
          title: 'Foreign Again',
          state: 'done',
          receivedAt: Date.now()
        })
        if (scenario !== 'rawT2ThenExpOtherWaNoS') {
          handlers.onStatus!({
            workspaceId: 'wa',
            paneKey: 'p3',
            terminalId: 't3',
            sessionId: 's-70',
            state: 'working',
            receivedAt: Date.now()
          })
        }
        handlers.onStatus!({
          workspaceId: 'other::wa',
          workspaceListId: 'other::wa',
          paneKey: 'p2',
          terminalId: 't2',
          ...(scenario === 'rawT2ThenRawT3ThenExpOtherWaWithS' ? { sessionId: 's-70' } : {}),
          state: 'working',
          receivedAt: Date.now()
        })
      }
      for (let i = 0; i < 128; i += 1) {
        handlers.onStatus!({
          workspaceId: `unrelated82-${i}::ws${i}`,
          workspaceListId: `unrelated82-${i}::ws${i}`,
          paneKey: `p-evict82-${i}`,
          terminalId: `t-evict82-${i}`,
          state: 'working',
          receivedAt: Date.now()
        })
      }
    } else {
      handlers.onStatus!({
        workspaceId: 'other::wb',
        workspaceListId: 'other::wb',
        paneKey: 'p2',
        terminalId: 't2',
        sessionId: 's-70',
        state: 'working',
        receivedAt: Date.now()
      })
      handlers.onStatus!({
        workspaceId: 'wa',
        paneKey: 'p2',
        terminalId: 't2',
        sessionId: 's-70',
        title: 'Foreign Again',
        state: 'done',
        receivedAt: Date.now()
      })
    }
    releaseList?.()
    await panel.ready
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working',
      `scenario=${scenario} leaked agentState onto repo::wa`
    )
    assert.ok(
      root.findByTestId('pin-row-0')!.textContent.includes('True A 70'),
      `scenario=${scenario} overwrote baseline label on repo::wa`
    )
    assert.equal(
      root.findByTestId('pin-row-0')!.textContent.includes('Foreign Again'),
      false,
      `scenario=${scenario} leaked Foreign Again onto repo::wa`
    )
    // R1.F85: Post-ready null-workspace t2-only push must NOT patch repo::wa (even after 128 evictions).
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'p2',
      terminalId: 't2',
      title: 'Late Foreign',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working',
      `scenario=${scenario} promoted contradicted t2 binding and applied Late Blocked`
    )
    assert.equal(
      root.findByTestId('pin-row-0')!.textContent.includes('Late Foreign'),
      false,
      `scenario=${scenario} promoted contradicted t2 binding and applied Late Foreign`
    )
    panel.dispose()
  }

  // Probe 24e (R1.F86): Literal pin 'wa' must reject raw wa/t2/S Done/'Foreign Again' when t2 has explicit
  // other::wa scope — both pre-discovery (with 0 AND 128 evictions) and after discovery in both orders —
  // and must never promote t2 for subsequent null-workspace pushes.
  for (const mode of [
    'preDiscovery0Evict',
    'preDiscovery128Evict',
    'liveExpThenRaw',
    'liveRawThenExp'
  ] as const) {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    let releaseList: (() => void) | undefined
    const holdPreDiscovery = mode === 'preDiscovery0Evict' || mode === 'preDiscovery128Evict'
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (holdPreDiscovery) {
              if (isLocal) return { revision: 0, pins: [] } as never
              await new Promise<void>((resolve) => {
                releaseList = resolve
              })
            }
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'wa', agent: 'claude', sessionId: 's-86' },
                  snapshot: { workspaceName: 'wa-exact' },
                  label: 'Literal WA 86',
                  workspaceName: 'wa-exact',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return {
              workspaces: holdPreDiscovery
                ? []
                : [{ hostId: 'local', workspaceId: 'wa', workspaceName: 'wa-exact' }],
              truncated: true
            } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    if (holdPreDiscovery) {
      await flushMicrotasks()
    } else {
      await panel.ready
    }
    if (mode === 'liveRawThenExp') {
      handlers.onStatus!({
        workspaceId: 'wa',
        paneKey: 'p2',
        terminalId: 't2',
        sessionId: 's-86',
        title: 'Foreign Again',
        state: 'done',
        receivedAt: Date.now()
      })
      handlers.onStatus!({
        workspaceId: 'other::wa',
        workspaceListId: 'other::wa',
        paneKey: 'p2',
        terminalId: 't2',
        state: 'working',
        receivedAt: Date.now()
      })
    } else {
      handlers.onStatus!({
        workspaceId: 'other::wa',
        workspaceListId: 'other::wa',
        paneKey: 'p2',
        terminalId: 't2',
        state: 'working',
        receivedAt: Date.now()
      })
      handlers.onStatus!({
        workspaceId: 'wa',
        paneKey: 'p2',
        terminalId: 't2',
        sessionId: 's-86',
        title: 'Foreign Again',
        state: 'done',
        receivedAt: Date.now()
      })
      if (mode === 'preDiscovery128Evict') {
        for (let i = 0; i < 128; i += 1) {
          handlers.onStatus!({
            workspaceId: `unrelated86-${i}::ws${i}`,
            workspaceListId: `unrelated86-${i}::ws${i}`,
            paneKey: `p-evict86-${i}`,
            terminalId: `t-evict86-${i}`,
            state: 'working',
            receivedAt: Date.now()
          })
        }
      }
    }
    if (holdPreDiscovery) {
      releaseList?.()
      await panel.ready
    }
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working',
      `mode=${mode} leaked Done onto literal wa`
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Literal WA 86'))
    assert.equal(
      root.findByTestId('pin-row-0')!.textContent.includes('Foreign Again'),
      false,
      `mode=${mode} leaked Foreign Again onto literal wa`
    )
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'p2',
      terminalId: 't2',
      title: 'Late Foreign',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working',
      `mode=${mode} allowed post-ready null-ws t2 push onto literal wa`
    )
    assert.equal(
      root.findByTestId('pin-row-0')!.textContent.includes('Late Foreign'),
      false,
      `mode=${mode} leaked Late Foreign onto literal wa`
    )
    // R1.F90: Repeat raw wa/t2/s-86 Blocked 'More Foreign' after ready (even after 128 evictions)
    // must STILL be rejected on literal wa via retained author contradiction evidence!
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-86',
      title: 'More Foreign',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working',
      `mode=${mode} allowed repeat raw wa/t2/s-86 Blocked onto literal wa`
    )
    assert.equal(
      root.findByTestId('pin-row-0')!.textContent.includes('More Foreign'),
      false,
      `mode=${mode} leaked More Foreign onto literal wa`
    )
    panel.dispose()
  }

  // Probe 25 (R1.F64 & R1.F65): Conflict no-ops (both distinct AND shared sessionId) must NOT rescan
  // unrelated pins (0 unrelated pin.target AND target.workspaceId getter reads for rows >= 32).
  for (const sharedSessionId of [false, true]) {
    const ROW_COUNT = 128
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    let unrelatedTargetReads = 0
    let unrelatedWorkspaceReads = 0
    let unrelatedWorkspaceChoiceReads = 0
    let countUnrelated = false
    const manyWorkspaces = Array.from({ length: 128 }, (_, idx) => {
      const wsId = idx === 127 ? 'repoBrowse::wb0' : `repoWs::w${idx}`
      const ws: Record<string, unknown> = {
        hostId: 'local',
        workspaceName: idx === 127 ? 'RB0' : `W${idx}`
      }
      Object.defineProperty(ws, 'workspaceId', {
        enumerable: true,
        get() {
          if (countUnrelated && idx < 100) {
            unrelatedWorkspaceChoiceReads += 1
          }
          return wsId
        }
      })
      return ws
    })
    const manyPins = Array.from({ length: ROW_COUNT }, (_, idx) => {
      const wsId = `repo${idx}::wa${idx}`
      const target = {
        kind: 'session' as const,
        hostId: 'local',
        agent: 'claude',
        sessionId: sharedSessionId ? 'sid-conflict-shared' : `sid-conflict-${idx}`
      } as { kind: 'session'; hostId: string; workspaceId: string; agent: string; sessionId: string }
      Object.defineProperty(target, 'workspaceId', {
        enumerable: true,
        get() {
          if (countUnrelated && idx >= 32) {
            unrelatedWorkspaceReads += 1
          }
          return wsId
        }
      })
      const item = {
        snapshot: { workspaceName: `R${idx}` },
        label: `Conflict ${idx}`,
        workspaceName: `R${idx}`,
        availability: 'available' as const,
        agentState: 'working' as const
      }
      Object.defineProperty(item, 'target', {
        enumerable: true,
        get() {
          if (countUnrelated && idx >= 32) {
            unrelatedTargetReads += 1
          }
          return target
        }
      })
      return item
    })
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') return { revision: 1, pins: manyPins } as never
          if (name === 'pins.workspaces') {
            return {
              workspaces: manyWorkspaces,
              truncated: false
            } as never
          }
          if (name === 'pins.candidates') {
            return {
              workspace: { hostId: 'local', workspaceId: 'repoBrowse::wb0', workspaceName: 'RB0' },
              candidates: [
                {
                  kind: 'session',
                  target: {
                    kind: 'session',
                    hostId: 'local',
                    workspaceId: 'repoBrowse::wb0',
                    agent: 'claude',
                    sessionId: 'sid-browse-unpinned'
                  },
                  label: 'Browse Unpinned',
                  alreadyPinned: false,
                  agentState: 'working'
                }
              ],
              truncated: false,
              sessionsSupported: true
            } as never
          }
          return {
            workspace: { hostId: 'local', workspaceId: 'repo0::wa0', workspaceName: 'R0' },
            candidates: [
              {
                kind: 'session',
                target: {
                  kind: 'session',
                  hostId: 'local',
                  workspaceId: 'repo0::wa0',
                  agent: 'claude',
                  sessionId: 'sid-quick-unpinned'
                },
                label: 'Quick Unpinned',
                alreadyPinned: false,
                agentState: 'working'
              }
            ],
            truncated: false,
            sessionsSupported: true
          } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    // Expand BOTH Quick Pin and Browse (paging to page 2 and selecting the last workspace repoBrowse::wb0
    // at index 127) so R1.F92 + R1.F94 verify 0 off-page pin reads AND 0 off-page workspace reads
    // even when all three sections are expanded and a pin retitle or Browse title rollback re-renders.
    root.findByTestId('section-toggle-quickPin')!.click()
    root.findByTestId('section-toggle-browse')!.click()
    const browseSection = root.findByTestId('browse-section')!
    const wsNextBtn = browseSection.findAll(
      (b) =>
        b.tagName === 'BUTTON' &&
        (b.textContent.includes('Next') || Boolean(b.getAttribute('aria-label')?.includes('Next')))
    )[0]
    assert.ok(wsNextBtn !== undefined, 'expected Browse workspace pagination Next button')
    wsNextBtn.click()
    const wsSelect = root.findByTestId('workspace-select')!
    wsSelect.value = wsSelect.children[wsSelect.children.length - 1]!.value
    wsSelect.dispatch('change')
    await flushMicrotasks()
    await flushMicrotasks()
    for (let i = 0; i < 32; i += 1) {
      handlers.onStatus!({
        workspaceId: `wa${i}`,
        paneKey: `p-c-${i}`,
        terminalId: `t-c-${i}`,
        sessionId: sharedSessionId ? 'sid-conflict-shared' : `sid-conflict-${i}`,
        state: i === 0 ? 'waiting' : 'working',
        receivedAt: Date.now()
      })
    }
    const row0Before = root.findByTestId('pin-row-0')
    assert.ok(row0Before !== null)
    assert.equal(
      row0Before.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'waiting'
    )
    countUnrelated = true
    for (let i = 0; i < 32; i += 1) {
      handlers.onStatus!({
        workspaceId: `other${i}::wa${i}`,
        workspaceListId: `other${i}::wa${i}`,
        paneKey: `p-c-${i}`,
        terminalId: `t-c-${i}`,
        state: 'working',
        receivedAt: Date.now()
      })
    }
    countUnrelated = false
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working',
      `expected row 0 to roll back from waiting to working on conflict (shared=${sharedSessionId})`
    )
    assert.equal(
      unrelatedTargetReads,
      0,
      `expected 0 unrelated pin.target reads across rollback+conflicts (shared=${sharedSessionId}), got ${unrelatedTargetReads}`
    )
    assert.equal(
      unrelatedWorkspaceReads,
      0,
      `expected 0 unrelated target.workspaceId reads across rollback+conflicts (shared=${sharedSessionId}), got ${unrelatedWorkspaceReads}`
    )
    assert.strictEqual(root.findByTestId('pin-row-0'), row0Before)
    // R1.F92: Real state-only push on row 0 (Working -> Waiting) AND title change on row 0
    // (cached collision label groups) must both read 0 unrelated targets/workspaceIds at indices >= 32!
    countUnrelated = true
    handlers.onStatus!({
      workspaceId: 'repo0::wa0',
      workspaceListId: 'repo0::wa0',
      paneKey: 'p-c-0',
      terminalId: 't-c-0',
      sessionId: sharedSessionId ? 'sid-conflict-shared' : 'sid-conflict-0',
      state: 'waiting',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'waiting',
      `expected row 0 status pill to update in-place to waiting (shared=${sharedSessionId})`
    )
    assert.strictEqual(root.findByTestId('pin-row-0'), row0Before)
    handlers.onStatus!({
      workspaceId: 'repo0::wa0',
      workspaceListId: 'repo0::wa0',
      paneKey: 'p-c-0',
      terminalId: 't-c-0',
      sessionId: sharedSessionId ? 'sid-conflict-shared' : 'sid-conflict-0',
      title: 'Retitled Row Zero',
      state: 'done',
      receivedAt: Date.now()
    })
    // Also exercise Browse candidate title change + raw-conflict title rollback with all sections expanded.
    handlers.onStatus!({
      workspaceId: 'wb0',
      paneKey: 'p-br-0',
      terminalId: 't-br-0',
      sessionId: 'sid-browse-unpinned',
      title: 'Browse Retitled',
      state: 'waiting',
      receivedAt: Date.now()
    })
    assert.ok(root.findByTestId('candidate-select')!.textContent.includes('Browse Retitled'))
    handlers.onStatus!({
      workspaceId: 'otherBrowse::wb0',
      workspaceListId: 'otherBrowse::wb0',
      paneKey: 'p-br-0',
      terminalId: 't-br-0',
      state: 'working',
      receivedAt: Date.now()
    })
    countUnrelated = false
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Retitled Row Zero'))
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    assert.ok(root.findByTestId('candidate-select')!.textContent.includes('Browse Unpinned'))
    assert.equal(root.findByTestId('candidate-select')!.textContent.includes('Browse Retitled'), false)
    assert.equal(
      unrelatedTargetReads,
      0,
      `expected 0 unrelated pin.target reads across state+retitle+browseRollback (shared=${sharedSessionId}), got ${unrelatedTargetReads}`
    )
    assert.equal(
      unrelatedWorkspaceReads,
      0,
      `expected 0 unrelated target.workspaceId reads across state+retitle+browseRollback (shared=${sharedSessionId}), got ${unrelatedWorkspaceReads}`
    )
    assert.equal(
      unrelatedWorkspaceChoiceReads,
      0,
      `expected 0 off-page Browse workspace.workspaceId reads across state+retitle+browseRollback (shared=${sharedSessionId}), got ${unrelatedWorkspaceChoiceReads}`
    )
    panel.dispose()
  }

  // Probe 25b (R1.F68): Exact known child workspaces childI::repo::wa sharing session S with parent repo::wa
  // must NOT be indexed into rawLivePatchKeysByAliasKey under repo::wa, so repeating raw repo/t/S Waiting
  // then explicit repo/t Working without S does O(1) Map.prototype.get work regardless of child row count.
  {
    const runProbe25b = async (rowCount: number): Promise<number> => {
      const doc = new FakeDocument()
      const root = doc.createElement('div')
      doc.body.appendChild(root)
      const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
      const manyPins = Array.from({ length: rowCount }, (_, idx) => ({
        target: {
          kind: 'session' as const,
          hostId: 'local',
          workspaceId: idx === 0 ? 'repo::wa' : `child${idx}::repo::wa`,
          agent: 'claude',
          sessionId: 'sid-alias-68'
        },
        snapshot: { workspaceName: idx === 0 ? 'parent' : `child-${idx}` },
        label: idx === 0 ? 'Parent Pin' : `Child Pin ${idx}`,
        workspaceName: idx === 0 ? 'parent' : `child-${idx}`,
        availability: 'available' as const,
        agentState: 'working' as const
      }))
      const api: PanelFrameApi = {
        locale: 'en',
        on(event, handler) {
          if (event === 'agent.status.changed') {
            handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
          }
          return { dispose() {} }
        },
        plugin: {
          async request(name: string) {
            if (name === 'pins.list') return { revision: 1, pins: manyPins } as never
            if (name === 'pins.workspaces') return { workspaces: [], truncated: false } as never
            return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
          },
          on() {
            return { dispose() {} }
          }
        }
      }
      const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
        document: doc as unknown as Document
      })
      await panel.ready
      // Seed raw exact Working on all children and raw exact Waiting on parent.
      for (let i = 1; i < rowCount; i += 1) {
        handlers.onStatus!({
          workspaceId: `child${i}::repo::wa`,
          paneKey: `p-ch-${i}`,
          terminalId: `t-ch-${i}`,
          sessionId: 'sid-alias-68',
          state: 'working',
          receivedAt: Date.now()
        })
      }
      handlers.onStatus!({
        workspaceId: 'repo::wa',
        paneKey: 'p-parent',
        terminalId: 't-parent',
        sessionId: 'sid-alias-68',
        state: 'waiting',
        receivedAt: Date.now()
      })
      const row0Before = root.findByTestId('pin-row-0')
      assert.equal(
        row0Before!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
        'waiting'
      )
      const origMapGet = Map.prototype.get
      const childRawKeyRe = /^raw:\d+:child/
      let unrelatedChildRawPatchGets = 0
      Map.prototype.get = function (this: Map<unknown, unknown>, key: unknown) {
        if (typeof key === 'string' && childRawKeyRe.test(key)) {
          unrelatedChildRawPatchGets += 1
        }
        return origMapGet.call(this, key)
      }
      try {
        // R1.F74 positive control: verify the length-prefixed regex catches real child raw patch gets.
        handlers.onStatus!({
          workspaceId: 'child1::repo::wa',
          paneKey: 'p-ch-1',
          terminalId: 't-ch-1',
          sessionId: 'sid-alias-68',
          state: 'working',
          receivedAt: Date.now()
        })
        assert.ok(
          unrelatedChildRawPatchGets >= 1,
          `positive control expected >= 1 raw:<len>:child get, got ${unrelatedChildRawPatchGets}`
        )
        unrelatedChildRawPatchGets = 0
        for (let iter = 0; iter < 32; iter += 1) {
          handlers.onStatus!({
            workspaceId: 'repo',
            paneKey: `p-repo-${iter}`,
            terminalId: `t-repo-${iter}`,
            sessionId: 'sid-alias-68',
            state: 'waiting',
            receivedAt: Date.now()
          })
          handlers.onStatus!({
            workspaceId: 'repo',
            workspaceListId: 'repo',
            paneKey: `p-repo-${iter}`,
            terminalId: `t-repo-${iter}`,
            state: 'working',
            receivedAt: Date.now()
          })
        }
      } finally {
        Map.prototype.get = origMapGet
      }
      assert.strictEqual(root.findByTestId('pin-row-0'), row0Before)
      assert.equal(
        root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
        'waiting'
      )
      panel.dispose()
      return unrelatedChildRawPatchGets
    }
    const gets64 = await runProbe25b(64)
    const gets256 = await runProbe25b(256)
    assert.equal(gets64, 0, `expected 0 unrelated child raw patch gets at 64 rows, got ${gets64}`)
    assert.equal(gets256, 0, `expected 0 unrelated child raw patch gets at 256 rows, got ${gets256}`)
  }

  // Probe 25c (R1.F73): 2,048 explicit moves of one repo::wa/S pin across distinct terminal IDs must
  // demote superseded terminal IDs in explicitTerminalScopeById to bounded eviction (<= 128 entries),
  // never retaining 2,048 protected historical scopes across refreshes.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-73' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Moving Pin 73',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return {
              workspaces: [{ hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }],
              truncated: false
            } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    for (let i = 0; i < 2048; i += 1) {
      handlers.onStatus!({
        workspaceId: 'repo::wa',
        workspaceListId: 'repo::wa',
        paneKey: `p-mv-${i}`,
        terminalId: `t-mv-${i}`,
        sessionId: 's-73',
        state: 'working',
        receivedAt: Date.now()
      })
    }
    // Count how many historical t-mv-* entries are iterated by Map.prototype.entries during refresh.
    const origEntries = Map.prototype.entries
    let maxMovedTermsInAnyMap = 0
    Map.prototype.entries = function (this: Map<unknown, unknown>) {
      let movedInThisMap = 0
      for (const k of this.keys()) {
        if (typeof k === 'string' && k.startsWith('t-mv-')) {
          movedInThisMap += 1
        }
      }
      if (movedInThisMap > maxMovedTermsInAnyMap) {
        maxMovedTermsInAnyMap = movedInThisMap
      }
      return origEntries.call(this)
    }
    try {
      await panel.refresh()
    } finally {
      Map.prototype.entries = origEntries
    }
    assert.ok(
      maxMovedTermsInAnyMap <= 128,
      `expected bounded <= 128 retained t-mv-* terminal entries after 2048 moves, got ${maxMovedTermsInAnyMap}`
    )
    // Latest live terminal t-mv-2047 remains active and updates Pin A cleanly.
    handlers.onStatus!({
      workspaceId: 'repo::wa',
      workspaceListId: 'repo::wa',
      paneKey: 'p-mv-2047',
      terminalId: 't-mv-2047',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    panel.dispose()
  }

  // Probe 25d (R1.F77): 2,048 explicit unlisted{i}::ws{i}/t2/S pushes on one active session S must
  // bound per-session unlisted explicit history with safe ambiguity fallback (0 retained unlisted* IDs
  // after overflow, raw alias rejected safely, exact known workspace still updates).
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-77' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Pin 77',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return {
              workspaces: [{ hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }],
              truncated: false
            } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    // R1.F80: Bind raw wa/t9/S Working and refresh BEFORE the unlisted overflow so t9 has a
    // mapped rawAlias='wa' binding that must be invalidated on overflow and revalidated on null-ws lookup.
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p9',
      terminalId: 't9',
      sessionId: 's-77',
      state: 'working',
      receivedAt: Date.now()
    })
    await panel.refresh()
    for (let i = 0; i < 2048; i += 1) {
      handlers.onStatus!({
        workspaceId: `unlisted${i}::ws${i}`,
        workspaceListId: `unlisted${i}::ws${i}`,
        paneKey: 'p2',
        terminalId: 't2',
        sessionId: 's-77',
        state: 'working',
        receivedAt: Date.now()
      })
    }
    const origEntries = Map.prototype.entries
    let maxUnlistedHistorySize = 0
    Map.prototype.entries = function (this: Map<unknown, unknown>) {
      for (const v of this.values()) {
        if (
          v !== null &&
          typeof v === 'object' &&
          'ids' in v &&
          (v as { ids?: unknown }).ids instanceof Set &&
          'aliases' in v &&
          (v as { aliases?: unknown }).aliases instanceof Map
        ) {
          const idx = v as { ids: Set<unknown>; aliases: Map<unknown, unknown> }
          maxUnlistedHistorySize = Math.max(maxUnlistedHistorySize, idx.ids.size, idx.aliases.size)
        }
      }
      return origEntries.call(this)
    }
    try {
      await panel.refresh()
    } finally {
      Map.prototype.entries = origEntries
    }
    assert.ok(
      maxUnlistedHistorySize <= 32,
      `expected bounded <= 32 per-session unlisted explicit entries after 2048 pushes, got ${maxUnlistedHistorySize}`
    )
    // R1.F80: Null-workspace pushes on previously raw-bound t9 (without S and with S) must NOT patch A!
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'p9',
      terminalId: 't9',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'p9',
      terminalId: 't9',
      sessionId: 's-77',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    // Safe ambiguity fallback: unlisted raw alias 'wa' is rejected, while exact 'repo::wa' still updates!
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p9',
      terminalId: 't9',
      sessionId: 's-77',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    handlers.onStatus!({
      workspaceId: 'repo::wa',
      paneKey: 'p9',
      terminalId: 't9',
      sessionId: 's-77',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    panel.dispose()
  }

  // Probe 25e (R1.F83): Terminal-only explicit conflict (without S and with S) immediately rolls back
  // newly ambiguous cross-alias raw patches AND 33rd-unlisted overflow raw patches/bindings on Pin A.
  for (const mode of ['crossAliasNoS', 'crossAliasWithS', 'overflowNoS'] as const) {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-83' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Pin 83',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return {
              workspaces: [{ hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }],
              truncated: true
            } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    if (mode === 'overflowNoS') {
      for (let i = 0; i < 32; i += 1) {
        handlers.onStatus!({
          workspaceId: `unlisted${i}::ws${i}`,
          workspaceListId: `unlisted${i}::ws${i}`,
          paneKey: 'p2',
          terminalId: 't2',
          sessionId: 's-83',
          state: 'working',
          receivedAt: Date.now()
        })
      }
    }
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p9',
      terminalId: 't9',
      sessionId: 's-83',
      title: 'Foreign Again',
      state: 'waiting',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'waiting'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Foreign Again'))
    if (mode === 'overflowNoS') {
      handlers.onStatus!({
        workspaceId: 'wc',
        paneKey: 'p4',
        terminalId: 't4',
        sessionId: 's-83',
        state: 'working',
        receivedAt: Date.now()
      })
      handlers.onStatus!({
        workspaceId: 'other::wc',
        workspaceListId: 'other::wc',
        paneKey: 'p4',
        terminalId: 't4',
        state: 'working',
        receivedAt: Date.now()
      })
    } else {
      handlers.onStatus!({
        workspaceId: 'other',
        paneKey: 'p4',
        terminalId: 't4',
        sessionId: 's-83',
        state: 'working',
        receivedAt: Date.now()
      })
      handlers.onStatus!({
        workspaceId: 'other::wa',
        workspaceListId: 'other::wa',
        paneKey: 'p4',
        terminalId: 't4',
        ...(mode === 'crossAliasWithS' ? { sessionId: 's-83' } : {}),
        state: 'working',
        receivedAt: Date.now()
      })
    }
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working',
      `mode=${mode} failed to roll back Waiting immediately`
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Pin 83'))
    assert.equal(
      root.findByTestId('pin-row-0')!.textContent.includes('Foreign Again'),
      false,
      `mode=${mode} failed to roll back Foreign Again immediately`
    )
    // Subsequent null-workspace push on t9 must be ignored.
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'p9',
      terminalId: 't9',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working',
      `mode=${mode} allowed stale t9 null-workspace push after rollback`
    )
    panel.dispose()
  }

  // Probe 25f (R1.F84): 2,048 cycles of explicit repo::wa/t_i/S Working -> raw wa/t_i Waiting (no S)
  // on one active pin must prune superseded t_i buckets from rawAuthorPatchKeysByTerminalId (0 stale buckets).
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-84' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Pin 84',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return {
              workspaces: [{ hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }],
              truncated: false
            } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    const origMapSet = Map.prototype.set
    const trackedTerminalSetMaps = new Set<Map<unknown, unknown>>()
    Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
      if (typeof key === 'string' && key.startsWith('t-raw84-') && value instanceof Set) {
        trackedTerminalSetMaps.add(this)
      }
      return origMapSet.call(this, key, value)
    }
    try {
      for (let i = 0; i < 2048; i += 1) {
        handlers.onStatus!({
          workspaceId: 'repo::wa',
          workspaceListId: 'repo::wa',
          paneKey: `p-raw84-${i}`,
          terminalId: `t-raw84-${i}`,
          sessionId: 's-84',
          state: 'working',
          receivedAt: Date.now()
        })
        handlers.onStatus!({
          workspaceId: 'wa',
          paneKey: `p-raw84-${i}`,
          terminalId: `t-raw84-${i}`,
          title: `Raw Title ${i}`,
          state: 'waiting',
          receivedAt: Date.now()
        })
      }
      handlers.onStatus!({
        workspaceId: 'repo::wa',
        workspaceListId: 'repo::wa',
        paneKey: 'p-final84',
        terminalId: 't-final84',
        sessionId: 's-84',
        state: 'working',
        receivedAt: Date.now()
      })
      await panel.refresh()
    } finally {
      Map.prototype.set = origMapSet
    }
    assert.ok(
      trackedTerminalSetMaps.size >= 2,
      `positive control expected >= 2 tracked terminal Set maps, got ${trackedTerminalSetMaps.size}`
    )
    for (const m of trackedTerminalSetMaps) {
      let retainedCount = 0
      for (const k of m.keys()) {
        if (typeof k === 'string' && k.startsWith('t-raw84-')) {
          retainedCount += 1
        }
      }
      assert.equal(
        retainedCount,
        0,
        `expected 0 stale t-raw84-* entries retained after supersession and refresh, got ${retainedCount}`
      )
    }
    panel.dispose()
  }

  // Probe 25g (R1.F87): 2,048 raw alias variants other87-{i}::repo::wa/t-v87-{i}/S Done on one active
  // repo::wa/S pin must trigger bounded safe overflow rollback (0 retained variant patches/author buckets/aliases),
  // stay linear (< 250ms), reject late null-ws pushes, and keep exact repo::wa pushes working.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') {
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-87' },
                  snapshot: { workspaceName: 'alpha' },
                  label: 'Pin 87',
                  workspaceName: 'alpha',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return {
              workspaces: [{ hostId: 'local', workspaceId: 'repo::wa', workspaceName: 'alpha' }],
              truncated: false
            } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    const origMapSet = Map.prototype.set
    const trackedMaps = new Set<Map<unknown, unknown>>()
    Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
      if (
        typeof key === 'string' &&
        (key.includes('other87-') || key.startsWith('t-v87-'))
      ) {
        trackedMaps.add(this)
      }
      return origMapSet.call(this, key, value)
    }
    const t0 = performance.now()
    try {
      for (let i = 0; i < 2048; i += 1) {
        handlers.onStatus!({
          workspaceId: `other87-${i}::repo::wa`,
          paneKey: `p-v87-${i}`,
          terminalId: `t-v87-${i}`,
          sessionId: 's-87',
          title: `Variant ${i}`,
          state: 'done',
          receivedAt: Date.now()
        })
      }
    } finally {
      Map.prototype.set = origMapSet
    }
    const elapsedMs = performance.now() - t0
    assert.ok(elapsedMs < 250, `expected 2048 raw variant pushes < 250ms, got ${elapsedMs.toFixed(2)}ms`)
    assert.ok(
      trackedMaps.size >= 3,
      `positive control expected >= 3 tracked maps (patches/authors/aliases/terminals), got ${trackedMaps.size}`
    )
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Pin 87'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Variant '), false)
    for (const m of trackedMaps) {
      let retained = 0
      for (const k of m.keys()) {
        if (typeof k === 'string' && (k.includes('other87-') || k.startsWith('t-v87-'))) {
          retained += 1
        }
      }
      assert.equal(
        retained,
        0,
        `expected 0 retained other87-/t-v87-* entries after variant overflow rollback, got ${retained}`
      )
    }
    // Null-workspace push on previously bound t-v87-31 must be ignored.
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'p-v87-31',
      terminalId: 't-v87-31',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    // Exact repo::wa push still updates Pin 87 cleanly.
    handlers.onStatus!({
      workspaceId: 'repo::wa',
      paneKey: 'p-exact87',
      terminalId: 't-exact87',
      sessionId: 's-87',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    panel.dispose()
  }

  // Probe 25g-2 (R1.F89): Pre-discovery held pins.list + empty workspaces + 33 raw other89-{i}::wa/t{i}/S Done
  // pushes before release must trigger bounded overflow rollback BEFORE overlay so literal wa settles at baseline.
  {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    let releaseList: (() => void) | undefined
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string, input?: unknown) {
          const isLocal =
            input !== null && typeof input === 'object' && (input as { scope?: string }).scope === 'local'
          if (name === 'pins.list') {
            if (isLocal) return { revision: 0, pins: [] } as never
            await new Promise<void>((resolve) => {
              releaseList = resolve
            })
            return {
              revision: 1,
              pins: [
                {
                  target: { kind: 'session', hostId: 'local', workspaceId: 'wa', agent: 'claude', sessionId: 's-89' },
                  snapshot: { workspaceName: 'wa-exact' },
                  label: 'Literal WA 89',
                  workspaceName: 'wa-exact',
                  availability: 'available',
                  agentState: 'working'
                }
              ]
            } as never
          }
          if (name === 'pins.workspaces') {
            return { workspaces: [], truncated: true } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await flushMicrotasks()
    for (let i = 0; i < 33; i += 1) {
      handlers.onStatus!({
        workspaceId: `other89-${i}::wa`,
        paneKey: `p-v89-${i}`,
        terminalId: `t-v89-${i}`,
        sessionId: 's-89',
        title: `Variant ${i}`,
        state: 'done',
        receivedAt: Date.now()
      })
    }
    releaseList?.()
    await panel.ready
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Literal WA 89'))
    assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Variant '), false)
    // Late null-ws push on t-v89-32 must be ignored, while exact raw wa still works.
    handlers.onStatus!({
      workspaceId: null,
      paneKey: 'p-v89-32',
      terminalId: 't-v89-32',
      state: 'blocked',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working'
    )
    handlers.onStatus!({
      workspaceId: 'wa',
      paneKey: 'p-exact89',
      terminalId: 't-exact89',
      sessionId: 's-89',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'done'
    )
    panel.dispose()
  }

  // Probe 25h (R1.F88): With known pins wa/S and child::repo::wa/S, raw repo::wa/t2/S Done matches both
  // directions (aliasMap -> child::repo::wa AND reverse suffix -> wa) and must be rejected as ambiguous;
  // when exact repo::wa/S is also known, known exact precedence applies only to repo::wa.
  for (const includeExactMid of [false, true]) {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
    const pinRows = [
      {
        target: { kind: 'session' as const, hostId: 'local', workspaceId: 'wa', agent: 'claude', sessionId: 's-88' },
        snapshot: { workspaceName: 'wa' },
        label: 'Pin WA 88',
        workspaceName: 'wa',
        availability: 'available' as const,
        agentState: 'working' as const
      },
      {
        target: { kind: 'session' as const, hostId: 'local', workspaceId: 'child::repo::wa', agent: 'claude', sessionId: 's-88' },
        snapshot: { workspaceName: 'child' },
        label: 'Pin Child 88',
        workspaceName: 'child',
        availability: 'available' as const,
        agentState: 'working' as const
      },
      ...(includeExactMid
        ? [
            {
              target: { kind: 'session' as const, hostId: 'local', workspaceId: 'repo::wa', agent: 'claude', sessionId: 's-88' },
              snapshot: { workspaceName: 'mid' },
              label: 'Pin Mid 88',
              workspaceName: 'mid',
              availability: 'available' as const,
              agentState: 'working' as const
            }
          ]
        : [])
    ]
    const api: PanelFrameApi = {
      locale: 'en',
      on(event, handler) {
        if (event === 'agent.status.changed') {
          handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
        }
        return { dispose() {} }
      },
      plugin: {
        async request(name: string) {
          if (name === 'pins.list') return { revision: 1, pins: pinRows } as never
          if (name === 'pins.workspaces') {
            return {
              workspaces: pinRows.map((p) => ({
                hostId: 'local',
                workspaceId: p.target.workspaceId,
                workspaceName: p.workspaceName
              })),
              truncated: false
            } as never
          }
          return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
        },
        on() {
          return { dispose() {} }
        }
      }
    }
    const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
      document: doc as unknown as Document
    })
    await panel.ready
    handlers.onStatus!({
      workspaceId: 'repo::wa',
      paneKey: 'p2',
      terminalId: 't2',
      sessionId: 's-88',
      title: 'Mid Title',
      state: 'done',
      receivedAt: Date.now()
    })
    assert.equal(
      root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working',
      `includeExactMid=${includeExactMid} unexpectedly mutated wa`
    )
    assert.equal(
      root.findByTestId('pin-row-1')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
      'working',
      `includeExactMid=${includeExactMid} unexpectedly mutated child::repo::wa`
    )
    assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Pin WA 88'))
    assert.ok(root.findByTestId('pin-row-1')!.textContent.includes('Pin Child 88'))
    if (includeExactMid) {
      assert.equal(
        root.findByTestId('pin-row-2')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
        'done'
      )
      assert.ok(root.findByTestId('pin-row-2')!.textContent.includes('Mid Title'))
    } else {
      // Null-workspace t2 push must also be ignored because ambiguous repo::wa never bound t2.
      handlers.onStatus!({
        workspaceId: null,
        paneKey: 'p2',
        terminalId: 't2',
        state: 'blocked',
        receivedAt: Date.now()
      })
      assert.equal(
        root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
        'working'
      )
      assert.equal(
        root.findByTestId('pin-row-1')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
        'working'
      )
    }
    panel.dispose()
  }

  // Probe 25i (R1.F91, R1.F93 & R1.F95): Explicit wa/t2/S Done -> mismatched explicit (workspaceId: 'wa',
  // workspaceListId: 'other::wa', no S) quarantines BOTH null-workspace AND raw 'wa' fallback on t2
  // (both without and with S, AND even after explicit wa/t3/S displaces t2 from liveTerminalSessions
  // under 0 or 127 background active explicit bindings) until matching explicit wa/t2 (tested both
  // without S and with S) re-confirms (without reviving t2's old binding when displaced + no S).
  for (const bgCount of [0, 127]) {
    for (const displaceWithT3 of [false, true]) {
      for (const reconfirmWithS of [false, true]) {
        const doc = new FakeDocument()
        const root = doc.createElement('div')
        doc.body.appendChild(root)
        const handlers: { onStatus?: (p: FrameEvents['agent.status.changed']) => void } = {}
        const api: PanelFrameApi = {
          locale: 'en',
          on(event, handler) {
            if (event === 'agent.status.changed') {
              handlers.onStatus = handler as (p: FrameEvents['agent.status.changed']) => void
            }
            return { dispose() {} }
          },
          plugin: {
            async request(name: string) {
              if (name === 'pins.list') {
                return {
                  revision: 1,
                  pins: [
                    {
                      target: { kind: 'session', hostId: 'local', workspaceId: 'wa', agent: 'claude', sessionId: 's-91' },
                      snapshot: { workspaceName: 'wa' },
                      label: 'Pin 91',
                      workspaceName: 'wa',
                      availability: 'available',
                      agentState: 'working'
                    },
                    ...Array.from({ length: bgCount }, (_, idx) => ({
                      target: {
                        kind: 'session' as const,
                        hostId: 'local',
                        workspaceId: 'wa',
                        agent: 'claude',
                        sessionId: `s-bg-${idx}`
                      },
                      snapshot: { workspaceName: 'wa' },
                      label: `BG Pin ${idx}`,
                      workspaceName: 'wa',
                      availability: 'available' as const,
                      agentState: 'working' as const
                    }))
                  ]
                } as never
              }
              if (name === 'pins.workspaces') {
                return {
                  workspaces: [{ hostId: 'local', workspaceId: 'wa', workspaceName: 'wa' }],
                  truncated: false
                } as never
              }
              return { workspace: null, candidates: [], truncated: false, sessionsSupported: true } as never
            },
            on() {
              return { dispose() {} }
            }
          }
        }
        const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, api, {
          document: doc as unknown as Document
        })
        await panel.ready
        // Pre-bind bgCount other active explicit wa sessions to test explicitTerminalScopeById capacity
        // so t3 insertion cannot evict t2's independent quarantine record (R1.F93).
        for (let idx = 0; idx < bgCount; idx += 1) {
          handlers.onStatus!({
            workspaceId: 'wa',
            workspaceListId: 'wa',
            paneKey: `p-bg-${idx}`,
            terminalId: `t-bg-${idx}`,
            sessionId: `s-bg-${idx}`,
            state: 'working',
            receivedAt: Date.now()
          })
        }
        handlers.onStatus!({
          workspaceId: 'wa',
          workspaceListId: 'wa',
          paneKey: 'p2',
          terminalId: 't2',
          sessionId: 's-91',
          state: 'done',
          receivedAt: Date.now()
        })
        assert.equal(
          root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
          'done'
        )
        // Mismatched explicit (workspaceId: 'wa', workspaceListId: 'other::wa', no S) quarantines t2.
        handlers.onStatus!({
          workspaceId: 'wa',
          workspaceListId: 'other::wa',
          paneKey: 'p2',
          terminalId: 't2',
          state: 'working',
          receivedAt: Date.now()
        })
        if (displaceWithT3) {
          // Displacing t2 via explicit wa/t3/s-91 must preserve t2's bounded quarantine evidence!
          handlers.onStatus!({
            workspaceId: 'wa',
            workspaceListId: 'wa',
            paneKey: 'p3',
            terminalId: 't3',
            sessionId: 's-91',
            state: 'waiting',
            receivedAt: Date.now()
          })
          assert.equal(
            root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
            'waiting'
          )
          // Another foreign explicit push (third::wa) without S must STILL keep t2 quarantined for wa!
          handlers.onStatus!({
            workspaceId: 'wa',
            workspaceListId: 'third::wa',
            paneKey: 'p2',
            terminalId: 't2',
            state: 'working',
            receivedAt: Date.now()
          })
        }
        // Both null-workspace AND raw 'wa' pushes (without S and with S) must be rejected while quarantined.
        for (const [ws, sid, title] of [
          [null, undefined, 'Foreign Terminal Null'],
          [null, 's-91', 'Foreign Terminal Null S'],
          ['wa', undefined, 'Foreign Terminal Raw'],
          ['wa', 's-91', 'Foreign Terminal Raw S']
        ] as const) {
          handlers.onStatus!({
            workspaceId: ws,
            paneKey: 'p2',
            terminalId: 't2',
            ...(sid !== undefined ? { sessionId: sid } : {}),
            title,
            state: 'blocked',
            receivedAt: Date.now()
          })
        }
        assert.equal(
          root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
          displaceWithT3 ? 'waiting' : 'done',
          `bg=${bgCount} displaceWithT3=${displaceWithT3} reconfirmWithS=${reconfirmWithS} leaked Blocked while t2 quarantined`
        )
        assert.ok(root.findByTestId('pin-row-0')!.textContent.includes('Pin 91'))
        assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('Foreign Terminal'), false)
        // Matching explicit wa/t2 (both without S and with S) recovers cleanly and clears quarantine.
        handlers.onStatus!({
          workspaceId: 'wa',
          workspaceListId: 'wa',
          paneKey: 'p2',
          terminalId: 't2',
          ...(reconfirmWithS ? { sessionId: 's-91' } : {}),
          state: 'waiting',
          receivedAt: Date.now()
        })
        assert.equal(
          root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
          'waiting',
          `bg=${bgCount} displaceWithT3=${displaceWithT3} reconfirmWithS=${reconfirmWithS} failed explicit recovery`
        )
        if (displaceWithT3 && !reconfirmWithS) {
          // Old displaced binding on t2 must NOT be revived by explicit wa/t2 without S:
          // a session-less null/t2 push must be ignored, while consistent raw wa/t2/s-91
          // updates (sent twice) cleanly apply Done + New Title (R1.F95).
          handlers.onStatus!({
            workspaceId: null,
            paneKey: 'p2',
            terminalId: 't2',
            state: 'blocked',
            receivedAt: Date.now()
          })
          assert.equal(
            root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
            'waiting',
            `bg=${bgCount} displaced explicit wa/t2 without S must not revive session-less null/t2`
          )
          for (let k = 0; k < 2; k += 1) {
            handlers.onStatus!({
              workspaceId: 'wa',
              paneKey: 'p2',
              terminalId: 't2',
              sessionId: 's-91',
              title: 'New Title',
              state: 'done',
              receivedAt: Date.now()
            })
          }
          assert.equal(
            root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
            'done',
            `bg=${bgCount} raw wa/t2/s-91 after explicit wa/t2 reconfirmation should apply Done`
          )
          assert.ok(
            root.findByTestId('pin-row-0')!.textContent.includes('New Title'),
            `bg=${bgCount} raw wa/t2/s-91 after explicit wa/t2 reconfirmation should apply New Title`
          )
        } else {
          handlers.onStatus!({
            workspaceId: null,
            paneKey: 'p2',
            terminalId: 't2',
            state: 'done',
            receivedAt: Date.now()
          })
          assert.equal(
            root.findByTestId('pin-row-0')!.findByTestId('pin-status-pill')?.getAttribute('data-status'),
            'done',
            `bg=${bgCount} displaceWithT3=${displaceWithT3} reconfirmWithS=${reconfirmWithS} failed to clear quarantine for subsequent null/t2`
          )
        }
        panel.dispose()
      }
    }
  }
})

test('agent.status.changed refetches once for generic or unappliable titles and shows them in place', async () => {
  const harness = createPanelHarness({
    initialPins: {
      version: 1,
      revision: 1,
      pins: [
        {
          target: {
            kind: 'session',
            hostId: 'local',
            workspaceId: 'ws-alpha',
            agent: 'claude',
            sessionId: 'sess-alpha-001'
          },
          snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' }
        }
      ]
    }
  })
  harness.liveAgents[0]!.title = null
  // A second, unpinned untitled session so Current workspace is exercised too.
  harness.liveTerminals[1]!.title = 'codex'
  harness.liveAgents.push({
    terminalId: 'term-a2',
    title: null,
    agent: 'codex',
    state: 'working',
    stateStartedAt: 1_700_000_000_000,
    sessionId: 'sess-alpha-002'
  })
  const { worker, panel, root } = await harness.mount()
  root.findByTestId('section-toggle-quickPin')!.click()
  await waitFor(() => harness.panelIdle())
  const requests = (name: string) =>
    harness.panelRequests.filter((request) => request.name === name).length
  const listRequests = () => requests('pins.list')
  const emit = (state: 'working' | 'done', title?: string, n: 1 | 2 = 1) =>
    harness.emitFrameEvent('agent.status.changed', {
      workspaceId: 'ws-alpha',
      workspaceListId: 'ws-alpha',
      paneKey: `pane-${n}`,
      terminalId: `term-a${n}`,
      sessionId: `sess-alpha-00${n}`,
      ...(title === undefined ? {} : { title }),
      state,
      receivedAt: Date.now()
    })
  const pinShows = (text: string) => root.findByTestId('pin-row-0')!.textContent.includes(text)
  const quickShows = (text: string) =>
    root.findByTestId('quick-pin-section')!.textContent.includes(text)

  const reads = () => requests('pins.candidates')
  const settle = () => new Promise((resolve) => setTimeout(resolve, 900))

  // A still-generic target resyncs from a title-less status change; a burst costs one read.
  harness.liveAgents[0]!.title = 'First real title'
  harness.liveAgents[1]!.title = 'Second real title'
  const before = reads()
  const listsBefore = listRequests()
  for (let i = 0; i < 5; i += 1) {
    emit('done')
    emit('done', undefined, 2)
  }
  assert.equal(reads(), before)
  await waitFor(
    () => pinShows('First real title') && quickShows('Second real title') && harness.panelIdle()
  )
  // One candidates read for the terminal row and one local list read for the legacy session pin.
  assert.equal(reads(), before + 1)
  assert.equal(listRequests(), listsBefore + 1)
  const pinReads = listRequests()

  // A titled target ignores title-less changes; a title only the worker can sanitize is read once.
  emit('working')
  harness.liveAgents[0]!.title = '查看/home/alice/private'
  emit('working', harness.liveAgents[0]!.title)
  emit('done', harness.liveAgents[0]!.title)
  await waitFor(() => pinShows('查看…') && harness.panelIdle())
  emit('working', harness.liveAgents[0]!.title)
  await settle()
  assert.equal(listRequests(), pinReads + 1)
  // The pinned Current workspace row reads for itself: once for the new state, once for the title.
  assert.equal(reads(), before + 3)
  assert.equal(quickShows('查看…'), true)
  assert.equal(root.findByTestId('pin-row-0')!.textContent.includes('alice'), false)

  // A late reply for an older title does not overwrite a newer one.
  const releaseOld = harness.holdNextReply('pins.list')
  harness.liveAgents[0]!.title = '检查~/私密'
  emit('working', harness.liveAgents[0]!.title)
  await waitFor(() => listRequests() === pinReads + 2)
  harness.liveAgents[0]!.title = '/plan second'
  emit('working', harness.liveAgents[0]!.title)
  await waitFor(() => pinShows('/plan second'))
  releaseOld()
  await waitFor(() => harness.panelIdle())
  assert.equal(pinShows('/plan second'), true)

  // A list read in flight delays the title read, so its older rows cannot win.
  const releaseList = harness.holdNextReply('pins.list')
  root.findByTestId('refresh-btn')!.click()
  // Let the held full reply be computed from the older title.
  await settle()
  harness.liveAgents[0]!.title = '/plan third'
  emit('working', harness.liveAgents[0]!.title)
  await settle()
  releaseList()
  await waitFor(() => pinShows('/plan third') && harness.panelIdle())
  await settle()
  assert.equal(pinShows('/plan third'), true)
  // Refresh reads the list too, so count from here.
  const settled = listRequests()

  // A newer title applied from an event cancels the pending read.
  emit('working', 'Run /home/alice/one')
  emit('working', 'Fresh title')
  await settle()
  assert.equal(listRequests(), settled)
  assert.equal(pinShows('Fresh title'), true)

  // Disposing cancels a pending resync.
  emit('done', 'Run /home/alice/two')
  panel.dispose()
  await settle()
  assert.equal(listRequests(), settled)
  await worker.deactivate()
})

/** Panel over a scripted worker: terminal rows only, with replies the test can change or hold. */
async function mountTerminalRows() {
  const fakeDoc = new FakeDocument()
  const root = fakeDoc.createElement('div')
  fakeDoc.body.appendChild(root)
  const target = (terminalId: string) => ({
    kind: 'terminal' as const,
    hostId: 'local',
    workspaceId: 'ws-alpha',
    terminalId
  })
  type Tab = { label: string; agent?: string; agentState?: string; titleLocked?: true }
  const tabs: Record<string, Tab> = {
    'term-1': { label: 'Auth refactor', agent: 'claude', agentState: 'working' },
    'term-2': { label: 'dev server' }
  }
  /** Tabs offered as candidates; the pinned list keeps its first two. */
  const extraTabs: Record<string, Tab> = {}
  const requests: string[] = []
  const gates = new Map<string, Promise<void>>()
  const lookup: { partialReason?: string } = {}
  let onStatus!: (payload: FrameEvents['agent.status.changed']) => void
  const frameApi: PanelFrameApi = {
    locale: 'en',
    on(event, handler) {
      if (event === 'agent.status.changed') onStatus = handler as typeof onStatus
      return { dispose() {} }
    },
    plugin: {
      async request(name: string) {
        requests.push(name)
        const workspace = { hostId: 'local', workspaceId: 'ws-alpha', workspaceName: 'alpha-main' }
        let reply: unknown = {
          workspace: null,
          candidates: [],
          truncated: false,
          sessionsSupported: true
        }
        if (name === 'pins.list') {
          reply = {
            revision: 1,
            pins: Object.entries(tabs).map(([id, tab]) => ({
              target: target(id),
              snapshot: { workspaceName: 'alpha-main' },
              workspaceName: 'alpha-main',
              availability: 'available',
              ...tab
            }))
          }
        } else if (name === 'pins.workspaces') {
          reply = { workspaces: [workspace], truncated: false }
        } else if (name === 'pins.candidates') {
          reply = {
            candidates: Object.entries({ ...tabs, ...extraTabs }).map(([id, tab]) => ({
              target: target(id),
              kind: 'terminal',
              ...tab
            })),
            truncated: false,
            sessionsSupported: true,
            ...lookup
          }
        }
        // The reply is computed before the wait, so a held one is older than later pushes.
        await gates.get(name)
        return reply as never
      },
      on() {
        return { dispose() {} }
      }
    }
  }
  const panel = mountGlobalPinsPanel(root as unknown as HTMLElement, frameApi, {
    document: fakeDoc as unknown as Document
  })
  await panel.ready
  const row = (idx: number) => root.findByTestId(`pin-row-${idx}`)!
  return {
    root,
    panel,
    tabs,
    extraTabs,
    lookup,
    row,
    reads: () => requests.filter((name) => name === 'pins.candidates').length,
    icon: (idx: number) =>
      row(idx).findByTestId('pin-target-icon')!.getAttribute('data-icon-kind'),
    status: (idx: number) =>
      row(idx).findByTestId('pin-status-pill')?.getAttribute('data-status') ?? null,
    hold(name: string): () => void {
      let release!: () => void
      gates.set(
        name,
        new Promise<void>((resolve) => {
          release = resolve
        })
      )
      return () => {
        gates.delete(name)
        release()
      }
    },
    emit(patch: Partial<FrameEvents['agent.status.changed']>) {
      onStatus({
        workspaceId: 'ws-alpha',
        workspaceListId: 'ws-alpha',
        paneKey: 'pane-1',
        terminalId: 'term-1',
        sessionId: 'sess-1',
        state: 'done',
        receivedAt: Date.now(),
        ...patch
      })
    }
  }
}

test('a terminal pin follows its tab across sessions: status and title in place, agent icon after a resync', async () => {
  const h = await mountTerminalRows()
  assert.equal(h.icon(0), 'claude')
  assert.equal(
    h.row(0).findByTestId('pin-target-icon')!.getAttribute('aria-label'),
    'Claude · Terminal'
  )
  assert.equal(h.icon(1), 'terminal')

  // Another terminal or another workspace leaves the row alone.
  h.emit({ terminalId: 'term-9', title: 'Elsewhere' })
  h.emit({ workspaceId: 'ws-beta', workspaceListId: 'ws-beta', title: 'Elsewhere' })
  h.emit({ workspaceId: 'ws-beta', workspaceListId: undefined, title: 'Elsewhere' })
  h.emit({ workspaceId: null, workspaceListId: undefined, title: 'Elsewhere' })
  assert.equal(h.status(0), 'working')
  assert.ok(h.row(0).textContent.includes('Auth refactor'))

  // A state-only change of the new session patches the pill without a re-render.
  const before = h.row(0)
  h.emit({ sessionId: 'sess-forked', state: 'waiting' })
  assert.equal(h.row(0), before)
  assert.equal(h.status(0), 'waiting')

  h.tabs['term-1'] = { label: 'Forked task', agent: 'codex', agentState: 'working' }
  const release = h.hold('pins.candidates')
  h.emit({ sessionId: 'sess-forked', title: 'Forked task', state: 'blocked' })
  assert.equal(h.status(0), 'blocked')
  assert.ok(h.row(0).textContent.includes('Forked task'))
  assert.equal(h.icon(0), 'claude')

  // A state pushed while the read is in flight beats its reply.
  await waitFor(() => h.reads() === 1)
  h.emit({ sessionId: 'sess-forked', title: 'Forked task', state: 'done' })
  release()
  await waitFor(() => h.icon(0) === 'codex')
  assert.equal(h.status(0), 'done')

  // Repeating the same session asks for nothing more.
  h.emit({ sessionId: 'sess-forked', title: 'Forked task' })
  await new Promise((resolve) => setTimeout(resolve, 900))
  assert.equal(h.reads(), 1)

  // The reply is authoritative about an agent that is gone.
  h.tabs['term-1'] = { label: 'dev shell' }
  h.emit({ sessionId: 'sess-next' })
  await waitFor(() => h.icon(0) === 'terminal')
  assert.equal(h.status(0), null)
  assert.ok(h.row(0).textContent.includes('dev shell'))
  h.panel.dispose()
})

test('a resync keeps the live agent when its lookup fails, and agentless rows take no status', async () => {
  const h = await mountTerminalRows()
  h.lookup.partialReason = 'timeout'
  h.tabs['term-1'] = { label: 'dev shell' }
  h.emit({ sessionId: 'sess-forked', state: 'waiting' })
  await waitFor(() => h.reads() === 1)
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(h.icon(0), 'claude')
  assert.equal(h.status(0), 'waiting')
  assert.ok(h.row(0).textContent.includes('Auth refactor'))

  h.emit({ terminalId: 'term-2', paneKey: 'pane-2', state: 'working' })
  assert.equal(h.status(1), null)
  assert.equal(h.icon(1), 'terminal')
  h.panel.dispose()
})

test('a new pane title rereads a locked row, and the reply sets or clears the lock', async () => {
  const h = await mountTerminalRows()
  const tab = (label: string, titleLocked?: true) => ({
    label,
    agent: 'claude',
    agentState: 'done',
    ...(titleLocked ? { titleLocked } : {})
  })
  const shows = (label: string) => h.row(0).textContent.includes(label)

  h.tabs['term-1'] = tab('Tab title', true)
  h.emit({ sessionId: 'sess-2' })
  await waitFor(() => shows('Tab title'))

  h.tabs['term-1'] = tab('Renamed tab', true)
  h.emit({ sessionId: 'sess-2', title: 'Pane one' })
  assert.ok(shows('Tab title'))
  await waitFor(() => shows('Renamed tab'))

  h.tabs['term-1'] = tab('Plain title')
  h.emit({ sessionId: 'sess-2', title: 'Pane two' })
  await waitFor(() => shows('Plain title'))
  h.emit({ sessionId: 'sess-2', title: 'Pushed title' })
  assert.ok(shows('Pushed title'))
  h.panel.dispose()
})

test('a push during a list read, or onto a candidate, leaves a locked title', async () => {
  const h = await mountTerminalRows()
  h.tabs['term-1'] = { label: 'Tab title', agent: 'claude', agentState: 'working', titleLocked: true }
  const release = h.hold('pins.list')
  const refreshed = h.panel.refresh()
  h.emit({ title: 'Pane title', state: 'blocked' })
  release()
  await refreshed
  assert.equal(h.status(0), 'blocked')
  assert.ok(h.row(0).textContent.includes('Tab title'))

  h.extraTabs['term-3'] = { label: 'Candidate tab', agent: 'claude', titleLocked: true }
  h.root.findByTestId('section-toggle-browse')!.click()
  const wsSelect = h.root.findByTestId('workspace-select')!
  wsSelect.value = JSON.stringify(['local', 'ws-alpha'])
  wsSelect.dispatch('change')
  await waitFor(() => h.root.findByTestId('candidate-select') !== null)
  const option = () => h.root.findByTestId('candidate-select')!.children[1]!.textContent
  h.emit({ terminalId: 'term-3', title: 'Pane title', state: 'waiting' })
  assert.equal(option(), 'Session: Candidate tab · Waiting')
  h.panel.dispose()
})

test('a session the worker does not pick reads again on its next push', async () => {
  const h = await mountTerminalRows()
  h.emit({ sessionId: 'sess-old', state: 'done' })
  await waitFor(() => h.status(0) === 'working')
  assert.equal(h.reads(), 1)
  h.emit({ sessionId: 'sess-old', state: 'done' })
  await waitFor(() => h.reads() === 2 && h.status(0) === 'working')
  h.panel.dispose()
})

test('a push newer than an in-flight list reply survives it, and only agentless candidates read Terminal only', async () => {
  const h = await mountTerminalRows()
  const release = h.hold('pins.list')
  const refreshed = h.panel.refresh()
  h.emit({ title: 'Newer title', state: 'blocked' })
  release()
  await refreshed
  assert.equal(h.status(0), 'blocked')
  assert.ok(h.row(0).textContent.includes('Newer title'))

  h.extraTabs['term-3'] = { label: 'Unpinned agent', agent: 'claude' }
  h.extraTabs['term-4'] = { label: 'Unpinned shell' }
  h.root.findByTestId('section-toggle-browse')!.click()
  const wsSelect = h.root.findByTestId('workspace-select')!
  wsSelect.value = JSON.stringify(['local', 'ws-alpha'])
  wsSelect.dispatch('change')
  await waitFor(() => h.root.findByTestId('candidate-select') !== null)
  const options = () =>
    h.root
      .findByTestId('candidate-select')!
      .children.slice(1)
      .map((option) => option.textContent)
  assert.deepEqual(options(), ['Session: Unpinned agent', 'Terminal only: Unpinned shell'])
  h.emit({ terminalId: 'term-3', title: 'Live title', state: 'waiting' })
  assert.equal(options()[0], 'Session: Live title · Waiting')
  h.panel.dispose()
})

const quickRow = (root: FakeElement, label: string) =>
  root
    .findByTestId('quick-pin-section')!
    .findAll((el) => el.className === 'gp-quick-row')
    .find((el) => el.textContent.includes(label))!
const quickButton = (root: FakeElement, label: string) =>
  quickRow(root, label).findAll((el) => el.tagName === 'BUTTON')[0]!
const removeInputs = (harness: ReturnType<typeof createPanelHarness>) =>
  harness.panelRequests.filter((r) => r.name === 'pins.remove').map((r) => r.input)

test('Current workspace keeps pinned targets with a Pinned badge and a confirmed Unpin that returns focus to the row', async () => {
  const target = { kind: 'terminal', hostId: 'local', workspaceId: 'ws-alpha', terminalId: 'term-a2' }
  const harness = createPanelHarness({
    initialPins: {
      version: 1,
      revision: 1,
      pins: [{ target, snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' } }]
    }
  })
  const { worker, panel, root } = await harness.mount()
  root.findByTestId('section-toggle-quickPin')!.click()
  const button = () => quickButton(root, 'dev server')

  assert.ok(quickRow(root, 'dev server').textContent.includes('Pinned'))
  assert.equal(button().textContent, 'Unpin')
  assert.ok(isUnpinButton(button()))
  assert.equal(
    button().getAttribute('aria-label'),
    'Unpin Terminal dev server from CoreApp / alpha-main · local'
  )
  assert.equal(quickButton(root, 'Auth refactor').textContent, 'Pin')
  assert.equal(quickRow(root, 'Auth refactor').textContent.includes('Pinned'), false)

  button().click()
  root.findByTestId('unpin-cancel-btn')!.click()
  await flushMicrotasks()
  assert.equal(focusedElement, button())
  button().click()
  root.findByTestId('unpin-dialog')!.pressEscape()
  await flushMicrotasks()
  assert.equal(focusedElement, button())
  assert.deepEqual(removeInputs(harness), [])

  // The row flips before the refetch answers.
  const release = harness.holdReplies('pins.focused')
  button().click()
  root.findByTestId('unpin-confirm-btn')!.click()
  await waitFor(() => button().textContent === 'Pin')
  assert.equal(quickRow(root, 'dev server').textContent.includes('Pinned'), false)
  assert.equal(focusedElement, button())
  release()
  await waitFor(() => harness.panelIdle())
  assert.equal(focusedElement, button())
  assert.deepEqual(removeInputs(harness), [{ target }])

  button().focus()
  button().click()
  await waitFor(() => harness.panelIdle() && button().textContent === 'Unpin')
  assert.ok(quickRow(root, 'dev server').textContent.includes('Pinned'))
  assert.equal(button().disabled, false)
  assert.equal(focusedElement, button())

  panel.dispose()
  await worker.deactivate()
})

test('a tab that changes session moves the legacy session pin to the terminal now running it', async () => {
  const target = {
    kind: 'session',
    hostId: 'local',
    workspaceId: 'ws-alpha',
    agent: 'claude',
    sessionId: 'sess-alpha-001'
  }
  const harness = createPanelHarness({
    initialPins: {
      version: 1,
      revision: 1,
      pins: [{ target, snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' } }]
    }
  })
  const { worker, panel, root } = await harness.mount()
  root.findByTestId('section-toggle-quickPin')!.click()
  assert.equal(quickButton(root, 'Auth refactor').textContent, 'Unpin')

  const running = harness.liveAgents[0]!
  harness.liveAgents.splice(
    0,
    1,
    { ...running, title: 'New work', sessionId: 'sess-alpha-002' },
    { ...running, terminalId: 'term-a2' }
  )
  const release = harness.holdReplies('pins.candidates')
  for (const [terminalId, sessionId, title] of [
    ['term-a1', 'sess-alpha-002', 'New work'],
    ['term-a2', 'sess-alpha-001', 'Auth refactor']
  ] as const) {
    harness.emitFrameEvent('agent.status.changed', {
      workspaceId: 'ws-alpha',
      workspaceListId: 'ws-alpha',
      paneKey: `pane-${terminalId}`,
      terminalId,
      sessionId,
      title,
      state: 'working',
      receivedAt: Date.now()
    })
  }

  // Before the reread answers, the dialog still names the session it would remove.
  quickButton(root, 'New work').click()
  const dialog = root.findByTestId('unpin-dialog')!.textContent
  assert.ok(dialog.includes('Auth refactor'))
  assert.equal(dialog.includes('New work'), false)
  root.findByTestId('unpin-cancel-btn')!.click()

  release()
  await waitFor(() => quickButton(root, 'New work').textContent === 'Pin')
  assert.equal(quickRow(root, 'New work').textContent.includes('Pinned'), false)
  assert.equal(quickButton(root, 'Auth refactor').textContent, 'Unpin')
  assert.deepEqual(removeInputs(harness), [])

  panel.dispose()
  await worker.deactivate()
})

test('a late remove reply keeps the row pinned when a legacy session pin still covers it', async () => {
  const terminal = { kind: 'terminal', hostId: 'local', workspaceId: 'ws-alpha', terminalId: 'term-a1' }
  const session = {
    kind: 'session',
    hostId: 'local',
    workspaceId: 'ws-alpha',
    agent: 'claude',
    sessionId: 'sess-alpha-001'
  }
  const snapshot = { workspaceName: 'alpha-main', projectName: 'CoreApp' }
  const harness = createPanelHarness({
    deliverPosts: true,
    initialPins: {
      version: 1,
      revision: 1,
      pins: [
        { target: terminal, snapshot },
        { target: session, snapshot }
      ]
    }
  })
  const { worker, panel, root } = await harness.mount()
  root.findByTestId('section-toggle-quickPin')!.click()
  const button = () => quickButton(root, 'Auth refactor')
  const reads = () => harness.panelRequests.filter((r) => r.name === 'pins.focused').length

  const release = harness.holdRemoveReply()
  const before = reads()
  button().click()
  root.findByTestId('unpin-confirm-btn')!.click()
  await waitFor(() => reads() > before)
  await new Promise((resolve) => setTimeout(resolve, 50))
  release()
  await waitFor(() => harness.panelIdle())
  assert.equal(button().textContent, 'Unpin')
  assert.deepEqual(removeInputs(harness), [{ target: terminal }])

  button().click()
  root.findByTestId('unpin-confirm-btn')!.click()
  await waitFor(() => harness.panelIdle() && button().textContent === 'Pin')
  assert.deepEqual(removeInputs(harness), [{ target: terminal }, { target: session }])

  panel.dispose()
  await worker.deactivate()
})

test('a legacy session pin shows on its terminal row in zh-CN and Unpin removes the session target', async () => {
  const target = {
    kind: 'session',
    hostId: 'local',
    workspaceId: 'ws-alpha',
    agent: 'claude',
    sessionId: 'sess-alpha-001'
  }
  const harness = createPanelHarness({
    locale: 'zh-CN',
    initialPins: {
      version: 1,
      revision: 1,
      pins: [{ target, snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' } }]
    }
  })
  const { worker, panel, root } = await harness.mount()
  root.findByTestId('section-toggle-quickPin')!.click()
  const button = () => quickButton(root, 'Auth refactor')

  assert.ok(quickRow(root, 'Auth refactor').textContent.includes('已固定'))
  assert.equal(button().textContent, '取消固定')
  assert.ok(button().getAttribute('aria-label')!.startsWith('取消固定来自'))

  const release = harness.holdRemoveReply()
  button().click()
  root.findByTestId('unpin-confirm-btn')!.click()
  await waitFor(() => button().textContent.startsWith('正在取消固定'))
  assert.equal(button().disabled, true)
  assert.equal(button().getAttribute('aria-label'), button().textContent)
  assert.equal(quickButton(root, 'dev server').disabled, true)
  release()
  await waitFor(() => harness.panelIdle() && button().textContent === '固定')
  assert.deepEqual(removeInputs(harness), [{ target }])

  panel.dispose()
  await worker.deactivate()
})

test('pinned Current workspace rows count toward pages, update live, and lock while storage is read-only', async () => {
  const harness = createPanelHarness({
    initialPins: {
      version: 1,
      revision: 1,
      pins: [
        {
          target: { kind: 'terminal', hostId: 'local', workspaceId: 'ws-alpha', terminalId: 'term-a2' },
          snapshot: { workspaceName: 'alpha-main', projectName: 'CoreApp' }
        }
      ]
    }
  })
  for (let i = 0; i < PIN_PAGE_SIZE - 1; i += 1) {
    harness.liveTerminals.push({ id: `term-x${i}`, title: `shell ${i}` })
  }
  harness.liveAgents.push({
    terminalId: 'term-a2',
    title: 'Second session',
    agent: 'codex',
    state: 'working',
    stateStartedAt: 1_700_000_000_000,
    sessionId: 'sess-alpha-002'
  })
  const { worker, panel, root } = await harness.mount()
  root.findByTestId('section-toggle-quickPin')!.click()
  assert.ok(sectionText(root, 'quick-pin-section').includes('Page 1 of 2'))

  for (const state of ['blocked', 'done'] as const) {
    harness.emitFrameEvent('agent.status.changed', {
      workspaceId: 'ws-alpha',
      workspaceListId: 'ws-alpha',
      paneKey: 'pane-2',
      terminalId: 'term-a2',
      sessionId: 'sess-alpha-002',
      title: 'Codex triage',
      state,
      receivedAt: Date.now()
    })
    const row = quickRow(root, 'Codex triage')
    assert.equal(row.findByTestId('pin-status-pill')?.getAttribute('data-status'), state)
    assert.ok(row.textContent.includes('Pinned'))
  }

  harness.lookup.storageError = 'corrupt_storage'
  root.findByTestId('refresh-btn')!.click()
  await waitFor(() => harness.panelIdle())
  const unpin = quickRow(root, 'Pinned').findAll(isUnpinButton)[0]!
  assert.equal(unpin.textContent, 'Unpin')
  assert.equal(unpin.disabled, true)

  panel.dispose()
  await worker.deactivate()
})
