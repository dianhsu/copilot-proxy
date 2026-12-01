import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform, Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const repo = 'dianhsu/copilot-proxy'
const latest = 'https://api.github.com/repos/' + repo + '/releases/latest'
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

export function selectUpdate(release, current, platform, arch) {
  const version = release.tag_name?.replace(/^v/, '')
  if (release.draft || release.prerelease || !stable.test(version) || !stable.test(current)) throw Error('版本信息无效')
  const installed = current.split('.').map(BigInt)
  const incoming = version.split('.').map(BigInt)
  const index = incoming.findIndex((part,i) => part !== installed[i])
  if (index === -1 || incoming[index] < installed[index]) return null
  const suffix = { 'darwin-arm64':'mac-arm64.dmg', 'darwin-x64':'mac-x64.dmg', 'win32-x64':'win-x64.exe' }[platform+'-'+arch]
  if (!suffix) throw Error('当前平台没有对应安装包')
  const name = 'Copilot-Proxy-' + version + '-' + suffix
  const url = 'https://github.com/' + repo + '/releases/download/' + release.tag_name + '/'
  const asset = release.assets?.find(item => item.name === name && item.browser_download_url === url + name)
  if (!asset || !Number.isSafeInteger(asset.size) || asset.size <= 0 ||
      !release.assets.some(item => item.name === 'SHA256SUMS.txt' && item.browser_download_url === url + item.name)) {
    throw Error('此版本的安装包或校验文件尚未就绪')
  }
  return {version,name,size:asset.size,url:url+name,checksum:url+'SHA256SUMS.txt'}
}

async function get(send, url, timeout, options) {
  const res = await send(url,{signal:AbortSignal.timeout(timeout),cache:'no-store',...options})
  if (!res.ok) {
    await res.body?.cancel()
    if (url === latest && [403,429].includes(res.status) && res.headers.get('x-ratelimit-remaining') === '0') {
      throw Error(options?.headers ? 'GitHub 账号请求额度已用完，请稍后重试' : 'GitHub 匿名请求额度已用完，请稍后重试，或登录 Copilot 后重试')
    }
    throw Error('GitHub 请求失败（HTTP '+res.status+'）')
  }
  return res
}

export async function checkUpdate(send,current,platform,arch,token) {
  const options = token ? {headers:{Authorization:'Bearer '+token},redirect:'error'} : undefined
  return selectUpdate(await (await get(send,latest,15000,options)).json(),current,platform,arch)
}

export async function downloadUpdate(send,asset,tempDir,progress) {
  const sums = await (await get(send,asset.checksum,15000)).text()
  const line = sums.split(/\r?\n/).map(s => /^([a-f0-9]{64}) [ *](.+)$/i.exec(s)).find(m => m?.[2] === asset.name)
  if (!line) throw Error('找不到安装包的 SHA-256 校验值')
  const dir = await mkdtemp(join(tempDir,'copilot-update-'))
  const path = join(dir,asset.name)
  try {
    const res = await get(send,asset.url,15*60*1000)
    const hash = createHash('sha256')
    let bytes = 0, lastPercent = -1
    const verify = new Transform({transform(chunk,encoding,done) {
      bytes += chunk.length
      if (bytes > asset.size) return done(Error('下载大小异常'))
      hash.update(chunk)
      const percent = Math.floor(bytes*100/asset.size)
      if (percent !== lastPercent) { lastPercent = percent; progress(percent) }
      done(null,chunk)
    }})
    await pipeline(Readable.fromWeb(res.body),verify,createWriteStream(path,{flags:'wx',mode:0o600}))
    if (bytes !== asset.size || hash.digest('hex') !== line[1].toLowerCase()) throw Error('安装包校验失败，请重试')
    return path
  } catch (error) {
    await rm(dir,{recursive:true,force:true})
    throw error
  }
}
