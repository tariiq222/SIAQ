import { beforeEach, describe, expect, it } from "vitest";
import { presentationApi, versionApi } from "@/services";
import type { PresentationPatch, SlidePatch } from "@/services/contracts/types";
import { getDB, resetDB, setTokenStore, writeSession } from "./store";
import { InMemoryTokenStore } from "./in-memory-token-store";

function sessionFor(userId: string) {
  writeSession({
    opaqueSessionId: `session-${userId}`,
    csrfToken: `csrf-${userId}`,
    userId,
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    accessMode: "full",
  });
}

async function expectCode(operation: Promise<unknown>, code: string) {
  await expect(operation).rejects.toMatchObject({ code });
}

describe("PresentationApi frozen service contract", () => {
  beforeEach(() => {
    setTokenStore(new InMemoryTokenStore());
    resetDB();
    writeSession(null);
  });

  it("keeps the type catalog public and derives private list/create ownership from the session", async () => {
    expect((await presentationApi.listTypes()).data.length).toBeGreaterThan(0);
    await expectCode(presentationApi.list(), "UNAUTHORIZED");
    await expectCode(presentationApi.get("pres-1"), "UNAUTHORIZED");

    sessionFor("user-paid");
    const listed = (await presentationApi.list()).data;
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((presentation) => presentation.userId === "user-paid")).toBe(true);

    const created = await presentationApi.create({ title: "عرض مملوك للجلسة", typeKey: "project" });
    expect(created.data.userId).toBe("user-paid");
    expect(created.data.status).toBe("awaiting_identity");

    sessionFor("user-free");
    await expectCode(presentationApi.get(created.data.id), "NOT_FOUND");
    await expectCode(presentationApi.update(created.data.id, { title: "ممنوع" }), "NOT_FOUND");
    await expectCode(presentationApi.listSlides(created.data.id), "NOT_FOUND");
    await expectCode(presentationApi.listVersions(created.data.id), "NOT_FOUND");
  });

  it("runtime-rejects server-managed presentation keys and non-editable slide keys", async () => {
    sessionFor("user-paid");
    await expectCode(
      presentationApi.update("pres-1", {
        status: "archived",
      } as unknown as PresentationPatch),
      "VALIDATION",
    );
    await expectCode(
      presentationApi.updateSlide("pres-1", getDB().presentations[0].slides[0].id, {
        order: 99,
      } as unknown as SlidePatch),
      "VALIDATION",
    );
    expect(getDB().presentations.find((presentation) => presentation.id === "pres-1")?.status).toBe(
      "ready",
    );
  });

  it("supports dedicated slide create/update/reorder/delete and returns undefined for 204 operations", async () => {
    sessionFor("user-paid");
    const created = await presentationApi.createSlide("pres-1", {
      afterIndex: 0,
      layout: "quote",
    });
    expect(created.data.order).toBe(0);
    expect(created.data.status).toBe("queued");

    const updated = await presentationApi.updateSlide("pres-1", created.data.id, {
      title: "عنوان محرر",
      body: "نص محرر",
      bullets: ["أولى"],
      layout: "two-col",
      imageUrl: "https://example.com/image.png",
      accentColor: "#112233",
      notes: "ملاحظة",
      elements: [],
    });
    expect(updated.data).toMatchObject({
      title: "عنوان محرر",
      body: "نص محرر",
      layout: "two-col",
    });

    const slides = (await presentationApi.listSlides("pres-1")).data;
    const reversed = slides.map((slide) => slide.id).reverse();
    const reordered = await presentationApi.reorderSlides("pres-1", reversed);
    expect(reordered.data.map((slide) => slide.id)).toEqual(reversed);
    expect(reordered.data.map((slide) => slide.order)).toEqual(
      reordered.data.map((_, index) => index),
    );

    expect(await presentationApi.deleteSlide("pres-1", created.data.id)).toBeUndefined();
    const temporary = await presentationApi.create({ title: "مؤقت" });
    expect(await presentationApi.archive(temporary.data.id)).toBeUndefined();
    expect(await presentationApi.remove(temporary.data.id)).toBeUndefined();
  });

  it("runs outline/direction selection and deterministic generation job polling", async () => {
    sessionFor("user-paid");
    const created = await presentationApi.create({
      title: "رحلة التوليد",
      identityId: "id-paid-default",
      typeKey: "strategy",
    });
    const outline = await presentationApi.generateOutline(created.data.id, {
      contentPrompt: "خطة نمو",
    });
    expect(outline.data.length).toBeGreaterThan(0);
    expect((await presentationApi.approveOutline(created.data.id, outline.data)).data.status).toBe(
      "directions_generating",
    );
    const directions = await presentationApi.generateDirections(created.data.id);
    expect(directions.data.length).toBeGreaterThan(0);
    await presentationApi.selectDirection(created.data.id, directions.data[0].id);

    await expectCode(presentationApi.startGeneration(created.data.id, ""), "VALIDATION");
    const queued = await presentationApi.startGeneration(created.data.id, "generation-key");
    expect(queued.data).toMatchObject({ status: "queued", progress: 0 });
    expect((await presentationApi.startGeneration(created.data.id, "generation-key")).data).toEqual(
      queued.data,
    );
    expect((await presentationApi.getGenerationStatus(created.data.id)).data.status).toBe(
      "running",
    );
    const succeeded = await presentationApi.getGenerationStatus(created.data.id);
    expect(succeeded.data).toMatchObject({
      status: "succeeded",
      progress: 100,
      remainingSlides: 0,
    });
    expect((await presentationApi.get(created.data.id)).data.status).toBe("ready");
  });

  it("applies AI slide edits with a required idempotency key", async () => {
    sessionFor("user-paid");
    const slideId = (await presentationApi.listSlides("pres-1")).data[0].id;
    await expectCode(
      presentationApi.aiEditSlide("pres-1", slideId, { instruction: "اختصر النص" }, ""),
      "VALIDATION",
    );
    const edited = await presentationApi.aiEditSlide(
      "pres-1",
      slideId,
      { instruction: "اختصر النص", scope: "both" },
      "ai-edit-key",
    );
    expect(edited.data).toMatchObject({ body: "اختصر النص", layout: "two-col", status: "done" });
  });

  it("queues and polls owned export jobs without exposing cross-owner jobs", async () => {
    sessionFor("user-paid");
    await expectCode(presentationApi.requestExport("pres-1", { format: "pdf" }, ""), "VALIDATION");
    const queued = await presentationApi.requestExport(
      "pres-1",
      { format: "pdf", includeNotes: true },
      "export-key",
    );
    expect(queued.data.status).toBe("queued");
    expect((await presentationApi.getExportJob(queued.data.id)).data.status).toBe("running");
    const completed = await presentationApi.getExportJob(queued.data.id);
    expect(completed.data.status).toBe("succeeded");
    expect(completed.data.downloadUrl).toContain(`${queued.data.id}.pdf`);

    sessionFor("user-free");
    await expectCode(presentationApi.getExportJob(queued.data.id), "NOT_FOUND");
  });

  it("returns complete share links and only a safe public projection; revoked/unknown tokens are not found", async () => {
    sessionFor("user-paid");
    const link = await presentationApi.createShareLink("pres-1");
    expect(link.data).toMatchObject({ token: "share_growth2026" });
    expect(link.data.url).toContain(`/share/${link.data.token}`);
    expect(link.data.createdAt).toBeTruthy();

    writeSession(null);
    const publicResult = await presentationApi.getPublicPresentation(link.data.token);
    expect(publicResult.data.typeKey).toBe("strategy");
    const publicKeys = Object.keys(publicResult.data);
    expect(publicKeys).not.toContain("userId");
    expect(publicKeys).not.toContain("sources");
    expect(publicKeys).not.toContain("shareToken");
    expect(publicKeys).not.toContain("status");
    await expectCode(presentationApi.getPublicPresentation("unknown-token"), "NOT_FOUND");

    sessionFor("user-paid");
    expect(await presentationApi.revokeShareLink(link.data.token)).toBeUndefined();
    writeSession(null);
    await expectCode(presentationApi.getPublicPresentation(link.data.token), "NOT_FOUND");
  });

  it("creates/restores versions within presentation and owner scope", async () => {
    sessionFor("user-paid");
    const originalTitle = (await presentationApi.get("pres-1")).data.title;
    const version = await versionApi.create("pres-1", { label: "قبل التعديل" });
    expect(version.data.presentationId).toBe("pres-1");
    expect((await versionApi.list("pres-1")).data.some((item) => item.id === version.data.id)).toBe(
      true,
    );

    await presentationApi.update("pres-1", { title: "عنوان لاحق" });
    await expectCode(versionApi.restore("pres-2", version.data.id), "NOT_FOUND");
    const restored = await versionApi.restore("pres-1", version.data.id);
    expect(restored.data.title).toBe(originalTitle);

    sessionFor("user-free");
    await expectCode(versionApi.list("pres-1"), "NOT_FOUND");
    await expectCode(versionApi.restore("pres-1", version.data.id), "NOT_FOUND");
  });

  it("uses the fileName adapter for asynchronous idempotent PowerPoint import without client ownership", async () => {
    sessionFor("user-paid");
    await expectCode(
      presentationApi.importPowerPoint({
        fileName: "report.pdf",
        mode: "preserve",
        idempotencyKey: "bad-file",
      }),
      "UNSUPPORTED_MEDIA_TYPE",
    );
    const imported = await presentationApi.importPowerPoint({
      fileName: "خطة-2026.pptx",
      mode: "recreate",
      identityId: "id-paid-default",
      idempotencyKey: "import-key",
    });
    expect(imported.data).toMatchObject({
      userId: "user-paid",
      title: "خطة-2026",
      status: "generating",
    });
    const replay = await presentationApi.importPowerPoint({
      fileName: "خطة-2026.pptx",
      mode: "recreate",
      identityId: "id-paid-default",
      idempotencyKey: "import-key",
    });
    expect(replay.data.id).toBe(imported.data.id);
  });
});
