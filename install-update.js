import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { dirname, join } from 'node:path'
import { copyFile, mkdtemp, readdir, rmdir, rm } from 'node:fs/promises'
import { once } from 'node:events'

const run = promisify(execFile)
export async function stageMacUpdate(dmg,version,tempDir) {
  const target = dirname(dirname(dirname(process.execPath)))
  if (!target.endsWith('.app') || target.startsWith('/Volumes/') || target.includes('/AppTranslocation/')) return false
  let stage
  try { stage = await mkdtemp(join(dirname(target),'.copilot-update-')) }
  catch (error) { if (['EROFS','EACCES','EPERM'].includes(error.code)) return false; throw error }
  try {
    const mount = await mkdtemp(join(tempDir,'copilot-mount-'))
    try {
      await run('/usr/bin/hdiutil',['attach','-readonly','-nobrowse','-mountpoint',mount,dmg])
      try {
        const entries = await readdir(mount)
        const bundle = entries.find(name => name === 'Copilot Proxy.app')
        if (!bundle) throw Error('安装包中缺少 Copilot Proxy.app')
        const info = join(mount,bundle,'Contents','Info.plist')
        const field = async key => (await run('/usr/libexec/PlistBuddy',['-c','Print :'+key,info])).stdout.trim()
        if (await field('CFBundleIdentifier') !== 'com.dianhsu.copilotproxy' || await field('CFBundleShortVersionString') !== version) {
          throw Error('应用标识或版本校验失败')
        }
        await run('/usr/bin/ditto',[join(mount,bundle),join(stage,'new.app')])
      } finally { await run('/usr/bin/hdiutil',['detach',mount]) }
    } finally {
      // Only remove an empty mount point, never recursively remove a mounted volume.
      await rmdir(mount).catch(()=>{})
    }
    const helper = join(stage,'replace.sh')
    await copyFile(join(import.meta.dirname,'mac-update.sh'),helper)
    const child = spawn('/bin/sh',[helper,String(process.pid),target,stage,dmg],{detached:true,stdio:'ignore',cwd:tempDir})
    await once(child,'spawn')
    child.unref()
    return true
  } catch (error) {
    await rm(stage,{recursive:true,force:true})
    throw error
  }
}
