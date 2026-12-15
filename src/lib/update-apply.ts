/**
 * Pre-update backup, then service-worker reload.
 *
 * A failed backup stops the auto-apply flow and keeps the error.
 * Reload runs only after a successful backup, or when the user explicitly
 * continues without one. Both of those paths wait for in-flight chat and
 * consult writes immediately before reloading.
 */

export type UpdateBackupPhase = 'waiting' | 'backing' | 'done' | 'backup-failed';

export type UpdateApplyResult = 'applied' | 'postponed' | 'backup-failed';

export interface UpdateApplyIO {
  /** True once chat streams and consult / other durable writes have stopped. */
  waitUntilIdle: () => Promise<boolean>;
  touchSentinel: () => Promise<void>;
  downloadBackup: () => Promise<{ filename: string }>;
  noteBackup: () => void;
  updateServiceWorker: () => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  onPhase: (phase: UpdateBackupPhase) => void;
  onBackupNote: (filename: string) => void;
  onBackupError: (message: string) => void;
}

export async function waitUntilWritesIdle(
  isBusy: () => boolean,
  opts?: { timeoutMs?: number; intervalMs?: number },
): Promise<boolean> {
  const timeoutMs = opts?.timeoutMs ?? 15 * 60 * 1000;
  const intervalMs = opts?.intervalMs ?? 500;
  const deadline = Date.now() + timeoutMs;
  while (isBusy()) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return true;
}

export async function runBackupThenReload(
  io: UpdateApplyIO,
  opts?: { continueWithoutBackup?: boolean },
): Promise<UpdateApplyResult> {
  io.onPhase('waiting');
  if (!(await io.waitUntilIdle())) return 'postponed';

  try {
    await io.touchSentinel();
  } catch {
    // Sentinel is best-effort. A failed touch must not block the update.
  }

  if (!opts?.continueWithoutBackup) {
    io.onPhase('backing');
    try {
      const saved = await io.downloadBackup();
      io.onBackupNote(saved.filename);
      io.noteBackup();
      await io.sleep(900);
    } catch (err) {
      console.warn('[update] pre-update backup failed:', err);
      const message =
        err instanceof Error && err.message ? err.message : '备份失败';
      io.onPhase('backup-failed');
      io.onBackupError(message);
      // Leave the page where it is. Do not refresh.
      return 'backup-failed';
    }
    io.onPhase('done');
    await io.sleep(350);
  }

  // Backup success and an explicit「仍然更新」both wait here, so a reply
  // that started during the backup (or is still streaming) blocks reload.
  if (!(await io.waitUntilIdle())) return 'postponed';
  await io.updateServiceWorker();
  return 'applied';
}
