import { db, getSettings } from '../../db';
import type { MemoryJob } from '../../types';
import { newId } from '../id';
import { extractAndStoreFacts } from './extract';
import { refreshProfile, applyTombstonesToFacts } from './ops';
import { hydrateFact } from './model';
import { invalidateMemoryCache } from './store';

const MAX_ATTEMPTS = 5;
let pumping = false;
let loopTimer: ReturnType<typeof setTimeout> | null = null;

export function bootstrapMemoryQueue(): void {
  if (loopTimer !== null) return;
  loopTimer = setTimeout(() => void loop(), 2500);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void pumpMemoryQueue();
    });
  }
}

async function loop(): Promise<void> {
  loopTimer = null;
  try {
    await pumpMemoryQueue();
  } catch {
    // never block UI
  }
  loopTimer = setTimeout(() => void loop(), 45_000);
}

export async function enqueueMemoryJob(
  job: Omit<MemoryJob, 'id' | 'status' | 'attempts' | 'createdAt' | 'updatedAt' | 'nextRunAt'> & {
    nextRunAt?: number;
  },
): Promise<void> {
  const existing = await db.memoryJobs
    .where('idempotencyKey')
    .equals(job.idempotencyKey)
    .first();
  if (existing && (existing.status === 'pending' || existing.status === 'running' || existing.status === 'done')) {
    return;
  }
  const now = Date.now();
  await db.memoryJobs.put({
    id: existing?.id ?? newId(),
    kind: job.kind,
    idempotencyKey: job.idempotencyKey,
    status: 'pending',
    attempts: existing?.attempts ?? 0,
    nextRunAt: job.nextRunAt ?? now,
    payload: job.payload,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  });
}

export async function pumpMemoryQueue(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    const settings = await getSettings();
    if (!settings.memoryEnabled) return;
    if (settings.memoryAutoMaintain === false) return;
    const now = Date.now();
    const jobs = await db.memoryJobs
      .where('status')
      .anyOf(['pending', 'error'])
      .toArray();
    const due = jobs
      .filter((j) => j.nextRunAt <= now && j.attempts < MAX_ATTEMPTS)
      .sort((a, b) => a.nextRunAt - b.nextRunAt)
      .slice(0, 4);
    for (const job of due) {
      await runJob(job);
    }
    await maintainOnce();
  } finally {
    pumping = false;
  }
}

async function runJob(job: MemoryJob): Promise<void> {
  await db.memoryJobs.update(job.id, {
    status: 'running',
    attempts: job.attempts + 1,
    updatedAt: Date.now(),
  });
  try {
    if (job.kind === 'extract') {
      const personaId = String(job.payload.personaId ?? '');
      const conversationId = String(job.payload.conversationId ?? '');
      const userMessageId = String(job.payload.userMessageId ?? '');
      const assistantMessageId = String(job.payload.assistantMessageId ?? '');
      const persona = await db.personas.get(personaId);
      const userMessage = await db.messages.get(userMessageId);
      const assistantMessage = await db.messages.get(assistantMessageId);
      if (persona && userMessage && assistantMessage) {
        await extractAndStoreFacts({
          persona,
          conversationId,
          userMessage,
          assistantMessage,
        });
        await refreshProfile(personaId);
      }
    } else if (job.kind === 'profile') {
      await refreshProfile(String(job.payload.personaId ?? ''));
    } else if (job.kind === 'maintain') {
      await maintainOnce();
    }
    await db.memoryJobs.update(job.id, { status: 'done', updatedAt: Date.now() });
  } catch (err) {
    const attempts = job.attempts + 1;
    const delay = Math.min(30 * 60_000, 2000 * 2 ** attempts);
    await db.memoryJobs.update(job.id, {
      status: 'error',
      lastError: err instanceof Error ? err.message : String(err),
      nextRunAt: Date.now() + delay,
      updatedAt: Date.now(),
    });
  }
}

async function maintainOnce(): Promise<void> {
  await applyTombstonesToFacts();
  const now = Date.now();
  const facts = await db.memoryFacts.toArray();
  for (const raw of facts) {
    const f = hydrateFact(raw);
    if (f.locked || f.manuallyEdited) continue;
    if (f.layer === 'recent' && f.validUntil && f.validUntil < now && f.status === 'active') {
      await db.memoryFacts.update(f.id, {
        status: 'pending',
        updatedAt: now,
      });
    }
    if (f.layer === 'semantic' && !f.userConfirmed && (f.confidence ?? 0.7) > 0.45) {
      const age = now - (f.lastConfirmedAt ?? f.createdAt);
      if (age > 180 * 24 * 3600 * 1000) {
        await db.memoryFacts.update(f.id, {
          confidence: Math.max(0.45, (f.confidence ?? 0.7) - 0.05),
        });
      }
    }
  }
  invalidateMemoryCache();
}

export async function queueStatus(): Promise<{
  pending: number;
  error: number;
  running: number;
}> {
  const jobs = await db.memoryJobs.toArray();
  return {
    pending: jobs.filter((j) => j.status === 'pending').length,
    error: jobs.filter((j) => j.status === 'error').length,
    running: jobs.filter((j) => j.status === 'running').length,
  };
}
