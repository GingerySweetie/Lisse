/**
 * Persistence / queue / tool / request-path tests with fictional data.
 * Run: node --experimental-strip-types --import ./scripts/ts-ext-loader.mjs --test scripts/test-wisteria-memory-runtime.mjs
 */
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { db, saveSettings } from '../src/db/index.ts';
import { afterChatTurn } from '../src/lib/memory/runtime.ts';
import { extractAndStoreFacts } from '../src/lib/memory/extract.ts';
import { buildMemoryTurnContext } from '../src/lib/memory/pipeline.ts';
import {
  enqueueMemoryJob,
  pumpMemoryQueue,
  pumpMemoryQueuePeer,
  maintainOnce,
  isMemoryQueuePumping,
  setMemoryQueueClock,
  resetMemoryQueueClock,
  setMemoryQueueExtractRunner,
  renewActiveLeases,
  abandonMemoryQueueClaimsForTests,
} from '../src/lib/memory/queue.ts';
import { memoryTools } from '../src/lib/tools/memory.ts';
import { forgetFact, archiveFact, applyTombstonesToFacts, refreshProfile } from '../src/lib/memory/ops.ts';
import { retrieveFacts } from '../src/lib/memory/retrieve.ts';
import { insertNovelFacts, invalidateMemoryCache } from '../src/lib/memory/store.ts';
import { newId } from '../src/lib/id.ts';
import { sendMessage, streamAssistant } from '../src/lib/chat.ts';
import { buildChatGptResponsesBody } from '../src/lib/chatgpt-subscription/request.ts';

const PERSONA_A = {
  id: 'persona_a',
  name: '测试人格A',
  avatar: 'A',
  color: '#000',
  systemPrompt: 'A',
  createdAt: 1,
  updatedAt: 1,
};
const PERSONA_B = {
  id: 'persona_b',
  name: '测试人格B',
  avatar: 'B',
  color: '#000',
  systemPrompt: 'B',
  createdAt: 1,
  updatedAt: 1,
};

async function settleMemoryWork() {
  await new Promise((resolve) => setTimeout(resolve, 40));
  const started = Date.now();
  while (Date.now() - started < 1500) {
    const jobs = await db.memoryJobs.toArray().catch(() => []);
    const activeExtract = jobs.some(
      (j) => j.kind === 'extract' && (j.status === 'pending' || j.status === 'running'),
    );
    if (!activeExtract && !isMemoryQueuePumping()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function resetDb() {
  await settleMemoryWork();
  abandonMemoryQueueClaimsForTests();
  resetMemoryQueueClock();
  setMemoryQueueExtractRunner(null);
  invalidateMemoryCache();
  await db.delete();
  await db.open();
  await db.personas.bulkPut([PERSONA_A, PERSONA_B]);
  await saveSettings({
    memoryEnabled: true,
    memoryAutoMaintain: true,
    memoryShareUserFacts: false,
    embeddingEndpointId: null,
    embeddingModel: null,
    extractorEndpointId: null,
    extractorModel: null,
  });
}

function msg(partial) {
  return {
    id: partial.id ?? newId(),
    conversationId: partial.conversationId ?? 'conv_a',
    parentId: null,
    role: partial.role,
    content: partial.content,
    status: 'done',
    createdAt: partial.createdAt ?? Date.now(),
  };
}

test('runtime: disabled memory does not write continuity or enqueue', async () => {
  await resetDb();
  await saveSettings({ memoryEnabled: false });
  const user = msg({ role: 'user', content: '我喜欢桂花糕' });
  const assistant = msg({ role: 'assistant', content: '记下了' });
  await db.messages.bulkPut([user, assistant]);
  await afterChatTurn({
    persona: PERSONA_A,
    conversationId: 'conv_a',
    userMessage: user,
    assistantMessage: assistant,
  });
  assert.equal(await db.memoryContinuity.count(), 0);
  assert.equal(await db.memoryJobs.count(), 0);
  assert.equal(await db.memoryFacts.count(), 0);
});

test('runtime: re-enable does not extract messages from the disabled window', async () => {
  await resetDb();
  await saveSettings({ memoryEnabled: false });
  const user = msg({ id: 'u_off', role: 'user', content: '我喜欢桂花糕' });
  const assistant = msg({ id: 'a_off', role: 'assistant', content: '好' });
  await afterChatTurn({
    persona: PERSONA_A,
    conversationId: 'conv_a',
    userMessage: user,
    assistantMessage: assistant,
  });
  await saveSettings({ memoryEnabled: true });
  await pumpMemoryQueue();
  assert.equal(await db.memoryFacts.count(), 0);
});

test('runtime: secret and do-not-remember text never persist or inject', async () => {
  await resetDb();
  const user = msg({
    id: 'u_secret',
    role: 'user',
    content: '别记住这个，临时密码是 FAKE_TEST_123',
  });
  const assistant = msg({ id: 'a_secret', role: 'assistant', content: '好' });
  await db.messages.bulkPut([user, assistant]);
  await afterChatTurn({
    persona: PERSONA_A,
    conversationId: 'conv_a',
    userMessage: user,
    assistantMessage: assistant,
  });
  const continuity = await db.memoryContinuity.toArray();
  const facts = await db.memoryFacts.toArray();
  assert.equal(JSON.stringify(continuity).includes('FAKE_TEST_123'), false);
  assert.equal(JSON.stringify(facts).includes('FAKE_TEST_123'), false);

  const apiCtx = await buildMemoryTurnContext({
    persona: PERSONA_A,
    conversationId: 'conv_b',
    query: '1+1等于几？',
    recentTurns: ['1+1等于几？'],
  });
  const consultCtx = await buildMemoryTurnContext({
    persona: PERSONA_A,
    conversationId: 'consult_1',
    query: '1+1等于几？',
    recentTurns: ['1+1等于几？'],
  });
  assert.equal(apiCtx.dynamicBlock.includes('FAKE_TEST_123'), false);
  assert.equal(consultCtx.dynamicBlock.includes('FAKE_TEST_123'), false);
  assert.equal(apiCtx.pinnedBlock.includes('FAKE_TEST_123'), false);
});

test('runtime: tools cannot revive forgotten facts or rewrite protected rows', async () => {
  await resetDb();
  const tools = await memoryTools({ persona: PERSONA_A, conversationId: 'conv_a' });
  const remember = tools.find((t) => t.def.name === 'remember');
  const correct = tools.find((t) => t.def.name === 'correct_memory');
  const first = await remember.handler({ text: '用户喜欢桂花糕。' }, { persona: PERSONA_A, conversationId: 'conv_a' });
  assert.equal(first.added, true);
  await forgetFact(first.id, { physical: true, actor: 'user' });
  const again = await remember.handler({ text: '用户喜欢桂花糕。' }, { persona: PERSONA_A, conversationId: 'conv_a' });
  assert.equal(again.added, false);
  assert.equal(again.action, 'tombstone');

  const kept = await remember.handler({ text: '用户住在虚构城。' }, { persona: PERSONA_A, conversationId: 'conv_a' });
  await db.memoryFacts.update(kept.id, { locked: true, pinned: true, userConfirmed: true });
  const denied = await correct.handler(
    { id: kept.id, text: '用户住在另一座城。' },
    { persona: PERSONA_A, conversationId: 'conv_a' },
  );
  assert.equal(denied.corrected, false);
});

test('runtime: shared read cannot modify another persona fact', async () => {
  await resetDb();
  await saveSettings({ memoryShareUserFacts: true });
  await db.memoryFacts.add({
    id: 'shared1',
    personaId: 'persona_a',
    conversationId: 'conv_a',
    messageId: '',
    text: '用户喜欢桂花糕。',
    category: 'preference',
    embedding: [],
    embeddingModel: '',
    sharingScope: 'user',
    createdAt: 1,
    updatedAt: 1,
  });
  const tools = await memoryTools({ persona: PERSONA_B, conversationId: 'conv_b' });
  const update = tools.find((t) => t.def.name === 'update_memory');
  const result = await update.handler(
    { id: 'shared1', text: '被B改掉' },
    { persona: PERSONA_B, conversationId: 'conv_b' },
  );
  assert.equal(result.updated, false);
  const row = await db.memoryFacts.get('shared1');
  assert.equal(row.text, '用户喜欢桂花糕。');
});

test('runtime: extract error does not mark job done; stale running is reclaimed', async () => {
  await resetDb();
  await enqueueMemoryJob({
    kind: 'extract',
    idempotencyKey: 'extract:missing',
    payload: {
      personaId: 'persona_a',
      conversationId: 'conv_a',
      userMessageId: 'missing_u',
      assistantMessageId: 'missing_a',
    },
  });
  await pumpMemoryQueue();
  const failed = await db.memoryJobs.where('idempotencyKey').equals('extract:missing').first();
  assert.equal(failed.status, 'error');

  await db.memoryJobs.put({
    id: 'stale1',
    kind: 'maintain',
    idempotencyKey: 'maintain:stale',
    status: 'running',
    attempts: 1,
    nextRunAt: 1,
    payload: {},
    createdAt: 1,
    updatedAt: Date.now() - 180_000,
  });
  await db.memoryJobs.put({
    id: 'live1',
    kind: 'maintain',
    idempotencyKey: 'maintain:live',
    status: 'running',
    attempts: 1,
    nextRunAt: 1,
    payload: {},
    createdAt: 1,
    updatedAt: Date.now(),
  });
  await pumpMemoryQueue();
  const stale = await db.memoryJobs.get('stale1');
  const live = await db.memoryJobs.get('live1');
  assert.notEqual(stale.status, 'running');
  assert.equal(live.status, 'running');
});

test('runtime: confidence decay is idempotent across repeated maintenance', async () => {
  await resetDb();
  const old = Date.now() - 200 * 24 * 3600 * 1000;
  await db.memoryFacts.add({
    id: 'decay1',
    personaId: 'persona_a',
    conversationId: 'conv_a',
    messageId: '',
    text: '用户喜欢虚构茶。',
    category: 'preference',
    embedding: [],
    embeddingModel: '',
    layer: 'semantic',
    confidence: 0.7,
    createdAt: old,
    updatedAt: old,
  });
  await maintainOnce();
  const once = await db.memoryFacts.get('decay1');
  await maintainOnce();
  const twice = await db.memoryFacts.get('decay1');
  assert.equal(once.confidence, twice.confidence);
  assert.ok((once.confidence ?? 1) < 0.7);
});

test('runtime: tombstone replay after backup-like restore keeps forgotten facts gone', async () => {
  await resetDb();
  await insertNovelFacts([{
    id: 'gone1',
    personaId: 'persona_a',
    conversationId: 'conv_a',
    messageId: '',
    text: '用户喜欢桂花糕。',
    category: 'preference',
    embedding: [],
    embeddingModel: '',
    createdAt: 1,
    updatedAt: 1,
  }]);
  await forgetFact('gone1', { physical: true, actor: 'user' });
  await db.memoryFacts.add({
    id: 'gone1',
    personaId: 'persona_a',
    conversationId: 'conv_a',
    messageId: '',
    text: '用户喜欢桂花糕。',
    category: 'preference',
    embedding: [],
    embeddingModel: '',
    createdAt: 1,
    updatedAt: 1,
  });
  await applyTombstonesToFacts();
  const restored = await db.memoryFacts.get('gone1');
  assert.equal(restored.forgotten, true);
});

test('runtime: local extract still stores without embeddings', async () => {
  await resetDb();
  const user = msg({ id: 'u_like', role: 'user', content: '我喜欢桂花糕' });
  const assistant = msg({ id: 'a_like', role: 'assistant', content: '好' });
  const result = await extractAndStoreFacts({
    persona: PERSONA_A,
    conversationId: 'conv_a',
    userMessage: user,
    assistantMessage: assistant,
  });
  assert.ok(result.added >= 1);
  const facts = await db.memoryFacts.toArray();
  assert.ok(facts.some((f) => f.text.includes('桂花糕')));
  assert.ok(facts.every((f) => !f.embedding?.length));
});

test('runtime: conversation-scoped preference does not leak through profile injection', async () => {
  await resetDb();
  await db.conversations.bulkPut([
    { id: 'conv_a', title: 'A', currentLeafId: null, personaId: 'persona_a', createdAt: 1, updatedAt: 1 },
    { id: 'conv_b', title: 'B', currentLeafId: null, personaId: 'persona_a', createdAt: 1, updatedAt: 1 },
  ]);
  await db.memoryFacts.add({
    id: 'peach1',
    personaId: 'persona_a',
    conversationId: 'conv_a',
    messageId: '',
    text: '用户喜欢虚构桃子',
    category: 'preference',
    embedding: [],
    embeddingModel: '',
    sharingScope: 'conversation',
    userConfirmed: true,
    layer: 'semantic',
    createdAt: 1,
    updatedAt: 1,
  });
  await db.memoryFacts.add({
    id: 'cake1',
    personaId: 'persona_a',
    conversationId: 'conv_a',
    messageId: '',
    text: '用户喜欢桂花糕',
    category: 'preference',
    embedding: [],
    embeddingModel: '',
    sharingScope: 'persona',
    userConfirmed: true,
    pinned: true,
    layer: 'semantic',
    createdAt: 1,
    updatedAt: 1,
  });
  await refreshProfile('persona_a');
  const ctxB = await buildMemoryTurnContext({
    persona: PERSONA_A,
    conversationId: 'conv_b',
    query: '我喜欢吃什么？',
    recentTurns: ['我喜欢吃什么？'],
  });
  assert.equal(ctxB.dynamicBlock.includes('虚构桃子'), false);
  assert.equal(ctxB.pinnedBlock.includes('虚构桃子'), false);
  assert.equal(ctxB.pinnedBlock.includes('桂花糕'), true);

  const endpoint = {
    id: 'ep1',
    name: 'fake',
    baseUrl: 'https://example.test/v1',
    apiKey: 'fake-key',
    format: 'openai',
    chatModels: ['fake-model'],
    embeddingModels: [],
    authStyle: 'bearer',
    createdAt: 1,
    updatedAt: 1,
  };
  await db.endpoints.put(endpoint);
  const captured = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    captured.push(JSON.parse(String(init?.body ?? '{}')));
    const sse = 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
    return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  };
  try {
    const convB = await db.conversations.get('conv_b');
    await sendMessage({
      conversation: convB,
      endpoint,
      model: 'fake-model',
      userText: '我喜欢吃什么？',
      persona: PERSONA_A,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(captured.length > 0, true);
  const apiBody = JSON.stringify(captured[0]);
  assert.equal(apiBody.includes('虚构桃子'), false);
  assert.equal(apiBody.includes('桂花糕'), true);

  const now = Date.now();
  await db.messages.bulkPut([
    {
      id: 'u_sub',
      conversationId: 'conv_b',
      parentId: null,
      role: 'user',
      content: '我喜欢吃什么？',
      status: 'done',
      createdAt: now,
    },
    {
      id: 'a_sub',
      conversationId: 'conv_b',
      parentId: 'u_sub',
      role: 'assistant',
      content: '',
      status: 'streaming',
      createdAt: now + 1,
    },
  ]);
  let subTurns = [];
  await streamAssistant({
    assistantMessageId: 'a_sub',
    userMessageId: 'u_sub',
    endpoint,
    model: 'gpt-test',
    viaSubscription: true,
    persona: PERSONA_A,
    branch: [
      {
        id: 'u_sub',
        conversationId: 'conv_b',
        parentId: null,
        role: 'user',
        content: '我喜欢吃什么？',
        status: 'done',
        createdAt: now,
      },
    ],
    captureTurns: (turns) => {
      subTurns = turns;
    },
  });
  const subBody = buildChatGptResponsesBody('gpt-test', subTurns);
  const subJson = JSON.stringify(subBody);
  assert.equal(subJson.includes('虚构桃子'), false);
  assert.equal(subJson.includes('桂花糕'), true);
  assert.ok(Array.isArray(subBody.input));
});

test('runtime: tools cannot write another conversation private row', async () => {
  await resetDb();
  await db.memoryFacts.add({
    id: 'priv1',
    personaId: 'persona_a',
    conversationId: 'conv_a',
    messageId: '',
    text: '会话A私事',
    category: 'user_fact',
    embedding: [],
    embeddingModel: '',
    sharingScope: 'conversation',
    createdAt: 1,
    updatedAt: 1,
  });
  const tools = await memoryTools({ persona: PERSONA_A, conversationId: 'conv_b' });
  const update = tools.find((t) => t.def.name === 'update_memory');
  const forget = tools.find((t) => t.def.name === 'forget_memory');
  const correct = tools.find((t) => t.def.name === 'correct_memory');
  const archive = tools.find((t) => t.def.name === 'archive_memory');
  const link = tools.find((t) => t.def.name === 'link_memory');
  const ctx = { persona: PERSONA_A, conversationId: 'conv_b' };
  const missing = { persona: PERSONA_A };
  assert.equal((await update.handler({ id: 'priv1', text: '缺会话' }, missing)).updated, false);
  assert.equal((await update.handler({ id: 'priv1', text: '被改' }, ctx)).updated, false);
  assert.equal((await forget.handler({ id: 'priv1' }, ctx)).forgotten, false);
  assert.equal((await correct.handler({ id: 'priv1', text: '被纠正' }, ctx)).corrected, false);
  assert.equal((await archive.handler({ id: 'priv1' }, ctx)).archived, false);
  assert.equal((await link.handler({ fromId: 'priv1', toId: 'priv1' }, ctx)).linked, false);
  const row = await db.memoryFacts.get('priv1');
  assert.equal(row.text, '会话A私事');
  assert.equal(!!row.archived, false);
});

test('runtime: previously acquired tools cannot write after memory is disabled', async () => {
  await resetDb();
  const tools = await memoryTools({ persona: PERSONA_A, conversationId: 'conv_a' });
  const remember = tools.find((t) => t.def.name === 'remember');
  const update = tools.find((t) => t.def.name === 'update_memory');
  const first = await remember.handler(
    { text: '用户喜欢桂花糕。' },
    { persona: PERSONA_A, conversationId: 'conv_a' },
  );
  assert.equal(first.added, true);
  await saveSettings({ memoryEnabled: false });
  const result = await remember.handler(
    { text: '用户喜欢虚构梨子。' },
    { persona: PERSONA_A, conversationId: 'conv_a' },
  );
  assert.equal(result.added, false);
  const updated = await update.handler(
    { id: first.id, text: '用户喜欢虚构梨子。' },
    { persona: PERSONA_A, conversationId: 'conv_a' },
  );
  assert.equal(updated.updated, false);
  const row = await db.memoryFacts.get(first.id);
  assert.equal(row.text, '用户喜欢桂花糕。');
});

test('runtime: update or correct cannot revive forgotten text or store secrets', async () => {
  await resetDb();
  const tools = await memoryTools({ persona: PERSONA_A, conversationId: 'conv_a' });
  const remember = tools.find((t) => t.def.name === 'remember');
  const update = tools.find((t) => t.def.name === 'update_memory');
  const correct = tools.find((t) => t.def.name === 'correct_memory');
  const x = await remember.handler({ text: '用户喜欢虚构桃子。' }, { persona: PERSONA_A, conversationId: 'conv_a' });
  const y = await remember.handler({ text: '用户喜欢虚构梨子。' }, { persona: PERSONA_A, conversationId: 'conv_a' });
  await forgetFact(x.id, { physical: true, actor: 'user' });
  const ctx = { persona: PERSONA_A, conversationId: 'conv_a' };
  const updated = await update.handler({ id: y.id, text: '用户喜欢虚构桃子。' }, ctx);
  assert.equal(updated.updated, false);
  const corrected = await correct.handler({ id: y.id, text: '用户喜欢虚构桃子。' }, ctx);
  assert.equal(corrected.corrected, false);
  const secret = await update.handler({ id: y.id, text: '临时密码是 FAKE_TEST_123' }, ctx);
  assert.equal(secret.updated, false);
  const still = await db.memoryFacts.get(y.id);
  assert.equal(still.text, '用户喜欢虚构梨子。');
  assert.notEqual(still.status, 'historical');
});

test('runtime: exhausted stale running jobs become failed instead of pending', async () => {
  await resetDb();
  await db.memoryJobs.put({
    id: 'dead1',
    kind: 'maintain',
    idempotencyKey: 'maintain:dead',
    status: 'running',
    attempts: 5,
    nextRunAt: 1,
    payload: {},
    createdAt: 1,
    updatedAt: Date.now() - 180_000,
  });
  await pumpMemoryQueue();
  const dead = await db.memoryJobs.get('dead1');
  assert.equal(dead.status, 'error');
  assert.match(dead.lastError ?? '', /exhausted|stale/);
});

async function captureApiRequest(conversationId, userText) {
  const endpoint = {
    id: 'ep1',
    name: 'fake',
    baseUrl: 'https://example.test/v1',
    apiKey: 'fake-key',
    format: 'openai',
    chatModels: ['fake-model'],
    embeddingModels: [],
    authStyle: 'bearer',
    createdAt: 1,
    updatedAt: 1,
  };
  await db.endpoints.put(endpoint);
  const captured = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    captured.push(JSON.parse(String(init?.body ?? '{}')));
    const sse = 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
    return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  };
  try {
    const conversation = await db.conversations.get(conversationId);
    await sendMessage({
      conversation,
      endpoint,
      model: 'fake-model',
      userText,
      persona: PERSONA_A,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  await settleMemoryWork();
  return JSON.stringify(captured[0] ?? {});
}

async function captureSubscriptionRequest(conversationId, userText) {
  const now = Date.now();
  const userId = `u_sub_${now}`;
  const assistantId = `a_sub_${now}`;
  await db.messages.bulkPut([
    {
      id: userId,
      conversationId,
      parentId: null,
      role: 'user',
      content: userText,
      status: 'done',
      createdAt: now,
    },
    {
      id: assistantId,
      conversationId,
      parentId: userId,
      role: 'assistant',
      content: '',
      status: 'streaming',
      createdAt: now + 1,
    },
  ]);
  let subTurns = [];
  await streamAssistant({
    assistantMessageId: assistantId,
    userMessageId: userId,
    endpoint: {
      id: 'ep1',
      name: 'fake',
      baseUrl: 'https://example.test/v1',
      apiKey: 'fake-key',
      format: 'openai',
      chatModels: ['fake-model'],
      embeddingModels: [],
      authStyle: 'bearer',
      createdAt: 1,
      updatedAt: 1,
    },
    model: 'gpt-test',
    viaSubscription: true,
    persona: PERSONA_A,
    branch: [
      {
        id: userId,
        conversationId,
        parentId: null,
        role: 'user',
        content: userText,
        status: 'done',
        createdAt: now,
      },
    ],
    captureTurns: (turns) => {
      subTurns = turns;
    },
  });
  return JSON.stringify(buildChatGptResponsesBody('gpt-test', subTurns));
}

test('runtime: forgotten archived or replaced entities stay out of people injection', async () => {
  await resetDb();
  await db.conversations.put({
    id: 'conv_a',
    title: 'A',
    currentLeafId: null,
    personaId: 'persona_a',
    createdAt: 1,
    updatedAt: 1,
  });
  await saveSettings({ memoryMaxInjectTokens: 4000 });
  const base = {
    personaId: 'persona_a',
    conversationId: 'conv_a',
    messageId: '',
    category: 'relationship',
    embedding: [],
    embeddingModel: '',
    layer: 'relational',
    createdAt: 1,
    updatedAt: 1,
  };
  await db.memoryFacts.bulkAdd([
    { ...base, id: 'ent_live', text: '用户提到一位虚构同事。', entities: ['FAKE_PERSON_LIVE'] },
    { ...base, id: 'ent_forget', text: '用户提到另一位虚构同事。', entities: ['FAKE_PERSON_239'] },
    { ...base, id: 'ent_archive', text: '用户提到归档同事。', entities: ['FAKE_PERSON_ARCH'] },
    { ...base, id: 'ent_replaced', text: '用户提到已替换同事。', entities: ['FAKE_PERSON_OLD'], status: 'superseded' },
  ]);
  const before = await buildMemoryTurnContext({
    persona: PERSONA_A,
    conversationId: 'conv_a',
    query: '继续上次那个',
    recentTurns: ['继续上次那个'],
  });
  assert.match(before.dynamicBlock, /相关人物/);
  assert.equal(before.dynamicBlock.includes('FAKE_PERSON_239'), true);

  await forgetFact('ent_forget', { actor: 'user' });
  await archiveFact('ent_archive', true);
  const after = await buildMemoryTurnContext({
    persona: PERSONA_A,
    conversationId: 'conv_a',
    query: '继续上次那个',
    recentTurns: ['继续上次那个'],
  });
  assert.equal(after.dynamicBlock.includes('FAKE_PERSON_239'), false);
  assert.equal(after.dynamicBlock.includes('FAKE_PERSON_ARCH'), false);
  assert.equal(after.dynamicBlock.includes('FAKE_PERSON_OLD'), false);
  assert.equal(after.dynamicBlock.includes('FAKE_PERSON_LIVE'), true);

  const apiBody = await captureApiRequest('conv_a', '继续上次那个');
  const subBody = await captureSubscriptionRequest('conv_a', '继续上次那个');
  assert.equal(apiBody.includes('FAKE_PERSON_239'), false);
  assert.equal(subBody.includes('FAKE_PERSON_239'), false);
  assert.equal(apiBody.includes('FAKE_PERSON_ARCH'), false);
  assert.equal(subBody.includes('FAKE_PERSON_ARCH'), false);
  assert.equal(apiBody.includes('FAKE_PERSON_OLD'), false);
  assert.equal(subBody.includes('FAKE_PERSON_OLD'), false);
  assert.equal(apiBody.includes('FAKE_PERSON_LIVE'), true);
  assert.equal(subBody.includes('FAKE_PERSON_LIVE'), true);
});

test('runtime: group facts require explicit members for read and write', async () => {
  await resetDb();
  await db.conversations.bulkPut([
    {
      id: 'conv_group',
      title: 'G',
      currentLeafId: null,
      personaId: 'persona_a',
      personaIds: ['persona_a', 'persona_b'],
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: 'conv_private',
      title: 'P',
      currentLeafId: null,
      personaId: 'persona_a',
      createdAt: 1,
      updatedAt: 1,
    },
  ]);
  await db.memoryFacts.add({
    id: 'group1',
    personaId: 'persona_a',
    conversationId: 'conv_group',
    messageId: '',
    text: '群内虚构约定每周三开会。',
    category: 'event',
    embedding: [],
    embeddingModel: '',
    sharingScope: 'group',
    createdAt: 1,
    updatedAt: 1,
  });

  const inGroup = await retrieveFacts('persona_a', '每周三开会', {
    conversationId: 'conv_group',
    force: true,
    threshold: 0,
  });
  assert.equal(inGroup.some((r) => r.fact.id === 'group1'), true);
  const groupTools = await memoryTools({ persona: PERSONA_A, conversationId: 'conv_group' });
  const groupUpdate = groupTools.find((t) => t.def.name === 'update_memory');
  const groupWrite = await groupUpdate.handler(
    { id: 'group1', text: '群内虚构约定每周四开会。' },
    { persona: PERSONA_A, conversationId: 'conv_group' },
  );
  assert.equal(groupWrite.updated, true);

  const inPrivate = await retrieveFacts('persona_a', '每周四开会', {
    conversationId: 'conv_private',
    force: true,
    threshold: 0,
  });
  assert.equal(inPrivate.some((r) => r.fact.id === 'group1'), false);
  const privateCtx = await buildMemoryTurnContext({
    persona: PERSONA_A,
    conversationId: 'conv_private',
    query: '我们上次约定了什么？',
    recentTurns: ['我们上次约定了什么？'],
  });
  assert.equal(privateCtx.dynamicBlock.includes('每周四开会'), false);
  const privateTools = await memoryTools({ persona: PERSONA_A, conversationId: 'conv_private' });
  const privateUpdate = privateTools.find((t) => t.def.name === 'update_memory');
  const privateWrite = await privateUpdate.handler(
    { id: 'group1', text: '私聊里被改掉' },
    { persona: PERSONA_A, conversationId: 'conv_private' },
  );
  assert.equal(privateWrite.updated, false);
  const row = await db.memoryFacts.get('group1');
  assert.equal(row.text, '群内虚构约定每周四开会。');
});

test('runtime: confidence decay never raises scores and skips pinned rows', async () => {
  await resetDb();
  const old = Date.now() - 200 * 24 * 3600 * 1000;
  await db.memoryFacts.bulkAdd([
    {
      id: 'low1',
      personaId: 'persona_a',
      conversationId: 'conv_a',
      messageId: '',
      text: '用户喜欢虚构低置信茶。',
      category: 'preference',
      embedding: [],
      embeddingModel: '',
      layer: 'semantic',
      confidence: 0.3,
      createdAt: old,
      updatedAt: old,
    },
    {
      id: 'pin1',
      personaId: 'persona_a',
      conversationId: 'conv_a',
      messageId: '',
      text: '用户喜欢虚构置顶茶。',
      category: 'preference',
      embedding: [],
      embeddingModel: '',
      layer: 'semantic',
      confidence: 0.7,
      pinned: true,
      createdAt: old,
      updatedAt: old,
    },
  ]);
  await maintainOnce();
  const lowOnce = await db.memoryFacts.get('low1');
  const pinOnce = await db.memoryFacts.get('pin1');
  await maintainOnce();
  const lowTwice = await db.memoryFacts.get('low1');
  assert.equal(lowOnce.confidence, 0.3);
  assert.equal(lowTwice.confidence, 0.3);
  assert.equal(pinOnce.confidence, 0.7);
});

async function seedExtractJob(id = 'extract_slow') {
  const user = msg({ id: `${id}_u`, role: 'user', content: '我喜欢桂花糕' });
  const assistant = msg({ id: `${id}_a`, role: 'assistant', content: '好' });
  await db.messages.bulkPut([user, assistant]);
  await enqueueMemoryJob({
    kind: 'extract',
    idempotencyKey: `extract:${user.id}`,
    payload: {
      personaId: 'persona_a',
      conversationId: 'conv_a',
      userMessageId: user.id,
      assistantMessageId: assistant.id,
    },
  });
  return { user, assistant };
}

async function waitUntil(pred, label) {
  const started = Date.now();
  while (Date.now() - started < 2000) {
    if (await pred()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timeout waiting for ${label}`);
}

test('runtime: slow extract keeps its lease so a peer pump does not reclaim it', async () => {
  await resetDb();
  let now = Date.now();
  setMemoryQueueClock(() => now);
  await seedExtractJob('slow');
  let extractCalls = 0;
  let release;
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  setMemoryQueueExtractRunner(async () => {
    extractCalls += 1;
    await blocked;
    return { added: 0 };
  });

  const firstPump = pumpMemoryQueue();
  await waitUntil(async () => {
    const job = await db.memoryJobs.where('idempotencyKey').equals('extract:slow_u').first();
    return job?.status === 'running';
  }, 'first claim');

  now += 121_000;
  await renewActiveLeases();
  await pumpMemoryQueuePeer();
  const during = await db.memoryJobs.where('idempotencyKey').equals('extract:slow_u').first();
  assert.equal(during.status, 'running');
  assert.equal(during.attempts, 1);
  assert.equal(extractCalls, 1);

  release();
  await firstPump;
  const done = await db.memoryJobs.where('idempotencyKey').equals('extract:slow_u').first();
  assert.equal(done.status, 'done');
  assert.equal(extractCalls, 1);
});

test('runtime: crashed running extract is reclaimed after the lease expires', async () => {
  await resetDb();
  let now = Date.now();
  setMemoryQueueClock(() => now);
  await seedExtractJob('crash');
  let extractCalls = 0;
  let release;
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  setMemoryQueueExtractRunner(async () => {
    extractCalls += 1;
    if (extractCalls === 1) await blocked;
    return { added: 0 };
  });

  const firstPump = pumpMemoryQueue();
  await waitUntil(async () => {
    const job = await db.memoryJobs.where('idempotencyKey').equals('extract:crash_u').first();
    return job?.status === 'running';
  }, 'crash claim');

  abandonMemoryQueueClaimsForTests();
  now += 121_000;
  await pumpMemoryQueuePeer();
  const recovered = await db.memoryJobs.where('idempotencyKey').equals('extract:crash_u').first();
  assert.equal(recovered.status, 'done');
  assert.equal(extractCalls, 2);

  release();
  await firstPump;
});

test('runtime: late finisher cannot overwrite a newer claim', async () => {
  await resetDb();
  let now = Date.now();
  setMemoryQueueClock(() => now);
  await seedExtractJob('late');
  let extractCalls = 0;
  let release;
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  setMemoryQueueExtractRunner(async () => {
    extractCalls += 1;
    if (extractCalls === 1) await blocked;
    return { added: 0 };
  });

  const firstPump = pumpMemoryQueue();
  await waitUntil(async () => {
    const job = await db.memoryJobs.where('idempotencyKey').equals('extract:late_u').first();
    return job?.status === 'running';
  }, 'late claim');
  const firstToken = (await db.memoryJobs.where('idempotencyKey').equals('extract:late_u').first()).claimToken;

  abandonMemoryQueueClaimsForTests();
  now += 121_000;
  await pumpMemoryQueuePeer();
  const afterPeer = await db.memoryJobs.where('idempotencyKey').equals('extract:late_u').first();
  assert.equal(afterPeer.status, 'done');
  assert.notEqual(afterPeer.claimToken, firstToken);

  release();
  await firstPump;
  const finalJob = await db.memoryJobs.where('idempotencyKey').equals('extract:late_u').first();
  assert.equal(finalJob.status, 'done');
  assert.equal(finalJob.claimToken, afterPeer.claimToken);
  assert.equal(finalJob.attempts, 2);
});
