/**
 * PDF → plain text.
 *
 * Text-layer pages are read with pdfjs-dist. Pages with no real text
 * (scanned images, or a page number stamped on an image) are rendered
 * and recognized locally. The recognizer is loaded only when a page
 * actually needs it.
 */

import {
  PDF_NO_TEXT,
  PDF_OCR_EMPTY,
  assemblePdfText,
  isPdfParseAborted,
  mergeOcrPages,
  pageNeedsOcr,
  throwIfAborted,
  type ScanLang,
} from './pdf-scan';

export interface ParsedPdf {
  title: string;
  author?: string;
  content: string;
  format: 'txt';
  /** Pages whose text came from image recognition. */
  ocrPageCount: number;
  /** Mean recognizer confidence of those pages, 0–100. */
  ocrConfidence?: number;
  warnings?: string[];
}

export interface PdfParseProgress {
  phase: string;
  pct: number;
}

export interface ParsePdfOptions {
  onProgress?: (progress: PdfParseProgress) => void;
  signal?: AbortSignal;
  /**
   * Image-only pages are recognized when this is omitted.
   * Pass false to keep the text-layer-only behavior.
   */
  ocr?: boolean;
  /** Used only for image pages. Defaults to simplified Chinese. */
  lang?: ScanLang;
}

async function pdfLibrary() {
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
    'pdfjs-dist/legacy/build/pdf.worker.mjs',
    import.meta.url,
  ).href;
  return pdfjsLib;
}

export async function openOriginalPdf(data: ArrayBuffer) {
  return (await pdfLibrary()).getDocument({ data, useWorkerFetch: false });
}

export async function loadPdfjs() {
  return pdfLibrary();
}

export async function parsePdf(file: File, options: ParsePdfOptions = {}): Promise<ParsedPdf> {
  const report = (phase: string, pct: number) => {
    options.onProgress?.({ phase, pct: Math.max(0, Math.min(100, Math.round(pct))) });
  };
  throwIfAborted(options.signal);
  report('正在打开 PDF', 2);

  const pdfjsLib = await pdfLibrary();

  const arrayBuffer = await file.arrayBuffer();
  throwIfAborted(options.signal);
  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
  try {
    const pdf = await loadingTask.promise;
    let title = file.name.replace(/\.pdf$/i, '');
    let author: string | undefined;
    try {
      const meta = await pdf.getMetadata();
      const info = meta.info as Record<string, unknown>;
      if (typeof info.Title === 'string' && info.Title.trim()) {
        title = info.Title.trim();
      }
      if (typeof info.Author === 'string' && info.Author.trim()) {
        author = info.Author.trim();
      }
    } catch {
      // Metadata is optional.
    }

    const embedded: string[] = [];
    const ocrPages: number[] = [];
    const total = pdf.numPages;
    for (let i = 1; i <= total; i++) {
      throwIfAborted(options.signal);
      report('正在提取文字', 8 + (i / Math.max(total, 1)) * 22);
      let pageText = '';
      try {
        const page = await pdf.getPage(i);
        try {
          const tc = await page.getTextContent();
          pageText = tc.items
            .map((item) => ('str' in item ? item.str : ''))
            .join(' ')
            .replace(/[ \t]{2,}/g, ' ')
            .trim();
        } finally {
          page.cleanup();
        }
      } catch (err) {
        if (isPdfParseAborted(err)) throw err;
        pageText = '';
      }
      embedded.push(pageText);
      if (pageNeedsOcr(pageText)) ocrPages.push(i);
    }

    if (ocrPages.length === 0) {
      return {
        title,
        author,
        content: assemblePdfText(embedded),
        format: 'txt',
        ocrPageCount: 0,
      };
    }

    if (options.ocr === false || !browserCanOcr()) {
      const content = assemblePdfText(embedded);
      if (!content.trim()) throw new Error(PDF_NO_TEXT);
      return {
        title,
        author,
        content,
        format: 'txt',
        ocrPageCount: 0,
        warnings: ['有的页是扫描图，当前环境没法识别。'],
      };
    }

    report('正在准备识别扫描页', 32);
    const { ocrPdfPages } = await import('./pdf-ocr');
    const recognized = await ocrPdfPages(pdf, ocrPages, {
      lang: options.lang ?? 'chi_sim',
      signal: options.signal,
      onProgress: (progress) => options.onProgress?.(progress),
    });
    const content = assemblePdfText(mergeOcrPages(embedded, recognized.texts));
    if (!content.trim()) {
      throw new Error(PDF_OCR_EMPTY);
    }
    report('识别完成', 100);
    return {
      title,
      author,
      content,
      format: 'txt',
      ocrPageCount: recognized.texts.size,
      ocrConfidence: recognized.confidence,
      warnings: recognized.warnings.length ? recognized.warnings : undefined,
    };
  } finally {
    try {
      await loadingTask.destroy();
    } catch {
      // Already closed.
    }
  }
}

function browserCanOcr(): boolean {
  return (
    typeof document !== 'undefined' &&
    typeof Worker !== 'undefined' &&
    typeof HTMLCanvasElement !== 'undefined'
  );
}
