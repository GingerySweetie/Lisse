/**
 * When the weekly conversation backup should write.
 * Pure — no imports, so node --test can load this file directly.
 *
 * One slot per week: the latest weekday+hour that has already arrived.
 * Catch-up writes that one slot, not a stack of identical older snapshots.
 */

export type BackupFormat = 'markdown' | 'text' | 'json';
export type BackupScope = 'branch' | 'tree';

const WEEK_KEY = /^\d{4}-\d{2}-\d{2}$/;

export function clampWeekday(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(6, Math.max(0, Math.floor(n)));
}

export function clampHour(n: number): number {
  if (!Number.isFinite(n)) return 9;
  return Math.min(23, Math.max(0, Math.floor(n)));
}

export function clampFormat(value: unknown): BackupFormat {
  return value === 'markdown' || value === 'text' || value === 'json'
    ? value
    : 'json';
}

export function clampScope(value: unknown): BackupScope {
  return value === 'branch' ? 'branch' : 'tree';
}

function formatLocalDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Local date (YYYY-MM-DD) of the most recent backup slot.
 * On the chosen weekday before writeHour, the slot is still last week's.
 */
export function dueBackupSlot(now: Date, weekday: number, writeHour: number): string {
  const wd = clampWeekday(weekday);
  const hour = clampHour(writeHour);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let delta = (today.getDay() - wd + 7) % 7;
  if (delta === 0 && now.getHours() < hour) delta = 7;
  const slot = new Date(today);
  slot.setDate(slot.getDate() - delta);
  return formatLocalDate(slot);
}

/** True when this slot has not been written yet. Garbage keys count as never. */
export function backupIsDue(lastWeekKey: string | null, dueKey: string): boolean {
  if (!lastWeekKey || !WEEK_KEY.test(lastWeekKey)) return true;
  return lastWeekKey < dueKey;
}

export function weeklyBackupFilename(weekKey: string, format: BackupFormat): string {
  const tag = weekKey.replace(/-/g, '');
  if (format === 'json') return `lisse-conversations-weekly-${tag}.json`;
  return `lisse-conversations-weekly-${tag}.zip`;
}
