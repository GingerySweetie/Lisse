import {
  blobSource,
  copyArrayBuffer,
  decodeText,
  readU32,
  type ByteSource,
} from './bytes.ts';
import { buildNav } from './bands.ts';
import { dictzipSource } from './dictzip.ts';
import { playableMime, resourceKeyVariants } from './media.ts';
import { decodeCompressed } from './mdx.ts';
import type {
  DictEntryView,
  DictNav,
  DictResources,
  DictTextFormat,
  ParsedDict,
  RecordBlock,
} from './types.ts';

const STRING_TYPES = new Set(['m', 'l', 'g', 't', 'x', 'y', 'k', 'w', 'h', 'n', 'r']);
const MEDIA_TYPES = new Set(['W', 'P', 'X']);
const MAX_DEF_CHARS = 200_000;

interface ResourceSide {
  keys: string[];
  lookup: Map<string, number>;
  offsets: Uint32Array;
  sizes: Uint32Array;
  blocks: RecordBlock[];
  read: ByteSource;
  blockCache: Map<number, Uint8Array>;
}

interface SliceIndex {
  offsets: Uint32Array;
  sizes: Uint32Array;
  blocks: RecordBlock[];
  read: ByteSource;
  blockCache: Map<number, Uint8Array>;
}

export interface OpenDictionary extends DictNav {
  bookId: string;
  source: ParsedDict['source'];
  encoding: string;
  textFormat: DictTextFormat;
  sameType?: string;
  offsets: Uint32Array;
  sizes: Uint32Array;
  blocks: RecordBlock[];
  read: ByteSource;
  blockCache: Map<number, Uint8Array>;
  resources?: ResourceSide;
  stylesheet?: string;
}

function bodySource(body: Blob, dictzip: ParsedDict['dictzip']): ByteSource {
  return dictzip ? dictzipSource(body, dictzip) : blobSource(body);
}

function openResources(resources: DictResources): ResourceSide {
  const lookup = new Map<string, number>();
  resources.keys.forEach((key, index) => {
    for (const variant of resourceKeyVariants(key)) {
      if (!lookup.has(variant)) lookup.set(variant, index);
    }
  });
  return {
    keys: resources.keys,
    lookup,
    offsets: resources.offsets,
    sizes: resources.sizes,
    blocks: resources.blocks,
    read: blobSource(resources.body),
    blockCache: new Map(),
  };
}

export function openParsed(parsed: ParsedDict, bookId = 'memory'): OpenDictionary {
  return {
    bookId,
    ...buildNav(parsed.keys),
    source: parsed.source,
    encoding: parsed.encoding,
    textFormat: parsed.textFormat,
    sameType: parsed.sameType,
    offsets: parsed.offsets,
    sizes: parsed.sizes,
    blocks: parsed.blocks,
    read: bodySource(parsed.body, parsed.dictzip),
    blockCache: new Map(),
    resources: parsed.resources ? openResources(parsed.resources) : undefined,
    stylesheet: parsed.stylesheet,
  };
}

export function openStored(args: {
  bookId: string;
  parsed: Omit<ParsedDict, 'body' | 'title' | 'description'> & { keys: string[] };
  body: Blob;
}): OpenDictionary {
  return {
    bookId: args.bookId,
    ...buildNav(args.parsed.keys),
    source: args.parsed.source,
    encoding: args.parsed.encoding,
    textFormat: args.parsed.textFormat,
    sameType: args.parsed.sameType,
    offsets: args.parsed.offsets,
    sizes: args.parsed.sizes,
    blocks: args.parsed.blocks,
    read: bodySource(args.body, args.parsed.dictzip),
    blockCache: new Map(),
    resources: args.parsed.resources ? openResources(args.parsed.resources) : undefined,
    stylesheet: args.parsed.stylesheet,
  };
}

async function cachedBlock(index: SliceIndex, block: RecordBlock): Promise<Uint8Array> {
  const hit = index.blockCache.get(block.fileOffset);
  if (hit) return hit;
  const bytes = await index.read.slice(
    block.fileOffset,
    block.fileOffset + block.compSize,
  );
  const raw = await decodeCompressed(bytes, block.decompSize, false);
  index.blockCache.set(block.fileOffset, raw);
  if (index.blockCache.size > 4) {
    const oldest = index.blockCache.keys().next().value;
    if (oldest !== undefined) index.blockCache.delete(oldest);
  }
  return raw;
}

async function sliceRecord(index: SliceIndex, at: number): Promise<Uint8Array> {
  const offset = index.offsets[at] ?? 0;
  const size = index.sizes[at] ?? 0;
  if (size <= 0) return new Uint8Array();
  if (index.blocks.length === 0) return index.read.slice(offset, offset + size);
  const out = new Uint8Array(size);
  const end = offset + size;
  for (const block of index.blocks) {
    const blockEnd = block.decompStart + block.decompSize;
    if (blockEnd <= offset || block.decompStart >= end) continue;
    const data = await cachedBlock(index, block);
    const from = Math.max(offset, block.decompStart);
    const to = Math.min(end, blockEnd);
    out.set(data.subarray(from - block.decompStart, to - block.decompStart), from - offset);
  }
  return out;
}

function stripTrailingZero(bytes: Uint8Array): Uint8Array {
  if (bytes.length > 0 && bytes[bytes.length - 1] === 0) return bytes.subarray(0, -1);
  return bytes;
}

export async function loadResource(dict: OpenDictionary, ref: string): Promise<Blob | null> {
  const side = dict.resources;
  if (!side) return null;
  let at: number | undefined;
  for (const variant of resourceKeyVariants(ref)) {
    const hit = side.lookup.get(variant);
    if (hit !== undefined) {
      at = hit;
      break;
    }
  }
  if (at === undefined) return null;
  const bytes = stripTrailingZero(await sliceRecord(side, at));
  const mime = playableMime(ref) || playableMime(side.keys[at] ?? '');
  if (!mime) return null;
  return new Blob([copyArrayBuffer(bytes)], { type: mime });
}

function cap(text: string): string {
  if (text.length <= MAX_DEF_CHARS) return text;
  return `${text.slice(0, MAX_DEF_CHARS)}\n…（释义太长，只显示前面这部分）`;
}

function indexOfZero(bytes: Uint8Array, from: number): number {
  for (let i = from; i < bytes.length; i++) if (bytes[i] === 0) return i;
  return bytes.length;
}

function decodeStarDict(
  bytes: Uint8Array,
  sameType: string | undefined,
): { kind: 'html' | 'text'; body: string } {
  if (!sameType && bytes.length > 0) {
    const lead = String.fromCharCode(bytes[0] ?? 0);
    if (!STRING_TYPES.has(lead) && !MEDIA_TYPES.has(lead)) {
      return {
        kind: 'text',
        body: stripTrailingNuls(decodeText(bytes, 'utf-8')),
      };
    }
  }
  const fields: { type: string; text: string }[] = [];
  if (sameType) {
    let offset = 0;
    for (let i = 0; i < sameType.length && offset < bytes.length; i++) {
      const type = sameType[i] ?? 'm';
      const last = i === sameType.length - 1;
      if (MEDIA_TYPES.has(type)) {
        if (offset + 4 > bytes.length) break;
        const size = readU32(bytes, offset);
        offset += 4 + size;
        continue;
      }
      const end = last ? bytes.length : indexOfZero(bytes, offset);
      fields.push({
        type,
        text: stripTrailingNuls(decodeText(bytes.subarray(offset, end), 'utf-8')),
      });
      offset = last ? bytes.length : end + 1;
    }
  } else {
    let offset = 0;
    while (offset < bytes.length) {
      const type = String.fromCharCode(bytes[offset] ?? 0);
      offset += 1;
      if (MEDIA_TYPES.has(type)) {
        if (offset + 4 > bytes.length) break;
        const size = readU32(bytes, offset);
        offset += 4 + size;
        continue;
      }
      if (!STRING_TYPES.has(type)) break;
      const end = indexOfZero(bytes, offset);
      fields.push({
        type,
        text: decodeText(bytes.subarray(offset, end), 'utf-8'),
      });
      offset = end + 1;
    }
  }
  const htmlish = fields.some((field) => field.type === 'h');
  if (htmlish) {
    const body = fields
      .map((field) =>
        field.type === 'h'
          ? field.text
          : field.text
              .replace(/&/g, '&amp;')
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;'),
      )
      .filter(Boolean)
      .join('<br/>');
    return { kind: 'html', body };
  }
  return {
    kind: 'text',
    body: fields.map((field) => field.text).filter(Boolean).join('\n'),
  };
}

function decodeMdx(
  bytes: Uint8Array,
  encoding: string,
  textFormat: DictTextFormat,
): { kind: 'html' | 'text'; body: string } {
  const text = stripStyleIndex(stripTrailingNuls(decodeText(bytes, encoding)));
  return { kind: textFormat, body: text };
}

function stripTrailingNuls(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 0) end -= 1;
  return end === text.length ? text : text.slice(0, end);
}

function stripStyleIndex(text: string): string {
  const nul = text.indexOf('\0');
  if (nul <= 0) return text;
  if (!/^\d+$/.test(text.slice(0, nul))) return text;
  return text.slice(nul + 1);
}

export async function readEntries(
  dict: OpenDictionary,
  start: number,
  count: number,
): Promise<DictEntryView[]> {
  const from = Math.max(0, start);
  const to = Math.min(dict.keys.length, from + Math.max(0, count));
  const out: DictEntryView[] = [];
  for (let index = from; index < to; index++) {
    const bytes = await sliceRecord(dict, index);
    const decoded =
      dict.source === 'mobi' || dict.source === 'prc'
        ? { kind: dict.textFormat, body: decodeText(bytes, 'utf-8') }
        : dict.source === 'stardict'
          ? decodeStarDict(bytes, dict.sameType)
          : decodeMdx(bytes, dict.encoding, dict.textFormat);
    out.push({
      index,
      headword: dict.keys[index] ?? '',
      kind: decoded.kind,
      body: cap(decoded.body.trim()),
    });
  }
  return out;
}
