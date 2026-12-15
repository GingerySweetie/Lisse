import { copyArrayBuffer, decodeText, inflateZlib, readBlob, readU32, readU64 } from './bytes.ts';
import { decompressLzo1x } from './lzo.ts';
import { dictionaryTooBigMessage, MAX_DICTIONARY_BYTES } from './limits.ts';
import { fastDecrypt, indexCipherKey } from './ripemd.ts';
import type { ParsedDict, RecordBlock } from './types.ts';

const MAX_ENTRIES = 2_000_000;

interface BlockMeta {
  compSize: number;
  decompSize: number;
}

class BlobReader {
  pos = 0;
  private blob: Blob;
  constructor(blob: Blob) {
    this.blob = blob;
  }

  private async read(n: number): Promise<Uint8Array> {
    if (this.pos + n > this.blob.size) throw new Error('词典文件不完整');
    const bytes = await readBlob(this.blob, this.pos, this.pos + n);
    this.pos += n;
    return bytes;
  }

  async u32(): Promise<number> {
    return readU32(await this.read(4), 0);
  }

  async num(wide: boolean): Promise<number> {
    if (!wide) return this.u32();
    return readU64(await this.read(8), 0);
  }

  async take(n: number): Promise<Uint8Array> {
    return this.read(n);
  }

  async skip(n: number) {
    if (this.pos + n > this.blob.size) throw new Error('词典文件不完整');
    this.pos += n;
  }
}

function decodeHeader(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return decodeText(bytes.subarray(2), 'utf-16le');
  }
  let zeros = 0;
  const sample = Math.min(bytes.length, 80);
  for (let i = 1; i < sample; i += 2) if (bytes[i] === 0) zeros++;
  if (zeros > sample / 4) return decodeText(bytes, 'utf-16le');
  return decodeText(bytes, 'utf-8');
}

function headerAttr(header: string, name: string): string | undefined {
  const match = header.match(new RegExp(`${name}="([^"]*)"`, 'i'));
  return match?.[1];
}

function encryptionFlags(value: string | undefined): number {
  if (!value) return 0;
  const folded = value.trim().toLowerCase();
  if (folded === '' || folded === 'no' || folded === '0') return 0;
  // Older MdxBuilder wrote Yes for the password-less index cipher.
  if (folded === 'yes') return 2;
  const parsed = Number(folded);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 3) return 0;
  return parsed;
}

export async function decodeCompressed(
  block: Uint8Array,
  decompSize: number,
  encryptIndex: boolean,
): Promise<Uint8Array> {
  if (block.length < 8) throw new Error('压缩块太短');
  const type = block[0];
  let payload = block.subarray(8);
  if (encryptIndex) {
    payload = fastDecrypt(payload, indexCipherKey(block.subarray(4, 8)));
  }
  if (type === 0) return payload;
  if (type === 2) return inflateZlib(payload);
  if (type === 1) {
    try {
      const raw = decompressLzo1x(payload);
      if (decompSize > 0 && raw.length > decompSize) return raw.subarray(0, decompSize);
      return raw;
    } catch {
      throw new Error('这本词典用了 LZO 压缩，解压失败');
    }
  }
  throw new Error(`不支持的压缩类型 ${type}`);
}

function readBlockNumber(data: Uint8Array, offset: number): number | null {
  try {
    return readU64(data, offset);
  } catch {
    return null;
  }
}

function walkV2(
  data: Uint8Array,
  unit: number,
  sizeIncludesNull: boolean,
): BlockMeta[] | null {
  const blocks: BlockMeta[] = [];
  let i = 0;
  while (i < data.length) {
    if (i + 8 + 2 > data.length) return null;
    i += 8;
    const firstUnits = (data[i] << 8) | data[i + 1];
    i += 2;
    const firstBytes = firstUnits * unit;
    if (i + firstBytes > data.length) return null;
    i += firstBytes;
    if (!sizeIncludesNull) {
      if (i + unit > data.length) return null;
      i += unit;
    }
    if (i + 2 > data.length) return null;
    const lastUnits = (data[i] << 8) | data[i + 1];
    i += 2;
    const lastBytes = lastUnits * unit;
    if (i + lastBytes > data.length) return null;
    i += lastBytes;
    if (!sizeIncludesNull) {
      if (i + unit > data.length) return null;
      i += unit;
    }
    if (i + 16 > data.length) return null;
    const compSize = readBlockNumber(data, i);
    i += 8;
    const decompSize = readBlockNumber(data, i);
    i += 8;
    if (compSize === null || decompSize === null) return null;
    if (compSize < 8 || decompSize <= 0) return null;
    blocks.push({ compSize, decompSize });
  }
  if (i !== data.length || blocks.length === 0) return null;
  return blocks;
}

function consumeV1Item(
  data: Uint8Array,
  i: number,
  withCount: boolean,
): { next: number; block: BlockMeta } | null {
  if (withCount) {
    if (i + 4 > data.length) return null;
    i += 4;
  }
  if (i >= data.length) return null;
  const firstSize = data[i];
  i += 1;
  if (i + firstSize + 1 > data.length) return null;
  i += firstSize;
  const lastSize = data[i];
  i += 1;
  if (i + lastSize + 8 > data.length) return null;
  i += lastSize;
  const compSize = readU32(data, i);
  i += 4;
  const decompSize = readU32(data, i);
  i += 4;
  if (compSize < 8 || decompSize <= 0 || firstSize === 0) return null;
  return { next: i, block: { compSize, decompSize } };
}

function walkV1(data: Uint8Array, withCount: boolean): BlockMeta[] | null {
  const blocks: BlockMeta[] = [];
  let i = 0;
  while (i < data.length) {
    const item = consumeV1Item(data, i, withCount);
    if (!item) return null;
    blocks.push(item.block);
    i = item.next;
  }
  if (blocks.length === 0) return null;
  return blocks;
}

function parseKeyIndex(data: Uint8Array, wide: boolean, encoding: string): BlockMeta[] {
  if (data.length === 0) return [];
  if (wide) {
    const unit = encoding === 'utf-16le' ? 2 : 1;
    return (
      walkV2(data, unit, false) ??
      walkV2(data, unit, true) ??
      failIndex()
    );
  }
  return walkV1(data, false) ?? walkV1(data, true) ?? failIndex();
}

function failIndex(): never {
  throw new Error('无法解析词头索引');
}

function parseKeyBlock(
  data: Uint8Array,
  encoding: string,
  wide: boolean,
): { key: string; offset: number }[] {
  const out: { key: string; offset: number }[] = [];
  const wideChar = encoding === 'utf-16le' || encoding === 'utf-16be';
  let i = 0;
  while (i < data.length) {
    const start = i;
    const width = wide ? 8 : 4;
    if (i + width > data.length) break;
    const offset = wide ? readU64(data, i) : readU32(data, i);
    i += width;
    let end = i;
    if (wideChar) {
      while (end + 1 < data.length && !(data[end] === 0 && data[end + 1] === 0)) {
        end += 2;
      }
    } else {
      while (end < data.length && data[end] !== 0) end++;
    }
    const key = decodeText(data.subarray(i, end), encoding).replaceAll('\0', '');
    i = end + (wideChar ? 2 : 1);
    if (i <= start) throw new Error('词头块解析卡住了');
    out.push({ key, offset });
    if (end >= data.length) break;
  }
  return out;
}

/**
 * Read an MDX dictionary (engine 1.2, 2.0, and 3.x with the 2.0 body).
 * Record text stays compressed; only the headword index is expanded.
 * The returned body is the original blob, so a large file is not copied.
 */
export async function parseMdx(bytes: Uint8Array): Promise<ParsedDict> {
  return parseMdxBlob(new Blob([copyArrayBuffer(bytes)]));
}

export async function parseMdxBlob(blob: Blob): Promise<ParsedDict> {
  if (blob.size < 16) throw new Error('不是有效的 MDX 文件');
  if (blob.size > MAX_DICTIONARY_BYTES) {
    throw new Error(dictionaryTooBigMessage('词典', blob.size));
  }
  const reader = new BlobReader(blob);
  const headerLen = await reader.u32();
  if (headerLen < 8 || headerLen > blob.size - 8) {
    throw new Error('不是有效的 MDX 文件');
  }
  const headerBytes = await reader.take(headerLen);
  await reader.skip(4);
  const header = decodeHeader(headerBytes);
  const version = Number.parseFloat(
    headerAttr(header, 'GeneratedByEngineVersion') ?? '2.0',
  );
  const encoding = (headerAttr(header, 'Encoding') ?? 'UTF-8').toUpperCase();
  const decoderEncoding =
    encoding.replace(/[^A-Z0-9]/g, '') === 'UTF16' ? 'utf-16le' : encoding;
  const textFormat =
    (headerAttr(header, 'Format') ?? 'Html').toLowerCase() === 'text'
      ? 'text'
      : 'html';
  const encrypted = encryptionFlags(headerAttr(header, 'Encrypted'));
  if (encrypted & 1) {
    throw new Error(
      '这本词典的词头区用注册码加密了，暂时打不开。可以换一本未加密的 MDX，或先在电脑上解密再导入。',
    );
  }
  const wide = !Number.isFinite(version) || version >= 2;
  const numBlocks = await reader.num(wide);
  const numEntries = await reader.num(wide);
  if (numEntries > MAX_ENTRIES) {
    throw new Error('这本词典的词条太多了（超过 200 万）');
  }
  if (wide) await reader.num(true);
  const keyIndexCompLen = await reader.num(wide);
  const keyBlocksLen = await reader.num(wide);
  if (wide) await reader.skip(4);
  const keyIndex = await decodeCompressed(
    await reader.take(keyIndexCompLen),
    0,
    (encrypted & 2) !== 0,
  );
  const normalizedEncoding =
    decoderEncoding.toLowerCase() === 'utf-16' ? 'utf-16le' : decoderEncoding.toLowerCase();
  const metas = parseKeyIndex(keyIndex, wide, normalizedEncoding);
  if (numBlocks > 0 && metas.length !== numBlocks) {
    throw new Error('词头索引的块数对不上');
  }
  const keyRegion = await reader.take(keyBlocksLen);
  let cursor = 0;
  const keys: string[] = [];
  const offsetList: number[] = [];
  for (const meta of metas) {
    if (cursor + meta.compSize > keyRegion.length) {
      throw new Error('词头块超出文件');
    }
    const raw = await decodeCompressed(
      keyRegion.subarray(cursor, cursor + meta.compSize),
      meta.decompSize,
      false,
    );
    cursor += meta.compSize;
    for (const entry of parseKeyBlock(raw, normalizedEncoding, wide)) {
      keys.push(entry.key);
      offsetList.push(entry.offset);
    }
  }
  if (keys.length === 0) throw new Error('这本词典里没有词条');

  const recordBlocks = await reader.num(wide);
  await reader.num(wide);
  const indexLen = await reader.num(wide);
  await reader.num(wide);
  const info = await reader.take(indexLen);
  const blocks: RecordBlock[] = [];
  let infoPos = 0;
  let fileOffset = reader.pos;
  let decompStart = 0;
  const numberWidth = wide ? 8 : 4;
  for (let i = 0; i < recordBlocks; i++) {
    if (infoPos + numberWidth * 2 > info.length) {
      throw new Error('释义块索引不完整');
    }
    const compSize = wide ? readU64(info, infoPos) : readU32(info, infoPos);
    infoPos += numberWidth;
    const decompSize = wide ? readU64(info, infoPos) : readU32(info, infoPos);
    infoPos += numberWidth;
    blocks.push({ fileOffset, compSize, decompSize, decompStart });
    fileOffset += compSize;
    decompStart += decompSize;
  }

  const offsets = new Uint32Array(keys.length);
  const sizes = new Uint32Array(keys.length);
  for (let i = 0; i < keys.length; i++) {
    const offset = offsetList[i] ?? 0;
    if (offset > 0xffffffff) throw new Error('这本词典太大了');
    const next = i + 1 < keys.length ? (offsetList[i + 1] ?? decompStart) : decompStart;
    if (next < offset) throw new Error('词条偏移不是递增的');
    offsets[i] = offset;
    sizes[i] = next - offset;
  }

  if (blocks.length === 0) throw new Error('词典里没有释义数据');

  return {
    source: 'mdx',
    title: headerAttr(header, 'Title')?.trim() || '未命名词典',
    description: headerAttr(header, 'Description') ?? '',
    encoding: normalizedEncoding,
    textFormat,
    keys,
    offsets,
    sizes,
    blocks,
    body: blob,
  };
}
