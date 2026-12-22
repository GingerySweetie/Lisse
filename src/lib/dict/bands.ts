import type { DictNav, ThicknessBand } from './types.ts';

/** How many headwords share one browsable page. */
export const DICT_PAGE_SIZE = 5;

const CJK = /[\u3400-\u9fff]/;
const KANA = /[\u3040-\u30ff]/;
const HANGUL = /[\uac00-\ud7af]/;

export function foldKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s\-_.·・'’"“”,，/\\()（）[\]【】:：;；!！?？*]+/g, '');
}

const LEAD_JUNK = /[\s"'“”‘’(（【「『.·•\-—–_/\\,，:：;；!！?？]/u;

/** Letters and digits in reading order, skipping punctuation between them. */
export function significantPrefix(key: string, count: number): string {
  let start = 0;
  while (start < key.length) {
    const ch = key[start] ?? '';
    if (ch === '\0' || LEAD_JUNK.test(ch)) {
      start += 1;
      continue;
    }
    break;
  }
  const trimmed = key.slice(start);
  let out = '';
  for (const ch of trimmed) {
    if (/[A-Za-z]/.test(ch)) out += ch.toUpperCase();
    else if (/[0-9]/.test(ch)) out += ch;
    else if (CJK.test(ch) || KANA.test(ch) || HANGUL.test(ch)) out += ch;
    else continue;
    if ([...out].length >= count) break;
  }
  return out;
}

export function letterOf(key: string): string {
  const prefix = significantPrefix(key, 1);
  if (!prefix) return '·';
  const ch = [...prefix][0] ?? '·';
  if (/[A-Z]/.test(ch)) return ch;
  if (/[0-9]/.test(ch)) return '0–9';
  if (CJK.test(ch)) return '字';
  if (KANA.test(ch)) return '仮';
  if (HANGUL.test(ch)) return '한';
  return ch.toUpperCase();
}

function childLabel(key: string, parent: string): string {
  if (parent === '字' || parent === '仮' || parent === '한' || parent === '0–9') {
    return significantPrefix(key, 1) || parent;
  }
  if (parent === '·') return [...key.trim()][0] ?? '·';
  const prefix = significantPrefix(key, 2);
  return prefix || parent;
}

function runs(
  keys: string[],
  start: number,
  count: number,
  labelOf: (key: string) => string,
): ThicknessBand[] {
  const bands: ThicknessBand[] = [];
  let i = 0;
  while (i < count) {
    const label = labelOf(keys[start + i] ?? '');
    let j = i + 1;
    while (j < count && labelOf(keys[start + j] ?? '') === label) j++;
    bands.push({
      label,
      start: start + i,
      count: j - i,
      children: [],
    });
    i = j;
  }
  return bands;
}

/** Subdivide just the selected two-letter range, in the reader's order. */
export function thirdLetterBands(keys: string[], parent: ThicknessBand): ThicknessBand[] {
  if (parent.title || !/^[A-Z][A-Z0-9]$/.test(parent.label)) return [];
  return runs(keys, parent.start, parent.count, key => significantPrefix(key, 3));
}

function shortHead(key: string): string {
  return [...key.trim()].slice(0, 6).join('');
}

function sliceBand(keys: string[], start: number, count: number): ThicknessBand[] {
  const parts = Math.min(24, count);
  const size = Math.ceil(count / parts);
  const bands: ThicknessBand[] = [];
  for (let i = 0; i < count; i += size) {
    const n = Math.min(size, count - i);
    const head = keys[start + i] ?? '';
    const tail = keys[start + i + n - 1] ?? head;
    bands.push({
      label: shortHead(head),
      start: start + i,
      count: n,
      title: `${shortHead(head)} – ${shortHead(tail)}`,
      children: [],
    });
  }
  return bands;
}

/**
 * Thickness index in dictionary order.
 * A Latin letter's children are 2-letter prefixes, so under S the last
 * segment is SY (sync, system, …) when the headwords are alphabetical.
 */
export function buildThickness(keys: string[]): ThicknessBand[] {
  const bands = runs(keys, 0, keys.length, letterOf);
  for (const band of bands) {
    const children = runs(keys, band.start, band.count, (key) =>
      childLabel(key, band.label),
    );
    band.children =
      children.length > 42
        ? sliceBand(keys, band.start, band.count)
        : children;
  }
  return bands;
}

export function buildNav(keys: string[]): DictNav {
  const folds = keys.map((key) => foldKey(key));
  const order = keys.map((_, index) => index);
  order.sort((a, b) => {
    const left = folds[a] ?? '';
    const right = folds[b] ?? '';
    if (left < right) return -1;
    if (left > right) return 1;
    return a - b;
  });
  return { keys, folds, order, bands: buildThickness(keys) };
}

function lowerBound(nav: DictNav, query: string): number {
  let lo = 0;
  let hi = nav.order.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const fold = nav.folds[nav.order[mid] ?? 0] ?? '';
    if (fold < query) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function findEntry(
  nav: DictNav,
  query: string,
): { index: number; exact: boolean } | null {
  const folded = foldKey(query);
  if (!folded) return null;
  const at = lowerBound(nav, folded);
  if (at >= nav.order.length) return null;
  const index = nav.order[at] ?? 0;
  const fold = nav.folds[index] ?? '';
  if (fold === folded) return { index, exact: true };
  if (fold.startsWith(folded)) return { index, exact: false };
  return null;
}

/** Every headword whose folded form equals the query, in dictionary order. */
export function findExactEntries(nav: DictNav, query: string): number[] {
  const folded = foldKey(query);
  if (!folded) return [];
  const out: number[] = [];
  for (let i = lowerBound(nav, folded); i < nav.order.length; i++) {
    const index = nav.order[i] ?? 0;
    const fold = nav.folds[index] ?? '';
    if (fold !== folded) break;
    out.push(index);
  }
  return out;
}

export function suggest(nav: DictNav, query: string, limit = 8): number[] {
  const folded = foldKey(query);
  if (!folded) return [];
  const out: number[] = [];
  for (let i = lowerBound(nav, folded); i < nav.order.length; i++) {
    const index = nav.order[i] ?? 0;
    const fold = nav.folds[index] ?? '';
    if (!fold.startsWith(folded)) break;
    out.push(index);
    if (out.length >= limit) break;
  }
  return out;
}

export function pageStartFor(index: number, pageSize = DICT_PAGE_SIZE): number {
  if (index <= 0) return 0;
  return Math.floor(index / pageSize) * pageSize;
}

export function bandAt(
  bands: ThicknessBand[],
  index: number,
): ThicknessBand | null {
  for (const band of bands) {
    if (index >= band.start && index < band.start + band.count) return band;
  }
  return null;
}
