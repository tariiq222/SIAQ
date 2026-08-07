import { beforeEach, describe, expect, it } from "vitest";
import { accountApi } from "./api";
import { authApi } from "./api";
import { getDB, readSession, resetDB, writeSession } from "./store";

async function loginAs(email: string) {
  await authApi.login({ email, password: "demo1234" });
}

describe("account deletion lifecycle", () => {
  beforeEach(() => {
    resetDB();
    writeSession(null);
  });

  it("requires a full session and derives the subject from that session", async () => {
    await expect(accountApi.requestDeletion()).rejects.toMatchObject({ code: "UNAUTHORIZED" });

    await loginAs("paid@siyaq.sa");
    const result = await accountApi.requestDeletion();
    const scheduledAt = new Date(result.data.deletionScheduledAt ?? 0).getTime();
    const days = (scheduledAt - Date.now()) / 86_400_000;

    expect(result.data.id).toBe("user-paid");
    expect(result.data.status).toBe("pending_deletion");
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThanOrEqual(30);
  });

  it("restores a pending account, rotates the restricted session, and preserves its data", async () => {
    await loginAs("paid@siyaq.sa");
    await accountApi.requestDeletion();
    const restrictedSession = readSession();
    expect(restrictedSession?.accessMode).toBe("full");

    // A pending-deletion login receives a recovery session before reporting its status.
    writeSession(null);
    await expect(loginAs("paid@siyaq.sa")).rejects.toMatchObject({ code: "PENDING_DELETION" });
    const recoverySession = readSession();
    expect(recoverySession?.accessMode).toBe("account_recovery");
    expect(recoverySession?.userId).toBe("user-paid");

    const result = await accountApi.cancelDeletion();
    const rotated = readSession();
    expect(result.data.status).toBe("active");
    expect(result.data.deletionScheduledAt).toBeUndefined();
    expect(rotated?.accessMode).toBe("full");
    expect(rotated?.opaqueSessionId).not.toBe(recoverySession?.opaqueSessionId);
    expect(rotated?.csrfToken).not.toBe(recoverySession?.csrfToken);
    expect(rotated?.expiresAt).not.toBe(recoverySession?.expiresAt);
    expect((await authApi.me()).data?.user.status).toBe("active");
    expect(getDB().presentations.some((presentation) => presentation.userId === "user-paid")).toBe(
      true,
    );
  });

  it("rejects account-status sessions from cancelling a suspended account", async () => {
    await expect(loginAs("suspended@siyaq.sa")).rejects.toMatchObject({
      code: "ACCOUNT_SUSPENDED",
    });
    expect(readSession()?.accessMode).toBe("account_status");
    await expect(accountApi.cancelDeletion()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(getDB().users.find((user) => user.id === "user-suspended")?.status).toBe("suspended");
  });
});

describe("getDeletionSummary", () => {
  beforeEach(() => {
    resetDB();
    writeSession(null);
  });

  it("returns the seeded user, remaining time, and content counts for pending_deletion", async () => {
    await expect(accountApi.getDeletionSummary()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(loginAs("deletion@siyaq.sa")).rejects.toMatchObject({ code: "PENDING_DELETION" });

    const result = await accountApi.getDeletionSummary();
    expect(result.data.user.email).toBe("deletion@siyaq.sa");
    expect(result.data.user.status).toBe("pending_deletion");
    expect(result.data.scheduledAt).toBeTruthy();
    expect(result.data.msRemaining).toBeGreaterThan(6 * 86_400_000);
    expect(result.data.msRemaining).toBeLessThan(8 * 86_400_000);
    expect(result.data.contents.presentations).toBe(2);
    expect(result.data.contents.slides).toBe(8);
    expect(result.data.contents.identities).toBe(1);
    expect(result.data.contents.hasActiveSubscription).toBe(true);
    expect(result.data.contents.subscriptionTier).toBe("paid");
    expect(result.data.contents.pendingTickets).toBe(0);
  });

  it("allows an active full session to read only its own summary", async () => {
    await loginAs("unverified@siyaq.sa");
    const result = await accountApi.getDeletionSummary();
    expect(result.data.user.status).toBe("active");
    expect(result.data.scheduledAt).toBeNull();
    expect(result.data.msRemaining).toBe(0);
  });

  it("returns zero remaining time when the scheduled deletion has already passed", async () => {
    await loginAs("paid@siyaq.sa");
    const user = getDB().users.find((u) => u.id === "user-paid");
    if (!user) throw new Error("seed user missing");
    user.status = "pending_deletion";
    user.deletionScheduledAt = new Date(Date.now() - 60_000).toISOString();
    writeSession({ ...readSession()!, accessMode: "account_recovery" });

    const result = await accountApi.getDeletionSummary();
    expect(result.data.msRemaining).toBe(0);
    expect(result.data.scheduledAt).toBeTruthy();
  });
});
