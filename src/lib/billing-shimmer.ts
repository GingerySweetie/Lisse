/**
 * Opacity curve for the billing sea sparkles.
 *
 * Matches the old CSS keyframes exactly:
 *   shimmerDot    — flash to 1 between 0% and 6%
 *   shimmerAccent — flash to 1 between 0% and 5%
 *   shimmerDust   — flash to 0.85 between 0% and 4%
 * with `animation-timing-function: ease-in-out`
 * (cubic-bezier(0.42, 0, 0.58, 1)) on each keyframe segment.
 * Outside the flash the dot stays at opacity 0, which is what the
 * SVG circles did for the other ~94% of every loop.
 */

export type ShimmerKind = 'dot' | 'accent' | 'dust';

const SPECS: Record<
  ShimmerKind,
  { peak: number; end: number; peakOpacity: number }
> = {
  dot: { peak: 0.03, end: 0.06, peakOpacity: 1 },
  accent: { peak: 0.02, end: 0.05, peakOpacity: 1 },
  dust: { peak: 0.02, end: 0.04, peakOpacity: 0.85 },
};

/** CSS ease-in-out. x is 0..1 along a keyframe segment. */
export function easeInOut(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const p1 = 0.42;
  const p2 = 0.58;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 14; i++) {
    const t = (lo + hi) / 2;
    const mt = 1 - t;
    const xEst = 3 * p1 * t * mt * mt + 3 * p2 * t * t * mt + t * t * t;
    if (xEst < x) lo = t;
    else hi = t;
  }
  const t = (lo + hi) / 2;
  const mt = 1 - t;
  // y control points are 0 and 1.
  return 3 * t * t * mt + t * t * t;
}

/** progress is 0..1 within one iteration, after animation-delay. */
export function shimmerOpacity(kind: ShimmerKind, progress: number): number {
  const spec = SPECS[kind];
  if (progress <= 0 || progress >= spec.end) return 0;
  if (progress <= spec.peak) {
    return spec.peakOpacity * easeInOut(progress / spec.peak);
  }
  const t = (progress - spec.peak) / (spec.end - spec.peak);
  return spec.peakOpacity * (1 - easeInOut(t));
}
