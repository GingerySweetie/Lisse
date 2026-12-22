/**
 * Reader positioning, anchors, search, TOC flattening, and gesture conflicts.
 * Run: node --experimental-strip-types --test scripts/test-reader.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clientRectToPageNorm,
  clientToPageNorm,
  expandLookupToken,
  lookupQueryFromSelection,
  makeTextAnchor,
  pageNormRectToBox,
  pageNormToClient,
  resolveTextAnchor,
} from '../src/lib/reader/anchors.ts';
import { exportAnnotationsMarkdown, sortAnnotations } from '../src/lib/reader/excerpts.ts';
import {
  classifyReaderGesture,
  gestureTogglesImmersive,
  gestureTurnsPage,
} from '../src/lib/reader/gestures.ts';
import { JumpHistory } from '../src/lib/reader/jump-history.ts';
import { pageHasTextLayer, searchBookText, searchPdfPageText } from '../src/lib/reader/search.ts';
import { flattenPdfOutline } from '../src/lib/reader/toc.ts';
import { restoreOffsetAfterReflow, splitPlainParagraphs } from '../src/lib/reader/typeset.ts';
import { findExactEntries, buildNav } from '../src/lib/dict/bands.ts';

const tap = {
  pointerCount: 1,
  dx: 0,
  dy: 0,
  durationMs: 80,
  moved: false,
  zoomed: false,
  selecting: false,
  longPress: false,
  hitLink: false,
  hitChrome: false,
  xRatio: 0.5,
  allowPageTurn: true,
};

test('center tap toggles immersive chrome and does not turn the page', () => {
  const kind = classifyReaderGesture(tap);
  assert.equal(kind, 'center');
  assert.equal(gestureTogglesImmersive(kind), true);
  assert.equal(gestureTurnsPage(kind), null);
});

test('edge taps and horizontal swipes turn pages', () => {
  assert.equal(gestureTurnsPage(classifyReaderGesture({ ...tap, xRatio: 0.05 })), 'prev');
  assert.equal(gestureTurnsPage(classifyReaderGesture({ ...tap, xRatio: 0.96 })), 'next');
  assert.equal(
    gestureTurnsPage(classifyReaderGesture({ ...tap, moved: true, dx: -80, dy: 8, durationMs: 180 })),
    'next',
  );
  assert.equal(
    gestureTurnsPage(classifyReaderGesture({ ...tap, moved: true, dx: 80, dy: 6, durationMs: 180 })),
    'prev',
  );
});

test('pinch, zoomed pan, long-press, selection, links, and menus never turn the page', () => {
  assert.equal(classifyReaderGesture({ ...tap, pointerCount: 2, moved: true, dx: -90 }), 'pinch');
  assert.equal(classifyReaderGesture({ ...tap, pinched: true, moved: true, dx: -90, xRatio: 0.04 }), 'pinch');
  assert.equal(classifyReaderGesture({ ...tap, zoomed: true, moved: true, dx: 40, dy: 30 }), 'pan');
  assert.equal(classifyReaderGesture({ ...tap, longPress: true, xRatio: 0.04 }), 'select');
  assert.equal(classifyReaderGesture({ ...tap, selecting: true, xRatio: 0.97 }), 'select');
  assert.equal(classifyReaderGesture({ ...tap, hitLink: true, xRatio: 0.04 }), 'link');
  assert.equal(classifyReaderGesture({ ...tap, hitChrome: true, xRatio: 0.04 }), 'chrome');
  for (const sample of [
    { ...tap, pointerCount: 2, moved: true, dx: -90 },
    { ...tap, pinched: true, moved: true, dx: -90, xRatio: 0.04 },
    { ...tap, zoomed: true, moved: true, dx: 40, dy: 30 },
    { ...tap, longPress: true, xRatio: 0.04 },
    { ...tap, selecting: true, xRatio: 0.97 },
    { ...tap, hitLink: true, xRatio: 0.04 },
    { ...tap, hitChrome: true, xRatio: 0.04 },
  ]) {
    assert.equal(gestureTurnsPage(classifyReaderGesture(sample)), null);
  }
});

test('sequential page turns do not overwrite the jump-back point', () => {
  const history = new JumpHistory();
  history.remember({ position: 120, page: 3, zoom: 1.8 }, 'search');
  history.noteSequentialMove();
  history.noteSequentialMove();
  assert.deepEqual(history.peek(), { position: 120, page: 3, zoom: 1.8 });
  history.remember({ position: 400, page: 8 }, 'toc');
  assert.equal(history.take()?.page, 8);
  assert.equal(history.peek(), null);
});

test('text anchors distinguish repeated sentences and survive offset drift', () => {
  const content = '春天来了。她把书摊在膝上。春天来了。风从窗口进来。';
  const second = content.indexOf('春天来了。', 1);
  const anchor = makeTextAnchor(content, second, second + '春天来了。'.length);
  const resolved = resolveTextAnchor(content, { ...anchor, start: 0, end: 5 });
  assert.equal(resolved?.start, second);
  const shifted = `序。${content}`;
  const again = resolveTextAnchor(shifted, anchor);
  assert.equal(shifted.slice(again.start, again.end), '春天来了。');
  assert.ok(again.start > 0);
});

test('PDF normalized coordinates stay aligned after zoom', () => {
  const page = { left: 10, top: 20, width: 200, height: 400 };
  const point = clientToPageNorm(110, 220, page);
  assert.equal(point.x, 0.5);
  assert.equal(point.y, 0.5);
  const zoomed = { left: 10, top: 20, width: 400, height: 800 };
  const back = pageNormToClient(point, zoomed);
  assert.equal(back.x, 210);
  assert.equal(back.y, 420);
  const rect = clientRectToPageNorm({ left: 60, top: 120, width: 40, height: 20 }, page);
  const box = pageNormRectToBox(rect, zoomed);
  assert.equal(box.left, 110);
  assert.equal(box.top, 220);
  assert.equal(box.width, 80);
  assert.ok(Math.abs(box.height - 40) < 1e-9);
});

test('nested PDF outlines keep chapter order and skip unresolved destinations', async () => {
  const toc = await flattenPdfOutline(
    [
      {
        title: '很长的中文章节名字用来检查窄屏目录不会在解析阶段被截断',
        dest: 'a',
        items: [{ title: '第一节', dest: 'b', items: [] }],
      },
      { title: '没有目标', dest: null, items: [] },
    ],
    {
      resolve: async (dest) => (dest === 'a' ? 2 : dest === 'b' ? 5 : null),
    },
  );
  assert.equal(toc.length, 2);
  assert.equal(toc[0].page, 2);
  assert.equal(toc[0].level, 1);
  assert.equal(toc[1].page, 5);
  assert.equal(toc[1].level, 2);
});

test('search returns context, chapter labels, and empty results', () => {
  const content = '第一章开始。这里有一只猫。第二章开始。又看见那只猫。';
  const hits = searchBookText(content, '猫', {
    toc: [
      { title: '第一章开始', position: 0, level: 1 },
      { title: '第二章开始', position: content.indexOf('第二章'), level: 1 },
    ],
  });
  assert.equal(hits.length, 2);
  assert.equal(hits[0].chapter, '第一章开始');
  assert.match(hits[0].context, /猫/);
  assert.equal(searchBookText(content, '不存在的词').length, 0);
  const pdfHits = searchPdfPageText('The text layer mentions wisteria twice. wisteria', 'wisteria', 4);
  assert.equal(pdfHits.length, 2);
  assert.equal(pdfHits[0].page, 4);
  assert.equal(pageHasTextLayer(''), false);
  assert.equal(pageHasTextLayer('扫描页'), false);
  assert.equal(pageHasTextLayer('这是一段足够长的文字层内容'), true);
});

test('duplicate dictionary headwords are all returned', () => {
  const nav = buildNav(['bank', 'bank', 'banker', '春']);
  assert.deepEqual(findExactEntries(nav, 'bank'), [0, 1]);
  assert.deepEqual(findExactEntries(nav, '春'), [3]);
  assert.deepEqual(findExactEntries(nav, 'missing'), []);
});

test('excerpt export keeps reading order, quotes, and pin notes', () => {
  const markdown = exportAnnotationsMarkdown(
    { title: '春之书', format: 'pdf', toc: [] },
    [
      { id: '2', bookId: 'b', kind: 'pin', position: 4, page: 5, x: 0.2, y: 0.3, note: '角上的记号', createdAt: 2 },
      { id: '1', bookId: 'b', kind: 'underline', position: 1, page: 2, quote: '一行原文', createdAt: 1 },
    ],
  );
  assert.match(markdown, /# 春之书/);
  assert.ok(markdown.indexOf('第 2 页') < markdown.indexOf('第 5 页'));
  assert.match(markdown, /一行原文/);
  assert.match(markdown, /角上的记号/);
  const sorted = sortAnnotations([
    { id: 'b', bookId: 'b', kind: 'pin', position: 3, y: 0.8, createdAt: 1 },
    { id: 'a', bookId: 'b', kind: 'pin', position: 3, y: 0.1, createdAt: 2 },
  ]);
  assert.equal(sorted[0].id, 'a');
});

test('typeset restore keeps the same character offset and lookup tokens stay short', () => {
  assert.equal(restoreOffsetAfterReflow(88, 200), 88);
  const parts = splitPlainParagraphs('第一段\n\n第二段');
  assert.equal(parts[1].start, '第一段\n\n'.length);
  assert.equal(expandLookupToken('看看 wisteria 花', 4).text, 'wisteria');
  assert.equal(lookupQueryFromSelection('  「紫藤」 '), '紫藤');
});
