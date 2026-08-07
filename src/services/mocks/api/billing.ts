// Canonical BillingApi mock — maps 1:1 onto the frozen `docs/openapi.yaml`
// billing operations.
//
//   * Public catalog (no session): listBillingPlans, listTopupPackages.
//   * Current-principal (session-derived, ownership-enforced): getSubscription,
//     upgrade (Idempotency-Key), cancelSubscription (end-of-cycle),
//     purchaseTopup (Idempotency-Key) → PaymentListEnvelope, listPayments,
//     listInvoices, getInvoice.
//
// There is intentionally no `reactivate` and no immediate-cancellation
// branch: the production contract only supports end-of-cycle cancellation
// plus a fresh `upgrade` with a new Idempotency-Key.
//
// Minimal plan catalog: the mock sells the monthly plan only. The plan is
// derived from the admin PricingConfig (source of truth) — an annual price
// is never invented. A `yearly` upgrade therefore rejects with NOT_FOUND
// (the key exists in the OpenAPI enum but has no active listed plan).

import { ApiError } from "@/services/contracts/errors";
import type { BillingApi } from "@/services/registry";
import type {
  ApiEnvelope,
  BillingPlan,
  Invoice,
  Payment,
  PaymentMethod,
  PurchaseTopupInput,
  Subscription,
  TopupPackage,
  UpgradeInput,
  User,
} from "@/services/contracts/types";
import { getDB, mutate, readSession, type BillingIdempotencyRecord, type DB } from "./../store";
import { envelope, uid, wait } from "./../latency";
import { newInvoiceReference } from "@/lib/ids";
import { totalAvailableCredits } from "./helpers";

/** Stable capability keys advertised on the canonical monthly plan. */
const MONTHLY_PLAN_FEATURES = [
  "unlimited_presentations",
  "ai_slide_generation",
  "ai_text_edit",
  "image_generation",
  "pptx_export",
  "pdf_export",
  "share_links",
] as const;

/** Known payment methods from the OpenAPI `PaymentMethod` enum. */
const KNOWN_PAYMENT_METHODS = new Set<PaymentMethod>(["mada", "applepay", "card"]);

const round2 = (x: number) => +x.toFixed(2);

type ActivePrincipal = { session: NonNullable<ReturnType<typeof readSession>>; user: User };

function clone<T>(value: T): T {
  return structuredClone(value);
}

/** Active full-session principal. Mirrors the PresentationApi gate: an
 *  expired session, restricted access mode, or non-active account throws
 *  UNAUTHORIZED/FORBIDDEN. */
function requirePrincipal(): ActivePrincipal {
  const session = readSession();
  if (!session) throw new ApiError("UNAUTHORIZED", "يلزم تسجيل الدخول");
  const expiresAt = new Date(session.expiresAt).getTime();
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    throw new ApiError("UNAUTHORIZED", "الجلسة غير صالحة");
  }
  if (session.accessMode !== "full") {
    throw new ApiError("FORBIDDEN", "لا يمكن تنفيذ هذا الإجراء من هذه الجلسة");
  }
  const user = getDB().users.find((candidate) => candidate.id === session.userId);
  if (!user) throw new ApiError("UNAUTHORIZED", "الجلسة غير صالحة");
  if (user.status !== "active") throw new ApiError("FORBIDDEN", "الحساب غير متاح");
  return { session, user };
}

function normalizeIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ApiError("VALIDATION", "مفتاح Idempotency-Key مطلوب");
  }
  return value.trim();
}

/** The currently supported plan — monthly only, priced from the admin
 *  PricingConfig. No annual price exists in the mock catalog. */
function monthlyPlanFrom(db: DB): BillingPlan {
  return {
    key: "monthly",
    interval: "month",
    priceSar: db.pricing.subscriptionPriceSar,
    monthlyCredits: db.pricing.subscriptionMonthlyCredits,
    features: [...MONTHLY_PLAN_FEATURES],
    active: true,
  };
}

/** Resolve a requested plan key against the active public catalog. Only the
 *  monthly plan is listed, so `yearly` (and anything unknown) resolves to
 *  null and upgrade rejects with NOT_FOUND. */
function activePlanFor(db: DB, planKey: string): BillingPlan | null {
  if (planKey === "monthly") {
    const plan = monthlyPlanFrom(db);
    return plan.active ? plan : null;
  }
  return null;
}

/** `paymentMethodId` maps the known mada/applepay/card values and falls back
 *  to `card` for anything else, per repository convention. */
function paymentMethodFrom(value: string | undefined): PaymentMethod {
  return value !== undefined && KNOWN_PAYMENT_METHODS.has(value as PaymentMethod)
    ? (value as PaymentMethod)
    : "card";
}

/** Net/tax/gross breakdown using the current tax settings. amountSar is
 *  net everywhere; gross = amountSar + taxSar. In inclusive mode the listed
 *  price IS the gross total; otherwise it is the net. */
function taxBreakdown(db: DB, listedPrice: number): { net: number; tax: number; total: number } {
  const { mode, ratePct } = db.tax;
  const rate = ratePct / 100;
  if (mode === "inclusive") {
    const total = listedPrice;
    const net = round2(total / (1 + rate));
    const tax = round2(total - net);
    return { net, tax, total };
  }
  const net = listedPrice;
  const tax = round2(net * rate);
  return { net, tax, total: round2(net + tax) };
}

/** Pays the referrer + invitee subscription rewards once per referral.
 *  Runs inside a `mutate` block so it is atomic with the tier change. */
function dispenseReferralSubscriptionReward(d: DB, inviteeId: string) {
  const referral = d.referrals.find((r) => r.inviteeId === inviteeId);
  if (!referral || referral.subscriptionRewardPaid) return;
  const cfg = d.referralConfig;
  referral.subscriptionRewardPaid = true;
  referral.inviteeSubscribedAt = new Date().toISOString();
  referral.status = "fulfilled";
  if (!cfg.enabled) return;
  const now = new Date().toISOString();
  const grant = (userId: string, amount: number, reason: "referral_subscription") => {
    if (amount <= 0) return;
    // Each recipient's entry opens on their own effective total immediately
    // before the grant and closes on the resulting balance.
    const balanceBefore = totalAvailableCredits(userId);
    d.ledger.push({
      id: uid(),
      userId,
      createdAt: now,
      reason,
      amount,
      source: "referral",
      balanceBefore,
      balanceAfter: balanceBefore + amount,
      status: "consumed",
      note: `reward:${referral.id}`,
    });
  };
  grant(referral.referrerId, cfg.referrerSubscriptionCredits, "referral_subscription");
  grant(inviteeId, cfg.inviteeSubscriptionCredits, "referral_subscription");
}

export const billingApi: BillingApi = {
  /* -------------------- public catalog -------------------- */

  async listPlans(): Promise<ApiEnvelope<BillingPlan[]>> {
    await wait(80);
    return envelope([clone(monthlyPlanFrom(getDB()))]);
  },

  async listTopups(): Promise<ApiEnvelope<TopupPackage[]>> {
    await wait(80);
    const db = getDB();
    // Detached, active-only, sorted by the admin-controlled order field.
    return envelope(
      db.topups
        .filter((t) => t.active)
        .slice()
        .sort((a, b) => a.order - b.order)
        .map(clone),
    );
  },

  /* -------------------- current principal -------------------- */

  async getSubscription(): Promise<ApiEnvelope<Subscription>> {
    await wait(80);
    const { user } = requirePrincipal();
    const subscription = getDB().subscriptions.find((s) => s.userId === user.id);
    // The contract response is a Subscription (never null).
    if (!subscription) throw new ApiError("NOT_FOUND", "لا يوجد اشتراك لهذا الحساب");
    return envelope(clone(subscription));
  },

  async upgrade(input: UpgradeInput, idempotencyKey: string): Promise<ApiEnvelope<Subscription>> {
    await wait(150);
    const { user } = requirePrincipal();
    const key = normalizeIdempotencyKey(idempotencyKey);
    const scope = `billing:upgrade:${user.id}:${key}`;
    // Replay returns the stored response snapshot and never re-runs the
    // payment/invoice/reward side effects. The snapshot is immutable, so a
    // later cancel/renew of the live subscription cannot change the replay.
    const stored = getDB().billingIdempotency[scope];
    if (typeof stored === "string") {
      // Legacy persisted record: a bare subscription id written by an older
      // mock version. Resolve it once against the current subscription and
      // migrate it to a snapshot record; an unresolvable id falls through to
      // the fresh upgrade below, which overwrites the record.
      const legacy = getDB().subscriptions.find((s) => s.id === stored);
      if (legacy) {
        const migrated: BillingIdempotencyRecord = {
          kind: "upgrade",
          resourceId: legacy.id,
          snapshot: clone(legacy),
        };
        mutate((d) => {
          d.billingIdempotency[scope] = migrated;
        });
        return envelope(clone(legacy));
      }
    } else if (stored?.kind === "upgrade") {
      // Immutable snapshot — never the current mutable subscription.
      return envelope(clone(stored.snapshot));
    }
    // Any other stored shape (e.g. a foreign topup record) is treated as
    // absent; the fresh upgrade below overwrites it.
    if (input.planKey !== "monthly" && input.planKey !== "yearly") {
      throw new ApiError("VALIDATION", "خطة غير معروفة");
    }
    const plan = activePlanFor(getDB(), input.planKey);
    if (!plan) {
      // Documented minimal choice: only the monthly plan is listed and sold;
      // a `yearly` upgrade has no active listed plan to resolve to.
      throw new ApiError("NOT_FOUND", "الخطة غير متاحة حالياً");
    }
    const method = paymentMethodFrom(input.paymentMethodId);
    return envelope(
      mutate((d) => {
        const u = d.users.find((x) => x.id === user.id);
        if (!u) throw new ApiError("UNAUTHORIZED", "الجلسة غير صالحة");
        const s = d.subscriptions.find((x) => x.userId === user.id);
        if (!s) throw new ApiError("SUBSCRIPTION_REQUIRED", "لا يوجد اشتراك لبدء الترقية");
        // Activation / reactivation: monthly plan values come from the admin
        // pricing surface (single source of truth).
        const now = new Date();
        const nowIso = now.toISOString();
        s.status = "active";
        s.priceSar = plan.priceSar;
        s.monthlyCredits = plan.monthlyCredits;
        s.currentPeriodStart = nowIso;
        s.currentPeriodEnd = new Date(now.getTime() + 30 * 86_400_000).toISOString();
        delete s.cancelAt;
        u.subscriptionTier = "paid";
        // Coherent Payment + Invoice pair under the existing tax rules.
        const { net, tax, total } = taxBreakdown(d, plan.priceSar);
        const paymentId = uid();
        const invoiceId = uid();
        d.payments.push({
          id: paymentId,
          userId: user.id,
          createdAt: nowIso,
          amountSar: net,
          taxSar: tax,
          method,
          status: "paid",
          kind: "subscription",
          reference: newInvoiceReference(),
          invoiceId,
        });
        d.invoices.push({
          id: invoiceId,
          userId: user.id,
          paymentId,
          number: "INV-" + Date.now().toString().slice(-6),
          issuedAt: nowIso,
          amountSar: net,
          taxSar: tax,
          totalSar: total,
          lineItems: [{ description: "اشتراك شهري — Pro", amountSar: net }],
        });
        dispenseReferralSubscriptionReward(d, user.id);
        d.billingIdempotency[scope] = {
          kind: "upgrade",
          resourceId: s.id,
          // Freeze the response state so later cancel/renew of the live
          // subscription cannot leak into replays of this key.
          snapshot: clone(s),
        };
        return s;
      }),
    );
  },

  async cancel(): Promise<ApiEnvelope<Subscription>> {
    await wait(150);
    const { user } = requirePrincipal();
    return envelope(
      mutate((d) => {
        const s = d.subscriptions.find((x) => x.userId === user.id);
        if (!s || s.status === "free") {
          throw new ApiError("SUBSCRIPTION_REQUIRED", "لا يوجد اشتراك نشط لإلغائه");
        }
        // Production contract: cancellation takes effect at the current
        // period end. There is no immediate-cancellation branch in the
        // canonical endpoint regardless of the admin cancellation policy.
        s.status = "cancelled_at_period_end";
        if (s.currentPeriodEnd) s.cancelAt = s.currentPeriodEnd;
        return s;
      }),
    );
  },

  async purchaseTopup(
    input: PurchaseTopupInput,
    idempotencyKey: string,
  ): Promise<ApiEnvelope<Payment[]>> {
    await wait(150);
    const { user } = requirePrincipal();
    const key = normalizeIdempotencyKey(idempotencyKey);
    const scope = `billing:topup:${user.id}:${key}`;
    // Replay returns the stored payment and never duplicates the
    // payment/invoice/ledger side effects. Payments are immutable, so the
    // stored payment resource id is enough to resolve the replay.
    const stored = getDB().billingIdempotency[scope];
    if (typeof stored === "string") {
      // Legacy persisted record: a bare payment id written by an older mock
      // version. Resolve it once and migrate it to a record; an unresolvable
      // id falls through to a fresh purchase below.
      const legacy = getDB().payments.find((p) => p.id === stored);
      if (legacy) {
        mutate((d) => {
          d.billingIdempotency[scope] = { kind: "topup", resourceId: legacy.id };
        });
        return envelope([clone(legacy)]);
      }
    } else if (stored?.kind === "topup") {
      const replayed = getDB().payments.find((p) => p.id === stored.resourceId);
      if (replayed) return envelope([clone(replayed)]);
    }
    const db = getDB();
    const pkg = db.topups.find((t) => t.id === input.packageId);
    if (!pkg) throw new ApiError("NOT_FOUND", "الباقة غير موجودة");
    if (!pkg.active) throw new ApiError("VALIDATION", "الباقة غير مفعّلة");
    const sub = db.subscriptions.find((s) => s.userId === user.id);
    if (
      !sub ||
      (sub.status !== "active" &&
        sub.status !== "cancelled_at_period_end" &&
        sub.status !== "past_due")
    ) {
      throw new ApiError("SUBSCRIPTION_REQUIRED", "يلزم وجود اشتراك نشط لشراء باقة");
    }
    const method = paymentMethodFrom(input.paymentMethodId);
    const { net, tax, total } = taxBreakdown(db, pkg.priceSar);
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + pkg.expiryMonths * 30 * 86_400_000).toISOString();
    const paymentId = uid();
    const invoiceId = uid();
    const ledgerEntryId = uid();
    const invoice: Invoice = {
      id: invoiceId,
      userId: user.id,
      paymentId,
      number: "INV-" + Date.now().toString().slice(-6),
      issuedAt: nowIso,
      amountSar: net,
      taxSar: tax,
      totalSar: total,
      lineItems: [{ description: "إضافة رصيد: " + pkg.credits, amountSar: net }],
    };
    const payment: Payment = {
      id: paymentId,
      userId: user.id,
      createdAt: nowIso,
      amountSar: net,
      taxSar: tax,
      method,
      status: "paid",
      kind: "topup",
      reference: newInvoiceReference(),
      invoiceId,
    };
    mutate((d) => {
      d.payments.push(payment);
      d.invoices.push(invoice);
      const bucketId = uid();
      // The positive entry opens on the user's real pre-purchase total —
      // free, monthly, and existing buckets included — never 0.
      const balanceBefore = totalAvailableCredits(user.id);
      d.ledger.push({
        id: ledgerEntryId,
        userId: user.id,
        createdAt: nowIso,
        reason: "admin_adjustment",
        amount: pkg.credits,
        source: "topup",
        balanceBefore,
        balanceAfter: balanceBefore + pkg.credits,
        status: "consumed",
        expiresAt,
        note: `topup:${bucketId}:${expiresAt}`,
      });
      d.billingIdempotency[scope] = { kind: "topup", resourceId: paymentId };
    });
    // PaymentListEnvelope: data is an array of payments.
    return envelope([payment]);
  },

  async listPayments(): Promise<ApiEnvelope<Payment[]>> {
    await wait(80);
    const { user } = requirePrincipal();
    return envelope(
      getDB()
        .payments.filter((p) => p.userId === user.id)
        .map(clone),
    );
  },

  async listInvoices(): Promise<ApiEnvelope<Invoice[]>> {
    await wait(80);
    const { user } = requirePrincipal();
    return envelope(
      getDB()
        .invoices.filter((i) => i.userId === user.id)
        .map(clone),
    );
  },

  async getInvoice(id: string): Promise<ApiEnvelope<Invoice>> {
    await wait(80);
    const { user } = requirePrincipal();
    const invoice = getDB().invoices.find((i) => i.id === id && i.userId === user.id);
    // Cross-owner and unknown ids are indistinguishable: NOT_FOUND.
    if (!invoice) throw new ApiError("NOT_FOUND", "الفاتورة غير موجودة");
    return envelope(clone(invoice));
  },
};
