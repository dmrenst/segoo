<script setup>
import { onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { auth } from '../lib/auth'
import { getAiPreferences, saveAiProfile } from '../lib/ai-data'

const profile = ref(null)
const error = ref('')
const busy = ref(false)

onMounted(async () => {
  try { profile.value = (await getAiPreferences(auth.userId)).profile }
  catch (cause) { error.value = cause.message }
})

async function acknowledge() {
  busy.value = true
  try { profile.value = await saveAiProfile(auth.userId, { memoryNoticeAcknowledged: true }) }
  catch (cause) { error.value = cause.message }
  finally { busy.value = false }
}
</script>

<template>
  <main class="ai-foundation">
    <h1>AI Mentor</h1>
    <section v-if="profile && !profile.memoryNoticeAcknowledged" class="privacy-notice" aria-labelledby="memory-notice-title">
      <h2 id="memory-notice-title">Tentang AI Memory</h2>
      <p>Auto-save memory aktif. Pada versi berikutnya, AI dapat menyimpan ringkasan singkat yang berguna untuk percakapan mendatang. AI tidak akan menyimpan seluruh percakapan mentah; informasi sensitif harus dihindari. Anda dapat mematikan auto-save serta melihat, mengoreksi, atau menghapus memory kapan saja di Settings.</p>
      <p>Izin membaca AI Memory terpisah dari izin membaca Daily Schedule, P/P Finance, dan Saving. Semua izin data modul saat ini mati secara default.</p>
      <button :disabled="busy" @click="acknowledge">Saya mengerti</button>
    </section>
    <p v-else-if="profile" class="muted">Fondasi privasi AI siap. Percakapan dengan provider AI belum tersedia.</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p><RouterLink to="/settings">Atur privasi, akses data, dan AI Memory</RouterLink></p>
  </main>
</template>
