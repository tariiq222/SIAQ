import { ApiError } from "@/services/contracts/errors";
import type {
  ApiEnvelope,
  ColorToken,
  IdentityAnalysisJob,
  IdentityColorRole,
  IdentitySourceKind,
  NamedIdentityResponse,
  SourceFile,
  User,
  VisualIdentity,
  VisualIdentityPatch,
} from "@/services/contracts/types";
import type { IdentityApi } from "@/services/registry";
import { getDB, mutate, readSession } from "./../store";
import { envelope, uid, wait } from "./../latency";
import { recordAudit, requireIdentityQuota, sampleColors } from "./helpers";

const IDENTITY_METHODS = ["pdf", "logo_manual", "url", "combined"] as const;
const IDENTITY_STATUSES = [
  "draft",
  "uploading",
  "analyzing",
  "review_required",
  "ready",
  "failed",
  "archived",
] as const;
const SOURCE_KINDS = ["logo", "brand_guide", "other"] as const;
const ALLOWED_SOURCE_MIMES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/svg+xml",
  "image/webp",
]);
const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
const MAX_SOURCES_PER_IDENTITY = 5;

const IMMUTABLE_IDENTITY_FIELDS = new Set(["id", "userId", "createdAt", "updatedAt", "isDefault"]);

const MUTABLE_IDENTITY_FIELDS = new Set([
  "name",
  "status",
  "sourceMethod",
  "primaryLogoUrl",
  "altLogoUrl",
  "symbolUrl",
  "primaryColors",
  "secondaryColors",
  "backgroundColors",
  "arabicFont",
  "englishFont",
  "headingFont",
  "bodyFont",
  "imageStyle",
  "illustrationStyle",
  "iconStyle",
  "shapes",
  "logoNotes",
  "tokens",
]);

type StoredIdentitySession = NonNullable<ReturnType<typeof readSession>>;
type IdentityMethod = VisualIdentity["sourceMethod"];
type IdentityStatus = VisualIdentity["status"];

function isIdentityMethod(value: unknown): value is IdentityMethod {
  return typeof value === "string" && (IDENTITY_METHODS as readonly string[]).includes(value);
}

function isIdentityStatus(value: unknown): value is IdentityStatus {
  return typeof value === "string" && (IDENTITY_STATUSES as readonly string[]).includes(value);
}

function isSourceKind(value: unknown): value is IdentitySourceKind {
  return typeof value === "string" && (SOURCE_KINDS as readonly string[]).includes(value);
}

function requireActiveFullSession(): { session: StoredIdentitySession; user: User } {
  const session = readSession();
  if (!session) throw new ApiError("UNAUTHORIZED", "يلزم تسجيل الدخول");

  const expiresAtMs = new Date(session.expiresAt).getTime();
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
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

function findOwnedIdentity(userId: string, identityId: string): VisualIdentity {
  const identity = getDB().identities.find(
    (candidate) => candidate.id === identityId && candidate.userId === userId,
  );
  if (!identity) throw new ApiError("NOT_FOUND", "الهوية غير موجودة");
  return identity;
}

function findOwnedIdentityIn(
  db: ReturnType<typeof getDB>,
  userId: string,
  identityId: string,
): VisualIdentity {
  const identity = db.identities.find(
    (candidate) => candidate.id === identityId && candidate.userId === userId,
  );
  if (!identity) throw new ApiError("NOT_FOUND", "الهوية غير موجودة");
  return identity;
}

function validateCreateInput(input: { method: IdentityMethod; name?: string; url?: string }): {
  method: IdentityMethod;
  name: string;
  url?: string;
} {
  if (!input || typeof input !== "object" || !isIdentityMethod(input.method)) {
    throw new ApiError("VALIDATION", "طريقة مصدر الهوية غير صالحة");
  }

  const name = input.name === undefined ? "هوية جديدة" : input.name.trim();
  if (!name) {
    throw new ApiError("VALIDATION", "اسم الهوية مطلوب", undefined, {
      name: "أدخل اسمًا صحيحًا",
    });
  }
  if (name.length > 80) {
    throw new ApiError("VALIDATION", "اسم الهوية طويل جدًا", undefined, {
      name: "يجب ألا يتجاوز الاسم 80 حرفًا",
    });
  }

  if (input.url !== undefined && typeof input.url !== "string") {
    throw new ApiError("VALIDATION", "رابط المصدر غير صالح", undefined, {
      url: "أدخل رابطًا صحيحًا",
    });
  }

  const url = input.url?.trim();
  if (input.method === "url") {
    if (!url) {
      throw new ApiError("VALIDATION", "رابط المصدر مطلوب", undefined, {
        url: "أدخل رابطًا صحيحًا",
      });
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new Error("unsupported protocol");
      }
    } catch {
      throw new ApiError("VALIDATION", "رابط المصدر غير صالح", undefined, {
        url: "أدخل رابطًا صحيحًا",
      });
    }
  }

  return { method: input.method, name, url };
}

function normalizeIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ApiError("VALIDATION", "مفتاح Idempotency-Key مطلوب");
  }
  return value.trim();
}

function validateSourceInput(input: {
  file: File;
  kind?: IdentitySourceKind;
  idempotencyKey: string;
}): { file: File; idempotencyKey: string } {
  const idempotencyKey = normalizeIdempotencyKey(input?.idempotencyKey);
  const rawFile = input?.file;
  if (
    !rawFile ||
    typeof rawFile !== "object" ||
    typeof rawFile.name !== "string" ||
    typeof rawFile.type !== "string" ||
    typeof rawFile.size !== "number" ||
    !Number.isFinite(rawFile.size) ||
    rawFile.size < 0
  ) {
    throw new ApiError("VALIDATION", "ملف المصدر غير صالح");
  }

  if (!ALLOWED_SOURCE_MIMES.has(rawFile.type.toLowerCase())) {
    throw new ApiError("UNSUPPORTED_MEDIA_TYPE", "نوع ملف المصدر غير مدعوم");
  }
  if (rawFile.size > MAX_SOURCE_BYTES) {
    throw new ApiError("FILE_TOO_LARGE", "حجم ملف المصدر أكبر من الحد المسموح");
  }

  const kind = input.kind ?? "other";
  if (!isSourceKind(kind)) {
    throw new ApiError("VALIDATION", "نوع مصدر الهوية غير صالح");
  }

  return { file: rawFile, idempotencyKey };
}

function queuedJob(identityId: string, updatedAt = new Date().toISOString()): IdentityAnalysisJob {
  return { identityId, status: "queued", progress: 0, updatedAt };
}

function materializeSampleIdentity(identity: VisualIdentity): void {
  identity.primaryColors = sampleColors().slice(0, 3);
  identity.secondaryColors = sampleColors().slice(3);
  identity.backgroundColors = ["#FFFFFF", "#0F172A"];
  identity.arabicFont = "IBM Plex Sans Arabic";
  identity.englishFont = "Inter";
  identity.headingFont = "IBM Plex Sans Arabic";
  identity.bodyFont = "IBM Plex Sans Arabic";
  identity.imageStyle = "تصوير احترافي";
  identity.illustrationStyle = "خطية بسيطة";
  identity.iconStyle = "outline";
  identity.shapes = "زوايا 12px";
  identity.logoNotes = "الشعار على خلفية داكنة أو فاتحة";
  identity.tokens = {
    colors: {
      brand: identity.primaryColors[0] ?? "#0F172A",
      accent: identity.primaryColors[1] ?? "#FF6A00",
      surface: identity.backgroundColors[0] ?? "#FFFFFF",
      surfaceAlt: identity.backgroundColors[1] ?? "#F8FAFC",
      text: identity.primaryColors[0] ?? "#0F172A",
      textMuted: identity.secondaryColors[0] ?? "#334155",
      border: "#E2E8F0",
      success: "#16A34A",
      warning: "#D97706",
      danger: "#DC2626",
    },
    typography: {
      arabicStack: '"IBM Plex Sans Arabic", "Noto Sans Arabic", system-ui, sans-serif',
      englishStack: 'Inter, system-ui, -apple-system, "Segoe UI", sans-serif',
      headingStack: "arabic",
      bodyStack: "arabic",
      sizeScale: { h1: 6.4, h2: 4.6, h3: 3.2, body: 2.0, caption: 1.4 },
      lineHeight: 1.5,
      headingWeight: 700,
      bodyWeight: 400,
    },
    spacing: { safeInset: 4.2, blockGap: 2.1, radius: 1.2, hairline: 0.1 },
    dataViz: ["#0F172A", "#FF6A00", "#2563EB", "#16A34A", "#7C3AED", "#0891B2"],
  };
}

function ensureAnalysisJob(
  db: ReturnType<typeof getDB>,
  identity: VisualIdentity,
): IdentityAnalysisJob {
  const existing = db.identityAnalysisJobs[identity.id];
  if (existing) {
    existing.identityId = identity.id;
    return existing;
  }

  const now = new Date().toISOString();
  const initialStatus: IdentityAnalysisJob["status"] =
    identity.status === "failed"
      ? "failed"
      : identity.status === "ready" || identity.status === "review_required"
        ? "succeeded"
        : "queued";
  const job: IdentityAnalysisJob = {
    identityId: identity.id,
    status: initialStatus,
    progress: initialStatus === "succeeded" ? 100 : 0,
    updatedAt: now,
  };
  db.identityAnalysisJobs[identity.id] = job;
  return job;
}

function advanceAnalysisJob(
  job: IdentityAnalysisJob,
  identity: VisualIdentity,
): IdentityAnalysisJob {
  if (job.status === "failed" || job.status === "succeeded") {
    if (job.status === "succeeded" && identity.status !== "review_required") {
      materializeSampleIdentity(identity);
      identity.status = "review_required";
      identity.updatedAt = new Date().toISOString();
    }
    return job;
  }

  const now = new Date().toISOString();
  if (job.status === "queued") {
    job.status = "running";
    job.progress = 50;
    job.updatedAt = now;
    return job;
  }

  job.status = "succeeded";
  job.progress = 100;
  job.updatedAt = now;
  materializeSampleIdentity(identity);
  identity.status = "review_required";
  identity.updatedAt = now;
  return job;
}

export const identityApi: IdentityApi = {
  async list(): Promise<ApiEnvelope<VisualIdentity[]>> {
    const { user } = requireActiveFullSession();
    await wait(200);
    return envelope(getDB().identities.filter((identity) => identity.userId === user.id));
  },

  async get(id: string): Promise<ApiEnvelope<VisualIdentity>> {
    const { user } = requireActiveFullSession();
    await wait(150);
    return envelope(findOwnedIdentity(user.id, id));
  },

  async create(input: {
    method: IdentityMethod;
    name?: string;
    url?: string;
  }): Promise<ApiEnvelope<VisualIdentity>> {
    const { user } = requireActiveFullSession();
    const normalized = validateCreateInput(input);
    requireIdentityQuota(user.id);
    await wait(300);

    const now = new Date().toISOString();
    const identity: VisualIdentity = {
      id: uid(),
      userId: user.id,
      name: normalized.name,
      status: "analyzing",
      isDefault:
        getDB().identities.filter((candidate) => candidate.userId === user.id).length === 0,
      createdAt: now,
      updatedAt: now,
      sourceMethod: normalized.method,
      primaryColors: [],
      secondaryColors: [],
      backgroundColors: [],
      arabicFont: "",
      englishFont: "",
      headingFont: "",
      bodyFont: "",
      imageStyle: "",
      illustrationStyle: "",
      iconStyle: "",
      shapes: "",
      logoNotes: "",
    };

    mutate((db) => {
      db.identities.push(identity);
      db.identityAnalysisJobs[identity.id] = queuedJob(identity.id, now);
    });
    recordAudit({
      actorId: user.id,
      actorRole: user.role,
      action: "identity.create",
      entityType: "identity",
      entityId: identity.id,
      after: { name: identity.name, method: identity.sourceMethod },
    });
    return envelope(identity);
  },

  async getAnalysisJob(id: string): Promise<ApiEnvelope<IdentityAnalysisJob>> {
    const { user } = requireActiveFullSession();
    await wait(180);
    return envelope(
      mutate((db) => {
        const identity = findOwnedIdentityIn(db, user.id, id);
        const job = ensureAnalysisJob(db, identity);
        return advanceAnalysisJob(job, identity);
      }),
    );
  },

  async listSources(id: string): Promise<ApiEnvelope<SourceFile[]>> {
    const { user } = requireActiveFullSession();
    await wait(120);
    findOwnedIdentity(user.id, id);
    return envelope(getDB().identitySources[id] ?? []);
  },

  async uploadSource(
    id: string,
    input: { file: File; kind?: IdentitySourceKind; idempotencyKey: string },
  ): Promise<ApiEnvelope<SourceFile>> {
    const { user } = requireActiveFullSession();
    findOwnedIdentity(user.id, id);

    // An idempotent replay is resolved before inspecting the replacement file:
    // the first accepted result is the only result for this principal/key.
    const idempotencyKey = normalizeIdempotencyKey(input?.idempotencyKey);
    const existingId = getDB().identitySourceIdempotency[id]?.[idempotencyKey];
    if (existingId) {
      const existing = getDB().identitySources[id]?.find((source) => source.id === existingId);
      if (existing) {
        await wait(200);
        return envelope(existing);
      }
    }

    const validated = validateSourceInput(input);
    await wait(300);
    const now = new Date().toISOString();
    return envelope(
      mutate((db) => {
        const identity = findOwnedIdentityIn(db, user.id, id);
        const sources = db.identitySources[id] ?? (db.identitySources[id] = []);
        const keyMap = db.identitySourceIdempotency[id] ?? (db.identitySourceIdempotency[id] = {});
        const replayId = keyMap[idempotencyKey];
        if (replayId) {
          const replay = sources.find((source) => source.id === replayId);
          if (replay) return replay;
          delete keyMap[idempotencyKey];
        }
        if (sources.length >= MAX_SOURCES_PER_IDENTITY) {
          throw new ApiError("CONFLICT", "تجاوزت الهوية الحد الأقصى للملفات");
        }

        const source: SourceFile = {
          id: uid(),
          name: validated.file.name,
          mime: validated.file.type,
          size: validated.file.size,
          pages: 1,
          status: "uploaded",
          createdAt: now,
        };
        sources.push(source);
        keyMap[idempotencyKey] = source.id;
        identity.status = "analyzing";
        identity.updatedAt = now;
        db.identityAnalysisJobs[id] = queuedJob(id, now);
        return source;
      }),
    );
  },

  async deleteSource(id: string, fileId: string): Promise<void> {
    const { user } = requireActiveFullSession();
    findOwnedIdentity(user.id, id);
    await wait(180);
    mutate((db) => {
      findOwnedIdentityIn(db, user.id, id);
      const sources = db.identitySources[id] ?? [];
      if (!sources.some((source) => source.id === fileId)) {
        throw new ApiError("NOT_FOUND", "ملف المصدر غير موجود");
      }
      db.identitySources[id] = sources.filter((source) => source.id !== fileId);
      const keyMap = db.identitySourceIdempotency[id];
      if (keyMap) {
        for (const [key, sourceId] of Object.entries(keyMap)) {
          if (sourceId === fileId) delete keyMap[key];
        }
        if (Object.keys(keyMap).length === 0) delete db.identitySourceIdempotency[id];
      }
    });
  },

  async update(id: string, patch: VisualIdentityPatch): Promise<ApiEnvelope<VisualIdentity>> {
    const { user } = requireActiveFullSession();
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new ApiError("VALIDATION", "بيانات تحديث الهوية غير صالحة");
    }

    const rawPatch = patch as unknown as Record<string, unknown>;
    if (rawPatch.name !== undefined) {
      if (typeof rawPatch.name !== "string" || rawPatch.name.trim().length === 0) {
        throw new ApiError("VALIDATION", "اسم الهوية غير صالح", undefined, {
          name: "أدخل اسمًا صحيحًا",
        });
      }
      if (rawPatch.name.trim().length > 80) {
        throw new ApiError("VALIDATION", "اسم الهوية طويل جدًا", undefined, {
          name: "يجب ألا يتجاوز الاسم 80 حرفًا",
        });
      }
    }
    if (rawPatch.status !== undefined && !isIdentityStatus(rawPatch.status)) {
      throw new ApiError("VALIDATION", "حالة الهوية غير صالحة");
    }
    if (rawPatch.sourceMethod !== undefined && !isIdentityMethod(rawPatch.sourceMethod)) {
      throw new ApiError("VALIDATION", "طريقة مصدر الهوية غير صالحة");
    }

    await wait(200);
    return envelope(
      mutate((db) => {
        const identity = findOwnedIdentityIn(db, user.id, id);
        for (const [key, value] of Object.entries(rawPatch)) {
          // Server-owned fields are ignored defensively even when an untyped
          // caller bypasses VisualIdentityPatch at runtime.
          if (IMMUTABLE_IDENTITY_FIELDS.has(key) || !MUTABLE_IDENTITY_FIELDS.has(key)) continue;
          if (key === "name" && typeof value === "string") {
            identity.name = value.trim();
          } else {
            (identity as unknown as Record<string, unknown>)[key] = value;
          }
        }
        identity.updatedAt = new Date().toISOString();
        return identity;
      }),
    );
  },

  async setDefault(id: string): Promise<ApiEnvelope<VisualIdentity>> {
    const { user } = requireActiveFullSession();
    await wait(150);
    return envelope(
      mutate((db) => {
        const target = findOwnedIdentityIn(db, user.id, id);
        db.identities.forEach((identity) => {
          if (identity.userId === user.id) identity.isDefault = false;
        });
        target.isDefault = true;
        target.updatedAt = new Date().toISOString();
        return target;
      }),
    );
  },

  async duplicate(id: string): Promise<ApiEnvelope<VisualIdentity>> {
    const { user } = requireActiveFullSession();
    findOwnedIdentity(user.id, id);
    requireIdentityQuota(user.id);
    await wait(250);

    const copy = mutate((db) => {
      const source = findOwnedIdentityIn(db, user.id, id);
      const now = new Date().toISOString();
      const duplicate: VisualIdentity = {
        ...source,
        id: uid(),
        userId: user.id,
        name: source.name + " — نسخة",
        isDefault: false,
        createdAt: now,
        updatedAt: now,
        primaryColors: [...source.primaryColors],
        secondaryColors: [...source.secondaryColors],
        backgroundColors: [...source.backgroundColors],
        tokens: source.tokens ? structuredClone(source.tokens) : undefined,
      };
      db.identities.push(duplicate);
      return duplicate;
    });

    recordAudit({
      actorId: user.id,
      actorRole: user.role,
      action: "identity.duplicate",
      entityType: "identity",
      entityId: copy.id,
      after: { name: copy.name, sourceId: id },
    });
    return envelope(copy);
  },

  async archive(id: string): Promise<ApiEnvelope<{ ok: true }>> {
    const { user } = requireActiveFullSession();
    await wait(150);
    mutate((db) => {
      const identity = findOwnedIdentityIn(db, user.id, id);
      identity.status = "archived";
      identity.updatedAt = new Date().toISOString();
    });
    return envelope({ ok: true });
  },

  async remove(id: string): Promise<void> {
    const { user } = requireActiveFullSession();
    await wait(200);
    const removed = mutate((db) => {
      const identity = findOwnedIdentityIn(db, user.id, id);
      db.identities = db.identities.filter((candidate) => candidate.id !== identity.id);
      delete db.identitySources[identity.id];
      delete db.identityAnalysisJobs[identity.id];
      delete db.identitySourceIdempotency[identity.id];
      return identity;
    });

    recordAudit({
      actorId: user.id,
      actorRole: user.role,
      action: "identity.delete",
      entityType: "identity",
      entityId: id,
      before: { name: removed.name },
    });
  },

  async analyze(
    _id: string,
    sources: Array<{
      kind: string;
      url?: string;
      text?: string;
      fileName?: string;
      mimeType?: string;
    }>,
  ): Promise<ApiEnvelope<NamedIdentityResponse>> {
    const { user } = requireActiveFullSession();
    await wait(400);
    const swatches = sampleColors();
    const colors: Partial<Record<IdentityColorRole, ColorToken>> = {};
    const roleList: IdentityColorRole[] = [
      "brand",
      "accent",
      "surface",
      "surfaceAlt",
      "text",
      "textMuted",
      "border",
      "success",
      "warning",
      "danger",
    ];
    roleList.forEach((role, idx) => {
      const hex = swatches[idx % swatches.length] ?? "#0F172A";
      colors[role] = {
        hex,
        origin: idx === 0 ? "extracted" : "inferred",
        confidence: idx === 0 ? 0.92 : 0.55,
        evidence: idx === 0 ? "Mock extracted from sources" : "Mock inferred default",
      };
    });
    return envelope({
      colors: colors as Record<IdentityColorRole, ColorToken>,
      typography: {
        arabicStack: '"IBM Plex Sans Arabic", "Noto Sans Arabic", system-ui, sans-serif',
        englishStack: "Inter, system-ui, sans-serif",
        headingStack: "arabic",
        bodyStack: "arabic",
        headingFamily: "IBM Plex Sans Arabic",
        bodyFamily: "Inter",
        sizeScale: { h1: 6.4, h2: 4.6, h3: 3.2, body: 2, caption: 1.4 },
        lineHeight: 1.5,
        headingWeight: 700,
        bodyWeight: 400,
      },
      pendingQuestions: [],
      decisions: roleList.slice(0, 3).map((role) => ({
        role,
        token: colors[role]!,
        reason: "تم الاعتماد تلقائياً بناءً على البيانات المستخرجة",
      })),
      overallConfidence: 0.72,
    });
  },

  async applyAnswers(
    _id: string,
    body: {
      answers: Array<{ role: string; hex: string }>;
      current: NamedIdentityResponse;
    },
  ): Promise<ApiEnvelope<NamedIdentityResponse>> {
    const { user } = requireActiveFullSession();
    await wait(150);
    const next: NamedIdentityResponse = {
      ...body.current,
      colors: { ...body.current.colors },
      pendingQuestions: body.current.pendingQuestions.filter(
        (q) => !body.answers.some((a) => a.role === q.role),
      ),
    };
    for (const ans of body.answers) {
      const existing = body.current.colors[ans.role as IdentityColorRole];
      if (existing) {
        next.colors[ans.role as IdentityColorRole] = {
          hex: ans.hex,
          origin: "asked",
          confidence: 1,
          evidence: "إجابة المستخدم",
        };
      }
    }
    return envelope(next);
  },
};
