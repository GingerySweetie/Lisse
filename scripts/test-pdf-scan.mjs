import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  OCR_MAX_PIXELS,
  acceptOcrPage,
  assemblePdfText,
  describeOcrResult,
  enhanceOcrPixels,
  isScanLang,
  mergeOcrPages,
  ocrDpi,
  ocrFailureMessage,
  ocrRenderScale,
  pageNeedsOcr,
  PDF_OCR_EMPTY,
  PDF_OCR_NETWORK,
  scanLanguages,
  tidyOcrText,
} from '../src/lib/pdf-scan.ts';

describe('pageNeedsOcr', () => {
  it('treats empty and page-number-only pages as scans', () => {
    assert.equal(pageNeedsOcr(''), true);
    assert.equal(pageNeedsOcr('   \n\t'), true);
    assert.equal(pageNeedsOcr('12'), true);
    assert.equal(pageNeedsOcr('第 3 页'), true);
  });

  it('keeps a real text layer', () => {
    assert.equal(pageNeedsOcr('春日的阳光照进房间，她把书摊在膝上。'), false);
    assert.equal(pageNeedsOcr('Hello from the text layer.'), false);
  });
});

describe('scanLanguages', () => {
  it('pairs Chinese with English and leaves English alone', () => {
    assert.deepEqual(scanLanguages('chi_sim'), ['chi_sim', 'eng']);
    assert.deepEqual(scanLanguages('chi_tra'), ['chi_tra', 'eng']);
    assert.deepEqual(scanLanguages('eng'), ['eng']);
    assert.equal(isScanLang('chi_sim'), true);
    assert.equal(isScanLang('jpn'), false);
  });
});

describe('ocrRenderScale', () => {
  it('upsamples a letter page without blowing the pixel cap', () => {
    const scale = ocrRenderScale(612, 792);
    assert.ok(scale > 2 && scale < 2.6, `scale ${scale}`);
    const pixels = 612 * 792 * scale * scale;
    assert.ok(pixels <= OCR_MAX_PIXELS + 1, `pixels ${pixels}`);
  });

  it('shrinks a poster instead of allocating it at full size', () => {
    const scale = ocrRenderScale(10000, 10000);
    const pixels = 10000 * 10000 * scale * scale;
    assert.ok(pixels <= OCR_MAX_PIXELS + 1, `pixels ${pixels}`);
    assert.ok(scale < 1);
  });

  it('reports dpi from the render scale', () => {
    assert.equal(ocrDpi(2), '144');
    assert.equal(ocrDpi(0.5), '70');
  });
});

describe('tidyOcrText', () => {
  it('joins CJK glyphs and keeps Latin spaces', () => {
    assert.equal(
      tidyOcrText('春 日 的 阳 光 照 进 房 间 。\n她 说 Hello world'),
      '春日的阳光照进房间。\n她说 Hello world',
    );
  });

  it('pulls digits back into Chinese chapter titles', () => {
    assert.equal(tidyOcrText('第 1 章\n正文'), '第1章\n正文');
  });

  it('drops spaces inside brackets and before punctuation', () => {
    assert.equal(tidyOcrText('（ 注 ） 完 ，'), '（注）完，');
  });
});

describe('enhanceOcrPixels', () => {
  it('leaves a high-contrast page unchanged', () => {
    const data = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]);
    const before = data.slice();
    enhanceOcrPixels(data);
    assert.deepEqual(data, before);
  });

  it('flips a white-on-black page', () => {
    const data = new Uint8ClampedArray(16);
    data.fill(0);
    data[3] = 255;
    data[4] = 255;
    data[5] = 255;
    data[6] = 255;
    data[7] = 255;
    // Mostly black, one white pixel is not enough to raise the mean.
    enhanceOcrPixels(data);
    assert.ok(data[0] > 200, `background became ${data[0]}`);
    assert.ok(data[4] < 40, `ink became ${data[4]}`);
  });

  it('stretches a washed-out page', () => {
    const data = new Uint8ClampedArray(8);
    data.set([120, 120, 120, 255, 180, 180, 180, 255]);
    enhanceOcrPixels(data);
    assert.ok(data[0] < 40, `dark pixel ${data[0]}`);
    assert.ok(data[4] > 220, `light pixel ${data[4]}`);
  });
});

describe('acceptOcrPage', () => {
  it('drops speckle and keeps a short confident line', () => {
    assert.equal(acceptOcrPage('', 90), false);
    assert.equal(acceptOcrPage('。。', 10), false);
    assert.equal(acceptOcrPage('abc', 5), false);
    assert.equal(acceptOcrPage('春日', 80), true);
    assert.equal(acceptOcrPage('春日的阳光照进房间，她把书摊开。', 10), true);
  });
});

describe('assemble and merge', () => {
  it('replaces only the pages the recognizer returned', () => {
    const merged = mergeOcrPages(
      ['已经有文字层的这一页很长足够留下。', '3'],
      new Map([[2, '扫描出来的第二页']]),
    );
    assert.equal(
      assemblePdfText(merged),
      '已经有文字层的这一页很长足够留下。\n\n扫描出来的第二页',
    );
  });

  it('drops blank pages', () => {
    assert.equal(assemblePdfText(['  ', '正文', '']), '正文');
  });
});

describe('ocr messages', () => {
  it('maps network failures and keeps other errors', () => {
    assert.equal(ocrFailureMessage(new Error('Failed to fetch')), PDF_OCR_NETWORK);
    assert.equal(ocrFailureMessage(new Error(PDF_OCR_NETWORK)), PDF_OCR_NETWORK);
    assert.match(ocrFailureMessage(new Error('boom')), /boom/);
  });

  it('describes a recognized scan', () => {
    const note = describeOcrResult({ ocrPageCount: 2, ocrConfidence: 80 });
    assert.match(note, /2 页扫描图/);
    assert.match(note, /留在这台设备上/);
    const low = describeOcrResult({
      ocrPageCount: 1,
      ocrConfidence: 20,
      warnings: ['第 4 页没认出来。'],
    });
    assert.match(low, /把握不太高/);
    assert.match(low, /第 4 页/);
    assert.equal(describeOcrResult({ ocrPageCount: 0 }), '');
    assert.equal(PDF_OCR_EMPTY.includes('扫描版'), true);
  });
});
