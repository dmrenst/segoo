import { readFile } from 'node:fs/promises'

const envText = await readFile(new URL('../.env.phase5c.local', import.meta.url), 'utf8')
const localEnv = Object.fromEntries(envText.split(/\r?\n/).filter(Boolean).map(line => {
  const separator = line.indexOf('=')
  return [line.slice(0, separator), line.slice(separator + 1)]
}))

const baseUrl = new URL(localEnv.SUPABASE_URL)
if (baseUrl.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(baseUrl.hostname) || baseUrl.port !== '54321') {
  throw new Error('Runtime verification refuses any non-local Supabase endpoint.')
}
if (!localEnv.SUPABASE_ANON_KEY || !localEnv.PHASE5C_USER_A_EMAIL || !localEnv.PHASE5C_USER_A_PASSWORD
  || !localEnv.PHASE5C_USER_B_EMAIL || !localEnv.PHASE5C_USER_B_PASSWORD) {
  throw new Error('Local test credentials are incomplete.')
}

const apiBase = baseUrl.toString().replace(/\/$/, '')
const functionUrl = `${apiBase}/functions/v1/ai-gateway`
const resultRows = []

async function call(path, { token, method = 'GET', body, headers = {} } = {}) {
  const requestHeaders = { apikey: localEnv.SUPABASE_ANON_KEY, ...headers }
  if (token) requestHeaders.authorization = `Bearer ${token}`
  if (body !== undefined) requestHeaders['content-type'] = 'application/json'
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: requestHeaders,
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {})
  })
  const text = await response.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = null }
  return { status: response.status, data }
}

function record(label, expected, actual, passed) {
  resultRows.push({ label, expected, actual, passed })
  const status = passed ? 'PASS' : 'FAIL'
  console.log(`${status} | ${label} | expected: ${expected} | actual: ${actual}`)
  if (!passed) throw new Error(`Runtime verification failed: ${label}`)
}

function requireHttp(label, response, predicate, expected) {
  record(label, expected, `HTTP ${response.status}`, predicate(response))
}

async function signIn(email, password) {
  const response = await call('/auth/v1/token?grant_type=password', {
    method: 'POST', body: { email, password }
  })
  if (response.status !== 200 || !response.data?.access_token || !response.data?.user?.id) {
    throw new Error('Local test user sign-in failed; response details suppressed.')
  }
  return { token: response.data.access_token, userId: response.data.user.id }
}

async function prefs(token, userId) {
  return call(`/rest/v1/ai_access_preferences?select=user_id,allowed_modules,memory_access_enabled,updated_at&user_id=eq.${encodeURIComponent(userId)}`, { token })
}

async function setPrefs(token, expectedUpdatedAt, allowedModules, memoryAccessEnabled) {
  return call('/rest/v1/rpc/set_ai_access_preferences', {
    token,
    method: 'POST',
    body: {
      p_expected_updated_at: expectedUpdatedAt,
      p_allowed_modules: allowedModules,
      p_memory_access_enabled: memoryAccessEnabled
    }
  })
}

function returnedRow(response) {
  return Array.isArray(response.data) ? response.data[0] : response.data
}

async function gateway(token, body) {
  const headers = { apikey: localEnv.SUPABASE_ANON_KEY, 'content-type': 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  const response = await fetch(functionUrl, { method: 'POST', headers, body: JSON.stringify(body) })
  const text = await response.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = null }
  return { status: response.status, data }
}

const missingAuth = await gateway(null, { modules: ['finance'], includeMemory: false })
requireHttp('Edge rejects request without token', missingAuth, value => value.status === 401, 'HTTP 401')

const invalidAuth = await gateway('invalid-local-test-token', { modules: ['finance'], includeMemory: false })
requireHttp('Edge rejects invalid token', invalidAuth, value => value.status === 401, 'HTTP 401')

const userA = await signIn(localEnv.PHASE5C_USER_A_EMAIL, localEnv.PHASE5C_USER_A_PASSWORD)
const userB = await signIn(localEnv.PHASE5C_USER_B_EMAIL, localEnv.PHASE5C_USER_B_PASSWORD)
record('Two local users have different Auth identities', 'two distinct UUIDs', 'two distinct UUIDs', userA.userId !== userB.userId)

const identityA = await call('/auth/v1/user', { token: userA.token })
const identityB = await call('/auth/v1/user', { token: userB.token })
record('User A token resolves only to User A', 'authenticated identity matches User A', identityA.status === 200 && identityA.data?.id === userA.userId ? 'matching identity' : 'mismatch', identityA.status === 200 && identityA.data?.id === userA.userId)
record('User B token resolves only to User B', 'authenticated identity matches User B', identityB.status === 200 && identityB.data?.id === userB.userId ? 'matching identity' : 'mismatch', identityB.status === 200 && identityB.data?.id === userB.userId)

let defaultA = await prefs(userA.token, userA.userId)
let defaultB = await prefs(userB.token, userB.userId)
if (defaultA.data?.[0] && (defaultA.data[0].allowed_modules.length || defaultA.data[0].memory_access_enabled)) {
  const resetA = await setPrefs(userA.token, defaultA.data[0].updated_at, [], false)
  record('Prepare User A test preference state using its own RPC', 'HTTP 200', `HTTP ${resetA.status}`, resetA.status === 200)
  defaultA = await prefs(userA.token, userA.userId)
}
if (defaultB.data?.[0] && (defaultB.data[0].allowed_modules.length || defaultB.data[0].memory_access_enabled)) {
  const resetB = await setPrefs(userB.token, defaultB.data[0].updated_at, [], false)
  record('Prepare User B test preference state using its own RPC', 'HTTP 200', `HTTP ${resetB.status}`, resetB.status === 200)
  defaultB = await prefs(userB.token, userB.userId)
}
record('New User A preferences default to no modules and no memory', 'empty row or deny-all', defaultA.data?.length ? '1 deny-all row' : '0 rows',
  defaultA.status === 200 && (!defaultA.data?.length || (defaultA.data[0].allowed_modules.length === 0 && !defaultA.data[0].memory_access_enabled)))
record('New User B preferences default to no modules and no memory', 'empty row or deny-all', defaultB.data?.length ? '1 deny-all row' : '0 rows',
  defaultB.status === 200 && (!defaultB.data?.length || (defaultB.data[0].allowed_modules.length === 0 && !defaultB.data[0].memory_access_enabled)))

const firstA = await setPrefs(userA.token, defaultA.data?.[0]?.updated_at ?? null, ['finance'], true)
record('User A can set own preference through auth.uid RPC', 'HTTP 200', `HTTP ${firstA.status}`, firstA.status === 200)
const firstB = await setPrefs(userB.token, defaultB.data?.[0]?.updated_at ?? null, ['schedule'], false)
record('User B can set own separate preference through auth.uid RPC', 'HTTP 200', `HTTP ${firstB.status}`, firstB.status === 200)

const staleVersion = returnedRow(firstA)?.updated_at
const freshA = await setPrefs(userA.token, staleVersion, ['finance'], true)
record('Compare-and-set accepts current version', 'HTTP 200', `HTTP ${freshA.status}`, freshA.status === 200)
const staleA = await setPrefs(userA.token, staleVersion, ['schedule'], false)
record('Compare-and-set rejects stale version as conflict', 'HTTP 409 / PT409', `HTTP ${staleA.status}, code ${staleA.data?.code || 'missing'}`,
  staleA.status === 409 && staleA.data?.code === 'PT409')

const crossRead = await prefs(userA.token, userB.userId)
record('User A cannot read User B preference row through RLS', 'zero visible rows', `${crossRead.data?.length ?? 'invalid response'} rows`,
  crossRead.status === 200 && Array.isArray(crossRead.data) && crossRead.data.length === 0)

const crossWrite = await call(`/rest/v1/ai_access_preferences?user_id=eq.${encodeURIComponent(userB.userId)}`, {
  token: userA.token, method: 'PATCH', body: { allowed_modules: [], memory_access_enabled: false }
})
record('User A cannot directly update User B preference row', 'non-2xx', `HTTP ${crossWrite.status}`, crossWrite.status >= 400)
const directWrite = await call('/rest/v1/ai_access_preferences', {
  token: userA.token, method: 'POST', body: { user_id: userB.userId, allowed_modules: [], memory_access_enabled: false }
})
record('Authenticated client cannot directly insert protected preference row', 'non-2xx', `HTTP ${directWrite.status}`, directWrite.status >= 400)
const directOwnUpdate = await call(`/rest/v1/ai_access_preferences?user_id=eq.${encodeURIComponent(userA.userId)}`, {
  token: userA.token, method: 'PATCH', body: { allowed_modules: [], memory_access_enabled: false }
})
record('Authenticated client cannot bypass the owner RPC with a direct table update', 'non-2xx', `HTTP ${directOwnUpdate.status}`, directOwnUpdate.status >= 400)

const userIdOverride = await call('/rest/v1/rpc/set_ai_access_preferences', {
  token: userA.token, method: 'POST', body: {
    p_user_id: userB.userId,
    p_expected_updated_at: null,
    p_allowed_modules: [],
    p_memory_access_enabled: false
  }
})
record('Preference RPC does not accept client-supplied owner ID', 'non-2xx', `HTTP ${userIdOverride.status}`, userIdOverride.status >= 400)
const checkB = await prefs(userB.token, userB.userId)
record('User B preference remains unchanged after User A attempts writes', "['schedule'], memory false",
  JSON.stringify(checkB.data?.[0] ? [checkB.data[0].allowed_modules, checkB.data[0].memory_access_enabled] : null),
  checkB.status === 200 && checkB.data?.[0]?.allowed_modules?.length === 1 && checkB.data[0].allowed_modules[0] === 'schedule' && checkB.data[0].memory_access_enabled === false)

const rateManipulation = await call('/rest/v1/rpc/consume_ai_request_limit', {
  token: userA.token, method: 'POST', body: { p_user_id: userB.userId, p_limit: 1000, p_window_seconds: 86400 }
})
record('Authenticated client cannot invoke or change rate-limit state', 'non-2xx', `HTTP ${rateManipulation.status}`, rateManipulation.status >= 400)

const unknownField = await gateway(userA.token, { modules: ['finance'], includeMemory: false, privateText: 'RUNTIME_LOG_SENTINEL' })
requireHttp('Edge rejects unknown request fields', unknownField, value => value.status === 400, 'HTTP 400')
const tooLarge = await gateway(userA.token, { modules: ['finance'], includeMemory: false, padding: 'x'.repeat(9000) })
requireHttp('Edge rejects requests larger than 8 KB', tooLarge, value => value.status === 413, 'HTTP 413')

const allowedFinance = await gateway(userA.token, { modules: ['finance'], includeMemory: false })
requireHttp('Latest server permission allows granted Finance module', allowedFinance, value => value.status === 200 && value.data?.authorized === true, 'HTTP 200 authorized')
const deniedSchedule = await gateway(userA.token, { modules: ['schedule'], includeMemory: false })
requireHttp('Latest server permission denies ungranted Schedule module', deniedSchedule, value => value.status === 403, 'HTTP 403')
const allowedMemory = await gateway(userA.token, { modules: [], includeMemory: true })
requireHttp('AI Memory permission is independent from module permissions', allowedMemory, value => value.status === 200 && value.data?.memoryAccess === true, 'HTTP 200 authorized')

const currentA = await prefs(userA.token, userA.userId)
const revokeA = await setPrefs(userA.token, currentA.data?.[0]?.updated_at, [], false)
record('User A revokes all AI permissions through RPC', 'HTTP 200', `HTTP ${revokeA.status}`, revokeA.status === 200)
const staleCacheAttempt = await gateway(userA.token, { modules: ['finance'], includeMemory: true })
requireHttp('Old client cache cannot restore revoked permission', staleCacheAttempt, value => value.status === 403, 'HTTP 403')

let rateStatuses = []
for (let attempt = 0; attempt < 27; attempt += 1) {
  const response = await gateway(userA.token, { modules: ['finance'], includeMemory: false })
  rateStatuses.push(response.status)
  if (response.status === 429) break
}
record('Rate limit allows exactly 30 User A requests in the window and rejects the next', '26 HTTP 403 then HTTP 429 after four earlier gateway calls',
  `${rateStatuses.filter(status => status === 403).length} HTTP 403, ${rateStatuses.filter(status => status === 429).length} HTTP 429`,
  rateStatuses.length === 27 && rateStatuses.slice(0, 26).every(status => status === 403) && rateStatuses[26] === 429)

const userBEdge = await gateway(userB.token, { modules: ['schedule'], includeMemory: false })
requireHttp('User B has an isolated rate limit and its own permitted module', userBEdge, value => value.status === 200 && value.data?.authorized === true, 'HTTP 200 authorized')

console.log(`Runtime verification summary: ${resultRows.length} checks, ${resultRows.filter(row => row.passed).length} passed.`)
