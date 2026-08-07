// LocalStorage-backed token store. Used in the browser; SSR / test callers
// should swap to InMemoryTokenStore.

import type { StoredSession, TokenStore } from "@/services/contracts/auth";

const STORAGE_KEY = "siyaq.session.v4";
const ACCESS_MODES = new Set<StoredSession["accessMode"]>([
  "full",
  "account_recovery",
  "account_status",
]);

function readRaw(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function removeRaw(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // An inaccessible storage surface is equivalent to no persisted session.
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function parseStoredSession(value: unknown): StoredSession | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (
    !isNonEmptyString(candidate.opaqueSessionId) ||
    !isNonEmptyString(candidate.userId) ||
    !isNonEmptyString(candidate.expiresAt) ||
    !Number.isFinite(new Date(candidate.expiresAt).getTime()) ||
    !isNonEmptyString(candidate.csrfToken)
  ) {
    return null;
  }
  const accessMode = candidate.accessMode === undefined ? "full" : candidate.accessMode;
  if (!ACCESS_MODES.has(accessMode as StoredSession["accessMode"])) return null;
  return {
    opaqueSessionId: candidate.opaqueSessionId,
    userId: candidate.userId,
    expiresAt: candidate.expiresAt,
    csrfToken: candidate.csrfToken,
    accessMode: accessMode as StoredSession["accessMode"],
  };
}

export class LocalStorageTokenStore implements TokenStore {
  read(): StoredSession | null {
    const raw = readRaw();
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const session = parseStoredSession(parsed);
      if (!session) {
        removeRaw();
        return null;
      }
      if ((parsed as { accessMode?: unknown }).accessMode === undefined) {
        this.write(session);
      }
      return session;
    } catch {
      removeRaw();
      return null;
    }
  }

  write(session: StoredSession | null): void {
    if (typeof window === "undefined") return;
    if (!session) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  }
}
