/**
 * Micro-bench: unbatched vs rAF-batched streaming state updates.
 * Run: node --experimental-strip-types scripts/bench-stream-ui.mjs
 */
import { createStreamUiBatcher } from '../src/lib/stream-ui.ts';

globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

const N = 500;

function benchUnbatched() {
  let commits = 0;
  let text = '';
  const t0 = performance.now();
  for (let i = 0; i < N; i++) {
    text += '字';
    commits++;
  }
  const t1 = performance.now();
  return { commits, ms: t1 - t0, len: text.length };
}

async function benchBatched() {
  let commits = 0;
  let text = '';
  const batcher = createStreamUiBatcher({
    setStreamingId: () => {},
    setStreamingText: (v) => {
      text = v;
      commits++;
    },
    setStreamingThinking: () => {},
  });
  const t0 = performance.now();
  for (let i = 0; i < N; i++) {
    batcher.appendText('a', '字');
  }
  batcher.flushNow();
  const t1 = performance.now();
  // Allow any stray rAF
  await new Promise((r) => setTimeout(r, 5));
  return { commits, ms: t1 - t0, len: text.length };
}

const a = benchUnbatched();
const b = await benchBatched();
console.log(
  JSON.stringify(
    {
      deltas: N,
      unbatchedCommits: a.commits,
      batchedCommits: b.commits,
      reduction: `${(((a.commits - b.commits) / a.commits) * 100).toFixed(1)}%`,
      batchedLen: b.len,
    },
    null,
    2,
  ),
);
if (b.commits >= a.commits) {
  console.error('batcher did not reduce commits');
  process.exit(1);
}
if (b.len !== N) {
  console.error('batched text length mismatch');
  process.exit(1);
}
