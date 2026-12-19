import { useEffect, useState } from 'react';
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

  useEffect(() => {
    if (source !== CHATGPT_SUBSCRIPTION_SOURCE || !native) return;
    let cancelled = false;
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
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, native]);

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
            value={chatgptModel ?? ''}
            onChange={(e) => onChangeModel(e.target.value)}
          >
            {models.length === 0 && <option value="">正在读取订阅模型…</option>}
            {models.map((m) => (
              <option key={m.slug} value={m.slug}>
                {m.displayName}
              </option>
            ))}
          </select>
        </>
      )}
    </div>
  );
}
