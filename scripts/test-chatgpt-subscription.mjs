/**
 * ChatGPT subscription source isolation + official request shape.
 * Run: node --experimental-strip-types --test scripts/test-chatgpt-subscription.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { runSubscriptionToolLoop } from '../src/lib/chatgpt-subscription/tool-loop.ts';
import {
  conversationChatSource,
  conversationUsesSubscription,
  freezeTurnRoute,
  shouldSendViaSubscription,
  snapshotConversationRoute,
} from '../src/lib/chatgpt-subscription/source.ts';
import { createStreamInbox } from '../src/lib/chatgpt-subscription/stream-guard.ts';
import {
  assertOfficialBody,
  buildChatGptResponsesBody,
  createResponsesEventMapper,
  formatSubscriptionErrorCode,
  mapResponsesStreamEvent,
  shouldAutoRetrySubscriptionFailure,
} from '../src/lib/chatgpt-subscription/request.ts';
import {
  isSubscriptionAttachmentSupported,
  subscriptionAttachmentError,
} from '../src/lib/chatgpt-subscription/attachments.ts';
import { subscriptionMemoryTools } from '../src/lib/chatgpt-subscription/memory-tools.ts';
import { readFileSync } from 'node:fs';

test('existing and new conversations default to the original API', () => {
  assert.equal(conversationChatSource(undefined), 'api');
  assert.equal(conversationChatSource({}), 'api');
  assert.equal(conversationChatSource({ chatSource: 'api' }), 'api');
  assert.equal(conversationUsesSubscription({ chatSource: 'api' }), false);
});

test('only an explicit per-conversation switch uses ChatGPT subscription', () => {
  assert.equal(
    conversationUsesSubscription({ chatSource: 'chatgpt-subscription' }),
    true,
  );
  assert.equal(
    shouldSendViaSubscription({
      conversation: { chatSource: 'chatgpt-subscription' },
    }),
    true,
  );
});

test('background lean jobs never inherit a temporary subscription source', () => {
  assert.equal(
    shouldSendViaSubscription({
      conversation: { chatSource: 'chatgpt-subscription' },
      economy: true,
    }),
    false,
  );
});

test('switching a conversation back to API restores the original source', () => {
  const conv = { chatSource: 'chatgpt-subscription' };
  assert.equal(conversationUsesSubscription(conv), true);
  conv.chatSource = 'api';
  assert.equal(conversationChatSource(conv), 'api');
  assert.equal(shouldSendViaSubscription({ conversation: conv }), false);
});

test('Responses body follows official ChatGPT plan requirements', () => {
  const body = buildChatGptResponsesBody('gpt-6.1-sol', [
    { role: 'system', content: '你是 Rhema' },
    { role: 'user', content: 'Say exactly: Hello, world!' },
  ]);
  assert.equal(body.model, 'gpt-6.1-sol');
  assert.equal(body.store, false);
  assert.equal(body.stream, true);
  assert.equal(body.instructions, '你是 Rhema');
  assert.deepEqual(body.input, [
    {
      type: 'message',
      role: 'user',
      content: 'Say exactly: Hello, world!',
    },
  ]);
  assert.equal('temperature' in body, false);
  assert.equal('max_output_tokens' in body, false);
  assert.equal(
    body.input.some((item) => item.role === 'system'),
    false,
  );
});

test('unsupported official fields are rejected before send', () => {
  assert.throws(() =>
    assertOfficialBody({
      model: 'gpt-6.1-sol',
      input: [],
      store: false,
      stream: true,
      temperature: 0.7,
    }),
  );
});

test('subscription failures never auto-retry or fall back to API', () => {
  assert.equal(shouldAutoRetrySubscriptionFailure(), false);
  assert.match(
    formatSubscriptionErrorCode('subscription_sharing_usage_limit_exceeded'),
    /额度已用尽/,
  );
  assert.match(
    formatSubscriptionErrorCode('subscription_sharing_invalid_user'),
    /重新登录/,
  );
});

test('stream success requires response.completed mapping', () => {
  assert.deepEqual(
    mapResponsesStreamEvent({
      type: 'response.output_text.delta',
      delta: 'Hello',
    }),
    { delta: 'Hello' },
  );
  assert.deepEqual(mapResponsesStreamEvent({ type: 'response.completed' }), {
    completed: true,
  });
  const failed = mapResponsesStreamEvent({
    type: 'response.failed',
    response: {
      error: { code: 'subscription_sharing_usage_limit_exceeded' },
    },
  });
  assert.equal(failed.failed, true);
  assert.match(failed.errorMessage ?? '', /额度已用尽/);
});

test('memory extraction source still keys off extractor settings, not chatSource', () => {
  const src = readFileSync(new URL('../src/lib/memory/extract.ts', import.meta.url), 'utf8');
  assert.match(src, /extractorEndpointId/);
  assert.doesNotMatch(src, /chatSource/);
  assert.doesNotMatch(src, /chatgpt-subscription/);
});

test('consult chat stays on its own endpoint settings', () => {
  const src = readFileSync(new URL('../src/pages/ConsultChat.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /chatgpt-subscription/);
  assert.doesNotMatch(src, /chatSource/);
});

test('proactive nudge stays on the conversation API endpoint', () => {
  const src = readFileSync(new URL('../src/lib/proactive-nudge.ts', import.meta.url), 'utf8');
  assert.match(src, /conversation\.defaultEndpointId/);
  assert.match(src, /economy: true/);
  assert.doesNotMatch(src, /chatgpt-subscription/);
});

test('backup sources never mention ChatGPT OAuth tokens', () => {
  const backup = readFileSync(new URL('../src/lib/backup.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(backup, /access_token/);
  assert.doesNotMatch(backup, /refresh_token/);
  assert.doesNotMatch(backup, /wisteria_chatgpt_oauth/);
});

test('freezeTurnRoute keeps the send-time source even if conversation later switches', () => {
  const conversation = {
    chatSource: 'chatgpt-subscription',
    chatgptModel: 'gpt-6.1-sol',
  };
  const frozen = freezeTurnRoute({
    conversation,
    endpoint: { id: 'ep-api' },
    model: 'gpt-4.1',
  });
  conversation.chatSource = 'api';
  conversation.chatgptModel = 'other-model';
  assert.deepEqual(frozen, {
    viaSubscription: true,
    endpointId: 'chatgpt-subscription',
    model: 'gpt-6.1-sol',
  });
});

test('economy freeze stays on the original API even if the conversation is on subscription', () => {
  const frozen = freezeTurnRoute({
    conversation: {
      chatSource: 'chatgpt-subscription',
      chatgptModel: 'gpt-6.1-sol',
    },
    endpoint: { id: 'ep-api' },
    model: 'gpt-4.1',
    economy: true,
  });
  assert.deepEqual(frozen, {
    viaSubscription: false,
    endpointId: 'ep-api',
    model: 'gpt-4.1',
  });
});

test('streamAssistant uses the frozen route instead of re-reading conversation.chatSource', () => {
  const src = readFileSync(new URL('../src/lib/chat.ts', import.meta.url), 'utf8');
  assert.match(src, /viaSubscription: frozenViaSubscription/);
  assert.match(src, /freezeTurnRoute/);
  assert.doesNotMatch(
    src,
    /const conversationRow = convId \? await db\.conversations\.get\(convId\)/,
  );
  assert.match(src, /editUserMessage[\s\S]*freezeTurnRoute/);
  assert.match(src, /regenerateAssistant[\s\S]*freezeTurnRoute/);
});

test('text attachments send decoded content and PDFs send file_data', () => {
  const text = Buffer.from('hello rhema', 'utf8').toString('base64');
  const pdf = Buffer.from('%PDF-fake', 'utf8').toString('base64');
  const body = buildChatGptResponsesBody('gpt-6.1-sol', [
    {
      role: 'user',
      content: '看看附件',
      attachments: [
        {
          id: 'a1',
          kind: 'file',
          mimeType: 'text/plain',
          data: text,
          filename: 'note.txt',
        },
        {
          id: 'a2',
          kind: 'file',
          mimeType: 'application/pdf',
          data: pdf,
          filename: 'scan.pdf',
        },
      ],
    },
  ]);
  const content = body.input[0].content;
  assert.equal(Array.isArray(content), true);
  assert.match(JSON.stringify(content), /hello rhema/);
  assert.match(JSON.stringify(content), /"type":"input_file"/);
  assert.match(JSON.stringify(content), /scan\.pdf/);
  assert.doesNotMatch(JSON.stringify(content), /\[附件 scan\.pdf\]/);
});

test('unsupported subscription attachments are rejected before send', () => {
  const audio = {
    id: 'aud',
    kind: 'file',
    mimeType: 'audio/mpeg',
    data: 'AAAA',
    filename: 'clip.mp3',
  };
  assert.equal(isSubscriptionAttachmentSupported(audio), false);
  assert.match(subscriptionAttachmentError([audio]) ?? '', /暂不支持/);
  assert.throws(() =>
    buildChatGptResponsesBody('gpt-6.1-sol', [
      { role: 'user', content: '听这个', attachments: [audio] },
    ]),
  );
});

test('memory tools are sent through additional_tools namespaces', () => {
  const body = buildChatGptResponsesBody(
    'gpt-6.1-sol',
    [{ role: 'user', content: '记住我喜欢猫' }],
    [
      {
        name: 'remember',
        description: 'store a fact',
        parameters: { type: 'object', properties: { text: { type: 'string' } } },
      },
    ],
  );
  assert.equal('tools' in body, false);
  assert.equal(body.input[0].type, 'additional_tools');
  assert.equal(body.input[0].tools[0].type, 'namespace');
  assert.equal(body.input[0].tools[0].tools[0].name, 'remember');
});

test('subscription memory tool filter keeps only memory tools', () => {
  const tools = [
    { def: { name: 'remember' } },
    { def: { name: 'play_music' } },
    { def: { name: 'recall' } },
  ];
  assert.deepEqual(
    subscriptionMemoryTools(tools).map((t) => t.def.name),
    ['remember', 'recall'],
  );
});

test('function call stream events map to the existing tool loop ids', () => {
  const map = createResponsesEventMapper();
  assert.deepEqual(
    map({
      type: 'response.output_item.added',
      item: {
        type: 'function_call',
        id: 'fc_1',
        call_id: 'call_1',
        name: 'remember',
      },
    }),
    { toolCallStart: { id: 'call_1', name: 'remember' } },
  );
  assert.deepEqual(
    map({
      type: 'response.function_call_arguments.delta',
      item_id: 'fc_1',
      delta: '{"text":"cats"}',
    }),
    { toolCallArgsDelta: { id: 'call_1', chunk: '{"text":"cats"}' } },
  );
  assert.deepEqual(
    map({
      type: 'response.function_call_arguments.done',
      item_id: 'fc_1',
    }),
    { toolCallEnd: { id: 'call_1' } },
  );
});

test('cancel is scoped by streamId and disconnects the native connection', () => {
  const plugin = readFileSync(
    new URL(
      '../native-android-overlay/app/src/main/java/com/gingery/wisteria/plugins/ChatGptAuthPlugin.kt',
      import.meta.url,
    ),
    'utf8',
  );
  const client = readFileSync(
    new URL(
      '../native-android-overlay/app/src/main/java/com/gingery/wisteria/plugins/ChatGptResponsesClient.kt',
      import.meta.url,
    ),
    'utf8',
  );
  const js = readFileSync(
    new URL('../src/api/chatgpt-responses.ts', import.meta.url),
    'utf8',
  );
  assert.match(plugin, /ConcurrentHashMap<String, ChatGptResponsesClient\.StreamSession>/);
  assert.match(plugin, /streams\[streamId\]\?\.cancel\(\)/);
  assert.doesNotMatch(plugin, /streamCancel/);
  assert.match(client, /conn\?\.disconnect\(\)/);
  assert.match(js, /cancelResponseStream\(\{ streamId \}\)/);
  assert.match(js, /finishCancelled/);
  assert.match(js, /void run/);
  assert.match(client, /inputStream\?\.close\(\)/);
});

test('click-time snapshot keeps source and model after the conversation switches', () => {
  const live = {
    id: 'c1',
    chatSource: 'chatgpt-subscription',
    chatgptModel: 'gpt-6.1-sol',
  };
  const snapshot = snapshotConversationRoute(live);
  live.chatSource = 'api';
  live.chatgptModel = 'other';
  const route = freezeTurnRoute({
    conversation: snapshot,
    endpoint: { id: 'ep-api' },
    model: snapshot.chatgptModel,
  });
  const body = buildChatGptResponsesBody(route.model, [
    { role: 'user', content: 'hi' },
  ]);
  assert.equal(route.viaSubscription, true);
  assert.equal(route.endpointId, 'chatgpt-subscription');
  assert.equal(route.model, 'gpt-6.1-sol');
  assert.equal(body.model, route.model);
});

test('subscription failure stays on the subscription path', () => {
  const chat = readFileSync(new URL('../src/lib/chat.ts', import.meta.url), 'utf8');
  assert.match(chat, /runSubscriptionToolLoop/);
  assert.doesNotMatch(
    chat,
    /viaSubscription[\s\S]{0,400}runToolLoop/,
  );
  assert.equal(shouldAutoRetrySubscriptionFailure(), false);
});

test('stop then send next ignores the cancelled stream late events', () => {
  const first = createStreamInbox('stream-a');
  assert.equal(first.push({ streamId: 'stream-a', kind: 'event' }), true);
  first.finish();
  assert.equal(first.push({ streamId: 'stream-a', kind: 'cancelled' }), false);
  assert.equal(first.push({ streamId: 'stream-a', kind: 'event' }), false);

  const second = createStreamInbox('stream-b');
  assert.equal(second.push({ streamId: 'stream-a', kind: 'event' }), false);
  assert.equal(second.push({ streamId: 'stream-a', kind: 'done' }), false);
  assert.equal(second.push({ streamId: 'stream-b', kind: 'event' }), true);
  assert.deepEqual(
    second.accepted().map((evt) => evt.streamId),
    ['stream-b'],
  );
});

test('successful memory tool writes still skip background extraction', () => {
  const src = readFileSync(new URL('../src/lib/chat.ts', import.meta.url), 'utf8');
  assert.match(src, /memoryWriteSucceeded/);
  assert.match(src, /subscriptionMemoryTools/);
  assert.match(src, /runSubscriptionToolLoop/);
  const extract = readFileSync(
    new URL('../src/lib/memory/extract.ts', import.meta.url),
    'utf8',
  );
  assert.match(extract, /extractorEndpointId/);
  assert.doesNotMatch(extract, /chatgpt-subscription/);
});

for (const ending of ['text', 'unexpected tool', 'empty']) {
  test('after six tool rounds: ' + ending, async () => {
    let requests = 0;
    let executions = 0;
    const tool = { def: { name: 'remember' }, handler: async () => ++executions };
    const result = await runSubscriptionToolLoop({
      model: 'test', initialTurns: [], ctx: {}, tools: [tool],
      lookupTool: () => tool,
      async *stream({ tools, messages }) {
        requests++;
        if (requests === 7) {
          assert.deepEqual(tools, []);
          assert.equal(messages.at(-1).content, '6');
          if (ending === 'text') yield { type: 'delta', delta: '记好了' };
          if (ending !== 'unexpected tool') {
            yield { type: 'done' };
            return;
          }
        }
        const id = String(requests);
        yield { type: 'tool_call_start', toolCallStart: { id, name: 'remember' } };
        yield { type: 'tool_call_end', toolCallEnd: { id } };
        yield { type: 'done' };
      },
    });
    assert.equal(requests, 7);
    assert.equal(executions, 6);
    assert.equal(result.toolCalls.length, 6);
    assert.equal(result.errored, ending !== 'text');
    assert.equal(result.text, ending === 'text' ? '记好了' : '');
  });
}
