import { ApiError } from "@/services/contracts/errors";
import type { ApiEnvelope, User } from "@/services/contracts/types";
import type { AccountApi, DeletionSummary } from "@/services/registry";
import { newAuthToken } from "@/lib/ids";
import { getDB, mutate, readSession, writeSession } from "./../store";
import { envelope, wait } from "./../latency";

const ACTIVE_SUB_STATUSES = new Set(["active", "free", "past_due"] as const);
const OPEN_TICKET_STATUS_KEYS = new Set(["new", "in_review", "waiting_user"] as const);

type AccessMode = "full" | "account_recovery" | "account_status";

function requireSession(allowedModes: readonly AccessMode[]): {
  session: NonNullable<ReturnType<typeof readSession>>;
  user: User;
} {
  const session = readSession();
  if (!session) throw new ApiError("UNAUTHORIZED", "يلزم تسجيل الدخول");
  const expiresAtMs = new Date(session.expiresAt).getTime();
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
    throw new ApiError("UNAUTHORIZED", "الجلسة غير صالحة");
  }
  if (!allowedModes.includes(session.accessMode)) {
    throw new ApiError("FORBIDDEN", "لا يمكن تنفيذ هذا الإجراء من هذه الجلسة");
  }
  const user = getDB().users.find((candidate) => candidate.id === session.userId);
  if (!user) throw new ApiError("UNAUTHORIZED", "الجلسة غير صالحة");
  return { session, user };
}

function rotateToFullSession(userId: string): void {
  const db = getDB();
  const minutes = Math.max(1, db.securitySettings.sessionTimeoutMinutes);
  writeSession({
    opaqueSessionId: newAuthToken(),
    csrfToken: newAuthToken(),
    userId,
    expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
    accessMode: "full",
  });
}

function deletionSummary(user: User): DeletionSummary {
  const db = getDB();
  const ownedPresentations = db.presentations.filter(
    (presentation) => presentation.userId === user.id,
  );
  const slideCount = ownedPresentations.reduce(
    (count, presentation) => count + presentation.slides.length,
    0,
  );
  const identityCount = db.identities.filter((identity) => identity.userId === user.id).length;
  const activeSub = db.subscriptions.find(
    (subscription) =>
      subscription.userId === user.id && ACTIVE_SUB_STATUSES.has(subscription.status as never),
  );
  const pendingTickets = db.tickets.filter(
    (ticket) => ticket.userId === user.id && OPEN_TICKET_STATUS_KEYS.has(ticket.statusKey as never),
  ).length;
  const msRemaining =
    user.status === "pending_deletion" && user.deletionScheduledAt
      ? Math.max(0, new Date(user.deletionScheduledAt).getTime() - Date.now())
      : 0;

  return {
    user,
    scheduledAt: user.deletionScheduledAt ?? null,
    msRemaining,
    contents: {
      presentations: ownedPresentations.length,
      slides: slideCount,
      identities: identityCount,
      hasActiveSubscription: Boolean(activeSub),
      subscriptionTier: activeSub ? user.subscriptionTier : null,
      pendingTickets,
    },
  };
}

export const accountApi: AccountApi = {
  async requestDeletion(): Promise<ApiEnvelope<User>> {
    await wait(250);
    const { user } = requireSession(["full"]);
    if (user.status === "suspended") throw new ApiError("FORBIDDEN", "الحساب موقوف");
    if (user.status === "pending_deletion") throw new ApiError("CONFLICT", "الحذف مجدول مسبقًا");
    if (user.status !== "active") throw new ApiError("FORBIDDEN", "الحساب غير متاح");

    const scheduledAt = new Date(Date.now() + 30 * 86_400_000).toISOString();
    return envelope(
      mutate((db) => {
        const current = db.users.find((candidate) => candidate.id === user.id);
        if (!current) throw new ApiError("UNAUTHORIZED", "الجلسة غير صالحة");
        current.status = "pending_deletion";
        current.deletionScheduledAt = scheduledAt;
        return current;
      }),
    );
  },

  async cancelDeletion(): Promise<ApiEnvelope<User>> {
    await wait(200);
    const { session, user } = requireSession(["full", "account_recovery"]);
    if (session.accessMode === "account_status" || user.status === "suspended") {
      throw new ApiError("FORBIDDEN", "لا يمكن إلغاء حذف هذا الحساب");
    }
    if (user.status !== "pending_deletion") {
      throw new ApiError("CONFLICT", "لا يوجد حذف مجدول");
    }

    const restored = mutate((db) => {
      const current = db.users.find((candidate) => candidate.id === user.id);
      if (!current) throw new ApiError("UNAUTHORIZED", "الجلسة غير صالحة");
      current.status = "active";
      delete current.deletionScheduledAt;
      return current;
    });
    // The recovery session is deliberately replaced, not upgraded in place:
    // both the opaque id and CSRF token rotate before normal app access resumes.
    rotateToFullSession(restored.id);
    return envelope(restored);
  },

  async getDeletionSummary(): Promise<ApiEnvelope<DeletionSummary>> {
    await wait(150);
    const { user } = requireSession(["full", "account_recovery", "account_status"]);
    return envelope(deletionSummary(user));
  },

  async updateProfile(
    patch: Partial<Pick<User, "name" | "avatarUrl">>,
  ): Promise<ApiEnvelope<User>> {
    await wait(200);
    // The subject is always the current principal: there is no userId
    // argument on the public contract, so the caller physically cannot ask
    // the endpoint to update someone else. requireSession enforces a `full`
    // access mode (any restricted session is FORBIDDEN) and re-checks the
    // session-bound user record still exists.
    const { user } = requireSession(["full"]);
    if (user.status !== "active") {
      throw new ApiError("FORBIDDEN", "الحساب غير متاح");
    }

    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (!name)
        throw new ApiError("VALIDATION", "الاسم مطلوب", undefined, { name: "أدخل اسمًا صحيحًا" });
      if (name.length > 80)
        throw new ApiError("VALIDATION", "الاسم طويل جدًا", undefined, {
          name: "يجب ألا يتجاوز الاسم 80 حرفًا",
        });
    }

    return envelope(
      mutate((d) => {
        // Re-resolve inside the mutate so the same record identity is used
        // for the read+write pair; the session's user is the only subject
        // that may be touched, regardless of which userId the call would
        // have carried under the old contract.
        const target = d.users.find((x) => x.id === user.id);
        if (!target) throw new ApiError("UNAUTHORIZED", "الجلسة غير صالحة");
        if (patch.name !== undefined) target.name = patch.name.trim();
        if (patch.avatarUrl !== undefined) target.avatarUrl = patch.avatarUrl;
        return target;
      }),
    );
  },
};
