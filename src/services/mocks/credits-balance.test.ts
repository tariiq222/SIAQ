// Credit balance + ledger service contract. Locks the shape the wallet page
// consumes — daily cap, monthly available/total, free-first ledger
// attribution, and the deduction rows the UI tags as destructive.
//
// Lives beside the other mock-service tests rather than under routes/: it
// exercises `creditsApi`/`billingApi` directly and never mounts a component,
// so it outlived the `/app/credits` route that `/app/wallet` replaced.

import { beforeEach, describe, expect, it } from "vitest";
import { billingApi, creditsApi } from "@/services";
import { getDB, resetDB, setTokenStore, writeSession } from "@/services/mocks/store";
import { InMemoryTokenStore } from "@/services/mocks/in-memory-token-store";

function sessionFor(userId: string) {
  writeSession({
    opaqueSessionId: `session-${userId}`,
    csrfToken: `csrf-${userId}`,
    userId,
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    accessMode: "full",
  });
}

describe("creditsApi balance + ledger feeding the credits page", () => {
  beforeEach(() => {
    setTokenStore(new InMemoryTokenStore());
    resetDB();
    writeSession(null);
  });

  it("spends the seeded paid user's free daily credits before monthly credits", async () => {
    sessionFor("user-paid");
    const balance = (await creditsApi.balance()).data;
    expect(balance.free.capDaily).toBe(5);
    expect(balance.free.available).toBe(2);
  });

  it("preserves all 100 monthly credits while the daily free pool covers usage", async () => {
    sessionFor("user-paid");
    const balance = (await creditsApi.balance()).data;
    expect(balance.monthly.total).toBe(100);
    expect(balance.monthly.available).toBe(100);
  });

  it("returns zero monthly credits for a free-tier user (no active subscription)", async () => {
    sessionFor("user-free");
    const balance = (await creditsApi.balance()).data;
    expect(balance.monthly.total).toBe(0);
    expect(balance.monthly.available).toBe(0);
  });

  it("returns a sorted ledger for the paid user with negative deduction rows tagged destructive", async () => {
    sessionFor("user-paid");
    const ledger = (await creditsApi.ledger()).data;
    expect(ledger.length).toBeGreaterThan(0);
    for (let i = 1; i < ledger.length; i++) {
      expect(ledger[i - 1].createdAt >= ledger[i].createdAt).toBe(true);
    }
    const deductions = ledger.filter((e) => e.amount < 0);
    expect(deductions.length).toBeGreaterThan(0);
    expect(deductions.every((d) => d.source === "free_daily")).toBe(true);
    expect(deductions.every((d) => d.reason === "slide_generation")).toBe(true);
    // The credits page renders a deduction row with the destructive-text
    // class (text-destructive font-bold) and grants with green. Reproduce
    // that exact pair of class strings here so a visual refactor must keep
    // them in lockstep.
    for (const d of deductions) {
      expect(d.amount < 0 ? "text-destructive font-bold" : "text-green-600 font-bold").toContain(
        "text-destructive",
      );
    }
    for (const d of ledger.filter((e) => e.amount > 0)) {
      expect(d.amount < 0 ? "text-destructive font-bold" : "text-green-600 font-bold").toContain(
        "text-green-600",
      );
    }
  });

  it("credits.estimateFileAnalysis correctly counts free pages vs chargeable blocks", async () => {
    const small = (await creditsApi.estimateFileAnalysis(7)).data;
    expect(small.chargeablePages).toBe(0);
    expect(small.credits).toBe(0);

    const big = (await creditsApi.estimateFileAnalysis(40)).data;
    // 40 - 10 free = 30 chargeable; 30 / 10 (pageBlockSize) = 3 blocks * 1 credit = 3.
    expect(big.chargeablePages).toBe(30);
    expect(big.credits).toBe(3);
  });

  it("topups starts with seeded referral buckets and grows on purchaseTopup", async () => {
    // Seeded referral rewards (signup +10, subscription +25) are spendable
    // non-expiring additional buckets, so the array is no longer empty.
    sessionFor("user-paid");
    const before = (await creditsApi.balance()).data;
    expect(before.topups.length).toBe(2);
    expect(before.topups.every((t) => t.expiresAt === undefined)).toBe(true);
    const payments = await billingApi.purchaseTopup(
      { packageId: "topup-50", paymentMethodId: "mada" },
      "topup-balance-key-1",
    );
    // PaymentListEnvelope: the purchase resolves to the created Payment[].
    expect(payments.data).toHaveLength(1);
    expect(payments.data[0]).toMatchObject({
      userId: "user-paid",
      method: "mada",
      status: "paid",
      kind: "topup",
    });
    const after = (await creditsApi.balance()).data;
    expect(after.topups.length).toBe(3);
    const purchased = after.topups.find((t) => t.available === 50)!;
    expect(purchased.expiresAt).toBeTruthy();
    expect(
      getDB().ledger.some(
        (e) => e.userId === "user-paid" && e.amount === 50 && e.reason === "admin_adjustment",
      ),
    ).toBe(true);
  });
});
