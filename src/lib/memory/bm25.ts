import { tokenizeForMemory } from './keyword.ts';

export interface Bm25Doc {
  id: string;
  text: string;
}

export function bm25Scores(query: string, docs: Bm25Doc[]): Map<string, number> {
  const qTokens = tokenizeForMemory(query);
  const scores = new Map<string, number>();
  if (qTokens.length === 0 || docs.length === 0) return scores;

  const tokenized = docs.map((d) => ({
    id: d.id,
    tokens: tokenizeForMemory(d.text),
  }));
  const N = tokenized.length;
  const avgdl =
    tokenized.reduce((s, d) => s + Math.max(1, d.tokens.length), 0) / N;
  const df = new Map<string, number>();
  for (const d of tokenized) {
    for (const t of new Set(d.tokens)) df.set(t, (df.get(t) ?? 0) + 1);
  }
  const k1 = 1.2;
  const b = 0.75;
  for (const d of tokenized) {
    const tf = new Map<string, number>();
    for (const t of d.tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    const dl = Math.max(1, d.tokens.length);
    for (const term of qTokens) {
      const f = tf.get(term) ?? 0;
      if (!f) continue;
      const n = df.get(term) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + b * (dl / avgdl))));
    }
    scores.set(d.id, score);
  }
  let max = 0;
  for (const v of scores.values()) if (v > max) max = v;
  if (max > 0) {
    for (const [k, v] of scores) scores.set(k, v / max);
  }
  return scores;
}
