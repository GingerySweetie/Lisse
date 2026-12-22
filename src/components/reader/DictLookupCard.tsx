import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { sanitizeDefinitionHtml } from '../../lib/dict/html';
import {
  listShelfDictionaries,
  lookupShelfDictionary,
  type DictLookupResult,
  type ShelfDictionary,
} from '../../lib/reader/dict-lookup';
import { saveReaderPrefs } from '../../lib/reader/prefs';

interface Props {
  query: string;
  preferredDictId: string | null;
  onClose: () => void;
  onDictChange: (id: string) => void;
}

export default function DictLookupCard({ query, preferredDictId, onClose, onDictChange }: Props) {
  const [dicts, setDicts] = useState<ShelfDictionary[]>([]);
  const [dictId, setDictId] = useState<string | null>(preferredDictId);
  const [result, setResult] = useState<DictLookupResult | null>(null);
  const [busy, setBusy] = useState(true);

  useEffect(() => {
    void listShelfDictionaries().then(setDicts);
  }, []);

  useEffect(() => {
    let cancel = false;
    setBusy(true);
    void lookupShelfDictionary(query, dictId).then((next) => {
      if (cancel) return;
      setResult(next);
      setBusy(false);
      if (next.dictId && next.dictId !== dictId) setDictId(next.dictId);
    });
    return () => {
      cancel = true;
    };
  }, [query, dictId]);

  return (
    <div className="reader-sheet" role="dialog" aria-label="查词">
      <div className="reader-sheet-head">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm text-ink-900">「{query}」</div>
          <div className="text-[11px] text-ink-500">{result?.dictTitle ?? '本地词典'}</div>
        </div>
        {dicts.length > 0 && (
          <select
            aria-label="切换词典"
            className="max-w-[40%] rounded-lg border border-lavender-200 bg-white px-2 py-1 text-xs"
            value={dictId ?? ''}
            onChange={(event) => {
              const id = event.target.value;
              setDictId(id);
              onDictChange(id);
              void saveReaderPrefs({ lastDictId: id });
            }}
          >
            {dicts.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </select>
        )}
        <button type="button" className="rounded-full p-1 text-ink-500" onClick={onClose} aria-label="关闭查词">
          <X size={16} />
        </button>
      </div>
      <div className="reader-sheet-body">
        {busy && <p className="text-sm text-ink-500">正在查本地词典…</p>}
        {!busy && result?.status === 'no-dict' && (
          <p className="text-sm text-ink-600">书架上还没有词典。先导入一本 MDX 或 StarDict，再回来查词。</p>
        )}
        {!busy && result?.status === 'missing' && (
          <p className="text-sm text-ink-600">这本词典的数据不在了，请换一本或重新导入。</p>
        )}
        {!busy && result?.status === 'empty' && (
          <p className="text-sm text-ink-600">没有查到「{query}」。</p>
        )}
        {!busy && result?.status === 'hit' && result.entries.length > 1 && (
          <p className="mb-2 text-[11px] text-ink-500">找到 {result.entries.length} 条同名词条</p>
        )}
        {!busy &&
          result?.entries.map((entry) => (
            <article key={entry.index} className="mb-3 border-b border-lavender-100 pb-3 last:border-0">
              <h4 className="mb-1 text-sm font-medium text-ink-900">{entry.headword}</h4>
              {entry.kind === 'html' ? (
                <div
                  className="dict-def text-sm leading-relaxed text-ink-800"
                  dangerouslySetInnerHTML={{ __html: sanitizeDefinitionHtml(entry.body) }}
                />
              ) : (
                <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink-800">{entry.body || '（这条没有释义）'}</p>
              )}
            </article>
          ))}
      </div>
    </div>
  );
}
