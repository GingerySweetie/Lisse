import type { MemoryFact } from '../../types.ts';
import { hydrateFact, isProtected } from './model.ts';
import type { DedupMatch } from './dedup.ts';

export interface EvolutionPlan {
  action: 'insert' | 'merge' | 'supersede' | 'skip' | 'conflict';
  targetId?: string;
  reason: string;
}

export function planEvolution(
  match: DedupMatch,
  incoming: { text: string; predicate?: string; object?: string },
): EvolutionPlan {
  if (!match.existing || match.kind === 'new') {
    return { action: 'insert', reason: 'new_fact' };
  }
  const existing = hydrateFact(match.existing);
  if (match.kind === 'exact' || match.kind === 'paraphrase') {
    return { action: 'merge', targetId: existing.id, reason: match.kind };
  }
  if (match.kind === 'detail') {
    if (isProtected(existing) && incoming.text !== existing.text) {
      return { action: 'skip', targetId: existing.id, reason: 'protected' };
    }
    return { action: 'merge', targetId: existing.id, reason: 'detail' };
  }
  if (match.kind === 'update') {
    if (isProtected(existing) && !existing.locked) {
      // pinned/manual: keep old as historical, insert new only if not locked
    }
    if (existing.locked) {
      return { action: 'skip', targetId: existing.id, reason: 'locked' };
    }
    return { action: 'supersede', targetId: existing.id, reason: 'state_update' };
  }
  if (match.kind === 'conflict' || match.kind === 'uncertain') {
    return { action: 'conflict', targetId: existing.id, reason: match.kind };
  }
  return { action: 'insert', reason: 'fallback' };
}

export function applyHistoricalPatch(fact: MemoryFact, now: number): Partial<MemoryFact> {
  return {
    status: 'historical',
    validUntil: now,
    updatedAt: now,
    version: (fact.version ?? 1) + 1,
  };
}
