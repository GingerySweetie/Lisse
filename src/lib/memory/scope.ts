import type { MemoryFact } from '../../types.ts';
import { hydrateFact } from './model.ts';

export interface MemoryScopeOpts {
  shareUserFacts?: boolean;
  conversationId?: string;
  /** Explicit group membership. Missing list means group scope is denied. */
  groupMemberIds?: string[];
}

export function factVisibleToPersona(
  fact: MemoryFact,
  personaId: string,
  opts: MemoryScopeOpts = {},
): boolean {
  if (!personaId) return false;
  const f = hydrateFact(fact);
  const scope = f.sharingScope ?? 'persona';
  if (scope === 'private') return f.personaId === personaId;
  if (scope === 'conversation') {
    if (!opts.conversationId) return false;
    return f.personaId === personaId && f.conversationId === opts.conversationId;
  }
  if (scope === 'user') {
    return !!opts.shareUserFacts || f.personaId === personaId;
  }
  if (scope === 'group') {
    const members = opts.groupMemberIds ?? [];
    if (members.length === 0) return false;
    return members.includes(personaId) && members.includes(f.personaId);
  }
  return f.personaId === personaId;
}

/** Shared read access never grants write access to another persona's row.
 *  Writes also require a current conversation id. Conversation/private rows
 *  can only be changed from that same conversation. */
export function factWritableByPersona(
  fact: MemoryFact,
  personaId: string,
  opts: { conversationId?: string; groupMemberIds?: string[] } = {},
): boolean {
  if (!personaId || !opts.conversationId) return false;
  const f = hydrateFact(fact);
  if (f.personaId !== personaId) return false;
  const scope = f.sharingScope ?? 'persona';
  if (scope === 'conversation') {
    return f.conversationId === opts.conversationId;
  }
  if (scope === 'group') {
    const members = opts.groupMemberIds ?? [];
    if (members.length === 0) return false;
    return members.includes(personaId) && members.includes(f.personaId);
  }
  return true;
}

export function filterFactsForPersona(
  facts: MemoryFact[],
  personaId: string,
  opts: MemoryScopeOpts = {},
): MemoryFact[] {
  return facts.filter((f) => factVisibleToPersona(f, personaId, opts));
}
