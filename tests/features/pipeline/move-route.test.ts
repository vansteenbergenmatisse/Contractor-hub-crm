import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MOVES_PER_MINUTE_PER_USER, handlePipelineMove, type PipelineMoveDeps } from "@/features/pipeline";

// All values are fake.
const ORIGIN = "https://app.example.test";
const body = { opportunityId: "o1", pipelineId: "p1", fromStageId: "s1", toStageId: "s2" };
const request = (payload: unknown = body, origin: string | null = ORIGIN) =>
  new Request(`${ORIGIN}/api/pipeline/move`, {
    method: "POST",
    headers: { ...(origin === null ? {} : { origin }), "content-type": "application/json" },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
  });
const owner = { id: "u1", role: "owner" as const, tenantId: "t1" };

function deps(over: Partial<PipelineMoveDeps> = {}): PipelineMoveDeps {
  return {
    appOrigin: ORIGIN,
    currentUser: vi.fn(async () => owner),
    hit: vi.fn(async () => true),
    now: () => new Date("2026-12-01T10:00:00Z"),
    mode: () => "live",
    move: vi.fn(async () => "moved" as const),
    ...over,
  };
}
const read = async (response: Response) => ({ status: response.status, json: await response.json() });

let errorLog: ReturnType<typeof vi.spyOn>;
let infoLog: { mock: { calls: unknown[][] }; mockRestore: () => void };
beforeEach(() => {
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  infoLog = vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  errorLog.mockRestore();
  infoLog.mockRestore();
});
const audits = (): Record<string, unknown>[] => infoLog.mock.calls.map((call: unknown[]) => JSON.parse(String(call[0])) as Record<string, unknown>).filter((line: Record<string, unknown>) => line.audit === "pipeline-move");

describe("handlePipelineMove", () => {
  it("moves with the session's tenant, never one from the body", async () => {
    const d = deps();
    const answer = await read(await handlePipelineMove(request({ ...body, tenantId: "t9" }), d));
    expect(answer.status).toBe(400);
    const ok = await read(await handlePipelineMove(request(), d));
    expect(ok).toEqual({ status: 200, json: { status: "moved" } });
    expect(d.move).toHaveBeenCalledWith("t1", body);
  });

  it.each([["another site", "https://evil.example.test"], ["no Origin", null], ["Origin null", "null"]])("refuses %s", async (_label, origin) => {
    const d = deps();
    expect((await handlePipelineMove(request(body, origin), d)).status).toBe(403);
    expect(d.move).not.toHaveBeenCalled();
    expect(d.currentUser).not.toHaveBeenCalled();
  });

  it("refuses a signed-out user, an admin, and an admin in View as client", async () => {
    for (const [user, status] of [
      [null, 401],
      [{ id: "a1", role: "admin", tenantId: null }, 403],
      [{ id: "a1", role: "admin", tenantId: "t1" }, 403],
      [{ ...owner, viewing: true }, 403],
      [{ ...owner, tenantId: null }, 403],
    ] as const) {
      const d = deps({ currentUser: vi.fn(async () => user) });
      expect((await handlePipelineMove(request(), d)).status).toBe(status);
      expect(d.move).not.toHaveBeenCalled();
    }
  });

  it("lets office users move", async () => {
    const d = deps({ currentUser: vi.fn(async () => ({ id: "u2", role: "office" as const, tenantId: "t1" })) });
    expect((await handlePipelineMove(request(), d)).status).toBe(200);
  });

  it("in test mode never reaches HighLevel", async () => {
    const d = deps({ mode: () => "test" });
    expect(await read(await handlePipelineMove(request(), d))).toEqual({ status: 404, json: { error: "test_mode" } });
    expect(d.move).not.toHaveBeenCalled();
    expect(d.hit).not.toHaveBeenCalled();
  });

  it("limits moves per user and fails closed", async () => {
    const limited = deps({ hit: vi.fn(async () => false) });
    expect((await handlePipelineMove(request(), limited)).status).toBe(429);
    expect(limited.hit).toHaveBeenCalledWith("pipeline-move-user:u1", MOVES_PER_MINUTE_PER_USER, 60_000, expect.any(Date));
    const broken = deps({ hit: vi.fn(async () => {
      throw new Error("db");
    }) });
    expect((await handlePipelineMove(request(), broken)).status).toBe(429);
    expect(broken.move).not.toHaveBeenCalled();
  });

  it.each([
    ["not json", "{"],
    ["an array", [body]],
    ["a missing field", { ...body, toStageId: undefined }],
    ["an odd id", { ...body, opportunityId: "o 1" }],
    ["a long id", { ...body, pipelineId: "p".repeat(200) }],
    ["the same stage", { ...body, toStageId: "s1" }],
    ["an extra field", { ...body, status: "lost" }],
    ["an extra field in place of one", { opportunityId: "o1", pipelineId: "p1", fromStageId: "s1", locationId: "l1" }],
    ["a path in the deal id", { ...body, opportunityId: "../o1" }],
    ["a path in a stage id", { ...body, toStageId: "s2/../x" }],
  ])("refuses %s", async (_label, payload) => {
    const d = deps();
    expect((await handlePipelineMove(request(payload), d)).status).toBe(400);
    expect(d.move).not.toHaveBeenCalled();
  });

  it("passes every outcome on; a full limit is 429", async () => {
    for (const outcome of ["stale", "not_found", "refused", "unsure", "reconnect", "unavailable"] as const) {
      expect(await read(await handlePipelineMove(request(), deps({ move: vi.fn(async () => outcome) })))).toEqual({ status: 200, json: { status: outcome } });
    }
    expect((await handlePipelineMove(request(), deps({ move: vi.fn(async () => "busy" as const) }))).status).toBe(429);
  });

  it("audits every answer with ids only: moves, and refusals in test mode, for a viewer and at the limit", async () => {
    await handlePipelineMove(request(), deps({ currentUser: vi.fn(async () => ({ ...owner, agency: true })) }));
    await handlePipelineMove(request(), deps({ mode: () => "test" }));
    await handlePipelineMove(request(), deps({ currentUser: vi.fn(async () => ({ ...owner, viewing: true })) }));
    await handlePipelineMove(request(), deps({ hit: vi.fn(async () => false) }));
    const lines = audits();
    expect(lines[0]).toEqual({ audit: "pipeline-move", outcome: "moved", tenantId: "t1", userId: "u1", agency: true, opportunityId: "o1", pipelineId: "p1", fromStageId: "s1", toStageId: "s2" });
    expect(lines.slice(1).map((line) => line.outcome)).toEqual(["test_mode", "forbidden", "too_many"]);
    expect(lines[1]).toMatchObject({ tenantId: "t1", userId: "u1", agency: false });
    expect(JSON.stringify(lines)).not.toMatch(/Bearer|token|name/i);
  });

  it("a thrown move is unsure, never a plain failure (it may have reached HighLevel)", async () => {
    const d = deps({ move: vi.fn(async () => {
      throw new Error("boom");
    }) });
    expect(await read(await handlePipelineMove(request(), d))).toEqual({ status: 200, json: { status: "unsure" } });
  });
});
