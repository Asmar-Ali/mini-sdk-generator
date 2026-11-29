import type { SdkEvent } from "payment-sdk";

/** One block per call, with times relative to its first event. */
export function formatTimeline(events: SdkEvent[]): string {
  const calls = new Map<string, SdkEvent[]>();
  for (const event of events) calls.set(event.callId, [...(calls.get(event.callId) ?? []), event]);
  return [...calls.values()]
    .map((call) => {
      const start = call[0]!.t;
      const operation = call.find((event) => event.type === "request.start")?.operationId ?? "?";
      const lines = call.map(({ type, t, callId: _, ...details }) => {
        const text = Object.entries(details)
          .filter(([key]) => key !== "operationId")
          .map(([key, value]) => `${key}=${value}`)
          .join(" ");
        return `    +${String(t - start).padStart(4)} ms  ${type.padEnd(18)} ${text}`.trimEnd();
      });
      return `  ${operation}\n${lines.join("\n")}`;
    })
    .join("\n");
}
