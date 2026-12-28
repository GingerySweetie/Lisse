/**
 * Memory tools exposed to the chat model when memory is on.
 *
 * Embedding is OPTIONAL. All tools honor memoryEnabled, persona isolation,
 * lock/manual-edit protection, tombstones, and length limits.
 */

import { db, getSettings } from '../../db';
import { embed } from '../../api/embedding';
import { hasTombstone, insertNovelFacts, updateFactProtected } from '../memory/store';
import { forgetFact, archiveFact } from '../memory/ops';
import { factWritableByPersona } from '../memory/scope';
import { newId } from '../id';
import { retrieveFacts } from '../memory/retrieve';
import { hydrateFact, layerForCategory } from '../memory/model';
import { looksLikeSecret } from '../memory/secrets';
import type { FactCategory, MemoryFact } from '../../types';
import type { Tool, ToolContext } from './index';

const VALID: FactCategory[] = [
  'user_fact',
  'preference',
  'relationship',
  'event',
  'context',
  'other',
];

const MAX_TEXT = 400;

export async function memoryTools(ctx: ToolContext): Promise<Tool[]> {
  if (!ctx.persona) return [];
  const settings = await getSettings();
  if (!settings.memoryEnabled) return [];
  return [
    rememberTool(),
    recallTool(),
    updateMemoryTool(),
    forgetMemoryTool(),
    correctMemoryTool(),
    searchMemoryTool(),
    linkMemoryTool(),
    archiveMemoryTool(),
  ];
}

function rememberTool(): Tool {
  return {
    def: {
      name: 'remember',
      description:
        '主动把一条值得跨对话保留的事实写入这个人格的记忆池。瞬时心情与闲聊不要记。不需要嵌入模型也能写入。保存失败时不要声称已经记住。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '要记住的事实，写完整一句话。' },
          category: { type: 'string', enum: VALID },
        },
        required: ['text'],
      },
    },
    handler: async (input, ctx) => {
      const args = input as { text?: string; category?: string };
      const text = clip(args.text);
      if (!text) return { added: false, error: 'empty text' };
      if (looksLikeSecret(text)) return { added: false, error: 'secret rejected' };
      if (!ctx.persona) return { added: false, error: 'no persona' };
      const gate = await requireMemoryWrite(ctx);
      if (gate) return { added: false, error: gate };
      if (await hasTombstone(ctx.persona.id, text)) {
        return { added: false, error: 'tombstone', action: 'tombstone' };
      }

      const emb = await embedText(text);
      const now = Date.now();
      const category = parseCategory(args.category);
      const row: MemoryFact = hydrateFact({
        id: newId(),
        personaId: ctx.persona.id,
        conversationId: ctx.conversationId,
        messageId: '',
        text,
        category,
        embedding: emb?.vector ?? [],
        embeddingModel: emb?.model ?? '',
        createdAt: now,
        updatedAt: now,
        layer: layerForCategory(category),
        sourceType: 'tool',
        sourcePersonaId: ctx.persona.id,
        sourceConversationId: ctx.conversationId,
        status: 'active',
        sharingScope: 'persona',
      });
      const [result] = await insertNovelFacts([row]);
      return {
        added: result.added,
        id: result.id,
        action: result.action,
        category,
        embedded: !!emb,
      };
    },
  };
}

function recallTool(): Tool {
  return {
    def: {
      name: 'recall',
      description:
        '从这个人格可见的记忆池里检索过去记下的事实。改写或遗忘前先召回拿 id。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          k: { type: 'integer', minimum: 1, maximum: 12 },
        },
        required: ['query'],
      },
    },
    handler: async (input, ctx) => {
      const args = input as { query?: string; k?: number };
      const query = clip(args.query, 200);
      if (!query || !ctx.persona) return { facts: [] };
      const settings = await getSettings();
      if (!settings.memoryEnabled) return { facts: [], error: 'memory disabled' };
      if (!ctx.conversationId) return { facts: [], error: 'conversation required' };
      const k = Math.max(1, Math.min(12, args.k ?? 5));
      const facts = await retrieveFacts(ctx.persona.id, query, {
        topK: k,
        threshold: 0,
        conversationId: ctx.conversationId,
        force: true,
      });
      return {
        facts: facts.map((r) => ({
          id: r.fact.id,
          text: r.fact.text,
          category: r.fact.category,
          pinned: !!r.pinned,
          locked: !!r.fact.locked,
          score: Math.round(r.score * 1000) / 1000,
        })),
      };
    },
  };
}

function updateMemoryTool(): Tool {
  return {
    def: {
      name: 'update_memory',
      description:
        '改写已有事实。不能改锁定、用户手动编辑或置顶保护中的内容；那种情况应请用户自己改。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          text: { type: 'string' },
          category: { type: 'string', enum: VALID },
        },
        required: ['id', 'text'],
      },
    },
    handler: async (input, ctx) => {
      const args = input as { id?: string; text?: string; category?: string };
      const id = (args.id ?? '').trim();
      const text = clip(args.text);
      if (!id || !text) return { updated: false, error: 'id and text required' };
      if (!ctx.persona) return { updated: false, error: 'no persona' };
      const gate = await requireMemoryWrite(ctx);
      if (gate) return { updated: false, error: gate };
      if (looksLikeSecret(text)) return { updated: false, error: 'secret rejected' };
      if (await hasTombstone(ctx.persona.id, text)) {
        return { updated: false, error: 'tombstone' };
      }
      const fact = await getWritableFact(ctx.persona.id, id, ctx.conversationId);
      if (!fact) return { updated: false, error: 'fact not found' };
      const emb = await embedText(text);
      const gateAfter = await requireMemoryWrite(ctx);
      if (gateAfter) return { updated: false, error: gateAfter };
      const writableAgain = await getWritableFact(ctx.persona.id, id, ctx.conversationId);
      if (!writableAgain) return { updated: false, error: 'fact not found' };
      const category =
        args.category !== undefined && args.category !== ''
          ? parseCategory(args.category)
          : fact.category;
      const result = await updateFactProtected(
        id,
        {
          text,
          category,
          ...(emb ? { embedding: emb.vector, embeddingModel: emb.model } : {}),
          conversationId: ctx.conversationId,
        },
        { actor: 'tool' },
      );
      if (!result.ok) return { updated: false, error: result.error };
      return { updated: true, id, category, previousText: fact.text, text };
    },
  };
}

function forgetMemoryTool(): Tool {
  return {
    def: {
      name: 'forget_memory',
      description:
        '按用户明确要求遗忘一条记忆。会留下抑制记录，避免以后从旧聊天里再次写回。不能遗忘锁定内容。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['id'],
      },
    },
    handler: async (input, ctx) => {
      const args = input as { id?: string; reason?: string };
      const id = (args.id ?? '').trim();
      if (!id) return { forgotten: false, error: 'id required' };
      if (!ctx.persona) return { forgotten: false, error: 'no persona' };
      const gate = await requireMemoryWrite(ctx);
      if (gate) return { forgotten: false, error: gate };
      const fact = await getWritableFact(ctx.persona.id, id, ctx.conversationId);
      if (!fact) return { forgotten: false, error: 'fact not found' };
      const result = await forgetFact(id, { actor: 'tool' });
      if (!result.ok) return { forgotten: false, error: result.error };
      return { forgotten: true, id, text: fact.text, reason: clip(args.reason, 80) || undefined };
    },
  };
}

function correctMemoryTool(): Tool {
  return {
    def: {
      name: 'correct_memory',
      description: '用户明确纠正旧信息时使用。会把旧事实标为历史，并写入纠正后的当前事实。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          text: { type: 'string' },
        },
        required: ['id', 'text'],
      },
    },
    handler: async (input, ctx) => {
      const args = input as { id?: string; text?: string };
      const id = (args.id ?? '').trim();
      const text = clip(args.text);
      if (!id || !text || !ctx.persona) return { corrected: false, error: 'id and text required' };
      const gate = await requireMemoryWrite(ctx);
      if (gate) return { corrected: false, error: gate };
      if (looksLikeSecret(text)) return { corrected: false, error: 'secret rejected' };
      if (await hasTombstone(ctx.persona.id, text)) {
        return { corrected: false, error: 'tombstone' };
      }
      const fact = await getWritableFact(ctx.persona.id, id, ctx.conversationId);
      if (!fact) return { corrected: false, error: 'fact not found' };
      if (fact.locked || fact.pinned || fact.manuallyEdited || fact.userConfirmed) {
        return { corrected: false, error: 'protected' };
      }
      try {
        const groupMemberIds = await groupMembersFor(ctx.conversationId);
        const newIdValue = await db.transaction('rw', db.memoryFacts, db.memoryTombstones, async () => {
          const current = await db.memoryFacts.get(id);
          if (!current) throw new Error('fact not found');
          if (!factWritableByPersona(current, ctx.persona!.id, {
            conversationId: ctx.conversationId,
            groupMemberIds,
          })) {
            throw new Error('fact not found');
          }
          if (current.locked || current.pinned || current.manuallyEdited || current.userConfirmed) {
            throw new Error('protected');
          }
          if (looksLikeSecret(text) || (await hasTombstone(current.personaId, text))) {
            throw new Error('tombstone');
          }
          await db.memoryFacts.update(id, {
            status: 'historical',
            validUntil: Date.now(),
            updatedAt: Date.now(),
          });
          const now = Date.now();
          const row = hydrateFact({
            id: newId(),
            personaId: current.personaId,
            conversationId: ctx.conversationId,
            messageId: '',
            text,
            category: current.category,
            embedding: [],
            embeddingModel: '',
            createdAt: now,
            updatedAt: now,
            layer: current.layer,
            supersedes: id,
            status: 'active',
            userConfirmed: false,
            sourceType: 'tool',
            sourcePersonaId: current.personaId,
            sharingScope: current.sharingScope ?? 'persona',
          });
          await db.memoryFacts.add(row);
          return row.id;
        });
        const { invalidateContinuityText } = await import('../memory/continuity-local');
        const rows = await db.memoryContinuity.where({ personaId: fact.personaId }).toArray();
        for (const row of rows) {
          await db.memoryContinuity.put(invalidateContinuityText(row, fact.text));
        }
        const { refreshProfile } = await import('../memory/ops');
        const { invalidateMemoryCache } = await import('../memory/store');
        invalidateMemoryCache();
        await refreshProfile(fact.personaId);
        return { corrected: true, oldId: id, id: newIdValue, text };
      } catch (err) {
        return { corrected: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  };
}

function searchMemoryTool(): Tool {
  return {
    def: {
      name: 'search_memory',
      description: '搜索历史事件与事实，包括未置顶内容。关闭记忆时不可用。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          k: { type: 'integer', minimum: 1, maximum: 12 },
        },
        required: ['query'],
      },
    },
    handler: async (input, ctx) => {
      return recallTool().handler(input, ctx);
    },
  };
}

function linkMemoryTool(): Tool {
  return {
    def: {
      name: 'link_memory',
      description: '把两条当前人格可见的记忆关联起来。不能跨人格乱连。',
      parameters: {
        type: 'object',
        properties: {
          fromId: { type: 'string' },
          toId: { type: 'string' },
        },
        required: ['fromId', 'toId'],
      },
    },
    handler: async (input, ctx) => {
      const args = input as { fromId?: string; toId?: string };
      if (!ctx.persona) return { linked: false, error: 'no persona' };
      const gate = await requireMemoryWrite(ctx);
      if (gate) return { linked: false, error: gate };
      const a = await getWritableFact(ctx.persona.id, (args.fromId ?? '').trim(), ctx.conversationId);
      const b = await getVisibleFact(ctx.persona.id, (args.toId ?? '').trim(), ctx.conversationId);
      if (!a || !b) return { linked: false, error: 'fact not found' };
      const related = [...new Set([...(a.relatedMemoryIds ?? []), b.id])];
      const result = await updateFactProtected(a.id, { relatedMemoryIds: related }, { actor: 'tool' });
      if (!result.ok) return { linked: false, error: result.error };
      return { linked: true, fromId: a.id, toId: b.id };
    },
  };
}

function archiveMemoryTool(): Tool {
  return {
    def: {
      name: 'archive_memory',
      description: '归档过期或低优先级信息。归档后默认不再注入，但不会当成用户要求彻底遗忘。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
    },
    handler: async (input, ctx) => {
      const id = ((input as { id?: string }).id ?? '').trim();
      if (!id || !ctx.persona) return { archived: false, error: 'id required' };
      const gate = await requireMemoryWrite(ctx);
      if (gate) return { archived: false, error: gate };
      const fact = await getWritableFact(ctx.persona.id, id, ctx.conversationId);
      if (!fact) return { archived: false, error: 'fact not found' };
      if (fact.locked || fact.pinned || fact.manuallyEdited || fact.userConfirmed) {
        return { archived: false, error: 'protected' };
      }
      await archiveFact(id, true);
      return { archived: true, id };
    },
  };
}

function parseCategory(raw?: string): FactCategory {
  return (VALID as string[]).includes(raw ?? '')
    ? (raw as FactCategory)
    : 'other';
}

function clip(raw?: string, max = MAX_TEXT): string {
  return (raw ?? '').trim().slice(0, max);
}

async function getVisibleFact(
  personaId: string,
  id: string,
  conversationId?: string,
): Promise<MemoryFact | undefined> {
  const fact = await db.memoryFacts.get(id);
  if (!fact || fact.archived || fact.forgotten) return undefined;
  const settings = await getSettings();
  const { factVisibleToPersona } = await import('../memory/scope');
  if (
    factVisibleToPersona(fact, personaId, {
      shareUserFacts: !!settings.memoryShareUserFacts,
      conversationId,
      groupMemberIds: await groupMembersFor(conversationId),
    })
  ) {
    return hydrateFact(fact);
  }
  return undefined;
}

async function groupMembersFor(conversationId?: string): Promise<string[]> {
  if (!conversationId) return [];
  const conv = await db.conversations.get(conversationId);
  return conv?.personaIds ?? [];
}

async function requireMemoryWrite(ctx: ToolContext): Promise<string | null> {
  const settings = await getSettings();
  if (!settings.memoryEnabled) return 'memory disabled';
  if (!ctx.conversationId) return 'conversation required';
  return null;
}

async function getWritableFact(
  personaId: string,
  id: string,
  conversationId?: string,
): Promise<MemoryFact | undefined> {
  const fact = await db.memoryFacts.get(id);
  if (!fact || fact.archived || fact.forgotten) return undefined;
  if (!factWritableByPersona(fact, personaId, {
    conversationId,
    groupMemberIds: await groupMembersFor(conversationId),
  })) {
    return undefined;
  }
  return hydrateFact(fact);
}

async function embedText(
  text: string,
): Promise<{ vector: number[]; model: string } | null> {
  const settings = await getSettings();
  const ep = settings.embeddingEndpointId
    ? await db.endpoints.get(settings.embeddingEndpointId)
    : undefined;
  if (!ep || !settings.embeddingModel) return null;
  try {
    const { vectors } = await embed({
      endpoint: ep,
      model: settings.embeddingModel,
      inputs: [text],
    });
    const vector = vectors[0];
    if (!vector?.length) return null;
    return { vector, model: settings.embeddingModel };
  } catch {
    return null;
  }
}
