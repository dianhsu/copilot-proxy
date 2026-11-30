import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { ProxyListener } from './listener.js'

test('port change keeps original listener on bind or save failure', async t => {
  const create = () => http.createServer((req, res) => res.end('ok'))
  async function reserve() {
    const server = create()
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    return server
  }
  const occupied = await reserve()
  t.after(() => occupied.close())
  async function freePort() {
    const server = await reserve()
    const port = server.address().port
    await new Promise(resolve => server.close(resolve))
    return port
  }
  const listener = new ProxyListener(create)
  t.after(() => listener.stop())
  const original = await freePort()
  await listener.change(original)
  const target = await freePort()
  await assert.rejects(listener.change(0))
  await assert.rejects(listener.change(occupied.address().port), { code: 'EADDRINUSE' })
  await assert.rejects(listener.change(target, () => { throw Error('disk full') }))
  const read = async port => (await fetch('http://127.0.0.1:' + port)).text()
  assert.equal(await read(original), 'ok')
  await listener.change(target)
  assert.equal(await read(target), 'ok')
  await assert.rejects(read(original))
  listener.stop()
  assert.equal(listener.port, undefined)
  await assert.rejects(read(target))
  listener.stop()
  await listener.change(target)
  assert.equal(await read(target), 'ok')
})
