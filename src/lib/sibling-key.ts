import type { Message } from '../types';

/**
 * Whether sibling lookup can use the [conversationId+parentId] index.
 * IndexedDB keys cannot be null/undefined. Root turns store parentId as
 * null, and feeding that into IDBKeyRange.bound throws DataError.
 */
export function siblingIndexKey(
  message: Pick<Message, 'conversationId' | 'parentId'>,
): [string, string] | null {
  if (typeof message.conversationId !== 'string' || !message.conversationId) {
    return null;
  }
  if (typeof message.parentId !== 'string' || !message.parentId) {
    return null;
  }
  return [message.conversationId, message.parentId];
}
