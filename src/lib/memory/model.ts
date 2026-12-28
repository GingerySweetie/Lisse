import type {
  FactCategory,
  MemoryFact,
  MemoryLayer,
  MemorySharingScope,
  MemoryStatus,
} from '../../types.ts';
import { normalizeMemoryText } from './normalize.ts';
import { sensitivityOf } from './secrets.ts';

export function hydrateFact(raw: MemoryFact): MemoryFact {
  const text = raw.text ?? raw.content ?? '';
  const archived = !!raw.archived;
  const forgotten = !!raw.forgotten || raw.status === 'forgotten';
  const status: MemoryStatus = forgotten
    ? 'forgotten'
    : archived
      ? 'archived'
      : (raw.status ?? 'active');
  const layer: MemoryLayer =
    raw.layer ??
    (raw.category === 'event'
      ? 'episodic'
      : raw.category === 'context'
        ? 'recent'
        : raw.category === 'relationship'
          ? 'relational'
          : 'semantic');
  const sharingScope: MemorySharingScope = raw.sharingScope ?? 'persona';
  return {
    ...raw,
    text,
    content: raw.content ?? text,
    normalizedContent: raw.normalizedContent ?? normalizeMemoryText(text),
    layer,
    status,
    sharingScope,
    confidence: raw.confidence ?? (raw.userConfirmed || raw.pinned ? 0.9 : 0.7),
    importance: raw.importance ?? (raw.pinned ? 0.9 : 0.5),
    sensitivity: raw.sensitivity ?? sensitivityOf(text),
    version: raw.version ?? 1,
    confirmationCount: raw.confirmationCount ?? (raw.userConfirmed ? 1 : 0),
    accessCount: raw.accessCount ?? 0,
    embedding: Array.isArray(raw.embedding) ? raw.embedding : [],
    embeddingModel: raw.embeddingModel ?? '',
  };
}

export function isRetrievable(fact: MemoryFact): boolean {
  const f = hydrateFact(fact);
  if (f.archived || f.forgotten) return false;
  if (f.status === 'archived' || f.status === 'forgotten' || f.status === 'superseded') {
    return false;
  }
  if (f.sensitivity === 'credential') return false;
  return true;
}

export function isCurrentState(fact: MemoryFact, now = Date.now()): boolean {
  const f = hydrateFact(fact);
  if (!isRetrievable(f)) return false;
  if (f.status === 'historical') return false;
  if (f.validUntil && f.validUntil < now) return false;
  return true;
}

export function layerForCategory(category: FactCategory): MemoryLayer {
  if (category === 'event') return 'episodic';
  if (category === 'context') return 'recent';
  if (category === 'relationship') return 'relational';
  if (category === 'preference') return 'semantic';
  return 'semantic';
}

export function isProtected(fact: MemoryFact): boolean {
  return !!(fact.locked || fact.manuallyEdited || fact.pinned || fact.userConfirmed);
}
