/**
 * Send / edit / regenerate share one stream UI and one stop-button controller.
 * Run: node --experimental-strip-types scripts/test-chat-stream-turn.mjs
 */
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatStorageError } from '../src/lib/storage-guards.ts';
import {
  beginChatStream,
  finishChatStreamTurn,
  hasActiveChatStream,
  isCurrentChatStream,
} from '../src/lib/stream-activity.ts';

globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

const { createStreamUiBatcher } = await import('../src/lib/stream-ui.ts');

const chatSrc = readFileSync(
  new URL('../src/pages/Chat.tsx', import.meta.url),
  'utf8',
);

function sliceFn(src, start, end) {
  const i = src.indexOf(start);
  const j = src.indexOf(end, i + start.length);
  if (i < 0 || j < 0) throw new Error(`missing ${start} .. ${end}`);
  return src.slice(i, j);
}

function makeUi() {
  const state = { id: null, text: '', thinking: '' };
  const ui = createStreamUiBatcher({
    setStreamingId: (id) => {
      state.id = id;
    },
    setStreamingText: (text) => {
      state.text = text;
    },
    setStreamingThinking: (thinking) => {
      state.thinking = thinking;
    },
  });
  return { state, ui };
}

describe('handleSend handoff read failure', () => {
  it('keeps getSelectedJobIds inside the try that already follows beginChatStream', () => {
    const send = sliceFn(chatSrc, 'async function handleSend', 'function handleAbort');
    const beginAt = send.indexOf('beginChatStream()');
    const tryAt = send.indexOf('try {');
    const readAt = send.indexOf('await getSelectedJobIds(conv.id)');
    const catchAt = send.indexOf('} catch (');
    const finallyAt = send.lastIndexOf('finally');
    assert.ok(beginAt !== -1 && beginAt < tryAt, 'stream starts before the try');
    assert.equal(send.slice(0, tryAt).includes('getSelectedJobIds'), false);
    assert.ok(tryAt < readAt && readAt < catchAt, 'handoff read is inside the try');
    assert.match(send.slice(catchAt, finallyAt), /发送失败/);
    assert.match(send.slice(catchAt, finallyAt), /formatStorageError/);
    assert.match(send.slice(catchAt, finallyAt), /alert\(/);
    assert.match(send.slice(finallyAt), /finishChatStreamTurn\(/);
    assert.doesNotMatch(send.slice(finallyAt), /streamUi\.reset\(\);/);
    assert.doesNotMatch(send, /abortRef\.current = null/);
  });

  it('shows send failure, ends the turn, and allows a resend when the read throws', async () => {
    const { state, ui } = makeUi();
    const abortRef = { current: null };
    const controller = new AbortController();
    abortRef.current = controller;
    beginChatStream();
    ui.beginTurn();

    let shown = '';
    let sent = false;
    async function readHandoff() {
      throw new Error('交接任务读取失败');
    }
    try {
      // Same catch as handleSend: getSelectedJobIds rejecting lands here.
      const handoffIds = await readHandoff();
      sent = true;
      void handoffIds;
    } catch (err) {
      shown = formatStorageError(err);
    } finally {
      finishChatStreamTurn({
        controller,
        abortRef,
        resetUi: () => ui.reset(),
      });
    }

    assert.equal(sent, false);
    assert.match(shown, /交接任务读取失败/);
    assert.equal(hasActiveChatStream(), false);
    assert.equal(abortRef.current, null);
    assert.equal(state.id, null);
    assert.equal(state.text, '');

    const retry = new AbortController();
    abortRef.current = retry;
    beginChatStream();
    let retried = false;
    try {
      const handoffIds = await Promise.resolve(['job-1']);
      retried = handoffIds[0] === 'job-1';
    } finally {
      finishChatStreamTurn({
        controller: retry,
        abortRef,
        resetUi: () => ui.reset(),
      });
    }
    assert.equal(retried, true);
    assert.equal(hasActiveChatStream(), false);
    assert.equal(abortRef.current, null);
  });
});

describe('superseded stream finish', () => {
  it('edit, regenerate, and send all finish through the owner check', () => {
    const send = sliceFn(chatSrc, 'async function handleSend', 'function handleAbort');
    const edit = sliceFn(
      chatSrc,
      'async function handleEdit',
      'async function handleRegenerate',
    );
    const regen = sliceFn(
      chatSrc,
      'async function handleRegenerate',
      'async function handleSwitchSibling',
    );
    for (const fn of [send, edit, regen]) {
      assert.match(fn, /beginChatStream\(\)/);
      assert.match(fn, /finishChatStreamTurn\(/);
      assert.match(fn, /isCurrentChatStream\(controller, abortRef\)/);
      assert.doesNotMatch(fn, /abortRef\.current = null/);
      const finallyAt = fn.lastIndexOf('finally');
      assert.match(fn.slice(finallyAt), /finishChatStreamTurn\(/);
      assert.doesNotMatch(fn.slice(finallyAt), /streamUi\.reset\(\);/);
    }
    assert.match(chatSrc, /function handleAbort\(\) \{[^}]*abortRef\.current\?\.abort\(\)/);
  });

  it('keeps B’s text, generating state, and stop button when A finishes late', () => {
    const { state, ui } = makeUi();
    const abortRef = { current: null };

    // A is generating.
    const controllerA = new AbortController();
    abortRef.current = controllerA;
    beginChatStream();
    ui.beginTurn();
    ui.appendText('a-msg', '旧回复');
    ui.flushNow();
    assert.equal(state.text, '旧回复');
    assert.equal(state.id, 'a-msg');

    // Edit starts B. B has already painted a few characters.
    abortRef.current.abort();
    const controllerB = new AbortController();
    abortRef.current = controllerB;
    beginChatStream();
    ui.beginTurn();
    ui.appendText('b-msg', '你好');
    ui.flushNow();
    assert.equal(state.text, '你好');
    assert.equal(state.id, 'b-msg');
    assert.equal(controllerA.signal.aborted, true);

    // A late delta from the old reply must not append onto B.
    if (isCurrentChatStream(controllerA, abortRef)) {
      ui.appendText('a-msg', '不该出现');
    }
    ui.flushNow();
    assert.equal(state.text, '你好');

    // A’s send resolves (abort is swallowed) and then its finally runs.
    if (isCurrentChatStream(controllerA, abortRef)) {
      ui.flushNow();
      ui.reset();
    }
    finishChatStreamTurn({
      controller: controllerA,
      abortRef,
      resetUi: () => ui.reset(),
    });

    assert.equal(state.text, '你好');
    assert.equal(state.id, 'b-msg');
    assert.equal(hasActiveChatStream(), true);
    assert.equal(abortRef.current, controllerB);
    assert.equal(controllerB.signal.aborted, false);

    // Stop still targets B, and does not clear B’s bubble by itself.
    abortRef.current.abort();
    assert.equal(controllerB.signal.aborted, true);
    assert.equal(state.text, '你好');
    assert.equal(state.id, 'b-msg');
    assert.equal(abortRef.current, controllerB);

    // B’s own finally is what ends B.
    finishChatStreamTurn({
      controller: controllerB,
      abortRef,
      resetUi: () => ui.reset(),
    });
    assert.equal(hasActiveChatStream(), false);
    assert.equal(abortRef.current, null);
    assert.equal(state.id, null);
    assert.equal(state.text, '');
  });
});
