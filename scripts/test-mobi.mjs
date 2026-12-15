import assert from 'node:assert/strict';
import test from 'node:test';
import { applyInflection } from '../src/lib/mobi-index.ts';
import { parseMobi, parseMobiBlob } from '../src/lib/mobi.ts';
import { openParsed, readEntries } from '../src/lib/dict/record.ts';

function u16(value) {
  return [(value >> 8) & 0xff, value & 0xff];
}

function u32(value) {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function bytesOf(parts) {
  const list = parts.map((part) => (part instanceof Uint8Array ? part : Uint8Array.from(part)));
  const out = new Uint8Array(list.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of list) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function ascii(text) {
  return Uint8Array.from([...text].map((ch) => ch.charCodeAt(0)));
}

function textBytes(text) {
  return new TextEncoder().encode(text);
}

function pdb(name, type, creator, records) {
  const count = records.length;
  const out = new Uint8Array(78 + count * 8 + records.reduce((sum, record) => sum + record.length, 0));
  const nameBytes = textBytes(name).subarray(0, 31);
  out.set(nameBytes, 0);
  out.set(ascii(type), 60);
  out.set(ascii(creator), 64);
  out[76] = (count >> 8) & 0xff;
  out[77] = count & 0xff;
  let cursor = 78 + count * 8;
  records.forEach((record, index) => {
    const at = 78 + index * 8;
    out.set(u32(cursor), at);
    out.set(record, cursor);
    cursor += record.length;
  });
  return out;
}

function exth(records) {
  const body = records.flatMap(([type, data]) => {
    const bytes = data instanceof Uint8Array ? data : textBytes(data);
    return [...u32(type), ...u32(bytes.length + 8), ...bytes];
  });
  const length = 12 + body.length;
  const padded = length + ((4 - (length % 4)) % 4);
  const out = new Uint8Array(padded);
  out.set(ascii('EXTH'), 0);
  out.set(u32(length), 4);
  out.set(u32(records.length), 8);
  out.set(body, 12);
  return out;
}

function mobiRecord(opts) {
  const palmdoc = bytesOf([
    u16(opts.compression),
    [0, 0],
    u32(opts.textLength),
    u16(opts.textCount),
    u16(4096),
    u16(opts.encryption ?? 0),
    [0, 0],
  ]);
  const mobi = new Uint8Array(232);
  mobi.set(ascii('MOBI'), 0);
  mobi.set(u32(232), 4);
  mobi.set(u32(2), 8);
  mobi.set(u32(opts.encoding ?? 65001), 12);
  mobi.set(u32(6), 20);
  for (let offset = 24; offset <= 76; offset += 4) mobi.set(u32(0xffffffff), offset);
  mobi.set(u32(opts.huffIndex ?? 0xffffffff), 96);
  mobi.set(u32(opts.huffCount ?? 0), 100);
  mobi.set(u32(0x40), 112);
  mobi.set(u16(opts.textStart ?? 1), 176);
  mobi.set(u32(opts.extraFlags ?? 0), 224);
  if (opts.orthIndex != null) mobi.set(u32(opts.orthIndex), 24);
  const tail = exth(opts.exth ?? []);
  const title = textBytes(opts.title ?? '');
  mobi.set(u32(16 + mobi.length + tail.length), 68);
  mobi.set(u32(title.length), 72);
  return bytesOf([palmdoc, mobi, tail, title]);
}

function palmdocEncode(bytes) {
  const out = [];
  for (const byte of bytes) {
    if (byte === 0 || (byte >= 0x09 && byte <= 0x7f)) out.push(byte);
    else out.push(1, byte);
  }
  return Uint8Array.from(out);
}

test('an uncompressed mobi book keeps the title, author, and a chapter', async () => {
  const html = utf8('<html><body><h1>春</h1><p>夜来了。</p></body></html>');
  const file = pdb('short', 'BOOK', 'MOBI', [
    mobiRecord({
      compression: 1,
      textLength: html.length,
      textCount: 1,
      title: '春之章',
      exth: [
        [100, '理理'],
        [503, '春之章'],
      ],
    }),
    html,
  ]);
  const parsed = await parseMobi(file, 'spring.mobi');
  assert.equal(parsed.kind, 'book');
  if (parsed.kind !== 'book') return;
  assert.equal(parsed.title, '春之章');
  assert.equal(parsed.author, '理理');
  assert.match(parsed.content, /# 春/);
  assert.match(parsed.content, /夜来了/);
  assert.equal(parsed.toc[0]?.title, '春');
});

test('PalmDOC compression and a trailing entry still roundtrip', async () => {
  const html = utf8('<p>Hello</p>');
  const compressed = palmdocEncode(html);
  const withTrailer = bytesOf([compressed, [0x80, 0x02]]);
  const file = pdb('Hello', 'BOOK', 'MOBI', [
    mobiRecord({
      compression: 2,
      textLength: html.length,
      textCount: 1,
      extraFlags: 0x2,
      title: 'Hello',
    }),
    withTrailer,
  ]);
  const parsed = await parseMobi(file, 'hello.mobi');
  assert.equal(parsed.kind, 'book');
  if (parsed.kind !== 'book') return;
  assert.match(parsed.content, /Hello/);
  assert.equal(parsed.content.includes('X'), false);
});

test('a prc without a MOBI header is still a book', async () => {
  const text = utf8('平原上的风');
  const header = bytesOf([u16(1), [0, 0], u32(text.length), u16(1), u16(4096), u32(0)]);
  const file = pdb('平原', 'TEXt', 'REAd', [header, text]);
  const parsed = await parseMobi(file, 'plain.prc');
  assert.equal(parsed.kind, 'book');
  if (parsed.kind !== 'book') return;
  assert.equal(parsed.title, '平原');
  assert.match(parsed.content, /平原上的风/);
});

test('cp1252 text decodes a latin1 character', async () => {
  const text = Uint8Array.from([0x63, 0x61, 0x66, 0xe9]);
  const file = pdb('Cafe', 'BOOK', 'MOBI', [
    mobiRecord({
      compression: 1,
      textLength: text.length,
      textCount: 1,
      encoding: 1252,
      title: 'Cafe',
    }),
    text,
  ]);
  const parsed = await parseMobi(file, 'cafe.mobi');
  assert.equal(parsed.kind, 'book');
  if (parsed.kind !== 'book') return;
  assert.match(parsed.content, /café/);
});

test('encrypted mobi is refused', async () => {
  const text = utf8('secret');
  const file = pdb('Secret', 'BOOK', 'MOBI', [
    mobiRecord({
      compression: 1,
      textLength: text.length,
      textCount: 1,
      encryption: 2,
      title: 'Secret',
    }),
    text,
  ]);
  await assert.rejects(() => parseMobi(file, 'secret.mobi'), /加密/);
});

test('idx entries become a dictionary, including an inflected form', async () => {
  const html = utf8(
    '<html><body>' +
      '<idx:entry><idx:orth value="sync">sync<idx:infl><idx:iform value="synced"/></idx:infl></idx:orth>' +
      '<p><b>v.</b> 使同步</p></idx:entry>' +
      '<idx:entry><idx:orth value="system">system</idx:orth><p>系统</p></idx:entry>' +
      '</body></html>',
  );
  const file = pdb('Dict', 'BOOK', 'MOBI', [
    mobiRecord({
      compression: 1,
      textLength: html.length,
      textCount: 1,
      title: '小词典',
      exth: [[103, '一本小词典']],
    }),
    html,
  ]);
  const parsed = await parseMobi(file, 'dict.prc');
  assert.equal(parsed.kind, 'dict');
  if (parsed.kind !== 'dict') return;
  assert.deepEqual(parsed.dict.keys, ['sync', 'synced', 'system']);
  assert.equal(parsed.dict.source, 'mobi');
  assert.equal(parsed.detected, 'Mobipocket');
  const opened = openParsed(parsed.dict);
  const sync = await readEntries(opened, 0, 1);
  assert.match(sync[0]?.body ?? '', /使同步/);
  assert.equal((sync[0]?.body ?? '').includes('synced'), false);
  const system = await readEntries(opened, 2, 1);
  assert.match(system[0]?.body ?? '', /系统/);
});

test('huff/cdic expands one byte per symbol', async () => {
  const phrases = 256;
  const offsets = [];
  const bodies = [];
  for (let i = 0; i < phrases; i++) {
    offsets.push(...u16(phrases * 2 + i * 3));
    bodies.push(0x80, 0x01, i);
  }
  const cdic = bytesOf([ascii('CDIC'), u32(16), u32(phrases), u32(8), offsets, bodies]);
  const dict1 = [];
  for (let i = 0; i < 256; i++) dict1.push(...u32((2 * i << 8) | 0x88));
  const huff = bytesOf([
    ascii('HUFF'),
    u32(0x18),
    u32(16),
    u32(16 + 1024),
    dict1,
    new Uint8Array(32 * 8),
  ]);
  const text = Uint8Array.from([0x48, 0x69]);
  const file = pdb('Hi', 'BOOK', 'MOBI', [
    mobiRecord({
      compression: 17480,
      textLength: 2,
      textCount: 1,
      title: 'Hi',
      huffIndex: 2,
      huffCount: 2,
    }),
    text,
    huff,
    cdic,
  ]);
  const parsed = await parseMobi(file, 'hi.mobi');
  assert.equal(parsed.kind, 'book');
  if (parsed.kind !== 'book') return;
  assert.equal(parsed.content, 'Hi');
});

function utf8(text) {
  return new TextEncoder().encode(text);
}

function ereaderHeader(compression, nonTextStart) {
  const header = new Uint8Array(132);
  header[0] = (compression >> 8) & 0xff;
  header[1] = compression & 0xff;
  header[6] = 0x62;
  header[7] = 0x40;
  header[12] = (nonTextStart >> 8) & 0xff;
  header[13] = nonTextStart & 0xff;
  header[34] = (2560 >> 8) & 0xff;
  header[35] = 2560 & 0xff;
  return header;
}

async function zlibWrap(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

test('an idx tag split across records is still a dictionary', async () => {
  const left = utf8('<idx:ent');
  const right = utf8('ry><idx:orth value="sync">sync</idx:orth><p>使同步</p></idx:entry>');
  const file = pdb('Split', 'BOOK', 'MOBI', [
    mobiRecord({
      compression: 1,
      textLength: left.length + right.length,
      textCount: 2,
      title: '切开',
    }),
    left,
    right,
  ]);
  const parsed = await parseMobi(file, 'split.mobi');
  assert.equal(parsed.kind, 'dict');
  if (parsed.kind !== 'dict') return;
  assert.equal(parsed.dict.source, 'mobi');
  assert.deepEqual(parsed.dict.keys, ['sync']);
});

test('a kf8 boundary prefers the half that has idx entries', async () => {
  const preview = utf8('<p>预览</p>');
  const html = utf8('<idx:entry><idx:orth value="sync">sync</idx:orth><p>使同步</p></idx:entry>');
  const file = pdb('Hybrid', 'BOOK', 'MOBI', [
    mobiRecord({
      compression: 1,
      textLength: preview.length,
      textCount: 1,
      title: '预览',
      exth: [[121, Uint8Array.from(u32(2))]],
    }),
    preview,
    mobiRecord({
      compression: 1,
      textLength: html.length,
      textCount: 1,
      textStart: 3,
      title: '牛津',
      exth: [[501, 'DICT']],
    }),
    html,
  ]);
  const parsed = await parseMobi(file, 'hybrid.mobi');
  assert.equal(parsed.kind, 'dict');
  if (parsed.kind !== 'dict') return;
  assert.equal(parsed.dict.title, '牛津');
  assert.equal(parsed.dict.source, 'mobi');
  assert.deepEqual(parsed.dict.keys, ['sync']);
});

test('an ereader prc dictionary stays a prc', async () => {
  const text = utf8('\\TITLE="口袋"\\AUTHOR="理理"\\Iaardvark\\I a mammal\\p\\Isync\\I 使同步');
  const file = pdb('口袋', 'PNRd', 'PPrs', [ereaderHeader(2, 2), palmdocEncode(text)]);
  const parsed = await parseMobi(file, 'pocket.prc');
  assert.equal(parsed.kind, 'dict');
  if (parsed.kind !== 'dict') return;
  assert.equal(parsed.dict.source, 'prc');
  assert.equal(parsed.dict.title, '口袋');
  assert.deepEqual(parsed.dict.keys, ['aardvark', 'sync']);
  const opened = openParsed(parsed.dict);
  const sync = await readEntries(opened, 1, 1);
  assert.match(sync[0]?.body ?? '', /使同步/);
  assert.equal(sync[0]?.kind, 'html');
});

test('an ereader prc with zlib compression opens', async () => {
  const text = utf8('\\Ialpha\\I first\\Ibeta\\I second');
  const file = pdb('Z', 'PNRd', 'PPrs', [ereaderHeader(10, 2), await zlibWrap(text)]);
  const parsed = await parseMobi(file, 'z.prc');
  assert.equal(parsed.kind, 'dict');
  if (parsed.kind !== 'dict') return;
  assert.equal(parsed.dict.source, 'prc');
  assert.deepEqual(parsed.dict.keys, ['alpha', 'beta']);
});

test('an encrypted ereader prc is refused', async () => {
  const file = pdb('Drm', 'PNRd', 'PPrs', [ereaderHeader(260, 2), utf8('x')]);
  await assert.rejects(() => parseMobi(file, 'drm.prc'), /加密/);
});

test('parsing reports the detected format apart from the filename', async () => {
  const text = utf8('<p>Hello</p>');
  const file = pdb('Hello', 'BOOK', 'MOBI', [
    mobiRecord({
      compression: 1,
      textLength: text.length,
      textCount: 1,
      title: 'Hello',
    }),
    text,
  ]);
  const phases = [];
  const formats = [];
  await parseMobiBlob(new Blob([file]), 'hello.prc', (progress) => {
    phases.push(progress.phase);
    formats.push(progress.format);
    assert.equal(typeof progress.done, 'number');
    assert.ok(progress.total >= progress.done);
  });
  assert.ok(formats.includes('Mobipocket'));
  assert.ok(phases.includes('正在读取正文'));
});

test('a truncated file is named from its extension', async () => {
  await assert.rejects(() => parseMobi(Uint8Array.of(1, 2, 3), 'oxford.mobi'), /MOBI/);
  await assert.rejects(() => parseMobi(Uint8Array.of(1, 2, 3), 'real.prc'), /PRC/);
});

test('a mobi header with an unknown compression fails while decompressing', async () => {
  const file = pdb('Bad', 'BOOK', 'MOBI', [
    mobiRecord({ compression: 99, textLength: 1, textCount: 1, title: '坏' }),
    utf8('x'),
  ]);
  await assert.rejects(() => parseMobiBlob(new Blob([file]), 'bad.prc'), (error) => {
    assert.equal(error.stage, 'decompress');
    assert.equal(error.format, 'Mobipocket');
    assert.match(error.message, /压缩/);
    return true;
  });
});

test('a palm file of another type names that type', async () => {
  const file = pdb('X', 'DATA', 'abcd', [new Uint8Array(16)]);
  await assert.rejects(() => parseMobi(file, 'x.prc'), /DATA/);
});

function mobiVarint(value) {
  const bytes = [0x80 | (value & 0x7f)];
  let rest = value >>> 7;
  while (rest > 0) {
    bytes.unshift(rest & 0x7f);
    rest >>>= 7;
  }
  return bytes;
}

function orthMeta(indexRecords, entryCount) {
  const tagx = bytesOf([
    ascii('TAGX'),
    u32(24),
    u32(1),
    [0x01, 0x01, 0x01, 0x00],
    [0x02, 0x01, 0x02, 0x00],
    [0x00, 0x00, 0x00, 0x01],
  ]);
  const header = new Uint8Array(192);
  header.set(ascii('INDX'), 0);
  header.set(u32(192), 4);
  header.set(u32(indexRecords), 0x18);
  header.set(u32(65001), 0x1c);
  header.set(u32(entryCount), 0x24);
  return bytesOf([header, tagx]);
}

function orthRecord(entries) {
  const body = [];
  const offsets = [];
  for (const entry of entries) {
    offsets.push(body.length);
    const label = entry.labelBytes ?? utf8(entry.label);
    body.push(label.length, ...label, 0x03, ...mobiVarint(entry.start), ...mobiVarint(entry.length));
  }
  const headerSize = 0x20;
  const idxtAt = headerSize + body.length;
  const idxt = [...ascii('IDXT')];
  for (const offset of offsets) idxt.push(...u16(headerSize + offset));
  const header = new Uint8Array(headerSize);
  header.set(ascii('INDX'), 0);
  header.set(u32(headerSize), 4);
  header.set(u32(idxtAt), 0x14);
  header.set(u32(entries.length), 0x18);
  return bytesOf([header, Uint8Array.from(body), Uint8Array.from(idxt)]);
}

test('an ORDT index resolves headwords independently of entry HTML', async () => {
  const body = utf8('<p>同时发生</p>');
  const meta = orthMeta(1, 1);
  meta.set(u32(65002), 0x1c);
  meta.set(u32(4), 0xa8);
  meta.set(u32(meta.length), 0xb0);
  const table = bytesOf([ascii('ORDT'), ...Array.from('sync', ch => u16(ch.charCodeAt(0)))]);
  const file = pdb('Indexed', 'BOOK', 'MOBI', [
    mobiRecord({ compression: 1, textLength: body.length, textCount: 1, orthIndex: 2 }),
    body,
    bytesOf([meta, table]),
    orthRecord([{ labelBytes: bytesOf([u16(0), u16(1), u16(2), u16(3)]), start: 0, length: body.length }]),
  ]);
  const parsed = await parseMobiBlob(new Blob([file]), 'indexed.mobi');
  assert.equal(parsed.kind, 'dict');
  assert.deepEqual(parsed.dict.keys, ['sync']);
  assert.match((await readEntries(openParsed(parsed.dict), 0, 1))[0].body, /同时发生/);
});

test('a kindle index supplies headwords when the text has no idx tags', async () => {
  const syncBody = utf8('<p>sync 使同步</p>');
  const systemBody = utf8('<p>system 系统</p>');
  const text = bytesOf([syncBody, systemBody]);
  const file = pdb('牛津', 'BOOK', 'MOBI', [
    mobiRecord({
      compression: 1,
      textLength: text.length,
      textCount: 1,
      title: '牛津',
      orthIndex: 2,
      exth: [[501, 'DICT']],
    }),
    text,
    orthMeta(1, 2),
    orthRecord([
      { label: 'sync', start: 0, length: syncBody.length },
      { label: 'system', start: syncBody.length, length: systemBody.length },
    ]),
  ]);
  const parsed = await parseMobi(file, '[1_16]牛津.mobi');
  assert.equal(parsed.kind, 'dict');
  if (parsed.kind !== 'dict') return;
  assert.equal(parsed.dict.source, 'mobi');
  assert.equal(parsed.dict.title, '牛津');
  assert.deepEqual(parsed.dict.keys, ['sync', 'system']);
  assert.match((parsed.dict.notes ?? []).join(''), /索引/);
  const opened = openParsed(parsed.dict);
  const sync = await readEntries(opened, 0, 1);
  assert.match(sync[0]?.body ?? '', /使同步/);
  const system = await readEntries(opened, 1, 1);
  assert.match(system[0]?.body ?? '', /系统/);
});

test('an inflection rule builds the inflected form from the end', () => {
  assert.equal(applyInflection('sync', Uint8Array.from([0x02, 0x64, 0x65])), 'synced');
});

test('parseMobiBlob reads the same dictionary', async () => {
  const html = utf8('<idx:entry><idx:orth value="sync">sync</idx:orth><p>使同步</p></idx:entry>');
  const file = pdb('Blob', 'BOOK', 'MOBI', [
    mobiRecord({
      compression: 1,
      textLength: html.length,
      textCount: 1,
      title: '切片',
    }),
    html,
  ]);
  const parsed = await parseMobiBlob(new Blob([file]), 'blob.azw3');
  assert.equal(parsed.kind, 'dict');
  if (parsed.kind !== 'dict') return;
  assert.equal(parsed.dict.source, 'mobi');
  assert.deepEqual(parsed.dict.keys, ['sync']);
});

async function importedRows(dict) {
  const opened = openParsed(dict);
  return readEntries(opened, 0, dict.keys.length);
}

test('an ereader dictionary keeps the same entries under either extension', async () => {
  const text = utf8('\\TITLE="口袋"\\AUTHOR="理理"\\Iaardvark\\I a mammal\\p\\Isync\\I 使同步');
  const bytes = pdb('口袋', 'PNRd', 'PPrs', [ereaderHeader(2, 2), palmdocEncode(text)]);
  const asPrc = await parseMobiBlob(new Blob([bytes]), 'pocket.prc');
  const asMobi = await parseMobiBlob(new Blob([bytes]), 'pocket.mobi');
  assert.equal(asPrc.kind, 'dict');
  assert.equal(asMobi.kind, 'dict');
  if (asPrc.kind !== 'dict' || asMobi.kind !== 'dict') return;
  assert.equal(asPrc.detected, 'eReader');
  assert.equal(asMobi.detected, 'eReader');
  const prcRows = await importedRows(asPrc.dict);
  const mobiRows = await importedRows(asMobi.dict);
  assert.deepEqual(
    prcRows.map((row) => row.headword),
    ['aardvark', 'sync'],
  );
  assert.deepEqual(
    prcRows.map((row) => row.headword),
    mobiRows.map((row) => row.headword),
  );
  assert.deepEqual(
    prcRows.map((row) => row.body),
    mobiRows.map((row) => row.body),
  );
  assert.match(prcRows[1]?.body ?? '', /使同步/);
});

test('a kindle index dictionary keeps the same entries under either extension', async () => {
  const syncBody = utf8('<p>sync 使同步</p>');
  const systemBody = utf8('<p>system 系统</p>');
  const text = bytesOf([syncBody, systemBody]);
  const bytes = pdb('牛津', 'BOOK', 'MOBI', [
    mobiRecord({
      compression: 1,
      textLength: text.length,
      textCount: 1,
      title: '牛津',
      orthIndex: 2,
      exth: [[501, 'DICT']],
    }),
    text,
    orthMeta(1, 2),
    orthRecord([
      { label: 'sync', start: 0, length: syncBody.length },
      { label: 'system', start: syncBody.length, length: systemBody.length },
    ]),
  ]);
  const asMobi = await parseMobiBlob(new Blob([bytes]), '[1_16]牛津.mobi');
  const asPrc = await parseMobiBlob(new Blob([bytes]), '[1_16]牛津.prc');
  assert.equal(asMobi.kind, 'dict');
  assert.equal(asPrc.kind, 'dict');
  if (asMobi.kind !== 'dict' || asPrc.kind !== 'dict') return;
  assert.equal(asMobi.detected, 'Mobipocket');
  assert.equal(asPrc.detected, 'Mobipocket');
  const mobiRows = await importedRows(asMobi.dict);
  const prcRows = await importedRows(asPrc.dict);
  assert.deepEqual(
    mobiRows.map((row) => [row.headword, row.body]),
    prcRows.map((row) => [row.headword, row.body]),
  );
  assert.deepEqual(
    mobiRows.map((row) => row.headword),
    ['sync', 'system'],
  );
  assert.match(mobiRows[0]?.body ?? '', /使同步/);
  assert.match(mobiRows[1]?.body ?? '', /系统/);
});

test('a palmdoc book keeps its text under either extension', async () => {
  const text = utf8('平原上的风');
  const header = bytesOf([u16(1), [0, 0], u32(text.length), u16(1), u16(4096), u32(0)]);
  const bytes = pdb('平原', 'TEXt', 'REAd', [header, text]);
  const asPrc = await parseMobiBlob(new Blob([bytes]), 'plain.prc');
  const asMobi = await parseMobiBlob(new Blob([bytes]), 'plain.mobi');
  assert.equal(asPrc.kind, 'book');
  assert.equal(asMobi.kind, 'book');
  if (asPrc.kind !== 'book' || asMobi.kind !== 'book') return;
  assert.equal(asPrc.detected, 'PalmDOC');
  assert.equal(asMobi.detected, 'PalmDOC');
  assert.match(asPrc.content, /平原上的风/);
  assert.equal(asPrc.content, asMobi.content);
});

test('an unknown palm type with compression byte 1 and a broken header is not palmdoc', async () => {
  const header = new Uint8Array(16);
  header[1] = 1;
  header[8] = 0;
  header[9] = 40;
  const bytes = pdb('X', 'DATA', 'zzzz', [header, utf8('不是正文')]);
  await assert.rejects(() => parseMobiBlob(new Blob([bytes]), 'odd.pdb'), (error) => {
    assert.equal(error.stage, 'container');
    assert.equal(error.format, undefined);
    assert.match(error.message, /DATA/);
    return true;
  });
  const short = pdb('Y', 'DATA', 'zzzz', [Uint8Array.of(0x00, 0x01, 0x00, 0x00)]);
  await assert.rejects(() => parseMobiBlob(new Blob([short]), 'short.pdb'), (error) => {
    assert.equal(error.stage, 'container');
    assert.equal(error.format, undefined);
    return true;
  });
});

test('type BOOK without a MOBI header is PalmDOC even when the name says mobi', async () => {
  const text = utf8('只有正文');
  const header = bytesOf([u16(1), [0, 0], u32(text.length), u16(1), u16(4096), u32(0)]);
  const bytes = pdb('书', 'BOOK', 'xxxx', [header, text]);
  const parsed = await parseMobiBlob(new Blob([bytes]), 'book.mobi');
  assert.equal(parsed.kind, 'book');
  if (parsed.kind !== 'book') return;
  assert.equal(parsed.detected, 'PalmDOC');
  assert.match(parsed.content, /只有正文/);
});
