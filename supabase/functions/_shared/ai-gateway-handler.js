import { isProviderAdapter } from './ai-provider.js'
import { AI_SCOPE_REGISTRY, buildAiContext, inferScopesDeterministically, validateScopeProposal } from './ai-scope-engine.js'

const MAX_REQUEST_BYTES = 8192
const MAX_MESSAGES = 12
const MAX_MESSAGE_CHARS = 3000
const MAX_TOTAL_MESSAGE_CHARS = 7000
const MAX_RESPONSE_CHARS = 12000
const RATE_LIMIT = 30
const RATE_WINDOW_SECONDS = 60
const DEFAULT_PROVIDER_TIMEOUT_MS = 12000
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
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

function validateMessages(messages) {
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > MAX_MESSAGES) return false
  let total = 0
  for (const message of messages) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return false
    if (Object.keys(message).some(key => !['role', 'content'].includes(key))) return false
    if (!['user', 'assistant'].includes(message.role)) return false
    if (typeof message.content !== 'string' || !message.content.trim() || message.content.length > MAX_MESSAGE_CHARS) return false
    total += message.content.length
  }
  return total <= MAX_TOTAL_MESSAGE_CHARS && messages.at(-1).role === 'user'
}

export function validateAiGatewayBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false
  if (Object.keys(body).some(key => ![
    'action', 'conversationId', 'requestId', 'messages', 'decision', 'approvedScopes', 'consentType'
  ].includes(key))) return false
  const action = body.action || 'prepare'
  if (!['prepare', 'respond', 'cancel'].includes(action)) return false
  if (body.requestId !== undefined && (typeof body.requestId !== 'string' || !REQUEST_ID.test(body.requestId))) return false
  if (action === 'prepare') {
    return Object.keys(body).every(key => ['action', 'conversationId', 'requestId', 'messages'].includes(key))
      && typeof body.conversationId === 'string' && REQUEST_ID.test(body.conversationId) && validateMessages(body.messages)
  }
  if (!body.requestId) return false
  if (action === 'cancel') return Object.keys(body).every(key => ['action', 'requestId'].includes(key))
  if (Object.keys(body).some(key => !['action', 'requestId', 'decision', 'approvedScopes', 'consentType'].includes(key))) return false
  if (!['approve', 'deny'].includes(body.decision) || !Array.isArray(body.approvedScopes)) return false
  if (body.approvedScopes.length > Object.keys(AI_SCOPE_REGISTRY).length
    || body.approvedScopes.some(scope => typeof scope !== 'string' || !Object.hasOwn(AI_SCOPE_REGISTRY, scope))
    || new Set(body.approvedScopes).size !== body.approvedScopes.length) return false
  if (body.decision === 'deny') return body.approvedScopes.length === 0 && body.consentType === undefined
  return ['persistent', 'temporary'].includes(body.consentType) && body.approvedScopes.length > 0
}

function scopeHasPersistentAccess(access, scope) {
  const definition = AI_SCOPE_REGISTRY[scope]
  if (!definition || !access.allowedScopes.includes(scope)) return false
  if (definition.memory) return access.memoryAccessEnabled === true
  return access.allowedModules.includes('*') || access.allowedModules.includes(definition.module)
}

function providerReplyIsValid(value) {
  return value && typeof value.text === 'string' && value.text.trim().length > 0 && value.text.length <= MAX_RESPONSE_CHARS
}

function cleanAccess(value) {
  if (!value || !Array.isArray(value.allowedModules) || !Array.isArray(value.allowedScopes)
    || typeof value.memoryAccessEnabled !== 'boolean') return null
  if (value.allowedModules.some(item => item !== '*' && !['schedule', 'finance', 'saving'].includes(item))) return null
  if (new Set(value.allowedModules).size !== value.allowedModules.length
    || value.allowedScopes.some(scope => !Object.hasOwn(AI_SCOPE_REGISTRY, scope))
    || new Set(value.allowedScopes).size !== value.allowedScopes.length) return null
  return value
}

export function createAiGatewayHandler({
  authenticate, loadAccess, consumeRateLimit, provider = null, providerTimeoutMs = DEFAULT_PROVIDER_TIMEOUT_MS,
  proposeScopes = null, createAccessRequest, loadAccessRequest, respondAccessRequest, cancelAccessRequest,
  claimTemporaryRequest, validateTemporaryConsent, finishTemporaryRequest, loadScopeContext, audit
}) {
  async function writeAudit(userId, requestId, scopes, decision, consentType, status, requestedAt, completedAt = null) {
    if (!audit) return
    await audit({ userId, requestId, scopes: [...scopes], decision, consentType, status, requestedAt, completedAt })
  }

  return async function handleAiGateway(request) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS })
    if (request.method !== 'POST') return reply(405, { error: 'method_not_allowed' })
    const authorization = request.headers.get('authorization') || ''
    const tokenMatch = /^Bearer\s+(\S+)$/i.exec(authorization)
    if (!tokenMatch) return reply(401, { error: 'authentication_required' })
    if (!/^application\/json(?:\s*;|\s*$)/i.test(request.headers.get('content-type') || '')) return reply(415, { error: 'unsupported_media_type' })
    const boundedBody = await readBoundedRequestBody(request)
    if (boundedBody.tooLarge) return reply(413, { error: 'request_too_large' })
    if (boundedBody.invalid) return reply(400, { error: 'invalid_request' })
    let body
    try { body = JSON.parse(boundedBody.text) } catch { return reply(400, { error: 'invalid_request' }) }
    if (!validateAiGatewayBody(body)) return reply(400, { error: 'invalid_request' })

    let user
    try { user = await authenticate(tokenMatch[1]) } catch { return reply(503, { error: 'authorization_unavailable' }) }
    if (!user?.id) return reply(401, { error: 'invalid_session' })
    let withinLimit
    try { withinLimit = await consumeRateLimit(user.id, RATE_LIMIT, RATE_WINDOW_SECONDS) }
    catch { return reply(503, { error: 'authorization_unavailable' }) }
    if (!withinLimit) return reply(429, { error: 'rate_limited' })

    const action = body.action || 'prepare'
    const now = new Date().toISOString()
    if (action === 'cancel') {
      try {
        const cancelled = await cancelAccessRequest(user.id, body.requestId, tokenMatch[1])
        await writeAudit(user.id, body.requestId, [], cancelled ? 'cancelled' : 'denied', null, cancelled ? 'cancelled' : 'not_cancellable', now, new Date().toISOString())
        return cancelled ? reply(200, { status: 'cancelled' }) : reply(409, { error: 'request_not_cancellable' })
      } catch { return reply(503, { error: 'authorization_unavailable' }) }
    }
    if (action === 'respond') {
      try {
        const row = await respondAccessRequest(user.id, body.requestId, body.decision, body.approvedScopes, body.consentType || null, tokenMatch[1])
        await writeAudit(user.id, body.requestId, body.approvedScopes, body.decision === 'approve' ? 'allowed' : 'denied', body.consentType || null, row.status, now, new Date().toISOString())
        return reply(200, { status: row.status, requestId: row.request_id, approvedScopes: row.approved_scopes })
      } catch { return reply(409, { error: 'request_not_available' }) }
    }

    const userMessage = body.messages.at(-1).content
    const deterministicScopes = inferScopesDeterministically(userMessage)
    let requestedScopes = deterministicScopes
    if (proposeScopes) {
      try {
        const proposal = await proposeScopes(userMessage, Object.keys(AI_SCOPE_REGISTRY))
        const validated = validateScopeProposal(proposal, deterministicScopes)
        if (validated.valid) requestedScopes = validated.scopes
      } catch {
        requestedScopes = deterministicScopes
      }
    }

    const requestId = body.requestId || crypto.randomUUID()
    if (!isProviderAdapter(provider)) {
      try { await writeAudit(user.id, requestId, requestedScopes, 'error', null, 'provider_unavailable', now, new Date().toISOString()) } catch { return reply(503, { error: 'audit_unavailable' }) }
      return reply(503, { error: 'provider_unavailable' })
    }
    if (typeof provider.isAvailable === 'function') {
      let available = false
      try { available = await provider.isAvailable() === true } catch { available = false }
      if (!available) {
        try { await writeAudit(user.id, requestId, requestedScopes, 'error', null, 'provider_paused', now, new Date().toISOString()) }
        catch { return reply(503, { error: 'audit_unavailable' }) }
        return reply(503, { error: 'provider_paused' })
      }
    }

    let access
    try { access = cleanAccess(await loadAccess(user.id, tokenMatch[1])) } catch { access = null }
    if (!access) return reply(503, { error: 'authorization_unavailable' })
    let persistentScopes = requestedScopes.filter(scope => scopeHasPersistentAccess(access, scope))
    const missingScopes = requestedScopes.filter(scope => !persistentScopes.includes(scope))
    let requestRow = null
    let temporaryClaimed = false
    let temporaryScopes = []
    let temporaryFinished = false
    let consentType = null
    let requestedAt = now

    if (body.requestId) {
      try { requestRow = await loadAccessRequest(user.id, body.requestId, tokenMatch[1]) } catch { return reply(503, { error: 'authorization_unavailable' }) }
      if (!requestRow || requestRow.conversation_id !== body.conversationId) return reply(404, { error: 'access_request_not_found' })
      requestedAt = requestRow.created_at || now
      consentType = requestRow.consent_type || null
      if (requestRow.status === 'pending') {
        if (!requestRow.expires_at || Date.parse(requestRow.expires_at) <= Date.now()) return reply(409, { error: 'access_request_expired' })
        return reply(202, { status: 'consent_required', requestId: body.requestId, scopes: requestRow.requested_scopes })
      }
      if (requestRow.status === 'denied' || requestRow.status === 'cancelled' || requestRow.status === 'expired') {
        await writeAudit(user.id, body.requestId, requestRow.requested_scopes, 'denied', consentType, requestRow.status, requestedAt, new Date().toISOString())
        return reply(403, { error: 'access_not_granted' })
      }
      if (requestRow.consent_type === 'temporary' && requestRow.status === 'approved' && missingScopes.length > 0) {
        let claimed
        try { claimed = await claimTemporaryRequest(user.id, body.requestId, missingScopes, tokenMatch[1]) } catch { return reply(503, { error: 'authorization_unavailable' }) }
        if (!Array.isArray(claimed)) return reply(503, { error: 'authorization_unavailable' })
        const usableClaim = claimed.filter(scope => missingScopes.includes(scope))
        if (usableClaim.length === 0) return reply(409, { error: 'temporary_consent_already_used' })
        temporaryClaimed = true
        temporaryScopes = usableClaim
      } else if (requestRow.consent_type === 'temporary') {
        if (requestRow.status !== 'approved') return reply(409, { error: 'temporary_consent_already_used' })
      } else if (requestRow.consent_type === 'persistent' && requestRow.status === 'approved') {
        persistentScopes = requestedScopes.filter(scope => scopeHasPersistentAccess(access, scope))
      } else if (requestRow.status !== 'approved') {
        return reply(409, { error: 'access_request_not_usable' })
      }
    } else if (missingScopes.length > 0) {
      if (!createAccessRequest) return reply(503, { error: 'authorization_unavailable' })
      try {
        requestRow = await createAccessRequest(user.id, body.conversationId, missingScopes, tokenMatch[1])
        const decision = requestRow.status === 'denied' ? 'denied' : 'consent_required'
        await writeAudit(user.id, requestRow.request_id, missingScopes, decision, requestRow.consent_type || null, requestRow.status, requestRow.created_at || now)
      } catch { return reply(503, { error: 'authorization_unavailable' }) }
      if (requestRow.status === 'denied') return reply(403, { error: 'access_not_granted' })
      return reply(202, { status: 'consent_required', requestId: requestRow.request_id, scopes: requestRow.requested_scopes })
    }

    const authorizedScopes = requestedScopes.filter(scope => persistentScopes.includes(scope) || temporaryScopes.includes(scope))
    const finishTemp = async success => {
      if (!temporaryClaimed || temporaryFinished) return
      await finishTemporaryRequest(user.id, body.requestId, success, tokenMatch[1])
      temporaryFinished = true
    }
    if (requestedScopes.length > 0 && authorizedScopes.length === 0) {
      if (temporaryClaimed) {
        try { await finishTemp(false) } catch {}
      }
      return reply(403, { error: 'access_not_granted' })
    }

    const temporaryStillValid = async () => {
      if (!temporaryClaimed) return true
      try { return await validateTemporaryConsent(user.id, body.requestId, temporaryScopes, tokenMatch[1]) === true }
      catch { return false }
    }

    try {
      // First revalidation is immediately before the scope-limited context RPCs.
      access = cleanAccess(await loadAccess(user.id, tokenMatch[1]))
      if (!access || !await temporaryStillValid()) return reply(403, { error: 'access_revoked' })
      const currentScopes = authorizedScopes.filter(scope => temporaryScopes.includes(scope) || scopeHasPersistentAccess(access, scope))
      if (currentScopes.length !== authorizedScopes.length) return reply(403, { error: 'access_revoked' })

      let context = {}
      if (currentScopes.length) {
        context = await buildAiContext(currentScopes, scope => loadScopeContext(
          user.id, scope, tokenMatch[1], temporaryScopes.includes(scope) ? body.requestId : null
        ))
      }
      // Revalidate again before the provider can see even the filtered context.
      access = cleanAccess(await loadAccess(user.id, tokenMatch[1]))
      if (!access || !await temporaryStillValid()) return reply(403, { error: 'access_revoked' })
      if (currentScopes.some(scope => !temporaryScopes.includes(scope) && !scopeHasPersistentAccess(access, scope))) return reply(403, { error: 'access_revoked' })

      const providerRequest = Object.freeze({
        messages: body.messages.map(({ role, content }) => Object.freeze({ role, content })),
        context: Object.freeze(context),
        authorizedScopes: Object.freeze([...currentScopes])
      })
      const controller = new AbortController()
      let timeoutId
      let result
      try {
        result = await Promise.race([
          Promise.resolve().then(() => provider.generate(providerRequest, { signal: controller.signal })),
          new Promise((_, reject) => {
            timeoutId = setTimeout(() => {
              controller.abort()
              reject(new Error('provider_timeout'))
            }, providerTimeoutMs)
          })
        ])
      } catch (error) {
        if (temporaryClaimed) await finishTemp(false)
        try { await writeAudit(user.id, requestId, authorizedScopes, 'error', consentType, error?.message === 'provider_timeout' ? 'provider_timeout' : error?.code === 'provider_paused' ? 'provider_paused' : 'provider_error', requestedAt, new Date().toISOString()) }
        catch { return reply(503, { error: 'audit_unavailable' }) }
        if (error?.message === 'provider_timeout') return reply(504, { error: 'provider_timeout' })
        if (error?.code === 'provider_paused') return reply(503, { error: 'provider_paused' })
        return reply(502, { error: 'provider_error' })
      } finally {
        clearTimeout(timeoutId)
      }
      if (!providerReplyIsValid(result)) {
        if (temporaryClaimed) await finishTemp(false)
        try { await writeAudit(user.id, requestId, authorizedScopes, 'error', consentType, 'provider_invalid_response', requestedAt, new Date().toISOString()) }
        catch { return reply(503, { error: 'audit_unavailable' }) }
        return reply(502, { error: 'provider_invalid_response' })
      }
      // Final revalidation prevents a response from escaping after revocation.
      access = cleanAccess(await loadAccess(user.id, tokenMatch[1]))
      if (!access || !await temporaryStillValid()
        || currentScopes.some(scope => !temporaryScopes.includes(scope) && !scopeHasPersistentAccess(access, scope))) {
        if (temporaryClaimed) await finishTemp(false)
        try { await writeAudit(user.id, requestId, authorizedScopes, 'denied', consentType, 'access_revoked', requestedAt, new Date().toISOString()) } catch {}
        return reply(403, { error: 'access_revoked' })
      }
      if (temporaryClaimed) await finishTemp(true)
      await writeAudit(user.id, requestId, currentScopes, 'allowed', consentType, 'completed', requestedAt, new Date().toISOString())
      return reply(200, { text: result.text, scopes: currentScopes })
    } catch {
      if (temporaryClaimed) {
        try { await finishTemp(false) } catch {}
      }
      try { await writeAudit(user.id, requestId, authorizedScopes, 'error', consentType, 'failed', requestedAt, new Date().toISOString()) } catch {}
      return reply(503, { error: 'context_unavailable' })
    } finally {
      if (temporaryClaimed && !temporaryFinished) {
        try { await finishTemp(false) } catch {}
      }
    }
  }
}
