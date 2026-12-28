/**
 * Local rule extractor. Uses USER text only. Never treats assistant output
 * as evidence of a user fact.
 */

import type { FactCategory, MemoryLayer } from '../../types.ts';
import { looksLikeSecret, sensitivityOf } from './secrets.ts';
import { parseRelativeTime } from './time.ts';
import { layerForCategory } from './model.ts';

export interface LocalExtractedFact {
  text: string;
  category: FactCategory;
  layer: MemoryLayer;
  subject?: string;
  predicate?: string;
  object?: string;
  confidence: number;
  importance: number;
  evidence: string;
  occurredAt?: number;
  validUntil?: number;
  eventStatus?: 'planned' | 'ongoing' | 'waiting' | 'done' | 'cancelled' | 'changed' | 'unknown';
  sensitivity: ReturnType<typeof sensitivityOf>;
  explicitRemember: boolean;
}

const SKIP_SMALLTALK =
  /^(你好|嗨|哈喽|在吗|早上好|晚安|谢谢|嗯+|哦+|哈哈+|好的|ok)[\s!！。.~]*$/i;

export function extractLocalFacts(
  userText: string,
  opts: { now?: number; personaName?: string } = {},
): LocalExtractedFact[] {
  const raw = userText.trim();
  if (!raw || SKIP_SMALLTALK.test(raw)) return [];
  if (looksLikeSecret(raw) || /(别记住|不要记|别记下|不要保存)/.test(raw)) return [];
  if (isQuotedOrFictional(raw)) return [];

  const now = opts.now ?? Date.now();
  const time = parseRelativeTime(raw, now);
  const out: LocalExtractedFact[] = [];
  const push = (fact: Omit<LocalExtractedFact, 'sensitivity' | 'layer'> & { layer?: MemoryLayer }) => {
    if (looksLikeSecret(fact.text)) return;
    out.push({
      ...fact,
      layer: fact.layer ?? layerForCategory(fact.category),
      sensitivity: sensitivityOf(fact.text),
    });
  };

  const remember = /(记住|记一下|别忘了|请记得|帮我记)/.test(raw);

  if (isHypothetical(raw) && !remember) return [];

  // Intentions are not completed state changes.
  const intent = raw.match(/我想(辞职|换工作|搬家|离职|分手)/);
  if (intent) {
    push({
      text: `用户表示想${intent[1]}，尚未确认已经发生。`,
      category: 'context',
      layer: 'recent',
      predicate: 'intent',
      object: intent[1],
      confidence: 0.72,
      importance: 0.55,
      evidence: raw.slice(0, 180),
      eventStatus: 'planned',
      explicitRemember: remember,
    });
  }

  const name = raw.match(/我(?:的名字)?叫([^\s，。,.!！]{1,12})/);
  if (name && !/朋友|同事/.test(raw.slice(0, name.index ?? 0))) {
    push({
      text: `用户名叫${name[1]}。`,
      category: 'user_fact',
      subject: '用户',
      predicate: '名叫',
      object: name[1],
      confidence: 0.9,
      importance: 0.85,
      evidence: raw.slice(0, 180),
      explicitRemember: remember,
    });
  }

  const live = raw.match(/我(?:现在)?住在([^\s，。,.!！]{1,20})/);
  if (live) {
    push({
      text: `用户目前住在${live[1]}。`,
      category: 'user_fact',
      subject: '用户',
      predicate: '居住',
      object: live[1],
      confidence: 0.86,
      importance: 0.8,
      evidence: raw.slice(0, 180),
      occurredAt: time.occurredAt,
      explicitRemember: remember,
    });
  }

  const moved = raw.match(/我(?:已经)?搬(?:到|去)([^\s，。,.!！]{1,20})/);
  if (moved) {
    push({
      text: `用户已经搬到${moved[1]}。`,
      category: 'user_fact',
      subject: '用户',
      predicate: '居住',
      object: moved[1],
      confidence: 0.88,
      importance: 0.82,
      evidence: raw.slice(0, 180),
      occurredAt: time.occurredAt ?? now,
      explicitRemember: remember,
    });
  }

  const jobNow = raw.match(/我(?:现在)?在([^\s，。,.!！]{1,24})(?:工作|上班|任职)/);
  if (jobNow && !/想|如果|假如/.test(raw)) {
    push({
      text: `用户目前在${jobNow[1]}工作。`,
      category: 'user_fact',
      subject: '用户',
      predicate: '工作于',
      object: jobNow[1],
      confidence: 0.86,
      importance: 0.84,
      evidence: raw.slice(0, 180),
      explicitRemember: remember,
    });
  }

  if (/我(?:已经)?(?:离职|辞职)了/.test(raw) && !/想辞职|想离职/.test(raw)) {
    push({
      text: '用户已经离职。',
      category: 'event',
      layer: 'episodic',
      subject: '用户',
      predicate: '离职',
      confidence: 0.88,
      importance: 0.8,
      evidence: raw.slice(0, 180),
      occurredAt: time.occurredAt ?? now,
      eventStatus: 'done',
      explicitRemember: remember,
    });
  }

  const pastLike = raw.match(/我(?:以前|曾经|过去)(喜欢|爱吃|爱喝)([^\s，。,.!！]{1,16})/);
  if (pastLike) {
    push({
      text: `用户以前${pastLike[1]}${pastLike[2]}，这是过去偏好。`,
      category: 'preference',
      subject: '用户',
      predicate: '过去偏好',
      object: pastLike[2],
      confidence: 0.8,
      importance: 0.55,
      evidence: raw.slice(0, 180),
      explicitRemember: remember,
    });
  }

  const dislike = raw.match(/我(?:现在)?(?:不喜欢|讨厌|不再喜欢|不爱)([^\s，。,.!！]{1,16})/);
  if (dislike) {
    push({
      text: `用户不喜欢${dislike[1]}。`,
      category: 'preference',
      subject: '用户',
      predicate: '不喜欢',
      object: dislike[1],
      confidence: 0.88,
      importance: 0.7,
      evidence: raw.slice(0, 180),
      explicitRemember: remember,
    });
  } else {
    const like = raw.match(/我(?:现在)?(?:喜欢|爱吃|爱喝)([^\s，。,.!！]{1,16})/);
    if (like && !/以前|曾经|过去/.test(raw)) {
      push({
        text: `用户喜欢${like[1]}。`,
        category: 'preference',
        subject: '用户',
        predicate: '喜欢',
        object: like[1],
        confidence: 0.84,
        importance: 0.68,
        evidence: raw.slice(0, 180),
        explicitRemember: remember,
      });
    }
  }

  const friend = raw.match(/我(?:的)?(朋友|同事|同学|妈妈|母亲|爸爸|父亲|姐姐|哥哥|弟弟|妹妹)([^\s，。,]{0,8}).{0,12}(确诊|生病|结婚|离职|搬家)/);
  if (friend) {
    push({
      text: `用户的${friend[1]}${friend[2] || ''}发生了：${friend[3]}。这是他人经历，不是用户本人。`,
      category: 'relationship',
      subject: friend[1],
      predicate: friend[3],
      confidence: 0.8,
      importance: 0.7,
      evidence: raw.slice(0, 180),
      explicitRemember: remember,
    });
  }

  const person = raw.match(/我(?:的)?(朋友|同事|同学)(?:叫|是)?([^\s，。,.!！]{1,12})/);
  if (person && person[2] && !friend) {
    push({
      text: `用户有一位${person[1]}叫${person[2]}。`,
      category: 'relationship',
      subject: person[2],
      predicate: '关系',
      object: person[1],
      confidence: 0.78,
      importance: 0.66,
      evidence: raw.slice(0, 180),
      explicitRemember: remember,
    });
  }

  if (/(回复|说话).{0,8}(简短|简洁|少说)|不要频繁(换行|断行)|少换行|别老换行/.test(raw)) {
    push({
      text: '用户希望回复简短，并且不要频繁换行。',
      category: 'preference',
      layer: 'procedural',
      subject: '用户',
      predicate: '回复方式',
      object: '简短少换行',
      confidence: 0.9,
      importance: 0.86,
      evidence: raw.slice(0, 180),
      explicitRemember: true,
    });
  }

  const project = raw.match(/(?:我在做|我最近在做|那个项目|项目)([^\s，。,.!！]{1,20})/);
  if (project && /项目|工程|作品/.test(raw)) {
    const done = /终于完成|做完了|搞定了|跑通了/.test(raw);
    push({
      text: done
        ? `用户的项目「${project[1]}」已经完成。`
        : `用户有一个进行中的项目「${project[1]}」。`,
      category: done ? 'event' : 'context',
      layer: done ? 'episodic' : 'recent',
      subject: project[1],
      predicate: done ? '完成' : '进行中',
      object: project[1],
      confidence: 0.76,
      importance: 0.74,
      evidence: raw.slice(0, 180),
      eventStatus: done ? 'done' : 'ongoing',
      occurredAt: time.occurredAt,
      explicitRemember: remember,
    });
  }

  if (remember && out.length === 0 && raw.length >= 4 && raw.length <= 200) {
    const cleaned = raw.replace(/请?(记住|记一下|别忘了|请记得|帮我记)[:：\s]*/g, '').trim();
    if (cleaned && !looksLikeSecret(cleaned) && !isHypothetical(cleaned)) {
      push({
        text: cleaned.endsWith('。') ? cleaned : `${cleaned}。`,
        category: 'user_fact',
        confidence: 0.92,
        importance: 0.88,
        evidence: raw.slice(0, 180),
        explicitRemember: true,
      });
    }
  }

  return dedupeLocal(out);
}

export function assistantTextIsNotEvidence(): true {
  return true;
}

function isHypothetical(text: string): boolean {
  return /(如果我|假如我|要是我|假设我|如果有一百万)/.test(text);
}

function isQuotedOrFictional(text: string): boolean {
  if (/^(小说|角色扮演|剧本|设定里)/.test(text)) return true;
  if (/^["「『].+["」』]$/.test(text.trim()) && text.length > 12) return true;
  return false;
}

function dedupeLocal(facts: LocalExtractedFact[]): LocalExtractedFact[] {
  const seen = new Set<string>();
  const out: LocalExtractedFact[] = [];
  for (const f of facts) {
    const key = f.text;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  return out;
}
