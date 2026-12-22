import { X } from 'lucide-react';

export interface ReaderMenuItem {
  id: string;
  label: string;
  onClick: () => void;
}

interface Props {
  items: ReaderMenuItem[];
  onClose: () => void;
}

export default function ReaderMenu({ items, onClose }: Props) {
  return (
    <div className="reader-panel" role="dialog" aria-label="阅读菜单">
      <div className="reader-sheet-head">
        <strong className="text-sm font-medium text-ink-900">阅读菜单</strong>
        <button type="button" className="ml-auto rounded-full p-1 text-ink-500" onClick={onClose} aria-label="关闭菜单">
          <X size={16} />
        </button>
      </div>
      <div className="reader-sheet-body grid grid-cols-2 gap-2">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            className="rounded-xl border border-lavender-100 bg-white/80 px-3 py-3 text-sm text-ink-800"
            onClick={item.onClick}
          >
            {item.label}
          </button>
        ))}
      </div>
    </div>
  );
}
