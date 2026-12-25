import Dexie from 'dexie'
import { databaseNameForUser } from './ai-domain'

let db = null
const USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function openDb(userId) {
  if (typeof userId !== 'string' || !USER_ID.test(userId)) {
    throw new TypeError('A valid authenticated user ID is required to open local data.')
  }

  const name = databaseNameForUser(userId)
  if (db?.name === name) return db

  closeDb()
  db = new Dexie(name)
  // Keep the original outbox so an installed Phase 0 database is not discarded.
  db.version(1).stores({ settings: 'key', outbox: '++id, table, createdAt' })
  db.version(2).stores({
    settings: 'key',
    outbox: '++id, table, createdAt',
    records: '&key, module, updatedAt, cloudRevision',
    syncQueue: '++sequence, &operationId, status, [module+recordId]',
    syncConflicts: '&operationId, module, createdAt',
    syncMetadata: '&key'
  })
  return db
}

export function closeDb() {
  if (!db) return
  db.close()
  db = null
}

export function getOpenDb(userId) {
  const expectedName = databaseNameForUser(userId)
  return db?.name === expectedName ? db : null
}
