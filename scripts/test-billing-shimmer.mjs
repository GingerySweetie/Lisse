import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { easeInOut, shimmerOpacity } from '../src/lib/billing-shimmer.ts';

describe('easeInOut', () => {
  it('matches CSS ease-in-out endpoints and the symmetric midpoint', () => {
    assert.equal(easeInOut(0), 0);
    assert.equal(easeInOut(1), 1);
    assert.ok(Math.abs(easeInOut(0.5) - 0.5) < 1e-3);
  });

  it('is symmetric and monotonic', () => {
    let prev = 0;
    for (let i = 0; i <= 20; i++) {
      const x = i / 20;
      const y = easeInOut(x);
      assert.ok(y + 1e-3 >= prev, `not monotonic at ${x}`);
      assert.ok(Math.abs(y + easeInOut(1 - x) - 1) < 1e-2);
      prev = y;
    }
  });
});

describe('shimmerOpacity', () => {
  it('holds the old keyframe peaks and stays dark outside the flash', () => {
    assert.equal(shimmerOpacity('dot', 0), 0);
    assert.ok(Math.abs(shimmerOpacity('dot', 0.03) - 1) < 1e-3);
    assert.equal(shimmerOpacity('dot', 0.06), 0);
    assert.equal(shimmerOpacity('dot', 0.5), 0);

    assert.ok(Math.abs(shimmerOpacity('accent', 0.02) - 1) < 1e-3);
    assert.equal(shimmerOpacity('accent', 0.05), 0);

    assert.ok(Math.abs(shimmerOpacity('dust', 0.02) - 0.85) < 1e-3);
    assert.equal(shimmerOpacity('dust', 0.04), 0);
  });

  it('eases through the middle of a flash instead of stepping', () => {
    const mid = shimmerOpacity('dot', 0.015);
    assert.ok(mid > 0.35 && mid < 0.65, `mid rise ${mid}`);
  });
});
