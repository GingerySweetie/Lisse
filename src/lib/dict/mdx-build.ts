import {
  adler32,
  concatBytes,
  deflateZlib,
  escapeHtml,
  utf16le,
  utf8,
  writeU16,
  writeU32,
  writeU64,
} from './bytes.ts';
import { fastEncrypt, indexCipherKey } from './ripemd.ts';

export interface MdxBuildEntry {
  key: string;
  definition: string;
}

async function compressBlock(raw: Uint8Array): Promise<Uint8Array> {
  const zipped = await deflateZlib(raw);
  const sum = adler32(raw);
  const out = new Uint8Array(8 + zipped.length);
  out[0] = 2;
  out[4] = (sum >>> 24) & 0xff;
  out[5] = (sum >>> 16) & 0xff;
  out[6] = (sum >>> 8) & 0xff;
  out[7] = sum & 0xff;
  out.set(zipped, 8);
  return out;
}

function xmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;');
}

/**
 * Build a small MDX (engine 1.2 or 2.0) for the sample shelf dictionary
 * and for tests. Headwords are stored in case-insensitive alphabetical order.
 */
export async function buildMdx(opts: {
  title: string;
  description?: string;
  entries: MdxBuildEntry[];
  version?: 1.2 | 2;
  encryptIndex?: boolean;
}): Promise<Uint8Array> {
  if (opts.entries.length === 0) throw new Error('至少要有一条词');
  const wide = (opts.version ?? 2) >= 2;
  const entries = [...opts.entries].sort((a, b) => {
    const left = a.key.toLowerCase();
    const right = b.key.toLowerCase();
    if (left < right) return -1;
    if (left > right) return 1;
    return 0;
  });

  let recordOffset = 0;
  const keyParts: Uint8Array[] = [];
  const recordParts: Uint8Array[] = [];
  for (const entry of entries) {
    const record = utf8(`${entry.definition}\0`);
    keyParts.push(wide ? writeU64(recordOffset) : writeU32(recordOffset));
    keyParts.push(utf8(`${entry.key}\0`));
    recordParts.push(record);
    recordOffset += record.length;
  }
  const keyRaw = concatBytes(keyParts);
  const recordRaw = concatBytes(recordParts);
  const keyBlock = await compressBlock(keyRaw);
  const recordBlock = await compressBlock(recordRaw);

  const first = utf8(entries[0]!.key);
  const last = utf8(entries[entries.length - 1]!.key);
  const infoRaw = wide
    ? concatBytes([
        writeU64(entries.length),
        writeU16(first.length),
        first,
        new Uint8Array([0]),
        writeU16(last.length),
        last,
        new Uint8Array([0]),
        writeU64(keyBlock.length),
        writeU64(keyRaw.length),
      ])
    : concatBytes([
        new Uint8Array([first.length + 1]),
        first,
        new Uint8Array([0]),
        new Uint8Array([last.length + 1]),
        last,
        new Uint8Array([0]),
        writeU32(keyBlock.length),
        writeU32(keyRaw.length),
      ]);
  let infoBlock = await compressBlock(infoRaw);
  if (opts.encryptIndex) {
    const encrypted = fastEncrypt(infoBlock.subarray(8), indexCipherKey(infoBlock.subarray(4, 8)));
    infoBlock = concatBytes([infoBlock.subarray(0, 8), encrypted]);
  }

  const versionText = wide ? '2.0' : '1.2';
  const headerText =
    `<Dictionary GeneratedByEngineVersion="${versionText}" RequiredEngineVersion="${versionText}" ` +
    `Encrypted="${opts.encryptIndex ? '2' : 'No'}" Encoding="UTF-8" Format="Html" ` +
    `Title="${xmlAttr(opts.title)}" Description="${xmlAttr(opts.description ?? '')}"></Dictionary>`;
  const header = utf16le(headerText);
  const headerSum = adler32(header);
  const headerSumBytes = new Uint8Array([
    headerSum & 0xff,
    (headerSum >> 8) & 0xff,
    (headerSum >> 16) & 0xff,
    (headerSum >> 24) & 0xff,
  ]);

  const keywordHead = wide
    ? concatBytes([
        writeU64(1),
        writeU64(entries.length),
        writeU64(infoRaw.length),
        writeU64(infoBlock.length),
        writeU64(keyBlock.length),
      ])
    : concatBytes([
        writeU32(1),
        writeU32(entries.length),
        writeU32(infoBlock.length),
        writeU32(keyBlock.length),
      ]);
  const parts = [
    writeU32(header.length),
    header,
    headerSumBytes,
    keywordHead,
  ];
  if (wide) parts.push(writeU32(adler32(keywordHead)));
  parts.push(infoBlock, keyBlock);
  const recordHead = wide
    ? concatBytes([
        writeU64(1),
        writeU64(entries.length),
        writeU64(16),
        writeU64(recordBlock.length),
        writeU64(recordBlock.length),
        writeU64(recordRaw.length),
      ])
    : concatBytes([
        writeU32(1),
        writeU32(entries.length),
        writeU32(8),
        writeU32(recordBlock.length),
        writeU32(recordBlock.length),
        writeU32(recordRaw.length),
      ]);
  parts.push(recordHead, recordBlock);
  return concatBytes(parts);
}

const SAMPLE_KEYS = [
  '404',
  'apple',
  'art',
  'banana',
  'book',
  'cat',
  'code',
  'day',
  'dog',
  'echo',
  'end',
  'fish',
  'good',
  'house',
  'idea',
  'jump',
  'kind',
  'light',
  'moon',
  'night',
  'open',
  'page',
  'quiet',
  'rain',
  'sad',
  'salt',
  'same',
  'sand',
  'say',
  'school',
  'sea',
  'see',
  'set',
  'ship',
  'shop',
  'short',
  'sit',
  'size',
  'sky',
  'sleep',
  'small',
  'snow',
  'so',
  'soft',
  'some',
  'song',
  'soon',
  'sound',
  'space',
  'speak',
  'star',
  'start',
  'stay',
  'still',
  'stop',
  'story',
  'study',
  'such',
  'sun',
  'swim',
  'syllable',
  'symbol',
  'sync',
  'synchronization',
  'syntax',
  'system',
  'syzygy',
  'time',
  'tree',
  'under',
  'voice',
  'water',
  'xray',
  'year',
  'zero',
  '苹果',
  '词典',
];

function sampleDefinition(key: string): string {
  if (key === 'sync') {
    return (
      '<div><p><b>sync</b> <i>/sɪŋk/</i></p>' +
      '<p><b>v.</b> 使同步；同时发生；对齐</p>' +
      '<p><b>n.</b> 同步</p>' +
      '<p>The two clocks <b>sync</b> at midnight.<br/>这两只钟在午夜同步。</p>' +
      '<p>参见 <a href="entry://system">system</a></p></div>'
    );
  }
  if (key === 'system') {
    return '<div><p><b>system</b> <i>/ˈsɪstəm/</i></p><p><b>n.</b> 系统；体系；制度</p><p>The school system is changing. 学校体系正在变化。</p></div>';
  }
  if (key === 'apple') {
    return '<div><p><b>apple</b> <i>/ˈæpl/</i></p><p><b>n.</b> 苹果</p><p>She ate an apple. 她吃了一个苹果。</p></div>';
  }
  if (key === '404') {
    return '<div><p><b>404</b></p><p><b>n.</b> 未找到；也用来指查无此词</p></div>';
  }
  if (key === '苹果') {
    return '<div><p><b>苹果</b> <i>píngguǒ</i></p><p><b>n.</b> apple</p><p>一个苹果，a piece of fruit.</p></div>';
  }
  if (key === '词典') {
    return '<div><p><b>词典</b> <i>cídiǎn</i></p><p><b>n.</b> dictionary</p><p>一本双语词典。A bilingual dictionary.</p></div>';
  }
  if (key === 'syzygy') {
    return '<div><p><b>syzygy</b> <i>/ˈsɪzɪdʒi/</i></p><p><b>n.</b> 朔望；三星一线</p><p>S 段的最后一组，和 sync 一样落在 SY。</p></div>';
  }
  return `<p><b>${escapeHtml(key)}</b> <i>n.</i> 示例词条「${escapeHtml(key)}」的双语释义。</p>`;
}

export async function buildSampleMdx(): Promise<Uint8Array> {
  return buildMdx({
    title: '示例 · 小词典',
    description: '一本用来试查词和字母厚度的双语小词典。S 最厚，SY 在 S 的末段。',
    entries: SAMPLE_KEYS.map((key) => ({
      key,
      definition: sampleDefinition(key),
    })),
  });
}
