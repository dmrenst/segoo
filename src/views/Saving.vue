<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { auth } from '../lib/auth'
import { calculateWalletBalances, formatRupiah } from '../lib/finance-domain'
import { listFinanceData } from '../lib/finance'
import { deleteSavingEntry, deleteSavingGoal, listSavingData, saveSavingEntry, saveSavingGoal } from '../lib/saving'
import { isReminderDue, nextReminderDate } from '../lib/saving-domain'

function dateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function localDateTimeValue(date = new Date()) {
  return `${dateKey(date)}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function emptyGoal() {
  return { id: '', name: '', description: '', type: 'general', customType: '', targetAmount: '', targetDate: '', externalOpeningBalance: 0, status: 'active', archived: false,
    reminder: { enabled: false, date: '', cadence: 'once', amount: '' } }
}

function emptyEntry(goalId = '', kind = 'saving_contribution', sourceType = 'internal') {
  return { id: '', savingGoalId: goalId, kind, sourceType, walletId: '', amount: '', occurredAt: localDateTimeValue(), note: '' }
}

const goals = ref([])
const transactions = ref([])
const wallets = ref([])
const financeTransactions = ref([])
const summary = ref({ total: 0, internal: 0, external: 0, byGoal: [] })
const loading = ref(true)
const busy = ref(false)
const error = ref('')
const goalEditorOpen = ref(false)
const entryEditorOpen = ref(false)
const goalForm = reactive(emptyGoal())
const entryForm = reactive(emptyEntry())
const today = ref(dateKey())

const activeGoals = computed(() => summary.value.byGoal.filter(goal => !goal.archived))
const remindersDue = computed(() => goals.value.filter(goal => !goal.archived && goal.status === 'active' && isReminderDue(goal.reminder, today.value)))
const entriesByGoal = computed(() => {
  const result = new Map()
  for (const transaction of transactions.value) {
    if (!result.has(transaction.savingGoalId)) result.set(transaction.savingGoalId, [])
    result.get(transaction.savingGoalId).push(transaction)
  }
  for (const goal of goals.value) {
    if (goal.externalOpeningBalance > 0) {
      if (!result.has(goal.id)) result.set(goal.id, [])
      result.get(goal.id).push({ id: `external-opening:${goal.id}`, savingGoalId: goal.id, kind: 'saving_contribution', entryType: 'external_opening', sourceType: 'external', amount: goal.externalOpeningBalance, occurredAt: goal.createdAt || goal.updatedAt || new Date().toISOString() })
    }
  }
  for (const entries of result.values()) entries.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
  return result
})
const negativeGoals = computed(() => summary.value.byGoal.filter(goal => goal.internalBalance < 0 || goal.externalBalance < 0))
const negativeWallets = computed(() => {
  const balances = calculateWalletBalances(wallets.value, financeTransactions.value)
  return wallets.value.filter(wallet => (balances.get(wallet.id) || 0) < 0).map(wallet => ({ ...wallet, balance: balances.get(wallet.id) }))
})

watch(() => entryForm.sourceType, sourceType => {
  if (sourceType === 'external') entryForm.walletId = ''
})

function goalTypeLabel(goal) {
  return ({ general: 'Tabungan umum', emergency: 'Dana darurat', target: 'Target tertentu', custom: goal.customType || 'Khusus' })[goal.type] || 'Tabungan'
}

function entryLabel(entry) {
  if (entry.entryType === 'external_opening') return 'Saldo awal eksternal · bukan pemasukan'
  const movement = entry.kind === 'saving_contribution' ? 'Penambahan' : 'Penarikan'
  const source = entry.sourceType === 'external' ? 'dana eksternal' : `wallet ${wallets.value.find(wallet => wallet.id === entry.walletId)?.name || 'arsip'}`
  return `${movement} · ${source}`
}

function goalProgress(goal) {
  if (!goal.targetAmount) return null
  return Math.round(goal.balance / goal.targetAmount * 100)
}

async function refresh() {
  if (!auth.userId) return
  error.value = ''
  try {
    const [savingData, financeData] = await Promise.all([listSavingData(auth.userId), listFinanceData(auth.userId)])
    goals.value = savingData.goals.sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name, 'id'))
    transactions.value = savingData.transactions
    summary.value = savingData.summary
    wallets.value = financeData.wallets
    financeTransactions.value = financeData.transactions
  } catch (cause) { error.value = cause.message }
  finally { loading.value = false }
}

function openGoal(goal = null) {
  Object.assign(goalForm, emptyGoal(), goal ? {
    ...goal,
    targetAmount: goal.targetAmount ?? '',
    externalOpeningBalance: goal.externalOpeningBalance || 0,
    reminder: { enabled: false, date: '', cadence: 'once', amount: '', ...goal.reminder, amount: goal.reminder?.amount ?? '' }
  } : {})
  goalEditorOpen.value = true
  error.value = ''
}

async function submitGoal() {
  busy.value = true
  error.value = ''
  try {
    await saveSavingGoal(auth.userId, { ...goalForm, targetAmount: goalForm.targetAmount === '' ? null : Number(goalForm.targetAmount), externalOpeningBalance: goalForm.id ? goalForm.externalOpeningBalance : Number(goalForm.externalOpeningBalance), reminder: { ...goalForm.reminder, amount: goalForm.reminder.amount === '' ? null : Number(goalForm.reminder.amount) } })
    goalEditorOpen.value = false
    await refresh()
  } catch (cause) { error.value = cause.message }
  finally { busy.value = false }
}

async function removeGoal(goal) {
  if (!window.confirm(`Hapus tujuan “${goal.name}”? Penghapusan hanya tersedia jika belum ada saldo atau riwayat.`)) return
  try { await deleteSavingGoal(auth.userId, goal.id); await refresh() }
  catch (cause) { error.value = cause.message }
}

async function changeGoal(goal, change) {
  const action = change.archived !== undefined ? (change.archived ? 'Arsipkan' : 'Aktifkan kembali') : (change.status === 'completed' ? 'Selesaikan' : 'Aktifkan kembali')
  if (!window.confirm(`${action} tujuan “${goal.name}”? Riwayat transaksi tetap tersimpan.`)) return
  try { await saveSavingGoal(auth.userId, { ...goal, ...change }); await refresh() }
  catch (cause) { error.value = cause.message }
}

function openEntry(goal, kind = 'saving_contribution', sourceType = 'internal', reminder = null, entry = null) {
  Object.assign(entryForm, emptyEntry(goal.id, kind, sourceType), reminder?.amount ? { amount: reminder.amount } : {}, entry ? {
    ...entry,
    occurredAt: localDateTimeValue(new Date(entry.occurredAt))
  } : {})
  entryEditorOpen.value = true
  error.value = ''
}

async function submitEntry() {
  const kindLabelText = entryForm.kind === 'saving_contribution' ? 'alokasi ke Saving' : 'penarikan dari Saving'
  const sourceText = entryForm.sourceType === 'external' ? 'saldo eksternal' : `wallet ${wallets.value.find(wallet => wallet.id === entryForm.walletId)?.name || ''}`
  if (!window.confirm(`Konfirmasi ${kindLabelText} ${formatRupiah(Number(entryForm.amount))} dari/ke ${sourceText}?`)) return
  busy.value = true
  error.value = ''
  try {
    const occurredAt = new Date(entryForm.occurredAt)
    if (Number.isNaN(occurredAt.getTime())) throw new TypeError('Tanggal transaksi tidak valid.')
    await saveSavingEntry(auth.userId, { ...entryForm, amount: Number(entryForm.amount), occurredAt: occurredAt.toISOString() })
    entryEditorOpen.value = false
    await refresh()
    const goal = goals.value.find(item => item.id === entryForm.savingGoalId)
    if (!entryForm.id && entryForm.kind === 'saving_contribution' && goal?.reminder?.enabled && goal.reminder.date <= today.value) {
      const nextDate = nextReminderDate(goal.reminder, today.value)
      try {
        await saveSavingGoal(auth.userId, { ...goal, reminder: nextDate ? { ...goal.reminder, date: nextDate } : { ...goal.reminder, enabled: false } })
        await refresh()
      } catch (cause) { error.value = `Transaksi tersimpan. Pengingat belum diperbarui: ${cause.message}` }
    }
  } catch (cause) { error.value = cause.message }
  finally { busy.value = false }
}

async function removeEntry(entry) {
  if (!window.confirm(`Hapus ${entry.kind === 'saving_contribution' ? 'penambahan' : 'penarikan'} ${formatRupiah(entry.amount)}? Perubahan hanya diizinkan jika kedua saldo tetap valid.`)) return
  try { await deleteSavingEntry(auth.userId, entry.id); await refresh() }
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
  <section class="saving-page" aria-labelledby="saving-heading">
    <header class="saving-heading">
      <div><p class="eyebrow">Saving</p><h1 id="saving-heading">Tujuan simpanan dan langkah berikutnya.</h1></div>
      <button type="button" @click="openGoal()">Buat tujuan</button>
    </header>
    <p v-if="error" class="finance-error" role="alert">{{ error }}</p>
    <p v-if="loading" class="muted">Memuat data Saving…</p>

    <section class="saving-summary" aria-label="Ringkasan dana simpanan">
      <div><span>Total dana simpanan</span><strong>{{ formatRupiah(summary.total) }}</strong></div>
      <div><span>Dari wallet internal</span><strong>{{ formatRupiah(summary.internal) }}</strong></div>
      <div><span>Dana eksternal</span><strong>{{ formatRupiah(summary.external) }}</strong></div>
    </section>
    <p class="muted saving-separation">Saldo Saving dilaporkan terpisah dari saldo wallet tersedia di P/P. Alokasi internal mengurangi wallet; penarikan internal menambah wallet kembali.</p>

    <section v-if="negativeWallets.length || negativeGoals.length" class="reconciliation-warning" role="alert">
      <h2>Saldo perlu direkonsiliasi</h2>
      <p>Transaksi dari perangkat offline tetap dipertahankan. Periksa catatan yang bergabung dan koreksi transaksi secara eksplisit; SEGOO tidak membuang atau menimpa ledger.</p>
      <ul><li v-for="wallet in negativeWallets" :key="`wallet-${wallet.id}`">Wallet {{ wallet.name }}: {{ formatRupiah(wallet.balance) }}</li><li v-for="goal in negativeGoals" :key="`goal-${goal.id}`">{{ goal.name }}: sumber dana tidak mencukupi</li></ul>
    </section>

    <section v-if="remindersDue.length" class="saving-reminders" aria-labelledby="reminder-heading">
      <h2 id="reminder-heading">Pengingat menabung</h2>
      <article v-for="goal in remindersDue" :key="goal.id" class="saving-reminder-row">
        <p><strong>{{ goal.name }}</strong><span>{{ goal.reminder.amount ? ` · saran ${formatRupiah(goal.reminder.amount)}` : ' · nominal fleksibel' }}</span></p>
        <button type="button" @click="openEntry(goal, 'saving_contribution', 'internal', goal.reminder)">Catat alokasi</button>
      </article>
      <p class="muted">Pengingat tidak memindahkan uang. Setiap alokasi harus dikonfirmasi dan dapat diubah dahulu.</p>
    </section>

    <form v-if="goalEditorOpen" class="saving-editor" @submit.prevent="submitGoal">
      <header class="editor-heading"><h2>{{ goalForm.id ? 'Edit tujuan' : 'Tujuan baru' }}</h2><button type="button" class="quiet-button" @click="goalEditorOpen = false">Tutup</button></header>
      <div class="saving-form-grid">
        <label>Nama<input v-model="goalForm.name" required maxlength="80"></label>
        <label>Jenis<select v-model="goalForm.type"><option value="general">Tabungan umum</option><option value="emergency">Dana darurat</option><option value="target">Target tertentu</option><option value="custom">Jenis khusus</option></select></label>
        <label v-if="goalForm.type === 'custom'">Nama jenis khusus<input v-model="goalForm.customType" required maxlength="50"></label>
        <label>Target (Rp, opsional)<input v-model.number="goalForm.targetAmount" type="number" min="1" step="1" inputmode="numeric"></label>
        <label>Tanggal target (opsional)<input v-model="goalForm.targetDate" type="date"></label>
        <label v-if="!goalForm.id">Saldo awal eksternal (Rp)<input v-model.number="goalForm.externalOpeningBalance" type="number" min="0" step="1" inputmode="numeric"></label>
        <label class="saving-form-wide">Deskripsi opsional<textarea v-model="goalForm.description" rows="2" maxlength="500"></textarea></label>
        <fieldset class="saving-form-wide reminder-fields"><legend>Pengingat (opsional)</legend>
          <label class="inline-label"><input v-model="goalForm.reminder.enabled" type="checkbox"> Tampilkan pengingat pada tanggal</label>
          <template v-if="goalForm.reminder.enabled">
            <label>Tanggal<input v-model="goalForm.reminder.date" type="date" required></label>
            <label>Ulangi<select v-model="goalForm.reminder.cadence"><option value="once">Sekali</option><option value="weekly">Mingguan</option><option value="monthly">Bulanan</option></select></label>
            <label>Nominal saran (Rp, opsional)<input v-model.number="goalForm.reminder.amount" type="number" min="1" step="1"></label>
          </template>
        </fieldset>
      </div>
      <p v-if="!goalForm.id" class="muted">Saldo awal eksternal adalah dana yang sudah dimiliki, bukan pemasukan baru. Nilai awal tidak dapat diedit setelah tujuan tersimpan; koreksi berikutnya dicatat sebagai transaksi.</p>
      <div class="form-actions"><button :disabled="busy" type="submit">Simpan tujuan</button><button type="button" class="quiet-button" @click="goalEditorOpen = false">Batal</button></div>
    </form>

    <form v-if="entryEditorOpen" class="saving-editor" @submit.prevent="submitEntry">
      <header class="editor-heading"><h2>{{ entryForm.kind === 'saving_contribution' ? 'Catat penambahan dana' : 'Catat penarikan dana' }}</h2><button type="button" class="quiet-button" @click="entryEditorOpen = false">Tutup</button></header>
      <div class="saving-form-grid">
        <label>Tujuan<select v-model="entryForm.savingGoalId" required><option v-for="goal in activeGoals.filter(item => !item.missing)" :key="goal.id" :value="goal.id">{{ goal.name }}</option></select></label>
        <label>Jenis<select v-model="entryForm.kind"><option value="saving_contribution">Penambahan</option><option value="saving_withdrawal">Penarikan</option></select></label>
        <label>Sumber<select v-model="entryForm.sourceType"><option value="internal">Wallet internal</option><option value="external">Dana eksternal</option></select></label>
        <label v-if="entryForm.sourceType === 'internal'">Wallet<select v-model="entryForm.walletId" required><option value="">Pilih wallet</option><option v-for="wallet in wallets.filter(item => !item.archived)" :key="wallet.id" :value="wallet.id">{{ wallet.name }}</option></select></label>
        <label>Nominal (Rp)<input v-model.number="entryForm.amount" type="number" min="1" step="1" required inputmode="numeric"></label>
        <label>Tanggal dan waktu<input v-model="entryForm.occurredAt" type="datetime-local" required></label>
        <label class="saving-form-wide">Catatan opsional<textarea v-model="entryForm.note" rows="2" maxlength="500"></textarea></label>
      </div>
      <p class="muted">{{ entryForm.sourceType === 'internal' ? 'Transfer ini bukan pengeluaran atau pemasukan P/P; kedua saldo diperbarui dari ledger yang sama.' : 'Perubahan dana eksternal tidak mengubah pemasukan atau wallet P/P.' }}</p>
      <div class="form-actions"><button :disabled="busy" type="submit">Tinjau dan konfirmasi</button><button type="button" class="quiet-button" @click="entryEditorOpen = false">Batal</button></div>
    </form>

    <section class="saving-section" aria-labelledby="goals-heading">
      <header class="section-heading"><div><p class="eyebrow">Tujuan</p><h2 id="goals-heading">Dana per tujuan</h2></div></header>
      <p v-if="!goals.length" class="empty-finance">Belum ada tujuan Saving. Tabungan umum dapat dibuat tanpa target.</p>
      <div v-for="goal in summary.byGoal" :key="goal.id" class="saving-goal-row">
        <div class="saving-goal-main">
          <div class="saving-goal-title"><h3>{{ goal.name }} <span v-if="goal.archived" class="archive-label">Arsip</span><span v-else-if="goal.status === 'completed'" class="archive-label">Selesai</span><span v-if="goal.missing" class="archive-label">Perlu rekonsiliasi</span></h3><p>{{ goalTypeLabel(goal) }}<span v-if="goal.targetDate"> · Target {{ goal.targetDate }}</span></p></div>
          <strong>{{ formatRupiah(goal.balance) }}</strong>
          <div v-if="goal.targetAmount" class="saving-progress"><div class="saving-progress-label"><span>{{ formatRupiah(goal.balance) }} dari {{ formatRupiah(goal.targetAmount) }}</span><span>{{ goalProgress(goal) }}%</span></div><div class="saving-progress-track"><div class="saving-progress-fill" :style="{ width: `${Math.min(100, Math.max(0, goalProgress(goal)))}%` }"></div></div></div>
          <p v-else class="muted saving-source-line">Target opsional · {{ goal.internalBalance ? `Internal ${formatRupiah(goal.internalBalance)}` : 'Internal Rp0' }} · Eksternal {{ formatRupiah(goal.externalBalance) }}</p>
          <p v-if="goal.targetAmount" class="muted saving-source-line">Internal {{ formatRupiah(goal.internalBalance) }} · Eksternal {{ formatRupiah(goal.externalBalance) }}</p>
          <p v-if="goal.description" class="saving-description">{{ goal.description }}</p>
        </div>
        <div class="saving-row-actions">
          <button v-if="!goal.archived && goal.status === 'active' && !goal.missing" type="button" @click="openEntry(goal, 'saving_contribution')">Tambah dana</button>
          <button v-if="!goal.archived && !goal.missing" type="button" class="quiet-button" @click="openEntry(goal, 'saving_withdrawal')">Tarik dana</button>
          <button v-if="!goal.missing" type="button" class="quiet-button" @click="openGoal(goal)">Edit</button>
          <button v-if="!goal.missing" type="button" class="quiet-button" @click="changeGoal(goal, goal.archived ? { archived: false } : { archived: true })">{{ goal.archived ? 'Aktifkan' : 'Arsipkan' }}</button>
          <button v-if="!goal.archived && goal.status === 'active' && !goal.missing" type="button" class="quiet-button" @click="changeGoal(goal, { status: 'completed' })">Selesaikan</button>
          <button v-if="!goal.archived && goal.status === 'completed' && !goal.missing" type="button" class="quiet-button" @click="changeGoal(goal, { status: 'active' })">Aktifkan lagi</button>
          <button v-if="!goal.missing && !(entriesByGoal.get(goal.id)?.length) && !goal.externalOpeningBalance" type="button" class="quiet-button danger-button" @click="removeGoal(goal)">Hapus</button>
        </div>
        <details v-if="entriesByGoal.get(goal.id)?.length" class="saving-history">
          <summary>Riwayat dana ({{ entriesByGoal.get(goal.id).length }})</summary>
          <div v-for="entry in entriesByGoal.get(goal.id)" :key="entry.id" class="saving-entry-row">
            <div><strong>{{ entry.kind === 'saving_contribution' ? '+' : '−' }}{{ formatRupiah(entry.amount) }}</strong><span>{{ entryLabel(entry) }}</span><small>{{ new Date(entry.occurredAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) }}{{ entry.note ? ` · ${entry.note}` : '' }}</small></div>
            <div v-if="entry.entryType !== 'external_opening'" class="row-actions"><button type="button" class="quiet-button" @click="openEntry(goal, entry.kind, entry.sourceType || 'internal', null, entry)">Edit</button><button type="button" class="quiet-button danger-button" @click="removeEntry(entry)">Hapus</button></div>
          </div>
        </details>
      </div>
    </section>
  </section>
</template>
