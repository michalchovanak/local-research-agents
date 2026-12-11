// Thrown by the engine when a run must end (stop request, time budget). Never swallowed by retry logic.

import type { FinishReason } from './types.ts';

export class RunAbort extends Error {
  reason: FinishReason;
  constructor(reason: FinishReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

/**
 * Thrown at a checkpoint when the run is asked to pause. It is a RunAbort so that no retry logic swallows it, but the run
 * does not finish: its state is already in the run folder and it can be resumed.
 */
export class RunPause extends RunAbort {
  constructor(message = 'Paused by request') {
    super('stopped', message);
  }
}
