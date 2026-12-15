import { concatBytes, copyArrayBuffer, readBlob, type ByteSource } from './bytes.ts';
import type { DictzipIndex } from './types.ts';

/**
 * StarDict `.dict.dz` is gzip plus a random-access extra field, so a definition
 * can be inflated without unpacking the whole dictionary.
 */
export type { DictzipIndex };

export function parseDictzipHeader(header: Uint8Array): DictzipIndex | null {
  if (header.length < 12 || header[0] !== 0x1f || header[1] !== 0x8b || header[2] !== 8) {
    return null;
  }
  const flags = header[3] ?? 0;
  if ((flags & 0x04) === 0) return null;
  const xlen = (header[10] ?? 0) | ((header[11] ?? 0) << 8);
  let pos = 12;
  const extraEnd = pos + xlen;
  if (extraEnd > header.length) return null;
  let found: DictzipIndex | null = null;
  while (pos + 4 <= extraEnd) {
    const si1 = header[pos] ?? 0;
    const si2 = header[pos + 1] ?? 0;
    const len = (header[pos + 2] ?? 0) | ((header[pos + 3] ?? 0) << 8);
    pos += 4;
    if (pos + len > extraEnd) return null;
    if (si1 === 0x52 && si2 === 0x41 && len >= 6) {
      const ver = (header[pos] ?? 0) | ((header[pos + 1] ?? 0) << 8);
      const chunkLength = (header[pos + 2] ?? 0) | ((header[pos + 3] ?? 0) << 8);
      const count = (header[pos + 4] ?? 0) | ((header[pos + 5] ?? 0) << 8);
      if (ver !== 1 || chunkLength === 0 || 6 + count * 2 > len) return null;
      const chunkSizes = new Uint16Array(count);
      for (let i = 0; i < count; i++) {
        const at = pos + 6 + i * 2;
        chunkSizes[i] = (header[at] ?? 0) | ((header[at + 1] ?? 0) << 8);
      }
      found = { chunkLength, dataOffset: 0, chunkSizes };
    }
    pos += len;
  }
  if (!found) return null;
  pos = extraEnd;
  if ((flags & 0x08) !== 0) pos = skipCString(header, pos);
  if ((flags & 0x10) !== 0) pos = skipCString(header, pos);
  if ((flags & 0x02) !== 0) pos += 2;
  if (pos <= 0 || pos > header.length) return null;
  found.dataOffset = pos;
  return found;
}

function skipCString(header: Uint8Array, pos: number): number {
  while (pos < header.length && header[pos] !== 0) pos += 1;
  return pos < header.length ? pos + 1 : -1;
}

export async function readDictzipIndex(blob: Blob): Promise<DictzipIndex | null> {
  const probe = await readBlob(blob, 0, Math.min(blob.size, 12));
  if (probe.length < 12 || probe[0] !== 0x1f || probe[1] !== 0x8b || (probe[3] & 0x04) === 0) {
    return null;
  }
  const xlen = (probe[10] ?? 0) | ((probe[11] ?? 0) << 8);
  let need = Math.min(blob.size, 12 + xlen + 4096);
  let header = await readBlob(blob, 0, need);
  let parsed = parseDictzipHeader(header);
  while (!parsed && need < blob.size && need < 12 + xlen + 1024 * 1024) {
    need = Math.min(blob.size, need + 8192);
    header = await readBlob(blob, 0, need);
    parsed = parseDictzipHeader(header);
  }
  return parsed;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  try {
    const stream = new Blob([copyArrayBuffer(data)]).stream().pipeThrough(
      new DecompressionStream('deflate-raw'),
    );
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    throw new Error('dictzip 解压失败');
  }
}

function chunkStarts(index: DictzipIndex): number[] {
  const starts: number[] = [];
  let cursor = index.dataOffset;
  for (const size of index.chunkSizes) {
    starts.push(cursor);
    cursor += size;
  }
  return starts;
}

async function inflateChunk(
  blob: Blob,
  index: DictzipIndex,
  starts: number[],
  chunk: number,
): Promise<Uint8Array> {
  const size = index.chunkSizes[chunk] ?? 0;
  const start = starts[chunk];
  if (size <= 0 || start === undefined) throw new Error('词典压缩块损坏');
  return inflateRaw(await readBlob(blob, start, start + size));
}

export async function inflateDictzip(blob: Blob, index: DictzipIndex): Promise<Uint8Array> {
  const starts = chunkStarts(index);
  const parts: Uint8Array[] = [];
  let total = 0;
  for (let i = 0; i < index.chunkSizes.length; i++) {
    const chunk = await inflateChunk(blob, index, starts, i);
    total += chunk.length;
    if (total > 256 * 1024 * 1024) throw new Error('解压后的索引超过 256 MB');
    parts.push(chunk);
  }
  return concatBytes(parts);
}

export function dictzipSource(blob: Blob, index: DictzipIndex): ByteSource {
  const starts = chunkStarts(index);
  const cache = new Map<number, Uint8Array>();
  const order: number[] = [];
  async function cached(chunk: number): Promise<Uint8Array> {
    const hit = cache.get(chunk);
    if (hit) return hit;
    const data = await inflateChunk(blob, index, starts, chunk);
    cache.set(chunk, data);
    order.push(chunk);
    if (order.length > 4) {
      const oldest = order.shift();
      if (oldest !== undefined) cache.delete(oldest);
    }
    return data;
  }
  return {
    async slice(start, end) {
      if (end < start || start < 0) throw new Error('释义超出词典正文');
      const out = new Uint8Array(end - start);
      let pos = start;
      while (pos < end) {
        const chunk = Math.floor(pos / index.chunkLength);
        if (chunk < 0 || chunk >= index.chunkSizes.length) {
          throw new Error('释义超出词典正文');
        }
        const data = await cached(chunk);
        const inner = pos - chunk * index.chunkLength;
        if (inner >= data.length) throw new Error('释义超出词典正文');
        const take = Math.min(end - pos, data.length - inner);
        out.set(data.subarray(inner, inner + take), pos - start);
        pos += take;
      }
      return out;
    },
  };
}
