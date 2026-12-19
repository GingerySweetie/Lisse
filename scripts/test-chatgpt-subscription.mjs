/**
 * ChatGPT subscription source isolation + official request shape.
 * Run: node --experimental-strip-types --test scripts/test-chatgpt-subscription.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  conversationChatSource,
  conversationUsesSubscription,
  shouldSendViaSubscription,
} from '../src/lib/chatgpt-subscription/source.ts';
import {
  assertOfficialBody,
  buildChatGptResponsesBody,
  formatSubscriptionErrorCode,
  mapResponsesStreamEvent,
  shouldAutoRetrySubscriptionFailure,
} from '../src/lib/chatgpt-subscription/request.ts';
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
