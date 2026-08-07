// In-memory token store. Used by tests and SSR — never reads or writes
// localStorage, so it does not leak state across cases or pollute the
// browser between mounts.

import type { StoredSession, TokenStore } from "@/services/contracts/auth";

export class InMemoryTokenStore implements TokenStore {
  private session: StoredSession | null = null;

  read(): StoredSession | null {
    return this.session;
  }

  write(session: StoredSession | null): void {
    this.session = session;
  }
}
