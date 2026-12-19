import ChatGptAuth, { isChatGptAuthAvailable } from '../lib/native/chatgpt-auth';
import {
  buildChatGptResponsesBody,
  mapResponsesStreamEvent,
} from '../lib/chatgpt-subscription/request';
import type { ChatRequest, ChatStreamEvent } from './types';

let streamSeq = 0;

/**
 * Stream a ChatGPT-plan Responses request through the native plugin so the
 * OAuth access token never enters JS, logs, or IndexedDB.
 */
export async function* streamChatGptResponses(
  req: Pick<ChatRequest, 'model' | 'messages' | 'signal'>,
): AsyncGenerator<ChatStreamEvent, void, void> {
  if (!isChatGptAuthAvailable()) {
    yield { type: 'error', errorMessage: 'ChatGPT 订阅仅能在紫藤 Android APK 中使用' };
    return;
  }

  const body = buildChatGptResponsesBody(req.model, req.messages);
  const streamId = `cgpt-${Date.now()}-${++streamSeq}`;
  const queue: ChatStreamEvent[] = [];
  let notify: (() => void) | null = null;
  let finished = false;
  let sawCompleted = false;

  const wake = () => {
    notify?.();
    notify = null;
  };

  const handle = await ChatGptAuth.addListener('chatgptStream', (evt) => {
    if (evt.streamId !== streamId) return;
    if (evt.kind === 'event') {
      const mapped = mapResponsesStreamEvent(evt.payload ?? {});
      if (mapped.delta) queue.push({ type: 'delta', delta: mapped.delta });
      if (mapped.thinkingDelta) {
        queue.push({ type: 'thinking_delta', thinkingDelta: mapped.thinkingDelta });
      }
      if (mapped.completed) {
        sawCompleted = true;
        queue.push({ type: 'done', stopReason: 'end' });
      }
      if (mapped.failed || mapped.incomplete) {
        queue.push({
          type: 'error',
          errorMessage: mapped.errorMessage ?? '订阅请求失败',
        });
      }
    } else if (evt.kind === 'error') {
      const message =
        typeof evt.payload?.message === 'string'
          ? evt.payload.message
          : '订阅请求失败';
      queue.push({ type: 'error', errorMessage: message });
    } else if (evt.kind === 'cancelled') {
      queue.push({ type: 'error', errorMessage: '已停止' });
    } else if (evt.kind === 'done' && !sawCompleted) {
      queue.push({
        type: 'error',
        errorMessage: '流结束但没有收到 response.completed',
      });
    }
    if (evt.kind !== 'event') finished = true;
    wake();
  });

  const onAbort = () => {
    void ChatGptAuth.cancelResponseStream();
  };
  req.signal?.addEventListener('abort', onAbort);

  const run = ChatGptAuth.startResponseStream({
    streamId,
    body: body as unknown as Record<string, unknown>,
  }).catch((err: unknown) => {
    queue.push({
      type: 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    finished = true;
    wake();
  });

  try {
    while (!finished || queue.length > 0) {
      if (req.signal?.aborted) {
        yield { type: 'error', errorMessage: '已停止' };
        return;
      }
      if (queue.length === 0) {
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
        continue;
      }
      const next = queue.shift()!;
      yield next;
      if (next.type === 'error' || next.type === 'done') return;
    }
  } finally {
    req.signal?.removeEventListener('abort', onAbort);
    await handle.remove();
    await run;
  }
}
