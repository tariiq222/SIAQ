import { ApiError } from "@/services/contracts/errors";
import type {
  AiEditSlideInput,
  ApiEnvelope,
  ExportJob,
  GenerationJob,
  OutlineItem,
  Presentation,
  PresentationCreateInput,
  PresentationPatch,
  PresentationType,
  PresentationVersion,
  PublicPresentation,
  ShareLink,
  Slide,
  SlidePatch,
  User,
  VisualDirection,
} from "@/services/contracts/types";
import type { PresentationApi } from "@/services/registry";
import { getDB, mutate, readSession } from "./../store";
import { envelope, uid, wait } from "./../latency";
import { consumeCredits, recordAudit } from "./helpers";

const PRESENTATION_PATCH_KEYS = new Set([
  "identityId",
  "typeKey",
  "title",
  "contentPrompt",
  "theme",
]);
const PRESENTATION_CREATE_KEYS = new Set(["identityId", "typeKey", "title", "contentPrompt"]);
const THEME_KEYS = new Set(["primaryColor", "background", "headingFont", "bodyFont"]);
const SLIDE_PATCH_KEYS = new Set([
  "title",
  "body",
  "bullets",
  "layout",
  "imageUrl",
  "accentColor",
  "notes",
  "elements",
]);
const SLIDE_LAYOUTS: Slide["layout"][] = [
  "cover",
  "content",
  "two-col",
  "quote",
  "stats",
  "closing",
];

type ActivePrincipal = { session: NonNullable<ReturnType<typeof readSession>>; user: User };

function clone<T>(value: T): T {
  return structuredClone(value);
}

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

function findOwnedPresentation(userId: string, id: string): Presentation {
  const presentation = getDB().presentations.find(
    (candidate) => candidate.id === id && candidate.userId === userId,
  );
  if (!presentation) throw new ApiError("NOT_FOUND", "العرض غير موجود");
  return presentation;
}

function findOwnedPresentationIn(
  db: ReturnType<typeof getDB>,
  userId: string,
  id: string,
): Presentation {
  const presentation = db.presentations.find(
    (candidate) => candidate.id === id && candidate.userId === userId,
  );
  if (!presentation) throw new ApiError("NOT_FOUND", "العرض غير موجود");
  return presentation;
}

function ensureOwnedIdentity(userId: string, identityId: string | undefined): void {
  if (!identityId) return;
  const exists = getDB().identities.some(
    (identity) => identity.id === identityId && identity.userId === userId,
  );
  if (!exists) throw new ApiError("NOT_FOUND", "الهوية غير موجودة");
}

function rejectUnknownKeys(input: unknown, allowed: Set<string>, message: string): void {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ApiError("VALIDATION", message);
  }
  const unknown = Object.keys(input).filter((key) => !allowed.has(key));
  if (unknown.length > 0) {
    throw new ApiError("VALIDATION", message, { unknownFields: unknown });
  }
}

function validateTitle(value: unknown, field = "title", maxLength = 120): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) {
    throw new ApiError("VALIDATION", "العنوان غير صالح", undefined, {
      [field]: `يجب أن يكون بين 1 و${maxLength} حرفًا`,
    });
  }
  return value.trim();
}

function validateCreateInput(input: PresentationCreateInput): PresentationCreateInput {
  rejectUnknownKeys(input, PRESENTATION_CREATE_KEYS, "حمولة إنشاء العرض غير صالحة");
  const title = validateTitle(input.title);
  if (
    input.contentPrompt !== undefined &&
    (typeof input.contentPrompt !== "string" ||
      input.contentPrompt.trim().length === 0 ||
      input.contentPrompt.length > 10_000)
  ) {
    throw new ApiError("VALIDATION", "وصف العرض غير صالح");
  }
  return { ...input, title, contentPrompt: input.contentPrompt?.trim() };
}

function validatePresentationPatch(patch: PresentationPatch): PresentationPatch {
  rejectUnknownKeys(patch, PRESENTATION_PATCH_KEYS, "حقول تحديث العرض غير صالحة");
  const title = validateTitle(patch.title);
  if (
    patch.contentPrompt !== undefined &&
    (typeof patch.contentPrompt !== "string" ||
      patch.contentPrompt.trim().length === 0 ||
      patch.contentPrompt.length > 10_000)
  ) {
    throw new ApiError("VALIDATION", "وصف العرض غير صالح");
  }
  if (patch.theme !== undefined) {
    rejectUnknownKeys(patch.theme, THEME_KEYS, "حقول ثيم العرض غير صالحة");
  }
  return {
    ...patch,
    title,
    contentPrompt: patch.contentPrompt?.trim(),
    theme: patch.theme ? { ...patch.theme } : undefined,
  };
}

function validateSlidePatch(patch: SlidePatch): SlidePatch {
  rejectUnknownKeys(patch, SLIDE_PATCH_KEYS, "حقول تحديث الشريحة غير صالحة");
  const title = validateTitle(patch.title, "title", 200);
  if (patch.layout !== undefined && !SLIDE_LAYOUTS.includes(patch.layout)) {
    throw new ApiError("VALIDATION", "تخطيط الشريحة غير صالح");
  }
  if (
    patch.bullets !== undefined &&
    (!Array.isArray(patch.bullets) ||
      patch.bullets.length > 12 ||
      patch.bullets.some((bullet) => typeof bullet !== "string" || bullet.length === 0))
  ) {
    throw new ApiError("VALIDATION", "نقاط الشريحة غير صالحة");
  }
  if (patch.notes !== undefined && patch.notes.length > 2_000) {
    throw new ApiError("VALIDATION", "ملاحظات الشريحة طويلة جدًا");
  }
  return clone({ ...patch, title });
}

function normalizeIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ApiError("VALIDATION", "مفتاح Idempotency-Key مطلوب");
  }
  return value.trim();
}

function sampleOutline(): OutlineItem[] {
  return [
    {
      id: uid(),
      order: 0,
      title: "الغلاف والمقدمة",
      purpose: "تقديم موضوع العرض والجمهور المستهدف",
    },
    { id: uid(), order: 1, title: "الوضع الحالي", purpose: "تحديد التحدي أو الفرصة" },
    { id: uid(), order: 2, title: "الحل المقترح", purpose: "شرح الحل بلغة واضحة" },
    { id: uid(), order: 3, title: "خطة التنفيذ", purpose: "الخطوات والجدول الزمني" },
    { id: uid(), order: 4, title: "النتائج المتوقعة", purpose: "الأثر والفوائد المرتقبة" },
    { id: uid(), order: 5, title: "الخاتمة والدعوة للعمل", purpose: "الخطوة التالية" },
  ];
}

function queuedSlides(outline: OutlineItem[]): Slide[] {
  return outline.map((item) => ({
    id: uid(),
    order: item.order,
    title: item.title,
    status: "queued",
    layout: item.order === 0 ? "cover" : "content",
    body: item.purpose,
    bullets: [],
  }));
}

function shareUrl(token: string): string {
  const origin = typeof window === "undefined" ? "https://syaaq.local" : window.location.origin;
  return `${origin}/share/${encodeURIComponent(token)}`;
}

function publicProjection(presentation: Presentation): PublicPresentation {
  const identity = presentation.identityId
    ? getDB().identities.find((candidate) => candidate.id === presentation.identityId)
    : undefined;
  return clone({
    id: presentation.id,
    title: presentation.title,
    typeKey: presentation.typeKey ?? "project",
    slides: presentation.slides,
    identity: identity
      ? {
          headingFont: identity.headingFont,
          bodyFont: identity.bodyFont,
          palette: [...identity.primaryColors, ...identity.secondaryColors],
        }
      : undefined,
  });
}

function versionFor(presentation: Presentation, label?: string): PresentationVersion {
  return {
    id: uid(),
    presentationId: presentation.id,
    createdAt: new Date().toISOString(),
    source: "manual",
    label: label?.trim() || "نسخة يدوية",
    snapshot: clone({
      title: presentation.title,
      slides: presentation.slides,
      selectedDirectionId: presentation.selectedDirectionId,
    }),
  };
}

const canonicalPresentationApi: PresentationApi = {
  async listTypes(): Promise<ApiEnvelope<PresentationType[]>> {
    await wait(60);
    return envelope(
      getDB()
        .presentationTypes.filter((type) => type.active)
        .sort((a, b) => a.order - b.order)
        .map((type) => clone(type)),
    );
  },

  async list(): Promise<ApiEnvelope<Presentation[]>> {
    await wait(120);
    const { user } = requirePrincipal();
    return envelope(
      getDB()
        .presentations.filter(
          (presentation) => presentation.userId === user.id && presentation.status !== "archived",
        )
        .map((presentation) => clone(presentation)),
    );
  },

  async get(id: string): Promise<ApiEnvelope<Presentation>> {
    await wait(100);
    const { user } = requirePrincipal();
    return envelope(clone(findOwnedPresentation(user.id, id)));
  },

  async create(input: PresentationCreateInput): Promise<ApiEnvelope<Presentation>> {
    await wait(200);
    const { user } = requirePrincipal();
    const validated = validateCreateInput(input);
    ensureOwnedIdentity(user.id, validated.identityId);
    const now = new Date().toISOString();
    const presentation: Presentation = {
      id: uid(),
      userId: user.id,
      identityId: validated.identityId,
      typeKey: validated.typeKey,
      title: validated.title ?? "عرض جديد",
      status: validated.identityId ? "draft" : "awaiting_identity",
      createdAt: now,
      updatedAt: now,
      contentPrompt: validated.contentPrompt,
      sources: [],
      slides: [],
    };
    mutate((db) => db.presentations.push(presentation));
    recordAudit({
      actorId: user.id,
      actorRole: user.role,
      action: "presentation.create",
      entityType: "presentation",
      entityId: presentation.id,
      after: { title: presentation.title, status: presentation.status },
    });
    return envelope(clone(presentation));
  },

  async update(id: string, patch: PresentationPatch): Promise<ApiEnvelope<Presentation>> {
    await wait(120);
    const { user } = requirePrincipal();
    const validated = validatePresentationPatch(patch);
    ensureOwnedIdentity(user.id, validated.identityId);
    const updated = mutate((db) => {
      const presentation = findOwnedPresentationIn(db, user.id, id);
      Object.assign(presentation, validated, { updatedAt: new Date().toISOString() });
      return clone(presentation);
    });
    return envelope(updated);
  },

  async duplicate(id: string): Promise<ApiEnvelope<Presentation>> {
    await wait(200);
    const { user } = requirePrincipal();
    const original = findOwnedPresentation(user.id, id);
    const now = new Date().toISOString();
    const copy: Presentation = clone({
      ...original,
      id: uid(),
      userId: user.id,
      title: `${original.title} — نسخة`,
      status: original.status === "archived" ? "draft" : original.status,
      createdAt: now,
      updatedAt: now,
      shareToken: undefined,
      archivedAt: undefined,
    });
    mutate((db) => db.presentations.push(copy));
    return envelope(clone(copy));
  },

  async archive(id: string): Promise<void> {
    await wait(120);
    const { user } = requirePrincipal();
    mutate((db) => {
      const presentation = findOwnedPresentationIn(db, user.id, id);
      presentation.status = "archived";
      presentation.archivedAt = new Date().toISOString();
      presentation.updatedAt = presentation.archivedAt;
    });
  },

  async remove(id: string): Promise<void> {
    await wait(150);
    const { user } = requirePrincipal();
    const removed = findOwnedPresentation(user.id, id);
    mutate((db) => {
      findOwnedPresentationIn(db, user.id, id);
      const tokens = db.presentations
        .filter((presentation) => presentation.id === id)
        .map((presentation) => presentation.shareToken)
        .filter((token): token is string => Boolean(token));
      db.presentations = db.presentations.filter((presentation) => presentation.id !== id);
      db.versions = db.versions.filter((version) => version.presentationId !== id);
      db.shareLinks = db.shareLinks.filter((link) => !tokens.includes(link.token));
      db.revokedShareTokens.push(...tokens);
      db.exportJobs = db.exportJobs.filter((job) => job.presentationId !== id);
      delete db.generationJobs[id];
    });
    recordAudit({
      actorId: user.id,
      actorRole: user.role,
      action: "presentation.delete",
      entityType: "presentation",
      entityId: id,
      before: { title: removed.title, status: removed.status },
    });
  },

  async generateOutline(
    id: string,
    input?: { title?: string; contentPrompt?: string },
  ): Promise<ApiEnvelope<OutlineItem[]>> {
    await wait(200);
    const { user } = requirePrincipal();
    const title = validateTitle(input?.title);
    if (
      input?.contentPrompt !== undefined &&
      (input.contentPrompt.trim().length === 0 || input.contentPrompt.length > 10_000)
    ) {
      throw new ApiError("VALIDATION", "وصف العرض غير صالح");
    }
    const outline = sampleOutline();
    mutate((db) => {
      const presentation = findOwnedPresentationIn(db, user.id, id);
      if (title !== undefined) presentation.title = title;
      if (input?.contentPrompt !== undefined) {
        presentation.contentPrompt = input.contentPrompt.trim();
      }
      presentation.outline = clone(outline);
      presentation.status = "awaiting_approval";
      presentation.updatedAt = new Date().toISOString();
    });
    return envelope(clone(outline));
  },

  async approveOutline(id: string, outline: OutlineItem[]): Promise<ApiEnvelope<Presentation>> {
    await wait(150);
    const { user } = requirePrincipal();
    if (!Array.isArray(outline) || outline.length === 0) {
      throw new ApiError("VALIDATION", "المخطط مطلوب");
    }
    const updated = mutate((db) => {
      const presentation = findOwnedPresentationIn(db, user.id, id);
      presentation.outline = clone(outline);
      presentation.status = "directions_generating";
      presentation.updatedAt = new Date().toISOString();
      return clone(presentation);
    });
    return envelope(updated);
  },

  async generateDirections(id: string): Promise<ApiEnvelope<VisualDirection[]>> {
    await wait(200);
    const { user } = requirePrincipal();
    findOwnedPresentation(user.id, id);
    const templates = getDB()
      .directionTemplates.filter((template) => template.active)
      .sort((a, b) => a.order - b.order);
    if (templates.length === 0) {
      throw new ApiError("VALIDATION", "لا توجد قوالب تصميم مفعّلة");
    }
    const directions: VisualDirection[] = templates.slice(0, 3).map((template) => ({
      id: template.id,
      labelKey: template.labelKey,
      descriptionKey: template.descriptionKey,
      palette: [...template.palette],
      headingFont: template.headingFont,
      bodyFont: template.bodyFont,
      imageStyle: template.imageStyle,
      layoutStyle: template.layoutStyle,
    }));
    mutate((db) => {
      const presentation = findOwnedPresentationIn(db, user.id, id);
      presentation.directions = clone(directions);
      presentation.status = "awaiting_direction";
      presentation.updatedAt = new Date().toISOString();
    });
    return envelope(directions);
  },

  async selectDirection(id: string, directionId: string): Promise<ApiEnvelope<Presentation>> {
    await wait(100);
    const { user } = requirePrincipal();
    const updated = mutate((db) => {
      const presentation = findOwnedPresentationIn(db, user.id, id);
      if (!presentation.directions?.some((direction) => direction.id === directionId)) {
        throw new ApiError("NOT_FOUND", "الاتجاه البصري غير موجود");
      }
      presentation.selectedDirectionId = directionId;
      presentation.status = "awaiting_credit";
      presentation.updatedAt = new Date().toISOString();
      return clone(presentation);
    });
    return envelope(updated);
  },

  async startGeneration(id: string, idempotencyKey: string): Promise<ApiEnvelope<GenerationJob>> {
    await wait(150);
    const { user } = requirePrincipal();
    const key = normalizeIdempotencyKey(idempotencyKey);
    const presentation = findOwnedPresentation(user.id, id);
    const scope = `${user.id}:generation:${id}:${key}`;
    if (getDB().presentationIdempotency[scope]) {
      const existing = getDB().generationJobs[id];
      if (existing) return envelope(clone(existing));
    }
    const slides = queuedSlides(
      presentation.outline?.length ? presentation.outline : sampleOutline(),
    );
    const cost = getDB().pricing.costPerSlide * slides.length;
    if (cost > 0) consumeCredits(user.id, cost, "slide_generation", id);
    const now = new Date().toISOString();
    const job: GenerationJob = {
      presentationId: id,
      status: "queued",
      progress: 0,
      remainingSlides: slides.length,
      updatedAt: now,
    };
    mutate((db) => {
      const owned = findOwnedPresentationIn(db, user.id, id);
      owned.slides = slides;
      owned.status = "generating";
      owned.updatedAt = now;
      db.generationJobs[id] = job;
      db.presentationIdempotency[scope] = id;
    });
    return envelope(clone(job));
  },

  async getGenerationStatus(id: string): Promise<ApiEnvelope<GenerationJob>> {
    await wait(100);
    const { user } = requirePrincipal();
    findOwnedPresentation(user.id, id);
    const existing = getDB().generationJobs[id];
    if (!existing) throw new ApiError("NOT_FOUND", "مهمة التوليد غير موجودة");
    const next = mutate((db) => {
      const presentation = findOwnedPresentationIn(db, user.id, id);
      const job = db.generationJobs[id];
      if (job.status === "queued") {
        const completedCount = Math.max(1, Math.ceil(presentation.slides.length / 2));
        presentation.slides = presentation.slides.map((slide, index) =>
          index < completedCount
            ? { ...slide, status: "done", bullets: ["نقطة رئيسية", "نقطة داعمة"] }
            : { ...slide, status: "generating" },
        );
        job.status = "running";
        job.progress = presentation.slides.length
          ? Math.round((completedCount / presentation.slides.length) * 100)
          : 100;
        job.remainingSlides = Math.max(0, presentation.slides.length - completedCount);
      } else if (job.status === "running") {
        presentation.slides = presentation.slides.map((slide) => ({
          ...slide,
          status: "done",
          bullets: slide.bullets.length ? slide.bullets : ["نقطة رئيسية", "نقطة داعمة"],
        }));
        presentation.status = "ready";
        job.status = "succeeded";
        job.progress = 100;
        job.remainingSlides = 0;
      }
      const now = new Date().toISOString();
      presentation.updatedAt = now;
      job.updatedAt = now;
      return clone(job);
    });
    return envelope(next);
  },

  async listSlides(id: string): Promise<ApiEnvelope<Slide[]>> {
    await wait(80);
    const { user } = requirePrincipal();
    return envelope(clone(findOwnedPresentation(user.id, id).slides));
  },

  async createSlide(
    id: string,
    input: { afterIndex?: number; layout?: Slide["layout"] } = {},
  ): Promise<ApiEnvelope<Slide>> {
    await wait(100);
    const { user } = requirePrincipal();
    if (input.layout !== undefined && !SLIDE_LAYOUTS.includes(input.layout)) {
      throw new ApiError("VALIDATION", "تخطيط الشريحة غير صالح");
    }
    if (
      input.afterIndex !== undefined &&
      (!Number.isInteger(input.afterIndex) || input.afterIndex < 0)
    ) {
      throw new ApiError("VALIDATION", "موضع الشريحة غير صالح");
    }
    const created = mutate((db) => {
      const presentation = findOwnedPresentationIn(db, user.id, id);
      const insertionIndex =
        input.afterIndex === undefined
          ? presentation.slides.length
          : Math.min(input.afterIndex, presentation.slides.length);
      const slide: Slide = {
        id: uid(),
        order: insertionIndex,
        title: "شريحة جديدة",
        status: "queued",
        layout: input.layout ?? "content",
        body: "",
        bullets: [],
      };
      presentation.slides.splice(insertionIndex, 0, slide);
      presentation.slides.forEach((candidate, index) => {
        candidate.order = index;
      });
      presentation.updatedAt = new Date().toISOString();
      return clone(slide);
    });
    return envelope(created);
  },

  async updateSlide(id: string, slideId: string, patch: SlidePatch): Promise<ApiEnvelope<Slide>> {
    await wait(100);
    const { user } = requirePrincipal();
    const validated = validateSlidePatch(patch);
    const updated = mutate((db) => {
      const presentation = findOwnedPresentationIn(db, user.id, id);
      const slide = presentation.slides.find((candidate) => candidate.id === slideId);
      if (!slide) throw new ApiError("NOT_FOUND", "الشريحة غير موجودة");
      Object.assign(slide, validated);
      presentation.updatedAt = new Date().toISOString();
      return clone(slide);
    });
    return envelope(updated);
  },

  async deleteSlide(id: string, slideId: string): Promise<void> {
    await wait(100);
    const { user } = requirePrincipal();
    mutate((db) => {
      const presentation = findOwnedPresentationIn(db, user.id, id);
      const index = presentation.slides.findIndex((slide) => slide.id === slideId);
      if (index < 0) throw new ApiError("NOT_FOUND", "الشريحة غير موجودة");
      presentation.slides.splice(index, 1);
      presentation.slides.forEach((slide, order) => {
        slide.order = order;
      });
      presentation.updatedAt = new Date().toISOString();
    });
  },

  async reorderSlides(id: string, order: string[]): Promise<ApiEnvelope<Slide[]>> {
    await wait(100);
    const { user } = requirePrincipal();
    const reordered = mutate((db) => {
      const presentation = findOwnedPresentationIn(db, user.id, id);
      const existingIds = presentation.slides.map((slide) => slide.id);
      if (
        !Array.isArray(order) ||
        order.length === 0 ||
        order.length !== existingIds.length ||
        new Set(order).size !== order.length ||
        order.some((slideId) => !existingIds.includes(slideId))
      ) {
        throw new ApiError("VALIDATION", "ترتيب الشرائح غير صالح");
      }
      const byId = new Map(presentation.slides.map((slide) => [slide.id, slide]));
      presentation.slides = order.map((slideId, index) => ({
        ...byId.get(slideId)!,
        order: index,
      }));
      presentation.updatedAt = new Date().toISOString();
      return clone(presentation.slides);
    });
    return envelope(reordered);
  },

  async aiEditSlide(
    id: string,
    slideId: string,
    input: AiEditSlideInput,
    idempotencyKey: string,
  ): Promise<ApiEnvelope<Slide>> {
    await wait(150);
    const { user } = requirePrincipal();
    const key = normalizeIdempotencyKey(idempotencyKey);
    if (!input || typeof input.instruction !== "string" || !input.instruction.trim()) {
      throw new ApiError("VALIDATION", "تعليمات التعديل مطلوبة");
    }
    if (
      input.instruction.length > 2_000 ||
      ![undefined, "text", "layout", "both"].includes(input.scope)
    ) {
      throw new ApiError("VALIDATION", "تعليمات التعديل غير صالحة");
    }
    const presentation = findOwnedPresentation(user.id, id);
    const slide = presentation.slides.find((candidate) => candidate.id === slideId);
    if (!slide) throw new ApiError("NOT_FOUND", "الشريحة غير موجودة");
    const scope = `${user.id}:ai-edit:${id}:${slideId}:${key}`;
    if (getDB().presentationIdempotency[scope]) return envelope(clone(slide));
    const cost = getDB().pricing.aiTextEdit;
    if (cost > 0) consumeCredits(user.id, cost, "ai_text_edit", id, slideId);
    const updated = mutate((db) => {
      const owned = findOwnedPresentationIn(db, user.id, id);
      const editable = owned.slides.find((candidate) => candidate.id === slideId);
      if (!editable) throw new ApiError("NOT_FOUND", "الشريحة غير موجودة");
      if (input.scope !== "layout") editable.body = input.instruction.trim();
      if (input.scope === "layout" || input.scope === "both") editable.layout = "two-col";
      editable.status = "done";
      owned.updatedAt = new Date().toISOString();
      db.presentationIdempotency[scope] = slideId;
      return clone(editable);
    });
    return envelope(updated);
  },

  async listVersions(id: string): Promise<ApiEnvelope<PresentationVersion[]>> {
    await wait(80);
    const { user } = requirePrincipal();
    findOwnedPresentation(user.id, id);
    return envelope(
      getDB()
        .versions.filter((version) => version.presentationId === id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((version) => clone(version)),
    );
  },

  async createVersion(
    id: string,
    input?: { label?: string },
  ): Promise<ApiEnvelope<PresentationVersion>> {
    await wait(100);
    const { user } = requirePrincipal();
    if (input?.label !== undefined && (!input.label.trim() || input.label.length > 120)) {
      throw new ApiError("VALIDATION", "اسم النسخة غير صالح");
    }
    const version = versionFor(findOwnedPresentation(user.id, id), input?.label);
    mutate((db) => db.versions.push(version));
    return envelope(clone(version));
  },

  async restoreVersion(id: string, versionId: string): Promise<ApiEnvelope<Presentation>> {
    await wait(120);
    const { user } = requirePrincipal();
    findOwnedPresentation(user.id, id);
    const version = getDB().versions.find(
      (candidate) => candidate.id === versionId && candidate.presentationId === id,
    );
    if (!version) throw new ApiError("NOT_FOUND", "الإصدار غير موجود");
    const restored = mutate((db) => {
      const presentation = findOwnedPresentationIn(db, user.id, id);
      presentation.title = version.snapshot.title;
      presentation.slides = clone(version.snapshot.slides);
      presentation.selectedDirectionId = version.snapshot.selectedDirectionId;
      presentation.updatedAt = new Date().toISOString();
      return clone(presentation);
    });
    return envelope(restored);
  },

  async createShareLink(id: string): Promise<ApiEnvelope<ShareLink>> {
    await wait(100);
    const { user } = requirePrincipal();
    const presentation = findOwnedPresentation(user.id, id);
    const db = getDB();
    if (!db.exportSettings.shareEnabled) {
      throw new ApiError("SHARE_DISABLED", "روابط المشاركة معطلة");
    }
    if (presentation.shareToken && !db.revokedShareTokens.includes(presentation.shareToken)) {
      const existing = db.shareLinks.find((link) => link.token === presentation.shareToken);
      if (existing) return envelope(clone(existing));
    }
    const cost = db.pricing.shareLink;
    if (cost > 0) consumeCredits(user.id, cost, "share_link", id);
    const token = `share_${uid()}`;
    const link: ShareLink = { token, url: shareUrl(token), createdAt: new Date().toISOString() };
    mutate((state) => {
      const owned = findOwnedPresentationIn(state, user.id, id);
      if (owned.shareToken) state.revokedShareTokens.push(owned.shareToken);
      owned.shareToken = token;
      owned.updatedAt = new Date().toISOString();
      state.shareLinks.push(link);
    });
    return envelope(clone(link));
  },

  async revokeShareLink(token: string): Promise<void> {
    await wait(80);
    const { user } = requirePrincipal();
    const presentation = getDB().presentations.find(
      (candidate) => candidate.userId === user.id && candidate.shareToken === token,
    );
    if (!presentation) throw new ApiError("NOT_FOUND", "رابط المشاركة غير موجود");
    mutate((db) => {
      const owned = findOwnedPresentationIn(db, user.id, presentation.id);
      owned.shareToken = undefined;
      owned.updatedAt = new Date().toISOString();
      db.shareLinks = db.shareLinks.filter((link) => link.token !== token);
      if (!db.revokedShareTokens.includes(token)) db.revokedShareTokens.push(token);
    });
  },

  async getPublicPresentation(token: string): Promise<ApiEnvelope<PublicPresentation>> {
    await wait(80);
    const db = getDB();
    if (!token || db.revokedShareTokens.includes(token)) {
      throw new ApiError("NOT_FOUND", "العرض غير موجود");
    }
    const link = db.shareLinks.find((candidate) => candidate.token === token);
    const presentation = link
      ? db.presentations.find((candidate) => candidate.shareToken === token)
      : undefined;
    if (!presentation) throw new ApiError("NOT_FOUND", "العرض غير موجود");
    return envelope(publicProjection(presentation));
  },

  async requestExport(
    id: string,
    input: { format: "pptx" | "pdf"; includeNotes?: boolean },
    idempotencyKey: string,
  ): Promise<ApiEnvelope<ExportJob>> {
    await wait(120);
    const { user } = requirePrincipal();
    const key = normalizeIdempotencyKey(idempotencyKey);
    const presentation = findOwnedPresentation(user.id, id);
    if (!input || (input.format !== "pptx" && input.format !== "pdf")) {
      throw new ApiError("VALIDATION", "صيغة التصدير غير صالحة");
    }
    const scope = `${user.id}:export:${id}:${key}`;
    const existingId = getDB().presentationIdempotency[scope];
    if (existingId) {
      const existing = getDB().exportJobs.find((job) => job.id === existingId);
      if (existing) return envelope(clone(existing));
    }
    const settings = getDB().exportSettings;
    if (
      (input.format === "pptx" && !settings.pptxEnabled) ||
      (input.format === "pdf" && !settings.pdfEnabled)
    ) {
      throw new ApiError("EXPORT_DISABLED", "التصدير معطل");
    }
    const cost = input.format === "pptx" ? getDB().pricing.exportPptx : getDB().pricing.exportPdf;
    if (cost > 0) {
      consumeCredits(
        user.id,
        cost,
        input.format === "pptx" ? "export_pptx" : "export_pdf",
        presentation.id,
      );
    }
    const job: ExportJob = {
      id: uid(),
      presentationId: id,
      format: input.format,
      status: "queued",
      createdAt: new Date().toISOString(),
    };
    mutate((db) => {
      db.exportJobs.push(job);
      db.presentationIdempotency[scope] = job.id;
    });
    return envelope(clone(job));
  },

  async getExportJob(jobId: string): Promise<ApiEnvelope<ExportJob>> {
    await wait(80);
    const { user } = requirePrincipal();
    const existing = getDB().exportJobs.find((job) => job.id === jobId);
    if (!existing) throw new ApiError("NOT_FOUND", "مهمة التصدير غير موجودة");
    findOwnedPresentation(user.id, existing.presentationId);
    const next = mutate((db) => {
      const job = db.exportJobs.find((candidate) => candidate.id === jobId);
      if (!job) throw new ApiError("NOT_FOUND", "مهمة التصدير غير موجودة");
      if (job.status === "queued") {
        job.status = "running";
      } else if (job.status === "running") {
        job.status = "succeeded";
        job.completedAt = new Date().toISOString();
        job.downloadUrl = `https://syaaq.local/exports/${job.id}.${job.format}`;
      }
      return clone(job);
    });
    return envelope(next);
  },

  async importPowerPoint(input: {
    fileName: string;
    mode: "preserve" | "recreate";
    identityId?: string;
    idempotencyKey: string;
  }): Promise<ApiEnvelope<Presentation>> {
    await wait(200);
    const { user } = requirePrincipal();
    const key = normalizeIdempotencyKey(input?.idempotencyKey);
    if (!/\.pptx$/i.test(input?.fileName ?? "")) {
      throw new ApiError("UNSUPPORTED_MEDIA_TYPE", "يجب أن يكون الملف بصيغة PPTX");
    }
    if (input.mode !== "preserve" && input.mode !== "recreate") {
      throw new ApiError("VALIDATION", "وضع الاستيراد غير صالح");
    }
    if (input.mode === "recreate" && !input.identityId) {
      throw new ApiError("VALIDATION", "الهوية مطلوبة لوضع إعادة الإنشاء");
    }
    if (input.mode === "preserve" && input.identityId !== undefined) {
      throw new ApiError("VALIDATION", "لا يقبل وضع المحافظة هوية بصرية");
    }
    ensureOwnedIdentity(user.id, input.identityId);
    const scope = `${user.id}:import:${key}`;
    const existingId = getDB().presentationIdempotency[scope];
    if (existingId) return envelope(clone(findOwnedPresentation(user.id, existingId)));
    const outline = sampleOutline();
    const slides = queuedSlides(outline);
    const cost = getDB().pricing.costPerPageBlock;
    if (cost > 0) consumeCredits(user.id, cost, "file_analysis");
    const now = new Date().toISOString();
    const presentation: Presentation = {
      id: uid(),
      userId: user.id,
      identityId: input.identityId,
      title: input.fileName.replace(/\.pptx$/i, ""),
      status: "generating",
      createdAt: now,
      updatedAt: now,
      sources: [],
      outline,
      slides,
    };
    const job: GenerationJob = {
      presentationId: presentation.id,
      status: "queued",
      progress: 0,
      remainingSlides: slides.length,
      updatedAt: now,
    };
    mutate((db) => {
      db.presentations.push(presentation);
      db.generationJobs[presentation.id] = job;
      db.presentationIdempotency[scope] = presentation.id;
    });
    return envelope(clone(presentation));
  },
};

export const presentationApi: PresentationApi = canonicalPresentationApi;
