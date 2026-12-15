/**
 * MDX / StarDict parsing, lookup, and the alphabet-thickness index.
 * Run: node --experimental-strip-types --test scripts/test-dictionary.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { bandAt, findEntry, pageStartFor } from '../src/lib/dict/bands.ts';
import { parseAllDictionaryParts, parseDictionaryParts } from '../src/lib/dict/container.ts';
import { lookupWordFromHref } from '../src/lib/dict/html.ts';
import { dictionaryTooBigMessage, MAX_DICTIONARY_BYTES } from '../src/lib/dict/limits.ts';
import { embedLocalMedia } from '../src/lib/dict/media.ts';
import { loadResource, openParsed, readEntries } from '../src/lib/dict/record.ts';
import { decompressLzo1x } from '../src/lib/dict/lzo.ts';
import { buildMdx, buildSampleMdx } from '../src/lib/dict/mdx-build.ts';
import { parseMdx } from '../src/lib/dict/mdx.ts';
import { fastDecrypt, fastEncrypt, ripemd128, toHex } from '../src/lib/dict/ripemd.ts';

const text = new TextEncoder();

function utf8(value) {
  return text.encode(value);
}

test('ripemd128 matches the published empty, a, and abc digests', () => {
  assert.equal(toHex(ripemd128(new Uint8Array())), 'cdf26213a150dc3ecb610f18f6b38b46');
  assert.equal(toHex(ripemd128(utf8('a'))), '86be7afa339d0fc7cfc785e72f578d33');
  assert.equal(toHex(ripemd128(utf8('abc'))), 'c14a12199c66e4ba84636b0f69144c77');
});

test('MDict index cipher roundtrips', () => {
  const key = ripemd128(utf8('dict-key'));
  const payload = utf8('keyword index payload');
  assert.deepEqual(fastDecrypt(fastEncrypt(payload, key), key), payload);
});

test('lzo1x inflates literal runs and a short match', () => {
  const hello = Uint8Array.from([22, ...utf8('hello'), 17, 0, 0]);
  assert.equal(new TextDecoder().decode(decompressLzo1x(hello)), 'hello');

  const abc = Uint8Array.from([20, ...utf8('abc'), 17, 0, 0]);
  assert.equal(new TextDecoder().decode(decompressLzo1x(abc)), 'abc');

  const repeated = Uint8Array.from([21, ...utf8('abcd'), 108, 0, 17, 0, 0]);
  assert.equal(new TextDecoder().decode(decompressLzo1x(repeated)), 'abcdabcd');

  const plain = Uint8Array.from([2, ...utf8('abcde'), 17, 0, 0]);
  assert.equal(new TextDecoder().decode(decompressLzo1x(plain)), 'abcde');
});

test('lookup links accept entry:// and bword://', () => {
  assert.equal(lookupWordFromHref('entry://system'), 'system');
  assert.equal(lookupWordFromHref('bword://sync%20up'), 'sync up');
  assert.equal(lookupWordFromHref('https://example.com'), null);
});

test('sample MDX: sync is the full bilingual entry, and SY is the tail of S', async () => {
  const nav = openParsed(await parseMdx(await buildSampleMdx()));
  const sync = findEntry(nav, 'SYNC');
  assert.ok(sync);
  assert.equal(sync.exact, true);
  assert.equal(nav.keys[sync.index], 'sync');

  const near = findEntry(nav, 'syn');
  assert.ok(near);
  assert.equal(near.exact, false);
  assert.equal(nav.keys[near.index], 'sync');

  const letterS = nav.bands.find((band) => band.label === 'S');
  const letterA = nav.bands.find((band) => band.label === 'A');
  assert.ok(letterS && letterA);
  assert.ok(letterS.count > letterA.count);
  const sy = letterS.children.at(-1);
  const st = letterS.children.find((band) => band.label === 'ST');
  assert.ok(sy && st);
  assert.equal(sy.label, 'SY');
  assert.ok(st.start < sy.start);
  assert.equal(sy.start + sy.count, letterS.start + letterS.count);
  assert.equal(nav.keys[sy.start - 1], 'swim');
  assert.equal(nav.keys[sy.start], 'syllable');
  assert.ok(sync.index >= sy.start && sync.index < sy.start + sy.count);
  assert.equal(bandAt(letterS.children, sync.index)?.label, 'SY');

  const page = await readEntries(nav, pageStartFor(sync.index), 5);
  const syncEntry = page.find((entry) => entry.headword === 'sync');
  assert.ok(syncEntry);
  assert.match(syncEntry.body, /使同步/);
  assert.match(syncEntry.body, /这两只钟在午夜同步/);
  assert.match(syncEntry.body, /entry:\/\/system/);

  const apple = await readEntries(nav, findEntry(nav, 'apple').index, 1);
  assert.match(apple[0].body, /苹果/);
  const last = await readEntries(nav, nav.keys.length - 1, 1);
  assert.equal(last[0].headword, '词典');
  assert.match(last[0].body, /dictionary/i);
  const first = await readEntries(nav, 0, 1);
  assert.equal(first[0].headword, '404');
});

test('MDX 2.0 with an encrypted keyword index still opens', async () => {
  const bytes = await buildMdx({
    title: 'Locked',
    version: 2,
    encryptIndex: true,
    entries: [
      { key: 'sync', definition: '<p>使同步</p>' },
      { key: 'apple', definition: '<p>苹果</p>' },
    ],
  });
  const parsed = await parseMdx(bytes);
  assert.deepEqual(parsed.keys, ['apple', 'sync']);
  const entry = await readEntries(openParsed(parsed), 1, 1);
  assert.match(entry[0].body, /使同步/);
});

test('MDX 1.2 roundtrips a definition', async () => {
  const bytes = await buildMdx({
    title: 'Old',
    version: 1.2,
    entries: [
      { key: 'sync', definition: '<p>使同步</p>' },
      { key: 'zebra', definition: '<p>斑马</p>' },
    ],
  });
  const parsed = await parseMdx(bytes);
  assert.equal(parsed.keys.at(-1), 'zebra');
  const entry = await readEntries(openParsed(parsed), parsed.keys.length - 1, 1);
  assert.match(entry[0].body, /斑马/);
});

function buildStarDict(entries) {
  const sorted = [...entries].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const idx = [];
  const dict = [];
  let offset = 0;
  for (const [word, html] of sorted) {
    const payload = utf8(`${html}\0`);
    idx.push(utf8(`${word}\0`));
    const off = new Uint8Array(4);
    const size = new Uint8Array(4);
    new DataView(off.buffer).setUint32(0, offset);
    new DataView(size.buffer).setUint32(0, payload.length);
    idx.push(off, size);
    dict.push(payload);
    offset += payload.length;
  }
  const idxBytes = concat(idx);
  const dictBytes = concat(dict);
  const ifo =
    "StarDict's dict ifo file\n" +
    'version=2.4.2\n' +
    `wordcount=${sorted.length}\n` +
    `idxfilesize=${idxBytes.length}\n` +
    'bookname=Sample Star\n' +
    'sametypesequence=h\n';
  return { ifo, idx: idxBytes, dict: dictBytes };
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

const STAR_ENTRIES = [
  ['apple', '<p><b>apple</b> n. 苹果</p>'],
  ['sync', '<p><b>sync</b> v. 使同步</p>'],
  ['system', '<p><b>system</b> n. 系统</p>'],
];

test('StarDict html entries and a zipped set both open', async () => {
  const built = buildStarDict(STAR_ENTRIES);
  const loose = await parseDictionaryParts([
    { name: 'mini.ifo', data: utf8(built.ifo) },
    { name: 'mini.idx', data: built.idx },
    { name: 'mini.dict', data: built.dict },
  ]);
  assert.equal(loose.title, 'Sample Star');
  assert.equal(loose.source, 'stardict');
  const nav = openParsed(loose);
  const sync = findEntry(nav, 'sync');
  const entry = await readEntries(nav, sync.index, 1);
  assert.equal(entry[0].kind, 'html');
  assert.match(entry[0].body, /使同步/);

  const zip = new JSZip();
  zip.file('pack/mini.ifo', built.ifo);
  zip.file('pack/mini.idx', built.idx);
  zip.file('pack/mini.dict', built.dict);
  const zipped = new Uint8Array(await zip.generateAsync({ type: 'arraybuffer' }));
  const fromZip = await parseDictionaryParts([{ name: 'mini.zip', data: zipped }]);
  assert.equal(fromZip.keys.length, 3);
  assert.equal(fromZip.title, 'Sample Star');
});

test('dictzip-style .dict.dz is read as gzip', async () => {
  const built = buildStarDict(STAR_ENTRIES);
  const stream = new Blob([built.dict]).stream().pipeThrough(new CompressionStream('gzip'));
  const dz = new Uint8Array(await new Response(stream).arrayBuffer());
  const parsed = await parseDictionaryParts([
    { name: 'mini.ifo', data: utf8(built.ifo) },
    { name: 'mini.idx.gz', data: await gzipBytes(built.idx) },
    { name: 'mini.dict.dz', data: dz },
  ]);
  const entry = await readEntries(openParsed(parsed), findEntry(openParsed(parsed), 'apple').index, 1);
  assert.match(entry[0].body, /苹果/);
});

async function gzipBytes(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function le16(value) {
  return Uint8Array.of(value & 0xff, (value >> 8) & 0xff);
}

async function deflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Real dictzip: gzip extra field 'RA' plus independent raw-deflate chunks. */
async function buildDictzip(raw, chunkLength) {
  const chunks = [];
  const sizes = [];
  for (let i = 0; i < raw.length; i += chunkLength) {
    const part = raw.subarray(i, Math.min(raw.length, i + chunkLength));
    const zipped = await deflateRaw(part);
    assert.ok(zipped.length <= 0xffff);
    chunks.push(zipped);
    sizes.push(zipped.length);
  }
  const subLen = 6 + sizes.length * 2;
  const extra = new Uint8Array(4 + subLen);
  extra[0] = 0x52;
  extra[1] = 0x41;
  extra.set(le16(subLen), 2);
  extra.set(le16(1), 4);
  extra.set(le16(chunkLength), 6);
  extra.set(le16(sizes.length), 8);
  sizes.forEach((size, index) => extra.set(le16(size), 10 + index * 2));
  const header = new Uint8Array(12 + extra.length);
  header.set([0x1f, 0x8b, 8, 0x04, 0, 0, 0, 0, 0, 255]);
  header.set(le16(extra.length), 10);
  header.set(extra, 12);
  return concat([header, ...chunks]);
}

test('a folder keeps companion files, and a missing one says which', async () => {
  const built = buildStarDict(STAR_ENTRIES);
  const dz = await buildDictzip(built.dict, 24);
  assert.ok(dz.length < built.dict.length || dz[0] === 0x1f);
  const parsed = await parseDictionaryParts([
    { name: '牛津/牛津.ifo', data: utf8(built.ifo) },
    { name: '牛津/牛津.idx.dz', data: await buildDictzip(built.idx, 32) },
    { name: '牛津/牛津.dict.dz', data: dz },
    { name: '别的/readme.txt', data: utf8('ignore me') },
  ]);
  assert.equal(parsed.title, 'Sample Star');
  const nav = openParsed(parsed);
  const sync = await readEntries(nav, findEntry(nav, 'sync').index, 1);
  assert.match(sync[0].body, /使同步/);

  await assert.rejects(
    () =>
      parseDictionaryParts([
        { name: '牛津/牛津.ifo', data: utf8(built.ifo) },
        { name: '牛津/牛津.idx', data: built.idx },
      ]),
    /还缺配套的/,
  );
});

test('two dictionaries in one folder stay separate', async () => {
  const first = buildStarDict(STAR_ENTRIES);
  const second = buildStarDict([['zeta', '<p>最后</p>']]);
  const all = await parseAllDictionaryParts([
    { name: 'one/one.ifo', data: utf8(first.ifo) },
    { name: 'one/one.idx', data: first.idx },
    { name: 'one/one.dict', data: first.dict },
    { name: 'two/two.ifo', data: utf8(second.ifo) },
    { name: 'two/two.idx', data: second.idx },
    { name: 'two/two.dict', data: second.dict },
  ]);
  assert.equal(all.length, 2);
  assert.deepEqual(all.map((dict) => dict.keys.length).sort(), [1, 3]);
});

test('sibling mdd and css are read with the mdx', async () => {
  const mdx = await buildMdx({
    title: 'With media',
    entries: [{ key: 'sync', definition: '<p>使同步</p><img src="file://pic.png"><a href="sound://say.mp3">听</a>' }],
  });
  const mdd = await buildMdx({
    title: 'media',
    entries: [
      { key: '\\pic.png', definition: 'PNGDATA' },
      { key: 'say.mp3', definition: 'MP3DATA' },
    ],
  });
  const parsed = await parseDictionaryParts([
    { name: '牛津/牛津.mdx', data: mdx },
    { name: '牛津/牛津.mdd', data: mdd },
    { name: '牛津/牛津.css', data: utf8('@import "x.css"; .w { color: red }') },
  ]);
  assert.match(parsed.stylesheet ?? '', /\.w/);
  assert.doesNotMatch(parsed.stylesheet ?? '', /@import/);
  assert.equal(parsed.resources?.keys.length, 2);
  const nav = openParsed(parsed);
  const entry = await readEntries(nav, 0, 1);
  const embedded = await embedLocalMedia(entry[0].body, (ref) => loadResource(nav, ref));
  assert.match(embedded.html, /blob:/);
  assert.match(embedded.html, /<img/i);
  assert.match(embedded.html, /<audio/i);
  const picture = await loadResource(nav, 'pic.png');
  assert.equal(await picture.text(), 'PNGDATA');

  const huge = new Blob(['x']);
  Object.defineProperty(huge, 'size', { value: MAX_DICTIONARY_BYTES + 1 });
  const skipped = await parseDictionaryParts([
    { name: '牛津.mdx', data: mdx },
    { name: '牛津.mdd', blob: huge },
  ]);
  assert.equal(skipped.resources, undefined);
  assert.match(skipped.notes?.join('\n') ?? '', /没带上/);
  assert.match(dictionaryTooBigMessage('牛津.mdx', MAX_DICTIONARY_BYTES + 1), /2 GB/);
});
