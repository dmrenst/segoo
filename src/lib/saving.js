import { openDb } from './db'
import { saveLocalRecord } from './sync'
import { TRANSACTION_MODULE, validateNonnegativeBalances, validateTransaction } from './finance-domain'
import {
  SAVING_GOAL_MODULE, savingBalanceSummary,
  validateSavingBalances, validateSavingGoal
} from './saving-domain'

function id() { return crypto.randomUUID() }

function liveRows(rows) {
  return rows.filter(row => !row.deleted).map(row => ({ ...row.payload, id: row.recordId }))
}
async function moduleRows(db, module) {
  return db.records.where('module').equals(module).toArray()
}

async function readSavingData(db) {
  const [goalRows, transactionRows, walletRows] = await Promise.all([
    moduleRows(db, SAVING_GOAL_MODULE),
    moduleRows(db, TRANSACTION_MODULE),
    moduleRows(db, 'finance_wallet')
  ])
  return {
    goals: liveRows(goalRows),
    transactions: liveRows(transactionRows).filter(item => ['saving_contribution', 'saving_withdrawal'].includes(item.kind)),
    wallets: liveRows(walletRows)
  }
}

export async function listSavingData(userId) {
  const db = openDb(userId)
  const data = await readSavingData(db)
  const linkedIds = new Set(data.transactions.map(item => item.savingGoalId).filter(Boolean))
  for (const id of linkedIds) {
    if (!data.goals.some(goal => goal.id === id)) data.goals.push({ id, name: 'Tujuan dihapus pada perangkat lain', type: 'custom', customType: 'Tidak tersedia', status: 'completed', archived: true, missing: true, externalOpeningBalance: 0 })
  }
  return { ...data, summary: savingBalanceSummary(data.goals, data.transactions) }
}

export async function saveSavingGoal(userId, goal) {
  const db = openDb(userId)
  const recordId = goal.id || id()
  const value = {
    ...goal,
    id: recordId,
    name: goal.name.trim(),
    description: goal.description?.trim() || '',
    customType: goal.customType?.trim() || '',
    targetAmount: goal.targetAmount === '' || goal.targetAmount == null ? null : Number(goal.targetAmount),
    externalOpeningBalance: Number(goal.externalOpeningBalance || 0),
    targetDate: goal.targetDate || '',
    archived: Boolean(goal.archived),
    reminder: goal.reminder || { enabled: false, date: '', cadence: 'once', amount: null },
    createdAt: goal.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }
  validateSavingGoal(value)
  await saveLocalRecord({
    userId, module: SAVING_GOAL_MODULE, recordId, payload: value,
    validateInTransaction: async tx => {
      const data = await readSavingData(tx)
      const existing = data.goals.find(item => item.id === recordId)
      const openingChanged = (existing?.externalOpeningBalance || 0) !== value.externalOpeningBalance
      if (openingChanged) {
        const goals = [...data.goals.filter(item => item.id !== recordId), value]
        validateSavingBalances(goals, data.transactions)
      }
    }
  })
  return value
}

export async function deleteSavingGoal(userId, goalId) {
  const db = openDb(userId)
  const data = await readSavingData(db)
  if (!data.goals.some(item => item.id === goalId)) throw new Error('Tujuan Saving tidak ditemukan.')
  const selectedGoal = data.goals.find(item => item.id === goalId)
  if ((selectedGoal.externalOpeningBalance || 0) > 0 || data.transactions.some(item => item.savingGoalId === goalId)) throw new Error('Tujuan yang memiliki saldo atau riwayat harus diarsipkan. Data transaksi tetap dipertahankan.')
  await saveLocalRecord({
    userId, module: SAVING_GOAL_MODULE, recordId: goalId, payload: null, deleted: true,
    validateInTransaction: async tx => {
      const current = await readSavingData(tx)
      const currentGoal = current.goals.find(item => item.id === goalId)
      if (!currentGoal) throw new Error('Tujuan Saving sudah dihapus.')
      if ((currentGoal?.externalOpeningBalance || 0) > 0 || current.transactions.some(item => item.savingGoalId === goalId)) throw new Error('Tujuan sudah memiliki saldo atau transaksi. Arsipkan tujuan agar data tetap utuh.')
    }
  })
}

function getTransactionState(db, replacingId, replacement) {
  return Promise.all([moduleRows(db, SAVING_GOAL_MODULE), moduleRows(db, TRANSACTION_MODULE), moduleRows(db, 'finance_wallet')]).then(([goalRows, transactionRows, walletRows]) => {
    const goals = liveRows(goalRows)
    const transactions = liveRows(transactionRows)
    const wallets = liveRows(walletRows)
    const nextTransactions = transactions.filter(item => item.id !== replacingId)
    if (replacement) nextTransactions.push(replacement)
    return { goals, transactions, wallets, nextTransactions }
  })
}

export async function saveSavingEntry(userId, entry) {
  const db = openDb(userId)
  const recordId = entry.id || id()
  const value = {
    ...entry,
    id: recordId,
    kind: entry.kind,
    sourceType: entry.sourceType || 'internal',
    walletId: entry.sourceType === 'external' ? null : entry.walletId,
    amount: Number(entry.amount),
    occurredAt: entry.occurredAt || new Date().toISOString(),
    note: entry.note?.trim() || '',
    updatedAt: new Date().toISOString()
  }
  const initial = await readSavingData(db)
  const existingEntry = initial.transactions.find(item => item.id === recordId)
  if (entry.id && !existingEntry) throw new Error('Transaksi Saving yang akan diedit tidak ditemukan.')
  const goal = initial.goals.find(item => item.id === value.savingGoalId)
  if (!goal) throw new Error('Tujuan Saving tidak tersedia. Buat atau pulihkan tujuan sebelum mencatat transaksi.')
  value.savingGoalName = goal.name
  if (goal.archived || (goal.status === 'completed' && value.kind === 'saving_contribution' && existingEntry?.kind !== 'saving_contribution')) throw new Error('Tujuan arsip atau selesai tidak menerima alokasi baru.')
  if (value.kind === 'saving_contribution' && value.sourceType === 'external' && value.entryType === 'opening') {
    throw new Error('Saldo awal eksternal ditetapkan saat tujuan dibuat. Catat perubahan berikutnya sebagai penambahan eksternal.')
  }
  validateTransaction(value, { wallets: initial.wallets })

  await saveLocalRecord({
    userId, module: TRANSACTION_MODULE, recordId, payload: value,
    validateInTransaction: async tx => {
      const current = await getTransactionState(tx, recordId, value)
      const existing = current.transactions.find(item => item.id === recordId)
      if (entry.id && !existing) throw new Error('Transaksi Saving yang akan diedit tidak ditemukan.')
      if (existing && !['saving_contribution', 'saving_withdrawal'].includes(existing.kind)) throw new Error('Record ini bukan transaksi Saving.')
      const currentGoal = current.goals.find(item => item.id === value.savingGoalId)
      if (!currentGoal) throw new Error('Tujuan Saving sudah dihapus pada perangkat ini.')
      if (currentGoal.archived || (currentGoal.status === 'completed' && value.kind === 'saving_contribution' && existing?.kind !== 'saving_contribution')) throw new Error('Tujuan arsip atau selesai tidak menerima alokasi baru.')
      validateTransaction(value, { wallets: current.wallets })
      validateSavingBalances(current.goals, current.nextTransactions)
      validateNonnegativeBalances(current.wallets, current.nextTransactions.filter(item => item.sourceType !== 'external'))
    }
  })
  return value
}

export async function deleteSavingEntry(userId, transactionId) {
  const db = openDb(userId)
  const data = await readSavingData(db)
  const existing = data.transactions.find(item => item.id === transactionId)
  if (!existing) throw new Error('Transaksi Saving tidak ditemukan.')
  await saveLocalRecord({
    userId, module: TRANSACTION_MODULE, recordId: transactionId, payload: null, deleted: true,
    validateInTransaction: async tx => {
      const current = await getTransactionState(tx, transactionId, null)
      if (!current.transactions.some(item => item.id === transactionId)) throw new Error('Transaksi Saving sudah dihapus.')
      validateSavingBalances(current.goals, current.nextTransactions)
      validateNonnegativeBalances(current.wallets, current.nextTransactions.filter(item => item.sourceType !== 'external'))
    }
  })
}
