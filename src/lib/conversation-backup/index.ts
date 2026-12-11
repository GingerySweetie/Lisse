/**
 * Weekly conversation backup.
 *
 * On the chosen weekday at writeHour, write every conversation into the
 * folder the user picked (Android SAF export folder, or a Chromium
 * directory handle). If the app was closed, the next open catches up the
 * latest missed slot — one file, not a copy for every skipped week.
 */

import { db, getSettings } from '../../db';
import {
  exportAllConversationsZip,
  exportConversationsJson,
} from '../export';
import type { ExportProgressCallback } from '../export-progress';
import {
  FIRST_CHECK_MS,
  TICK_MS,
  mergeConversationBackupCfg,
} from './defaults';
import {
  describeBackupDestination,
  writeBackupBlob,
  type FolderBlockReason,
} from './folder';
import {
  backupIsDue,
  dueBackupSlot,
  weeklyBackupFilename,
  type BackupFormat,
} from './schedule';

export {
  DEFAULT_CONVERSATION_BACKUP,
  WEEKDAY_LABELS,
  mergeConversationBackupCfg,
} from './defaults';
export {
  describeBackupDestination,
  isFolderPickerCancel,
  isWebBackupFolderPickerAvailable,
  pickConversationBackupFolder,
  reauthorizeWebBackupFolder,
} from './folder';
export type { BackupDestination } from './folder';
export { backupIsDue, dueBackupSlot, weeklyBackupFilename } from './schedule';

const STATE_KEY = 'conversation_backup_state';

export interface ConversationBackupState {
  lastWeekKey: string | null;
  lastAt: number | null;
  lastFilename: string | null;
  lastCount: number | null;
  lastFormat: BackupFormat | null;
  lastFolderLabel: string | null;
  lastError: string | null;
}

const EMPTY_STATE: ConversationBackupState = {
  lastWeekKey: null,
  lastAt: null,
  lastFilename: null,
  lastCount: null,
  lastFormat: null,
  lastFolderLabel: null,
  lastError: null,
};

const BLOCK_MESSAGE: Record<FolderBlockReason, string> = {
  'no-folder': '还没选择保存文件夹',
  permission: '文件夹权限失效，请重新选择或授权',
  unsupported: '当前环境不能直接写入文件夹（需要 Android 应用，或 Chrome / Edge）',
};

export type ConversationBackupRunResult =
  | { status: 'disabled' }
  | { status: 'not-due'; weekKey: string }
  | { status: 'busy' }
  | { status: 'empty'; weekKey: string }
  | { status: 'no-folder' | 'permission' | 'unsupported' }
  | {
      status: 'ok';
      weekKey: string;
      filename: string;
      count: number;
      folderLabel: string;
    }
  | { status: 'error'; message: string };

let loopTimer: ReturnType<typeof setTimeout> | null = null;
let tickInFlight = false;

/** Call once on app mount. Idempotent. */
export function bootstrapConversationBackup(): void {
  if (loopTimer !== null) return;
  loopTimer = setTimeout(() => void loop(), FIRST_CHECK_MS);
}

async function loop(): Promise<void> {
  loopTimer = null;
  try {
    await conversationBackupTick();
  } catch (err) {
    console.error('[conversation-backup] tick error', err);
  }
  loopTimer = setTimeout(() => void loop(), TICK_MS);
}

export async function getConversationBackupState(): Promise<ConversationBackupState> {
  try {
    const row = await db.kv.get(STATE_KEY);
    if (!row || typeof row.value !== 'object' || row.value === null) {
      return { ...EMPTY_STATE };
    }
    const value = row.value as Partial<ConversationBackupState>;
    const format = value.lastFormat;
    return {
      lastWeekKey: typeof value.lastWeekKey === 'string' ? value.lastWeekKey : null,
      lastAt: typeof value.lastAt === 'number' ? value.lastAt : null,
      lastFilename: typeof value.lastFilename === 'string' ? value.lastFilename : null,
      lastCount: typeof value.lastCount === 'number' ? value.lastCount : null,
      lastFormat:
        format === 'markdown' || format === 'text' || format === 'json' ? format : null,
      lastFolderLabel:
        typeof value.lastFolderLabel === 'string' ? value.lastFolderLabel : null,
      lastError: typeof value.lastError === 'string' ? value.lastError : null,
    };
  } catch {
    return { ...EMPTY_STATE };
  }
}

async function putState(next: ConversationBackupState): Promise<void> {
  await db.kv.put({ key: STATE_KEY, value: next });
}

export async function clearConversationBackupError(): Promise<void> {
  const prev = await getConversationBackupState();
  if (!prev.lastError) return;
  await putState({ ...prev, lastError: null });
}

export function describeBackupResult(result: ConversationBackupRunResult): string {
  switch (result.status) {
    case 'ok':
      return `已写入 ${result.count} 条对话：${result.filename}（${result.folderLabel}）`;
    case 'not-due':
      return '这一周的备份已经有了，到下个备份日再写。';
    case 'empty':
      return '还没有对话，先不写文件。';
    case 'disabled':
      return '每周备份是关着的。';
    case 'busy':
      return '已经有一次备份在进行。';
    case 'no-folder':
    case 'permission':
    case 'unsupported':
      return BLOCK_MESSAGE[result.status];
    case 'error':
      return result.message;
  }
}

/**
 * One scheduler tick. `force` writes even when the switch is off or this
 * week's file already exists (Settings / 数据页「立即备份」).
 */
export async function conversationBackupTick(opts?: {
  force?: boolean;
  onProgress?: ExportProgressCallback;
}): Promise<ConversationBackupRunResult> {
  if (tickInFlight) return { status: 'busy' };
  tickInFlight = true;
  try {
    const settings = await getSettings();
    const cfg = mergeConversationBackupCfg(settings.conversationBackup);
    if (!cfg.enabled && !opts?.force) return { status: 'disabled' };

    const weekKey = dueBackupSlot(new Date(), cfg.weekday, cfg.writeHour);
    const prev = await getConversationBackupState();
    if (!opts?.force && !backupIsDue(prev.lastWeekKey, weekKey)) {
      return { status: 'not-due', weekKey };
    }

    const dest = await describeBackupDestination();
    if (dest.kind === 'unsupported') {
      await putState({ ...prev, lastError: BLOCK_MESSAGE.unsupported });
      return { status: 'unsupported' };
    }
    if (dest.permission !== 'granted') {
      const reason: FolderBlockReason =
        dest.permission === 'missing' ? 'no-folder' : 'permission';
      await putState({ ...prev, lastError: BLOCK_MESSAGE[reason] });
      return { status: reason };
    }

    const count = await db.conversations.count();
    if (count === 0) return { status: 'empty', weekKey };

    opts?.onProgress?.({
      done: 0,
      total: count,
      percent: 0,
      label: '准备打包对话…',
      phase: 'prepare',
    });

    const filename = weeklyBackupFilename(weekKey, cfg.format);
    let blob: Blob;
    let exportedCount = count;
    if (cfg.format === 'json') {
      const exported = await exportConversationsJson({
        scope: cfg.scope,
        onProgress: opts?.onProgress,
      });
      blob = new Blob([exported.content], { type: 'application/json;charset=utf-8' });
      exportedCount = exported.count;
    } else {
      const exported = await exportAllConversationsZip({
        format: cfg.format,
        scope: cfg.scope,
        onProgress: opts?.onProgress,
      });
      blob = exported.blob;
      exportedCount = exported.count;
    }

    const written = await writeBackupBlob(blob, filename);
    if (!written.ok) {
      await putState({ ...prev, lastError: BLOCK_MESSAGE[written.reason] });
      return { status: written.reason };
    }

    await putState({
      lastWeekKey: weekKey,
      lastAt: Date.now(),
      lastFilename: filename,
      lastCount: exportedCount,
      lastFormat: cfg.format,
      lastFolderLabel: written.label,
      lastError: null,
    });
    return {
      status: 'ok',
      weekKey,
      filename,
      count: exportedCount,
      folderLabel: written.label,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    try {
      const prev = await getConversationBackupState();
      await putState({ ...prev, lastError: message });
    } catch {
      // IDB may be the thing that failed.
    }
    return { status: 'error', message };
  } finally {
    tickInFlight = false;
  }
}
