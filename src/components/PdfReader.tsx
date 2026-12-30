import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import type { PDFDocumentProxy, PDFDocumentLoadingTask, RenderTask } from 'pdfjs-dist';
import { ListTree, Menu, Search } from 'lucide-react';
import BookmarkTocPanel from './BookmarkTocPanel';
import DictLookupCard from './reader/DictLookupCard';
import ExcerptPanel from './reader/ExcerptPanel';
import JumpDialog from './reader/JumpDialog';
import ReaderMenu from './reader/ReaderMenu';
import SearchPanel from './reader/SearchPanel';
import { db } from '../db';
import { addBookmark, updateReadingPosition } from '../lib/books';
import { loadPdfjs, openOriginalPdf } from '../lib/pdf';
import { saveFile } from '../lib/save-file';
import {
  clientRectToPageNorm,
  clientToPageNorm,
  lookupQueryFromSelection,
  pageNormRectToBox,
} from '../lib/reader/anchors';
import { addAnnotation, deleteAnnotation, listAnnotations } from '../lib/reader/annotations';
import { exportAnnotationsMarkdown } from '../lib/reader/excerpts';
import { classifyReaderGesture, gestureTogglesImmersive, gestureTurnsPage } from '../lib/reader/gestures';
import { JumpHistory } from '../lib/reader/jump-history';
import { loadPdfOutline, readPdfPageText } from '../lib/reader/pdf-outline';
import { getReaderPrefs, saveReaderPrefs } from '../lib/reader/prefs';
import { pageHasTextLayer, searchPdfPageText, type PdfSearchHit } from '../lib/reader/search';
import { listenReaderVolumeKeys, setReaderVolumeKeys } from '../lib/native/reader-keys';
import type { Book, BookAnnotation, TocEntry } from '../types';

interface PageLink {
  url?: string;
  page?: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export default function PdfReader({ book }: { book: Book }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState((book.lastPosition ?? 0) + 1);
  const [seenPosition, setSeenPosition] = useState(book.lastPosition ?? 0);
  if ((book.lastPosition ?? 0) !== seenPosition) {
    setSeenPosition(book.lastPosition ?? 0);
    setPage((book.lastPosition ?? 0) + 1);
  }
  const [error, setError] = useState('');
  const [chromeHidden, setChromeHidden] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [excerptOpen, setExcerptOpen] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [pinMode, setPinMode] = useState(false);
  const [toc, setToc] = useState<TocEntry[]>(book.toc ?? []);
  const [selection, setSelection] = useState<{ text: string; rects: BookAnnotation['rects'] } | null>(null);
  const [dictQuery, setDictQuery] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const [pendingPin, setPendingPin] = useState<{ x: number; y: number } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchNotice, setSearchNotice] = useState('');
  const [searchHits, setSearchHits] = useState<PdfSearchHit[]>([]);
  const [returnPoint, setReturnPoint] = useState(false);
  const [volumeKeys, setVolumeKeys] = useState(false);
  const [lastDictId, setLastDictId] = useState<string | null>(null);
  const [pageTextful, setPageTextful] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const [searchTarget, setSearchTarget] = useState<PdfSearchHit | null>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const lastTouchAt = useRef(0);
  const uiRef = useRef({
    pinMode: false,
    menuOpen: false,
    tocOpen: false,
    searchOpen: false,
    excerptOpen: false,
    jumpOpen: false,
    noteOpen: false,
    dictQuery: null as string | null,
  });
  const zoomRef = useRef(1);
  const panRef = useRef({ left: 0, top: 0 });
  const historyRef = useRef(new JumpHistory());
  const searchAbort = useRef<AbortController | null>(null);
  const annotations = useLiveQuery(() => listAnnotations(book.id), [book.id], []);
  uiRef.current = {
    pinMode,
    menuOpen,
    tocOpen,
    searchOpen,
    excerptOpen,
    jumpOpen,
    noteOpen,
    dictQuery,
  };

  useEffect(() => {
    void getReaderPrefs().then((prefs) => {
      setVolumeKeys(prefs.volumeKeys);
      setLastDictId(prefs.lastDictId);
    });
  }, []);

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
      if (!active) {
        await task.destroy();
        return;
      }
      const doc = await task.promise;
      if (!active) return;
      setPdf(doc);
      await db.books.where('id').equals(book.id).modify({ totalChars: doc.numPages });
      const outline = await loadPdfOutline(doc);
      if (!active) return;
      setToc(outline);
      await db.books.update(book.id, { toc: outline });
    }
    void open().catch((err) => {
      if (active) setError(String(err));
    });
    return () => {
      active = false;
      void task?.destroy();
    };
  }, [book.id]);

  useEffect(() => {
    const el = host.current;
    if (!el || !pdf) return;
    let active = true;
    let task: RenderTask | undefined;
    let layerSize: ResizeObserver | undefined;
    let detach = () => {};
    const canvas = document.createElement('canvas');
    async function draw(doc: PDFDocumentProxy, container: HTMLDivElement) {
      const sheetPage = await doc.getPage(page);
      if (!active) return;
      const base = sheetPage.getViewport({ scale: 1 });
      const fit = Math.min(container.clientWidth / base.width, container.clientHeight / base.height);
      const scale = Math.min(4 * fit, 4096 / Math.max(base.width, base.height), Math.sqrt(6000000 / (base.width * base.height)));
      const viewport = sheetPage.getViewport({ scale });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      canvas.style.cssText = 'display:block;width:100%;height:auto;';
      const sheet = document.createElement('div');
      sheet.className = 'pdf-sheet';
      sheetRef.current = sheet;
      const textLayer = document.createElement('div');
      textLayer.className = 'textLayer pdf-text-layer';
      const overlay = document.createElement('div');
      overlay.className = 'pdf-overlay';
      sheet.append(canvas, textLayer, overlay);
      container.replaceChildren(sheet);

      let zoom = zoomRef.current;
      function size() {
        sheet.style.width = 'min(' + 100 * zoom + 'cqw, ' + (100 * zoom * base.width) / base.height + 'cqh)';
        sheet.style.height = 'auto';
      }
      size();
      container.scrollTo(panRef.current.left, panRef.current.top);

      const displayScale = 1;
      const textViewport = sheetPage.getViewport({ scale: displayScale });
      textLayer.style.setProperty('--total-scale-factor', String(displayScale));
      const pdfjs = await loadPdfjs();
      const textContent = await sheetPage.getTextContent();
      const joined = textContent.items.map((item) => ('str' in item ? item.str : '')).join('');
      setPageTextful(pageHasTextLayer(joined));
      const layer = new pdfjs.TextLayer({
        textContentSource: textContent,
        container: textLayer,
        viewport: textViewport,
      });
      await layer.render();
      if (!active) return;

      // Keep a fixed PDF coordinate space and scale it with the actual sheet.
      textLayer.style.width = textViewport.width + 'px';
      textLayer.style.height = textViewport.height + 'px';
      function fitTextLayer() {
        textLayer.style.transform = 'scale(' + sheet.getBoundingClientRect().width / textViewport.width + ')';
      }
      fitTextLayer();
      layerSize = new ResizeObserver(fitTextLayer);
      layerSize.observe(sheet);
      if (searchTarget?.page === page) {
        // Match the whitespace normalization used when indexing PDF text items.
        const full = layer.textContentItemsStr.join(' ');
        const start = full.search(/\S/);
        let offset = 0;
        const locations: number[] = [];
        for (let i = Math.max(0, start); i < full.length; i++) {
          locations.push(i);
          if (/[ \t]/.test(full[i]!)) while (/[ \t]/.test(full[i + 1] ?? 'x')) i++;
        }
        const first = locations[searchTarget.index];
        const last = locations[searchTarget.index + searchTarget.length - 1];
        if (first !== undefined && last !== undefined) {
          const bounds = sheet.getBoundingClientRect();
          let firstRect: DOMRect | undefined;
          for (const span of layer.textDivs) {
            const node = span.firstChild;
            const length = span.textContent?.length ?? 0;
            if (node instanceof Text && offset <= last && offset + length > first) {
              const range = document.createRange();
              range.setStart(node, Math.max(0, first - offset));
              range.setEnd(node, Math.min(length, last - offset + 1));
              const rect = range.getBoundingClientRect();
              firstRect ??= rect;
              const mark = document.createElement('div');
              mark.style.cssText = 'position:absolute;pointer-events:none;background:#ffd45a80';
              mark.style.left = (rect.left - bounds.left) / bounds.width * 100 + '%';
              mark.style.top = (rect.top - bounds.top) / bounds.height * 100 + '%';
              mark.style.width = rect.width / bounds.width * 100 + '%';
              mark.style.height = rect.height / bounds.height * 100 + '%';
              sheet.append(mark);
            }
            offset += length + 1;
          }
          if (firstRect) {
            const box = container.getBoundingClientRect();
            container.scrollLeft += firstRect.left - box.left - box.width / 2;
            container.scrollTop += firstRect.top - box.top - box.height / 2;
          }
        }
      }
      const links = await readLinks(doc, sheetPage, textViewport);
      if (!active) return;
      paintOverlay(overlay, sheet, annotations ?? [], page, links);

      let distance = 0;
      let lastX = 0;
      let lastY = 0;
      let startX = 0;
      let startY = 0;
      let startAt = 0;
      let moved = false;
      let pointers = 0;
      let longPress = false;
      let pressTimer = 0;
      let pinched = false;
      let maxPointers = 1;

      function touch(e: TouchEvent) {
        if (e.type === 'touchend' || e.type === 'touchcancel') {
          window.clearTimeout(pressTimer);
          const end = e.changedTouches[0];
          if (e.type === 'touchend' && end && e.touches.length === 0) {
            handleRelease({
              clientX: end.clientX,
              clientY: end.clientY,
              startX,
              startY,
              startAt,
              moved,
              pointers: Math.max(maxPointers, 1),
              longPress,
              zoom,
              pinched,
              container,
              sheet,
              links,
            });
          }
          panRef.current = { left: container.scrollLeft, top: container.scrollTop };
          if (!e.touches.length) {
            distance = 0;
            pointers = 0;
            pinched = false;
            maxPointers = 1;
          }
          return;
        }
        if (!e.touches.length) {
          distance = 0;
          pointers = 0;
          return;
        }
        pointers = e.touches.length;
        maxPointers = Math.max(maxPointers, pointers);
        if (pointers >= 2) pinched = true;
        const a = e.touches[0]!;
        const b = e.touches[1];
        const x = b ? (a.clientX + b.clientX) / 2 : a.clientX;
        const y = b ? (a.clientY + b.clientY) / 2 : a.clientY;
        const gap = b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : 0;
        if (e.type === 'touchstart') {
          lastTouchAt.current = Date.now();
          startX = a.clientX;
          startY = a.clientY;
          startAt = Date.now();
          moved = false;
          longPress = false;
          if (pointers === 1) {
            pinched = false;
            maxPointers = 1;
          }
          window.clearTimeout(pressTimer);
          pressTimer = window.setTimeout(() => {
            longPress = true;
          }, 420);
        }
        if (e.type === 'touchmove') {
          if (Math.hypot(a.clientX - startX, a.clientY - startY) > 10) {
            moved = true;
            window.clearTimeout(pressTimer);
          }
          const selecting = Boolean(window.getSelection()?.toString());
          if (pointers >= 2 || zoom > 1.01 || selecting) e.preventDefault();
          const before = sheet.getBoundingClientRect();
          const u = (lastX - before.left) / before.width;
          const v = (lastY - before.top) / before.height;
          if (gap && distance) {
            zoom = Math.min(5, Math.max(1, (zoom * gap) / distance));
            zoomRef.current = zoom;
            size();
          } else if (zoom > 1.01 && pointers === 1) {
            const after = sheet.getBoundingClientRect();
            container.scrollLeft += after.left + after.width * u - x;
            container.scrollTop += after.top + after.height * v - y;
          }
        }
        distance = gap;
        lastX = x;
        lastY = y;
      }

      function onClick(e: MouseEvent) {
        if (Date.now() - lastTouchAt.current < 500) return;
        handleRelease({
          clientX: e.clientX,
          clientY: e.clientY,
          startX: e.clientX,
          startY: e.clientY,
          startAt: Date.now() - 40,
          moved: false,
          pointers: 1,
          longPress: false,
          zoom,
          pinched: false,
          container,
          sheet,
          links,
        });
      }

      const events = ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const;
      for (const event of events) container.addEventListener(event, touch, { passive: false });
      const onMouseUp = () => {
        window.setTimeout(capturePdfSelection, 0);
      };
      container.addEventListener('mouseup', onMouseUp);
      container.addEventListener('click', onClick);
      detach = () => {
        for (const event of events) container.removeEventListener(event, touch);
        container.removeEventListener('mouseup', onMouseUp);
        container.removeEventListener('click', onClick);
        layer.cancel();
      };
      task = sheetPage.render({ canvas, viewport });
      await task.promise;
      if (active) await updateReadingPosition(book.id, page - 1);
    }
    void draw(pdf, el).catch((err) => {
      if (active) setError(String(err));
    });
    return () => {
      active = false;
      task?.cancel();
      layerSize?.disconnect();
      detach();
    };
  }, [book.id, pdf, page, annotations, chromeHidden, searchTarget]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || (e.target instanceof Element && e.target.closest('input,textarea,select,button,[role="dialog"]'))) return;
      if (e.key === 'ArrowLeft') turn(-1, true);
      if (e.key === 'ArrowRight') turn(1, true);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useEffect(() => {
    if (!volumeKeys) return;
    let active = true;
    let stop: (() => void) | undefined;
    void listenReaderVolumeKeys((direction) => {
      if (!active) return;
        turn(direction === 'up' ? -1 : 1, true);
    }).then(remove => {
      if (!active) { remove(); return; }
      stop = remove;
      void setReaderVolumeKeys(true);
    });
    return () => {
      active = false;
      stop?.();
      void setReaderVolumeKeys(false);
    };
  }, [volumeKeys, pdf, page]);

  useEffect(() => {
    return () => {
      searchAbort.current?.abort();
      void setReaderVolumeKeys(false);
    };
  }, [book.id]);

  function currentLocation() {
    return {
      position: page - 1,
      page,
      zoom: zoomRef.current,
      scrollLeft: host.current?.scrollLeft ?? 0,
      scrollTop: host.current?.scrollTop ?? 0,
    };
  }

  function rememberJump(reason: 'toc' | 'search' | 'bookmark' | 'manual' | 'excerpt' | 'annotation') {
    historyRef.current.remember(currentLocation(), reason);
    setReturnPoint(true);
  }

  function goToPage(next: number, reason?: 'toc' | 'search' | 'bookmark' | 'manual' | 'excerpt' | 'annotation') {
    if (!pdf) return;
    const clamped = Math.max(1, Math.min(pdf.numPages, next));
    if (reason) rememberJump(reason);
    else historyRef.current.noteSequentialMove();
    panRef.current = { left: 0, top: 0 };
    setPage(clamped);
  }

  function turn(delta: number, sequential: boolean) {
    if (!pdf) return;
    if (zoomRef.current > 1.01 && sequential) return;
    goToPage(page + delta, sequential ? undefined : 'manual');
  }

  function jumpBack() {
    const point = historyRef.current.take();
    setReturnPoint(false);
    if (!point) return;
    zoomRef.current = point.zoom ?? 1;
    panRef.current = { left: point.scrollLeft ?? 0, top: point.scrollTop ?? 0 };
    setPage((point.page ?? point.position + 1) || 1);
  }

  function capturePdfSelection() {
    const sel = window.getSelection();
    const text = sel?.toString().trim() ?? '';
    const sheet = sheetRef.current;
    if (!text || !sheet || !sel || sel.rangeCount === 0) return;
    const box = sheet.getBoundingClientRect();
    const rects = [...sel.getRangeAt(0).getClientRects()].map((rect) =>
      clientRectToPageNorm({ left: rect.left, top: rect.top, width: rect.width, height: rect.height }, box),
    );
    setSelection({ text, rects });
  }

  function handleRelease(args: {
    clientX: number;
    clientY: number;
    startX: number;
    startY: number;
    startAt: number;
    moved: boolean;
    pointers: number;
    longPress: boolean;
    zoom: number;
    pinched: boolean;
    container: HTMLDivElement;
    sheet: HTMLDivElement;
    links: PageLink[];
  }) {
    const ui = uiRef.current;
    const selected = Boolean(window.getSelection()?.toString().trim());
    if (selected) {
      capturePdfSelection();
      return;
    }
    const box = args.sheet.getBoundingClientRect();
    const hitLink = args.links.some((link) => {
      const r = pageNormRectToBox(link, box);
      return args.clientX >= r.left && args.clientX <= r.left + r.width && args.clientY >= r.top && args.clientY <= r.top + r.height;
    });
    const rect = args.container.getBoundingClientRect();
    const kind = classifyReaderGesture({
      pointerCount: args.pointers,
      dx: args.clientX - args.startX,
      dy: args.clientY - args.startY,
      durationMs: Date.now() - args.startAt,
      moved: args.moved,
      zoomed: args.zoom > 1.01,
      selecting: selected,
      longPress: args.longPress,
      hitLink,
      hitChrome: ui.menuOpen || ui.tocOpen || ui.searchOpen || ui.excerptOpen || ui.jumpOpen || ui.noteOpen || Boolean(ui.dictQuery),
      xRatio: (args.clientX - rect.left) / Math.max(1, rect.width),
      allowPageTurn: true,
      pinched: args.pinched,
    });
    if (kind === 'link' && hitLink) {
      const link = args.links.find((item) => {
        const r = pageNormRectToBox(item, box);
        return args.clientX >= r.left && args.clientX <= r.left + r.width && args.clientY >= r.top && args.clientY <= r.top + r.height;
      });
      if (link?.page) goToPage(link.page, 'manual');
      else if (link?.url) window.open(link.url, '_blank', 'noreferrer');
      return;
    }
    if (ui.pinMode) {
      const point = clientToPageNorm(args.clientX, args.clientY, box);
      setPendingPin(point);
      setNoteOpen(true);
      setPinMode(false);
      return;
    }
    const turnDir = gestureTurnsPage(kind);
    if (turnDir) {
      turn(turnDir === 'next' ? 1 : -1, true);
      return;
    }
    if (gestureTogglesImmersive(kind)) {
      panRef.current = { left: args.container.scrollLeft, top: args.container.scrollTop };
      setChromeHidden((value) => !value);
    }
  }

  async function saveUnderline(withNote: boolean) {
    if (!selection) return;
    await addAnnotation({
      bookId: book.id,
      kind: withNote ? 'note' : 'underline',
      position: page - 1,
      page,
      quote: selection.text,
      rects: selection.rects,
      note: withNote ? noteDraft.trim() || undefined : undefined,
    });
    setSelection(null);
    setNoteDraft('');
    setNoteOpen(false);
    window.getSelection()?.removeAllRanges();
  }

  async function savePin() {
    if (!pendingPin) return;
    await addAnnotation({
      bookId: book.id,
      kind: 'pin',
      position: page - 1,
      page,
      x: pendingPin.x,
      y: pendingPin.y,
      note: noteDraft.trim() || '笔记',
    });
    setPendingPin(null);
    setNoteDraft('');
    setNoteOpen(false);
  }

  async function runSearch() {
    if (!pdf || !searchQuery.trim()) return;
    searchAbort.current?.abort();
    const ctrl = new AbortController();
    searchAbort.current = ctrl;
    setSearching(true);
    setSearchNotice('');
    setSearchHits([]);
    const hits: PdfSearchHit[] = [];
    let anyText = false;
    try {
      for (let i = 1; i <= pdf.numPages; i++) {
        if (ctrl.signal.aborted) return;
        const text = await readPdfPageText(pdf, i);
        if (ctrl.signal.aborted) return;
        if (text.trim()) anyText = true;
        hits.push(...searchPdfPageText(text, searchQuery, i));
        if (i % 2 === 0) setSearchHits([...hits]);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      if (ctrl.signal.aborted) return;
      setSearchHits(hits);
      if (!anyText) setSearchNotice('这份 PDF 没有文字层，没法搜索。');
      else if (hits.length === 0) setSearchNotice('没有找到匹配的文字。');
    } catch (err) {
      if (!ctrl.signal.aborted) setSearchNotice('搜索中断：' + String(err));
    } finally {
      if (searchAbort.current === ctrl) setSearching(false);
    }
  }

  async function exportNotes() {
    const markdown = exportAnnotationsMarkdown(book, annotations ?? []);
    await saveFile(new Blob([markdown], { type: 'text/markdown' }), `${book.title || '摘录'}.md`, 'Markdown');
  }

  const progress = pdf ? (page - 1) / Math.max(1, pdf.numPages - 1) : 0;

  return (
    <div className="flex h-full flex-col bg-[#f7f2fb]">
      {!chromeHidden && (
        <header
          className="flex items-center gap-2 border-b border-lavender-100/70 bg-white/40 px-3 py-2 backdrop-blur-md"
          style={{ paddingTop: 'calc(8px + env(safe-area-inset-top, 0px))' }}
        >
          <Link to="/books" className="shrink-0 text-sm text-ink-500">
            ‹ 书架
          </Link>
          <span className="min-w-0 flex-1 truncate text-sm text-ink-900" style={{ fontFamily: 'var(--font-serif)' }}>
            {book.title}
          </span>
          <button type="button" className="p-2 text-ink-500" onClick={() => setTocOpen(true)} aria-label="目录 / 书签">
            <ListTree size={16} />
          </button>
          <button type="button" className="p-2 text-ink-500" onClick={() => setSearchOpen(true)} aria-label="搜索">
            <Search size={16} />
          </button>
          <button type="button" className="p-2 text-ink-500" onClick={() => setMenuOpen(true)} aria-label="阅读菜单">
            <Menu size={16} />
          </button>
        </header>
      )}
      {error && (
        <p role="alert" className="p-3 text-sm text-rose-600">
          {error}
        </p>
      )}
      <div ref={host} style={{ containerType: 'size' }} className="relative flex min-h-0 min-w-0 flex-1 touch-none overflow-auto bg-neutral-300" />
      {!chromeHidden && (
        <nav aria-label="PDF 翻页" className="flex items-center justify-around gap-2 border-t border-lavender-100 bg-white/55 px-3 py-2">
          <button disabled={!pdf || page <= 1} onClick={() => turn(-1, true)}>
            上一页
          </button>
          <button type="button" className="text-sm text-ink-700" onClick={() => setJumpOpen(true)}>
            {page} / {pdf?.numPages ?? '…'}
          </button>
          <button disabled={!pdf || page >= pdf.numPages} onClick={() => turn(1, true)}>
            下一页
          </button>
        </nav>
      )}

      {returnPoint && (
        <button type="button" className="reader-jump-back" onClick={jumpBack}>
          回到刚才位置
        </button>
      )}

      {selection && !dictQuery && (
        <div className="reader-action-bar">
          <span className="min-w-0 flex-1 truncate text-xs text-ink-500">「{selection.text}」</span>
          <button type="button" onClick={() => setDictQuery(lookupQueryFromSelection(selection.text))}>
            查词
          </button>
          <button type="button" onClick={() => void saveUnderline(false)}>
            划线
          </button>
          <button
            type="button"
            onClick={() => {
              setNoteOpen(true);
            }}
          >
            批注
          </button>
        </div>
      )}

      {dictQuery && (
        <DictLookupCard
          query={dictQuery}
          preferredDictId={lastDictId}
          onClose={() => setDictQuery(null)}
          onDictChange={setLastDictId}
        />
      )}

      {menuOpen && (
        <ReaderMenu
          onClose={() => setMenuOpen(false)}
          items={[
            { id: 'toc', label: '目录 / 书签', onClick: () => { setMenuOpen(false); setTocOpen(true); } },
            { id: 'mark', label: '当前位置加签', onClick: () => { setMenuOpen(false); void addBookmark({ bookId: book.id, position: page - 1, snippet: `第 ${page} 页`, name: `第 ${page} 页` }); } },
            { id: 'search', label: '全文搜索', onClick: () => { setMenuOpen(false); setSearchOpen(true); } },
            { id: 'excerpt', label: '摘录汇总', onClick: () => { setMenuOpen(false); setExcerptOpen(true); } },
            { id: 'pin', label: pinMode ? '取消钉笔记' : '在图上钉笔记', onClick: () => { setPinMode((v) => !v); setMenuOpen(false); } },
            { id: 'jump', label: '跳页', onClick: () => { setMenuOpen(false); setJumpOpen(true); } },
            {
              id: 'vol',
              label: volumeKeys ? '关闭音量键翻页' : '开启音量键翻页',
              onClick: () => {
                const next = !volumeKeys;
                setVolumeKeys(next);
                void saveReaderPrefs({ volumeKeys: next });
                setMenuOpen(false);
              },
            },
            { id: 'export', label: '导出摘录', onClick: () => { setMenuOpen(false); void exportNotes(); } },
          ]}
        />
      )}

      {tocOpen && (
        <BookmarkTocPanel
          book={{ ...book, toc }}
          currentPosition={page - 1}
          currentSnippet={`第 ${page} 页`}
          emptyToc="这本书没有内嵌目录，仍可点页码跳页。"
          onClose={() => setTocOpen(false)}
          onJump={(position) => goToPage(position + 1, 'toc')}
        />
      )}

      {searchOpen && (
        <SearchPanel
          query={searchQuery}
          onQuery={setSearchQuery}
          onSearch={() => void runSearch()}
          onCancel={() => searchAbort.current?.abort()}
          onClose={() => {
            searchAbort.current?.abort();
            setSearchOpen(false);
            setSearching(false);
          }}
          searching={searching}
          emptyHint="没有找到匹配的文字。"
          notice={searchNotice}
          rows={searchHits.map((hit, index) => ({
            key: String(index),
            label: `第 ${hit.page} 页`,
            context: hit.context,
          }))}
          onPick={(key) => {
            const hit = searchHits[Number(key)];
            if (!hit) return;
            setSearchTarget(hit);
            goToPage(hit.page, 'search');
            setSearchOpen(false);
          }}
        />
      )}

      {excerptOpen && (
        <ExcerptPanel
          book={book}
          items={annotations ?? []}
          onClose={() => setExcerptOpen(false)}
          onJump={(item) => {
            goToPage(item.page ?? item.position + 1, 'excerpt');
            setExcerptOpen(false);
          }}
          onExport={() => void exportNotes()}
        />
      )}

      {jumpOpen && pdf && (
        <JumpDialog
          label="跳到页码"
          max={pdf.numPages}
          progress={progress}
          onSubmit={(raw) => {
            const next = Number(raw);
            if (Number.isFinite(next)) goToPage(next, 'manual');
            setJumpOpen(false);
          }}
          onClose={() => setJumpOpen(false)}
        />
      )}

      {noteOpen && (
        <div className="reader-panel">
          <div className="reader-sheet-head">
            <strong className="text-sm">{pendingPin ? '钉在图上的笔记' : '批注'}</strong>
          </div>
          <div className="reader-sheet-body space-y-2">
            {selection && <p className="text-xs italic text-ink-600">「{selection.text}」</p>}
            <textarea
              value={noteDraft}
              onChange={(event) => setNoteDraft(event.target.value)}
              rows={3}
              className="w-full rounded-lg border border-lavender-200 px-3 py-2 text-sm"
              placeholder="写几句笔记……"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => { setNoteOpen(false); setPendingPin(null); }}>
                取消
              </button>
              <button type="button" onClick={() => void (pendingPin ? savePin() : saveUnderline(true))}>
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {pinMode && <div className="reader-hint">点页面上的位置钉笔记</div>}
      {!pageTextful && !chromeHidden && (
        <div className="pointer-events-none absolute bottom-16 left-0 right-0 text-center text-[11px] text-ink-500">
          本页没有文字层，可钉笔记或加书签
        </div>
      )}

      {(annotations ?? [])
        .filter((item) => item.kind === 'pin' && (item.page ?? item.position + 1) === page)
        .map((item) => (
          <button
            key={item.id}
            type="button"
            className="sr-only"
            onClick={() => void deleteAnnotation(item.id)}
          >
            删除笔记
          </button>
        ))}
    </div>
  );
}

async function readLinks(
  doc: PDFDocumentProxy,
  page: Awaited<ReturnType<PDFDocumentProxy['getPage']>>,
  viewport: { width: number; height: number; convertToViewportPoint: (x: number, y: number) => number[] },
): Promise<PageLink[]> {
  const annots = await page.getAnnotations();
  const links: PageLink[] = [];
  for (const annot of annots) {
    if (annot.subtype !== 'Link' || !annot.rect) continue;
    const [x1, y1] = viewport.convertToViewportPoint(annot.rect[0], annot.rect[1]);
    const [x2, y2] = viewport.convertToViewportPoint(annot.rect[2], annot.rect[3]);
    const left = Math.min(x1 ?? 0, x2 ?? 0);
    const top = Math.min(y1 ?? 0, y2 ?? 0);
    const width = Math.abs((x2 ?? 0) - (x1 ?? 0));
    const height = Math.abs((y2 ?? 0) - (y1 ?? 0));
    const link: PageLink = {
      x: left / viewport.width,
      y: top / viewport.height,
      w: width / viewport.width,
      h: height / viewport.height,
    };
    if (typeof annot.url === 'string') link.url = annot.url;
    if (annot.dest) {
      const dest = typeof annot.dest === 'string' ? await doc.getDestination(annot.dest) : annot.dest;
      if (Array.isArray(dest) && dest[0] != null) {
        try {
          const index = typeof dest[0] === 'number' ? dest[0] : await doc.getPageIndex(dest[0]);
          link.page = index + 1;
        } catch {
          // Ignore unresolved internal links.
        }
      }
    }
    links.push(link);
  }
  return links;
}

function paintOverlay(
  overlay: HTMLDivElement,
  sheet: HTMLDivElement,
  items: BookAnnotation[],
  page: number,
  links: PageLink[],
) {
  overlay.replaceChildren();
  const box = { left: 0, top: 0, width: sheet.clientWidth || 1, height: sheet.clientHeight || 1 };
  for (const item of items.filter((row) => (row.page ?? row.position + 1) === page)) {
    if (item.rects) {
      for (const rect of item.rects) {
        const mark = document.createElement('div');
        mark.className = 'pdf-underline';
        const placed = pageNormRectToBox(rect, { ...box, width: 100, height: 100 });
        mark.style.left = `${rect.x * 100}%`;
        mark.style.top = `${rect.y * 100}%`;
        mark.style.width = `${rect.w * 100}%`;
        mark.style.height = `${Math.max(rect.h, 0.012) * 100}%`;
        overlay.append(mark);
        void placed;
      }
    }
    if (item.kind === 'pin' && item.x != null && item.y != null) {
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.className = 'pdf-pin';
      pin.style.left = `${item.x * 100}%`;
      pin.style.top = `${item.y * 100}%`;
      pin.title = item.note || '笔记';
      pin.textContent = '✎';
      pin.addEventListener('click', (event) => {
        event.stopPropagation();
        window.alert(item.note || '笔记');
      });
      overlay.append(pin);
    }
  }
  for (const link of links) {
    const a = document.createElement('a');
    a.className = 'pdf-link';
    a.style.left = `${link.x * 100}%`;
    a.style.top = `${link.y * 100}%`;
    a.style.width = `${link.w * 100}%`;
    a.style.height = `${link.h * 100}%`;
    a.href = link.url ?? '#';
    overlay.append(a);
  }
}
