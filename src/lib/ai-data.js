import { openDb } from './db'
import { recordKey } from './sync-contract'
import { getAiChatSyncEnabled, saveLocalRecord } from './sync'
import {
  AI_ACCESS_ID, AI_ACCESS_MODULE, AI_CHAT_MODULES, AI_CONVERSATION_MODULE,
  AI_MEMORY_MODULE, AI_MESSAGE_MODULE, AI_PROFILE_ID, AI_PROFILE_MODULE,
  DEFAULT_AI_ACCESS, DEFAULT_AI_PROFILE, conversationDeletionTargets,
  validateAiAccess, validateAiProfile, validateConversation, validateMemoryItem,
  validateMessage
} from './ai-domain'

function id() { return crypto.randomUUID() }

async function rows(db, module) {
  return (await db.records.where('module').equals(module).toArray()).filter(row => !row.deleted)
}

async function saveChatRecord(userId, module, recordId, payload, deleted = false) {
  return saveLocalRecord({ userId, module, recordId, payload, deleted, queueSync: await getAiChatSyncEnabled(userId) })
}

export async function getAiPreferences(userId) {
  const db = openDb(userId)
  const [profileRow, accessRow, chatSyncEnabled] = await Promise.all([
    db.records.get(recordKey(AI_PROFILE_MODULE, AI_PROFILE_ID)),
    db.records.get(recordKey(AI_ACCESS_MODULE, AI_ACCESS_ID)),
    getAiChatSyncEnabled(userId)
  ])
  return {
    profile: profileRow && !profileRow.deleted ? profileRow.payload : { ...DEFAULT_AI_PROFILE },
    access: accessRow && !accessRow.deleted ? accessRow.payload : { ...DEFAULT_AI_ACCESS },
    chatSyncEnabled
  }
}

export async function saveAiProfile(userId, changes) {
  const current = (await getAiPreferences(userId)).profile
  const profile = { ...current, ...changes }
  validateAiProfile(profile)
  await saveLocalRecord({ userId, module: AI_PROFILE_MODULE, recordId: AI_PROFILE_ID, payload: profile })
  return profile
}

export async function saveAiAccess(userId, changes) {
  const current = (await getAiPreferences(userId)).access
  const access = { ...current, ...changes }
  validateAiAccess(access)
  await saveLocalRecord({ userId, module: AI_ACCESS_MODULE, recordId: AI_ACCESS_ID, payload: access })
  return access
}

export async function listAiConversations(userId) {
  const [conversations, messages] = await Promise.all([
    rows(openDb(userId), AI_CONVERSATION_MODULE), rows(openDb(userId), AI_MESSAGE_MODULE)
  ])
  return conversations.map(row => ({ ...row.payload, id: row.recordId,
    messageCount: messages.filter(message => message.payload.conversationId === row.recordId).length
  })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export async function createAiConversation(userId, title = 'Percakapan baru') {
  const now = new Date().toISOString()
  const conversation = { id: id(), title: title.trim(), createdAt: now, updatedAt: now }
  validateConversation(conversation)
  await saveChatRecord(userId, AI_CONVERSATION_MODULE, conversation.id, conversation)
  return conversation
}

export async function saveAiMessage(userId, message) {
  const value = { ...message, id: message.id || id(), createdAt: message.createdAt || new Date().toISOString() }
  validateMessage(value)
  const db = openDb(userId)
  const parent = await db.records.get(recordKey(AI_CONVERSATION_MODULE, value.conversationId))
  if (!parent || parent.deleted) throw new Error('Percakapan tidak tersedia di akun ini.')
  await saveChatRecord(userId, AI_MESSAGE_MODULE, value.id, value)
  await saveChatRecord(userId, AI_CONVERSATION_MODULE, value.conversationId, { ...parent.payload, updatedAt: value.createdAt })
  return value
}

export async function deleteAiConversation(userId, conversationId) {
  const db = openDb(userId)
  const messages = await rows(db, AI_MESSAGE_MODULE)
  const targets = conversationDeletionTargets(conversationId, messages.map(row => ({ id: row.recordId, conversationId: row.payload.conversationId })))
  for (const target of targets) await saveChatRecord(userId, target.module, target.recordId, null, true)
  return targets.length
}

export async function listAiMemory(userId) {
  return (await rows(openDb(userId), AI_MEMORY_MODULE)).map(row => ({ ...row.payload, id: row.recordId }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export async function saveAiMemory(userId, item, { automatic = false } = {}) {
  const { profile } = await getAiPreferences(userId)
  const value = { ...item, id: item.id || id(), updatedAt: new Date().toISOString() }
  validateMemoryItem(value, { automatic, autoSaveEnabled: profile.autoSaveMemory })
  await saveLocalRecord({ userId, module: AI_MEMORY_MODULE, recordId: value.id, payload: value })
  return value
}

export async function deleteAiMemory(userId, memoryId) {
  await saveLocalRecord({ userId, module: AI_MEMORY_MODULE, recordId: memoryId, payload: null, deleted: true })
}

export async function getAiFoundationOverview(userId) {
  const [preferences, conversations, memories] = await Promise.all([
    getAiPreferences(userId), listAiConversations(userId), listAiMemory(userId)
  ])
  return { ...preferences, conversations, memories, cloudSyncReady: false, chatModules: AI_CHAT_MODULES }
}
