/** Single dictionary payload kept on the shelf. The body stays a Blob, so this
 * is a storage cap, not a "load the whole file into a string" cap. */
export const MAX_DICTIONARY_BYTES = 2 * 1024 * 1024 * 1024;

/** A zip has to be inflated in memory. Larger packs should be opened as a folder. */
export const MAX_ZIP_BYTES = 768 * 1024 * 1024;

/** Plain gzip (not dictzip) of a `.dict` is inflated whole. */
export const MAX_PLAIN_GZIP_BYTES = 64 * 1024 * 1024;

export const MAX_INDEX_BYTES = 256 * 1024 * 1024;

export const MAX_STYLESHEET_BYTES = 256 * 1024;

export function formatByteSize(size: number): string {
  if (!Number.isFinite(size) || size < 0) return '0 B';
  if (size >= 1024 * 1024 * 1024) {
    const gb = size / (1024 * 1024 * 1024);
    const whole = gb >= 10 || Math.abs(gb - Math.round(gb)) < 0.05;
    return `${whole ? Math.round(gb) : gb.toFixed(1)} GB`;
  }
  if (size >= 1024 * 1024) return `${Math.round(size / (1024 * 1024))} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return `${size} B`;
}

export function dictionaryTooBigMessage(name: string, size: number): string {
  const base = name.split(/[/\\]/).pop() || name;
  return `「${base}」有 ${formatByteSize(size)}，词典单文件上限 ${formatByteSize(MAX_DICTIONARY_BYTES)}。`;
}
