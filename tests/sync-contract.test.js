import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canPushRecord,
  incomingRecordAction,
  nextExpectedRevision,
  recordKey,
  validateRecord
} from '../src/lib/sync-contract.js'

test('record keys include module and record ID', () => {
  assert.equal(recordKey('schedule', 'task-1'), 'schedule:task-1')
})

test('valid live records and tombstones pass validation', () => {
  assert.equal(validateRecord('schedule', 'task-1', { title: 'Read' }), true)
  assert.equal(validateRecord('schedule', 'task-1', null, true), true)
})

test('invalid modules, IDs, and non-JSON payloads are rejected', () => {
  assert.throws(() => validateRecord('../profiles', 'id', { title: 'x' }), TypeError)
  assert.throws(() => validateRecord('schedule', '', { title: 'x' }), TypeError)
  assert.throws(() => validateRecord('schedule', 'id', undefined), TypeError)
  assert.throws(() => validateRecord('schedule', 'id', () => {}), TypeError)
})

test('queued operations reserve a sequential cloud revision', () => {
  assert.equal(nextExpectedRevision(4, 0), 4)
  assert.equal(nextExpectedRevision(4, 2), 6)
})

test('a conflict blocks later operations for that record only', () => {
  const conflicted = new Set(['schedule:task-1'])
  assert.equal(canPushRecord('schedule', 'task-1', conflicted), false)
  assert.equal(canPushRecord('schedule', 'task-2', conflicted), true)
  assert.equal(canPushRecord('saving', 'task-1', conflicted), true)
})

test('pull never replaces pending local edits and flags a changed cloud base', () => {
  const local = { cloudRevision: 3 }
  assert.equal(incomingRecordAction(local, { revision: 3 }, true), 'keep-local')
  assert.equal(incomingRecordAction(local, { revision: 4 }, true), 'conflict')
})

test('pull applies a new or newer cloud record only when no local edit is pending', () => {
  assert.equal(incomingRecordAction(null, { revision: 1 }, false), 'apply-cloud')
  assert.equal(incomingRecordAction({ cloudRevision: 2 }, { revision: 3 }, false), 'apply-cloud')
  assert.equal(incomingRecordAction({ cloudRevision: 3 }, { revision: 2 }, false), 'keep-local')
})
