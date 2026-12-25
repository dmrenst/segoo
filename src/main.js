import { createApp } from 'vue'
import { createRouter, createWebHashHistory } from 'vue-router'
import App from './App.vue'
import Login from './views/Login.vue'
import Page from './views/Page.vue'
import Settings from './views/Settings.vue'
import DailySchedule from './views/DailySchedule.vue'
import Finance from './views/Finance.vue'
import Saving from './views/Saving.vue'
import AIMentorFoundation from './views/AIMentorFoundation.vue'
import { auth, initAuth } from './lib/auth'
import './style.css'

export const nav = [
  { path: '/', label: 'Home', phase: 3 },
  { path: '/schedule', label: 'Jadwal', component: DailySchedule, phase: 2 },
  { path: '/pp', label: 'P/P', component: Finance, phase: 3 },
  { path: '/saving', label: 'Saving', component: Saving, phase: 4 },
  { path: '/ai', label: 'AI', component: AIMentorFoundation, phase: 5 },
  { path: '/settings', label: 'Settings', component: Settings }
]

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    ...nav.map(n => ({ path: n.path, component: n.component || Page, meta: n })),
    { path: '/login', component: Login },
    { path: '/:x(.*)', redirect: '/' }
  ]
})
router.beforeEach(to => {
  if (!auth.userId && to.path !== '/login') return '/login'
  if (auth.userId && to.path === '/login') return '/'
})

initAuth().catch(console.error).finally(() => {
  createApp(App).provide('nav', nav).use(router).mount('#app')
})
