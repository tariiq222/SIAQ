// Auth token storage contract. The mock layer and a future real backend can
// share the same internal StoredSession shape — only the persistence
// mechanism differs. `opaqueSessionId` mirrors the production HttpOnly cookie
// value and stays internal; the public Session DTO never exposes it. Tests
// can swap the localStorage-backed implementation for the in-memory one
// without touching components or api.ts.

export interface StoredSession {
  /** Opaque rotating server-side session id. Mirrors the production
   *  HttpOnly cookie value. Must never leak through the public Session. */
  opaqueSessionId: string;
  userId: string;
  expiresAt: string;
  /** Session-bound CSRF token. Returned to callers through the public
   *  Session DTO; rotates together with `opaqueSessionId` on session
   *  rotation (e.g. recovery → full). */
  csrfToken: string;
  /** Session authorization scope kept internal to the mock/backend session. */
  accessMode: "full" | "account_recovery" | "account_status";
}

export interface TokenStore {
  read(): StoredSession | null;
  write(session: StoredSession | null): void;
}
