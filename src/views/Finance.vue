<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { archiveCategory, archiveWallet, deleteTransaction, listFinanceData, saveCategory, saveTransaction, saveWallet } from '../lib/finance'
import {
  buildReport, calculateWalletBalances, filterTransactions, formatRupiah, periodRange, totalAvailableBalance
} from '../lib/finance-domain'
import { auth } from '../lib/auth'
import { listSavingData } from '../lib/saving'

function dateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function localDateTimeValue(date = new Date()) {
  return `${dateKey(date)}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function walletFormValue(wallet = null) {
  return wallet
    ? { id: wallet.id, name: wallet.name, openingBalance: wallet.openingBalance, archived: wallet.archived }
    : { id: '', name: '', openingBalance: 0, archived: false }
}

function transactionFormValue(transaction = null, kind = 'expense') {
  if (!transaction) {
    // A new transaction intentionally starts without a category selection.
    return { id: '', kind, amount: '', categoryId: '', walletId: '', sourceWalletId: '', targetWalletId: '', occurredAt: localDateTimeValue(), note: '' }
  }
  const occurred = new Date(transaction.occurredAt)
  return {
    id: transaction.id,
    kind: transaction.kind,
    amount: transaction.amount,
    categoryId: transaction.categoryId || '',
    walletId: transaction.walletId || '',
    sourceWalletId: transaction.sourceWalletId || '',
    targetWalletId: transaction.targetWalletId || '',
    occurredAt: localDateTimeValue(occurred),
    note: transaction.note || ''
  }
}

const wallets = ref([])
const categories = ref([])
const transactions = ref([])
const savingSummary = ref({ total: 0, internal: 0, external: 0 })
const loading = ref(true)
const busy = ref(false)
const error = ref('')
const walletFormOpen = ref(false)
const transactionFormOpen = ref(false)
const categoryFormOpen = ref(false)
const walletForm = reactive(walletFormValue())
const categoryForm = reactive({ id: '', kind: 'expense', name: '' })
const transactionForm = reactive(transactionFormValue())
const period = ref('month')
const referenceDate = ref(dateKey())
const customStart = ref(`${dateKey().slice(0, 7)}-01`)
const customEnd = ref(dateKey())
const search = ref('')
const filterKind = ref('')
const filterCategoryId = ref('')
const filterWalletId = ref('')

const rangeError = computed(() => {
  try {
    periodRange({ period: period.value, date: referenceDate.value, customStart: customStart.value, customEnd: customEnd.value })
    return ''
  } catch (cause) { return cause.message }
})
const range = computed(() => {
  try {
    return periodRange({ period: period.value, date: referenceDate.value, customStart: customStart.value, customEnd: customEnd.value })
  } catch {
    const from = customStart.value || referenceDate.value
    return { from, to: customEnd.value >= from ? customEnd.value : from }
  }
})
const balances = computed(() => calculateWalletBalances(wallets.value, transactions.value))
const available = computed(() => totalAvailableBalance(wallets.value, transactions.value))
const negativeWallets = computed(() => wallets.value
  .map(wallet => ({ ...wallet, balance: balances.value.get(wallet.id) }))
  .filter(wallet => wallet.balance < 0))
const report = computed(() => buildReport(transactions.value, categories.value, range.value))

const visibleTransactions = computed(() => filterTransactions(transactions.value, {
  ...range.value,
  kind: filterKind.value,
  categoryId: filterCategoryId.value,
  walletId: filterWalletId.value,
  search: search.value,
  categories: categories.value,
  wallets: wallets.value
}))

const recentTransactions = computed(() => [...transactions.value]
  .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt)).slice(0, 4))
const maxCategoryExpense = computed(() => Math.max(1, ...report.value.categories.map(item => item.amount)))
const maxTrendValue = computed(() => Math.max(1, ...report.value.trend.flatMap(item => [item.income, item.expense])))

watch(() => transactionForm.kind, kind => {
  if (transactionForm.categoryId && !categories.value.some(item => item.id === transactionForm.categoryId && item.kind === kind)) {
    transactionForm.categoryId = ''
  }
})

const activeCategoriesForForm = computed(() => categories.value.filter(item =>
  item.kind === transactionForm.kind && (!item.archived || item.id === transactionForm.categoryId)))

function categoryName(id) {
  return categories.value.find(item => item.id === id)?.name || 'Kategori arsip'
}

function walletName(id) {
  return wallets.value.find(item => item.id === id)?.name || 'Wallet arsip'
}

function transactionTitle(transaction) {
  if (transaction.kind === 'transfer') return `${walletName(transaction.sourceWalletId)} → ${walletName(transaction.targetWalletId)}`
  if (transaction.kind === 'saving_contribution') return `${transaction.savingGoalName || 'Saving'} · ${transaction.sourceType === 'external' ? 'dana eksternal' : walletName(transaction.walletId)}`
  if (transaction.kind === 'saving_withdrawal') return `${transaction.savingGoalName || 'Saving'} · ${transaction.sourceType === 'external' ? 'penarikan eksternal' : `→ ${walletName(transaction.walletId)}`}`
  return categoryName(transaction.categoryId)
}

function kindLabel(kind) {
  return {
    income: 'Pemasukan', expense: 'Pengeluaran', transfer: 'Transfer wallet',
    saving_contribution: 'Alokasi Saving', saving_withdrawal: 'Penarikan Saving'
  }[kind] || 'Transaksi'
}

function signedAmount(transaction) {
  if (transaction.kind === 'saving_contribution') return `${transaction.sourceType === 'external' ? '+' : '−'}${formatRupiah(transaction.amount)}`
  if (transaction.kind === 'saving_withdrawal') return `${transaction.sourceType === 'external' ? '−' : '+'}${formatRupiah(transaction.amount)}`
  if (transaction.kind === 'expense') return `−${formatRupiah(transaction.amount)}`
  if (transaction.kind === 'transfer') return formatRupiah(transaction.amount)
  return `+${formatRupiah(transaction.amount)}`
}

function occurredLabel(value) {
  return new Date(value).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })
}

async function refresh() {
  if (!auth.userId) return
  error.value = ''
  try {
    const [data, savingData] = await Promise.all([listFinanceData(auth.userId), listSavingData(auth.userId)])
    wallets.value = data.wallets.sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name, 'id'))
    categories.value = data.categories
    transactions.value = data.transactions
    savingSummary.value = savingData.summary
  } catch (cause) { error.value = cause.message }
  finally { loading.value = false }
}

function resetWalletForm() {
  Object.assign(walletForm, walletFormValue())
}

function openWalletForm(wallet = null) {
  Object.assign(walletForm, walletFormValue(wallet))
  walletFormOpen.value = true
  error.value = ''
}

async function submitWallet() {
  busy.value = true
  error.value = ''
  try {
    await saveWallet(auth.userId, { ...walletForm, openingBalance: Number(walletForm.openingBalance) })
    walletFormOpen.value = false
    resetWalletForm()
    await refresh()
  } catch (cause) { error.value = cause.message }
  finally { busy.value = false }
}

async function toggleWallet(wallet) {
  const action = wallet.archived ? 'aktifkan kembali' : 'arsipkan'
  if (!window.confirm(`${action[0].toUpperCase()}${action.slice(1)} wallet “${wallet.name}”? Riwayat transaksi tetap disimpan.`)) return
  try { await archiveWallet(auth.userId, wallet.id, !wallet.archived); await refresh() }
  catch (cause) { error.value = cause.message }
}

function openTransactionForm(transaction = null, kind = 'expense') {
  Object.assign(transactionForm, transactionFormValue(transaction, kind))
  transactionFormOpen.value = true
  error.value = ''
}

async function submitTransaction() {
  busy.value = true
  error.value = ''
  try {
    const occurredAt = new Date(transactionForm.occurredAt)
    if (Number.isNaN(occurredAt.getTime())) throw new TypeError('Tanggal dan waktu transaksi tidak valid.')
    const value = {
      ...transactionForm,
      amount: Number(transactionForm.amount),
      occurredAt: occurredAt.toISOString(),
      categoryId: transactionForm.kind === 'transfer' ? null : transactionForm.categoryId || null,
      walletId: transactionForm.kind === 'transfer' ? null : transactionForm.walletId || null,
      sourceWalletId: transactionForm.kind === 'transfer' ? transactionForm.sourceWalletId : null,
      targetWalletId: transactionForm.kind === 'transfer' ? transactionForm.targetWalletId : null
    }
    await saveTransaction(auth.userId, value)
    transactionFormOpen.value = false
    await refresh()
  } catch (cause) { error.value = cause.message }
  finally { busy.value = false }
}

async function removeTransaction(transaction) {
  if (!window.confirm(`Hapus ${kindLabel(transaction.kind).toLowerCase()} ${formatRupiah(transaction.amount)}?`)) return
  try { await deleteTransaction(auth.userId, transaction.id); await refresh() }
  catch (cause) { error.value = cause.message }
}

function resetCategoryForm() {
  Object.assign(categoryForm, { id: '', kind: 'expense', name: '' })
}

function openCategoryForm(category = null) {
  Object.assign(categoryForm, category
    ? { id: category.id, kind: category.kind, name: category.name }
    : { id: '', kind: 'expense', name: '' })
  categoryFormOpen.value = true
  error.value = ''
}

async function submitCategory() {
  try {
    await saveCategory(auth.userId, { ...categoryForm })
    categoryFormOpen.value = false
    resetCategoryForm()
    await refresh()
  } catch (cause) { error.value = cause.message }
}

async function toggleCategory(category) {
  if (category.archived) {
    try { await saveCategory(auth.userId, { ...category, archived: false }); await refresh() }
    catch (cause) { error.value = cause.message }
    return
  }
  const used = transactions.value.some(item => item.categoryId === category.id)
  const explanation = used
    ? 'Kategori akan diarsipkan dan tetap tampil pada riwayat.'
    : 'Kategori yang belum dipakai akan dihapus.'
  if (!window.confirm(`${explanation} Lanjutkan?`)) return
  try { await archiveCategory(auth.userId, category.id); await refresh() }
  catch (cause) { error.value = cause.message }
}

async function syncFinished(event) {
  if (event.detail?.userId === auth.userId) await refresh()
}

onMounted(async () => {
  await refresh()
  window.addEventListener('segoo:sync-complete', syncFinished)
})

onBeforeUnmount(() => window.removeEventListener('segoo:sync-complete', syncFinished))
</script>

<template>
  <section class="finance-page" aria-labelledby="finance-heading">
    <header class="finance-heading">
      <div><p class="eyebrow">Pemasukan &amp; Pengeluaran</p><h1 id="finance-heading">Uang yang masuk, keluar, dan tersedia.</h1></div>
      <div class="finance-primary-actions">
        <button type="button" @click="openTransactionForm(null, 'income')">Catat pemasukan</button>
        <button type="button" class="quiet-button" @click="openTransactionForm(null, 'expense')">Catat pengeluaran</button>
        <button type="button" class="quiet-button" @click="openTransactionForm(null, 'transfer')">Transfer wallet</button>
      </div>
    </header>

    <p v-if="error" class="finance-error" role="alert">{{ error }}</p>
    <p v-if="loading" class="muted">Memuat data keuangan…</p>

    <section class="finance-summary" aria-label="Ringkasan keuangan">
      <div class="summary-item">
        <span>Saldo tersedia</span>
        <strong>{{ formatRupiah(available) }}</strong>
        <small>Jumlah saldo seluruh wallet, termasuk wallet arsip.</small>
      </div>
      <div class="summary-item savings-summary">
        <span>Total simpanan</span>
        <strong>{{ formatRupiah(savingSummary.total) }}</strong>
        <small>Internal {{ formatRupiah(savingSummary.internal) }} · eksternal {{ formatRupiah(savingSummary.external) }}. Terpisah dari saldo wallet.</small>
      </div>
      <div class="summary-item">
        <span>Pemasukan periode</span><strong>{{ formatRupiah(report.income) }}</strong>
      </div>
      <div class="summary-item">
        <span>Pengeluaran periode</span><strong>{{ formatRupiah(report.expense) }}</strong>
      </div>
    </section>

    <section v-if="negativeWallets.length" class="reconciliation-warning" role="alert">
      <h2>Saldo perlu direkonsiliasi</h2>
      <p>Transaksi dari beberapa perangkat offline dapat tiba bersama. Semua transaksi tetap disimpan; periksa wallet berikut dan edit atau hapus pencatatan yang keliru. Pengeluaran baru akan ditolak sampai saldonya kembali tidak negatif.</p>
      <ul><li v-for="wallet in negativeWallets" :key="wallet.id">{{ wallet.name }}: {{ formatRupiah(wallet.balance) }}</li></ul>
    </section>

    <section class="finance-section" aria-labelledby="wallet-heading">
      <header class="section-heading">
        <div><p class="eyebrow">Wallet</p><h2 id="wallet-heading">Saldo per wallet</h2></div>
        <button type="button" @click="openWalletForm()">Tambah wallet</button>
      </header>
      <form v-if="walletFormOpen" class="finance-editor" @submit.prevent="submitWallet">
        <h3>{{ walletForm.id ? 'Edit wallet' : 'Wallet baru' }}</h3>
        <div class="finance-form-grid">
          <label>Nama wallet<input v-model="walletForm.name" required maxlength="80"></label>
          <label>Saldo awal (Rp)<input v-model.number="walletForm.openingBalance" type="number" min="0" step="1" required></label>
        </div>
        <p class="muted">Saldo awal bukan transaksi pemasukan. Saldo eksternal yang sudah dimiliki dapat dimasukkan di sini.</p>
        <div class="form-actions"><button :disabled="busy" type="submit">Simpan wallet</button><button type="button" class="quiet-button" @click="walletFormOpen = false">Batal</button></div>
      </form>
      <p v-if="!wallets.length" class="empty-finance">Belum ada wallet. Tambahkan wallet dan saldo awal untuk mulai mencatat.</p>
      <div v-else class="wallet-list">
        <article v-for="wallet in wallets" :key="wallet.id" class="wallet-row">
          <div><h3>{{ wallet.name }} <span v-if="wallet.archived" class="archive-label">Arsip</span></h3><p class="activity-meta">Saldo awal {{ formatRupiah(wallet.openingBalance) }}</p></div>
          <strong :class="{ 'negative-value': balances.get(wallet.id) < 0 }">{{ formatRupiah(balances.get(wallet.id)) }}</strong>
          <div class="row-actions"><button type="button" class="quiet-button" @click="openWalletForm(wallet)">Edit</button><button type="button" class="quiet-button" @click="toggleWallet(wallet)">{{ wallet.archived ? 'Aktifkan' : 'Arsipkan' }}</button></div>
        </article>
      </div>
    </section>

    <form v-if="transactionFormOpen" class="finance-editor" @submit.prevent="submitTransaction">
      <header class="editor-heading"><h2>{{ transactionForm.id ? 'Edit transaksi' : 'Transaksi baru' }}</h2><button type="button" class="quiet-button" @click="transactionFormOpen = false">Tutup</button></header>
      <div class="finance-form-grid">
        <label>Jenis
          <select v-model="transactionForm.kind"><option value="income">Pemasukan</option><option value="expense">Pengeluaran</option><option value="transfer">Transfer antar-wallet</option></select>
        </label>
        <label>Nominal (Rp)<input v-model.number="transactionForm.amount" type="number" min="1" step="1" required inputmode="numeric"></label>
        <label>Tanggal dan waktu<input v-model="transactionForm.occurredAt" type="datetime-local" required></label>
        <template v-if="transactionForm.kind === 'transfer'">
          <label>Dari wallet
            <select v-model="transactionForm.sourceWalletId" required><option value="">Pilih wallet sumber</option><option v-for="wallet in wallets.filter(item => !item.archived || item.id === transactionForm.sourceWalletId)" :key="wallet.id" :value="wallet.id">{{ wallet.name }}</option></select>
          </label>
          <label>Ke wallet
            <select v-model="transactionForm.targetWalletId" required><option value="">Pilih wallet tujuan</option><option v-for="wallet in wallets.filter(item => !item.archived || item.id === transactionForm.targetWalletId)" :key="wallet.id" :value="wallet.id">{{ wallet.name }}</option></select>
          </label>
        </template>
        <template v-else>
          <label>Wallet
            <select v-model="transactionForm.walletId" required><option value="">Pilih wallet</option><option v-for="wallet in wallets.filter(item => !item.archived || item.id === transactionForm.walletId)" :key="wallet.id" :value="wallet.id">{{ wallet.name }}</option></select>
          </label>
          <label>Kategori
            <select v-model="transactionForm.categoryId" required><option value="">Pilih kategori</option><option v-for="category in activeCategoriesForForm" :key="category.id" :value="category.id">{{ category.name }}{{ category.archived ? ' (arsip)' : '' }}</option></select>
          </label>
        </template>
        <label class="finance-form-wide">Catatan opsional<textarea v-model="transactionForm.note" rows="2" maxlength="500"></textarea></label>
      </div>
      <p v-if="transactionForm.kind === 'transfer'" class="muted">Transfer mengurangi wallet sumber dan menambah wallet tujuan. Transfer tidak masuk laporan pemasukan atau pengeluaran.</p>
      <div class="form-actions"><button :disabled="busy" type="submit">Simpan {{ kindLabel(transactionForm.kind).toLowerCase() }}</button><button type="button" class="quiet-button" @click="transactionFormOpen = false">Batal</button></div>
    </form>

    <section class="finance-section" aria-labelledby="transactions-heading">
      <header class="section-heading"><div><p class="eyebrow">Ledger</p><h2 id="transactions-heading">Riwayat transaksi</h2></div><span class="muted">{{ visibleTransactions.length }} transaksi</span></header>
      <div class="transaction-filters">
        <label class="search-field">Cari<input v-model="search" type="search" placeholder="Catatan, kategori, atau wallet"></label>
        <label>Jenis<select v-model="filterKind"><option value="">Semua</option><option value="income">Pemasukan</option><option value="expense">Pengeluaran</option><option value="transfer">Transfer</option><option value="saving_contribution">Alokasi Saving</option><option value="saving_withdrawal">Penarikan Saving</option></select></label>
        <label>Kategori<select v-model="filterCategoryId"><option value="">Semua kategori</option><option v-for="category in categories" :key="category.id" :value="category.id">{{ category.name }}{{ category.archived ? ' (arsip)' : '' }}</option></select></label>
        <label>Wallet<select v-model="filterWalletId"><option value="">Semua wallet</option><option v-for="wallet in wallets" :key="wallet.id" :value="wallet.id">{{ wallet.name }}{{ wallet.archived ? ' (arsip)' : '' }}</option></select></label>
      </div>
      <p v-if="!visibleTransactions.length" class="empty-finance">Belum ada transaksi pada filter ini.</p>
      <div v-else class="transaction-list">
        <article v-for="transaction in visibleTransactions" :key="transaction.id" class="transaction-row">
          <div><strong>{{ transactionTitle(transaction) }}</strong><p class="activity-meta">{{ kindLabel(transaction.kind) }} · {{ occurredLabel(transaction.occurredAt) }}<span v-if="transaction.note"> · {{ transaction.note }}</span></p></div>
          <strong :class="{ 'expense-value': ['expense', 'saving_contribution'].includes(transaction.kind), 'income-value': ['income', 'saving_withdrawal'].includes(transaction.kind) }">{{ signedAmount(transaction) }}</strong>
          <div v-if="!['saving_contribution', 'saving_withdrawal'].includes(transaction.kind)" class="row-actions"><button type="button" class="quiet-button" @click="openTransactionForm(transaction)">Edit</button><button type="button" class="quiet-button danger-button" @click="removeTransaction(transaction)">Hapus</button></div>
          <small v-else class="muted">Kelola di Saving</small>
        </article>
      </div>
    </section>

    <section class="finance-section" aria-labelledby="report-heading">
      <header class="section-heading"><div><p class="eyebrow">Laporan</p><h2 id="report-heading">Arus uang</h2></div></header>
      <div class="report-controls">
        <label>Periode<select v-model="period"><option value="day">Harian</option><option value="week">Mingguan</option><option value="month">Bulanan</option><option value="year">Tahunan</option><option value="custom">Kustom</option></select></label>
        <label v-if="period !== 'custom'">Tanggal acuan<input v-model="referenceDate" type="date"></label>
        <template v-else><label>Dari<input v-model="customStart" type="date"></label><label>Sampai<input v-model="customEnd" type="date"></label></template>
      </div>
      <p v-if="rangeError" class="finance-error" role="alert">{{ rangeError }}</p>
      <p class="report-period">{{ range.from }} – {{ range.to }}</p>
      <div class="report-totals"><p>Pemasukan <strong>{{ formatRupiah(report.income) }}</strong></p><p>Pengeluaran <strong>{{ formatRupiah(report.expense) }}</strong></p><p>Selisih <strong>{{ formatRupiah(report.net) }}</strong></p></div>
      <div class="report-charts">
        <section aria-labelledby="category-chart-heading">
          <h3 id="category-chart-heading">Pengeluaran per kategori</h3>
          <p v-if="!report.categories.length" class="empty-finance">Belum ada data pengeluaran.</p>
          <div v-for="item in report.categories" :key="item.id" class="bar-row">
            <span>{{ item.name }}</span><div class="bar-track"><div class="bar-fill expense-bar" :style="{ width: `${Math.max(2, item.amount / maxCategoryExpense * 100)}%` }"></div></div><strong>{{ formatRupiah(item.amount) }}</strong>
          </div>
        </section>
        <section aria-labelledby="trend-chart-heading">
          <h3 id="trend-chart-heading">Tren {{ report.granularity === 'day' ? 'harian' : report.granularity === 'week' ? 'mingguan' : 'bulanan' }}</h3>
          <p class="chart-legend"><span class="income-dot"></span>Pemasukan <span class="expense-dot"></span>Pengeluaran</p>
          <div v-for="item in report.trend" :key="item.key" class="trend-row">
            <span>{{ item.key }}</span>
            <div class="trend-bars"><div class="bar-track"><div class="bar-fill income-bar" :style="{ width: `${item.income ? Math.max(2, item.income / maxTrendValue * 100) : 0}%` }"></div></div><div class="bar-track"><div class="bar-fill expense-bar" :style="{ width: `${item.expense ? Math.max(2, item.expense / maxTrendValue * 100) : 0}%` }"></div></div></div>
            <small>{{ formatRupiah(item.income) }} / {{ formatRupiah(item.expense) }}</small>
          </div>
        </section>
      </div>
    </section>

    <details class="finance-section category-manager">
      <summary>Kelola kategori</summary>
      <div class="section-heading"><p class="muted">Kategori income dan expense terpisah. Kategori yang sudah dipakai akan diarsipkan agar riwayat tetap terbaca.</p><button type="button" @click="openCategoryForm()">Kategori baru</button></div>
      <form v-if="categoryFormOpen" class="finance-editor" @submit.prevent="submitCategory">
        <div class="finance-form-grid"><label>Jenis<select v-model="categoryForm.kind"><option value="income">Pemasukan</option><option value="expense">Pengeluaran</option></select></label><label>Nama kategori<input v-model="categoryForm.name" required maxlength="60"></label></div>
        <div class="form-actions"><button type="submit">Simpan kategori</button><button type="button" class="quiet-button" @click="categoryFormOpen = false">Batal</button></div>
      </form>
      <div v-for="kind in ['income', 'expense']" :key="kind" class="category-group">
        <h3>{{ kindLabel(kind) }}</h3>
        <div v-for="category in categories.filter(item => item.kind === kind)" :key="category.id" class="category-row">
          <span>{{ category.name }} <small v-if="category.archived">· arsip</small></span>
          <div class="row-actions"><button type="button" class="quiet-button" @click="openCategoryForm(category)">Edit</button><button type="button" class="quiet-button" @click="toggleCategory(category)">{{ category.archived ? 'Aktifkan' : 'Arsipkan' }}</button></div>
        </div>
      </div>
    </details>

    <section class="finance-section recent-finance" aria-labelledby="recent-heading">
      <h2 id="recent-heading">Aktivitas terbaru</h2>
      <ul><li v-for="transaction in recentTransactions" :key="transaction.id">{{ occurredLabel(transaction.occurredAt) }} · {{ transactionTitle(transaction) }} · {{ signedAmount(transaction) }}</li></ul>
      <p v-if="!recentTransactions.length" class="empty-finance">Belum ada aktivitas transaksi.</p>
    </section>
  </section>
</template>
