import { X } from 'lucide-react';
import type { Book, BookAnnotation } from '../../types';
import { annotationLocationLabel, sortAnnotations } from '../../lib/reader/excerpts';

interface Props {
  book: Book;
  items: BookAnnotation[];
  onClose: () => void;
  onJump: (item: BookAnnotation) => void;
  onExport: () => void;
}

export default function ExcerptPanel({ book, items, onClose, onJump, onExport }: Props) {
  const rows = sortAnnotations(items);
  return (
    <div className="reader-panel" role="dialog" aria-label="摘录">
      <div className="reader-sheet-head">
        <strong className="text-sm font-medium text-ink-900">摘录与批注</strong>
        <button type="button" className="ml-auto rounded-lg px-2 py-1 text-xs text-lavender-700" onClick={onExport}>
          导出 Markdown
        </button>
        <button type="button" className="rounded-full p-1 text-ink-500" onClick={onClose} aria-label="关闭摘录">
          <X size={16} />
        </button>
      </div>
      <div className="reader-sheet-body">
        {rows.length === 0 && <p className="text-sm text-ink-500">还没有划线或批注。</p>}
        <ul className="space-y-2">
          {rows.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className="w-full rounded-xl border border-lavender-100 bg-white/80 px-3 py-2 text-left"
                onClick={() => onJump(item)}
              >
                <div className="text-[11px] text-lavender-600">{annotationLocationLabel(book, item)}</div>
                {item.quote && <div className="text-sm italic text-ink-800">「{item.quote}」</div>}
                {item.kind === 'pin' && !item.quote && <div className="text-sm text-ink-600">图上笔记</div>}
                {item.note && <div className="mt-1 text-sm text-ink-700">{item.note}</div>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
