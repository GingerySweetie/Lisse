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
    let observer: ResizeObserver | undefined;
    let detach = () => {};
    const canvas = document.createElement('canvas');
    async function draw(doc: PDFDocumentProxy, container: HTMLDivElement) {
      const sheet = await doc.getPage(page);
      if (!active) return;
      const base = sheet.getViewport({ scale: 1 });
      const fit = Math.min(container.clientWidth / base.width, container.clientHeight / base.height);
      const scale = Math.min(4 * fit, 4096 / Math.max(base.width, base.height),
        Math.sqrt(6000000 / (base.width * base.height)));
      const viewport = sheet.getViewport({ scale });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      canvas.style.cssText = 'display:block;flex:none;max-width:none;margin:auto';
      container.replaceChildren(canvas);
      let zoom = 1;
      function size() {
        const width = Math.min(container.clientWidth, container.clientHeight * base.width / base.height) * zoom;
        canvas.style.width = width + 'px';
        canvas.style.height = width * base.height / base.width + 'px';
      }
      size();
      observer = new ResizeObserver(size);
      observer.observe(container);
      container.scrollTo(0, 0);
      let distance = 0;
      let lastX = 0;
      let lastY = 0;
      function touch(e: TouchEvent) {
        if (!e.touches.length) { distance = 0; return; }
        const a = e.touches[0]!;
        const b = e.touches[1];
        const x = b ? (a.clientX + b.clientX) / 2 : a.clientX;
        const y = b ? (a.clientY + b.clientY) / 2 : a.clientY;
        const gap = b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : 0;
        if (e.type === 'touchmove') {
          e.preventDefault();
          const before = canvas.getBoundingClientRect();
          const u = (lastX - before.left) / before.width;
          const v = (lastY - before.top) / before.height;
          if (gap && distance) {
            zoom = Math.min(5, Math.max(1, zoom * gap / distance));
            size();
          }
          const after = canvas.getBoundingClientRect();
          container.scrollLeft += after.left + after.width * u - x;
          container.scrollTop += after.top + after.height * v - y;
        }
        distance = gap;
        lastX = x;
        lastY = y;
      }
      const events = ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const;
      for (const event of events) container.addEventListener(event, touch, { passive: false });
      detach = () => { for (const event of events) container.removeEventListener(event, touch); };
      task = sheet.render({ canvas, viewport });
      await task.promise;
      if (active) await updateReadingPosition(book.id, page - 1);
    }
    void draw(pdf, el).catch(err => { if (active) setError(String(err)); });
    return () => { active = false; task?.cancel(); observer?.disconnect(); detach(); canvas.remove(); };
  }, [book.id, pdf, page]);

  return <div className="flex h-full flex-col">
    <header className="flex items-center gap-3 p-3"><Link to="/books" className="shrink-0 whitespace-nowrap">‹ 书架</Link><span className="truncate">{book.title}</span></header>
    {error && <p role="alert" className="p-3">{error}</p>}
    <div ref={host} className="flex min-h-0 min-w-0 flex-1 touch-none overflow-auto bg-neutral-300" />
    <nav aria-label="PDF 翻页" className="flex items-center justify-around p-3">
      <button disabled={!pdf || page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
      <span>{page} / {pdf?.numPages ?? '…'}</span>
      <button disabled={!pdf || page >= pdf.numPages} onClick={() => setPage(page + 1)}>下一页</button>
    </nav>
  </div>;
}
