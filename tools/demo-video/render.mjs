// Renders index.html offscreen: headless Chrome draws each exact frame, ffmpeg encodes H.264.
// Usage: node render.mjs --out <dir> [--ffmpeg <path>] [--chrome <path>] [--orca <install dir>] [--fps 30] [--crf 25] [--scale 2] [--stills 2,17] [--stills-dir keyframes] [--stills-only]
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { parseArgs } from 'node:util'

const { values: opt } = parseArgs({
  options: {
    out: { type: 'string' },
    ffmpeg: { type: 'string', default: process.env.FFMPEG ?? 'ffmpeg' },
    chrome: { type: 'string', default: process.env.CHROME ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe' },
    orca: { type: 'string', default: join(process.env.LOCALAPPDATA ?? '', 'Programs/orca') },
    fps: { type: 'string', default: '30' },
    crf: { type: 'string', default: '25' },
    scale: { type: 'string', default: '2' },
    stills: { type: 'string', default: '2,5.2,9.7,12.6,17,18.35,20.65,21.9,24.5,26.05,29.5' },
    'stills-dir': { type: 'string', default: 'keyframes' },
    'stills-only': { type: 'boolean', default: false }
  }
})
if (!opt.out) throw new Error('--out <dir> is required')
const fps = Number(opt.fps)
const scale = Number(opt.scale)

// Geist ships with Orca, so the font is read from that installation instead of being stored here.
const assets = join(opt.orca, 'resources/app.asar.unpacked/out/renderer/assets')
const fontFile = (await readdir(assets).catch(() => [])).find((name) => /^Geist-Variable.*\.woff2$/.test(name))
const geist = fontFile ? (await readFile(join(assets, fontFile))).toString('base64') : ''
console.log(geist ? 'font: Geist from the Orca installation' : 'font: Geist not found, using system-ui')

// Rejects when Chrome stays silent, for example when a policy blocks debugging or a page script never returns.
const answered = (promise, what) => {
  let timer
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Chrome did not answer within 60 s: ${what}`)), 60_000)
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

const profile = await mkdtemp(join(tmpdir(), 'gp-film-'))
let chrome
try {
  chrome = spawn(opt.chrome, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run',
    '--renderer-process-limit=1', '--disable-extensions', '--disable-background-networking', '--disk-cache-size=1', '--js-flags=--max-old-space-size=256',
    '--hide-scrollbars', '--force-color-profile=srgb', '--window-size=1920,1080', 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  // Ctrl+C ends Chrome, so the export fails through the normal cleanup path.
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
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  sessionId = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
  await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: scale, mobile: false })
  await send('Page.enable')
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__geist = ${JSON.stringify(geist)}` })
  const { errorText } = await send('Page.navigate', { url: `${new URL('index.html', import.meta.url)}?capture` })
  if (errorText) throw new Error(`index.html did not load: ${errorText}`)
  const deadline = Date.now() + 30_000
  while (!(await evaluate('document.readyState === "complete" && !!window.__ready'))) {
    if (Date.now() > deadline) throw new Error('index.html did not become ready; open it in a browser to see script errors')
    await new Promise((r) => setTimeout(r, 50))
  }
  await evaluate('window.__ready')
  const frame = async (t) => {
    await evaluate(`window.__setTime(${t})`)
    return Buffer.from((await send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true })).data, 'base64')
  }

  const stillsDir = join(opt.out, opt['stills-dir'])
  await mkdir(stillsDir, { recursive: true })
  const downsample = ['-vf', 'scale=1920:1080:flags=lanczos']
  // Encodes into a .part file, so a failed run never replaces or leaves behind a finished-looking output.
  const ffmpeg = async (args, frames, file) => {
    const part = file.replace(/(\.\w+)$/, '.part$1')
    const p = spawn(opt.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args, part], { stdio: ['pipe', 'inherit', 'inherit'] })
    const [exit, feed] = await Promise.allSettled([once(p, 'close'), pipeline(frames, p.stdin)])
    const code = exit.value?.[0]
    if (code === 0 && !feed.reason) return rename(part, file)
    await rm(part, { force: true })
    throw exit.reason ?? (code === 0 ? feed.reason : new Error(`ffmpeg exited with ${code}`, { cause: feed.reason }))
  }

  for (const t of opt.stills.split(',').map(Number)) {
    const png = await frame(t)
    const file = join(stillsDir, `${t.toFixed(2).padStart(5, '0')}s.png`)
    if (scale === 1) await writeFile(file, png)
    else await ffmpeg(['-f', 'image2pipe', '-c:v', 'png', '-i', '-', ...downsample, '-frames:v', '1', '-update', '1'], [png], file)
  }

  if (!opt['stills-only']) {
    const duration = await evaluate('window.__duration')
    const total = Math.round(duration * fps)
    const file = join(opt.out, `global-pins-demo-${duration}s.mp4`)
    const frames = async function* () {
      for (let i = 0; i < total; i++) {
        yield await frame(i / fps)
        if (i % 100 === 0) console.log(`frame ${i}/${total}`)
      }
    }
    await ffmpeg([
      '-f', 'image2pipe', '-c:v', 'png', '-framerate', String(fps), '-i', '-',
      '-vf', 'scale=1920:1080:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p',
      '-c:v', 'libx264', '-preset', 'slow', '-crf', opt.crf, '-g', String(3 * fps), '-profile:v', 'high', '-x264-params', 'aq-mode=3',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart'
    ], frames, file)
    console.log(`wrote ${file} (${total} frames)`)
  }
  sessionId = undefined
  await send('Browser.close').catch(() => {})
} finally {
  if (chrome?.exitCode === null && chrome.signalCode === null) {
    const gone = once(chrome, 'exit')
    const timer = setTimeout(() => chrome.kill(), 3000)
    await gone
    clearTimeout(timer)
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
