// Mock auth API. Public Session DTO mirrors docs/openapi.yaml exactly:
// { user, expiresAt, csrfToken }. The opaque server-side session id lives
// internally in StoredSession only and is never returned to callers.
// Email-verification tokens are an independent one-time opaque value
// stored in the mock DB under `emailVerificationTokens[userId]`; they
// differ from the opaque session id and from the session CSRF token, and
// verifyEmail is sessionless so the emailed link can be opened from any
// browser.

import { ApiError } from "@/services/contracts/errors";
import type { ApiEnvelope, Session, User } from "@/services/contracts/types";
import { DEFAULT_NOTIFICATION_PREFS, getDB, mutate, readSession, writeSession } from "./../store";
import type { DB, GoogleOAuthTransaction } from "./../store";
import { envelope, uid, wait } from "./../latency";
import { newAuthToken } from "@/lib/ids";
import { DEMO_PASSWORD } from "./../seed";
import { totalAvailableCredits } from "./helpers";

/** Deterministic, human-friendly referral code from the account email. */
function makeReferralCode(email: string): string {
  const local = email
    .split("@")[0]
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  return `SRC-${local.slice(0, 12) || "USER"}`;
}

/** Random opaque token, hex-encoded, used for the server-side session id,
 *  the session-bound CSRF token, and the one-time email-verification
 *  token. Each is generated independently so none of them are derivable
 *  from another. Security tokens (verification + password reset) are
 *  emitted by `newAuthToken` for 128 bits of entropy. */
function mintOpaqueToken(): string {
  return newAuthToken();
}

/** Email-verification tokens expire 24 hours after they are minted. */
const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
/** Password-reset tokens expire 30 minutes after they are minted. */
const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
/** OAuth authorization transactions expire quickly and are one-time use. */
const GOOGLE_OAUTH_TTL_MS = 10 * 60 * 1000;

function issueSession(
  userId: string,
  accessMode: "full" | "account_recovery" | "account_status" = "full",
): ApiEnvelope<Session> {
  const db = getDB();
  const user = db.users.find((candidate) => candidate.id === userId);
  if (!user) throw new ApiError("UNAUTHORIZED", "الجلسة غير صالحة");
  const minutes = Math.max(1, db.securitySettings.sessionTimeoutMinutes);
  const expiresAt = new Date(Date.now() + minutes * 60_000).toISOString();
  const opaqueSessionId = mintOpaqueToken();
  const csrfToken = mintOpaqueToken();
  writeSession({ opaqueSessionId, csrfToken, userId, expiresAt, accessMode });
  return envelope({ user, expiresAt, csrfToken });
}

function enqueueMessage(
  db: DB,
  message: {
    to: string;
    kind: "email_verification" | "password_reset";
    href: string;
    expiresAt: string;
  },
): void {
  db.devOutbox.push({ id: uid(), createdAt: new Date().toISOString(), ...message });
}

function tokenHref(path: string, token: string): string {
  return `${path}?token=${encodeURIComponent(token)}`;
}

async function makePkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const bytes = new Uint8Array(digest);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Find the userId whose one-time verification token matches the given
 *  opaque value AND whose expiry is still in the future. Expired
 *  entries are pruned on the way out so the same value can never be
 *  redeemed twice via a stale record. Returns undefined when unknown,
 *  already consumed, or past the 24h TTL. */
function findUserIdByVerificationToken(token: string): string | undefined {
  const now = Date.now();
  const db = getDB();
  for (const [userId, record] of Object.entries(db.emailVerificationTokens)) {
    if (record.token !== token) continue;
    const expiresAtMs = new Date(record.expiresAt).getTime();
    if (Number.isNaN(expiresAtMs) || expiresAtMs <= now) {
      mutate((d) => {
        delete d.emailVerificationTokens[userId];
      });
      return undefined;
    }
    return userId;
  }
  return undefined;
}

export const authApi = {
  async register(input: { name: string; email: string; password: string; referralCode?: string }) {
    await wait(500);
    const db = getDB();
    // Signup gate: reject before touching any table when the admin closed
    // registration. No user, subscription, referral, or preferences are
    // created on this path.
    if (!db.securitySettings.signupEnabled) {
      throw new ApiError("FORBIDDEN", "التسجيل مغلق حاليًا");
    }
    const email = input.email.trim().toLowerCase();
    if (typeof input.password !== "string" || input.password.length < 6) {
      throw new ApiError("VALIDATION", "كلمة المرور قصيرة جدًا", undefined, {
        password: "يجب ألا تقل كلمة المرور عن 6 أحرف",
      });
    }
    if (db.users.find((u) => u.email === email)) {
      throw new ApiError("CONFLICT", "البريد مسجّل مسبقًا", undefined, { email: "مستخدم" });
    }
    const user: User = {
      id: uid(),
      email,
      name: input.name.trim(),
      role: "user",
      createdAt: new Date().toISOString(),
      // The email-verification policy decides whether new accounts start
      // verified. Registration still creates a session so the verification
      // page can act when the account starts unverified.
      emailVerified: !db.securitySettings.emailVerificationRequired,
      status: "active",
      subscriptionTier: "free",
      googleConnected: false,
      referralCode: makeReferralCode(email),
    };
    // When the policy requires verification, mint an independent one-time
    // token that the emailed-link flow can later redeem without an active
    // session. Stored only in the mock DB; never exposed via the Session.
    // The token carries a 24h expiry; verifyEmail rejects anything older.
    const verificationTokenRecord = !user.emailVerified
      ? {
          token: mintOpaqueToken(),
          expiresAt: new Date(Date.now() + EMAIL_VERIFICATION_TTL_MS).toISOString(),
        }
      : null;
    mutate((d) => {
      d.users.push(user);
      d.passwords[user.id] = input.password;
      d.subscriptions.push({
        id: uid(),
        userId: user.id,
        status: "free",
        priceSar: 0,
        monthlyCredits: 0,
      });
      // New accounts inherit the admin-configured notification defaults
      // (lead days included); fall back to the documented defaults until an
      // admin saves their own.
      const adminDefaults = d.notificationPrefs["admin-default"] ?? DEFAULT_NOTIFICATION_PREFS;
      d.notificationPrefs[user.id] = { ...adminDefaults };
      if (verificationTokenRecord) {
        d.emailVerificationTokens[user.id] = verificationTokenRecord;
        enqueueMessage(d, {
          to: email,
          kind: "email_verification",
          href: tokenHref("/auth/verify", verificationTokenRecord.token),
          expiresAt: verificationTokenRecord.expiresAt,
        });
      }
      const code = input.referralCode?.trim();
      if (code) {
        const referrer = d.users.find((u) => u.referralCode === code && u.id !== user.id);
        if (referrer) {
          user.referredBy = referrer.id;
          const now = new Date().toISOString();
          d.referrals.push({
            id: uid(),
            referrerId: referrer.id,
            inviteeId: user.id,
            code,
            status: "pending",
            signupRewardPaid: false,
            subscriptionRewardPaid: false,
            createdAt: now,
          });
          if (d.referralConfig.enabled && d.referralConfig.inviteeSignupCredits > 0) {
            const credits = d.referralConfig.inviteeSignupCredits;
            const referral = d.referrals[d.referrals.length - 1];
            referral.signupRewardPaid = true;
            // The entry opens on the invitee's effective pre-grant total
            // (free daily included — never 0) and closes on the resulting
            // balance. The user and their subscription are already in the
            // draft, so this reflects the true starting balance.
            const balanceBefore = totalAvailableCredits(user.id);
            d.ledger.push({
              id: uid(),
              userId: user.id,
              createdAt: now,
              reason: "referral_signup",
              amount: credits,
              source: "referral",
              balanceBefore,
              balanceAfter: balanceBefore + credits,
              status: "consumed",
              note: `reward:${referral.id}`,
            });
          }
        }
      }
    });
    return authApi.login({ email, password: input.password });
  },

  async login(input: { email: string; password: string }): Promise<ApiEnvelope<Session>> {
    await wait(400);
    const email = input.email.trim().toLowerCase();
    const db = getDB();
    const user = db.users.find((u) => u.email === email);
    const expected = user ? (db.passwords[user.id] ?? DEMO_PASSWORD) : undefined;

    // Wrong credentials (unknown email or bad password) increment the
    // normalized-email counter. The increment is persisted before the error
    // is thrown so throttling survives reloads, and the same counter serves
    // unknown emails to avoid user enumeration. Correct credentials clear
    // the counter and always remain allowed — the demo can never
    // permanently lock out a legitimate user.
    if (!user || input.password !== expected) {
      const attempts = mutate((d) => {
        d.loginAttempts[email] = (d.loginAttempts[email] ?? 0) + 1;
        return d.loginAttempts[email];
      });
      if (attempts >= Math.max(1, db.securitySettings.maxLoginAttempts)) {
        throw new ApiError("RATE_LIMITED", "محاولات دخول كثيرة، انتظر قليلًا");
      }
      throw new ApiError("UNAUTHORIZED", "بيانات الدخول غير صحيحة");
    }

    mutate((d) => {
      delete d.loginAttempts[email];
    });
    if (user.status === "suspended") {
      issueSession(user.id, "account_status");
      throw new ApiError("ACCOUNT_SUSPENDED", "الحساب موقوف");
    }
    if (user.status === "pending_deletion") {
      issueSession(user.id, "account_recovery");
      throw new ApiError("PENDING_DELETION", "حسابك بانتظار الحذف");
    }
    // With the verification policy disabled, a legacy unverified account is
    // normalized on login so the disabled setting never creates a gate.
    if (!db.securitySettings.emailVerificationRequired && !user.emailVerified) {
      mutate((d) => {
        const u = d.users.find((x) => x.id === user.id);
        if (u) u.emailVerified = true;
      });
    }
    return issueSession(user.id);
  },

  async beginGoogleOAuth(): Promise<ApiEnvelope<{ authorizationUrl: string }>> {
    await wait(180);
    const state = newAuthToken();
    const codeVerifier = newAuthToken();
    const transaction: GoogleOAuthTransaction = {
      state,
      nonce: newAuthToken(),
      codeVerifier,
      codeChallenge: await makePkceChallenge(codeVerifier),
      codeChallengeMethod: "S256",
      expectedCode: newAuthToken(),
      expiresAt: new Date(Date.now() + GOOGLE_OAUTH_TTL_MS).toISOString(),
      userId: "user-paid",
    };
    mutate((d) => {
      d.googleOAuthTransactions[state] = transaction;
    });
    const authorizationUrl = `/auth/google/callback?code=${encodeURIComponent(transaction.expectedCode)}&state=${encodeURIComponent(state)}`;
    return envelope({ authorizationUrl });
  },

  async completeGoogleOAuth(input: { code: string; state: string }): Promise<ApiEnvelope<Session>> {
    await wait(220);
    if (typeof input?.code !== "string" || typeof input?.state !== "string") {
      throw new ApiError("TOKEN_INVALID", "طلب التفويض غير صالح");
    }
    const transaction = getDB().googleOAuthTransactions[input.state];
    if (!transaction || transaction.expectedCode !== input.code) {
      throw new ApiError("TOKEN_INVALID", "طلب التفويض غير صالح");
    }
    if (new Date(transaction.expiresAt).getTime() <= Date.now()) {
      mutate((d) => {
        delete d.googleOAuthTransactions[input.state];
      });
      throw new ApiError("TOKEN_INVALID", "طلب التفويض غير صالح");
    }
    mutate((d) => {
      delete d.googleOAuthTransactions[input.state];
      const user = d.users.find((candidate) => candidate.id === transaction.userId);
      if (user) user.googleConnected = true;
    });
    return issueSession(transaction.userId);
  },

  async logout(): Promise<void> {
    await wait(120);
    writeSession(null);
  },

  async me(): Promise<ApiEnvelope<Session | null>> {
    await wait(80);
    const s = readSession();
    if (!s) return envelope(null);
    const db = getDB();
    let user = db.users.find((u) => u.id === s.userId);
    if (!user) return envelope(null);
    if (new Date(s.expiresAt).getTime() < Date.now()) {
      writeSession(null);
      throw new ApiError("SESSION_EXPIRED", "انتهت الجلسة");
    }
    // A newly disabled verification policy must lift the gate for an
    // existing unverified session immediately — guards read through me(),
    // so no logout/login round-trip is needed. While the policy is enabled,
    // me() never auto-verifies.
    if (!db.securitySettings.emailVerificationRequired && !user.emailVerified) {
      mutate((d) => {
        const u = d.users.find((x) => x.id === s.userId);
        if (u) u.emailVerified = true;
      });
      user = getDB().users.find((u) => u.id === s.userId) ?? user;
    }
    return envelope({ user, expiresAt: s.expiresAt, csrfToken: s.csrfToken });
  },

  async resendVerificationEmail(): Promise<void> {
    await wait(260);
    const session = readSession();
    if (!session) throw new ApiError("UNAUTHORIZED", "يلزم تسجيل الدخول");
    if (session.accessMode !== "full") {
      throw new ApiError("FORBIDDEN", "لا يمكن تنفيذ هذا الإجراء من هذه الجلسة");
    }
    const user = getDB().users.find((candidate) => candidate.id === session.userId);
    if (!user) throw new ApiError("UNAUTHORIZED", "الجلسة غير صالحة");
    if (user.status !== "active") throw new ApiError("FORBIDDEN", "الحساب غير متاح");
    if (user.emailVerified) throw new ApiError("CONFLICT", "البريد موثّق مسبقًا");

    const token = mintOpaqueToken();
    const expiresAt = new Date(Date.now() + EMAIL_VERIFICATION_TTL_MS).toISOString();
    mutate((d) => {
      d.emailVerificationTokens[user.id] = { token, expiresAt };
      enqueueMessage(d, {
        to: user.email,
        kind: "email_verification",
        href: tokenHref("/auth/verify", token),
        expiresAt,
      });
    });
  },
  /**
   * Request a password-reset link for the supplied email. The public
   * response is always `{ sent: true, email }` — including for unknown
   * emails — so the endpoint cannot be used to enumerate accounts.
   *
   * For a known email a fresh one-time token is minted/rotated and
   * persisted in `passwordResetTokens` (30-minute TTL, 128-bit
   * entropy). Unknown emails skip the token mint; the response shape
   * is identical so no caller can observe the difference.
   */
  async requestPasswordReset(email: string): Promise<ApiEnvelope<{ sent: true; email: string }>> {
    await wait(400);
    const normalized = email.trim().toLowerCase();
    const db = getDB();
    const user = db.users.find((u) => u.email === normalized);
    if (user) {
      // Mint a fresh 128-bit token. Existing outstanding tokens for the
      // same user are rotated out so a single link is the only thing
      // that can ever authorize the next reset.
      const token = newAuthToken();
      const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS).toISOString();
      mutate((d) => {
        for (const [existingToken, record] of Object.entries(d.passwordResetTokens)) {
          if (record.userId === user.id) {
            delete d.passwordResetTokens[existingToken];
          }
        }
        d.passwordResetTokens[token] = {
          userId: user.id,
          email: normalized,
          expiresAt,
        };
        enqueueMessage(d, {
          to: normalized,
          kind: "password_reset",
          href: tokenHref("/auth/reset", token),
          expiresAt,
        });
      });
    }
    return envelope({ sent: true, email: normalized });
  },

  /**
   * Consume a password-reset token and apply the new password to the
   * bound user. OpenAPI contract is 204 No Content.
   *
   * Validation: the token must exist, must not be expired, and must
   * not have been consumed already. Any of those three cases raises
   * `TOKEN_INVALID` with no token details in the message or details
   * payload. The current mock session is invalidated when it belongs
   * to the bound user so the caller is forced to re-authenticate.
   *
   * This method works without any active session — a user who is
   * locked out can paste a fresh link in any browser.
   */
  async resetPassword(token: string, password: string): Promise<void> {
    await wait(400);
    if (typeof token !== "string" || token.length === 0) {
      throw new ApiError("TOKEN_INVALID", "الرابط غير صالح أو منتهي الصلاحية");
    }
    if (typeof password !== "string" || password.length < 6) {
      throw new ApiError("VALIDATION", "كلمة المرور قصيرة جدًا", undefined, {
        password: "يجب ألا تقل كلمة المرور عن 6 أحرف",
      });
    }
    const db = getDB();
    const record = db.passwordResetTokens[token];
    if (!record) {
      throw new ApiError("TOKEN_INVALID", "الرابط غير صالح أو منتهي الصلاحية");
    }
    const expiresAtMs = new Date(record.expiresAt).getTime();
    if (Number.isNaN(expiresAtMs) || expiresAtMs <= Date.now()) {
      mutate((d) => {
        delete d.passwordResetTokens[token];
      });
      throw new ApiError("TOKEN_INVALID", "الرابط غير صالح أو منتهي الصلاحية");
    }
    mutate((d) => {
      d.passwords[record.userId] = password;
      delete d.passwordResetTokens[token];
    });
    // If the caller happens to have a session for the bound user,
    // invalidate it so the next request must re-authenticate with
    // the new password.
    const current = readSession();
    if (current && current.userId === record.userId) {
      writeSession(null);
    }
  },

  /**
   * Public, sessionless email-link verification. Resolves the user by the
   * supplied one-time opaque token from the mock DB. On success the token
   * is consumed and the account is marked verified. Unknown / consumed
   * / expired tokens return TOKEN_INVALID without leaking token details.
   *
   * The OpenAPI contract is 204 No Content: the mock resolves with no
   * value and never returns an envelope. Callers must not depend on
   * the resolved value.
   */
  async verifyEmail(token: string): Promise<void> {
    await wait(300);
    if (typeof token !== "string" || token.length === 0) {
      throw new ApiError("TOKEN_INVALID", "الرابط غير صالح أو منتهي الصلاحية");
    }
    const userId = findUserIdByVerificationToken(token);
    if (!userId) {
      throw new ApiError("TOKEN_INVALID", "الرابط غير صالح أو منتهي الصلاحية");
    }
    const user = getDB().users.find((u) => u.id === userId);
    if (!user) {
      // Stale token — clear it so a future valid token for the same user
      // (re-issued) never collides with this orphan entry.
      mutate((d) => {
        delete d.emailVerificationTokens[userId];
      });
      throw new ApiError("NOT_FOUND", "المستخدم غير موجود");
    }
    mutate((d) => {
      delete d.emailVerificationTokens[userId];
      const u = d.users.find((x) => x.id === userId);
      if (u) u.emailVerified = true;
    });
  },
};
