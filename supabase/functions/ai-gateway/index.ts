import { createClient } from 'npm:@supabase/supabase-js@2'
import { createAiGatewayHandler } from '../_shared/ai-gateway-handler.js'
import { createMockProvider, createProviderRouter } from '../_shared/ai-provider.js'

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
const providerMode = Deno.env.get('AI_PROVIDER_MODE')

if (!supabaseUrl || !anonKey || !serviceRoleKey) throw new Error('AI gateway server configuration is unavailable.')

const authClient = createClient(supabaseUrl, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false }
})
const adminClient = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false }
})
const provider = providerMode === 'mock' ? createProviderRouter({ primary: createMockProvider() }) : null

function clientForUser(accessToken) {
  return createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { autoRefreshToken: false, persistSession: false }
  })
}

function dateRange() {
  const to = new Date()
  const from = new Date(to.getTime() - 180 * 86400000)
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) }
}

const handle = createAiGatewayHandler({
  async authenticate(accessToken) {
    const { data, error } = await authClient.auth.getUser(accessToken)
    if (error || !data.user?.id) return null
    return { id: data.user.id }
  },
  async loadAccess(userId, accessToken) {
    const userClient = clientForUser(accessToken)
    const [legacy, granular] = await Promise.all([
      userClient.from('ai_access_preferences').select('user_id,allowed_modules,memory_access_enabled,updated_at').eq('user_id', userId).maybeSingle(),
      userClient.from('ai_scope_preferences').select('user_id,allowed_scopes,updated_at').eq('user_id', userId).maybeSingle()
    ])
    if (legacy.error || granular.error) throw legacy.error || granular.error
    return {
      allowedModules: legacy.data?.allowed_modules || [],
      memoryAccessEnabled: legacy.data?.memory_access_enabled === true,
      allowedScopes: granular.data?.allowed_scopes || []
    }
  },
  async consumeRateLimit(userId, limit, windowSeconds) {
    const { data, error } = await adminClient.rpc('consume_ai_request_limit', {
      p_user_id: userId, p_limit: limit, p_window_seconds: windowSeconds
    })
    if (error || typeof data !== 'boolean') throw error || new Error('Rate limiter unavailable.')
    return data
  },
  async createAccessRequest(_userId, conversationId, scopes, accessToken) {
    const { data, error } = await clientForUser(accessToken).rpc('create_ai_access_request', {
      p_conversation_id: conversationId,
      p_requested_scopes: scopes
    })
    if (error || !data) throw error || new Error('Access request unavailable.')
    return data
  },
  async loadAccessRequest(_userId, requestId, accessToken) {
    const { data, error } = await clientForUser(accessToken).from('ai_access_requests')
      .select('request_id,conversation_id,requested_scopes,approved_scopes,status,consent_type,created_at,expires_at')
      .eq('request_id', requestId).maybeSingle()
    if (error) throw error
    return data
  },
  async respondAccessRequest(_userId, requestId, decision, approvedScopes, consentType, accessToken) {
    const { data, error } = await clientForUser(accessToken).rpc('respond_ai_access_request', {
      p_request_id: requestId,
      p_decision: decision,
      p_approved_scopes: approvedScopes,
      p_consent_type: consentType
    })
    if (error || !data) throw error || new Error('Consent response unavailable.')
    return data
  },
  async cancelAccessRequest(_userId, requestId, accessToken) {
    const { data, error } = await clientForUser(accessToken).rpc('cancel_ai_access_request', { p_request_id: requestId })
    if (error || typeof data !== 'boolean') throw error || new Error('Cancellation unavailable.')
    return data
  },
  async claimTemporaryRequest(_userId, requestId, scopes, accessToken) {
    const { data, error } = await clientForUser(accessToken).rpc('claim_ai_temporary_request', {
      p_request_id: requestId,
      p_requested_scopes: scopes
    })
    if (error || !Array.isArray(data)) throw error || new Error('Temporary consent unavailable.')
    return data
  },
  async validateTemporaryConsent(_userId, requestId, scopes, accessToken) {
    const { data, error } = await clientForUser(accessToken).from('ai_access_requests')
      .select('status,consent_type,approved_scopes,expires_at').eq('request_id', requestId).maybeSingle()
    if (error || !data) throw error || new Error('Temporary consent unavailable.')
    return data.status === 'consuming' && data.consent_type === 'temporary'
      && Date.parse(data.expires_at) > Date.now() && scopes.every(scope => data.approved_scopes.includes(scope))
  },
  async finishTemporaryRequest(_userId, requestId, success, accessToken) {
    const { data, error } = await clientForUser(accessToken).rpc('finish_ai_temporary_request', {
      p_request_id: requestId, p_success: success
    })
    if (error || typeof data !== 'boolean') throw error || new Error('Temporary consent completion unavailable.')
    return data
  },
  async loadScopeContext(_userId, scope, accessToken, requestId) {
    const { from, to } = dateRange()
    const { data, error } = await clientForUser(accessToken).rpc('ai_context_scope', {
      p_scope: scope,
      p_from_date: from,
      p_to_date: to,
      p_request_id: requestId || null
    })
    if (error) throw error
    return data
  },
  async audit(event) {
    const { error } = await adminClient.from('ai_context_audit').insert({
      user_id: event.userId,
      request_id: event.requestId,
      scopes: event.scopes,
      decision: event.decision,
      consent_type: event.consentType,
      status: event.status,
      requested_at: event.requestedAt,
      completed_at: event.completedAt
    })
    if (error) throw error
  },
  provider
})

Deno.serve(handle)
