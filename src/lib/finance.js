import { openDb } from './db'
import { recordKey } from './sync-contract'
import { saveLocalRecord } from './sync'
import {
  CATEGORY_MODULE, DEFAULT_CATEGORIES, TRANSACTION_MODULE, WALLET_MODULE,
  mergeCategories, validateCategory, validateNonnegativeBalances, validateTransaction, validateWallet
} from './finance-domain'

function id() {
  return crypto.randomUUID()
}

function liveRows(rows) {
  return rows.filter(row => !row.deleted).map(row => ({ ...row.payload, id: row.recordId }))
}

export async function listFinanceData(userId) {
  const db = openDb(userId)
  const [walletRows, categoryRows, transactionRows] = await Promise.all([
    db.records.where('module').equals(WALLET_MODULE).toArray(),
    db.records.where('module').equals(CATEGORY_MODULE).toArray(),
    db.records.where('module').equals(TRANSACTION_MODULE).toArray()
  ])
  return {
    wallets: liveRows(walletRows),
    categories: mergeCategories(categoryRows),
    transactions: liveRows(transactionRows)
  }
}

export async function saveWallet(userId, wallet) {
  const data = await listFinanceData(userId)
  const recordId = wallet.id || id()
  const value = {
    ...wallet,
    id: recordId,
    name: wallet.name.trim(),
    openingBalance: Number(wallet.openingBalance),
    archived: Boolean(wallet.archived),
    updatedAt: new Date().toISOString()
  }
  validateWallet(value)
  const wallets = [...data.wallets.filter(item => item.id !== recordId), value]
  validateNonnegativeBalances(wallets, data.transactions)
  await saveLocalRecord({ userId, module: WALLET_MODULE, recordId, payload: value })
  return value
}

export async function archiveWallet(userId, walletId, archived = true) {
  const { wallets } = await listFinanceData(userId)
  const wallet = wallets.find(item => item.id === walletId)
  if (!wallet) throw new Error('Wallet tidak ditemukan.')
  return saveWallet(userId, { ...wallet, archived })
}

export async function saveCategory(userId, category) {
  const data = await listFinanceData(userId)
  const recordId = category.id || id()
  const value = {
    ...category,
    id: recordId,
    name: category.name.trim(),
    archived: Boolean(category.archived),
    updatedAt: new Date().toISOString()
  }
  validateCategory(value)
  const duplicate = data.categories.find(item => item.id !== recordId && !item.archived && item.kind === value.kind && item.name.toLocaleLowerCase('id') === value.name.toLocaleLowerCase('id'))
  if (duplicate) throw new Error('Kategori dengan nama tersebut sudah tersedia.')
  await saveLocalRecord({ userId, module: CATEGORY_MODULE, recordId, payload: value })
  return value
}

export async function archiveCategory(userId, categoryId) {
  const data = await listFinanceData(userId)
  const category = data.categories.find(item => item.id === categoryId)
  if (!category) throw new Error('Kategori tidak ditemukan.')
  const used = data.transactions.some(item => item.categoryId === categoryId)
  if (!used) {
    await saveLocalRecord({ userId, module: CATEGORY_MODULE, recordId: categoryId, payload: null, deleted: true })
    return 'deleted'
  }
  await saveCategory(userId, { ...category, archived: true })
  return 'archived'
}

function walletIds(transaction) {
  if (transaction.kind === 'transfer') return [transaction.sourceWalletId, transaction.targetWalletId]
  if (transaction.walletId) return [transaction.walletId]
  return []
}

export async function saveTransaction(userId, transaction) {
  const data = await listFinanceData(userId)
  const recordId = transaction.id || id()
  const existing = data.transactions.find(item => item.id === recordId)
  const value = {
    ...transaction,
    id: recordId,
    amount: Number(transaction.amount),
    note: transaction.note?.trim() || '',
    updatedAt: new Date().toISOString()
  }
  const previousWallets = new Set(existing ? walletIds(existing) : [])
  for (const walletId of walletIds(value)) {
    const wallet = data.wallets.find(item => item.id === walletId)
    if (wallet?.archived && !previousWallets.has(walletId)) {
      throw new Error('Wallet arsip tidak dapat dipakai untuk transaksi baru.')
    }
  }
  const existingCategoryId = existing?.categoryId
  validateTransaction(value, {
    wallets: data.wallets,
    categories: data.categories,
    allowArchivedCategory: Boolean(existingCategoryId && existingCategoryId === value.categoryId)
  })

  const updatedTransactions = [...data.transactions.filter(item => item.id !== recordId), value]
  validateNonnegativeBalances(data.wallets, updatedTransactions)
  await saveLocalRecord({ userId, module: TRANSACTION_MODULE, recordId, payload: value })
  return value
}

export async function deleteTransaction(userId, transactionId) {
  const { wallets, transactions } = await listFinanceData(userId)
  if (!transactions.some(item => item.id === transactionId)) throw new Error('Transaksi tidak ditemukan.')
  validateNonnegativeBalances(wallets, transactions.filter(item => item.id !== transactionId))
  await saveLocalRecord({ userId, module: TRANSACTION_MODULE, recordId: transactionId, payload: null, deleted: true })
}

export function defaultCategoryNames() {
  return DEFAULT_CATEGORIES
}
