/**
 * Pure helpers for scanned-PDF import. No DOM, no network — the browser
 * OCR path in pdf-ocr.ts and the node tests both use these.
 */

/** A page with fewer compact characters than this is treated as image-only. */
export const OCR_PAGE_MIN_CHARS = 12;

/** Longest edge of a page bitmap sent to the recognizer, in pixels. */
export const OCR_MAX_LONG_EDGE = 2000;

/** Pixel cap so a poster-sized page cannot allocate a giant canvas. */
export const OCR_MAX_PIXELS = 3_500_000;

export type ScanLang = 'chi_sim' | 'chi_tra' | 'eng';

export class PdfParseAborted extends Error {
  constructor(cause?: unknown) {
    super('已取消导入', cause === undefined ? undefined : { cause });
    this.name = 'PdfParseAborted';
  }
}

export const PDF_NO_TEXT =
  '这个 PDF 里没有可提取的文字（扫描版要在浏览器里识别喵）。';

export const PDF_OCR_EMPTY =
  '这个扫描版 PDF 没有识别出文字。可能是页面太糊，或扫描版语言选得不对。也可以直接把文字粘贴进来喵。';

export const PDF_OCR_NETWORK =
  '扫描版文字识别模型没下载下来（第一次需要网络）。连上后再试一次，之后会留在这台设备上喵。';

export function isScanLang(value: string): value is ScanLang {
  return value === 'chi_sim' || value === 'chi_tra' || value === 'eng';
}

/** Languages loaded into the recognizer. Chinese packs also load English. */
export function scanLanguages(lang: ScanLang): string[] {
  if (lang === 'eng') return ['eng'];
  if (lang === 'chi_tra') return ['chi_tra', 'eng'];
  return ['chi_sim', 'eng'];
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new PdfParseAborted();
}

export function isPdfParseAborted(err: unknown): boolean {
  if (err instanceof PdfParseAborted) return true;
  if (err instanceof Error && err.name === 'PdfParseAborted') return true;
  if (typeof DOMException !== 'undefined' && err instanceof DOMException && err.name === 'AbortError') {
    return true;
  }
  return false;
}

export function pageNeedsOcr(text: string): boolean {
  return text.replace(/\s+/g, '').length < OCR_PAGE_MIN_CHARS;
}

/**
 * Viewport scale for one PDF page. `pageWidth` / `pageHeight` are PDF
 * points (the scale-1 viewport). Never upscales past 3×, and shrinks
 * huge pages so the bitmap stays under {@link OCR_MAX_PIXELS}.
 */
export function ocrRenderScale(pageWidth: number, pageHeight: number): number {
  const longEdge = Math.max(pageWidth, pageHeight, 1);
  const area = Math.max(pageWidth, 0) * Math.max(pageHeight, 0);
  let scale = OCR_MAX_LONG_EDGE / longEdge;
  const pixels = Math.max(area, 1) * scale * scale;
  if (pixels > OCR_MAX_PIXELS) scale *= Math.sqrt(OCR_MAX_PIXELS / pixels);
  return Math.min(3, scale);
}

/** DPI hint for the recognizer. PDF points are 1/72 inch. */
export function ocrDpi(scale: number): string {
  return String(Math.max(70, Math.round(scale * 72)));
}

/**
 * Tesseract inserts spaces between CJK glyphs and before punctuation.
 * Collapse those, and leave spaces inside Latin words alone.
 */
export function tidyOcrText(raw: string): string {
  let text = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  text = text.replace(
    /\p{Script=Han}(?:[ \t]+\p{Script=Han})+/gu,
    (run) => run.replace(/[ \t]+/g, ''),
  );
  text = text.replace(/(?<=\p{Script=Han})[ \t]+(?=\d)/gu, '');
  text = text.replace(/(?<=\d)[ \t]+(?=\p{Script=Han})/gu, '');
  text = text.replace(/[ \t]+(?=[，。！？、；：,.!?;:）】》」』])/gu, '');
  text = text.replace(/(?<=[（【《「『])[ \t]+/gu, '');
  text = text.replace(/(?<=[）】》」』])[ \t]+(?=\p{Script=Han})/gu, '');
  text = text.replace(/(?<=\p{Script=Han})[ \t]+(?=[（【《「『])/gu, '');
  text = text.replace(/[ \t]+\n/g, '\n');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

/**
 * Grayscale, stretch washed-out scans, and flip white-on-black pages.
 * High-contrast pages are left as they are. Mutates `data` in place.
 */
export function enhanceOcrPixels(data: Uint8ClampedArray): void {
  if (data.length < 4) return;
  const step = Math.max(4, Math.floor(data.length / 4000) * 4);
  const samples: number[] = [];
  for (let i = 0; i + 2 < data.length; i += step) {
    const y = data[i]! * 0.299 + data[i + 1]! * 0.587 + data[i + 2]! * 0.114;
    samples.push(y);
  }
  if (samples.length === 0) return;
  samples.sort((a, b) => a - b);
  const lo = samples[Math.floor(samples.length * 0.02)] ?? 0;
  const hi = samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.98))] ?? 255;
  // Median, not mean: a few white glyphs must not hide a black page.
  const median = samples[Math.floor(samples.length * 0.5)] ?? 255;
  const invert = median < 60;
  const stretch = hi - lo >= 40 && hi - lo < 230;
  if (!invert && !stretch) return;
  const boundLo = invert ? 255 - hi : lo;
  const boundHi = invert ? 255 - lo : hi;
  const span = Math.max(1, boundHi - boundLo);
  for (let i = 0; i + 2 < data.length; i += 4) {
    let y = data[i]! * 0.299 + data[i + 1]! * 0.587 + data[i + 2]! * 0.114;
    if (invert) y = 255 - y;
    if (stretch) y = ((y - boundLo) * 255) / span;
    const v = y < 0 ? 0 : y > 255 ? 255 : y | 0;
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
  }
}

/** Drop speckle and near-empty recognizer output. `confidence` is 0–100. */
export function acceptOcrPage(text: string, confidence: number | null): boolean {
  const compact = text.replace(/\s+/g, '');
  if (compact.length < 2) return false;
  if (confidence != null && confidence < 15 && compact.length < OCR_PAGE_MIN_CHARS) return false;
  return true;
}

export function assemblePdfText(pages: readonly string[]): string {
  return pages.map((page) => page.trim()).filter(Boolean).join('\n\n');
}

/** 1-based page numbers that the recognizer replaced. */
export function mergeOcrPages(
  embedded: readonly string[],
  ocr: ReadonlyMap<number, string>,
): string[] {
  return embedded.map((text, index) => {
    const recognized = ocr.get(index + 1);
    return recognized != null && recognized.trim() ? recognized : text;
  });
}

export function ocrFailureMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (msg === PDF_OCR_NETWORK) return PDF_OCR_NETWORK;
  if (/traineddata|Failed to fetch|NetworkError|network|fetch|Response code|Load failed|timeout|ECONN|ENOTFOUND/i.test(msg)) {
    return PDF_OCR_NETWORK;
  }
  return `扫描版识别失败：${msg}`;
}

export function describeOcrResult(result: {
  ocrPageCount: number;
  ocrConfidence?: number;
  warnings?: string[];
}): string {
  const parts: string[] = [];
  if (result.ocrPageCount > 0) {
    parts.push(`${result.ocrPageCount} 页扫描图已在本机识别成文字。`);
    if (result.ocrConfidence != null && result.ocrConfidence < 50) {
      parts.push('把握不太高，导入后可以对一下原文。');
    } else {
      parts.push('识别模型会留在这台设备上，下次不用再下载。');
    }
  }
  if (result.warnings?.length) parts.push(result.warnings.join(''));
  return parts.join('');
}
