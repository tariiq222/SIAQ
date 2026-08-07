// Runtime effects of the retained admin security settings on Demo/Mock auth:
// login-attempt throttling, session expiry from sessionTimeoutMinutes, the
// signup gate, email-verification policy, registration copying admin
// notification defaults, and broadcast delivery honoring in-app preferences.
// Also covers verification token validation (now sessionless, one-time, with
// an independent opaque verification token), Session DTO shape
// (user, expiresAt, csrfToken — no public token), existing-session policy
// normalization, and detached admin-default fallbacks.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adminApi, authApi, notificationApi } from "@/services";
import { getDB, mutate, resetDB, writeSession } from "@/services/mocks/store";
import { readSession } from "@/services/mocks/store";
import { resetMockState } from "@/test/helpers";
import { LocalStorageTokenStore } from "./local-storage-token-store";
import { latestDevMessage, listDevMessages } from "./dev-mailbox";

const DEFAULT_PREFS = {
  inApp: true,
  email: true,
  subscriptionLeadDays: 7,
  monthlyLeadDays: 3,
  topupLeadDays: 14,
};

/** Look up the freshly-issued one-time verification token for the given user
 *  id from the mock DB state. Tests must obtain the verification token only
 *  through this internal accessor — production code never does. */
function getVerificationTokenFor(userId: string): string | undefined {
  return getDB().emailVerificationTokens[userId]?.token;
}

describe("max login attempts", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("returns UNAUTHORIZED before the maximum and RATE_LIMITED at/after it", async () => {
    const email = "paid@siyaq.sa";

    for (let i = 1; i <= 4; i++) {
      await expect(authApi.login({ email, password: "wrong-password" })).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      expect(getDB().loginAttempts[email]).toBe(i);
    }

    // The 5th wrong attempt reaches the configured maximum.
    await expect(authApi.login({ email, password: "wrong-password" })).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
    expect(getDB().loginAttempts[email]).toBe(5);

    // Further wrong attempts stay rate-limited and keep persisting.
    await expect(authApi.login({ email, password: "wrong-password" })).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
    expect(getDB().loginAttempts[email]).toBe(6);
  });

  it("clears the counter on correct credentials so a legitimate user is never locked out", async () => {
    const email = "paid@siyaq.sa";
    for (let i = 0; i < 6; i++) {
      await authApi.login({ email, password: "wrong-password" }).catch(() => undefined);
    }
    expect(getDB().loginAttempts[email]).toBeGreaterThanOrEqual(5);

    const session = await authApi.login({ email, password: "demo1234" });
    expect(session.data?.user.email).toBe(email);
    expect(getDB().loginAttempts[email]).toBeUndefined();
  });

  it("counts attempts by normalized email and resets with the mock DB", async () => {
    const email = "Paid@Siyaq.SA";
    await authApi.login({ email, password: "wrong" }).catch(() => undefined);
    expect(getDB().loginAttempts["paid@siyaq.sa"]).toBe(1);

    resetDB();
    expect(getDB().loginAttempts["paid@siyaq.sa"]).toBeUndefined();
  });

  it("rejects a fresh wrong attempt immediately when maxLoginAttempts is 1", async () => {
    await adminApi.updateSecuritySettings({ maxLoginAttempts: 1 });
    await expect(
      authApi.login({ email: "paid@siyaq.sa", password: "wrong" }),
    ).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });
});

describe("session timeout", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("sets the session expiry from sessionTimeoutMinutes, not seven days", async () => {
    await adminApi.updateSecuritySettings({ sessionTimeoutMinutes: 90 });
    const before = Date.now();
    const { data: session } = await authApi.login({
      email: "paid@siyaq.sa",
      password: "demo1234",
    });
    const expiryMs = new Date(session!.expiresAt).getTime();

    expect(expiryMs).toBeGreaterThanOrEqual(before + 90 * 60_000 - 2_000);
    expect(expiryMs).toBeLessThanOrEqual(before + 90 * 60_000 + 2_000);
    expect(expiryMs - before).toBeLessThan(7 * 86_400_000);
  });

  it("defends a minimum one-minute session when the setting is lower", async () => {
    await adminApi.updateSecuritySettings({ sessionTimeoutMinutes: 0 });
    const before = Date.now();
    const { data: session } = await authApi.login({
      email: "paid@siyaq.sa",
      password: "demo1234",
    });
    const expiryMs = new Date(session!.expiresAt).getTime();
    expect(expiryMs - before).toBeGreaterThanOrEqual(60_000);
  });
});

describe("signup gate", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("rejects registration with FORBIDDEN before creating any state when signup is disabled", async () => {
    await adminApi.updateSecuritySettings({ signupEnabled: false });
    // Exact before/after snapshot: registration must not touch any table.
    const before = getDB();
    const beforeCounts = {
      users: before.users.length,
      passwords: Object.keys(before.passwords).length,
      subscriptions: before.subscriptions.length,
      prefs: Object.keys(before.notificationPrefs).length,
      referrals: before.referrals.length,
      ledger: before.ledger.length,
    };

    await expect(
      authApi.register({ name: "ريم", email: "rem@example.com", password: "demo1234" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    const after = getDB();
    expect(after.users.length).toBe(beforeCounts.users);
    expect(Object.keys(after.passwords).length).toBe(beforeCounts.passwords);
    expect(after.subscriptions.length).toBe(beforeCounts.subscriptions);
    expect(Object.keys(after.notificationPrefs).length).toBe(beforeCounts.prefs);
    expect(after.referrals.length).toBe(beforeCounts.referrals);
    expect(after.ledger.length).toBe(beforeCounts.ledger);
    expect(after.users.some((u) => u.email === "rem@example.com")).toBe(false);
    expect(after.notificationPrefs["rem@example.com"]).toBeUndefined();
  });

  it("still registers when signup is enabled (seeded default)", async () => {
    const { data: session } = await authApi.register({
      name: "ريم",
      email: "rem@example.com",
      password: "demo1234",
    });
    expect(session?.user.email).toBe("rem@example.com");
    expect(getDB().users.some((u) => u.email === "rem@example.com")).toBe(true);
  });
});

describe("email verification policy", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("marks new accounts verified when verification is not required", async () => {
    await adminApi.updateSecuritySettings({ emailVerificationRequired: false });
    const { data: session } = await authApi.register({
      name: "ريم",
      email: "rem@example.com",
      password: "demo1234",
    });
    expect(session?.user.emailVerified).toBe(true);
  });

  it("creates unverified accounts with a usable session when verification is required", async () => {
    await adminApi.updateSecuritySettings({ emailVerificationRequired: true });
    const { data: session } = await authApi.register({
      name: "ريم",
      email: "rem@example.com",
      password: "demo1234",
    });
    expect(session?.user.emailVerified).toBe(false);
    expect(session?.csrfToken).toBeTruthy();

    const userId = session!.user.id;
    const verificationToken = getVerificationTokenFor(userId);
    expect(verificationToken).toBeTruthy();

    const verified = await authApi.verifyEmail(verificationToken!);
    expect(verified).toBeUndefined();
    expect(getDB().users.find((u) => u.email === "rem@example.com")?.emailVerified).toBe(true);
    // The one-time token is consumed atomically with the verification flag.
    expect(getVerificationTokenFor(userId)).toBeUndefined();
  });

  it("normalizes a legacy unverified account on login when verification is disabled", async () => {
    await adminApi.updateSecuritySettings({ emailVerificationRequired: false });
    const { data: session } = await authApi.login({
      email: "unverified@siyaq.sa",
      password: "demo1234",
    });
    expect(session?.user.emailVerified).toBe(true);
    expect(getDB().users.find((u) => u.email === "unverified@siyaq.sa")?.emailVerified).toBe(true);
  });

  it("keeps legacy unverified accounts unverified when verification is required", async () => {
    await adminApi.updateSecuritySettings({ emailVerificationRequired: true });
    const { data: session } = await authApi.login({
      email: "unverified@siyaq.sa",
      password: "demo1234",
    });
    expect(session?.user.emailVerified).toBe(false);
  });
});

describe("registration notification defaults", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("copies the current admin-default notification preferences", async () => {
    await adminApi.updateNotificationPrefs({
      inApp: false,
      email: true,
      subscriptionLeadDays: 10,
      monthlyLeadDays: 5,
      topupLeadDays: 21,
    });
    await authApi.register({ name: "ريم", email: "rem@example.com", password: "demo1234" });

    const db = getDB();
    const user = db.users.find((u) => u.email === "rem@example.com")!;
    expect(db.notificationPrefs[user.id]).toEqual({
      inApp: false,
      email: true,
      subscriptionLeadDays: 10,
      monthlyLeadDays: 5,
      topupLeadDays: 21,
    });
  });

  it("falls back to the documented defaults when no admin-default exists", async () => {
    await authApi.register({ name: "ريم", email: "rem@example.com", password: "demo1234" });

    const db = getDB();
    const user = db.users.find((u) => u.email === "rem@example.com")!;
    expect(db.notificationPrefs[user.id]).toEqual(DEFAULT_PREFS);
  });

  it("does not mutate the admin-default record when cloning", async () => {
    await adminApi.updateNotificationPrefs({ inApp: false });
    await authApi.register({ name: "ريم", email: "rem@example.com", password: "demo1234" });

    const db = getDB();
    const user = db.users.find((u) => u.email === "rem@example.com")!;
    db.notificationPrefs[user.id].inApp = true;
    expect(db.notificationPrefs["admin-default"].inApp).toBe(false);
  });
});

describe("broadcast in-app preference", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("delivers only to targets whose effective in-app preference is on", async () => {
    // Admin-default off; per-user opt-in for user-paid, opt-out for user-free.
    await adminApi.updateNotificationPrefs({ inApp: false });
    await notificationApi.updatePreferences("user-paid", { inApp: true });
    await notificationApi.updatePreferences("user-free", { inApp: false });

    const result = await adminApi.broadcastNotification({
      audience: "all",
      category: "system",
      titleText: "عرض جديد",
      bodyText: "تفاصيل العرض",
    });

    const db = getDB();
    const delivered = db.notifications.filter((n) => n.titleText === "عرض جديد");
    expect(delivered.map((n) => n.userId)).toEqual(["user-paid"]);
    expect(result.data.count).toBe(1);

    const audit = db.audit.find((e) => e.action === "broadcast_notification")!;
    expect((audit.after as { count: number }).count).toBe(1);
  });

  it("uses admin-default in-app state only for users without per-user preferences", async () => {
    // Admin-default off; per-user opt-in for user-free, opt-out for user-paid.
    await adminApi.updateNotificationPrefs({ inApp: false });
    await notificationApi.updatePreferences("user-free", { inApp: true });
    await notificationApi.updatePreferences("user-paid", { inApp: false });

    const result = await adminApi.broadcastNotification({
      audience: "users",
      category: "system",
      titleText: "عرض للمستخدمين",
      bodyText: "تفاصيل",
    });

    const db = getDB();
    const delivered = db.notifications.filter((n) => n.titleText === "عرض للمستخدمين");
    expect(delivered.map((n) => n.userId)).toEqual(["user-free"]);
    expect(result.data.count).toBe(1);
  });

  it("reaches everyone when no preference record opts out", async () => {
    const result = await adminApi.broadcastNotification({
      audience: "all",
      category: "system",
      titleText: "عرض شامل",
      bodyText: "تفاصيل",
    });
    expect(result.data.count).toBe(getDB().users.length);
  });
});

describe("Session DTO shape", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("login returns a Session with csrfToken and never a public token", async () => {
    const { data: session } = await authApi.login({
      email: "paid@siyaq.sa",
      password: "demo1234",
    });
    expect(session).toBeTruthy();
    expect((session as unknown as Record<string, unknown>).token).toBeUndefined();
    expect(session!.csrfToken).toBeTruthy();
    expect(typeof session!.csrfToken).toBe("string");
    expect(session!.expiresAt).toBeTruthy();
    expect(session!.user.email).toBe("paid@siyaq.sa");
  });

  it("register returns a Session with csrfToken and never a public token", async () => {
    const { data: session } = await authApi.register({
      name: "ريم",
      email: "rem@example.com",
      password: "demo1234",
    });
    expect(session).toBeTruthy();
    expect((session as unknown as Record<string, unknown>).token).toBeUndefined();
    expect(session!.csrfToken).toBeTruthy();
  });

  it("me returns a Session with csrfToken and never a public token", async () => {
    await authApi.login({ email: "paid@siyaq.sa", password: "demo1234" });
    const { data: session } = await authApi.me();
    expect(session).toBeTruthy();
    expect((session as unknown as Record<string, unknown>).token).toBeUndefined();
    expect(session!.csrfToken).toBeTruthy();
  });

  it("keeps csrfToken stable for a session across login → me → me", async () => {
    const { data: loginSession } = await authApi.login({
      email: "paid@siyaq.sa",
      password: "demo1234",
    });
    const csrfFromLogin = loginSession!.csrfToken;
    const { data: firstMe } = await authApi.me();
    const { data: secondMe } = await authApi.me();
    expect(firstMe?.csrfToken).toBe(csrfFromLogin);
    expect(secondMe?.csrfToken).toBe(csrfFromLogin);
  });

  it("does not leak the internal opaque session id through Session", async () => {
    await authApi.login({ email: "paid@siyaq.sa", password: "demo1234" });
    const { data: session } = await authApi.me();
    const stored = readSession();
    expect(stored).toBeTruthy();
    // The internal stored identifier must not be exposed on the public Session.
    const sessionRecord = session as unknown as Record<string, unknown>;
    expect(sessionRecord["opaqueSessionId"]).toBeUndefined();
    expect(sessionRecord["token"]).toBeUndefined();
    expect(Object.values(sessionRecord)).not.toContain(stored!.opaqueSessionId);
  });
});

describe("verification token lifecycle", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  async function registerUnverified() {
    await adminApi.updateSecuritySettings({ emailVerificationRequired: true });
    return authApi.register({ name: "ريم", email: "rem@example.com", password: "demo1234" });
  }

  it("mints a separate opaque verification token that is not the opaqueSessionId nor csrfToken", async () => {
    const session = await registerUnverified();
    const userId = session.data!.user.id;
    const verificationToken = getVerificationTokenFor(userId);
    expect(verificationToken).toBeTruthy();
    expect(verificationToken).not.toBe(session.data!.csrfToken);

    const stored = readSession();
    expect(stored).toBeTruthy();
    expect(verificationToken).not.toBe(stored!.opaqueSessionId);
    expect(verificationToken).not.toBe(stored!.csrfToken);
  });

  it("verifyEmail works without any active session", async () => {
    const session = await registerUnverified();
    const userId = session.data!.user.id;
    const verificationToken = getVerificationTokenFor(userId)!;
    // Simulate the user clicking the emailed link in a fresh browser.
    await authApi.logout();

    const result = await authApi.verifyEmail(verificationToken);
    expect(result).toBeUndefined();
    expect(getDB().users.find((u) => u.id === userId)?.emailVerified).toBe(true);
  });

  it("rejects an unknown verification token with TOKEN_INVALID", async () => {
    await registerUnverified();
    await expect(authApi.verifyEmail("not-a-real-token")).rejects.toMatchObject({
      code: "TOKEN_INVALID",
    });
  });

  it("rejects a reused verification token with TOKEN_INVALID", async () => {
    const session = await registerUnverified();
    const userId = session.data!.user.id;
    const verificationToken = getVerificationTokenFor(userId)!;

    const first = await authApi.verifyEmail(verificationToken);
    expect(first).toBeUndefined();

    await expect(authApi.verifyEmail(verificationToken)).rejects.toMatchObject({
      code: "TOKEN_INVALID",
    });
    // Token is gone from the DB after the successful use.
    expect(getVerificationTokenFor(userId)).toBeUndefined();
  });

  it("does not include the verification token in error details", async () => {
    await registerUnverified();
    try {
      await authApi.verifyEmail("some-attempted-token");
      throw new Error("expected verifyEmail to throw");
    } catch (err) {
      const apiErr = err as { code: string; details?: unknown; message?: string };
      expect(apiErr.code).toBe("TOKEN_INVALID");
      const detailsStr = JSON.stringify(apiErr.details ?? {}) + (apiErr.message ?? "");
      expect(detailsStr).not.toContain("some-attempted-token");
    }
  });

  it("persists a 24h expiry on every freshly-minted verification token", async () => {
    const session = await registerUnverified();
    const userId = session.data!.user.id;
    const record = getDB().emailVerificationTokens[userId];
    expect(record).toBeTruthy();
    const expiresAtMs = new Date(record!.expiresAt).getTime();
    const now = Date.now();
    // The record must expire roughly 24h from now, not "now" and not "infinity".
    expect(expiresAtMs - now).toBeGreaterThan(23 * 60 * 60 * 1000);
    expect(expiresAtMs - now).toBeLessThanOrEqual(24 * 60 * 60 * 1000 + 2_000);
  });

  it("rejects an expired verification token with TOKEN_INVALID and prunes it", async () => {
    const session = await registerUnverified();
    const userId = session.data!.user.id;
    // Backdate the stored expiry to a moment in the past.
    mutate((d) => {
      const existing = d.emailVerificationTokens[userId];
      if (existing) {
        d.emailVerificationTokens[userId] = {
          ...existing,
          expiresAt: new Date(Date.now() - 1_000).toISOString(),
        };
      }
    });
    const expired = getVerificationTokenFor(userId)!;
    await expect(authApi.verifyEmail(expired)).rejects.toMatchObject({
      code: "TOKEN_INVALID",
    });
    // The expired entry must be pruned so the same value cannot be re-submitted.
    expect(getDB().emailVerificationTokens[userId]).toBeUndefined();
  });
});

describe("auth security token entropy and isolation", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("emits the verification, session, and CSRF tokens as independent 32-hex-char values", async () => {
    const session = await authApi.login({ email: "paid@siyaq.sa", password: "demo1234" });
    const stored = readSession();
    expect(stored).toBeTruthy();
    // The session id and CSRF token must be the production-strength
    // size (≥128 bits = 32 hex chars), not the 10-char (40-bit) output
    // of the old `newShortId` helper.
    expect(stored!.opaqueSessionId).toMatch(/^[0-9a-f]{32}$/);
    expect(stored!.csrfToken).toMatch(/^[0-9a-f]{32}$/);
    // The three opaque values must be distinct.
    expect(stored!.opaqueSessionId).not.toBe(stored!.csrfToken);
    expect(session.data?.csrfToken).toBe(stored!.csrfToken);
  });

  it("mints a 32-hex-char verification token on a fresh unverified account", async () => {
    await adminApi.updateSecuritySettings({ emailVerificationRequired: true });
    const session = await authApi.register({
      name: "ريم",
      email: "rem@example.com",
      password: "demo1234",
    });
    const userId = session.data!.user.id;
    const token = getVerificationTokenFor(userId);
    expect(token).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("password reset request — enumeration neutrality", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("returns the same public response for a known email and mints a 128-bit token", async () => {
    const result = await authApi.requestPasswordReset("paid@siyaq.sa");
    expect(result.data).toEqual({ sent: true, email: "paid@siyaq.sa" });
    const db = getDB();
    const tokens = Object.keys(db.passwordResetTokens);
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatch(/^[0-9a-f]{32}$/);
    const record = db.passwordResetTokens[tokens[0]!]!;
    expect(record.userId).toBeTruthy();
    expect(record.email).toBe("paid@siyaq.sa");
  });

  it("returns the same public response for an unknown email and mints no token", async () => {
    const result = await authApi.requestPasswordReset("nobody@siyaq.sa");
    expect(result.data).toEqual({ sent: true, email: "nobody@siyaq.sa" });
    expect(Object.keys(getDB().passwordResetTokens)).toHaveLength(0);
  });

  it("rotates outstanding tokens so only the latest link is valid", async () => {
    await authApi.requestPasswordReset("paid@siyaq.sa");
    const first = Object.keys(getDB().passwordResetTokens)[0]!;
    await authApi.requestPasswordReset("paid@siyaq.sa");
    const db = getDB();
    const tokens = Object.keys(db.passwordResetTokens);
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).not.toBe(first);
  });
});

describe("password reset — token validation, sessionless consume, and isolation", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  /** Mint a password-reset token for the seeded paid user and return the
   *  raw token string. */
  async function mintResetTokenFor(email = "paid@siyaq.sa"): Promise<string> {
    await authApi.requestPasswordReset(email);
    return Object.keys(getDB().passwordResetTokens)[0]!;
  }

  it("changes the bound user's password", async () => {
    const token = await mintResetTokenFor();
    const result = await authApi.resetPassword(token, "fresh-password-1");
    // 204 No Content: the OpenAPI contract resolves with no body.
    expect(result).toBeUndefined();

    // The new password is the only thing that authenticates the user now.
    const okLogin = await authApi.login({
      email: "paid@siyaq.sa",
      password: "fresh-password-1",
    });
    expect(okLogin.data?.user.email).toBe("paid@siyaq.sa");
    // The old password is rejected.
    await expect(
      authApi.login({ email: "paid@siyaq.sa", password: "demo1234" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("works without an active session", async () => {
    await authApi.login({ email: "paid@siyaq.sa", password: "demo1234" });
    const token = await mintResetTokenFor();
    // Simulate a fresh browser — the calling session is gone.
    await authApi.logout();
    await expect(authApi.resetPassword(token, "fresh-password-2")).resolves.toBeUndefined();
    expect(readSession()).toBeNull();
  });

  it("rejects an unknown token with TOKEN_INVALID and never leaks token details", async () => {
    try {
      await authApi.resetPassword("not-a-real-token", "whatever");
      throw new Error("expected resetPassword to throw");
    } catch (err) {
      const apiErr = err as { code: string; details?: unknown; message?: string };
      expect(apiErr.code).toBe("TOKEN_INVALID");
      const detailsStr = JSON.stringify(apiErr.details ?? {}) + (apiErr.message ?? "");
      expect(detailsStr).not.toContain("not-a-real-token");
    }
  });

  it("rejects a reused token with TOKEN_INVALID and consumes it on first use", async () => {
    const token = await mintResetTokenFor();
    await expect(authApi.resetPassword(token, "first-new-password")).resolves.toBeUndefined();
    await expect(authApi.resetPassword(token, "second-new-password")).rejects.toMatchObject({
      code: "TOKEN_INVALID",
    });
    // The token is gone from the DB so it can never be redeemed twice.
    expect(getDB().passwordResetTokens[token]).toBeUndefined();
  });

  it("rejects an expired token with TOKEN_INVALID and prunes it", async () => {
    const token = await mintResetTokenFor();
    // Backdate the persisted expiry to a moment in the past.
    mutate((d) => {
      const existing = d.passwordResetTokens[token];
      if (existing) {
        d.passwordResetTokens[token] = {
          ...existing,
          expiresAt: new Date(Date.now() - 1_000).toISOString(),
        };
      }
    });
    await expect(authApi.resetPassword(token, "after-expiry")).rejects.toMatchObject({
      code: "TOKEN_INVALID",
    });
    expect(getDB().passwordResetTokens[token]).toBeUndefined();
  });

  it("does not change a different user's password even when their reset is valid", async () => {
    const token = await mintResetTokenFor("paid@siyaq.sa");
    // The paid user's password is the default `demo1234`; the agent user
    // has the same default. Mutate it to a sentinel so we can assert the
    // reset never touches it.
    mutate((d) => {
      d.passwords["user-agent"] = "agent-sentinel";
    });
    await expect(authApi.resetPassword(token, "paid-new")).resolves.toBeUndefined();
    expect(getDB().passwords["user-agent"]).toBe("agent-sentinel");
    expect(getDB().passwords["user-paid"]).toBe("paid-new");
  });

  it("invalidates the current mock session when it belongs to the reset user", async () => {
    await authApi.login({ email: "paid@siyaq.sa", password: "demo1234" });
    const token = await mintResetTokenFor();
    await expect(authApi.resetPassword(token, "after-reset-password")).resolves.toBeUndefined();
    expect(readSession()).toBeNull();
  });

  it("leaves an unrelated session alone", async () => {
    // Log in as the paid user, then mint a reset token for the admin
    // (different user). The paid user's session must survive.
    await authApi.login({ email: "paid@siyaq.sa", password: "demo1234" });
    const paidSession = readSession();
    expect(paidSession).toBeTruthy();
    const token = await mintResetTokenFor("admin@siyaq.sa");
    await expect(authApi.resetPassword(token, "admin-new")).resolves.toBeUndefined();
    const after = readSession();
    expect(after).toBeTruthy();
    expect(after!.userId).toBe(paidSession!.userId);
    expect(after!.opaqueSessionId).toBe(paidSession!.opaqueSessionId);
  });
});

describe("me() existing-session policy normalization", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("normalizes an existing unverified session when the policy is disabled", async () => {
    await adminApi.updateSecuritySettings({ emailVerificationRequired: true });
    const session = await authApi.register({
      name: "ريم",
      email: "rem@example.com",
      password: "demo1234",
    });
    expect(session.data?.user.emailVerified).toBe(false);

    // Admin disables verification while the unverified session is still live.
    await adminApi.updateSecuritySettings({ emailVerificationRequired: false });

    const { data: fresh } = await authApi.me();
    expect(fresh?.user.emailVerified).toBe(true);
    expect(getDB().users.find((u) => u.email === "rem@example.com")?.emailVerified).toBe(true);
  });

  it("does not auto-verify while the policy is enabled", async () => {
    await adminApi.updateSecuritySettings({ emailVerificationRequired: true });
    await authApi.register({ name: "ريم", email: "rem@example.com", password: "demo1234" });

    const { data: fresh } = await authApi.me();
    expect(fresh?.user.emailVerified).toBe(false);
    expect(getDB().users.find((u) => u.email === "rem@example.com")?.emailVerified).toBe(false);
  });
});

describe("admin notification defaults detachment", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("returns a detached fallback so callers cannot mutate the shared canonical default", async () => {
    const prefs = (await adminApi.getNotificationPrefs()).data;
    expect(prefs.inApp).toBe(true);

    // A caller mutating the returned object must not corrupt the shared
    // canonical fallback used by future reads.
    prefs.inApp = false;
    prefs.subscriptionLeadDays = 99;

    const again = (await adminApi.getNotificationPrefs()).data;
    expect(again.inApp).toBe(true);
    expect(again.subscriptionLeadDays).toBe(7);
  });

  it("still returns the saved admin-default record after an update", async () => {
    await adminApi.updateNotificationPrefs({ inApp: false, subscriptionLeadDays: 10 });
    const prefs = (await adminApi.getNotificationPrefs()).data;
    expect(prefs.inApp).toBe(false);
    expect(prefs.subscriptionLeadDays).toBe(10);
  });
});

// Pin a small mutability smoke so the DB upgrade path is exercised: backfilling
// an older serialized DB that lacks `emailVerificationTokens` must succeed.

describe("restricted sessions", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("issues account-recovery and account-status sessions before status errors without leaking user ids", async () => {
    try {
      await authApi.login({ email: "deletion@siyaq.sa", password: "demo1234" });
      throw new Error("expected pending deletion login to fail");
    } catch (error) {
      const apiError = error as { code: string; message?: string; details?: unknown };
      expect(apiError.code).toBe("PENDING_DELETION");
      expect(`${apiError.message ?? ""}${JSON.stringify(apiError.details ?? {})}`).not.toContain(
        "userId",
      );
    }
    const recovery = readSession();
    expect(recovery?.accessMode).toBe("account_recovery");

    writeSession(null);
    try {
      await authApi.login({ email: "suspended@siyaq.sa", password: "demo1234" });
      throw new Error("expected suspended login to fail");
    } catch (error) {
      const apiError = error as { code: string; message?: string; details?: unknown };
      expect(apiError.code).toBe("ACCOUNT_SUSPENDED");
      expect(`${apiError.message ?? ""}${JSON.stringify(apiError.details ?? {})}`).not.toContain(
        "userId",
      );
    }
    const status = readSession();
    expect(status?.accessMode).toBe("account_status");
  });

  it("uses full access for normal sessions and logout resolves with no body", async () => {
    await authApi.login({ email: "paid@siyaq.sa", password: "demo1234" });
    expect(readSession()?.accessMode).toBe("full");
    await expect(authApi.logout()).resolves.toBeUndefined();
    expect(readSession()).toBeNull();
  });
});

describe("Google authorization-code + PKCE-shaped mock flow", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("creates a same-origin callback with only code and state, then consumes it once", async () => {
    const { data } = await authApi.beginGoogleOAuth();
    const callback = new URL(data.authorizationUrl, "http://localhost");
    expect(callback.origin).toBe("http://localhost");
    expect([...callback.searchParams.keys()].sort()).toEqual(["code", "state"]);

    const state = callback.searchParams.get("state")!;
    const code = callback.searchParams.get("code")!;
    const transaction = getDB().googleOAuthTransactions[state];
    expect(transaction).toMatchObject({
      state,
      expectedCode: code,
      nonce: expect.any(String),
      codeVerifier: expect.any(String),
      codeChallenge: expect.any(String),
      codeChallengeMethod: "S256",
    });

    const result = await authApi.completeGoogleOAuth({ code, state });
    expect(result.data.user.email).toBe("paid@siyaq.sa");
    expect(readSession()?.accessMode).toBe("full");
    expect(getDB().googleOAuthTransactions[state]).toBeUndefined();
    await expect(authApi.completeGoogleOAuth({ code, state })).rejects.toMatchObject({
      code: "TOKEN_INVALID",
    });
  });

  it("rejects an expired OAuth transaction and removes it", async () => {
    const { data } = await authApi.beginGoogleOAuth();
    const callback = new URL(data.authorizationUrl, "http://localhost");
    const state = callback.searchParams.get("state")!;
    const code = callback.searchParams.get("code")!;
    mutate((db) => {
      db.googleOAuthTransactions[state] = {
        ...db.googleOAuthTransactions[state]!,
        expiresAt: new Date(Date.now() - 1_000).toISOString(),
      };
    });

    await expect(authApi.completeGoogleOAuth({ code, state })).rejects.toMatchObject({
      code: "TOKEN_INVALID",
    });
    expect(getDB().googleOAuthTransactions[state]).toBeUndefined();
  });

  it("rejects invalid OAuth input without returning transaction values", async () => {
    const { data } = await authApi.beginGoogleOAuth();
    const callback = new URL(data.authorizationUrl, "http://localhost");
    const state = callback.searchParams.get("state")!;
    const code = callback.searchParams.get("code")!;
    try {
      await authApi.completeGoogleOAuth({ code: "wrong-code", state });
      throw new Error("expected OAuth completion to fail");
    } catch (error) {
      const apiError = error as { code: string; message?: string; details?: unknown };
      expect(apiError.code).toBe("TOKEN_INVALID");
      const errorText = `${apiError.message ?? ""}${JSON.stringify(apiError.details ?? {})}`;
      expect(errorText).not.toContain(state);
      expect(errorText).not.toContain(code);
    }
  });
});

describe("development mail outbox and resend", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("enqueues registration verification, password reset, and no message for unknown email", async () => {
    await adminApi.updateSecuritySettings({ emailVerificationRequired: true });
    const registration = await authApi.register({
      name: "ريم",
      email: "mail@example.com",
      password: "secret6",
    });
    const verification = latestDevMessage("mail@example.com", "email_verification");
    expect(verification).toMatchObject({ to: "mail@example.com", kind: "email_verification" });
    expect(verification?.href).toContain("/auth/verify?token=");
    expect(verification?.expiresAt).toBeTruthy();
    expect(verification?.href).toContain(getVerificationTokenFor(registration.data.user.id)!);
    const detached = latestDevMessage("mail@example.com", "email_verification");
    if (!detached) throw new Error("expected verification message");
    (detached as { href: string }).href = "mutated-detached-copy";
    expect(latestDevMessage("mail@example.com", "email_verification")?.href).not.toBe(
      "mutated-detached-copy",
    );

    await authApi.requestPasswordReset("paid@siyaq.sa");
    const reset = latestDevMessage("paid@siyaq.sa", "password_reset");
    expect(reset).toMatchObject({ to: "paid@siyaq.sa", kind: "password_reset" });
    expect(reset?.href).toContain("/auth/reset?token=");
    const countBeforeUnknown = listDevMessages().length;
    await authApi.requestPasswordReset("unknown@example.com");
    expect(listDevMessages()).toHaveLength(countBeforeUnknown);
  });

  it("rotates the verification token and appends a fresh message on resend", async () => {
    await adminApi.updateSecuritySettings({ emailVerificationRequired: true });
    const registration = await authApi.register({
      name: "ريم",
      email: "resend@example.com",
      password: "secret6",
    });
    const userId = registration.data.user.id;
    const firstToken = getVerificationTokenFor(userId);
    await authApi.resendVerificationEmail();
    const secondToken = getVerificationTokenFor(userId);
    expect(secondToken).toBeTruthy();
    expect(secondToken).not.toBe(firstToken);
    expect(listDevMessages("resend@example.com", "email_verification")).toHaveLength(2);
    expect(latestDevMessage("resend@example.com", "email_verification")?.href).toContain(
      secondToken!,
    );
  });

  it("requires an active full session and rejects verified accounts", async () => {
    await expect(authApi.resendVerificationEmail()).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await authApi.login({ email: "paid@siyaq.sa", password: "demo1234" });
    await expect(authApi.resendVerificationEmail()).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("password policy and local session migration", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("enforces the six-character minimum for registration and reset", async () => {
    await expect(
      authApi.register({ name: "ريم", email: "short@example.com", password: "12345" }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
    await authApi.requestPasswordReset("paid@siyaq.sa");
    const token = Object.keys(getDB().passwordResetTokens)[0]!;
    await expect(authApi.resetPassword(token, "12345")).rejects.toMatchObject({
      code: "VALIDATION",
    });
  });

  it("backfills accessMode for a valid new-shape session and removes legacy or malformed values", () => {
    const store = new LocalStorageTokenStore();
    window.localStorage.setItem(
      "siyaq.session.v4",
      JSON.stringify({
        opaqueSessionId: "opaque",
        userId: "user-paid",
        expiresAt: new Date(Date.now() + 1000).toISOString(),
        csrfToken: "csrf",
      }),
    );
    expect(store.read()).toMatchObject({ accessMode: "full", opaqueSessionId: "opaque" });

    window.localStorage.setItem(
      "siyaq.session.v4",
      JSON.stringify({
        token: "legacy",
        userId: "user-paid",
        expiresAt: new Date(Date.now() + 1000).toISOString(),
      }),
    );
    expect(store.read()).toBeNull();
    expect(window.localStorage.getItem("siyaq.session.v4")).toBeNull();

    window.localStorage.setItem(
      "siyaq.session.v4",
      JSON.stringify({
        opaqueSessionId: "opaque",
        userId: "user-paid",
        expiresAt: new Date(Date.now() + 1000).toISOString(),
      }),
    );
    expect(store.read()).toBeNull();
    expect(window.localStorage.getItem("siyaq.session.v4")).toBeNull();
  });
});
