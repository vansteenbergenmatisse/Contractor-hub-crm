import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OPPORTUNITY_MOVES_PER_MINUTE,
  TokenServiceError,
  createOpportunityMoveRequests,
  createOpportunityMoverFrom,
  moveOpportunityStage,
  type OpportunityMoveDeps,
  type OpportunityMoveRequests,
} from "@/features/highlevel";

// Fixtures follow the documented shape (OpenAPI apps/opportunities.json: GET and PUT /opportunities/{id}
// answer { opportunity }, GET /opportunities/pipelines answers { pipelines }). The real response has
// not been seen. All values are fake.
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const pipelines = () => json({ pipelines: [{ id: "p1", name: "Sales", locationId: "loc-a", stages: [{ id: "s1", name: "New Lead" }, { id: "s2", name: "Estimate Booked" }] }] });
const opp = (over: Record<string, unknown> = {}) => ({ id: "o1", name: "Fake job", locationId: "loc-a", pipelineId: "p1", pipelineStageId: "s1", status: "open", ...over });
const input = { opportunityId: "o1", pipelineId: "p1", fromStageId: "s1", toStageId: "s2" };

function deps(over: Partial<OpportunityMoveRequests> = {}, location: string | null = "loc-a") {
  const requests = {
    pipelines: vi.fn(async () => pipelines()),
    opportunity: vi.fn(async () => json({ opportunity: opp() })),
    updateStage: vi.fn(async () => json({ opportunity: opp({ pipelineStageId: "s2" }) })),
    ...over,
  } satisfies OpportunityMoveRequests;
  const d: OpportunityMoveDeps = {
    readLocationId: vi.fn(async () => location),
    withToken: vi.fn(async (_tenant: string, call: (token: string) => Promise<Response>) => call("tok")),
    withTokenOnce: vi.fn(async (_tenant: string, call: (token: string) => Promise<Response>) => call("tok")),
    requests,
  };
  return { d, requests };
}

let errorLog: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errorLog.mockRestore());

describe("createOpportunityMoveRequests", () => {
  it("reads with GET and writes the stage with one PUT carrying only pipelineId and pipelineStageId", async () => {
    const fetch = vi.fn(async () => json({}));
    const requests = createOpportunityMoveRequests("https://hl.example.test/", fetch);
    await requests.pipelines("tok", "loc-a");
    await requests.opportunity("tok", "o/1");
    await requests.updateStage("tok", "o/1", { pipelineId: "p1", pipelineStageId: "s2" });
    const calls = fetch.mock.calls as unknown as [string, RequestInit & { headers: Record<string, string> }][];
    expect(calls.map(([url, init]) => `${init.method} ${url}`)).toEqual([
      "GET https://hl.example.test/opportunities/pipelines?locationId=loc-a",
      "GET https://hl.example.test/opportunities/o%2F1",
      "PUT https://hl.example.test/opportunities/o%2F1",
    ]);
    expect(JSON.parse(calls[2][1].body as string)).toEqual({ pipelineId: "p1", pipelineStageId: "s2" });
    expect(calls[2][1].headers).toMatchObject({ "content-type": "application/json" });
    for (const [, init] of calls) {
      expect(init.headers).toMatchObject({ authorization: "Bearer tok", version: "2021-07-28" });
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
    expect(calls[0][1].body).toBeUndefined();
  });
});

describe("moveOpportunityStage", () => {
  it("checks the tenant's own pipeline and deal, then writes the new stage once", async () => {
    const { d, requests } = deps();
    expect(await moveOpportunityStage(d, "t1", input)).toBe("moved");
    expect(requests.pipelines).toHaveBeenCalledWith("tok", "loc-a");
    expect(requests.opportunity).toHaveBeenCalledWith("tok", "o1");
    expect(requests.updateStage).toHaveBeenCalledTimes(1);
    expect(requests.updateStage).toHaveBeenCalledWith("tok", "o1", { pipelineId: "p1", pipelineStageId: "s2" });
    expect(d.withToken).toHaveBeenCalledWith("t1", expect.any(Function));
    // The write uses the token once: no automatic refresh-and-repeat after a 401.
    expect(d.withTokenOnce).toHaveBeenCalledTimes(1);
  });

  it("writes nothing for a tenant without a location", async () => {
    const { d, requests } = deps({}, null);
    expect(await moveOpportunityStage(d, "t1", input)).toBe("reconnect");
    expect(requests.updateStage).not.toHaveBeenCalled();
  });

  it.each([
    ["a pipeline the tenant does not have", { ...input, pipelineId: "p9" }],
    ["a target stage outside the pipeline", { ...input, toStageId: "s9" }],
    ["a start stage outside the pipeline", { ...input, fromStageId: "s9" }],
  ])("refuses %s before any write", async (_label, request) => {
    const { d, requests } = deps();
    expect(await moveOpportunityStage(d, "t1", request)).toBe("not_found");
    expect(requests.updateStage).not.toHaveBeenCalled();
  });

  it("does not trust a pipeline listed for another location", async () => {
    const { d, requests } = deps({ pipelines: vi.fn(async () => json({ pipelines: [{ id: "p1", name: "Sales", locationId: "loc-b", stages: [{ id: "s1", name: "A" }, { id: "s2", name: "B" }] }] })) });
    expect(await moveOpportunityStage(d, "t1", input)).toBe("not_found");
    expect(requests.updateStage).not.toHaveBeenCalled();
  });

  it.each([
    ["another location", { locationId: "loc-b" }],
    ["no location", { locationId: undefined }],
    ["another pipeline", { pipelineId: "p2" }],
    ["another id", { id: "o2" }],
  ])("refuses a deal of %s", async (_label, over) => {
    const { d, requests } = deps({ opportunity: vi.fn(async () => json({ opportunity: opp(over) })) });
    expect(await moveOpportunityStage(d, "t1", input)).toBe("not_found");
    expect(requests.updateStage).not.toHaveBeenCalled();
  });

  it("answers not_found when HighLevel has no such deal", async () => {
    const { d, requests } = deps({ opportunity: vi.fn(async () => json({ message: "x" }, 404)) });
    expect(await moveOpportunityStage(d, "t1", input)).toBe("not_found");
    expect(requests.updateStage).not.toHaveBeenCalled();
  });

  it.each([
    ["it is in another stage now", { pipelineStageId: "s3" }],
    ["it is no longer open", { status: "won" }],
  ])("answers stale and writes nothing when %s", async (_label, over) => {
    const { d, requests } = deps({ opportunity: vi.fn(async () => json({ opportunity: opp(over) })) });
    expect(await moveOpportunityStage(d, "t1", input)).toBe("stale");
    expect(requests.updateStage).not.toHaveBeenCalled();
  });

  it("does not write again when the deal is already in the target stage", async () => {
    const { d, requests } = deps({ opportunity: vi.fn(async () => json({ opportunity: opp({ pipelineStageId: "s2" }) })) });
    expect(await moveOpportunityStage(d, "t1", input)).toBe("moved");
    expect(requests.updateStage).not.toHaveBeenCalled();
  });

  it.each([400, 401, 403, 404, 422, 429])("a clear refusal (%i) to the write is refused", async (status) => {
    const { d } = deps({ updateStage: vi.fn(async () => json({ message: "no" }, status)) });
    expect(await moveOpportunityStage(d, "t1", input)).toBe("refused");
  });

  it.each([500, 502, 504])("a server error (%i) on the write may have applied it: unsure", async (status) => {
    const { d } = deps({ updateStage: vi.fn(async () => json({}, status)) });
    expect(await moveOpportunityStage(d, "t1", input)).toBe("unsure");
  });

  it("a write that never answered is unsure", async () => {
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      if (init.method === "PUT") throw new Error("socket");
      return String(_url).includes("pipelines") ? pipelines() : json({ opportunity: opp() });
    });
    const d: OpportunityMoveDeps = {
      readLocationId: async () => "loc-a",
      withToken: async (_t, call) => call("tok"),
      withTokenOnce: async (_t, call) => call("tok"),
      requests: createOpportunityMoveRequests("https://hl.example.test", fetch),
    };
    expect(await moveOpportunityStage(d, "t1", input)).toBe("unsure");
  });

  it("a 2xx answer that shows another stage is unsure; one without a readable body counts as moved", async () => {
    const other = deps({ updateStage: vi.fn(async () => json({ opportunity: opp({ pipelineStageId: "s1" }) })) });
    expect(await moveOpportunityStage(other.d, "t1", input)).toBe("unsure");
    const empty = deps({ updateStage: vi.fn(async () => new Response("", { status: 200 })) });
    expect(await moveOpportunityStage(empty.d, "t1", input)).toBe("moved");
  });

  it("maps token and read failures before the write, and logs no id or token", async () => {
    const lost = deps();
    lost.d.withToken = vi.fn(async () => {
      throw new TokenServiceError("needs_reconnect");
    });
    expect(await moveOpportunityStage(lost.d, "t1", input)).toBe("reconnect");
    const down = deps({ pipelines: vi.fn(async () => json({}, 503)) });
    expect(await moveOpportunityStage(down.d, "t1", input)).toBe("unavailable");
    const bad = deps({ pipelines: vi.fn(async () => json({ nope: true })) });
    expect(await moveOpportunityStage(bad.d, "t1", input)).toBe("unavailable");
    const logged = errorLog.mock.calls.flat().join(" ");
    for (const secret of ["o1", "loc-a", "tok", "p1"]) expect(logged).not.toContain(secret);
  });
});

// An in-memory stand-in for the shared fixed-window counter (auth's hitRateLimit / clearRateLimit).
function counter() {
  const counts = new Map<string, number>();
  const hit = vi.fn(async (key: string, limit: number) => {
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    return n <= limit;
  });
  const clear = vi.fn(async (key: string) => {
    counts.delete(key);
  });
  return { hit, clear };
}
const LIVE = { PIPELINE_MOVES: "live" };

describe("createOpportunityMoverFrom", () => {
  it("counts every move against the tenant before anything else and fails closed", async () => {
    const { d, requests } = deps();
    const { hit, clear } = counter();
    const move = createOpportunityMoverFrom(() => d, hit, clear, LIVE);
    expect(await move("t1", input)).toBe("moved");
    expect(hit).toHaveBeenCalledWith("highlevel-opportunity-move:t1", OPPORTUNITY_MOVES_PER_MINUTE, 60_000, expect.any(Date));

    const blocked = createOpportunityMoverFrom(() => d, vi.fn(async () => false), clear, LIVE);
    expect(await blocked("t1", input)).toBe("busy");
    const broken = createOpportunityMoverFrom(() => d, vi.fn(async () => {
      throw new Error("db");
    }), clear, LIVE);
    expect(await broken("t1", input)).toBe("unavailable");
    const noEnv = createOpportunityMoverFrom(() => {
      throw new Error("env");
    }, counter().hit, clear, LIVE);
    expect(await noEnv("t1", input)).toBe("unavailable");
    expect(requests.updateStage).toHaveBeenCalledTimes(1);
  });

  it.each([{}, { PIPELINE_MOVES: "" }, { PIPELINE_MOVES: "LIVE" }, { PIPELINE_MOVES: "test" }])("refuses to write outside live mode (%j), before any call", async (env) => {
    const { d, requests } = deps();
    const { hit, clear } = counter();
    const move = createOpportunityMoverFrom(() => d, hit, clear, env);
    expect(await move("t1", input)).toBe("unavailable");
    expect(hit).not.toHaveBeenCalled();
    expect(requests.opportunity).not.toHaveBeenCalled();
    expect(requests.updateStage).not.toHaveBeenCalled();
  });

  it("lets only one move of the same deal run at a time: two parallel calls write once", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { d, requests } = deps({
      opportunity: vi.fn(async () => {
        await gate;
        return json({ opportunity: opp() });
      }),
    });
    const { hit, clear } = counter();
    const move = createOpportunityMoverFrom(() => d, hit, clear, LIVE);
    const first = move("t1", input);
    const second = move("t1", input);
    expect(await second).toBe("busy");
    release();
    expect(await first).toBe("moved");
    expect(requests.updateStage).toHaveBeenCalledTimes(1);
    expect(hit).toHaveBeenCalledWith("highlevel-opportunity-move-deal:t1:o1", 1, expect.any(Number), expect.any(Date));
  });

  it("frees the deal after a clear answer, so a quick Undo can follow, but keeps it after an unsure write", async () => {
    const { d } = deps();
    const { hit, clear } = counter();
    const move = createOpportunityMoverFrom(() => d, hit, clear, LIVE);
    expect(await move("t1", input)).toBe("moved");
    expect(clear).toHaveBeenCalledWith("highlevel-opportunity-move-deal:t1:o1");
    expect(await move("t1", input)).toBe("moved");

    const unsure = deps({ updateStage: vi.fn(async () => json({}, 502)) });
    const c = counter();
    const shaky = createOpportunityMoverFrom(() => unsure.d, c.hit, c.clear, LIVE);
    expect(await shaky("t1", input)).toBe("unsure");
    expect(await shaky("t1", input)).toBe("busy");
    expect(unsure.requests.updateStage).toHaveBeenCalledTimes(1);
  });

  it("a different deal of the same tenant is not blocked", async () => {
    const { d } = deps({ opportunity: vi.fn(async (_t: string, id: string) => json({ opportunity: opp({ id }) })) });
    const { hit, clear } = counter();
    const move = createOpportunityMoverFrom(() => d, hit, clear, LIVE);
    const results = await Promise.all([move("t1", input), move("t1", { ...input, opportunityId: "o2" })]);
    expect(results).toEqual(["moved", "moved"]);
  });
});
