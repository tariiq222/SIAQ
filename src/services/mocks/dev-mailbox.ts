// Dev mailbox helper used by the email-verification and password-reset
// pages to surface the one-time link in environments without a real
// SMTP provider.
//
// Two surfaces are exported:
//
// * `latestDevMessage(to, kind)` — synchronous reader used by tests
//   and by routes that hold the in-memory mock DB. The helper does
//   NOT make a network call; the mock store is the source of truth.
// * `latestDevMessageAsync(to, kind)` — async reader that hits the
//   backend's `/api/v1/dev/outbox` endpoint in dev/prod, and falls
//   back to the in-memory store in test mode. Used by the runtime
//   front-end so a new user can see the verification link after
//   register / forgot-password.

import { getDB, type DevOutboxRecord } from "./store";

export type DevMailKind = DevOutboxRecord["kind"];
export type DevMailMessage = Readonly<DevOutboxRecord>;

interface OutboxResponse {
  kind: DevMailKind;
  to: string;
  href: string;
  expiresAt: string;
}

function isOutboxResponse(value: unknown): value is OutboxResponse {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    (v.kind === "email_verification" || v.kind === "password_reset") &&
    typeof v.to === "string" &&
    typeof v.href === "string" &&
    typeof v.expiresAt === "string"
  );
}

function readFromMockStore(to: string, kind: DevMailKind): DevMailMessage | null {
  const normalizedTo = to.trim().toLowerCase();
  const messages = getDB()
    .devOutbox.filter((message) => message.to === normalizedTo && message.kind === kind)
    .map((message) => ({ ...message }));
  return messages.length > 0 ? { ...messages[messages.length - 1] } : null;
}

/** Returns detached development-mail records, optionally filtered by recipient and kind. */
export function listDevMessages(to?: string, kind?: DevMailKind): DevMailMessage[] {
  const normalizedTo = to?.trim().toLowerCase();
  return getDB()
    .devOutbox.filter(
      (message) =>
        (!normalizedTo || message.to === normalizedTo) && (!kind || message.kind === kind),
    )
    .map((message) => ({ ...message }));
}

/** Returns the newest detached message for a recipient and message kind. */
export function latestDevMessage(to: string, kind: DevMailKind): DevMailMessage | null {
  return readFromMockStore(to, kind);
}

/**
 * Async variant used by the runtime front-end. In a real backend
 * environment (MODE != "test") it reads from the backend's
 * `/api/v1/dev/outbox` endpoint so the dev page surfaces the actual
 * one-time link the backend just issued. In test mode it falls back
 * to the in-memory store so the unit suite stays decoupled.
 */
export async function latestDevMessageAsync(
  to: string,
  kind: DevMailKind,
): Promise<DevMailMessage | null> {
  if (import.meta.env.MODE === "test") {
    return readFromMockStore(to, kind);
  }
  try {
    const params = new URLSearchParams({ to: to.trim().toLowerCase(), kind });
    const response = await fetch(`/api/v1/dev/outbox?${params.toString()}`, {
      credentials: "omit",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { data?: unknown };
    if (!body || !Array.isArray(body.data) || body.data.length === 0) return null;
    const newest = body.data[body.data.length - 1];
    if (!isOutboxResponse(newest)) return null;
    return {
      id: "",
      to: newest.to,
      kind: newest.kind,
      href: newest.href,
      createdAt: newest.expiresAt,
      expiresAt: newest.expiresAt,
    };
  } catch {
    // The dev outbox endpoint is best-effort: a failure here never
    // blocks the verification / reset flow — the page simply omits
    // the inline link and the user checks their email.
    return null;
  }
}
