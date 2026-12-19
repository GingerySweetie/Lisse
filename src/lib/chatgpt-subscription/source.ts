import type { Conversation } from '../../types';

export const CHATGPT_SUBSCRIPTION_SOURCE = 'chatgpt-subscription' as const;
export const API_CHAT_SOURCE = 'api' as const;

export type ConversationChatSource =
  | typeof API_CHAT_SOURCE
  | typeof CHATGPT_SUBSCRIPTION_SOURCE;

/** Existing and new conversations stay on the original API unless the user
 *  explicitly switches that conversation to ChatGPT subscription. */
export function conversationChatSource(
  conversation: Pick<Conversation, 'chatSource'> | null | undefined,
): ConversationChatSource {
  return conversation?.chatSource === CHATGPT_SUBSCRIPTION_SOURCE
    ? CHATGPT_SUBSCRIPTION_SOURCE
    : API_CHAT_SOURCE;
}

export function conversationUsesSubscription(
  conversation: Pick<Conversation, 'chatSource'> | null | undefined,
): boolean {
  return conversationChatSource(conversation) === CHATGPT_SUBSCRIPTION_SOURCE;
}

/** Background / lean jobs must keep the original API even if the open
 *  conversation was temporarily switched to ChatGPT subscription. */
export function shouldSendViaSubscription(opts: {
  conversation: Pick<Conversation, 'chatSource'> | null | undefined;
  economy?: boolean;
}): boolean {
  if (opts.economy) return false;
  return conversationUsesSubscription(opts.conversation);
}

export function chatSourceLabel(source: ConversationChatSource): string {
  return source === CHATGPT_SUBSCRIPTION_SOURCE ? 'ChatGPT 订阅' : '原有 API';
}

export interface FrozenTurnRoute {
  viaSubscription: boolean;
  endpointId: string;
  model: string;
}

/**
 * Capture source / model / endpoint once at the start of a turn.
 * Later UI switches must not change the in-flight request or message tags.
 */
export function snapshotConversationRoute<T extends Pick<Conversation, 'chatSource' | 'chatgptModel'>>(
  conversation: T | null | undefined,
): T | undefined {
  if (!conversation) return undefined;
  return {
    ...conversation,
    chatSource: conversation.chatSource,
    chatgptModel: conversation.chatgptModel,
  };
}

export function freezeTurnRoute(opts: {
  conversation: Pick<Conversation, 'chatSource' | 'chatgptModel'> | null | undefined;
  endpoint: { id: string };
  model: string;
  economy?: boolean;
}): FrozenTurnRoute {
  const viaSubscription = shouldSendViaSubscription({
    conversation: opts.conversation,
    economy: opts.economy,
  });
  if (viaSubscription) {
    return {
      viaSubscription: true,
      endpointId: CHATGPT_SUBSCRIPTION_SOURCE,
      model: opts.conversation?.chatgptModel || opts.model,
    };
  }
  return {
    viaSubscription: false,
    endpointId: opts.endpoint.id,
    model: opts.model,
  };
}
