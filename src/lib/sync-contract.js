const MODULE_NAME = /^[a-z][a-z0-9_-]{0,39}$/

export function recordKey(module, recordId) {
  return `${module}:${recordId}`
}

export function validateRecord(module, recordId, payload, deleted = false) {
  if (typeof module !== 'string' || !MODULE_NAME.test(module)) {
    throw new TypeError('Invalid sync module name.')
  }
  if (typeof recordId !== 'string' || recordId.length < 1 || recordId.length > 120) {
    throw new TypeError('Invalid sync record ID.')
  }
  if (deleted ? payload !== null : payload === null || payload === undefined) {
    throw new TypeError('A deleted record must have a null payload; a live record needs a payload.')
  }

  let encoded
  try {
    encoded = JSON.stringify(payload)
  } catch {
    throw new TypeError('Sync payload must be JSON serializable.')
  }
  if (!deleted && (encoded === undefined || JSON.parse(encoded) === null)) {
    throw new TypeError('Sync payload must be a JSON value.')
  }
  return true
}

export function nextExpectedRevision(cloudRevision, queuedOperations) {
  return cloudRevision + queuedOperations
}

export function canPushRecord(module, recordId, conflictedRecords) {
  return !conflictedRecords.has(recordKey(module, recordId))
}

export function incomingRecordAction(local, remote, hasPendingOperations) {
  if (!local) return 'apply-cloud'
  if (!hasPendingOperations) {
    return remote.revision > local.cloudRevision ? 'apply-cloud' : 'keep-local'
  }
  return remote.revision === local.cloudRevision ? 'keep-local' : 'conflict'
}
