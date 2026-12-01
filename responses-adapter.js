import { createHash, randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { EventSourceParserStream } from 'eventsource-parser/stream'

function unsupported(field) {
  throw new TypeError('Chat-only model cannot represent ' + field)
}

function content(parts, role) {
  if (typeof parts === 'string') return parts
  if (!Array.isArray(parts)) unsupported('message content')
  return parts.map(part => {
    if (['input_text', 'output_text'].includes(part?.type) && typeof part.text === 'string') {
      return { type: 'text', text: part.text }
    }
    if (part?.type === 'input_image' && role === 'user' && typeof part.image_url === 'string') {
      return { type: 'image_url', image_url: { url: part.image_url, detail: part.detail ?? 'auto' } }
    }
    unsupported('content part ' + part?.type)
  })
}

function chatName(name, namespace) {
  if (!namespace) return name
  const hash = createHash('sha256').update(JSON.stringify([namespace,name])).digest('hex').slice(0,16)
  return (namespace+'_'+name).replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,47)+'_'+hash
}

const webSearchTypes = new Set(['web_search', 'web_search_preview'])

function chatTools(tools, names) {
  const result = []
  function add(tool, namespace, description) {
    if (tool?.type !== 'function') unsupported('tool ' + tool?.type)
    if (typeof tool.name !== 'string' || !tool.name) unsupported('function name')
    const name = chatName(tool.name,namespace)
    if (names.has(name)) unsupported('duplicate tool name')
    names.set(name,namespace ? {name:tool.name,namespace} : {name})
    const definition = {name,description:[description,tool.description].filter(Boolean).join('\n') || undefined,
      parameters:tool.parameters,strict:tool.strict}
    result.push({type:'function',function:definition})
  }
  for (const tool of tools) {
    if (webSearchTypes.has(tool?.type)) continue
    if (tool?.type !== 'namespace') add(tool)
    else {
      if (typeof tool.name !== 'string' || !tool.name || !Array.isArray(tool.tools)) unsupported('invalid tool namespace')
      for (const child of tool.tools) add(child,tool.name,tool.description)
    }
  }
  return result
}

function messages(input, instructions) {
  const result = []
  if (instructions != null) result.push({ role: 'system', content: instructions })
  if (typeof input === 'string') return [...result, { role: 'user', content: input }]
  if (!Array.isArray(input)) unsupported('input')
  for (const item of input) {
    if (item?.type === 'function_call' && item.call_id && item.name) {
      const call = { id: item.call_id, type: 'function', function: { name: chatName(item.name,item.namespace), arguments: item.arguments } }
      const previous = result.at(-1)
      if (previous?.tool_calls) previous.tool_calls.push(call)
      else result.push({ role: 'assistant', content: null, tool_calls: [call] })
    } else if (item?.type === 'function_call_output' && item.call_id) {
      result.push({ role: 'tool', tool_call_id: item.call_id, content: content(item.output, 'tool') })
    } else if ((!item?.type || item.type === 'message') && ['developer','user','system','assistant'].includes(item?.role)) {
      result.push({ role: item.role, content: content(item.content, item.role) })
    } else unsupported('input item ' + item?.type)
  }
  return result
}

const fields = new Set(('model input instructions stream store tools tool_choice parallel_tool_calls max_output_tokens ' +
  'temperature top_p reasoning text metadata client_metadata user prompt_cache_key service_tier previous_response_id include background truncation').split(' '))

export function toChat(request, names = new Map()) {
  for (const key of Object.keys(request)) if (!fields.has(key) && request[key] != null) unsupported(key)
  for (const key of ['store','background','previous_response_id']) if (request[key]) unsupported(key)
  // These projections have no matching output on the Chat route.
  if (request.include != null && (!Array.isArray(request.include) ||
      request.include.some(field => !['reasoning.encrypted_content', 'web_search_call.action.sources'].includes(field)))) unsupported('include')
  if (request.truncation && request.truncation !== 'disabled') unsupported('truncation')
  const chat = { model: request.model, messages: messages(request.input, request.instructions) }
  for (const key of ['stream','temperature','top_p','parallel_tool_calls','user','service_tier','prompt_cache_key']) {
    if (request[key] != null) chat[key] = request[key]
  }
  if (chat.stream) chat.stream_options = { include_usage: true }
  if (request.max_output_tokens != null) chat.max_completion_tokens = request.max_output_tokens
  if (request.reasoning?.summary || request.reasoning?.generate_summary) unsupported('reasoning summary')
  if (request.reasoning?.effort) chat.reasoning_effort = request.reasoning.effort
  if (request.text?.verbosity) chat.verbosity = request.text.verbosity
  if (request.text?.format) {
    const {type, ...schema} = request.text.format
    if (!['text','json_object','json_schema'].includes(type)) unsupported('text.format')
    chat.response_format = type === 'json_schema' ? { type, json_schema: schema } : { type }
  }
  if (webSearchTypes.has(request.tool_choice?.type)) unsupported('required web_search')
  if (request.tools) {
    chat.tools = chatTools(request.tools,names)
    if (!chat.tools.length && request.tools.some(tool => webSearchTypes.has(tool?.type))) {
      if (request.tool_choice === 'required') unsupported('required web_search')
      if (request.tool_choice == null || ['auto', 'none'].includes(request.tool_choice)) {
        delete chat.tools
        delete chat.parallel_tool_calls
        return chat
      }
    }
  }
  if (typeof request.tool_choice === 'string') chat.tool_choice = request.tool_choice
  else if (request.tool_choice != null) {
    if (request.tool_choice.type !== 'function') unsupported('tool_choice')
    chat.tool_choice = { type: 'function', function: {name: chatName(request.tool_choice.name,request.tool_choice.namespace)} }
  }
  return chat
}

const id = prefix => prefix + '_' + randomUUID()
function envelope(request) {
  return { id: id('resp'), object:'response', created_at: Math.floor(Date.now()/1000), status:'in_progress',
    model:request.model, output:[], usage:null, error:null, incomplete_details:null, store:false,
    instructions:request.instructions ?? null, metadata:request.metadata ?? {}, tools:request.tools ?? [],
    tool_choice:request.tool_choice ?? 'auto', parallel_tool_calls:request.parallel_tool_calls ?? true,
    max_output_tokens:request.max_output_tokens ?? null, text:request.text ?? {format:{type:'text'}},
    temperature:request.temperature ?? null, top_p:request.top_p ?? null, previous_response_id:null }
}

function applyUsage(response, usage) {
  if (!usage) return
  response.usage = { input_tokens:usage.prompt_tokens, output_tokens:usage.completion_tokens,
    total_tokens:usage.total_tokens ?? (usage.prompt_tokens != null && usage.completion_tokens != null
      ? usage.prompt_tokens + usage.completion_tokens : undefined),
    input_tokens_details:{cached_tokens:usage.prompt_tokens_details?.cached_tokens ?? 0},
    output_tokens_details:{reasoning_tokens:usage.completion_tokens_details?.reasoning_tokens ?? 0} }
}

function finish(response, reason) {
  if (['length','content_filter'].includes(reason)) {
    response.status = 'incomplete'
    response.incomplete_details = {reason:reason === 'length' ? 'max_output_tokens' : 'content_filter'}
  } else if (reason === 'stop' || reason === 'tool_calls') response.status = 'completed'
  else throw Error('Invalid chat finish reason')
}

function message() {
  return { id:id('msg'), type:'message', role:'assistant', status:'in_progress', content:[] }
}
function textPart(type, value) {
  return type === 'refusal' ? {type, refusal:value} : {type:'output_text', text:value, annotations:[]}
}
function functionItem(call, names) {
  if (!call.id || !call.function?.name) throw Error('Invalid upstream tool call')
  return { id:id('fc'), type:'function_call', call_id:call.id, ...(names.get(call.function.name) ?? {name:call.function.name}),
    arguments:call.function.arguments ?? '', status:'in_progress' }
}

export function fromChat(request, chat, names) {
  const response = envelope(request)
  const choice = chat.choices?.[0]
  if (!choice?.message) throw Error('Missing chat completion')
  finish(response,choice.finish_reason)
  const data = choice.message
  if (typeof data.content === 'string' || data.refusal) {
    const item = message()
    if (typeof data.content === 'string') item.content.push(textPart('output_text',data.content))
    if (data.refusal) item.content.push(textPart('refusal',data.refusal))
    response.output.push(item)
  }
  for (const call of data.tool_calls ?? []) response.output.push(functionItem(call,names))
  for (const item of response.output) item.status = response.status
  applyUsage(response, chat.usage)
  return response
}

async function* chatEvents(body, request, onFailure, names) {
  const response = envelope(request)
  let sequence = 0
  function event(type, fields) {
    const data = JSON.stringify({ type, sequence_number:sequence++, ...fields })
    return Buffer.from('event: ' + type + '\ndata: ' + data + '\n\n')
  }
  let msg, reason
  const calls = new Map()
  function add(item) {
    response.output.push(item)
    return event('response.output_item.added', {output_index:response.output.length-1, item})
  }
  try {
    yield event('response.created',{response})
    yield event('response.in_progress',{response})
    const source = body.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream({maxBufferSize:32*1024*1024}))
    for await (const frame of source) {
      if (frame.data === '[DONE]') break
      const chunk = JSON.parse(frame.data)
      if (chunk.error) throw Error('Upstream stream failed')
      applyUsage(response, chunk.usage)
      const choice = chunk.choices?.[0]
      if (!choice) continue
      reason = choice.finish_reason ?? reason
      const delta = choice.delta ?? {}
      for (const [field,type] of [['content','output_text'],['refusal','refusal']]) {
        if (typeof delta[field] !== 'string' || !delta[field]) continue
        if (!msg) { msg = message(); yield add(msg) }
        const pos = { item_id:msg.id, output_index:response.output.indexOf(msg) }
        let index = msg.content.findIndex(part => part.type === type)
        if (index < 0) {
          index = msg.content.push(textPart(type,''))-1
          yield event('response.content_part.added',{...pos,content_index:index,part:msg.content[index]})
        }
        msg.content[index][type === 'refusal' ? 'refusal' : 'text'] += delta[field]
        yield event('response.'+type+'.delta',{...pos,content_index:index,delta:delta[field],logprobs:[]})
      }
      for (const fragment of delta.tool_calls ?? []) {
        let call = calls.get(fragment.index)
        if (!call) { call = {id:'',function:{name:'',arguments:''}}; calls.set(fragment.index,call) }
        call.id += fragment.id ?? ''
        call.function.name += fragment.function?.name ?? ''
        const args = fragment.function?.arguments ?? ''
        call.function.arguments += args
        if (!call.item && call.id && call.function.name && args) {
          call.item = functionItem({...call,function:{...call.function,arguments:''}},names)
          yield add(call.item)
        }
        if (call.item && args) {
          const delta = call.function.arguments.slice(call.item.arguments.length)
          call.item.arguments = call.function.arguments
          yield event('response.function_call_arguments.delta',{item_id:call.item.id,output_index:response.output.indexOf(call.item),delta})
        }
      }
    }
    for (const call of calls.values()) {
      if (!call.item) { call.item = functionItem(call,names); yield add(call.item) }
    }
    finish(response,reason)
    for (const [output_index,item] of response.output.entries()) {
      const pos = {item_id:item.id,output_index}
      if (item.type === 'message') {
        for (const [content_index,part] of item.content.entries()) {
          const key = part.type === 'refusal' ? 'refusal' : 'text'
          yield event('response.'+part.type+'.done',{...pos,content_index,[key]:part[key],logprobs:[]})
          yield event('response.content_part.done',{...pos,content_index,part})
        }
      } else yield event('response.function_call_arguments.done',{...pos,name:item.name,arguments:item.arguments})
      item.status = response.status
      yield event('response.output_item.done',{output_index,item})
    }
    yield event('response.'+response.status,{response})
  } catch {
    onFailure?.()
    response.status = 'failed'
    response.error = {code:'server_error',message:'Chat completion stream interrupted or invalid'}
    yield event('response.failed',{response})
  } finally {
    if (!body.locked) await body.cancel().catch(() => {})
  }
}

export function streamFromChat(request, body, onFailure, names) {
  return Readable.toWeb(Readable.from(chatEvents(body,request,onFailure,names), {objectMode:false}))
}
