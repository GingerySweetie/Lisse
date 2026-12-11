import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { CalendarDays, FolderCheck, FolderOpen, ShieldAlert } from 'lucide-react';
import { getSettings, saveSettings } from '../db';
import {
  WEEKDAY_LABELS,
  clearConversationBackupError,
  conversationBackupTick,
  describeBackupDestination,
  describeBackupResult,
  getConversationBackupState,
  isFolderPickerCancel,
  mergeConversationBackupCfg,
  pickConversationBackupFolder,
  reauthorizeWebBackupFolder,
  type BackupDestination,
  type ConversationBackupRunResult,
} from '../lib/conversation-backup';
import type { ConversationBackupSettings } from '../types';

function formatWhen(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function WeeklyConversationBackup({
  onAndroidFolderChange,
  folderEpoch = '',
}: {
  /** Parent keeps the shared Android export-folder card in sync. */
  onAndroidFolderChange?: () => void;
  /** Changes when that card picks or loses its folder. */
  folderEpoch?: string;
}) {
  const settings = useLiveQuery(() => getSettings(), [], null);
  const record = useLiveQuery(() => getConversationBackupState(), [], null);
  const [dest, setDest] = useState<BackupDestination | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  async function refreshDest() {
    setDest(await describeBackupDestination());
  }

  useEffect(() => {
    let cancelled = false;
    void describeBackupDestination().then((next) => {
      if (!cancelled) setDest(next);
    });
    return () => {
      cancelled = true;
    };
  }, [folderEpoch]);

  if (!settings || !dest) return null;
  const cfg = mergeConversationBackupCfg(settings.conversationBackup);

  async function update(patch: Partial<ConversationBackupSettings>) {
    const next = { ...cfg, ...patch };
    await saveSettings({ conversationBackup: next });
    if (patch.enabled) {
      setBusy(true);
      setNote('正在检查这一周的备份…');
      try {
        const result = await conversationBackupTick();
        setNote(describeBackupResult(result));
      } catch (err) {
        setNote(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    }
  }

  async function handlePick() {
    setBusy(true);
    setNote('');
    try {
      const next = await pickConversationBackupFolder();
      setDest(next);
      if (next.kind === 'android') onAndroidFolderChange?.();
      await clearConversationBackupError();
      setNote(next.kind === 'unsupported' ? describeBackupResult({ status: 'unsupported' }) : '已记住这个文件夹。');
    } catch (err) {
      if (!isFolderPickerCancel(err)) {
        setNote(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleReauthorize() {
    setBusy(true);
    setNote('');
    try {
      const next = await reauthorizeWebBackupFolder();
      setDest(next);
      if (next.kind === 'web' && next.permission === 'granted') {
        await clearConversationBackupError();
        setNote('已重新授权，可以写入了。');
      } else {
        setNote('还没有拿到写入权限。');
      }
    } catch (err) {
      if (!isFolderPickerCancel(err)) {
        setNote(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRunNow() {
    setBusy(true);
    setNote('正在打包对话…');
    try {
      const result: ConversationBackupRunResult = await conversationBackupTick({
        force: true,
        onProgress: (progress) => setNote(progress.label),
      });
      setNote(describeBackupResult(result));
      if (result.status === 'permission' || result.status === 'no-folder') {
        await refreshDest();
      }
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const granted = dest.kind !== 'unsupported' && dest.permission === 'granted';
  const needsReauth = dest.kind === 'web' && (dest.permission === 'prompt' || dest.permission === 'denied');
  const folderLabel = dest.kind === 'unsupported' ? null : dest.label;

  return (
    <section className="endpoint-card !mt-0">
      <h3 className="flex items-center gap-2 text-base font-semibold text-ink-900">
        <CalendarDays size={18} className="text-lavender-600" />
        每周自动备份对话
      </h3>
      <p className="mt-1 text-sm text-ink-500">
        到了设定的星期和时间，把全部对话写进你选的文件夹。当时没打开的话，下次打开会补上最近这一档。
        Markdown / 纯文本是一个 ZIP，JSON 是单文件，可以在本页「Wisteria 对话 JSON」重新导入。
        这只备份对话，不含人格、记忆和接口密钥。
      </p>

      <label className="mt-4 flex items-center gap-2">
        <input
          type="checkbox"
          checked={cfg.enabled}
          onChange={(e) => void update({ enabled: e.target.checked })}
          className="h-4 w-4 accent-lavender-400"
        />
        <span className="text-sm text-ink-900">启用每周备份</span>
      </label>

      <div className="mt-4 grid gap-3 md:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-ink-500">星期</span>
          <select
            value={cfg.weekday}
            onChange={(e) => void update({ weekday: Number(e.target.value) })}
            className="rounded-lg border border-lavender-200 bg-white px-3 py-2 focus:border-lavender-300"
          >
            {WEEKDAY_LABELS.map((label, i) => (
              <option key={label} value={i}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-ink-500">时刻（本地时，0–23）</span>
          <input
            type="number"
            min={0}
            max={23}
            value={cfg.writeHour}
            onChange={(e) => void update({ writeHour: clampHourInput(e.target.value) })}
            className="rounded-lg border border-lavender-200 bg-white px-3 py-2 focus:border-lavender-300"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-ink-500">格式</span>
          <select
            value={cfg.format}
            onChange={(e) =>
              void update({
                format: e.target.value as ConversationBackupSettings['format'],
              })
            }
            className="rounded-lg border border-lavender-200 bg-white px-3 py-2 focus:border-lavender-300"
          >
            <option value="json">JSON（单文件，可重新导入）</option>
            <option value="markdown">Markdown（ZIP，每条一个 .md）</option>
            <option value="text">纯文本（ZIP，每条一个 .txt）</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs font-medium text-ink-500">范围</span>
          <select
            value={cfg.scope}
            onChange={(e) =>
              void update({
                scope: e.target.value as ConversationBackupSettings['scope'],
              })
            }
            className="rounded-lg border border-lavender-200 bg-white px-3 py-2 focus:border-lavender-300"
          >
            <option value="tree">完整树（含所有分支）</option>
            <option value="branch">当前显示的分支</option>
          </select>
        </label>
      </div>

      <div className="mt-4 rounded-xl border border-dashed border-lavender-300 bg-lavender-50/80 p-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-ink-900">保存位置</p>
            {folderLabel ? (
              <p className="mt-1 flex items-center gap-1.5 text-sm text-ink-600">
                <FolderCheck size={15} className="shrink-0 text-emerald-600" />
                <span className="truncate">{folderLabel}</span>
              </p>
            ) : (
              <p className="mt-1 text-sm text-ink-500">
                {dest.kind === 'unsupported'
                  ? '这个环境不能让页面直接写文件夹。用 Android 应用，或换 Chrome / Edge 打开后再选。'
                  : '还没选。选好之后每周都会写进同一个目录。'}
              </p>
            )}
            <p className="mt-1.5 text-xs text-ink-400">
              {dest.kind === 'android'
                ? '和上方「导出保存位置」是同一个目录，全量备份也会写到这里。'
                : dest.kind === 'web'
                  ? '授权记在这台设备的浏览器里。换浏览器或清掉站点数据后要再选一次。'
                  : '手动导出的下载按钮仍然可以用。'}
            </p>
          </div>
          {dest.kind !== 'unsupported' && (
            <div className="flex shrink-0 flex-wrap gap-2">
              {needsReauth && (
                <button
                  type="button"
                  onClick={() => void handleReauthorize()}
                  disabled={busy}
                  className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-semibold text-amber-900 transition hover:bg-amber-100 disabled:opacity-60"
                >
                  <ShieldAlert size={16} />
                  重新授权
                </button>
              )}
              <button
                type="button"
                onClick={() => void handlePick()}
                disabled={busy}
                className="flex items-center gap-2 rounded-xl bg-lavender-300 px-5 py-2.5 text-sm font-semibold text-ink-900 shadow-sm transition hover:bg-lavender-400 disabled:opacity-60"
              >
                <FolderOpen size={18} />
                {folderLabel ? '更改文件夹' : '选择文件夹'}
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void handleRunNow()}
          disabled={busy || !granted}
          className="flex items-center gap-1.5 rounded-lg bg-lavender-200 px-4 py-2 text-sm font-medium text-ink-900 transition hover:bg-lavender-300 disabled:opacity-60"
        >
          立即备份一次
        </button>
        {note && <span className="text-sm text-ink-600">{note}</span>}
      </div>

      {record?.lastAt != null && record.lastFilename && (
        <p className="mt-2 text-xs text-ink-400">
          上次写入：{formatWhen(record.lastAt)}
          {record.lastCount != null ? ` · ${record.lastCount} 条` : ''} · {record.lastFilename}
          {record.lastFolderLabel ? ` · ${record.lastFolderLabel}` : ''}
        </p>
      )}

      {record?.lastError && !note && (
        <div className="mt-3 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <ShieldAlert size={15} className="mt-0.5 shrink-0 text-amber-500" />
          <span>{record.lastError}</span>
        </div>
      )}
    </section>
  );
}

function clampHourInput(raw: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 9;
  return Math.min(23, Math.max(0, Math.floor(n)));
}
