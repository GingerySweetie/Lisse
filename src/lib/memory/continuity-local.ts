import type { MemoryContinuity } from '../../types.ts';
import { isContinuationCue } from './need.ts';

export function continuityId(conversationId: string): string {
  return `cont:${conversationId}`;
}

export function summarizeContinuity(args: {
  conversationId: string;
  personaId: string;
  userText: string;
  assistantText: string;
  previous?: MemoryContinuity;
}): MemoryContinuity {
  const topic = guessTopic(args.userText) || args.previous?.topic || '';
  const unfinished = [...(args.previous?.unfinished ?? [])];
  if (/(还没|尚未|待|回头|之后再)/.test(args.userText)) {
    unfinished.push(args.userText.slice(0, 80));
  }
  if (/(完成了|搞定了|跑通了|结束了)/.test(args.userText) && unfinished.length) {
    unfinished.pop();
  }
  return {
    id: continuityId(args.conversationId),
    conversationId: args.conversationId,
    personaId: args.personaId,
    topic,
    progress: args.assistantText.slice(0, 120),
    unfinished: unfinished.slice(-5),
    conclusions: args.previous?.conclusions ?? [],
    activeEntities: args.previous?.activeEntities ?? [],
    openQuestions: args.previous?.openQuestions ?? [],
    lastIntent: args.userText.slice(0, 120),
    updatedAt: Date.now(),
  };
}

export function formatContinuityBlock(
  rows: MemoryContinuity[],
  query: string,
): string {
  if (rows.length === 0) return '';
  if (!isContinuationCue(query) && query.trim().length > 24) {
    // Still allow a short carry-over of unfinished work.
    const unfinished = rows.flatMap((r) => r.unfinished).slice(0, 2);
    if (unfinished.length === 0) return '';
    return unfinished.map((u) => `- 未完成：${u}`).join('\n');
  }
  return rows
    .slice(0, 3)
    .map((r) => {
      const bits = [
        r.topic ? `主题：${r.topic}` : '',
        r.lastIntent ? `上次意图：${r.lastIntent}` : '',
        r.unfinished.length ? `未完成：${r.unfinished.join('；')}` : '',
      ].filter(Boolean);
      return bits.join('；');
    })
    .filter(Boolean)
    .map((line) => `- ${line}`)
    .join('\n');
}

function guessTopic(text: string): string {
  const t = text.trim().replace(/\s+/g, ' ');
  return t.length <= 24 ? t : t.slice(0, 24);
}
