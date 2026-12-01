import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import { RequestLog } from './request-log.js'
import { createProxy } from './proxy.js'

test('persist one sanitized record per request, including HTTP 200 stream failures', async t => {
  const db = new DatabaseSync(':memory:')
  const logs = new RequestLog(db)
  const server = createProxy(() => ({
    key:'mock-secret', getCredential:async()=>({token:'mock-upstream-secret'}), log:r=>logs.record(r),
    send:async (url,init)=>{
      if (init.method==='GET') return Response.json({data:[{id:'demo'}]})
      if (JSON.parse(init.body).stream) return new Response('data: {"error":{"message":"private content"}}\n\n',
        {headers:{'content-type':'text/event-stream'}})
      return Response.json({error:{code:'context_length_exceeded',message:'private content'}},{status:400})
    }
  }))
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.close();server.closeAllConnections();db.close()})
  const base='http://127.0.0.1:'+server.address().port
  const headers={authorization:'Bearer mock-secret','content-type':'application/json'}
  const responses = [
    await fetch(base+'/v1/models'),
    await fetch(base+'/v1/models?secret=private',{headers}),
    await fetch(base+'/v1/chat/completions',{method:'POST',headers,body:JSON.stringify({model:'demo',messages:['private content']})}),
    await fetch(base+'/v1/chat/completions',{method:'POST',headers,body:JSON.stringify({model:'demo',stream:true})})
  ]
  for (const r of responses) await r.text()
  const rows=logs.list(false).rows.reverse()
  assert.deepEqual(rows.map(r=>r.id),responses.map(r=>r.headers.get('x-request-id')))
  assert.deepEqual(rows.map(r=>r.reason),['invalid_api_key',null,'upstream_http_400 · context_length_exceeded','upstream_stream_failed'])
  assert.equal(rows.at(-1).status,200)
  assert.equal(logs.list(true).rows.length,3)
  assert.doesNotMatch(JSON.stringify(rows),/secret|private/)
})
