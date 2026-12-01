const byId = id => document.getElementById(id)
let connected = false
let running = false
let lastPort
function render(state) {
  byId('app-version').textContent = state.version ? '当前版本 v' + state.version : ''
  byId('check-update').disabled = Boolean(state.updating)
  byId('account-update').disabled = state.updating || state.busy
  byId('account-update').textContent = state.connected ? '使用当前账号检查更新' : '登录并检查更新'
  byId('install-update').hidden = !state.canInstallUpdate
  byId('install-update').disabled = Boolean(state.updating)
  byId('update-result').textContent = state.updateMessage ?? ''
  running = state.running
  document.body.dataset.running = String(running)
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
  byId('account').disabled = state.busy || (!connected && state.updating)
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
    byId('port-result').textContent = result.error || (result.running ? '已应用，请使用「客户端连接」中的 Base URL' : '已保存，下次启动服务时生效')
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

let usagePage = 0
let usageQuery = 0
async function refreshUsage() {
  if (!byId('usage-panel').open || document.hidden) return
  const query = ++usageQuery
  const period = byId('period').value
  const model = byId('model').value
  try {
    const { rows, models, more } = await window.proxy.usage(period, model, usagePage)
    if (query !== usageQuery) return
    byId('model').replaceChildren(new Option('全部模型', ''), ...models.map(id => new Option(id, id)))
    byId('model').value = model
    const body = byId('usage-rows')
    body.replaceChildren()
    for (const row of rows) {
      const tr = body.insertRow()
      tr.insertCell().textContent = period === 'total' ? '总计' : row.period + (period === 'hour' ? ':00' : '')
      for (const field of ['requests', 'failed', 'input', 'output', 'tokens', 'missing']) {
        tr.insertCell().textContent = row[field]?.toLocaleString() ?? '—'
      }
    }
    byId('usage-message').textContent = rows.length ? '' : '暂无生成请求记录'
    byId('usage-pages').hidden = !more && usagePage === 0
    byId('newer').disabled = usagePage === 0
    byId('older').disabled = !more
  } catch {
    if (query === usageQuery) byId('usage-message').textContent = '暂时无法读取用量统计'
  }
}
byId('usage-panel').ontoggle = refreshUsage
for (const id of ['period', 'model']) byId(id).onchange = () => { usagePage = 0; refreshUsage() }
byId('newer').onclick = () => { usagePage--; refreshUsage() }
byId('older').onclick = () => { usagePage++; refreshUsage() }
document.addEventListener('visibilitychange', refreshUsage)
setInterval(refreshUsage, 5000)

const logCursors = [0]
let nextLogCursor = 0
let logQuery = 0
async function refreshLogs() {
  if (!byId('log-panel').open || document.hidden) return
  const query = ++logQuery
  const errors = byId('log-filter').value === 'errors'
  try {
    const { rows, more } = await window.proxy.logs(errors,logCursors.at(-1))
    if (query !== logQuery) return
    const body = byId('log-rows')
    body.replaceChildren()
    for (const row of rows) {
      const cells = [
        [new Date(row.started).toLocaleString(),row.id],
        [row.method + ' ' + row.path, [row.model,row.upstream && '→ ' + row.upstream].filter(Boolean).join(' ')],
        [row.status ?? '—',row.reason],
        [row.duration + ' ms',row.attempts > 1 ? row.attempts + ' 次上游请求' : '']
      ]
      const tr = body.insertRow()
      if (row.reason) tr.className = 'log-error'
      for (const [value,detail] of cells) {
        const cell = tr.insertCell()
        cell.textContent = value
        if (detail) {
          const small = document.createElement('small')
          small.textContent = detail
          cell.append(small)
        }
      }
    }
    nextLogCursor = more ? rows.at(-1).seq : 0
    byId('log-newer').disabled = logCursors.length === 1
    byId('log-older').disabled = !more
    byId('log-pages').hidden = logCursors.length === 1 && !more
    byId('log-message').textContent = rows.length ? '' : errors ? '暂无错误记录' : '暂无请求记录'
  } catch {
    if (query === logQuery) byId('log-message').textContent = '暂时无法读取请求日志'
  }
}
byId('log-filter').onchange = () => { logCursors.splice(1); refreshLogs() }
byId('log-panel').ontoggle = refreshLogs
byId('log-newer').onclick = () => { if (logCursors.length > 1) logCursors.pop(); refreshLogs() }
byId('log-older').onclick = () => { if (nextLogCursor) logCursors.push(nextLogCursor); nextLogCursor = 0; refreshLogs() }
document.addEventListener('visibilitychange', refreshLogs)
setInterval(refreshLogs, 5000)

byId('check-update').onclick = () => window.proxy.appUpdate('check')
byId('account-update').onclick = () => window.proxy.appUpdate('check-account')
byId('install-update').onclick = () => window.proxy.appUpdate('install')
