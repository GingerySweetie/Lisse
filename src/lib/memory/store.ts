import { db } from '../../db';
import type { MemoryFact, MemoryTombstone } from '../../types';
import { newId } from '../id';
import { classifyAgainstExisting } from './dedup';
import { planEvolution, applyHistoricalPatch } from './evolve';
import { hydrateFact, isProtected, isRetrievable } from './model';
import { contentHash, normalizeMemoryText } from './normalize';

let factCache: { personaKey: string; rows: MemoryFact[]; at: number } | null =
  null;

export function invalidateMemoryCache(): void {
  factCache = null;
}

export async function loadVisibleFacts(
  personaId: string,
  shareUserFacts: boolean,
): Promise<MemoryFact[]> {
  const key = `${personaId}:${shareUserFacts ? 1 : 0}`;
  if (factCache && factCache.personaKey === key && Date.now() - factCache.at < 4000) {
    return factCache.rows;
  }
  const own = await db.memoryFacts.where({ personaId }).toArray();
  let shared: MemoryFact[] = [];
  if (shareUserFacts) {
    shared = await db.memoryFacts
      .filter((f) => f.sharingScope === 'user' && f.personaId !== personaId)
      .toArray();
  }
  const rows = [...own, ...shared].map(hydrateFact).filter(isRetrievable);
  factCache = { personaKey: key, rows, at: Date.now() };
  return rows;
}

export async function hasTombstone(
  personaId: string,
  text: string,
): Promise<boolean> {
  const hash = contentHash(text);
  const hit = await db.memoryTombstones
    .where('[personaId+contentHash]')
    .equals([personaId, hash])
    .first();
  if (hit) return true;
  const global = await db.memoryTombstones
    .where('[personaId+contentHash]')
    .equals(['*', hash])
    .first();
  return !!global;
}

export async function writeTombstone(args: {
  personaId: string;
  text: string;
  reason: MemoryTombstone['reason'];
  global?: boolean;
}): Promise<void> {
  const row: MemoryTombstone = {
    id: newId(),
    personaId: args.global ? '*' : args.personaId,
    contentHash: contentHash(args.text),
    createdAt: Date.now(),
    reason: args.reason,
  };
  await db.memoryTombstones.put(row);
}

export async function clearTombstoneForRewrite(
  personaId: string,
  text: string,
): Promise<void> {
  const hash = contentHash(text);
  const rows = await db.memoryTombstones
    .filter(
      (t) =>
        t.contentHash === hash &&
        (t.personaId === personaId || t.personaId === '*'),
    )
    .toArray();
  if (rows.length) await db.memoryTombstones.bulkDelete(rows.map((r) => r.id));
}

export async function insertNovelFacts(
  rows: MemoryFact[],
  opts: { allowRewrite?: boolean } = {},
): Promise<{ added: boolean; id: string; action: string }[]> {
  return db.transaction(
    'rw',
    db.memoryFacts,
    db.memoryTombstones,
    async () => {
      const results: { added: boolean; id: string; action: string }[] = [];
      for (const raw of rows) {
        const row = hydrateFact({
          ...raw,
          normalizedContent: normalizeMemoryText(raw.text),
        });
        if (!opts.allowRewrite && (await hasTombstone(row.personaId, row.text))) {
          results.push({ added: false, id: row.id, action: 'tombstone' });
          continue;
        }
        const pool = (
          await db.memoryFacts.where({ personaId: row.personaId }).toArray()
        ).map(hydrateFact);
        const match = classifyAgainstExisting(row, pool);
        const plan = planEvolution(match, row);
        if (plan.action === 'skip' && plan.targetId) {
          results.push({ added: false, id: plan.targetId, action: 'skip' });
          continue;
        }
        if ((plan.action === 'merge' || plan.action === 'skip') && match.existing) {
          const existing = hydrateFact(match.existing);
          if (existing.archived || existing.forgotten || existing.status === 'forgotten') {
            results.push({ added: false, id: existing.id, action: 'suppressed' });
            continue;
          }
          const now = Date.now();
          await db.memoryFacts.update(existing.id, {
            confirmationCount: (existing.confirmationCount ?? 0) + 1,
            lastConfirmedAt: now,
            sourceMessageIds: unique([
              ...(existing.sourceMessageIds ?? []),
              ...(row.sourceMessageIds ?? []),
              row.messageId,
            ]),
            updatedAt: isProtected(existing) ? existing.updatedAt : now,
          });
          results.push({ added: false, id: existing.id, action: 'merge' });
          continue;
        }
        if (plan.action === 'supersede' && match.existing) {
          const existing = hydrateFact(match.existing);
          if (existing.locked) {
            results.push({ added: false, id: existing.id, action: 'locked' });
            continue;
          }
          const now = Date.now();
          await db.memoryFacts.update(existing.id, {
            ...applyHistoricalPatch(existing, now),
            supersededBy: row.id,
          });
          await db.memoryFacts.add({
            ...row,
            supersedes: existing.id,
            version: 1,
          });
          results.push({ added: true, id: row.id, action: 'supersede' });
          continue;
        }
        if (plan.action === 'conflict' && match.existing) {
          const group = match.existing.contradictionGroup ?? match.existing.id;
          await db.memoryFacts.update(match.existing.id, {
            status: 'conflict',
            contradictionGroup: group,
            updatedAt: Date.now(),
          });
          await db.memoryFacts.add({
            ...row,
            status: 'conflict',
            contradictionGroup: group,
          });
          results.push({ added: true, id: row.id, action: 'conflict' });
          continue;
        }
        await db.memoryFacts.add(row);
        results.push({ added: true, id: row.id, action: 'insert' });
      }
      invalidateMemoryCache();
      return results;
    },
  );
}

function unique(ids: string[]): string[] {
  return [...new Set(ids.filter(Boolean))];
}

export async function updateFactProtected(
  id: string,
  patch: Partial<MemoryFact>,
  opts: { actor: 'user' | 'tool' | 'background' },
): Promise<{ ok: boolean; error?: string }> {
  const { looksLikeSecret } = await import('./secrets');
  const result = await db.transaction('rw', db.memoryFacts, db.memoryTombstones, async () => {
    const current = await db.memoryFacts.get(id);
    if (!current) return { ok: false, error: 'not found' };
    const fact = hydrateFact(current);
    if (opts.actor !== 'user' && isProtected(fact)) {
      return { ok: false, error: 'protected' };
    }
    if (patch.text) {
      if (looksLikeSecret(patch.text)) return { ok: false, error: 'secret rejected' };
      if (await hasTombstone(fact.personaId, patch.text)) {
        return { ok: false, error: 'tombstone' };
      }
    }
    const nextVersion = (fact.version ?? 1) + 1;
    await db.memoryFacts.update(id, {
      ...patch,
      version: nextVersion,
      updatedAt: Date.now(),
      normalizedContent: patch.text
        ? normalizeMemoryText(patch.text)
        : fact.normalizedContent,
    });
    return { ok: true, personaId: fact.personaId };
  });
  if (!result.ok) return { ok: false, error: result.error };
  invalidateMemoryCache();
  if (result.personaId) {
    const { refreshProfile } = await import('./ops');
    await refreshProfile(result.personaId);
  }
  return { ok: true };
}
