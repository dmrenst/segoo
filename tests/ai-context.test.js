import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AI_SCOPE_NAMES, AI_SCOPE_REGISTRY, buildAiContext, filterScopeContext,
  inferScopesDeterministically, validateScopeProposal
} from '../supabase/functions/_shared/ai-scope-engine.js'
import { createProviderRouter } from '../supabase/functions/_shared/ai-provider.js'

test('registry contains only implemented scopes and defaults do not grant access', () => {
  assert.equal(AI_SCOPE_NAMES.length, 16)
  assert.equal(Object.hasOwn(AI_SCOPE_REGISTRY, 'memory.development_patterns'), false)
  assert.equal(AI_SCOPE_REGISTRY['memory.preferences'].memory, true)
  assert.equal(AI_SCOPE_REGISTRY['finance.expense_summary'].module, 'finance')
})

test('scope inference is deterministic and does not invent scopes', () => {
  assert.deepEqual(inferScopesDeterministically('Compare my income and expenses by month'), [
    'finance.income_summary', 'finance.expense_summary', 'finance.trend_summary'
  ])
  assert.deepEqual(inferScopesDeterministically('Tell me a general joke'), [])
})

test('model proposals must be registered, unique, and relevant to deterministic intent', () => {
  const relevant = inferScopesDeterministically('Summarize my expenses')
  assert.deepEqual(validateScopeProposal(['finance.expense_summary'], relevant), { valid: true, scopes: ['finance.expense_summary'] })
  assert.equal(validateScopeProposal(['finance.admin'], relevant).valid, false)
  assert.equal(validateScopeProposal(['schedule.task_summary'], relevant).valid, false)
  assert.equal(validateScopeProposal(['finance.expense_summary', 'finance.expense_summary'], relevant).valid, false)
})

test('context builder queries exactly the server-authorized scope list', async () => {
  const loaded = []
  const context = await buildAiContext(['finance.expense_summary'], async scope => {
    loaded.push(scope)
    return { transaction_count: 3, total_amount: 40000 }
  })
  assert.deepEqual(loaded, ['finance.expense_summary'])
  assert.deepEqual(context, { 'finance.expense_summary': { transaction_count: 3, total_amount: 40000 } })
  await assert.rejects(() => buildAiContext(['finance.admin'], async () => { throw new Error('must not run') }), /Invalid authorized scope/)
})

test('privacy filter rejects fields outside an aggregate scope', () => {
  assert.throws(() => filterScopeContext('finance.expense_summary', {
    transaction_count: 1, total_amount: 1000, note: 'private'
  }), /outside its approved scope/)
  assert.throws(() => filterScopeContext('finance.expense_summary', {
    transaction_count: -1, total_amount: 1000
  }), /Invalid aggregated context field/)
})

test('category and trend filters accept only bounded summaries', () => {
  assert.deepEqual(filterScopeContext('finance.category_summary', [
    { bucket: 'food', kind: 'expense', transaction_count: 2, total_amount: 3000 }
  ]), [{ bucket: 'food', kind: 'expense', transaction_count: 2, total_amount: 3000 }])
  assert.throws(() => filterScopeContext('finance.category_summary', [
    { bucket: 'food', kind: 'expense', transaction_count: 2, total_amount: 3000, category_name: 'private' }
  ]), /outside its approved scope/)
  assert.throws(() => filterScopeContext('finance.trend_summary', Array.from({ length: 7 }, () => ({ month: '2026-01', income: 0, expense: 0 }))), /Invalid trend context/)
})

test('Memory scope enforces kind, size, and removes direct identifiers', () => {
  const item = { kind: 'preference', content: 'Saya suka rencana ringkas; email saya a@example.com', updated_at: '2026-12-01T00:00:00.000Z' }
  const filtered = filterScopeContext('memory.preferences', [item])
  assert.equal(filtered[0].content.includes('a@example.com'), false)
  assert.match(filtered[0].content, /\[redacted\]/)
  assert.throws(() => filterScopeContext('memory.preferences', [{ ...item, kind: 'habit' }]), /does not match its scope/)
  assert.throws(() => filterScopeContext('memory.preferences', [{ ...item, content: 'password: hidden' }]), /Sensitive Memory/)
  assert.throws(() => filterScopeContext('memory.preferences', [{ ...item, content: 'access_token: hidden-token' }]), /Sensitive Memory/)
  assert.throws(() => filterScopeContext('memory.preferences', [{ ...item, content: 'Kartu saya 4111 1111 1111 1111' }]), /Sensitive Memory/)
  assert.throws(() => filterScopeContext('memory.preferences', [{ ...item, content: 'IBAN GB82 WEST 1234 5698 7654 32' }]), /Sensitive Memory/)
})

test('context size limit fails closed', () => {
  const large = Array.from({ length: 20 }, (_, index) => ({
    kind: 'preference', content: `Item ${index} ${'x'.repeat(690)}`, updated_at: '2026-12-01T00:00:00.000Z'
  }))
  assert.throws(() => filterScopeContext('memory.preferences', large), /size limit/)
})

test('provider router chooses only declared free adapters and pauses instead of using paid adapters', async () => {
  let paidCalls = 0
  const paid = { name: 'paid', costClass: 'paid', async generate() { paidCalls += 1; return { text: 'paid' } } }
  const paused = createProviderRouter({ primary: paid })
  await assert.rejects(() => paused.generate({}), error => error.code === 'provider_paused')
  assert.equal(paidCalls, 0)

  const freeAlternative = { name: 'free-alternative', costClass: 'free', async isAvailable() { return true }, async generate() { return { text: 'free' } } }
  const routed = createProviderRouter({ primary: { costClass: 'free', async isAvailable() { return false }, async generate() { throw new Error('unavailable') } }, alternative: freeAlternative })
  assert.deepEqual(await routed.generate({}), { text: 'free' })
})
