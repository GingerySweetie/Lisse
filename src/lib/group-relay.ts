import { db } from '../db';
import type {
  Conversation,
  Endpoint,
  Message,
  Persona,
  WritingStyle,
} from '../types';
import {
  letPersonaSpeak,
  StaleConversationLeafError,
} from './chat';

export class GroupSpeakerRouteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GroupSpeakerRouteError';
  }
}

export interface GroupSpeakerRoute {
  endpoint: Endpoint;
  model: string;
}

/**
 * Resolve a group member's endpoint+model. An explicit personaModels
 * override must hit a live endpoint; missing routes throw instead of
 * silently falling back to another service.
 */
export function resolveGroupSpeakerRoute(opts: {
  conversation: Pick<Conversation, 'personaModels'>;
  speakerId: string;
  speakerName?: string;
  endpoints: Endpoint[];
  fallbackEndpoint: Endpoint;
  fallbackModel: string;
}): GroupSpeakerRoute {
  const override = opts.conversation.personaModels?.[opts.speakerId];
  const label = opts.speakerName?.trim() || '该成员';
  if (!override) {
    return {
      endpoint: opts.fallbackEndpoint,
      model: opts.fallbackModel,
    };
  }
  if (!override.endpointId || !override.model) {
    throw new GroupSpeakerRouteError(
      `「${label}」的模型配置不完整，已停止发送，没有改用其他服务。`,
    );
  }
  const endpoint = opts.endpoints.find((item) => item.id === override.endpointId);
  if (!endpoint) {
    throw new GroupSpeakerRouteError(
      `「${label}」的接口已失效，已停止发送，没有改用其他服务。`,
    );
  }
  return { endpoint, model: override.model };
}

/** Other group members, in persona-table order, excluding the current speaker. */
export function otherGroupSpeakers(
  personas: Persona[],
  personaIds: string[] | undefined,
  currentPersonaId: string | null | undefined,
): Persona[] {
  const ids = personaIds ?? [];
  return personas.filter(
    (persona) => ids.includes(persona.id) && persona.id !== currentPersonaId,
  );
}

export type GroupRelayStopReason =
  | 'aborted'
  | 'error'
  | 'stale-leaf'
  | 'missing-leaf';

export interface GroupRelayResult {
  replies: Message[];
  stoppedReason?: GroupRelayStopReason;
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof Error && err.name === 'AbortError') ||
    (typeof DOMException !== 'undefined' &&
      err instanceof DOMException &&
      err.name === 'AbortError')
  );
}

/**
 * After the first group speaker finishes, walk the remaining members.
 * Each turn parents to the assistant id actually returned by the previous
 * turn, and stops if the user aborted, switched branches, resent, or the
 * previous turn errored — later speakers must not steal the live leaf.
 */
export async function runGroupRelay(opts: {
  conversation: Conversation;
  firstAssistant: Message;
  speakers: Persona[];
  personas: Persona[];
  endpoints: Endpoint[];
  fallbackEndpoint: Endpoint;
  fallbackModel: string;
  styleFor?: (personaId: string) => WritingStyle | undefined;
  signal?: AbortSignal;
  onSpeakerStart?: (speaker: Persona) => void;
  onSpeakerEnd?: (speaker: Persona, reply: Message) => void;
  onDelta?: (delta: string, assistantMessageId: string) => void;
  onThinking?: (delta: string, assistantMessageId: string) => void;
}): Promise<GroupRelayResult> {
  const replies: Message[] = [];
  if (opts.signal?.aborted) {
    return { replies, stoppedReason: 'aborted' };
  }
  if (opts.firstAssistant.status === 'error') {
    return { replies, stoppedReason: 'error' };
  }

  let relayParentId = opts.firstAssistant.id;
  const allIds = opts.conversation.personaIds ?? [];

  for (const speaker of opts.speakers) {
    if (opts.signal?.aborted) {
      return { replies, stoppedReason: 'aborted' };
    }

    const live = await db.conversations.get(opts.conversation.id);
    if (!live?.currentLeafId) {
      return { replies, stoppedReason: 'missing-leaf' };
    }
    if (live.currentLeafId !== relayParentId) {
      return { replies, stoppedReason: 'stale-leaf' };
    }

    const previous = await db.messages.get(relayParentId);
    if (!previous || previous.status === 'error') {
      return { replies, stoppedReason: 'error' };
    }

    const route = resolveGroupSpeakerRoute({
      conversation: live,
      speakerId: speaker.id,
      speakerName: speaker.name,
      endpoints: opts.endpoints,
      fallbackEndpoint: opts.fallbackEndpoint,
      fallbackModel: opts.fallbackModel,
    });
    const speakerOthers = opts.personas.filter(
      (persona) => allIds.includes(persona.id) && persona.id !== speaker.id,
    );

    opts.onSpeakerStart?.(speaker);
    let reply: Message;
    try {
      reply = await letPersonaSpeak({
        conversation: { ...live, currentLeafId: relayParentId },
        endpoint: route.endpoint,
        model: route.model,
        persona: speaker,
        style: opts.styleFor?.(speaker.id),
        groupOthers: speakerOthers.length > 0 ? speakerOthers : undefined,
        expectedLeafId: relayParentId,
        signal: opts.signal,
        onDelta: (delta, assistantId) => {
          if (opts.signal?.aborted) return;
          opts.onDelta?.(delta, assistantId);
        },
        onThinking: (delta, assistantId) => {
          if (opts.signal?.aborted) return;
          opts.onThinking?.(delta, assistantId);
        },
      });
    } catch (err) {
      if (isAbortError(err) || opts.signal?.aborted) {
        return { replies, stoppedReason: 'aborted' };
      }
      if (err instanceof StaleConversationLeafError) {
        return { replies, stoppedReason: 'stale-leaf' };
      }
      throw err;
    }

    const persisted = (await db.messages.get(reply.id)) ?? reply;
    replies.push(persisted);
    opts.onSpeakerEnd?.(speaker, persisted);
    relayParentId = persisted.id;

    if (opts.signal?.aborted) {
      return { replies, stoppedReason: 'aborted' };
    }
    if (persisted.status === 'error') {
      return { replies, stoppedReason: 'error' };
    }
  }

  return { replies };
}
