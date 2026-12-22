import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Bookmark,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  ListTree,
  Menu,
  MessageSquarePlus,
  Search,
  Send,
  Square,
  X,
} from 'lucide-react';
import BookmarkTocPanel from '../components/BookmarkTocPanel';
import DictLookupCard from '../components/reader/DictLookupCard';
import ExcerptPanel from '../components/reader/ExcerptPanel';
import JumpDialog from '../components/reader/JumpDialog';
import ReaderMenu from '../components/reader/ReaderMenu';
import SearchPanel from '../components/reader/SearchPanel';
import TypesetPanel from '../components/reader/TypesetPanel';
import { db, getSettings, saveSettings } from '../db';
import {
  addBookmark,
  extractExcerpt,
  getBookConversation,
  updateReadingPosition,
} from '../lib/books';
import { sendMessage, letPersonaSpeak } from '../lib/chat';
import { styleIdForPersona } from '../lib/persona-style';
import { getActiveBranch } from '../lib/branch';
import PersonaPicker from '../components/PersonaPicker';
import StylePicker from '../components/StylePicker';
import EndpointPicker from '../components/EndpointPicker';
import { saveFile } from '../lib/save-file';
import { makeTextAnchor, lookupQueryFromSelection } from '../lib/reader/anchors';
import { addAnnotation, listAnnotations } from '../lib/reader/annotations';
import { exportAnnotationsMarkdown } from '../lib/reader/excerpts';
import { classifyReaderGesture, gestureTogglesImmersive, gestureTurnsPage } from '../lib/reader/gestures';
import { paintTextHighlights } from '../lib/reader/highlight';
import { JumpHistory } from '../lib/reader/jump-history';
import { getReaderPrefs, saveReaderPrefs } from '../lib/reader/prefs';
import { searchBookText, type TextSearchHit } from '../lib/reader/search';
import { firstVisibleOffset, findParagraphByOffset, scrollChildIntoView, selectionOffsets } from '../lib/reader/text-dom';
import { restoreOffsetAfterReflow, splitPlainParagraphs } from '../lib/reader/typeset';
import { listenReaderVolumeKeys, setReaderVolumeKeys } from '../lib/native/reader-keys';
import type { Book, Conversation, Message, Persona, ReaderTypeset } from '../types';
import { DEFAULT_TYPESET } from '../lib/reader/typeset';

export default function TextReader({ book }: { book: Book }) {
  const navigate = useNavigate();
  const conversation = useBookConversation(book);
  const allMessages = useLiveQuery(
    () =>
      conversation?.id
        ? db.messages.where({ conversationId: conversation.id }).sortBy('createdAt')
        : [],
    [conversation?.id],
    [],
  );
  const personas = useLiveQuery(() => db.personas.toArray(), []);
  const styles = useLiveQuery(() => db.writingStyles.toArray(), [], []);
  const endpoints = useLiveQuery(() => db.endpoints.toArray(), [], []);
  const settings = useLiveQuery(() => getSettings(), [], null);
  const annotations = useLiveQuery(() => listAnnotations(book.id), [book.id], []);

  const [endpointId, setEndpointId] = useState<string | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [personaId, setPersonaId] = useState<string | null>(null);
  const [styleId, setStyleId] = useState<string | null>(null);

  useEffect(() => {
    if (!endpoints || !settings) return;
    const ep = endpoints.find((e) => e.id === settings.defaultEndpointId) ?? endpoints[0];
    if (!ep) return;
    setEndpointId(ep.id);
    const m =
      settings.defaultModel && ep.chatModels.includes(settings.defaultModel)
        ? settings.defaultModel
        : ep.chatModels[0] ?? null;
    setModel(m);
    const activePersonaId = conversation?.personaId ?? settings.defaultPersonaId;
    setPersonaId(activePersonaId);
    if (activePersonaId && !personas) return;
    const persona = activePersonaId ? personas?.find((p) => p.id === activePersonaId) : undefined;
    setStyleId(styleIdForPersona(persona, settings.defaultStyleId));
  }, [endpoints, settings, conversation, personas]);

  function selectedPersona() {
    if (!personaId) return undefined;
    return personas?.find((p) => p.id === personaId);
  }
  function styleFor(id: string | null | undefined) {
    const persona = id ? personas?.find((p) => p.id === id) : undefined;
    const sid = styleIdForPersona(persona, settings?.defaultStyleId);
    if (!sid) return undefined;
    return styles?.find((s) => s.id === sid);
  }
  function selectedStyle() {
    if (!styleId) return undefined;
    return styles?.find((s) => s.id === styleId);
  }
  function selectedEndpoint() {
    return endpoints?.find((e) => e.id === endpointId);
  }
  function groupOthers(): Persona[] | undefined {
    const ids = conversation?.personaIds ?? [];
    if (ids.length < 2 || !personas) return undefined;
    return personas.filter((p) => ids.includes(p.id) && p.id !== personaId);
  }

  const [streamingId, setStreamingId] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const [branch, setBranch] = useState<Message[]>([]);
  useEffect(() => {
    if (!conversation || !allMessages) {
      setBranch([]);
      return;
    }
    getActiveBranch(conversation).then(setBranch);
  }, [conversation, allMessages]);

  const readerRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const [scrollFraction, setScrollFraction] = useState(0);
  const [offset, setOffset] = useState(book.lastPosition ?? 0);
  const historyRef = useRef(new JumpHistory());
  const [returnPoint, setReturnPoint] = useState(false);
  const [chromeHidden, setChromeHidden] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [excerptOpen, setExcerptOpen] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [typesetOpen, setTypesetOpen] = useState(false);
  const [typeset, setTypeset] = useState<ReaderTypeset>(DEFAULT_TYPESET);
  const [volumeKeys, setVolumeKeys] = useState(false);
  const [lastDictId, setLastDictId] = useState<string | null>(null);
  const [dictQuery, setDictQuery] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<TextSearchHit[]>([]);
  const [searchNotice, setSearchNotice] = useState('');
  const searchAbort = useRef<AbortController | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const touchRef = useRef({ x: 0, y: 0, t: 0, moved: false, longPress: false, timer: 0 });

  useEffect(() => {
    void getReaderPrefs().then((prefs) => {
      setTypeset(prefs.typeset);
      setVolumeKeys(prefs.volumeKeys);
      setLastDictId(prefs.lastDictId);
    });
  }, []);

  function currentOffset() {
    const el = readerRef.current;
    const root = articleRef.current;
    if (!el || !root) return offset;
    return firstVisibleOffset(el, root, offset);
  }

  function handleScroll() {
    const el = readerRef.current;
    if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    const frac = max > 0 ? el.scrollTop / max : 0;
    setScrollFraction(frac);
    const pos = currentOffset();
    setOffset(pos);
    void updateReadingPosition(book.id, pos);
  }

  function jumpToPosition(pos: number, reason?: 'toc' | 'search' | 'bookmark' | 'manual' | 'excerpt' | 'annotation') {
    const el = readerRef.current;
    const root = articleRef.current;
    if (!el) return;
    if (reason) {
      historyRef.current.remember({ position: currentOffset(), scrollTop: el.scrollTop }, reason);
      setReturnPoint(true);
    } else {
      historyRef.current.noteSequentialMove();
    }
    const target = restoreOffsetAfterReflow(pos, book.totalChars);
    if (root) {
      const para = findParagraphByOffset(root, target);
      if (para) scrollChildIntoView(el, para);
      else {
        const frac = book.totalChars > 0 ? target / book.totalChars : 0;
        el.scrollTop = frac * (el.scrollHeight - el.clientHeight);
      }
    }
    setOffset(target);
    void updateReadingPosition(book.id, target);
  }

  function jumpBack() {
    const point = historyRef.current.take();
    setReturnPoint(false);
    if (!point) return;
    const el = readerRef.current;
    if (el && point.scrollTop != null) {
      el.scrollTop = point.scrollTop;
      setOffset(point.position);
      void updateReadingPosition(book.id, point.position);
      return;
    }
    jumpToPosition(point.position);
  }

  const [pickersOpen, setPickersOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return sessionStorage.getItem('lisse:readPickers') === '1';
  });
  useEffect(() => {
    sessionStorage.setItem('lisse:readPickers', pickersOpen ? '1' : '0');
  }, [pickersOpen]);

  const [selection, setSelection] = useState<{ text: string; position: number; end: number } | null>(null);
  function captureSelection() {
    const root = articleRef.current;
    if (!root) return;
    const hit = selectionOffsets(root, book.content, currentOffset());
    if (!hit) {
      setSelection(null);
      return;
    }
    setSelection({ text: hit.text.trim(), position: hit.start, end: hit.end });
  }

  const [composer, setComposer] = useState('');
  const [composerOpen, setComposerOpen] = useState(false);
  const [bookmarkNote, setBookmarkNote] = useState('');
  const [bookmarkSaving, setBookmarkSaving] = useState(false);
  const [bookmarkDialogOpen, setBookmarkDialogOpen] = useState(false);

  async function handleAddBookmark() {
    if (!selection) return;
    const note = bookmarkNote.trim();
    setBookmarkSaving(true);
    try {
      await addBookmark({
        bookId: book.id,
        position: selection.position,
        snippet: selection.text,
        note: note || undefined,
      });
      if (note && conversation && endpointId && model) {
        const ep = selectedEndpoint();
        if (ep) {
          const excerpt = extractExcerpt(book.content, selection.position, 800);
          const controller = new AbortController();
          abortRef.current?.abort();
          abortRef.current = controller;
          setStreamingText('');
          setBookmarkDialogOpen(false);
          setBookmarkNote('');
          setSelection(null);
          await sendMessage({
            conversation,
            endpoint: ep,
            model,
            userText: note,
            persona: selectedPersona(),
            style: selectedStyle(),
            groupOthers: groupOthers(),
            bookAnchor: {
              position: selection.position,
              selection: selection.text,
              excerpt,
              isAnnotation: true,
            },
            signal: controller.signal,
            onDelta: (delta, assistantId) => {
              setStreamingId(assistantId);
              setStreamingText((prev) => prev + delta);
            },
            onThinking: (_delta, assistantId) => {
              setStreamingId(assistantId);
            },
          });
          await saveSettings({
            defaultEndpointId: ep.id,
            defaultModel: model,
            defaultPersonaId: personaId,
          });
          setStreamingId(null);
          setStreamingText('');
          abortRef.current = null;
          return;
        }
      }
    } finally {
      setBookmarkSaving(false);
      setBookmarkDialogOpen(false);
      setBookmarkNote('');
      setSelection(null);
    }
  }

  async function saveMark(withNote: boolean) {
    if (!selection) return;
    const anchor = makeTextAnchor(book.content, selection.position, selection.end);
    await addAnnotation({
      bookId: book.id,
      kind: withNote ? 'note' : 'underline',
      position: anchor.start,
      start: anchor.start,
      end: anchor.end,
      quote: anchor.quote,
      prefix: anchor.prefix,
      suffix: anchor.suffix,
      note: withNote ? noteDraft.trim() || undefined : undefined,
    });
    setSelection(null);
    setNoteDraft('');
    setNoteOpen(false);
    window.getSelection()?.removeAllRanges();
  }

  function openComposerWithSelection() {
    if (!selection) return;
    setComposerOpen(true);
  }
  function openComposerFresh() {
    setComposerOpen(true);
  }

  async function handleSend() {
    if (!conversation || !endpointId || !model) return;
    const text = composer.trim();
    if (!text) return;
    const ep = selectedEndpoint();
    if (!ep) return;
    const position = selection ? selection.position : currentOffset();
    const excerpt = extractExcerpt(book.content, position);
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setStreamingText('');
    await sendMessage({
      conversation,
      endpoint: ep,
      model,
      userText: text,
      persona: selectedPersona(),
      style: selectedStyle(),
      groupOthers: groupOthers(),
      bookAnchor: { position, selection: selection?.text, excerpt },
      signal: controller.signal,
      onDelta: (delta, assistantId) => {
        setStreamingId(assistantId);
        setStreamingText((prev) => prev + delta);
      },
      onThinking: (_delta, assistantId) => {
        setStreamingId(assistantId);
      },
    });
    await saveSettings({
      defaultEndpointId: ep.id,
      defaultModel: model,
      defaultPersonaId: personaId,
    });
    setComposer('');
    setSelection(null);
    setStreamingId(null);
    setStreamingText('');
    abortRef.current = null;
  }

  function handleAbort() {
    abortRef.current?.abort();
  }

  async function handleLetSpeak(speaker: Persona) {
    if (!conversation || !endpointId || !model) return;
    const ep = selectedEndpoint();
    if (!ep) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setStreamingText('');
    const others = (personas ?? []).filter(
      (p) => (conversation.personaIds ?? []).includes(p.id) && p.id !== speaker.id,
    );
    await letPersonaSpeak({
      conversation,
      endpoint: ep,
      model,
      persona: speaker,
      style: styleFor(speaker.id),
      groupOthers: others.length > 0 ? others : undefined,
      signal: controller.signal,
      onDelta: (delta, assistantId) => {
        setStreamingId(assistantId);
        setStreamingText((prev) => prev + delta);
      },
      onThinking: (_delta, assistantId) => {
        setStreamingId(assistantId);
      },
    });
    setStreamingId(null);
    setStreamingText('');
    abortRef.current = null;
  }

  const restoredRef = useRef(false);
  useEffect(() => {
    const el = readerRef.current;
    const root = articleRef.current;
    if (!el || !root || restoredRef.current) return;
    if (book.lastPosition && book.totalChars > 0) {
      jumpToPosition(book.lastPosition);
      restoredRef.current = true;
    }
  }, [book.id, book.lastPosition, book.totalChars, typeset.fontSize]);

  useEffect(() => {
    const root = articleRef.current;
    if (!root) return;
    paintTextHighlights(root, book.content, annotations ?? []);
  }, [annotations, book.content, typeset, book.format]);

  useEffect(() => {
    if (!volumeKeys) return;
    let active = true;
    let stop: (() => void) | undefined;
    void listenReaderVolumeKeys((direction) => {
      if (!active) return;
        pageBy(direction === 'up' ? -1 : 1);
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
  }, [volumeKeys]);

  useEffect(() => {
    return () => {
      searchAbort.current?.abort();
      void setReaderVolumeKeys(false);
    };
  }, [book.id]);

  function pageBy(delta: number) {
    const el = readerRef.current;
    if (!el) return;
    historyRef.current.noteSequentialMove();
    el.scrollTop += delta * Math.max(80, el.clientHeight * 0.92);
  }

  const ignoreTouch = useRef(false);
  const lastTouchEnd = useRef(0);
  function onPointerEnd(clientX: number, clientY: number, rect: DOMRect) {
    const selected = Boolean(window.getSelection()?.toString().trim());
    if (selected) {
      captureSelection();
      return;
    }
    const sample = touchRef.current;
    const kind = classifyReaderGesture({
      pointerCount: 1,
      dx: clientX - sample.x,
      dy: clientY - sample.y,
      durationMs: Date.now() - sample.t,
      moved: sample.moved,
      zoomed: false,
      selecting: selected,
      longPress: sample.longPress,
      hitLink: false,
      hitChrome: menuOpen || tocOpen || searchOpen || excerptOpen || jumpOpen || typesetOpen || Boolean(dictQuery) || composerOpen,
      xRatio: (clientX - rect.left) / Math.max(1, rect.width),
      allowPageTurn: true,
    });
    const turn = gestureTurnsPage(kind);
    if (turn) {
      window.setTimeout(() => {
        if (window.getSelection()?.toString().trim()) {
          captureSelection();
          return;
        }
        pageBy(turn === 'next' ? 1 : -1);
      }, 280);
      return;
    }
    if (gestureTogglesImmersive(kind)) {
      const keep = currentOffset();
      setChromeHidden((value) => !value);
      requestAnimationFrame(() => jumpToPosition(keep));
    }
  }

  function runSearch() {
    searchAbort.current?.abort();
    const ctrl = new AbortController();
    searchAbort.current = ctrl;
    const hits = searchBookText(book.content, searchQuery, { toc: book.toc, signal: ctrl.signal });
    if (ctrl.signal.aborted) return;
    setSearchHits(hits);
    setSearchNotice(hits.length === 0 ? '没有找到匹配的文字。' : '');
  }

  async function exportNotes() {
    const markdown = exportAnnotationsMarkdown(book, annotations ?? []);
    await saveFile(new Blob([markdown], { type: 'text/markdown' }), `${book.title || '摘录'}.md`, 'Markdown');
  }

  function applyTypeset(next: ReaderTypeset) {
    const keep = currentOffset();
    setTypeset(next);
    void saveReaderPrefs({ typeset: next });
    requestAnimationFrame(() => jumpToPosition(keep));
  }

  const busy = streamingId !== null;
  const paragraphs = book.format === 'md' ? null : splitPlainParagraphs(book.content);

  return (
    <div className="flex h-full w-full flex-col">
      {!chromeHidden && (
        <header className="flex items-center gap-2 border-b border-lavender-100/70 bg-white/40 px-3 py-2 backdrop-blur-md md:px-6" style={{ paddingTop: 'calc(8px + env(safe-area-inset-top, 0px))' }}>
          <Link to="/books" className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-1 py-1 text-sm text-ink-500 transition hover:bg-lavender-50">
            <ChevronLeft size={16} />
            书架
          </Link>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-normal tracking-wide text-ink-900" style={{ fontFamily: 'var(--font-serif)' }}>
              {book.title}
            </h2>
            <button type="button" className="truncate text-[11px] font-light text-ink-500" onClick={() => setJumpOpen(true)}>
              {book.author ?? '佚名'} · {Math.round(scrollFraction * 100)}% ·
              {' '}
              {selection ? `已选 ${selection.text.length} 字` : '点进度跳转'}
            </button>
          </div>
          <button type="button" onClick={() => setPickersOpen((v) => !v)} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-ink-500" title={pickersOpen ? '收起 人格/风格/模型' : '展开 人格/风格/模型'}>
            {pickersOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
          <button type="button" onClick={() => setTocOpen(true)} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#B66B82]" aria-label="目录 / 书签">
            <ListTree size={16} />
          </button>
          <button type="button" onClick={() => setSearchOpen(true)} className="flex h-8 w-8 items-center justify-center rounded-full text-ink-500" aria-label="搜索">
            <Search size={16} />
          </button>
          <button type="button" onClick={() => setMenuOpen(true)} className="flex h-8 w-8 items-center justify-center rounded-full text-ink-500" aria-label="阅读菜单">
            <Menu size={16} />
          </button>
          <button type="button" onClick={() => navigate(`/chat/${conversation?.id ?? ''}`)} disabled={!conversation} className="hidden shrink-0 whitespace-nowrap rounded-full bg-lavender-200/60 px-3 py-1.5 text-xs text-lavender-600 ring-1 ring-lavender-300/40 disabled:opacity-50 sm:inline-flex">
            完整对话
          </button>
        </header>
      )}

      {pickersOpen && !chromeHidden && (
        <div className="flex flex-wrap items-center gap-2 border-b border-lavender-100/60 bg-white/30 px-3 py-1.5 text-xs md:px-6">
          <PersonaPicker personaId={personaId} onChange={setPersonaId} groupPersonaIds={conversation?.personaIds} />
          <StylePicker
            styleId={styleId}
            onChange={async (id) => {
              setStyleId(id);
              if (personaId) {
                await db.personas.update(personaId, { styleId: id, updatedAt: Date.now() });
              } else {
                await saveSettings({ defaultStyleId: id });
              }
            }}
          />
          <EndpointPicker endpointId={endpointId} model={model} onChange={(epId, m) => { setEndpointId(epId); setModel(m); }} />
        </div>
      )}

      <div
        ref={readerRef}
        onScroll={handleScroll}
        onMouseUp={captureSelection}
        onTouchStart={(event) => {
          window.clearTimeout(touchRef.current.timer);
          ignoreTouch.current = event.touches.length > 1 || Boolean((event.target as Element).closest('a,button,input,textarea,select'));
          if (ignoreTouch.current) return;
          const t = event.touches[0];
          if (!t) return;
          touchRef.current = { x: t.clientX, y: t.clientY, t: Date.now(), moved: false, longPress: false, timer: window.setTimeout(() => { touchRef.current.longPress = true; }, 420) };
        }}
        onTouchMove={(event) => {
          const t = event.touches[0];
          if (!t) return;
          if (Math.hypot(t.clientX - touchRef.current.x, t.clientY - touchRef.current.y) > 10) {
            touchRef.current.moved = true;
            window.clearTimeout(touchRef.current.timer);
          }
        }}
        onTouchCancel={() => { ignoreTouch.current = true; window.clearTimeout(touchRef.current.timer); }}
        onTouchEnd={(event) => {
          lastTouchEnd.current = Date.now();
          if (ignoreTouch.current) return;
          window.clearTimeout(touchRef.current.timer);
          const t = event.changedTouches[0];
          const rect = readerRef.current?.getBoundingClientRect();
          if (t && rect) onPointerEnd(t.clientX, t.clientY, rect);
        }}
        onClick={(event) => {
          const rect = readerRef.current?.getBoundingClientRect();
          if (!rect) return;
          if (Date.now() - lastTouchEnd.current < 500 || (event.target as Element).closest('a,button,input,textarea,select')) return;
          touchRef.current = { x: event.clientX, y: event.clientY, t: Date.now() - 40, moved: false, longPress: false, timer: 0 };
          onPointerEnd(event.clientX, event.clientY, rect);
        }}
        className="flex-1 overflow-y-auto overflow-x-hidden py-6"
        style={{ paddingLeft: typeset.margin, paddingRight: typeset.margin }}
      >
        <article
          ref={articleRef}
          className="reader-article mx-auto max-w-2xl"
          style={{
            fontFamily: 'var(--font-serif)',
            fontSize: typeset.fontSize,
            lineHeight: typeset.lineHeight,
            textAlign: typeset.align,
          }}
        >
          {!book.content || !book.content.trim() ? (
            <div className="py-12 text-center text-sm text-ink-500">
              这本书的内容是空的喵——可能导入时只填了标题没填正文。回到书架重新导入一次吧。
            </div>
          ) : book.format === 'md' ? (
            <div className="prose-msg" data-offset={0} style={{ ['--reader-gap' as string]: `${typeset.paragraphGap}em` }}>
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{book.content}</ReactMarkdown>
            </div>
          ) : (
            paragraphs?.map((para) => (
              <p key={para.start} data-offset={para.start} style={{ marginBottom: `${typeset.paragraphGap}em`, whiteSpace: 'pre-wrap' }}>
                {para.text}
              </p>
            ))
          )}
        </article>
      </div>

      {selection && !composerOpen && !bookmarkDialogOpen && !dictQuery && (
        <div className="reader-action-bar">
          <span className="min-w-0 flex-1 truncate text-xs text-ink-500">「{selection.text}」</span>
          <button type="button" onClick={() => setSelection(null)} aria-label="取消"><X size={13} /></button>
          <button type="button" onClick={() => setDictQuery(lookupQueryFromSelection(selection.text))}>查词</button>
          <button type="button" onClick={() => void saveMark(false)}>划线</button>
          <button type="button" onClick={() => setNoteOpen(true)}>批注</button>
          <button type="button" onClick={() => setBookmarkDialogOpen(true)} className="flex items-center gap-1"><Bookmark size={12} />书签</button>
          <button type="button" onClick={openComposerWithSelection} className="flex items-center gap-1"><MessageSquarePlus size={13} />吐槽</button>
        </div>
      )}

      {bookmarkDialogOpen && selection && (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-ink-900/20 backdrop-blur-sm md:items-center" onClick={() => { setBookmarkDialogOpen(false); setBookmarkNote(''); }}>
          <div className="w-full max-w-md rounded-t-2xl bg-white px-5 py-4 shadow-xl md:rounded-2xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="mb-1 text-sm font-semibold text-ink-900">加边注</h3>
            <div className="mb-3 max-h-20 overflow-y-auto rounded-lg border-l-2 border-amber-300 bg-amber-50/60 px-2 py-1 text-xs italic text-ink-700">「{selection.text}」</div>
            <textarea value={bookmarkNote} onChange={(e) => setBookmarkNote(e.target.value)} rows={3} placeholder="写几句批注……写了的话 AI 会读这段原文然后回应你" className="w-full resize-none rounded-lg border border-lavender-200 bg-white px-3 py-2 text-sm" autoFocus />
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" onClick={() => { setBookmarkDialogOpen(false); setBookmarkNote(''); }} className="rounded-lg px-4 py-1.5 text-sm text-ink-500">取消</button>
              <button type="button" onClick={handleAddBookmark} disabled={bookmarkSaving} className="flex items-center gap-1 rounded-lg bg-amber-200/80 px-4 py-1.5 text-sm font-medium text-amber-800 disabled:opacity-50">
                <Check size={14} />
                {bookmarkSaving ? '处理中…' : bookmarkNote.trim() ? '保存并让 AI 评' : '保存书签'}
              </button>
            </div>
          </div>
        </div>
      )}

      {streamingId && streamingText && (
        <div className="pointer-events-none fixed inset-x-0 bottom-32 z-20 mx-auto w-[min(92vw,40rem)] px-3">
          <div className="rounded-2xl border border-lavender-100 bg-white/85 px-3 py-2 text-sm text-ink-700 shadow-lg">{streamingText}</div>
        </div>
      )}

      {!chromeHidden && (composerOpen ? (
        <ComposerBar
          value={composer}
          onChange={setComposer}
          onSend={handleSend}
          onCancel={() => { setComposerOpen(false); setSelection(null); setComposer(''); }}
          onAbort={handleAbort}
          busy={busy}
          selection={selection?.text}
        />
      ) : (
        <div className="flex items-center justify-between gap-2 border-t border-lavender-100 bg-white/55 px-3 py-2 backdrop-blur-md md:px-6">
          <button type="button" onClick={openComposerFresh} className="flex items-center gap-1.5 rounded-full bg-lavender-200/70 px-4 py-2 text-sm text-lavender-600 ring-1 ring-lavender-300/50">
            <MessageSquarePlus size={14} />
            吐槽一句
          </button>
          {branch.length > 0 && (
            <button type="button" onClick={() => navigate(`/chat/${conversation?.id ?? ''}`)} className="text-xs text-ink-500">
              已有 {branch.filter((m) => m.role !== 'system').length} 条对话 →
            </button>
          )}
          {(conversation?.personaIds ?? []).length >= 2 && personas && branch.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {personas.filter((p) => (conversation?.personaIds ?? []).includes(p.id)).map((p) => (
                <button key={p.id} type="button" disabled={busy} onClick={() => handleLetSpeak(p)} className="flex items-center gap-1 rounded-full bg-white/80 px-2 py-1 text-xs shadow-sm ring-1 ring-lavender-100 disabled:opacity-40" style={{ color: p.color }}>
                  让 {p.name}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}

      {tocOpen && (
        <BookmarkTocPanel
          book={book}
          currentPosition={offset}
          currentSnippet={book.content.slice(offset, offset + 80)}
          emptyToc="这本书没有目录，仍可点进度跳转。"
          onClose={() => setTocOpen(false)}
          onJump={(position) => jumpToPosition(position, 'toc')}
        />
      )}

      {returnPoint && (
        <button type="button" className="reader-jump-back" onClick={jumpBack}>回到刚才位置</button>
      )}

      {dictQuery && (
        <DictLookupCard query={dictQuery} preferredDictId={lastDictId} onClose={() => setDictQuery(null)} onDictChange={setLastDictId} />
      )}

      {menuOpen && (
        <ReaderMenu
          onClose={() => setMenuOpen(false)}
          items={[
            { id: 'toc', label: '目录 / 书签', onClick: () => { setMenuOpen(false); setTocOpen(true); } },
            { id: 'mark', label: '当前位置加签', onClick: () => { setMenuOpen(false); void addBookmark({ bookId: book.id, position: currentOffset(), snippet: book.content.slice(currentOffset(), currentOffset() + 80) }); } },
            { id: 'search', label: '全文搜索', onClick: () => { setMenuOpen(false); setSearchOpen(true); } },
            { id: 'typeset', label: '文字排版', onClick: () => { setMenuOpen(false); setTypesetOpen(true); } },
            { id: 'excerpt', label: '摘录汇总', onClick: () => { setMenuOpen(false); setExcerptOpen(true); } },
            { id: 'jump', label: '按进度跳转', onClick: () => { setMenuOpen(false); setJumpOpen(true); } },
            { id: 'vol', label: volumeKeys ? '关闭音量键翻页' : '开启音量键翻页', onClick: () => { const next = !volumeKeys; setVolumeKeys(next); void saveReaderPrefs({ volumeKeys: next }); setMenuOpen(false); } },
            { id: 'export', label: '导出摘录', onClick: () => { setMenuOpen(false); void exportNotes(); } },
            { id: 'chat', label: '完整对话', onClick: () => { setMenuOpen(false); navigate(`/chat/${conversation?.id ?? ''}`); } },
          ]}
        />
      )}

      {searchOpen && (
        <SearchPanel
          query={searchQuery}
          onQuery={setSearchQuery}
          onSearch={runSearch}
          onCancel={() => searchAbort.current?.abort()}
          onClose={() => { searchAbort.current?.abort(); setSearchOpen(false); }}
          searching={false}
          emptyHint="没有找到匹配的文字。"
          notice={searchNotice}
          rows={searchHits.map((hit, index) => ({ key: String(index), label: hit.chapter ?? `位置 ${hit.position}`, context: hit.context }))}
          onPick={(key) => {
            const hit = searchHits[Number(key)];
            if (!hit) return;
            jumpToPosition(hit.position, 'search');
            setSearchOpen(false);
          }}
        />
      )}

      {excerptOpen && (
        <ExcerptPanel
          book={book}
          items={annotations ?? []}
          onClose={() => setExcerptOpen(false)}
          onJump={(item) => { jumpToPosition(item.start ?? item.position, 'excerpt'); setExcerptOpen(false); }}
          onExport={() => void exportNotes()}
        />
      )}

      {typesetOpen && <TypesetPanel value={typeset} onChange={applyTypeset} onClose={() => setTypesetOpen(false)} />}

      {jumpOpen && (
        <JumpDialog
          label="按阅读进度跳转"
          progress={scrollFraction}
          onSubmit={(raw) => {
            const pct = Number(raw);
            if (Number.isFinite(pct)) jumpToPosition(Math.floor((Math.max(0, Math.min(100, pct)) / 100) * book.totalChars), 'manual');
            setJumpOpen(false);
          }}
          onClose={() => setJumpOpen(false)}
        />
      )}

      {noteOpen && selection && (
        <div className="reader-panel">
          <div className="reader-sheet-head"><strong className="text-sm">批注</strong></div>
          <div className="reader-sheet-body space-y-2">
            <p className="text-xs italic text-ink-600">「{selection.text}」</p>
            <textarea value={noteDraft} onChange={(e) => setNoteDraft(e.target.value)} rows={3} className="w-full rounded-lg border border-lavender-200 px-3 py-2 text-sm" placeholder="写几句笔记……" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setNoteOpen(false)}>取消</button>
              <button type="button" onClick={() => void saveMark(true)}>保存</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function useBookConversation(book: Book): Conversation | undefined {
  const [conv, setConv] = useState<Conversation | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    getBookConversation(book)
      .then((c) => { if (!cancelled) setConv(c); })
      .catch((e) => { console.error('[read] getBookConversation failed:', e); });
    return () => { cancelled = true; };
  }, [book.id, book.conversationId]);
  return conv;
}

function ComposerBar({
  value, onChange, onSend, onCancel, onAbort, busy, selection,
}: {
  value: string;
  onChange: (v: string) => void;
  onSend: () => void;
  onCancel: () => void;
  onAbort: () => void;
  busy: boolean;
  selection?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  useEffect(() => {
    const ta = ref.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 200)}px`;
  }, [value]);
  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    const isMobile = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !isMobile) {
      e.preventDefault();
      onSend();
    }
  }
  return (
    <div className="border-t border-lavender-100 bg-white/65 px-3 py-3 backdrop-blur-md md:px-6">
      {selection && <div className="mb-2 max-h-20 overflow-y-auto rounded-lg border-l-2 border-lavender-300 bg-lavender-50/60 px-2 py-1 text-xs italic text-ink-700">「{selection}」</div>}
      <div className="flex items-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-full p-2 text-ink-500" aria-label="收起"><X size={14} /></button>
        <textarea ref={ref} value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={handleKeyDown} rows={1} placeholder="对刚才那段的吐槽 / 评论 / 提问……" className="min-h-[40px] flex-1 resize-none rounded-2xl border border-lavender-100 bg-white px-3 py-2 text-[15px]" />
        {busy ? (
          <button type="button" onClick={onAbort} className="flex h-10 w-10 items-center justify-center rounded-full bg-rose-100 text-rose-500" aria-label="停止"><Square size={14} fill="currentColor" /></button>
        ) : (
          <button type="button" onClick={onSend} disabled={!value.trim()} className="flex h-10 w-10 items-center justify-center rounded-full bg-lavender-200/70 text-lavender-600 disabled:opacity-50" aria-label="发送"><Send size={16} /></button>
        )}
      </div>
    </div>
  );
}
