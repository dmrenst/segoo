import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createAiGatewayHandler } from '../supabase/functions/_shared/ai-gateway-handler.js'
import { createMockProvider } from '../supabase/functions/_shared/ai-provider.js'

const USER_A = '11111111-1111-4111-8111-111111111111'
const USER_B = '22222222-2222-4222-8222-222222222222'

function fixture(overrides = {}) {
  const calls = { authenticated: [], loaded: [], limited: [], provider: [] }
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
    provider: {
      async generate(input) {
        calls.provider.push(input)
        return { text: 'Mock answer.' }
      }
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

const message = [{ role: 'user', content: 'Help me plan my week.' }]
const financeContext = { modules: ['finance'], includeMemory: false, messages: message }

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
  assert.deepEqual(calls.loaded, [USER_A, USER_A])
  assert.notEqual(calls.loaded[0], USER_B)
})

test('denies a module absent from authoritative server preferences', async () => {
  const { handler } = fixture()
  const response = await handler(request({ modules: ['schedule'], includeMemory: false, messages: message }))
  assert.equal(response.status, 403)
  assert.deepEqual(await response.json(), { error: 'module_access_denied' })
})

test('revoked server permission overrides any stale local client cache', async () => {
  const { handler, calls } = fixture({ loadAccess: async userId => { calls.loaded.push(userId); return { allowedModules: [], memoryAccessEnabled: false } } })
  const response = await handler(request(financeContext))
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

test('authorized request reaches provider with bounded chat and server-approved scopes only', async () => {
  const { handler, calls } = fixture()
  const response = await handler(request(financeContext))
  const body = await response.json()
  assert.equal(response.status, 200)
  assert.deepEqual(body, { text: 'Mock answer.' })
  assert.deepEqual(calls.provider[0], {
    messages: message,
    authorizedScopes: { modules: ['finance'], memory: false }
  })
  assert.equal(Object.hasOwn(calls.provider[0], 'context'), false)
})

test('AI Memory permission remains separate from module access', async () => {
  const { handler } = fixture({ loadAccess: async () => ({ allowedModules: ['finance'], memoryAccessEnabled: false }) })
  const response = await handler(request({ modules: [], includeMemory: true, messages: message }))
  assert.equal(response.status, 403)
  assert.deepEqual(await response.json(), { error: 'memory_access_denied' })
})

test('a permission revoked while provider work is pending causes the result to be discarded', async () => {
  let allowed = true
  let providerInput
  let signalProviderStarted
  const providerStarted = new Promise(resolve => { signalProviderStarted = resolve })
  let releaseProvider
  const providerRelease = new Promise(resolve => { releaseProvider = resolve })
  const { handler } = fixture({
    loadAccess: async () => ({ allowedModules: allowed ? ['finance'] : [], memoryAccessEnabled: allowed }),
    provider: { async generate(input) { providerInput = input; signalProviderStarted(); await providerRelease; return { text: 'Should be discarded.' } } }
  })
  const responsePromise = handler(request(financeContext))
  await providerStarted
  allowed = false
  releaseProvider()
  const response = await responsePromise
  assert.equal(response.status, 403)
  assert.deepEqual(await response.json(), { error: 'module_access_denied' })
  assert.deepEqual(providerInput.authorizedScopes, { modules: ['finance'], memory: false })
})

test('provider timeout aborts the provider request and returns a generic timeout', async () => {
  let aborted = false
  const { handler } = fixture({ providerTimeoutMs: 5, provider: { generate: (_input, { signal }) => new Promise(resolve => signal.addEventListener('abort', () => { aborted = true; resolve({ text: 'late response' }) })) } })
  const response = await handler(request(financeContext))
  assert.equal(response.status, 504)
  assert.deepEqual(await response.json(), { error: 'provider_timeout' })
  assert.equal(aborted, true)
})

test('provider errors do not expose provider error details', async () => {
  const { handler } = fixture({ provider: { async generate() { throw new Error('secret prompt and API key') } } })
  const response = await handler(request(financeContext))
  assert.equal(response.status, 502)
  assert.deepEqual(await response.json(), { error: 'provider_error' })
})

test('invalid message fields, long messages, and excessive history are rejected before authentication', async () => {
  const { handler, calls } = fixture()
  const unknown = await handler(request({ ...financeContext, messages: [{ role: 'user', content: 'Hello', system: true }] }))
  const long = await handler(request({ ...financeContext, messages: [{ role: 'user', content: 'x'.repeat(3001) }] }))
  const tooMany = await handler(request({ ...financeContext, messages: Array.from({ length: 13 }, () => ({ role: 'user', content: 'x' })) }))
  assert.equal(unknown.status, 400)
  assert.equal(long.status, 400)
  assert.equal(tooMany.status, 400)
  assert.equal(calls.authenticated.length, 0)
})

test('non-JSON payloads are rejected before authentication', async () => {
  const { handler, calls } = fixture()
  const response = await handler(new Request('http://localhost/functions/v1/ai-gateway', {
    method: 'POST',
    headers: { authorization: 'Bearer valid-a', 'content-type': 'text/plain' },
    body: 'private content'
  }))
  assert.equal(response.status, 415)
  assert.equal(calls.authenticated.length, 0)
})

test('module or Memory payloads supplied by a client are rejected and never reach provider', async () => {
  const { handler, calls } = fixture()
  const response = await handler(request({ ...financeContext, context: { schedule: ['private'] }, memory: ['private'] }))
  assert.equal(response.status, 400)
  assert.deepEqual(calls.provider, [])
})

test('Memory is not marked for provider dispatch when Memory access is disabled', async () => {
  const { handler, calls } = fixture({ loadAccess: async () => ({ allowedModules: [], memoryAccessEnabled: false }) })
  const response = await handler(request({ modules: [], includeMemory: true, messages: message }))
  assert.equal(response.status, 403)
  assert.deepEqual(calls.provider, [])
})

test('provider response is bounded and malformed provider output is rejected', async () => {
  const { handler } = fixture({ provider: { async generate() { return { text: 'x'.repeat(12001) } } } })
  const response = await handler(request(financeContext))
  assert.equal(response.status, 502)
  assert.deepEqual(await response.json(), { error: 'provider_invalid_response' })
})

test('mock provider is deterministic and performs no external request', async () => {
  const mock = createMockProvider()
  assert.deepEqual(await mock.generate({ messages: message }), {
    text: 'Mock provider response. No external AI service was contacted.'
  })
})

test('unconfigured provider fails closed without returning a mock success', async () => {
  const { handler } = fixture({ provider: null })
  const response = await handler(request(financeContext))
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { error: 'provider_unavailable' })
})

test('Edge Function selects only mock mode and contains no frontend provider key', async () => {
  const edge = await readFile(new URL('../supabase/functions/ai-gateway/index.ts', import.meta.url), 'utf8')
  const frontendFiles = await Promise.all([
    readFile(new URL('../src/lib/ai-data.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/lib/ai-domain.js', import.meta.url), 'utf8')
  ])
  assert.match(edge, /providerMode === 'mock' \? createMockProvider\(\) : null/)
  assert.doesNotMatch(edge, /VITE_[A-Z0-9_]*(?:AI|OPENAI|ANTHROPIC)[A-Z0-9_]*KEY/i)
  assert.doesNotMatch(edge, /console\.(?:log|warn|error)\s*\(/i)
  assert.ok(frontendFiles.every(source => !/VITE_[A-Z0-9_]*(?:AI|OPENAI|ANTHROPIC)[A-Z0-9_]*KEY/i.test(source)))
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
