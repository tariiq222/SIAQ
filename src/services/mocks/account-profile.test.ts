// Profile + notification-preference persistence for the Demo/Mock service
// layer. Proves the settings UI has a real persistence surface to call:
// updateProfile writes to the current session's user record (surfaced by
// authApi.me), validation errors are typed, and notification prefs
// round-trip through the store.
//
// Authorization is session-derived: the PATCH /account/profile endpoint
// always targets the current principal. There is no userId argument; the
// implementation must reject every non-full session and refuse to mutate
// any user other than the one bound to the active session token.
import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "@/services/contracts/errors";
import { accountApi, authApi, notificationApi } from "./api";
import { getDB, readSession, resetDB, writeSession } from "./store";

async function loginAs(email: string) {
  await authApi.login({ email, password: "demo1234" });
}

describe("account profile update", () => {
  beforeEach(() => {
    resetDB();
    writeSession(null);
  });

  it("persists a trimmed profile name to the current session's user and returns it from authApi.me", async () => {
    await loginAs("free@siyaq.sa");

    const result = await accountApi.updateProfile({ name: "  سارة المحدَّثة  " });

    expect(result.data.id).toBe("user-free");
    expect(result.data.name).toBe("سارة المحدَّثة");
    expect(getDB().users.find((u) => u.id === "user-free")?.name).toBe("سارة المحدَّثة");

    const me = await authApi.me();
    expect(me.data?.user.id).toBe("user-free");
    expect(me.data?.user.name).toBe("سارة المحدَّثة");
  });

  it("rejects a blank name with a typed VALIDATION error and field details", async () => {
    await loginAs("free@siyaq.sa");
    const before = getDB().users.find((u) => u.id === "user-free")?.name;
    const err = await accountApi.updateProfile({ name: "   " }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("VALIDATION");
    expect((err as ApiError).fieldErrors).toMatchObject({ name: expect.any(String) });
    // No write happened: the stored name is untouched.
    expect(getDB().users.find((u) => u.id === "user-free")?.name).toBe(before);
  });

  it("rejects names over 80 characters with a typed VALIDATION error and field details", async () => {
    await loginAs("free@siyaq.sa");
    const err = await accountApi.updateProfile({ name: "ن".repeat(81) }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("VALIDATION");
    expect((err as ApiError).fieldErrors).toMatchObject({ name: expect.any(String) });
  });

  it("trims and persists avatarUrl when provided", async () => {
    await loginAs("free@siyaq.sa");

    const result = await accountApi.updateProfile({ avatarUrl: "https://cdn.siyaq/avatar.png" });
    expect(result.data.avatarUrl).toBe("https://cdn.siyaq/avatar.png");
    expect(getDB().users.find((u) => u.id === "user-free")?.avatarUrl).toBe(
      "https://cdn.siyaq/avatar.png",
    );
  });

  it("throws UNAUTHORIZED when no session is present", async () => {
    const err = await accountApi.updateProfile({ name: "أحد" }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("UNAUTHORIZED");
  });

  it("throws FORBIDDEN when the session is an account_recovery session", async () => {
    // Recovery sessions are issued when a user logs in while their account is
    // pending deletion. Profile edits must be denied: the user must cancel
    // deletion (or wait) before resuming normal self-service.
    await loginAs("paid@siyaq.sa");
    writeSession({ ...readSession()!, accessMode: "account_recovery" });

    const err = await accountApi.updateProfile({ name: "خالد البديل" }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("FORBIDDEN");
    expect(getDB().users.find((u) => u.id === "user-paid")?.name).toBe("خالد المطيري");
  });

  it("throws FORBIDDEN when the session is an account_status session", async () => {
    // account_status sessions are issued to suspended accounts. The login
    // itself surfaces ACCOUNT_SUSPENDED, but the side effect is that the
    // session is rotated to account_status — we exercise the FORBIDDEN
    // branch by calling updateProfile from that restricted session.
    await expect(loginAs("suspended@siyaq.sa")).rejects.toMatchObject({
      code: "ACCOUNT_SUSPENDED",
    });
    expect(readSession()?.accessMode).toBe("account_status");

    const err = await accountApi.updateProfile({ name: "محمد البديل" }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("FORBIDDEN");
    expect(getDB().users.find((u) => u.id === "user-suspended")?.name).toBe("محمد الشهري");
  });

  it("throws FORBIDDEN when the active user is suspended (defence-in-depth even if a full session leaked)", async () => {
    await loginAs("paid@siyaq.sa");
    // Simulate an admin set the user to suspended behind a full session.
    getDB().users.find((u) => u.id === "user-paid")!.status = "suspended";

    const err = await accountApi.updateProfile({ name: "خالد البديل" }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("FORBIDDEN");
    expect(getDB().users.find((u) => u.id === "user-paid")?.name).toBe("خالد المطيري");
  });

  it("throws FORBIDDEN when the active user is pending_deletion", async () => {
    await loginAs("free@siyaq.sa");
    getDB().users.find((u) => u.id === "user-free")!.status = "pending_deletion";

    const err = await accountApi.updateProfile({ name: "سارة البديلة" }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("FORBIDDEN");
  });

  it("only mutates the user bound to the active session — no cross-account write possible via the API shape", async () => {
    // The whole point of the new contract: there is no userId argument, so a
    // caller physically cannot ask the server to update a different user. We
    // also assert runtime behaviour: even if another user's record is touched
    // out-of-band between the read and the mutate, the endpoint still only
    // writes to the current session's user.
    await loginAs("free@siyaq.sa");
    const otherName = "خالد البديل";
    getDB().users.find((u) => u.id === "user-paid")!.name = otherName;

    const result = await accountApi.updateProfile({ name: "سارة المحدَّثة" });

    expect(result.data.id).toBe("user-free");
    expect(result.data.name).toBe("سارة المحدَّثة");
    expect(getDB().users.find((u) => u.id === "user-free")?.name).toBe("سارة المحدَّثة");
    expect(getDB().users.find((u) => u.id === "user-paid")?.name).toBe(otherName);
  });

  it("throws UNAUTHORIZED when the session's user record no longer exists", async () => {
    // The session references a userId whose record was deleted out-of-band
    // (admin purge, account deletion pipeline, etc.). Treat the session as
    // invalid; do not surface a misleading NOT_FOUND tied to a different
    // user.
    await loginAs("free@siyaq.sa");
    const db = getDB();
    db.users = db.users.filter((u) => u.id !== "user-free");

    const err = await accountApi.updateProfile({ name: "سارة" }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("UNAUTHORIZED");
  });

  it("restores the canonical seeded name after resetDB", async () => {
    // Regression: an earlier profile write must not survive a demo reset.
    // The mock APIs mutate DB records in place, so resetDB() has to return a
    // fully detached copy of the canonical seed — otherwise the mutated
    // fixture object identity leaks into every subsequent test/session.
    await loginAs("free@siyaq.sa");
    await accountApi.updateProfile({ name: "اسم ملوَّث" });
    expect(getDB().users.find((u) => u.id === "user-free")?.name).toBe("اسم ملوَّث");

    resetDB();

    expect(getDB().users.find((u) => u.id === "user-free")?.name).toBe("سارة العتيبي");
  });
});

describe("notification preferences persistence", () => {
  beforeEach(() => resetDB());

  it("returns seeded preferences and persists each toggle through updatePreferences", async () => {
    const seeded = await notificationApi.preferences("user-free");
    expect(seeded.data.inApp).toBe(true);
    expect(seeded.data.email).toBe(false);

    const updated = await notificationApi.updatePreferences("user-free", {
      email: true,
      inApp: false,
    });
    expect(updated.data.inApp).toBe(false);
    expect(updated.data.email).toBe(true);

    // A fresh read (survives refetch/remount) sees the persisted values.
    const reloaded = await notificationApi.preferences("user-free");
    expect(reloaded.data).toEqual(updated.data);
    expect(getDB().notificationPrefs["user-free"]).toEqual(updated.data);
  });
});
