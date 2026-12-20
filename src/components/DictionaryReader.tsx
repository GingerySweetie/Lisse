import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Search, GitBranch } from 'lucide-react';
import {
  bandAt,
  DICT_PAGE_SIZE,
  findEntry,
  pageStartFor,
  suggest,
  thirdLetterBands,
} from '../lib/dict/bands';
import DictionaryTrail, { recordLookup } from './DictionaryTrail';
import { dictionarySections } from '../lib/dict/sections';
import { sanitizeDefinitionHtml } from '../lib/dict/html';
import { embedLocalMedia, localMediaRefs } from '../lib/dict/media';
import { loadResource, readEntries, type OpenDictionary } from '../lib/dict/record';
import { openDictionary } from '../lib/dict/store';
import { updateReadingPosition } from '../lib/books';
import { dictSourceLabel, type DictEntryView, type ThicknessBand } from '../lib/dict/types';
import type { Book } from '../types';

export default function DictionaryReader({ book }: { book: Book }) {
  const [source, setSession] = useState<OpenDictionary | null>(null);
  const [error, setError] = useState('');
  const [original, setOriginal] = useState(book.lastPosition ?? 0);
  const [focus, setFocus] = useState<number | null>(null);
  const [mode, setMode] = useState<'page' | 'entry'>('page');
  const [searching, setSearching] = useState(false);
  const [trail, setTrail] = useState(false);
  const [railMode, setRailMode] = useState('full');
  const [expanded, setExpanded] = useState(false);
  const [showThird, setShowThird] = useState(false);
  const anchor = useRef<number | null>(null);
  function visit(id: number) {
    void recordLookup(book.id, anchor.current, id).catch(() => setNotice('路径保存失败'));
    anchor.current = id;
  }
  const [query, setQuery] = useState('');
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [rows, setRows] = useState<DictEntryView[]>([]);
  const [rowsAt, setRowsAt] = useState<string | null>(null);
  const pageKey = `${original}:${mode}`;
  const ready = rowsAt === pageKey;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const mediaUrls = useRef<string[]>([]);

  const sections = useMemo(() => {
    if (!source) return [];
    return dictionarySections(source);
  }, [source]);
  const section = sections.find(item => item.positions.has(original)) ?? sections[0];
  const cursor = section?.positions.get(original) ?? 0;
  const session = section?.view;
  function setCursor(index: number) { setOriginal(section?.ids[index] ?? 0); }

  useEffect(() => {
    let cancel = false;
    void openDictionary(book.id)
      .then((opened) => {
        if (cancel) return;
        if (!opened) {
          setError('这本词典的数据不在了，请从书架删掉后重新导入。');
          return;
        }
        setSession(opened);
      })
      .catch((err: unknown) => {
        if (!cancel) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancel = true;
    };
  }, [book.id]);

  useEffect(() => {
    void updateReadingPosition(book.id, original);
  }, [book.id, original]);

  useEffect(() => {
    if (!session) return;
    let cancel = false;
    const start = cursor;
    const count = mode === 'entry' ? 1 : DICT_PAGE_SIZE;
    const urls: string[] = [];
    void readEntries(session, start, count)
      .then(async (next) => {
        if (!session.resources) return next;
        const enriched: DictEntryView[] = [];
        for (const entry of next) {
          if (entry.kind !== 'html' || localMediaRefs(entry.body).length === 0) {
            enriched.push(entry);
            continue;
          }
          const embedded = await embedLocalMedia(entry.body, (ref) => loadResource(session, ref));
          urls.push(...embedded.urls);
          enriched.push({ ...entry, body: embedded.html });
        }
        return enriched;
      })
      .then((next) => {
        if (cancel) {
          for (const url of urls) URL.revokeObjectURL(url);
          return;
        }
        for (const url of mediaUrls.current) URL.revokeObjectURL(url);
        mediaUrls.current = urls.slice();
        setRows(next);
        setRowsAt(pageKey);
      })
      .catch((err: unknown) => {
        for (const url of urls) URL.revokeObjectURL(url);
        if (!cancel) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancel = true;
    };
  }, [session, cursor, mode, pageKey]);

  useEffect(() => {
    const urls = mediaUrls;
    return () => {
      for (const url of urls.current) URL.revokeObjectURL(url);
      urls.current = [];
    };
  }, []);

  useEffect(() => {
    scrollerRef.current?.scrollTo({ top: 0 });
  }, [original, mode]);

  const total = session?.keys.length ?? 0;
  const page = Math.floor(cursor / DICT_PAGE_SIZE) + 1;
  const pages = Math.max(1, Math.ceil(total / DICT_PAGE_SIZE));
  const letter = session ? bandAt(session.bands, cursor) : null;
  const prefix = letter ? bandAt(letter.children, cursor) : null;
  const thirdBands = useMemo(
    () => railMode === 'full' && showThird && session && prefix ? thirdLetterBands(session.keys, prefix) : [],
    [railMode, showThird, session, prefix],
  );
  const third = bandAt(thirdBands, cursor);
  const suggestions =
    source && suggestOpen && query.trim() ? suggest(source, query, 8) : [];

  function jump(index: number) {
    setMode('page');
    setCursor(Math.max(0, Math.min(index, Math.max(0, total - 1))));
    setFocus(null);
    setQuery('');
    setNotice('');
    setSuggestOpen(false);
  }

  function openAt(index: number, nextMode: 'page' | 'entry', note = '') {
    if (nextMode === 'entry' && section) visit(section.ids[index] ?? 0);
    setCursor(index);
    setFocus(index);
    setMode(nextMode);
    setNotice(note);
    setSuggestOpen(false);
    const head = session?.keys[index];
    if (head) setQuery(head);
  }

  function openSearchHit(id: number, note = '', revisit = false) {
    if (!revisit) visit(id);
    else anchor.current = id;
    setSearching(false);
    setOriginal(id);
    setMode('entry');
    setFocus(sections.find(item => item.positions.has(id))?.positions.get(id) ?? null);
    setQuery(source?.keys[id] ?? '');
    setNotice(note);
    setSuggestOpen(false);
  }

  function runSearch(raw = query, exactOnly = false) {
    if (!source) return;
    const hit = findEntry(source, raw);
    if (!hit || (exactOnly && !hit.exact)) {
      setNotice(`没有「${raw.trim()}」`);
      setSuggestOpen(false);
      return;
    }
    const head = source.keys[hit.index] ?? raw;
    openSearchHit(
      hit.index,
      hit.exact ? '' : `没有完全一致的词条，这是最接近的「${head}」`,
    );
  }

  function step(delta: number) {
    if (!session) return;
    if (mode === 'entry') {
      const next = Math.max(0, Math.min(session.keys.length - 1, cursor + delta));
      openAt(next, 'entry');
      return;
    }
    const next = cursor + delta * DICT_PAGE_SIZE;
    if (next < 0) {
      if (cursor > 0) jump(0);
      return;
    }
    if (next >= session.keys.length) return;
    jump(next);
  }

  const pager = session && (
          <Pager
            mode={mode}
            page={page}
            pages={pages}
            cursor={cursor}
            total={total}
            atStart={cursor <= 0}
            atEnd={mode === 'entry' ? cursor >= total - 1 : cursor + DICT_PAGE_SIZE >= total}
            onStep={step}
            onOpenPage={() => {
              setCursor(pageStartFor(cursor));
              setMode('page');
              setFocus(null);
              setNotice('');
            }}
          />
        );

  if (trail && source) return <DictionaryTrail book={book.id} words={source.keys} current={original}
    title={book.title} back={() => setTrail(false)} open={id => openSearchHit(id, '', true)}>
      {source.stylesheet && <style>{source.stylesheet}</style>}
      {error || (ready && rows[0] ? <Definition entry={rows[0]} onClick={event => {
        const word = event.target instanceof Element ? event.target.closest('a[data-lookup]')?.getAttribute('data-lookup') : null;
        if (word) { event.preventDefault(); runSearch(word, event.target instanceof Element && !!event.target.closest('a[filepos]')); }
      }}/> : '正在取出释义…')}
    </DictionaryTrail>;
  const sourceLabel = dictSourceLabel(book.dictSource);

  return (
    <div className="flex h-full w-full flex-col">
      <header
        className="flex items-center gap-2 border-b border-lavender-100/70 bg-white/40 px-3 py-2 backdrop-blur-md md:px-6"
        style={{ paddingTop: 'calc(8px + env(safe-area-inset-top, 0px))' }}
      >
        <Link
          to="/books"
          className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-sm text-ink-500 transition hover:bg-lavender-50"
        >
          <ChevronLeft size={16} />
          书架
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
          <h2
            className="truncate text-base font-normal tracking-wide text-ink-900"
            style={{ fontFamily: 'var(--font-serif)' }}
          >
            {book.title}
          </h2>
          {sections.length > 1 && (
            <select aria-label="词典分区" value={section?.name ?? ''} className="shrink-0 bg-transparent py-1 text-xs text-ink-500"
              onChange={event => {
                const next = sections.find(item => item.name === event.target.value);
                if (!next || next === section) return;
                jump(0);
                setOriginal(next.ids[0] ?? 0);
                setExpanded(false);
                setShowThird(false);
              }}>
              {sections.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
            </select>
          )}
          </div>
          <div className="truncate text-[11px] font-light text-ink-500">
            词典 · {sourceLabel}
            {total > 0 ? ` · ${total.toLocaleString('en-US')} 条` : ''}
            {letter ? ` · ${letter.label}${prefix && prefix.label !== letter.label ? ` / ${prefix.label}` : ''}${third && third.label !== prefix?.label ? ` / ${third.label}` : ''}` : ''}
          </div>
        </div>
        {section?.name === '正文' && (
          <label className="relative inline-flex shrink-0 items-center p-2 text-ink-500">
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
              <rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>
            </svg>
            <select aria-label="字母侧栏" value={railMode} onChange={event => setRailMode(event.target.value)}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0">
              <option value="full">逐级定位</option>
              <option value="initial">只留首字母</option>
              <option value="hidden">全部收起</option>
            </select>
          </label>
        )}
        <button aria-label="查词路径" disabled={!source} className="p-2 text-ink-500" onClick={() => { if (anchor.current === null && source?.keys[original]) visit(original); setTrail(true); }}><GitBranch size={17}/></button>
        <button aria-label="查词" aria-expanded={searching} className="p-2 text-ink-500" onClick={() => setSearching(!searching)}><Search size={18}/></button>
      </header>

      {(searching || (mode === 'entry' && session) || notice) && <div className="relative z-20 shrink-0 border-b border-lavender-100/70 bg-white/50 px-3 py-3 md:px-6">
        {searching && <form
          className="relative mx-auto max-w-2xl"
          onSubmit={(event) => {
            event.preventDefault();
            runSearch();
          }}
        >
          <Search
            size={15}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-500"
          />
          <input
            autoFocus
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSuggestOpen(true);
            }}
            onFocus={() => {
              if (query.trim()) setSuggestOpen(true);
            }}
            placeholder="查一个词，显示完整释义"
            className="w-full rounded-xl border border-lavender-200 bg-white py-2 pl-9 pr-16 text-sm text-ink-900 outline-none focus:border-lavender-400"
            aria-label="查词"
          />
          <button
            type="submit"
            className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-lg bg-lavender-200 px-2.5 py-1 text-xs text-ink-900 hover:bg-lavender-300"
          >
            查词
          </button>
          {suggestions.length > 0 && (
            <ul className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-xl border border-lavender-100 bg-white py-1 shadow-lg">
              {suggestions.map((index) => (
                <li key={index}>
                  <button
                    type="button"
                    className="block w-full truncate px-3 py-1.5 text-left text-sm text-ink-900 hover:bg-lavender-50"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => openSearchHit(index)}
                  >
                    {source?.keys[index]}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </form>}
        {mode === 'entry' && pager}
        {notice && (
          <p className="mx-auto mt-2 max-w-2xl text-xs text-ink-500">{notice}</p>
        )}
      </div>}

      <div className="flex min-h-0 flex-1">
      <div ref={scrollerRef} className="min-h-0 min-w-0 flex-1 overflow-y-auto px-3 pt-4 md:px-6" style={{ paddingBottom: 'calc(1rem + env(safe-area-inset-bottom, 0px))' }}>
        <div className="mx-auto max-w-2xl">
          {error && (
            <p className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-600">{error}</p>
          )}
          {!error && !session && (
            <p className="py-12 text-center text-sm text-ink-500">正在打开词典…</p>
          )}
          {session && book.content && !book.content.startsWith('电子词典 ·') && mode === 'page' && cursor === 0 && (
            <details className="mb-4 text-sm text-ink-500">
              <summary className="cursor-pointer">关于这本词典</summary>
              <p className="mt-2 whitespace-pre-wrap">{book.content}</p>
            </details>
          )}
          {!error && session && !ready && (
            <p className="py-8 text-center text-sm text-ink-500">正在取出释义…</p>
          )}
          {session?.stylesheet && <style>{session.stylesheet}</style>}
          <ul className="flex flex-col gap-3">
            {ready && rows.map((row) => (
              <li
                key={row.index}
                className={`rounded-2xl border px-4 py-3 ${
                  focus === row.index
                    ? 'border-lavender-300 bg-lavender-50/80'
                    : 'border-lavender-100 bg-white/80'
                }`}
              >
                <div className="mb-1 flex items-baseline justify-between gap-3">
                  {mode === 'page' ? (
                    <button
                      type="button"
                      className="truncate text-left text-xl text-ink-900"
                      style={{ fontFamily: 'var(--font-serif)' }}
                      onClick={() => openAt(row.index, 'entry')}
                    >
                      {row.headword}
                    </button>
                  ) : (
                    <h3
                      className="truncate text-xl text-ink-900"
                      style={{ fontFamily: 'var(--font-serif)' }}
                    >
                      {row.headword}
                    </h3>
                  )}
                  {mode === 'entry' && (
                    <span className="shrink-0 text-[11px] text-lavender-600">完整释义</span>
                  )}
                </div>
                <Definition
                  entry={row}
                  onClick={(event) => {
                    const target = event.target;
                    if (!(target instanceof Element)) return;
                    const link = target.closest('a[data-lookup]');
                    if (!link) return;
                    event.preventDefault();
                    const word = link.getAttribute('data-lookup');
                    if (word) runSearch(word, link.hasAttribute('filepos'));
                  }}
                />
              </li>
            ))}
          </ul>
          {mode === 'page' && ready && pager}
        </div>
      </div>
      {section?.name === '正文' && session && railMode !== 'hidden' && <aside className="flex min-h-0 shrink-0 border-l border-lavender-100 bg-white/45">
        {thirdBands.length > 0 && <ThicknessBar key={'third-' + prefix?.start} bands={thirdBands} cursor={cursor} label={prefix?.label + ' 的第三字母分布'} onJump={jump}/>}
        {railMode === 'full' && expanded && letter && <ThicknessBar key={letter.start} bands={letter.children} cursor={cursor} label={letter.label + ' 的分布'} onJump={index => { setShowThird(true); jump(index); }}/>}
        <ThicknessBar bands={session.bands} cursor={cursor} label="字母厚度" onJump={index => { setExpanded(true); setShowThird(false); jump(index); }}/>
      </aside>}
      </div>
    </div>
  );
}

function ThicknessBar({
  bands,
  cursor,
  label,
  onJump,
}: {
  bands: ThicknessBand[];
  cursor: number;
  label: string;
  onJump: (index: number) => void;
}) {
  const total = bands.reduce((sum, band) => sum + band.count, 0);
  const rail = useRef<HTMLDivElement>(null);
  const pointer = useRef<number | null>(null);
  const activeStart = bandAt(bands, cursor)?.start;
  useEffect(() => {
    const el = rail.current;
    const active = el?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!el || !active || pointer.current !== null) return;
    const offset = active.getBoundingClientRect().top - el.getBoundingClientRect().top;
    if (offset < 0 || offset + active.offsetHeight > el.clientHeight) el.scrollTop += offset - el.clientHeight / 2;
  }, [activeStart]);
  function choose(y: number) {
    const el = rail.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    if (y < box.top + 14) el.scrollTop -= 12;
    if (y > box.bottom - 14) el.scrollTop += 12;
    const hit = document.elementFromPoint(box.left + box.width / 2, Math.max(box.top + 1, Math.min(y, box.bottom - 1)))?.closest('button');
    if (hit && el.contains(hit) && hit.dataset.start !== undefined) onJump(Number(hit.dataset.start));
  }
  return <div ref={rail} role="group" aria-label={label} className="flex h-full w-9 touch-none select-none flex-col overflow-y-auto overscroll-contain text-xs text-ink-700"
    onPointerDown={e => { if (!e.isPrimary || e.button !== 0) return; pointer.current=e.pointerId; e.currentTarget.setPointerCapture(e.pointerId); choose(e.clientY); }}
    onPointerMove={e => { if (pointer.current === e.pointerId) choose(e.clientY); }}
    onLostPointerCapture={() => { pointer.current=null; }}>
    {bands.map(band => <button type="button" key={band.start} data-start={band.start} aria-pressed={band.start===activeStart}
      title={band.label + ' · ' + band.count + ' 条'} className={'border-b border-lavender-100 ' + (band.start === activeStart ? 'bg-lavender-200' : '')}
      style={{ flex: band.count + ' 0 20px', minHeight: 20 + 64 * band.count / Math.max(1,total) }}
      onClick={e => { if (e.detail===0) onJump(band.start); }}>{band.label}</button>)}
  </div>;
}

function Pager({
  mode,
  page,
  pages,
  cursor,
  total,
  atStart,
  atEnd,
  onStep,
  onOpenPage,
}: {
  mode: 'page' | 'entry';
  page: number;
  pages: number;
  cursor: number;
  total: number;
  atStart: boolean;
  atEnd: boolean;
  onStep: (delta: number) => void;
  onOpenPage: () => void;
}) {
  return (
    <div className="mx-auto mt-3 flex max-w-2xl items-center justify-between gap-2 text-xs text-ink-500">
      <button
        type="button"
        className="inline-flex items-center gap-0.5 rounded-full border border-lavender-200 bg-white px-2.5 py-1 text-ink-700 hover:bg-lavender-50 disabled:opacity-40"
        disabled={atStart}
        onClick={() => onStep(-1)}
      >
        <ChevronLeft size={13} />
        {mode === 'entry' ? '上一条' : '上一页'}
      </button>
      <div className="min-w-0 truncate text-center">
        {mode === 'entry'
          ? `第 ${(cursor + 1).toLocaleString('en-US')} / ${total.toLocaleString('en-US')} 条`
          : `第 ${page.toLocaleString('en-US')} / ${pages.toLocaleString('en-US')} 页`}
        {mode === 'entry' && (
          <button
            type="button"
            className="ml-2 text-lavender-600 underline-offset-2 hover:underline"
            onClick={onOpenPage}
          >
            翻开这一页
          </button>
        )}
      </div>
      <button
        type="button"
        className="inline-flex items-center gap-0.5 rounded-full border border-lavender-200 bg-white px-2.5 py-1 text-ink-700 hover:bg-lavender-50 disabled:opacity-40"
        disabled={atEnd}
        onClick={() => onStep(1)}
      >
        {mode === 'entry' ? '下一条' : '下一页'}
        <ChevronRight size={13} />
      </button>
    </div>
  );
}

function Definition({
  entry,
  onClick,
}: {
  entry: DictEntryView;
  onClick: (event: MouseEvent<HTMLDivElement>) => void;
}) {
  if (!entry.body) {
    return <p className="text-sm text-ink-500">（这条没有释义）</p>;
  }
  if (entry.kind === 'text') {
    return (
      <p className="whitespace-pre-wrap text-[15px] leading-relaxed text-ink-900">
        {entry.body}
      </p>
    );
  }
  return (
    <div
      className="dict-def"
      onClick={onClick}
      dangerouslySetInnerHTML={{ __html: sanitizeDefinitionHtml(entry.body) }}
    />
  );
}
