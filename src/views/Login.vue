<script setup>
import { ref } from 'vue'
import { supabase } from '../lib/supabase'
import { auth } from '../lib/auth'
const email = ref(''), password = ref(''), signup = ref(false), busy = ref(false), message = ref('')

async function submit() {
  if (!supabase) return (message.value = 'Supabase belum dikonfigurasi. Isi file .env.')
  busy.value = true
  message.value = ''
  try {
    const cred = { email: email.value.trim(), password: password.value }
    const { data, error } = signup.value
      ? await supabase.auth.signUp(cred)
      : await supabase.auth.signInWithPassword(cred)
    if (error) message.value = error.message
    else if (!data.session) message.value = 'Cek email Anda untuk konfirmasi.'
  } catch {
    message.value = 'Tidak bisa terhubung. Login pertama membutuhkan internet.'
  } finally { busy.value = false }
}
</script>

<template>
  <form class="login" @submit.prevent="submit">
    <img src="/icon-192.png" alt="" width="72">
    <h1>SEGOO</h1>
    <p class="muted">Grow through everyday life.</p>
    <label>Email <input v-model="email" type="email" required autocomplete="email"></label>
    <label>Password <input v-model="password" type="password" required minlength="8"
      :autocomplete="signup ? 'new-password' : 'current-password'"></label>
    <button :disabled="busy">{{ signup ? 'Daftar' : 'Masuk' }}</button>
    <button type="button" class="link" @click="signup = !signup">
      {{ signup ? 'Sudah punya akun? Masuk' : 'Belum punya akun? Daftar' }}
    </button>
    <p v-if="auth.error" role="alert">{{ auth.error }}</p>
    <p role="status">{{ message }}</p>
  </form>
</template>
