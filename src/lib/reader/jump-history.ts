/** Return-point for TOC / search / bookmark / manual jumps. Sequential turns leave it alone. */

export type JumpReason = 'toc' | 'search' | 'bookmark' | 'manual' | 'excerpt' | 'annotation';

export interface JumpLocation {
  position: number;
  page?: number;
  zoom?: number;
  scrollLeft?: number;
  scrollTop?: number;
}

export class JumpHistory {
  private point: JumpLocation | null = null;

  remember(from: JumpLocation, _reason: JumpReason): void {
    this.point = { ...from };
  }

  /** Ordinary page turns and scrolling must not replace the return point. */
  noteSequentialMove(): void {
    // Intentionally empty: the stored jump origin stays put.
  }

  peek(): JumpLocation | null {
    return this.point ? { ...this.point } : null;
  }

  take(): JumpLocation | null {
    const current = this.point;
    this.point = null;
    return current ? { ...current } : null;
  }

  clear(): void {
    this.point = null;
  }
}
