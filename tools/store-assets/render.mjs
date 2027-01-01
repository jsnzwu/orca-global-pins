// Renders the store images of orca-plugin.json: headless Chrome draws each scene of index.html, with the real src/panel.ts inside.
// Usage: node render.mjs [--out <dir>] [--only cover,icon] [--chrome <path>] [--orca <install dir>]
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const { values: opt } = parseArgs({
  options: {
    out: { type: 'string', default: join(ROOT, 'assets') },
    only: { type: 'string' },
    chrome: { type: 'string', default: process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' },
    orca: { type: 'string', default: join(process.env.LOCALAPPDATA ?? '', 'Programs/orca') }
  }
})
const SCENES = {
  icon: [512, 512],
  cover: [1600, 1000],
  'screenshot-1-overview': [1600, 1000],
  'screenshot-2-terminal-first': [1600, 1000],
  'screenshot-3-multi-host': [1600, 1000],
  'screenshot-4-light-theme': [1600, 1000]
}
const names = opt.only?.split(',') ?? Object.keys(SCENES)
const unknown = names.filter((name) => !SCENES[name])
if (unknown.length) throw new Error(`Unknown scene: ${unknown.join(', ')}. Choose from: ${Object.keys(SCENES).join(', ')}`)

// Geist ships with Orca, so the font is read from that installation instead of being stored here.
const fonts = join(opt.orca, 'resources/app.asar.unpacked/out/renderer/assets')
const geist = (await readdir(fonts).catch(() => [])).find((name) => /^Geist-Variable.*\.woff2$/.test(name))
if (!geist) throw new Error(`Geist was not found in ${fonts}; pass --orca <install dir>`)

// Serves the page, the font, and the TypeScript files under src/ with their types removed, so the panel runs unmodified.
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost')
  const module = pathname.match(/^\/src\/([\w-]+(?:\/[\w-]+)*)(?:\.ts)?$/)?.[1]
  try {
    const [type, body] =
      pathname === '/' ? ['text/html; charset=utf-8', await readFile(new URL('index.html', import.meta.url))]
      : pathname === '/geist.woff2' ? ['font/woff2', await readFile(join(fonts, geist))]
      : module ? ['text/javascript; charset=utf-8', stripTypeScriptTypes(await readFile(join(ROOT, 'src', `${module}.ts`), 'utf8'))]
      : []
    res.writeHead(body ? 200 : 404, { 'content-type': type ?? 'text/plain' }).end(body)
  } catch (error) {
    res.writeHead(500).end(String(error))
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')

// Rejects when Chrome stays silent, for example when a policy blocks debugging or a page script never returns.
const answered = (promise, what) => {
  let timer
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Chrome did not answer within 60 s: ${what}`)), 60_000)
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

const profile = await mkdtemp(join(tmpdir(), 'gp-store-'))
let chrome
try {
  // One software raster thread and no partial repaints keep the PNG bytes the same from run to run.
  chrome = spawn(opt.chrome, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
    '--disable-extensions', '--disable-background-networking', '--hide-scrollbars', '--force-color-profile=srgb',
    '--disable-lcd-text', '--disable-gpu', '--disable-partial-raster', '--num-raster-threads=1', '--window-size=1600,1000', 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  // Ctrl+C ends Chrome, so the run fails through the normal cleanup path.
  process.once('SIGINT', () => chrome.kill())
  let log = ''
  const endpoint = await answered(new Promise((resolve, reject) => {
    chrome.stderr.on('data', (d) => {
      log += d
      const m = log.match(/ws:\/\/\S+/)
      if (m) resolve(m[0])
    })
    chrome.once('error', reject)
    chrome.once('exit', () => reject(new Error('Chrome exited early')))
  }), 'start').catch((error) => { throw new Error(`${error.message}\n${log}`) })
  const ws = new WebSocket(endpoint)
  const waiting = new Map()
  await answered(new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve)
    ws.addEventListener('close', () => {
      const error = new Error('Chrome closed the DevTools connection')
      reject(error)
      for (const w of waiting.values()) w.reject(error)
      waiting.clear()
    })
  }), 'connect')
  let seq = 0
  ws.addEventListener('message', ({ data }) => {
    const m = JSON.parse(data)
    const w = waiting.get(m.id)
    if (!w) return
    waiting.delete(m.id)
    m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result)
  })
  let sessionId
  const send = (method, params = {}) => answered(new Promise((resolve, reject) => {
    if (ws.readyState !== WebSocket.OPEN) throw new Error('Chrome is no longer connected')
    waiting.set(++seq, { resolve, reject })
    ws.send(JSON.stringify({ id: seq, method, params, sessionId }))
  }), method)

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  sessionId = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
  await send('Page.enable')
  // The panel draws a static icon when the system turns animations off, so the setting of this PC must not leak in.
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  // Transparent page background; every scene except the icon paints its own.
  await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
  await mkdir(opt.out, { recursive: true })

  for (const name of names) {
    const [width, height] = SCENES[name]
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 })
    const { errorText } = await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/?scene=${name}` })
    if (errorText) throw new Error(`index.html did not load: ${errorText}`)
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression: 'new Promise((resolve) => { const poll = () => (window.__ready ? resolve(window.__ready) : setTimeout(poll, 20)); poll() })',
      awaitPromise: true, returnByValue: true
    })
    if (exceptionDetails) throw new Error(`${name}: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`)
    // A scene can ask for the real pointer, so the panel shows its own hover style.
    if (result.value.hover) {
      const [x, y] = result.value.hover
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
    }
    const { data } = await send('Page.captureScreenshot', { format: 'png' })
    const png = Buffer.from(data, 'base64')
    await writeFile(join(opt.out, `${name}.png`), png)
    console.log(`${name}.png  ${png.readUInt32BE(16)}x${png.readUInt32BE(20)}  ${(png.length / 1024).toFixed(1)} KB`)
  }
  sessionId = undefined
  await send('Browser.close').catch(() => {})
} finally {
  server.close()
  server.closeAllConnections()
  if (chrome?.exitCode === null && chrome.signalCode === null) {
    const gone = once(chrome, 'exit')
    const timer = setTimeout(() => chrome.kill(), 3000)
    await gone
    clearTimeout(timer)
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
