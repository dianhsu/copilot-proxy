import test from 'node:test'
import assert from 'node:assert/strict'
import { forward } from './proxy.js'

test('Codex catalog uses provider auth and maps callable native and adapted models', async () => {
  const base = { id: 'native', name: 'Native', supported_endpoints:['/responses'],
    capabilities:{supports:{tool_calls:true, vision:true, reasoning_effort:['medium','unexpected']},
      limits:{max_context_window_tokens:12000,max_prompt_tokens:11000,max_output_tokens:2000}} }
  const chat = { ...base, id:'adapted', vendor:'New Vendor', model_picker_price_category:'medium',
    billing:{token_prices:{batch_size:100000,default:{input_price:30,cache_read_price:1.5,max_prompt_tokens:200000},
      long_context:{input_price:60,cache_read_price:0}}}, supported_endpoints:['/chat/completions'] }
  const data = [base,chat,chat,{...base,id:'disabled',policy:{state:'disabled'}},
    {...base,id:'embedding',supported_endpoints:['/embeddings']},{...base,id:'unknown',capabilities:{}}]
  let calls = 0
  const config = {key:'local', getCredential:async()=>({token:'upstream'}), send: async (url, init) => {
    calls++
    if (calls <= 2) assert.equal(init.cache,'no-store')
    assert.equal(url,'https://api.githubcopilot.com/models')
    assert.equal(init.headers.Authorization,'Bearer upstream')
    return Response.json({data})
  }}
  const request = (path, key) => new Request('http://localhost'+path,{headers:{authorization:'Bearer '+key}})
  assert.equal((await forward(request('/codex/models','wrong'),config)).status,401)
  assert.equal(calls,0)
  const response = await forward(request('/codex/models?client_version=0.171.0','local'),config)
  const {models} = await response.json()
  assert.deepEqual(models.map(m=>m.slug),['native','adapted'])
  assert.equal(models[0].context_window,10000)
  assert.deepEqual(models[0].input_modalities,['text','image'])
  assert.deepEqual(models[1].supported_reasoning_levels.map(r=>r.effort),['medium'])
  assert.equal(models[0].description,'支持工具调用和图像输入 · 推理档位 medium')
  assert.equal(models[1].description,'New Vendor · 支持工具调用和图像输入 · 推理档位 medium · 价格档位 medium · 每百万 tokens（美元）默认 输入 $3、缓存读取 $0.15；输入超过 200000 tokens 输入 $6、缓存读取 $0')
  data.push({...chat,id:'future-model',vendor:'Future Vendor',model_picker_price_category:null,billing:{token_prices:{batch_size:0}},capabilities:{
    ...chat.capabilities,supports:{tool_calls:true}
  }})
  const refreshed = await (await forward(request('/codex/models','local'),config)).json()
  assert.equal(calls,2)
  assert.equal(refreshed.models.at(-1).slug,'future-model')
  assert.equal(refreshed.models.at(-1).description,'Future Vendor · 支持工具调用')
  const list = await (await forward(request('/v1/models','local'),config)).json()
  assert.equal(list.object,'list')
  assert.equal(list.data.length,data.length)
})
