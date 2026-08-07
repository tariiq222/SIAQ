// Generation agent settings: platform defaults and per-type overrides.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { adminApi } from "@/services";
import { getDB } from "@/services/mocks/store";
import { resetMockState } from "@/test/helpers";

describe("agent settings", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("returns the seeded defaults", async () => {
    const settings = await adminApi.getAgentSettings();
    expect(settings.data.defaultModel).toBe("claude-sonnet-4-5");
    expect(settings.data.prompts.generate).toContain("شريحة");
  });

  it("persists the default model and prompt templates with an audit entry", async () => {
    const updated = await adminApi.updateAgentSettings({
      defaultModel: "claude-opus-4-1",
      prompts: { generate: "قالب جديد" },
    });
    expect(updated.data.defaultModel).toBe("claude-opus-4-1");
    expect(updated.data.prompts.generate).toBe("قالب جديد");
    expect(updated.data.prompts.outline).toBeDefined();

    const db = getDB();
    expect(db.agentSettings.defaultModel).toBe("claude-opus-4-1");
    expect(db.agentSettings.prompts.generate).toBe("قالب جديد");
    expect(db.audit.some((e) => e.action === "update_agent_settings")).toBe(true);
  });

  it("keeps other prompts when patching a single step", async () => {
    await adminApi.updateAgentSettings({ prompts: { refine: "نص التحسين" } });
    const settings = await adminApi.getAgentSettings();
    expect(settings.data.prompts.refine).toBe("نص التحسين");
    expect(settings.data.prompts.generate).toBeDefined();
    expect(settings.data.defaultModel).toBe("claude-sonnet-4-5");
  });
});

describe("per-type generation overrides", () => {
  beforeEach(() => resetMockState());
  afterEach(() => resetMockState());

  it("stores the agent model and prompt overrides on a type", async () => {
    const updated = await adminApi.updateType("project", {
      agentModel: "gpt-5",
      agentPrompts: { outline: "مخطط مخصص", generate: "توليد مخصص" },
    });
    expect(updated.data.agentModel).toBe("gpt-5");
    expect(updated.data.agentPrompts?.outline).toBe("مخطط مخصص");

    const types = await adminApi.listTypes();
    const project = types.data.find((t) => t.key === "project")!;
    expect(project.agentModel).toBe("gpt-5");
    expect(project.agentPrompts?.generate).toBe("توليد مخصص");
    expect(project.agentPrompts?.refine).toBeUndefined();
  });

  it("clears an override when saved empty", async () => {
    await adminApi.updateType("project", { agentModel: "gpt-5" });
    const cleared = await adminApi.updateType("project", { agentModel: undefined });
    expect(cleared.data.agentModel).toBeUndefined();
  });
});
