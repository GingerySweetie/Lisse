import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMobi } from '../src/lib/mobi.ts';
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
  mobi.set(u16(1), 176);
  mobi.set(u32(opts.extraFlags ?? 0), 224);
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

test('an uncompressed mobi book keeps the title, author, and a chapter', () => {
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
  const parsed = parseMobi(file, 'spring.mobi');
  assert.equal(parsed.kind, 'book');
  if (parsed.kind !== 'book') return;
  assert.equal(parsed.title, '春之章');
  assert.equal(parsed.author, '理理');
  assert.match(parsed.content, /# 春/);
  assert.match(parsed.content, /夜来了/);
  assert.equal(parsed.toc[0]?.title, '春');
});

test('PalmDOC compression and a trailing entry still roundtrip', () => {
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
  const parsed = parseMobi(file, 'hello.mobi');
  assert.equal(parsed.kind, 'book');
  if (parsed.kind !== 'book') return;
  assert.match(parsed.content, /Hello/);
  assert.equal(parsed.content.includes('X'), false);
});

test('a prc without a MOBI header is still a book', () => {
  const text = utf8('平原上的风');
  const header = bytesOf([u16(1), [0, 0], u32(text.length), u16(1), u16(4096), u32(0)]);
  const file = pdb('平原', 'TEXt', 'REAd', [header, text]);
  const parsed = parseMobi(file, 'plain.prc');
  assert.equal(parsed.kind, 'book');
  if (parsed.kind !== 'book') return;
  assert.equal(parsed.title, '平原');
  assert.match(parsed.content, /平原上的风/);
});

test('cp1252 text decodes a latin1 character', () => {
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
  const parsed = parseMobi(file, 'cafe.mobi');
  assert.equal(parsed.kind, 'book');
  if (parsed.kind !== 'book') return;
  assert.match(parsed.content, /café/);
});

test('encrypted mobi is refused', () => {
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
  assert.throws(() => parseMobi(file, 'secret.mobi'), /加密/);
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
  const parsed = parseMobi(file, 'dict.prc');
  assert.equal(parsed.kind, 'dict');
  if (parsed.kind !== 'dict') return;
  assert.deepEqual(parsed.dict.keys, ['sync', 'synced', 'system']);
  assert.equal(parsed.dict.source, 'mobi');
  const opened = openParsed(parsed.dict);
  const sync = await readEntries(opened, 0, 1);
  assert.match(sync[0]?.body ?? '', /使同步/);
  assert.equal((sync[0]?.body ?? '').includes('synced'), false);
  const system = await readEntries(opened, 2, 1);
  assert.match(system[0]?.body ?? '', /系统/);
});

test('huff/cdic expands one byte per symbol', () => {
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
  const parsed = parseMobi(file, 'hi.mobi');
  assert.equal(parsed.kind, 'book');
  if (parsed.kind !== 'book') return;
  assert.equal(parsed.content, 'Hi');
});

function utf8(text) {
  return new TextEncoder().encode(text);
}
