<script setup>
import { inject, onBeforeUnmount, watch } from 'vue'
import { useRouter } from 'vue-router'
import { auth } from './lib/auth'
import { startAutomaticSync, stopAutomaticSync } from './lib/sync'
const nav = inject('nav')
const router = useRouter()
watch(() => auth.userId, id => router.replace(id ? '/' : '/login'))
watch(() => auth.userId, id => {
  stopAutomaticSync()
  if (id) startAutomaticSync(id)
}, { immediate: true })
onBeforeUnmount(stopAutomaticSync)
</script>

<template>
  <div :class="{ shell: auth.userId }">
    <nav v-if="auth.userId" aria-label="Utama">
      <strong class="brand"><img src="/icon-192.png" alt="">SEGOO</strong>
      <RouterLink v-for="n in nav" :key="n.path" :to="n.path">{{ n.label }}</RouterLink>
    </nav>
    <main><RouterView :key="$route.path" /></main>
  </div>
</template>
