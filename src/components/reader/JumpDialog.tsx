interface Props {
  label: string;
  max?: number;
  progress: number;
  onProgress: (value: number) => void;
  onSubmit: (raw: string) => void;
  onClose: () => void;
}

export default function JumpDialog({ label, max, progress, onProgress, onSubmit, onClose }: Props) {
  return (
    <div className="reader-panel" role="dialog" aria-label="跳页">
      <div className="reader-sheet-head">
        <strong className="text-sm font-medium text-ink-900">{label}</strong>
        <button type="button" className="ml-auto text-xs text-ink-500" onClick={onClose}>
          关闭
        </button>
      </div>
      <form
        className="reader-sheet-body space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          onSubmit(String(data.get('jump') ?? ''));
        }}
      >
        <input
          name="jump"
          inputMode="numeric"
          placeholder={max ? `1 – ${max}` : '输入位置'}
          className="w-full rounded-xl border border-lavender-200 bg-white px-3 py-2 text-sm"
        />
        <label className="block text-xs text-ink-500">
          进度
          <input
            type="range"
            min={0}
            max={1000}
            value={Math.round(progress * 1000)}
            onChange={(event) => onProgress(Number(event.target.value) / 1000)}
            className="mt-1 w-full"
          />
        </label>
        <button type="submit" className="rounded-xl bg-lavender-200/80 px-3 py-2 text-sm text-lavender-700">
          跳转
        </button>
      </form>
    </div>
  );
}
