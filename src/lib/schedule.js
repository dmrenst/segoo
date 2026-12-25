import { openDb } from './db'
import { elapsedMinutes, toggleSubtaskCompletion, validateActivity, validateTask } from './schedule-domain'
import { recordKey } from './sync-contract'
import { clearSettingIfCurrent, saveLocalRecord, updateLocalRecordAndClearSetting } from './sync'

export const TASK_MODULE = 'schedule_task'
export const ACTIVITY_MODULE = 'schedule_block'
const ACTIVE_TIMER_KEY = 'schedule-active-timer'

function id() {
  return crypto.randomUUID()
}

function toLocalRecord(module, recordId, payload) {
  return { key: recordKey(module, recordId), module, recordId, payload, deleted: false }
}

export async function listScheduleItems(userId) {
  const db = openDb(userId)
  const [taskRows, activityRows] = await Promise.all([
    db.records.where('module').equals(TASK_MODULE).toArray(),
    db.records.where('module').equals(ACTIVITY_MODULE).toArray()
  ])
  const live = rows => rows.filter(row => !row.deleted).map(row => ({ ...row.payload, id: row.recordId }))
  return { tasks: live(taskRows), activities: live(activityRows) }
}

export async function saveTask(userId, task) {
  const recordId = task.id || id()
  const value = {
    ...task,
    id: recordId,
    title: task.title.trim(),
    description: task.description?.trim() || '',
    subtasks: Array.isArray(task.subtasks) ? task.subtasks : [],
    updatedAt: new Date().toISOString()
  }
  validateTask(value)
  await saveLocalRecord({ userId, module: TASK_MODULE, recordId, payload: value })
  return value
}

export async function saveActivity(userId, activity) {
  const recordId = activity.id || id()
  const value = {
    ...activity,
    id: recordId,
    title: activity.title.trim(),
    description: activity.description?.trim() || '',
    actualMinutes: Number(activity.actualMinutes || 0),
    reason: activity.reason?.trim() || '',
    followUpAt: activity.followUpAt || '',
    updatedAt: new Date().toISOString()
  }
  validateActivity(value)
  await saveLocalRecord({ userId, module: ACTIVITY_MODULE, recordId, payload: value })
  return value
}

export async function removeActivity(userId, activityId) {
  const db = openDb(userId)
  const active = await db.settings.get(ACTIVE_TIMER_KEY)
  await saveLocalRecord({ userId, module: ACTIVITY_MODULE, recordId: activityId, payload: null, deleted: true })
  if (active?.value?.activityId === activityId) await db.settings.delete(ACTIVE_TIMER_KEY)
}

export async function removeTask(userId, taskId) {
  const { activities } = await listScheduleItems(userId)
  for (const activity of activities.filter(item => item.taskId === taskId)) {
    // Keep allocated blocks as standalone activities so deleting a task never
    // silently removes scheduled work or historical activity details.
    await saveActivity(userId, { ...activity, taskId: null })
  }
  await saveLocalRecord({ userId, module: TASK_MODULE, recordId: taskId, payload: null, deleted: true })
}

export async function addSubtask(userId, task, title) {
  const value = title.trim()
  if (!value) throw new TypeError('Judul subtask wajib diisi.')
  const updated = { ...task, subtasks: [...(task.subtasks || []), { id: id(), title: value, completed: false }] }
  await saveTask(userId, updated)
  return updated
}

export async function toggleSubtask(userId, task, subtaskId) {
  const updated = toggleSubtaskCompletion(task, subtaskId)
  await saveTask(userId, updated)
  return updated
}

export async function removeSubtask(userId, task, subtaskId) {
  const updated = { ...task, subtasks: (task.subtasks || []).filter(item => item.id !== subtaskId) }
  await saveTask(userId, updated)
  return updated
}

export async function getActiveTimer(userId) {
  const active = await openDb(userId).settings.get(ACTIVE_TIMER_KEY)
  return active?.value || null
}

export async function startActivityTimer(userId, activityId, now = Date.now()) {
  const db = openDb(userId)
  const row = await db.records.get(recordKey(ACTIVITY_MODULE, activityId))
  if (!row || row.deleted) throw new Error('Aktivitas ini tidak tersedia.')

  const timer = { id: id(), activityId, startedAt: now }
  await db.transaction('rw', db.settings, async () => {
    const current = await db.settings.get(ACTIVE_TIMER_KEY)
    if (current?.value) throw new Error('Selesaikan atau lanjutkan timer yang sedang aktif terlebih dahulu.')
    await db.settings.put({ key: ACTIVE_TIMER_KEY, value: timer })
  })
  try {
    await saveActivity(userId, { ...row.payload, id: row.recordId, status: 'in_progress' })
  } catch (error) {
    await clearSettingIfCurrent(userId, ACTIVE_TIMER_KEY, timer.id)
    throw error
  }
  return timer
}

export async function finishActivityTimer(userId, correctedMinutes, now = Date.now()) {
  const db = openDb(userId)
  const entry = await db.settings.get(ACTIVE_TIMER_KEY)
  const timer = entry?.value
  if (!timer) throw new Error('Tidak ada timer aktif.')

  const minutes = correctedMinutes === undefined ? elapsedMinutes(timer.startedAt, now) : Number(correctedMinutes)
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 10080) {
    throw new TypeError('Durasi aktual harus antara 0 dan 10080 menit.')
  }
  const row = await db.records.get(recordKey(ACTIVITY_MODULE, timer.activityId))
  if (!row || row.deleted) {
    await clearSettingIfCurrent(userId, ACTIVE_TIMER_KEY, timer.id)
    return minutes
  }
  if (row.payload.lastTimerSessionId === timer.id) {
    await clearSettingIfCurrent(userId, ACTIVE_TIMER_KEY, timer.id)
    return minutes
  }

  // Updating the activity and clearing the timer are one IndexedDB transaction.
  // A repeated Stop or a second tab cannot add the same session twice.
  await updateLocalRecordAndClearSetting({
    userId,
    module: ACTIVITY_MODULE,
    recordId: timer.activityId,
    settingKey: ACTIVE_TIMER_KEY,
    expectedSettingId: timer.id,
    updatePayload: payload => ({
      ...payload,
      actualMinutes: Number(payload.actualMinutes || 0) + minutes,
      lastTimerSessionId: timer.id
    })
  })
  return minutes
}
