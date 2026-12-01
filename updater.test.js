import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkUpdate, selectUpdate, downloadUpdate } from './updater.js'

const version = '0.10.0'
const root = 'https://github.com/dianhsu/copilot-proxy/releases/download/v'+version+'/'
const assets = ['win-x64.exe','mac-arm64.dmg','mac-x64.dmg'].map(s => 'Copilot-Proxy-'+version+'-'+s)
assets.push('SHA256SUMS.txt')
const release = {tag_name:'v'+version,assets:assets.map(name=>({name,size:4,browser_download_url:root+name}))}

test('release checks are anonymous unless an account token is supplied',async ()=>{
  for (const token of [undefined,'test-token']) {
    const send = async (url,options) => {
      assert.equal(url,'https://api.github.com/repos/dianhsu/copilot-proxy/releases/latest')
      assert.equal(new Headers(options.headers).get('authorization'),token ? 'Bearer '+token : null)
      if (token) assert.equal(options.redirect,'error')
      return Response.json(release)
    }
    assert.equal((await checkUpdate(send,'0.8.0','win32','x64',token)).name,assets[0])
  }
})
test('quota errors distinguish anonymous and account limits from other denials',async ()=>{
  const denied = remaining => async () => new Response(null,{status:403,headers:{'x-ratelimit-remaining':remaining}})
  await assert.rejects(checkUpdate(denied('0'),version,'win32','x64'),/登录 Copilot 后重试/)
  await assert.rejects(checkUpdate(denied('0'),version,'win32','x64','test-token'),/账号请求额度已用完/)
  await assert.rejects(checkUpdate(denied('1'),version,'win32','x64'),/HTTP 403/)
})
test('selects a newer stable asset for each supported platform and refuses unrelated URLs',()=>{
  for (const [platform,arch,index] of [['darwin','arm64',1],['darwin','x64',2],['win32','x64',0]]) {
    assert.equal(selectUpdate(release,'0.9.9',platform,arch).name,assets[index])
  }
  assert.equal(selectUpdate(release,version,'darwin','arm64'),null)
  assert.equal(selectUpdate(release,'1.0.0','darwin','arm64'),null)
  assert.throws(()=>selectUpdate({...release,prerelease:true},'0.1.0','win32','x64'))
  const changed = structuredClone(release)
  changed.assets[0].browser_download_url = 'https://example.com/installer'
  assert.throws(()=>selectUpdate(changed,'0.1.0','win32','x64'))
})
test('streams and verifies installer, discards incomplete or corrupt downloads',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'copilot-test-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const asset=selectUpdate(release,'0.7.1','darwin','arm64')
  const hash=createHash('sha256').update('test').digest('hex')
  let payload='test'
  const send=async url=>new Response(url===asset.checksum ? hash+'  '+asset.name+'\n' : payload)
  const percentages=[]
  const path=await downloadUpdate(send,asset,dir,p=>percentages.push(p))
  assert.equal(await readFile(path,'utf8'),'test')
  assert.equal(percentages.at(-1),100)
  for (payload of ['bad!','a','oversize']) await assert.rejects(downloadUpdate(send,asset,dir,()=>{}))
  assert.equal((await readdir(dir)).length,1)
})
