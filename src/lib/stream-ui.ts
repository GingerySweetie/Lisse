/**
 * Batch streaming UI updates to at most one React commit per animation frame.
 *
 * Chat deltas arrive far faster than the browser can paint. Flushing every
 * token re-renders the whole message list + markdown parse and makes long
 * threads feel frozen. Accumulators live in refs; state only updates on rAF.
 */

export interface StreamUiBatcher {
  appendText: (
    assistantId: string,
    delta: string,
    transform?: (s: string) => string,
  ) => void;
  appendThinking: (assistantId: string, delta: string) => void;
  /** Reset buffers and clear React streaming state (end of turn / abort). */
  reset: () => void;
  /** Clear buffers for the next speaker; clears text/thinking state. */
  beginTurn: () => void;
  /** Push any pending buffers to React immediately (before unmount / end). */
  flushNow: () => void;
  getText: () => string;
  getThinking: () => string;
  getAssistantId: () => string | null;
}

export interface StreamUiBatcherOpts {
  setStreamingId: (id: string | null) => void;
  setStreamingText: (text: string) => void;
  setStreamingThinking: (text: string) => void;
  /** Called whenever text is flushed (keep handoff fallback maps in sync). */
  onTextFlush?: (assistantId: string, text: string) => void;
}

export function createStreamUiBatcher(
  opts: StreamUiBatcherOpts,
): StreamUiBatcher {
  let pendingId: string | null = null;
  let textAcc = '';
  let thinkingAcc = '';
  let raf = 0;
  let dirtyId = false;
  let dirtyText = false;
  let dirtyThinking = false;

  function cancel() {
    if (!raf) return;
    cancelAnimationFrame(raf);
    raf = 0;
  }

  function flush() {
    raf = 0;
    if (dirtyId) {
      opts.setStreamingId(pendingId);
      dirtyId = false;
    }
    if (dirtyText) {
      const id = pendingId;
      const text = textAcc;
      opts.setStreamingText(text);
      if (id) opts.onTextFlush?.(id, text);
      dirtyText = false;
    }
    if (dirtyThinking) {
      opts.setStreamingThinking(thinkingAcc);
      dirtyThinking = false;
    }
  }

  function schedule() {
    if (raf) return;
    raf = requestAnimationFrame(flush);
  }

  return {
    appendText(assistantId, delta, transform) {
      pendingId = assistantId;
      dirtyId = true;
      textAcc = transform ? transform(textAcc + delta) : textAcc + delta;
      dirtyText = true;
      schedule();
    },
    appendThinking(assistantId, delta) {
      pendingId = assistantId;
      dirtyId = true;
      thinkingAcc += delta;
      dirtyThinking = true;
      schedule();
    },
    reset() {
      cancel();
      pendingId = null;
      textAcc = '';
      thinkingAcc = '';
      dirtyId = dirtyText = dirtyThinking = false;
      opts.setStreamingId(null);
      opts.setStreamingText('');
      opts.setStreamingThinking('');
    },
    beginTurn() {
      cancel();
      pendingId = null;
      textAcc = '';
      thinkingAcc = '';
      dirtyId = dirtyText = dirtyThinking = false;
      opts.setStreamingText('');
      opts.setStreamingThinking('');
    },
    flushNow() {
      cancel();
      if (dirtyId || dirtyText || dirtyThinking) flush();
    },
    getText: () => textAcc,
    getThinking: () => thinkingAcc,
    getAssistantId: () => pendingId,
  };
}
