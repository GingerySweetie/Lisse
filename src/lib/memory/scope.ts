import type { MemoryFact } from '../../types.ts';
import { hydrateFact } from './model.ts';

export function factVisibleToPersona(
  fact: MemoryFact,
  personaId: string,
  opts: { shareUserFacts?: boolean; conversationId?: string } = {},
): boolean {
  const f = hydrateFact(fact);
  const scope = f.sharingScope ?? 'persona';
  if (scope === 'private') return f.personaId === personaId;
  if (scope === 'conversation') {
    return (
      f.personaId === personaId &&
      (!opts.conversationId || f.conversationId === opts.conversationId)
    );
  }
  if (scope === 'user') {
    return !!opts.shareUserFacts || f.personaId === personaId;
  }
  if (scope === 'group') {
    return f.personaId === personaId || !!opts.shareUserFacts;
  }
  return f.personaId === personaId;
}

export function filterFactsForPersona(
  facts: MemoryFact[],
  personaId: string,
  opts: { shareUserFacts?: boolean; conversationId?: string } = {},
): MemoryFact[] {
  return facts.filter((f) => factVisibleToPersona(f, personaId, opts));
}
