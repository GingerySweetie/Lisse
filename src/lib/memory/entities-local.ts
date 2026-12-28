import type { MemoryEntity, MemoryEntityType } from '../../types.ts';

export function extractEntityMentions(text: string): Array<{
  name: string;
  type: MemoryEntityType;
}> {
  const out: Array<{ name: string; type: MemoryEntityType }> = [];
  const person = text.matchAll(
    /(?:朋友|同事|同学|妈妈|母亲|爸爸|父亲)(?:叫|是)?([^\s，。,.!！]{1,12})/g,
  );
  for (const m of person) {
    if (m[1]) out.push({ name: m[1], type: 'person' });
  }
  const project = text.matchAll(/项目[「"']?([^\s，。,.!！「」"']{1,20})/g);
  for (const m of project) {
    if (m[1]) out.push({ name: m[1], type: 'project' });
  }
  const place = text.matchAll(/(?:住在|搬到|去了)([^\s，。,.!！]{1,16})/g);
  for (const m of place) {
    if (m[1]) out.push({ name: m[1], type: 'place' });
  }
  return out;
}

export function findEntityByAlias(
  entities: MemoryEntity[],
  mention: string,
): MemoryEntity | undefined {
  const n = mention.trim().toLowerCase();
  if (!n) return undefined;
  return entities.find(
    (e) =>
      e.name.toLowerCase() === n ||
      e.aliases.some((a) => a.toLowerCase() === n),
  );
}

/** Do not merge solely because names look similar. Exact alias only. */
export function shouldMergeEntities(a: MemoryEntity, b: MemoryEntity): boolean {
  if (a.id === b.id) return true;
  if (a.type !== b.type) return false;
  if (a.personaId !== b.personaId) return false;
  const names = new Set(
    [a.name, ...a.aliases].map((x) => x.toLowerCase()),
  );
  return [b.name, ...b.aliases].some((x) => names.has(x.toLowerCase()));
}
