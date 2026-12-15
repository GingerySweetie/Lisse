import { concatBytes, copyArrayBuffer, inflateZlib, readBlob, readU32, utf8 } from './dict/bytes.ts';
import { readMobiDictionaryIndex, type IndexHit } from './mobi-index.ts';
import type { ParsedDict } from './dict/types.ts';
import { MAX_BOOK_CONTENT_CHARS } from './storage-guards.ts';
import type { TocEntry } from '../types';

/**
 * Unencrypted Palm databases. `.prc` and `.mobi` share this parser.
 * The container comes from the PDB type/creator together with record 0,
 * not from the filename and not from the type code BOOK by itself.
 * Mobipocket has creator MOBI or a MOBI header. eReader is PNRd/PPrs or
 * the eReader header magic. Anything else with a PalmDOC compression
 * header is PalmDOC. DRM is refused.
 */

const MAX_RECORD_BYTES = 4 * 1024 * 1024;
const MAX_HEADWORDS = 2_000_000;
const MAX_EREADER_BYTES = 64 * 1024 * 1024;
const HUFF_MAGIC = 17480;
const EREADER_MAGIC = 2560;

type MobiEncoding = 'utf-8' | 'windows-1252' | 'utf-16le' | 'utf-16be';
type Container = 'mobi' | 'palmdoc' | 'ereader';

export type PalmDetectedFormat = 'Mobipocket' | 'eReader' | 'PalmDOC';
export type PalmFailureStage = 'container' | 'decompress' | 'index' | 'entries';

export class PalmParseError extends Error {
  readonly stage: PalmFailureStage;
  /** Set once the container is known, including when a later stage fails. */
  readonly format?: PalmDetectedFormat;

  constructor(stage: PalmFailureStage, message: string, format?: PalmDetectedFormat) {
    super(message);
    this.name = 'PalmParseError';
    this.stage = stage;
    this.format = format;
  }
}

export function palmFailureStageLabel(stage: PalmFailureStage): string {
  if (stage === 'container') return '容器识别';
  if (stage === 'decompress') return '正文解压';
  if (stage === 'index') return '词典索引';
  return '词条提取';
}

export interface ParsedMobiBook {
  kind: 'book';
  title: string;
  author?: string;
  content: string;
  format: 'md';
  toc: TocEntry[];
  detected: PalmDetectedFormat;
}

export interface ParsedMobiDict {
  kind: 'dict';
  author?: string;
  dict: ParsedDict;
  detected: PalmDetectedFormat;
}

export interface MobiProgress {
  phase: string;
  done: number;
  total: number;
  /** Detected container. Kept separate from the filename the user picked. */
  format?: PalmDetectedFormat;
}

export async function parseMobi(
  data: Uint8Array,
  filename = 'book.mobi',
  onProgress?: (progress: MobiProgress) => void,
): Promise<ParsedMobiBook | ParsedMobiDict> {
  try {
    return await parsePalm(
      await openPalm(async (start, end) => data.subarray(start, end), data.length, filename),
      filename,
      progressReporter(onProgress),
    );
  } catch (error) {
    throw asPalmError(error, 'container');
  }
}

/** Reads the Palm record table, then each record, without copying the whole file first. */
export async function parseMobiBlob(
  blob: Blob,
  filename = 'book.mobi',
  onProgress?: (progress: MobiProgress) => void,
): Promise<ParsedMobiBook | ParsedMobiDict> {
  try {
    // Palm text records are small and normally consumed in file order.
    const windowSize = 256 * 1024;
    let windowStart = 0;
    let windowBytes: Uint8Array = new Uint8Array(0);
    async function read(start: number, end: number) {
      if (end - start > windowSize) return readBlob(blob, start, end);
      if (start < windowStart || end > windowStart + windowBytes.length) {
        const bytes = await readBlob(blob, start, Math.min(blob.size, start + windowSize));
        windowStart = start;
        windowBytes = bytes;
      }
      return windowBytes.subarray(start - windowStart, end - windowStart);
    }
    return await parsePalm(
      await openPalm(read, blob.size, filename),
      filename,
      progressReporter(onProgress),
    );
  } catch (error) {
    throw asPalmError(error, 'container');
  }
}

function asPalmError(
  error: unknown,
  stage: PalmFailureStage,
  format?: PalmDetectedFormat,
): PalmParseError {
  if (error instanceof PalmParseError) {
    if (format && !error.format) return new PalmParseError(error.stage, error.message, format);
    return error;
  }
  const message = error instanceof Error ? error.message : String(error);
  return new PalmParseError(stage, message, format);
}

interface PalmFile {
  type: string;
  creator: string;
  name: string;
  count: number;
  get(index: number): Promise<Uint8Array>;
}

async function openPalm(
  read: (start: number, end: number) => Promise<Uint8Array>,
  size: number,
  filename: string,
): Promise<PalmFile> {
  if (size < 78) throw palmError(filename, '文件头不完整');
  const countHead = await read(0, 78);
  const count = readU16(countHead, 76);
  if (count <= 0 || 78 + count * 8 > size) throw palmError(filename, '记录表不完整');
  const table = await read(0, 78 + count * 8);
  const offsets: number[] = [];
  for (let i = 0; i < count; i++) offsets.push(readU32(table, 78 + i * 8));
  return {
    type: ascii(table, 60, 4),
    creator: ascii(table, 64, 4),
    name: pdbName(table),
    count,
    async get(index: number) {
      const start = offsets[index];
      const end = index + 1 < offsets.length ? (offsets[index + 1] ?? size) : size;
      if (start === undefined || start > end || end > size) throw palmError(filename, '记录越界了');
      return read(start, end);
    },
  };
}

async function parsePalm(
  file: PalmFile,
  filename: string,
  onProgress?: (progress: MobiProgress) => void,
): Promise<ParsedMobiBook | ParsedMobiDict> {
  const head = await file.get(0);
  const container = detectContainer(file.type, file.creator, head, file.count);
  if (container === 'unknown') {
    throw new PalmParseError(
      'container',
      `认不出这个 Palm 文件（类型 ${visible(file.type)}，创建者 ${visible(file.creator)}）。Mobipocket 要有 MOBI 头，eReader 的类型是 PNRd。`,
    );
  }
  const format = containerName(container);
  await tick(onProgress, '正在读取', 0, 1, format);
  try {
    if (container === 'ereader') return await parseEreader(file, filename, onProgress, format);
    return await parseMobipocket(file, filename, container, onProgress, format);
  } catch (error) {
    throw asPalmError(error, 'decompress', format);
  }
}

function detectContainer(
  type: string,
  creator: string,
  record0: Uint8Array,
  recordCount: number,
): Container | 'unknown' {
  const code = type.toUpperCase();
  const kind = creator.toUpperCase();
  const mobiMagic = findMobi(record0) >= 0;
  const ereader = kind === 'PPRS' || code === 'PNRD' || looksLikeEreader(record0);
  if (ereader && !mobiMagic) return 'ereader';
  if (kind === 'MOBI' || mobiMagic) return 'mobi';
  if (kind === 'READ' || code === 'TEXT') return 'palmdoc';
  if (!mobiMagic && palmDocHeaderFits(record0, recordCount)) return 'palmdoc';
  return 'unknown';
}

/** PalmDOC fallback: a full 16-byte header whose text records fit in this PDB. */
function palmDocHeaderFits(record0: Uint8Array, recordCount: number): boolean {
  if (record0.length < 16 || recordCount < 2) return false;
  const compression = readU16(record0, 0);
  if (compression !== 1 && compression !== 2) return false;
  const textCount = readU16(record0, 8);
  // Record 0 is the header. Text records occupy indexes 1..textCount.
  return textCount >= 1 && textCount < recordCount;
}

function containerName(container: Container): PalmDetectedFormat {
  if (container === 'mobi') return 'Mobipocket';
  if (container === 'ereader') return 'eReader';
  return 'PalmDOC';
}

function progressReporter(notify?: (progress: MobiProgress) => void) {
  if (!notify) return undefined;
  let phase = '';
  let lastPaint = 0;
  return async (progress: MobiProgress) => {
    const now = performance.now();
    if (progress.phase === phase && progress.done !== progress.total && now - lastPaint < 32) return;
    phase = progress.phase;
    lastPaint = now;
    notify(progress);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
}

async function tick(
  onProgress: ((progress: MobiProgress) => void) | undefined,
  phase: string,
  done: number,
  total: number,
  format?: PalmDetectedFormat,
) {
  if (!onProgress) return;
  await onProgress({ phase, done, total, format });
}

function looksLikeEreader(header: Uint8Array): boolean {
  if (header.length < 36) return false;
  const compression = readU16(header, 0);
  if (readU16(header, 34) !== EREADER_MAGIC) return false;
  return (
    compression === 1 ||
    compression === 2 ||
    compression === 10 ||
    compression === 260 ||
    compression === 272
  );
}

function labelOf(container: Container): string {
  if (container === 'ereader') return 'PRC（eReader）';
  if (container === 'palmdoc') return 'PRC（PalmDOC）';
  return 'MOBI';
}

interface Header {
  compression: number;
  encryption: number;
  textCount: number;
  textStart: number;
  encoding: MobiEncoding;
  extraFlags: number;
  huffIndex: number;
  huffCount: number;
  title: string;
  author?: string;
  description: string;
  /** EXTH 501 starts with DICT. */
  dictionary: boolean;
  /** EXTH 121, the KF8 record where the second header starts. */
  boundary?: number;
  /** MOBI header orthographic index record, when the file is a Kindle dictionary. */
  orthIndex?: number;
  /** Inflection index record paired with `orthIndex`. */
  inflIndex?: number;
}

async function parseMobipocket(
  file: PalmFile,
  filename: string,
  container: 'mobi' | 'palmdoc',
  onProgress?: (progress: MobiProgress) => void,
  format: PalmDetectedFormat = containerName(container),
): Promise<ParsedMobiBook | ParsedMobiDict> {
  const label = labelOf(container);
  let header: Header;
  try {
    header = readHeader(await file.get(0), file.name || stem(filename), label);
    if (header.encryption !== 0) {
      throw new PalmParseError('container', `这本 ${label} 有加密，打不开。请先使用没有加密的文件。`);
    }
  } catch (error) {
    throw asPalmError(error, 'container');
  }
  const opened = await openAsDictionary(file, header, label, container, onProgress, format);
  if (opened) return opened;
  if (header.boundary) {
    const alt = await boundaryHeader(file, header.boundary, header.title, label);
    if (alt) {
      const second = await openAsDictionary(file, alt, label, container, onProgress, format);
      if (second) return second;
    }
  }
  if (header.dictionary) {
    throw new PalmParseError('entries', `这本 ${label} 标记是词典，但正文里没有词条，词典索引也是空的。`);
  }
  try {
    const huff = await loadHuffTable(file, header);
    const raw = await collectBook(file, header, huff, label, onProgress, format);
    return finishBook(raw, header, label, format);
  } catch (error) {
    throw asPalmError(error, 'decompress');
  }
}

async function openAsDictionary(
  file: PalmFile,
  header: Header,
  label: string,
  container: 'mobi' | 'palmdoc',
  onProgress?: (progress: MobiProgress) => void,
  format: PalmDetectedFormat = containerName(container),
): Promise<ParsedMobiDict | null> {
  if (header.encryption !== 0) return null;
  const huff = await loadHuffTable(file, header);
  if (header.orthIndex !== undefined) {
    await tick(onProgress, '正在读取词典索引', 0, 1, format);
    let hits: IndexHit[];
    try {
      hits = await readMobiDictionaryIndex(
        (index) => file.get(index),
        file.count,
        header.orthIndex,
        header.inflIndex,
      );
    } catch (error) {
      throw asPalmError(error, 'index');
    }
    if (hits.length > 0) {
      try {
        const entries = await sliceHits(file, header, huff, label, hits, onProgress, format);
        if (entries.length > 0) {
          const parsed = finishDict(entries, header, container, format);
          parsed.dict.notes = [...(parsed.dict.notes ?? []), '词条来自 Kindle 词典索引。'];
          return parsed;
        }
      } catch (error) {
        throw asPalmError(error, 'entries');
      }
    }
  }
  try {
    const entries = await collectEntries(file, header, huff, label, onProgress, format);
    return entries.length > 0 ? finishDict(entries, header, container, format) : null;
  } catch (error) {
    throw asPalmError(error, 'entries');
  }
}

async function loadHuffTable(file: PalmFile, header: Header): Promise<Huffdic | null> {
  if (header.compression !== HUFF_MAGIC) return null;
  try {
    return await loadHuff((index) => file.get(index), header.huffIndex, header.huffCount, file.count);
  } catch (error) {
    throw asPalmError(error, 'decompress');
  }
}

async function boundaryHeader(
  file: PalmFile,
  boundary: number,
  fallbackTitle: string,
  label: string,
): Promise<Header | null> {
  if (boundary <= 0 || boundary >= file.count) return null;
  const record = await file.get(boundary);
  if (record.length < 16) return null;
  const compression = readU16(record, 0);
  if (compression !== 1 && compression !== 2 && compression !== HUFF_MAGIC) return null;
  try {
    const header = readHeader(record, fallbackTitle, label);
    if (header.encryption !== 0 || header.textStart < boundary) return null;
    return header;
  } catch {
    return null;
  }
}

async function sliceHits(
  file: PalmFile,
  header: Header,
  huff: Huffdic | null,
  label: string,
  hits: IndexHit[],
  onProgress?: (progress: MobiProgress) => void,
  format?: PalmDetectedFormat,
): Promise<DictEntry[]> {
  const spans = hits.filter((hit) => hit.end > hit.start).sort((a, b) => a.start - b.start || a.end - b.end);
  const { start, end } = textRange(file, header);
  if (end <= start || spans.length === 0) return [];
  let buf: Uint8Array = new Uint8Array(0);
  let bufAt = 0;
  let spanIndex = 0;
  const entries: DictEntry[] = [];
  const total = end - start;
  for (let record = start; record < end && spanIndex < spans.length; record++) {
    await tick(onProgress, '正在拆词条', record - start + 1, total, format);
    buf = appendBytes(buf, decompressRecord(await file.get(record), header, huff, label));
    const bufEnd = bufAt + buf.length;
    while (spanIndex < spans.length && (spans[spanIndex]?.end ?? 0) <= bufEnd) {
      const span = spans[spanIndex];
      spanIndex += 1;
      if (!span) continue;
      const from = span.start - bufAt;
      const to = span.end - bufAt;
      if (from < 0 || to > buf.length) continue;
      const html = decodeMobiText(buf.subarray(from, to), header.encoding).replace(/\0/g, '').trim();
      const keys = span.keys.filter((key) => key.length > 0 && key.length <= 200);
      if (keys.length === 0) continue;
      entries.push({ keys, html: html || keys[0] || '' });
      if (entries.length >= MAX_HEADWORDS) return entries;
    }
    if (spanIndex < spans.length) {
      const keep = Math.max(0, (spans[spanIndex]?.start ?? bufEnd) - bufAt);
      if (keep > 0 && keep <= buf.length) {
        buf = buf.subarray(keep);
        bufAt += keep;
      }
    }
  }
  return entries;
}

function appendBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  if (left.length === 0) return right;
  if (right.length === 0) return left;
  const out = new Uint8Array(left.length + right.length);
  out.set(left, 0);
  out.set(right, left.length);
  return out;
}

function textRange(file: PalmFile, header: Header): { start: number; end: number } {
  const start = header.textStart;
  let end = Math.min(file.count, start + header.textCount);
  if (header.boundary && header.boundary > start && header.boundary < end) end = header.boundary;
  return { start, end };
}

async function collectEntries(
  file: PalmFile,
  header: Header,
  huff: Huffdic | null,
  label: string,
  onProgress?: (progress: MobiProgress) => void,
  format?: PalmDetectedFormat,
): Promise<DictEntry[]> {
  const { start, end } = textRange(file, header);
  if (end <= start) throw new Error(`这本 ${label} 里面没有正文`);
  const entries: DictEntry[] = [];
  let pending = '';
  const total = end - start;
  for (let i = start; i < end && entries.length < MAX_HEADWORDS; i++) {
    await tick(onProgress, '正在查找词条', i - start + 1, total, format);
    pending += decodeMobiText(decompressRecord(await file.get(i), header, huff, label), header.encoding);
    pending = pullEntries(pending, entries);
    if (pending.length > 2_000_000) pending = pending.slice(-64);
  }
  pullEntries(pending, entries);
  return entries;
}

async function collectBook(
  file: PalmFile,
  header: Header,
  huff: Huffdic | null,
  label: string,
  onProgress?: (progress: MobiProgress) => void,
  format?: PalmDetectedFormat,
): Promise<string> {
  const { start, end } = textRange(file, header);
  if (end <= start) throw new Error(`这本 ${label} 里面没有正文`);
  let raw = '';
  const total = end - start;
  for (let i = start; i < end; i++) {
    await tick(onProgress, '正在读取正文', i - start + 1, total, format);
    raw += decodeMobiText(decompressRecord(await file.get(i), header, huff, label), header.encoding);
    if (raw.length > MAX_BOOK_CONTENT_CHARS * 2) throw bookTooBig(label);
  }
  return raw;
}

function decompressRecord(
  record: Uint8Array,
  header: Header,
  huff: Huffdic | null,
  label: string,
): Uint8Array {
  try {
    const body = stripTrailers(record, header.extraFlags);
    if (header.compression === 1) return body;
    if (header.compression === 2) return decompressPalmdoc(body);
    if (header.compression === HUFF_MAGIC && huff) return huff.decompress(body);
    throw new PalmParseError(
      'decompress',
      header.compression === HUFF_MAGIC
        ? `这本 ${label} 用了 Huff/CDIC 压缩，但找不到码表`
        : `认不出这本 ${label} 的压缩方式`,
    );
  } catch (error) {
    throw asPalmError(error, 'decompress');
  }
}

function finishDict(
  entries: DictEntry[],
  header: Header,
  container: Container,
  detected: PalmDetectedFormat = containerName(container),
): ParsedMobiDict {
  const source = container === 'mobi' ? 'mobi' : 'prc';
  const notes: string[] = [];
  return {
    kind: 'dict',
    author: header.author,
    detected,
    dict: packDictionary(entries, header.title, header.description, source, notes),
  };
}

function finishBook(
  raw: string,
  header: Header,
  label: string,
  detected: PalmDetectedFormat,
): ParsedMobiBook {
  const content = htmlToMarkdown(raw);
  if (!content.trim()) {
    throw new PalmParseError('entries', `这本 ${label} 里面没有可阅读的正文`);
  }
  if (content.length > MAX_BOOK_CONTENT_CHARS) throw bookTooBig(label);
  return {
    kind: 'book',
    title: header.title,
    author: header.author,
    content,
    format: 'md',
    detected,
    toc: tocFromMarkdown(content),
  };
}

function bookTooBig(label: string): PalmParseError {
  if (label === 'MOBI') {
    return new PalmParseError(
      'decompress',
      '这是一本 MOBI 正文，超过 200 万字，书架放不下。如果它其实是词典，正文里没有 idx 词条。',
    );
  }
  return new PalmParseError('decompress', `这是一本 ${label}，正文超过 200 万字，书架放不下。`);
}

async function parseEreader(
  file: PalmFile,
  filename: string,
  onProgress?: (progress: MobiProgress) => void,
  format: PalmDetectedFormat = 'eReader',
): Promise<ParsedMobiBook | ParsedMobiDict> {
  const header = await file.get(0);
  if (header.length < 14) throw new PalmParseError('container', '这本 eReader 的文件头不完整');
  const compression = readU16(header, 0);
  if (compression === 260 || compression === 272) {
    throw new PalmParseError('container', '这本 eReader 有加密，打不开。');
  }
  if (compression !== 1 && compression !== 2 && compression !== 10) {
    throw new PalmParseError('decompress', `这本 eReader 的压缩方式 ${compression} 还不认识。`);
  }
  let nonText = readU16(header, 12);
  if (nonText <= 1 || nonText > file.count) nonText = file.count;
  const parts: Uint8Array[] = [];
  let total = 0;
  for (let i = 1; i < nonText; i++) {
    await tick(onProgress, '正在解压', i, nonText - 1, format);
    const record = await file.get(i);
    let plain: Uint8Array;
    if (compression === 1) plain = record;
    else if (compression === 2) {
      try {
        plain = decompressPalmdoc(record);
      } catch (error) {
        throw asPalmError(error, 'decompress');
      }
    } else {
      try {
        plain = await inflateZlib(record);
      } catch {
        throw new PalmParseError('decompress', '这本 eReader 解压失败');
      }
    }
    total += plain.length;
    if (total > MAX_EREADER_BYTES) {
      throw new PalmParseError('decompress', '这本 eReader 解压后超过 64 MB。');
    }
    parts.push(plain);
  }
  const text = decodeEreader(concatBytes(parts));
  const title = pmlMeta(text, 'TITLE') || file.name || stem(filename);
  const author = pmlMeta(text, 'AUTHOR') || undefined;
  const indexed = extractPmlIndex(text);
  if (indexed.length >= 2) {
    return {
      kind: 'dict',
      author,
      detected: format,
      dict: packDictionary(indexed, title, '', 'prc', []),
    };
  }
  const content = pmlToMarkdown(stripPmlMeta(text));
  if (!content.trim()) throw new PalmParseError('entries', '这本 eReader 里面没有可阅读的正文');
  if (content.length > MAX_BOOK_CONTENT_CHARS) throw bookTooBig('eReader');
  return {
    kind: 'book',
    title,
    author,
    content,
    format: 'md',
    detected: format,
    toc: tocFromMarkdown(content),
  };
}

function readHeader(record: Uint8Array, fallbackTitle: string, label: string): Header {
  if (record.length < 16) throw new PalmParseError('container', `这本 ${label} 的文件头不完整`);
  const compression = readU16(record, 0);
  if (compression !== 1 && compression !== 2 && compression !== HUFF_MAGIC) {
    throw new PalmParseError('decompress', `认不出这本 ${label} 的压缩方式`);
  }
  const textCount = readU16(record, 8);
  const mobiAt = findMobi(record);
  const mobi = mobiAt >= 0;
  const encodingCode = mobi && record.length >= mobiAt + 16 ? readU32(record, mobiAt + 12) : 65001;
  const headerLength = mobi && record.length >= mobiAt + 8 ? readU32(record, mobiAt + 4) : 0;
  const headerEnd = mobiAt + headerLength;
  const extraFlags =
    mobi && headerLength >= 228 && record.length >= mobiAt + 228 ? readU32(record, mobiAt + 224) : 0;
  const textStart =
    mobi && headerLength >= 180 && record.length >= mobiAt + 178 ? readU16(record, mobiAt + 176) : 1;
  const huffIndex = mobi && record.length >= mobiAt + 100 ? readU32(record, mobiAt + 96) : 0;
  const huffCount = mobi && record.length >= mobiAt + 104 ? readU32(record, mobiAt + 100) : 0;
  const exthFlag = mobi && record.length >= mobiAt + 116 ? readU32(record, mobiAt + 112) : 0;
  const exth = exthFlag & 0x40 ? readExth(record, headerEnd) : new Map<number, Uint8Array[]>();
  const encoding = mobiEncoding(encodingCode);
  const fullName = mobi ? readFullName(record, encoding, mobiAt) : '';
  const updated = exthText(exth, 503, encoding);
  const title = (updated && !/^\d+$/.test(updated) ? updated : fullName) || fallbackTitle;
  const cde = exthText(exth, 501, encoding);
  const boundary = exthNumber(exth, 121);
  const orthRaw =
    mobi && headerLength >= 28 && record.length >= mobiAt + 28 ? readU32(record, mobiAt + 24) : 0xffffffff;
  const inflRaw =
    mobi && headerLength >= 32 && record.length >= mobiAt + 32 ? readU32(record, mobiAt + 28) : 0xffffffff;
  return {
    compression,
    encryption: record.length >= 14 ? readU16(record, 12) : 0,
    textCount,
    textStart: textStart > 0 ? textStart : 1,
    encoding,
    extraFlags,
    huffIndex,
    huffCount,
    title: title.trim() || fallbackTitle,
    author: exthText(exth, 100, encoding) || undefined,
    description: exthText(exth, 103, encoding),
    dictionary: /^dict/i.test(cde),
    boundary,
    orthIndex: orthRaw !== 0xffffffff ? orthRaw : undefined,
    inflIndex: inflRaw !== 0xffffffff ? inflRaw : undefined,
  };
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

/** Pulls complete `<idx:entry>` blocks and returns a short tail that may hold a split tag. */
function pullEntries(html: string, into: DictEntry[]): string {
  const lower = html.toLowerCase();
  let cursor = 0;
  while (into.length < MAX_HEADWORDS) {
    const at = lower.indexOf('<idx:entry', cursor);
    if (at < 0) break;
    const openEnd = lower.indexOf('>', at);
    if (openEnd < 0) return html.slice(at);
    const close = lower.indexOf('</idx:entry>', openEnd);
    if (close < 0) return html.slice(at);
    const inner = html.slice(openEnd + 1, close);
    const keys = orthKeys(inner);
    if (keys.length > 0) into.push({ keys, html: stripIdx(inner) || keys[0] || '' });
    cursor = close + '</idx:entry>'.length;
  }
  if (into.length >= MAX_HEADWORDS) return '';
  const tailFrom = Math.max(cursor, html.length - 32);
  const lt = html.lastIndexOf('<');
  if (lt >= tailFrom) return html.slice(lt);
  return '';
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
  const selfRe = /<idx:orth\b([^>]*?)\/>/gi;
  let self: RegExpExecArray | null;
  while ((self = selfRe.exec(inner))) push(attr(self[1] ?? '', 'value'));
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

function packDictionary(
  entries: DictEntry[],
  title: string,
  description: string,
  source: 'mobi' | 'prc',
  notes: string[],
): ParsedDict {
  const keys: string[] = [];
  const parts: ArrayBuffer[] = [];
  const offsets: number[] = [];
  const sizes: number[] = [];
  let cursor = 0;
  for (const entry of entries) {
    const bytes = utf8(entry.html);
    if (cursor > 0xffffffff || bytes.length > 0xffffffff - cursor) {
      throw new Error('词条偏移超过 4 GB，这本词典太大了');
    }
    for (const key of entry.keys) {
      if (keys.length >= MAX_HEADWORDS) break;
      keys.push(key);
      offsets.push(cursor);
      sizes.push(bytes.length);
    }
    parts.push(copyArrayBuffer(bytes));
    cursor += bytes.length;
    if (keys.length >= MAX_HEADWORDS) break;
  }
  return {
    source,
    title,
    description,
    encoding: 'utf-8',
    textFormat: 'html',
    keys,
    offsets: Uint32Array.from(offsets),
    sizes: Uint32Array.from(sizes),
    blocks: [],
    body: new Blob(parts),
    notes: notes.length > 0 ? notes : undefined,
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

async function loadHuff(
  get: (index: number) => Promise<Uint8Array>,
  index: number,
  count: number,
  recordCount: number,
): Promise<Huffdic> {
  if (count < 2 || index <= 0 || index + count > recordCount) {
    throw new Error('这本 MOBI 用了 Huff/CDIC 压缩，但码表不完整');
  }
  const huff = await get(index);
  if (ascii(huff, 0, 4) !== 'HUFF' || huff.length < 24) {
    throw new Error('这本 MOBI 用了 Huff/CDIC 压缩，但码表不完整');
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
  for (let r = 1; r < count; r++) pushCdic(await get(index + r), phrases);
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

function readFullName(record: Uint8Array, encoding: MobiEncoding, mobiAt: number): string {
  if (mobiAt < 0 || record.length < mobiAt + 76) return '';
  const offset = readU32(record, mobiAt + 68);
  const length = readU32(record, mobiAt + 72);
  if (length === 0 || offset + length > record.length) return '';
  return decodeMobiText(record.subarray(offset, offset + length), encoding).replace(/\0/g, '').trim();
}

function exthText(exth: Map<number, Uint8Array[]>, type: number, encoding: MobiEncoding): string {
  const bytes = exth.get(type)?.[0];
  if (!bytes) return '';
  return decodeMobiText(bytes, encoding).replace(/\0/g, '').trim();
}

function exthNumber(exth: Map<number, Uint8Array[]>, type: number): number | undefined {
  const bytes = exth.get(type)?.[0];
  if (!bytes || bytes.length < 4) return undefined;
  const value = readU32(bytes, 0);
  return value > 0 ? value : undefined;
}

function mobiEncoding(code: number): MobiEncoding {
  if (code === 1252) return 'windows-1252';
  if (code === 1200) return 'utf-16le';
  if (code === 1201) return 'utf-16be';
  return 'utf-8';
}

function decodeMobiText(bytes: Uint8Array, encoding: MobiEncoding): string {
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

function decodeEreader(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return decodeMobiText(bytes, 'windows-1252');
  }
}

function findMobi(record: Uint8Array): number {
  if (ascii(record, 16, 4) === 'MOBI') return 16;
  const limit = Math.min(record.length - 4, 256);
  for (let i = 17; i <= limit; i++) {
    if (ascii(record, i, 4) === 'MOBI') return i;
  }
  return -1;
}

function pmlMeta(text: string, name: string): string {
  const match = new RegExp(String.raw`\\${name}="([^"]*)"`, 'i').exec(text);
  return (match?.[1] ?? '').trim();
}

function stripPmlMeta(text: string): string {
  return text.replace(/\\(TITLE|AUTHOR|PUBLISHER|COPYRIGHT|ISBN|GENERATOR|DATE)="[^"]*"/gi, '');
}

function extractPmlIndex(text: string): DictEntry[] {
  const re = /\\I([\s\S]*?)\\I/g;
  const matches = [...text.matchAll(re)];
  if (matches.length < 2) return [];
  const entries: DictEntry[] = [];
  for (let i = 0; i < matches.length && entries.length < MAX_HEADWORDS; i++) {
    const key = pmlPlain(matches[i]?.[1] ?? '');
    if (!key || key.length > 200) continue;
    const start = (matches[i]?.index ?? 0) + (matches[i]?.[0].length ?? 0);
    const end = i + 1 < matches.length ? (matches[i + 1]?.index ?? text.length) : text.length;
    const body = pmlToHtml(text.slice(start, end)).trim();
    entries.push({ keys: [key], html: body || escapeHtml(key) });
  }
  return entries.length >= 2 ? entries : [];
}

function pmlPlain(text: string): string {
  return pmlToMarkdown(text).replace(/\*/g, '').replace(/^#+\s*/gm, '').replace(/\s+/g, ' ').trim();
}

function pmlToMarkdown(text: string): string {
  let src = decodePmlEscapes(text).replace(/\\\\/g, '\uE000');
  src = src.replace(/\\p/g, '\n\n');
  src = src.replace(/\\[xX]([\s\S]*?)\\[xX]/g, '\n\n# $1\n\n');
  src = src.replace(/\\[cC]([\s\S]*?)\\[cC]/g, '\n\n$1\n\n');
  src = src.replace(/\\[bB]([\s\S]*?)\\[bB]/g, '**$1**');
  src = src.replace(/\\i([\s\S]*?)\\i/g, '*$1*');
  src = src.replace(/\\I([\s\S]*?)\\I/g, '$1');
  src = src.replace(/\\[a-zA-Z]/g, '');
  src = src.replace(/\uE000/g, '\\');
  return src.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function pmlToHtml(text: string): string {
  let src = escapeHtml(decodePmlEscapes(text)).replace(/\\\\/g, '\uE000');
  src = src.replace(/\\p/g, '<br>');
  src = src.replace(/\\[bB]([\s\S]*?)\\[bB]/g, '<b>$1</b>');
  src = src.replace(/\\i([\s\S]*?)\\i/g, '<i>$1</i>');
  src = src.replace(/\\I([\s\S]*?)\\I/g, '$1');
  src = src.replace(/\\[a-zA-Z]/g, '');
  src = src.replace(/\uE000/g, '\\');
  const trimmed = src.trim();
  return trimmed ? `<p>${trimmed}</p>` : '';
}

function decodePmlEscapes(text: string): string {
  return text
    .replace(/\\a(\d{3})/g, (_all, digits: string) => cp1252Char(Number(digits)))
    .replace(/\\U([0-9A-Fa-f]{4})/g, (_all, hex: string) => safeCodePoint(parseInt(hex, 16)));
}

function cp1252Char(code: number): string {
  if (!Number.isInteger(code) || code < 0 || code > 255) return '';
  return new TextDecoder('windows-1252').decode(Uint8Array.of(code));
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function palmError(filename: string, problem: string): Error {
  const ext = extension(filename);
  if (ext === 'mobi' || ext === 'azw' || ext === 'azw3') return new Error(`这本 MOBI（.${ext}）${problem}`);
  if (ext === 'prc' || ext === 'pdb') return new Error(`这本 PRC（.${ext}）${problem}`);
  return new Error(`这个 Palm 文件${problem}`);
}

function extension(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? filename;
  const match = /\.([a-z0-9]+)$/i.exec(base);
  return (match?.[1] ?? '').toLowerCase();
}

function visible(code: string): string {
  const cleaned = code.replace(/[^\x20-\x7e]/g, '').trim();
  return cleaned || '空白';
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
  return base.replace(/\.(mobi|prc|pdb|azw3?)$/i, '') || '未命名';
}
