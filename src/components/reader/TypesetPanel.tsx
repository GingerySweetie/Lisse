import type { ReaderTypeset } from '../../types';
import { DEFAULT_TYPESET } from '../../lib/reader/typeset';

interface Props {
  value: ReaderTypeset;
  onChange: (next: ReaderTypeset) => void;
  onClose: () => void;
}

export default function TypesetPanel({ value, onChange, onClose }: Props) {
  return (
    <div className="reader-panel" role="dialog" aria-label="文字排版">
      <div className="reader-sheet-head">
        <strong className="text-sm font-medium text-ink-900">文字排版</strong>
        <button
          type="button"
          className="ml-auto text-xs text-lavender-700"
          onClick={() => onChange({ ...DEFAULT_TYPESET })}
        >
          恢复默认
        </button>
        <button type="button" className="text-xs text-ink-500" onClick={onClose}>
          完成
        </button>
      </div>
      <div className="reader-sheet-body space-y-3 text-sm">
        <Slider label="字号" min={13} max={28} step={1} value={value.fontSize} onChange={(fontSize) => onChange({ ...value, fontSize })} />
        <Slider label="行距" min={1.3} max={2.6} step={0.1} value={value.lineHeight} onChange={(lineHeight) => onChange({ ...value, lineHeight })} />
        <Slider label="段距" min={0} max={2} step={0.05} value={value.paragraphGap} onChange={(paragraphGap) => onChange({ ...value, paragraphGap })} />
        <Slider label="页边距" min={8} max={40} step={1} value={value.margin} onChange={(margin) => onChange({ ...value, margin })} />
        <div className="flex items-center justify-between">
          <span>对齐</span>
          <div className="flex gap-2">
            <button
              type="button"
              className={`rounded-full px-3 py-1 text-xs ${value.align === 'left' ? 'bg-lavender-200' : 'bg-white'}`}
              onClick={() => onChange({ ...value, align: 'left' })}
            >
              左对齐
            </button>
            <button
              type="button"
              className={`rounded-full px-3 py-1 text-xs ${value.align === 'justify' ? 'bg-lavender-200' : 'bg-white'}`}
              onClick={() => onChange({ ...value, align: 'justify' })}
            >
              两端对齐
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Slider({
  label,
  min,
  max,
  step,
  value,
  onChange,
}: {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="block">
      <div className="mb-1 flex justify-between text-xs text-ink-500">
        <span>{label}</span>
        <span>{value}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="w-full"
      />
    </label>
  );
}
