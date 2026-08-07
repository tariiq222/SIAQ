// Credits current-principal contract tests (CREDITS-CORE-13).
//
// The frozen OpenAPI `GET /credits/balance` and `GET /credits/ledger`
// operations carry no `userId` and inherit authenticated current-principal
// security. This suite locks that contract on the mock side: ownership is
// derived from the active full-session principal (missing/expired/restricted/
// non-active sessions are rejected consistently), balance and ledger are
// strictly owner-scoped, ledger is newest-first and detached, and the
// hook/service signatures stay current-principal (zero-arg service methods,
// hooks keeping the principal id only as a cache-key/enabled gate).

import { beforeEach, describe, expect, it } from "vitest";
import { creditsApi } from "@/services";
import { useBalance, useLedger } from "@/services/hooks";
import type { ApiEnvelope, CreditBalance, CreditLedgerEntry } from "@/services/contracts/types";
import {
  getDB,
  resetDB,
  setTokenStore,
  writeSession,
  type StoredSession,
} from "@/services/mocks/store";
import { InMemoryTokenStore } from "@/services/mocks/in-memory-token-store";

function sessionFor(userId: string, overrides: Partial<StoredSession> = {}) {
  writeSession({
    opaqueSessionId: `session-${userId}`,
    csrfToken: `csrf-${userId}`,
    userId,
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    accessMode: "full",
    ...overrides,
  });
}

async function expectCode(operation: Promise<unknown>, code: string) {
  await expect(operation).rejects.toMatchObject({ code });
}

// Compile-time signature checks — these bind function references / arrow
// wrappers without ever invoking them, so they prove the current-principal
// contract types check while staying side-effect-free: `balance()`/`ledger()`
// take zero arguments, and the hooks accept an optional principal id that is
// only a cache-key/enabled gate.
const _sigBalanceApi: () => Promise<ApiEnvelope<CreditBalance>> = () => creditsApi.balance();
const _sigLedgerApi: () => Promise<ApiEnvelope<CreditLedgerEntry[]>> = () => creditsApi.ledger();
const _sigUseBalance: (userId?: string) => ReturnType<typeof useBalance> = useBalance;
const _sigUseLedger: (userId?: string) => ReturnType<typeof useLedger> = useLedger;

describe("CreditsApi current-principal contract (balance + ledger)", () => {
  beforeEach(() => {
    setTokenStore(new InMemoryTokenStore());
    resetDB();
    writeSession(null);
  });

  it("denies balance and ledger without a session", async () => {
    await expectCode(creditsApi.balance(), "UNAUTHORIZED");
    await expectCode(creditsApi.ledger(), "UNAUTHORIZED");
  });

  it("denies balance and ledger with an expired session", async () => {
    sessionFor("user-paid", { expiresAt: new Date(Date.now() - 60_000).toISOString() });
    await expectCode(creditsApi.balance(), "UNAUTHORIZED");
    await expectCode(creditsApi.ledger(), "UNAUTHORIZED");
  });

  it("denies balance and ledger from a restricted access session", async () => {
    sessionFor("user-paid", { accessMode: "account_recovery" });
    await expectCode(creditsApi.balance(), "FORBIDDEN");
    await expectCode(creditsApi.ledger(), "FORBIDDEN");
  });

  it("denies balance and ledger for a non-active account", async () => {
    sessionFor("user-suspended");
    await expectCode(creditsApi.balance(), "FORBIDDEN");
    await expectCode(creditsApi.ledger(), "FORBIDDEN");
  });

  it("computes balance for the current principal only", async () => {
    sessionFor("user-paid");
    const balance = (await creditsApi.balance()).data;
    expect(balance.monthly.total).toBe(100);
    expect(balance.monthly.available).toBe(100);
    expect(balance.free.capDaily).toBe(5);
    expect(balance.free.available).toBe(2);
    expect(balance.topups.length).toBe(2);
  });

  it("returns an owner-only, newest-first, detached ledger for the current principal", async () => {
    sessionFor("user-paid");
    const ledger = (await creditsApi.ledger()).data;
    expect(ledger.length).toBeGreaterThan(0);
    expect(ledger.every((e) => e.userId === "user-paid")).toBe(true);
    // Never exposes other principals' entries (user-free's +50 inviter reward).
    expect(ledger.some((e) => e.id === "led-ref-sub-inviter")).toBe(false);
    for (let i = 1; i < ledger.length; i++) {
      expect(ledger[i - 1].createdAt >= ledger[i].createdAt).toBe(true);
    }
    // Detached clones: mutating a returned entry cannot leak into the store,
    // and the returned objects are not the store's references.
    const first = ledger[0];
    const dbEntry = getDB().ledger.find((e) => e.id === first.id)!;
    expect(first).not.toBe(dbEntry);
    first.amount = 9999;
    first.note = "mutated";
    expect(dbEntry.amount).not.toBe(9999);
    expect(dbEntry.note).not.toBe("mutated");
  });

  it("switching the principal to user-free changes the data and never exposes user-paid entries", async () => {
    sessionFor("user-paid");
    const paidBalance = (await creditsApi.balance()).data;
    expect(paidBalance.monthly.total).toBe(100);
    const paidLedger = (await creditsApi.ledger()).data;
    expect(paidLedger.every((e) => e.userId === "user-paid")).toBe(true);

    sessionFor("user-free");
    const freeBalance = (await creditsApi.balance()).data;
    expect(freeBalance.monthly.total).toBe(0);
    expect(freeBalance.monthly.available).toBe(0);
    expect(freeBalance.free.available).toBe(5);
    expect(freeBalance.topups).toHaveLength(1);
    expect(freeBalance.topups[0].available).toBe(50);

    const freeLedger = (await creditsApi.ledger()).data;
    expect(freeLedger.every((e) => e.userId === "user-free")).toBe(true);
    expect(freeLedger.map((e) => e.id)).toEqual(["led-ref-sub-inviter"]);
  });
});
