import { beforeEach, describe, expect, it } from "vitest";
import { presentationApi } from "@/services";
import { resetDB, setTokenStore, writeSession } from "@/services/mocks/store";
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

describe("PowerPoint import", () => {
  beforeEach(() => {
    setTokenStore(new InMemoryTokenStore());
    resetDB();
    writeSession(null);
    sessionFor("user-paid");
  });

  it("rejects files that are not PowerPoint", async () => {
    await expect(
      presentationApi.importPowerPoint({
        fileName: "report.pdf",
        mode: "preserve",
        idempotencyKey: "bad-file",
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_MEDIA_TYPE" });
  });

  it("imports a .pptx file and seeds an outline ready for review", async () => {
    const result = await presentationApi.importPowerPoint({
      fileName: "خطة-2026.pptx",
      mode: "preserve",
      idempotencyKey: "import-key",
    });
    expect(result.data.status).toBe("generating");
    expect(result.data.title).toBe("خطة-2026");
    expect(result.data.outline?.length).toBeGreaterThan(0);
  });

  it("recreate mode produces a fresh outline independent of the source", async () => {
    const result = await presentationApi.importPowerPoint({
      fileName: "legacy.pptx",
      mode: "recreate",
      identityId: "id-paid-default",
      idempotencyKey: "import-key-2",
    });
    expect(result.data.outline?.length).toBe(6);
    expect(result.data.status).toBe("generating");
  });
});
