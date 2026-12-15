import { decodeText, readU32, readU64 } from './bytes.ts';
import type { ParsedDict } from './types.ts';

export function parseIfo(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

function indexOfZero(bytes: Uint8Array, from: number): number {
  for (let i = from; i < bytes.length; i++) if (bytes[i] === 0) return i;
  return -1;
}

/**
 * StarDict: `.idx` plus `.dict` or dictzip `.dict.dz`. `.ifo` fills in the
 * title and sametypesequence when the folder includes it.
 */
export function parseStarDict(parts: {
  ifo: string;
  idx: Uint8Array;
  body: Blob;
  dictzip?: ParsedDict['dictzip'];
  fallbackTitle?: string;
}): ParsedDict {
  const ifo = parseIfo(parts.ifo);
  if (
    parts.ifo.trim() &&
    !ifo.bookname &&
    !parts.ifo.includes("StarDict's dict ifo file")
  ) {
    throw new Error('不是有效的 StarDict：.ifo 里没有词典信息');
  }
  const wordcount = Number(ifo.wordcount ?? '0');
  const idxSize = Number(ifo.idxfilesize ?? '0');
  if (idxSize > 0 && idxSize !== parts.idx.length) {
    throw new Error('StarDict 索引大小和 .ifo 对不上');
  }
  const wide = ifo.idxoffsetbits === '64';
  const keys: string[] = [];
  const offsetList: number[] = [];
  const sizeList: number[] = [];
  let i = 0;
  while (i < parts.idx.length) {
    const end = indexOfZero(parts.idx, i);
    if (end < 0) throw new Error('StarDict 索引在词头中间截断了');
    const key = decodeText(parts.idx.subarray(i, end), 'utf-8');
    i = end + 1;
    const numberWidth = wide ? 8 : 4;
    if (i + numberWidth + 4 > parts.idx.length) {
      throw new Error('StarDict 索引在偏移处截断了');
    }
    const offset = wide ? readU64(parts.idx, i) : readU32(parts.idx, i);
    i += numberWidth;
    const size = readU32(parts.idx, i);
    i += 4;
    if (offset > 0xffffffff) throw new Error('词条偏移超过 4 GB，这本词典太大了');
    keys.push(key);
    offsetList.push(offset);
    sizeList.push(size);
  }
  if (keys.length === 0) throw new Error('这本词典里没有词条');
  if (wordcount > 0 && wordcount !== keys.length) {
    throw new Error(`StarDict 词条数对不上（ifo 写着 ${wordcount}，索引有 ${keys.length}）`);
  }
  const offsets = new Uint32Array(offsetList);
  const sizes = new Uint32Array(sizeList);
  const last = keys.length - 1;
  const end = (offsets[last] ?? 0) + (sizes[last] ?? 0);
  if (!parts.dictzip && end > parts.body.size) {
    throw new Error('词典正文比索引短，可能缺了 .dict，或 .dict.dz 没有解压完整');
  }
  const sameType = ifo.sametypesequence?.trim() || undefined;
  const description = (ifo.description ?? '').replace(/\\n/g, '\n').replace(/<br\s*\/?>/gi, '\n');
  return {
    source: 'stardict',
    title: ifo.bookname?.trim() || parts.fallbackTitle || '未命名词典',
    description,
    encoding: 'utf-8',
    textFormat: sameType === 'h' ? 'html' : 'text',
    sameType,
    keys,
    offsets,
    sizes,
    blocks: [],
    body: parts.body,
    dictzip: parts.dictzip,
  };
}
