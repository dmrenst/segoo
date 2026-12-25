import test from 'node:test'
import assert from 'node:assert/strict'
import { buildReport, calculateWalletBalances, validateNonnegativeBalances } from '../src/lib/finance-domain.js'
import { calculateSavingBalances, isReminderDue, nextReminderDate, savingBalanceSummary, validateSavingBalances, validateSavingGoal } from '../src/lib/saving-domain.js'
import { incomingRecordAction, recordKey, validateRecord } from '../src/lib/sync-contract.js'

const goals = [
  { id: 'general', name: 'Umum', type: 'general', externalOpeningBalance: 250_000, status: 'active' },
  { id: 'trip', name: 'Perjalanan', type: 'target', targetAmount: 1_000_000, externalOpeningBalance: 0, status: 'active' }
]
const wallet = [{ id: 'bank', name: 'Bank', openingBalance: 500_000, archived: false }]
const tx = (id, kind, amount, savingGoalId, sourceType, values = {}) => ({
  id, kind, amount, savingGoalId, sourceType, occurredAt: '2026-04-24T08:00:00.000Z', ...values
})
test('general Saving goals may omit a target; external opening balance is a whole Rupiah seed, not income', () => {
  assert.equal(validateSavingGoal(goals[0]), true)
  assert.equal(savingBalanceSummary([goals[0]], []).total, 250_000)
  const report = buildReport([], [], { from: '2026-04-01', to: '2026-04-30' })
  assert.equal(report.income, 0)
  assert.equal(report.expense, 0)
  assert.throws(() => validateSavingGoal({ ...goals[0], externalOpeningBalance: 1.5 }), /Saldo awal eksternal/)
})

test('wallet allocation updates wallet and goal projections from the same ledger record', () => {
  const allocation = tx('allocate', 'saving_contribution', 125_000, 'trip', 'internal', { walletId: 'bank' })
  assert.equal(calculateWalletBalances(wallet, [allocation]).get('bank'), 375_000)
  assert.deepEqual(calculateSavingBalances(goals, [allocation]).get('trip'), { internal: 125_000, external: 0 })
  assert.equal(buildReport([allocation], [], { from: '2026-04-01', to: '2026-04-30' }).expense, 0)
  validateNonnegativeBalances(wallet, [allocation])
  validateSavingBalances(goals, [allocation])
})

test('internal and external withdrawals reduce only their source and never become income', () => {
  const entries = [
    tx('internal-in', 'saving_contribution', 60_000, 'trip', 'internal', { walletId: 'bank' }),
    tx('internal-out', 'saving_withdrawal', 20_000, 'trip', 'internal', { walletId: 'bank' }),
    tx('external-in', 'saving_contribution', 30_000, 'general', 'external'),
    tx('external-out', 'saving_withdrawal', 10_000, 'general', 'external')
  ]
  assert.equal(calculateWalletBalances(wallet, entries).get('bank'), 460_000)
  assert.deepEqual(calculateSavingBalances(goals, entries).get('trip'), { internal: 40_000, external: 0 })
  assert.deepEqual(calculateSavingBalances(goals, entries).get('general'), { internal: 0, external: 270_000 })
  const report = buildReport(entries, [], { from: '2026-04-01', to: '2026-04-30' })
  assert.deepEqual([report.income, report.expense, report.count], [0, 0, 0])
})

test('many goals retain separate internal and external balances and archives do not erase history', () => {
  const entries = [tx('trip-1', 'saving_contribution', 100_000, 'trip', 'external')]
  const archivedGoals = goals.map(goal => goal.id === 'trip' ? { ...goal, archived: true } : goal)
  const summary = savingBalanceSummary(archivedGoals, entries)
  assert.equal(summary.byGoal.find(goal => goal.id === 'trip').externalBalance, 100_000)
  assert.equal(summary.total, 350_000)
  assert.equal(summary.byGoal.length, 2)
  assert.equal(validateSavingGoal({ ...goals[0], status: 'completed' }), true)
})

test('combined offline withdrawals remain visible and raise a negative Saving balance for reconciliation', () => {
  const entries = [
    tx('seed', 'saving_contribution', 100_000, 'trip', 'external'),
    tx('device-a', 'saving_withdrawal', 70_000, 'trip', 'external'),
    tx('device-b', 'saving_withdrawal', 60_000, 'trip', 'external')
  ]
  assert.equal(calculateSavingBalances(goals, entries).get('trip').external, -30_000)
  assert.throws(() => validateSavingBalances(goals, entries), /tidak mencukupi/)
  assert.equal(entries.length, 3)
})

test('a transaction survives a remotely deleted goal as an orphan reconciliation row', () => {
  const entries = [tx('orphaned', 'saving_contribution', 90_000, 'removed-goal', 'external')]
  const summary = savingBalanceSummary([], entries)
  assert.equal(summary.total, 90_000)
  assert.equal(summary.byGoal[0].missing, true)
  assert.equal(summary.byGoal[0].externalBalance, 90_000)
})

test('Saving records use the Phase 1 sync contract and conflicts remain explicit', () => {
  const transaction = tx('offline-withdrawal', 'saving_withdrawal', 50_000, 'trip', 'external')
  assert.equal(validateRecord('finance_transaction', transaction.id, transaction), true)
  assert.equal(recordKey('finance_transaction', transaction.id), 'finance_transaction:offline-withdrawal')
  assert.equal(incomingRecordAction({ cloudRevision: 2 }, { revision: 3 }, true), 'conflict')
})

test('one-time, weekly, and monthly reminders remain suggestions and advance after confirmation', () => {
  assert.equal(isReminderDue({ enabled: true, date: '2026-04-24', cadence: 'once' }, '2026-04-24'), true)
  assert.equal(isReminderDue({ enabled: false, date: '2026-04-01' }, '2026-04-24'), false)
  assert.equal(nextReminderDate({ enabled: true, date: '2026-04-24', cadence: 'once' }, '2026-04-24'), null)
  assert.equal(nextReminderDate({ enabled: true, date: '2026-04-24', cadence: 'weekly' }, '2026-04-24'), '2026-05-01')
  assert.equal(nextReminderDate({ enabled: true, date: '2026-01-31', cadence: 'monthly' }, '2026-02-28'), '2026-03-31')
})
