export const SAVING_GOAL_MODULE = 'saving_goal'
export const SAVING_GOAL_TYPES = ['general', 'emergency', 'target', 'custom']

export function validateSavingGoal(goal) {
  if (!goal.name?.trim() || goal.name.trim().length > 80) throw new TypeError('Nama tujuan wajib diisi (maksimal 80 karakter).')
  if (!SAVING_GOAL_TYPES.includes(goal.type)) throw new TypeError('Jenis tujuan Saving tidak valid.')
  if (goal.type === 'custom' && !goal.customType?.trim()) throw new TypeError('Nama jenis khusus wajib diisi.')
  if (goal.targetAmount != null && (!Number.isSafeInteger(goal.targetAmount) || goal.targetAmount <= 0)) throw new TypeError('Target harus berupa Rupiah bulat lebih besar dari nol.')
  if (!Number.isSafeInteger(goal.externalOpeningBalance ?? 0) || (goal.externalOpeningBalance ?? 0) < 0) throw new TypeError('Saldo awal eksternal harus berupa Rupiah bulat nol atau lebih.')
  if (goal.targetDate && !/^\d{4}-\d{2}-\d{2}$/.test(goal.targetDate)) throw new TypeError('Tanggal target tidak valid.')
  if (!['active', 'completed'].includes(goal.status)) throw new TypeError('Status tujuan Saving tidak valid.')
  if (goal.reminder?.enabled) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(goal.reminder.date || '')) throw new TypeError('Tanggal pengingat tidak valid.')
    if (!['once', 'weekly', 'monthly'].includes(goal.reminder.cadence)) throw new TypeError('Pola pengingat tidak valid.')
    if (goal.reminder.amount != null && (!Number.isSafeInteger(goal.reminder.amount) || goal.reminder.amount <= 0)) throw new TypeError('Nominal pengingat harus berupa Rupiah bulat positif atau kosong.')
  }
  return true
}
function checkedAdd(left, right) {
  const value = left + right
  if (!Number.isSafeInteger(value)) throw new RangeError('Saldo Saving melewati batas aman perhitungan Rupiah.')
  return value
}

export function calculateSavingBalances(goals, transactions) {
  const balances = new Map(goals.map(goal => [goal.id, { internal: 0, external: goal.externalOpeningBalance || 0 }]))
  for (const transaction of transactions) {
    if (!['saving_contribution', 'saving_withdrawal'].includes(transaction.kind)) continue
    const goalId = transaction.savingGoalId
    if (!goalId) continue
    if (!balances.has(goalId)) balances.set(goalId, { internal: 0, external: 0 })
    const source = transaction.sourceType === 'external' ? 'external' : 'internal'
    const current = balances.get(goalId)
    const delta = transaction.kind === 'saving_contribution' ? transaction.amount : -transaction.amount
    current[source] = checkedAdd(current[source], delta)
  }
  return balances
}

export function validateSavingBalances(goals, transactions) {
  const balances = calculateSavingBalances(goals, transactions)
  for (const [goalId, value] of balances) {
    if (value.internal < 0 || value.external < 0) throw new RangeError(`Saldo sumber dana pada tujuan ${goalId} tidak mencukupi.`)
  }
  return balances
}

export function savingBalanceSummary(goals, transactions) {
  const balances = calculateSavingBalances(goals, transactions)
  const byGoal = goals.map(goal => {
    const sources = balances.get(goal.id) || { internal: 0, external: 0 }
    return { ...goal, internalBalance: sources.internal, externalBalance: sources.external, balance: checkedAdd(sources.internal, sources.external) }
  })
  for (const [id, sources] of balances) {
    if (goals.some(goal => goal.id === id)) continue
    byGoal.push({ id, name: 'Tujuan dihapus pada perangkat lain', type: 'custom', status: 'completed', archived: true, missing: true,
      internalBalance: sources.internal, externalBalance: sources.external, balance: checkedAdd(sources.internal, sources.external) })
  }
  return {
    byGoal,
    internal: byGoal.reduce((total, goal) => checkedAdd(total, goal.internalBalance), 0),
    external: byGoal.reduce((total, goal) => checkedAdd(total, goal.externalBalance), 0),
    total: byGoal.reduce((total, goal) => checkedAdd(total, goal.balance), 0)
  }
}

export function isReminderDue(reminder, today) {
  return Boolean(reminder?.enabled && reminder.date && reminder.date <= today)
}

export function nextReminderDate(reminder, afterDate = '') {
  if (!reminder?.enabled || !reminder.date || reminder.cadence === 'once') return null
  const date = new Date(`${reminder.date}T12:00:00`)
  if (Number.isNaN(date.getTime())) return null
  const cutoff = afterDate ? new Date(`${afterDate}T12:00:00`) : date
  if (Number.isNaN(cutoff.getTime())) return null
  while (date <= cutoff) {
    if (reminder.cadence === 'weekly') date.setDate(date.getDate() + 7)
    else if (reminder.cadence === 'monthly') {
      const wantedDay = Number(reminder.date.slice(-2))
      date.setDate(1)
      date.setMonth(date.getMonth() + 1)
      const lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()
      date.setDate(Math.min(wantedDay, lastDay))
    } else return null
  }
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
