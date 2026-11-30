const byId = id => document.getElementById(id)
let connected = false
function render(state) {
  connected = state.connected
  byId('status').textContent = state.message || (connected ? 'Copilot 已连接' : '等待 GitHub 授权')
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
