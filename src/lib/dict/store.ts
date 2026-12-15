import { db } from '../../db';
import { createBook, deleteBook } from '../books';
import { copyArrayBuffer, stripTags, utf8 } from './bytes.ts';
import { getSession, putSession } from './cache.ts';
import { parseAllDictionaryParts, uploadName } from './container.ts';
import { MAX_DICTIONARY_BYTES } from './limits.ts';
import { openStored, type OpenDictionary } from './record.ts';
import type { DictResources, ParsedDict } from './types.ts';
import type { Book } from '../../types';

export { MAX_DICTIONARY_BYTES };

function copyU32(values: Uint32Array): ArrayBuffer {
  const view = new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
  return copyArrayBuffer(view);
}

function bufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
}

function encodeKeys(keys: string[]): ArrayBuffer {
  const joined = keys.map((key) => key.replaceAll('\0', '')).join('\0');
  return bufferOf(utf8(keys.length ? `${joined}\0` : ''));
}

export function decodeKeys(buffer: ArrayBuffer): string[] {
  const bytes = new Uint8Array(buffer);
  const out: string[] = [];
  let start = 0;
  const decoder = new TextDecoder();
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] !== 0) continue;
    out.push(decoder.decode(bytes.subarray(start, i)));
    start = i + 1;
  }
  return out;
}

function asU32(value: ArrayBuffer | Uint32Array | Uint8Array): Uint32Array {
  if (value instanceof Uint32Array) return value;
  if (value instanceof Uint8Array) {
    return new Uint32Array(
      value.buffer,
      value.byteOffset,
      Math.floor(value.byteLength / 4),
    );
  }
  return new Uint32Array(value);
}

function typedBuffer(values: Uint16Array): ArrayBuffer {
  return copyArrayBuffer(
    new Uint8Array(values.buffer, values.byteOffset, values.byteLength),
  );
}

function resourceFields(resources: DictResources | undefined) {
  if (!resources) return {};
  return {
    resourceEncoding: resources.encoding,
    resourceKeys: encodeKeys(resources.keys),
    resourceOffsets: copyU32(resources.offsets),
    resourceSizes: copyU32(resources.sizes),
    resourceBlocks: resources.blocks,
    resourceBody: resources.body,
  };
}

function dictzipFrom(row: {
  dictzipChunkLength?: number;
  dictzipDataOffset?: number;
  dictzipChunkSizes?: ArrayBuffer;
}): ParsedDict['dictzip'] {
  if (
    !row.dictzipChunkLength ||
    row.dictzipDataOffset === undefined ||
    !row.dictzipChunkSizes ||
    row.dictzipChunkSizes.byteLength % 2 !== 0
  ) {
    return undefined;
  }
  return {
    chunkLength: row.dictzipChunkLength,
    dataOffset: row.dictzipDataOffset,
    chunkSizes: new Uint16Array(row.dictzipChunkSizes.slice(0)),
  };
}

function resourcesFrom(row: {
  resourceEncoding?: string;
  resourceKeys?: ArrayBuffer;
  resourceOffsets?: ArrayBuffer | Uint32Array | Uint8Array;
  resourceSizes?: ArrayBuffer | Uint32Array | Uint8Array;
  resourceBlocks?: DictResources['blocks'];
  resourceBody?: Blob;
}): DictResources | undefined {
  if (!row.resourceBody || !row.resourceKeys || !row.resourceOffsets || !row.resourceSizes) {
    return undefined;
  }
  return {
    encoding: row.resourceEncoding || 'utf-8',
    keys: decodeKeys(row.resourceKeys),
    offsets: asU32(row.resourceOffsets),
    sizes: asU32(row.resourceSizes),
    blocks: row.resourceBlocks ?? [],
    body: row.resourceBody,
  };
}

export async function prepareDictionary(files: File[]): Promise<ParsedDict[]> {
  if (files.length === 0) throw new Error('没有选中词典文件');
  return parseAllDictionaryParts(
    files.map((file) => ({
      name: uploadName(file),
      blob: file,
    })),
  );
}

export async function createDictionaryBook(input: {
  title: string;
  author?: string;
  parsed: ParsedDict;
}): Promise<Book> {
  const blurb = stripTags(input.parsed.description).slice(0, 4000);
  const book = await createBook({
    title: input.title.trim() || input.parsed.title || '未命名词典',
    author: input.author,
    content: blurb || `电子词典 · ${input.parsed.keys.length} 条`,
    format: 'dict',
    entryCount: input.parsed.keys.length,
    dictSource: input.parsed.source,
  });
  try {
    await db.dictionaries.add({
      bookId: book.id,
      source: input.parsed.source,
      encoding: input.parsed.encoding,
      textFormat: input.parsed.textFormat,
      sameType: input.parsed.sameType,
      keys: encodeKeys(input.parsed.keys),
      offsets: copyU32(input.parsed.offsets),
      sizes: copyU32(input.parsed.sizes),
      blocks: input.parsed.blocks,
      body: input.parsed.body,
      entryCount: input.parsed.keys.length,
      dictzipChunkLength: input.parsed.dictzip?.chunkLength,
      dictzipDataOffset: input.parsed.dictzip?.dataOffset,
      dictzipChunkSizes: input.parsed.dictzip
        ? typedBuffer(input.parsed.dictzip.chunkSizes)
        : undefined,
      ...resourceFields(input.parsed.resources),
      stylesheet: input.parsed.stylesheet,
    });
  } catch (err) {
    await deleteBook(book.id);
    throw err;
  }
  return book;
}

export async function openDictionary(bookId: string): Promise<OpenDictionary | null> {
  const cached = getSession(bookId);
  if (cached) return cached;
  const row = await db.dictionaries.get(bookId);
  if (!row) return null;
  const opened = openStored({
    bookId,
    body: row.body,
    parsed: {
      source: row.source,
      encoding: row.encoding,
      textFormat: row.textFormat,
      sameType: row.sameType,
      keys: decodeKeys(row.keys),
      offsets: asU32(row.offsets),
      sizes: asU32(row.sizes),
      blocks: row.blocks,
      dictzip: dictzipFrom(row),
      resources: resourcesFrom(row),
      stylesheet: row.stylesheet,
    },
  });
  putSession(bookId, opened);
  return opened;
}
