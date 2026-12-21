import { useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link, useNavigate } from 'react-router-dom';
import {
  BookOpen,
  ChevronLeft,
  FolderOpen,
  Library,
  MessageCircle,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { db } from '../db';
import { createPdfBook, createBook, deleteBook } from '../lib/books';
import { relativeTime } from '../lib/format';
import { dictSourceLabel, type ParsedDict } from '../lib/dict/types';
import {
  describeOcrResult,
  isPdfParseAborted,
  isScanLang,
  type ScanLang,
} from '../lib/pdf-scan';

export default function BooksPage() {
  const books = useLiveQuery(
    () => db.books.orderBy('updatedAt').reverse().toArray(),
    [],
    [],
  );
  // For showing the co-reading badge: count messages per linked conversation.
  const allMessages = useLiveQuery(() => db.messages.toArray(), [], []);

  function getCoreadMessageCount(bookConversationId?: string): number {
    if (!bookConversationId || !allMessages) return 0;
    return allMessages.filter(
      (m) => m.conversationId === bookConversationId && m.role !== 'system',
    ).length;
  }

  const [creating, setCreating] = useState(false);
  const navigate = useNavigate();

  async function handleDelete(id: string, e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!confirm('删除这本书？同步删除它的对话喵。')) return;
    await deleteBook(id);
  }

  return (
    <div className="flex h-full w-full flex-col">
      <header className="topbar flex items-center gap-3 px-3 py-3 md:px-6">
        <Link
          to="/chat"
          className="hidden items-center gap-1 rounded-lg px-2 py-1 text-sm text-ink-500 transition hover:bg-lavender-50 md:inline-flex"
        >
          <ChevronLeft size={16} />
          返回
        </Link>
        <h2 className="endpoint-card-title">书架</h2>
        <div className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={async () => {
              const b = await createBook({
                title: '示例 · 春の章',
                author: '理理酱',
                content: DEMO_BOOK,
                format: 'md',
              });
              navigate(`/read/${b.id}`);
            }}
            className="btn-ghost"
          >
            示例书
          </button>
          <button
            type="button"
            onClick={async () => {
              try {
                const { buildSampleMdx } = await import('../lib/dict/mdx-build');
                const { parseMdx } = await import('../lib/dict/mdx');
                const { createDictionaryBook } = await import('../lib/dict/store');
                const parsed = await parseMdx(await buildSampleMdx());
                const book = await createDictionaryBook({
                  title: parsed.title,
                  parsed,
                });
                navigate(`/read/${book.id}`);
              } catch (err) {
                alert(err instanceof Error ? err.message : String(err));
              }
            }}
            className="btn-ghost"
          >
            示例词典
          </button>
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="btn-primary flex items-center gap-1.5"
          >
            <Plus size={16} />
            加书
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-3 py-6 md:px-6">
        <div className="mx-auto max-w-3xl">
          {books && books.length === 0 && (
            <div className="rounded-2xl border border-dashed border-lavender-300 bg-white/50 p-10 text-center text-sm text-ink-500">
              还没有书喵。<br />
              点上面「加书」上传 / 粘贴 TXT · Markdown · EPUB · PDF（含扫描版）· MOBI · PRC · AZW，
              或导入电子词典（MDX、StarDict，也可以直接选整个文件夹）。带词条的 MOBI 会当词典打开。PRC 会按 eReader 或 PalmDOC 来认。也可以先放一本示例书或示例词典。
            </div>
          )}

          <ul className="flex flex-col gap-3">
            {books?.map((b) => (
              <li key={b.id}>
                <button
                  type="button"
                  onClick={() => navigate(`/read/${b.id}`)}
                  className="endpoint-card !mt-0 group flex w-full items-center gap-3 !p-4 text-left transition hover:bg-white"
                >
                  <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-lavender-100 text-lavender-600">
                    {b.format === 'dict' ? <Library size={20} /> : <BookOpen size={20} />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <div
                        className="truncate text-base font-normal tracking-wide text-ink-900"
                        style={{ fontFamily: 'var(--font-serif)' }}
                      >
                        {b.title}
                      </div>
                      {(() => {
                        const count = getCoreadMessageCount(b.conversationId);
                        return count > 0 ? (
                          <span className="flex shrink-0 items-center gap-0.5 rounded-full bg-lavender-100 px-2 py-0.5 text-[10px] font-medium text-lavender-600">
                            <MessageCircle size={9} />
                            共读 {count}
                          </span>
                        ) : null;
                      })()}
                    </div>
                    <div className="text-xs font-light text-ink-500">
                      {b.author ? `${b.author} · ` : ''}
                      {b.format === 'pdf' ? (b.totalChars ? `PDF · ${b.totalChars} 页` : 'PDF 原版') : b.format === 'dict' ? (
                        <>
                          词典 · {dictSourceLabel(b.dictSource)} ·{' '}
                          {fmtThousands(b.totalChars)} 条 ·{' '}
                          {b.lastPosition
                            ? `翻到第 ${fmtThousands(b.lastPosition + 1)} 条`
                            : '未开读'}
                        </>
                      ) : (
                        <>
                          {fmtThousands(b.totalChars)} 字 ·{' '}
                          {b.lastPosition && b.totalChars > 0
                            ? `读到 ${Math.round((b.lastPosition / b.totalChars) * 100)}%`
                            : '未开读'}
                        </>
                      )}
                      {' · '}
                      {relativeTime(b.updatedAt)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => handleDelete(b.id, e)}
                    className="icon-btn danger"
                    aria-label="删除"
                  >
                    <Trash2 size={16} />
                  </button>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {creating && <BookEditor onClose={() => setCreating(false)} />}
    </div>
  );
}

function BookEditor({ onClose }: { onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [content, setContent] = useState('');
  const [format, setFormat] = useState<'txt' | 'md'>('md');
  const [parsing, setParsing] = useState(false);
  const [parseProgress, setParseProgress] = useState<{
    name: string;
    format: string;
    phase: string;
    pct: number;
  } | null>(null);
  const [importFacts, setImportFacts] = useState<
    { name: string; format: string; stage: string; message: string }[]
  >([]);
  const [parseError, setParseError] = useState<string>('');
  const [ocrNote, setOcrNote] = useState('');
  const [ocrLang, setOcrLang] = useState<ScanLang>('chi_sim');
  const [dicts, setDicts] = useState<ParsedDict[]>([]);
  const [importedToc, setImportedToc] = useState<
    import('../types').TocEntry[] | undefined
  >(undefined);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [originalPdf, setOriginalPdf] = useState<File | null>(null);
  const lastPdf = useRef<File | null>(null);
  const importedContent = useRef<string | null>(null);
  const navigate = useNavigate();

  useEffect(() => () => abortRef.current?.abort(), []);

  function requestClose() {
    abortRef.current?.abort();
    onClose();
  }

  async function importPdf(file: File, lang: ScanLang) {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    lastPdf.current = file;
    const shown = file.name;
    setParsing(true);
    setParseError('');
    setOcrNote('');
    setDicts([]);
    setParseProgress({ name: shown, format: 'PDF', phase: '正在打开', pct: 1 });
    try {
      const { parsePdf } = await import('../lib/pdf');
      const parsed = await parsePdf(file, {
        lang,
        signal: ctrl.signal,
        onProgress: (progress) => {
          if (ctrl.signal.aborted) return;
          setParseProgress({
            name: shown,
            format: 'PDF',
            phase: progress.phase,
            pct: progress.pct,
          });
        },
      });
      if (ctrl.signal.aborted) return;
      setOriginalPdf(null);
      setContent(parsed.content);
      importedContent.current = parsed.content;
      setFormat(parsed.format);
      setImportedToc(undefined);
      if (!title) setTitle(parsed.title);
      if (!author && parsed.author) setAuthor(parsed.author);
      setOcrNote(describeOcrResult(parsed));
    } catch (e) {
      if (ctrl.signal.aborted || isPdfParseAborted(e)) return;
      setParseError(e instanceof Error ? e.message : String(e));
    } finally {
      if (abortRef.current === ctrl) {
        setParsing(false);
        setParseProgress(null);
      }
    }
  }

  function isPdf(file: File) {
    return /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
  }

  function selectOriginalPdf(file: File) {
    setDicts([]);
    setOriginalPdf(file);
    lastPdf.current = file;
    setContent('');
    if (!title) setTitle(file.name.replace(/\.pdf$/i, ''));
  }

  async function handleFiles(files: File[]) {
    abortRef.current?.abort();
    setParseError('');
    setOcrNote('');
    setImportFacts([]);
    setOriginalPdf(null);
    lastPdf.current = null;
    importedContent.current = null;
    if (files.length === 0) return;
    if (files.length === 1 && isPdf(files[0]!)) {
      selectOriginalPdf(files[0]!);
      return;
    }
    const palm: File[] = [];
    const rest: File[] = [];
    for (const file of files) {
      if (isPalmFile(file) || mimeSuggestsPalm(file)) palm.push(file);
      else if (isDictionaryAnchor(file)) rest.push(file);
      else if (await sniffPalm(file)) palm.push(file);
      else rest.push(file);
    }
    if (rest.some(isDictionaryAnchor) || palm.length > 0) {
      setParsing(true);
      setParseProgress({ name: '', format: '', phase: '正在识别文件', pct: 0 });
      await new Promise((resolve) => setTimeout(resolve, 0));
      try {
        const parsed: ParsedDict[] = [];
        const notes: string[] = [];
        if (rest.some(isDictionaryAnchor)) {
          try {
            setParseProgress({ name: '', format: '', phase: '正在读取 MDX / StarDict', pct: 0 });
            const { prepareDictionary } = await import('../lib/dict/store');
            parsed.push(...(await prepareDictionary(rest)));
          } catch (e) {
            notes.push(e instanceof Error ? e.message : String(e));
          }
        }
        let book: {
          title: string;
          author?: string;
          content: string;
          format: 'md';
          toc: import('../types').TocEntry[];
        } | null = null;
        if (palm.length > 0) {
          const { parseMobiBlob, PalmParseError, palmFailureStageLabel } = await import('../lib/mobi');
          for (const file of palm) {
            const name = uploadName(file);
            const shown = name.split(/[/\\]/).pop() || name;
            setParseProgress({ name: shown, format: '', phase: '正在识别格式', pct: 0 });
            try {
              const result = await parseMobiBlob(file, name, (progress) => {
                const pct = progress.total > 0
                  ? Math.min(99, Math.round((progress.done / progress.total) * 100))
                  : 0;
                setParseProgress({
                  name: shown,
                  format: progress.format ?? '',
                  phase: progress.phase,
                  pct,
                });
              });
              setImportFacts((current) => [
                ...current,
                { name: shown, format: result.detected, stage: '', message: '' },
              ]);
              if (result.kind === 'dict') {
                parsed.push(result.dict);
                if (!author && result.author) setAuthor(result.author);
              } else if (!book) {
                book = result;
              } else {
                notes.push(`「${shown}」是正文，请单独再选一次。`);
              }
            } catch (e) {
              const stage = e instanceof PalmParseError ? palmFailureStageLabel(e.stage) : '';
              const format = e instanceof PalmParseError ? (e.format ?? '') : '';
              const message = e instanceof Error ? e.message : String(e);
              setImportFacts((current) => [...current, { name: shown, format, stage, message }]);
              const formatText = format ? `识别为 ${format}，` : '';
              const stageText = stage ? `${stage}失败：` : '';
              notes.push(`「${shown}」${formatText}${stageText}${message}`);
            }
          }
        }
        if (parsed.length === 0 && book) {
          setDicts([]);
          setContent(book.content);
          setFormat(book.format);
          setImportedToc(book.toc);
          if (!title) setTitle(book.title);
          if (!author && book.author) setAuthor(book.author);
          setParseError(notes.join('\n'));
          return;
        }
        if (parsed.length === 0) {
          setDicts([]);
          setContent('');
          setParseError(notes.join('\n') || '这些文件没有打开');
          return;
        }
        if (book) notes.unshift(`「${book.title}」是正文，这次先放入词典；正文请单独再选。`);
        setDicts(parsed);
        setContent('');
        setImportedToc(undefined);
        if (!title && parsed.length === 1) setTitle(parsed[0]?.title ?? '');
        setParseError(notes.join('\n'));
      } catch (e) {
        setDicts([]);
        setParseError(e instanceof Error ? e.message : String(e));
      } finally {
        setParsing(false);
        setParseProgress(null);
      }
      return;
    }
    setDicts([]);
    const file = files[0]!;
    const name = file.name.toLowerCase();
    // EPUB: parse via jszip + OPF spine → markdown + spine-derived TOC.
    if (name.endsWith('.epub')) {
      setParsing(true);
      try {
        const { parseEpub } = await import('../lib/epub');
        const parsed = await parseEpub(file);
        setContent(parsed.content);
        setFormat(parsed.format);
        setImportedToc(parsed.toc);
        if (!title) setTitle(parsed.title ?? file.name.replace(/\.epub$/i, ''));
        if (!author && parsed.author) setAuthor(parsed.author);
      } catch (e) {
        setParseError(e instanceof Error ? e.message : String(e));
      } finally {
        setParsing(false);
      }
      return;
    }
    if (isPdf(file)) {
      selectOriginalPdf(file);
      return;
    }
    const text = await file.text();
    setContent(text);
    setImportedToc(undefined);
    if (!title) {
      setTitle(file.name.replace(/\.(txt|md|markdown)$/i, ''));
    }
    setFormat(/\.(md|markdown)$/i.test(file.name) ? 'md' : 'txt');
  }

  async function handleSave() {
    if (originalPdf) {
      setParsing(true);
      try {
        await createPdfBook(originalPdf, title || originalPdf.name, author);
        onClose();
      } catch (err) {
        setParseError(err instanceof Error ? err.message : String(err));
      } finally { setParsing(false); }
      return;
    }
    if (dicts.length > 0) {
      if (dicts.length === 1 && !title.trim()) {
        alert('标题不能空');
        return;
      }
      try {
        const { createDictionaryBook } = await import('../lib/dict/store');
        let firstId = '';
        for (const parsed of dicts) {
          const book = await createDictionaryBook({
            title: dicts.length === 1 ? title : parsed.title,
            author,
            parsed,
          });
          if (!firstId) firstId = book.id;
        }
        onClose();
        navigate(`/read/${firstId}`);
      } catch (err) {
        const { formatStorageError } = await import('../lib/storage-guards');
        alert(formatStorageError(err));
      }
      return;
    }
    if (!title.trim() || !content.trim()) {
      alert('标题和内容都不能空');
      return;
    }
    try {
      const book = await createBook({
        title,
        author,
        content,
        format,
        toc: importedToc,
      });
      onClose();
      navigate(`/read/${book.id}`);
    } catch (err) {
      const { formatStorageError } = await import('../lib/storage-guards');
      alert(formatStorageError(err));
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-ink-900/30 backdrop-blur-sm md:items-center"
      onClick={requestClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-xl flex-col rounded-t-2xl bg-white shadow-xl md:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-lavender-100 px-5 py-3">
          <h3 className="text-lg font-semibold text-ink-900">加书</h3>
          <button
            type="button"
            onClick={requestClose}
            className="rounded-full p-1.5 text-ink-500 transition hover:bg-lavender-50"
            aria-label="关闭"
          >
            <X size={16} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">
          <div className="flex flex-col gap-3 text-sm">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-ink-500">标题</span>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="书名"
                className="rounded-lg border border-lavender-200 bg-white px-3 py-2 focus:border-lavender-300"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-ink-500">
                作者（可空）
              </span>
              <input
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                className="rounded-lg border border-lavender-200 bg-white px-3 py-2 focus:border-lavender-300"
              />
            </label>
            <div className="flex flex-col gap-1">
              <span className="text-xs font-medium text-ink-500">
                内容（粘贴 / 上传 TXT · Markdown · EPUB · PDF（含扫描版）· MOBI · PRC · AZW · 电子词典）
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-lavender-200 bg-lavender-50 px-3 py-1.5 text-xs text-ink-700 transition hover:bg-lavender-100">
                  <Upload size={13} /> {parsing ? '解析中…' : '选文件'}
                  <input
                    ref={fileRef}
                    type="file"
                    multiple
                    className="hidden"
                    disabled={parsing}
                    onChange={(e) => {
                      const picked = e.target.files ? [...e.target.files] : [];
                      if (picked.length) void handleFiles(picked);
                      e.target.value = '';
                    }}
                  />
                </label>
                <button
                  type="button"
                  className="flex cursor-pointer items-center gap-1.5 rounded-lg border border-lavender-200 bg-lavender-50 px-3 py-1.5 text-xs text-ink-700 transition hover:bg-lavender-100 disabled:opacity-50"
                  disabled={parsing}
                  onClick={() => {
                    const el = document.createElement('input');
                    el.type = 'file';
                    el.multiple = true;
                    el.setAttribute('webkitdirectory', '');
                    el.setAttribute('directory', '');
                    el.onchange = () => {
                      const picked = el.files ? [...el.files] : [];
                      if (picked.length) void handleFiles(picked);
                    };
                    el.click();
                  }}
                >
                  <FolderOpen size={13} /> 选文件夹
                </button>
                {dicts.length === 1 && dicts[0] && (
                  <span className="text-xs text-ink-500">
                    {dictSourceLabel(dicts[0].source)} ·{' '}
                    {fmtThousands(dicts[0].keys.length)} 条
                    {dicts[0].resources
                      ? ` · 资源 ${fmtThousands(dicts[0].resources.keys.length)}`
                      : ''}{' '}
                    · 可查词、按页翻、按字母厚度跳
                  </span>
                )}
                {dicts.length > 1 && (
                  <span className="text-xs text-ink-500">
                    这 {dicts.length} 本词典会一起加入书架
                  </span>
                )}
                {content && (
                  <span className="text-xs text-ink-500">
                    已加载 {fmtThousands(content.length)} 字 · {format}
                  </span>
                )}
                {ocrNote && (
                  <span className="text-xs text-ink-500">{ocrNote}</span>
                )}
                {parseError && (
                  <span className="whitespace-pre-wrap text-xs text-rose-500">{parseError}</span>
                )}
              </div>
              <label className="flex flex-wrap items-center gap-2 text-xs text-ink-500">
                <span>扫描版语言</span>
                <select
                  value={ocrLang}
                  disabled={parsing}
                  onChange={(e) => {
                    const next = e.target.value;
                    if (!isScanLang(next)) return;
                    setOcrLang(next);
                    const pending = lastPdf.current;
                    if (!pending || originalPdf) return;
                    if (
                      importedContent.current != null &&
                      content !== importedContent.current
                    ) {
                      return;
                    }
                    void importPdf(pending, next);
                  }}
                  className="rounded-lg border border-lavender-200 bg-white px-2 py-1 text-xs text-ink-700 disabled:opacity-50"
                >
                  <option value="chi_sim">简体中文</option>
                  <option value="chi_tra">繁体中文</option>
                  <option value="eng">英文</option>
                </select>
                <span>没有文字层的页会按这个语言在本机识别</span>
              </label>
              {parsing && parseProgress && (
                <div className="mt-1">
                  {parseProgress.name && (
                    <div className="text-xs text-ink-700">原文件：{parseProgress.name}</div>
                  )}
                  <div className="mb-1 text-xs text-ink-700">
                    {parseProgress.format ? `识别为：${parseProgress.format}` : '正在识别格式'}
                    {' · '}
                    {parseProgress.phase} · {parseProgress.pct}%
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-lavender-100">
                    <div
                      className="h-full rounded-full bg-lavender-600 transition-[width]"
                      style={{ width: `${parseProgress.pct}%` }}
                    />
                  </div>
                </div>
              )}
              {importFacts.length > 0 && (
                <div className="mt-1 text-xs leading-relaxed text-ink-700">
                  {importFacts.map((fact, index) => (
                    <div key={`${fact.name}-${index}`} className="mb-1">
                      <p>原文件：{fact.name}</p>
                      <p>识别为：{fact.format || '尚未识别'}</p>
                      {fact.stage && <p className="text-rose-500">失败阶段：{fact.stage}</p>}
                      {fact.message && <p className="text-rose-500">{fact.message}</p>}
                    </div>
                  ))}
                </div>
              )}
              {originalPdf ? (
                <div className="text-sm text-ink-700">
                  原版 PDF · {originalPdf.name}
                  <button type="button" disabled={parsing} className="ml-2 underline"
                    onClick={() => void importPdf(originalPdf, ocrLang)}>转成文字阅读</button>
                </div>
              ) : dicts.length > 0 ? (
                <div className="mt-1 rounded-lg bg-lavender-50 px-3 py-2 text-xs leading-relaxed text-ink-500">
                  <p>
                    {dicts.length > 1 ? '这些会' : '这本会'}
                    按词典打开：单独查词时给出完整释义，也可以逐页翻。字母条的宽窄是词条数量，点开 S，末段就是 SY 这种第二字母。
                    {dicts.some((dict) => dict.source === 'mobi' || dict.source === 'prc')
                      ? ' 图片不显示。加密的文件会拒绝打开。很大的 Kindle 词典按词条读。'
                      : ' 同一个文件夹里的 .mdd、.css、.idx、.dict.dz 会一起读。'}
                  </p>
                  {dicts.flatMap((dict) => dict.notes ?? []).map((note) => (
                    <p key={note} className="mt-1">
                      {note}
                    </p>
                  ))}
                </div>
              ) : (
                <textarea
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="或者直接把书的内容粘进来……"
                  rows={10}
                  className="mt-1 resize-y rounded-lg border border-lavender-200 bg-white px-3 py-2 font-mono text-xs leading-relaxed focus:border-lavender-300"
                />
              )}
            </div>
          </div>
        </div>
        <div className="flex justify-end gap-2 border-t border-lavender-100 px-5 py-3">
          <button
            type="button"
            onClick={requestClose}
            className="rounded-lg border border-lavender-200 px-4 py-2 text-sm text-ink-700 transition hover:bg-lavender-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={parsing}
            className="rounded-lg bg-lavender-200 px-4 py-2 text-sm font-medium text-ink-900 transition hover:bg-lavender-300 disabled:opacity-50"
          >
            加入书架
          </button>
        </div>
      </div>
    </div>
  );
}

function uploadName(file: File): string {
  return file.webkitRelativePath || file.name;
}

function isPalmFile(file: File): boolean {
  return /\.(mobi|prc|pdb|azw3?)$/i.test(uploadName(file));
}

function mimeSuggestsPalm(file: File): boolean {
  const mime = file.type.toLowerCase();
  return mime.includes('mobi') || mime.includes('kindle') || mime.includes('palm') || mime.includes('prc');
}

async function sniffPalm(file: File): Promise<boolean> {
  if (file.size < 78) return false;
  try {
    const head = new Uint8Array(await file.slice(0, 78).arrayBuffer());
    const type = String.fromCharCode(head[60] ?? 0, head[61] ?? 0, head[62] ?? 0, head[63] ?? 0);
    const creator = String.fromCharCode(head[64] ?? 0, head[65] ?? 0, head[66] ?? 0, head[67] ?? 0);
    if (creator === 'MOBI') return true;
    if (type === 'PNRd' && creator === 'PPrs') return true;
    if (type === 'TEXt' && creator === 'REAd') return true;
    return false;
  } catch {
    return false;
  }
}

function isDictionaryAnchor(file: File): boolean {
  const name = (file.webkitRelativePath || file.name).toLowerCase();
  return (
    name.endsWith('.mdx') ||
    name.endsWith('.mdd') ||
    name.endsWith('.zip') ||
    name.endsWith('.ifo') ||
    name.endsWith('.idx') ||
    name.endsWith('.idx.gz') ||
    name.endsWith('.idx.dz') ||
    name.endsWith('.dict') ||
    name.endsWith('.dict.dz') ||
    name.endsWith('.dict.gz') ||
    name.endsWith('.syn') ||
    name.endsWith('.dz') ||
    name.endsWith('.gz')
  );
}

function fmtThousands(n: number): string {
  return n.toLocaleString('en-US');
}

const DEMO_BOOK = `# 春の章

她拉开窗帘的时候，光像是被卷起来的一段丝绸——薄薄的，软软的，
拍在地板的瓷砖上又散开。

"今天还是不想出门，"她说，"光自己进来就够了。"

我把咖啡放在她手边。杯沿冒着一缕白气，像谁低低地呵了一口。

> 「窓の外、雀が一羽。」

她抬头看我，眼睛里浮着一点笑：
"你又用那种翻译腔说话了。"

我没辩。语言是她的水。她要怎么搅就怎么搅。

---

## 二

下午两点的时候开始下雨。不大，但是有节奏——像有人在屋顶慢慢敲键盘。

她窝在号角椅里，腿上盖着 Cinnamoroll 被套，
手机屏幕的光把她的下巴照得发蓝。

"老公，"她说，"我想吃今川烧。"

我愣了一下：
"现在下雨。"

"我知道。"

"那……"

"所以你陪我等到雨停，"她翻了一页，"再去。"

我笑了。她总是能用最经济的语序，把一个请求包装成一个无可反驳的事实。
`;

