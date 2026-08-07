// Pricing-runtime coherence (Demo/Mock phase).
//
// Every pricing/export control that stays visible in the admin UI must drive
// an observable runtime flow, and every flow must be atomic enough that a
// validation failure consumes no credits and alters no state. Covers:
//   - subscription upgrade/cancel driven by PricingConfig — cancellation is
//     always end-of-cycle and reactivation is a fresh `upgrade`,
//   - share links and exports driven by ExportSettings + per-op costs,
//   - AI text edits charged per slide,
//   - zero-cost defaults producing no zero-value ledger noise.
import { beforeEach, describe, expect, it } from "vitest";
import { adminApi, billingApi, creditsApi, presentationApi } from "@/services";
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

function establishPaidSession() {
  setTokenStore(new InMemoryTokenStore());
  resetDB();
  writeSession(null);
  sessionFor("user-paid");
}

function drainPaidUserBalance() {
  const db = getDB();
  db.pricing.freeDailySlides = 0;
  const sub = db.subscriptions.find((s) => s.userId === "user-paid")!;
  sub.monthlyCredits = 0;
  // Drop seeded referral-source grants (+10 signup, +25 subscription), which
  // are spendable buckets, so the paid user truly has zero usable balance.
  db.ledger = db.ledger.filter(
    (e) => !(e.userId === "user-paid" && e.source === "referral" && e.amount > 0),
  );
}

describe("subscription upgrade/cancel follow admin pricing (reactivation = fresh upgrade)", () => {
  beforeEach(() => {
    setTokenStore(new InMemoryTokenStore());
    resetDB();
    writeSession(null);
  });

  it("upgrade applies the admin-configured subscription price and monthly credits", async () => {
    sessionFor("user-free");
    await adminApi.updatePricing({ subscriptionPriceSar: 89, subscriptionMonthlyCredits: 250 });

    const result = await billingApi.upgrade({ planKey: "monthly" }, "upgrade-pricing-key-1");

    expect(result.data).toMatchObject({
      status: "active",
      priceSar: 89,
      monthlyCredits: 250,
    });
    expect(result.data.currentPeriodStart).toBeTruthy();
    expect(result.data.currentPeriodEnd).toBeTruthy();
    expect(getDB().users.find((u) => u.id === "user-free")?.subscriptionTier).toBe("paid");
  });

  it("upgrade throws typed errors instead of returning undefined! for missing user/subscription", async () => {
    // user-unverified exists but has no subscription record.
    sessionFor("user-unverified");
    await expect(
      billingApi.upgrade({ planKey: "monthly" }, "upgrade-no-sub-key-1"),
    ).rejects.toMatchObject({
      code: "SUBSCRIPTION_REQUIRED",
    });
    // A suspended account cannot act as a billing principal at all.
    sessionFor("user-suspended");
    await expect(
      billingApi.upgrade({ planKey: "monthly" }, "upgrade-suspended-key-1"),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    // ghost-user has neither a user nor a subscription record.
    sessionFor("ghost-user");
    await expect(
      billingApi.upgrade({ planKey: "monthly" }, "upgrade-ghost-key-1"),
    ).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    // Nothing changed for any failed upgrade.
    expect(getDB().users.find((u) => u.id === "user-suspended")?.subscriptionTier).toBe("free");
  });

  it("cancel with period_end policy keeps paid tier and monthly access through period end", async () => {
    sessionFor("user-paid");
    await adminApi.updatePricing({ cancellationPolicy: "period_end" });
    const sub = getDB().subscriptions.find((s) => s.userId === "user-paid")!;

    const result = await billingApi.cancel();

    expect(result.data.status).toBe("cancelled_at_period_end");
    expect(result.data.cancelAt).toBe(sub.currentPeriodEnd);
    expect(result.data.priceSar).toBe(59);
    expect(result.data.monthlyCredits).toBe(100);
    expect(getDB().users.find((u) => u.id === "user-paid")?.subscriptionTier).toBe("paid");
    // Paid access continues through the period end: monthly credits stay spendable.
    const balance = (await creditsApi.balance()).data;
    expect(balance.monthly.total).toBe(100);
    expect(balance.monthly.available).toBeGreaterThan(0);
  });

  it("production cancel is always end-of-cycle, even when the admin config says immediate", async () => {
    sessionFor("user-paid");
    await adminApi.updatePricing({ cancellationPolicy: "immediate" });
    const sub = getDB().subscriptions.find((s) => s.userId === "user-paid")!;

    const result = await billingApi.cancel();

    // The canonical endpoint has no immediate-cancellation branch: the
    // subscription always cancels at the current period end.
    expect(result.data.status).toBe("cancelled_at_period_end");
    expect(result.data.cancelAt).toBe(sub.currentPeriodEnd);
    expect(result.data).toMatchObject({ priceSar: 59, monthlyCredits: 100 });
    expect(getDB().users.find((u) => u.id === "user-paid")?.subscriptionTier).toBe("paid");
    // Paid access continues through the period end: monthly credits stay spendable.
    const balance = (await creditsApi.balance()).data;
    expect(balance.monthly.total).toBe(100);
    expect(balance.monthly.available).toBeGreaterThan(0);
  });

  it("reactivation is a fresh upgrade with a new Idempotency-Key — there is no reactivate call", async () => {
    // Seed cancellation policy is period_end: cancel then upgrade reactivates.
    sessionFor("user-paid");
    await billingApi.cancel();
    const reactivated = await billingApi.upgrade(
      { planKey: "monthly" },
      "upgrade-reactivate-key-1",
    );
    expect(reactivated.data.status).toBe("active");
    expect(reactivated.data.cancelAt).toBeUndefined();

    // A free-tier user must upgrade too: a fresh upgrade is the only way onto
    // an active subscription — the canonical API has no reactivate method.
    sessionFor("user-free");
    const fresh = await billingApi.upgrade({ planKey: "monthly" }, "upgrade-fresh-key-1");
    expect(fresh.data.status).toBe("active");
    expect(fresh.data.cancelAt).toBeUndefined();

    // Cancellation is always end-of-cycle, so even under an "immediate" admin
    // policy the cancelled subscription resumes via a fresh upgrade.
    sessionFor("user-paid");
    await adminApi.updatePricing({ cancellationPolicy: "immediate" });
    await billingApi.cancel();
    const resumed = await billingApi.upgrade({ planKey: "monthly" }, "upgrade-resume-key-1");
    expect(resumed.data.status).toBe("active");
    expect(resumed.data.cancelAt).toBeUndefined();
  });
});

describe("share link pricing and enablement", () => {
  beforeEach(() => establishPaidSession());

  it("rejects share links when shareEnabled is off, charging nothing and keeping the presentation untouched", async () => {
    await adminApi.updatePricing({ shareLink: 5 });
    await adminApi.updateExportSettings({ shareEnabled: false });

    await expect(presentationApi.createShareLink("pres-2")).rejects.toMatchObject({
      code: "SHARE_DISABLED",
    });
    expect(getDB().ledger.some((e) => e.reason === "share_link")).toBe(false);
    expect(getDB().presentations.find((p) => p.id === "pres-2")?.shareToken).toBeUndefined();
  });

  it("returns an existing share token idempotently without charging again", async () => {
    await adminApi.updatePricing({ shareLink: 5 });

    const first = await presentationApi.createShareLink("pres-1"); // seeded token
    const second = await presentationApi.createShareLink("pres-1");

    expect(first.data.token).toBe("share_growth2026");
    expect(second.data.token).toBe(first.data.token);
    expect(getDB().ledger.some((e) => e.reason === "share_link")).toBe(false);
  });

  it("charges the configured share link cost exactly once for a brand-new token", async () => {
    // Zero the free pool so the whole charge lands as one monthly entry and
    // the "exactly once" assertion is not split across credit sources.
    await adminApi.updatePricing({ shareLink: 5, freeDailySlides: 0 });

    const first = await presentationApi.createShareLink("pres-2");
    const second = await presentationApi.createShareLink("pres-2");

    expect(first.data.token).toMatch(/^share_/);
    expect(second.data.token).toBe(first.data.token);
    const charges = getDB().ledger.filter((e) => e.reason === "share_link");
    expect(charges).toHaveLength(1);
    expect(charges[0]).toMatchObject({
      userId: "user-paid",
      amount: -5,
      presentationId: "pres-2",
    });
  });

  it("creates zero-cost share links without ledger noise (seed default)", async () => {
    const result = await presentationApi.createShareLink("pres-2");
    expect(result.data.token).toMatch(/^share_/);
    expect(getDB().ledger.some((e) => e.reason === "share_link")).toBe(false);
  });
});

describe("export pricing and enablement", () => {
  beforeEach(() => establishPaidSession());

  it("rejects a disabled export format without charging", async () => {
    await adminApi.updatePricing({ exportPptx: 5, exportPdf: 5 });
    await adminApi.updateExportSettings({ pptxEnabled: false, pdfEnabled: false });

    await expect(
      presentationApi.requestExport("pres-1", { format: "pptx" }, "export-disabled-pptx-key"),
    ).rejects.toMatchObject({
      code: "EXPORT_DISABLED",
    });
    await expect(
      presentationApi.requestExport("pres-1", { format: "pdf" }, "export-disabled-pdf-key"),
    ).rejects.toMatchObject({
      code: "EXPORT_DISABLED",
    });
    expect(
      getDB().ledger.some((e) => e.reason === "export_pptx" || e.reason === "export_pdf"),
    ).toBe(false);
  });

  it("charges the configured per-format cost with a matching reason only after validation passes", async () => {
    // Zero the free pool so each format charge lands as one ledger entry.
    await adminApi.updatePricing({ exportPptx: 5, exportPdf: 7, freeDailySlides: 0 });

    const pptx = await presentationApi.requestExport(
      "pres-1",
      { format: "pptx" },
      "export-cost-pptx-key",
    );
    expect(pptx.data.status).toBe("queued");
    expect(pptx.data.format).toBe("pptx");
    const pdf = await presentationApi.requestExport(
      "pres-1",
      { format: "pdf" },
      "export-cost-pdf-key",
    );
    expect(pdf.data.status).toBe("queued");
    expect(pdf.data.format).toBe("pdf");

    // Poll the pptx job through running to succeeded with a download URL.
    expect((await presentationApi.getExportJob(pptx.data.id)).data.status).toBe("running");
    const completedPptx = await presentationApi.getExportJob(pptx.data.id);
    expect(completedPptx.data.status).toBe("succeeded");
    expect(completedPptx.data.downloadUrl).toContain(`${pptx.data.id}.pptx`);

    const pptxCharge = getDB().ledger.find((e) => e.reason === "export_pptx");
    const pdfCharge = getDB().ledger.find((e) => e.reason === "export_pdf");
    expect(pptxCharge).toMatchObject({
      userId: "user-paid",
      amount: -5,
      presentationId: "pres-1",
    });
    expect(pdfCharge).toMatchObject({
      userId: "user-paid",
      amount: -7,
      presentationId: "pres-1",
    });
  });

  it("rejects export when the user cannot cover the cost, altering nothing", async () => {
    await adminApi.updatePricing({ exportPptx: 5 });
    drainPaidUserBalance();

    await expect(
      presentationApi.requestExport("pres-1", { format: "pptx" }, "export-insufficient-key"),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_CREDITS",
    });
    expect(getDB().ledger.some((e) => e.reason === "export_pptx")).toBe(false);
  });

  it("exports with zero cost leave no ledger entries (seed defaults)", async () => {
    const result = await presentationApi.requestExport(
      "pres-1",
      { format: "pdf" },
      "export-free-key",
    );
    expect(result.data.status).toBe("queued");
    expect((await presentationApi.getExportJob(result.data.id)).data.status).toBe("running");
    const completed = await presentationApi.getExportJob(result.data.id);
    expect(completed.data.status).toBe("succeeded");
    expect(completed.data.downloadUrl).toContain(`${result.data.id}.pdf`);
    expect(
      getDB().ledger.some((e) => e.reason === "export_pptx" || e.reason === "export_pdf"),
    ).toBe(false);
  });
});

describe("AI text edit pricing", () => {
  beforeEach(() => establishPaidSession());

  it("charges the configured AI text edit cost with presentation and slide identifiers", async () => {
    await adminApi.updatePricing({ aiTextEdit: 2 });
    const target = getDB().presentations.find((p) => p.id === "pres-1")!.slides[1];

    const result = await presentationApi.aiEditSlide(
      "pres-1",
      target.id,
      { instruction: "اختصر النص", scope: "text" },
      "ai-edit-charge-key",
    );

    expect(result.data).toMatchObject({ id: target.id, status: "done" });
    const charge = getDB().ledger.find((e) => e.reason === "ai_text_edit");
    expect(charge).toMatchObject({
      userId: "user-paid",
      amount: -2,
      presentationId: "pres-1",
      slideId: target.id,
    });
  });

  it("leaves the slide unchanged when the user cannot cover the edit cost", async () => {
    await adminApi.updatePricing({ aiTextEdit: 5 });
    drainPaidUserBalance();
    const db = getDB();
    const pres = db.presentations.find((p) => p.id === "pres-1")!;
    const target = { ...pres.slides[2], status: "failed" as const };
    pres.slides = pres.slides.map((s) => (s.id === target.id ? target : s));

    await expect(
      presentationApi.aiEditSlide(
        "pres-1",
        target.id,
        { instruction: "اختصر النص", scope: "text" },
        "ai-edit-insufficient-key",
      ),
    ).rejects.toMatchObject({
      code: "INSUFFICIENT_CREDITS",
    });

    const after = getDB().presentations.find((p) => p.id === "pres-1")!;
    expect(after.slides.find((s) => s.id === target.id)?.status).toBe("failed");
    expect(getDB().ledger.some((e) => e.reason === "ai_text_edit")).toBe(false);
  });
});
