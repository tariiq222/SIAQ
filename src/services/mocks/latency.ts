// Small helpers used by every mock endpoint so the UI feels like a live app:
// artificial latency, random-error injection (opt-in), request IDs.

import { newId, newRequestId } from "@/lib/ids";

export const wait = (ms = 350) => new Promise<void>((r) => setTimeout(r, ms));

export const rid = () => newRequestId();

export const uid = () => newId();

export function envelope<T>(data: T, meta?: Record<string, unknown>) {
  return { data, meta, request_id: rid() };
}
