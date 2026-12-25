<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { auth } from '../lib/auth'
import {
  ACTIVITY_STATUSES, PRIORITY_LABELS, STATUS_LABELS,
  elapsedMinutes, findConflicts, periodForTime, recommendTasks
} from '../lib/schedule-domain'
import {
  addSubtask, finishActivityTimer, getActiveTimer, listScheduleItems, removeActivity,
  removeSubtask, removeTask, saveActivity as persistActivity, saveTask, startActivityTimer, toggleSubtask
} from '../lib/schedule'

const periods = [
  { id: 'pagi', title: 'Pagi' },
  { id: 'siang', title: 'Siang' },
  { id: 'sore', title: 'Sore' },
  { id: 'malam', title: 'Malam' }
]
const reasonOptions = ['Waktu tidak cukup', 'Ada urusan mendesak', 'Kurang sehat', 'Kendala lain']

function localDate(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function moveDate(date, amount) {
  const value = new Date(`${date}T12:00:00`)
  value.setDate(value.getDate() + amount)
  return localDate(value)
}

function newActivityForm() {
  return {
    id: '', taskId: '', date: selectedDate.value, title: '', description: '',
    startTime: '09:00', endTime: '10:00', status: 'planned', actualMinutes: 0,
    reason: '', followUpAt: ''
  }
}

const selectedDate = ref(localDate(new Date()))
const activities = ref([])
const tasks = ref([])
const loading = ref(true)
const busy = ref(false)
const error = ref('')
const activityFormOpen = ref(false)
const taskFormOpen = ref(false)
const allowConflicts = ref(false)
const activityForm = reactive(newActivityForm())
const taskForm = reactive({ id: '', title: '', description: '', priority: 'medium', difficulty: 3, estimatedMinutes: 60, deadline: '' })
const editingTaskId = ref('')
const subtaskDrafts = reactive({})
const statusDraft = ref(null)
const activeTimer = ref(null)
const timerNeedsReview = ref(false)
const correctedTimerMinutes = ref(0)
const clockNow = ref(Date.now())
const availabilityStart = ref('06:00')
const availabilityEnd = ref('22:00')
const ignoredTaskIds = ref(new Set())
let clockInterval = null

const visibleActivities = computed(() => activities.value
  .filter(item => item.date === selectedDate.value)
  .sort((a, b) => a.startTime.localeCompare(b.startTime)))

const activityGroups = computed(() => periods.map(period => ({
  ...period,
  items: visibleActivities.value.filter(item => periodForTime(item.startTime) === period.id)
})))

const recommendations = computed(() => recommendTasks(
  tasks.value.filter(task => !ignoredTaskIds.value.has(task.id)),
  activities.value,
  selectedDate.value,
  availabilityStart.value,
  availabilityEnd.value
))

const draftConflicts = computed(() => {
  if (!/^\d{2}:\d{2}$/.test(activityForm.startTime) || !/^\d{2}:\d{2}$/.test(activityForm.endTime)) return []
  return findConflicts({ ...activityForm, id: activityForm.id || '' }, activities.value)
})

const timerActivity = computed(() => activities.value.find(item => item.id === activeTimer.value?.activityId))
const timerMinutes = computed(() => activeTimer.value ? elapsedMinutes(activeTimer.value.startedAt, clockNow.value) : 0)

function durationLabel(minutes) {
  const hours = Math.floor(minutes / 60)
  const remainder = minutes % 60
  return hours ? `${hours} jam ${remainder} mnt` : `${remainder} mnt`
}

function displayDate(date) {
  return new Date(`${date}T12:00:00`).toLocaleDateString('id-ID', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'
  })
}

async function reload() {
  if (!auth.userId) return
  error.value = ''
  try {
    const result = await listScheduleItems(auth.userId)
    tasks.value = result.tasks.sort((a, b) => a.title.localeCompare(b.title, 'id'))
    activities.value = result.activities
  } catch (cause) {
    error.value = cause.message
  } finally {
    loading.value = false
  }
}

function clearActivityForm() {
  Object.assign(activityForm, newActivityForm())
  activityForm.date = selectedDate.value
  allowConflicts.value = false
}

function openActivity(activity = null, task = null, recommendation = null) {
  if (activity) Object.assign(activityForm, { ...activity })
  else {
    clearActivityForm()
    if (task) {
      activityForm.taskId = task.id
      activityForm.title = task.title
      activityForm.description = task.description || ''
    }
    if (recommendation) {
      activityForm.date = recommendation.date
      activityForm.startTime = recommendation.startTime
      activityForm.endTime = recommendation.endTime
    }
  }
  activityFormOpen.value = true
  statusDraft.value = null
  error.value = ''
}

watch(() => [activityForm.date, activityForm.startTime, activityForm.endTime, activityForm.title], () => {
  allowConflicts.value = false
})

watch(selectedDate, () => { ignoredTaskIds.value = new Set() })

async function submitActivity() {
  error.value = ''
  if (draftConflicts.value.length && !allowConflicts.value) return
  busy.value = true
  try {
    await persistActivity(auth.userId, {
      ...activityForm,
      id: activityForm.id || undefined,
      taskId: activityForm.taskId || null,
      actualMinutes: Number(activityForm.actualMinutes || 0),
      reason: ['delayed', 'skipped'].includes(activityForm.status) ? activityForm.reason : '',
      followUpAt: activityForm.status === 'delayed' ? activityForm.followUpAt : ''
    })
    activityFormOpen.value = false
    clearActivityForm()
    await reload()
  } catch (cause) {
    error.value = cause.message
  } finally { busy.value = false }
}

async function deleteActivity(activity) {
  if (!window.confirm(`Hapus aktivitas “${activity.title}” dari ${displayDate(activity.date)}?`)) return
  try {
    await removeActivity(auth.userId, activity.id)
    if (activeTimer.value?.activityId === activity.id) {
      activeTimer.value = null
      timerNeedsReview.value = false
      clearInterval(clockInterval)
    }
    await reload()
  } catch (cause) { error.value = cause.message }
}

function resetTaskForm() {
  Object.assign(taskForm, { id: '', title: '', description: '', priority: 'medium', difficulty: 3, estimatedMinutes: 60, deadline: '' })
  editingTaskId.value = ''
}

function editTask(task) {
  Object.assign(taskForm, {
    id: task.id, title: task.title, description: task.description || '', priority: task.priority,
    difficulty: task.difficulty, estimatedMinutes: task.estimatedMinutes, deadline: task.deadline || ''
  })
  editingTaskId.value = task.id
  taskFormOpen.value = true
}

async function submitTask() {
  error.value = ''
  busy.value = true
  try {
    const existing = tasks.value.find(item => item.id === editingTaskId.value)
    await saveTask(auth.userId, {
      ...(existing || {}),
      ...taskForm,
      difficulty: Number(taskForm.difficulty),
      estimatedMinutes: Number(taskForm.estimatedMinutes),
      completed: existing?.completed || false,
      subtasks: existing?.subtasks || []
    })
    taskFormOpen.value = false
    resetTaskForm()
    await reload()
  } catch (cause) {
    error.value = cause.message
  } finally { busy.value = false }
}

async function deleteTask(task) {
  const linked = activities.value.filter(item => item.taskId === task.id).length
  const detail = linked
    ? ` ${linked} blok jadwal terkait akan tetap ada sebagai aktivitas mandiri.`
    : ''
  if (!window.confirm(`Hapus task “${task.title}”?${detail}`)) return
  try {
    await removeTask(auth.userId, task.id)
    await reload()
  } catch (cause) { error.value = cause.message }
}

async function setTaskCompleted(task, completed) {
  try { await saveTask(auth.userId, { ...task, completed }); await reload() }
  catch (cause) { error.value = cause.message }
}

async function addTaskSubtask(task) {
  try {
    await addSubtask(auth.userId, task, subtaskDrafts[task.id] || '')
    subtaskDrafts[task.id] = ''
    await reload()
  } catch (cause) { error.value = cause.message }
}

async function changeSubtask(task, subtaskId) {
  try { await toggleSubtask(auth.userId, task, subtaskId); await reload() }
  catch (cause) { error.value = cause.message }
}

async function deleteSubtask(task, subtaskId) {
  try { await removeSubtask(auth.userId, task, subtaskId); await reload() }
  catch (cause) { error.value = cause.message }
}

async function changeStatus(activity, status) {
  if (status === 'delayed' || status === 'skipped') {
    const oldReason = activity.reason || ''
    statusDraft.value = {
      activityId: activity.id,
      status,
      reasonOption: reasonOptions.slice(0, 3).includes(oldReason) ? oldReason : (oldReason ? 'Kendala lain' : ''),
      customReason: oldReason && !reasonOptions.slice(0, 3).includes(oldReason) ? oldReason : '',
      followUpAt: activity.followUpAt || ''
    }
    return
  }
  try {
    await persistActivity(auth.userId, { ...activity, status, reason: '', followUpAt: '' })
    await reload()
  } catch (cause) { error.value = cause.message }
}

async function confirmStatus() {
  const draft = statusDraft.value
  const activity = activities.value.find(item => item.id === draft?.activityId)
  const reason = draft?.reasonOption === 'Kendala lain' ? draft.customReason.trim() : draft?.reasonOption
  if (!activity || !reason || (draft.status === 'delayed' && !draft.followUpAt)) {
    error.value = draft?.status === 'delayed'
      ? 'Isi alasan dan waktu tindak lanjut untuk status tertunda.'
      : 'Isi alasan untuk status dilewati.'
    return
  }
  try {
    await persistActivity(auth.userId, {
      ...activity,
      status: draft.status,
      reason,
      followUpAt: draft.status === 'delayed' ? draft.followUpAt : ''
    })
    statusDraft.value = null
    error.value = ''
    await reload()
  } catch (cause) { error.value = cause.message }
}

async function cancelStatus() {
  statusDraft.value = null
  await reload()
}

async function startTimer(activity) {
  try {
    activeTimer.value = await startActivityTimer(auth.userId, activity.id)
    timerNeedsReview.value = false
    clockNow.value = Date.now()
    clockInterval = setInterval(() => { clockNow.value = Date.now() }, 1000)
    await reload()
  } catch (cause) { error.value = cause.message }
}

function resumeTimer() {
  timerNeedsReview.value = false
  clockInterval = setInterval(() => { clockNow.value = Date.now() }, 1000)
}

async function stopTimer(corrected = undefined) {
  try {
    await finishActivityTimer(auth.userId, corrected)
    clearInterval(clockInterval)
    activeTimer.value = null
    timerNeedsReview.value = false
    await reload()
  } catch (cause) { error.value = cause.message }
}

async function syncFinished(event) {
  if (event.detail?.userId !== auth.userId) return
  await reload()
  const storedTimer = await getActiveTimer(auth.userId)
  if (!storedTimer && activeTimer.value) {
    clearInterval(clockInterval)
    activeTimer.value = null
    timerNeedsReview.value = false
  } else if (storedTimer && !activeTimer.value) {
    activeTimer.value = storedTimer
    timerNeedsReview.value = true
    correctedTimerMinutes.value = elapsedMinutes(storedTimer.startedAt)
  }
}

function ignoreRecommendation(taskId) {
  ignoredTaskIds.value = new Set([...ignoredTaskIds.value, taskId])
}

onMounted(async () => {
  await reload()
  activeTimer.value = await getActiveTimer(auth.userId)
  if (activeTimer.value) {
    timerNeedsReview.value = true
    correctedTimerMinutes.value = elapsedMinutes(activeTimer.value.startedAt)
  }
  window.addEventListener('segoo:sync-complete', syncFinished)
})

onBeforeUnmount(() => {
  clearInterval(clockInterval)
  window.removeEventListener('segoo:sync-complete', syncFinished)
})
</script>

<template>
  <section class="daily-schedule" aria-labelledby="schedule-title">
    <header class="schedule-heading">
      <div>
        <p class="eyebrow">Daily Schedule</p>
        <h1 id="schedule-title">Rencanakan hari, jalani dengan sadar.</h1>
      </div>
      <button type="button" @click="openActivity()">Tambah aktivitas</button>
    </header>

    <div class="date-navigation" aria-label="Pilih tanggal">
      <button type="button" class="quiet-button" @click="selectedDate = moveDate(selectedDate, -1)">Hari sebelumnya</button>
      <label class="date-picker">
        <span class="sr-only">Tanggal jadwal</span>
        <input v-model="selectedDate" type="date">
      </label>
      <button type="button" class="quiet-button" @click="selectedDate = localDate(new Date())">Hari ini</button>
      <button type="button" class="quiet-button" @click="selectedDate = moveDate(selectedDate, 1)">Hari berikutnya</button>
      <p>{{ displayDate(selectedDate) }}</p>
    </div>

    <section v-if="activeTimer" class="timer-banner" aria-live="polite">
      <div>
        <strong>Timer: {{ timerActivity?.title || 'Aktivitas tidak tersedia' }}</strong>
        <span v-if="!timerNeedsReview"> · {{ durationLabel(timerMinutes) }}</span>
        <p v-if="timerNeedsReview">Timer masih berjalan sejak {{ new Date(activeTimer.startedAt).toLocaleString('id-ID') }}. Lanjutkan atau akhiri dan koreksi durasinya.</p>
      </div>
      <div v-if="timerNeedsReview" class="timer-actions">
        <button type="button" @click="resumeTimer">Lanjutkan timer</button>
        <label>Durasi aktual (menit)
          <input v-model.number="correctedTimerMinutes" type="number" min="0" max="10080">
        </label>
        <button type="button" class="quiet-button" @click="stopTimer(correctedTimerMinutes)">Akhiri &amp; koreksi</button>
      </div>
      <button v-else type="button" class="quiet-button" @click="stopTimer()">Stop dan simpan</button>
    </section>

    <form v-if="activityFormOpen" class="editor-panel" @submit.prevent="submitActivity">
      <div class="editor-heading">
        <h2>{{ activityForm.id ? 'Edit aktivitas' : 'Aktivitas baru' }}</h2>
        <button type="button" class="quiet-button" @click="activityFormOpen = false">Tutup</button>
      </div>
      <div class="form-grid">
        <label>Judul<input v-model="activityForm.title" required maxlength="120"></label>
        <label>Tanggal<input v-model="activityForm.date" required type="date"></label>
        <label>Mulai<input v-model="activityForm.startTime" required type="time"></label>
        <label>Selesai<input v-model="activityForm.endTime" required type="time"></label>
        <label class="form-wide">Deskripsi<textarea v-model="activityForm.description" rows="2" maxlength="1000"></textarea></label>
        <label>Task terkait
          <select v-model="activityForm.taskId">
            <option value="">Aktivitas mandiri</option>
            <option v-for="task in tasks" :key="task.id" :value="task.id">{{ task.title }}</option>
          </select>
        </label>
        <label>Durasi aktual (menit)<input v-model.number="activityForm.actualMinutes" type="number" min="0" max="10080"></label>
        <label>Status
          <select v-model="activityForm.status">
            <option v-for="status in ACTIVITY_STATUSES" :key="status" :value="status">{{ STATUS_LABELS[status] }}</option>
          </select>
        </label>
        <template v-if="activityForm.status === 'delayed' || activityForm.status === 'skipped'">
          <label>Alasan<input v-model="activityForm.reason" required maxlength="240" placeholder="Mengapa tertunda atau dilewati?"></label>
          <label v-if="activityForm.status === 'delayed'">Waktu tindak lanjut<input v-model="activityForm.followUpAt" required type="datetime-local"></label>
        </template>
      </div>
      <p v-if="draftConflicts.length" class="conflict-warning" role="alert">
        Bertabrakan dengan {{ draftConflicts.map(item => `${item.title} (${item.startTime}–${item.endTime})`).join(', ') }}. Aktivitas lama tidak akan dipindahkan.
      </p>
      <label v-if="draftConflicts.length" class="confirm-conflict">
        <input v-model="allowConflicts" type="checkbox"> Saya sudah meninjau bentrokan dan tetap ingin menyimpan.
      </label>
      <div class="form-actions">
        <button :disabled="busy || (draftConflicts.length && !allowConflicts)" type="submit">Simpan aktivitas</button>
        <button type="button" class="quiet-button" @click="activityFormOpen = false">Batal</button>
      </div>
    </form>

    <p v-if="error" class="schedule-error" role="alert">{{ error }}</p>

    <p v-if="loading" class="muted">Memuat jadwal…</p>
    <div v-else class="period-grid">
      <section v-for="group in activityGroups" :key="group.id" class="period-section">
        <header class="period-heading">
          <h2>{{ group.title }}</h2><span>{{ group.items.length }}</span>
        </header>
        <p v-if="!group.items.length" class="empty-period">Belum ada aktivitas.</p>
        <article v-for="activity in group.items" :key="activity.id" class="activity-row">
          <div class="activity-time">{{ activity.startTime }}–{{ activity.endTime }}</div>
          <div class="activity-copy">
            <h3>{{ activity.title }}</h3>
            <p v-if="activity.description">{{ activity.description }}</p>
            <p class="activity-meta">
              {{ STATUS_LABELS[activity.status] }}
              <span v-if="activity.taskId"> · {{ tasks.find(task => task.id === activity.taskId)?.title || 'Task tidak tersedia' }}</span>
              <span> · aktual {{ durationLabel(activity.actualMinutes || 0) }}</span>
            </p>
            <p v-if="activity.reason" class="activity-meta">
              {{ activity.reason }}<span v-if="activity.followUpAt"> · tindak lanjut {{ new Date(activity.followUpAt).toLocaleString('id-ID') }}</span>
            </p>
            <form v-if="statusDraft?.activityId === activity.id" class="status-editor" @submit.prevent="confirmStatus">
              <label>Alasan
                <select v-model="statusDraft.reasonOption" required>
                  <option value="">Pilih alasan</option>
                  <option v-for="reason in reasonOptions" :key="reason" :value="reason">{{ reason }}</option>
                </select>
              </label>
              <label v-if="statusDraft.reasonOption === 'Kendala lain'">Alasan lainnya
                <input v-model="statusDraft.customReason" required maxlength="240">
              </label>
              <label v-if="statusDraft.status === 'delayed'">Waktu tindak lanjut
                <input v-model="statusDraft.followUpAt" type="datetime-local" required>
              </label>
              <button type="submit">Simpan status {{ STATUS_LABELS[statusDraft.status].toLowerCase() }}</button>
              <button type="button" class="quiet-button" @click="cancelStatus">Batal</button>
            </form>
          </div>
          <div class="activity-actions">
            <select :value="activity.status" :aria-label="`Status ${activity.title}`" @change="changeStatus(activity, $event.target.value)">
              <option v-for="status in ACTIVITY_STATUSES" :key="status" :value="status">{{ STATUS_LABELS[status] }}</option>
            </select>
            <button type="button" class="quiet-button" :disabled="!!activeTimer || ['completed', 'delayed', 'skipped'].includes(activity.status)" @click="startTimer(activity)">Start timer</button>
            <button type="button" class="quiet-button" @click="openActivity(activity)">Edit</button>
            <button type="button" class="quiet-button danger-button" @click="deleteActivity(activity)">Hapus</button>
          </div>
        </article>
      </section>
    </div>

    <section class="task-area" aria-labelledby="task-heading">
      <header class="section-heading">
        <div><p class="eyebrow">Task management</p><h2 id="task-heading">Task dan alokasi waktu</h2></div>
        <button type="button" @click="taskFormOpen = !taskFormOpen">{{ taskFormOpen ? 'Tutup form' : 'Task baru' }}</button>
      </header>

      <form v-if="taskFormOpen" class="editor-panel" @submit.prevent="submitTask">
        <div class="editor-heading">
          <h3>{{ editingTaskId ? 'Edit task' : 'Task baru' }}</h3>
          <button type="button" class="quiet-button" @click="taskFormOpen = false; resetTaskForm()">Tutup</button>
        </div>
        <div class="form-grid">
          <label>Judul<input v-model="taskForm.title" required maxlength="120"></label>
          <label>Prioritas
            <select v-model="taskForm.priority"><option value="low">Rendah</option><option value="medium">Sedang</option><option value="high">Tinggi</option></select>
          </label>
          <label>Kesulitan (1–5)<input v-model.number="taskForm.difficulty" type="number" min="1" max="5" required></label>
          <label>Estimasi durasi (menit)<input v-model.number="taskForm.estimatedMinutes" type="number" min="1" max="1440" required></label>
          <label>Deadline opsional<input v-model="taskForm.deadline" type="date"></label>
          <label class="form-wide">Deskripsi<textarea v-model="taskForm.description" rows="2" maxlength="1000"></textarea></label>
        </div>
        <div class="form-actions"><button :disabled="busy" type="submit">Simpan task</button></div>
      </form>

      <div v-if="tasks.length" class="task-list">
        <article v-for="task in tasks" :key="task.id" class="task-row">
          <label class="task-complete">
            <input :checked="task.completed" type="checkbox" @change="setTaskCompleted(task, $event.target.checked)">
            <span :class="{ 'task-done': task.completed }">{{ task.title }}</span>
          </label>
          <p v-if="task.description" class="task-description">{{ task.description }}</p>
          <p class="activity-meta">
            Prioritas {{ PRIORITY_LABELS[task.priority].toLowerCase() }} · kesulitan {{ task.difficulty }}/5 · estimasi {{ durationLabel(task.estimatedMinutes) }}
            <span v-if="task.deadline"> · deadline {{ task.deadline }}</span>
          </p>
          <ul v-if="task.subtasks?.length" class="subtask-list">
            <li v-for="subtask in task.subtasks" :key="subtask.id">
              <label><input :checked="subtask.completed" type="checkbox" @change="changeSubtask(task, subtask.id)"><span :class="{ 'task-done': subtask.completed }">{{ subtask.title }}</span></label>
              <button type="button" class="quiet-button danger-button" :aria-label="`Hapus subtask ${subtask.title}`" @click="deleteSubtask(task, subtask.id)">Hapus</button>
            </li>
          </ul>
          <form class="subtask-add" @submit.prevent="addTaskSubtask(task)">
            <label class="sr-only" :for="`subtask-${task.id}`">Subtask baru untuk {{ task.title }}</label>
            <input :id="`subtask-${task.id}`" v-model="subtaskDrafts[task.id]" placeholder="Tambah subtask" maxlength="120">
            <button type="submit" class="quiet-button">Tambah subtask</button>
          </form>
          <div class="task-actions">
            <button type="button" class="quiet-button" @click="openActivity(null, task)">Alokasikan ke jadwal</button>
            <button type="button" class="quiet-button" @click="editTask(task)">Edit task</button>
            <button type="button" class="quiet-button danger-button" @click="deleteTask(task)">Hapus task</button>
          </div>
        </article>
      </div>
      <p v-else class="empty-period">Belum ada task. Task dapat dibuat tanpa langsung menentukan jadwal.</p>

      <details class="recommendation-area">
        <summary>Rekomendasi penjadwalan · {{ recommendations.length }}</summary>
        <p class="muted">Rekomendasi lokal memakai deadline, prioritas, kesulitan, estimasi durasi, dan slot kosong. Tidak ada aktivitas yang dipindahkan otomatis.</p>
        <div class="availability-fields">
          <label>Waktu tersedia mulai<input v-model="availabilityStart" type="time"></label>
          <label>Waktu tersedia sampai<input v-model="availabilityEnd" type="time"></label>
        </div>
        <p v-if="!recommendations.length" class="empty-period">Tidak ada task yang cocok dengan waktu tersedia hari ini.</p>
        <article v-for="recommendation in recommendations" :key="recommendation.task.id" class="recommendation-row">
          <div><strong>{{ recommendation.task.title }}</strong><p class="activity-meta">{{ recommendation.reason }}</p></div>
          <span>{{ recommendation.startTime }}–{{ recommendation.endTime }}</span>
          <button type="button" class="quiet-button" @click="openActivity(null, recommendation.task, recommendation)">Terima / edit</button>
          <button type="button" class="quiet-button" @click="ignoreRecommendation(recommendation.task.id)">Abaikan</button>
        </article>
      </details>
    </section>
  </section>
</template>
