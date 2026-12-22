import type { ReaderTypeset } from '../../types';

export const DEFAULT_TYPESET: ReaderTypeset = {
  fontSize: 16,
  lineHeight: 1.9,
  paragraphGap: 0.75,
  margin: 16,
  align: 'left',
};

export function clampTypeset(input: Partial<ReaderTypeset> | undefined): ReaderTypeset {
  const src = { ...DEFAULT_TYPESET, ...(input ?? {}) };
  return {
    fontSize: clamp(src.fontSize, 13, 28),
    lineHeight: clamp(src.lineHeight, 1.3, 2.6),
    paragraphGap: clamp(src.paragraphGap, 0, 2),
    margin: clamp(src.margin, 8, 40),
    align: src.align === 'justify' ? 'justify' : 'left',
  };
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

/** After a reflow, keep the same character offset at the top of the viewport. */
export function restoreOffsetAfterReflow(savedOffset: number, totalChars: number): number {
  if (totalChars <= 0) return 0;
  return Math.max(0, Math.min(totalChars, savedOffset));
}

export interface TextParagraph {
  start: number;
  text: string;
}

/** Split plain text on blank lines while keeping original offsets. */
export function splitPlainParagraphs(content: string): TextParagraph[] {
  if (!content) return [];
  const out: TextParagraph[] = [];
  const re = /\n{2,}/g;
  let start = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content)) !== null) {
    const text = content.slice(start, match.index);
    if (text.length > 0) out.push({ start, text });
    start = match.index + match[0].length;
  }
  const tail = content.slice(start);
  if (tail.length > 0) out.push({ start, text: tail });
  return out.length > 0 ? out : [{ start: 0, text: content }];
}
