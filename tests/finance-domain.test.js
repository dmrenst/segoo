import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildReport,
  calculateWalletBalances,
  filterTransactions,
  formatRupiah,
  mergeCategories,
  periodRange,
  safeMoney,
  totalAvailableBalance,
  validateCategory,
  validateNonnegativeBalances,
  validateTransaction,
  validateWallet
} from '../src/lib/finance-domain.js'

const wallets = [
  { id: 'cash', name: 'Tunai', openingBalance: 100_000, archived: false },
  { id: 'bank', name: 'Bank', openingBalance: 20_000, archived: false }
]
const categories = [
  { id: 'food', kind: 'expense', name: 'Makanan', archived: false },
  { id: 'salary', kind: 'income', name: 'Gaji', archived: false }
]
const tx = (id, kind, amount, occurredAt, values = {}) => ({ id, kind, amount, occurredAt, ...values })

test('money validation accepts safe whole Rupiah amounts and rejects floats or unsafe integers', () => {
  assert.equal(safeMoney(0, { allowZero: true }), true)
  assert.equal(safeMoney(100), true)
  assert.equal(safeMoney(0), false)
  assert.equal(safeMoney(-1), false)
  assert.equal(safeMoney(1.5), false)
  assert.equal(safeMoney(Number.MAX_SAFE_INTEGER + 1), false)
  assert.throws(() => formatRupiah(1.5), /bilangan bulat/)
})

test('opening balances seed wallet balances without creating income', () => {
  assert.equal(validateWallet(wallets[0]), true)
  assert.equal(totalAvailableBalance(wallets, []), 120_000)
  const report = buildReport([], categories, { from: '2026-01-01', to: '2026-01-31' })
  assert.equal(report.income, 0)
  assert.equal(report.expense, 0)
})

test('income and expense affect only the selected wallet using integer addition', () => {
  const entries = [
    tx('i1', 'income', 50_000, '2026-04-24T08:00:00.000Z', { walletId: 'cash', categoryId: 'salary' }),
    tx('e1', 'expense', 15_000, '2026-04-24T09:00:00.000Z', { walletId: 'cash', categoryId: 'food' })
  ]
  assert.deepEqual([...calculateWalletBalances(wallets, entries)], [['cash', 135_000], ['bank', 20_000]])
  assert.equal(totalAvailableBalance(wallets, entries), 155_000)
})

test('one transfer record debits source and credits target without changing total balance', () => {
  const transfer = tx('t1', 'transfer', 30_000, '2026-04-24T10:00:00.000Z', {
    sourceWalletId: 'cash', targetWalletId: 'bank'
  })
  assert.equal(validateTransaction(transfer, { wallets, categories }), true)
  assert.deepEqual([...calculateWalletBalances(wallets, [transfer])], [['cash', 70_000], ['bank', 50_000]])
  assert.equal(totalAvailableBalance(wallets, [transfer]), 120_000)
  assert.throws(() => validateTransaction({ ...transfer, sourceWalletId: 'cash', targetWalletId: 'cash' }, { wallets }), /dua wallet berbeda/)
})

test('overdrawn expenses, transfers, and resulting ledger states are rejected', () => {
  const expense = tx('e1', 'expense', 100_001, '2026-04-24T09:00:00.000Z', { walletId: 'cash', categoryId: 'food' })
  assert.throws(() => validateNonnegativeBalances(wallets, [expense]), /tidak mencukupi/)
  const transfer = tx('t1', 'transfer', 100_001, '2026-04-24T09:00:00.000Z', { sourceWalletId: 'cash', targetWalletId: 'bank' })
  assert.throws(() => validateNonnegativeBalances(wallets, [transfer]), /tidak mencukupi/)
})

test('editing or deleting a transaction recalculates balances from the ledger', () => {
  const income = tx('i1', 'income', 50_000, '2026-04-24T08:00:00.000Z', { walletId: 'cash', categoryId: 'salary' })
  const expense = tx('e1', 'expense', 15_000, '2026-04-24T09:00:00.000Z', { walletId: 'cash', categoryId: 'food' })
  const entries = [income, expense]
  const edited = entries.map(item => item.id === 'e1' ? { ...item, amount: 20_000 } : item)
  assert.equal(calculateWalletBalances(wallets, edited).get('cash'), 130_000)
  assert.equal(calculateWalletBalances(wallets, entries.filter(item => item.id !== 'e1')).get('cash'), 150_000)
  assert.equal(calculateWalletBalances(wallets, entries.filter(item => item.id !== 'i1')).get('cash'), 85_000)
})

test('category type must match transaction type; archived categories remain mergeable for history', () => {
  assert.equal(validateCategory({ kind: 'income', name: 'Bonus' }), true)
  const income = tx('i1', 'income', 1_000, '2026-04-24T08:00:00.000Z', { walletId: 'cash', categoryId: 'food' })
  assert.throws(() => validateTransaction(income, { wallets, categories }), /sesuai/)
  const merged = mergeCategories([{ recordId: 'default-expense-food', payload: { kind: 'expense', name: 'Belanja Lama', archived: true } }])
  assert.equal(merged.find(item => item.id === 'default-expense-food').name, 'Belanja Lama')
  assert.equal(merged.find(item => item.id === 'default-expense-food').archived, true)
  assert.equal(mergeCategories([{ recordId: 'default-income-salary', deleted: true }]).some(item => item.id === 'default-income-salary'), false)
})

test('custom reporting periods include non-calendar boundaries and weekly ranges use Monday through Sunday', () => {
  assert.deepEqual(periodRange({ period: 'custom', customStart: '2026-04-24', customEnd: '2026-05-23' }), {
    from: '2026-04-24', to: '2026-05-23'
  })
  assert.deepEqual(periodRange({ period: 'week', date: '2026-04-26' }), { from: '2026-04-20', to: '2026-04-26' })
  assert.deepEqual(periodRange({ period: 'month', date: '2026-02-18' }), { from: '2026-02-01', to: '2026-02-28' })
  assert.deepEqual(periodRange({ period: 'year', date: '2026-04-24' }), { from: '2026-01-01', to: '2026-12-31' })
  assert.throws(() => periodRange({ period: 'custom', customStart: '2026-05-24', customEnd: '2026-05-23' }), /valid/)
})

test('reports and filters exclude internal transfers from income and expenses', () => {
  const entries = [
    tx('i1', 'income', 50_000, '2026-04-24T08:00:00.000Z', { walletId: 'cash', categoryId: 'salary', note: 'Upah' }),
    tx('e1', 'expense', 15_000, '2026-04-24T09:00:00.000Z', { walletId: 'cash', categoryId: 'food', note: 'Makan' }),
    tx('t1', 'transfer', 10_000, '2026-04-24T10:00:00.000Z', { sourceWalletId: 'cash', targetWalletId: 'bank' })
  ]
  const range = { from: '2026-04-24', to: '2026-04-24' }
  const report = buildReport(entries, categories, range)
  assert.equal(report.income, 50_000)
  assert.equal(report.expense, 15_000)
  assert.equal(report.net, 35_000)
  assert.equal(report.count, 2)
  assert.equal(report.categories[0].name, 'Makanan')
  assert.equal(filterTransactions(entries, { ...range, kind: 'transfer' }).length, 1)
  assert.equal(filterTransactions(entries, { ...range, walletId: 'bank' }).length, 1)
  assert.equal(filterTransactions(entries, { ...range, search: 'makan', categories, wallets }).length, 1)
})
