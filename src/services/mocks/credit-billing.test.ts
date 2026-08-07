import { beforeEach, describe, expect, it } from "vitest";
import { adminApi, billingApi, creditsApi, presentationApi } from "./api";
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

describe("credit and billing contracts", () => {
  beforeEach(() => {
    setTokenStore(new InMemoryTokenStore());
    resetDB();
    writeSession(null);
  });

  it("adds purchased top-up credits with an expiration date", async () => {
    // Current-principal read: balance() derives the owner from the active
    // full session, so establish user-paid as the principal first.
    sessionFor("user-paid");
    const before = (await creditsApi.balance()).data;

    await billingApi.purchaseTopup(
      { packageId: "topup-50", paymentMethodId: "mada" },
      "credit-topup-key-1",
    );

    const after = (await creditsApi.balance()).data;
    expect(after.topups).toHaveLength(before.topups.length + 1);
    const purchased = after.topups.find((t) => t.available === 50)!;
    expect(purchased).toMatchObject({ available: 50 });
    expect(purchased.expiresAt).toBeTruthy();
  });

  it("keeps both buckets when the same top-up package is purchased twice", async () => {
    // Regression: presentationId used to be the packageId, which collided
    // across purchases and overwrote the first bucket. Each purchase must
    // now carry its own unique bucket id — two fresh Idempotency-Keys
    // guarantee two distinct purchases.
    sessionFor("user-paid");
    await billingApi.purchaseTopup(
      { packageId: "topup-50", paymentMethodId: "mada" },
      "credit-topup-key-2",
    );
    await billingApi.purchaseTopup(
      { packageId: "topup-50", paymentMethodId: "mada" },
      "credit-topup-key-3",
    );
    const after = (await creditsApi.balance()).data;
    const purchased = after.topups.filter((t) => t.available === 50);
    expect(purchased).toHaveLength(2);
    expect(purchased.every((t) => t.expiresAt !== undefined)).toBe(true);
    const ids = new Set(purchased.map((t) => t.id));
    expect(ids.size).toBe(2);
  });

  it("records the purchased top-up ledger entry against the real pre-purchase balance", async () => {
    // Current-principal read: establish user-paid as the principal first.
    sessionFor("user-paid");
    const before = (await creditsApi.balance()).data;
    const beforeTotal =
      before.free.available +
      before.monthly.available +
      before.topups.reduce((a, t) => a + t.available, 0);

    await billingApi.purchaseTopup(
      { packageId: "topup-50", paymentMethodId: "mada" },
      "credit-topup-key-4",
    );

    // The positive entry opens on the user's actual pre-purchase total —
    // free, monthly, and existing buckets included — never 0.
    const entry = getDB().ledger.find((e) => e.reason === "admin_adjustment" && e.amount === 50)!;
    expect(entry.balanceBefore).toBe(beforeTotal);
    expect(entry.balanceAfter).toBe(beforeTotal + 50);

    const after = (await creditsApi.balance()).data;
    const afterTotal =
      after.free.available +
      after.monthly.available +
      after.topups.reduce((a, t) => a + t.available, 0);
    expect(entry.balanceAfter).toBe(afterTotal);
  });

  it("consumes free credits before monthly credits and top-up buckets", async () => {
    const db = getDB();
    db.ledger = db.ledger.filter((entry) => entry.userId !== "user-paid");
    db.pricing.freeDailySlides = 2;
    db.pricing.costPerSlide = 7;
    const sub = db.subscriptions.find((item) => item.userId === "user-paid")!;
    sub.monthlyCredits = 3;
    sessionFor("user-paid");
    await billingApi.purchaseTopup(
      { packageId: "topup-50", paymentMethodId: "mada" },
      "credit-topup-key-5",
    );
    const activeDb = getDB();

    const presentation = activeDb.presentations.find(
      (item) => item.userId === "user-paid" && item.slides.length > 0,
    )!;
    // Deterministic single-slide generation: startGeneration charges
    // costPerSlide per outline item, so a one-item outline costs exactly 7.
    presentation.outline = [{ id: "o-0", order: 0, title: "عنوان", purpose: "غرض" }];
    presentation.slides = [{ ...presentation.slides[0], status: "queued" as const }];
    presentation.status = "generating";

    setTokenStore(new InMemoryTokenStore());
    writeSession(null);
    sessionFor("user-paid");
    await presentationApi.startGeneration(presentation.id, "split-consumption-key");

    const deductions = getDB()
      .ledger.filter((entry) => entry.presentationId === presentation.id && entry.amount < 0)
      .map((entry) => ({
        source: entry.source,
        amount: entry.amount,
        balanceBefore: entry.balanceBefore,
        balanceAfter: entry.balanceAfter,
      }));
    // Ledger arithmetic is sequential across the split sources: every entry
    // opens where the previous one closed and the last entry closes on the
    // real post-charge total (7-credit charge split 2 free + 3 monthly +
    // 2 topup out of 55).
    expect(deductions).toEqual([
      { source: "free_daily", amount: -2, balanceBefore: 55, balanceAfter: 53 },
      { source: "monthly", amount: -3, balanceBefore: 53, balanceAfter: 50 },
      { source: "topup", amount: -2, balanceBefore: 50, balanceAfter: 48 },
    ]);
    const after = (await creditsApi.balance()).data;
    const remaining =
      after.free.available +
      after.monthly.available +
      after.topups.reduce((a, t) => a + t.available, 0);
    // The final split entry must equal the actual post-charge total.
    expect(remaining).toBe(48);
  });

  it("ignores monthly deductions dated before currentPeriodStart", async () => {
    // Regression: monthlyUsed used to sum all-time ledger entries, so
    // prior-month usage would carry over and understate `available`.
    const sub = getDB().subscriptions.find((s) => s.userId === "user-paid")!;
    // Capture baseline before injecting the stale entry — don't hard-code
    // seed-deduction arithmetic, which can change as the seed evolves.
    // Current-principal read: establish user-paid as the principal first.
    sessionFor("user-paid");
    const baseline = (await creditsApi.balance()).data;
    const periodStart = new Date(sub.currentPeriodStart!).getTime();
    const oneDayMs = 86_400_000;
    getDB().ledger.push({
      id: "pre-period-monthly",
      userId: "user-paid",
      createdAt: new Date(periodStart - oneDayMs).toISOString(),
      reason: "admin_adjustment",
      amount: -40,
      source: "monthly",
      presentationId: undefined,
      balanceBefore: 100,
      balanceAfter: 60,
      status: "consumed",
    });
    const after = (await creditsApi.balance()).data;
    // Pre-period deduction must NOT be counted, so available is unchanged
    // from the baseline. If the regression regresses, available would
    // drop by 40 here.
    expect(after.monthly.available).toBe(baseline.monthly.available);
    expect(after.monthly.total).toBe(baseline.monthly.total);
  });

  it("blocks top-up purchases without an active subscription", async () => {
    sessionFor("user-free");
    await expect(
      billingApi.purchaseTopup(
        { packageId: "topup-50", paymentMethodId: "mada" },
        "credit-topup-key-6",
      ),
    ).rejects.toMatchObject({
      code: "SUBSCRIPTION_REQUIRED",
    });
  });

  it("records old and new pricing values in the audit log", async () => {
    const oldCost = getDB().pricing.costPerSlide;

    await adminApi.updatePricing({ costPerSlide: oldCost + 1 });
    const entry = getDB().audit.at(-1);
    expect(entry?.before).toMatchObject({ costPerSlide: oldCost });
    expect(entry?.after).toMatchObject({ costPerSlide: oldCost + 1 });
  });

  it("uses Arabic balance language in seeded and purchased top-up invoices", async () => {
    const seededDescriptions = getDB().invoices.flatMap((invoice) =>
      invoice.lineItems.map((item) => item.description),
    );
    expect(seededDescriptions.join("\n")).not.toMatch(/كريدت|كريديت/u);
    expect(seededDescriptions).toContain("إضافة رصيد: ١٥٠");

    sessionFor("user-paid");
    await billingApi.purchaseTopup(
      { packageId: "topup-50", paymentMethodId: "mada" },
      "credit-topup-key-7",
    );

    const purchasedDescriptions = getDB()
      .invoices.at(-1)
      ?.lineItems.map((item) => item.description);
    expect(purchasedDescriptions).toContain("إضافة رصيد: 50");
  });

  it("keeps seeded payments and invoices consistent: net + tax = total", async () => {
    // Regression: seeded Payment.amountSar used to hold the gross total while
    // Invoice.amountSar held the net, so the two never agreed. amountSar is
    // net/pre-tax everywhere; gross is amountSar + taxSar.
    const db = getDB();
    for (const payment of db.payments) {
      const invoice = db.invoices.find((i) => i.id === payment.invoiceId)!;
      expect(invoice).toBeDefined();
      expect(payment.amountSar).toBe(invoice.amountSar);
      expect(payment.taxSar).toBe(invoice.taxSar);
      expect(payment.amountSar + payment.taxSar).toBe(invoice.totalSar);
    }
  });

  it("purchases an inclusive package as gross listed price: 79 SAR at 15% → 68.70 + 10.30", async () => {
    // Inclusive mode: the listed price IS the gross total; net = gross/(1+rate).
    sessionFor("user-paid");
    const [payment] = (
      await billingApi.purchaseTopup(
        { packageId: "topup-150", paymentMethodId: "mada" },
        "credit-topup-key-8",
      )
    ).data;
    // PaymentListEnvelope: the purchase resolves to the created Payment[];
    // the linked invoice is read back from the store via payment.invoiceId.
    const invoice = getDB().invoices.find((i) => i.id === payment.invoiceId)!;

    expect(payment.amountSar).toBe(68.7);
    expect(payment.taxSar).toBe(10.3);
    expect(payment.amountSar + payment.taxSar).toBe(79);
    expect(invoice.amountSar).toBe(payment.amountSar);
    expect(invoice.taxSar).toBe(payment.taxSar);
    expect(invoice.totalSar).toBe(79);

    const storedPayment = getDB().payments.find((p) => p.id === payment.id)!;
    const storedInvoice = getDB().invoices.find((i) => i.id === invoice.id)!;
    expect(storedPayment.amountSar).toBe(68.7);
    expect(storedPayment.taxSar).toBe(10.3);
    expect(storedInvoice.totalSar).toBe(79);
  });

  it("charges tax on top of the listed price in exclusive and separate modes", async () => {
    // Non-inclusive modes: the listed price is net; tax = net * rate. The two
    // modes share arithmetic — the distinction is presentation-only.
    sessionFor("user-paid");
    for (const mode of ["exclusive", "separate"] as const) {
      await adminApi.updateTaxSettings({ mode, ratePct: 15 });
      const [payment] = (
        await billingApi.purchaseTopup(
          { packageId: "topup-50", paymentMethodId: "mada" },
          `credit-topup-mode-${mode}`,
        )
      ).data;
      const invoice = getDB().invoices.find((i) => i.id === payment.invoiceId)!;
      expect(payment.amountSar).toBe(29);
      expect(payment.taxSar).toBe(4.35);
      expect(payment.amountSar + payment.taxSar).toBe(invoice.totalSar);
      expect(invoice.totalSar).toBeCloseTo(33.35, 10);
    }
  });

  it("orders spendable buckets: expired excluded, earliest expiry first, non-expiring last", async () => {
    // Deterministic setup in deliberately non-sorted insertion order:
    // 1) an expired positive top-up grant (must be excluded),
    // 2) a later-expiring bucket (inserted first),
    // 3) a non-expiring admin grant (no expiry),
    // 4) an earlier-expiring bucket (inserted last).
    const day = 86_400_000;
    const future = (offsetDays: number) => new Date(Date.now() + offsetDays * day).toISOString();
    // Single-computed ISO strings so the grant notes, entry fields, and the
    // assertions below reference byte-identical timestamps.
    const expiredAt = future(-1);
    const earlyAt = future(10);
    const lateAt = future(20);
    const db = getDB();
    db.ledger = db.ledger.filter((entry) => entry.userId !== "user-paid");
    db.ledger.push(
      {
        id: "topup-expired",
        userId: "user-paid",
        createdAt: future(-2),
        reason: "admin_adjustment",
        amount: 100,
        source: "topup",
        balanceBefore: 0,
        balanceAfter: 100,
        status: "consumed",
        expiresAt: expiredAt,
        note: `topup:expired-bucket:${expiredAt}`,
      },
      {
        id: "topup-late",
        userId: "user-paid",
        createdAt: future(-1),
        reason: "admin_adjustment",
        amount: 50,
        source: "topup",
        balanceBefore: 100,
        balanceAfter: 150,
        status: "consumed",
        expiresAt: lateAt,
        note: `topup:late-bucket:${lateAt}`,
      },
      {
        id: "admin-grant-1",
        userId: "user-paid",
        createdAt: future(0),
        reason: "admin_adjustment",
        amount: 40,
        source: "topup",
        balanceBefore: 150,
        balanceAfter: 190,
        status: "consumed",
        note: undefined,
      },
      {
        id: "topup-early",
        userId: "user-paid",
        createdAt: future(0),
        reason: "admin_adjustment",
        amount: 30,
        source: "topup",
        balanceBefore: 190,
        balanceAfter: 220,
        status: "consumed",
        expiresAt: earlyAt,
        note: `topup:early-bucket:${earlyAt}`,
      },
    );

    // Current-principal read: establish user-paid as the principal first.
    sessionFor("user-paid");
    const balance = (await creditsApi.balance()).data;
    expect(balance.topups.some((t) => t.id === "expired-bucket")).toBe(false);
    expect(balance.topups).toEqual([
      { id: "early-bucket", available: 30, total: 30, expiresAt: earlyAt },
      { id: "late-bucket", available: 50, total: 50, expiresAt: lateAt },
      { id: "admin-grant-1", available: 40, total: 40, expiresAt: undefined },
    ]);
  });

  it("consumes expiring buckets earliest-expiry first and only taps the non-expiring bucket after they are exhausted", async () => {
    const day = 86_400_000;
    const future = (offsetDays: number) => new Date(Date.now() + offsetDays * day).toISOString();
    // Single-computed ISO strings so grant notes, entry fields, and the
    // assertions below reference byte-identical timestamps.
    const expiredAt = future(-1);
    const earlyAt = future(10);
    const lateAt = future(20);
    const db = getDB();
    db.ledger = db.ledger.filter((entry) => entry.userId !== "user-paid");
    db.ledger.push(
      // Expired top-up grant — must stay out of spendable buckets.
      {
        id: "topup-expired",
        userId: "user-paid",
        createdAt: future(-2),
        reason: "admin_adjustment",
        amount: 100,
        source: "topup",
        balanceBefore: 0,
        balanceAfter: 100,
        status: "consumed",
        expiresAt: expiredAt,
        note: `topup:expired-bucket:${expiredAt}`,
      },
      // Later-expiry bucket inserted before the earlier one.
      {
        id: "topup-late",
        userId: "user-paid",
        createdAt: future(-1),
        reason: "admin_adjustment",
        amount: 50,
        source: "topup",
        balanceBefore: 100,
        balanceAfter: 150,
        status: "consumed",
        expiresAt: lateAt,
        note: `topup:late-bucket:${lateAt}`,
      },
      // Non-expiring referral reward.
      {
        id: "ref-grant-1",
        userId: "user-paid",
        createdAt: future(0),
        reason: "referral_subscription",
        amount: 40,
        source: "referral",
        balanceBefore: 150,
        balanceAfter: 190,
        status: "consumed",
        note: "reward:ref-1",
      },
      // Earliest-expiry bucket inserted last.
      {
        id: "topup-early",
        userId: "user-paid",
        createdAt: future(0),
        reason: "admin_adjustment",
        amount: 30,
        source: "topup",
        balanceBefore: 190,
        balanceAfter: 220,
        status: "consumed",
        expiresAt: earlyAt,
        note: `topup:early-bucket:${earlyAt}`,
      },
    );
    // Disable the free and monthly pools so consumption goes straight to buckets.
    const sub = db.subscriptions.find((s) => s.userId === "user-paid")!;
    sub.monthlyCredits = 0;
    db.pricing.freeDailySlides = 0;
    db.pricing.costPerSlide = 25;

    const presentation = db.presentations.find(
      (item) => item.userId === "user-paid" && item.slides.length > 0,
    )!;
    // Deterministic single-slide generation: startGeneration charges
    // costPerSlide per outline item, so a one-item outline costs exactly
    // the configured per-slide price per run.
    presentation.outline = [{ id: "o-0", order: 0, title: "عنوان", purpose: "غرض" }];
    presentation.slides = presentation.slides.slice(0, 1).map((s) => ({
      ...s,
      status: "queued" as const,
    }));
    presentation.status = "generating";

    setTokenStore(new InMemoryTokenStore());
    writeSession(null);
    sessionFor("user-paid");

    // First run: 25 credits fit entirely inside the earliest-expiry bucket.
    await presentationApi.startGeneration(presentation.id, "bucket-run-1");
    expect(
      getDB()
        .ledger.filter((e) => e.presentationId === presentation.id && e.amount < 0)
        .map((e) => ({ source: e.source, amount: e.amount, note: e.note })),
    ).toEqual([{ source: "topup", amount: -25, note: "topup-use:early-bucket" }]);

    let balance = (await creditsApi.balance()).data;
    expect(balance.free.available).toBe(0);
    expect(balance.monthly.available).toBe(0);
    expect(balance.topups).toEqual([
      { id: "early-bucket", available: 5, total: 30, expiresAt: earlyAt },
      { id: "late-bucket", available: 50, total: 50, expiresAt: lateAt },
      { id: "ref-grant-1", available: 40, total: 40, expiresAt: undefined },
    ]);

    // Second run: 60 credits exhaust both expiring buckets (5 + 50) and then
    // tap the non-expiring referral bucket for the remaining 5.
    getDB().pricing.costPerSlide = 60;
    await presentationApi.startGeneration(presentation.id, "bucket-run-2");
    expect(
      getDB()
        .ledger.filter((e) => e.presentationId === presentation.id && e.amount < 0)
        .map((e) => ({ source: e.source, amount: e.amount, note: e.note })),
    ).toEqual([
      { source: "topup", amount: -25, note: "topup-use:early-bucket" },
      { source: "topup", amount: -5, note: "topup-use:early-bucket" },
      { source: "topup", amount: -50, note: "topup-use:late-bucket" },
      { source: "referral", amount: -5, note: "topup-use:ref-grant-1" },
    ]);

    balance = (await creditsApi.balance()).data;
    // Exhausted buckets drop out of the projection; only the non-expiring
    // referral bucket remains, holding its remaining 35 credits.
    expect(balance.topups).toEqual([
      { id: "ref-grant-1", available: 35, total: 40, expiresAt: undefined },
    ]);
  });
});
