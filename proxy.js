import { randomUUID } from 'node:crypto'
import { upstreamCode } from './request-log.js'
import http from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { toChat, fromChat, streamFromChat } from './responses-adapter.js'
import { UsageCapture } from './usage.js'
import { codexCatalog } from './codex-catalog.js'
import { headers } from './github.js'

const routes = new Map([['/codex/models', 'GET'], ['/v1/models', 'GET'], ['/v1/chat/completions', 'POST'], ['/v1/responses', 'POST']])
function failure(status, message) {
  return Response.json({ error: { message, type: 'proxy_error' } }, { status })
}

// Scope capability metadata to the account; signing in creates a new credential provider.
const catalogs = new WeakMap()
function rememberCatalog(account, data) {
  const chatOnly = new Set()
  for (const model of data) {
    const endpoints = model?.supported_endpoints
    if (Array.isArray(endpoints) && endpoints.includes('/chat/completions') && !endpoints.includes('/responses')) chatOnly.add(model.id)
  }
  catalogs.set(account, { chatOnly, expires: Date.now() + 300000 })
  return chatOnly
}

async function needsChat(account, send, token, model, signal) {
  const cached = catalogs.get(account)
  if (cached?.expires > Date.now()) return cached.chatOnly.has(model)
  try {
    const response = await send('https://api.githubcopilot.com/models', {
      method: 'GET', headers: headers(token), redirect:'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)])
    })
    if (response.ok) return rememberCatalog(account, (await response.json()).data).has(model)
    await response.body?.cancel()
  } catch (error) {
    if (signal.aborted) throw error
  }
  return false
}

export async function forward(request, { key, getCredential, send = fetch, onGeneration, onStreamFailure, trace }) {
  const path = new URL(request.url).pathname
  if (trace) trace.path = routes.has(path) ? path : '(unknown)'
  function reject(status, message, reason = message) {
    if (trace) trace.reason = reason
    return failure(status, message)
  }
  if (!routes.has(path)) return reject(404, 'unknown_route')
  if (request.method !== routes.get(path)) return reject(405, 'method_not_allowed')
  if (request.headers.get('authorization') !== 'Bearer ' + key) return reject(401, 'invalid_api_key')
  if (!getCredential) return reject(503, 'github_login_required')
  let payload
  if (request.method === 'POST') {
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return reject(415, 'json_required')
    const chunks = []
    let size = 0
    for await (const chunk of request.body ?? []) {
      size += chunk.length
      if (size > 32 * 1024 * 1024) return reject(413, 'request_too_large')
      chunks.push(chunk)
    }
    try { payload = JSON.parse(Buffer.concat(chunks).toString()) } catch { return reject(400, 'invalid_json') }
    if (typeof payload?.model !== 'string' || !payload.model.trim()) return reject(400, 'model_required')
    onGeneration?.(payload.model)
    if (path === '/v1/chat/completions' && payload.stream === true &&
        (payload.stream_options === undefined || (payload.stream_options && typeof payload.stream_options === 'object' && !Array.isArray(payload.stream_options)))) {
      payload.stream_options = { include_usage: true, ...payload.stream_options }
    }
    if (path === '/v1/responses') payload.store ??= false
  }
  if (trace) trace.stage = 'credential'
  let credential = await getCredential()
  let endpoint = path === '/codex/models' ? '/models' : path.slice(3)
  let adapted = false
  const toolNames = new Map()
  let body = JSON.stringify(payload)
  function adapt() {
    try { body = JSON.stringify(toChat(payload,toolNames)) }
    catch (error) { return reject(400, error.message, 'unsupported_chat_input') }
    endpoint = '/chat/completions'
    adapted = true
  }
  if (endpoint === '/responses' && await needsChat(getCredential,send,credential.token,payload.model,request.signal)) {
    const invalid = adapt()
    if (invalid) return invalid
  }
  const dispatch = () => {
    if (trace) {
      trace.stage = 'upstream'
      trace.upstream = endpoint
      trace.attempts++
    }
    return send('https://api.githubcopilot.com' + endpoint, {
    method: request.method, headers: headers(credential.token), body,
    ...(path === '/codex/models' ? { cache: 'no-store' } : {}),
    redirect: 'error', signal: request.signal
  })
  }
  async function authorized() {
    const response = await dispatch()
    if (response.status !== 401) return response
    await response.body?.cancel()
    if (trace) trace.stage = 'credential'
    credential = await getCredential(credential)
    return dispatch()
  }
  let upstream = await authorized()
  if (endpoint === '/responses' && [400,404,422].includes(upstream.status)) {
    // Older catalogs sometimes omit endpoints. Only retry an explicit protocol rejection.
    const detail = (await upstream.clone().json().catch(() => null))?.error
    if (detail?.code === 'unsupported_api_for_model' ||
        (/not support|unsupported/i.test(detail?.message) && /chat\/completions/i.test(detail?.message))) {
      await upstream.body?.cancel()
      const invalid = adapt()
      if (invalid) return invalid
      upstream = await authorized()
    }
  }
  if (adapted && upstream.ok) {
    if (payload.stream) {
      if (!upstream.body || !upstream.headers.get('content-type')?.includes('text/event-stream')) {
        await upstream.body?.cancel()
        return reject(502,'invalid_upstream_stream')
      }
      return new Response(streamFromChat(payload, upstream.body, onStreamFailure,toolNames), {
        headers:{'Content-Type':'text/event-stream','Cache-Control':'no-store'}
      })
    }
    try { return Response.json(fromChat(payload,await upstream.json(),toolNames), {headers:{'Cache-Control':'no-store'}}) }
    catch { return reject(502,'invalid_chat_completion') }
  }
  if (trace && !upstream.ok) trace.reason = 'upstream_http_' + upstream.status
  const resultHeaders = new Headers({ 'Cache-Control': 'no-store' })
  for (const name of ['content-type', 'retry-after']) {
    if (upstream.headers.has(name)) resultHeaders.set(name, upstream.headers.get(name))
  }
  if (upstream.ok && endpoint === '/models') {
    const { data } = await upstream.json()
    if (!Array.isArray(data)) return reject(502, 'invalid_model_catalog')
    rememberCatalog(getCredential, data)
    if (path === '/codex/models') return Response.json(codexCatalog(data), { headers: { 'Cache-Control': 'private, no-store' } })
    return Response.json({ object: 'list', data: data.map(({ id }) => ({ id, object: 'model', created: 0, owned_by: 'copilot' })) })
  }
  return new Response(upstream.body, { status: upstream.status, headers: resultHeaders })
}

export function createProxy(options) {
  return http.createServer(async (req, res) => {
    const started = performance.now()
    const trace = { id:randomUUID(), started:Date.now(), method:req.method, path:'(unknown)', model:null,
      status:null, upstream:null, attempts:0, reason:null, stage:'request' }
    res.setHeader('X-Request-Id', trace.id)
    const controller = new AbortController()
    res.once('close', () => { if (!res.writableFinished) controller.abort() })
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(240000)])
    const config = options()
    let errorBody
    let model, capture, success = false, streamFailed = false
    try {
      const request = new Request('http://127.0.0.1' + req.url, {
        method: req.method, headers: req.headers, signal,
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : Readable.toWeb(req), duplex: 'half'
      })
      const response = await forward(request, { ...config, trace,
        onGeneration: value => {
          model = value
          trace.model = /^[a-z0-9][a-z0-9_.:-]{0,127}$/i.test(value) ? value : '(invalid)'
        },
        onStreamFailure: () => { streamFailed = true }
      })
      trace.status = response.status
      res.writeHead(response.status, Object.fromEntries(response.headers))
      if (response.body && ((model && (config.record || config.log) && response.ok) || (config.log && trace.reason?.startsWith('upstream_http_')))) {
        if (response.ok) capture = new UsageCapture(response.headers.get('content-type'))
        else errorBody = []
        let size = 0
        await pipeline(Readable.fromWeb(response.body), async function* observe(source) {
          for await (const chunk of source) {
            capture?.write(chunk)
            if (errorBody) {
              size += chunk.length
              if (size <= 32768) errorBody.push(chunk)
              else errorBody = null
            }
            yield chunk
          }
        }, res, { signal })
      } else if (response.body) await pipeline(Readable.fromWeb(response.body), res, { signal })
      else res.end()
      success = response.ok && !streamFailed
    } catch (error) {
      const timeout = signal.reason?.name === 'TimeoutError'
      const network = error?.cause?.code ?? error?.code
      if (timeout) trace.reason = 'request_timeout'
      else if (controller.signal.aborted && (error.name === 'AbortError' || network === 'ERR_STREAM_PREMATURE_CLOSE')) trace.reason = 'client_disconnected'
      else if (trace.stage === 'credential') trace.reason = 'copilot_credential_failed'
      else if (['ENOTFOUND','ECONNRESET','ECONNREFUSED','ETIMEDOUT','UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET'].includes(network)) trace.reason = network
      else trace.reason = trace.stage === 'upstream' ? 'upstream_response_failed' : 'request_failed'
      if (!res.headersSent) trace.status = controller.signal.aborted ? 499 : timeout ? 504 : 502
      if (res.destroyed) return
      if (res.headersSent) return res.destroy()
      res.writeHead(signal.aborted ? 504 : 502, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'upstream_unavailable' } }))
    } finally {
      const counts = capture?.finish() ?? null
      if (errorBody) {
        try {
          const code = upstreamCode(JSON.parse(Buffer.concat(errorBody).toString()).error)
          if (code) trace.reason += ' · ' + code
        } catch { /* Keep the HTTP status for non-JSON error bodies. */ }
      }
      if (!trace.reason && (streamFailed || capture?.stream?.failed)) {
        trace.reason = ['upstream_stream_failed', capture?.stream?.errorCode].filter(Boolean).join(' · ')
      }
      if (!trace.reason && capture?.stream && !capture.stream.terminal) trace.reason = 'upstream_stream_incomplete'
      if (trace.reason) success = false
      trace.duration = Math.round(performance.now() - started)
      try { config.log?.(trace) } catch { console.error('无法写入本地请求日志') }
      if (model && config.record) {
        try { config.record(model, success, counts) }
        catch { console.error('无法写入本地用量统计') }
      }
    }
  })
}
