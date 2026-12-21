import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { PDFDocumentProxy, PDFDocumentLoadingTask, RenderTask } from 'pdfjs-dist';
import { db } from '../db';
import { updateReadingPosition } from '../lib/books';
import { openOriginalPdf } from '../lib/pdf';
import type { Book } from '../types';

export default function PdfReader({ book }: { book: Book }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState((book.lastPosition ?? 0) + 1);
  const [error, setError] = useState('');
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    let task: PDFDocumentLoadingTask | undefined;
    async function open() {
      const record = await db.pdfFiles.get(book.id);
      if (!active) return;
      if (!record) throw new Error('找不到这本书的 PDF 原文件。');
      const data = await record.file.arrayBuffer();
      if (!active) return;
      task = await openOriginalPdf(data);
      if (!active) { await task.destroy(); return; }
      const doc = await task.promise;
      if (!active) return;
      setPdf(doc);
      await db.books.where('id').equals(book.id).modify({ totalChars: doc.numPages });
    }
    void open().catch(err => { if (active) setError(String(err)); });
    return () => { active = false; void task?.destroy(); };
  }, [book.id]);

  useEffect(() => {
    const el = host.current;
    if (!el || !pdf) return;
    let active = true;
    let task: RenderTask | undefined;
    const canvas = document.createElement('canvas');
    async function draw(doc: PDFDocumentProxy, container: HTMLDivElement) {
      const sheet = await doc.getPage(page);
      if (!active) return;
      const width = Math.min(container.clientWidth * Math.min(window.devicePixelRatio, 2), 2000);
      const viewport = sheet.getViewport({ scale: width / sheet.getViewport({ scale: 1 }).width });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      canvas.style.width = '100%';
      container.replaceChildren(canvas);
      container.scrollTop = 0;
      task = sheet.render({ canvas, viewport });
      await task.promise;
      if (active) await updateReadingPosition(book.id, page - 1);
    }
    void draw(pdf, el).catch(err => { if (active) setError(String(err)); });
    return () => { active = false; task?.cancel(); canvas.remove(); };
  }, [book.id, pdf, page]);

  return <div className="flex h-full flex-col">
    <header className="flex items-center gap-3 p-3"><Link to="/books" className="shrink-0 whitespace-nowrap">‹ 书架</Link><span className="truncate">{book.title}</span></header>
    {error && <p role="alert" className="p-3">{error}</p>}
    <div ref={host} className="min-h-0 flex-1 overflow-auto" />
    <nav aria-label="PDF 翻页" className="flex items-center justify-around p-3">
      <button disabled={!pdf || page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
      <span>{page} / {pdf?.numPages ?? '…'}</span>
      <button disabled={!pdf || page >= pdf.numPages} onClick={() => setPage(page + 1)}>下一页</button>
    </nav>
  </div>;
}
