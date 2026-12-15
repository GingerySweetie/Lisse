import JSZip from 'jszip';
import { copyArrayBuffer, gunzipBlob, readBlob } from './bytes.ts';
import { inflateDictzip, readDictzipIndex } from './dictzip.ts';
import {
  dictionaryTooBigMessage,
  formatByteSize,
  MAX_DICTIONARY_BYTES,
  MAX_INDEX_BYTES,
  MAX_PLAIN_GZIP_BYTES,
  MAX_STYLESHEET_BYTES,
  MAX_ZIP_BYTES,
} from './limits.ts';
import { parseMdxBlob } from './mdx.ts';
import { parseStarDict } from './stardict.ts';
import type { DictResources, ParsedDict } from './types.ts';

export interface NamedBytes {
  name: string;
  data?: Uint8Array;
  blob?: Blob;
}

const SUFFIXES = [
  '.dict.dz',
  '.dict.gz',
  '.idx.dz',
  '.idx.gz',
  '.mdx',
  '.mdd',
  '.css',
  '.syn',
  '.zip',
  '.ifo',
  '.idx',
  '.dict',
];

export function uploadName(file: File): string {
  const relative = file.webkitRelativePath?.replace(/\\/g, '/').replace(/^\/+/, '');
  return relative || file.name;
}

function baseName(name: string): string {
  return (name.split(/[/\\]/).pop() ?? name).toLowerCase();
}

function dirOf(name: string): string {
  const norm = name.replace(/\\/g, '/');
  const slash = norm.lastIndexOf('/');
  return slash >= 0 ? norm.slice(0, slash).toLowerCase() : '';
}

export function partBlob(part: NamedBytes): Blob {
  if (part.blob) return part.blob;
  if (part.data) return new Blob([copyArrayBuffer(part.data)]);
  throw new Error(`「${baseName(part.name)}」是空的`);
}

function kindOf(name: string): string {
  const base = baseName(name);
  if (base.endsWith('.dict.dz') || base.endsWith('.dict.gz') || base.endsWith('.dict')) {
    return 'dict';
  }
  if (base.endsWith('.idx.dz') || base.endsWith('.idx.gz') || base.endsWith('.idx')) {
    return 'idx';
  }
  if (base.endsWith('.ifo')) return 'ifo';
  if (base.endsWith('.mdx')) return 'mdx';
  if (base.endsWith('.mdd')) return 'mdd';
  if (base.endsWith('.css')) return 'css';
  if (base.endsWith('.syn')) return 'syn';
  if (base.endsWith('.zip')) return 'zip';
  return 'other';
}

function stemOf(name: string): string {
  const base = baseName(name);
  for (const suffix of SUFFIXES) {
    if (base.endsWith(suffix)) return base.slice(0, -suffix.length);
  }
  return base;
}

function groupKey(name: string): string {
  return `${dirOf(name)}\0${stemOf(name)}`;
}

function assertPayload(name: string, size: number) {
  if (size > MAX_DICTIONARY_BYTES) {
    throw new Error(dictionaryTooBigMessage(name, size));
  }
}

function sanitizeStylesheet(css: string): string {
  return css
    .replace(/<\/style/gi, '')
    .replace(/@import[^;]*;?/gi, '')
    .replace(/expression\s*\(/gi, '')
    .replace(/javascript\s*:/gi, '')
    .replace(/behavior\s*:/gi, '');
}

async function textOf(part: NamedBytes, limit: number): Promise<string> {
  const blob = partBlob(part);
  return new TextDecoder().decode(await readBlob(blob, 0, Math.min(blob.size, limit)));
}

async function inflateNamed(part: NamedBytes): Promise<Uint8Array> {
  let blob = partBlob(part);
  const name = part.name.toLowerCase();
  if (name.endsWith('.gz') || name.endsWith('.dz')) {
    if (blob.size > MAX_INDEX_BYTES) throw new Error('词头索引超过 256 MB');
    const dictzip = await readDictzipIndex(blob);
    if (dictzip) return inflateDictzip(blob, dictzip);
    blob = await gunzipBlob(blob);
  }
  if (blob.size > MAX_INDEX_BYTES) throw new Error('词头索引超过 256 MB');
  return new Uint8Array(await blob.arrayBuffer());
}

async function openDictBody(part: NamedBytes): Promise<{
  body: Blob;
  dictzip?: ParsedDict['dictzip'];
}> {
  const blob = partBlob(part);
  assertPayload(part.name, blob.size);
  const name = part.name.toLowerCase();
  if (!name.endsWith('.gz') && !name.endsWith('.dz')) return { body: blob };
  const dictzip = await readDictzipIndex(blob);
  if (dictzip) return { body: blob, dictzip };
  if (blob.size > MAX_PLAIN_GZIP_BYTES) {
    throw new Error(
      `「${baseName(part.name)}」有 ${formatByteSize(blob.size)}，而且不是 dictzip，没法按块读取。大词典请用 .dict.dz，或先解压成 .dict，再用「选文件夹」导入。`,
    );
  }
  const body = await gunzipBlob(blob);
  assertPayload(part.name, body.size);
  return { body };
}

function indexOfZero(bytes: Uint8Array, from: number): number {
  for (let i = from; i < bytes.length; i++) if (bytes[i] === 0) return i;
  return -1;
}

function withSynonyms(parsed: ParsedDict, syn: Uint8Array): ParsedDict {
  const extraKeys: string[] = [];
  const extraOff: number[] = [];
  const extraSize: number[] = [];
  let i = 0;
  while (i < syn.length) {
    const end = indexOfZero(syn, i);
    if (end < 0 || end + 5 > syn.length) break;
    const word = new TextDecoder().decode(syn.subarray(i, end)).trim();
    i = end + 1;
    const index =
      ((syn[i] ?? 0) << 24) |
      ((syn[i + 1] ?? 0) << 16) |
      ((syn[i + 2] ?? 0) << 8) |
      (syn[i + 3] ?? 0);
    i += 4;
    if (!word || index < 0 || index >= parsed.keys.length) continue;
    extraKeys.push(word);
    extraOff.push(parsed.offsets[index] ?? 0);
    extraSize.push(parsed.sizes[index] ?? 0);
  }
  if (extraKeys.length === 0) return parsed;
  const offsets = new Uint32Array(parsed.keys.length + extraKeys.length);
  const sizes = new Uint32Array(parsed.keys.length + extraKeys.length);
  offsets.set(parsed.offsets);
  sizes.set(parsed.sizes);
  for (let n = 0; n < extraKeys.length; n++) {
    offsets[parsed.keys.length + n] = extraOff[n] ?? 0;
    sizes[parsed.keys.length + n] = extraSize[n] ?? 0;
  }
  return { ...parsed, keys: [...parsed.keys, ...extraKeys], offsets, sizes };
}

async function unzip(blob: Blob): Promise<NamedBytes[]> {
  if (blob.size > MAX_ZIP_BYTES) {
    throw new Error(
      `这个 zip 有 ${formatByteSize(blob.size)}，整个解开会占满内存。请用「选文件夹」直接读里面的 .mdx、.mdd 或 .ifo/.idx/.dict。`,
    );
  }
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(await blob.arrayBuffer());
  } catch {
    throw new Error('这个 zip 打不开');
  }
  const out: NamedBytes[] = [];
  for (const [path, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const data = new Uint8Array(await entry.async('arraybuffer'));
    out.push({ name: path, blob: new Blob([copyArrayBuffer(data)]) });
  }
  if (out.length === 0) throw new Error('压缩包是空的');
  return out;
}

function titleFromName(name: string, parsed: ParsedDict): ParsedDict {
  if (parsed.title && parsed.title !== '未命名词典') return parsed;
  const stem = stemOf(name).trim();
  if (!stem) return parsed;
  return { ...parsed, title: stem };
}

function findKind(group: NamedBytes[], kind: string): NamedBytes | undefined {
  return group.find((part) => kindOf(part.name) === kind);
}

function missingMessage(groups: Map<string, NamedBytes[]>): string {
  let best: NamedBytes[] | null = null;
  for (const group of groups.values()) {
    if (!best || group.length > best.length) best = group;
  }
  if (!best) {
    return '认不出这本词典。可以导入 .mdx，或同一个文件夹里的 .ifo + .idx + .dict（.idx.gz / .dict.dz / .idx.dz 都行）。';
  }
  const names = best.map((part) => baseName(part.name)).join('、');
  const kinds = new Set(best.map((part) => kindOf(part.name)));
  if (kinds.has('mdd') && !kinds.has('mdx')) {
    return `看到了 ${names}，但没有配套的 .mdx。请用「选文件夹」把同一目录里的 .mdx 一起选上。`;
  }
  const missing: string[] = [];
  if (!kinds.has('idx')) missing.push('.idx');
  if (!kinds.has('dict')) missing.push('.dict 或 .dict.dz');
  if (missing.length > 0 && (kinds.has('ifo') || kinds.has('idx') || kinds.has('dict') || kinds.has('syn'))) {
    return `看到了 ${names}，还缺配套的 ${missing.join('、')}。它们就在同一个文件夹里，请用「选文件夹」把整个目录选上。`;
  }
  return `看到了 ${names}，但配不成一本词典。可以导入 .mdx，或 .ifo + .idx + .dict。`;
}

async function resourcesFrom(part: NamedBytes | undefined, notes: string[]): Promise<DictResources | undefined> {
  if (!part) return undefined;
  const blob = partBlob(part);
  if (blob.size > MAX_DICTIONARY_BYTES) {
    notes.push(
      `「${baseName(part.name)}」有 ${formatByteSize(blob.size)}，超过 2 GB，图片和发音这次没带上。词条本身可以查。`,
    );
    return undefined;
  }
  try {
    const media = await parseMdxBlob(blob);
    notes.push(`已读同目录的 ${baseName(part.name)}（${media.keys.length.toLocaleString('en-US')} 个图片或发音）。`);
    return {
      encoding: media.encoding,
      keys: media.keys,
      offsets: media.offsets,
      sizes: media.sizes,
      blocks: media.blocks,
      body: media.body,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    notes.push(`同目录的 ${baseName(part.name)} 没读成：${message}`);
    return undefined;
  }
}

async function stylesheetFrom(part: NamedBytes | undefined, notes: string[]): Promise<string | undefined> {
  if (!part) return undefined;
  const blob = partBlob(part);
  if (blob.size > MAX_STYLESHEET_BYTES) {
    notes.push(`「${baseName(part.name)}」超过 ${formatByteSize(MAX_STYLESHEET_BYTES)}，样式没套上。`);
    return undefined;
  }
  try {
    return sanitizeStylesheet(await textOf(part, MAX_STYLESHEET_BYTES));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    notes.push(`样式表没读成：${message}`);
    return undefined;
  }
}

function attach(
  parsed: ParsedDict,
  extras: { resources?: DictResources; stylesheet?: string; notes: string[] },
): ParsedDict {
  return {
    ...parsed,
    resources: extras.resources,
    stylesheet: extras.stylesheet,
    notes: extras.notes.length > 0 ? extras.notes : undefined,
  };
}

/**
 * Accept one or more dictionaries: a `.mdx` (with optional sibling `.mdd` /
 * `.css`), a StarDict set (`.ifo` + `.idx` + `.dict`, gzip/dictzip allowed),
 * or a zip that contains either. Files keep their relative folder so two
 * dictionaries in one directory don't get their indexes mixed.
 */
export async function parseAllDictionaryParts(
  parts: NamedBytes[],
  depth = 0,
): Promise<ParsedDict[]> {
  if (parts.length === 0) throw new Error('没有选中词典文件');
  if (depth < 2 && parts.length === 1 && kindOf(parts[0]!.name) === 'zip') {
    return parseAllDictionaryParts(await unzip(partBlob(parts[0]!)), depth + 1);
  }

  const groups = new Map<string, NamedBytes[]>();
  for (const part of parts) {
    const kind = kindOf(part.name);
    if (kind === 'other' || kind === 'zip') continue;
    const key = groupKey(part.name);
    const list = groups.get(key);
    if (list) list.push(part);
    else groups.set(key, [part]);
  }

  const found: ParsedDict[] = [];
  const used = new Set<string>();
  for (const [key, group] of groups) {
    const mdx = findKind(group, 'mdx');
    if (!mdx) continue;
    const blob = partBlob(mdx);
    assertPayload(mdx.name, blob.size);
    const notes: string[] = [];
    const parsed = titleFromName(mdx.name, await parseMdxBlob(blob));
    const resources = await resourcesFrom(findKind(group, 'mdd'), notes);
    const stylesheet = await stylesheetFrom(findKind(group, 'css'), notes);
    found.push(attach(parsed, { resources, stylesheet, notes }));
    used.add(key);
  }

  for (const [key, group] of groups) {
    if (used.has(key)) continue;
    const idx = findKind(group, 'idx');
    const dict = findKind(group, 'dict');
    if (!idx || !dict) continue;
    const ifo = findKind(group, 'ifo');
    const notes: string[] = [];
    if (!ifo) notes.push('这个文件夹里没有 .ifo，标题和词性按文件名处理。');
    const payload = await openDictBody(dict);
    let parsed = parseStarDict({
      ifo: ifo ? await textOf(ifo, 2 * 1024 * 1024) : '',
      idx: await inflateNamed(idx),
      body: payload.body,
      dictzip: payload.dictzip,
      fallbackTitle: stemOf(dict.name),
    });
    parsed = titleFromName(ifo?.name || dict.name, parsed);
    const syn = findKind(group, 'syn');
    if (syn) {
      try {
        parsed = withSynonyms(parsed, await inflateNamed(syn));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        notes.push(`同义词文件没读成：${message}`);
      }
    }
    found.push(attach(parsed, { notes }));
    used.add(key);
  }

  if (found.length === 0) throw new Error(missingMessage(groups));
  return found;
}

export async function parseDictionaryParts(
  parts: NamedBytes[],
  depth = 0,
): Promise<ParsedDict> {
  const all = await parseAllDictionaryParts(parts, depth);
  return all[0]!;
}
