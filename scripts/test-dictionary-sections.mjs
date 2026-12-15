import assert from 'node:assert/strict';
import test from 'node:test';
import { buildNav } from '../src/lib/dict/bands.ts';
import { dictionarySections } from '../src/lib/dict/sections.ts';

test('separate front matter and reference pages while grouping interleaved headwords', () => {
  const keys = ['sync', 'Vocabulary Building | Saying that somebody is thin', 'vocabulary', 'system', 'Preface', 'verb', 'Grammar Notes', 'grammar'];
  const source = { ...buildNav(keys), offsets: Uint32Array.from(keys, (_, i) => i * 100), sizes: Uint32Array.from(keys, (_, i) => i + 1) };
  const [front, main, appendix] = dictionarySections(source);
  assert.deepEqual(front.view.keys, ['Preface']);
  assert.deepEqual(appendix.view.keys, [keys[1], 'Grammar Notes']);
  assert.deepEqual(main.view.bands.map(b => b.label), ['G', 'S', 'V']);
  assert.deepEqual(main.view.bands[2].children.map(b => b.label), ['VE', 'VO']);
  for (const section of [front, main, appendix]) {
    section.ids.forEach((id, pos) => {
      assert.equal(section.positions.get(id), pos);
      assert.equal(section.view.keys[pos], keys[id]);
      assert.equal(section.view.offsets[pos], source.offsets[id]);
      assert.equal(section.view.sizes[pos], source.sizes[id]);
    });
  }
});
