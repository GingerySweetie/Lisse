/**
 * Group-chat relay regressions: parent chain, per-speaker context,
 * refresh visibility, abort/error/branch-switch/resend, and endpoint routing.
 * Run: node --experimental-strip-types --import ./scripts/register-ts-ext.mjs --test scripts/test-group-relay.mjs
 */
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { db, saveSettings } from '../src/db/index.ts';
import { sendMessage, switchSibling } from '../src/lib/chat.ts';
import { getActiveBranchFromMessages } from '../src/lib/branch.ts';
import {
  otherGroupSpeakers,
  resolveGroupSpeakerRoute,
  runGroupRelay,
} from '../src/lib/group-relay.ts';

const PERSONA_A = {
  id: 'persona_a',
  name: '阿甲',
  avatar: 'A',
  color: '#000',
  systemPrompt: 'PERSONA_A_SYSTEM',
  createdAt: 1,
  updatedAt: 1,
};
const PERSONA_B = {
  id: 'persona_b',
  name: '阿乙',
  avatar: 'B',
  color: '#111',
  systemPrompt: 'PERSONA_B_SYSTEM',
  createdAt: 1,
  updatedAt: 1,
};
const PERSONA_C = {
  id: 'persona_c',
  name: '阿丙',
  avatar: 'C',
  color: '#222',
  systemPrompt: 'PERSONA_C_SYSTEM',
  createdAt: 1,
  updatedAt: 1,
};
const PERSONAS = [PERSONA_A, PERSONA_B, PERSONA_C];

const ENDPOINT_A = {
  id: 'ep_a',
  name: 'service-a',
  baseUrl: 'https://service-a.test/v1',
  apiKey: 'key-a',
  format: 'openai',
  chatModels: ['model-a'],
  embeddingModels: [],
  authStyle: 'bearer',
  createdAt: 1,
  updatedAt: 1,
};
const ENDPOINT_B = {
  id: 'ep_b',
  name: 'service-b',
  baseUrl: 'https://service-b.test/v1',
  apiKey: 'key-b',
  format: 'openai',
  chatModels: ['model-b'],
  embeddingModels: [],
  authStyle: 'bearer',
  createdAt: 1,
  updatedAt: 1,
};
const ENDPOINT_C = {
  id: 'ep_c',
  name: 'service-c',
  baseUrl: 'https://service-c.test/v1',
  apiKey: 'key-c',
  format: 'openai',
  chatModels: ['model-c'],
  embeddingModels: [],
  authStyle: 'bearer',
  createdAt: 1,
  updatedAt: 1,
};
const ENDPOINTS = [ENDPOINT_A, ENDPOINT_B, ENDPOINT_C];

function sse(text) {
  return new Response(
    `data: {"choices":[{"delta":{"content":${JSON.stringify(text)}},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n`,
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

function messageText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : part?.text ?? '')).join('');
  }
  return '';
}

function requestBlob(body) {
  return JSON.stringify(body.messages ?? body);
}

async function resetDb() {
  await db.delete();
  await db.open();
  await db.personas.bulkPut(PERSONAS);
  await db.endpoints.bulkPut(ENDPOINTS);
  await saveSettings({
    memoryEnabled: false,
    toolsEnabled: false,
    historyTodayOnly: false,
    workshopHandoffEnabled: false,
  });
}

async function putGroupConversation(id, extra = {}) {
  await db.conversations.put({
    id,
    title: id,
    currentLeafId: null,
    personaId: PERSONA_A.id,
    personaIds: [PERSONA_A.id, PERSONA_B.id, PERSONA_C.id],
    personaModels: {
      [PERSONA_A.id]: { endpointId: ENDPOINT_A.id, model: 'model-a' },
      [PERSONA_B.id]: { endpointId: ENDPOINT_B.id, model: 'model-b' },
      [PERSONA_C.id]: { endpointId: ENDPOINT_C.id, model: 'model-c' },
    },
    defaultEndpointId: ENDPOINT_A.id,
    defaultModel: 'model-a',
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  });
}

function installFetch(handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body ?? '{}'));
    const call = {
      url: String(url),
      body,
      model: body.model,
      signal: init?.signal,
    };
    calls.push(call);
    return handler(call, calls);
  };
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

function defaultReply(call, calls) {
  const n = calls.length;
  const who =
    call.model === 'model-a' ? 'A' : call.model === 'model-b' ? 'B' : 'C';
  return sse(`${who}${n}`);
}

async function loadVisible(conversationId) {
  const conversation = await db.conversations.get(conversationId);
  const messages = await db.messages
    .where({ conversationId })
    .sortBy('createdAt');
  return {
    conversation,
    messages,
    branch: getActiveBranchFromMessages(conversation, messages),
  };
}

function assertLinearChain(branch, conversation) {
  assert.ok(branch.length > 0);
  assert.equal(branch[0].parentId, null);
  for (let i = 1; i < branch.length; i++) {
    assert.equal(branch[i].parentId, branch[i - 1].id);
    assert.equal(branch[i - 1].activeChildId, branch[i].id);
  }
  assert.equal(conversation.currentLeafId, branch.at(-1).id);
}

async function simulateGroupSend({
  conversationId,
  text,
  signal,
  endpoints = ENDPOINTS,
}) {
  const stale = await db.conversations.get(conversationId);
  const firstRoute = resolveGroupSpeakerRoute({
    conversation: stale,
    speakerId: PERSONA_A.id,
    speakerName: PERSONA_A.name,
    endpoints,
    fallbackEndpoint: ENDPOINT_A,
    fallbackModel: 'model-a',
  });
  const firstTurn = await sendMessage({
    conversation: stale,
    endpoint: firstRoute.endpoint,
    model: firstRoute.model,
    userText: text,
    persona: PERSONA_A,
    groupOthers: [PERSONA_B, PERSONA_C],
    signal,
  });
  const relay = signal?.aborted
    ? { replies: [], stoppedReason: 'aborted' }
    : await runGroupRelay({
        conversation: stale,
        firstAssistant: firstTurn.assistantMessage,
        speakers: otherGroupSpeakers(
          PERSONAS,
          stale.personaIds,
          PERSONA_A.id,
        ),
        personas: PERSONAS,
        endpoints,
        fallbackEndpoint: firstRoute.endpoint,
        fallbackModel: firstRoute.model,
        signal,
      });
  return { stale, firstTurn, relay };
}

test('empty group history chains three speakers onto one visible branch', async () => {
  await resetDb();
  await putGroupConversation('conv_empty');
  const fetchMock = installFetch(defaultReply);
  try {
    const staleBefore = await db.conversations.get('conv_empty');
    assert.equal(staleBefore.currentLeafId, null);

    const { firstTurn, relay } = await simulateGroupSend({
      conversationId: 'conv_empty',
      text: '空群第一句',
    });

    assert.equal(fetchMock.calls.length, 3);
    assert.equal(relay.replies.length, 2);
    assert.equal(firstTurn.assistantMessage.parentId, firstTurn.userMessage.id);
    assert.equal(relay.replies[0].parentId, firstTurn.assistantMessage.id);
    assert.equal(relay.replies[1].parentId, relay.replies[0].id);

    const firstBlob = requestBlob(fetchMock.calls[0].body);
    const secondBlob = requestBlob(fetchMock.calls[1].body);
    const thirdBlob = requestBlob(fetchMock.calls[2].body);
    assert.equal(firstBlob.includes('空群第一句'), true);
    assert.equal(secondBlob.includes('空群第一句'), true);
    assert.equal(secondBlob.includes(firstTurn.assistantMessage.content), true);
    assert.equal(thirdBlob.includes('空群第一句'), true);
    assert.equal(thirdBlob.includes(firstTurn.assistantMessage.content), true);
    assert.equal(thirdBlob.includes(relay.replies[0].content), true);
    assert.match(secondBlob, /\[阿甲\]/);
    assert.match(thirdBlob, /\[阿甲\]/);
    assert.match(thirdBlob, /\[阿乙\]/);

    assert.equal(fetchMock.calls[0].url.startsWith(ENDPOINT_A.baseUrl), true);
    assert.equal(fetchMock.calls[1].url.startsWith(ENDPOINT_B.baseUrl), true);
    assert.equal(fetchMock.calls[2].url.startsWith(ENDPOINT_C.baseUrl), true);
    assert.equal(fetchMock.calls[0].model, 'model-a');
    assert.equal(fetchMock.calls[1].model, 'model-b');
    assert.equal(fetchMock.calls[2].model, 'model-c');

    const visible = await loadVisible('conv_empty');
    assert.deepEqual(
      visible.branch.map((m) => m.role),
      ['user', 'assistant', 'assistant', 'assistant'],
    );
    assert.deepEqual(
      visible.branch.filter((m) => m.role === 'assistant').map((m) => m.personaId),
      [PERSONA_A.id, PERSONA_B.id, PERSONA_C.id],
    );
    assertLinearChain(visible.branch, visible.conversation);
    assert.equal(
      visible.branch.every((m) => visible.messages.some((row) => row.id === m.id)),
      true,
    );
    assert.equal(visible.branch.some((m) => m.content === '空群第一句'), true);
    assert.equal(
      visible.branch.some((m) => m.content === firstTurn.assistantMessage.content),
      true,
    );
  } finally {
    fetchMock.restore();
  }
});

test('existing branch keeps the active path and does not attach to a sibling', async () => {
  await resetDb();
  const now = Date.now();
  await putGroupConversation('conv_branch', { currentLeafId: 'b_active' });
  await db.messages.bulkPut([
    {
      id: 'u0',
      conversationId: 'conv_branch',
      parentId: null,
      role: 'user',
      content: '旧用户',
      status: 'done',
      activeChildId: 'a0',
      createdAt: now,
    },
    {
      id: 'a0',
      conversationId: 'conv_branch',
      parentId: 'u0',
      role: 'assistant',
      content: '旧甲',
      personaId: PERSONA_A.id,
      status: 'done',
      activeChildId: 'b_active',
      createdAt: now + 1,
    },
    {
      id: 'b_active',
      conversationId: 'conv_branch',
      parentId: 'a0',
      role: 'assistant',
      content: '旧乙在当前分支',
      personaId: PERSONA_B.id,
      status: 'done',
      createdAt: now + 2,
    },
    {
      id: 'b_alt',
      conversationId: 'conv_branch',
      parentId: 'a0',
      role: 'assistant',
      content: '旧乙在旁支',
      personaId: PERSONA_B.id,
      status: 'done',
      createdAt: now + 3,
    },
  ]);

  const fetchMock = installFetch(defaultReply);
  try {
    const { firstTurn, relay } = await simulateGroupSend({
      conversationId: 'conv_branch',
      text: '接着当前分支说',
    });
    assert.equal(firstTurn.userMessage.parentId, 'b_active');
    assert.equal(relay.replies[0].parentId, firstTurn.assistantMessage.id);

    const secondBlob = requestBlob(fetchMock.calls[1].body);
    assert.equal(secondBlob.includes('旧乙在当前分支'), true);
    assert.equal(secondBlob.includes('旧乙在旁支'), false);
    assert.equal(secondBlob.includes('接着当前分支说'), true);
    assert.equal(secondBlob.includes(firstTurn.assistantMessage.content), true);

    const visible = await loadVisible('conv_branch');
    assert.equal(visible.branch.some((m) => m.id === 'b_alt'), false);
    assert.equal(visible.branch.some((m) => m.id === 'b_active'), true);
    assert.equal(visible.messages.some((m) => m.id === 'b_alt'), true);
    assertLinearChain(visible.branch, visible.conversation);
    const parent = await db.messages.get('a0');
    assert.equal(parent.activeChildId, 'b_active');
  } finally {
    fetchMock.restore();
  }
});

test('two consecutive three-speaker rounds keep context, parents, and refresh visibility', async () => {
  await resetDb();
  await putGroupConversation('conv_two');
  const fetchMock = installFetch(defaultReply);
  try {
    const round1 = await simulateGroupSend({
      conversationId: 'conv_two',
      text: '第一轮',
    });
    const after1 = await loadVisible('conv_two');
    assert.equal(after1.branch.length, 4);
    assertLinearChain(after1.branch, after1.conversation);

    const round2 = await simulateGroupSend({
      conversationId: 'conv_two',
      text: '第二轮',
    });
    assert.equal(fetchMock.calls.length, 6);
    assert.equal(round2.firstTurn.userMessage.parentId, round1.relay.replies[1].id);
    assert.equal(
      round2.relay.replies[0].parentId,
      round2.firstTurn.assistantMessage.id,
    );
    assert.equal(
      round2.relay.replies[1].parentId,
      round2.relay.replies[0].id,
    );

    const r2a = requestBlob(fetchMock.calls[3].body);
    const r2b = requestBlob(fetchMock.calls[4].body);
    const r2c = requestBlob(fetchMock.calls[5].body);
    for (const blob of [r2a, r2b, r2c]) {
      assert.equal(blob.includes('第一轮'), true);
      assert.equal(blob.includes(round1.firstTurn.assistantMessage.content), true);
      assert.equal(blob.includes(round1.relay.replies[0].content), true);
      assert.equal(blob.includes(round1.relay.replies[1].content), true);
      assert.equal(blob.includes('第二轮'), true);
    }
    assert.equal(r2b.includes(round2.firstTurn.assistantMessage.content), true);
    assert.equal(r2c.includes(round2.firstTurn.assistantMessage.content), true);
    assert.equal(r2c.includes(round2.relay.replies[0].content), true);

    const visible = await loadVisible('conv_two');
    assert.deepEqual(
      visible.branch.map((m) => m.content),
      [
        '第一轮',
        round1.firstTurn.assistantMessage.content,
        round1.relay.replies[0].content,
        round1.relay.replies[1].content,
        '第二轮',
        round2.firstTurn.assistantMessage.content,
        round2.relay.replies[0].content,
        round2.relay.replies[1].content,
      ],
    );
    assertLinearChain(visible.branch, visible.conversation);
  } finally {
    fetchMock.restore();
  }
});

test('stop during relay does not start later speakers or steal the leaf', async () => {
  await resetDb();
  await putGroupConversation('conv_stop');
  const controller = new AbortController();
  const fetchMock = installFetch(async (call, calls) => {
    if (calls.length === 2) {
      controller.abort();
      await new Promise((resolve, reject) => {
        if (call.signal?.aborted) {
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          return;
        }
        call.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        });
      });
    }
    return defaultReply(call, calls);
  });
  try {
    const { firstTurn, relay } = await simulateGroupSend({
      conversationId: 'conv_stop',
      text: '说到一半停下',
      signal: controller.signal,
    });
    assert.equal(fetchMock.calls.length, 2);
    assert.equal(
      relay.stoppedReason === 'error' || relay.stoppedReason === 'aborted',
      true,
    );
    const visible = await loadVisible('conv_stop');
    assert.equal(visible.conversation.currentLeafId, relay.replies[0].id);
    assert.equal(visible.branch.at(-1).id, relay.replies[0].id);
    assert.equal(
      visible.messages.filter((m) => m.personaId === PERSONA_C.id).length,
      0,
    );
    assert.equal(firstTurn.assistantMessage.parentId, firstTurn.userMessage.id);
  } finally {
    fetchMock.restore();
  }
});

test('first-turn error does not continue the relay', async () => {
  await resetDb();
  await putGroupConversation('conv_err');
  const fetchMock = installFetch(async () => new Response('nope', { status: 500 }));
  try {
    const { firstTurn, relay } = await simulateGroupSend({
      conversationId: 'conv_err',
      text: '第一人失败',
    });
    assert.equal(firstTurn.assistantMessage.status, 'error');
    assert.equal(fetchMock.calls.length, 1);
    assert.equal(relay.stoppedReason, 'error');
    assert.equal(relay.replies.length, 0);
    const visible = await loadVisible('conv_err');
    assert.equal(visible.conversation.currentLeafId, firstTurn.assistantMessage.id);
    assert.equal(visible.branch.length, 2);
  } finally {
    fetchMock.restore();
  }
});

test('switching branch mid-relay does not let later speakers steal the leaf', async () => {
  await resetDb();
  const now = Date.now();
  await putGroupConversation('conv_switch', { currentLeafId: 'keep_leaf' });
  await db.messages.bulkPut([
    {
      id: 'old_user',
      conversationId: 'conv_switch',
      parentId: null,
      role: 'user',
      content: '旧句',
      status: 'done',
      activeChildId: 'keep_leaf',
      createdAt: now,
    },
    {
      id: 'keep_leaf',
      conversationId: 'conv_switch',
      parentId: 'old_user',
      role: 'assistant',
      content: '当前旧回复',
      personaId: PERSONA_A.id,
      status: 'done',
      createdAt: now + 1,
    },
    {
      id: 'alt_leaf',
      conversationId: 'conv_switch',
      parentId: 'old_user',
      role: 'assistant',
      content: '旁支旧回复',
      personaId: PERSONA_A.id,
      status: 'done',
      createdAt: now + 2,
    },
  ]);

  const fetchMock = installFetch(async (call, calls) => {
    if (calls.length === 2) {
      await switchSibling({
        conversationId: 'conv_switch',
        newActiveMessageId: 'alt_leaf',
      });
    }
    return defaultReply(call, calls);
  });
  try {
    const { relay } = await simulateGroupSend({
      conversationId: 'conv_switch',
      text: '新句',
    });
    assert.equal(relay.stoppedReason, 'stale-leaf');
    const visible = await loadVisible('conv_switch');
    assert.equal(visible.conversation.currentLeafId, 'alt_leaf');
    assert.deepEqual(
      visible.branch.map((m) => m.id),
      ['old_user', 'alt_leaf'],
    );
    assert.equal(
      visible.messages.filter((m) => m.personaId === PERSONA_C.id).length,
      0,
    );
  } finally {
    fetchMock.restore();
  }
});

test('resend aborts the old relay so a late speaker cannot reclaim the leaf', async () => {
  await resetDb();
  await putGroupConversation('conv_resend');
  const firstController = new AbortController();
  let releaseSecond;
  const secondStarted = new Promise((resolve) => {
    releaseSecond = resolve;
  });
  const fetchMock = installFetch(async (call, calls) => {
    if (calls.length === 2) {
      releaseSecond();
      await new Promise((resolve, reject) => {
        if (call.signal?.aborted) {
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          return;
        }
        call.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        });
      });
    }
    return defaultReply(call, calls);
  });
  try {
    const firstSend = simulateGroupSend({
      conversationId: 'conv_resend',
      text: '先发这句',
      signal: firstController.signal,
    });
    await secondStarted;
    firstController.abort();
    const firstResult = await firstSend;
    assert.equal(firstResult.relay.stoppedReason === 'error' || firstResult.relay.stoppedReason === 'aborted', true);

    const second = await simulateGroupSend({
      conversationId: 'conv_resend',
      text: '重新发送',
    });
    const visible = await loadVisible('conv_resend');
    assert.equal(visible.branch.some((m) => m.content === '重新发送'), true);
    assert.equal(visible.conversation.currentLeafId, second.relay.replies[1].id);
    assertLinearChain(visible.branch, visible.conversation);

    const late = await runGroupRelay({
      conversation: firstResult.stale,
      firstAssistant: firstResult.firstTurn.assistantMessage,
      speakers: [PERSONA_C],
      personas: PERSONAS,
      endpoints: ENDPOINTS,
      fallbackEndpoint: ENDPOINT_A,
      fallbackModel: 'model-a',
    });
    assert.equal(late.stoppedReason, 'stale-leaf');
    const afterLate = await loadVisible('conv_resend');
    assert.equal(afterLate.conversation.currentLeafId, second.relay.replies[1].id);
  } finally {
    fetchMock.restore();
  }
});

test('missing member endpoint does not silently send to another service', async () => {
  await resetDb();
  await putGroupConversation('conv_route', {
    personaModels: {
      [PERSONA_A.id]: { endpointId: ENDPOINT_A.id, model: 'model-a' },
      [PERSONA_B.id]: { endpointId: 'ep_deleted', model: 'model-b' },
      [PERSONA_C.id]: { endpointId: ENDPOINT_C.id, model: 'model-c' },
    },
  });
  const fetchMock = installFetch(defaultReply);
  try {
    await assert.rejects(
      () =>
        simulateGroupSend({
          conversationId: 'conv_route',
          text: '乙的接口没了',
        }),
      /接口已失效/,
    );
    assert.equal(fetchMock.calls.length, 1);
    assert.equal(fetchMock.calls[0].url.startsWith(ENDPOINT_A.baseUrl), true);
    assert.equal(
      fetchMock.calls.some((call) => call.url.startsWith(ENDPOINT_B.baseUrl)),
      false,
    );
    const visible = await loadVisible('conv_route');
    assert.equal(
      visible.messages.filter((m) => m.personaId === PERSONA_B.id).length,
      0,
    );
  } finally {
    fetchMock.restore();
  }
});

test('resolveGroupSpeakerRoute refuses incomplete overrides', () => {
  assert.throws(
    () =>
      resolveGroupSpeakerRoute({
        conversation: {
          personaModels: {
            [PERSONA_B.id]: { endpointId: '', model: 'model-b' },
          },
        },
        speakerId: PERSONA_B.id,
        speakerName: PERSONA_B.name,
        endpoints: ENDPOINTS,
        fallbackEndpoint: ENDPOINT_A,
        fallbackModel: 'model-a',
      }),
    /配置不完整/,
  );
});

test('#125 stream fallback and overflow guards stay in place', () => {
  const chat = readFileSync(new URL('../src/pages/Chat.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
  assert.match(chat, /streamBodyById/);
  assert.match(chat, /if \(!m\.content\) return streamBodyById\[m\.id\]/);
  assert.match(css, /overflow-anchor:\s*none/);
  assert.match(css, /overflow:\s*clip/);
});
