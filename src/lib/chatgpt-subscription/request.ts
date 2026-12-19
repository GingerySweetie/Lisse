import type { ChatTurn, ToolDef } from '../../api/types';
import {
  decodeSubscriptionAttachmentText,
  isSubscriptionAttachmentSupported,
  toSubscriptionFilePart,
} from './attachments.ts';

const UNSUPPORTED_FIELDS = [
  'background',
  'conversation',
  'max_output_tokens',
  'max_tool_calls',
  'metadata',
  'moderation',
  'multi_agent',
  'prompt',
  'prompt_cache_retention',
  'safety_identifier',
  'temperature',
  'top_logprobs',
  'top_p',
  'truncation',
  'user',
  'previous_response_id',
] as const;

export interface ChatGptResponsesBody {
  model: string;
  instructions?: string;
  input: Array<Record<string, unknown>>;
  store: false;
  stream: true;
}

/**
 * Convert the existing chat turns into an official ChatGPT-plan Responses
 * body. System text goes into `instructions` because `{role:"system"}` items
 * are rejected on this route. History is already trimmed by the caller.
 */
export function buildChatGptResponsesBody(
  model: string,
  turns: ChatTurn[],
  tools: ToolDef[] = [],
): ChatGptResponsesBody {
  const instructions = turns
    .filter((t) => t.role === 'system')
    .map((t) => t.content.trim())
    .filter(Boolean)
    .join('\n\n');

  const input: Array<Record<string, unknown>> = [];
  if (tools.length > 0) {
    input.push({
      type: 'additional_tools',
      role: 'developer',
      tools: [
        {
          type: 'namespace',
          name: 'memory',
          description: 'Persona memory tools for this conversation.',
          tools: tools.map((tool) => ({
            type: 'function',
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          })),
        },
      ],
    });
  }
  for (const turn of turns) {
    if (turn.role === 'system') continue;
    if (turn.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: turn.toolCallId,
        output: turn.content,
      });
      continue;
    }
    if (turn.role === 'assistant' && turn.toolCalls && turn.toolCalls.length > 0) {
      if (turn.content.trim()) {
        input.push({
          type: 'message',
          role: 'assistant',
          content: turn.content,
        });
      }
      for (const call of turn.toolCalls) {
        input.push({
          type: 'function_call',
          call_id: call.id,
          name: call.name,
          arguments: JSON.stringify(call.input ?? {}),
        });
      }
      continue;
    }
    const content = buildInputContent(turn);
    input.push({
      type: 'message',
      role: turn.role === 'assistant' ? 'assistant' : 'user',
      content,
    });
  }

  const body: ChatGptResponsesBody = {
    model,
    input,
    store: false,
    stream: true,
  };
  if (instructions) body.instructions = instructions;
  assertOfficialBody(body as unknown as Record<string, unknown>);
  return body;
}

function buildInputContent(turn: ChatTurn): string | Array<Record<string, unknown>> {
  const attachments = turn.attachments ?? [];
  if (attachments.length === 0) return turn.content;
  const parts: Array<Record<string, unknown>> = [];
  if (turn.content.trim()) {
    parts.push({ type: 'input_text', text: turn.content });
  }
  for (const att of attachments) {
    if (att.kind === 'image') {
      parts.push({
        type: 'input_image',
        image_url: `data:${att.mimeType};base64,${att.data}`,
      });
      continue;
    }
    if (!isSubscriptionAttachmentSupported(att)) {
      throw new Error(
        `ChatGPT 订阅暂不支持附件 ${att.filename || att.mimeType || '未命名文件'}`,
      );
    }
    const text = decodeSubscriptionAttachmentText(att);
    if (text !== null) {
      parts.push({
        type: 'input_text',
        text: `[附件: ${att.filename ?? 'file'}]\n\`\`\`\n${text}\n\`\`\``,
      });
      continue;
    }
    parts.push(toSubscriptionFilePart(att));
  }
  return parts.length > 0 ? parts : turn.content;
}

export function assertOfficialBody(body: Record<string, unknown>): void {
  if (body.store !== false) throw new Error('订阅请求必须 store:false');
  if (body.stream !== true) throw new Error('订阅请求必须 stream:true');
  if ('tools' in body) {
    throw new Error('订阅请求不能把 tools 放在顶层，必须走 additional_tools');
  }
  for (const field of UNSUPPORTED_FIELDS) {
    if (field in body) {
      throw new Error(`订阅请求不能包含不受支持的字段 ${field}`);
    }
  }
}

export interface MappedResponsesEvent {
  delta?: string;
  thinkingDelta?: string;
  errorMessage?: string;
  completed?: boolean;
  failed?: boolean;
  incomplete?: boolean;
  toolCallStart?: { id: string; name: string };
  toolCallArgsDelta?: { id: string; chunk: string };
  toolCallEnd?: { id: string };
}

export function createResponsesEventMapper() {
  const itemToCall = new Map<string, string>();
  return function mapResponsesStreamEvent(
    event: Record<string, unknown>,
  ): MappedResponsesEvent {
    const type = typeof event.type === 'string' ? event.type : '';
    if (type === 'response.output_text.delta' && typeof event.delta === 'string') {
      return { delta: event.delta };
    }
    if (
      (type === 'response.reasoning_text.delta' ||
        type === 'response.reasoning_summary_text.delta') &&
      typeof event.delta === 'string'
    ) {
      return { thinkingDelta: event.delta };
    }
    if (type === 'response.output_item.added') {
      const item = event.item as Record<string, unknown> | undefined;
      if (item?.type === 'function_call') {
        const callId =
          (typeof item.call_id === 'string' && item.call_id) ||
          (typeof item.id === 'string' && item.id) ||
          '';
        const itemId = typeof item.id === 'string' ? item.id : callId;
        if (itemId && callId) itemToCall.set(itemId, callId);
        return {
          toolCallStart: {
            id: callId,
            name: typeof item.name === 'string' ? item.name : '',
          },
        };
      }
    }
    if (type === 'response.function_call_arguments.delta') {
      const itemId = typeof event.item_id === 'string' ? event.item_id : '';
      const callId = itemToCall.get(itemId) || itemId;
      if (typeof event.delta === 'string' && callId) {
        return { toolCallArgsDelta: { id: callId, chunk: event.delta } };
      }
    }
    if (type === 'response.function_call_arguments.done') {
      const itemId = typeof event.item_id === 'string' ? event.item_id : '';
      const callId = itemToCall.get(itemId) || itemId;
      if (callId) return { toolCallEnd: { id: callId } };
    }
    if (type === 'response.completed') return { completed: true };
    if (type === 'response.incomplete') {
      return { incomplete: true, errorMessage: '订阅回复未完成（response.incomplete）' };
    }
    if (type === 'response.failed' || type === 'error') {
      return { failed: true, errorMessage: formatResponsesFailure(event) };
    }
    return {};
  };
}

export function mapResponsesStreamEvent(
  event: Record<string, unknown>,
): MappedResponsesEvent {
  return createResponsesEventMapper()(event);
}

export function formatResponsesFailure(event: Record<string, unknown>): string {
  const response = event.response as Record<string, unknown> | undefined;
  const err = (response?.error ?? event.error) as
    | Record<string, unknown>
    | undefined;
  const code = typeof err?.code === 'string' ? err.code : '';
  return formatSubscriptionErrorCode(code, typeof err?.message === 'string' ? err.message : '');
}

export function formatSubscriptionErrorCode(code: string, fallback = ''): string {
  switch (code) {
    case 'subscription_sharing_usage_limit_exceeded':
      return 'ChatGPT 订阅额度已用尽。请到 ChatGPT 设置 → Usage 查看，或手动切回原有 API。';
    case 'subscription_sharing_usage_unavailable':
      return '暂时无法确认 ChatGPT 订阅额度，请稍后手动重试。';
    case 'subscription_sharing_user_not_eligible':
      return '当前账号或工作区不能使用 ChatGPT 订阅用量。';
    case 'subscription_sharing_unsupported_capability':
      return '当前订阅请求包含不受支持的参数或能力。';
    case 'subscription_sharing_invalid_user':
    case 'chatpass_v2_invalid_authorization_context':
    case 'chatpass_v2_scope_not_authorized':
      return 'ChatGPT 授权无效或已过期，请重新登录。';
    case 'subscription_sharing_route_not_supported':
      return '订阅请求走了不受支持的接口。';
    default:
      return fallback || (code ? `订阅请求失败（${code}）` : '订阅请求失败');
  }
}

export function shouldAutoRetrySubscriptionFailure(): boolean {
  // Quota, auth, and model errors must wait for the user. Never silently
  // resend, and never fall back to the paid API.
  return false;
}
