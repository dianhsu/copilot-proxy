$ErrorActionPreference = "Stop"
$edge = Join-Path ${env:ProgramFiles(x86)} "Microsoft/Edge/Application/msedge.exe"
$dir = Join-Path $env:RUNNER_TEMP "proxy-layout"
New-Item -ItemType Directory -Force $dir | Out-Null
Copy-Item style.css, ui.js $dir
$html = (Get-Content index.html -Raw).Replace('<script src="ui.js">', '<script src="fixture.js"></script><script src="ui.js">').Replace('</body>', '<script src="check.js"></script></body>')
Set-Content "$dir/index.html" $html -Encoding utf8
@'
const sample = {running:true,serviceLabel:'Running',connected:true,port:4141,address:'http://127.0.0.1:4141/v1',code:'',startupSupported:true}
let copied = false
window.proxy = {
  onState() {}, state: async () => sample, copy: async () => { copied = true },
  service: async running => render({...sample,running}),
  usage: async () => ({models:['demo'],more:false,rows:[{period:'2026-12-01',requests:10}]})
}
'@ | Set-Content "$dir/fixture.js"
@'
window.addEventListener('load', async () => {
  await refreshUsage()
  const left = document.querySelector('.controls').getBoundingClientRect()
  const right = document.querySelector('.data').getBoundingClientRect()
  const narrow = location.hash === '#narrow'
  const layout = narrow ? right.top >= left.bottom : right.left >= left.right && right.top === left.top
  await byId('copy').onclick()
  await byId('service').onclick()
  if (layout && document.documentElement.scrollWidth <= innerWidth && copied &&
      !running && byId('usage-rows').rows.length === 1) document.body.dataset.check = 'passed'
})
'@ | Set-Content "$dir/check.js"
foreach ($size in @("980,700", "440,700")) {
  $url = ([uri](Join-Path $dir "index.html")).AbsoluteUri
  if ($size.StartsWith("440")) { $url += "#narrow" }
  $dom = & $edge --headless --disable-gpu "--user-data-dir=$dir/profile-$size" "--window-size=$size" --virtual-time-budget=1000 --dump-dom $url 2>$null | Out-String
  if ($dom -notmatch 'data-check="passed"') { throw "Layout or controls failed at $size" }
}
