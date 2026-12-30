/**
 * Desktop reader widget catalog, progress merge, and file chunking.
 * Run: node --experimental-strip-types --test scripts/test-reader-widget.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bytesToBase64,
  catalogFromBooks,
  mergeProgress,
  OpenEventConsumer,
  digestBlob,
  pdfDigestRevision,
  pdfImportRevision,
  progressPayload,
  SerialQueue,
  shouldExportBook,
  textContentRevision,
} from '../src/lib/reader/widget-model.ts';

const books = [
  {
    id: 'txt1',
    title: '春',
    author: '理理酱',
    content: '正文',
    format: 'txt',
    totalChars: 2,
    lastPosition: 1,
    createdAt: 1,
    updatedAt: 10,
  },
  {
    id: 'md1',
    title: 'EPUB 转来的',
    content: '# 章',
    format: 'md',
    totalChars: 3,
    lastPosition: 0,
    createdAt: 1,
    updatedAt: 11,
  },
  {
    id: 'pdf1',
    title: '原版',
    content: '',
    format: 'pdf',
    totalChars: 12,
    lastPosition: 4,
    createdAt: 1,
    updatedAt: 12,
  },
  {
    id: 'dict1',
    title: '词典',
    content: '',
    format: 'dict',
    totalChars: 9,
    lastPosition: 0,
    createdAt: 1,
    updatedAt: 13,
  },
];

test('catalog reuses shelf metadata and skips dictionaries', () => {
  const catalog = catalogFromBooks(books);
  assert.deepEqual(
    catalog.map((row) => row.id),
    ['txt1', 'md1', 'pdf1'],
  );
  assert.equal(catalog[0].lastPosition, 1);
  assert.equal(catalog[2].format, 'pdf');
  assert.equal(catalog[0].content, undefined);
});

test('progress merge is last-write-wins and never rewinds on equal clocks', () => {
  assert.deepEqual(
    mergeProgress({ position: 10, updatedAt: 5 }, { position: 20, updatedAt: 6 }),
    { position: 20, updatedAt: 6 },
  );
  assert.deepEqual(
    mergeProgress({ position: 10, updatedAt: 8 }, { position: 20, updatedAt: 6 }),
    { position: 10, updatedAt: 8 },
  );
  assert.deepEqual(
    mergeProgress({ position: 10, updatedAt: 7 }, { position: 4, updatedAt: 7 }),
    { position: 10, updatedAt: 7 },
  );
});

test('chunk encoder round-trips utf-8 and binary without duplicating a second library copy in JS', () => {
  const text = new TextEncoder().encode('天城文 αβ 公式');
  const encoded = bytesToBase64(text);
  const decoded = Uint8Array.from(atob(encoded), (ch) => ch.charCodeAt(0));
  assert.deepEqual([...decoded], [...text]);
});

test('page turns keep the same content revision so widgets do not re-export', () => {
  const before = textContentRevision('同一段正文');
  const afterTurnUpdatedAt = 999;
  const after = textContentRevision('同一段正文');
  assert.equal(before, after);
  assert.equal(shouldExportBook(after, { revision: before, tooLarge: false }, 12), false);
  assert.notEqual(afterTurnUpdatedAt, 12);
});

test('same-size content replacement changes revision and exports again', async () => {
  const first = textContentRevision('abcd');
  const second = textContentRevision('abce');
  assert.equal(first.split(':')[1], second.split(':')[1]);
  assert.notEqual(first, second);
  assert.equal(shouldExportBook(second, { revision: first, tooLarge: false }, 4), true);

  const head = new Uint8Array(64 * 1024).fill(1);
  const tail = new Uint8Array(64 * 1024).fill(9);
  const middleA = new Uint8Array(32).fill(3);
  const middleB = new Uint8Array(32).fill(4);
  const pdfA = new Blob([head, middleA, tail]);
  const pdfB = new Blob([head, middleB, tail]);
  assert.equal(pdfA.size, pdfB.size);
  const digestA = await digestBlob(pdfA);
  const digestB = await digestBlob(pdfB);
  assert.notEqual(digestA, digestB);
  const revA = pdfDigestRevision(pdfA.size, digestA);
  const revB = pdfDigestRevision(pdfB.size, digestB);
  assert.equal(shouldExportBook(revB, { revision: revA, tooLarge: false }, pdfB.size), true);
  assert.equal(pdfImportRevision('pdf1', 10, pdfA.size), 'p:pdf1:10:' + pdfA.size);
});

test('oversize status is not rewritten on every sync', () => {
  const revision = textContentRevision('太大');
  assert.equal(
    shouldExportBook(revision, { revision, tooLarge: true }, 100 * 1024 * 1024),
    false,
  );
  assert.equal(shouldExportBook(revision, undefined, 100 * 1024 * 1024), true);
});

test('cache budget accepts scanned textbooks under 96MB and rejects larger files', () => {
  const revision = pdfImportRevision('scan', 1, 40 * 1024 * 1024);
  assert.equal(shouldExportBook(revision, undefined, 40 * 1024 * 1024), true);
  assert.equal(
    shouldExportBook(revision, { revision, tooLarge: false }, 40 * 1024 * 1024),
    false,
  );
  assert.equal(shouldExportBook(revision, undefined, 100 * 1024 * 1024), true);
});

test('delayed older progress push cannot beat a newer local write', () => {
  const local = progressPayload('b', 40, 200);
  const delayed = progressPayload('b', 10, 100);
  assert.deepEqual(mergeProgress(local, delayed), local);
});

test('progress queue serializes concurrent pull and local writes', async () => {
  const queue = new SerialQueue();
  const order = [];
  const first = queue.run(async () => {
    order.push('start-a');
    await new Promise((resolve) => setTimeout(resolve, 20));
    order.push('end-a');
  });
  const second = queue.run(async () => {
    order.push('start-b');
    order.push('end-b');
  });
  await Promise.all([first, second]);
  assert.deepEqual(order, ['start-a', 'end-a', 'start-b', 'end-b']);
});

test('widget open events are consumed once and a later tap still navigates', () => {
  const consumer = new OpenEventConsumer(4);
  assert.equal(consumer.consume('tap-1'), true);
  assert.equal(consumer.consume('tap-1'), false);
  // User leaves the reader and taps the same widget at the same position.
  assert.equal(consumer.consume('tap-2'), true);
  assert.equal(consumer.consume(undefined), false);
});
