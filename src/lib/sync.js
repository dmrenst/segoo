import { supabase } from './supabase'
import { getOpenDb, openDb } from './db'
import { canPushRecord, incomingRecordAction, nextExpectedRevision, recordKey, validateRecord } from './sync-contract'
import { AI_CHAT_MODULES, AI_CHAT_SYNC_SETTING, isAiChatModule, shouldQueueAiRecord } from './ai-domain'

const flights = new Map()
let lifecycle = null

function operationId() {
  return crypto.randomUUID()
}

function fromCloud(row) {
  if (!row) return null
  return {
    key: recordKey(row.module, row.record_id),
    module: row.module,
    recordId: row.record_id,
    payload: row.payload,
    deleted: row.deleted,
    cloudRevision: row.revision,
    updatedAt: row.updated_at
  }
}

function toCloudArgs(operation) {
  return {
    p_module: operation.module,
    p_record_id: operation.recordId,
    p_operation_id: operation.operationId,
    p_expected_revision: operation.expectedRevision,
    p_payload: operation.deleted ? null : operation.payload,
    p_deleted: operation.deleted
  }
}

async function queueForRecord(db, module, recordId) {
  const rows = await db.syncQueue.where('[module+recordId]').equals([module, recordId]).toArray()
  return rows.sort((a, b) => a.sequence - b.sequence)
}

async function storeConflict(db, module, recordId, remote, reason) {
  const key = recordKey(module, recordId)
  return db.transaction('rw', db.records, db.syncQueue, db.syncConflicts, async () => {
    const queue = await queueForRecord(db, module, recordId)
    if (!queue.length) return false
    const existing = queue.find(item => item.status === 'conflict')
    if (existing && await db.syncConflicts.get(existing.operationId)) return false

    const root = queue.find(item => item.status === 'pending') || queue[0]
    if (!root) return false
    const local = await db.records.get(key)
    await db.syncQueue.put({ ...root, status: 'conflict' })
    for (const item of queue) {
      if (item.sequence !== root.sequence && item.status === 'pending') {
        await db.syncQueue.put({ ...item, status: 'blocked' })
      }
    }
    await db.syncConflicts.put({
      operationId: root.operationId,
      module,
      recordId,
      localPayload: local?.payload ?? root.payload,
      localDeleted: local?.deleted ?? root.deleted,
      remote,
      reason,
      createdAt: new Date().toISOString()
    })
    return true
  })
}

async function stageLocalRecord(db, { userId, module, recordId, payload, deleted = false }) {
  const key = recordKey(module, recordId)
  const conflict = await db.syncConflicts.where('module').equals(module).filter(item => item.recordId === recordId).first()
  if (conflict) throw new Error('Resolve this record’s sync conflict before saving another change.')

  const current = await db.records.get(key)
  const queued = (await queueForRecord(db, module, recordId)).filter(item => item.status === 'pending')
  const cloudRevision = current?.cloudRevision ?? 0
  const next = {
    key,
    module,
    recordId,
    payload: deleted ? null : structuredClone(payload),
    deleted,
    cloudRevision,
    updatedAt: new Date().toISOString()
  }
  const operation = {
    operationId: operationId(),
    module,
    recordId,
    expectedRevision: nextExpectedRevision(cloudRevision, queued.length),
    payload: next.payload,
    deleted,
    status: 'pending',
    createdAt: Date.now()
  }
  await db.records.put(next)
  await db.syncQueue.add(operation)
  return next
}

async function chatSyncIsEnabled(db) {
  const setting = await db.settings.get(AI_CHAT_SYNC_SETTING)
  return setting?.value === true
}

export async function saveLocalRecord({ userId, module, recordId, payload, deleted = false, validateInTransaction = null, queueSync = true }) {
  validateRecord(module, recordId, payload, deleted)
  if (!queueSync && !isAiChatModule(module)) throw new TypeError('Local-only records are limited to AI chat modules.')
  const db = openDb(userId)
  return db.transaction('rw', db.records, db.syncQueue, db.syncConflicts, async () => {
    if (validateInTransaction) await validateInTransaction(db)
    if (!queueSync) {
      const key = recordKey(module, recordId)
      const current = await db.records.get(key)
      const localOnly = {
        key, module, recordId, payload: deleted ? null : structuredClone(payload), deleted,
        cloudRevision: current?.cloudRevision ?? 0,
        updatedAt: new Date().toISOString(),
        localOnly: true
      }
      await db.records.put(localOnly)
      return localOnly
    }
    return stageLocalRecord(db, { userId, module, recordId, payload, deleted })
  })
}

export async function getAiChatSyncEnabled(userId) {
  return chatSyncIsEnabled(openDb(userId))
}

export async function setAiChatSyncEnabled(userId, enabled) {
  const db = openDb(userId)
  const next = Boolean(enabled)
  if (!next) {
    await db.settings.put({ key: AI_CHAT_SYNC_SETTING, value: false })
    const flight = flights.get(userId)
    if (flight) await flight.catch(() => {})
    return { enabled: false, queued: 0, conflicts: 0 }
  }

  const rows = await db.records.where('module').anyOf(AI_CHAT_MODULES).toArray()
  let queued = 0
  let conflicts = 0
  for (const row of rows.filter(item => item.localOnly)) {
    try {
      await saveLocalRecord({
        userId,
        module: row.module,
        recordId: row.recordId,
        payload: row.payload,
        deleted: row.deleted,
        queueSync: true
      })
      queued += 1
    } catch (cause) {
      if (/sync conflict/i.test(cause.message)) conflicts += 1
      else throw cause
    }
  }
  // Keep transport gated until every local-only record has a queued operation.
  // Otherwise a concurrent pull could replace a local edit before it is protected.
  await db.settings.put({ key: AI_CHAT_SYNC_SETTING, value: true })
  return { enabled: true, queued, conflicts }
}

export async function updateLocalRecordAndClearSetting({ userId, module, recordId, settingKey, expectedSettingId, updatePayload }) {
  const db = openDb(userId)
  return db.transaction('rw', db.settings, db.records, db.syncQueue, db.syncConflicts, async () => {
    const setting = await db.settings.get(settingKey)
    if (setting?.value?.id !== expectedSettingId) throw new Error('Timer sudah dihentikan atau berubah di tab lain.')
    const current = await db.records.get(recordKey(module, recordId))
    if (!current || current.deleted) throw new Error('Aktivitas timer sudah tidak tersedia.')
    const payload = updatePayload(structuredClone(current.payload))
    validateRecord(module, recordId, payload)
    const next = await stageLocalRecord(db, { userId, module, recordId, payload })
    await db.settings.delete(settingKey)
    return next
  })
}

export async function clearSettingIfCurrent(userId, settingKey, expectedSettingId) {
  const db = openDb(userId)
  return db.transaction('rw', db.settings, async () => {
    const setting = await db.settings.get(settingKey)
    if (setting?.value?.id !== expectedSettingId) return false
    await db.settings.delete(settingKey)
    return true
  })
}

async function pushPending(db) {
  const pending = await db.syncQueue.where('status').equals('pending').sortBy('sequence')
  let pushed = 0
  let conflicts = 0
  const conflictedRecords = new Set()

  for (const operation of pending) {
    const key = recordKey(operation.module, operation.recordId)
    // The pending list is a snapshot. Do not send descendants that were just
    // blocked after an earlier operation for this record conflicted.
    if (!canPushRecord(operation.module, operation.recordId, conflictedRecords)) continue
    if (!shouldQueueAiRecord(operation.module, await chatSyncIsEnabled(db))) continue
    const { data, error } = await supabase.rpc('apply_sync_operation', toCloudArgs(operation))
    if (error) throw error
    if (!data || !['applied', 'replayed', 'conflict'].includes(data.status)) {
      throw new Error('The sync service returned an invalid response.')
    }

    if (data.status === 'conflict') {
      await storeConflict(db, operation.module, operation.recordId, fromCloud(data.record), 'revision-mismatch')
      conflictedRecords.add(key)
      conflicts += 1
      continue
    }

    const serverRecord = fromCloud(data.record)
    if (!serverRecord) throw new Error('The sync service acknowledged a write without a record revision.')
    await db.transaction('rw', db.records, db.syncQueue, async () => {
      await db.syncQueue.delete(operation.operationId)
      const local = await db.records.get(key)
      if (local) {
        await db.records.put({ ...local, cloudRevision: Math.max(local.cloudRevision, serverRecord.cloudRevision) })
      }
    })
    pushed += 1
  }
  return { pushed, conflicts }
}

async function applyIncoming(db, row) {
  const remote = fromCloud(row)
  const key = remote.key
  const action = await db.transaction('rw', db.records, db.syncQueue, db.syncConflicts, db.settings, async () => {
    if (isAiChatModule(remote.module) && !(await chatSyncIsEnabled(db))) return 'keep-local'
    const local = await db.records.get(key)
    const queue = await queueForRecord(db, remote.module, remote.recordId)
    const activeTimer = await db.settings.get('schedule-active-timer')
    const timerProtectsRecord = remote.module === 'schedule_block' && activeTimer?.value?.activityId === remote.recordId
    const pending = timerProtectsRecord || queue.some(item => item.status === 'pending' || item.status === 'blocked' || item.status === 'conflict')
    const decision = incomingRecordAction(local, remote, pending)

    if (decision === 'conflict') {
      const root = queue.find(item => item.status === 'pending')
      const conflictId = root?.operationId || crypto.randomUUID()
      if (root) {
        await db.syncQueue.put({ ...root, status: 'conflict' })
        for (const item of queue) {
          if (item.sequence !== root.sequence && item.status === 'pending') {
            await db.syncQueue.put({ ...item, status: 'blocked' })
          }
        }
        await db.syncConflicts.put({
          operationId: conflictId,
          module: remote.module,
          recordId: remote.recordId,
          localPayload: local?.payload ?? root.payload,
          localDeleted: local?.deleted ?? root.deleted,
          remote,
          reason: timerProtectsRecord ? 'active-timer-remote-changed' : 'remote-changed',
          createdAt: new Date().toISOString()
        })
      } else if (timerProtectsRecord) {
        await db.syncConflicts.put({
          operationId: conflictId,
          module: remote.module,
          recordId: remote.recordId,
          localPayload: local?.payload,
          localDeleted: local?.deleted || false,
          remote,
          reason: 'active-timer-remote-changed',
          createdAt: new Date().toISOString()
        })
      }
      return 'conflict'
    }
    if (decision === 'apply-cloud') await db.records.put(remote)
    return decision
  })
  return action
}

async function pullCloud(db, userId) {
  const chatSyncEnabled = await chatSyncIsEnabled(db)
  let offset = 0
  let applied = 0
  let conflicts = 0
  const pageSize = 500
  while (true) {
    let query = supabase.from('sync_records')
      .select('module,record_id,revision,payload,deleted,updated_at')
      .eq('user_id', userId)
      .order('module', { ascending: true })
      .order('record_id', { ascending: true })
    if (!chatSyncEnabled) query = query.neq('module', AI_CHAT_MODULES[0]).neq('module', AI_CHAT_MODULES[1])
    const { data, error } = await query.range(offset, offset + pageSize - 1)
    if (error) throw error
    for (const row of data) {
      const result = await applyIncoming(db, row)
      if (result === 'apply-cloud') applied += 1
      if (result === 'conflict') conflicts += 1
    }
    if (data.length < pageSize) break
    offset += pageSize
  }
  return { applied, conflicts }
}

async function saveSyncStatus(db, status, details = {}) {
  await db.syncMetadata.put({
    key: 'lastSync',
    status,
    at: new Date().toISOString(),
    message: details.message || '',
    pushed: details.pushed || 0,
    pulled: details.pulled || 0,
    conflicts: details.conflicts || 0
  })
}

export async function syncNow(userId) {
  if (!userId) throw new Error('Sign in before syncing.')
  if (!supabase) throw new Error('Supabase has not been configured.')
  if (flights.has(userId)) return flights.get(userId)

  const flight = (async () => {
    const db = openDb(userId)
    try {
      const pushed = await pushPending(db)
      const pulled = await pullCloud(db, userId)
      const result = {
        pushed: pushed.pushed,
        pulled: pulled.applied,
        conflicts: pushed.conflicts + pulled.conflicts
      }
      await saveSyncStatus(db, 'success', result)
      window.dispatchEvent(new CustomEvent('segoo:sync-complete', { detail: { userId } }))
      return result
    } catch (error) {
      await saveSyncStatus(db, 'error', { message: error.message })
      throw error
    }
  })()
  flights.set(userId, flight)
  try {
    return await flight
  } finally {
    if (flights.get(userId) === flight) flights.delete(userId)
  }
}

export async function getSyncOverview(userId) {
  const db = openDb(userId)
  const [automatic, queue, conflicts, lastSync] = await Promise.all([
    db.settings.get('automaticSync'),
    db.syncQueue.toArray(),
    db.syncConflicts.toArray(),
    db.syncMetadata.get('lastSync')
  ])
  const chatSyncEnabled = await chatSyncIsEnabled(db)
  const pausedChat = !chatSyncEnabled ? queue.filter(item => item.status === 'pending' && isAiChatModule(item.module)).length : 0
  return {
    automatic: automatic?.value ?? true,
    pending: queue.filter(item => item.status === 'pending').length - pausedChat,
    pausedChat,
    chatSyncEnabled,
    blocked: queue.filter(item => item.status === 'blocked').length,
    conflicts,
    lastSync
  }
}

export async function setAutomaticSync(userId, enabled) {
  const db = openDb(userId)
  await db.settings.put({ key: 'automaticSync', value: Boolean(enabled) })
  if (enabled && navigator.onLine) syncNow(userId).catch(() => {})
}

export async function resolveConflict(userId, id, choice) {
  if (!['local', 'cloud'].includes(choice)) throw new TypeError('Choose local or cloud data.')
  const db = openDb(userId)
  const result = await db.transaction('rw', db.records, db.syncQueue, db.syncConflicts, db.settings, async () => {
    const conflict = await db.syncConflicts.get(id)
    if (!conflict) throw new Error('This conflict has already been resolved.')
    const key = recordKey(conflict.module, conflict.recordId)
    const queue = await queueForRecord(db, conflict.module, conflict.recordId)
    const current = await db.records.get(key)
    const remote = conflict.remote

    if (choice === 'cloud') {
      if (remote) await db.records.put(remote)
      else await db.records.delete(key)
      for (const item of queue) await db.syncQueue.delete(item.operationId)
      const activeTimer = await db.settings.get('schedule-active-timer')
      if (activeTimer?.value?.activityId === conflict.recordId) await db.settings.delete('schedule-active-timer')
    } else {
      const local = current || {
        key,
        module: conflict.module,
        recordId: conflict.recordId,
        payload: conflict.localPayload,
        deleted: conflict.localDeleted,
        updatedAt: new Date().toISOString()
      }
      const cloudRevision = remote?.cloudRevision ?? 0
      for (const item of queue) await db.syncQueue.delete(item.operationId)
      const updated = { ...local, cloudRevision }
      await db.records.put(updated)
      await db.syncQueue.add({
        operationId: operationId(),
        module: conflict.module,
        recordId: conflict.recordId,
        expectedRevision: cloudRevision,
        payload: updated.deleted ? null : updated.payload,
        deleted: updated.deleted,
        status: 'pending',
        createdAt: Date.now()
      })
    }
    await db.syncConflicts.delete(id)
    return choice
  })
  window.dispatchEvent(new CustomEvent('segoo:sync-complete', { detail: { userId } }))
  return result
}

export function stopAutomaticSync() {
  if (!lifecycle) return
  window.removeEventListener('online', lifecycle.handler)
  lifecycle = null
}

export function startAutomaticSync(userId) {
  stopAutomaticSync()
  if (!userId) return
  const handler = async () => {
    try {
      const db = getOpenDb(userId) || openDb(userId)
      const preference = await db.settings.get('automaticSync')
      const enabled = preference?.value ?? true
      if (!preference) await db.settings.put({ key: 'automaticSync', value: true })
      if (enabled && navigator.onLine) syncNow(userId).catch(() => {})
    } catch {
      // Local writes remain queued; a later online event or manual sync retries.
    }
  }
  lifecycle = { userId, handler }
  window.addEventListener('online', handler)
  handler()
}
