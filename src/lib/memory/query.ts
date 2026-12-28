import { tokenizeForMemory } from './keyword.ts';
import { isContinuationCue } from './need.ts';

export interface QueryContext {
  query: string;
  recentTurns?: string[];
  topic?: string;
  entities?: string[];
  unfinished?: string[];
}

export interface BuiltQuery {
  text: string;
  tokens: string[];
  continuation: boolean;
  recall: boolean;
}

export function buildRetrievalQuery(ctx: QueryContext): BuiltQuery {
  const parts = [ctx.query.trim()];
  const recent = (ctx.recentTurns ?? []).slice(-4);
  if (isContinuationCue(ctx.query) || ctx.query.trim().length < 12) {
    parts.push(...recent);
    if (ctx.topic) parts.push(ctx.topic);
    if (ctx.unfinished?.length) parts.push(...ctx.unfinished);
  }
  if (ctx.entities?.length) parts.push(...ctx.entities);
  const text = parts.filter(Boolean).join('\n');
  return {
    text,
    tokens: tokenizeForMemory(text),
    continuation: isContinuationCue(ctx.query),
    recall: /(还记得|记得吗|上次|之前)/.test(ctx.query),
  };
}
