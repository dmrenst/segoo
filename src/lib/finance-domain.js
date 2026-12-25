export const WALLET_MODULE = 'finance_wallet'
export const CATEGORY_MODULE = 'finance_category'
export const TRANSACTION_MODULE = 'finance_transaction'

export const FINANCE_KINDS = ['income', 'expense', 'transfer', 'saving_contribution', 'saving_withdrawal']
export const DEFAULT_CATEGORIES = [
  { id: 'default-income-salary', kind: 'income', name: 'Gaji' },
  { id: 'default-income-business', kind: 'income', name: 'Usaha' },
  { id: 'default-income-gift', kind: 'income', name: 'Hadiah' },
  { id: 'default-income-other', kind: 'income', name: 'Lainnya' },
  { id: 'default-expense-food', kind: 'expense', name: 'Makanan' },
  { id: 'default-expense-transport', kind: 'expense', name: 'Transportasi' },
  { id: 'default-expense-bills', kind: 'expense', name: 'Tagihan' },
  { id: 'default-expense-shopping', kind: 'expense', name: 'Belanja' },
  { id: 'default-expense-health', kind: 'expense', name: 'Kesehatan' },
  { id: 'default-expense-leisure', kind: 'expense', name: 'Hiburan' },
  { id: 'default-expense-other', kind: 'expense', name: 'Lainnya' }
]

export function safeMoney(value, { allowZero = false } = {}) {
  return Number.isSafeInteger(value) && (allowZero ? value >= 0 : value > 0)
}

export function validateWallet(wallet) {
  if (!wallet.name?.trim()) throw new TypeError('Nama wallet wajib diisi.')
  if (!safeMoney(wallet.openingBalance, { allowZero: true })) {
    throw new TypeError('Saldo awal harus berupa Rupiah bulat nol atau lebih.')
  }
  return true
}

export function validateCategory(category) {
  if (!['income', 'expense'].includes(category.kind)) throw new TypeError('Jenis kategori tidak valid.')
  if (!category.name?.trim() || category.name.trim().length > 60) throw new TypeError('Nama kategori wajib diisi (maksimal 60 karakter).')
  return true
}

export function validateTransaction(transaction, { wallets = [], categories = [], allowArchivedCategory = false } = {}) {
  if (!FINANCE_KINDS.includes(transaction.kind)) throw new TypeError('Jenis transaksi tidak valid.')
  if (!safeMoney(transaction.amount)) throw new TypeError('Nominal harus berupa Rupiah bulat lebih besar dari nol.')
  if (!transaction.occurredAt || Number.isNaN(Date.parse(transaction.occurredAt))) {
    throw new TypeError('Tanggal dan waktu transaksi tidak valid.')
  }

  if (transaction.kind === 'income' || transaction.kind === 'expense') {
    const wallet = wallets.find(item => item.id === transaction.walletId)
    if (!wallet) throw new TypeError('Pilih wallet transaksi.')
    if (wallet.archived && !transaction.id) throw new TypeError('Wallet arsip tidak dapat dipakai untuk transaksi baru.')
    const category = categories.find(item => item.id === transaction.categoryId)
    if (!category || category.kind !== transaction.kind) throw new TypeError('Pilih kategori yang sesuai dengan jenis transaksi.')
    if (category.archived && !allowArchivedCategory) throw new TypeError('Kategori arsip hanya dapat dipakai untuk riwayat lama.')
  }

  if (transaction.kind === 'transfer') {
    if (!transaction.sourceWalletId || !transaction.targetWalletId || transaction.sourceWalletId === transaction.targetWalletId) {
      throw new TypeError('Pilih dua wallet berbeda untuk transfer.')
    }
    const source = wallets.find(item => item.id === transaction.sourceWalletId)
    const target = wallets.find(item => item.id === transaction.targetWalletId)
    if (!source || !target) throw new TypeError('Wallet transfer tidak tersedia.')
    if (!transaction.id && (source.archived || target.archived)) throw new TypeError('Wallet arsip tidak dapat dipakai untuk transfer baru.')
  }

  if (transaction.kind === 'saving_contribution' || transaction.kind === 'saving_withdrawal') {
    const sourceType = transaction.sourceType || 'internal'
    if (!transaction.savingGoalId || !['internal', 'external'].includes(sourceType)) {
      throw new TypeError('Transfer Saving memerlukan tujuan dan sumber dana yang valid.')
    }
    if (sourceType === 'internal') {
      if (!transaction.walletId || !wallets.some(item => item.id === transaction.walletId)) throw new TypeError('Wallet transfer tidak tersedia.')
    } else if (transaction.walletId) throw new TypeError('Transaksi dari sumber eksternal tidak boleh mengubah saldo wallet.')
  }
  return true
}

function checkedAdd(left, right) {
  const sum = left + right
  if (!Number.isSafeInteger(sum)) throw new RangeError('Saldo melewati batas aman perhitungan Rupiah.')
  return sum
}

export function calculateWalletBalances(wallets, transactions) {
  const balances = new Map(wallets.map(wallet => [wallet.id, wallet.openingBalance]))
  const change = (walletId, amount) => {
    if (!balances.has(walletId)) throw new Error(`Transaksi merujuk wallet yang tidak tersedia: ${walletId}`)
    balances.set(walletId, checkedAdd(balances.get(walletId), amount))
  }

  for (const transaction of transactions) {
    if (transaction.kind === 'income') change(transaction.walletId, transaction.amount)
    if (transaction.kind === 'expense') change(transaction.walletId, -transaction.amount)
    if (transaction.kind === 'transfer') {
      change(transaction.sourceWalletId, -transaction.amount)
      change(transaction.targetWalletId, transaction.amount)
    }
    if (transaction.kind === 'saving_contribution' && transaction.sourceType !== 'external' && transaction.walletId) change(transaction.walletId, -transaction.amount)
    if (transaction.kind === 'saving_withdrawal' && transaction.sourceType !== 'external' && transaction.walletId) change(transaction.walletId, transaction.amount)
  }
  return balances
}

export function availableBalance(walletId, wallets, transactions, excludeTransactionId = '') {
  const wallet = wallets.find(item => item.id === walletId)
  if (!wallet) throw new Error('Wallet tidak tersedia.')
  const entries = excludeTransactionId ? transactions.filter(item => item.id !== excludeTransactionId) : transactions
  return calculateWalletBalances(wallets, entries).get(walletId)
}

export function validateNonnegativeBalances(wallets, transactions) {
  const balances = calculateWalletBalances(wallets, transactions)
  for (const [walletId, balance] of balances) {
    if (balance < 0) throw new RangeError(`Saldo wallet “${wallets.find(item => item.id === walletId)?.name || walletId}” tidak mencukupi.`)
  }
  return balances
}

export function totalAvailableBalance(wallets, transactions) {
  const balances = calculateWalletBalances(wallets, transactions)
  return [...balances.values()].reduce(checkedAdd, 0)
}

export function mergeCategories(rows) {
  const categories = new Map(DEFAULT_CATEGORIES.map(item => [item.id, { ...item, archived: false, system: true }]))
  for (const row of rows) {
    if (row.deleted) categories.delete(row.recordId)
    else categories.set(row.recordId, { ...row.payload, id: row.recordId })
  }
  return [...categories.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name, 'id'))
}

export function localDateKey(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) throw new TypeError('Tanggal tidak valid.')
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function dateAtNoon(value) {
  const date = new Date(`${value}T12:00:00`)
  if (Number.isNaN(date.getTime())) throw new TypeError('Tanggal tidak valid.')
  return date
}

function moveDate(value, days) {
  const date = dateAtNoon(value)
  date.setDate(date.getDate() + days)
  return localDateKey(date)
}

export function periodRange({ period, date, customStart = '', customEnd = '' }) {
  if (period === 'custom') {
    if (!customStart || !customEnd || customStart > customEnd) throw new TypeError('Pilih rentang tanggal kustom yang valid.')
    return { from: customStart, to: customEnd }
  }
  if (!date) throw new TypeError('Tanggal periode wajib diisi.')
  if (period === 'day') return { from: date, to: date }
  if (period === 'week') {
    const day = dateAtNoon(date).getDay()
    const start = moveDate(date, -((day + 6) % 7))
    return { from: start, to: moveDate(start, 6) }
  }
  if (period === 'month') {
    const start = `${date.slice(0, 7)}-01`
    const last = new Date(`${date.slice(0, 7)}-01T12:00:00`)
    last.setMonth(last.getMonth() + 1, 0)
    return { from: start, to: localDateKey(last) }
  }
  if (period === 'year') return { from: `${date.slice(0, 4)}-01-01`, to: `${date.slice(0, 4)}-12-31` }
  throw new TypeError('Periode laporan tidak valid.')
}

function transactionDate(transaction) {
  return localDateKey(transaction.occurredAt)
}

export function filterTransactions(transactions, { from, to, kind = '', categoryId = '', walletId = '', search = '', categories = [], wallets = [] }) {
  const query = search.trim().toLocaleLowerCase('id')
  const categoryNames = new Map(categories.map(item => [item.id, item.name]))
  const walletNames = new Map(wallets.map(item => [item.id, item.name]))
  return transactions.filter(transaction => {
    const date = transactionDate(transaction)
    if (from && date < from) return false
    if (to && date > to) return false
    if (kind && transaction.kind !== kind) return false
    if (categoryId && transaction.categoryId !== categoryId) return false
    if (walletId && transaction.walletId !== walletId && transaction.sourceWalletId !== walletId && transaction.targetWalletId !== walletId) return false
    if (!query) return true
    const text = [transaction.note, categoryNames.get(transaction.categoryId), walletNames.get(transaction.walletId),
      walletNames.get(transaction.sourceWalletId), walletNames.get(transaction.targetWalletId)].filter(Boolean).join(' ').toLocaleLowerCase('id')
    return text.includes(query)
  }).sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
}

function addTotals(target, transaction) {
  if (transaction.kind === 'income') target.income = checkedAdd(target.income, transaction.amount)
  if (transaction.kind === 'expense') target.expense = checkedAdd(target.expense, transaction.amount)
}

export function buildReport(transactions, categories, range) {
  const entries = transactions.filter(item => {
    if (!['income', 'expense'].includes(item.kind)) return false
    const date = transactionDate(item)
    return date >= range.from && date <= range.to
  })
  const totals = { income: 0, expense: 0 }
  for (const entry of entries) addTotals(totals, entry)
  const categoryTotals = new Map()
  for (const entry of entries.filter(item => item.kind === 'expense')) {
    const key = entry.categoryId || 'uncategorized'
    categoryTotals.set(key, checkedAdd(categoryTotals.get(key) || 0, entry.amount))
  }
  const categoryMap = new Map(categories.map(item => [item.id, item.name]))
  const categoriesByExpense = [...categoryTotals].map(([id, amount]) => ({
    id, name: categoryMap.get(id) || 'Kategori arsip', amount
  })).sort((a, b) => b.amount - a.amount)

  const span = Math.round((Date.parse(`${range.to}T12:00:00Z`) - Date.parse(`${range.from}T12:00:00Z`)) / 86400000) + 1
  const granularity = span <= 31 ? 'day' : span <= 120 ? 'week' : 'month'
  const buckets = new Map()
  for (const entry of entries) {
    const date = transactionDate(entry)
    let key
    if (granularity === 'day') key = date
    else if (granularity === 'week') {
      const weekday = dateAtNoon(date).getDay()
      key = moveDate(date, -((weekday + 6) % 7))
    } else key = date.slice(0, 7)
    if (!buckets.has(key)) buckets.set(key, { key, income: 0, expense: 0 })
    addTotals(buckets.get(key), entry)
  }

  const trend = []
  if (granularity === 'day') {
    for (let date = range.from; date <= range.to; date = moveDate(date, 1)) {
      trend.push(buckets.get(date) || { key: date, income: 0, expense: 0 })
    }
  } else {
    trend.push(...[...buckets.values()].sort((a, b) => a.key.localeCompare(b.key)))
  }
  return { ...totals, net: totals.income - totals.expense, categories: categoriesByExpense, trend, granularity, count: entries.length }
}

export function formatRupiah(value) {
  if (!Number.isSafeInteger(value)) throw new TypeError('Nominal Rupiah harus berupa bilangan bulat yang aman.')
  return new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }).format(value)
}
