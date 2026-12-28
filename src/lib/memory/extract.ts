import { db, getSettings } from '../../db';
import type {
  Endpoint,
  FactCategory,
  MemoryFact,
  Message,
  Persona,
} from '../../types';
import { insertNovelFacts } from './store';
import { newId } from '../id';
import { streamChat } from '../../api';
import { embed } from '../../api/embedding';
import { extractLocalFacts } from './extract-local';
import { validateExtractedFact, validateWorkerFactText } from './validate';
import { hydrateFact, layerForCategory } from './model';
import { normalizeMemoryText } from './normalize';
import { extractEntityMentions } from './entities-local';
import { sensitivityOf } from './secrets';

export async function extractAndStoreFacts(args: {
  persona: Persona;
  conversationId: string;
  userMessage: Message;
  assistantMessage: Message;
}): Promise<{ added: number; error?: string }> {
  const { persona, conversationId, userMessage, assistantMessage } = args;
  try {
    const settings = await getSettings();
    if (!settings.memoryEnabled) return { added: 0 };
    const { shouldSkipMemoryWrite } = await import('./secrets');
    if (shouldSkipMemoryWrite(userMessage.content)) return { added: 0 };

    const extractKey = `extract:${userMessage.id}`;
    const already = await db.memoryFacts
      .where('extractKey')
      .equals(extractKey)
      .first();
    if (already) return { added: 0 };

    const local = extractLocalFacts(userMessage.content, {
      now: userMessage.createdAt,
      personaName: persona.name,
    }).filter((f) => validateExtractedFact(f, userMessage.content, assistantMessage.content).ok);

    let workerFacts: RawFact[] = [];
    const extractorEp = settings.extractorEndpointId
      ? await db.endpoints.get(settings.extractorEndpointId)
      : undefined;
    const extractorModel = settings.extractorModel;
    if (extractorEp && extractorModel) {
      try {
        workerFacts = await runExtractor(extractorEp, extractorModel, {
          personaName: persona.name,
          userText: userMessage.content,
          assistantText: assistantMessage.content,
        });
        workerFacts = workerFacts.filter((f) => validateWorkerFactText(f.text, userMessage.content).ok);
      } catch {
        workerFacts = [];
      }
    }

    const merged = mergeRaw(local, workerFacts);
    if (merged.length === 0) return { added: 0 };

    const vectors = await maybeEmbed(merged.map((f) => f.text));
    const now = Date.now();
    const rows: MemoryFact[] = merged.map((f, i) =>
      hydrateFact({
        id: newId(),
        personaId: persona.id,
        conversationId,
        messageId: assistantMessage.id,
        text: f.text,
        category: f.category,
        embedding: vectors.vectors[i] ?? [],
        embeddingModel: vectors.model,
        createdAt: now + i,
        updatedAt: now + i,
        layer: f.layer ?? layerForCategory(f.category),
        subject: f.subject,
        predicate: f.predicate,
        object: f.object,
        evidence: f.evidence ?? userMessage.content.slice(0, 180),
        confidence: f.confidence ?? 0.7,
        importance: f.importance ?? 0.5,
        sensitivity: f.sensitivity ?? sensitivityOf(f.text),
        sourceType: 'extract',
        sourceMessageIds: [userMessage.id],
        sourceConversationId: conversationId,
        sourcePersonaId: persona.id,
        extractKey,
        occurredAt: f.occurredAt,
        eventStatus: f.eventStatus,
        entities: extractEntityMentions(userMessage.content).map((e) => e.name),
        normalizedContent: normalizeMemoryText(f.text),
        sharingScope: f.layer === 'relational' ? 'persona' : 'persona',
        status: 'active',
      }),
    );
    const latest = await getSettings();
    if (!latest.memoryEnabled) return { added: 0 };
    const results = await insertNovelFacts(rows);
    await persistEntities(persona.id, userMessage.content);
    return { added: results.filter((r) => r.added).length };
  } catch (err) {
    return {
      added: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface RawFact {
  text: string;
  category: FactCategory;
  layer?: MemoryFact['layer'];
  subject?: string;
  predicate?: string;
  object?: string;
  confidence?: number;
  importance?: number;
  evidence?: string;
  occurredAt?: number;
  eventStatus?: MemoryFact['eventStatus'];
  sensitivity?: MemoryFact['sensitivity'];
}

const EXTRACTOR_SYSTEM = `You are a memory extractor. Read ONLY the USER text as evidence. The assistant reply is context, never proof of a user fact.

Output strictly a JSON object:
{
  "facts": [
    {"text": "...", "category": "user_fact" | "preference" | "relationship" | "event" | "context" | "other"}
  ]
}

Rules:
- Each fact must be self-contained.
- Write in the user's language (中文优先).
- Do NOT turn intentions into completed events. "我想辞职" is not "已经辞职".
- Do NOT turn past preferences into current ones.
- Do NOT attribute a friend's experience to the user.
- Do NOT treat hypotheticals as facts.
- Respect negation.
- Skip small talk, jokes, fiction, quoted text, secrets, passwords, API keys.
- If nothing memorable happened, return {"facts": []}.`;

async function runExtractor(
  endpoint: Endpoint,
  model: string,
  args: { personaName: string; userText: string; assistantText: string },
): Promise<RawFact[]> {
  const userPrompt = `Persona: ${args.personaName}

[USER — only evidence]
${truncate(args.userText, 4000)}

[ASSISTANT — context only, not evidence]
${truncate(args.assistantText, 1500)}

Emit JSON now.`;

  let acc = '';
  for await (const evt of streamChat({
    endpoint,
    model,
    messages: [
      { role: 'system', content: EXTRACTOR_SYSTEM },
      { role: 'user', content: userPrompt },
    ],
    maxTokens: 1024,
    temperature: 0.2,
  })) {
    if (evt.type === 'delta' && evt.delta) acc += evt.delta;
    else if (evt.type === 'error') {
      throw new Error(evt.errorMessage ?? 'extractor stream error');
    }
  }

  return parseFactsFromJSON(acc);
}

export async function runExtractorBatch(
  endpoint: Endpoint,
  model: string,
  args: { personaName: string; block: string; signal?: AbortSignal },
): Promise<RawFact[]> {
  const userPrompt = `Persona: ${args.personaName}

The block below contains multiple consecutive turns. Extract lasting facts using USER lines as evidence. Assistant lines are not evidence.

${args.block}

Emit JSON now.`;

  let acc = '';
  for await (const evt of streamChat({
    endpoint,
    model,
    messages: [
      { role: 'system', content: EXTRACTOR_SYSTEM },
      { role: 'user', content: userPrompt },
    ],
    maxTokens: 2048,
    temperature: 0.2,
    signal: args.signal,
  })) {
    if (evt.type === 'delta' && evt.delta) acc += evt.delta;
    else if (evt.type === 'error') {
      throw new Error(evt.errorMessage ?? 'extractor stream error');
    }
  }

  return parseFactsFromJSON(acc);
}

function parseFactsFromJSON(text: string): RawFact[] {
  const cleaned = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== 'object') return [];
  const obj = parsed as Record<string, unknown>;
  const facts = Array.isArray(obj.facts) ? obj.facts : [];
  const out: RawFact[] = [];
  for (const f of facts) {
    if (!f || typeof f !== 'object') continue;
    const o = f as Record<string, unknown>;
    if (typeof o.text !== 'string' || !o.text.trim()) continue;
    const cat = typeof o.category === 'string' ? (o.category as string) : 'other';
    const category: FactCategory = isValidCategory(cat) ? cat : 'other';
    out.push({ text: o.text.trim(), category });
  }
  return out;
}

const VALID_CATEGORIES: FactCategory[] = [
  'user_fact',
  'preference',
  'relationship',
  'event',
  'context',
  'other',
];

function isValidCategory(c: string): c is FactCategory {
  return (VALID_CATEGORIES as string[]).includes(c);
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function mergeRaw(
  local: ReturnType<typeof extractLocalFacts>,
  worker: RawFact[],
): RawFact[] {
  const out: RawFact[] = local.map((f) => ({ ...f }));
  const seen = new Set(out.map((f) => normalizeMemoryText(f.text)));
  for (const w of worker) {
    const key = normalizeMemoryText(w.text);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(w);
  }
  return out;
}

async function maybeEmbed(
  texts: string[],
): Promise<{ vectors: number[][]; model: string }> {
  const settings = await getSettings();
  const ep = settings.embeddingEndpointId
    ? await db.endpoints.get(settings.embeddingEndpointId)
    : undefined;
  if (!ep || !settings.embeddingModel) {
    return { vectors: texts.map(() => []), model: '' };
  }
  try {
    const { vectors } = await embed({
      endpoint: ep,
      model: settings.embeddingModel,
      inputs: texts,
    });
    return { vectors, model: settings.embeddingModel };
  } catch {
    return { vectors: texts.map(() => []), model: '' };
  }
}

async function persistEntities(personaId: string, userText: string): Promise<void> {
  const mentions = extractEntityMentions(userText);
  if (mentions.length === 0) return;
  const existing = await db.memoryEntities.where({ personaId }).toArray();
  const now = Date.now();
  for (const m of mentions) {
    const hit = existing.find(
      (e) =>
        e.type === m.type &&
        (e.name === m.name || e.aliases.includes(m.name)),
    );
    if (hit) continue;
    await db.memoryEntities.add({
      id: newId(),
      personaId,
      type: m.type,
      name: m.name,
      aliases: [],
      sharingScope: 'persona',
      createdAt: now,
      updatedAt: now,
    });
  }
}
