<script setup>
import { onMounted, ref } from 'vue'
import { auth } from '../lib/auth'
import { supabase } from '../lib/supabase'
import { getSyncOverview, resolveConflict, setAutomaticSync, syncNow } from '../lib/sync'

const error = ref('')
const busy = ref(false)
const automatic = ref(true)
const overview = ref({ pending: 0, blocked: 0, conflicts: [], lastSync: null })

async function refresh() {
  if (!auth.userId) return
  try {
    overview.value = await getSyncOverview(auth.userId)
    automatic.value = overview.value.automatic
  } catch (cause) {
    error.value = cause.message
  }
}

async function sync() {
  busy.value = true
  error.value = ''
  try {
    await syncNow(auth.userId)
    await refresh()
  } catch (cause) {
    error.value = cause.message
  } finally { busy.value = false }
}

async function changeAutomatic() {
  try { await setAutomaticSync(auth.userId, automatic.value) }
  catch (cause) { error.value = cause.message }
}

async function chooseConflict(conflict, choice) {
  error.value = ''
  try {
    await resolveConflict(auth.userId, conflict.operationId, choice)
    await refresh()
  } catch (cause) {
    error.value = cause.message
  }
}

function showVersion(payload, deleted) {
  if (deleted) return 'Rekaman ini dihapus.'
  return JSON.stringify(payload, null, 2)
}

async function logout() {
  const res = await supabase?.auth.signOut({ scope: 'local' })
  error.value = res?.error?.message || ''
}

onMounted(refresh)
</script>

<template>
  <h1>Settings</h1>
  <h2>Profil</h2>
  <p>{{ auth.email || 'Sesi offline' }}</p>
  <h2>Sinkronisasi</h2>
  <label>
    <input v-model="automatic" type="checkbox" @change="changeAutomatic">
    Sinkronkan otomatis saat tersambung
  </label>
  <p class="muted">
    Antrean lokal: {{ overview.pending }} perubahan
    <span v-if="overview.blocked">; {{ overview.blocked }} menunggu penyelesaian konflik</span>.
  </p>
  <p v-if="overview.lastSync" class="muted" role="status">
    Sinkronisasi terakhir: {{ overview.lastSync.status }} · {{ new Date(overview.lastSync.at).toLocaleString('id-ID') }}
  </p>
  <p v-if="overview.lastSync?.message" role="alert">{{ overview.lastSync.message }}</p>
  <button :disabled="busy" @click="sync">{{ busy ? 'Menyinkronkan…' : 'Sinkronkan sekarang' }}</button>

  <section v-if="overview.conflicts.length" aria-labelledby="conflict-title">
    <h2 id="conflict-title">Perlu keputusan Anda</h2>
    <article v-for="conflict in overview.conflicts" :key="conflict.operationId" class="sync-conflict">
      <p><strong>{{ conflict.module }} · {{ conflict.recordId }}</strong></p>
      <p class="muted">Data lokal dan cloud berubah dari revisi yang sama. Pilih versi yang ingin dipakai.</p>
      <details>
        <summary>Versi lokal</summary>
        <pre>{{ showVersion(conflict.localPayload, conflict.localDeleted) }}</pre>
      </details>
      <details>
        <summary>Versi cloud · revisi {{ conflict.remote?.cloudRevision ?? 'belum ada' }}</summary>
        <pre>{{ conflict.remote ? showVersion(conflict.remote.payload, conflict.remote.deleted) : 'Belum ada versi cloud.' }}</pre>
      </details>
      <div class="conflict-actions">
        <button @click="chooseConflict(conflict, 'local')">Pakai versi lokal</button>
        <button class="link" @click="chooseConflict(conflict, 'cloud')">Pakai versi cloud</button>
      </div>
    </article>
  </section>

  <h2>Akun</h2>
  <button @click="logout">Keluar</button>
  <p role="alert">{{ error }}</p>
</template>
