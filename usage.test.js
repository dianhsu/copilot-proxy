import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createProxy } from './proxy.js'
import { UsageStore } from './usage.js'

test('hour, day, month and lifetime totals preserve unknown counts and model filters', () => {
  const store = new UsageStore(':memory:')
  const usage = { input_tokens: 3, output_tokens: 2, total_tokens: 5 }
  for (const date of [new Date(2026,0,31,13),new Date(2026,0,31,14),new Date(2026,1,1,0)]) {
    store.record('a', true, usage, date)
  }
  store.record('b', false, null, new Date(2026,1,1,0))
  assert.deepEqual(['hour','day','month','total'].map(period => store.report(period).rows.length), [3,2,2,1])
  const [total] = store.report('total').rows
  assert.deepEqual({...total}, { period:'', requests:4, failed:1, missing:1, input:9, output:6, tokens:15 })
  assert.equal(store.report('day','b').rows[0].tokens, null)
  store.db.close()
})

test('HTTP proxy records one usage result per generation including failed requests', async t => {
  const results = []
  const server = createProxy(() => ({
    key:'local', getCredential: async () => ({ token:'upstream' }),
    record: (...args) => results.push(args),
    send: async (_, init) => {
      if (init.method === "GET") return Response.json({data:[]})
      const payload = JSON.parse(init.body)
      if (payload.model === 'fail') return new Response(null, {status:429})
      if (!payload.stream) return Response.json({usage:{input_tokens:2, output_tokens:3}})
      assert.equal(payload.stream_options.include_usage,true)
      return new Response('data: {"usage":{"prompt_tokens":5,"completion_tokens":7}}\r\n\r\ndata: [DONE]\n\n',
        {headers:{'content-type':'text/event-stream'}})
    }
  }))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  for (const [model,path] of [['a','responses'],['b','chat/completions'],['fail','responses']]) {
    const response = await fetch('http://127.0.0.1:'+server.address().port+'/v1/'+path,{
      method:'POST',headers:{authorization:'Bearer local','content-type':'application/json'},
      body:JSON.stringify({model,stream:model==='b'})
    })
    await response.text()
  }
  assert.deepEqual(results.map(([model,ok,usage]) => [model,ok,usage?.total_tokens]), [
    ['a',true,5], ['b',true,12], ['fail',false,undefined]
  ])
})
