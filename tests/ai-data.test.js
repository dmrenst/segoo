import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AI_ACCESS_MODULE, AI_CHAT_MODULES, AI_CONVERSATION_MODULE, AI_DATA_MODULES,
  AI_MEMORY_MODULE, AI_MESSAGE_MODULE, DEFAULT_AI_ACCESS, DEFAULT_AI_PROFILE,
  canReadAiMemory, canReadAiModule, containsSensitiveMemoryText,
  conversationDeletionTargets, databaseNameForUser, isAiChatModule,
  memoryDeletionTarget, shouldQueueAiRecord, validateAiAccess,
  validateMemoryItem
} from '../src/lib/ai-domain.js'
import { recordKey, validateRecord } from '../src/lib/sync-contract.js'

test('privacy defaults deny module and memory access while memory auto-save is enabled', () => {
  assert.deepEqual(DEFAULT_AI_ACCESS, { allowedModules: [], memoryAccessEnabled: false })
  assert.equal(DEFAULT_AI_PROFILE.autoSaveMemory, true)
  assert.equal(canReadAiMemory(DEFAULT_AI_ACCESS), false)
  for (const module of AI_DATA_MODULES) assert.equal(canReadAiModule(DEFAULT_AI_ACCESS, module), false)
})

test('module and memory grants are independent and can be revoked', () => {
  let access = { allowedModules: [AI_DATA_MODULES[0]], memoryAccessEnabled: true }
  assert.equal(validateAiAccess(access), true)
  assert.equal(canReadAiModule(access, AI_DATA_MODULES[0]), true)
  assert.equal(canReadAiModule(access, AI_DATA_MODULES[1]), false)
  assert.equal(canReadAiMemory(access), true)
  assert.equal(canReadAiModule({ allowedModules: ['*'], memoryAccessEnabled: false }, AI_DATA_MODULES[2]), true)
  access = { allowedModules: [], memoryAccessEnabled: false }
  assert.equal(canReadAiModule(access, AI_DATA_MODULES[0]), false)
  assert.equal(canReadAiMemory(access), false)
  assert.throws(() => validateAiAccess({ allowedModules: ['finance', 'finance'], memoryAccessEnabled: false }))
})

test('memory auto-save on/off and sensitive information validation', () => {
  const item = { content: 'Prefers concise weekly plans', kind: 'preference', source: 'approved_ai' }
  assert.equal(validateMemoryItem(item, { automatic: true, autoSaveEnabled: true }), true)
  assert.throws(() => validateMemoryItem(item, { automatic: true, autoSaveEnabled: false }), /dinonaktifkan/)
  assert.throws(() => validateMemoryItem({ ...item, content: 'password: hunter2' }), /credential/)
  assert.equal(containsSensitiveMemoryText('I prefer short plans'), false)
  // Existing memories remain ordinary records when the auto-save preference changes.
  assert.equal(recordKey(AI_MEMORY_MODULE, 'memory-1'), 'ai_memory_item:memory-1')
})

test('chat sync is independent of main sync and disabled chat stays out of transport queue', () => {
  assert.equal(DEFAULT_AI_PROFILE.autoSaveMemory, true)
  assert.equal(shouldQueueAiRecord(AI_MESSAGE_MODULE, false), false)
  assert.equal(shouldQueueAiRecord(AI_CONVERSATION_MODULE, false), false)
  assert.equal(shouldQueueAiRecord(AI_MESSAGE_MODULE, true), true)
  assert.equal(shouldQueueAiRecord('schedule_block', false), true)
  assert.deepEqual(AI_CHAT_MODULES, [AI_CONVERSATION_MODULE, AI_MESSAGE_MODULE])
  assert.equal(isAiChatModule(AI_MEMORY_MODULE), false)
})

test('chat and memory deletion target separate records', () => {
  const targets = conversationDeletionTargets('c1', [
    { id: 'm1', conversationId: 'c1' }, { id: 'm2', conversationId: 'c2' }
  ])
  assert.deepEqual(targets, [
    { module: AI_MESSAGE_MODULE, recordId: 'm1' },
    { module: AI_CONVERSATION_MODULE, recordId: 'c1' }
  ])
  assert.deepEqual(memoryDeletionTarget('mem1'), { module: AI_MEMORY_MODULE, recordId: 'mem1' })
  assert.ok(!targets.some(item => item.module === AI_MEMORY_MODULE))
  assert.notEqual(AI_ACCESS_MODULE, AI_MEMORY_MODULE)
})

test('account database names remain isolated', () => {
  const first = '11111111-1111-4111-8111-111111111111'
  const second = '22222222-2222-4222-8222-222222222222'
  assert.notEqual(databaseNameForUser(first), databaseNameForUser(second))
  assert.equal(databaseNameForUser(first), `segoo-${first}`)
})

test('AI foundation contract does not disturb Phase 1–4 module records', () => {
  for (const [module, recordId] of [
    ['schedule_task', 'task-1'], ['schedule_block', 'block-1'],
    ['finance_wallet', 'wallet-1'], ['finance_transaction', 'transaction-1'], ['saving_goal', 'goal-1']
  ]) {
    assert.equal(validateRecord(module, recordId, { preserved: true }), true)
  }
  assert.equal(validateRecord(AI_ACCESS_MODULE, 'access', DEFAULT_AI_ACCESS), true)
  assert.equal(recordKey(AI_CHAT_MODULES[0], 'c1'), 'ai_conversation:c1')
})
