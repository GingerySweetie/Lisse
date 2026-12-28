import { db, getSettings } from '../../db';
import type { MemoryFact, Persona } from '../../types';
import { retrieveFacts, getPinnedFacts } from './retrieve';
import { formatDynamicMemoryBlock, formatPinnedFactsBlock, formatProceduralBlock, dropDiaryDuplicates } from './inject';
import { memoryTokenBudget } from './budget';
import { buildRetrievalQuery } from './query';
import { queryNeedsMemory, wantsDeepRecall } from './need';
import { formatProfileSlice } from './profile-local';
import { formatContinuityBlock } from './continuity-local';
import { hydrateFact, isCurrentState } from './model';
import { loadVisibleFacts } from './store';
import { filterFactsForPersona } from './scope';

export interface MemoryTurnContext {
  pinnedBlock: string;
  proceduralBlock: string;
  dynamicBlock: string;
  diagnostic: Record<string, unknown>;
}

export async function buildMemoryTurnContext(args: {
  persona: Persona;
  conversationId: string;
  query: string;
  recentTurns: string[];
  diaryText?: string;
  weeklyText?: string;
}): Promise<MemoryTurnContext> {
  const started = Date.now();
  const settings = await getSettings();
  const empty: MemoryTurnContext = {
    pinnedBlock: '',
    proceduralBlock: '',
    dynamicBlock: '',
    diagnostic: { enabled: false },
  };
  if (!settings.memoryEnabled) return empty;

  const built = buildRetrievalQuery({
    query: args.query,
    recentTurns: args.recentTurns,
  });
  const budget = memoryTokenBudget(settings, args.query);
  const pinned = await getPinnedFacts(args.persona.id, args.conversationId);
  const share = !!settings.memoryShareUserFacts;
  const conv = args.conversationId ? await db.conversations.get(args.conversationId) : undefined;
  const visible = filterFactsForPersona(
    await loadVisibleFacts(args.persona.id, share),
    args.persona.id,
    {
      shareUserFacts: share,
      conversationId: args.conversationId,
      groupMemberIds: conv?.personaIds ?? [],
    },
  ).map(hydrateFact);

  const procedural = visible.filter((f) => f.layer === 'procedural' && isCurrentState(f));
  const pinnedBlock = formatPinnedFactsBlock(pinned);
  const proceduralBlock = formatProceduralBlock(procedural);

  const needs = queryNeedsMemory(args.query) || wantsDeepRecall(args.query);
  let retrieved = needs
    ? await retrieveFacts(args.persona.id, built.text, {
        conversationId: args.conversationId,
        embedTimeoutMs: 1200,
        topK: wantsDeepRecall(args.query)
          ? Math.max(settings.retrievalTopK, 10)
          : settings.retrievalTopK,
      })
    : [];
  retrieved = retrieved.filter((r) => !r.pinned && r.fact.layer !== 'procedural');

  const diaryCombined = `${args.diaryText ?? ''}\n${args.weeklyText ?? ''}`;
  const keptLines = dropDiaryDuplicates(
    retrieved.map((r) => r.fact.text),
    diaryCombined,
  );
  retrieved = retrieved.filter((r) => keptLines.includes(r.fact.text));

  const { rebuildProfileClaims } = await import('./profile-local');
  const profile = rebuildProfileClaims(args.persona.id, visible, undefined, {
    shareUserFacts: share,
    conversationId: args.conversationId,
    groupMemberIds: conv?.personaIds ?? [],
  });
  const visibleIds = new Set(visible.map((f) => f.id));
  const { sanitizeContinuity } = await import('./continuity-local');
  const continuityRows = (await db.memoryContinuity
    .where({ personaId: args.persona.id })
    .toArray())
    .map((row) => sanitizeContinuity(row))
    .filter((row): row is NonNullable<typeof row> => !!row);
  continuityRows.sort((a, b) => b.updatedAt - a.updatedAt);

  const recent = visible
    .filter((f) => f.layer === 'recent' && isCurrentState(f))
    .slice(0, 4)
    .map((f) => `- ${f.text}`)
    .join('\n');
  const episodes = visible
    .filter((f) => f.layer === 'episodic' && isCurrentState(f))
    .filter((f) => retrieved.some((r) => r.fact.id === f.id) || built.continuation)
    .slice(0, 4);
  const people = [
    ...new Set(visible.flatMap((f) => f.entities ?? [])),
  ].slice(0, 6);
  const uncertain = visible.filter((f) => f.status === 'conflict' || f.status === 'pending').slice(0, 3);

  const dynamic = formatDynamicMemoryBlock(
    {
      profile: needs ? formatProfileSlice(profile, args.query, visibleIds) : '',
      recent: needs ? recent : '',
      facts: retrieved.map((r) => ({
        fact: r.fact,
        score: r.score,
        reasons: r.reasons ?? [],
        pinned: false,
      })),
      episodes: needs ? episodes : [],
      people: needs && built.continuation ? people : [],
      continuity: needs ? formatContinuityBlock(continuityRows, args.query) : '',
      uncertain: needs ? uncertain : [],
    },
    budget,
  );

  const diagnostic = {
    enabled: true,
    query: built.text.slice(0, 200),
    needsMemory: needs,
    retrieved: retrieved.length,
    tokens: dynamic.tokens,
    budget,
    ms: Date.now() - started,
    embeddingConfigured: !!(settings.embeddingEndpointId && settings.embeddingModel),
    degraded: !(settings.embeddingEndpointId && settings.embeddingModel),
  };

  if (settings.memoryDiagnosticsEnabled) {
    await db.memoryDiagnostics.put({
      id: `diag:${args.conversationId}`,
      conversationId: args.conversationId,
      personaId: args.persona.id,
      createdAt: Date.now(),
      payload: diagnostic,
    });
  }

  return {
    pinnedBlock,
    proceduralBlock,
    dynamicBlock: dynamic.text,
    diagnostic,
  };
}

export function memoryBlocksForCache(ctx: MemoryTurnContext): {
  bp3: string;
  volatile: string;
} {
  const bp3 = [ctx.pinnedBlock, ctx.proceduralBlock].filter(Boolean).join('\n\n');
  return { bp3, volatile: ctx.dynamicBlock };
}

export type { MemoryFact };
