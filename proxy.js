import http from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { UsageCapture } from './usage.js'
import { headers } from './github.js'

const routes = new Map([['/v1/models', 'GET'], ['/v1/chat/completions', 'POST'], ['/v1/responses', 'POST']])
function failure(status, message) {
  return Response.json({ error: { message, type: 'proxy_error' } }, { status })
}

export async function forward(request, { key, getCredential, send = fetch, onGeneration }) {
  const path = new URL(request.url).pathname
  if (!routes.has(path)) return failure(404, 'unknown_route')
  if (request.method !== routes.get(path)) return failure(405, 'method_not_allowed')
  if (request.headers.get('authorization') !== 'Bearer ' + key) return failure(401, 'invalid_api_key')
  if (!getCredential) return failure(503, 'github_login_required')
  let payload
  if (request.method === 'POST') {
    if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return failure(415, 'json_required')
    const chunks = []
    let size = 0
    for await (const chunk of request.body ?? []) {
      size += chunk.length
      if (size > 32 * 1024 * 1024) return failure(413, 'request_too_large')
      chunks.push(chunk)
    }
    try { payload = JSON.parse(Buffer.concat(chunks).toString()) } catch { return failure(400, 'invalid_json') }
    if (typeof payload?.model !== 'string' || !payload.model.trim()) return failure(400, 'model_required')
    onGeneration?.(payload.model)
    if (path === '/v1/chat/completions' && payload.stream === true &&
        (payload.stream_options === undefined || (payload.stream_options && typeof payload.stream_options === 'object' && !Array.isArray(payload.stream_options)))) {
      payload.stream_options = { include_usage: true, ...payload.stream_options }
    }
    if (path === '/v1/responses') payload.store ??= false
  }
  const body = JSON.stringify(payload)
  const dispatch = credential => send('https://api.githubcopilot.com' + path.slice(3), {
    method: request.method, headers: headers(credential.token), body,
    redirect: 'error', signal: request.signal
  })
  let credential = await getCredential()
  let upstream = await dispatch(credential)
  if (upstream.status === 401) {
    await upstream.body?.cancel()
    credential = await getCredential(credential)
    upstream = await dispatch(credential)
  }
  const resultHeaders = new Headers({ 'Cache-Control': 'no-store' })
  for (const name of ['content-type', 'retry-after']) {
    if (upstream.headers.has(name)) resultHeaders.set(name, upstream.headers.get(name))
  }
  if (upstream.ok && path === '/v1/models') {
    const { data } = await upstream.json()
    return Response.json({ object: 'list', data: data.map(({ id }) => ({ id, object: 'model', created: 0, owned_by: 'copilot' })) })
  }
  return new Response(upstream.body, { status: upstream.status, headers: resultHeaders })
}

export function createProxy(options) {
  return http.createServer(async (req, res) => {
    const controller = new AbortController()
    res.once('close', () => { if (!res.writableFinished) controller.abort() })
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(240000)])
    const config = options()
    let model, capture, success = false
    try {
      const request = new Request('http://127.0.0.1' + req.url, {
        method: req.method, headers: req.headers, signal,
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : Readable.toWeb(req), duplex: 'half'
      })
      const response = await forward(request, { ...config, onGeneration: value => { model = value } })
      res.writeHead(response.status, Object.fromEntries(response.headers))
      if (model && config.record && response.ok && response.body) {
        capture = new UsageCapture(response.headers.get('content-type'))
        await pipeline(Readable.fromWeb(response.body), async function* observe(source) {
          for await (const chunk of source) {
            capture.write(chunk)
            yield chunk
          }
        }, res, { signal })
      } else if (response.body) await pipeline(Readable.fromWeb(response.body), res, { signal })
      else res.end()
      success = response.ok
    } catch {
      if (res.destroyed) return
      if (res.headersSent) return res.destroy()
      res.writeHead(signal.aborted ? 504 : 502, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'upstream_unavailable' } }))
    } finally {
      if (model && config.record) {
        try { config.record(model, success, capture?.finish() ?? null) }
        catch { console.error('无法写入本地用量统计') }
      }
    }
  })
}
