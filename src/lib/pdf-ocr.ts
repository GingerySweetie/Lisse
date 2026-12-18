/**
 * Render image-only PDF pages and read them with tesseract.js.
 *
 * The recognizer, its wasm core, and the language data are fetched the
 * first time (jsDelivr). Traineddata is cached in IndexedDB afterwards.
 * This module is only imported from the browser path in pdf.ts.
 */

import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  PDF_OCR_NETWORK,
  PdfParseAborted,
  acceptOcrPage,
  enhanceOcrPixels,
  isPdfParseAborted,
  ocrDpi,
  ocrFailureMessage,
  ocrRenderScale,
  scanLanguages,
  throwIfAborted,
  tidyOcrText,
  type ScanLang,
} from './pdf-scan';

export interface OcrPdfProgress {
  phase: string;
  pct: number;
}

export interface OcrPdfResult {
  /** 1-based page number → recognized text. */
  texts: Map<number, string>;
  warnings: string[];
  /** Mean confidence of accepted pages, 0–100. */
  confidence?: number;
}

const STATUS_PHASE: Record<string, string> = {
  'loading tesseract core': '正在加载识别引擎',
  'initializing tesseract': '正在准备识别',
  'loading language traineddata': '正在下载文字识别模型',
  'initializing api': '正在加载语言模型',
  'recognizing text': '正在识别扫描页',
};

const INIT_TIMEOUT_MS = 180_000;

export async function ocrPdfPages(
  pdf: PDFDocumentProxy,
  pageNumbers: readonly number[],
  opts: {
    lang: ScanLang;
    signal?: AbortSignal;
    onProgress?: (progress: OcrPdfProgress) => void;
  },
): Promise<OcrPdfResult> {
  throwIfAborted(opts.signal);
  if (pageNumbers.length === 0) return { texts: new Map(), warnings: [] };

  const { default: tesseract } = await import('tesseract.js/dist/tesseract.esm.min.js');
  throwIfAborted(opts.signal);

  let lastPaint = 0;
  const emit = (phase: string, pct: number, force = false) => {
    const now = Date.now();
    const rounded = Math.max(0, Math.min(99, Math.round(pct)));
    if (!force && now - lastPaint < 120 && rounded < 99) return;
    lastPaint = now;
    opts.onProgress?.({ phase, pct: rounded });
  };

  let pageCursor = 0;
  const total = pageNumbers.length;
  emit('正在下载文字识别模型', 32, true);

  // Leave workerPath / corePath / langPath on tesseract's CDN defaults.
  // Pointing workerPath at the Vite-served file breaks importScripts, because
  // the dev server rewrites that script as a module.
  const pending = tesseract.createWorker(scanLanguages(opts.lang), tesseract.OEM.LSTM_ONLY, {
    gzip: true,
    // Job failures already reject their promise. Without this, tesseract
    // also throws inside the worker message handler and trips the app banner.
    errorHandler: () => {},
    logger: (message) => {
      const phase = STATUS_PHASE[message.status] ?? '正在准备识别';
      if (message.status === 'recognizing text') {
        const overall = (pageCursor + (message.progress || 0)) / total;
        emit(`正在识别扫描页 ${pageCursor + 1}/${total}`, 36 + overall * 62);
        return;
      }
      const pct = 32 + Math.round((message.progress || 0) * 4);
      emit(phase, pct);
    },
  });

  let worker: Awaited<typeof pending> | null = null;
  try {
    worker = await waitForWorker(pending, opts.signal);
    throwIfAborted(opts.signal);

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('浏览器不能绘制 PDF 页面');

    const texts = new Map<number, string>();
    const warnings: string[] = [];
    let confSum = 0;
    let confCount = 0;

    try {
      for (let i = 0; i < pageNumbers.length; i++) {
        throwIfAborted(opts.signal);
        pageCursor = i;
        const pageNo = pageNumbers[i]!;
        emit(`正在识别扫描页 ${i + 1}/${total}`, 36 + (i / total) * 62, true);
        await yieldToUi();
        throwIfAborted(opts.signal);
        try {
          const recognized = await recognizePage(pdf, pageNo, canvas, ctx, worker, tesseract.PSM.SINGLE_BLOCK);
          if (!acceptOcrPage(recognized.text, recognized.confidence)) continue;
          texts.set(pageNo, recognized.text);
          if (recognized.confidence != null) {
            confSum += recognized.confidence;
            confCount += 1;
          }
        } catch (err) {
          if (isPdfParseAborted(err)) throw err;
          if (opts.signal?.aborted) throw new PdfParseAborted(err);
          warnings.push(`第 ${pageNo} 页没认出来。`);
        }
      }
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }

    return {
      texts,
      warnings,
      confidence: confCount > 0 ? Math.round(confSum / confCount) : undefined,
    };
  } catch (err) {
    if (isPdfParseAborted(err)) throw err;
    if (opts.signal?.aborted) throw new PdfParseAborted(err);
    throw new Error(ocrFailureMessage(err), { cause: err });
  } finally {
    if (worker) {
      try {
        await worker.terminate();
      } catch {
        // The worker may already have been terminated by abort.
      }
    } else {
      void pending.then((late) => late.terminate()).catch(() => {});
    }
  }
}

async function recognizePage(
  pdf: PDFDocumentProxy,
  pageNo: number,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  worker: {
    setParameters(params: Record<string, string>): Promise<unknown>;
    recognize(image: Blob): Promise<{ data: { text: string; confidence: number } }>;
  },
  psm: string,
): Promise<{ text: string; confidence: number | null }> {
  const page = await pdf.getPage(pageNo);
  try {
    const base = page.getViewport({ scale: 1 });
    const scale = ocrRenderScale(base.width, base.height);
    const viewport = page.getViewport({ scale });
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({
      canvas,
      viewport,
      annotationMode: 0,
      background: '#ffffff',
    }).promise;
    try {
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      enhanceOcrPixels(image.data);
      ctx.putImageData(image, 0, 0);
    } catch {
      // A canvas that refuses pixel reads is still worth recognizing.
    }
    const blob = await canvasToPng(canvas);
    canvas.width = 1;
    canvas.height = 1;
    await worker.setParameters({
      tessedit_pageseg_mode: psm,
      user_defined_dpi: ocrDpi(scale),
    });
    const { data } = await worker.recognize(blob);
    const confidence = Number.isFinite(data.confidence) ? data.confidence : null;
    return { text: tidyOcrText(data.text ?? ''), confidence };
  } finally {
    try {
      page.cleanup(true);
    } catch {
      // cleanup is best-effort; the document is destroyed by the caller.
    }
  }
}

function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('页面导出图片失败'));
    }, 'image/png');
  });
}

function yieldToUi(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function waitForWorker<T>(task: Promise<T>, signal?: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(PDF_OCR_NETWORK)), INIT_TIMEOUT_MS);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new PdfParseAborted());
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    task.then(
      (value) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}
