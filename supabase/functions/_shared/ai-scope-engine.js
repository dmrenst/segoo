export const AI_SCOPE_REGISTRY = Object.freeze({
  'schedule.task_summary': Object.freeze({ module: 'schedule', memory: false }),
  'schedule.completion_stats': Object.freeze({ module: 'schedule', memory: false }),
  'schedule.deadline_summary': Object.freeze({ module: 'schedule', memory: false }),
  'schedule.duration_summary': Object.freeze({ module: 'schedule', memory: false }),
  'schedule.activity_summary': Object.freeze({ module: 'schedule', memory: false }),
  'finance.income_summary': Object.freeze({ module: 'finance', memory: false }),
  'finance.expense_summary': Object.freeze({ module: 'finance', memory: false }),
  'finance.balance_summary': Object.freeze({ module: 'finance', memory: false }),
  'finance.category_summary': Object.freeze({ module: 'finance', memory: false }),
  'finance.trend_summary': Object.freeze({ module: 'finance', memory: false }),
  'saving.goal_summary': Object.freeze({ module: 'saving', memory: false }),
  'saving.goal_progress': Object.freeze({ module: 'saving', memory: false }),
  'saving.allocation_summary': Object.freeze({ module: 'saving', memory: false }),
  'memory.preferences': Object.freeze({ module: 'memory', memory: true }),
  'memory.goals': Object.freeze({ module: 'memory', memory: true }),
  'memory.habits': Object.freeze({ module: 'memory', memory: true })
})

export const AI_SCOPE_NAMES = Object.freeze(Object.keys(AI_SCOPE_REGISTRY))
export const MAX_CONTEXT_BYTES = 12000
const MAX_MEMORY_ITEMS = 20
const MAX_MEMORY_CHARS = 700

const SCOPE_RULES = Object.freeze([
  ['schedule.task_summary', /\b(task|tasks|tugas)\b/i],
  ['schedule.completion_stats', /\b(selesai|diselesaikan|completion|progress aktivitas|kemajuan aktivitas)\b/i],
  ['schedule.deadline_summary', /\b(deadline|tenggat|jatuh tempo)\b/i],
  ['schedule.duration_summary', /\b(durasi|lama waktu|waktu yang digunakan)\b/i],
  ['schedule.activity_summary', /\b(jadwal|aktivitas|kegiatan|schedule|activities?|rutinitas harian)\b/i],
  ['finance.income_summary', /\b(pemasukan|pendapatan|incomes?)\b/i],
  ['finance.expense_summary', /\b(pengeluaran|belanja|biaya|expenses?)\b/i],
  ['finance.balance_summary', /\b(saldo|balance|kondisi keuangan)\b/i],
  ['finance.category_summary', /\b(kategori (?:pengeluaran|pemasukan|keuangan)|rincian kategori)\b/i],
  ['finance.trend_summary', /\b(tren|trend|per bulan|per month|by month|monthly|bulanan|dari bulan ke bulan)\b/i],
  ['saving.goal_progress', /\b(progres tabungan|kemajuan tabungan|perkembangan tabungan)\b/i],
  ['saving.allocation_summary', /\b(alokasi tabungan|riwayat menabung|penarikan tabungan)\b/i],
  ['saving.goal_summary', /\b(tujuan tabungan|target tabungan|tujuan saving)\b/i],
  ['memory.preferences', /\b(preferensi(?: saya)?|preferences?(?: saya)?|hal yang saya suka)\b/i],
  ['memory.goals', /\b(tujuan hidup|goal pribadi|target pengembangan diri)\b/i],
  ['memory.habits', /\b(kebiasaan(?: saya)?|habit(?: saya)?)\b/i]
])

export function inferScopesDeterministically(message) {
  if (typeof message !== 'string') return []
  return SCOPE_RULES.filter(([, pattern]) => pattern.test(message)).map(([scope]) => scope)
}

export function validateScopeProposal(proposal, relevantScopes) {
  if (!Array.isArray(proposal) || proposal.some(scope => typeof scope !== 'string' || !Object.hasOwn(AI_SCOPE_REGISTRY, scope))) {
    return { valid: false, scopes: [] }
  }
  if (new Set(proposal).size !== proposal.length || proposal.some(scope => !relevantScopes.includes(scope))) {
    return { valid: false, scopes: [] }
  }
  return { valid: true, scopes: [...proposal] }
}

function safeInteger(value, key) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`Invalid aggregated context field: ${key}`)
  }
}

function exactObject(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid context shape.')
  if (Object.keys(value).some(key => !keys.includes(key))) throw new TypeError('Context contains a field outside its approved scope.')
}

const OBJECT_SCHEMAS = Object.freeze({
  'schedule.task_summary': ['task_count', 'open_count', 'completed_count', 'high_priority_open_count'],
  'schedule.completion_stats': ['tasks_total', 'tasks_completed', 'activities_total', 'activities_completed', 'activities_delayed', 'activities_skipped'],
  'schedule.deadline_summary': ['overdue', 'due_in_7_days', 'due_in_30_days'],
  'schedule.duration_summary': ['open_estimated_minutes', 'actual_minutes'],
  'schedule.activity_summary': ['total', 'planned', 'in_progress', 'completed', 'delayed', 'skipped'],
  'finance.income_summary': ['transaction_count', 'total_amount'],
  'finance.expense_summary': ['transaction_count', 'total_amount'],
  'finance.balance_summary': ['wallet_balance_total'],
  'saving.goal_summary': ['goal_count', 'active_goal_count', 'target_total'],
  'saving.goal_progress': ['goal_count', 'target_total', 'current_total', 'progress_percent'],
  'saving.allocation_summary': ['contribution_count', 'contribution_total', 'withdrawal_count', 'withdrawal_total', 'internal_total', 'external_total']
})

function filterMemory(scope, rows) {
  const expectedKind = scope.slice('memory.'.length, -1)
  const kind = expectedKind === 'preference' ? 'preference' : expectedKind
  if (!Array.isArray(rows) || rows.length > MAX_MEMORY_ITEMS) throw new TypeError('Invalid Memory context.')
  return rows.map(row => {
    exactObject(row, ['kind', 'content', 'updated_at'])
    if (row.kind !== kind || typeof row.content !== 'string' || row.content.length > MAX_MEMORY_CHARS) {
      throw new TypeError('Memory context does not match its scope.')
    }
    if (typeof row.updated_at !== 'string' || Number.isNaN(Date.parse(row.updated_at))) throw new TypeError('Memory date is invalid.')
    const credential = /(?:\b(?:password|passcode|otp|api[_ -]?key|secret\s+key|access[_ -]?token|refresh[_ -]?token|bearer|jwt)\b\s*[:=]\s*\S+|\bAKIA[0-9A-Z]{16}\b|\bsk-[A-Za-z0-9_-]{20,}\b|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i
    const iban = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b/i
    const paymentCard = (row.content.match(/(?:\d[ -]?){13,19}/g) || []).some(candidate => {
      const digits = candidate.replace(/\D/g, '')
      if (digits.length < 13 || digits.length > 19) return false
      let sum = 0
      let doubleDigit = false
      for (let index = digits.length - 1; index >= 0; index -= 1) {
        let digit = Number(digits[index])
        if (doubleDigit) {
          digit *= 2
          if (digit > 9) digit -= 9
        }
        sum += digit
        doubleDigit = !doubleDigit
      }
      return sum % 10 === 0
    })
    if (credential.test(row.content) || iban.test(row.content) || paymentCard) {
      throw new TypeError('Sensitive Memory cannot be included in context.')
    }
    const content = row.content
      .replace(/\b[\w.+-]+@[\w.-]+\.[A-Z]{2,}\b/gi, '[redacted]')
      .replace(/\b(?:\+?\d[\d ()-]{8,}\d)\b/g, '[redacted]')
      .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, '[redacted]')
    return { kind, content, updated_at: row.updated_at }
  })
}

export function filterScopeContext(scope, data) {
  const definition = AI_SCOPE_REGISTRY[scope]
  if (!definition) throw new TypeError('Unknown AI context scope.')
  let filtered
  if (definition.memory) {
    filtered = filterMemory(scope, data)
  } else if (scope === 'finance.category_summary') {
    if (!Array.isArray(data) || data.length > 12) throw new TypeError('Invalid category context.')
    filtered = data.map(row => {
      exactObject(row, ['bucket', 'kind', 'transaction_count', 'total_amount'])
      if (!['food', 'transport', 'bills', 'shopping', 'health', 'leisure', 'income', 'other'].includes(row.bucket)) throw new TypeError('Invalid category bucket.')
      if (!['income', 'expense'].includes(row.kind)) throw new TypeError('Invalid category kind.')
      safeInteger(row.transaction_count, 'transaction_count')
      safeInteger(row.total_amount, 'total_amount')
      return { bucket: row.bucket, kind: row.kind, transaction_count: row.transaction_count, total_amount: row.total_amount }
    })
  } else if (scope === 'finance.trend_summary') {
    if (!Array.isArray(data) || data.length > 6) throw new TypeError('Invalid trend context.')
    filtered = data.map(row => {
      exactObject(row, ['month', 'income', 'expense'])
      if (typeof row.month !== 'string' || !/^\d{4}-\d{2}$/.test(row.month)) throw new TypeError('Invalid trend month.')
      safeInteger(row.income, 'income')
      safeInteger(row.expense, 'expense')
      return { month: row.month, income: row.income, expense: row.expense }
    })
  } else {
    const keys = OBJECT_SCHEMAS[scope]
    exactObject(data, keys)
    for (const key of keys) safeInteger(data[key], key)
    if (scope === 'saving.goal_progress' && data.progress_percent > 100000) throw new TypeError('Invalid progress value.')
    filtered = Object.fromEntries(keys.map(key => [key, data[key]]))
  }
  if (new TextEncoder().encode(JSON.stringify(filtered)).byteLength > MAX_CONTEXT_BYTES) throw new RangeError('AI context exceeds its size limit.')
  return filtered
}

export async function buildAiContext(scopes, loadScope) {
  if (!Array.isArray(scopes) || scopes.some(scope => !Object.hasOwn(AI_SCOPE_REGISTRY, scope)) || new Set(scopes).size !== scopes.length) {
    throw new TypeError('Invalid authorized scope list.')
  }
  const context = {}
  for (const scope of scopes) {
    const raw = await loadScope(scope)
    context[scope] = filterScopeContext(scope, raw)
  }
  if (new TextEncoder().encode(JSON.stringify(context)).byteLength > MAX_CONTEXT_BYTES) throw new RangeError('AI context exceeds its size limit.')
  return context
}
