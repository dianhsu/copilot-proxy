import test from 'node:test'
import assert from 'node:assert/strict'
import { forward } from './proxy.js'
import { toChat } from './responses-adapter.js'

function client(endpoints, reply) {
  const calls = []
  const account = async () => ({token:'mock'})
  async function request(payload) {
    return forward(new Request('http://localhost/v1/responses', {method:'POST',
      headers:{authorization:'Bearer local','content-type':'application/json'},
      body:JSON.stringify({model:'demo',input:'hi',...payload})}), {
      key:'local', getCredential:account,
      send: async (url, init) => {
        const path = new URL(url).pathname
        calls.push(path)
        if (path === '/models') return Response.json({data:[{id:'demo',supported_endpoints:endpoints}]})
        return reply(path,JSON.parse(init.body))
      }
    })
  }
  return {calls,request}
}
test('routes chat-only model, reuses catalog and preserves tool history and usage', async () => {
  const {request,calls} = client(['/chat/completions'], (path, body) => {
    assert.equal(path,'/chat/completions')
    assert.equal(body.messages.at(-1).tool_call_id,'tool-1')
    assert.equal(body.messages[0].role,'system')
    return Response.json({choices:[{finish_reason:'stop',message:{content:'ok'}}],usage:{prompt_tokens:3,completion_tokens:1,total_tokens:4}})
  })
  const payload = {instructions:'be brief',input:[{type:'function_call',call_id:'tool-1',name:'get',arguments:'{}'},
    {type:'function_call_output',call_id:'tool-1',output:'42'}]}
  const result = await (await request(payload)).json()
  assert.equal(result.output[0].content[0].text,'ok')
  assert.equal(result.usage.total_tokens,4)
  await request(payload)
  assert.deepEqual(calls,['/models','/chat/completions','/chat/completions'])
  assert.equal((await request({previous_response_id:'old'})).status,400)
  assert.equal(calls.length,3)
})
test('native models pass through and protocol rejection alone triggers fallback',async () => {
  const native = client(['/responses','/chat/completions'], () => Response.json({id:'native'}))
  assert.equal((await (await native.request({})).json()).id,'native')
  const fallback = client(undefined,path => path === '/responses'
    ? Response.json({error:{code:'unsupported_api_for_model'}},{status:400})
    : Response.json({choices:[{finish_reason:'length',message:{content:'partial'}}]}))
  assert.equal((await (await fallback.request({})).json()).status,'incomplete')
  const bad = client(undefined,()=>Response.json({error:{message:'bad input'}},{status:400}))
  assert.equal((await bad.request({})).status,400)
  assert.deepEqual(bad.calls,['/models','/responses'])
})
test('converts fragmented SSE to incremental text and parallel function argument events', async () => {
  let controller
  const {request} = client(['/chat/completions'],(_, body) => {
    assert.equal(body.stream_options.include_usage,true)
    return new Response(new ReadableStream({start(c){controller=c}}),{headers:{'content-type':'text/event-stream'}})
  })
  const reader = (await request({stream:true})).body.pipeThrough(new TextDecoderStream()).getReader()
  function frame(chunk) {
    const bytes = Buffer.from('data: '+JSON.stringify(chunk)+'\r\n\r\n')
    controller.enqueue(bytes.subarray(0,7)); controller.enqueue(bytes.subarray(7))
  }
  frame({choices:[{delta:{content:'你好'}}]})
  let text=''
  while (!text.includes('response.output_text.delta')) text += (await reader.read()).value
  for (const index of [0,1]) {
    frame({choices:[{delta:{tool_calls:[{index,id:'call'+index,function:{name:'get',arguments:'{'}}]}}]})
  }
  frame({choices:[{delta:{tool_calls:[0,1].map(index=>({index,function:{arguments:'}'}}))},finish_reason:'tool_calls'}]})
  frame({choices:[],usage:{prompt_tokens:2,completion_tokens:5}})
  controller.enqueue(Buffer.from('data: [DONE]\n\n')); controller.close()
  for (;;) { const part = await reader.read(); if (part.done) break; text += part.value }
  const events = text.split('\n').filter(s=>s.startsWith('data: ')).map(s=>JSON.parse(s.slice(6)))
  assert.deepEqual(events.map(e=>e.sequence_number),events.map((_,i)=>i))
  assert.equal(events.at(-1).type,'response.completed')
  const response = events.at(-1).response
  assert.deepEqual(response.output.slice(1).map(i=>[i.call_id,i.arguments]),[['call0','{}'],['call1','{}']])
  assert.equal(response.usage.total_tokens,7)
})
test('maps named function selection alongside optional web search',()=>{
  const chat=toChat({input:'hi',model:'m',tools:[{type:'web_search'},{type:'function',name:'get'}],tool_choice:{type:'function',name:'get'}})
  assert.equal(chat.tools[0].function.name,chat.tool_choice.function.name)
  assert.equal(chat.tools.length,1)
  assert.throws(()=>toChat({input:'hi',tools:[{type:'file_search'}]}),/file_search/)
})

test('optional Codex search on chat-only models permits ordinary turns and rejects forced search', async () => {
  const payload = {tools:[{type:'web_search'}],include:['web_search_call.action.sources'],parallel_tool_calls:true}
  const chat = client(['/chat/completions'],(_, body) => {
    for (const key of ['tools','tool_choice','parallel_tool_calls','include']) assert.ok(!(key in body))
    return Response.json({choices:[{message:{content:'ok'},finish_reason:'stop'}]})
  })
  for (const choice of [undefined,'auto','none']) {
    assert.equal((await chat.request({...payload,tool_choice:choice})).status,200)
  }
  for (const choice of ['required',{type:'web_search'}]) {
    const result = await chat.request({...payload,tool_choice:choice})
    assert.equal(result.status,400)
    assert.match(await result.text(),/required web_search/)
  }
  assert.equal(chat.calls.filter(path=>path==='/chat/completions').length,3)
  const native = client(['/responses'],(_, body) => {
    assert.deepEqual(body.tools,payload.tools)
    assert.deepEqual(body.include,payload.include)
    return Response.json({id:'native'})
  })
  assert.equal((await native.request(payload)).status,200)
})

test('Codex namespace calls preserve identity across Chat JSON, SSE, and history', async () => {
  const fn = {type:'function',name:'read',parameters:{type:'object'}}
  const tools = [fn,...['files','docs'].map(name=>({type:'namespace',name,tools:[fn]}))]
  const prior = {type:'function_call',name:'read',namespace:'docs',call_id:'previous',arguments:'{}'}
  const {request} = client(['/chat/completions'],(_,body)=>{
    const names = body.tools.map(t=>t.function.name)
    assert.equal(new Set(names).size,3)
    assert.equal(names[0],'read')
    assert.equal(body.tool_choice.function.name,names[2])
    assert.equal(body.messages[0].tool_calls[0].function.name,names[2])
    const call = {index:0,id:'call',type:'function',function:{name:names[1],arguments:'{}'}}
    const message = {tool_calls:[call]}
    if (body.stream) return new Response('data: '+JSON.stringify({choices:[{delta:message,finish_reason:'tool_calls'}]})+'\n\n',
      {headers:{'content-type':'text/event-stream'}})
    return Response.json({choices:[{message,finish_reason:'tool_calls'}]})
  })
  for (const stream of [false,true]) {
    const res = await request({tools,stream,input:[prior,{type:'function_call_output',call_id:'previous',output:'ok'}],
      tool_choice:{type:'function',namespace:'docs',name:'read'}})
    assert.equal(res.status,200)
    const result = stream ? JSON.parse((await res.text()).trim().split('\n').at(-1).slice(6)).response : await res.json()
    assert.equal(result.output[0].namespace,'files')
    assert.equal(result.output[0].name,'read')
    assert.equal(result.output[0].arguments,'{}')
  }
})

test('truncated chat stream reports failure, never completion', async () => {
  const {request} = client(['/chat/completions'],()=>new Response(
    'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',
    {headers:{'content-type':'text/event-stream'}}))
  const data = await (await request({stream:true})).text()
  assert.match(data,/event: response.failed/)
  assert.doesNotMatch(data,/event: response.completed/)
})

test('Codex client_metadata is accepted for chat-only models and preserved on native requests', async () => {
  const payload = {client_metadata:{source:'codex'},metadata:{task:'example'}}
  const chat = client(['/chat/completions'], (_, body) => {
    assert.equal(Object.hasOwn(body, 'client_metadata'), false)
    return Response.json({choices:[{finish_reason:'stop',message:{content:'ok'}}]})
  })
  const converted = await chat.request(payload)
  assert.equal(converted.status, 200)
  const result = await converted.json()
  assert.deepEqual(result.metadata, payload.metadata)
  assert.equal(Object.hasOwn(result, 'client_metadata'), false)

  const native = client(['/responses'], (_, body) => {
    assert.deepEqual(body.client_metadata, payload.client_metadata)
    return Response.json({id:'native'})
  })
  assert.equal((await native.request(payload)).status, 200)
})
