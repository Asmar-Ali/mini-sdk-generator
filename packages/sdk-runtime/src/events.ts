import type { Clock } from "./clock.js";

type EventBody =
  | { type: "request.start"; operationId: string }
  | { type: "token.fetch"; outcome: "ok" | "error" | "joined" }
  | { type: "attempt.start"; attempt: number }
  | { type: "attempt.end"; attempt: number; status?: number; error?: string }
  | { type: "retry.scheduled"; attempt: number; delayMs: number; reason: string }
  | { type: "response.validated"; ok: boolean }
  | { type: "request.end"; ok: boolean; durationMs: number };

/**
 * Lifecycle events. `callId` ties together the events of one call, `t` is milliseconds
 * since the Unix epoch. Events follow the same redaction rule as errors.
 */
export type SdkEvent = EventBody & { callId: string; t: number };

export type Emit = (event: EventBody) => void;

export function createEmitter(onEvent: ((event: SdkEvent) => void) | undefined, clock: Clock, callId: string): Emit {
  return (event) => {
    if (!onEvent) return;
    // A faulty listener must never change the outcome of a request.
    try {
      const result: unknown = onEvent({ ...event, callId, t: clock.epochMs() });
      if (result instanceof Promise) result.catch(() => {});
    } catch {
      // ignored
    }
  };
}
