import { X } from 'lucide-react';

export interface SearchRow {
  key: string;
  label: string;
  context: string;
}

interface Props {
  query: string;
  onQuery: (value: string) => void;
  onSearch: () => void;
  onCancel: () => void;
  onClose: () => void;
  searching: boolean;
  emptyHint: string;
  notice?: string;
  rows: SearchRow[];
  onPick: (key: string) => void;
}

export default function SearchPanel({
  query,
  onQuery,
  onSearch,
  onCancel,
  onClose,
  searching,
  emptyHint,
  notice,
  rows,
  onPick,
}: Props) {
  return (
    <div className="reader-panel" role="dialog" aria-label="全文搜索">
      <div className="reader-sheet-head">
        <strong className="text-sm font-medium text-ink-900">全文搜索</strong>
        <button type="button" className="ml-auto rounded-full p-1 text-ink-500" onClick={onClose} aria-label="关闭搜索">
          <X size={16} />
        </button>
      </div>
      <form
        className="flex gap-2 px-3 py-2"
        onSubmit={(event) => {
          event.preventDefault();
          onSearch();
        }}
      >
        <input
          autoFocus
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          placeholder="搜正文"
          className="min-w-0 flex-1 rounded-xl border border-lavender-200 bg-white px-3 py-2 text-sm"
        />
        {searching ? (
          <button type="button" className="rounded-xl bg-rose-100 px-3 text-sm text-rose-600" onClick={onCancel}>
            取消
          </button>
        ) : (
          <button type="submit" className="rounded-xl bg-lavender-200/80 px-3 text-sm text-lavender-700">
            搜索
          </button>
        )}
      </form>
      <div className="reader-sheet-body">
        {notice && <p className="mb-2 text-sm text-ink-600">{notice}</p>}
        {!searching && !notice && rows.length === 0 && query.trim() && (
          <p className="text-sm text-ink-500">{emptyHint}</p>
        )}
        <ul className="space-y-2">
          {rows.map((row) => (
            <li key={row.key}>
              <button
                type="button"
                className="w-full rounded-xl border border-lavender-100 bg-white/80 px-3 py-2 text-left"
                onClick={() => onPick(row.key)}
              >
                <div className="text-[11px] text-lavender-600">{row.label}</div>
                <div className="text-sm text-ink-800">{row.context}</div>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
