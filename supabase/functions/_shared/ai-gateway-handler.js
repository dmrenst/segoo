const MODULES = new Set(['schedule', 'finance', 'saving'])
const MAX_REQUEST_BYTES = 8192
const RATE_LIMIT = 30
const RATE_WINDOW_SECONDS = 60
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

export function validateAiGatewayBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false
  if (Object.keys(body).some(key => !['modules', 'includeMemory'].includes(key))) return false
  if (!Array.isArray(body.modules) || body.modules.length > MODULES.size) return false
  if (body.modules.some(module => typeof module !== 'string' || !MODULES.has(module))) return false
  if (new Set(body.modules).size !== body.modules.length) return false
  if (typeof body.includeMemory !== 'boolean') return false
  return body.modules.length > 0 || body.includeMemory
}

export function createAiGatewayHandler({ authenticate, loadAccess, consumeRateLimit }) {
  return async function handleAiGateway(request) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS })
    if (request.method !== 'POST') return reply(405, { error: 'method_not_allowed' })

    const authorization = request.headers.get('authorization') || ''
    const tokenMatch = /^Bearer\s+(\S+)$/i.exec(authorization)
    if (!tokenMatch) return reply(401, { error: 'authentication_required' })

    const contentLength = Number(request.headers.get('content-length') || 0)
    if (contentLength > MAX_REQUEST_BYTES) return reply(413, { error: 'request_too_large' })
    let raw
    try { raw = await request.text() } catch { return reply(400, { error: 'invalid_request' }) }
    if (new TextEncoder().encode(raw).byteLength > MAX_REQUEST_BYTES) return reply(413, { error: 'request_too_large' })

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

    let access
    try { access = await loadAccess(user.id) } catch { return reply(503, { error: 'authorization_unavailable' }) }
    if (!access || !Array.isArray(access.allowedModules) || typeof access.memoryAccessEnabled !== 'boolean') {
      return reply(503, { error: 'authorization_unavailable' })
    }
    if (body.modules.some(module => !access.allowedModules.includes(module))) return reply(403, { error: 'module_access_denied' })
    if (body.includeMemory && !access.memoryAccessEnabled) return reply(403, { error: 'memory_access_denied' })

    // Authorization only. This foundation deliberately reads and returns no personal context.
    return reply(200, { authorized: true, modules: body.modules, memoryAccess: body.includeMemory })
  }
}
