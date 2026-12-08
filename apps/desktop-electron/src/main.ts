/**
 * Electron 桌面入口：Go helper 独占受管 Host 和 Remote-SSH，主进程拥有
 * 窗口、托盘和 Agent 页面的原生呈现，并为 Host 提供浏览器端点。
 * @module coding-desktop-electron/main
 */

import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, dialog } from 'electron'
import { defaultCodingHome } from 'coding-home-paths'
import { prepareDevelopmentDirectories } from './directories.ts'
import { createEgoCdpBroker, type EgoCdpBroker } from './ego-cdp-broker.ts'
import { createEgoPageHost, type EgoPageHostHandle } from './ego-page-host.ts'
import { installEgoDownloadsIpc } from './ego-downloads-ipc.ts'
import { installDesktopOverlayIpc } from './overlay-ipc.ts'
import { installEgoPresentationIpc } from './ego-presentation-ipc.ts'
import { launchHelper, type HelperClient } from './helper-client.ts'
import { createNativeChrome, type NativeChrome } from './native-chrome.ts'
import { createOverlayManager, type OverlayManager } from './overlay-manager.ts'
import { installRemoteIpc } from './remote-ipc.ts'
import { isGuiLaunch, resolveRuntimeConfig, type RuntimeConfig } from './runtime-config.ts'
import { createHostWindow } from './window.ts'

const repositoryRoot = resolve(fileURLToPath(new URL('../../..', import.meta.url)))
const HELPER_SHUTDOWN_MS = 13_000

let mainWindow: BrowserWindow | undefined
let nativeChrome: NativeChrome | undefined
let runtimeConfig: RuntimeConfig
let helper: HelperClient | undefined
let helperClosing: Promise<void> | undefined
let disposeRemoteIpc: (() => void) | undefined
let disposeActivation: (() => void) | undefined
/** 桌面 Agent 页面、虚拟 CDP 端点与它们在当前窗口里的呈现授权。 */
let egoPages: EgoPageHostHandle | undefined
let egoBroker: EgoCdpBroker | undefined
let disposeEgoPresentation: (() => void) | undefined
let disposeEgoDownloads: (() => void) | undefined
let disposeEgoOverlay: (() => void) | undefined
let egoOverlays: OverlayManager | undefined
let disposeHelperClosed: (() => void) | undefined
let launching: Promise<void> | undefined
let startupAbort: AbortController | undefined
let quitting = false
let quitCompleted = false

/** 结束当前 helper：先请求它关闭 SSH/bridge，再有界终止自己持有的进程。 */
async function stopHelper(): Promise<void> {
  const current = helper
  if (current === undefined) return
  helper = undefined
  disposeRemoteIpc?.()
  disposeRemoteIpc = undefined
  disposeActivation?.()
  disposeActivation = undefined
  disposeHelperClosed?.()
  disposeHelperClosed = undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      current.request('shutdown', {}),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { reject(new Error('Helper shutdown timed out')) }, HELPER_SHUTDOWN_MS)
      }),
    ])
  } catch {
    // shutdown 未响应不证明远端操作已停；仍只终止本次启动的 helper。
  } finally {
    clearTimeout(timer)
    await current.close()
  }
}

/**
 * 让 Agent 浏览器改用 Electron 承载的页面。
 *
 * ego 运行时见到 `EGO_LINUX_CDP_URL` 就不再启动本机浏览器，而是把全部命令发到
 * 这个端点，因此页面是应用窗口里的真实网页，工作台不必再看帧流。端点必须在
 * Host 启动前就位；页面宿主按需读取窗口，窗口等 Host 就绪后才建立。
 * 端点在启动时建立失败则不向 helper 传递，Host 退回自带浏览器。
 */
async function ensureEgoPages(): Promise<void> {
  if (egoBroker !== undefined) return
  const pages = createEgoPageHost({
    window: () => (mainWindow !== undefined && !mainWindow.isDestroyed() ? mainWindow : undefined),
  })
  try {
    const broker = await createEgoCdpBroker(pages)
    egoPages = pages
    egoBroker = broker
  } catch (error) {
    pages.dispose()
    throw error
  }
}

/** 关闭端点并撤销当前窗口的呈现授权。 */
async function stopEgoPages(): Promise<void> {
  const broker = egoBroker
  egoBroker = undefined
  disposeEgoPresentation?.()
  disposeEgoPresentation = undefined
  disposeEgoDownloads?.()
  disposeEgoDownloads = undefined
  disposeEgoOverlay?.()
  disposeEgoOverlay = undefined
  egoOverlays?.dispose()
  egoOverlays = undefined
  egoPages?.dispose()
  egoPages = undefined
  await broker?.close()
}

function scheduleHelperStop(): void {
  if (helperClosing !== undefined) return
  helperClosing = stopHelper().catch(() => undefined).finally(() => { helperClosing = undefined })
}

/** 再次打开窗口时重新发现 Host；原 Host 可按自己的空闲策略独立退出。 */
function openWindow(): Promise<void> {
  if (quitting) return Promise.resolve()
  if (mainWindow !== undefined && !mainWindow.isDestroyed()) {
    nativeChrome?.showWindow()
    return Promise.resolve()
  }
  if (launching !== undefined) return launching

  const controller = new AbortController()
  startupAbort = controller
  launching = (async () => {
    await helperClosing
    if (!app.isPackaged) {
      const home = runtimeConfig.home
      await prepareDevelopmentDirectories({
        hostHome: home,
        installedHome: defaultCodingHome(),
        legacyDevelopmentHome: resolve(homedir(), '.dsh-dev'),
        userData: runtimeConfig.userData,
        workspace: runtimeConfig.cwd,
      })
    }
    await ensureEgoPages().catch(() => undefined)
    // helper 使用解析配置时保存的环境，不读取主进程随后设置的变量。
    const next = await launchHelper({
      ...runtimeConfig.helper,
      env: { ...runtimeConfig.helper.env, EGO_LINUX_CDP_URL: egoBroker?.url },
      signal: controller.signal,
    })
    helper = next
    if (controller.signal.aborted) {
      // ready 已交付的 helper 持有本次 Host；退出必须先发送显式 shutdown。
      await stopHelper()
      return
    }
    const window = createHostWindow(next.origin, {
      devTools: !app.isPackaged && process.env.DSH_ELECTRON_DEVTOOLS === '1',
      iconPath: runtimeConfig.iconPath,
    })
    mainWindow = window
    const overlays = createOverlayManager({
      window,
      onEvent: (event) => {
        if (!window.isDestroyed()) window.webContents.send('coding:desktop-overlay-event', event)
      },
    })
    egoOverlays = overlays
    disposeEgoOverlay = installDesktopOverlayIpc({ window, origin: next.origin, overlays })
    const pages = egoPages
    if (pages !== undefined) {
      disposeEgoPresentation = installEgoPresentationIpc({
        window, origin: next.origin, pages, raiseOverlay: () => { overlays.raise() },
      })
      disposeEgoDownloads = installEgoDownloadsIpc({ window, origin: next.origin, pages })
    }
    disposeRemoteIpc = installRemoteIpc({ window, origin: next.origin, helper: next })
    nativeChrome = createNativeChrome({ window, origin: next.origin, iconPath: runtimeConfig.iconPath })
    disposeActivation = next.onActivate(() => { nativeChrome?.showWindow() })
    disposeHelperClosed = next.onClosed((reason) => {
      if (helper !== next || quitting || reason === 'closed') return
      helper = undefined
      disposeRemoteIpc?.()
      disposeRemoteIpc = undefined
      if (!window.isDestroyed()) {
        dialog.showErrorBox('Coding 原生服务已停止', '远程连接和本地 Host 已断开。请重新启动桌面端。')
        window.destroy()
      }
    })
    window.on('close', (event) => {
      if (process.platform !== 'darwin' || quitting) return
      event.preventDefault()
      nativeChrome?.closeWindow()
    })
    window.on('closed', () => {
      if (mainWindow !== window) return
      nativeChrome?.dispose()
      nativeChrome = undefined
      mainWindow = undefined
      // 窗口关闭会连带停止 Host，页面与原生视图都随之失效；重新开窗后由 Host 重建。
      disposeEgoPresentation?.()
      disposeEgoPresentation = undefined
      disposeEgoDownloads?.()
      disposeEgoDownloads = undefined
      disposeEgoOverlay?.()
      disposeEgoOverlay = undefined
      egoOverlays?.dispose()
      egoOverlays = undefined
      egoPages?.closeAll()
      if (!quitting) scheduleHelperStop()
    })
  })().finally(() => {
    if (startupAbort === controller) startupAbort = undefined
    launching = undefined
  })
  return launching
}

async function start(): Promise<void> {
  runtimeConfig = await resolveRuntimeConfig({
    packaged: app.isPackaged,
    userHome: homedir(),
    resourcesPath: process.resourcesPath,
    repoRoot: repositoryRoot,
    environment: process.env,
    guiLaunch: isGuiLaunch(process.ppid),
  })
  if (app.isPackaged) {
    await mkdir(runtimeConfig.userData, { recursive: true, mode: 0o700 })
  } else {
    await prepareDevelopmentDirectories({
      hostHome: runtimeConfig.home,
      installedHome: defaultCodingHome(),
      legacyDevelopmentHome: resolve(homedir(), '.dsh-dev'),
      userData: runtimeConfig.userData,
      workspace: runtimeConfig.cwd,
    })
  }
  app.setName(app.isPackaged ? 'Coding' : 'Coding Dev')
  app.setPath('userData', runtimeConfig.userData)
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  app.on('second-instance', () => { void openWindow().catch(reportError) })
  app.on('before-quit', (event) => {
    if (quitCompleted) return
    event.preventDefault()
    // 所有退出入口共用当前清理，不能让重入请求提前放行 app.quit。
    if (quitting) return
    quitting = true
    const window = mainWindow
    if (window !== undefined && !window.isDestroyed()) window.hide()
    if (window !== undefined && !window.isDestroyed()) window.destroy()
    startupAbort?.abort()
    nativeChrome?.dispose()
    void (async () => {
      await launching?.catch(() => undefined)
      await helperClosing?.catch(() => undefined)
      await stopHelper()
      await stopEgoPages()
      quitCompleted = true
      app.quit()
    })().catch(() => {
      quitCompleted = true
      app.quit()
    })
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
  app.on('activate', () => { void openWindow().catch(reportError) })
  await app.whenReady()
  await openWindow()
}

function reportError(error: unknown): void {
  dialog.showErrorBox('Coding 启动失败', error instanceof Error ? error.message : String(error))
  app.quit()
}

void start().catch(reportError)
