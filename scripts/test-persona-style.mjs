import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { styleIdForPersona } from '../src/lib/persona-style.ts';

describe('styleIdForPersona', () => {
  it('uses the persona style when she has one', () => {
    assert.equal(
      styleIdForPersona({ styleId: 'soft' }, 'global'),
      'soft',
    );
  });

  it('falls back to the global default when the field was never set', () => {
    assert.equal(styleIdForPersona({}, 'global'), 'global');
    assert.equal(styleIdForPersona(undefined, 'global'), 'global');
  });

  it('honors an explicit empty style instead of the global default', () => {
    assert.equal(styleIdForPersona({ styleId: null }, 'global'), null);
  });
});
