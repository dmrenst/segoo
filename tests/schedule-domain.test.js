import test from 'node:test'
import assert from 'node:assert/strict'
import {
  elapsedMinutes,
  findConflicts,
  periodForTime,
  recommendTasks,
  toggleSubtaskCompletion,
  validateActivity,
  validateTask
} from '../src/lib/schedule-domain.js'

const activity = (id, startTime, endTime, extra = {}) => ({
  id, date: '2026-12-25', title: id, startTime, endTime, status: 'planned', ...extra
})

test('periods are visual groups based on activity start time', () => {
  assert.equal(periodForTime('11:59'), 'pagi')
  assert.equal(periodForTime('12:00'), 'siang')
  assert.equal(periodForTime('15:00'), 'sore')
  assert.equal(periodForTime('18:00'), 'malam')
})

test('activity validation requires a valid range and reasons for delayed or skipped status', () => {
  assert.equal(validateActivity(activity('a', '09:00', '10:00')), true)
  assert.throws(() => validateActivity(activity('a', '10:00', '10:00')), /setelah waktu mulai/)
  assert.throws(() => validateActivity(activity('a', '09:00', '10:00', { status: 'delayed' })), /alasan dan waktu tindak lanjut/)
  assert.throws(() => validateActivity(activity('a', '09:00', '10:00', { status: 'skipped' })), /wajib memiliki alasan/)
  assert.equal(validateActivity(activity('a', '09:00', '10:00', {
    status: 'delayed', reason: 'Urusan mendesak', followUpAt: '2026-12-25T15:00'
  })), true)
})

test('task validation keeps priority, difficulty, duration, and subtasks separate', () => {
  assert.equal(validateTask({ title: 'Belajar', priority: 'high', difficulty: 4, estimatedMinutes: 45, subtasks: [] }), true)
  assert.throws(() => validateTask({ title: 'Belajar', priority: 'urgent', difficulty: 4, estimatedMinutes: 45 }), /Prioritas/)
  assert.throws(() => validateTask({ title: 'Belajar', priority: 'high', difficulty: 6, estimatedMinutes: 45 }), /Kesulitan/)
})

test('completing a subtask does not complete its parent task', () => {
  const task = { completed: false, subtasks: [{ id: 'sub-1', title: 'Read', completed: false }] }
  const result = toggleSubtaskCompletion(task, 'sub-1')
  assert.equal(result.subtasks[0].completed, true)
  assert.equal(result.completed, false)
})

test('overlap detection warns on intersections but permits adjacent blocks and ignores released time', () => {
  const existing = [
    activity('a', '09:00', '10:00'),
    activity('b', '10:00', '11:00'),
    activity('c', '11:00', '12:00', { status: 'skipped' })
  ]
  assert.deepEqual(findConflicts(activity('new', '09:30', '10:30'), existing).map(item => item.id), ['a', 'b'])
  assert.deepEqual(findConflicts(activity('new', '10:00', '11:00'), existing).map(item => item.id), ['b'])
  assert.deepEqual(findConflicts(activity('new', '11:00', '12:00'), existing), [])
})

test('recommendation respects duration and existing time, then ranks urgency and priority', () => {
  const tasks = [
    { id: 'long', title: 'Panjang', priority: 'low', difficulty: 2, estimatedMinutes: 90 },
    { id: 'urgent', title: 'Segera', priority: 'high', difficulty: 4, estimatedMinutes: 60, deadline: '2026-12-25' }
  ]
  const current = [activity('busy', '09:00', '10:00')]
  const result = recommendTasks(tasks, current, '2026-12-25', '09:00', '13:00')
  assert.equal(result[0].task.id, 'urgent')
  assert.equal(result[0].startTime, '10:00')
  assert.equal(result[0].endTime, '11:00')
  assert.equal(result[1].startTime, '11:00')
  assert.equal(result[1].endTime, '12:30')
  assert.deepEqual(recommendTasks(tasks, current, '2026-12-25', '09:00', '10:00'), [])
})

test('timer duration is rounded to minutes and never negative', () => {
  assert.equal(elapsedMinutes(0, 89_999), 1)
  assert.equal(elapsedMinutes(1000, 0), 0)
})
