import type { MemoryFact } from '../../types.ts';
import { hydrateFact, isCurrentState } from './model.ts';
import { recencyWeight } from './time.ts';
import { diceBigrams } from './normalize.ts';

export interface RankedMemory {
  fact: MemoryFact;
  score: number;
  reasons: string[];
  pinned: boolean;
}

export interface RankInput {
  fact: MemoryFact;
  keyword: number;
  bm25: number;
  vector: number;
  entity: number;
  now: number;
}

export function scoreMemory(input: RankInput): RankedMemory {
  const fact = hydrateFact(input.fact);
  const reasons: string[] = [];
  let score = 0;
  score += input.keyword * 0.28;
  if (input.keyword > 0.2) reasons.push('keyword');
  score += input.bm25 * 0.24;
  if (input.bm25 > 0.2) reasons.push('bm25');
  score += Math.max(0, input.vector) * 0.22;
  if (input.vector > 0.3) reasons.push('vector');
  score += input.entity * 0.12;
  if (input.entity > 0) reasons.push('entity');
  const rec = recencyWeight(fact.layer, fact.updatedAt, input.now);
  score += rec * 0.06;
  score += (fact.importance ?? 0.5) * 0.05;
  score += (fact.confidence ?? 0.7) * 0.03;
  if (fact.pinned) {
    score += 0.2;
    reasons.push('pinned');
  }
  if (fact.userConfirmed) {
    score += 0.05;
    reasons.push('confirmed');
  }
  if (!isCurrentState(fact, input.now)) {
    score *= 0.35;
    reasons.push('not_current');
  }
  // Mild frequency dampening to avoid self-reinforcing recall loops.
  const access = fact.accessCount ?? 0;
  if (access > 8) score *= 0.92;
  return {
    fact,
    score,
    reasons,
    pinned: !!fact.pinned,
  };
}

export function mmrSelect(
  ranked: RankedMemory[],
  k: number,
  lambda = 0.72,
): RankedMemory[] {
  const selected: RankedMemory[] = [];
  const rest = [...ranked].sort((a, b) => b.score - a.score);
  while (selected.length < k && rest.length > 0) {
    let bestIdx = 0;
    let bestVal = -Infinity;
    for (let i = 0; i < rest.length; i++) {
      const cand = rest[i]!;
      let maxSim = 0;
      for (const s of selected) {
        maxSim = Math.max(maxSim, diceBigrams(cand.fact.text, s.fact.text));
      }
      const val = lambda * cand.score - (1 - lambda) * maxSim;
      if (val > bestVal) {
        bestVal = val;
        bestIdx = i;
      }
    }
    selected.push(rest.splice(bestIdx, 1)[0]!);
  }
  return selected;
}

export function dynamicKeepCount(
  ranked: RankedMemory[],
  topK: number,
): number {
  if (ranked.length === 0) return 0;
  const best = ranked[0]!.score;
  if (best < 0.18) return 0;
  if (best >= 0.62) return Math.min(topK, ranked.length);
  return Math.min(Math.max(1, Math.ceil(topK / 2)), ranked.length);
}
