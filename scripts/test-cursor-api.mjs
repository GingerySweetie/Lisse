/**
 * Smoke tests for Cursor workshop helpers (no network).
 * Run: pnpm test:cursor-api
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  explainCursorAuthError,
  isLoopbackHost,
  isStreamGoneMessage,
  isTerminalRunStatus,
  normalizeCursorApiKey,
  PROXY_BASE,
  resolveCursorApiBase,
  toGithubRepoUrl,
} from '../src/lib/workshop/cursor-api.ts';

test('toGithubRepoUrl parses owner/repo and full URLs', () => {
  assert.equal(toGithubRepoUrl('acme/payments'), 'https://github.com/acme/payments');
  assert.equal(
    toGithubRepoUrl('https://github.com/acme/payments.git'),
    'https://github.com/acme/payments',
  );
  assert.equal(toGithubRepoUrl('not a repo'), null);
  assert.equal(toGithubRepoUrl(''), null);
});

test('isTerminalRunStatus', () => {
  for (const s of ['FINISHED', 'ERROR', 'CANCELLED', 'EXPIRED']) {
    assert.equal(isTerminalRunStatus(s), true);
  }
  assert.equal(isTerminalRunStatus('RUNNING'), false);
});

test('normalizeCursorApiKey strips paste noise', () => {
  assert.equal(normalizeCursorApiKey('  cursor_abc  '), 'cursor_abc');
  assert.equal(normalizeCursorApiKey('Bearer crsr_abc'), 'crsr_abc');
  assert.equal(normalizeCursorApiKey('"cursor_abc"'), 'cursor_abc');
  assert.equal(normalizeCursorApiKey('grok_abc\n'), 'grok_abc');
});

test('explainCursorAuthError points grok_ team keys at a personal key', () => {
  const msg = explainCursorAuthError(
    401,
    'error',
    'Invalid Service Token',
    'grok_teamkey',
  );
  assert.match(msg, /grok_/);
  assert.match(msg, /Run agents/);
  assert.equal(
    explainCursorAuthError(500, 'error', 'boom', 'cursor_abc'),
    'boom',
  );
});

test('resolveCursorApiBase honors explicit override', () => {
  assert.equal(
    resolveCursorApiBase('https://example.com/proxy/'),
    'https://example.com/proxy',
  );
  assert.equal(resolveCursorApiBase(PROXY_BASE), PROXY_BASE);
});

test('isLoopbackHost recognizes localhost variants', () => {
  assert.equal(isLoopbackHost('localhost'), true);
  assert.equal(isLoopbackHost('127.0.0.1'), true);
  assert.equal(isLoopbackHost('[::1]'), true);
  assert.equal(isLoopbackHost('lisse.example.com'), false);
  assert.equal(isLoopbackHost(''), false);
});

test('PROXY_BASE is the same-origin reverse-proxy path', () => {
  assert.equal(PROXY_BASE, '/proxy/cursor');
});

test('isStreamGoneMessage detects expired / unavailable streams', () => {
  assert.equal(isStreamGoneMessage('Run stream is no longer available'), true);
  assert.equal(isStreamGoneMessage('stream_expired'), true);
  assert.equal(isStreamGoneMessage('410 Gone'), true);
  assert.equal(isStreamGoneMessage('tool failed'), false);
});
