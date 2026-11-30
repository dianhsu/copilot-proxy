const clientId = 'Iv1.b507a08c87ecfe98'
export const verificationUrl = 'https://github.com/login/device'

async function json(url, options) {
  const response = await fetch(url, {
    ...options,
    headers: { Accept: 'application/json', 'User-Agent': 'copilot-local-proxy', ...options.headers },
    redirect: 'error',
    signal: AbortSignal.timeout(15000)
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('GitHub 请求失败（HTTP ' + response.status + '）')
  }
  return response.json()
}

export async function beginDevice() {
  const result = await json('https://github.com/login/device/code', {
    method: 'POST', body: new URLSearchParams({ client_id: clientId, scope: 'read:user' })
  })
  if (!result.device_code || !/^[A-Z0-9-]{4,32}$/.test(result.user_code) ||
      result.verification_uri !== verificationUrl || !(result.expires_in > 0)) {
    throw new Error('GitHub 返回了无效的设备码')
  }
  return result
}

export function pollDevice(code) {
  return json('https://github.com/login/oauth/access_token', {
    method: 'POST', body: new URLSearchParams({
      client_id: clientId, device_code: code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
    })
  })
}

async function exchange(token) {
  const data = await json('https://api.github.com/copilot_internal/v2/token', {
    headers: { Authorization: 'token ' + token }
  })
  const expires = typeof data.expires_at === 'number' ? data.expires_at * 1000
    : data.expires_at ? Date.parse(data.expires_at) : Date.now() + data.expires_in * 1000
  if (!data.token || !(expires > Date.now())) throw new Error('Copilot 令牌无效')
  return { token: data.token, expires }
}

export function credentials(githubToken, refresh = exchange) {
  let cached, pending
  return async function get(rejected) {
    if (cached && cached !== rejected && cached.expires > Date.now() + 60000) return cached
    pending ??= refresh(githubToken).then(value => (cached = value)).finally(() => { pending = undefined })
    return pending
  }
}

export function headers(token) {
  return {
    Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
    'X-GitHub-Api-Version': '2026-08-01', 'User-Agent': 'GitHubCopilotChat/0.26.7',
    'Editor-Version': 'vscode/1.104.1', 'Editor-Plugin-Version': 'copilot-chat/0.26.7',
    'Copilot-Integration-Id': 'vscode-chat'
  }
}
