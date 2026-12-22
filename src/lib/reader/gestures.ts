/** Pure gesture classification for the reader. No DOM. */

export type ReaderGestureKind =
  | 'pinch'
  | 'pan'
  | 'select'
  | 'link'
  | 'chrome'
  | 'edge-prev'
  | 'edge-next'
  | 'center'
  | 'swipe-prev'
  | 'swipe-next'
  | 'scroll'
  | 'tap'
  | 'none';

export interface GestureSample {
  pointerCount: number;
  dx: number;
  dy: number;
  durationMs: number;
  moved: boolean;
  zoomed: boolean;
  selecting: boolean;
  longPress: boolean;
  hitLink: boolean;
  hitChrome: boolean;
  pinched?: boolean;
  /** 0–1, relative to the reader surface. */
  xRatio: number;
  /** Horizontal swipe / edge tap should turn pages. */
  allowPageTurn: boolean;
}

const EDGE = 0.18;
const SWIPE_PX = 48;
const TAP_SLOP = 12;
const TAP_MS = 350;

export function classifyReaderGesture(sample: GestureSample): ReaderGestureKind {
  if (sample.pointerCount >= 2 || sample.pinched) return 'pinch';
  if (sample.hitChrome) return 'chrome';
  if (sample.longPress || sample.selecting) return 'select';
  if (sample.hitLink && !sample.moved) return 'link';
  if (sample.zoomed && sample.moved) return 'pan';

  const absX = Math.abs(sample.dx);
  const absY = Math.abs(sample.dy);
  const tapped = !sample.moved && absX < TAP_SLOP && absY < TAP_SLOP && sample.durationMs <= TAP_MS;

  if (
    sample.allowPageTurn &&
    !sample.zoomed &&
    sample.moved &&
    absX >= SWIPE_PX &&
    absX > absY * 1.25
  ) {
    return sample.dx < 0 ? 'swipe-next' : 'swipe-prev';
  }

  if (!tapped) {
    return sample.moved && absY >= absX ? 'scroll' : 'none';
  }

  if (sample.allowPageTurn && !sample.zoomed) {
    if (sample.xRatio <= EDGE) return 'edge-prev';
    if (sample.xRatio >= 1 - EDGE) return 'edge-next';
  }
  if (sample.xRatio > EDGE && sample.xRatio < 1 - EDGE) return 'center';
  return 'tap';
}

export function gestureTurnsPage(kind: ReaderGestureKind): 'prev' | 'next' | null {
  if (kind === 'edge-prev' || kind === 'swipe-prev') return 'prev';
  if (kind === 'edge-next' || kind === 'swipe-next') return 'next';
  return null;
}

export function gestureTogglesImmersive(kind: ReaderGestureKind): boolean {
  return kind === 'center';
}
