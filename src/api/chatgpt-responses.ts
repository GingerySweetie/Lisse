import ChatGptAuth, { isChatGptAuthAvailable } from '../lib/native/chatgpt-auth';
import {
  buildChatGptResponsesBody,
  createResponsesEventMapper,
} from '../lib/chatgpt-subscription/request';
import { shouldAcceptStreamEvent } from '../lib/chatgpt-subscription/stream-guard';
import type { ChatRequest, ChatStreamEvent } from './types';

let streamSeq = 0;

/**
 * Stream a ChatGPT-plan Responses request through the native plugin so the
 * OAuth access token never enters JS, logs, or IndexedDB.
 */
export async function* streamChatGptResponses(
  req: Pick<ChatRequest, 'model' | 'messages' | 'signal' | 'tools'>,
): AsyncGenerator<ChatStreamEvent, void, void> {
  if (!isChatGptAuthAvailable()) {
    yield { type: 'error', errorMessage: 'ChatGPT 订阅仅能在紫藤 Android APK 中使用' };
    return;
  }

  const body = buildChatGptResponsesBody(req.model, req.messages, req.tools ?? []);
  const streamId = `cgpt-${Date.now()}-${++streamSeq}`;
  const mapEvent = createResponsesEventMapper();
  const queue: ChatStreamEvent[] = [];
  let notify: (() => void) | null = null;
  let finished = false;
  let sawCompleted = false;
  let sawToolCall = false;

  const wake = () => {
    notify?.();
    notify = null;
  };

  const finishCancelled = () => {
    if (finished) return;
    queue.push({ type: 'error', errorMessage: '已停止' });
    finished = true;
    wake();
  };

  const handle = await ChatGptAuth.addListener('chatgptStream', (evt) => {
    if (!shouldAcceptStreamEvent({ activeStreamId: streamId, event: evt, finished })) {
      return;
    }
    if (evt.kind === 'event') {
      const mapped = mapEvent(evt.payload ?? {});
      if (mapped.delta) queue.push({ type: 'delta', delta: mapped.delta });
      if (mapped.thinkingDelta) {
        queue.push({ type: 'thinking_delta', thinkingDelta: mapped.thinkingDelta });
      }
      if (mapped.toolCallStart) {
        sawToolCall = true;
        queue.push({ type: 'tool_call_start', toolCallStart: mapped.toolCallStart });
      }
      if (mapped.toolCallArgsDelta) {
        queue.push({
          type: 'tool_call_args_delta',
          toolCallArgsDelta: mapped.toolCallArgsDelta,
        });
      }
      if (mapped.toolCallEnd) {
        queue.push({ type: 'tool_call_end', toolCallEnd: mapped.toolCallEnd });
      }
      if (mapped.completed) {
        sawCompleted = true;
        queue.push({
          type: 'done',
          stopReason: sawToolCall ? 'tool_use' : 'end',
        });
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
    void ChatGptAuth.cancelResponseStream({ streamId });
    finishCancelled();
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
        finishCancelled();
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
    if (req.signal?.aborted) {
      void ChatGptAuth.cancelResponseStream({ streamId });
      void run;
      return;
    }
    await run;
  }
}
