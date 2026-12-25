import { isProviderAdapter } from './ai-provider.js'

const MODULES = new Set(['schedule', 'finance', 'saving'])
const MAX_REQUEST_BYTES = 8192
const MAX_MESSAGES = 12
const MAX_MESSAGE_CHARS = 3000
const MAX_TOTAL_MESSAGE_CHARS = 7000
const MAX_RESPONSE_CHARS = 12000
const RATE_LIMIT = 30
const RATE_WINDOW_SECONDS = 60
const DEFAULT_PROVIDER_TIMEOUT_MS = 12000
const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, apikey, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store'
}

function reply(status, value) {
  return new Response(JSON.stringify(value), { status, headers: CORS_HEADERS })
}

async function readBoundedRequestBody(request) {
  const declaredLength = Number(request.headers.get('content-length') || 0)
  if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BYTES) return { tooLarge: true }
  if (!request.body) return { text: '' }
  const reader = request.body.getReader()
  const chunks = []
  let bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > MAX_REQUEST_BYTES) {
        await reader.cancel()
        return { tooLarge: true }
      }
      chunks.push(value)
    }
  } catch {
    return { invalid: true }
  }
  const combined = new Uint8Array(bytes)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(combined) } }
  catch { return { invalid: true } }
}

export function validateAiGatewayBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false
  if (Object.keys(body).some(key => !['modules', 'includeMemory', 'messages'].includes(key))) return false
  if (!Array.isArray(body.modules) || body.modules.length > MODULES.size) return false
  if (body.modules.some(module => typeof module !== 'string' || !MODULES.has(module))) return false
  if (new Set(body.modules).size !== body.modules.length) return false
  if (typeof body.includeMemory !== 'boolean') return false
  if (!Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > MAX_MESSAGES) return false
  let total = 0
  for (const message of body.messages) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return false
    if (Object.keys(message).some(key => !['role', 'content'].includes(key))) return false
    if (!['user', 'assistant'].includes(message.role)) return false
    if (typeof message.content !== 'string' || !message.content.trim() || message.content.length > MAX_MESSAGE_CHARS) return false
    total += message.content.length
  }
  return total <= MAX_TOTAL_MESSAGE_CHARS && body.messages.at(-1).role === 'user'
}

function hasRequestedAccess(access, body) {
  return body.modules.every(module => access.allowedModules.includes(module))
    && (!body.includeMemory || access.memoryAccessEnabled)
}

function providerReplyIsValid(value) {
  return value && typeof value.text === 'string' && value.text.trim().length > 0 && value.text.length <= MAX_RESPONSE_CHARS
}

export function createAiGatewayHandler({ authenticate, loadAccess, consumeRateLimit, provider = null, providerTimeoutMs = DEFAULT_PROVIDER_TIMEOUT_MS }) {
  return async function handleAiGateway(request) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS })
    if (request.method !== 'POST') return reply(405, { error: 'method_not_allowed' })

    const authorization = request.headers.get('authorization') || ''
    const tokenMatch = /^Bearer\s+(\S+)$/i.exec(authorization)
    if (!tokenMatch) return reply(401, { error: 'authentication_required' })
    if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get('content-type') || '')) {
      return reply(415, { error: 'unsupported_media_type' })
    }

    const boundedBody = await readBoundedRequestBody(request)
    if (boundedBody.tooLarge) return reply(413, { error: 'request_too_large' })
    if (boundedBody.invalid) return reply(400, { error: 'invalid_request' })
    const raw = boundedBody.text

    let body
    try { body = JSON.parse(raw) } catch { return reply(400, { error: 'invalid_request' }) }
    if (!validateAiGatewayBody(body)) return reply(400, { error: 'invalid_request' })

    let user
    try { user = await authenticate(tokenMatch[1]) } catch { return reply(503, { error: 'authorization_unavailable' }) }
    if (!user?.id) return reply(401, { error: 'invalid_session' })

    let withinLimit
    try { withinLimit = await consumeRateLimit(user.id, RATE_LIMIT, RATE_WINDOW_SECONDS) }
    catch { return reply(503, { error: 'authorization_unavailable' }) }
    if (!withinLimit) return reply(429, { error: 'rate_limited' })

    if (!isProviderAdapter(provider)) return reply(503, { error: 'provider_unavailable' })

    // Re-read authoritative preferences immediately before dispatch. A previous
    // device's cached consent is never supplied by or trusted from this request.
    let access
    try { access = await loadAccess(user.id) } catch { return reply(503, { error: 'authorization_unavailable' }) }
    if (!access || !Array.isArray(access.allowedModules) || typeof access.memoryAccessEnabled !== 'boolean') {
      return reply(503, { error: 'authorization_unavailable' })
    }
    if (!hasRequestedAccess(access, body)) {
      if (body.includeMemory && !access.memoryAccessEnabled) return reply(403, { error: 'memory_access_denied' })
      return reply(403, { error: 'module_access_denied' })
    }

    // No module or Memory payload is accepted from the client. This foundation
    // passes only bounded chat messages and the server-authorized scope flags.
    const providerRequest = Object.freeze({
      messages: body.messages.map(({ role, content }) => Object.freeze({ role, content })),
      authorizedScopes: Object.freeze({
        modules: Object.freeze([...body.modules]),
        memory: body.includeMemory === true && access.memoryAccessEnabled === true
      })
    })
    const controller = new AbortController()
    let timeoutId
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => provider.generate(providerRequest, { signal: controller.signal })),
        new Promise((_, reject) => {
          timeoutId = setTimeout(() => {
            controller.abort()
            reject(new Error('provider_timeout'))
          }, providerTimeoutMs)
        })
      ])
      if (!providerReplyIsValid(result)) return reply(502, { error: 'provider_invalid_response' })
      // Drop a response if consent was revoked while the provider request was
      // pending. Data already sent to a future provider cannot be recalled.
      let currentAccess
      try { currentAccess = await loadAccess(user.id) } catch { return reply(503, { error: 'authorization_unavailable' }) }
      if (!currentAccess || !Array.isArray(currentAccess.allowedModules) || typeof currentAccess.memoryAccessEnabled !== 'boolean') {
        return reply(503, { error: 'authorization_unavailable' })
      }
      if (!hasRequestedAccess(currentAccess, body)) {
        if (body.includeMemory && !currentAccess.memoryAccessEnabled) return reply(403, { error: 'memory_access_denied' })
        return reply(403, { error: 'module_access_denied' })
      }
      return reply(200, { text: result.text })
    } catch (error) {
      if (error?.message === 'provider_timeout') return reply(504, { error: 'provider_timeout' })
      return reply(502, { error: 'provider_error' })
    } finally {
      clearTimeout(timeoutId)
    }
  }
}
