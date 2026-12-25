import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'

const envText = await readFile(new URL('../.env.phase5c.local', import.meta.url), 'utf8')
const env = Object.fromEntries(envText.split(/\r?\n/).filter(Boolean).map(line => {
  const separator = line.indexOf('=')
  return [line.slice(0, separator), line.slice(separator + 1)]
}))
const endpoint = new URL(env.SUPABASE_URL)
if (endpoint.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(endpoint.hostname) || endpoint.port !== '54321') {
  throw new Error('Log probe refuses a non-local endpoint.')
}

const signIn = await fetch(new URL('/auth/v1/token?grant_type=password', endpoint), {
  method: 'POST',
  headers: { apikey: env.SUPABASE_ANON_KEY, 'content-type': 'application/json' },
  body: JSON.stringify({ email: env.PHASE5C_USER_A_EMAIL, password: env.PHASE5C_USER_A_PASSWORD })
})
if (!signIn.ok) throw new Error('Local log-probe sign-in failed; response hidden.')
const session = await signIn.json()
const marker = `PHASE5C_LOG_SENTINEL_${crypto.randomUUID()}`
const probe = await fetch(new URL('/functions/v1/ai-gateway', endpoint), {
  method: 'POST',
  headers: {
    apikey: env.SUPABASE_ANON_KEY,
    authorization: `Bearer ${session.access_token}`,
    'content-type': 'application/json'
  },
  body: JSON.stringify({ modules: ['finance'], includeMemory: false, privateText: marker })
})
const logResult = spawnSync('docker.exe', ['logs', '--since', '5m', 'supabase_edge_runtime_segoo'], {
  encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, windowsHide: true
})
if (logResult.error || logResult.status !== 0) throw new Error('Edge runtime log scan failed; log contents hidden.')
const logs = `${logResult.stdout || ''}\n${logResult.stderr || ''}`
const tokenLogged = logs.includes(session.access_token)
const bodyLogged = logs.includes(marker)
const passed = probe.status === 400 && !tokenLogged && !bodyLogged
console.log(`PASS/FAIL | Unknown-field log probe | expected HTTP 400; token/body absent from Edge logs | actual HTTP ${probe.status}; token logged ${tokenLogged}; body logged ${bodyLogged}`)
if (!passed) process.exitCode = 1
