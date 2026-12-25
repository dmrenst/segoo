import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createAiGatewayHandler } from '../supabase/functions/_shared/ai-gateway-handler.js'

const USER_A = '11111111-1111-4111-8111-111111111111'
const USER_B = '22222222-2222-4222-8222-222222222222'

function fixture(overrides = {}) {
  const calls = { authenticated: [], loaded: [], limited: [], provider: 0 }
  const deps = {
    authenticate: async token => {
      calls.authenticated.push(token)
      return token === 'valid-a' ? { id: USER_A } : null
    },
    loadAccess: async userId => {
      calls.loaded.push(userId)
      return { allowedModules: ['finance'], memoryAccessEnabled: true }
    },
    consumeRateLimit: async (userId, limit, seconds) => {
      calls.limited.push([userId, limit, seconds])
      return true
    },
    ...overrides
  }
  return { calls, handler: createAiGatewayHandler(deps) }
}

function request(body, token = 'valid-a', headers = {}) {
  return new Request('http://localhost/functions/v1/ai-gateway', {
    method: 'POST',
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  })
}

const financeContext = { modules: ['finance'], includeMemory: false }

test('rejects requests without authentication before loading preferences', async () => {
  const { handler, calls } = fixture()
  const response = await handler(request(financeContext, null))
  assert.equal(response.status, 401)
  assert.deepEqual(calls.loaded, [])
})

test('server preference lookup is scoped to authenticated User A, not a client supplied User B', async () => {
  const { handler, calls } = fixture()
  const response = await handler(request({ ...financeContext, userId: USER_B }))
  assert.equal(response.status, 400)
  assert.deepEqual(calls.loaded, [])
  const allowed = await handler(request(financeContext))
  assert.equal(allowed.status, 200)
  assert.deepEqual(calls.loaded, [USER_A])
  assert.notEqual(calls.loaded[0], USER_B)
})

test('denies a module absent from authoritative server preferences', async () => {
  const { handler } = fixture()
  const response = await handler(request({ modules: ['schedule'], includeMemory: false }))
  assert.equal(response.status, 403)
  assert.deepEqual(await response.json(), { error: 'module_access_denied' })
})

test('revoked server permission overrides any stale local client cache', async () => {
  const { handler, calls } = fixture({ loadAccess: async userId => { calls.loaded.push(userId); return { allowedModules: [], memoryAccessEnabled: false } } })
  const response = await handler(request({ modules: ['finance'], includeMemory: false }))
  assert.equal(response.status, 403)
  assert.deepEqual(calls.loaded, [USER_A])
})

test('fails closed when authoritative preferences cannot be loaded', async () => {
  const { handler } = fixture({ loadAccess: async () => { throw new Error('database unavailable') } })
  const response = await handler(request(financeContext))
  assert.equal(response.status, 503)
})

test('rejects expired or invalid sessions', async () => {
  const { handler } = fixture()
  const response = await handler(request(financeContext, 'expired-token'))
  assert.equal(response.status, 401)
})

test('rejects oversized payloads from both content-length and actual byte size', async () => {
  const { handler, calls } = fixture()
  const declared = await handler(request(financeContext, 'valid-a', { 'content-length': '9000' }))
  assert.equal(declared.status, 413)
  const large = await handler(request({ modules: ['finance'], includeMemory: false, padding: 'x'.repeat(9000) }))
  assert.equal(large.status, 413)
  assert.deepEqual(calls.loaded, [])
})

test('applies per-user rate limiting after server identity validation', async () => {
  const { handler, calls } = fixture({ consumeRateLimit: async (userId, limit, seconds) => {
    calls.limited.push([userId, limit, seconds])
    return false
  } })
  const response = await handler(request(financeContext))
  assert.equal(response.status, 429)
  assert.deepEqual(calls.limited, [[USER_A, 30, 60]])
  assert.deepEqual(calls.loaded, [])
})

test('rate limiter failures deny the request', async () => {
  const { handler } = fixture({ consumeRateLimit: async () => { throw new Error('storage unavailable') } })
  const response = await handler(request(financeContext))
  assert.equal(response.status, 503)
})

test('authorization response contains no personal context and makes no provider call', async () => {
  const { handler, calls } = fixture()
  const response = await handler(request(financeContext))
  const body = await response.json()
  assert.equal(response.status, 200)
  assert.deepEqual(body, { authorized: true, modules: ['finance'], memoryAccess: false })
  assert.equal(Object.hasOwn(body, 'context'), false)
  assert.equal(calls.provider, 0)
})

test('AI Memory permission remains separate from module access', async () => {
  const { handler } = fixture({ loadAccess: async () => ({ allowedModules: ['finance'], memoryAccessEnabled: false }) })
  const response = await handler(request({ modules: [], includeMemory: true }))
  assert.equal(response.status, 403)
  assert.deepEqual(await response.json(), { error: 'memory_access_denied' })
})

test('migration defines default-deny owner RLS and restricts rate-limit RPC to service role', async () => {
  const sql = await readFile(new URL('../supabase/migrations/0003_ai_access_security.sql', import.meta.url), 'utf8')
  assert.match(sql, /allowed_modules text\[\] not null default '\{\}'::text\[\]/i)
  assert.match(sql, /memory_access_enabled boolean not null default false/i)
  assert.match(sql, /using \(\(select auth\.uid\(\)\) = user_id\)/i)
  assert.match(sql, /v_user_id uuid := auth\.uid\(\)/i)
  assert.match(sql, /p_expected_updated_at is distinct from v_preferences\.updated_at/i)
  assert.match(sql, /grant execute on function public\.set_ai_access_preferences\(timestamptz, text\[\], boolean\)\s+to authenticated/i)
  assert.match(sql, /revoke all on public\.ai_request_limits from public, anon, authenticated/i)
  assert.match(sql, /grant execute on function public\.consume_ai_request_limit\(uuid, integer, integer\) to service_role/i)
})

test('compare-and-set conflicts use an explicit HTTP 409 status and avoid transient retry SQLSTATE', async () => {
  const sql = await readFile(new URL('../supabase/migrations/0004_ai_access_conflict_status.sql', import.meta.url), 'utf8')
  assert.match(sql, /raise sqlstate 'PT409' using message = 'AI access preferences changed on another device'/i)
  assert.doesNotMatch(sql, /errcode\s*=\s*'40001'/i)
})
