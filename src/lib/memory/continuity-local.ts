import type { MemoryContinuity } from '../../types.ts';
import { isContinuationCue, queryNeedsMemory } from './need.ts';
import { looksLikeSecret, shouldSkipMemoryWrite } from './secrets.ts';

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
  const previous = sanitizeContinuity(args.previous);
  if (shouldSkipMemoryWrite(args.userText) || shouldSkipMemoryWrite(args.assistantText)) {
    return previous ?? emptyContinuity(args.conversationId, args.personaId);
  }

  const topic = safeSnippet(guessTopic(args.userText)) || previous?.topic || '';
  let unfinished = [...(previous?.unfinished ?? [])];
  const pending = unfinishedItem(args.userText);
  if (pending) unfinished.push(pending);
  if (/(完成了|搞定了|跑通了|结束了)/.test(args.userText)) {
    unfinished = unfinished.filter((item) => !sameTask(item, args.userText));
  }
  return {
    id: continuityId(args.conversationId),
    conversationId: args.conversationId,
    personaId: args.personaId,
    topic,
    progress: '',
    unfinished: unfinished.slice(-5),
    conclusions: previous?.conclusions ?? [],
    activeEntities: previous?.activeEntities ?? [],
    openQuestions: previous?.openQuestions ?? [],
    lastIntent: safeSnippet(args.userText).slice(0, 40),
    updatedAt: Date.now(),
  };
}

export function formatContinuityBlock(
  rows: MemoryContinuity[],
  query: string,
): string {
  if (rows.length === 0) return '';
  if (!queryNeedsMemory(query) && !isContinuationCue(query)) return '';
  const safeRows = rows.map(sanitizeContinuity).filter((r): r is MemoryContinuity => !!r);
  if (!isContinuationCue(query) && query.trim().length > 24) {
    const unfinished = safeRows.flatMap((r) => r.unfinished).slice(0, 2);
    if (unfinished.length === 0) return '';
    return unfinished.map((u) => `- 未完成：${u}`).join('\n');
  }
  return safeRows
    .slice(0, 3)
    .map((r) => {
      const bits = [
        r.topic ? `主题：${r.topic}` : '',
        r.unfinished.length ? `未完成：${r.unfinished.join('；')}` : '',
      ].filter(Boolean);
      return bits.join('；');
    })
    .filter(Boolean)
    .map((line) => `- ${line}`)
    .join('\n');
}

export function sanitizeContinuity(
  row?: MemoryContinuity,
): MemoryContinuity | undefined {
  if (!row) return undefined;
  const clean = (value: string) =>
    shouldSkipMemoryWrite(value) || looksLikeSecret(value) ? '' : value;
  return {
    ...row,
    topic: clean(row.topic),
    progress: '',
    lastIntent: clean(row.lastIntent),
    unfinished: row.unfinished.filter((item) => !shouldSkipMemoryWrite(item) && !looksLikeSecret(item)),
    conclusions: row.conclusions.filter((item) => !shouldSkipMemoryWrite(item)),
    openQuestions: row.openQuestions.filter((item) => !shouldSkipMemoryWrite(item)),
  };
}

export function invalidateContinuityText(
  row: MemoryContinuity,
  text: string,
): MemoryContinuity {
  const needle = text.trim();
  if (!needle) return row;
  const drop = (value: string) => (value.includes(needle) ? '' : value);
  return {
    ...row,
    topic: drop(row.topic),
    lastIntent: drop(row.lastIntent),
    progress: '',
    unfinished: row.unfinished.filter((item) => !item.includes(needle)),
    conclusions: row.conclusions.filter((item) => !item.includes(needle)),
    openQuestions: row.openQuestions.filter((item) => !item.includes(needle)),
    updatedAt: Date.now(),
  };
}

function emptyContinuity(conversationId: string, personaId: string): MemoryContinuity {
  return {
    id: continuityId(conversationId),
    conversationId,
    personaId,
    topic: '',
    progress: '',
    unfinished: [],
    conclusions: [],
    activeEntities: [],
    openQuestions: [],
    lastIntent: '',
    updatedAt: Date.now(),
  };
}

function unfinishedItem(text: string): string | null {
  if (!/(还没|尚未|待|回头|之后再)/.test(text)) return null;
  return safeSnippet(text).slice(0, 40) || null;
}

function sameTask(item: string, text: string): boolean {
  const a = item.replace(/\s+/g, '');
  const b = text.replace(/\s+/g, '');
  if (!a || !b) return false;
  return b.includes(a.slice(0, Math.min(8, a.length))) || a.includes(b.slice(0, Math.min(8, b.length)));
}

function safeSnippet(text: string): string {
  if (shouldSkipMemoryWrite(text)) return '';
  return text.trim().replace(/\s+/g, ' ');
}

function guessTopic(text: string): string {
  const t = text.trim().replace(/\s+/g, ' ');
  return t.length <= 24 ? t : t.slice(0, 24);
}
