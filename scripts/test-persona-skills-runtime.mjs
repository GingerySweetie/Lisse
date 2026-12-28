/**
 * Persona skill request-path regressions with mocked API / subscription turns.
 * Run: node --experimental-strip-types --import ./scripts/register-ts-ext.mjs --test scripts/test-persona-skills-runtime.mjs
 */
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { db, saveSettings } from '../src/db/index.ts';
import {
  sendMessage,
  editUserMessage,
  regenerateAssistant,
} from '../src/lib/chat.ts';
import { exportBackup } from '../src/lib/backup.ts';
import { buildChatGptResponsesBody } from '../src/lib/chatgpt-subscription/request.ts';

const SKILL_BODY = 'SKILL_BODY_TOKEN_人格甲专用指南';
const OTHER_BODY = 'SKILL_BODY_TOKEN_人格乙不应出现';

const PERSONA_A = {
  id: 'persona_skill_a',
  name: '测试人格A',
  avatar: 'A',
  color: '#000',
  systemPrompt: 'PERSONA_A_SYSTEM',
  skills: [{
    id: 'sk_a',
    name: '指南A',
    keywords: '甲关键词',
    markdown: SKILL_BODY,
    enabled: true,
    priority: 5,
  }],
  createdAt: 1,
  updatedAt: 1,
};

const PERSONA_B = {
  id: 'persona_skill_b',
  name: '测试人格B',
  avatar: 'B',
  color: '#111',
  systemPrompt: 'PERSONA_B_SYSTEM',
  skills: [{
    id: 'sk_b',
    name: '指南B',
    keywords: '甲关键词',
    markdown: OTHER_BODY,
    enabled: true,
    priority: 5,
  }],
  createdAt: 1,
  updatedAt: 1,
};

const ENDPOINT = {
  id: 'ep_skill',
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

function messageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('');
  }
  return '';
}

function apiPrefix(body) {
  const messages = body.messages ?? [];
  return JSON.stringify(messages.slice(0, -1).map((msg) => ({
    role: msg.role,
    content: messageText(msg.content),
  })));
}

function lastApiUser(body) {
  const messages = body.messages ?? [];
  return messageText(messages.at(-1)?.content);
}

function subPrefix(body) {
  return JSON.stringify({
    instructions: body.instructions ?? '',
    input: (body.input ?? []).slice(0, -1),
  });
}

function lastSubUser(body) {
  const last = (body.input ?? []).at(-1);
  if (!last) return '';
  if (typeof last.content === 'string') return last.content;
  if (Array.isArray(last.content)) {
    return last.content.map((part) => part?.text ?? '').join('');
  }
  return JSON.stringify(last);
}

async function resetDb() {
  await db.delete();
  await db.open();
  await db.personas.bulkPut([PERSONA_A, PERSONA_B]);
  await db.endpoints.put(ENDPOINT);
  await saveSettings({
    memoryEnabled: true,
    embeddingEndpointId: null,
    embeddingModel: null,
    extractorEndpointId: null,
    extractorModel: null,
    toolsEnabled: false,
    historyTodayOnly: false,
  });
}

async function putConversation(id, personaId, extra = {}) {
  await db.conversations.put({
    id,
    title: id,
    currentLeafId: null,
    personaId,
    defaultEndpointId: ENDPOINT.id,
    defaultModel: 'fake-model',
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  });
}

function mockApiFetch(captured) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    captured.push(JSON.parse(String(init?.body ?? '{}')));
    const sse = 'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
    return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  };
  return () => {
    globalThis.fetch = originalFetch;
  };
}

function forbidFetch() {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    calls.push(args);
    throw new Error('paid or network fetch is forbidden in this test');
  };
  return {
    calls,
    restore() {
      globalThis.fetch = originalFetch;
    },
  };
}

test('persona save/reopen keeps skills isolated and backup round-trips them', async () => {
  await resetDb();
  const saved = await db.personas.get(PERSONA_A.id);
  assert.equal(saved.skills[0].markdown, SKILL_BODY);
  const other = await db.personas.get(PERSONA_B.id);
  assert.equal(other.skills[0].markdown, OTHER_BODY);

  await db.personas.put({
    ...saved,
    skills: [{ ...saved.skills[0], enabled: false, priority: 9, keywords: '新关键词' }],
    updatedAt: 2,
  });
  const reopened = await db.personas.get(PERSONA_A.id);
  assert.equal(reopened.skills[0].enabled, false);
  assert.equal(reopened.skills[0].priority, 9);
  assert.equal(reopened.skills[0].keywords, '新关键词');
  assert.equal((await db.personas.get(PERSONA_B.id)).skills[0].enabled, true);

  const bundle = await exportBackup();
  const exported = bundle.personas.find((p) => p.id === PERSONA_A.id);
  assert.equal(exported.skills[0].keywords, '新关键词');
  assert.equal(bundle.personas.find((p) => p.id === PERSONA_B.id).skills[0].markdown, OTHER_BODY);
});

test('API send/edit/regenerate inject skills after BP prefix without rewriting messages or memory', async () => {
  await resetDb();
  await putConversation('conv_api', PERSONA_A.id);
  const captured = [];
  const restore = mockApiFetch(captured);
  try {
    const first = await sendMessage({
      conversation: await db.conversations.get('conv_api'),
      endpoint: ENDPOINT,
      model: 'fake-model',
      userText: '请按甲关键词回答',
      persona: PERSONA_A,
    });
    assert.equal(captured.length, 1);
    const firstBody = captured[0];
    assert.equal(apiPrefix(firstBody).includes(SKILL_BODY), false);
    assert.equal(JSON.stringify(firstBody.messages[0]).includes(SKILL_BODY), false);
    assert.match(lastApiUser(firstBody), /gateway_volatile_context/);
    assert.equal(JSON.stringify(firstBody).split(SKILL_BODY).length - 1, 1);
    assert.equal(first.userMessage.content, '请按甲关键词回答');
    assert.deepEqual(first.assistantMessage.appliedSkills, ['指南A · 当前消息']);
    assert.equal(first.assistantMessage.content.includes(SKILL_BODY), false);
    assert.equal((await db.messages.get(first.userMessage.id)).content.includes(SKILL_BODY), false);

    const second = await sendMessage({
      conversation: await db.conversations.get('conv_api'),
      endpoint: ENDPOINT,
      model: 'fake-model',
      userText: '继续聊甲关键词',
      persona: PERSONA_A,
    });
    assert.equal(captured.length, 2);
    const secondBody = captured[1];
    assert.equal(JSON.stringify(secondBody.messages[0]).includes('PERSONA_A_SYSTEM'), true);
    assert.equal(JSON.stringify(secondBody.messages[0]).includes(SKILL_BODY), false);
    const historyUsers = (secondBody.messages ?? [])
      .slice(0, -1)
      .filter((msg) => msg.role === 'user')
      .map((msg) => messageText(msg.content));
    assert.equal(historyUsers.some((text) => text.includes(SKILL_BODY)), false);
    assert.equal(historyUsers.some((text) => text.includes('请按甲关键词回答')), true);
    assert.equal(lastApiUser(secondBody).includes(SKILL_BODY), true);
    assert.equal(JSON.stringify(secondBody).split(SKILL_BODY).length - 1, 1);

    const edited = await editUserMessage({
      conversation: await db.conversations.get('conv_api'),
      message: second.userMessage,
      newText: '/skill 指南A\n改写后的问题',
      endpoint: ENDPOINT,
      model: 'fake-model',
      persona: PERSONA_A,
    });
    assert.equal(captured.length, 3);
    const editBody = captured[2];
    assert.equal(JSON.stringify(editBody.messages[0]).includes(SKILL_BODY), false);
    assert.equal(lastApiUser(editBody).includes(SKILL_BODY), true);
    assert.equal(JSON.stringify(editBody).split(SKILL_BODY).length - 1, 1);
    assert.deepEqual((await db.messages.get(edited.newAssistant.id)).appliedSkills, ['指南A · 手动']);
    assert.equal(edited.newUser.content, '/skill 指南A\n改写后的问题');
    assert.equal((await db.messages.get(edited.newUser.id)).content.includes(SKILL_BODY), false);

    const regenerated = await regenerateAssistant({
      conversation: await db.conversations.get('conv_api'),
      message: edited.newAssistant,
      endpoint: ENDPOINT,
      model: 'fake-model',
      persona: PERSONA_A,
    });
    assert.equal(captured.length, 4);
    const regenBody = captured[3];
    assert.equal(JSON.stringify(regenBody.messages[0]).includes(SKILL_BODY), false);
    assert.equal(lastApiUser(regenBody).includes(SKILL_BODY), true);
    assert.equal(JSON.stringify(regenBody).split(SKILL_BODY).length - 1, 1);
    assert.deepEqual((await db.messages.get(regenerated.id)).appliedSkills, ['指南A · 手动']);
  } finally {
    restore();
  }

  await new Promise((resolve) => setTimeout(resolve, 80));
  const facts = await db.memoryFacts.toArray();
  assert.equal(facts.some((fact) => String(fact.text ?? '').includes(SKILL_BODY)), false);
  const storedMessages = await db.messages.toArray();
  assert.equal(storedMessages.some((msg) => msg.role === 'user' && msg.content.includes(SKILL_BODY)), false);
});

test('API persona isolation and disable/manual trigger', async () => {
  await resetDb();
  await putConversation('conv_iso_a', PERSONA_A.id);
  await putConversation('conv_iso_b', PERSONA_B.id);
  const captured = [];
  const restore = mockApiFetch(captured);
  try {
    await sendMessage({
      conversation: await db.conversations.get('conv_iso_a'),
      endpoint: ENDPOINT,
      model: 'fake-model',
      userText: '甲关键词',
      persona: PERSONA_A,
    });
    await sendMessage({
      conversation: await db.conversations.get('conv_iso_b'),
      endpoint: ENDPOINT,
      model: 'fake-model',
      userText: '甲关键词',
      persona: PERSONA_B,
    });
    assert.equal(JSON.stringify(captured[0]).includes(SKILL_BODY), true);
    assert.equal(JSON.stringify(captured[0]).includes(OTHER_BODY), false);
    assert.equal(JSON.stringify(captured[1]).includes(OTHER_BODY), true);
    assert.equal(JSON.stringify(captured[1]).includes(SKILL_BODY), false);

    const disabled = {
      ...PERSONA_A,
      skills: [{ ...PERSONA_A.skills[0], enabled: false }],
    };
    const disabledSend = await sendMessage({
      conversation: await db.conversations.get('conv_iso_a'),
      endpoint: ENDPOINT,
      model: 'fake-model',
      userText: '再次甲关键词',
      persona: disabled,
    });
    assert.equal(JSON.stringify(captured[2]).includes(SKILL_BODY), false);
    assert.equal(disabledSend.assistantMessage.appliedSkills, undefined);

    const manual = await sendMessage({
      conversation: await db.conversations.get('conv_iso_a'),
      endpoint: ENDPOINT,
      model: 'fake-model',
      userText: '/skill 指南A\n手动触发',
      persona: PERSONA_A,
    });
    assert.equal(JSON.stringify(captured[3]).includes(SKILL_BODY), true);
    assert.deepEqual(manual.assistantMessage.appliedSkills, ['指南A · 手动']);
    assert.equal(captured.length, 4);
  } finally {
    restore();
  }
});

test('subscription send/edit/regenerate builds one final request with stable prefix', async () => {
  await resetDb();
  await putConversation('conv_sub', PERSONA_A.id, {
    chatSource: 'chatgpt-subscription',
    chatgptModel: 'gpt-test',
  });
  const capturedBodies = [];
  const fetchGuard = forbidFetch();

  async function runTurn(runner) {
    let turns = [];
    let captures = 0;
    const result = await runner((next) => {
      captures += 1;
      turns = next;
    });
    assert.equal(captures, 1);
    capturedBodies.push(buildChatGptResponsesBody('gpt-test', turns));
    return result;
  }

  try {
    const conversation = await db.conversations.get('conv_sub');
    const sent = await runTurn((captureTurns) => sendMessage({
      conversation,
      endpoint: ENDPOINT,
      model: 'gpt-test',
      userText: '请按甲关键词回答',
      persona: PERSONA_A,
      captureTurns,
    }));
    assert.equal(fetchGuard.calls.length, 0);
    const firstBody = capturedBodies[0];
    assert.equal((firstBody.instructions ?? '').includes(SKILL_BODY), false);
    assert.equal((firstBody.instructions ?? '').includes('PERSONA_A_SYSTEM'), true);
    assert.equal(lastSubUser(firstBody).includes(SKILL_BODY), true);
    assert.match(lastSubUser(firstBody), /gateway_volatile_context/);
    assert.equal(JSON.stringify(firstBody).split(SKILL_BODY).length - 1, 1);
    assert.equal(sent.userMessage.content, '请按甲关键词回答');
    assert.deepEqual(sent.assistantMessage.appliedSkills, ['指南A · 当前消息']);
    assert.equal((await db.messages.get(sent.userMessage.id)).content.includes(SKILL_BODY), false);
    const firstPrefix = subPrefix(firstBody);

    const second = await runTurn(async (captureTurns) => sendMessage({
      conversation: await db.conversations.get('conv_sub'),
      endpoint: ENDPOINT,
      model: 'gpt-test',
      userText: '继续聊甲关键词',
      persona: PERSONA_A,
      captureTurns,
    }));
    const secondBody = capturedBodies[1];
    assert.equal((secondBody.instructions ?? '').includes(SKILL_BODY), false);
    assert.equal((secondBody.instructions ?? '') === (firstBody.instructions ?? ''), true);
    const historyUsers = (secondBody.input ?? [])
      .slice(0, -1)
      .filter((item) => item.role === 'user')
      .map((item) => (typeof item.content === 'string' ? item.content : JSON.stringify(item.content)));
    assert.equal(historyUsers.some((text) => text.includes(SKILL_BODY)), false);
    assert.equal(lastSubUser(secondBody).includes(SKILL_BODY), true);
    assert.equal(JSON.stringify(secondBody).split(SKILL_BODY).length - 1, 1);
    assert.equal(firstPrefix.includes(SKILL_BODY), false);

    const edited = await runTurn(async (captureTurns) => editUserMessage({
      conversation: await db.conversations.get('conv_sub'),
      message: second.userMessage,
      newText: '/skill 指南A\n改写后的问题',
      endpoint: ENDPOINT,
      model: 'gpt-test',
      persona: PERSONA_A,
      captureTurns,
    }));
    const editBody = capturedBodies[2];
    assert.equal((editBody.instructions ?? '').includes(SKILL_BODY), false);
    assert.equal(lastSubUser(editBody).includes(SKILL_BODY), true);
    assert.equal(JSON.stringify(editBody).split(SKILL_BODY).length - 1, 1);
    assert.deepEqual((await db.messages.get(edited.newAssistant.id)).appliedSkills, ['指南A · 手动']);
    assert.equal(edited.newUser.content.includes(SKILL_BODY), false);

    const regenerated = await runTurn(async (captureTurns) => regenerateAssistant({
      conversation: await db.conversations.get('conv_sub'),
      message: edited.newAssistant,
      endpoint: ENDPOINT,
      model: 'gpt-test',
      persona: PERSONA_A,
      captureTurns,
    }));
    const regenBody = capturedBodies[3];
    assert.equal((regenBody.instructions ?? '').includes(SKILL_BODY), false);
    assert.equal(lastSubUser(regenBody).includes(SKILL_BODY), true);
    assert.equal(JSON.stringify(regenBody).split(SKILL_BODY).length - 1, 1);
    assert.deepEqual((await db.messages.get(regenerated.id)).appliedSkills, ['指南A · 手动']);
    assert.equal(capturedBodies.length, 4);
    assert.equal(fetchGuard.calls.length, 0);
  } finally {
    fetchGuard.restore();
  }

  await new Promise((resolve) => setTimeout(resolve, 80));
  const facts = await db.memoryFacts.toArray();
  assert.equal(facts.some((fact) => String(fact.text ?? '').includes(SKILL_BODY)), false);
});
