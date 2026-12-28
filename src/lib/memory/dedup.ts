import type { MemoryFact } from '../../types.ts';
import { diceBigrams, normalizeMemoryText } from './normalize.ts';
import { hydrateFact } from './model.ts';
import { keywordMemoryScore } from './keyword.ts';

export type DedupKind =
  | 'exact'
  | 'paraphrase'
  | 'detail'
  | 'new'
  | 'update'
  | 'historical'
  | 'conflict'
  | 'uncertain'
  | 'correction';

export interface DedupMatch {
  kind: DedupKind;
  existing?: MemoryFact;
  score: number;
}

export function classifyAgainstExisting(
  candidate: Pick<MemoryFact, 'text' | 'subject' | 'predicate' | 'object' | 'category'>,
  existing: MemoryFact[],
): DedupMatch {
  const candNorm = normalizeMemoryText(candidate.text);
  let best: DedupMatch = { kind: 'new', score: 0 };

  for (const raw of existing) {
    const fact = hydrateFact(raw);
    const existNorm = fact.normalizedContent ?? normalizeMemoryText(fact.text);
    if (candNorm === existNorm) {
      return { kind: 'exact', existing: fact, score: 1 };
    }
    const dice = diceBigrams(candidate.text, fact.text);
    const kw = keywordMemoryScore(candidate.text, fact.text);
    const spo =
      !!candidate.subject &&
      !!candidate.predicate &&
      candidate.subject === fact.subject &&
      candidate.predicate === fact.predicate;
    const sameObject = spo && candidate.object && candidate.object === fact.object;
    const objectChanged =
      spo && candidate.object && fact.object && candidate.object !== fact.object;

    if (sameObject && dice >= 0.55) {
      return { kind: 'paraphrase', existing: fact, score: Math.max(dice, kw) };
    }
    if (objectChanged) {
      return { kind: 'update', existing: fact, score: 0.8 };
    }
    if (dice >= 0.82 || kw >= 0.92) {
      if (candidate.text.length > fact.text.length + 8) {
        best = pickBetter(best, { kind: 'detail', existing: fact, score: dice });
      } else {
        best = pickBetter(best, { kind: 'paraphrase', existing: fact, score: dice });
      }
    } else if (dice >= 0.62) {
      best = pickBetter(best, { kind: 'uncertain', existing: fact, score: dice });
    }
  }
  return best;
}

function pickBetter(a: DedupMatch, b: DedupMatch): DedupMatch {
  return b.score > a.score ? b : a;
}

export function isNearDuplicate(a: string, b: string): boolean {
  if (normalizeMemoryText(a) === normalizeMemoryText(b)) return true;
  return diceBigrams(a, b) >= 0.82;
}
