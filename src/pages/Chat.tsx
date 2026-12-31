import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link } from 'react-router-dom';
import { db, getSettings, saveSettings } from '../db';
import {
  sendMessage,
  createConversation,
  editUserMessage,
  regenerateAssistant,
  switchSibling,
} from '../lib/chat';
import { isGroup } from '../lib/group';
import {
  otherGroupSpeakers,
  resolveGroupSpeakerRoute,
  runGroupRelay,
} from '../lib/group-relay';
import { getActiveBranchFromMessages } from '../lib/branch';
import MessageBubble from '../components/MessageBubble';
import HandoffReturnShelf from '../components/HandoffReturnShelf';
import ChatInput from '../components/ChatInput';
import { getSelectedJobIds } from '../lib/workshop/handoff-store';
import { stripClwdTaskTags } from '../lib/workshop/handoff-protocol';
import EndpointPicker from '../components/EndpointPicker';
import ModelSwitcher from '../components/ModelSwitcher';
import ChatSourcePicker from '../components/ChatSourcePicker';
import ChatGptAuth, { isChatGptAuthAvailable } from '../lib/native/chatgpt-auth';
import {
  API_CHAT_SOURCE,
  CHATGPT_SUBSCRIPTION_SOURCE,
  conversationUsesSubscription,
  snapshotConversationRoute,
  type ConversationChatSource,
} from '../lib/chatgpt-subscription/source';
import PersonaPicker from '../components/PersonaPicker';
import PersonaSecret from '../components/PersonaSecret';
import StylePicker from '../components/StylePicker';
import StyleInjectPicker from '../components/StyleInjectPicker';
import ExportMenu from '../components/ExportMenu';
import AccentPicker from '../components/AccentPicker';
import WallpaperPicker from '../components/WallpaperPicker';
import SkinPicker from '../components/SkinPicker';
import TentaclePanel from '../components/TentaclePanel';
import BedroomDecor, { decorVariantForTheme } from '../components/BedroomDecor';
import { WisteriaDecor, LeafButton } from '../components/WisteriaDecor';
import { RippleChatDecor } from '../components/ripple/RippleDecor';
import LeafMenu from '../components/LeafMenu';
import WisteriaMark from '../components/WisteriaMark';
import { emitClawd } from '../lib/clawd/bus';
import { beginChatStream, endChatStream } from '../lib/stream-activity';
import { createStreamUiBatcher } from '../lib/stream-ui';
import { getBedroomTheme } from '../lib/bedroom-themes';
import { styleIdForPersona } from '../lib/persona-style';
import { afterkiss, useAfterKiss } from '../lib/afterkiss';
import type { Attachment, Conversation, Endpoint, Message } from '../types';
import { subscriptionAttachmentError } from '../lib/chatgpt-subscription/attachments';

const SUBSCRIPTION_PLACEHOLDER_ENDPOINT: Endpoint = {
  id: 'chatgpt-subscription',
  name: 'ChatGPT 订阅',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: '',
  format: 'openai',
  chatModels: [],
  embeddingModels: [],
  authStyle: 'bearer',
  createdAt: 0,
  updatedAt: 0,
};

/** One reply's worth of desk-pet cues. Emitted at most once per phase. */
function trackClawd(personaId?: string | null) {
  let started = false;
  let thought = false;
  let acc = '';
  return {
    delta(chunk: string) {
      if (!started) {
        started = true;
        emitClawd({ type: 'stream-start', personaId });
      }
      acc += chunk;
    },
    thinking() {
      if (!thought) {
        thought = true;
        emitClawd({ type: 'stream-thinking', personaId });
      }
    },
    end(transform?: (text: string) => string) {
      const body = transform ? transform(acc) : acc;
      if (started || thought || body) {
        emitClawd({ type: 'stream-end', personaId, text: body });
      }
    },
  };
}

/** How many branch messages to mount initially / per "load older". */
const CHAT_RENDER_CHUNK = 40;

export default function ChatPage() {
  const { conversationId } = useParams();
  const globalRipple = useOutletContext<boolean | null>();
  // undefined means the per-conversation override is still loading.
  // null is a resolved missing conversation (or a new chat).
  const conversation = useLiveQuery(async () => (
    conversationId ? (await db.conversations.get(conversationId)) ?? null : null
  ), [conversationId]);

  if (globalRipple === null || (conversationId && conversation === undefined)) return null;
  return <ChatContent conversation={conversation ?? undefined} globalRipple={globalRipple} />;
}

function ChatContent({ conversation, globalRipple }: {
  conversation: Conversation | undefined;
  globalRipple: boolean;
}) {
  const { conversationId } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const jumpId = searchParams.get('at');

  // No default `[]` — that made "still loading" look identical to "empty DB"
  // and briefly painted a blank chat (panic → destructive recover/replace).
  const allMessages = useLiveQuery(
    () =>
      conversationId
        ? db.messages.where({ conversationId }).sortBy('createdAt')
        : Promise.resolve([] as Message[]),
    [conversationId],
  );

  const settings = useLiveQuery(() => getSettings(), [], null);
  const endpoints = useLiveQuery(() => db.endpoints.toArray(), [], []);
  const personas = useLiveQuery(() => db.personas.toArray(), []);
  const styles = useLiveQuery(() => db.writingStyles.toArray(), [], []);

  const [endpointId, setEndpointId] = useState<string | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [personaId, setPersonaId] = useState<string | null>(null);
  const [styleId, setStyleId] = useState<string | null>(null);
  const [chatgptModel, setChatgptModel] = useState<string | null>(null);
  const usingSubscription = conversationUsesSubscription(conversation);

  useEffect(() => {
    if (!endpoints || !settings) return;
    // Per-persona override (group chats): if the current persona has its
    // own endpoint+model in conversation.personaModels, use that.
    const override =
      personaId && conversation?.personaModels?.[personaId]
        ? conversation.personaModels[personaId]
        : null;
    if (override) {
      const ep = endpoints.find((e) => e.id === override.endpointId);
      if (ep) {
        setEndpointId(ep.id);
        setModel(
          ep.chatModels.includes(override.model)
            ? override.model
            : ep.chatModels[0] ?? null,
        );
        return;
      }
    }
    const fromConv = conversation?.defaultEndpointId
      ? endpoints.find((e) => e.id === conversation.defaultEndpointId)
      : undefined;
    const fromSettings = settings.defaultEndpointId
      ? endpoints.find((e) => e.id === settings.defaultEndpointId)
      : undefined;
    const ep = fromConv ?? fromSettings ?? endpoints[0];
    if (!ep) {
      setEndpointId(null);
      setModel(null);
      return;
    }
    const m =
      conversation?.defaultModel && ep.chatModels.includes(conversation.defaultModel)
        ? conversation.defaultModel
        : settings.defaultModel && ep.chatModels.includes(settings.defaultModel)
          ? settings.defaultModel
          : ep.chatModels[0] ?? null;
    setEndpointId(ep.id);
    setModel(m);
  }, [endpoints, settings, conversation, personaId]);

  useEffect(() => {
    if (!settings) return;
    const fromConv = conversation?.personaId ?? null;
    setPersonaId(fromConv ?? settings.defaultPersonaId);
  }, [settings, conversation]);

  useEffect(() => {
    setChatgptModel(conversation?.chatgptModel ?? null);
  }, [conversation?.id, conversation?.chatgptModel]);

  useEffect(() => {
    if (!settings) return;
    // A persona's own style wins. Personas that never picked one still
    // follow the global default, so switching her actually changes the voice.
    if (personaId && !personas) return;
    const persona = personaId
      ? personas?.find((p) => p.id === personaId)
      : undefined;
    setStyleId(styleIdForPersona(persona, settings.defaultStyleId));
  }, [settings, personaId, personas]);

  const [streamingId, setStreamingId] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [streamingThinking, setStreamingThinking] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  // Per-conversation render window — auto-resets when conversationId changes
  // without an effect setState (avoids cascading-render lint).
  const [visibleWindow, setVisibleWindow] = useState({
    conversationId: conversationId ?? null,
    count: CHAT_RENDER_CHUNK,
  });
  const visibleCount =
    visibleWindow.conversationId === (conversationId ?? null)
      ? visibleWindow.count
      : CHAT_RENDER_CHUNK;
  const abortRef = useRef<AbortController | null>(null);
  // Last streamed body per assistant id, kept until Dexie paints `content`.
  // Clearing streamingText at speaker handoff otherwise collapses the bubble
  // for a frame → scrollTop clamps → overflow-anchoring yanks the prior turn
  // (user msg + first model) above the viewport, unreachable by scroll.
  const [streamBodyById, setStreamBodyById] = useState<Record<string, string>>(
    {},
  );

  // Stable batcher — setState identities from useState are stable, so a
  // once-created batcher can close over them safely. Also mirrors flushed
  // text into streamBodyById so speaker handoff doesn't collapse the bubble.
  const [streamUi] = useState(() => {
    let currentId: string | null = null;
    return createStreamUiBatcher({
      setStreamingId: (id) => {
        currentId = id;
        setStreamingId(id);
      },
      setStreamingText: (text) => {
        setStreamingText(text);
        if (currentId) {
          const id = currentId;
          setStreamBodyById((prev) =>
            prev[id] === text ? prev : { ...prev, [id]: text },
          );
        }
      },
      setStreamingThinking,
    });
  });

  function streamingOverride(m: Message): string | undefined {
    if (m.id === streamingId) return streamingText;
    if (!m.content) return streamBodyById[m.id];
    return undefined;
  }

  const [branch, setBranch] = useState<Message[]>([]);
  useEffect(() => {
    // Drop another conversation's paint immediately on switch (avoid showing
    // A while B is loading). Same-conversation loading keeps the prior branch
    // so a slow messages query never flashes "empty / data wiped".
    if (!conversationId) {
      setBranch([]);
      return;
    }
    setBranch((prev) =>
      prev.length > 0 && prev[0]?.conversationId === conversationId
        ? prev
        : [],
    );
  }, [conversationId]);
  useEffect(() => {
    if (!conversationId) return;
    if (!conversation || conversation.id !== conversationId) return;
    if (!conversation.currentLeafId) {
      setBranch([]);
      return;
    }
    // Messages live-query still resolving: keep same-conversation paint.
    if (allMessages === undefined) return;
    // Leaf not in this array yet (or orphan) — wait for a tick that has it.
    // Brand-new chats use null currentLeafId, so an empty [] here is rare;
    // only clear when the leaf is confirmed missing after a non-empty load.
    if (!allMessages.some((m) => m.id === conversation.currentLeafId)) {
      if (allMessages.length > 0) setBranch([]);
      return;
    }
    setBranch(getActiveBranchFromMessages(conversation, allMessages));
  }, [conversationId, conversation, allMessages]);

  // Search result ?at= may point at a message on another branch. Switch
  // the leaf once so that row is actually in the painted path.
  const jumpSwitchRef = useRef<string | null>(null);
  useEffect(() => {
    if (!jumpId || !conversationId || allMessages === undefined) return;
    if (branch.some((m) => m.id === jumpId)) return;
    if (!allMessages.some((m) => m.id === jumpId)) return;
    if (jumpSwitchRef.current === jumpId) return;
    jumpSwitchRef.current = jumpId;
    void switchSibling({
      conversationId,
      newActiveMessageId: jumpId,
    });
  }, [jumpId, conversationId, allMessages, branch]);

  // Drop stream fallbacks once Dexie painted content (adjust-during-render).
  const streamBodyNeedsClean = Object.keys(streamBodyById).some((id) => {
    const m = branch.find((x) => x.id === id);
    return (
      !!m?.content || (!m && id !== streamingId)
    );
  });
  if (streamBodyNeedsClean) {
    const next = { ...streamBodyById };
    let changed = false;
    for (const m of branch) {
      if (m.content && next[m.id] !== undefined) {
        delete next[m.id];
        changed = true;
      }
    }
    const branchIds = new Set(branch.map((m) => m.id));
    for (const id of Object.keys(next)) {
      if (!branchIds.has(id) && id !== streamingId) {
        delete next[id];
        changed = true;
      }
    }
    if (changed) setStreamBodyById(next);
  }

  const scrollRef = useRef<HTMLDivElement>(null);

  // ── Claude-app-style message anchoring ──────────────────────────────
  // When a new user message is sent, pin it to the TOP of the stream area
  // (right under the date separator) and let the reply grow below it.
  // The view is never yanked around during streaming. A dynamic tail
  // spacer guarantees the anchor position is always scroll-reachable even
  // while the reply is still short.
  const [tailPad, setTailPad] = useState(0);
  const tailPadRef = useRef(0);
  const lastUserIdRef = useRef<string | null>(null);
  const anchoredIdRef = useRef<string | null>(null);
  const pendingAnchorRef = useRef<string | null>(null);
  const freshLoadRef = useRef(true);

  // Reset anchoring when switching conversations. Must be a layout effect
  // declared BEFORE the anchor effect so it runs first on conv change.
  useLayoutEffect(() => {
    lastUserIdRef.current = null;
    anchoredIdRef.current = null;
    pendingAnchorRef.current = null;
    freshLoadRef.current = true;
    streamUi.reset();
    if (tailPadRef.current !== 0) {
      tailPadRef.current = 0;
      setTailPad(0);
    }
  }, [conversationId, streamUi]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || branch.length === 0) return;

    // After the user turn is pinned, streaming tokens must not re-measure
    // layout every frame — that was a major long-thread jank source.
    // Branch changes (new user/assistant rows) still re-run this effect.
    if (
      streamingId &&
      !pendingAnchorRef.current &&
      anchoredIdRef.current
    ) {
      return;
    }

    const lastUser = [...branch].reverse().find((m) => m.role === 'user');
    const lastUserId = lastUser?.id ?? null;
    const isNewUserMsg =
      lastUserId !== null && lastUserId !== lastUserIdRef.current;
    lastUserIdRef.current = lastUserId;

    if (freshLoadRef.current) {
      // First paint of an opened conversation: land at the bottom, like a
      // normal chat app. Anchoring only kicks in for messages sent live.
      freshLoadRef.current = false;
      el.scrollTop = el.scrollHeight;
      return;
    }

    if (isNewUserMsg) {
      anchoredIdRef.current = lastUserId;
      pendingAnchorRef.current = lastUserId;
    }
    const anchorId = anchoredIdRef.current;
    if (!anchorId) return;

    const anchorEl = el.querySelector<HTMLElement>(
      `[data-mid="${CSS.escape(anchorId)}"]`,
    );
    if (!anchorEl) {
      // Anchored message left the active branch (sibling switch etc.) —
      // drop the spacer and stop anchoring.
      anchoredIdRef.current = null;
      pendingAnchorRef.current = null;
      if (tailPadRef.current !== 0) {
        tailPadRef.current = 0;
        setTailPad(0);
      }
      return;
    }

    // Anchor offset within the scroll content.
    const anchorTop =
      anchorEl.getBoundingClientRect().top -
      el.getBoundingClientRect().top +
      el.scrollTop;

    // Tail spacer so that scrollTop = anchorTop is reachable:
    // needs scrollHeight - clientHeight >= anchorTop.
    const contentH = el.scrollHeight - tailPadRef.current;
    const pad = Math.max(0, Math.round(anchorTop + el.clientHeight - contentH));
    if (Math.abs(pad - tailPadRef.current) > 1) {
      tailPadRef.current = pad;
      setTailPad(pad);
      // Wait for the spacer to render before jumping (effect re-runs via
      // the tailPad dep) so the target position actually exists.
      return;
    }

    if (pendingAnchorRef.current === anchorId) {
      pendingAnchorRef.current = null;
      el.scrollTop = Math.max(0, anchorTop - 4);
    }
    // While streaming we deliberately do NOT touch scrollTop — the pinned
    // bubble stays put and the reply fills in below it.
  }, [branch, streamingId, tailPad]);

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

  /** Other personas in the group (excluding the current responder). */
  function groupOthers() {
    const ids = conversation?.personaIds ?? [];
    if (ids.length < 2 || !personas) return undefined;
    return personas.filter((p) => ids.includes(p.id) && p.id !== personaId);
  }

  async function handleChangeGroup(nextIds: string[]) {
    if (!conversation) return;
    // Less than 2 personas: drop group mode entirely.
    const personaIds = nextIds.length >= 2 ? nextIds : undefined;
    // If the current responder is no longer in the group, switch to the
    // first member.
    let nextPersonaId = personaId;
    if (personaIds && (!nextPersonaId || !personaIds.includes(nextPersonaId))) {
      nextPersonaId = personaIds[0];
      setPersonaId(nextPersonaId);
    } else if (!personaIds && nextIds.length === 1) {
      // Single-persona convo from a previous group.
      nextPersonaId = nextIds[0];
      setPersonaId(nextPersonaId);
    }
    await db.conversations.update(conversation.id, {
      personaIds,
      personaId: nextPersonaId ?? undefined,
      updatedAt: Date.now(),
    });
  }

  async function handleSend(
    text: string,
    attachments: Attachment[],
    opts?: { deepThink?: boolean },
  ) {
    const clickConversation = snapshotConversationRoute(conversation);
    const clickUsingSubscription = conversationUsesSubscription(clickConversation);
    const sendModel = clickUsingSubscription ? chatgptModel : model;
    if (clickUsingSubscription) {
      if (!clickConversation) return;
      if (!sendModel) {
        alert('请先选择 ChatGPT 订阅模型');
        return;
      }
      if (!isChatGptAuthAvailable()) {
        alert('ChatGPT 订阅仅能在紫藤 Android APK 中使用');
        return;
      }
      const status = await ChatGptAuth.getStatus();
      if (!status.signedIn || !status.planUsageEnabled) {
        alert('请先在设置里登录 ChatGPT 订阅，并授予订阅用量权限');
        return;
      }
      const blocked = subscriptionAttachmentError(attachments);
      if (blocked) {
        alert(blocked);
        return;
      }
    } else if (!endpointId || !model) {
      return;
    }
    let ep = clickUsingSubscription
      ? (endpoints?.find((e) => e.id === endpointId) ??
        SUBSCRIPTION_PLACEHOLDER_ENDPOINT)
      : endpoints?.find((e) => e.id === endpointId);
    if (!ep) return;
    let firstModel = sendModel ?? model ?? '';
    if (
      !clickUsingSubscription &&
      personaId &&
      conversation?.personaModels?.[personaId]
    ) {
      try {
        const route = resolveGroupSpeakerRoute({
          conversation,
          speakerId: personaId,
          speakerName: selectedPersona()?.name,
          endpoints: endpoints ?? [],
          fallbackEndpoint: ep,
          fallbackModel: firstModel,
        });
        ep = route.endpoint;
        firstModel = route.model;
      } catch (err) {
        alert(err instanceof Error ? err.message : String(err));
        return;
      }
    }

    let conv: Conversation | undefined = clickConversation;
    if (!conv) {
      conv = await createConversation({
        endpointId: ep.id,
        model: firstModel,
        personaId: personaId ?? undefined,
        styleId: styleId ?? undefined,
      });
      navigate(`/chat/${conv.id}`, { replace: true });
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    beginChatStream();
    streamUi.beginTurn();
    emitClawd({
      type: 'user-send',
      personaId,
      deepThink: !!opts?.deepThink,
    });
    const clawd = trackClawd(personaId);

    const handoffIds = settings?.workshopHandoffEnabled
      ? await getSelectedJobIds(conv.id)
      : undefined;

    try {
      const firstTurn = await sendMessage({
        conversation: conv,
        endpoint: ep,
        model: firstModel,
        userText: text,
        attachments,
        persona: selectedPersona(),
        style: selectedStyle(),
        groupOthers: groupOthers(),
        handoffIds,
        deepThink: opts?.deepThink,
        // Skip N sequential IDB hops — UI already holds the active branch.
        knownBranch:
          conversation?.id === conv.id && branch.length > 0 ? branch : undefined,
        signal: controller.signal,
        onDelta: (delta, assistantId) => {
          if (controller.signal.aborted) return;
          clawd.delta(delta);
          streamUi.appendText(assistantId, delta, stripClwdTaskTags);
        },
        onThinking: (delta, assistantId) => {
          if (controller.signal.aborted) return;
          clawd.thinking();
          streamUi.appendThinking(assistantId, delta);
        },
      });

      streamUi.flushNow();
      clawd.end(stripClwdTaskTags);
      streamUi.reset();

      // In group mode, automatically trigger every other persona to respond in turn.
      // `conv` is the pre-send snapshot; runGroupRelay chains the actual
      // assistant ids and refuses to write if the live leaf moved.
      if (
        !controller.signal.aborted &&
        isGroup(conv.personaIds) &&
        personas
      ) {
        let speakerClawd = trackClawd(personaId);
        await runGroupRelay({
          conversation: conv,
          firstAssistant: firstTurn.assistantMessage,
          speakers: otherGroupSpeakers(personas, conv.personaIds, personaId),
          personas,
          endpoints: endpoints ?? [],
          fallbackEndpoint: ep,
          fallbackModel: firstModel,
          styleFor,
          signal: controller.signal,
          onSpeakerStart: (speaker) => {
            streamUi.beginTurn();
            speakerClawd = trackClawd(speaker.id);
          },
          onSpeakerEnd: () => {
            streamUi.flushNow();
            speakerClawd.end();
            streamUi.reset();
          },
          onDelta: (delta, assistantId) => {
            if (controller.signal.aborted) return;
            speakerClawd.delta(delta);
            streamUi.appendText(assistantId, delta);
          },
          onThinking: (delta, assistantId) => {
            if (controller.signal.aborted) return;
            speakerClawd.thinking();
            streamUi.appendThinking(assistantId, delta);
          },
        });
      }

      if (!clickUsingSubscription) {
        await saveSettings({
          defaultEndpointId: ep.id,
          defaultModel: model,
          defaultPersonaId: personaId,
        });
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        emitClawd({ type: 'stream-error' });
      }
      console.error('[send] 发送失败:', e);
      const { formatStorageError } = await import('../lib/storage-guards');
      alert(formatStorageError(e));
    } finally {
      // A later send may already own the composer. The cancelled turn must
      // not clear the new reply's streaming state.
      if (abortRef.current === controller || abortRef.current === null) {
        endChatStream();
        streamUi.reset();
      }
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  }

  function handleAbort() {
    abortRef.current?.abort();
    emitClawd({ type: 'stream-abort' });
  }

  async function handlePicker(epId: string, m: string) {
    setEndpointId(epId);
    setModel(m);
    // Persist so the next effect pass / remount keeps the pick. Existing
    // conversations previously pinned an old defaultModel and silently
    // reverted mid-session switches.
    await saveSettings({ defaultEndpointId: epId, defaultModel: m });
    if (conversation) {
      const patch: Partial<Conversation> = {
        defaultEndpointId: epId,
        defaultModel: m,
        updatedAt: Date.now(),
      };
      // Group chats may pin a per-persona override — keep the switcher in
      // sync so the active speaker actually uses the newly picked model.
      if (personaId && conversation.personaModels?.[personaId]) {
        patch.personaModels = {
          ...conversation.personaModels,
          [personaId]: { endpointId: epId, model: m },
        };
      }
      await db.conversations.update(conversation.id, patch);
    }
  }

  async function handleModelSwitch(nextModel: string) {
    if (!endpointId) return;
    await handlePicker(endpointId, nextModel);
  }

  async function handleChatSource(next: ConversationChatSource) {
    if (!conversation) return;
    if (next === CHATGPT_SUBSCRIPTION_SOURCE) {
      if (!isChatGptAuthAvailable()) {
        alert('ChatGPT 订阅仅能在紫藤 Android APK 中使用');
        return;
      }
      const status = await ChatGptAuth.getStatus();
      if (!status.signedIn) {
        alert('请先在设置里 Continue with ChatGPT 登录');
        return;
      }
      if (!status.planUsageEnabled) {
        alert('当前登录未授予 ChatGPT 订阅用量，请重新授权');
        return;
      }
    }
    await db.conversations.update(conversation.id, {
      chatSource: next === CHATGPT_SUBSCRIPTION_SOURCE ? next : API_CHAT_SOURCE,
      updatedAt: Date.now(),
    });
  }

  async function handleChatgptModel(slug: string) {
    setChatgptModel(slug);
    if (!conversation) return;
    await db.conversations.update(conversation.id, {
      chatgptModel: slug,
      updatedAt: Date.now(),
    });
  }

  async function handleEdit(message: Message, newText: string) {
    const clickConversation = snapshotConversationRoute(conversation);
    const clickUsingSubscription = conversationUsesSubscription(clickConversation);
    const sendModel = clickUsingSubscription ? chatgptModel : model;
    if (!clickConversation || !sendModel) {
      console.warn('[edit] 缺少 endpoint / model, 跳过');
      return;
    }
    const ep = clickUsingSubscription
      ? (endpoints?.find((e) => e.id === endpointId) ??
        SUBSCRIPTION_PLACEHOLDER_ENDPOINT)
      : endpoints?.find((e) => e.id === endpointId);
    if (!ep) {
      console.warn('[edit] selectedEndpoint() 返回空, 跳过');
      return;
    }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    beginChatStream();
    streamUi.beginTurn();
    const clawd = trackClawd(selectedPersona()?.id);
    try {
      await editUserMessage({
        conversation: clickConversation,
        message,
        newText,
        endpoint: ep,
        model: sendModel,
        persona: selectedPersona(),
        style: selectedStyle(),
        groupOthers: groupOthers(),
        signal: controller.signal,
        onDelta: (delta, assistantId) => {
          if (controller.signal.aborted) return;
          clawd.delta(delta);
          streamUi.appendText(assistantId, delta);
        },
        onThinking: (delta, assistantId) => {
          if (controller.signal.aborted) return;
          clawd.thinking();
          streamUi.appendThinking(assistantId, delta);
        },
      });
      streamUi.flushNow();
      clawd.end();
    } catch (e) {
      if (!controller.signal.aborted) emitClawd({ type: 'stream-error' });
      // editUserMessage / streamAssistant 内部本来会把 assistant
      // status 标 'error', 但如果在到达 streamAssistant 之前就炸
      // (事务失败 / prefix 构建失败), 我们至少在 console 留痕,
      // 避免「保存并重发」点完没动静.
      console.error('[edit] 重发失败:', e);
    } finally {
      if (abortRef.current === controller || abortRef.current === null) {
        endChatStream();
        streamUi.reset();
      }
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  }

  async function handleRegenerate(message: Message) {
    const clickConversation = snapshotConversationRoute(conversation);
    const clickUsingSubscription = conversationUsesSubscription(clickConversation);
    const sendModel = clickUsingSubscription ? chatgptModel : model;
    if (!clickConversation || !sendModel) return;
    const ep = clickUsingSubscription
      ? (endpoints?.find((e) => e.id === endpointId) ??
        SUBSCRIPTION_PLACEHOLDER_ENDPOINT)
      : endpoints?.find((e) => e.id === endpointId);
    if (!ep) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    beginChatStream();
    streamUi.beginTurn();
    const clawd = trackClawd(selectedPersona()?.id);
    try {
      await regenerateAssistant({
        conversation: clickConversation,
        message,
        endpoint: ep,
        model: sendModel,
        persona: selectedPersona(),
        style: selectedStyle(),
        groupOthers: groupOthers(),
        signal: controller.signal,
        onDelta: (delta, assistantId) => {
          if (controller.signal.aborted) return;
          clawd.delta(delta);
          streamUi.appendText(assistantId, delta);
        },
        onThinking: (delta, assistantId) => {
          if (controller.signal.aborted) return;
          clawd.thinking();
          streamUi.appendThinking(assistantId, delta);
        },
      });
      streamUi.flushNow();
      clawd.end();
    } catch (e) {
      if (!controller.signal.aborted) emitClawd({ type: 'stream-error' });
      console.error('[regenerate] 重生成失败:', e);
    } finally {
      if (abortRef.current === controller || abortRef.current === null) {
        endChatStream();
        streamUi.reset();
      }
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  }

  async function handleSwitchSibling(newActiveId: string) {
    if (!conversation) return;
    await switchSibling({
      conversationId: conversation.id,
      newActiveMessageId: newActiveId,
    });
  }

  const hasNoEndpoints = endpoints !== undefined && endpoints.length === 0;
  const isEmpty = branch.length === 0;
  const busy = streamingId !== null;

  // Keep the tail of the branch mounted; older turns load on demand so
  // long imported/day-long threads don't mount hundreds of bubbles.
  const hiddenCount = Math.max(0, branch.length - visibleCount);
  const visibleBranch =
    hiddenCount > 0 ? branch.slice(hiddenCount) : branch;
  const lastUserIdxInVisible = useMemo(() => {
    const start = Math.max(0, branch.length - visibleCount);
    for (let i = branch.length - 1; i >= start; i--) {
      if (branch[i]?.role === 'user') return i - start;
    }
    return -1;
  }, [branch, visibleCount]);

  // Older hits sit above the render window. Mount through that row before
  // scrolling, otherwise the target node is not in the DOM.
  const jumpIdx = jumpId ? branch.findIndex((m) => m.id === jumpId) : -1;
  if (
    jumpId &&
    jumpIdx >= 0 &&
    conversationId &&
    branch.length - jumpIdx > visibleCount
  ) {
    setVisibleWindow({
      conversationId,
      count: branch.length - jumpIdx,
    });
  }

  const jumpedRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!jumpId || jumpedRef.current === jumpId) return;
    const root = scrollRef.current;
    if (!root) return;
    const el = root.querySelector<HTMLElement>(
      `[data-mid="${CSS.escape(jumpId)}"]`,
    );
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.classList.add('chat-jump-target');
    jumpedRef.current = jumpId;
  }, [jumpId, branch, visibleCount]);

  // Leaf-icon function menu: pickers / accent / export all live behind
  // it. Defaults closed.
  const [leafOpen, setLeafOpen] = useState(false);
  const [tentacleOpen, setTentacleOpen] = useState(false);
  const toyState = useAfterKiss();

  const persona = selectedPersona();
  const wallpaper = settings?.chatWallpaper ?? null;
  const skinId = conversation?.chatSkin ?? null;
  // Dark bedroom skins stay per conversation. Ripple is the light
  // app skin (home splash + default chat) and never uses that palette.
  const explicitDark = !!skinId && skinId !== 'ripple';
  const ripple =
    !explicitDark &&
    (globalRipple || skinId === 'ripple');
  const skin = explicitDark && skinId ? getBedroomTheme(skinId) : null;
  const decorVariant = decorVariantForTheme(
    explicitDark && skinId ? skinId : undefined,
  );
  const toyOn = !!settings?.toyControlEnabled;

  const pageRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!ripple) return;
    const page = pageRef.current;
    if (!page) return;
    const measure = () => {
      page.style.setProperty('--ripple-w', `${page.clientWidth}px`);
      const row = page.querySelector<HTMLElement>('.wis-composer-row');
      if (!row) return;
      const pageBox = page.getBoundingClientRect();
      const rowBox = row.getBoundingClientRect();
      page.style.setProperty(
        '--ripple-input-top',
        `${pageBox.bottom - rowBox.top}px`,
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(page);
    const wrap = page.querySelector('.wis-composer-wrap');
    if (wrap) observer.observe(wrap);
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', measure);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      viewport?.removeEventListener('resize', measure);
      window.removeEventListener('resize', measure);
    };
  }, [ripple]);



  return (
    <div
      ref={pageRef}
      className={`wis-chat-page${skin ? ' has-skin' : ''}${ripple ? ' skin-ripple' : ''}`}
      style={
        skin
          ? {
              background: skin.bg,
              ['--skin-bg' as string]: skin.bg,
              ['--skin-sl' as string]: skin.sl,
              ['--skin-text' as string]: skin.text,
              ['--skin-tu' as string]: skin.tu,
              ['--skin-tm' as string]: skin.tm,
              ['--skin-tmf' as string]: skin.tmf,
              ['--skin-ac' as string]: skin.ac,
              ['--skin-as' as string]: skin.as,
              ['--skin-bd' as string]: skin.bd,
              ['--skin-dv' as string]: skin.dv,
              ['--skin-ub' as string]: skin.ub,
              ['--skin-ur' as string]: skin.ur,
            }
          : undefined
      }
    >
      {skin ? (
        decorVariant ? <BedroomDecor variant={decorVariant} /> : null
      ) : ripple ? (
        <RippleChatDecor />
      ) : (
        <WisteriaDecor />
      )}
      <LeafButton plain={ripple} onClick={() => setLeafOpen(true)} />

      <div className="wis-chat-frame">
        <header
          className="wis-chat-header"
          style={
            skin
              ? {
                  background: `${skin.sl}cc`,
                  borderBottom: `1px solid ${skin.bd}`,
                }
              : undefined
          }
        >
          {persona ? (
            <button
              type="button"
              onClick={() => setShowSecret(true)}
              style={{
                background: 'transparent',
                border: 0,
                cursor: 'pointer',
                padding: 0,
                fontSize: 15,
                color: skin
                  ? skin.tu
                  : ripple
                    ? 'rgba(96, 110, 124, 0.9)'
                    : 'hsla(268, 30%, 32%, 0.85)',
                letterSpacing: '0.1em',
                fontWeight: 400,
                fontFamily: "'Noto Serif SC', Georgia, serif",
              }}
            >
              {persona.name}
            </button>
          ) : (
            <span
              style={{
                fontSize: 15,
                color: skin
                  ? skin.tu
                  : ripple
                    ? 'rgba(96, 110, 124, 0.9)'
                    : 'hsla(268, 30%, 32%, 0.85)',
                letterSpacing: '0.1em',
                fontFamily: "'Noto Serif SC', Georgia, serif",
              }}
            >
              新聊天
            </span>
          )}
        </header>

        {/* Wallpaper applies only to this body (date sep + message stream).
            Header and composer stay outside so their frosted chrome is unchanged.
            Chat skin paints the page behind; wallpaper still overlays the body. */}
        <div
          className={`wis-chat-body${wallpaper ? ' has-wallpaper' : ''}`}
          style={
            wallpaper
              ? {
                  backgroundImage: `url(${wallpaper})`,
                }
              : undefined
          }
        >
          {!isEmpty && (
            <div className="wis-date-sep">
              <div className="wis-date-sep-line" />
              <span className="wis-date-sep-text">
                {new Date()
                  .toLocaleDateString('zh-CN', {
                    year: 'numeric',
                    month: '2-digit',
                    day: '2-digit',
                  })
                  .replace(/\//g, '.')}
              </span>
              <div className="wis-date-sep-line" />
            </div>
          )}

          <div
            ref={scrollRef}
            className="wis-chat-stream"
          >
          {hasNoEndpoints ? (
            <EmptyEndpoints />
          ) : isEmpty ? (
            <EmptyChat ripple={ripple} />
          ) : (
            <ul className="chat-content-column chat-message-list">
              {hiddenCount > 0 && (
                <li className="chat-load-older">
                  <button
                    type="button"
                    className="chat-load-older-btn"
                    onClick={() => {
                      const el = scrollRef.current;
                      const prevHeight = el?.scrollHeight ?? 0;
                      const prevTop = el?.scrollTop ?? 0;
                      setVisibleWindow({
                        conversationId: conversationId ?? null,
                        count: visibleCount + CHAT_RENDER_CHUNK,
                      });
                      // Keep the viewport anchored on the same messages after
                      // older rows are prepended above.
                      requestAnimationFrame(() => {
                        if (!el) return;
                        el.scrollTop =
                          prevTop + (el.scrollHeight - prevHeight);
                      });
                    }}
                  >
                    加载更早的 {Math.min(CHAT_RENDER_CHUNK, hiddenCount)} 条
                    （还有 {hiddenCount}）
                  </button>
                </li>
              )}
              {visibleBranch.map((m, idx) => {
                // Choices: only the last assistant before any later user
                // reply — O(1) via lastUserIdx instead of O(n²) slice/some.
                const isChoicesClickable =
                  m.role === 'assistant' &&
                  !busy &&
                  (lastUserIdxInVisible < 0 || idx > lastUserIdxInVisible);
                // While streaming with 玩具 started, show live channel levels
                // until the turn persists toyIntensity.
                const msgForBubble =
                  toyOn && m.id === streamingId
                    ? {
                        ...m,
                        toyIntensity: {
                          thrust: toyState.thrust,
                          vibe: toyState.vibe,
                          clit: toyState.clit,
                        },
                      }
                    : m;
                return (
                  <li key={m.id} data-mid={m.id}>
                    {m.role === 'assistant' && !!m.appliedSkills?.length && (
                      <details className="mx-3 my-1 break-words text-xs text-ink-500">
                        <summary className="cursor-pointer">已载入 Skills · {m.appliedSkills.length}</summary>
                        {m.appliedSkills.map((name, skillIdx) => <div key={`${m.id}-${skillIdx}`}>{name}</div>)}
                      </details>
                    )}
                    <MessageBubble
                      message={msgForBubble}
                      accentColor={conversation?.accentColor ?? null}
                      streamingText={streamingOverride(m)}
                      streamingThinking={
                        m.id === streamingId ? streamingThinking : undefined
                      }
                      isChoicesClickable={isChoicesClickable}
                      onEdit={(t) => void handleEdit(m, t)}
                      onRegenerate={() => void handleRegenerate(m)}
                      onSwitchSibling={(id) => void handleSwitchSibling(id)}
                      onSend={(text) => void handleSend(text, [])}
                      disabled={busy}
                    />
                  </li>
                );
              })}
            </ul>
          )}
          {tailPad > 0 && <div style={{ height: tailPad }} aria-hidden="true" />}
          </div>
        </div>

        {conversationId && settings?.workshopHandoffEnabled && (
          <HandoffReturnShelf conversationId={conversationId} disabled={busy} />
        )}
        <ChatInput
          onSend={handleSend}
          onAbort={handleAbort}
          busy={busy}
          disabled={
            usingSubscription
              ? !chatgptModel
              : hasNoEndpoints || !endpointId || !model
          }
          hideMoodTags={ripple}
        />
      </div>

      <LeafMenu open={leafOpen} onClose={() => setLeafOpen(false)}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <MenuRow label="人格">
            <PersonaPicker
              personaId={personaId}
              onChange={setPersonaId}
              groupPersonaIds={conversation?.personaIds}
              onChangeGroup={handleChangeGroup}
              contextText={branch
                .slice(-4)
                .map((m) => m.content.slice(0, 2000))
                .filter(Boolean)
                .join('\n')}
            />
          </MenuRow>
          <MenuRow label="风格">
            <StylePicker
              styleId={styleId}
              onChange={async (id) => {
                setStyleId(id);
                // Stick to this persona so the next chat with someone else
                // doesn't inherit her voice. No persona: keep the global default.
                if (personaId) {
                  await db.personas.update(personaId, {
                    styleId: id,
                    updatedAt: Date.now(),
                  });
                } else {
                  await saveSettings({ defaultStyleId: id });
                }
              }}
            />
          </MenuRow>
          <MenuRow label="注入">
            <StyleInjectPicker
              compact
              value={settings?.styleUserInject ?? 'off'}
              onChange={(next) => void saveSettings({ styleUserInject: next })}
            />
          </MenuRow>
          <MenuRow label="来源">
            <ChatSourcePicker
              conversation={conversation}
              chatgptModel={chatgptModel}
              onChangeSource={(next) => void handleChatSource(next)}
              onChangeModel={(slug) => void handleChatgptModel(slug)}
            />
          </MenuRow>
          <MenuRow label="接口">
            <EndpointPicker
              endpointId={endpointId}
              model={model}
              showModel={false}
              onChange={(epId, m) => void handlePicker(epId, m)}
            />
          </MenuRow>
          <MenuRow label="模型">
            <ModelSwitcher
              endpointId={endpointId}
              model={model}
              onChange={(m) => void handleModelSwitch(m)}
            />
          </MenuRow>
          <MenuRow label="颜色">
            <AccentPicker
              value={conversation?.accentColor ?? null}
              onChange={async (next) => {
                if (!conversation) return;
                await db.conversations.update(conversation.id, {
                  accentColor: next ?? undefined,
                  updatedAt: Date.now(),
                });
              }}
            />
          </MenuRow>
          <MenuRow label="皮肤">
            <SkinPicker
              value={ripple ? 'ripple' : explicitDark ? skinId : null}
              onChange={async (next) => {
                if (next === 'ripple' || next == null) {
                  await saveSettings({
                    visualSkin: next === 'ripple' ? 'ripple' : 'wisteria',
                  });
                  if (conversation) {
                    await db.conversations
                      .where('id')
                      .equals(conversation.id)
                      .modify((row) => {
                        delete row.chatSkin;
                        row.updatedAt = Date.now();
                      });
                  }
                  return;
                }
                if (!conversation) return;
                await db.conversations.update(conversation.id, {
                  chatSkin: next,
                  updatedAt: Date.now(),
                });
              }}
            />
          </MenuRow>
          <MenuRow label="壁纸">
            <WallpaperPicker
              value={wallpaper}
              onChange={async (next) => {
                await saveSettings({ chatWallpaper: next });
              }}
            />
          </MenuRow>
          <MenuRow label="玩具">
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <button
                type="button"
                onClick={async () => {
                  await saveSettings({ toyControlEnabled: !toyOn });
                }}
                style={{
                  fontSize: 11,
                  letterSpacing: '0.04em',
                  padding: '4px 10px',
                  borderRadius: 999,
                  border: toyOn
                    ? '1px solid hsla(340, 45%, 55%, 0.55)'
                    : '1px solid var(--fn-chip-border)',
                  background: toyOn
                    ? 'hsla(340, 40%, 92%, 0.95)'
                    : 'var(--fn-chip-bg)',
                  color: toyOn
                    ? 'hsla(340, 40%, 38%, 0.95)'
                    : 'var(--fn-chip-text)',
                  cursor: 'pointer',
                  fontFamily: 'var(--font-serif)',
                }}
                title={
                  toyOn
                    ? '已启动：模型可调力度，消息尾部显示示意'
                    : '启动后模型可控制力度'
                }
              >
                {toyOn ? '已启动' : '启动'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setLeafOpen(false);
                  setTentacleOpen(true);
                }}
                style={{
                  fontSize: 11,
                  letterSpacing: '0.04em',
                  padding: '4px 10px',
                  borderRadius: 999,
                  border: '1px solid var(--fn-chip-border)',
                  background: 'var(--fn-chip-bg)',
                  color: 'var(--fn-chip-text)',
                  cursor: 'pointer',
                  fontFamily: 'var(--font-serif)',
                }}
                title="手动控制面板"
              >
                控制
                {toyState.connected ? ' · 已连' : ''}
              </button>
              {toyOn && toyState.connected && (
                <button
                  type="button"
                  onClick={() => void afterkiss.emergencyStop()}
                  style={{
                    fontSize: 11,
                    letterSpacing: '0.04em',
                    padding: '4px 10px',
                    borderRadius: 999,
                    border: '1px solid hsla(0, 55%, 55%, 0.55)',
                    background: 'hsla(0, 55%, 94%, 0.95)',
                    color: 'hsla(0, 45%, 38%, 0.95)',
                    cursor: 'pointer',
                    fontFamily: 'var(--font-serif)',
                  }}
                  title="急停"
                >
                  急停
                </button>
              )}
            </div>
          </MenuRow>
          <MenuRow label="导出">
            <ExportMenu
              conversation={conversation ?? undefined}
              persona={persona}
              disabled={!conversation || branch.length === 0}
            />
          </MenuRow>
        </div>
      </LeafMenu>

      {tentacleOpen && (
        <TentaclePanel
          theme={skin ?? getBedroomTheme('wisteria')}
          onClose={() => setTentacleOpen(false)}
        />
      )}

      {showSecret && persona && (
        <PersonaSecret
          persona={persona}
          contextText={branch
            .slice(-4)
            .map((m) => m.content.slice(0, 2000))
            .filter(Boolean)
            .join('\n')}
          onClose={() => setShowSecret(false)}
        />
      )}
    </div>
  );
}

function MenuRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '6px 4px',
      }}
    >
      <span
        style={{
          fontSize: 11,
          color: 'var(--fn-label)',
          letterSpacing: '0.08em',
          width: 36,
          flexShrink: 0,
          fontFamily: 'var(--font-serif)',
        }}
      >
        {label}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
    </div>
  );
}

function EmptyEndpoints() {
  return (
    <div className="mx-auto mt-16 max-w-md rounded-2xl border border-lavender-200 bg-white/70 p-8 text-center text-ink-700 shadow-sm">
      <h3 className="text-lg font-semibold text-ink-900">先添加一个 endpoint 喵</h3>
      <p className="mt-2 text-sm text-ink-500">
        Lisse 不绑定任何官方 API，<br />
        你需要把自己的 AIHubMix / SiliconFlow / 官方 / 本地 endpoint 填进去。
      </p>
      <Link
        to="/settings"
        className="mt-4 inline-flex rounded-lg bg-lavender-200 px-4 py-2 text-sm font-medium text-ink-900 transition hover:bg-lavender-300"
      >
        去设置
      </Link>
    </div>
  );
}

function EmptyChat({ ripple = false }: { ripple?: boolean }) {
  return (
    <div className="mx-auto mt-20 flex max-w-md flex-col items-center text-center">
      {!ripple && (
        <div className="empty-state-flower">
          <WisteriaMark size={80} />
        </div>
      )}
      <p className="empty-state-text mt-4 tracking-[0.2em]">語を紡いで</p>
    </div>
  );
}
