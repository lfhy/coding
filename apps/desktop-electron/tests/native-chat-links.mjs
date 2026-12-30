/**
 * 隔离验收桌面浏览器的对话链接、截图和会话切换。模型响应只来自本地测试服务。
 */
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Context } from '../../../vendor/cordis/lib/index.js'
import { Session, SessionId, SessionStore, SESSION_FORMAT_VERSION } from '../../../packages/core/session/lib/index.js'
import JsonlSessionPersistence from '../../../packages/session/session-persistence-jsonl/lib/index.js'
import { createMessage, createUserMessage } from '../../../packages/llm/llm/lib/index.js'
import electronExecutable from 'electron'
import { _electron } from 'playwright'
import { createScreenshotToolFixture } from './screenshot-tool-fixture.mjs'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const entry = join(root, 'apps/desktop-electron/lib/main.js')
const packagedSource = join(root, 'dist/Coding.app')
const packaged = process.argv[2] === '--packaged'
if (process.argv.length > 3 || (process.argv[2] !== undefined && !packaged)) {
  throw new Error('usage: native-chat-links.mjs [--packaged]')
}
const egoCli = join(root, 'packages/browser/browser-ego-host/runtime/ego-linux/bin/ego-browser.mjs')
const sessionId = SessionId('native-chat-links-fixture')
const title = '原生链接验收'
const otherSessionId = SessionId('native-chat-links-other')
const otherTitle = '第二个已有会话'
const otherMessage = '第二个会话的回复'
const exec = promisify(execFile)

/** 每次等待有独立期限，不把首次浏览器启动误判为立即失败。 */
async function until(check, label, timeout = 90_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (await check()) return
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw new Error(`${label} timed out`)
}

async function bounded(promise, label, timeout = 10_000) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out`)), timeout)
    })])
  } finally { clearTimeout(timer) }
}

/** 以正式持久化接口预置关闭的会话，Host 首次打开时会真实恢复其消息。 */
async function seedSession(hostHome, workspace, { id, name, message }) {
  const session = Session.create(id)
  session.append('turn/start', { turn: 1 })
  const user = session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: '打开本地测试页面' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('session/title', { title: name, messageSeqs: [user.seq], source: { kind: 'fallback' } })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('assistant/message', {
    turn: 1, step: 1,
    message: createMessage({ role: 'assistant', source: { kind: 'model', provider: 'fixture', model: 'fixture' },
      content: [{ type: 'text', text: message }] }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const seeder = new Context()
  try {
    await seeder.plugin(SessionStore)
    await seeder.plugin(JsonlSessionPersistence, { root: join(hostHome, 'sessions') })
    await seeder.sessionPersistence.create({
      version: SESSION_FORMAT_VERSION, id, createdAt: Date.now() - 60_000,
      cwd: workspace, delegationDepth: 0,
    })
    await seeder.sessionPersistence.append(id, session.events)
  } finally { await seeder.fiber.dispose() }
}

async function hostRecord(hostHome) {
  try {
    const value = JSON.parse(await readFile(join(hostHome, 'host.json'), 'utf8'))
    const version = packaged
      ? JSON.parse(await readFile(join(packagedSource, 'Contents/Resources/metadata.json'), 'utf8')).version
      : 'dev'
    if (value.type === 'coding-host-ready' && value.protocol === 1 && value.version === version
      && Number.isSafeInteger(value.pid) && value.pid > 0
      && Number.isSafeInteger(value.port) && value.port > 0 && value.port <= 65535
      && typeof value.token === 'string' && value.token.length > 0) return value
    throw new Error('invalid isolated Host record')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new Error('invalid isolated Host record')
  }
}

/** 每次清理前用当前记录与在线 Host 双重核对所有权。 */
async function describeHost(origin) {
  const rpcId = randomUUID()
  const response = await fetch(`${origin}/api/host.describe`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId, method: 'host.describe', payload: {} }),
    signal: AbortSignal.timeout(5000),
  })
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.equal(result.rpcId, rpcId)
  assert.equal(result.result?.ok, true)
  return result.result.value
}

async function rpc(page, method, payload) {
  const result = await page.evaluate(async ({ method, payload, rpcId }) => {
    const response = await fetch(`/api/${method}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId, method, payload }),
    })
    return { status: response.status, body: await response.json() }
  }, { method, payload, rpcId: randomUUID() })
  assert.equal(result.status, 200, `${method} HTTP status`)
  assert.equal(result.body.result?.ok, true, `${method} RPC result`)
  return result.body.result.value
}

async function fixtureView(app, hostURL, link) {
  return await app.evaluate(({ BrowserWindow }, { hostURL, link }) => {
    const owner = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === hostURL)
    return owner?.contentView.children.find(child => child.webContents?.getURL() === link)?.webContents.id
  }, { hostURL, link })
}

async function webPageScript(app, id, source) {
  return await app.evaluate(({ webContents }, { id, source }) =>
    webContents.fromId(id).executeJavaScript(source), { id, source })
}

async function probePng(app, bytes) {
  return await app.evaluate(({ nativeImage }, png) => {
    const image = nativeImage.createFromBuffer(Buffer.from(png, 'base64'))
    const { width, height } = image.getSize(1)
    const offset = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4
    // macOS 位图的 R 与 B 顺序不影响颜色比较。
    const channel = [...image.getBitmap({ scaleFactor: 1 }).subarray(offset, offset + 3)].sort((a, b) => a - b)
    return { width, height, channel }
  }, bytes.toString('base64'))
}

async function verifyScreenshots(app, screenshot, id, cwd) {
  const size = await webPageScript(app, id, `(() => {
    window.fixtureResizes = []
    const record = () => window.fixtureResizes.push([innerWidth, innerHeight])
    addEventListener('resize', record)
    visualViewport.addEventListener('resize', record)
    return [innerWidth, innerHeight]
  })()`)
  const whole = await screenshot.capture({ sessionId, path: 'viewport.png' })
  assert.equal(await realpath(whole.path), join(cwd, 'viewport.png'))
  const viewport = await probePng(app, await readFile(whole.path))
  assert.deepEqual(viewport, { width: size[0], height: size[1], channel: [0, 126, 230] })

  assert.equal(await webPageScript(app, id, 'scrollTo(0, 600); scrollY'), 600)
  const element = await screenshot.capture({ sessionId, selector: '#capture-marker', path: 'element.png' })
  assert.equal(await realpath(element.path), join(cwd, 'element.png'))
  assert.deepEqual(await probePng(app, await readFile(element.path)), { width: 160, height: 96, channel: [20, 95, 230] })
  const after = await webPageScript(app, id, '({ size: [innerWidth, innerHeight], scroll: scrollY, resizes: window.fixtureResizes })')
  assert.deepEqual(after, { size, scroll: 600, resizes: [] }, 'taking a screenshot must not resize or scroll the live page')
}

/** 通过隔离 Host 的真实 browser_hover 工具验证注入、点击穿透和页面端空闲淡出。 */
async function verifyAgentPointer(app, fixture, id) {
  const read = () => webPageScript(app, id, `(() => {
    const host = document.getElementById('ego-agent-cursor-overlay')
    const root = host?.__egoShadow
    const marker = root?.getElementById('marker')
    const badge = root?.getElementById('badge')
    const svg = root?.getElementById('arrow')
    const target = document.getElementById('capture-marker')
    if (!marker || !badge || !svg || !target) return null
    const point = svg.getBoundingClientRect()
    const box = badge.getBoundingClientRect()
    return {
      idle: host.__egoIdle, opacity: getComputedStyle(marker).opacity,
      foreground: svg.firstElementChild.getAttribute('fill'),
      through: document.elementFromPoint(point.x + 2, point.y + 2) === target,
      within: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
    }
  })()`)
  await Promise.all([
    fixture.hoverMarker(sessionId),
    until(async () => {
      const pointer = await read()
      return pointer && !pointer.idle && pointer.opacity === '1' && pointer.through
        && pointer.within && pointer.foreground === '#0b0b0c'
    }, 'visible Agent pointer on the real hover target', 16_000),
  ])
  await until(async () => {
    const pointer = await read()
    return pointer?.idle && pointer.opacity === '0' && pointer.through
  }, 'Agent pointer idle fade', 4500)
}

async function selectSession(page, name) {
  // 窄窗口可能收起左栏；重新打开会话列表，但不刷新当前工作台。
  const expand = page.getByRole('button', { name: /^(展开侧边栏|Expand sidebar)$/u })
  if (await expand.isVisible()) await expand.click()
  const recent = page.getByRole('tablist', { name: /浏览会话|Browse sessions/u })
    .getByRole('tab', { name: /^(最近|Recent)$/u })
  if (await recent.getAttribute('aria-selected', { timeout: 8000 }) !== 'true') await recent.click()
  const row = page.getByRole('treeitem').filter({ hasText: name })
  try { await row.evaluate(element => { element.click() }, undefined, { timeout: 8000 }) }
  catch {
    const count = await page.getByRole('treeitem').count()
    throw new Error(`seeded session row missing from Recent (${name}; visible rows=${count})`)
  }
}

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false
  try { process.kill(pid, 0) } catch (error) { return error.code !== 'ESRCH' }
  const result = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf8' })
  return result.status !== 0 || !result.stdout.trim().startsWith('Z')
}

/** 进程扫描只用于核对本测试的浏览器档案，不对扫描到的 PID 发信号。 */
function processCommand(pid) {
  const result = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : ''
}

async function statePid(path) {
  try {
    const value = JSON.parse(await readFile(path, 'utf8'))
    return Number.isSafeInteger(value.pid) && value.pid > 0 ? value.pid : null
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new Error('invalid isolated process record')
  }
}

async function stopApp(app) {
  const child = app.process()
  try { await bounded(app.close(), 'Electron shutdown', 20_000) }
  catch { /* 仅终止本测试直接启动且仍持有子进程句柄的 Electron。 */ }
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  try {
    await until(() => child.exitCode !== null || child.signalCode !== null, 'Electron exit', 5000)
  } catch {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await until(() => child.exitCode !== null || child.signalCode !== null, 'Electron forced exit', 3000).catch(() => {})
  }
  return child.exitCode !== null || child.signalCode !== null
}

/** Electron/helper 正常退出后等待 Host；不对无子进程句柄的裸 PID 发信号。 */
async function hostStopped(hostHome, expected) {
  if (expected === null) return await hostRecord(hostHome) === null
  const current = await hostRecord(hostHome)
  if (current && (current.pid !== expected.pid || current.port !== expected.port
    || current.token !== expected.token)) return false
  try { await until(() => !alive(expected.pid), 'isolated Host exit', 12_000); return true }
  catch { return false }
}

function setHostZoom(app, hostURL, factor) {
  return app.evaluate(({ BrowserWindow }, { url, factor }) => {
    const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL() === url)
    window.webContents.setZoomFactor(factor)
  }, { url: hostURL, factor })
}

/** 对照 Electron 子视图和底栏的真实位置，确认缩放、拖动和收起后仍是同一张网页。 */
async function verifyTerminalClearance(app, page, hostURL, id) {
  const bottom = page.locator('#dsh-layout-workbench-bottom')
  const divider = page.locator('[role="separator"][aria-controls="dsh-layout-workbench-bottom"]')
  const toggle = open => page.getByRole('button', {
    name: open ? /显示终端底栏|Show terminal panel/u : /隐藏终端底栏|Hide terminal panel/u,
  }).filter({ visible: true }).first()
  const position = async () => app.evaluate(async ({ BrowserWindow }, { url, id }) => {
    const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL() === url)
    const view = window.contentView.children.find(child => child.webContents?.id === id)
    if (!view?.getVisible()) return null
    const scale = window.webContents.getZoomFactor()
    const edge = await window.webContents.executeJavaScript(`(() => {
      const handle = document.querySelector('[role="separator"][aria-controls="dsh-layout-workbench-bottom"]')
      return (handle || document.querySelector('[data-window-frame]')).getBoundingClientRect()[handle ? 'top' : 'bottom']
    })()`)
    const bounds = view.getBounds()
    return { gap: edge * scale - bounds.y - bounds.height, height: bounds.height }
  }, { url: hostURL, id })
  // 缩放可能把视图从停靠切换为抽屉，必须等旧布局的按钮和动画退出再点击。
  const settled = async () => {
    await page.locator('[data-window-frame]').evaluate(async (frame) => {
      const tick = () => new Promise(resolve => requestAnimationFrame(resolve))
      await tick()
      await tick()
      await Promise.allSettled(frame.getAnimations().map(animation => animation.finished))
    })
  }
  const aligned = async () => {
    let sample
    await until(async () => {
      sample = await position()
      return sample && sample.gap >= 0 && sample.gap < 3 && sample.height > 0
    }, 'native page aligned above terminal divider', 6000)
    return sample.height
  }
  try {
    for (const level of [1, 0.8, 1.15]) {
      await setHostZoom(app, hostURL, level)
      await settled()
      const before = await aligned()
      if (await page.locator('[data-workbench-drawer]').count()) {
        assert.ok(await page.locator('[data-workbench-mask]').evaluate(mask =>
          [32, 110].every(x => document.elementFromPoint(x, 100) === mask)),
        'drawer backdrop must cover both navigation and session list')
      }
      await toggle(true).click()
      await divider.waitFor({ state: 'visible' })
      const visible = await aligned()
      assert.ok(visible < before, 'opening the bottom terminal must shrink the native page')
      await settled()
      const original = Number(await divider.getAttribute('aria-valuenow'))
      await divider.hover()
      const handle = await divider.boundingBox()
      assert.ok(handle)
      const x = handle.x + handle.width * 0.6
      const y = handle.y + handle.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x, y - 32, { steps: 8 })
      await page.mouse.up()
      await until(async () => Number(await divider.getAttribute('aria-valuenow')) > original,
        `terminal divider moved at ${level}×`, 3000)
      assert.ok(await aligned() < visible, 'raising the terminal must move the native page edge')
      if (level === 1) {
        const terminal = bottom.locator('.xterm-rows:visible').first()
        await until(async () => (await terminal.innerText()).trim().length > 0, 'terminal prompt', 10000)
        const box = await terminal.boundingBox()
        assert.ok(box)
        await page.mouse.click(box.x + box.width - 24, box.y + 16)
        await page.keyboard.insertText("printf 'workbench-%s\\n' 'ok'")
        await page.keyboard.press('Enter')
        await until(async () => (await terminal.innerText()).includes('workbench-ok'), 'terminal input below native page', 8000)
      }
      await toggle(false).click()
      await divider.waitFor({ state: 'detached' })
      await settled()
      assert.ok(await aligned() > visible, 'the original page must refill the workbench')
    }
  } finally { await setHostZoom(app, hostURL, 1) }
}

/** 使用正式菜单调整网页实际视口。检查显示比例与裁剪，不能让手柄或工具条被原生视图盖住。 */
async function verifyResponsivePreview(app, page, hostURL, id) {
  const panel = page.getByRole('region', { name: /^(浏览器|Browser)$/u })
  const size = panel.getByRole('button', { name: /^(页面尺寸|Page size|更多浏览器操作|More browser actions)$/u })
  await size.click()
  await until(async () => await size.getAttribute('aria-expanded') === 'true', 'desktop size menu opened', 6000)
  await until(() => app.evaluate(async ({ BrowserWindow }, url) => {
    const owner = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url)
    const menu = owner.contentView.children.find(view => view.webContents?.getURL().startsWith('data:text/html'))
    return menu?.webContents.executeJavaScript(`(() => {
      const choice = document.querySelector('[data-overlay-command="responsive"]')
      if (!choice || choice.disabled) return false
      choice.click()
      return true
    })()`)
  }, hostURL), 'responsive option', 8000)
  const bar = panel.getByRole('group', { name: /响应式预览|Responsive preview/u })
  const port = panel.locator('[data-viewport-window]')
  const width = bar.getByRole('textbox', { name: /宽度|Width/u })
  const height = bar.getByRole('textbox', { name: /高度|Height/u })
  const zoom = bar.getByRole('combobox', { name: /预览缩放|Preview zoom/u })
  const checkSize = async (w, h) => {
    await until(async () => {
      const actual = await webPageScript(app, id, '[innerWidth,innerHeight]')
      return actual[0] === w && actual[1] === h && await bar.getAttribute('aria-busy') === 'false'
    }, 'native page viewport ' + w + ' × ' + h, 12_000)
  }
  const position = () => app.evaluate(({ BrowserWindow }, { url, id }) => {
    const owner = BrowserWindow.getAllWindows().find(win => win.webContents.getURL() === url)
    for (const slot of owner.contentView.children) {
      const view = slot.webContents?.id === id ? slot : slot.children.find(child => child.webContents?.id === id)
      if (view) return { visible: slot.getBounds(), full: view.getBounds(), cropped: view !== slot }
    }
  }, { url: hostURL, id })
  const aligned = async () => {
    const box = await port.evaluate(node => {
      const { x, y } = node.getBoundingClientRect()
      return { x, y, width: node.clientWidth, height: node.clientHeight }
    })
    const pos = await position()
    if (!box || !pos) return false
    return ['x', 'y', 'width', 'height'].every(k => Math.abs(pos.visible[k] - box[k]) <= 1)
  }
  await bar.waitFor({ timeout: 12_000 })
  await checkSize(1280, 800)
  await until(aligned, 'native page within resize handles', 5000)
  const grip = panel.locator('[data-viewport-grip="right"]')
  const box = await grip.boundingBox()
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 32, y, { steps: 5 })
  await page.mouse.up()
  await until(async () => Number(await width.inputValue()) < 1280, 'native preview resized from the side', 4000)
  const dragWidth = Number(await width.inputValue())
  await checkSize(dragWidth, 800)
  await bar.getByRole('button', { name: /交换宽高|Swap width and height/u }).click()
  await checkSize(800, dragWidth)
  await width.fill('2160')
  await height.fill('1440')
  await height.press('Enter')
  await checkSize(2160, 1440)
  await zoom.selectOption('1')
  try {
    await until(async () => (await position())?.cropped && await aligned(), 'native preview clipped at 100%', 5000)
  } catch (error) {
    const expected = await port.evaluate(node => ({ rect: node.getBoundingClientRect().toJSON(),
      client: [node.clientWidth, node.clientHeight], full: [node.scrollWidth, node.scrollHeight] }))
    throw new Error(error.message + JSON.stringify({ expected, measured: await position() }))
  }
  // 网页本身保留滚动输入。把指针移到边框上，再用滚轮平移预览窗口。
  await grip.hover()
  await page.mouse.wheel(86, 47)
  await until(() => port.evaluate(node => node.scrollLeft > 0 || node.scrollTop > 0), 'pan from the resize handle', 5000)
  const scroll = await port.evaluate(node => [node.scrollLeft, node.scrollTop])
  assert.ok(scroll.some(v => v > 0))
  await until(async () => {
    const pos = await position()
    return pos?.full.width === 2160 && pos.full.height === 1440 && pos.full.x === -scroll[0] && pos.full.y === -scroll[1]
  }, 'scroll moves the native surface inside the clipping view', 5000)
  await checkSize(2160, 1440)
  await zoom.selectOption('fit')
  await until(async () => (await position())?.cropped === false && await aligned(), 'native surface fits again', 5000)
  await bar.getByRole('button', { name: /退出尺寸预览|Exit size preview/u }).click()
  await bar.waitFor({ state: 'hidden', timeout: 8000 })
  await until(aligned, 'native page refills the browser panel', 5000)
}

/** 两个独立目标同时显示时，页面边界分别受中间分隔条和终端顶边约束。 */
async function verifySplitPages(app, page, hostURL, first, firstId) {
  const workbench = page.locator('#dsh-layout-workbench')
  const maximize = workbench.getByRole('button', { name: /^(最大化工作台|Maximize workbench)$/u })
  if (await maximize.isVisible()) await maximize.click()
  const split = workbench.getByRole('button', { name: /^(向右分栏|Split right)$/u })
  await split.click({ timeout: 7000 })
  const right = workbench.locator('[data-dockkit-column="1"]')
  await right.getByRole('button', { name: /^(浏览器|Browser)$/u }).click()
  const input = right.getByRole('textbox', { name: /网页地址|Web address/u })
  const second = first + '?pane=2'
  await input.fill(second, { timeout: 12_000 })
  await input.press('Enter')
  const positions = () => app.evaluate(({ BrowserWindow }, { hostURL, targets }) => {
    const owner = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === hostURL)
    const children = owner.contentView.children
    return targets.map((url) => {
      const view = children.find(child => child.webContents?.getURL() === url)
      if (!view?.getVisible()) return null
      return { ...view.getBounds(), id: view.webContents.id }
    })
  }, { hostURL, targets: [first, second] })
  const aligned = async (bottomOpen) => {
    const vertical = workbench.locator('[data-dockkit-divider]')
    const bottom = page.locator('[role="separator"][aria-controls="dsh-layout-workbench-bottom"]')
    let measured
    await until(async () => {
      const [left, right] = await positions()
      const column = await vertical.boundingBox()
      const limit = bottomOpen ? (await bottom.boundingBox())?.y : undefined
      if (!left || !right || !column || left.id !== firstId || left.id === right.id) return false
      if (left.width <= 0 || right.width <= 0 || left.height <= 0 || right.height <= 0
        || left.x + left.width > column.x || right.x < column.x + column.width) return false
      measured = [left, right]
      return !bottomOpen || limit !== undefined && measured.every(item =>
        item.y + item.height <= limit && item.y + item.height >= limit - 3)
    }, 'independent native pages clear both dividers', 12_000)
    return measured
  }
  const initial = await aligned(false)
  await workbench.getByRole('button', { name: /显示终端底栏|Show terminal panel/u }).click()
  const shrunk = await aligned(true)
  assert.ok(shrunk.every((item, i) => item.height < initial[i].height && item.id === initial[i].id))
  await workbench.locator('[data-dockkit-divider]').press('ArrowRight')
  const resized = await aligned(true)
  assert.ok(resized[0].width > shrunk[0].width && resized[1].width < shrunk[1].width)
  await right.getByRole('button', { name: /^(关闭 |Close )Sidebar destination$/u }).click()
  await workbench.locator('[data-dockkit-divider]').waitFor({ state: 'detached', timeout: 6000 })
  await until(async () => {
    const [left, right] = await positions()
    return left?.id === firstId && left.width > resized[0].width && right === null
  }, 'keeping the original native page after closing the split', 8000)
}

async function main() {
  assert.equal(process.platform, 'darwin', 'native link test requires macOS')
  const isolated = packaged
    ? await mkdtemp('/tmp/coding-links-')
    : await mkdtemp(join(tmpdir(), 'coding-native-chat-links-'))
  const home = join(isolated, 'home')
  const temporary = join(isolated, 'tmp')
  const hostHome = join(home, packaged ? '.coding' : '.dsh-electron-dev')
  const workspace = packaged ? home : join(hostHome, 'workspace')
  const browserState = join(isolated, 'browser')
  const screenshot = createScreenshotToolFixture({ rpc, until })
  let app, record, server, passed = false
  let loadedPage = false
  let link = ''
  try {
    await Promise.all([home, temporary, workspace, browserState].map(path => mkdir(path, { recursive: true, mode: 0o700 })))
    server = createServer((request, response) => {
      if (request.method === 'POST' && request.url === '/chat/completions') {
        void screenshot.handleRequest(request, response)
        return
      }
      if (request.url === '/page') loadedPage = true
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end('<!doctype html><title>Sidebar destination</title>' +
        '<style>body{margin:0;min-height:5000px;background:rgb(0,126,230)}' +
        '#capture-marker{position:absolute;left:36px;top:640px;width:160px;height:96px;background:rgb(230,95,20)}</style>' +
        '<h1>Ready</h1><div id="capture-marker"></div>')
    })
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    link = `http://127.0.0.1:${address.port}/page`
    const cwd = await realpath(workspace)
    const seed = async () => {
      await seedSession(hostHome, cwd, { id: sessionId, name: title, message: `[打开测试页面](${link})` })
      await seedSession(hostHome, cwd, { id: otherSessionId, name: otherTitle, message: otherMessage })
    }
    if (!packaged) await seed()
    // 生产包复制到短临时路径：Go 单实例锁的 Unix socket 有系统路径长度上限。
    if (packaged) {
      await cp(packagedSource, join(isolated, 'Coding.app'), {
        recursive: true, force: false, verbatimSymlinks: true,
      })
      const signature = spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', join(isolated, 'Coding.app')])
      assert.equal(signature.status, 0, 'isolated packaged app signature')
    }
    // 测试 HOME、浏览器目录和执行环境均与用户正在运行的实例隔离。
    const env = packaged
      ? {
        HOME: home, TMPDIR: temporary, PATH: '/usr/bin:/bin:/usr/sbin',
        USER: process.env.USER ?? '', LOGNAME: process.env.LOGNAME ?? '', LANG: 'zh_CN.UTF-8',
        EGO_LINUX_STATE_DIR: browserState, EGO_LINUX_PROFILE: join(browserState, 'profile'),
        XDG_STATE_HOME: join(isolated, 'state'), EGO_LINUX_HEADLESS: '1',
      }
      : {
        HOME: home, TMPDIR: temporary, PATH: process.env.PATH ?? '/usr/bin:/bin',
        USER: process.env.USER ?? '', LOGNAME: process.env.LOGNAME ?? '', LANG: 'zh_CN.UTF-8',
        DSH_HOME: hostHome, DSH_CWD: workspace, DSH_AGENTS_HOME: join(isolated, 'agents'),
        EGO_LINUX_STATE_DIR: browserState, EGO_LINUX_PROFILE: join(browserState, 'profile'),
        EGO_LINUX_HEADLESS: '1',
      }
    const executable = packaged ? join(isolated, 'Coding.app/Contents/MacOS/Coding') : electronExecutable
    app = await _electron.launch({ executablePath: executable,
      args: packaged ? [`--user-data-dir=${join(home, '.dsh-electron-user-data')}`] : [entry],
      cwd: root, env, timeout: 30_000 })
    await bounded(app.firstWindow(), 'first Electron window', 60_000)
    await until(async () => { record = await hostRecord(hostHome); return record !== null }, 'isolated Host record')
    const origin = `http://127.0.0.1:${record.port}`
    assert.equal((await describeHost(origin)).managedHostToken, record.token)
    let page
    await until(() => {
      page = app.windows().find(candidate => !candidate.isClosed() && candidate.url() === `${origin}/`)
      return page !== undefined
    }, 'Host renderer')
    await page.locator('[data-shell-overlay]').waitFor({ state: 'attached', timeout: 30_000 })
    await screenshot.prepare({ server, page })
    if (packaged) await seed()
    const workspaceResult = await rpc(page, 'workspace.create', { path: cwd })
    for (const selected of [sessionId, otherSessionId]) {
      await rpc(page, 'session.create', { workspaceId: workspaceResult.workspace.workspaceId, sessionId: selected })
    }
    // RPC 从测试端写入；重新载入 Client 才能看到 Host 会话台账里的记录。
    await page.reload()
    await page.locator('[data-shell-overlay]').waitFor({ state: 'attached', timeout: 30_000 })
    await selectSession(page, title)
    const assistantLink = page.getByRole('link', { name: '打开测试页面' })
    await assistantLink.waitFor({ state: 'visible', timeout: 15_000 })
    const popup = []
    const responses = []
    const streams = []
    page.on('popup', item => popup.push(item))
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname === '/api/ego/stream') streams.push(url.searchParams.get('frames'))
    })
    page.on('response', response => {
      const pathname = new URL(response.url()).pathname
      if (pathname === '/api/ego/pages' || pathname === '/api/ego/navigation') {
        responses.push({ pathname, status: response.status() })
      }
    })
    await assistantLink.click()
    const addressField = page.getByRole('region', { name: /^(浏览器|Browser)$/u })
      .getByRole('textbox', { name: /网页地址|Web address/u })
    try {
      await until(async () => {
        const failure = page.getByRole('dialog', { name: /无法打开链接|Couldn.t open link/u })
        if (await failure.count() && await failure.isVisible()) throw new Error('link failure dialog opened')
        return await addressField.count() > 0 && await addressField.isVisible()
          && await addressField.inputValue() === link && loadedPage
      }, 'Assistant link in right sidebar', 100_000)
    } catch (error) {
      throw new Error(`${error.message}; browser routes: ${JSON.stringify(responses)}`)
    }
    const panel = addressField.locator('xpath=ancestor::*[@role="tabpanel"]')
    assert.equal(await panel.isVisible(), true, 'right-sidebar browser panel must be visible')
    const tabId = await panel.getAttribute('aria-labelledby')
    assert.ok(tabId, 'browser tab must label its panel')
    assert.equal(await page.locator('[role="tab"][aria-selected="true"]')
      .evaluateAll((tabs, id) => tabs.some(tab => tab.id === id), tabId), true)
    assert.equal(loadedPage, true, 'backing browser must load the requested document')
    // 外部浏览器也能加载网页；必须核对应用窗口内的原生视图真的绘制了测试页。
    await until(() => app.evaluate(async ({ BrowserWindow }, { hostURL, link }) => {
      const owner = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === hostURL)
      const view = owner?.contentView.children.find(child => child.webContents?.getURL() === link)
      if (!view || !view.getVisible() || view.getBounds().width < 1 || view.getBounds().height < 1) return false
      const image = await view.webContents.capturePage()
      const { width, height } = image.getSize(1)
      if (width < 1 || height < 1) return false
      const offset = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4
      const pixel = image.getBitmap({ scaleFactor: 1 }).subarray(offset, offset + 3)
      // 原生位图可能按 RGBA 或 BGRA 排列；中心背景色与任一顺序吻合即可。
      const [low, middle, high] = [...pixel].sort((a, b) => a - b)
      return low <= 5 && Math.abs(middle - 126) <= 5 && Math.abs(high - 230) <= 5
    }, { hostURL: `${origin}/`, link }), 'fixture painted inside the desktop workbench', 12_000)
    await until(() => streams.length > 0, 'native page directory subscribed', 8000)
    // 让空闲页面跨过两次目录刷新；后台截图不应引发页面重排。
    const viewport = await app.evaluate(async ({ BrowserWindow }, { hostURL, link }) => {
      const owner = BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === hostURL)
      const view = owner?.contentView.children.find(child => child.webContents?.getURL() === link)
      return view?.webContents.executeJavaScript(`new Promise(resolve => {
        const size = () => [innerWidth, innerHeight]
        const initial = size()
        const changes = []
        const record = () => { changes.push(size()) }
        addEventListener('resize', record)
        setTimeout(() => {
          removeEventListener('resize', record)
          resolve({ initial, final: size(), changes })
        }, 2200)
      })`)
    }, { hostURL: `${origin}/`, link })
    assert.ok(viewport?.initial.every(size => size > 0), 'native viewport must have nonzero dimensions')
    assert.deepEqual(viewport.final, viewport.initial)
    assert.deepEqual(viewport.changes, [], 'the idle native viewport must not resize')
    const id = await fixtureView(app, `${origin}/`, link)
    assert.ok(id, 'screenshot must be taken on the foreground native page')
    await verifyScreenshots(app, screenshot, id, cwd)
    await verifyAgentPointer(app, screenshot, id)
    await verifyResponsivePreview(app, page, `${origin}/`, id)
    await verifyTerminalClearance(app, page, `${origin}/`, id)

    // 切换会话需要可交互的左栏。让小窗口恢复并排，同时保留正在显示的原生网页。
    const width = await page.evaluate(() => innerWidth)
    if (width < 1500) await setHostZoom(app, `${origin}/`, width / 1500)
    await page.locator('[data-workbench-mask]').waitFor({ state: 'detached' })
    await selectSession(page, otherTitle)
    await page.getByText(otherMessage, { exact: true }).waitFor({ state: 'visible' })
    const workbench = page.locator('#dsh-layout-workbench')
    assert.equal(await workbench.getAttribute('aria-hidden'), 'true', 'a second existing Session must not inherit the open panel')
    await until(async () => await fixtureView(app, `${origin}/`, link) === undefined, 'previous Session native view concealed', 8000)
    await selectSession(page, title)
    await until(async () => await addressField.count() === 1 && await addressField.isVisible()
      && await addressField.inputValue() === link && await fixtureView(app, `${origin}/`, link) === id,
      'original Session browser tab and native view restored', 8000)

    assert.ok(streams.every(frames => frames === 'off'), 'the native workbench must not request a frame stream')
    assert.deepEqual(responses.filter(item => item.pathname === '/api/ego/pages').map(item => item.status), [200])
    assert.deepEqual(responses.filter(item => item.pathname === '/api/ego/navigation').map(item => item.status), [200])
    if (width < 1500) await setHostZoom(app, `${origin}/`, 1)
    await verifySplitPages(app, page, `${origin}/`, link, id)
    assert.equal(popup.length, 0, 'link must not open an independent Electron window')
    assert.equal(page.url(), `${origin}/`, 'desktop Host renderer must remain open')
    passed = true
    console.log('PASS: native Assistant link, actual Agent hover and idle fade, viewport and element screenshots, responsive viewport resizing and clipping, terminal clearance at 80%, 100%, 115%, two simultaneous native pages, and Session-specific right sidebar')
  } finally {
    const browserPid = await statePid(join(browserState, 'browser.json')).catch(() => -1)
    const workerPid = await statePid(join(browserState, 'ego-cast.json')).catch(() => -1)
    const canonicalApp = packaged ? await realpath(join(isolated, 'Coding.app')).catch(() => null) : null
    const browserOwned = browserPid !== -1 && (browserPid === null
      || processCommand(browserPid).includes(`--user-data-dir=${join(browserState, 'profile')}`))
    const workerEntry = canonicalApp
      ? join(canonicalApp, 'Contents/Resources/runtime/node_modules/coding-browser-ego-host/bin/ego-cast-worker.mjs')
      : join(root, 'packages/browser/browser-ego-host/bin/ego-cast-worker.mjs')
    const workerOwned = workerPid !== -1 && (workerPid === null
      || (!packaged || canonicalApp !== null) && processCommand(workerPid).includes(workerEntry))
    const appStopped = app ? await stopApp(app).catch(() => false) : true
    const hostExited = await hostStopped(hostHome, record).catch(() => false)
    let browserStopped = false
    if (browserOwned) {
      try {
        await exec(process.execPath, [egoCli, '--stop'], {
          env: { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin', EGO_LINUX_STATE_DIR: browserState,
            EGO_LINUX_PROFILE: join(browserState, 'profile'), EGO_LINUX_HEADLESS: '1' }, timeout: 10_000,
        })
        if (browserPid !== null) await until(() => !alive(browserPid), 'isolated browser exit', 12_000)
        browserStopped = browserPid === null || !alive(browserPid)
      } catch { /* 浏览器清理不确定时保留隔离目录。 */ }
    }
    let workerStopped = workerOwned
    if (workerPid !== null && workerOwned) {
      try { await until(() => !alive(workerPid), 'isolated worker exit', 12_000) }
      catch { workerStopped = false }
    }
    if (server) {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
    }
    if (appStopped && hostExited && browserStopped && workerStopped) await rm(isolated, { recursive: true, force: true })
    else console.warn(`Isolated test HOME preserved because shutdown is uncertain: ${isolated}; `
      + `appStopped=${appStopped} hostExited=${hostExited} browserOwned=${browserOwned} `
      + `browserStopped=${browserStopped} workerOwned=${workerOwned} workerStopped=${workerStopped}`)
    if (passed) assert.ok(appStopped && hostExited && browserStopped && workerStopped, 'isolated processes must stop')
  }
}

main().catch(error => { console.error(`FAIL: ${error.stack ?? error}`); process.exitCode = 1 })
