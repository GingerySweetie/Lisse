import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { TocEntry } from '../../types';
import { flattenPdfOutline, type PdfOutlineNode } from './toc';

export async function resolvePdfDestPage(
  pdf: PDFDocumentProxy,
  dest: string | unknown[] | null,
): Promise<number | null> {
  if (dest == null) return null;
  let explicit: unknown = dest;
  if (typeof dest === 'string') {
    explicit = await pdf.getDestination(dest);
  }
  if (!Array.isArray(explicit) || explicit.length === 0) return null;
  const ref = explicit[0];
  if (typeof ref === 'number') return ref + 1;
  if (ref && typeof ref === 'object') {
    try {
      const index = await pdf.getPageIndex(ref as { num: number; gen: number });
      return index + 1;
    } catch {
      return null;
    }
  }
  return null;
}

export async function loadPdfOutline(pdf: PDFDocumentProxy): Promise<TocEntry[]> {
  const outline = (await pdf.getOutline()) as PdfOutlineNode[] | null;
  return flattenPdfOutline(outline, {
    resolve: (dest) => resolvePdfDestPage(pdf, dest),
  });
}

export async function readPdfPageText(pdf: PDFDocumentProxy, pageNumber: number): Promise<string> {
  const page = await pdf.getPage(pageNumber);
  try {
    const content = await page.getTextContent();
    return content.items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
  } finally {
    page.cleanup();
  }
}
