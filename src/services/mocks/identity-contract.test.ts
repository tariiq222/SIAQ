import { beforeEach, describe, expect, it } from "vitest";
import { identityApi } from "./api/identity";
import { getDB, mutate, resetDB, writeSession } from "./store";
import type { SourceFile, VisualIdentity } from "@/services/contracts/types";

type AnalysisJob = {
  identityId: string;
  status: "queued" | "running" | "succeeded" | "failed";
  progress: number;
  message?: string;
  updatedAt?: string;
};

type IdentityTestApi = {
  list(): Promise<{ data: VisualIdentity[] }>;
  get(id: string): Promise<{ data: VisualIdentity }>;
  create(input: {
    method: VisualIdentity["sourceMethod"];
    name?: string;
    url?: string;
  }): Promise<{ data: VisualIdentity }>;
  getAnalysisJob(id: string): Promise<{ data: AnalysisJob }>;
  listSources(id: string): Promise<{ data: SourceFile[] }>;
  uploadSource(
    id: string,
    input: { file: File; kind?: "logo" | "brand_guide" | "other"; idempotencyKey: string },
  ): Promise<{ data: SourceFile }>;
  deleteSource(id: string, fileId: string): Promise<void>;
  update(id: string, patch: Record<string, unknown>): Promise<{ data: VisualIdentity }>;
  setDefault(id: string): Promise<{ data: VisualIdentity }>;
  duplicate(id: string): Promise<{ data: VisualIdentity }>;
  archive(id: string): Promise<{ data: { ok: true } }>;
  remove(id: string): Promise<void>;
};

// Keep the RED test runnable against the pre-freeze implementation while the
// implementation migrates to the exact session-derived interface.
const api = identityApi as unknown as IdentityTestApi;

function sessionFor(
  userId: string,
  accessMode: "full" | "account_recovery" | "account_status" = "full",
) {
  writeSession({
    opaqueSessionId: `session-${userId}`,
    csrfToken: `csrf-${userId}`,
    userId,
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    accessMode,
  });
}

function file(name = "logo.png", type = "image/png", size = 12): File {
  const value = new File(["fixture"], name, { type });
  Object.defineProperty(value, "size", { configurable: true, value: size });
  return value;
}

async function expectCode(operation: Promise<unknown>, code: string) {
  await expect(operation).rejects.toMatchObject({ code });
}

async function createOwnedIdentity(userId = "user-paid") {
  sessionFor(userId);
  return (await api.create({ method: "pdf", name: "اختبار الهوية" })).data;
}

describe("IdentityApi frozen session and ownership contract", () => {
  beforeEach(() => {
    resetDB();
    writeSession(null);
  });

  describe("session authorization", () => {
    it("requires an active full session for every identity operation", async () => {
      await expectCode(api.list(), "UNAUTHORIZED");

      sessionFor("user-paid", "account_recovery");
      await expectCode(api.list(), "FORBIDDEN");

      sessionFor("user-paid", "account_status");
      await expectCode(api.list(), "FORBIDDEN");

      sessionFor("user-paid");
      mutate((db) => {
        const user = db.users.find((candidate) => candidate.id === "user-paid");
        if (user) user.status = "suspended";
      });
      await expectCode(api.list(), "FORBIDDEN");
    });

    it("derives list results from the session principal rather than a caller userId", async () => {
      sessionFor("user-paid");
      const result = await api.list();

      expect(result.data.length).toBe(2);
      expect(result.data.every((identity) => identity.userId === "user-paid")).toBe(true);
    });
  });

  describe("ownership isolation", () => {
    it("returns NOT_FOUND for another user's identity and source resources", async () => {
      const owned = await createOwnedIdentity();
      const source = await api.uploadSource(owned.id, {
        file: file(),
        kind: "logo",
        idempotencyKey: "cross-user-source",
      });

      sessionFor("user-free");
      await expectCode(api.get(owned.id), "NOT_FOUND");
      await expectCode(api.getAnalysisJob(owned.id), "NOT_FOUND");
      await expectCode(api.listSources(owned.id), "NOT_FOUND");
      await expectCode(api.update(owned.id, { name: "لا" }), "NOT_FOUND");
      await expectCode(api.setDefault(owned.id), "NOT_FOUND");
      await expectCode(api.duplicate(owned.id), "NOT_FOUND");
      await expectCode(api.archive(owned.id), "NOT_FOUND");
      await expectCode(api.deleteSource(owned.id, source.data.id), "NOT_FOUND");
      await expectCode(api.remove(owned.id), "NOT_FOUND");
    });
  });

  describe("create and analysis", () => {
    it("validates a URL source, persists the current user/method/name, and queues a job", async () => {
      sessionFor("user-free");
      await expectCode(
        api.create({ method: "url", name: "رابط غير صالح", url: "not a url" }),
        "VALIDATION",
      );

      const result = await api.create({
        method: "url",
        name: "هوية الموقع",
        url: "https://example.com/brand",
      });
      const stored = getDB();
      const job = stored.identityAnalysisJobs[result.data.id];

      expect(result.data.userId).toBe("user-free");
      expect(result.data.name).toBe("هوية الموقع");
      expect(result.data.sourceMethod).toBe("url");
      expect((result.data as unknown as Record<string, unknown>).url).toBeUndefined();
      expect(job).toMatchObject({
        identityId: result.data.id,
        status: "queued",
        progress: 0,
      });
    });

    it("enforces the free identity quota using the session user", async () => {
      sessionFor("user-free");
      await api.create({ method: "pdf", name: "الأولى" });
      await expectCode(
        api.create({ method: "url", url: "https://example.com" }),
        "IDENTITY_LIMIT_REACHED",
      );
    });

    it("progresses analysis deterministically and materializes sample identity fields", async () => {
      const identity = await createOwnedIdentity();
      expect(getDB().identityAnalysisJobs[identity.id]?.status).toBe("queued");

      const running = await api.getAnalysisJob(identity.id);
      expect(running.data.status).toBe("running");
      expect(running.data.progress).toBeGreaterThan(0);

      const succeeded = await api.getAnalysisJob(identity.id);
      expect(succeeded.data.status).toBe("succeeded");
      expect(succeeded.data.progress).toBe(100);
      expect(getDB().identities.find((candidate) => candidate.id === identity.id)).toMatchObject({
        status: "review_required",
        primaryColors: expect.any(Array),
        tokens: expect.any(Object),
      });

      const stable = await api.getAnalysisJob(identity.id);
      expect(stable.data.status).toBe("succeeded");
      expect(stable.data.progress).toBe(100);
    });

    it("does not advance a failed job", async () => {
      const identity = await createOwnedIdentity();
      mutate((db) => {
        db.identityAnalysisJobs[identity.id] = {
          identityId: identity.id,
          status: "failed",
          progress: 35,
          message: "fixture failure",
          updatedAt: new Date().toISOString(),
        };
      });

      const result = await api.getAnalysisJob(identity.id);
      expect(result.data).toMatchObject({
        status: "failed",
        progress: 35,
        message: "fixture failure",
      });
    });
  });

  describe("source lifecycle", () => {
    it("validates idempotency, MIME, size, kind, and the five-file limit", async () => {
      const identity = await createOwnedIdentity();

      await expectCode(
        api.uploadSource(identity.id, { file: file(), idempotencyKey: "   " }),
        "VALIDATION",
      );
      await expectCode(
        api.uploadSource(identity.id, {
          file: file("notes.txt", "text/plain"),
          idempotencyKey: "unsupported",
        }),
        "UNSUPPORTED_MEDIA_TYPE",
      );
      await expectCode(
        api.uploadSource(identity.id, {
          file: file("large.png", "image/png", 25 * 1024 * 1024 + 1),
          idempotencyKey: "large",
        }),
        "FILE_TOO_LARGE",
      );
      await expectCode(
        api.uploadSource(identity.id, {
          file: file("logo.png", "image/png"),
          kind: "bad" as "other",
          idempotencyKey: "bad-kind",
        }),
        "VALIDATION",
      );

      const first = await api.uploadSource(identity.id, {
        file: file(),
        kind: "logo",
        idempotencyKey: "same-key",
      });
      const replay = await api.uploadSource(identity.id, {
        file: file("different.png"),
        idempotencyKey: "same-key",
      });
      expect(replay.data.id).toBe(first.data.id);
      expect((await api.listSources(identity.id)).data).toHaveLength(1);

      for (let index = 1; index < 5; index += 1) {
        await api.uploadSource(identity.id, {
          file: file(`brand-${index}.png`),
          idempotencyKey: `key-${index}`,
        });
      }
      expect((await api.listSources(identity.id)).data).toHaveLength(5);
      await expectCode(
        api.uploadSource(identity.id, { file: file("sixth.png"), idempotencyKey: "sixth" }),
        "CONFLICT",
      );

      expect(getDB().identities.find((candidate) => candidate.id === identity.id)?.status).toBe(
        "analyzing",
      );
      expect(getDB().identityAnalysisJobs[identity.id]?.status).toBe("queued");
    });

    it("deletes only the owned source, returns void, and does not refund credits", async () => {
      const identity = await createOwnedIdentity();
      const uploaded = await api.uploadSource(identity.id, {
        file: file(),
        idempotencyKey: "delete-me",
      });
      const ledgerBefore = getDB().ledger.length;

      const result = await api.deleteSource(identity.id, uploaded.data.id);

      expect(result).toBeUndefined();
      expect((await api.listSources(identity.id)).data).toEqual([]);
      expect(getDB().ledger.length).toBe(ledgerBefore);
      // The idempotency key is released with the deleted source.
      const replacement = await api.uploadSource(identity.id, {
        file: file("replacement.png"),
        idempotencyKey: "delete-me",
      });
      expect(replacement.data.id).not.toBe(uploaded.data.id);
    });
  });

  describe("mutation safety and cleanup", () => {
    it("does not allow runtime immutable fields to change through update", async () => {
      const identity = await createOwnedIdentity();
      const originalCreatedAt = identity.createdAt;

      const result = await api.update(identity.id, {
        name: "اسم جديد",
        id: "attacker-id",
        userId: "user-free",
        createdAt: "2000-01-01T00:00:00.000Z",
        updatedAt: "2000-01-01T00:00:00.000Z",
        isDefault: true,
      });

      expect(result.data.name).toBe("اسم جديد");
      expect(result.data.id).toBe(identity.id);
      expect(result.data.userId).toBe("user-paid");
      expect(result.data.createdAt).toBe(originalCreatedAt);
      expect(result.data.isDefault).toBe(identity.isDefault);
    });

    it("secures default, duplicate, and archive operations to the current owner", async () => {
      const identity = await createOwnedIdentity();
      const duplicate = await api.duplicate(identity.id);
      expect(duplicate.data.userId).toBe("user-paid");
      expect(duplicate.data.id).not.toBe(identity.id);

      const archived = await api.archive(identity.id);
      expect(archived.data).toEqual({ ok: true });
      expect(getDB().identities.find((candidate) => candidate.id === identity.id)?.status).toBe(
        "archived",
      );
    });

    it("returns void and removes identity source, job, and idempotency state", async () => {
      const identity = await createOwnedIdentity();
      await api.uploadSource(identity.id, { file: file(), idempotencyKey: "cleanup" });
      expect(getDB().identitySources[identity.id]).toHaveLength(1);
      expect(getDB().identityAnalysisJobs[identity.id]).toBeTruthy();

      const result = await api.remove(identity.id);

      expect(result).toBeUndefined();
      expect(getDB().identities.some((candidate) => candidate.id === identity.id)).toBe(false);
      expect(getDB().identitySources[identity.id]).toBeUndefined();
      expect(getDB().identityAnalysisJobs[identity.id]).toBeUndefined();
      expect(getDB().identitySourceIdempotency[identity.id]).toBeUndefined();
    });
  });
});
