import { db, getSettings } from '../../db';
import type { Message, Persona } from '../../types';
import { enqueueMemoryJob, pumpMemoryQueue } from './queue';
import { summarizeContinuity } from './continuity-local';
import { shouldSkipMemoryWrite } from './secrets';

/**
 * Shared post-turn memory work for API chat, subscription chat, edit,
 * regenerate, and consult. Re-reads the switch so a disable during the
 * turn cannot write continuity or enqueue extraction.
 */
export async function afterChatTurn(args: {
  persona?: Persona;
  conversationId: string;
  userMessage: Message;
  assistantMessage: Message;
  skipExtract?: boolean;
}): Promise<void> {
  if (!args.persona) return;
  if (args.assistantMessage.status !== 'done') return;
  if (!args.assistantMessage.content.trim()) return;

  const settings = await getSettings();
  if (!settings.memoryEnabled) return;

  if (!shouldSkipMemoryWrite(args.userMessage.content)) {
    const previous = await db.memoryContinuity.get(`cont:${args.conversationId}`);
    const latest = await getSettings();
    if (!latest.memoryEnabled) return;
    await db.memoryContinuity.put(
      summarizeContinuity({
        conversationId: args.conversationId,
        personaId: args.persona.id,
        userText: args.userMessage.content,
        assistantText: args.assistantMessage.content,
        previous,
      }),
    );
  }

  if (args.skipExtract) return;
  const again = await getSettings();
  if (!again.memoryEnabled) return;
  await enqueueMemoryJob({
    kind: 'extract',
    idempotencyKey: `extract:${args.userMessage.id}`,
    payload: {
      personaId: args.persona.id,
      conversationId: args.conversationId,
      userMessageId: args.userMessage.id,
      assistantMessageId: args.assistantMessage.id,
    },
  });
  await pumpMemoryQueue();
}
