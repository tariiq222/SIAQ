// Catalog coherence — the user/runtime flows (type picker, direction
// generation, ticket statuses/categories) must be driven by the current DB
// catalog that the admin APIs persist, never by seed imports or hardcoded
// arrays. These tests prove the runtime surface reflects admin edits and
// that unknown/inactive options fail with typed errors instead of being
// silently accepted.

import { beforeEach, describe, expect, it } from "vitest";
import { adminApi, presentationApi, ticketApi } from "@/services";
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

describe("catalog coherence — presentation types", () => {
  beforeEach(() => resetDB());

  it("listTypes returns the active types sorted by order", async () => {
    const { data } = await presentationApi.listTypes();
    expect(data.map((t) => t.key)).toEqual([
      "project",
      "sales",
      "pitch",
      "exec",
      "training",
      "strategy",
    ]);
  });

  it("listTypes returns detached data — mutating the result never touches the DB", async () => {
    const { data } = await presentationApi.listTypes();
    data[0]!.nameKey = "mutated-key";
    expect(getDB().presentationTypes[0]!.nameKey).toBe("types.project");
  });

  it("listTypes detaches nested per-type agentPrompts from the DB", async () => {
    await adminApi.updateType("project", { agentPrompts: { outline: "قالب المخطط" } });
    const { data } = await presentationApi.listTypes();
    data[0]!.agentPrompts!["outline"] = "mutated-prompt";
    expect(getDB().presentationTypes[0]!.agentPrompts?.outline).toBe("قالب المخطط");
  });

  it("admin edits (active/order/label) are visible through the user-facing listTypes", async () => {
    await adminApi.updateType("project", { active: false });
    await adminApi.updateType("sales", { nameKey: "types.pitch" });
    await adminApi.reorderTypes(["sales", "pitch", "exec", "training", "strategy"]);

    const { data } = await presentationApi.listTypes();
    expect(data.map((t) => t.key)).toEqual(["sales", "pitch", "exec", "training", "strategy"]);
    expect(data.some((t) => t.key === "project")).toBe(false);
    expect(data[0]!.nameKey).toBe("types.pitch");
  });
});

describe("catalog coherence — direction templates", () => {
  beforeEach(() => {
    setTokenStore(new InMemoryTokenStore());
    resetDB();
    writeSession(null);
    sessionFor("user-paid");
  });

  const newPresentation = async () =>
    (
      await presentationApi.create({
        identityId: "id-paid-default",
      })
    ).data;

  it("generateDirections derives from the active templates sorted by order, stripping admin-only fields", async () => {
    const pres = await newPresentation();
    const { data: dirs } = await presentationApi.generateDirections(pres.id);

    expect(dirs.map((d) => d.labelKey)).toEqual([
      "direction.executive",
      "direction.editorial",
      "direction.bold",
    ]);
    for (const d of dirs) {
      expect(d).not.toHaveProperty("active");
      expect(d).not.toHaveProperty("order");
      expect(d.palette.length).toBeGreaterThan(0);
      expect(d.layoutStyle).toBeTruthy();
    }
    const stored = getDB().presentations.find((p) => p.id === pres.id)!;
    expect(stored.directions).toHaveLength(3);
  });

  it("admin template edits (deactivate/add/reorder) are reflected in generated directions", async () => {
    await adminApi.saveDirectionTemplate({
      ...getDB().directionTemplates.find((t) => t.id === "tpl-bold")!,
      active: false,
    });
    await adminApi.createDirectionTemplate({
      labelKey: "direction.custom",
      descriptionKey: "direction.custom.desc",
      palette: ["#000000", "#FFFFFF"],
      headingFont: "A",
      bodyFont: "B",
      imageStyle: "مخصص",
      layoutStyle: "مخصص",
      active: true,
    });
    const pres = await newPresentation();
    const { data: dirs } = await presentationApi.generateDirections(pres.id);

    expect(dirs.map((d) => d.labelKey)).toEqual([
      "direction.executive",
      "direction.editorial",
      "direction.custom",
    ]);
  });

  it("throws a typed, user-recoverable error when no active template exists instead of reverting to seeds", async () => {
    for (const tpl of getDB().directionTemplates) {
      await adminApi.saveDirectionTemplate({ ...tpl, active: false });
    }
    const pres = await newPresentation();
    await expect(presentationApi.generateDirections(pres.id)).rejects.toMatchObject({
      code: "VALIDATION",
    });
  });
});

describe("catalog coherence — ticket statuses and categories", () => {
  beforeEach(() => resetDB());

  const createTicket = (categoryKey = "technical") =>
    ticketApi.create({
      userId: "user-paid",
      subject: "موضوع",
      description: "وصف",
      categoryKey,
    });

  it("listStatuses and listCategories return the current DB sorted by order", async () => {
    const { data: statuses } = await ticketApi.listStatuses();
    expect(statuses.map((s) => s.key)).toEqual([
      "new",
      "in_review",
      "waiting_user",
      "escalated",
      "resolved",
      "closed",
    ]);
    const { data: categories } = await ticketApi.listCategories();
    expect(categories.map((c) => c.key)).toEqual([
      "billing",
      "technical",
      "presentation",
      "feature",
      "other",
    ]);
  });

  it("admin status/category edits are visible through the runtime lists", async () => {
    await adminApi.updateTicketStatus("new", { labelKey: "ticket.status.fresh" });
    await adminApi.createTicketCategory({
      key: "complaint",
      labelKey: "ticket.cat.complaint",
      order: 5,
    });

    const { data: statuses } = await ticketApi.listStatuses();
    expect(statuses[0]!.labelKey).toBe("ticket.status.fresh");

    const { data: categories } = await ticketApi.listCategories();
    expect(categories.at(-1)!.key).toBe("complaint");
  });

  it("create rejects an unknown category with a typed VALIDATION error", async () => {
    await expect(createTicket("bogus")).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("create derives the initial status from the catalog, preferring 'new' when configured", async () => {
    const first = await createTicket();
    expect(first.data.statusKey).toBe("new");

    await adminApi.updateTicketStatus("new", { isFinal: true });
    const fallback = await createTicket("billing");
    expect(fallback.data.statusKey).toBe("in_review");
  });

  it("create fails with a typed error when every configured status is final", async () => {
    for (const s of getDB().ticketStatuses) {
      await adminApi.updateTicketStatus(s.key, { isFinal: true });
    }
    await expect(createTicket()).rejects.toMatchObject({ code: "VALIDATION" });
  });

  it("setStatus rejects unknown status keys with a typed VALIDATION error", async () => {
    const { data: t } = await createTicket();
    await expect(ticketApi.setStatus(t.id, "not_a_status")).rejects.toMatchObject({
      code: "VALIDATION",
    });
    expect(getDB().tickets.find((x) => x.id === t.id)!.statusKey).toBe("new");
  });

  it("setStatus accepts any configured status key", async () => {
    const { data: t } = await createTicket();
    const updated = await ticketApi.setStatus(t.id, "resolved");
    expect(updated.data.statusKey).toBe("resolved");
  });
});
