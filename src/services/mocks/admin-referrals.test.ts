// Referral program: signup rewards, subscription rewards, config, and
// marketing metrics. Verifies the mock service layer against the contract
// in docs/openapi.yaml.
import { beforeEach, describe, expect, it } from "vitest";
import { adminApi, authApi, billingApi, creditsApi } from "@/services";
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

describe("referral signup reward", () => {
  beforeEach(() => {
    setTokenStore(new InMemoryTokenStore());
    resetDB();
    writeSession(null);
  });

  it("grants the configured signup credits and records the referral", async () => {
    const session = await authApi.register({
      name: "ريم",
      email: "rem@example.com",
      password: "demo1234",
      referralCode: "SARAH-14",
    });
    const db = getDB();
    const invitee = db.users.find((u) => u.email === "rem@example.com")!;
    expect(invitee.referredBy).toBe("user-free");

    const referral = db.referrals.find((r) => r.inviteeId === invitee.id)!;
    expect(referral.referrerId).toBe("user-free");
    expect(referral.code).toBe("SARAH-14");
    expect(referral.status).toBe("pending");
    expect(referral.signupRewardPaid).toBe(true);
    expect(referral.subscriptionRewardPaid).toBe(false);

    const entry = db.ledger.find((e) => e.userId === invitee.id && e.reason === "referral_signup")!;
    expect(entry.amount).toBe(10);
    expect(entry.source).toBe("referral");

    expect(session.data?.user.referralCode).toMatch(/^SRC-/);
  });

  it("records the signup reward ledger totals against the invitee's real balance", async () => {
    await authApi.register({
      name: "ريم",
      email: "rem@example.com",
      password: "demo1234",
      referralCode: "SARAH-14",
    });
    const db = getDB();
    const invitee = db.users.find((u) => u.email === "rem@example.com")!;
    const entry = db.ledger.find((e) => e.userId === invitee.id && e.reason === "referral_signup")!;

    // The reward opens on the invitee's effective pre-grant total (free daily
    // included — never 0) and closes on the resulting balance.
    expect(entry.balanceAfter - entry.balanceBefore).toBe(10);
    expect(entry.balanceAfter).toBeGreaterThan(entry.balanceBefore);

    // Current-principal read: balance() is owner-scoped to the active full
    // session, so establish the invitee as the principal first.
    sessionFor(invitee.id);
    const balance = (await creditsApi.balance()).data;
    const totalAfter =
      balance.free.available +
      balance.monthly.available +
      balance.topups.reduce((a, t) => a + t.available, 0);
    expect(entry.balanceAfter).toBe(totalAfter);
    expect(entry.balanceBefore).toBe(totalAfter - 10);
  });

  it("ignores an unknown referral code without creating a referral", async () => {
    await authApi.register({
      name: "ريم",
      email: "rem@example.com",
      password: "demo1234",
      referralCode: "DOES-NOT-EXIST",
    });
    const db = getDB();
    const invitee = db.users.find((u) => u.email === "rem@example.com")!;
    expect(invitee.referredBy).toBeUndefined();
    expect(db.referrals.filter((r) => r.inviteeId === invitee.id)).toHaveLength(0);
    expect(db.ledger.some((e) => e.userId === invitee.id)).toBe(false);
  });

  it("does not grant signup credits when the program is disabled", async () => {
    await adminApi.updateReferralConfig({ enabled: false });
    await authApi.register({
      name: "ريم",
      email: "rem@example.com",
      password: "demo1234",
      referralCode: "SARAH-14",
    });
    const db = getDB();
    const invitee = db.users.find((u) => u.email === "rem@example.com")!;
    const referral = db.referrals.find((r) => r.inviteeId === invitee.id)!;
    expect(referral.signupRewardPaid).toBe(false);
    expect(db.ledger.some((e) => e.userId === invitee.id)).toBe(false);
  });
});

describe("referral subscription reward", () => {
  beforeEach(async () => {
    setTokenStore(new InMemoryTokenStore());
    resetDB();
    writeSession(null);
    await authApi.register({
      name: "ريم",
      email: "rem@example.com",
      password: "demo1234",
      referralCode: "SARAH-14",
    });
  });

  it("pays the referrer and invitee once when the invitee subscribes", async () => {
    const db = getDB();
    const invitee = db.users.find((u) => u.email === "rem@example.com")!;
    sessionFor(invitee.id);
    await billingApi.upgrade({ planKey: "monthly" }, "upgrade-invitee-key-1");

    const referral = db.referrals.find((r) => r.inviteeId === invitee.id)!;
    expect(referral.status).toBe("fulfilled");
    expect(referral.subscriptionRewardPaid).toBe(true);
    expect(referral.inviteeSubscribedAt).toBeDefined();

    const rewards = db.ledger.filter(
      (e) => e.note === `reward:${referral.id}` && e.reason === "referral_subscription",
    );
    const referrerReward = rewards.find((e) => e.userId === "user-free")!;
    const inviteeReward = rewards.find((e) => e.userId === invitee.id)!;
    expect(referrerReward.amount).toBe(50);
    expect(inviteeReward.amount).toBe(25);

    // Replaying the same Idempotency-Key returns the stored upgrade and
    // runs no side effects: the one-time reward stays dispensed once.
    sessionFor(invitee.id);
    await billingApi.upgrade({ planKey: "monthly" }, "upgrade-invitee-key-1");
    expect(
      db.ledger.filter(
        (e) => e.note === `reward:${referral.id}` && e.reason === "referral_subscription",
      ),
    ).toHaveLength(2);
  });

  it("surfaces signup and subscription rewards as spendable non-expiring balance", async () => {
    const db = getDB();
    const invitee = db.users.find((u) => u.email === "rem@example.com")!;

    // Signup reward lands in the invitee's balance as an additional bucket.
    // Current-principal reads: balance() is owner-scoped to the active full
    // session, so switch the principal before every read and never let one
    // user's session read another user's data.
    sessionFor(invitee.id);
    const signup = (await creditsApi.balance()).data;
    const signupBucket = signup.topups.find((t) => t.available === 10);
    expect(signupBucket).toBeDefined();
    expect(signupBucket!.expiresAt).toBeUndefined();

    await billingApi.upgrade({ planKey: "monthly" }, "upgrade-invitee-key-2");

    // Subscription rewards: invitee +25, referrer +50 — all spendable.
    const after = (await creditsApi.balance()).data;
    expect(after.topups.find((t) => t.available === 25)).toBeDefined();
    sessionFor("user-free");
    const referrer = (await creditsApi.balance()).data;
    expect(referrer.topups.find((t) => t.available === 50)).toBeDefined();

    // Rewards stay idempotent — a replayed upgrade must not mint new buckets.
    // Restore the invitee principal before the private upgrade operation.
    sessionFor(invitee.id);
    await billingApi.upgrade({ planKey: "monthly" }, "upgrade-invitee-key-2");
    const again = (await creditsApi.balance()).data;
    expect(again.topups.filter((t) => t.available === 25)).toHaveLength(1);
  });

  it("records both subscription reward ledger totals against each recipient's real balance", async () => {
    const db = getDB();
    const invitee = db.users.find((u) => u.email === "rem@example.com")!;
    sessionFor(invitee.id);
    await billingApi.upgrade({ planKey: "monthly" }, "upgrade-invitee-key-3");

    const referral = db.referrals.find((r) => r.inviteeId === invitee.id)!;
    const rewards = db.ledger.filter(
      (e) => e.note === `reward:${referral.id}` && e.reason === "referral_subscription",
    );
    const referrerReward = rewards.find((e) => e.userId === "user-free")!;
    const inviteeReward = rewards.find((e) => e.userId === invitee.id)!;

    // Each recipient's entry opens on their own pre-grant total.
    expect(referrerReward.balanceAfter - referrerReward.balanceBefore).toBe(50);
    expect(inviteeReward.balanceAfter - inviteeReward.balanceBefore).toBe(25);

    // Current-principal reads: switch to each recipient's own session before
    // reading their balance — never read one user's data through another's.
    sessionFor("user-free");
    const referrerBalance = (await creditsApi.balance()).data;
    const referrerTotal =
      referrerBalance.free.available +
      referrerBalance.monthly.available +
      referrerBalance.topups.reduce((a, t) => a + t.available, 0);
    expect(referrerReward.balanceAfter).toBe(referrerTotal);

    sessionFor(invitee.id);
    const inviteeBalance = (await creditsApi.balance()).data;
    const inviteeTotal =
      inviteeBalance.free.available +
      inviteeBalance.monthly.available +
      inviteeBalance.topups.reduce((a, t) => a + t.available, 0);
    expect(inviteeReward.balanceAfter).toBe(inviteeTotal);
  });

  it("pays nothing on subscription while the program is disabled", async () => {
    await adminApi.updateReferralConfig({ enabled: false });
    const db = getDB();
    const invitee = db.users.find((u) => u.email === "rem@example.com")!;
    sessionFor(invitee.id);
    await billingApi.upgrade({ planKey: "monthly" }, "upgrade-invitee-key-4");

    const referral = db.referrals.find((r) => r.inviteeId === invitee.id)!;
    expect(referral.status).toBe("fulfilled");
    expect(referral.subscriptionRewardPaid).toBe(true);
    expect(
      db.ledger.filter(
        (e) => e.note === `reward:${referral.id}` && e.reason === "referral_subscription",
      ),
    ).toHaveLength(0);
  });
});

describe("referral config and marketing metrics", () => {
  beforeEach(() => {
    setTokenStore(new InMemoryTokenStore());
    resetDB();
    writeSession(null);
  });

  it("persists config changes with an audit entry", async () => {
    const updated = await adminApi.updateReferralConfig({ inviteeSignupCredits: 15 });
    expect(updated.data.inviteeSignupCredits).toBe(15);
    expect(getDB().referralConfig.inviteeSignupCredits).toBe(15);
    expect(getDB().audit.some((e) => e.action === "update_referral_config")).toBe(true);
  });

  it("derives marketing metrics from seeded referrals", async () => {
    const m = await adminApi.marketingMetrics();
    expect(m.data.totalReferrals).toBe(2);
    expect(m.data.convertedReferrals).toBe(1);
    expect(m.data.conversionRatePct).toBe(50);
    expect(m.data.rewardsPaidCredits).toBe(85);
    const top = m.data.topReferrers[0];
    expect(top.userId).toBe("user-free");
    expect(top.invites).toBe(1);
    expect(top.converted).toBe(1);
    expect(top.rewardsCredits).toBe(50);
  });

  it("lists referrals newest first", async () => {
    const list = await adminApi.listReferrals();
    expect(list.data.map((r) => r.id)).toEqual(["ref-2", "ref-1"]);
  });
});
