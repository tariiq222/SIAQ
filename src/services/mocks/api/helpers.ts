import { ApiError } from "@/services/contracts/errors";
import type {
  CreditBalance,
  CreditLedgerEntry,
  CreditReason,
  CreditSource,
  Role,
} from "@/services/contracts/types";
import { mutate, getDB, readSession } from "./../store";
import { rid, uid } from "./../latency";

export function requireIdentityQuota(userId: string) {
  const db = getDB();
  const user = db.users.find((u) => u.id === userId);
  const existing = db.identities.filter((i) => i.userId === userId && i.status !== "archived");
  if (user?.subscriptionTier === "free" && existing.length >= 1) {
    throw new ApiError("IDENTITY_LIMIT_REACHED", "الحساب المجاني يسمح بهوية واحدة فقط");
  }
}

export function recordAudit(input: {
  actorId: string;
  actorRole: Role;
  action: string;
  entityType: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
}): void {
  mutate((d) => {
    d.audit.unshift({
      id: uid(),
      actorId: input.actorId,
      actorRole: input.actorRole,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      createdAt: new Date().toISOString(),
      ipAddress: "mock",
      requestId: rid(),
      before: input.before,
      after: input.after,
    });
  });
}

export const sampleColors = () => ["#0F172A", "#FF6A00", "#F5F5F5", "#334155", "#FBBF24"];

export function computeBalance(userId: string): CreditBalance {
  const db = getDB();
  const sub = db.subscriptions.find((s) => s.userId === userId);
  const usedFreeToday = db.ledger
    .filter(
      (e) =>
        e.userId === userId && e.source === "free_daily" && isToday(e.createdAt) && e.amount < 0,
    )
    .reduce((a, e) => a + Math.abs(e.amount), 0);
  const periodStartMs = sub?.currentPeriodStart
    ? new Date(sub.currentPeriodStart).getTime()
    : -Infinity;
  const monthlyUsed = db.ledger
    .filter(
      (e) =>
        e.userId === userId &&
        e.source === "monthly" &&
        e.amount < 0 &&
        new Date(e.createdAt).getTime() >= periodStartMs,
    )
    .reduce((a, e) => a + Math.abs(e.amount), 0);
  const monthlyAvail = Math.max(0, (sub?.monthlyCredits ?? 0) - monthlyUsed);

  // Explicit public-field projection (drops the internal `source` field).
  const topups = spendableBuckets(userId).map((bucket) => ({
    id: bucket.id,
    available: bucket.available,
    total: bucket.total,
    expiresAt: bucket.expiresAt,
  }));

  return {
    free: {
      capDaily: db.pricing.freeDailySlides,
      available: Math.max(0, db.pricing.freeDailySlides - usedFreeToday),
      resetsAt: endOfToday(),
    },
    monthly: {
      total: sub?.monthlyCredits ?? 0,
      available:
        sub?.status === "active" || sub?.status === "cancelled_at_period_end" ? monthlyAvail : 0,
      expiresAt: sub?.currentPeriodEnd,
    },
    topups,
  };
}

/**
 * An additional spendable bucket backed by one positive ledger grant
 * (purchased top-up, admin grant, or referral reward). Expiring buckets are
 * consumed first (earliest expiry first); non-expiring buckets last.
 */
interface SpendableBucket {
  id: string;
  source: CreditSource;
  available: number;
  total: number;
  expiresAt?: string;
}

/**
 * Small internal helper mapping a positive ledger grant to its bucket.
 * Legacy purchased top-ups encode bucket id + expiry in the note
 * (`topup:<bucketId>:<expiresAt>`); every other grant keys the bucket to the
 * ledger entry id and uses the optional `expiresAt` field (absent = never
 * expires), so admin grants and referral rewards stay spendable and can never
 * collide with purchased buckets.
 */
function grantBucket(entry: CreditLedgerEntry): SpendableBucket {
  const legacy = /^topup:([^:]+):(.+)$/.exec(entry.note ?? "");
  if (legacy) {
    return {
      id: legacy[1],
      source: "topup",
      total: entry.amount,
      available: entry.amount,
      expiresAt: legacy[2],
    };
  }
  return {
    id: entry.id,
    source: entry.source === "referral" ? "referral" : "topup",
    total: entry.amount,
    available: entry.amount,
    expiresAt: entry.expiresAt,
  };
}

function spendableBuckets(userId: string): SpendableBucket[] {
  const db = getDB();
  const now = Date.now();
  const grants = db.ledger.filter(
    (e) => e.userId === userId && e.amount > 0 && (e.source === "topup" || e.source === "referral"),
  );
  const deductions = db.ledger.filter(
    (e) =>
      e.userId === userId &&
      e.amount < 0 &&
      (e.source === "topup" || e.source === "referral") &&
      e.note?.startsWith("topup-use:"),
  );
  const bucketMap = new Map<string, SpendableBucket>();
  for (const grant of grants) {
    const bucket = grantBucket(grant);
    const used = deductions
      .filter((d) => d.note === `topup-use:${bucket.id}`)
      .reduce((a, d) => a + Math.abs(d.amount), 0);
    const available = Math.max(0, bucket.total - used);
    if (available <= 0) continue;
    if (bucket.expiresAt !== undefined && new Date(bucket.expiresAt).getTime() <= now) continue;
    bucketMap.set(bucket.id, { ...bucket, available });
  }
  return Array.from(bucketMap.values()).sort((a, b) => {
    if (a.expiresAt !== undefined && b.expiresAt !== undefined) {
      return a.expiresAt < b.expiresAt ? -1 : 1;
    }
    if (a.expiresAt !== undefined) return -1; // expiring buckets first
    if (b.expiresAt !== undefined) return 1;
    return 0;
  });
}

export function isToday(iso: string) {
  const d = new Date(iso);
  const n = new Date();
  return d.toDateString() === n.toDateString();
}

/** Total credits currently available to the user across every spendable
 *  source — free daily, monthly allowance, and all top-up/referral buckets.
 *  Single source of truth for ledger `balanceBefore`/`balanceAfter`
 *  arithmetic in admin grants, purchases, referral rewards, and charges. */
export function totalAvailableCredits(userId: string): number {
  const b = computeBalance(userId);
  return b.free.available + b.monthly.available + b.topups.reduce((a, t) => a + t.available, 0);
}

export function endOfToday() {
  const d = new Date();
  d.setHours(23, 59, 59, 0);
  return d.toISOString();
}

export function consumeCredits(
  userId: string,
  amount: number,
  reason: CreditReason,
  presentationId?: string,
  slideId?: string,
): CreditLedgerEntry {
  const bal = computeBalance(userId);
  const buckets = spendableBuckets(userId);
  const total = totalAvailableCredits(userId);
  if (total < amount) {
    throw new ApiError("INSUFFICIENT_CREDITS", "الرصيد غير كافٍ", {
      needed: amount,
      available: total,
    });
  }
  let remaining = amount;
  type Part = { source: CreditSource; take: number; note?: string };
  const parts: Part[] = [];
  const takeFrom = (source: CreditSource, avail: number) => {
    if (remaining <= 0 || avail <= 0) return;
    const take = Math.min(avail, remaining);
    remaining -= take;
    parts.push({ source, take });
  };
  takeFrom("free_daily", bal.free.available);
  takeFrom("monthly", bal.monthly.available);
  const bucketQueue = buckets.map((b) => ({ id: b.id, source: b.source, remaining: b.available }));
  for (const bucket of bucketQueue) {
    if (remaining <= 0) break;
    const take = Math.min(bucket.remaining, remaining);
    if (take <= 0) continue;
    bucket.remaining -= take;
    remaining -= take;
    parts.push({ source: bucket.source, take, note: `topup-use:${bucket.id}` });
  }
  // Sequential ledger arithmetic: each split entry opens where the previous
  // one closed, so the last `balanceAfter` equals the true post-charge total.
  let running = total;
  let last: CreditLedgerEntry | null = null;
  mutate((d) => {
    parts.forEach((p) => {
      const entry: CreditLedgerEntry = {
        id: uid(),
        userId,
        createdAt: new Date().toISOString(),
        reason,
        amount: -p.take,
        source: p.source,
        presentationId,
        slideId,
        balanceBefore: running,
        balanceAfter: running - p.take,
        status: "consumed",
        note: p.note,
      };
      d.ledger.push(entry);
      running = entry.balanceAfter;
      last = entry;
    });
  });
  return last!;
}
