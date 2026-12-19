import { useEffect, useRef, useState } from 'react';
import ChatGptAuth, {
  isChatGptAuthAvailable,
  type ChatGptModelOption,
} from '../lib/native/chatgpt-auth';
import {
  API_CHAT_SOURCE,
  CHATGPT_SUBSCRIPTION_SOURCE,
  chatSourceLabel,
  conversationChatSource,
  type ConversationChatSource,
} from '../lib/chatgpt-subscription/source';
import type { Conversation } from '../types';

import { streamChatGptResponses } from '../api/chatgpt-responses';

const SOL_MODEL = 'gpt-5.6-sol';

interface Props {
  conversation: Conversation | undefined;
  chatgptModel: string | null;
  onChangeSource: (source: ConversationChatSource) => void;
  onChangeModel: (slug: string) => void;
}

export default function ChatSourcePicker({
  conversation,
  chatgptModel,
  onChangeSource,
  onChangeModel,
}: Props) {
  const source = conversationChatSource(conversation);
  const native = isChatGptAuthAvailable();
  const [models, setModels] = useState<ChatGptModelOption[]>([]);
  const [error, setError] = useState<string | null>(null);

  const probe = useRef<AbortController | null>(null);
  const [testing, setTesting] = useState(false);
  const [catalogReady, setCatalogReady] = useState(false);
  const solListed = models.some((model) => model.slug === SOL_MODEL);

  async function testSol() {
    if (probe.current) return;
    const controller = new AbortController();
    probe.current = controller;
    setTesting(true);
    setError(null);
    try {
      for await (const event of streamChatGptResponses({
        model: SOL_MODEL,
        messages: [{ role: 'user', content: 'Reply only OK.' }],
        signal: controller.signal,
      })) {
        if (controller.signal.aborted) return;
        if (event.type === 'error') throw new Error(event.errorMessage || '订阅请求失败');
        if (event.type === 'done') {
          onChangeModel(SOL_MODEL);
          return;
        }
      }
      throw new Error('未收到完成状态');
    } catch (err) {
      if (!controller.signal.aborted) {
        setError('5.6 Sol 测试失败：' + (err instanceof Error ? err.message : String(err)));
      }
    } finally {
      if (probe.current === controller) {
        probe.current = null;
        setTesting(false);
      }
    }
  }

  useEffect(() => {
    if (source !== CHATGPT_SUBSCRIPTION_SOURCE || !native) return;
    let cancelled = false;
    setCatalogReady(false);
    setTesting(false);
    setModels([]);
    void ChatGptAuth.listModels()
      .then((res) => {
        if (cancelled) return;
        setModels(res.models ?? []);
        setError(null);
        if (!chatgptModel && res.models?.[0]?.slug) {
          onChangeModel(res.models[0].slug);
        }
        // chatgptModel / onChangeModel are intentionally read once per source
        // switch so listing models cannot loop the parent conversation write.
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }).finally(() => { if (!cancelled) setCatalogReady(true); });
    return () => {
      probe.current?.abort();
      probe.current = null;
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, native, conversation?.id]);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <button
          type="button"
          className={source === API_CHAT_SOURCE ? 'btn-primary' : 'btn-secondary'}
          onClick={() => onChangeSource(API_CHAT_SOURCE)}
        >
          原有 API
        </button>
        <button
          type="button"
          className={
            source === CHATGPT_SUBSCRIPTION_SOURCE ? 'btn-primary' : 'btn-secondary'
          }
          disabled={!native || !conversation}
          onClick={() => onChangeSource(CHATGPT_SUBSCRIPTION_SOURCE)}
        >
          ChatGPT 订阅
        </button>
      </div>
      <p className="text-[11px] text-ink-500">
        当前来源：{chatSourceLabel(source)}
        {!conversation ? '（新对话会先沿用原有 API）' : ''}
      </p>
      {source === CHATGPT_SUBSCRIPTION_SOURCE && (
        <>
          {error && <p className="text-[11px] text-red-600">{error}</p>}
          <select
            className="rounded-lg border border-lavender-200 bg-white px-2 py-1 text-sm"
            disabled={testing}
            value={chatgptModel ?? ''}
            onChange={(e) => onChangeModel(e.target.value)}
          >
            {models.length === 0 && <option value="">{catalogReady ? '无可列出的订阅模型' : '正在读取订阅模型…'}</option>}
            {!solListed && chatgptModel === SOL_MODEL && <option value={SOL_MODEL}>GPT-5.6-Sol</option>}
            {models.map((m) => (
              <option key={m.slug} value={m.slug}>
                {m.displayName}
              </option>
            ))}
          </select>
          {catalogReady && !solListed && chatgptModel !== SOL_MODEL && (
            <button type="button" className="btn-secondary" disabled={testing} onClick={() => void testSol()}>
              {testing ? '正在测试 5.6 Sol…' : '用一条短请求测试并选用 5.6 Sol'}
            </button>
          )}
        </>
      )}
    </div>
  );
}
