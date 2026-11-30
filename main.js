import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell } from 'electron'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { beginDevice, credentials, pollDevice, verificationUrl } from './github.js'
import { createProxy } from './proxy.js'

let session, getCredential, server, win, address
let busy = false
let code = '', message = ''
function state() {
  return { address, busy, code, message, connected: Boolean(getCredential) }
}
function update() {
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
async function login() {
  if (busy || getCredential) return
  busy = true
  message = '正在获取设备码…'
  update()
  try {
    const device = await beginDevice()
    code = device.user_code
    message = '请在 GitHub 授权页输入设备码'
    update()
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
      const credential = credentials(result.access_token)
      await credential()
      save({ ...session, token: result.access_token })
      getCredential = credential
      message = 'Copilot 已连接'
      return
    }
    throw new Error('设备码已过期，请重新登录')
  } catch (error) {
    message = error.message
  } finally {
    busy = false
    code = ''
    update()
  }
}

async function start() {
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
  server = createProxy(() => ({ key: session.key, getCredential }))
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(Number(process.env.COPILOT_PROXY_PORT ?? 4141), '127.0.0.1', resolve)
  })
  address = 'http://127.0.0.1:' + server.address().port + '/v1'
  ipcMain.handle('state', state)
  ipcMain.handle('login', () => { void login() })
  ipcMain.handle('copy', () => clipboard.writeText(session.key))
  ipcMain.handle('logout', () => {
    save({ key: session.key })
    getCredential = undefined
    server.closeAllConnections()
    message = '已退出登录'
    update()
  })
  win = new BrowserWindow({
    width: 520, height: 440, minWidth: 440, minHeight: 400,
    webPreferences: { preload: join(import.meta.dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  await win.loadFile(join(import.meta.dirname, 'index.html'))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => { win?.show(); win?.focus() })
  app.whenReady().then(start).catch(error => {
    dialog.showErrorBox('启动失败', error.code === 'EADDRINUSE' ? '端口已占用，请设置 COPILOT_PROXY_PORT 后重试。' : error.message)
    app.quit()
  })
}
app.on('window-all-closed', () => app.quit())
app.on('before-quit', () => { server?.close(); server?.closeAllConnections() })
