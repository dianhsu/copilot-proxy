import { app, BrowserWindow, clipboard, dialog, ipcMain, net, Menu, Tray, safeStorage, shell } from 'electron'
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { beginDevice, credentials, pollDevice, verificationUrl } from './github.js'
import { createProxy } from './proxy.js'

import { checkUpdate, downloadUpdate } from './updater.js'
import { stageMacUpdate } from './install-update.js'
import { RequestLog } from './request-log.js'
import { UsageStore } from './usage.js'
import { ProxyListener, validPort } from './listener.js'

let session, getCredential, win, tray
let quitting = false
let availableUpdate
let updating = false
let updateMessage = ''
function updateInfo(message) {
  updateMessage = message
  if (win && !win.isDestroyed()) win.webContents.send('state',state())
}
async function updateApp(action) {
  if (updating || !['check','check-account','install'].includes(action) || (action === 'check-account' && busy)) return
  updating = true
  const send = (url, options) => net.fetch(url, options)
  try {
    if (action !== 'install') {
      availableUpdate = null
      let token
      if (action === 'check-account') {
        token = session.token
        if (!token) {
          updateInfo('正在获取 GitHub 设备码…')
          token = await authorizeDevice(userCode => updateInfo('请在 GitHub 授权页输入设备码：' + userCode))
        }
      }
      updateInfo('正在检查 GitHub Releases…')
      availableUpdate = await checkUpdate(send,app.getVersion(),process.platform,process.arch,token)
      updateInfo(availableUpdate ? '发现新版本 v' + availableUpdate.version + '，安装时会退出代理' : '已是最新稳定版')
      return
    }
    if (!availableUpdate || !app.isPackaged) return
    const asset = availableUpdate
    const tempDir = app.getPath('temp')
    updateInfo('准备下载 v' + asset.version)
    const path = await downloadUpdate(send,asset,tempDir,percent => updateInfo('正在下载 v' + asset.version + ' · ' + percent + '%'))
    updateInfo('校验通过，正在准备安装…')
    if (process.platform === 'darwin' && await stageMacUpdate(path,asset.version,tempDir)) {
      app.quit()
      return
    }
    const error = await shell.openPath(path)
    if (error) throw Error(error)
    if (process.platform === 'win32') app.quit()
    else updateInfo('安装包已打开，请退出代理并将新版本拖到「应用程序」')
  } catch (error) {
    updateInfo('更新失败：' + error.message)
  } finally {
    updating = false
    if (!quitting) updateInfo(updateMessage)
  }
}
let configuredPort = 4141
let portMessage = ''
let manuallyStopped = false
let usage, requestLog
const listener = new ProxyListener(() => createProxy(() => ({ key: session.key, getCredential, log: row => requestLog.record(row), record: (...args) => usage.record(...args) })))
const startupSupported = app.isPackaged && ['darwin', 'win32'].includes(process.platform)
const loginOptions = process.platform === 'win32' ? { args: ['--background'] } : {}
function loginItem() {
  return startupSupported ? app.getLoginItemSettings(loginOptions) : {}
}
function showWindow() {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}
function createTray() {
  const icon = process.platform === 'darwin' ? 'trayTemplate.png' : 'tray-win.png'
  tray = new Tray(join(import.meta.dirname, icon))
  refreshTray()
  if (process.platform !== 'darwin') tray.on('click', showWindow)
}
function serviceLabel() {
  if (listener.port) return '运行中 · 127.0.0.1:' + listener.port
  return portMessage ? '启动失败 · ' + portMessage : '已停止'
}
function refreshTray() {
  const label = serviceLabel()
  tray.setToolTip('Copilot 本地代理 · ' + label)
  tray.setContextMenu(Menu.buildFromTemplate([
    { label, enabled: false },
    { label: listener.port ? '停止服务' : '启动服务', enabled: !listener.changing,
      click: () => setRunning(!listener.port) },
    { label: '打开主窗口', click: showWindow },
    { type: 'separator' },
    { label: '退出代理', click: () => app.quit() }
  ]))
}
async function setRunning(enabled) {
  if (typeof enabled !== 'boolean' || listener.changing) return
  try {
    if (enabled) await listener.change(configuredPort)
    else listener.stop()
    manuallyStopped = !enabled
    portMessage = ''
  } catch (error) {
    manuallyStopped = false
    portMessage = portError(error)
  }
  update()
}
function portError(error) {
  if (error.code === 'EADDRINUSE') return '端口已占用，请选择其他端口'
  if (error.code === 'EACCES') return '没有权限监听此端口'
  return error.message
}
let busy = false
let code = '', message = ''
function state() {
  const port = listener.port
  const item = loginItem()
  return { version:app.getVersion(), canInstallUpdate: Boolean(availableUpdate && app.isPackaged),
    updating, updateMessage, serviceLabel: serviceLabel(), running: Boolean(port), address: port ? 'http://127.0.0.1:' + port + '/v1' : '', port: port ?? configuredPort,
    portMessage, startupSupported, startup: Boolean(item.openAtLogin && item.executableWillLaunchAtLogin !== false), busy, code, message, connected: Boolean(getCredential) }
}
function update() {
  if (tray && !quitting) refreshTray()
  if (win && !win.isDestroyed()) win.webContents.send('state', state())
}
function save(next) {
  if (persistent()) {
    const path = join(app.getPath('userData'), 'session.bin')
    writeFileSync(path + '.tmp', safeStorage.encryptString(JSON.stringify(next)), { mode: 0o600 })
    renameSync(path + '.tmp', path)
  }
  session = next
}
function persistent() {
  return safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
}
async function authorizeDevice(showCode) {
  const device = await beginDevice()
  showCode(device.user_code)
  await shell.openExternal(verificationUrl)
  const deadline = Date.now() + device.expires_in * 1000
  let interval = Math.max(1, Number(device.interval) || 5)
  while (Date.now() + interval * 1000 < deadline) {
    await delay(interval * 1000)
    const result = await pollDevice(device.device_code)
    if (result.error === 'authorization_pending') continue
    if (result.error === 'slow_down') {
      interval = Math.max(interval + 5, Number(result.interval) || 0)
      continue
    }
    if (!result.access_token) throw new Error(result.error === 'access_denied' ? '已取消授权' : '设备码已失效，请重试')
    return result.access_token
  }
  throw new Error('设备码已过期，请重新登录')
}
async function login() {
  if (busy || updating || getCredential) return
  busy = true
  message = '正在获取设备码…'
  update()
  try {
    const token = await authorizeDevice(userCode => {
      code = userCode
      message = '请在 GitHub 授权页输入设备码'
      update()
    })
    const credential = credentials(token)
    await credential()
    save({ ...session, token })
    getCredential = credential
    message = 'Copilot 已连接'
  } catch (error) {
    message = error.message
  } finally {
    busy = false
    code = ''
    update()
  }
}

async function start() {
  mkdirSync(app.getPath('userData'), { recursive: true })
  usage = new UsageStore(join(app.getPath('userData'), 'usage.sqlite'))
  requestLog = new RequestLog(usage.db)
  ipcMain.handle('app-update', (_, action) => updateApp(action))
  ipcMain.handle('logs', (_, errors, before) => requestLog.list(errors, before))
  ipcMain.handle('usage', (_, period, model, page) => usage.report(period, model, page))
  if (persistent()) {
    try {
      const bytes = readFileSync(join(app.getPath('userData'), 'session.bin'))
      session = JSON.parse(safeStorage.decryptString(bytes))
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('无法读取已保存的登录凭据')
    }
  } else message = '系统加密存储不可用，凭据仅在本次运行有效'
  if (!session) save({ key: 'dcp_' + randomBytes(32).toString('base64url') })
  if (session.token) getCredential = credentials(session.token)
  const settingsPath = join(app.getPath('userData'), 'settings.json')
  try {
    const options = JSON.parse(readFileSync(settingsPath, 'utf8'))
    if (validPort(options.port)) configuredPort = options.port
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  configuredPort = Number(process.env.COPILOT_PROXY_PORT ?? configuredPort)
  try { await listener.change(configuredPort) }
  catch (error) { portMessage = portError(error) }
  ipcMain.handle('service', (_, enabled) => setRunning(enabled))
  ipcMain.handle('port', async (_, port) => {
    try {
      if (!validPort(port)) throw new Error('请输入 1 到 65535 之间的整数端口')
      const persist = value => {
        writeFileSync(settingsPath + '.tmp', JSON.stringify({ port: value }))
        renameSync(settingsPath + '.tmp', settingsPath)
        configuredPort = value
      }
      if (manuallyStopped) persist(port)
      else await listener.change(port, persist)
      portMessage = ''
      update()
      return { ok: true, running: Boolean(listener.port) }
    } catch (error) { return { error: portError(error) } }
  })
  ipcMain.handle('startup', (_, enabled) => {
    if (!startupSupported || typeof enabled !== 'boolean') return
    app.setLoginItemSettings({ ...loginOptions, openAtLogin: enabled })
    update()
    return state().startup === enabled
  })
  ipcMain.handle('state', state)
  ipcMain.handle('login', () => { void login() })
  ipcMain.handle('copy', () => clipboard.writeText(session.key))
  ipcMain.handle('logout', () => {
    save({ key: session.key })
    getCredential = undefined
    listener.disconnect()
    message = '已退出登录'
    update()
  })
  win = new BrowserWindow({
    width: 980, height: 700, minWidth: 440, minHeight: 440, show: false,
    webPreferences: { preload: join(import.meta.dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  createTray()
  for (const event of ['minimize', 'close']) {
    win.on(event, e => {
      if (quitting) return
      e.preventDefault()
      win.hide()
    })
  }
  await win.loadFile(join(import.meta.dirname, 'index.html'))
  if (!listener.port || !(process.argv.includes('--background') || loginItem().wasOpenedAtLogin)) showWindow()
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', showWindow)
  app.on('activate', showWindow)
  app.whenReady().then(start).catch(error => {
    dialog.showErrorBox('启动失败', error.code === 'EADDRINUSE' ? '端口已占用，请设置 COPILOT_PROXY_PORT 后重试。' : error.message)
    app.quit()
  })
}
app.on('window-all-closed', () => app.quit())
app.on('before-quit', () => { quitting = true; listener.stop(); tray?.destroy() })
