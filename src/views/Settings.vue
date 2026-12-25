<script setup>
import { onMounted, ref } from 'vue'
import { auth } from '../lib/auth'
import { supabase } from '../lib/supabase'
import { getSyncOverview, resolveConflict, setAiChatSyncEnabled, setAutomaticSync, syncNow } from '../lib/sync'
import { deleteAiMemory, getAiPreferences, listAiMemory, saveAiAccess, saveAiMemory, saveAiProfile } from '../lib/ai-data'
import { AI_DATA_MODULES } from '../lib/ai-domain'

const error = ref('')
const busy = ref(false)
const automatic = ref(true)
const overview = ref({ pending: 0, blocked: 0, conflicts: [], lastSync: null })
const aiProfile = ref({ personality: 'normal', customInstructions: '', autoSaveMemory: true, memoryNoticeAcknowledged: false })
const aiAccess = ref({ allowedModules: [], memoryAccessEnabled: false })
const aiAccessVerified = ref(false)
const chatSyncEnabled = ref(false)
const memories = ref([])
const memoryDraft = ref({ content: '', kind: 'preference' })
const aiBusy = ref(false)
const moduleLabels = { schedule: 'Daily Schedule', finance: 'P/P Finance', saving: 'Saving' }

async function refresh() {
  if (!auth.userId) return
  try {
    overview.value = await getSyncOverview(auth.userId)
    automatic.value = overview.value.automatic
    const preferences = await getAiPreferences(auth.userId)
    aiProfile.value = preferences.profile
    aiAccess.value = preferences.access
    aiAccessVerified.value = preferences.accessVerified
    chatSyncEnabled.value = preferences.chatSyncEnabled
    memories.value = await listAiMemory(auth.userId)
  } catch (cause) {
    error.value = cause.message
  }
}

async function reloadAiAccess() {
  const preferences = await getAiPreferences(auth.userId)
  aiAccess.value = preferences.access
  aiAccessVerified.value = preferences.accessVerified
}

async function saveProfile() {
  try { aiProfile.value = await saveAiProfile(auth.userId, aiProfile.value) }
  catch (cause) { error.value = cause.message }
}

async function toggleModule(module, enabled) {
  const allowedModules = enabled
    ? [...new Set([...aiAccess.value.allowedModules, module])]
    : aiAccess.value.allowedModules.filter(item => item !== module)
  try { aiAccess.value = await saveAiAccess(auth.userId, { allowedModules }) }
  catch (cause) { error.value = cause.message; await reloadAiAccess() }
}

async function toggleMemoryAccess() {
  try { aiAccess.value = await saveAiAccess(auth.userId, { memoryAccessEnabled: aiAccess.value.memoryAccessEnabled }) }
  catch (cause) { error.value = cause.message; await reloadAiAccess() }
}

async function revokeAllModules() {
  try { aiAccess.value = await saveAiAccess(auth.userId, { allowedModules: [] }) }
  catch (cause) { error.value = cause.message; await reloadAiAccess() }
}

async function allowAllModules() {
  try { aiAccess.value = await saveAiAccess(auth.userId, { allowedModules: [...AI_DATA_MODULES] }) }
  catch (cause) { error.value = cause.message; await reloadAiAccess() }
}

async function toggleChatSync() {
  aiBusy.value = true
  try {
    const result = await setAiChatSyncEnabled(auth.userId, chatSyncEnabled.value)
    if (result.conflicts) error.value = `${result.conflicts} percakapan lokal menunggu penyelesaian konflik sebelum dapat disinkronkan.`
    await refresh()
  } catch (cause) { error.value = cause.message }
  finally { aiBusy.value = false }
}

async function addMemory() {
  try {
    await saveAiMemory(auth.userId, { ...memoryDraft.value, source: 'user' })
    memoryDraft.value = { content: '', kind: 'preference' }
    memories.value = await listAiMemory(auth.userId)
  } catch (cause) { error.value = cause.message }
}

async function removeMemory(memory) {
  if (!window.confirm(`Hapus memory “${memory.content.slice(0, 50)}”?`)) return
  try { await deleteAiMemory(auth.userId, memory.id); memories.value = await listAiMemory(auth.userId) }
  catch (cause) { error.value = cause.message }
}

async function editMemory(memory) {
  const content = window.prompt('Koreksi AI Memory', memory.content)
  if (content === null || content.trim() === memory.content) return
  try {
    await saveAiMemory(auth.userId, { ...memory, content: content.trim(), source: 'user' })
    memories.value = await listAiMemory(auth.userId)
  } catch (cause) { error.value = cause.message }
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

function showVersion(payload, deleted, module) {
  if (deleted) return 'Rekaman ini dihapus.'
  if (module?.startsWith('ai_')) return 'Konten AI disembunyikan untuk menjaga privasi.'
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
  <label>
    <input v-model="chatSyncEnabled" type="checkbox" :disabled="aiBusy" @change="toggleChatSync">
    Sinkronkan chat AI secara terpisah
  </label>
  <p class="muted">Chat tersimpan lokal saat opsi ini mati. Sinkronisasi otomatis aplikasi tidak mengaktifkannya. Mematikannya tidak menghapus salinan cloud yang sudah ada.</p>
  <p v-if="overview.pausedChat" class="muted">{{ overview.pausedChat }} perubahan chat menunggu karena sync chat mati.</p>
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
        <pre>{{ showVersion(conflict.localPayload, conflict.localDeleted, conflict.module) }}</pre>
      </details>
      <details>
        <summary>Versi cloud · revisi {{ conflict.remote?.cloudRevision ?? 'belum ada' }}</summary>
        <pre>{{ conflict.remote ? showVersion(conflict.remote.payload, conflict.remote.deleted, conflict.module) : 'Belum ada versi cloud.' }}</pre>
      </details>
      <div class="conflict-actions">
        <button @click="chooseConflict(conflict, 'local')">Pakai versi lokal</button>
        <button class="link" @click="chooseConflict(conflict, 'cloud')">Pakai versi cloud</button>
      </div>
    </article>
  </section>

  <section aria-labelledby="ai-settings-title" class="settings-section">
    <h2 id="ai-settings-title">Privasi AI</h2>
    <p>Secara default AI tidak dapat membaca data modul. Izin dapat dicabut kapan saja.</p>
    <p class="muted">Mencabut izin hanya menghentikan akses AI; data dan riwayat pengguna tidak dihapus.</p>
    <p v-if="!aiAccessVerified" role="status">Server izin belum dapat diverifikasi. Akses pribadi dianggap ditolak dan pengaturan izin dinonaktifkan sampai koneksi server tersedia.</p>
    <fieldset>
      <legend>Akses modul</legend>
      <label v-for="module in AI_DATA_MODULES" :key="module">
        <input :checked="aiAccess.allowedModules.includes('*') || aiAccess.allowedModules.includes(module)" type="checkbox" :disabled="!aiAccessVerified || aiAccess.allowedModules.includes('*')" @change="toggleModule(module, $event.target.checked)">
        {{ moduleLabels[module] }}
      </label>
      <button class="link" :disabled="!aiAccessVerified" @click="allowAllModules">Izinkan semua modul</button>
      <button class="link" :disabled="!aiAccessVerified" @click="revokeAllModules">Cabut semua izin modul</button>
    </fieldset>
    <label><input v-model="aiAccess.memoryAccessEnabled" type="checkbox" :disabled="!aiAccessVerified" @change="toggleMemoryAccess"> Izinkan AI membaca AI Memory</label>
    <label><input v-model="aiProfile.autoSaveMemory" type="checkbox" @change="saveProfile"> Simpan AI Memory otomatis</label>
    <p class="muted">Auto-save menyimpan ringkasan relevan, bukan seluruh isi chat. Informasi credential dan nomor sensitif ditolak. Menonaktifkan auto-save tidak menghapus memory yang sudah ada.</p>
    <label for="ai-personality">Gaya AI</label>
    <select id="ai-personality" v-model="aiProfile.personality" @change="saveProfile"><option value="normal">Normal</option><option value="custom">Custom</option></select>
    <label v-if="aiProfile.personality === 'custom'" for="ai-custom">Instruksi custom</label>
    <textarea v-if="aiProfile.personality === 'custom'" id="ai-custom" v-model="aiProfile.customInstructions" maxlength="1200" @change="saveProfile" />
    <h3>AI Memory</h3>
    <form @submit.prevent="addMemory">
      <label for="memory-content">Tambah ringkasan memory</label>
      <textarea id="memory-content" v-model="memoryDraft.content" maxlength="700" required />
      <label for="memory-kind">Jenis</label>
      <select id="memory-kind" v-model="memoryDraft.kind"><option value="preference">Preferensi</option><option value="goal">Tujuan</option><option value="habit">Kebiasaan</option><option value="context">Konteks</option><option value="other">Lainnya</option></select>
      <button>Simpan memory</button>
    </form>
    <ul v-if="memories.length" class="ai-memory-list">
      <li v-for="memory in memories" :key="memory.id"><span>{{ memory.content }}</span><button class="link" @click="editMemory(memory)">Koreksi</button><button class="link" @click="removeMemory(memory)">Hapus</button></li>
    </ul>
    <p v-else class="muted">Belum ada AI Memory.</p>
  </section>

  <h2>Akun</h2>
  <button @click="logout">Keluar</button>
  <p role="alert">{{ error }}</p>
</template>
