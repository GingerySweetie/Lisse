/** Text and PDF anchors that survive font-size changes and zoom. */

export interface TextAnchor {
  start: number;
  end: number;
  quote: string;
  prefix: string;
  suffix: string;
}

export interface ResolvedRange {
  start: number;
  end: number;
}

const CONTEXT = 24;

export function makeTextAnchor(content: string, start: number, end: number): TextAnchor {
  const from = Math.max(0, Math.min(content.length, start));
  const to = Math.max(from, Math.min(content.length, end));
  return {
    start: from,
    end: to,
    quote: content.slice(from, to),
    prefix: content.slice(Math.max(0, from - CONTEXT), from),
    suffix: content.slice(to, Math.min(content.length, to + CONTEXT)),
  };
}

export function resolveTextAnchor(content: string, anchor: TextAnchor): ResolvedRange | null {
  if (!anchor.quote) return null;
  if (
    anchor.start >= 0 &&
    anchor.end <= content.length &&
    content.slice(anchor.start, anchor.end) === anchor.quote &&
    content.slice(Math.max(0, anchor.start - anchor.prefix.length), anchor.start) === anchor.prefix &&
    content.slice(anchor.end, anchor.end + anchor.suffix.length) === anchor.suffix
  ) {
    return { start: anchor.start, end: anchor.end };
  }

  const hits: ResolvedRange[] = [];
  let from = 0;
  while (from <= content.length) {
    const at = content.indexOf(anchor.quote, from);
    if (at < 0) break;
    const prefixOk =
      !anchor.prefix ||
      content.slice(Math.max(0, at - anchor.prefix.length), at) === anchor.prefix ||
      content.slice(Math.max(0, at - anchor.prefix.length), at).endsWith(anchor.prefix);
    const suffixOk =
      !anchor.suffix ||
      content.slice(at + anchor.quote.length, at + anchor.quote.length + anchor.suffix.length) ===
        anchor.suffix ||
      content
        .slice(at + anchor.quote.length, at + anchor.quote.length + anchor.suffix.length)
        .startsWith(anchor.suffix);
    if (prefixOk && suffixOk) hits.push({ start: at, end: at + anchor.quote.length });
    from = at + 1;
  }

  if (hits.length === 0) {
    const at = content.indexOf(anchor.quote);
    if (at < 0) return null;
    return nearest(content, anchor, [{ start: at, end: at + anchor.quote.length }]);
  }
  return nearest(content, anchor, hits);
}

function nearest(content: string, anchor: TextAnchor, hits: ResolvedRange[]): ResolvedRange {
  let best = hits[0]!;
  let bestDist = Math.abs(best.start - anchor.start);
  for (const hit of hits) {
    const dist = Math.abs(hit.start - anchor.start);
    if (dist < bestDist) {
      best = hit;
      bestDist = dist;
    }
  }
  void content;
  return best;
}

export interface PageBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface NormPoint {
  x: number;
  y: number;
}

export function clientToPageNorm(clientX: number, clientY: number, box: PageBox): NormPoint {
  const w = box.width || 1;
  const h = box.height || 1;
  return {
    x: clamp01((clientX - box.left) / w),
    y: clamp01((clientY - box.top) / h),
  };
}

export function pageNormToClient(point: NormPoint, box: PageBox): { x: number; y: number } {
  return {
    x: box.left + point.x * box.width,
    y: box.top + point.y * box.height,
  };
}

export function clientRectToPageNorm(
  rect: { left: number; top: number; width: number; height: number },
  box: PageBox,
): { x: number; y: number; w: number; h: number } {
  const origin = clientToPageNorm(rect.left, rect.top, box);
  const end = clientToPageNorm(rect.left + rect.width, rect.top + rect.height, box);
  return {
    x: origin.x,
    y: origin.y,
    w: Math.max(0, end.x - origin.x),
    h: Math.max(0, end.y - origin.y),
  };
}

export function pageNormRectToBox(
  rect: { x: number; y: number; w: number; h: number },
  box: PageBox,
): { left: number; top: number; width: number; height: number } {
  return {
    left: box.left + rect.x * box.width,
    top: box.top + rect.y * box.height,
    width: rect.w * box.width,
    height: rect.h * box.height,
  };
}

function clamp01(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

const CJK = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/;

/** Expand a caret offset to a lookup token: one CJK character or a Latin word. */
export function expandLookupToken(text: string, offset: number): { start: number; end: number; text: string } {
  if (!text) return { start: 0, end: 0, text: '' };
  const at = Math.max(0, Math.min(text.length - 1, offset));
  const ch = text[at] ?? '';
  if (CJK.test(ch)) {
    return { start: at, end: at + 1, text: ch };
  }
  if (/[A-Za-z0-9'’\-]/.test(ch)) {
    let start = at;
    let end = at + 1;
    while (start > 0 && /[A-Za-z0-9'’\-]/.test(text[start - 1] ?? '')) start -= 1;
    while (end < text.length && /[A-Za-z0-9'’\-]/.test(text[end] ?? '')) end += 1;
    return { start, end, text: text.slice(start, end) };
  }
  return { start: at, end: at + 1, text: ch.trim() };
}

export function lookupQueryFromSelection(raw: string): string {
  const trimmed = raw.replace(/\s+/g, ' ').trim();
  if (!trimmed) return '';
  if ([...trimmed].length <= 24) return trimmed.replace(/^[\s"'“”‘’(（【「『]+|[\s"'“”‘’)）】」』.,，。!！?？;；:：]+$/g, '');
  const first = trimmed.split(/[\s,，。.!！?？;；:：]/).find(Boolean) ?? trimmed;
  return first.slice(0, 24);
}
