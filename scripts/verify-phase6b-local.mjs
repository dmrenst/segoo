import { readFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { createClient } from '@supabase/supabase-js'

const envText = await readFile(new URL('../.env.phase5c.local', import.meta.url), 'utf8')
const env = Object.fromEntries(envText.split(/\r?\n/).filter(Boolean).map(line => {
  const separator = line.indexOf('=')
  return [line.slice(0, separator), line.slice(separator + 1)]
}))
const endpoint = new URL(env.SUPABASE_URL)
if (endpoint.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(endpoint.hostname) || endpoint.port !== '54321') {
  throw new Error('Phase 6B verification refuses any non-local Supabase endpoint.')
}
if (!env.SUPABASE_ANON_KEY || !env.PHASE5C_USER_A_EMAIL || !env.PHASE5C_USER_A_PASSWORD
  || !env.PHASE5C_USER_B_EMAIL || !env.PHASE5C_USER_B_PASSWORD) {
  throw new Error('Local test account configuration is incomplete; credential details are suppressed.')
}

const options = { auth: { autoRefreshToken: false, persistSession: false } }
const anonymous = createClient(endpoint.toString(), env.SUPABASE_ANON_KEY, options)

async function signIn(email, password) {
  const client = createClient(endpoint.toString(), env.SUPABASE_ANON_KEY, options)
  const { data, error } = await client.auth.signInWithPassword({ email, password })
  if (error || !data.user?.id || !data.session?.access_token) throw new Error('Local account sign-in failed; response details suppressed.')
  return { client, userId: data.user.id }
}

const userA = await signIn(env.PHASE5C_USER_A_EMAIL, env.PHASE5C_USER_A_PASSWORD)
const userB = await signIn(env.PHASE5C_USER_B_EMAIL, env.PHASE5C_USER_B_PASSWORD)
const results = []

function record(label, passed) {
  results.push({ label, passed })
  console.log(`${passed ? 'PASS' : 'FAIL'} | ${label}`)
  if (!passed) throw new Error(`Phase 6B local verification failed: ${label}`)
}

function localSql(query) {
  return execFileSync('docker', [
    '--context', 'desktop-linux', 'exec', 'supabase_db_segoo',
    'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atc', query
  ], { encoding: 'utf8', windowsHide: true }).trim()
}

const anonymousContext = await anonymous.rpc('ai_context_scope', {
  p_scope: 'finance.expense_summary', p_from_date: '2026-01-01', p_to_date: '2026-12-25', p_request_id: null
})
record('Anonymous caller cannot execute context RPC', Boolean(anonymousContext.error))

const initialScopes = await userA.client.from('ai_scope_preferences').select('allowed_scopes').eq('user_id', userA.userId).maybeSingle()
if (initialScopes.error) throw new Error('User A scope-preference read failed; response details suppressed.')
record('New granular scope preferences default to no grants', !initialScopes.data || initialScopes.data.allowed_scopes.length === 0)

const directScopeWrite = await userA.client.from('ai_scope_preferences').upsert({
  user_id: userB.userId, allowed_scopes: ['finance.expense_summary']
})
record('Authenticated client cannot write granular preferences directly', Boolean(directScopeWrite.error))

if (!initialScopes.data) {
  const initial = await userA.client.rpc('set_ai_scope_preferences', {
    p_expected_updated_at: null, p_allowed_scopes: []
  })
  if (initial.error || !initial.data?.updated_at) throw new Error('Local scope CAS setup failed; response details suppressed.')
  const winning = await userA.client.rpc('set_ai_scope_preferences', {
    p_expected_updated_at: initial.data.updated_at, p_allowed_scopes: []
  })
  const stale = await userA.client.rpc('set_ai_scope_preferences', {
    p_expected_updated_at: initial.data.updated_at, p_allowed_scopes: ['finance.expense_summary']
  })
  record('Granular preference compare-and-set rejects a stale version', !winning.error && stale.error?.code === 'PT409')
}

const deniedContext = await userA.client.rpc('ai_context_scope', {
  p_scope: 'finance.expense_summary', p_from_date: '2026-01-01', p_to_date: '2026-12-25', p_request_id: null
})
record('Unconsented context scope is denied server-side', deniedContext.error?.code === '42501')

const conversationId = crypto.randomUUID()
const created = await userA.client.rpc('create_ai_access_request', {
  p_conversation_id: conversationId, p_requested_scopes: ['finance.expense_summary']
})
if (created.error || !created.data?.request_id) throw new Error('Local access request creation failed; response details suppressed.')
const requestId = created.data.request_id

const invisibleToB = await userB.client.from('ai_access_requests').select('request_id').eq('request_id', requestId).maybeSingle()
record('User B cannot read User A access request', !invisibleToB.error && invisibleToB.data === null)

const crossUserResponse = await userB.client.rpc('respond_ai_access_request', {
  p_request_id: requestId, p_decision: 'approve', p_approved_scopes: ['finance.expense_summary'], p_consent_type: 'temporary'
})
record('User B cannot approve User A access request', Boolean(crossUserResponse.error))

const consent = await userA.client.rpc('respond_ai_access_request', {
  p_request_id: requestId, p_decision: 'approve', p_approved_scopes: ['finance.expense_summary'], p_consent_type: 'temporary'
})
if (consent.error || consent.data?.status !== 'approved') throw new Error('Temporary consent failed; response details suppressed.')
const concurrentClaims = await Promise.all(Array.from({ length: 2 }, () => userA.client.rpc('claim_ai_temporary_request', {
  p_request_id: requestId, p_requested_scopes: ['finance.expense_summary']
})))
const successfulClaims = concurrentClaims.filter(result => !result.error && result.data?.[0] === 'finance.expense_summary')
const emptyClaims = concurrentClaims.filter(result => !result.error && Array.isArray(result.data) && result.data.length === 0)
const consumingStatus = localSql(`select status from public.ai_access_requests where user_id='${userA.userId}' and request_id='${requestId}'`)
record('Two concurrent claims produce exactly one winner and leave consent consuming', successfulClaims.length === 1
  && emptyClaims.length === 1 && consumingStatus === 'consuming')

const context = await userA.client.rpc('ai_context_scope', {
  p_scope: 'finance.expense_summary', p_from_date: '2026-01-01', p_to_date: '2026-12-25', p_request_id: requestId
})
record('Consumed temporary request authorizes a scoped caller-owned aggregate', !context.error
  && Number.isSafeInteger(context.data?.transaction_count) && Number.isSafeInteger(context.data?.total_amount))

const finished = await userA.client.rpc('finish_ai_temporary_request', { p_request_id: requestId, p_success: true })
const replay = await userA.client.rpc('claim_ai_temporary_request', {
  p_request_id: requestId, p_requested_scopes: ['finance.expense_summary']
})
const replayContext = await userA.client.rpc('ai_context_scope', {
  p_scope: 'finance.expense_summary', p_from_date: '2026-01-01', p_to_date: '2026-12-25', p_request_id: requestId
})
record('Completed temporary consent cannot be replayed', !finished.error && finished.data === true
  && !replay.error && replay.data.length === 0 && replayContext.error?.code === '42501')

const expiredCreate = await userA.client.rpc('create_ai_access_request', {
  p_conversation_id: crypto.randomUUID(), p_requested_scopes: ['finance.expense_summary']
})
if (expiredCreate.error || !expiredCreate.data?.request_id) throw new Error('Expiry test request creation failed; response details suppressed.')
const expiredId = expiredCreate.data.request_id
const expiredConsent = await userA.client.rpc('respond_ai_access_request', {
  p_request_id: expiredId, p_decision: 'approve', p_approved_scopes: ['finance.expense_summary'], p_consent_type: 'temporary'
})
if (expiredConsent.error || expiredConsent.data?.status !== 'approved') throw new Error('Expiry test consent failed; response details suppressed.')
localSql(`update public.ai_access_requests set expires_at=pg_catalog.clock_timestamp()-interval '1 second' where user_id='${userA.userId}' and request_id='${expiredId}'`)
const expiredClaim = await userA.client.rpc('claim_ai_temporary_request', {
  p_request_id: expiredId, p_requested_scopes: ['finance.expense_summary']
})
const expiredRetry = await userA.client.rpc('claim_ai_temporary_request', {
  p_request_id: expiredId, p_requested_scopes: ['finance.expense_summary']
})
const expiredState = localSql(`select status from public.ai_access_requests where user_id='${userA.userId}' and request_id='${expiredId}'`)
record('Expired consent cannot be claimed and retry does not consume it', !expiredClaim.error
  && expiredClaim.data.length === 0 && !expiredRetry.error && expiredRetry.data.length === 0 && expiredState === 'approved')

const nonOverlapCreate = await userA.client.rpc('create_ai_access_request', {
  p_conversation_id: crypto.randomUUID(), p_requested_scopes: ['finance.income_summary']
})
if (nonOverlapCreate.error || !nonOverlapCreate.data?.request_id) throw new Error('Non-overlap test request creation failed; response details suppressed.')
const nonOverlapId = nonOverlapCreate.data.request_id
const nonOverlapConsent = await userA.client.rpc('respond_ai_access_request', {
  p_request_id: nonOverlapId, p_decision: 'approve', p_approved_scopes: ['finance.income_summary'], p_consent_type: 'temporary'
})
if (nonOverlapConsent.error || nonOverlapConsent.data?.status !== 'approved') throw new Error('Non-overlap test consent failed; response details suppressed.')
const nonOverlapClaim = await userA.client.rpc('claim_ai_temporary_request', {
  p_request_id: nonOverlapId, p_requested_scopes: ['finance.expense_summary']
})
const nonOverlapState = localSql(`select status from public.ai_access_requests where user_id='${userA.userId}' and request_id='${nonOverlapId}'`)
record('A non-overlapping claim returns empty without consuming consent', !nonOverlapClaim.error
  && nonOverlapClaim.data.length === 0 && nonOverlapState === 'approved')

const cancelConsumingCreate = await userA.client.rpc('create_ai_access_request', {
  p_conversation_id: crypto.randomUUID(), p_requested_scopes: ['finance.expense_summary']
})
if (cancelConsumingCreate.error || !cancelConsumingCreate.data?.request_id) throw new Error('Cancellation test request creation failed; response details suppressed.')
const cancelConsumingId = cancelConsumingCreate.data.request_id
const cancelConsumingConsent = await userA.client.rpc('respond_ai_access_request', {
  p_request_id: cancelConsumingId, p_decision: 'approve', p_approved_scopes: ['finance.expense_summary'], p_consent_type: 'temporary'
})
const cancelConsumingClaim = await userA.client.rpc('claim_ai_temporary_request', {
  p_request_id: cancelConsumingId, p_requested_scopes: ['finance.expense_summary']
})
const revokeConsuming = await userA.client.rpc('cancel_ai_access_request', { p_request_id: cancelConsumingId })
const revokedContext = await userA.client.rpc('ai_context_scope', {
  p_scope: 'finance.expense_summary', p_from_date: '2026-01-01', p_to_date: '2026-12-25', p_request_id: cancelConsumingId
})
record('Cancellation revokes a consuming temporary permission before the next context read', !cancelConsumingConsent.error
  && !cancelConsumingClaim.error && cancelConsumingClaim.data?.[0] === 'finance.expense_summary'
  && !revokeConsuming.error && revokeConsuming.data === true && revokedContext.error?.code === '42501')

const cancelledRow = await userA.client.rpc('create_ai_access_request', {
  p_conversation_id: crypto.randomUUID(), p_requested_scopes: ['finance.expense_summary']
})
const cancelled = await userA.client.rpc('cancel_ai_access_request', { p_request_id: cancelledRow.data?.request_id })
const cancelledClaim = await userA.client.rpc('claim_ai_temporary_request', {
  p_request_id: cancelledRow.data?.request_id, p_requested_scopes: ['finance.expense_summary']
})
record('Cancelled request cannot authorize a temporary context claim', !cancelledRow.error && !cancelled.error
  && cancelled.data === true && !cancelledClaim.error && cancelledClaim.data.length === 0)

const functionUrl = new URL('/functions/v1/ai-gateway', endpoint).toString()
const noToken = await fetch(functionUrl, {
  method: 'POST',
  headers: { apikey: env.SUPABASE_ANON_KEY, 'content-type': 'application/json' },
  body: JSON.stringify({ conversationId: crypto.randomUUID(), messages: [{ role: 'user', content: 'Summarize my expenses' }] })
})
record('Local Edge Function rejects missing JWT', noToken.status === 401)

const { data: sessionData, error: sessionError } = await userA.client.auth.getSession()
if (sessionError || !sessionData.session?.access_token) throw new Error('Local session lookup failed; response details suppressed.')
const auditConversationId = crypto.randomUUID()
const auditMarker = `AUDIT_MARKER_${crypto.randomUUID()}`
const prepared = await fetch(functionUrl, {
  method: 'POST',
  headers: {
    apikey: env.SUPABASE_ANON_KEY,
    authorization: `Bearer ${sessionData.session.access_token}`,
    'content-type': 'application/json'
  },
  body: JSON.stringify({ conversationId: auditConversationId, messages: [{ role: 'user', content: `Summarize my expenses ${auditMarker}` }] })
})
const preparedBody = await prepared.json().catch(() => null)
record(`Local Edge Function requests consent before data access (HTTP ${prepared.status}; ${preparedBody?.status || preparedBody?.error || 'no status'})`,
  prepared.status === 202 && preparedBody?.status === 'consent_required' && preparedBody?.scopes?.[0] === 'finance.expense_summary')
if (prepared.status === 202 && preparedBody?.requestId) {
  const auditColumns = localSql("select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns where table_schema='public' and table_name='ai_context_audit'")
  const markerAbsent = localSql(`select (to_jsonb(a)::text not like '%${auditMarker}%')::text from public.ai_context_audit a where user_id='${userA.userId}' and request_id='${preparedBody.requestId}' order by audit_id desc limit 1`)
  record('Audit row contains metadata only and no message/context content', !auditColumns.includes('message')
    && !auditColumns.includes('context') && markerAbsent === 'true')

  const edgeConsent = await userA.client.rpc('respond_ai_access_request', {
    p_request_id: preparedBody.requestId,
    p_decision: 'approve',
    p_approved_scopes: ['finance.expense_summary'],
    p_consent_type: 'temporary'
  })
  if (edgeConsent.error || edgeConsent.data?.status !== 'approved') throw new Error('Concurrent Edge consent setup failed; response details suppressed.')
  const makeConcurrentEdgeRequest = () => fetch(functionUrl, {
    method: 'POST',
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      authorization: `Bearer ${sessionData.session.access_token}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      conversationId: auditConversationId,
      requestId: preparedBody.requestId,
      messages: [{ role: 'user', content: 'Summarize my expenses' }]
    })
  })
  const concurrentEdgeResults = await Promise.all([makeConcurrentEdgeRequest(), makeConcurrentEdgeRequest()])
  const concurrentEdgeStatuses = concurrentEdgeResults.map(result => result.status).sort((left, right) => left - right)
  const concurrentEdgeBodies = await Promise.all(concurrentEdgeResults.map(result => result.json().catch(() => null)))
  const edgeWinner = concurrentEdgeStatuses[0] === 200 && concurrentEdgeStatuses[1] === 409
    && concurrentEdgeBodies.some(body => body?.text === 'Mock provider response. No external AI service was contacted.')
  record('Concurrent Edge requests using one consent yield one response and one rejection', edgeWinner)
  const edgeReplay = await makeConcurrentEdgeRequest()
  record('Completed Edge consent cannot be replayed', edgeReplay.status === 409)

  const cancellationConversationId = crypto.randomUUID()
  const pendingEdgeRequest = await fetch(functionUrl, {
    method: 'POST',
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      authorization: `Bearer ${sessionData.session.access_token}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ conversationId: cancellationConversationId, messages: [{ role: 'user', content: 'Summarize my expenses' }] })
  })
  const pendingEdgeBody = await pendingEdgeRequest.json().catch(() => null)
  const cancelledEdgeRequest = await fetch(functionUrl, {
    method: 'POST',
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      authorization: `Bearer ${sessionData.session.access_token}`,
      'content-type': 'application/json'
    },
    body: JSON.stringify({ action: 'cancel', requestId: pendingEdgeBody?.requestId })
  })
  const cancellationBody = await cancelledEdgeRequest.json().catch(() => null)
  record('Local Edge Function cancellation closes a separate pending access request',
    pendingEdgeRequest.status === 202 && cancelledEdgeRequest.status === 200 && cancellationBody?.status === 'cancelled')
}

console.log(`Phase 6B localhost verification: ${results.length} checks, ${results.filter(item => item.passed).length} passed.`)
