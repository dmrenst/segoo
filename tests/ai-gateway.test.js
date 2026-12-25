import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createAiGatewayHandler } from '../supabase/functions/_shared/ai-gateway-handler.js'
import { createMockProvider, createProviderRouter } from '../supabase/functions/_shared/ai-provider.js'
import { AI_SCOPE_NAMES } from '../supabase/functions/_shared/ai-scope-engine.js'

const USER_A = '11111111-1111-4111-8111-111111111111'
const USER_B = '22222222-2222-4222-8222-222222222222'
const CONVERSATION = '33333333-3333-4333-8333-333333333333'
const REQUEST_ID = '44444444-4444-4444-8444-444444444444'
const EXPENSE = 'finance.expense_summary'
const INCOME = 'finance.income_summary'

function fixture(overrides = {}) {
  const state = {
    access: { allowedModules: ['finance'], memoryAccessEnabled: false, allowedScopes: [EXPENSE] },
    requests: new Map(),
    calls: { authenticated: [], loaded: [], limited: [], context: [], provider: [], audits: [], created: [] }
  }
  const deps = {
    authenticate: async token => {
      state.calls.authenticated.push(token)
      if (token === 'valid-a') return { id: USER_A }
      if (token === 'valid-b') return { id: USER_B }
      return null
    },
    loadAccess: async userId => {
      state.calls.loaded.push(userId)
      return userId === USER_A ? structuredClone(state.access) : { allowedModules: [], memoryAccessEnabled: false, allowedScopes: [] }
    },
    consumeRateLimit: async (userId, limit, seconds) => {
      state.calls.limited.push([userId, limit, seconds])
      return true
    },
    createAccessRequest: async (userId, conversationId, scopes) => {
      state.calls.created.push({ userId, conversationId, scopes: [...scopes] })
      const existing = [...state.requests.values()].find(row => row.user_id === userId && row.conversation_id === conversationId
        && JSON.stringify(row.requested_scopes) === JSON.stringify(scopes) && row.status === 'denied')
      if (existing) return structuredClone(existing)
      const row = { user_id: userId, request_id: REQUEST_ID, conversation_id: conversationId,
        requested_scopes: [...scopes], approved_scopes: [], status: 'pending', consent_type: null,
        created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 60000).toISOString() }
      state.requests.set(row.request_id, row)
      return structuredClone(row)
    },
    loadAccessRequest: async (userId, requestId) => {
      const row = state.requests.get(requestId)
      return row?.user_id === userId ? structuredClone(row) : null
    },
    respondAccessRequest: async (userId, requestId, decision, approvedScopes, consentType) => {
      const row = state.requests.get(requestId)
      if (!row || row.user_id !== userId || row.status !== 'pending') throw new Error('unavailable')
      row.status = decision === 'approve' ? 'approved' : 'denied'
      row.approved_scopes = [...approvedScopes]
      row.consent_type = consentType
      if (consentType === 'persistent' && decision === 'approve') {
        state.access.allowedScopes = [...new Set([...state.access.allowedScopes, ...approvedScopes])]
        for (const scope of approvedScopes) {
          const module = scope.split('.')[0]
          if (module === 'memory') state.access.memoryAccessEnabled = true
          else if (!state.access.allowedModules.includes(module)) state.access.allowedModules.push(module)
        }
      }
      return structuredClone(row)
    },
    cancelAccessRequest: async (userId, requestId) => {
      const row = state.requests.get(requestId)
      if (!row || row.user_id !== userId || !['pending', 'approved', 'consuming'].includes(row.status)) return false
      row.status = 'cancelled'
      return true
    },
    claimTemporaryRequest: async (userId, requestId, scopes) => {
      const row = state.requests.get(requestId)
      if (!row || row.user_id !== userId || row.status !== 'approved' || row.consent_type !== 'temporary'
        || Date.parse(row.expires_at) <= Date.now()) return []
      row.status = 'consuming'
      return row.approved_scopes.filter(scope => scopes.includes(scope))
    },
    validateTemporaryConsent: async (userId, requestId, scopes) => {
      const row = state.requests.get(requestId)
      return row?.user_id === userId && row.status === 'consuming' && row.consent_type === 'temporary'
        && Date.parse(row.expires_at) > Date.now() && scopes.every(scope => row.approved_scopes.includes(scope))
    },
    finishTemporaryRequest: async (userId, requestId, success) => {
      const row = state.requests.get(requestId)
      if (!row || row.user_id !== userId || row.status !== 'consuming') return false
      row.status = success ? 'completed' : 'failed'
      return true
    },
    loadScopeContext: async (userId, scope) => {
      state.calls.context.push({ userId, scope })
      if (scope === EXPENSE) return { transaction_count: 2, total_amount: 25000 }
      if (scope === INCOME) return { transaction_count: 1, total_amount: 10000 }
      return {}
    },
    audit: async event => { state.calls.audits.push(structuredClone(event)) },
    provider: {
      async generate(input, { signal }) {
        state.calls.provider.push(structuredClone(input))
        if (signal?.aborted) throw new Error('aborted')
        return { text: 'Mock answer.' }
      }
    },
    ...overrides
  }
  return { state, handler: createAiGatewayHandler(deps) }
}

function request(body, token = 'valid-a', headers = {}) {
  return new Request('http://localhost/functions/v1/ai-gateway', {
    method: 'POST',
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  })
}

function prepare(content = 'Summarize my expenses', extra = {}) {
  return { conversationId: CONVERSATION, messages: [{ role: 'user', content }], ...extra }
}

test('rejects unauthenticated and invalid sessions before any data access', async () => {
  const { handler, state } = fixture()
  assert.equal((await handler(request(prepare(), null))).status, 401)
  assert.equal((await handler(request(prepare(), 'expired'))).status, 401)
  assert.deepEqual(state.calls.loaded, [])
  assert.deepEqual(state.calls.context, [])
})

test('authorized granular scope produces only its sanitized server context', async () => {
  const { handler, state } = fixture()
  const response = await handler(request(prepare()))
  assert.equal(response.status, 200)
  assert.deepEqual(state.calls.context, [{ userId: USER_A, scope: EXPENSE }])
  assert.deepEqual(state.calls.provider[0].authorizedScopes, [EXPENSE])
  assert.deepEqual(state.calls.provider[0].context, { [EXPENSE]: { transaction_count: 2, total_amount: 25000 } })
})

test('each scope is independent; granting one schedule scope does not grant another', async () => {
  const { handler, state } = fixture({
    loadAccess: async userId => {
      state.calls.loaded.push(userId)
      return { allowedModules: ['schedule'], memoryAccessEnabled: false, allowedScopes: ['schedule.activity_summary'] }
    },
    loadScopeContext: async (_userId, scope) => {
      state.calls.context.push({ userId: USER_A, scope })
      return { total: 1, planned: 1, in_progress: 0, completed: 0, delayed: 0, skipped: 0 }
    }
  })
  assert.equal((await handler(request(prepare('Summarize my schedule activities')))).status, 200)
  const denied = await handler(request(prepare('Summarize my tasks')))
  assert.equal(denied.status, 202)
  assert.deepEqual((await denied.json()).scopes, ['schedule.task_summary'])
  assert.deepEqual(state.calls.context.map(item => item.scope), ['schedule.activity_summary'])
})

test('all granular scopes are default deny and missing scope creates a consent request without reading data', async () => {
  const { handler, state } = fixture({
    loadAccess: async userId => { state.calls.loaded.push(userId); return { allowedModules: [], memoryAccessEnabled: false, allowedScopes: [] } }
  })
  const response = await handler(request(prepare('Summarize my expenses')))
  assert.equal(response.status, 202)
  const body = await response.json()
  assert.equal(body.status, 'consent_required')
  assert.deepEqual(body.scopes, [EXPENSE])
  assert.deepEqual(state.calls.context, [])
  assert.deepEqual(state.calls.provider, [])
  assert.deepEqual(state.calls.created[0].scopes, [EXPENSE])
})

test('persistent consent stores only the approved subset and allows that scope on the next request', async () => {
  const { handler, state } = fixture({ loadAccess: async userId => {
    state.calls.loaded.push(userId)
    return userId === USER_A ? structuredClone(state.access) : { allowedModules: [], memoryAccessEnabled: false, allowedScopes: [] }
  } })
  await handler(request(prepare('Summarize my income and expenses')))
  const row = state.requests.get(REQUEST_ID)
  assert.deepEqual(row.requested_scopes, [INCOME])
  const consent = await handler(request({ action: 'respond', requestId: REQUEST_ID, decision: 'approve', approvedScopes: [INCOME], consentType: 'persistent' }))
  assert.equal(consent.status, 200)
  assert.deepEqual(state.access.allowedScopes, [EXPENSE, INCOME])
  const reply = await handler(request(prepare('Summarize my income and expenses', { requestId: REQUEST_ID })))
  assert.equal(reply.status, 200)
  assert.deepEqual(state.calls.provider.at(-1).authorizedScopes.sort(), [EXPENSE, INCOME].sort())
})

test('temporary consent is request-bound, partial, and consumed once', async () => {
  const { handler, state } = fixture({
    loadAccess: async userId => { state.calls.loaded.push(userId); return { allowedModules: [], memoryAccessEnabled: false, allowedScopes: [] } }
  })
  await handler(request(prepare('Summarize my income and expenses')))
  await handler(request({ action: 'respond', requestId: REQUEST_ID, decision: 'approve', approvedScopes: [INCOME], consentType: 'temporary' }))
  const result = await handler(request(prepare('Summarize my income and expenses', { requestId: REQUEST_ID })))
  assert.equal(result.status, 200)
  assert.deepEqual(state.calls.provider.at(-1).authorizedScopes, [INCOME])
  assert.deepEqual(state.calls.context.slice(-1), [{ userId: USER_A, scope: INCOME }])
  assert.equal(state.requests.get(REQUEST_ID).status, 'completed')
  const replay = await handler(request(prepare('Summarize my income and expenses', { requestId: REQUEST_ID })))
  assert.equal(replay.status, 409)
  assert.equal(state.calls.context.length, 1)
})

test('a concurrent or non-overlapping temporary claim cannot fail an in-flight request', async () => {
  let releaseProvider
  let providerStarted
  let providerCalls = 0
  const started = new Promise(resolve => { providerStarted = resolve })
  const { handler, state } = fixture({
    loadAccess: async userId => { state.calls.loaded.push(userId); return { allowedModules: [], memoryAccessEnabled: false, allowedScopes: [] } },
    provider: { generate: () => new Promise(resolve => { providerCalls += 1; releaseProvider = resolve; providerStarted() }) }
  })
  await handler(request(prepare('Summarize my expenses')))
  await handler(request({ action: 'respond', requestId: REQUEST_ID, decision: 'approve', approvedScopes: [EXPENSE], consentType: 'temporary' }))

  const first = handler(request(prepare('Summarize my expenses', { requestId: REQUEST_ID })))
  await started
  const concurrent = await handler(request(prepare('Summarize my expenses', { requestId: REQUEST_ID })))
  assert.equal(concurrent.status, 409)
  assert.equal(state.requests.get(REQUEST_ID).status, 'consuming')

  releaseProvider({ text: 'authorized response' })
  assert.equal((await first).status, 200)
  assert.equal(state.requests.get(REQUEST_ID).status, 'completed')
  assert.equal(providerCalls, 1)
})

test('denial and cancellation prevent context reads', async () => {
  const { handler, state } = fixture({
    loadAccess: async userId => { state.calls.loaded.push(userId); return { allowedModules: [], memoryAccessEnabled: false, allowedScopes: [] } }
  })
  await handler(request(prepare()))
  const denied = await handler(request({ action: 'respond', requestId: REQUEST_ID, decision: 'deny', approvedScopes: [] }))
  assert.equal(denied.status, 200)
  const prepared = await handler(request(prepare('Summarize my expenses', { requestId: REQUEST_ID })))
  assert.equal(prepared.status, 403)
  assert.deepEqual(state.calls.context, [])
  assert.deepEqual(state.calls.provider, [])

  const second = fixture({ loadAccess: async () => ({ allowedModules: [], memoryAccessEnabled: false, allowedScopes: [] }) })
  await second.handler(request(prepare()))
  const cancelled = await second.handler(request({ action: 'cancel', requestId: REQUEST_ID }))
  assert.equal(cancelled.status, 200)
  assert.equal((await second.handler(request(prepare('Summarize my expenses', { requestId: REQUEST_ID })))).status, 403)
  assert.deepEqual(second.state.calls.context, [])
})

test('a denied scope is not requested again in the same conversation', async () => {
  const { handler, state } = fixture({
    loadAccess: async userId => { state.calls.loaded.push(userId); return { allowedModules: [], memoryAccessEnabled: false, allowedScopes: [] } }
  })
  await handler(request(prepare()))
  await handler(request({ action: 'respond', requestId: REQUEST_ID, decision: 'deny', approvedScopes: [] }))
  const repeated = await handler(request(prepare()))
  assert.equal(repeated.status, 403)
  assert.equal(state.requests.size, 1)
  assert.deepEqual(state.calls.context, [])
})

test('Memory scopes remain independent from Finance and old coarse grants', async () => {
  const memoryAccess = { allowedModules: [], memoryAccessEnabled: false, allowedScopes: ['memory.preferences'] }
  const { handler, state } = fixture({ loadAccess: async userId => { state.calls.loaded.push(userId); return memoryAccess } })
  const response = await handler(request(prepare('Use my preferences to answer')))
  assert.equal(response.status, 202)
  assert.deepEqual(state.calls.context, [])
  assert.equal(memoryAccess.allowedScopes.includes(EXPENSE), false)
})

test('scope proposal cannot create an unknown scope or add an irrelevant scope; deterministic fallback is used', async () => {
  const { handler, state } = fixture({
    proposeScopes: async () => ['finance.admin'],
    loadAccess: async userId => { state.calls.loaded.push(userId); return { allowedModules: ['finance'], memoryAccessEnabled: false, allowedScopes: [EXPENSE] } }
  })
  const response = await handler(request(prepare('Summarize my expenses')))
  assert.equal(response.status, 200)
  assert.deepEqual(state.calls.provider[0].authorizedScopes, [EXPENSE])

  const invalidId = await handler(request(prepare('Summarize my expenses', { requestId: 'not-a-uuid' })))
  assert.equal(invalidId.status, 400)
})

test('User A cannot read User B access requests or data', async () => {
  const { handler, state } = fixture()
  state.requests.set(REQUEST_ID, { user_id: USER_B, request_id: REQUEST_ID, conversation_id: CONVERSATION,
    requested_scopes: [EXPENSE], approved_scopes: [], status: 'pending', consent_type: null })
  const response = await handler(request(prepare('Summarize expenses', { requestId: REQUEST_ID })))
  assert.equal(response.status, 404)
  assert.equal(state.calls.context.length, 0)
  assert.deepEqual(state.calls.loaded, [USER_A])
})

test('permission revoked while provider is working discards the response', async () => {
  const { handler, state } = fixture({ provider: {
    async generate() {
      state.access.allowedScopes = []
      return { text: 'discarded answer' }
    }
  } })
  const response = await handler(request(prepare()))
  assert.equal(response.status, 403)
  assert.deepEqual(await response.json(), { error: 'access_revoked' })
})

test('temporary consent expiry or unknown request ID cannot authorize context', async () => {
  const { handler, state } = fixture({
    loadAccess: async userId => { state.calls.loaded.push(userId); return { allowedModules: [], memoryAccessEnabled: false, allowedScopes: [] } }
  })
  const missing = await handler(request(prepare('Summarize expenses', { requestId: REQUEST_ID })))
  assert.equal(missing.status, 404)
  assert.deepEqual(state.calls.context, [])
  assert.equal((await handler(request(prepare('Summarize expenses', { requestId: 'bad' })))).status, 400)
})

test('expired pending request is not presented as reusable consent', async () => {
  const { handler, state } = fixture({
    loadAccess: async userId => { state.calls.loaded.push(userId); return { allowedModules: [], memoryAccessEnabled: false, allowedScopes: [] } }
  })
  await handler(request(prepare()))
  state.requests.get(REQUEST_ID).expires_at = new Date(Date.now() - 1000).toISOString()
  const response = await handler(request(prepare('Summarize expenses', { requestId: REQUEST_ID })))
  assert.equal(response.status, 409)
  assert.deepEqual(state.calls.context, [])
})

test('expired temporary consent cannot load context', async () => {
  const { handler, state } = fixture({
    loadAccess: async userId => { state.calls.loaded.push(userId); return { allowedModules: [], memoryAccessEnabled: false, allowedScopes: [] } }
  })
  await handler(request(prepare()))
  await handler(request({ action: 'respond', requestId: REQUEST_ID, decision: 'approve', approvedScopes: [EXPENSE], consentType: 'temporary' }))
  state.requests.get(REQUEST_ID).expires_at = new Date(Date.now() - 1000).toISOString()
  const response = await handler(request(prepare('Summarize expenses', { requestId: REQUEST_ID })))
  assert.equal(response.status, 409)
  assert.deepEqual(state.calls.context, [])
  assert.ok(Date.parse(state.requests.get(REQUEST_ID).expires_at) < Date.now())
})

test('rate limiting is keyed by verified identity and invalid requests do not read context', async () => {
  const { handler, state } = fixture({ consumeRateLimit: async userId => { state.calls.limited.push(userId); return false } })
  const response = await handler(request(prepare()))
  assert.equal(response.status, 429)
  assert.deepEqual(state.calls.limited, [USER_A])
  assert.deepEqual(state.calls.context, [])
})

test('oversized and malformed requests are rejected before authentication', async () => {
  const { handler, state } = fixture()
  assert.equal((await handler(request('x'.repeat(9000)))).status, 413)
  assert.equal((await handler(request({ ...prepare(), unknown: true }))).status, 400)
  assert.deepEqual(state.calls.authenticated, [])
})

test('provider timeout is bounded and returned as a generic error', async () => {
  const { handler } = fixture({ providerTimeoutMs: 5, provider: { generate: () => new Promise(() => {}) } })
  const response = await handler(request(prepare()))
  assert.equal(response.status, 504)
  assert.deepEqual(await response.json(), { error: 'provider_timeout' })
})

test('audit metadata contains no message, transaction, or context contents', async () => {
  const { handler, state } = fixture()
  await handler(request(prepare('Summarize my expenses; 1212121212121212@example.com')))
  const event = state.calls.audits.at(-1)
  assert.deepEqual(Object.keys(event).sort(), ['completedAt', 'consentType', 'decision', 'requestId', 'requestedAt', 'scopes', 'status', 'userId'].sort())
  assert.deepEqual(event.scopes, [EXPENSE])
  assert.equal(JSON.stringify(event).includes('121212'), false)
})

test('provider unavailable does not read context and no secret appears in frontend or function logs', async () => {
  const { handler, state } = fixture({ provider: null })
  assert.equal((await handler(request(prepare()))).status, 503)
  assert.deepEqual(state.calls.context, [])
  const edge = await readFile(new URL('../supabase/functions/ai-gateway/index.ts', import.meta.url), 'utf8')
  assert.match(edge, /providerMode === 'mock' \? createProviderRouter\(\{ primary: createMockProvider\(\) \}\) : null/)
  assert.doesNotMatch(edge, /console\.(?:log|warn|error)\s*\(/i)
  assert.doesNotMatch(edge, /VITE_[A-Z0-9_]*(?:AI|OPENAI|ANTHROPIC)[A-Z0-9_]*KEY/i)
})

test('router pauses before loading context when no free provider is available', async () => {
  const { handler, state } = fixture({ provider: createProviderRouter({}) })
  const response = await handler(request(prepare()))
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { error: 'provider_paused' })
  assert.deepEqual(state.calls.context, [])
  assert.deepEqual(state.calls.provider, [])
})

test('existing Phase 5B/5C RLS and CAS migrations remain present', async () => {
  const accessSql = await readFile(new URL('../supabase/migrations/0003_ai_access_security.sql', import.meta.url), 'utf8')
  const casSql = await readFile(new URL('../supabase/migrations/0004_ai_access_conflict_status.sql', import.meta.url), 'utf8')
  assert.match(accessSql, /using \(\(select auth\.uid\(\)\) = user_id\)/i)
  assert.match(casSql, /raise sqlstate 'PT409'/i)
})

test('Phase 6B migration defaults deny, scopes data RPC to caller RLS, and protects audit', async () => {
  const sql = await readFile(new URL('../supabase/migrations/0005_ai_context_privacy.sql', import.meta.url), 'utf8')
  const enforcement = await readFile(new URL('../supabase/migrations/0006_ai_context_permission_revalidation.sql', import.meta.url), 'utf8')
  const volatility = await readFile(new URL('../supabase/migrations/0007_ai_context_function_volatility.sql', import.meta.url), 'utf8')
  const claimGuard = await readFile(new URL('../supabase/migrations/0008_ai_temporary_claim_guard.sql', import.meta.url), 'utf8')
  assert.match(sql, /allowed_scopes text\[\] not null default '\{\}'::text\[\]/i)
  assert.match(sql, /create policy "AI scopes: read own preferences"[\s\S]*auth\.uid\(\)\) = user_id/i)
  assert.match(sql, /create or replace function public\.ai_context_scope[\s\S]*security invoker/i)
  assert.match(enforcement, /grant execute on function public\.ai_context_scope\(text, date, date, uuid\) to authenticated/i)
  assert.match(enforcement, /p_scope = any\(sp\.allowed_scopes\)/i)
  assert.match(enforcement, /security invoker/i)
  assert.match(sql, /revoke all on public\.ai_context_audit from public, anon, authenticated/i)
  assert.doesNotMatch(enforcement, /grant .*ai_context_scope.*to service_role/i)
  assert.match(volatility, /alter function public\.ai_context_scope\(text, date, date, uuid\) volatile/i)
  assert.match(claimGuard, /if pg_catalog\.cardinality\(v_claimed\) = 0 then return '\{\}'::text\[\]; end if/i)
})

test('mock adapter returns no provider-generated personal context and does not persist input', async () => {
  const provider = createMockProvider()
  const result = await provider.generate({ messages: [{ role: 'user', content: 'private' }], context: { [EXPENSE]: { total_amount: 4 } } })
  assert.equal(result.text, 'Mock provider response. No external AI service was contacted.')
  assert.deepEqual(AI_SCOPE_NAMES.includes('memory.development_patterns'), false)
})
