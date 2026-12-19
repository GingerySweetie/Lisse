export interface StreamEventEnvelope {
  streamId: string;
  kind: string;
}

/** Late or foreign stream events must never mutate the active reply. */
export function shouldAcceptStreamEvent(opts: {
  activeStreamId: string;
  event: StreamEventEnvelope;
  finished: boolean;
}): boolean {
  if (opts.finished) return false;
  return opts.event.streamId === opts.activeStreamId;
}

export function createStreamInbox(activeStreamId: string) {
  let finished = false;
  const accepted: StreamEventEnvelope[] = [];
  return {
    push(event: StreamEventEnvelope) {
      if (!shouldAcceptStreamEvent({ activeStreamId, event, finished })) {
        return false;
      }
      accepted.push(event);
      if (event.kind !== 'event') finished = true;
      return true;
    },
    finish() {
      finished = true;
    },
    accepted() {
      return accepted.slice();
    },
    isFinished() {
      return finished;
    },
  };
}
