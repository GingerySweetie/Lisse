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
