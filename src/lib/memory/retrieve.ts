import { db, getSettings } from '../../db';
import type { Endpoint, MemoryFact } from '../../types';
import { embed } from '../../api/embedding';
import { keywordMemoryScore } from './keyword';
import { bm25Scores } from './bm25';
import { hydrateFact, isCurrentState, isRetrievable } from './model';
import { loadVisibleFacts } from './store';
import { filterFactsForPersona } from './scope';
import { scoreMemory, mmrSelect, dynamicKeepCount, type RankedMemory } from './rank';
import { queryNeedsMemory } from './need';
import { findEntityByAlias } from './entities-local';
import { formatPinnedFactsBlock as formatPinned } from './inject';

export interface RetrievedFact {
  fact: MemoryFact;
  score: number;
  pinned: boolean;
  reasons?: string[];
}

export interface RetrieveOptions {
  topK?: number;
  threshold?: number;
  embedTimeoutMs?: number;
  conversationId?: string;
  force?: boolean;
}

export async function retrieveFacts(
  personaId: string,
  query: string,
  opts: RetrieveOptions = {},
): Promise<RetrievedFact[]> {
  const settings = await getSettings();
  if (!settings.memoryEnabled) return [];
  if (!opts.force && !queryNeedsMemory(query) && query.trim().length > 0) {
    const pinned = await getPinnedFacts(personaId, opts.conversationId);
    return pinned.map((f) => ({ fact: f, score: 1, pinned: true }));
  }

  const topK = opts.topK ?? settings.retrievalTopK;
  const share = !!settings.memoryShareUserFacts;
  const groupMemberIds = await groupMembersFor(opts.conversationId);
  const all = filterFactsForPersona(
    await loadVisibleFacts(personaId, share),
    personaId,
    { shareUserFacts: share, conversationId: opts.conversationId, groupMemberIds },
  ).filter(isRetrievable);

  if (all.length === 0) return [];

  const pinned = all.filter((f) => f.pinned && isCurrentState(f));
  const candidates = all.filter((f) => !f.pinned && isCurrentState(f));
  const scoredPinned: RetrievedFact[] = pinned.map((f) => ({
    fact: f,
    score: 1,
    pinned: true,
    reasons: ['pinned'],
  }));
  if (candidates.length === 0) return scoredPinned;

  const bm25 = bm25Scores(
    query,
    candidates.map((f) => ({ id: f.id, text: `${f.text} ${(f.aliases ?? []).join(' ')}` })),
  );

  let vectorById = new Map<string, number>();
  const ep = settings.embeddingEndpointId
    ? await db.endpoints.get(settings.embeddingEndpointId)
    : undefined;
  const model = settings.embeddingModel;
  if (ep && model) {
    try {
      const embedTimeoutMs = opts.embedTimeoutMs;
      const embedPromise = embed({ endpoint: ep, model, inputs: [query] });
      const result =
        embedTimeoutMs && embedTimeoutMs > 0
          ? await Promise.race([
              embedPromise,
              new Promise<null>((resolve) => {
                setTimeout(() => resolve(null), embedTimeoutMs);
              }),
            ])
          : await embedPromise;
      if (!result) {
        void embedPromise.catch(() => undefined);
        throw new Error('embed_timeout');
      }
      const queryVec = result.vectors[0];
      if (queryVec?.length) {
        for (const f of candidates) {
          if (
            f.embeddingModel === model &&
            Array.isArray(f.embedding) &&
            f.embedding.length === queryVec.length
          ) {
            vectorById.set(f.id, dot(queryVec, f.embedding));
          }
        }
      }
    } catch {
      vectorById = new Map();
    }
  }

  const entities = await db.memoryEntities.where({ personaId }).toArray();
  const now = Date.now();
  const ranked: RankedMemory[] = candidates.map((f) => {
    const keyword = keywordMemoryScore(query, f.text);
    const entityHit = (f.entities ?? []).some((name) => query.includes(name))
      ? 1
      : findEntityByAlias(entities, query)
        ? 0.4
        : 0;
    return scoreMemory({
      fact: f,
      keyword,
      bm25: bm25.get(f.id) ?? 0,
      vector: vectorById.get(f.id) ?? 0,
      entity: entityHit,
      now,
    });
  });

  ranked.sort((a, b) => b.score - a.score);
  const keep = dynamicKeepCount(ranked, topK);
  const floor =
    opts.threshold !== undefined
      ? Math.min(opts.threshold, 0.25)
      : vectorById.size > 0
        ? Math.min(settings.retrievalThreshold, 0.35)
        : 0.18;
  const filtered = ranked.filter((r) => r.score >= floor).slice(0, Math.max(keep, 0) * 2);
  const diverse = mmrSelect(filtered, keep);
  return [
    ...scoredPinned,
    ...diverse.map((r) => ({
      fact: r.fact,
      score: r.score,
      pinned: false,
      reasons: r.reasons,
    })),
  ];
}

function dot(a: number[], b: number[]): number {
  if (a.length !== b.length) return -1;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

export function formatFactsBlock(facts: RetrievedFact[]): string {
  if (facts.length === 0) return '';
  const lines = facts.map((f) => {
    const tag = f.pinned ? '📌' : '';
    return `- ${tag}${f.fact.text}`;
  });
  return `# 你已经知道的事（关于她，关于你们）\n${lines.join('\n')}\n\n这些是你之前积累的记忆，不是现在新听到的。请自然地用，不要刻意复述。`;
}

export async function getPinnedFacts(
  personaId: string,
  conversationId?: string,
): Promise<MemoryFact[]> {
  const settings = await getSettings();
  if (!settings.memoryEnabled) return [];
  const share = !!settings.memoryShareUserFacts;
  const groupMemberIds = await groupMembersFor(conversationId);
  const pinned = filterFactsForPersona(
    await loadVisibleFacts(personaId, share),
    personaId,
    { shareUserFacts: share, conversationId, groupMemberIds },
  )
    .map(hydrateFact)
    .filter((f) => !!f.pinned && isRetrievable(f) && isCurrentState(f));
  pinned.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  return pinned;
}

export function formatPinnedFactsBlock(facts: MemoryFact[]): string {
  return formatPinned(facts);
}

async function groupMembersFor(conversationId?: string): Promise<string[]> {
  if (!conversationId) return [];
  const conv = await db.conversations.get(conversationId);
  return conv?.personaIds ?? [];
}

export async function checkEndpointSupportsEmbedding(
  ep: Endpoint,
): Promise<boolean> {
  return ep.format === 'openai';
}
