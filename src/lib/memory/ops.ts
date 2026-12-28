import { db } from '../../db';
import type { MemoryFact } from '../../types';
import {
  clearTombstoneForRewrite,
  invalidateMemoryCache,
  updateFactProtected,
  writeTombstone,
} from './store';
import { hydrateFact } from './model';
import { rebuildProfileClaims, profileIdFor } from './profile-local';
import { contentHash } from './normalize';

export async function forgetFact(
  id: string,
  opts: { physical?: boolean; actor: 'user' | 'tool' },
): Promise<{ ok: boolean; error?: string }> {
  const fact = await db.memoryFacts.get(id);
  if (!fact) return { ok: false, error: 'not found' };
  if (opts.actor === 'tool' && (fact.locked || fact.pinned || fact.manuallyEdited || fact.userConfirmed)) {
    return { ok: false, error: 'protected' };
  }
  await writeTombstone({
    personaId: fact.personaId,
    text: fact.text,
    reason: opts.physical ? 'delete' : 'forget',
    global: fact.sharingScope === 'user',
  });
  if (opts.physical) {
    await db.memoryFacts.delete(id);
  } else {
    await db.memoryFacts.update(id, {
      archived: true,
      forgotten: true,
      status: 'forgotten',
      embedding: [],
      updatedAt: Date.now(),
    });
  }
  invalidateMemoryCache();
  await refreshProfile(fact.personaId);
  await invalidateContinuityForText(fact.personaId, fact.text);
  return { ok: true };
}

async function invalidateContinuityForText(personaId: string, text: string): Promise<void> {
  const { invalidateContinuityText } = await import('./continuity-local');
  const rows = await db.memoryContinuity.where({ personaId }).toArray();
  for (const row of rows) {
    await db.memoryContinuity.put(invalidateContinuityText(row, text));
  }
}

export async function archiveFact(id: string, archived: boolean): Promise<void> {
  const fact = await db.memoryFacts.get(id);
  if (!fact) return;
  if (archived) {
    await writeTombstone({
      personaId: fact.personaId,
      text: fact.text,
      reason: 'archive',
    });
  } else if (!fact.forgotten) {
    await clearTombstoneForRewrite(fact.personaId, fact.text);
  }
  await db.memoryFacts.update(id, {
    archived,
    forgotten: archived ? fact.forgotten : false,
    status: archived ? 'archived' : 'active',
    updatedAt: Date.now(),
  });
  invalidateMemoryCache();
  await refreshProfile(fact.personaId);
}

export async function userEditFact(
  id: string,
  text: string,
): Promise<{ ok: boolean; error?: string }> {
  const result = await updateFactProtected(
    id,
    { text, manuallyEdited: true, userConfirmed: true, lastConfirmedAt: Date.now() },
    { actor: 'user' },
  );
  const fact = await db.memoryFacts.get(id);
  if (fact) {
    await refreshProfile(fact.personaId);
    await invalidateContinuityForText(fact.personaId, fact.text);
  }
  return result;
}

export async function confirmFact(id: string): Promise<void> {
  await db.memoryFacts.update(id, {
    userConfirmed: true,
    lastConfirmedAt: Date.now(),
    confirmationCount: ((await db.memoryFacts.get(id))?.confirmationCount ?? 0) + 1,
    updatedAt: Date.now(),
  });
  invalidateMemoryCache();
}

export async function setFactLocked(id: string, locked: boolean): Promise<void> {
  await db.memoryFacts.update(id, { locked, updatedAt: Date.now() });
  invalidateMemoryCache();
}

export async function setFactPinned(id: string, pinned: boolean): Promise<void> {
  await db.memoryFacts.update(id, { pinned, updatedAt: Date.now() });
  invalidateMemoryCache();
}

export async function setSharingScope(
  id: string,
  sharingScope: MemoryFact['sharingScope'],
): Promise<void> {
  const fact = await db.memoryFacts.get(id);
  await db.memoryFacts.update(id, { sharingScope, updatedAt: Date.now() });
  invalidateMemoryCache();
  if (fact) await refreshProfile(fact.personaId);
}

export async function allowRewrite(personaId: string, text: string): Promise<void> {
  await clearTombstoneForRewrite(personaId, text);
}

export async function refreshProfile(personaId: string): Promise<void> {
  const facts = (await db.memoryFacts.where({ personaId }).toArray()).map(hydrateFact);
  const prev = await db.memoryProfiles.get(profileIdFor(personaId));
  const next = rebuildProfileClaims(personaId, facts, prev);
  await db.memoryProfiles.put(next);
}

export async function applyTombstonesToFacts(): Promise<number> {
  const stones = await db.memoryTombstones.toArray();
  if (stones.length === 0) return 0;
  const facts = await db.memoryFacts.toArray();
  let n = 0;
  for (const fact of facts) {
    const hashMatch = stones.find(
      (s) =>
        (s.personaId === fact.personaId || s.personaId === '*') &&
        s.contentHash === contentHash(fact.text),
    );
    if (!hashMatch) continue;
    if (fact.forgotten || fact.status === 'forgotten') continue;
    await db.memoryFacts.update(fact.id, {
      archived: true,
      forgotten: true,
      status: 'forgotten',
      embedding: [],
      updatedAt: Date.now(),
    });
    n += 1;
  }
  invalidateMemoryCache();
  return n;
}
