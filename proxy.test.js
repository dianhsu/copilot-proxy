import test from 'node:test'
import assert from 'node:assert/strict'
import { forward } from './proxy.js'
import { credentials } from './github.js'

const key = 'local-test'
function request(path, payload, auth = key) {
  return new Request('http://localhost/v1/' + path, {
    method: payload ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json' },
    body: payload && JSON.stringify(payload)
  })
}
test('refuses invalid keys, missing login and unknown routes before forwarding', async () => {
  assert.equal((await forward(request('models', undefined, 'bad'), { key })).status, 401)
  assert.equal((await forward(request('models'), { key })).status, 503)
  assert.equal((await forward(request('other'), { key })).status, 404)
})
test('refreshes once after 401 and normalizes the model list', async () => {
  let calls = 0
  const getCredential = credentials('mock', async () => ({ token: String(++calls), expires: Date.now() + 300000 }))
  await Promise.all([getCredential(), getCredential()])
  assert.equal(calls, 1)
  const response = await forward(request('models'), {
    key, getCredential, send: async (url, init) => {
      assert.equal(url, 'https://api.githubcopilot.com/models')
      if (init.headers.Authorization === 'Bearer 1') return new Response(null, { status: 401 })
      assert.equal(init.headers.Authorization, 'Bearer 2')
      return Response.json({ data: [{ id: 'demo' }] })
    }
  })
  assert.equal((await response.json()).data[0].id, 'demo')
  assert.equal(calls, 2)
})
for (const path of ['chat/completions', 'responses']) {
  test(path + ' forwards a live SSE stream', async () => {
    let stream
    const response = await forward(request(path, { model: 'demo', stream: true }), {
      key, getCredential: async () => ({ token: 'upstream' }),
      send: async (url, init) => {
        if (init.method === 'GET') return Response.json({data:[]})
        assert.equal(url, 'https://api.githubcopilot.com/' + path)
        assert.equal(JSON.parse(init.body).model, 'demo')
        if (path === 'responses') assert.equal(JSON.parse(init.body).store, false)
        return new Response(new ReadableStream({ start(c) { stream = c } }), {
          headers: { 'Content-Type': 'text/event-stream' }
        })
      }
    })
    assert.equal(response.headers.get('content-type'), 'text/event-stream')
    const reader = response.body.getReader()
    stream.enqueue(Buffer.from('data: first\n\n'))
    assert.equal((await reader.read()).value.toString(), 'data: first\n\n')
    stream.close()
    assert.equal((await reader.read()).done, true)
  })
}
