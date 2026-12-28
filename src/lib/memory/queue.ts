import { db, getSettings } from '../../db';
import type { MemoryJob } from '../../types';
import { newId } from '../id';
import { extractAndStoreFacts } from './extract';
import { refreshProfile, applyTombstonesToFacts } from './ops';
import { hydrateFact } from './model';
import { invalidateMemoryCache } from './store';

const MAX_ATTEMPTS = 5;
const RUNNING_LEASE_MS = 120_000;
const LEASE_HEARTBEAT_MS = 30_000;
const DECAY_WINDOW_MS = 180 * 24 * 3600 * 1000;
let pumping = false;
let loopTimer: ReturnType<typeof setTimeout> | null = null;
let clockNow = () => Date.now();
let extractRunner = extractAndStoreFacts;
const activeClaims = new Map<string, string>();
const heartbeatTimers = new Map<string, ReturnType<typeof setInterval>>();

export function isMemoryQueuePumping(): boolean {
  return pumping;
}

export function setMemoryQueueClock(now: () => number): void {
  clockNow = now;
}

export function resetMemoryQueueClock(): void {
  clockNow = () => Date.now();
}

export function setMemoryQueueExtractRunner(
  runner: typeof extractAndStoreFacts | null,
): void {
  extractRunner = runner ?? extractAndStoreFacts;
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
  const now = clockNow();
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
    await pumpMemoryQueueUnlocked();
  } finally {
    pumping = false;
  }
}

/** Second page instance: IndexedDB claim/lease is the mutex, not the local pumping flag. */
export async function pumpMemoryQueuePeer(): Promise<void> {
  await pumpMemoryQueueUnlocked();
}

async function pumpMemoryQueueUnlocked(): Promise<void> {
  const settings = await getSettings();
  if (!settings.memoryEnabled) return;
  if (settings.memoryAutoMaintain === false) return;
  await reclaimStaleRunning();
  const now = clockNow();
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
}

async function reclaimStaleRunning(): Promise<void> {
  const now = clockNow();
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
          claimToken: '',
        });
        return;
      }
      await db.memoryJobs.update(current.id, {
        status: 'pending',
        nextRunAt: now,
        lastError: 'reclaimed stale running job',
        updatedAt: now,
        claimToken: '',
      });
    });
  }
}

async function claimJob(job: MemoryJob): Promise<{ token: string; version: number } | null> {
  return db.transaction('rw', db.memoryJobs, async () => {
    const current = await db.memoryJobs.get(job.id);
    if (!current) return null;
    const now = clockNow();
    if (current.status === 'running' && now - current.updatedAt < RUNNING_LEASE_MS) {
      return null;
    }
    if (current.status !== 'pending' && current.status !== 'error' && current.status !== 'running') {
      return null;
    }
    if (current.attempts >= MAX_ATTEMPTS) {
      await db.memoryJobs.update(job.id, {
        status: 'error',
        lastError: current.lastError ?? 'exhausted retries',
        updatedAt: now,
        claimToken: '',
      });
      return null;
    }
    const token = newId();
    const version = (current.claimVersion ?? 0) + 1;
    await db.memoryJobs.update(job.id, {
      status: 'running',
      attempts: current.attempts + 1,
      updatedAt: now,
      claimToken: token,
      claimVersion: version,
    });
    return { token, version };
  });
}

export async function renewActiveLeases(): Promise<void> {
  const now = clockNow();
  for (const [jobId, token] of activeClaims) {
    await db.transaction('rw', db.memoryJobs, async () => {
      const current = await db.memoryJobs.get(jobId);
      if (!current || current.status !== 'running' || current.claimToken !== token) {
        stopHeartbeat(jobId);
        activeClaims.delete(jobId);
        return;
      }
      await db.memoryJobs.update(jobId, { updatedAt: now });
    });
  }
}

export function abandonMemoryQueueClaimsForTests(): void {
  for (const jobId of [...heartbeatTimers.keys()]) stopHeartbeat(jobId);
  activeClaims.clear();
}

function startHeartbeat(jobId: string, token: string): void {
  stopHeartbeat(jobId);
  activeClaims.set(jobId, token);
  const timer = setInterval(() => {
    void renewActiveLeases();
  }, LEASE_HEARTBEAT_MS);
  heartbeatTimers.set(jobId, timer);
}

function stopHeartbeat(jobId: string): void {
  const timer = heartbeatTimers.get(jobId);
  if (timer) clearInterval(timer);
  heartbeatTimers.delete(jobId);
  activeClaims.delete(jobId);
}

async function finishClaimedJob(
  jobId: string,
  token: string,
  patch: Partial<MemoryJob>,
): Promise<boolean> {
  return db.transaction('rw', db.memoryJobs, async () => {
    const current = await db.memoryJobs.get(jobId);
    if (!current || current.claimToken !== token || current.status !== 'running') {
      return false;
    }
    await db.memoryJobs.update(jobId, {
      ...patch,
      updatedAt: clockNow(),
    });
    return true;
  });
}

async function runJob(job: MemoryJob): Promise<void> {
  const claimed = await claimJob(job);
  if (!claimed) return;
  startHeartbeat(job.id, claimed.token);
  try {
    const settings = await getSettings();
    if (!settings.memoryEnabled) {
      await finishClaimedJob(job.id, claimed.token, {
        status: 'pending',
        nextRunAt: clockNow() + 60_000,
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
      const result = await extractRunner({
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
    await finishClaimedJob(job.id, claimed.token, { status: 'done', claimToken: claimed.token });
  } catch (err) {
    const current = await db.memoryJobs.get(job.id);
    const attempts = current?.attempts ?? job.attempts + 1;
    const delay = Math.min(30 * 60_000, 2000 * 2 ** attempts);
    await finishClaimedJob(job.id, claimed.token, {
      status: 'error',
      lastError: err instanceof Error ? err.message : String(err),
      nextRunAt: clockNow() + delay,
    });
  } finally {
    stopHeartbeat(job.id);
  }
}

export async function maintainOnce(now = clockNow()): Promise<void> {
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
