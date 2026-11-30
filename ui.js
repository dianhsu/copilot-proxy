const byId = id => document.getElementById(id)
let connected = false
let running = false
let lastPort
function render(state) {
  running = state.running
  byId('service-status').textContent = state.serviceLabel
  byId('service').textContent = running ? '停止服务' : '启动服务'
  byId('service').disabled = false
  connected = state.connected
  byId('status').textContent = state.message || (connected ? 'Copilot 已连接' : '等待 GitHub 授权')
  if (lastPort !== state.port) {
    byId('port').value = state.port
    lastPort = state.port
  }
  if (!state.running) byId('port-result').textContent = ''
  byId('startup').checked = state.startup
  byId('startup').disabled = !state.startupSupported
  if (!state.startupSupported) byId('startup-result').textContent = '安装桌面版本后可设置开机启动'
  byId('code').textContent = state.code
  byId('address').value = state.address
  byId('account').disabled = state.busy
  byId('account').textContent = connected ? '退出登录' : '连接 GitHub'
}
window.proxy.onState(render)
window.proxy.state().then(render)
byId('account').onclick = async () => {
  try { await (connected ? window.proxy.logout() : window.proxy.login()) }
  catch { byId('status').textContent = '操作失败，请重试' }
}
byId('copy').onclick = async () => {
  await window.proxy.copy()
  byId('notice').textContent = '已复制'
}

byId('port-form').onsubmit = async event => {
  event.preventDefault()
  const button = event.target.querySelector('button')
  button.disabled = true
  try {
    const result = await window.proxy.port(byId('port').valueAsNumber)
    byId('port-result').textContent = result.error || (result.running ? '已应用，请使用上方的 Base URL' : '已保存，下次启动服务时生效')
  } catch { byId('port-result').textContent = '端口设置失败' }
  finally { button.disabled = false }
}
byId('startup').onchange = async event => {
  const enabled = event.target.checked
  try {
    const ok = await window.proxy.startup(enabled)
    byId('startup-result').textContent = ok ? '已保存' : '请在系统的登录项或启动应用设置中确认权限'
  } catch {
    byId('startup-result').textContent = '设置失败，请检查系统启动项权限'
    render(await window.proxy.state())
  }
}

byId('service').onclick = async () => {
  byId('service').disabled = true
  try { await window.proxy.service(!running) }
  catch { byId('service-status').textContent = '操作失败，请重试' }
  finally { byId('service').disabled = false }
}
