import type { MemoryFact, MemoryProfile, MemoryProfileClaim } from '../../types.ts';
import { hydrateFact, isCurrentState } from './model.ts';
import { factVisibleToPersona, type MemoryScopeOpts } from './scope.ts';

export function profileIdFor(personaId: string): string {
  return `profile:${personaId}`;
}

export function rebuildProfileClaims(
  personaId: string,
  facts: MemoryFact[],
  previous?: MemoryProfile,
  scope?: MemoryScopeOpts,
): MemoryProfile {
  const claims = new Map<string, MemoryProfileClaim>();
  for (const raw of facts) {
    const f = hydrateFact(raw);
    if (scope) {
      if (!factVisibleToPersona(f, personaId, scope)) continue;
    } else if (f.personaId !== personaId && f.sharingScope !== 'user') {
      continue;
    }
    if ((f.sharingScope ?? 'persona') === 'conversation' && !scope?.conversationId) {
      continue;
    }
    if (!isCurrentState(f) && f.status !== 'historical') continue;
    if (f.sensitivity === 'credential') continue;
    if (f.layer === 'episodic' || f.layer === 'recent') continue;
    const key = claimKey(f);
    if (!key) continue;
    const prev = claims.get(key);
    const sourceFactIds = [...(prev?.sourceFactIds ?? []), f.id];
    const repeated = sourceFactIds.length >= 2;
    const status: MemoryProfileClaim['status'] = f.userConfirmed || f.manuallyEdited
      ? 'confirmed'
      : f.status === 'historical'
        ? 'expired'
        : repeated
          ? 'repeated'
          : (f.confidence ?? 0.7) < 0.6
            ? 'inferred'
            : 'tentative';
    claims.set(key, {
      key,
      value: f.text,
      confidence: Math.min(0.95, (f.confidence ?? 0.7) + (repeated ? 0.1 : 0)),
      sourceFactIds,
      status,
      domain: domainOf(f),
    });
  }
  // Drop claims whose source facts disappeared.
  if (previous) {
    for (const old of previous.claims) {
      if (!claims.has(old.key) && old.status === 'corrected') {
        claims.set(old.key, old);
      }
    }
  }
  return {
    id: profileIdFor(personaId),
    personaId,
    claims: [...claims.values()].sort((a, b) => a.key.localeCompare(b.key)),
    updatedAt: Date.now(),
  };
}

export function formatProfileSlice(
  profile: MemoryProfile | undefined,
  query: string,
  visibleFactIds?: Set<string>,
): string {
  if (!profile || profile.claims.length === 0) return '';
  const domain = queryDomain(query);
  const usable = profile.claims.filter((c) => {
    if (visibleFactIds && !c.sourceFactIds.some((id) => visibleFactIds.has(id))) {
      return false;
    }
    if (c.status === 'expired' || c.status === 'corrected' || c.status === 'inferred') {
      return false;
    }
    if (!domain) return c.status === 'confirmed' || c.status === 'repeated';
    return !c.domain || c.domain === domain || c.status === 'confirmed';
  });
  if (usable.length === 0) return '';
  return usable
    .slice(0, 8)
    .map((c) => `- ${c.value}`)
    .join('\n');
}

function claimKey(f: MemoryFact): string | null {
  if (f.predicate && f.subject) return `${f.subject}:${f.predicate}`;
  if (f.category === 'preference') return `pref:${f.object ?? f.text}`;
  if (f.category === 'user_fact') return `fact:${f.predicate ?? f.text.slice(0, 12)}`;
  if (f.layer === 'procedural') return `proc:${f.predicate ?? 'style'}`;
  return null;
}

function domainOf(f: MemoryFact): string | undefined {
  if (/(代码|编程|项目|电脑|手机|模型)/.test(f.text)) return 'tech';
  if (/(读|书|小说|翻译)/.test(f.text)) return 'read';
  if (/(吃|喜欢|讨厌)/.test(f.text)) return 'taste';
  return undefined;
}

function queryDomain(query: string): string | undefined {
  if (/(代码|编程|项目|bug|函数)/i.test(query)) return 'tech';
  if (/(读|书|小说|文章)/.test(query)) return 'read';
  if (/(吃|餐|味道)/.test(query)) return 'taste';
  return undefined;
}
