// Canonical BillingApi contract tests (BILL-CORE-06).
//
// These tests exercise the current-principal billing surface only: public
// catalog reads (no session), session-derived ownership, monthly upgrade
// with Idempotency-Key replay, end-of-cycle cancellation, and topup
// purchases returning PaymentListEnvelope-shaped `Payment[]`.
//
// Minimal plan catalog (documented choice): the mock sells the monthly plan
// only, priced from the admin PricingConfig — no annual price is invented —
// so a `yearly` upgrade rejects with NOT_FOUND.
import { beforeEach, describe, expect, it } from "vitest";
import { adminApi, billingApi, creditsApi } from "@/services";
import { getDB, resetDB, setTokenStore, writeSession } from "./store";
import { InMemoryTokenStore } from "./in-memory-token-store";

function sessionFor(userId: string) {
  writeSession({
    opaqueSessionId: `session-${userId}`,
    csrfToken: `csrf-${userId}`,
    userId,
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    accessMode: "full",
  });
}

async function expectCode(operation: Promise<unknown>, code: string) {
  await expect(operation).rejects.toMatchObject({ code });
}

// Current-principal helper: balance() derives the owner from the active full
// session, so callers must establish that session (sessionFor) first.
function totalBalance() {
  return creditsApi.balance().then((r) => {
    const b = r.data;
    return b.free.available + b.monthly.available + b.topups.reduce((a, t) => a + t.available, 0);
  });
}

describe("BillingApi canonical contract", () => {
  beforeEach(() => {
    setTokenStore(new InMemoryTokenStore());
    resetDB();
    writeSession(null);
  });

  it("serves the public plan catalog without a session, from admin pricing as source of truth", async () => {
    const plans = (await billingApi.listPlans()).data;
    // Minimal catalog: exactly the currently supported monthly plan.
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      key: "monthly",
      interval: "month",
      priceSar: 59,
      monthlyCredits: 100,
      active: true,
    });
    expect(plans[0].features.length).toBeGreaterThanOrEqual(3);
    expect(plans[0].features).toContain("pptx_export");
    // Detached: mutating the store afterwards does not leak into the reply.
    expect(plans[0]).not.toBe(getDB().pricing);

    // The admin pricing surface is the single source of truth.
    await adminApi.updatePricing({ subscriptionPriceSar: 89, subscriptionMonthlyCredits: 250 });
    expect((await billingApi.listPlans()).data[0]).toMatchObject({
      priceSar: 89,
      monthlyCredits: 250,
    });
  });

  it("lists only active topup packages, sorted by order, without a session", async () => {
    const topups = (await billingApi.listTopups()).data;
    expect(topups.map((t) => t.id)).toEqual(["topup-50", "topup-150", "topup-400"]);
    expect(topups[0]).not.toBe(getDB().topups[0]); // detached

    // Deactivate one and reorder another: only active, order-sorted remain.
    const db = getDB();
    db.topups.find((t) => t.id === "topup-150")!.active = false;
    db.topups.find((t) => t.id === "topup-50")!.order = 5;
    expect((await billingApi.listTopups()).data.map((t) => t.id)).toEqual([
      "topup-400",
      "topup-50",
    ]);
  });

  it("denies every current-principal operation without a session", async () => {
    await expectCode(billingApi.getSubscription(), "UNAUTHORIZED");
    await expectCode(
      billingApi.upgrade({ planKey: "monthly" }, "upgrade-unauth-key-1"),
      "UNAUTHORIZED",
    );
    await expectCode(billingApi.cancel(), "UNAUTHORIZED");
    await expectCode(
      billingApi.purchaseTopup({ packageId: "topup-50" }, "topup-unauth-key-1"),
      "UNAUTHORIZED",
    );
    await expectCode(billingApi.listPayments(), "UNAUTHORIZED");
    await expectCode(billingApi.listInvoices(), "UNAUTHORIZED");
    await expectCode(billingApi.getInvoice("inv-1"), "UNAUTHORIZED");
  });

  it("returns owner-scoped, detached histories and rejects cross-owner invoice access", async () => {
    sessionFor("user-paid");
    const sub = (await billingApi.getSubscription()).data;
    expect(sub).toMatchObject({
      id: "sub-paid",
      userId: "user-paid",
      status: "active",
      priceSar: 59,
      monthlyCredits: 100,
    });
    expect(sub.currentPeriodStart).toBeTruthy();
    expect(sub.currentPeriodEnd).toBeTruthy();

    const payments = (await billingApi.listPayments()).data;
    expect(payments).toHaveLength(3);
    expect(payments.every((p) => p.userId === "user-paid")).toBe(true);
    expect(payments[0]).not.toBe(getDB().payments[0]); // detached

    const invoices = (await billingApi.listInvoices()).data;
    expect(invoices).toHaveLength(3);
    expect(invoices.every((i) => i.userId === "user-paid")).toBe(true);

    const invoice = (await billingApi.getInvoice("inv-1")).data;
    expect(invoice).toMatchObject({ id: "inv-1", paymentId: "pay-1", totalSar: 59 });

    // Another principal sees none of the paid user's history, and a foreign
    // invoice id is indistinguishable from an unknown one: NOT_FOUND.
    sessionFor("user-free");
    expect((await billingApi.listPayments()).data).toEqual([]);
    expect((await billingApi.listInvoices()).data).toEqual([]);
    await expectCode(billingApi.getInvoice("inv-1"), "NOT_FOUND");
    await expectCode(billingApi.getInvoice("inv-unknown"), "NOT_FOUND");
  });

  it("throws NOT_FOUND when the current principal has no subscription record", async () => {
    sessionFor("user-unverified"); // seeded without a subscription
    await expectCode(billingApi.getSubscription(), "NOT_FOUND");
  });

  it("upgrades monthly: activation, coherent payment/invoice, one-time referral reward, idempotent replay", async () => {
    sessionFor("user-free");
    // Give the invitee an unpaid referral so the upgrade dispenses the
    // subscription reward exactly once.
    getDB().referrals.push({
      id: "ref-upgrade",
      referrerId: "admin-1",
      inviteeId: "user-free",
      code: "ABDULLAH-365",
      status: "pending",
      signupRewardPaid: false,
      subscriptionRewardPaid: false,
      createdAt: new Date().toISOString(),
    });
    const paymentsBefore = getDB().payments.filter((p) => p.userId === "user-free").length;
    const invoicesBefore = getDB().invoices.filter((i) => i.userId === "user-free").length;

    const result = await billingApi.upgrade(
      { planKey: "monthly", paymentMethodId: "mada" },
      "upgrade-monthly-key-1",
    );
    expect(result.data).toMatchObject({
      id: "sub-free",
      userId: "user-free",
      status: "active",
      priceSar: 59,
      monthlyCredits: 100,
    });
    expect(result.data.currentPeriodStart).toBeTruthy();
    expect(result.data.currentPeriodEnd).toBeTruthy();
    expect(result.data.cancelAt).toBeUndefined();
    expect(getDB().users.find((u) => u.id === "user-free")?.subscriptionTier).toBe("paid");

    // Coherent Payment + Invoice under seed tax rules (15% inclusive →
    // 59 SAR gross = 51.30 net + 7.70 tax).
    const db = getDB();
    const payment = db.payments.find((p) => p.userId === "user-free" && p.kind === "subscription")!;
    expect(payment).toMatchObject({
      amountSar: 51.3,
      taxSar: 7.7,
      method: "mada",
      status: "paid",
      kind: "subscription",
    });
    const invoice = db.invoices.find((i) => i.id === payment.invoiceId)!;
    expect(invoice).toMatchObject({
      userId: "user-free",
      paymentId: payment.id,
      amountSar: 51.3,
      taxSar: 7.7,
      totalSar: 59,
    });

    // Referral subscription reward dispensed once for referrer + invitee.
    const rewards = db.ledger.filter(
      (e) => e.note === "reward:ref-upgrade" && e.reason === "referral_subscription",
    );
    expect(rewards.map((r) => [r.userId, r.amount])).toEqual([
      ["admin-1", 50],
      ["user-free", 25],
    ]);
    expect(db.referrals.find((r) => r.id === "ref-upgrade")).toMatchObject({
      subscriptionRewardPaid: true,
      status: "fulfilled",
    });

    // Replay with the same key returns the same subscription and duplicates
    // nothing — even with a different payment method in the request.
    const replay = await billingApi.upgrade(
      { planKey: "monthly", paymentMethodId: "applepay" },
      "upgrade-monthly-key-1",
    );
    expect(replay.data.id).toBe(result.data.id);
    expect(replay.data.currentPeriodStart).toBe(result.data.currentPeriodStart);
    expect(getDB().payments.filter((p) => p.userId === "user-free")).toHaveLength(
      paymentsBefore + 1,
    );
    expect(getDB().invoices.filter((i) => i.userId === "user-free")).toHaveLength(
      invoicesBefore + 1,
    );
    expect(getDB().ledger.filter((e) => e.note === "reward:ref-upgrade")).toHaveLength(2);

    // A fresh key reactivates (renews the period) and charges again.
    const again = await billingApi.upgrade({ planKey: "monthly" }, "upgrade-monthly-key-2");
    expect(again.data).toMatchObject({ id: "sub-free", status: "active" });
    expect(getDB().payments.filter((p) => p.userId === "user-free")).toHaveLength(
      paymentsBefore + 2,
    );
  });

  it("replays an upgrade key from its immutable snapshot after the live subscription changes", async () => {
    sessionFor("user-free");
    // Give the invitee an unpaid referral so the upgrade dispenses the
    // subscription reward once — a replay must never re-dispense it.
    getDB().referrals.push({
      id: "ref-replay-change",
      referrerId: "admin-1",
      inviteeId: "user-free",
      code: "ABDULLAH-365",
      status: "pending",
      signupRewardPaid: false,
      subscriptionRewardPaid: false,
      createdAt: new Date().toISOString(),
    });
    const paymentsBefore = getDB().payments.filter((p) => p.userId === "user-free").length;
    const invoicesBefore = getDB().invoices.filter((i) => i.userId === "user-free").length;
    const ledgerBefore = getDB().ledger.length;

    const upgraded = await billingApi.upgrade(
      { planKey: "monthly", paymentMethodId: "mada" },
      "upgrade-replay-change-key-1",
    );
    // The first response is the live object; freeze a copy before the live
    // subscription is mutated by the cancellation below.
    const original = structuredClone(upgraded.data);
    expect(original).toMatchObject({ id: "sub-free", status: "active", priceSar: 59 });
    expect(original.cancelAt).toBeUndefined();
    expect(getDB().ledger.filter((e) => e.note === "reward:ref-replay-change")).toHaveLength(2);

    // The live subscription is cancelled after the upgrade completed.
    await billingApi.cancel();
    const cancelled = getDB().subscriptions.find((s) => s.id === "sub-free")!;
    expect(cancelled.status).toBe("cancelled_at_period_end");
    expect(cancelled.cancelAt).toBeTruthy();

    // Replaying the old key returns the original snapshot — active, without
    // cancelAt, with the original period — while the persisted subscription
    // stays cancelled and no payment/invoice/reward side effect is repeated.
    const replay = await billingApi.upgrade(
      { planKey: "monthly", paymentMethodId: "applepay" },
      "upgrade-replay-change-key-1",
    );
    expect(replay.data).toEqual(original);
    expect(replay.data.status).toBe("active");
    expect(replay.data.cancelAt).toBeUndefined();
    expect(replay.data.currentPeriodStart).toBe(original.currentPeriodStart);
    expect(replay.data.currentPeriodEnd).toBe(original.currentPeriodEnd);
    expect(getDB().subscriptions.find((s) => s.id === "sub-free")).toMatchObject({
      status: "cancelled_at_period_end",
    });
    expect(getDB().payments.filter((p) => p.userId === "user-free")).toHaveLength(
      paymentsBefore + 1,
    );
    expect(getDB().invoices.filter((i) => i.userId === "user-free")).toHaveLength(
      invoicesBefore + 1,
    );
    // Only the original upgrade's two referral reward entries exist — the
    // replay did not re-dispense.
    expect(getDB().ledger).toHaveLength(ledgerBefore + 2);
    expect(getDB().ledger.filter((e) => e.note === "reward:ref-replay-change")).toHaveLength(2);

    // A fresh key renews the live subscription into a new period…
    const renewed = await billingApi.upgrade({ planKey: "monthly" }, "upgrade-replay-change-key-2");
    expect(renewed.data.currentPeriodStart).not.toBe(original.currentPeriodStart);
    expect(getDB().payments.filter((p) => p.userId === "user-free")).toHaveLength(
      paymentsBefore + 2,
    );

    // …and the old key still replays the original snapshot, side-effect free.
    const replayAfterRenew = await billingApi.upgrade(
      { planKey: "monthly" },
      "upgrade-replay-change-key-1",
    );
    expect(replayAfterRenew.data).toEqual(original);
    expect(getDB().payments.filter((p) => p.userId === "user-free")).toHaveLength(
      paymentsBefore + 2,
    );
    expect(getDB().invoices.filter((i) => i.userId === "user-free")).toHaveLength(
      invoicesBefore + 2,
    );
    expect(getDB().ledger.filter((e) => e.note === "reward:ref-replay-change")).toHaveLength(2);
  });

  it("migrates legacy string idempotency records on first replay without crashing", async () => {
    // Persisted databases written before the snapshot record existed may
    // hold a bare resource-id string under a scope; replays must resolve
    // them once, migrate them to a record, and keep side effects absent.
    sessionFor("user-free");
    const upgradeScope = "billing:upgrade:user-free:legacy-upgrade-key";
    getDB().billingIdempotency[upgradeScope] = "sub-free";
    getDB().subscriptions.find((s) => s.id === "sub-free")!.status = "cancelled_at_period_end";
    getDB().subscriptions.find((s) => s.id === "sub-free")!.cancelAt = new Date().toISOString();

    const replay = await billingApi.upgrade({ planKey: "monthly" }, "legacy-upgrade-key");
    expect(replay.data).toMatchObject({ id: "sub-free", status: "cancelled_at_period_end" });
    expect(getDB().billingIdempotency[upgradeScope]).toMatchObject({
      kind: "upgrade",
      resourceId: "sub-free",
      snapshot: expect.objectContaining({ id: "sub-free", status: "cancelled_at_period_end" }),
    });
    // No side effects were created by the legacy replay.
    expect(getDB().payments.filter((p) => p.userId === "user-free")).toHaveLength(0);

    sessionFor("user-paid");
    const topupScope = "billing:topup:user-paid:legacy-topup-key";
    const paymentsBefore = getDB().payments.length;
    getDB().billingIdempotency[topupScope] = "pay-1";
    const topupReplay = await billingApi.purchaseTopup(
      { packageId: "topup-50" },
      "legacy-topup-key",
    );
    expect(topupReplay.data[0].id).toBe("pay-1");
    expect(getDB().billingIdempotency[topupScope]).toEqual({
      kind: "topup",
      resourceId: "pay-1",
    });
    expect(getDB().payments.length).toBe(paymentsBefore);
  });

  it("rejects the unsupported yearly plan and unknown plan keys with typed errors", async () => {
    sessionFor("user-free");
    // Documented minimal catalog: only monthly is listed, so a yearly
    // upgrade has no active listed plan to resolve to.
    await expectCode(
      billingApi.upgrade({ planKey: "yearly" }, "upgrade-yearly-key-1"),
      "NOT_FOUND",
    );
    await expectCode(
      billingApi.upgrade({ planKey: "quarterly" } as never, "upgrade-unknown-key-1"),
      "VALIDATION",
    );
    // Neither attempt produced side effects.
    expect(getDB().users.find((u) => u.id === "user-free")?.subscriptionTier).toBe("free");
    expect(getDB().payments.filter((p) => p.userId === "user-free")).toHaveLength(0);
  });

  it("requires a non-empty Idempotency-Key on upgrade and purchaseTopup", async () => {
    sessionFor("user-free");
    await expectCode(billingApi.upgrade({ planKey: "monthly" }, ""), "VALIDATION");
    await expectCode(billingApi.upgrade({ planKey: "monthly" }, "   "), "VALIDATION");
    sessionFor("user-paid");
    await expectCode(billingApi.purchaseTopup({ packageId: "topup-50" }, ""), "VALIDATION");
    await expectCode(billingApi.purchaseTopup({ packageId: "topup-50" }, "  "), "VALIDATION");
  });

  it("cancels at the current period end and rejects free / missing subscriptions", async () => {
    sessionFor("user-paid");
    const periodEnd = getDB().subscriptions.find((s) => s.userId === "user-paid")!.currentPeriodEnd;

    const result = await billingApi.cancel();

    expect(result.data).toMatchObject({
      status: "cancelled_at_period_end",
      priceSar: 59,
      monthlyCredits: 100,
    });
    expect(result.data.cancelAt).toBe(periodEnd);
    // Paid tier and monthly access continue through the period end.
    expect(getDB().users.find((u) => u.id === "user-paid")?.subscriptionTier).toBe("paid");

    sessionFor("user-free");
    await expectCode(billingApi.cancel(), "SUBSCRIPTION_REQUIRED");
    sessionFor("user-unverified"); // no subscription record
    await expectCode(billingApi.cancel(), "SUBSCRIPTION_REQUIRED");
  });

  it("purchases a topup as Payment[] with tax/invoice/ledger coherence and idempotent replay", async () => {
    sessionFor("user-paid");
    const beforeTotal = await totalBalance();
    const paymentsBefore = getDB().payments.length;
    const invoicesBefore = getDB().invoices.length;
    const ledgerBefore = getDB().ledger.length;

    const result = await billingApi.purchaseTopup(
      { packageId: "topup-50", paymentMethodId: "applepay" },
      "topup-purchase-key-1",
    );
    // PaymentListEnvelope shape: data is an array of payments.
    expect(result.data).toHaveLength(1);
    const payment = result.data[0];
    expect(payment).toMatchObject({
      userId: "user-paid",
      method: "applepay",
      status: "paid",
      kind: "topup",
      amountSar: 25.22,
      taxSar: 3.78,
    });
    expect(payment.amountSar + payment.taxSar).toBe(29);

    const db = getDB();
    expect(db.payments.length).toBe(paymentsBefore + 1);
    expect(db.invoices.length).toBe(invoicesBefore + 1);
    const invoice = db.invoices.find((i) => i.id === payment.invoiceId)!;
    expect(invoice).toMatchObject({ paymentId: payment.id, totalSar: 29 });
    expect(invoice.lineItems).toContainEqual({ description: "إضافة رصيد: 50", amountSar: 25.22 });

    const entry = db.ledger.find(
      (e) => e.userId === "user-paid" && e.amount === 50 && e.source === "topup",
    )!;
    expect(entry.reason).toBe("admin_adjustment");
    expect(entry.expiresAt).toBeTruthy();
    expect(entry.note).toMatch(/^topup:[^:]+:.+$/);
    expect(entry.balanceBefore).toBe(beforeTotal);
    expect(entry.balanceAfter).toBe(beforeTotal + 50);
    // The bucket is spendable through the regular balance projection.
    expect((await creditsApi.balance()).data.topups.some((t) => t.available === 50)).toBe(true);

    // Unknown payment methods fall back to card per repository convention.
    const cardResult = await billingApi.purchaseTopup(
      { packageId: "topup-50", paymentMethodId: "visa" },
      "topup-purchase-key-2",
    );
    expect(cardResult.data[0].method).toBe("card");
    expect(db.ledger.length).toBe(ledgerBefore + 2);

    // Replay returns the stored payment and duplicates nothing.
    const replay = await billingApi.purchaseTopup(
      { packageId: "topup-150", paymentMethodId: "mada" },
      "topup-purchase-key-1",
    );
    expect(replay.data[0].id).toBe(payment.id);
    expect(db.payments.length).toBe(paymentsBefore + 2);
    expect(db.invoices.length).toBe(invoicesBefore + 2);
    expect(db.ledger.length).toBe(ledgerBefore + 2);

    // cancelled_at_period_end and past_due subscriptions keep purchasing.
    await billingApi.cancel();
    const afterCancel = await billingApi.purchaseTopup(
      { packageId: "topup-400" },
      "topup-cancelled-key-1",
    );
    expect(afterCancel.data[0].kind).toBe("topup");
    db.subscriptions.find((s) => s.userId === "user-paid")!.status = "past_due";
    const afterPastDue = await billingApi.purchaseTopup(
      { packageId: "topup-400" },
      "topup-past-due-key-1",
    );
    expect(afterPastDue.data[0].kind).toBe("topup");
  });

  it("rejects topup purchases for missing/inactive packages and free subscriptions", async () => {
    sessionFor("user-free");
    await expectCode(
      billingApi.purchaseTopup({ packageId: "topup-50" }, "topup-free-key-1"),
      "SUBSCRIPTION_REQUIRED",
    );
    sessionFor("user-paid");
    getDB().topups.find((t) => t.id === "topup-50")!.active = false;
    await expectCode(
      billingApi.purchaseTopup({ packageId: "topup-50" }, "topup-inactive-key-1"),
      "VALIDATION",
    );
    await expectCode(
      billingApi.purchaseTopup({ packageId: "topup-missing" }, "topup-missing-key-1"),
      "NOT_FOUND",
    );
  });
});
