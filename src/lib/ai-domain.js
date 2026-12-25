export const AI_CONVERSATION_MODULE = 'ai_conversation'
export const AI_MESSAGE_MODULE = 'ai_message'
export const AI_MEMORY_MODULE = 'ai_memory_item'
export const AI_PROFILE_MODULE = 'ai_profile'
export const AI_ACCESS_MODULE = 'ai_access_preferences'
export const AI_CHAT_MODULES = [AI_CONVERSATION_MODULE, AI_MESSAGE_MODULE]
export const AI_PROFILE_ID = 'preferences'
export const AI_ACCESS_ID = 'access'
export const AI_CHAT_SYNC_SETTING = 'aiChatSyncEnabled'
export const AI_DATA_MODULES = ['schedule', 'finance', 'saving']

export const DEFAULT_AI_PROFILE = Object.freeze({
  personality: 'normal',
  customInstructions: '',
  autoSaveMemory: true,
  memoryNoticeAcknowledged: false
})

export const DEFAULT_AI_ACCESS = Object.freeze({
  allowedModules: [],
  memoryAccessEnabled: false
})

export function isAiChatModule(module) {
  return AI_CHAT_MODULES.includes(module)
}

export function shouldQueueAiRecord(module, chatSyncEnabled) {
  return !isAiChatModule(module) || chatSyncEnabled === true
}

export function canReadAiModule(access, module) {
  return AI_DATA_MODULES.includes(module) && (access.allowedModules.includes('*') || access.allowedModules.includes(module))
}

export function canReadAiMemory(access) {
  return access.memoryAccessEnabled === true
}

export function validateAiAccess(access) {
  if (!Array.isArray(access.allowedModules) || access.allowedModules.some(module => module !== '*' && !AI_DATA_MODULES.includes(module))) {
    throw new TypeError('Izin data AI berisi modul yang tidak dikenal.')
  }
  if (access.allowedModules.includes('*') && access.allowedModules.length > 1) throw new TypeError('Pilih semua modul atau modul tertentu, bukan keduanya.')
  if (new Set(access.allowedModules).size !== access.allowedModules.length) throw new TypeError('Izin modul AI tidak boleh duplikat.')
  if (typeof access.memoryAccessEnabled !== 'boolean') throw new TypeError('Izin AI Memory harus berupa pilihan aktif/nonaktif.')
  return true
}

export function validateAiProfile(profile) {
  if (!['normal', 'custom'].includes(profile.personality)) throw new TypeError('Gaya AI tidak valid.')
  if (typeof profile.customInstructions !== 'string' || profile.customInstructions.length > 1200) throw new TypeError('Instruksi custom maksimal 1.200 karakter.')
  if (typeof profile.autoSaveMemory !== 'boolean' || typeof profile.memoryNoticeAcknowledged !== 'boolean') throw new TypeError('Pengaturan AI tidak valid.')
  return true
}

export function validateConversation(conversation) {
  if (!conversation.title?.trim() || conversation.title.length > 120) throw new TypeError('Judul percakapan wajib diisi (maksimal 120 karakter).')
  if (!conversation.createdAt || Number.isNaN(Date.parse(conversation.createdAt))) throw new TypeError('Tanggal percakapan tidak valid.')
  return true
}

export function validateMessage(message) {
  if (!message.conversationId || !message.turnId) throw new TypeError('Pesan harus terhubung ke percakapan dan giliran.')
  if (!['user', 'assistant'].includes(message.role)) throw new TypeError('Jenis pesan AI tidak valid.')
  if (typeof message.content !== 'string' || !message.content.trim() || message.content.length > 24000) throw new TypeError('Isi pesan wajib diisi (maksimal 24.000 karakter).')
  if (!message.createdAt || Number.isNaN(Date.parse(message.createdAt))) throw new TypeError('Tanggal pesan tidak valid.')
  return true
}

export function containsSensitiveMemoryText(text) {
  const value = String(text || '')
  return /(?:password|passcode|otp|verification\s+code|recovery\s+code|api[_ -]?key|secret\s+key)\s*[:=]\s*\S+/i.test(value)
    || /\bsk-[A-Za-z0-9_-]{16,}\b/.test(value)
    || /\b(?:\d[ -]?){15,18}\d\b/.test(value)
    || /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(value)
}

export function validateMemoryItem(memory, { automatic = false, autoSaveEnabled = true } = {}) {
  if (automatic && !autoSaveEnabled) throw new Error('Auto-save AI Memory sedang dinonaktifkan.')
  if (typeof memory.content !== 'string' || !memory.content.trim() || memory.content.length > 700) throw new TypeError('Memory wajib berisi ringkasan maksimal 700 karakter.')
  if (containsSensitiveMemoryText(memory.content)) throw new TypeError('Memory tampaknya berisi credential atau nomor sensitif dan tidak disimpan.')
  if (!['preference', 'goal', 'habit', 'context', 'other'].includes(memory.kind)) throw new TypeError('Jenis AI Memory tidak valid.')
  if (!['user', 'approved_ai'].includes(memory.source)) throw new TypeError('Sumber AI Memory tidak valid.')
  return true
}

export function conversationDeletionTargets(conversationId, messages) {
  return messages.filter(message => message.conversationId === conversationId).map(message => ({ module: AI_MESSAGE_MODULE, recordId: message.id }))
    .concat([{ module: AI_CONVERSATION_MODULE, recordId: conversationId }])
}

export function memoryDeletionTarget(memoryId) {
  return { module: AI_MEMORY_MODULE, recordId: memoryId }
}

export function databaseNameForUser(userId) {
  return `segoo-${userId}`
}
