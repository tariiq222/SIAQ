// Cryptographically-random identifier helpers. Centralized so we have a single
// place to swap when this codebase talks to a real backend — the same UUIDs
// will then come back from the server.

const HEX = "0123456789abcdef";

function randomHex(length: number): string {
  const bytes = new Uint8Array(Math.ceil(length / 2));
  crypto.getRandomValues(bytes);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    hex += HEX[(b >> 4) & 0xf] + HEX[b & 0xf];
  }
  return hex.slice(0, length);
}

export function newId(): string {
  return crypto.randomUUID();
}

export function newRequestId(): string {
  return "req_" + randomHex(10) + Date.now().toString(36);
}

export function newShortId(): string {
  return randomHex(10);
}

export function newSlideId(order: number): string {
  return "sl-" + randomHex(8) + "-" + order;
}

export function newInvoiceReference(): string {
  return "MOY-" + randomHex(8).toUpperCase();
}

export function newMessageId(): string {
  return randomHex(12);
}

/**
 * Cryptographically-random opaque security token, suitable for emailed
 * links (email verification, password reset). Emits exactly 128 bits of
 * entropy (16 random bytes, hex-encoded) so brute-forcing any single
 * outstanding token is computationally infeasible. Available in
 * browsers, jsdom, and Bun via the standard Web Crypto source — no
 * runtime fallback needed and no `Math.random` ever used.
 *
 * Security tokens (verification + password reset) are NOT routed
 * through `newShortId` because the 10-hex-char (40-bit) output is too
 * narrow for offline brute force against an emailed-link surface.
 */
export function newAuthToken(): string {
  return randomHex(32);
}
