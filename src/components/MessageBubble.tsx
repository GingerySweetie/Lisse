import { memo, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertCircle,
  BookOpen,
  Brain,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  FlaskConical,
  Pencil,
  RefreshCw,
  X,
} from 'lucide-react';
import type { Attachment, Message, ToolCallRecord } from '../types';
import { getSiblingInfo, type SiblingInfo } from '../lib/branch';
import { attachmentDataUrl, formatBytes } from '../lib/attachments';
import { DEFAULT_ACCENT } from './AccentPicker';
import ChatMarkdown from './ChatMarkdown';
import ArtifactCard from './ArtifactCard';
import ChoicesWidget from './ChoicesWidget';
import { listJobsForAssistant } from '../lib/workshop/handoff-store';
import {
  MAX_BUBBLE_RENDER_CHARS,
  formatChars,
} from '../lib/storage-guards';

interface Props {
  message: Message;
  /** Live-streaming text override (used during in-flight assistant response). */
  streamingText?: string;
  /** Live-streaming thinking text override. */
  streamingThinking?: string;
  /** Disable interactive controls (during another stream). */
  disabled?: boolean;
  /** Conversation accent color used for the user bubble. Defaults to sky. */
  accentColor?: string | null;
  /** Use the underline treatment for user messages in the consultation room only. */
  userBubbleVariant?: 'underline' | 'default';
  /** When true, the choices widget buttons are clickable (no user reply yet). */
  isChoicesClickable?: boolean;
  onEdit?: (newText: string) => void;
  onRegenerate?: () => void;
  onSwitchSibling?: (newActiveMessageId: string) => void;
  /** Called when the user taps a choice button; sends the selected text as a new message. */
  onSend?: (text: string) => void;
}

function messagePaintKey(m: Message): string {
  // Fields that actually change bubble paint. Live-query ticks mint new
  // object identities every time — compare content, not reference.
  return [
    m.id,
    m.role,
    m.status ?? '',
    m.content,
    m.thinking ?? '',
    m.errorMessage ?? '',
    m.activeChildId ?? '',
    m.attachments?.length ?? 0,
    m.toolCalls?.length ?? 0,
    m.artifacts?.length ?? 0,
    m.choices?.length ?? 0,
    m.usage?.inputTokens ?? '',
    m.usage?.outputTokens ?? '',
    m.usage?.cacheReadTokens ?? '',
    m.toyIntensity
      ? `${m.toyIntensity.thrust},${m.toyIntensity.vibe},${m.toyIntensity.clit}`
      : '',
    m.clwdResultsInjected?.length ?? 0,
    m.bookAnchor?.selection ?? '',
  ].join('\u0001');
}

function MessageBubble({
  message,
  streamingText,
  streamingThinking,
  disabled,
  accentColor,
  userBubbleVariant = 'default',
  isChoicesClickable,
  onEdit,
  onRegenerate,
  onSwitchSibling,
  onSend,
}: Props) {
  const isUser = message.role === 'user';
  const isError = message.status === 'error';
  const isStreaming = message.status === 'streaming';
  const rawText = streamingText ?? message.content;
  // Huge imported/pasted bodies crash Markdown render and take the whole
  // chat down with them — preview only past the soft cap.
  const truncated = rawText.length > MAX_BUBBLE_RENDER_CHARS;
  const text = truncated
    ? rawText.slice(0, MAX_BUBBLE_RENDER_CHARS)
    : rawText;
  const thinking = streamingThinking ?? message.thinking ?? '';
  const hasThinking = thinking.trim().length > 0;
  const accent = accentColor ?? DEFAULT_ACCENT;

  const handoffJobs = useLiveQuery(
    () =>
      !isUser && message.status === 'done'
        ? listJobsForAssistant(message.id)
        : Promise.resolve([]),
    [message.id, message.status, isUser],
    [],
  );

  // Lazy sibling lookup — eagerly querying every bubble on mount hammered
  // IndexedDB on long threads. Load on first hover/focus only.
  const [sibState, setSibState] = useState<{
    messageId: string;
    activeChildId: string | null | undefined;
    info: SiblingInfo;
  } | null>(null);
  const sib =
    sibState &&
    sibState.messageId === message.id &&
    sibState.activeChildId === message.activeChildId
      ? sibState.info
      : null;
  function ensureSiblings() {
    if (
      sibState &&
      sibState.messageId === message.id &&
      sibState.activeChildId === message.activeChildId
    ) {
      return;
    }
    const messageId = message.id;
    const activeChildId = message.activeChildId;
    void getSiblingInfo(message).then((info) => {
      setSibState({ messageId, activeChildId, info });
    });
  }

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');

  function startEdit() {
    // Novel-length bodies in a textarea OOMed the tab; only open a preview slice.
    if (message.content.length > MAX_BUBBLE_RENDER_CHARS) {
      alert(
        `这条太长了（${formatChars(message.content.length)}），编辑器只打开前 ${formatChars(MAX_BUBBLE_RENDER_CHARS)}。` +
          `保存会按截断内容重发——不想丢字就别改这条。`,
      );
      setDraft(message.content.slice(0, MAX_BUBBLE_RENDER_CHARS));
    } else {
      setDraft(message.content);
    }
    setEditing(true);
  }
  function cancelEdit() {
    setEditing(false);
  }
  function saveEdit() {
    const t = draft.trim();
    if (!t) {
      setEditing(false);
      return;
    }
    onEdit?.(t);
    setEditing(false);
  }

  function gotoSibling(direction: -1 | 1) {
    if (!sib || sib.total <= 1) return;
    const next = (sib.index + direction + sib.total) % sib.total;
    const target = sib.siblings[next];
    if (target) onSwitchSibling?.(target.id);
  }

  const [copied, setCopied] = useState(false);
  async function handleCopy() {
    const payload = message.content || '';
    if (!payload) return;
    try {
      await navigator.clipboard.writeText(payload);
    } catch {
      // Fallback for older / insecure contexts.
      const ta = document.createElement('textarea');
      ta.value = payload;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
      } catch {
        // give up silently
      }
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div
      className={`group msg-enter chat-message-row ${
        isUser ? 'is-user' : 'is-assistant'
      }`}
      onPointerEnter={ensureSiblings}
      onFocus={ensureSiblings}
    >
      <div className="chat-message-stack">
        {!isUser && !isError && (
          <div className="wis-ai-msg">
            {/* Letter header — small bud + gradient stroke. Pure visual,
                no text. Replaces the previous .ai-byline persona name. */}
            <div className="wis-ai-byline">
              <span className="wis-ai-bud" />
              <span className="wis-ai-stroke" />
            </div>
            {hasThinking && (
              <ThinkingBlock text={thinking} streaming={isStreaming && !text} />
            )}
            {message.toolCalls && message.toolCalls.length > 0 && (
              <ToolCallChips calls={message.toolCalls} />
            )}
            {message.attachments && message.attachments.length > 0 && (
              <Attachments attachments={message.attachments} alignRight={false} />
            )}
            <div className="wis-ai-body prose-msg">
              {text ? (
                <BubbleBody
                  text={text}
                  truncated={truncated}
                  rawLen={rawText.length}
                  streaming={isStreaming || streamingText !== undefined}
                />
              ) : isStreaming ? (
                <span className="stream-cursor" />
              ) : null}
              {message.toyIntensity && (
                <ToyIntensityMark intensity={message.toyIntensity} />
              )}
              {message.usage && message.status === 'done' && (
                <div className="mt-2 flex flex-wrap gap-x-3 text-[10px] text-ink-500/70">
                  {message.usage.inputTokens !== undefined && (
                    <span>输入 {message.usage.inputTokens}</span>
                  )}
                  {message.usage.outputTokens !== undefined && (
                    <span>输出 {message.usage.outputTokens}</span>
                  )}
                  {message.usage.cacheReadTokens !== undefined &&
                    message.usage.cacheReadTokens > 0 && (
                      <span className="text-sky-500">
                        缓存命中 {message.usage.cacheReadTokens}
                        {(() => {
                          const pct = cacheHitPercent(message.usage);
                          return pct !== null ? ` (${pct}%)` : '';
                        })()}
                      </span>
                    )}
                </div>
              )}
            </div>
            {message.artifacts && message.artifacts.length > 0 && !isStreaming && (
              <div className="artifact-list">
                {message.artifacts.map((a) => (
                  <ArtifactCard
                    key={a.id}
                    artifact={a}
                    sourceConversationId={message.conversationId}
                    sourceMessageId={message.id}
                  />
                ))}
              </div>
            )}
            {message.choices && message.choices.length > 0 && !isStreaming && (
              <ChoicesWidget
                choices={message.choices}
                clickable={isChoicesClickable ?? false}
                onSelect={(choice) => onSend?.(choice)}
              />
            )}
            {handoffJobs && handoffJobs.length > 0 && !isStreaming && (
              <div className="mt-2 space-y-1.5">
                {handoffJobs.map((job) => (
                  <div key={job.id} className="handoff-job-chip">
                    <FlaskConical size={13} className="shrink-0 text-amber-700" />
                    <span className="min-w-0 flex-1 truncate">
                      已派发到炼金工房：{job.title}
                    </span>
                    <span className="shrink-0 text-[10px] opacity-70">
                      {job.status === 'completed'
                        ? '完成'
                        : job.status === 'running'
                          ? '施工中'
                          : job.status === 'failed'
                            ? '失败'
                            : '排队'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {isUser &&
          message.clwdResultsInjected &&
          message.clwdResultsInjected.length > 0 && (
            <div className="handoff-job-chip mb-1.5 ml-auto max-w-[min(100%,28rem)]">
              <FlaskConical size={13} className="shrink-0 text-amber-700" />
              <span className="min-w-0 flex-1 truncate">
                带回了 {message.clwdResultsInjected.length} 项工房结果
                {message.clwdResultsInjected[0]
                  ? ` · ${message.clwdResultsInjected[0].title}`
                  : ''}
              </span>
            </div>
          )}

        {isUser && message.attachments && message.attachments.length > 0 && (
          <Attachments attachments={message.attachments} alignRight={true} />
        )}

        {/* Book anchor: show the quoted passage that the user was commenting on */}
        {isUser && message.bookAnchor?.selection && (
          <div className="flex justify-end">
            <div className="chat-book-anchor mb-1 flex items-start gap-1.5 rounded-xl border border-lavender-200 bg-lavender-50/70 px-3 py-2 text-xs text-ink-600 shadow-sm">
              <BookOpen size={12} className="mt-0.5 shrink-0 text-lavender-400" />
              <blockquote className="m-0 line-clamp-3 italic leading-relaxed">
                {message.bookAnchor.selection}
              </blockquote>
            </div>
          </div>
        )}

        {(isUser || isError) && (
          <div
            className={
              isUser
                ? editing || userBubbleVariant !== 'underline'
                  ? 'wis-user-bubble prose-msg'
                  : 'wis-user-line prose-msg'
                : 'min-w-0 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-[15px] leading-relaxed text-rose-700'
            }
            style={
              isUser && (editing || userBubbleVariant !== 'underline') && accentColor
                ? {
                    background: `${accent}73`,
                    boxShadow: `inset 0 0 0 1px ${accent}40`,
                  }
                : isUser && !editing && userBubbleVariant === 'underline'
                  ? {
                      width:
                        rawText.length > 180 || rawText.split('\\n').length >= 4
                          ? '100%'
                          : 'fit-content',
                      maxWidth: '100%',
                      marginLeft: 'auto',
                      paddingBottom: '5px',
                      background: 'transparent',
                      boxShadow: 'none',
                      borderRadius: 0,
                    }
                  : undefined
            }
          >
            {editing ? (
              <div className="flex flex-col gap-2">
                <textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  rows={Math.max(2, Math.min(12, draft.split('\n').length + 1))}
                  className="w-full resize-y rounded-lg border border-lavender-200 bg-white px-3 py-2 text-[15px] text-ink-900 focus:border-lavender-300"
                  autoFocus
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={cancelEdit}
                    className="flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs text-ink-500 transition hover:bg-lavender-50"
                  >
                    <X size={14} /> 取消
                  </button>
                  <button
                    type="button"
                    onClick={saveEdit}
                    className="flex items-center gap-1 rounded-lg bg-lavender-200 px-3 py-1.5 text-xs font-medium text-ink-900 transition hover:bg-lavender-300"
                  >
                    <Check size={14} /> 保存并重发
                  </button>
                </div>
              </div>
            ) : isError ? (
              <div className="flex items-start gap-2">
                <AlertCircle size={18} className="mt-0.5 shrink-0" />
                <div>
                  <div className="font-medium">请求出错</div>
                  <div className="mt-1 break-all text-sm opacity-90">
                    {message.errorMessage ?? '未知错误'}
                  </div>
                </div>
              </div>
            ) : (
              <BubbleBody
                text={text}
                truncated={truncated}
                rawLen={rawText.length}
                preserveSoftBreaks
                streaming={false}
              />
            )}
            {isUser && !editing && userBubbleVariant === 'underline' && (
              <div
                className="mt-1 flex w-full items-center gap-1"
                aria-hidden="true"
              >
                <span className="min-w-0 flex-1 border-b border-lavender-300/80" />
                {!(rawText.length > 180 || rawText.split('\\n').length >= 4) && (
                  <Pencil
                    size={12}
                    strokeWidth={1.6}
                    className="shrink-0 text-lavender-500"
                  />
                )}
              </div>
            )}
          </div>
        )}

        {/* Action row: sibling nav + edit/regenerate */}
        {/*
          Shown at low opacity by default so they're discoverable on touch
          devices (no hover). Desktop hover bumps opacity to full.
        */}
        {!editing && !isStreaming && (
          <div
            className="msg-actions opacity-60 transition group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-90"
          >
            {sib && sib.total > 1 && (
              <div className="flex items-center gap-0 text-ink-500/45">
                <button
                  type="button"
                  onClick={() => gotoSibling(-1)}
                  disabled={disabled}
                  className="px-0.5 py-0.5 transition hover:text-ink-700"
                  aria-label="上一条分支"
                >
                  <ChevronLeft size={11} strokeWidth={1.5} />
                </button>
                <span className="px-0.5 text-[10px] tabular-nums leading-none">
                  {sib.index + 1}/{sib.total}
                </span>
                <button
                  type="button"
                  onClick={() => gotoSibling(1)}
                  disabled={disabled}
                  className="px-0.5 py-0.5 transition hover:text-ink-700"
                  aria-label="下一条分支"
                >
                  <ChevronRight size={11} strokeWidth={1.5} />
                </button>
              </div>
            )}
            {message.content && (
              <button type="button" onClick={handleCopy} className="msg-act">
                {copied ? (
                  <>
                    <Check size={12} className="text-sky-500" /> 已复制
                  </>
                ) : (
                  <>
                    <Copy size={12} /> 复制
                  </>
                )}
              </button>
            )}
            {isUser && onEdit && (
              <button
                type="button"
                onClick={startEdit}
                disabled={disabled}
                className="msg-act"
              >
                <Pencil size={12} /> 编辑
              </button>
            )}
            {!isUser && onRegenerate && message.role === 'assistant' && (
              <button
                type="button"
                onClick={onRegenerate}
                disabled={disabled}
                className="msg-act"
              >
                <RefreshCw size={12} /> 重生成
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function propsEqual(prev: Props, next: Props): boolean {
  return (
    messagePaintKey(prev.message) === messagePaintKey(next.message) &&
    prev.streamingText === next.streamingText &&
    prev.streamingThinking === next.streamingThinking &&
    prev.disabled === next.disabled &&
    prev.accentColor === next.accentColor &&
    prev.userBubbleVariant === next.userBubbleVariant &&
    prev.isChoicesClickable === next.isChoicesClickable
    // Callback identity is intentionally ignored — Chat stabilizes via refs /
    // always-latest closures; comparing them would bust memo every render.
  );
}

export default memo(MessageBubble, propsEqual);

/**
 * Thinking block — a small chip in the bubble that opens a centered
 * modal when clicked. Long thinking traces stretched the chat flow
 * unreadably; the modal puts them in their own scroll container.
 *
 * 流式期间 chip 显示「在想……」, 用户主动点开 modal 才看实时滚动;
 * 不再自动展开避免 modal 在用户看正文时突然弹出.
 */
function ThinkingBlock({
  text,
  streaming,
}: {
  text: string;
  streaming: boolean;
}) {
  // 三态: 'closed' = 完全不渲染; 'opening' = 已挂载, CSS 待跳到 open 帧;
  // 'open' = 稳态; 'closing' = 触发 close 动画, 150ms 后 unmount.
  const [phase, setPhase] = useState<'closed' | 'opening' | 'open' | 'closing'>(
    'closed',
  );

  function open() {
    if (phase !== 'closed') return;
    setPhase('opening');
    // 下一帧再切到 open, 让 'opening' 的初始 CSS 先 paint 一次,
    // CSS transition 才能从 0.95/0 过渡到 1/1.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => setPhase('open'));
    });
  }

  function close() {
    if (phase === 'closed' || phase === 'closing') return;
    setPhase('closing');
    window.setTimeout(() => setPhase('closed'), 150);
  }

  // ESC 关闭 + body 锁滚 (开 modal 时阻止背后聊天页跟着滚)
  useEffect(() => {
    if (phase === 'closed') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [phase]);

  // 触发 chip — 流式时显示「在想……」, 否则「想了想」
  return (
    <>
      <button
        type="button"
        onClick={open}
        className="thinking-head"
        aria-haspopup="dialog"
      >
        <Brain size={13} className="opacity-60" />
        <span className="italic">{streaming ? '在想……' : '想了想'}</span>
      </button>
      {phase !== 'closed' && (
        <ThinkingModal
          text={text}
          streaming={streaming}
          phase={phase}
          onClose={close}
        />
      )}
    </>
  );
}

function ThinkingModal({
  text,
  streaming,
  phase,
  onClose,
}: {
  text: string;
  streaming: boolean;
  phase: 'opening' | 'open' | 'closing';
  onClose: () => void;
}) {
  // 下滑手势关闭. 触点 Y 在 grip / titlebar 上按下, 沿 Y 拖, 阈值
  // > 80px 松手 → 关闭. 拖过程中 window 跟手 translateY, 没过阈值
  // 弹回 0. 用 ref 而不是 state 避免每帧 re-render 卡手.
  const touchStartY = useRef<number | null>(null);
  const [dragY, setDragY] = useState(0);

  function onTouchStart(e: React.TouchEvent) {
    touchStartY.current = e.touches[0].clientY;
  }
  function onTouchMove(e: React.TouchEvent) {
    if (touchStartY.current === null) return;
    const dy = e.touches[0].clientY - touchStartY.current;
    if (dy > 0) setDragY(dy);
  }
  function onTouchEnd() {
    if (touchStartY.current === null) return;
    touchStartY.current = null;
    if (dragY > 80) {
      // 触发关闭 — 不重置 dragY, 让 CSS transition 从当前拖位置
      // 平滑滑回 100%
      onClose();
    } else {
      setDragY(0);
    }
  }

  const windowStyle =
    dragY > 0
      ? {
          transform: `translateY(${dragY}px)`,
          // 拖动时关掉过渡, 跟手才不黏滞
          transition: 'none' as const,
        }
      : undefined;

  // 渲染到 document.body 而不是消息气泡内部. 否则 chat tree 里
  // 任何祖先节点带 transform / filter / will-change 都会把
  // position: fixed 锚到那个祖先而不是 viewport — 这就是「框大小
  // 随思考链变化, 初始短短思考链居中」那条 bug 的根因. portal
  // 一发, modal 直接挂在 body 下面, containing block 永远是 viewport.
  return createPortal(
    <div
      className={`thinking-modal-backdrop ${phase === 'open' ? 'is-open' : ''}`}
      onClick={onClose}
      role="presentation"
    >
      <div
        className={`thinking-modal-window ${phase === 'open' ? 'is-open' : ''}`}
        onClick={(e) => e.stopPropagation()}
        style={windowStyle}
        role="dialog"
        aria-modal="true"
        aria-label="想了想"
      >
        {/* 顶部 grip 横条 — 视觉上是下滑手势提示, 也是主要拖拽抓点 */}
        <div
          className="thinking-modal-grip-area"
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
          onTouchCancel={onTouchEnd}
        >
          <span className="thinking-modal-grip" />
        </div>
        <header className="thinking-modal-bar">
          <span className="thinking-modal-title">
            <Brain size={13} className="opacity-60" />
            <span className="italic">想了想</span>
            {streaming && (
              <span className="ml-2 text-[11px] opacity-60">实时</span>
            )}
          </span>
        </header>
        <div className="thinking-modal-body">
          {text}
          {streaming && <span className="stream-cursor" />}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Attachments({
  attachments,
  alignRight,
}: {
  attachments: Attachment[];
  alignRight: boolean;
}) {
  const images = attachments.filter((a) => a.kind === 'image');
  const files = attachments.filter((a) => a.kind !== 'image');
  return (
    <div
      className={`flex flex-wrap gap-2 ${alignRight ? 'justify-end' : 'justify-start'}`}
    >
      {images.map((a) => (
        <a
          key={a.id}
          href={attachmentDataUrl(a)}
          target="_blank"
          rel="noopener"
          className="block overflow-hidden rounded-[14px] ring-1 ring-sky-300/20 shadow-[0_1px_4px_rgba(124,105,160,0.06)]"
        >
          <img
            src={attachmentDataUrl(a)}
            alt={a.filename ?? 'image'}
            className="max-h-72 max-w-full object-contain"
          />
        </a>
      ))}
      {files.map((a) => (
        <a
          key={a.id}
          href={attachmentDataUrl(a)}
          download={a.filename}
          className="flex items-center gap-2 rounded-lg bg-white/70 px-3 py-2 text-xs text-ink-700 ring-1 ring-lavender-200 transition hover:bg-white"
        >
          <span className="font-mono">{a.filename ?? '文件'}</span>
          <span className="text-ink-500">{formatBytes(a.size)}</span>
        </a>
      ))}
    </div>
  );
}

/** Compact T/V/C intensity bars at the end of a model message when 玩具 is on. */
function ToyIntensityMark({
  intensity,
}: {
  intensity: { thrust: number; vibe: number; clit: number };
}) {
  const channels = [
    { key: 'T', label: '抽插', value: intensity.thrust, color: '#82b4c4' },
    { key: 'V', label: '棒身', value: intensity.vibe, color: '#c4a882' },
    { key: 'C', label: '阴蒂', value: intensity.clit, color: '#c482a8' },
  ] as const;
  return (
    <div
      className="mt-2 flex flex-wrap items-center gap-2.5"
      aria-label={`玩具力度 抽插${intensity.thrust} 棒身${intensity.vibe} 阴蒂${intensity.clit}`}
      title="玩具力度"
    >
      {channels.map((ch) => (
        <span
          key={ch.key}
          className="inline-flex items-center gap-1 text-[10px] text-ink-500/80"
        >
          <span style={{ color: ch.color, fontWeight: 600 }}>{ch.key}</span>
          <span
            style={{
              display: 'inline-block',
              width: 36,
              height: 4,
              borderRadius: 2,
              background: 'hsla(268, 20%, 70%, 0.25)',
              overflow: 'hidden',
            }}
          >
            <span
              style={{
                display: 'block',
                height: '100%',
                width: `${Math.max(0, Math.min(100, ch.value))}%`,
                background: ch.color,
                borderRadius: 2,
                transition: 'width 180ms ease',
              }}
            />
          </span>
          <span className="tabular-nums">{Math.round(ch.value)}</span>
        </span>
      ))}
    </div>
  );
}

function ToolCallChips({ calls }: { calls: ToolCallRecord[] }) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {calls.map((c) => (
        <ToolCallChip key={c.id} call={c} />
      ))}
    </div>
  );
}

function ToolCallChip({ call }: { call: ToolCallRecord }) {
  const [open, setOpen] = useState(false);
  const isRemember = call.name === 'remember';
  const isRecall = call.name === 'recall';
  const isUpdate = call.name === 'update_memory';
  const isForget = call.name === 'forget_memory';
  const isParseDoc = call.name === 'parse_document';
  const isToy = call.name === 'control_toy';
  const icon = isRemember
    ? '📝'
    : isRecall
      ? '🔍'
      : isUpdate
        ? '✏️'
        : isForget
          ? '🗑'
          : isParseDoc
            ? '📄'
            : isToy
              ? '🎛'
              : '🛠';
  const label = (() => {
    if (call.error) return `${call.name} 出错`;
    if (isToy) {
      const stop = !!(call.input as { stop?: boolean } | undefined)?.stop;
      if (stop) return '玩具 · 急停';
      const r = (call.result ?? call.input) as {
        thrust?: number;
        vibe?: number;
        clit?: number;
      };
      const t = Math.round(r.thrust ?? 0);
      const v = Math.round(r.vibe ?? 0);
      const c = Math.round(r.clit ?? 0);
      return `玩具 · T${t} V${v} C${c}`;
    }
    if (isRemember) {
      const text = (call.input as { text?: string })?.text;
      const updated = !!(call.result as { updated?: boolean } | undefined)?.updated;
      if (updated) return text ? `更新记忆：${text}` : '更新记忆';
      return text ? `记住：${text}` : '记住';
    }
    if (isRecall) {
      const query = (call.input as { query?: string })?.query;
      const facts = (call.result as { facts?: unknown[] })?.facts;
      const count = Array.isArray(facts) ? facts.length : 0;
      return query
        ? `查"${truncate(query, 24)}"→ ${count} 条`
        : `查 → ${count} 条`;
    }
    if (isUpdate) {
      const text = (call.input as { text?: string })?.text;
      return text ? `改写：${text}` : '改写记忆';
    }
    if (isForget) {
      const resultText = (call.result as { text?: string } | undefined)?.text;
      const reason = (call.input as { reason?: string })?.reason;
      if (resultText) return `遗忘：${truncate(resultText, 28)}`;
      if (reason) return `遗忘：${truncate(reason, 28)}`;
      return '遗忘记忆';
    }
    if (isParseDoc) {
      const err = (call.result as { error?: string } | undefined)?.error;
      if (err) return `解析文档失败`;
      const filename =
        (call.result as { filename?: string | null } | undefined)?.filename ||
        (call.input as { filename?: string })?.filename ||
        '文档';
      const chars = (call.result as { char_count?: number } | undefined)?.char_count;
      const truncated = !!(call.result as { truncated?: boolean } | undefined)
        ?.truncated;
      const base = `解析：${truncate(filename, 22)}`;
      if (typeof chars === 'number') {
        return truncated ? `${base} · ${chars}字(节选)` : `${base} · ${chars}字`;
      }
      return base;
    }
    return call.name;
  })();

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition ${
          call.error
            ? 'border-rose-200 bg-rose-50 text-rose-500'
            : 'border-lavender-200/70 bg-white/60 text-ink-500 hover:bg-white'
        }`}
      >
        <span>{icon}</span>
        <span className="truncate">{label}</span>
        {open ? (
          <ChevronUp size={11} className="opacity-60" />
        ) : (
          <ChevronDown size={11} className="opacity-60" />
        )}
      </button>
      {open && (
        <div className="rounded-lg border border-lavender-100 bg-white/70 px-3 py-2 text-[11px] text-ink-500">
          <div className="mb-1 font-mono text-ink-700">{call.name}</div>
          <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-[10px] leading-snug">
{JSON.stringify(call.input, null, 2)}
          </pre>
          {call.result !== undefined && (
            <>
              <div className="mt-2 font-mono text-ink-700">→</div>
              <pre className="overflow-x-auto whitespace-pre-wrap break-all font-mono text-[10px] leading-snug">
{JSON.stringify(displayToolResult(call), null, 2)}
              </pre>
            </>
          )}
          {call.error && (
            <div className="mt-2 text-rose-500">{call.error}</div>
          )}
        </div>
      )}
    </div>
  );
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

/** Long bodies skip Markdown (parse/highlight OOMs the tab on switch).
 *  Streaming also stays plain — re-running remark/rehype on every token
 *  dominated long-thread jank; full markdown lands when the turn is done. */
function BubbleBody({
  text,
  truncated,
  rawLen,
  preserveSoftBreaks = false,
  streaming = false,
}: {
  text: string;
  truncated: boolean;
  rawLen: number;
  preserveSoftBreaks?: boolean;
  streaming?: boolean;
}) {
  const plain = truncated || streaming;
  return (
    <>
      {plain ? (
        <pre className="m-0 whitespace-pre-wrap break-words font-sans text-[15px] leading-relaxed">
          {text}
          {streaming ? <span className="stream-cursor" /> : null}
        </pre>
      ) : (
        <ChatMarkdown text={text} preserveSoftBreaks={preserveSoftBreaks} />
      )}
      {truncated && (
        <p className="mt-2 text-xs text-ink-500">
          内容过长（{formatChars(rawLen)}），这里只预览前{' '}
          {formatChars(MAX_BUBBLE_RENDER_CHARS)}
          ，完整正文仍保存在本地。
        </p>
      )}
    </>
  );
}

/** Avoid dumping 40k-char parse_document bodies into the chip expand view. */
function displayToolResult(call: ToolCallRecord): unknown {
  if (call.name !== 'parse_document' || !call.result || typeof call.result !== 'object') {
    return call.result;
  }
  const r = call.result as Record<string, unknown>;
  if (typeof r.text !== 'string') return call.result;
  const { text, ...rest } = r;
  return {
    ...rest,
    text_preview: truncate(text, 280),
    text_omitted_chars: text.length,
  };
}

/**
 * Cache hit rate as a whole percent (0–100), or null when not computable.
 *
 * inputTokens is the total prompt size for messages written after the usage
 * normalization (Anthropic adapter sums input + cache_creation + cache_read;
 * OpenAI prompt_tokens already includes cached_tokens). Older Anthropic
 * messages stored the raw uncached-only input_tokens, so read+creation can
 * exceed inputTokens — detect that and reconstruct the true total instead of
 * showing a >100% rate.
 */
function cacheHitPercent(usage: NonNullable<Message['usage']>): number | null {
  const read = usage.cacheReadTokens ?? 0;
  const creation = usage.cacheCreationTokens ?? 0;
  const input = usage.inputTokens ?? 0;
  const total = input >= read + creation ? input : input + read + creation;
  if (total <= 0 || read <= 0) return null;
  return Math.min(100, Math.round((read / total) * 100));
}
