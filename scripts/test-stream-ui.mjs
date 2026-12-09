import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

// Node test runner has no window rAF — match browser scheduling with timers.
globalThis.requestAnimationFrame = (cb) =>
  setTimeout(() => cb(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

const { createStreamUiBatcher } = await import('../src/lib/stream-ui.ts');

describe('createStreamUiBatcher', () => {
  it('coalesces many deltas into one flush per frame', async () => {
    let id = null;
    let text = '';
    let thinking = '';
    const flushed = [];
    const batcher = createStreamUiBatcher({
      setStreamingId: (v) => {
        id = v;
      },
      setStreamingText: (v) => {
        text = v;
      },
      setStreamingThinking: (v) => {
        thinking = v;
      },
      onTextFlush: (assistantId, t) => flushed.push([assistantId, t]),
    });

    batcher.appendText('a1', 'hello');
    batcher.appendText('a1', ' ');
    batcher.appendText('a1', 'world');
    batcher.appendThinking('a1', 'hmm');

    // Before rAF: React state untouched.
    assert.equal(id, null);
    assert.equal(text, '');
    assert.equal(thinking, '');
    assert.equal(batcher.getText(), 'hello world');
    assert.equal(batcher.getThinking(), 'hmm');

    await new Promise((r) => requestAnimationFrame(r));

    assert.equal(id, 'a1');
    assert.equal(text, 'hello world');
    assert.equal(thinking, 'hmm');
    assert.deepEqual(flushed, [['a1', 'hello world']]);
  });

  it('applies transform on append', async () => {
    let text = '';
    const batcher = createStreamUiBatcher({
      setStreamingId: () => {},
      setStreamingText: (v) => {
        text = v;
      },
      setStreamingThinking: () => {},
    });
    batcher.appendText('x', 'ab', (s) => s.toUpperCase());
    batcher.appendText('x', 'cd', (s) => s.toUpperCase());
    batcher.flushNow();
    assert.equal(text, 'ABCD');
  });

  it('reset clears pending work without leaving a stale rAF write', async () => {
    let text = 'stale';
    const batcher = createStreamUiBatcher({
      setStreamingId: () => {},
      setStreamingText: (v) => {
        text = v;
      },
      setStreamingThinking: () => {},
    });
    batcher.appendText('x', 'nope');
    batcher.reset();
    assert.equal(text, '');
    await new Promise((r) => requestAnimationFrame(r));
    assert.equal(text, '');
  });
});
