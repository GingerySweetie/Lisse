import type { TocEntry } from '../../types';

export interface TextSearchHit {
  position: number;
  length: number;
  context: string;
  chapter?: string;
}

export interface PdfSearchHit {
  page: number;
  index: number;
  length: number;
  context: string;
}

export function chapterAt(toc: TocEntry[] | undefined, position: number): string | undefined {
  if (!toc || toc.length === 0) return undefined;
  let title: string | undefined;
  for (const entry of toc) {
    if (entry.position <= position) title = entry.title;
    else break;
  }
  return title;
}

export function searchBookText(
  content: string,
  query: string,
  options: { toc?: TocEntry[]; limit?: number; signal?: AbortSignal } = {},
): TextSearchHit[] {
  const needle = query.trim();
  if (!needle) return [];
  const limit = options.limit ?? 200;
  const hits: TextSearchHit[] = [];
  const hay = content;
  const lowerHay = hay.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  let from = 0;
  while (from <= hay.length && hits.length < limit) {
    if (options.signal?.aborted) break;
    const at = lowerHay.indexOf(lowerNeedle, from);
    if (at < 0) break;
    hits.push({
      position: at,
      length: needle.length,
      context: snippet(hay, at, needle.length),
      chapter: chapterAt(options.toc, at),
    });
    from = at + Math.max(1, needle.length);
  }
  return hits;
}

export function searchPdfPageText(pageText: string, query: string, page: number): PdfSearchHit[] {
  const needle = query.trim();
  if (!needle || !pageText) return [];
  const hits: PdfSearchHit[] = [];
  const lowerHay = pageText.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  let from = 0;
  while (from <= pageText.length) {
    const at = lowerHay.indexOf(lowerNeedle, from);
    if (at < 0) break;
    hits.push({
      page,
      index: at,
      length: needle.length,
      context: snippet(pageText, at, needle.length),
    });
    from = at + Math.max(1, needle.length);
  }
  return hits;
}

export function snippet(text: string, at: number, length: number, radius = 28): string {
  const start = Math.max(0, at - radius);
  const end = Math.min(text.length, at + length + radius);
  let out = text.slice(start, end).replace(/\s+/g, ' ').trim();
  if (start > 0) out = '…' + out;
  if (end < text.length) out = out + '…';
  return out;
}

export function pageHasTextLayer(pageText: string): boolean {
  return pageText.replace(/\s+/g, '').length >= 8;
}
