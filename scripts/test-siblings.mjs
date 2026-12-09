import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { siblingIndexKey } from '../src/lib/sibling-key.ts';

describe('siblingIndexKey', () => {
  it('builds a compound key for a real parent id', () => {
    assert.deepEqual(
      siblingIndexKey({ conversationId: 'c1', parentId: 'm1' }),
      ['c1', 'm1'],
    );
  });

  it('refuses null parentId so IDBKeyRange.bound is never called with it', () => {
    assert.equal(
      siblingIndexKey({ conversationId: 'c1', parentId: null }),
      null,
    );
  });

  it('refuses a missing conversation id', () => {
    assert.equal(
      siblingIndexKey({ conversationId: '', parentId: 'm1' }),
      null,
    );
  });
});
