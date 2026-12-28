import { db, getSettings } from '../../db';
import type { MemoryJob } from '../../types';
import { newId } from '../id';
import { extractAndStoreFacts } from './extract';
import { refreshProfile, applyTombstonesToFacts } from './ops';
import { hydrateFact } from './model';
import { invalidateMemoryCache } from './store';

const MAX_ATTEMPTS = 5;
const RUNNING_LEASE_MS = 120_000;
const DECAY_WINDOW_MS = 180 * 24 * 3600 * 1000;
let pumping = false;
let loopTimer: ReturnType<typeof setTimeout> | null = null;

export function isMemoryQueuePumping(): boolean {
  return pumping;
}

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
  const settings = await getSettings();
  if (!settings.memoryEnabled) return;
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
    await reclaimStaleRunning();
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

async function reclaimStaleRunning(): Promise<void> {
  const now = Date.now();
  const running = await db.memoryJobs.where('status').equals('running').toArray();
  for (const job of running) {
    await db.transaction('rw', db.memoryJobs, async () => {
      const current = await db.memoryJobs.get(job.id);
      if (!current || current.status !== 'running') return;
      if (now - current.updatedAt < RUNNING_LEASE_MS) return;
      if (current.attempts >= MAX_ATTEMPTS) {
        await db.memoryJobs.update(current.id, {
          status: 'error',
          lastError: 'exhausted retries after stale running crash',
          nextRunAt: now,
          updatedAt: now,
        });
        return;
      }
      await db.memoryJobs.update(current.id, {
        status: 'pending',
        nextRunAt: now,
        lastError: 'reclaimed stale running job',
        updatedAt: now,
      });
    });
  }
}

async function claimJob(job: MemoryJob): Promise<boolean> {
  return db.transaction('rw', db.memoryJobs, async () => {
    const current = await db.memoryJobs.get(job.id);
    if (!current) return false;
    if (current.status === 'running' && Date.now() - current.updatedAt < RUNNING_LEASE_MS) {
      return false;
    }
    if (current.status !== 'pending' && current.status !== 'error' && current.status !== 'running') {
      return false;
    }
    if (current.attempts >= MAX_ATTEMPTS) {
      await db.memoryJobs.update(job.id, {
        status: 'error',
        lastError: current.lastError ?? 'exhausted retries',
        updatedAt: Date.now(),
      });
      return false;
    }
    await db.memoryJobs.update(job.id, {
      status: 'running',
      attempts: current.attempts + 1,
      updatedAt: Date.now(),
    });
    return true;
  });
}

async function runJob(job: MemoryJob): Promise<void> {
  const claimed = await claimJob(job);
  if (!claimed) return;
  try {
    const settings = await getSettings();
    if (!settings.memoryEnabled) {
      await db.memoryJobs.update(job.id, {
        status: 'pending',
        nextRunAt: Date.now() + 60_000,
        updatedAt: Date.now(),
      });
      return;
    }
    if (job.kind === 'extract') {
      const personaId = String(job.payload.personaId ?? '');
      const conversationId = String(job.payload.conversationId ?? '');
      const userMessageId = String(job.payload.userMessageId ?? '');
      const assistantMessageId = String(job.payload.assistantMessageId ?? '');
      const persona = await db.personas.get(personaId);
      const userMessage = await db.messages.get(userMessageId);
      const assistantMessage = await db.messages.get(assistantMessageId);
      if (!persona || !userMessage || !assistantMessage) {
        throw new Error('extract payload missing');
      }
      const result = await extractAndStoreFacts({
        persona,
        conversationId,
        userMessage,
        assistantMessage,
      });
      if (result.error) throw new Error(result.error);
      await refreshProfile(personaId);
    } else if (job.kind === 'profile') {
      await refreshProfile(String(job.payload.personaId ?? ''));
    } else if (job.kind === 'maintain') {
      await maintainOnce();
    }
    await db.memoryJobs.update(job.id, { status: 'done', updatedAt: Date.now() });
  } catch (err) {
    const current = await db.memoryJobs.get(job.id);
    const attempts = current?.attempts ?? job.attempts + 1;
    const delay = Math.min(30 * 60_000, 2000 * 2 ** attempts);
    await db.memoryJobs.update(job.id, {
      status: attempts >= MAX_ATTEMPTS ? 'error' : 'error',
      lastError: err instanceof Error ? err.message : String(err),
      nextRunAt: Date.now() + delay,
      updatedAt: Date.now(),
    });
  }
}

export async function maintainOnce(now = Date.now()): Promise<void> {
  await applyTombstonesToFacts();
  const recent = await db.memoryFacts.where('layer').equals('recent').toArray();
  for (const raw of recent) {
    const f = hydrateFact(raw);
    if (f.locked || f.manuallyEdited || f.userConfirmed) continue;
    if (f.validUntil && f.validUntil < now && f.status === 'active') {
      await db.memoryFacts.update(f.id, {
        status: 'pending',
        updatedAt: now,
      });
    }
  }
  const semantic = await db.memoryFacts.where('layer').equals('semantic').toArray();
  for (const raw of semantic) {
    const f = hydrateFact(raw);
    if (f.locked || f.manuallyEdited || f.userConfirmed || f.pinned) continue;
    const anchor = f.lastDecayedAt ?? f.lastConfirmedAt ?? f.createdAt;
    if (now - anchor < DECAY_WINDOW_MS) continue;
    const current = f.confidence ?? 0.7;
    const next = current <= 0.45 ? current : Math.max(0.45, current - 0.05);
    if (next === current && f.lastDecayedAt) continue;
    await db.memoryFacts.update(f.id, {
      confidence: next,
      lastDecayedAt: now,
    });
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
