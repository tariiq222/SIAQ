// Admin billing, broadcast, and security service contracts.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adminApi, creditsApi, presentationApi } from "@/services";
import { getDB, setTokenStore, writeSession } from "@/services/mocks/store";
import { InMemoryTokenStore } from "@/services/mocks/in-memory-token-store";
import { resetMockState } from "@/test/helpers";

function sessionFor(userId: string) {
  writeSession({
    opaqueSessionId: `session-${userId}`,
    csrfToken: `csrf-${userId}`,
    userId,
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    accessMode: "full",
  });
}

const totalAvailable = async (userId: string) => {
  // Current-principal contract: balance() derives the owner from the active
  // full session, so establish the target user's session before reading.
  sessionFor(userId);
  const balance = (await creditsApi.balance()).data;
  return (
    balance.free.available +
    balance.monthly.available +
    balance.topups.reduce((a, t) => a + t.available, 0)
  );
};

describe("admin pricing read", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("reads pricing without mutating it", async () => {
    const pricing = await adminApi.getPricing();
    expect(pricing.data.costPerSlide).toBeGreaterThanOrEqual(0);
    const auditBefore = getDB().audit.length;
    await adminApi.getPricing();
    expect(getDB().audit.length).toBe(auditBefore);
  });
});

describe("admin audit filters", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("filters by actor role", async () => {
    await adminApi.updateReferralConfig({ enabled: false });
    const all = await adminApi.auditLog();
    const admins = await adminApi.auditLog({ actorRole: "admin" });
    expect(admins.data.length).toBeGreaterThan(0);
    expect(admins.data.length).toBeLessThanOrEqual(all.data.length);
    expect(admins.data.every((e) => e.actorRole === "admin")).toBe(true);
  });

  it("filters by action substring", async () => {
    await adminApi.updateTaxSettings({ ratePct: 10 });
    const matches = await adminApi.auditLog({ action: "tax" });
    expect(matches.data.length).toBeGreaterThan(0);
    expect(matches.data.every((e) => e.action.includes("tax"))).toBe(true);
  });

  it("filters by date range", async () => {
    await adminApi.updateTaxSettings({ ratePct: 10 });
    const future = await adminApi.auditLog({ from: "2999-01-01T00:00:00Z" });
    expect(future.data).toHaveLength(0);
    const past = await adminApi.auditLog({ to: "2000-01-01T00:00:00Z" });
    expect(past.data).toHaveLength(0);
  });
});

describe("admin billing reads", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("lists payments, invoices, and the general ledger", async () => {
    const payments = await adminApi.listPayments();
    const invoices = await adminApi.listInvoices();
    const ledger = await adminApi.listLedger();
    expect(payments.data.length).toBeGreaterThan(0);
    expect(invoices.data.length).toBeGreaterThan(0);
    expect(ledger.data.length).toBeGreaterThan(0);
    const sorted = [...ledger.data];
    expect(sorted[0].createdAt >= sorted[sorted.length - 1].createdAt).toBe(true);
  });
});

describe("admin broadcast", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("delivers to all users with free-text content", async () => {
    const result = await adminApi.broadcastNotification({
      audience: "all",
      category: "system",
      titleText: "عنوان البث",
      bodyText: "نص البث",
    });
    const db = getDB();
    expect(result.data.count).toBe(db.users.length);
    const sent = db.notifications.filter((n) => n.titleText === "عنوان البث");
    expect(sent).toHaveLength(db.users.length);
    expect(sent[0].titleKey).toBeDefined();
    expect(db.audit.some((e) => e.action === "broadcast_notification")).toBe(true);
  });

  it("delivers only to agents for the agents audience", async () => {
    await adminApi.broadcastNotification({
      audience: "agents",
      category: "ticket_reply",
      titleText: "للدعم",
      bodyText: "مهم",
    });
    const db = getDB();
    const sent = db.notifications.filter((n) => n.titleText === "للدعم");
    const agentIds = db.users.filter((u) => u.role === "agent").map((u) => u.id);
    expect(sent.map((n) => n.userId).sort()).toEqual(agentIds.sort());
  });
});

describe("admin credit grants", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("increases spendable balance by exactly the amount and returns/persists the created entry", async () => {
    const userId = "user-paid";
    const before = await totalAvailable(userId);

    const result = await adminApi.grantCredits(userId, 20, "مكافأة أداء");
    const entry = result.data;

    expect(entry.userId).toBe(userId);
    expect(entry.amount).toBe(20);
    expect(entry.source).toBe("topup");
    expect(entry.reason).toBe("admin_adjustment");
    expect(entry.note).toBe("مكافأة أداء");
    expect(entry.balanceBefore).toBe(before);
    expect(entry.balanceAfter).toBe(before + 20);

    // Persisted ledger row equals the returned entry, and the audit trail
    // records the grant in the same transaction.
    const stored = getDB().ledger.find((e) => e.id === entry.id)!;
    expect(stored).toEqual(entry);
    expect(
      getDB().audit.some((e) => {
        if (e.action !== "grant_credits" || e.entityId !== userId) return false;
        const after = e.after;
        return (
          after != null && typeof after === "object" && "amount" in after && after.amount === 20
        );
      }),
    ).toBe(true);

    expect(await totalAvailable(userId)).toBe(before + 20);
  });

  it("makes the granted credits consumable once free and monthly pools are exhausted", async () => {
    const db = getDB();
    db.ledger = db.ledger.filter((e) => e.userId !== "user-paid");
    db.pricing.freeDailySlides = 0;
    const sub = db.subscriptions.find((s) => s.userId === "user-paid")!;
    sub.monthlyCredits = 0;

    await adminApi.grantCredits("user-paid", 20, "منحة");

    // Current-principal read: establish user-paid's session explicitly.
    sessionFor("user-paid");
    const before = (await creditsApi.balance()).data;
    expect(before.topups).toHaveLength(1);
    expect(before.topups[0].available).toBe(20);

    // Reacquire the DB: grantCredits ran inside mutate(), which clears the
    // store cache, so the pre-grant `db` reference is stale and mutations
    // on it would silently target a detached object.
    const active = getDB();
    const presentation = active.presentations.find(
      (p) => p.userId === "user-paid" && p.slides.length > 0,
    )!;
    // Deterministic single-slide generation: startGeneration charges
    // costPerSlide per outline item, so a one-item outline costs exactly 1.
    presentation.outline = [{ id: "o-0", order: 0, title: "عنوان", purpose: "غرض" }];
    presentation.slides = [{ ...presentation.slides[0], status: "queued" as const }];
    presentation.status = "generating";

    setTokenStore(new InMemoryTokenStore());
    writeSession(null);
    sessionFor("user-paid");
    await presentationApi.startGeneration(presentation.id, "grant-consumption-key");

    const after = (await creditsApi.balance()).data;
    expect(after.topups[0].available).toBe(19);
    const deduction = getDB().ledger.find((e) => e.note === `topup-use:${before.topups[0].id}`)!;
    expect(deduction).toBeDefined();
    expect(deduction.amount).toBe(-1);
    expect(deduction.source).toBe("topup");
  });

  it("rejects invalid amounts and unknown users without ledger or audit mutation", async () => {
    const ledgerBefore = getDB().ledger.length;
    const auditBefore = getDB().audit.length;

    for (const amount of [0, -5, 1.5, NaN, Infinity]) {
      await expect(adminApi.grantCredits("user-paid", amount, "x")).rejects.toMatchObject({
        code: "VALIDATION",
      });
    }
    await expect(adminApi.grantCredits("no-such-user", 10, "x")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });

    expect(getDB().ledger.length).toBe(ledgerBefore);
    expect(getDB().audit.length).toBe(auditBefore);
  });
});

describe("admin security settings", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("returns and persists security settings with audit", async () => {
    const initial = await adminApi.getSecuritySettings();
    expect(initial.data.sessionTimeoutMinutes).toBe(60);
    const updated = await adminApi.updateSecuritySettings({ sessionTimeoutMinutes: 30 });
    expect(updated.data.sessionTimeoutMinutes).toBe(30);
    expect(getDB().securitySettings.sessionTimeoutMinutes).toBe(30);
    expect(getDB().audit.some((e) => e.action === "update_security_settings")).toBe(true);
  });

  it("upserts and deletes message templates", async () => {
    await adminApi.saveMessageTemplate({
      key: "promo",
      subject: "عرض خاص",
      body: "خصم على الاشتراك",
      active: true,
    });
    const list = await adminApi.listMessageTemplates();
    expect(list.data.find((m) => m.key === "promo")?.subject).toBe("عرض خاص");
    await adminApi.saveMessageTemplate({
      key: "promo",
      subject: "عرض جديد",
      body: "x",
      active: true,
    });
    const again = await adminApi.listMessageTemplates();
    expect(again.data.filter((m) => m.key === "promo")).toHaveLength(1);
    await adminApi.deleteMessageTemplate("promo");
    const after = await adminApi.listMessageTemplates();
    expect(after.data.some((m) => m.key === "promo")).toBe(false);
  });
});
