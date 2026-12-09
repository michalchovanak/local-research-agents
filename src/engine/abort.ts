// Thrown by the engine when a run must end (stop request, time budget). Never swallowed by retry logic.

import type { FinishReason } from './types.ts';

export class RunAbort extends Error {
  reason: FinishReason;
  constructor(reason: FinishReason, message: string) {
    super(message);
    this.reason = reason;
  }
}
