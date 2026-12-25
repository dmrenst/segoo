export const TASK_PRIORITIES = ['low', 'medium', 'high']
export const ACTIVITY_STATUSES = ['planned', 'in_progress', 'completed', 'delayed', 'skipped']

export const PRIORITY_LABELS = { low: 'Rendah', medium: 'Sedang', high: 'Tinggi' }
export const STATUS_LABELS = {
  planned: 'Direncanakan',
  in_progress: 'Sedang dikerjakan',
  completed: 'Selesai',
  delayed: 'Tertunda',
  skipped: 'Dilewati'
}

export function periodForTime(time) {
  const hour = Number(time?.slice(0, 2))
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return 'malam'
  if (hour < 12) return 'pagi'
  if (hour < 15) return 'siang'
  if (hour < 18) return 'sore'
  return 'malam'
}

export function validateTask(task) {
  if (!task.title?.trim()) throw new TypeError('Judul task wajib diisi.')
  if (!TASK_PRIORITIES.includes(task.priority)) throw new TypeError('Prioritas task tidak valid.')
  if (!Number.isInteger(task.difficulty) || task.difficulty < 1 || task.difficulty > 5) {
    throw new TypeError('Kesulitan harus bernilai 1 sampai 5.')
  }
  if (!Number.isInteger(task.estimatedMinutes) || task.estimatedMinutes < 1 || task.estimatedMinutes > 1440) {
    throw new TypeError('Estimasi durasi harus antara 1 dan 1440 menit.')
  }
  if (task.deadline && !/^\d{4}-\d{2}-\d{2}$/.test(task.deadline)) {
    throw new TypeError('Tanggal deadline tidak valid.')
  }
  if (!Array.isArray(task.subtasks || [])) throw new TypeError('Subtask harus berupa daftar.')
  return true
}

export function toggleSubtaskCompletion(task, subtaskId) {
  return {
    ...task,
    subtasks: (task.subtasks || []).map(item => item.id === subtaskId
      ? { ...item, completed: !item.completed }
      : item)
  }
}

export function validateActivity(activity) {
  if (!activity.title?.trim()) throw new TypeError('Judul aktivitas wajib diisi.')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(activity.date || '')) throw new TypeError('Tanggal aktivitas tidak valid.')
  if (!isValidTime(activity.startTime) || !isValidTime(activity.endTime)) {
    throw new TypeError('Waktu mulai dan selesai wajib diisi.')
  }
  if (timeToMinutes(activity.endTime) <= timeToMinutes(activity.startTime)) {
    throw new TypeError('Waktu selesai harus setelah waktu mulai pada tanggal yang sama.')
  }
  if (!ACTIVITY_STATUSES.includes(activity.status)) throw new TypeError('Status aktivitas tidak valid.')
  if (activity.status === 'delayed' && (!activity.reason?.trim() || !activity.followUpAt)) {
    throw new TypeError('Aktivitas tertunda wajib memiliki alasan dan waktu tindak lanjut.')
  }
  if (activity.status === 'skipped' && !activity.reason?.trim()) {
    throw new TypeError('Aktivitas dilewati wajib memiliki alasan.')
  }
  const actualMinutes = activity.actualMinutes ?? 0
  if (!Number.isInteger(actualMinutes) || actualMinutes < 0) {
    throw new TypeError('Durasi aktual harus berupa menit nol atau lebih.')
  }
  return true
}

export function timeToMinutes(time) {
  const [hour, minute] = time.split(':').map(Number)
  return hour * 60 + minute
}

function isValidTime(time) {
  if (typeof time !== 'string' || !/^\d{2}:\d{2}$/.test(time)) return false
  const [hour, minute] = time.split(':').map(Number)
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59
}

export function minutesToTime(minutes) {
  const hour = Math.floor(minutes / 60)
  const minute = minutes % 60
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

export function findConflicts(candidate, activities) {
  const start = timeToMinutes(candidate.startTime)
  const end = timeToMinutes(candidate.endTime)
  return activities.filter(activity => {
    if (activity.id === candidate.id || activity.date !== candidate.date) return false
    if (activity.status === 'skipped' || activity.status === 'delayed') return false
    return start < timeToMinutes(activity.endTime) && timeToMinutes(activity.startTime) < end
  })
}

function dateDistance(from, to) {
  const asUtc = value => {
    const [year, month, day] = value.split('-').map(Number)
    return Date.UTC(year, month - 1, day)
  }
  return Math.round((asUtc(to) - asUtc(from)) / 86400000)
}

function taskScore(task, date) {
  const priority = { low: 10, medium: 20, high: 30 }[task.priority] || 0
  const days = task.deadline ? dateDistance(date, task.deadline) : null
  const deadline = days === null ? 0 : days < 0 ? 400 : days <= 1 ? 300 : days <= 3 ? 200 : days <= 7 ? 100 : 0
  return priority + deadline + task.difficulty * 4 - task.estimatedMinutes / 60
}

export function recommendTasks(tasks, activities, date, availableStart = '06:00', availableEnd = '22:00') {
  const from = timeToMinutes(availableStart)
  const until = timeToMinutes(availableEnd)
  const candidates = tasks
    .filter(task => !task.completed && !activities.some(activity => activity.date === date && activity.taskId === task.id))
    .map(task => ({ task, score: taskScore(task, date) }))
    .sort((a, b) => b.score - a.score || a.task.title.localeCompare(b.task.title, 'id'))
  const reserved = [...activities]
  const recommendations = []

  for (const { task, score } of candidates) {
      const duration = task.estimatedMinutes
      let start = null
      for (let candidateStart = from; candidateStart + duration <= until; candidateStart += 15) {
        const candidate = {
          id: '', date, startTime: minutesToTime(candidateStart), endTime: minutesToTime(candidateStart + duration)
        }
        if (findConflicts(candidate, reserved).length === 0) {
          start = candidate
          break
        }
      }
      if (!start) continue
      const reasons = []
      if (task.deadline) {
        const days = dateDistance(date, task.deadline)
        reasons.push(days < 0 ? 'melewati deadline' : days <= 2 ? 'deadline dekat' : `deadline ${task.deadline}`)
      }
      reasons.push(`prioritas ${PRIORITY_LABELS[task.priority].toLowerCase()}`)
      if (task.difficulty >= 4) reasons.push('kesulitan tinggi, ditempatkan pada slot tersedia lebih awal')
      reasons.push(`estimasi ${duration} menit`)
      const recommendation = { task, ...start, score, reason: reasons.join(' · ') }
      recommendations.push(recommendation)
      reserved.push({ ...start, id: `recommendation-${task.id}`, taskId: task.id, status: 'planned' })
  }
  return recommendations
}

export function elapsedMinutes(startedAt, now = Date.now()) {
  return Math.max(0, Math.round((now - startedAt) / 60000))
}
