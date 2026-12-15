import { concatBytes, copyArrayBuffer, readU32, utf8 } from './dict/bytes.ts';
import type { ParsedDict } from './dict/types.ts';
import { assertBookContentSize } from './storage-guards.ts';
import type { TocEntry } from '../types';

/**
 * Unencrypted Mobipocket. `.mobi`, `.prc`, and `.azw` are the same Palm
 * database. A file full of `<idx:entry>` headwords opens as a dictionary;
 * anything else becomes a markdown book. DRM is refused.
 */

const MAX_RAW_BYTES = 256 * 1024 * 1024;
const MAX_RECORD_BYTES = 4 * 1024 * 1024;
const MAX_HEADWORDS = 2_000_000;
const HUFF_MAGIC = 17480;

export interface ParsedMobiBook {
  kind: 'book';
  title: string;
  author?: string;
  content: string;
  format: 'md';
  toc: TocEntry[];
}

export interface ParsedMobiDict {
  kind: 'dict';
  author?: string;
  dict: ParsedDict;
}

export function parseMobi(data: Uint8Array, filename = 'book.mobi'): ParsedMobiBook | ParsedMobiDict {
  const records = readRecords(data);
  if (records.length === 0) throw new Error('这本 MOBI/PRC 是空的');
  const header = readHeader(records[0] ?? new Uint8Array(), pdbName(data));
  if (header.encryption !== 0) {
    throw new Error('这本有加密（Kindle DRM），打不开。请先使用没有加密的文件。');
  }
  const raw = decompressText(records, header);
  if (raw.length === 0) throw new Error('这本里面没有正文');
  const encoding = header.encoding;
  const text = decodeMobiText(raw, encoding);
  const title = header.title || stem(filename);
  const entries = text.includes('idx:entry') ? extractEntries(text) : [];
  if (entries.length > 0) {
    return { kind: 'dict', author: header.author, dict: packDictionary(entries, title, header.description) };
  }
  const content = htmlToMarkdown(text);
  if (!content.trim()) throw new Error('这本里面没有可阅读的正文');
  assertBookContentSize(content);
  return {
    kind: 'book',
    title,
    author: header.author,
    content,
    format: 'md',
    toc: tocFromMarkdown(content),
  };
}

interface Header {
  compression: number;
  encryption: number;
  textCount: number;
  textStart: number;
  encoding: 'utf-8' | 'windows-1252';
  extraFlags: number;
  huffIndex: number;
  huffCount: number;
  title: string;
  author?: string;
  description: string;
}

function readHeader(record: Uint8Array, fallbackTitle: string): Header {
  if (record.length < 16) throw new Error('这本 MOBI/PRC 的文件头不完整');
  const compression = readU16(record, 0);
  if (compression !== 1 && compression !== 2 && compression !== HUFF_MAGIC) {
    throw new Error('认不出这本 MOBI/PRC 的压缩方式');
  }
  const textCount = readU16(record, 8);
  const mobi = ascii(record, 16, 4) === 'MOBI';
  const encodingCode = mobi && record.length >= 32 ? readU32(record, 28) : 65001;
  const headerLength = mobi && record.length >= 24 ? readU32(record, 20) : 0;
  const headerEnd = 16 + headerLength;
  const extraFlags =
    mobi && headerLength >= 228 && record.length >= 244 ? readU32(record, 240) : 0;
  const textStart =
    mobi && headerLength >= 180 && record.length >= 194 ? readU16(record, 192) : 1;
  const huffIndex = mobi && record.length >= 116 ? readU32(record, 112) : 0;
  const huffCount = mobi && record.length >= 120 ? readU32(record, 116) : 0;
  const exthFlag = mobi && record.length >= 132 ? readU32(record, 128) : 0;
  const exth = exthFlag & 0x40 ? readExth(record, headerEnd) : new Map<number, Uint8Array[]>();
  const encoding = encodingCode === 1252 ? 'windows-1252' : 'utf-8';
  const fullName = mobi ? readFullName(record, encoding) : '';
  const updated = exthText(exth, 503, encoding);
  const title = (updated && !/^\d+$/.test(updated) ? updated : fullName) || fallbackTitle;
  return {
    compression,
    encryption: mobi ? readU16(record, 12) : 0,
    textCount,
    textStart: textStart > 0 ? textStart : 1,
    encoding,
    extraFlags,
    huffIndex,
    huffCount,
    title: title.trim() || fallbackTitle,
    author: exthText(exth, 100, encoding) || undefined,
    description: exthText(exth, 103, encoding),
  };
}

function decompressText(records: Uint8Array[], header: Header): Uint8Array {
  const start = header.textStart;
  const end = Math.min(records.length, start + header.textCount);
  if (end <= start) throw new Error('这本里面没有正文');
  let huff: Huffdic | null = null;
  if (header.compression === HUFF_MAGIC) {
    huff = loadHuff(records, header.huffIndex, header.huffCount);
  }
  const parts: Uint8Array[] = [];
  let total = 0;
  for (let i = start; i < end; i++) {
    const body = stripTrailers(records[i] ?? new Uint8Array(), header.extraFlags);
    const plain =
      header.compression === 1
        ? body
        : header.compression === 2
          ? decompressPalmdoc(body)
          : huff
            ? huff.decompress(body)
            : null;
    if (!plain) throw new Error('这本用了 Huff/CDIC 压缩，但找不到码表');
    total += plain.length;
    if (total > MAX_RAW_BYTES) {
      throw new Error('这本解压后超过 256 MB，打不开。词典请改用 MDX 或 StarDict。');
    }
    parts.push(plain);
  }
  return concatBytes(parts);
}

export function decompressPalmdoc(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < data.length) {
    if (out.length > MAX_RECORD_BYTES) throw new Error('正文解压超出单块上限');
    const byte = data[i] ?? 0;
    i += 1;
    if (byte === 0 || (byte >= 0x09 && byte <= 0x7f)) {
      out.push(byte);
      continue;
    }
    if (byte <= 0x08) {
      const end = i + byte;
      if (end > data.length) throw new Error('正文解压失败');
      for (; i < end; i++) out.push(data[i] ?? 0);
      continue;
    }
    if (byte >= 0x80 && byte <= 0xbf) {
      if (i >= data.length) throw new Error('正文解压失败');
      const next = data[i] ?? 0;
      i += 1;
      const distance = ((byte & 0x3f) << 5) | (next >> 3);
      const length = (next & 0x07) + 3;
      if (distance < 1 || distance > out.length) throw new Error('正文解压失败');
      const from = out.length - distance;
      for (let n = 0; n < length; n++) out.push(out[from + (n % distance)] ?? 0);
      continue;
    }
    out.push(0x20, byte ^ 0x80);
  }
  return Uint8Array.from(out);
}

function stripTrailers(record: Uint8Array, flags: number): Uint8Array {
  if (!flags) return record;
  let end = record.length;
  for (let bit = 15; bit >= 1; bit -= 1) {
    if ((flags & (1 << bit)) === 0 || end === 0) continue;
    const size = trailingEntrySize(record.subarray(0, end));
    if (size <= 0 || size > end) break;
    end -= size;
  }
  if ((flags & 1) !== 0 && end > 0) {
    end -= Math.min(end, (record[end - 1] & 3) + 1);
  }
  return record.subarray(0, end);
}

function trailingEntrySize(data: Uint8Array): number {
  let result = 0;
  let bitpos = 0;
  let i = data.length;
  while (i > 0 && bitpos < 28) {
    i -= 1;
    const v = data[i] ?? 0;
    result |= (v & 0x7f) << bitpos;
    bitpos += 7;
    if (v & 0x80) break;
  }
  return result;
}

interface DictEntry {
  keys: string[];
  html: string;
}

function extractEntries(html: string): DictEntry[] {
  const entries: DictEntry[] = [];
  const lower = html.toLowerCase();
  let cursor = 0;
  while (entries.length < MAX_HEADWORDS) {
    const at = lower.indexOf('<idx:entry', cursor);
    if (at < 0) break;
    const openEnd = lower.indexOf('>', at);
    if (openEnd < 0) break;
    const close = lower.indexOf('</idx:entry>', openEnd);
    if (close < 0) break;
    const inner = html.slice(openEnd + 1, close);
    const keys = orthKeys(inner);
    if (keys.length > 0) {
      entries.push({ keys, html: stripIdx(inner) || keys[0] || '' });
    }
    cursor = close + '</idx:entry>'.length;
  }
  return entries;
}

function orthKeys(inner: string): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  const push = (value: string) => {
    const cleaned = decodeEntities(value).replace(/\s+/g, ' ').trim();
    if (!cleaned || cleaned.length > 200 || seen.has(cleaned)) return;
    seen.add(cleaned);
    keys.push(cleaned);
  };
  const orthRe = /<idx:orth\b([^>]*)>([\s\S]*?)<\/idx:orth>/gi;
  let orth: RegExpExecArray | null;
  while ((orth = orthRe.exec(inner))) {
    push(attr(orth[1] ?? '', 'value') || (orth[2] ?? '').replace(/<[^>]+>/g, ''));
    const inflRe = /<idx:iform\b([^>]*)\/?>/gi;
    let infl: RegExpExecArray | null;
    const body = orth[2] ?? '';
    while ((infl = inflRe.exec(body))) push(attr(infl[1] ?? '', 'value'));
  }
  return keys;
}

function stripIdx(html: string): string {
  return html
    .replace(/<idx:infl\b[\s\S]*?<\/idx:infl>/gi, '')
    .replace(/<idx:orth\b[\s\S]*?<\/idx:orth>/gi, '')
    .replace(/<\/?idx:[^>]*>/gi, '')
    .trim();
}

function packDictionary(entries: DictEntry[], title: string, description: string): ParsedDict {
  const keys: string[] = [];
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  const sizes: number[] = [];
  let cursor = 0;
  for (const entry of entries) {
    const bytes = utf8(entry.html);
    for (const key of entry.keys) {
      if (keys.length >= MAX_HEADWORDS) break;
      keys.push(key);
      offsets.push(cursor);
      sizes.push(bytes.length);
    }
    chunks.push(bytes);
    cursor += bytes.length;
    if (keys.length >= MAX_HEADWORDS) break;
  }
  return {
    source: 'mobi',
    title,
    description,
    encoding: 'utf-8',
    textFormat: 'html',
    keys,
    offsets: Uint32Array.from(offsets),
    sizes: Uint32Array.from(sizes),
    blocks: [],
    body: new Blob([copyArrayBuffer(concatBytes(chunks))]),
  };
}

function htmlToMarkdown(xhtml: string): string {
  const body = xhtml.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] ?? xhtml;
  let src = body
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<img\b[^>]*>/gi, '');
  src = src
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, '\n\n# $1\n\n')
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, '\n\n## $1\n\n')
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, '\n\n### $1\n\n')
    .replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, '\n\n#### $1\n\n')
    .replace(/<h5[^>]*>([\s\S]*?)<\/h5>/gi, '\n\n##### $1\n\n')
    .replace(/<h6[^>]*>([\s\S]*?)<\/h6>/gi, '\n\n###### $1\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<p[^>]*>/gi, '')
    .replace(/<\/(?:div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, '*$1*')
    .replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, '**$1**');
  src = decodeEntities(src.replace(/<[^>]+>/g, ''));
  return src.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function tocFromMarkdown(content: string): TocEntry[] {
  const toc: TocEntry[] = [];
  const re = /^(#{1,3})[ \t]+(.+)$/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content))) {
    const title = (match[2] ?? '').trim();
    if (!title) continue;
    toc.push({ title, position: match.index, level: (match[1] ?? '#').length });
  }
  return toc;
}

interface Huffdic {
  dict1: { codelen: number; term: boolean; maxcode: bigint }[];
  mincode: bigint[];
  maxcode: bigint[];
  phrases: { plain: boolean; data: Uint8Array }[];
  decompress(record: Uint8Array): Uint8Array;
}

function loadHuff(records: Uint8Array[], index: number, count: number): Huffdic {
  if (count < 2 || index <= 0 || index + count > records.length) {
    throw new Error('这本用了 Huff/CDIC 压缩，但码表不完整');
  }
  const huff = records[index] ?? new Uint8Array();
  if (ascii(huff, 0, 4) !== 'HUFF' || huff.length < 24) {
    throw new Error('这本用了 Huff/CDIC 压缩，但码表不完整');
  }
  const off1 = readU32(huff, 8);
  const off2 = readU32(huff, 12);
  if (off1 + 256 * 4 > huff.length || off2 + 64 * 4 > huff.length) {
    throw new Error('Huff 码表被截断了');
  }
  const dict1 = [];
  for (let i = 0; i < 256; i++) {
    const v = readU32(huff, off1 + i * 4);
    const codelen = v & 0x1f;
    const term = (v & 0x80) !== 0;
    if (codelen === 0 || (codelen <= 8 && !term)) throw new Error('Huff 码表无效');
    const maxcode = ((BigInt(v >>> 8) + 1n) << BigInt(32 - codelen)) - 1n;
    dict1.push({ codelen, term, maxcode });
  }
  const mincode = [0n];
  const maxcode = [(1n << 32n) - 1n];
  for (let len = 1; len <= 32; len++) {
    const lo = BigInt(readU32(huff, off2 + (len - 1) * 8));
    const hi = BigInt(readU32(huff, off2 + (len - 1) * 8 + 4));
    const shift = BigInt(32 - len);
    mincode.push(lo << shift);
    maxcode.push(((hi + 1n) << shift) - 1n);
  }
  const phrases: { plain: boolean; data: Uint8Array }[] = [];
  for (let r = 1; r < count; r++) pushCdic(records[index + r] ?? new Uint8Array(), phrases);
  const model: Huffdic = {
    dict1,
    mincode,
    maxcode,
    phrases,
    decompress(record) {
      return decodeHuff(model, record, 0);
    },
  };
  return model;
}

function pushCdic(cdic: Uint8Array, phrases: { plain: boolean; data: Uint8Array }[]) {
  if (ascii(cdic, 0, 4) !== 'CDIC' || cdic.length < 16) {
    throw new Error('CDIC 码表不完整');
  }
  const declared = readU32(cdic, 8);
  const bits = readU32(cdic, 12);
  if (bits > 16) throw new Error('CDIC 码表无效');
  const remaining = Math.max(0, declared - phrases.length);
  const n = Math.min(remaining, 1 << bits);
  if (16 + n * 2 > cdic.length) throw new Error('CDIC 码表被截断了');
  for (let i = 0; i < n; i++) {
    const off = readU16(cdic, 16 + i * 2);
    const lenAt = 16 + off;
    if (lenAt + 2 > cdic.length) throw new Error('CDIC 词条被截断了');
    const blen = readU16(cdic, lenAt);
    const start = lenAt + 2;
    const end = start + (blen & 0x7fff);
    if (end > cdic.length) throw new Error('CDIC 词条被截断了');
    phrases.push({
      plain: (blen & 0x8000) !== 0,
      data: cdic.subarray(start, end),
    });
  }
}

function decodeHuff(model: Huffdic, data: Uint8Array, depth: number): Uint8Array {
  if (depth > 8) throw new Error('Huff 词条嵌套太深');
  const buf = new Uint8Array(data.length + 12);
  buf.set(data);
  const out: number[] = [];
  let bitsleft = data.length * 8;
  let pos = 0;
  let n = 32;
  let window = readU64(buf, 0);
  while (bitsleft > 0) {
    if (n <= 0) {
      pos += 4;
      window = readU64(buf, pos);
      n += 32;
    }
    const code = (window >> BigInt(n)) & 0xffffffffn;
    const entry = model.dict1[Number(code >> 24n)];
    if (!entry) throw new Error('Huff 码表无效');
    let codelen = entry.codelen;
    let maxcode = entry.maxcode;
    if (!entry.term) {
      while (codelen <= 32 && code < (model.mincode[codelen] ?? 0n)) codelen += 1;
      if (codelen > 32) throw new Error('Huff 码表无效');
      maxcode = model.maxcode[codelen] ?? maxcode;
    }
    n -= codelen;
    bitsleft -= codelen;
    if (bitsleft < 0) break;
    if (code > maxcode) throw new Error('Huff 解码失败');
    const index = Number((maxcode - code) >> BigInt(32 - codelen));
    appendPhrase(model, index, out, depth);
    if (out.length > MAX_RECORD_BYTES) throw new Error('正文解压超出单块上限');
  }
  return Uint8Array.from(out);
}

function appendPhrase(model: Huffdic, index: number, out: number[], depth: number) {
  const phrase = model.phrases[index];
  if (!phrase) throw new Error('Huff 解码失败');
  if (phrase.plain) {
    for (const byte of phrase.data) out.push(byte);
    return;
  }
  const expanded = decodeHuff(model, phrase.data, depth + 1);
  phrase.plain = true;
  phrase.data = expanded;
  for (const byte of expanded) out.push(byte);
}

function readRecords(data: Uint8Array): Uint8Array[] {
  if (data.length < 78) throw new Error('这本 MOBI/PRC 的文件头不完整');
  const count = readU16(data, 76);
  if (count <= 0 || 78 + count * 8 > data.length) throw new Error('这本 MOBI/PRC 的记录表不完整');
  const offsets: number[] = [];
  for (let i = 0; i < count; i++) offsets.push(readU32(data, 78 + i * 8));
  return offsets.map((start, i) => {
    const end = i + 1 < offsets.length ? offsets[i + 1] ?? data.length : data.length;
    if (start > end || end > data.length) throw new Error('这本 MOBI/PRC 的记录越界了');
    return data.subarray(start, end);
  });
}

function readExth(record: Uint8Array, offset: number): Map<number, Uint8Array[]> {
  const out = new Map<number, Uint8Array[]>();
  if (ascii(record, offset, 4) !== 'EXTH' || offset + 12 > record.length) return out;
  const length = readU32(record, offset + 4);
  const count = readU32(record, offset + 8);
  let cursor = offset + 12;
  const end = Math.min(record.length, offset + length);
  for (let i = 0; i < count && cursor + 8 <= end; i++) {
    const type = readU32(record, cursor);
    const size = readU32(record, cursor + 4);
    if (size < 8 || cursor + size > record.length) break;
    const list = out.get(type) ?? [];
    list.push(record.subarray(cursor + 8, cursor + size));
    out.set(type, list);
    cursor += size;
  }
  return out;
}

function readFullName(record: Uint8Array, encoding: 'utf-8' | 'windows-1252'): string {
  if (record.length < 92) return '';
  const offset = readU32(record, 84);
  const length = readU32(record, 88);
  if (length === 0 || offset + length > record.length) return '';
  return decodeMobiText(record.subarray(offset, offset + length), encoding).replace(/\0/g, '').trim();
}

function exthText(exth: Map<number, Uint8Array[]>, type: number, encoding: 'utf-8' | 'windows-1252'): string {
  const bytes = exth.get(type)?.[0];
  if (!bytes) return '';
  return decodeMobiText(bytes, encoding).replace(/\0/g, '').trim();
}

function decodeMobiText(bytes: Uint8Array, encoding: 'utf-8' | 'windows-1252'): string {
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

function pdbName(data: Uint8Array): string {
  let end = 0;
  while (end < 32 && end < data.length && data[end] !== 0) end += 1;
  const bytes = data.subarray(0, end);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
  } catch {
    return decodeMobiText(bytes, 'windows-1252').trim();
  }
}

function readU16(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readU64(bytes: Uint8Array, offset: number): bigint {
  let value = 0n;
  for (let i = 0; i < 8; i++) value = (value << 8n) | BigInt(bytes[offset + i] ?? 0);
  return value;
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[offset + i] ?? 0);
  return out;
}

function attr(source: string, name: string): string {
  const match = new RegExp(String.raw`\b${name}\s*=\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(source);
  return match?.[1] ?? match?.[2] ?? '';
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_all, digits) => safeCodePoint(Number(digits)))
    .replace(/&#x([0-9a-f]+);/gi, (_all, hex) => safeCodePoint(parseInt(hex, 16)));
}

function safeCodePoint(value: number): string {
  if (!Number.isFinite(value) || value < 0 || value > 0x10ffff) return '';
  try {
    return String.fromCodePoint(value);
  } catch {
    return '';
  }
}

function stem(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? filename;
  return base.replace(/\.(mobi|prc|azw)$/i, '') || '未命名';
}
