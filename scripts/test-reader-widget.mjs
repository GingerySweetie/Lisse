/**
 * Desktop reader widget catalog, progress merge, and file chunking.
 * Run: node --experimental-strip-types --test scripts/test-reader-widget.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bookRevision,
  bytesToBase64,
  catalogFromBooks,
  mergeProgress,
  shouldExportBook,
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

test('export skips unchanged cache revisions and rewrites oversized or stale books', () => {
  const revision = bookRevision(12, 100);
  assert.equal(shouldExportBook(revision, { revision, tooLarge: false }, 100), false);
  assert.equal(shouldExportBook(revision, { revision: '11:100', tooLarge: false }, 100), true);
  assert.equal(shouldExportBook(revision, undefined, 100), true);
  assert.equal(shouldExportBook(revision, { revision, tooLarge: true }, 100), true);
  assert.equal(shouldExportBook(revision, { revision, tooLarge: false }, 40 * 1024 * 1024), true);
});
