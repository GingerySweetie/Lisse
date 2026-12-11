import { db } from '../../db';
import {
  getValidBackupFolder,
  isBackupFolderPickerAvailable,
  pickBackupFolder,
  saveBlobToBackupFolder,
  clearBackupFolder,
} from '../backup-location';

const WEB_HANDLE_KEY = 'conversation_backup_dir_handle';
const WEB_LABEL_KEY = 'conversation_backup_dir_label';

export type FolderBlockReason = 'no-folder' | 'permission' | 'unsupported';

export type BackupDestination =
  | {
      kind: 'android' | 'web';
      label: string | null;
      permission: 'granted' | 'prompt' | 'denied' | 'missing';
    }
  | { kind: 'unsupported' };

export type WriteToFolderResult =
  | { ok: true; label: string }
  | { ok: false; reason: FolderBlockReason };

/** File System Access permission methods are missing from this DOM lib. */
interface WritableDirectoryHandle extends FileSystemDirectoryHandle {
  queryPermission(descriptor?: {
    mode?: 'read' | 'readwrite';
  }): Promise<PermissionState>;
  requestPermission(descriptor?: {
    mode?: 'read' | 'readwrite';
  }): Promise<PermissionState>;
}

function isDirectoryHandle(value: unknown): value is WritableDirectoryHandle {
  if (typeof value !== 'object' || value === null) return false;
  const handle = value as WritableDirectoryHandle;
  return (
    handle.kind === 'directory' &&
    typeof handle.queryPermission === 'function' &&
    typeof handle.getFileHandle === 'function'
  );
}

type DirectoryPicker = (options?: {
  id?: string;
  mode?: 'read' | 'readwrite';
}) => Promise<FileSystemDirectoryHandle>;

function directoryPicker(): DirectoryPicker | null {
  if (typeof window === 'undefined') return null;
  const picker = (window as Window & { showDirectoryPicker?: DirectoryPicker })
    .showDirectoryPicker;
  return typeof picker === 'function' ? picker : null;
}

export function isWebBackupFolderPickerAvailable(): boolean {
  return !isBackupFolderPickerAvailable() && directoryPicker() !== null;
}

async function readWebFolder(): Promise<{
  handle: WritableDirectoryHandle;
  label: string;
} | null> {
  try {
    const [handleRow, labelRow] = await Promise.all([
      db.kv.get(WEB_HANDLE_KEY),
      db.kv.get(WEB_LABEL_KEY),
    ]);
    if (!isDirectoryHandle(handleRow?.value)) return null;
    const label =
      typeof labelRow?.value === 'string' && labelRow.value
        ? labelRow.value
        : handleRow.value.name || '已选文件夹';
    return { handle: handleRow.value, label };
  } catch {
    return null;
  }
}

async function webPermission(
  handle: WritableDirectoryHandle,
): Promise<'granted' | 'prompt' | 'denied'> {
  try {
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm === 'granted' || perm === 'denied') return perm;
    return 'prompt';
  } catch {
    return 'prompt';
  }
}

export async function describeBackupDestination(): Promise<BackupDestination> {
  if (isBackupFolderPickerAvailable()) {
    const folder = await getValidBackupFolder();
    if (!folder) return { kind: 'android', label: null, permission: 'missing' };
    return { kind: 'android', label: folder.label, permission: 'granted' };
  }

  if (!isWebBackupFolderPickerAvailable()) return { kind: 'unsupported' };

  const stored = await readWebFolder();
  if (!stored) return { kind: 'web', label: null, permission: 'missing' };
  const permission = await webPermission(stored.handle);
  return { kind: 'web', label: stored.label, permission };
}

export function isFolderPickerCancel(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('用户取消了选择');
}

/** Android reuses the shared SAF export folder. Web stores its own directory handle. */
export async function pickConversationBackupFolder(): Promise<BackupDestination> {
  if (isBackupFolderPickerAvailable()) {
    await pickBackupFolder();
    return describeBackupDestination();
  }
  if (!isWebBackupFolderPickerAvailable()) return { kind: 'unsupported' };

  const picker = directoryPicker();
  if (!picker) return { kind: 'unsupported' };
  const handle = await picker({
    id: 'lisse-weekly-conversations',
    mode: 'readwrite',
  });
  const label = handle.name || '已选文件夹';
  await db.kv.put({ key: WEB_HANDLE_KEY, value: handle });
  await db.kv.put({ key: WEB_LABEL_KEY, value: label });
  return { kind: 'web', label, permission: 'granted' };
}

/** User-gesture re-grant for a stored web directory handle. */
export async function reauthorizeWebBackupFolder(): Promise<BackupDestination> {
  const stored = await readWebFolder();
  if (!stored) return describeBackupDestination();
  try {
    await stored.handle.requestPermission({ mode: 'readwrite' });
  } catch (err) {
    if (!isFolderPickerCancel(err)) {
      console.warn('[conversation-backup] reauthorize failed', err);
    }
  }
  return describeBackupDestination();
}

export async function writeBackupBlob(
  blob: Blob,
  filename: string,
): Promise<WriteToFolderResult> {
  if (isBackupFolderPickerAvailable()) {
    const folder = await getValidBackupFolder();
    if (!folder) return { ok: false, reason: 'no-folder' };
    try {
      await saveBlobToBackupFolder(blob, filename, folder.uri);
      return { ok: true, label: folder.label };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('PERMISSION_LOST')) {
        await clearBackupFolder();
        return { ok: false, reason: 'permission' };
      }
      throw err;
    }
  }

  if (!isWebBackupFolderPickerAvailable()) {
    return { ok: false, reason: 'unsupported' };
  }

  const stored = await readWebFolder();
  if (!stored) return { ok: false, reason: 'no-folder' };
  if ((await webPermission(stored.handle)) !== 'granted') {
    return { ok: false, reason: 'permission' };
  }

  try {
    const fileHandle = await stored.handle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    try {
      await writable.write(blob);
      await writable.close();
    } catch (err) {
      try {
        await writable.abort();
      } catch {
        // The stream may already be closed.
      }
      throw err;
    }
    return { ok: true, label: stored.label };
  } catch (err) {
    if (
      err instanceof DOMException &&
      (err.name === 'NotAllowedError' || err.name === 'SecurityError')
    ) {
      return { ok: false, reason: 'permission' };
    }
    throw err;
  }
}
