import { parseEnv } from "@/shared/config";
import { readLocationState } from "../db/token-store";
import { HighLevelHttpError } from "./client";
import { parsePipelines } from "./pipeline-read";
import { getTokenService } from "./routes";
import { TokenServiceError } from "./token-service";

// The one opportunity write the Pipeline board makes: a new stage (PUT /opportunities/{id} with
// pipelineId and pipelineStageId). A stage change fires the tenant's HighLevel workflows, so the
// board calls this only when PIPELINE_MOVES is "live". Shapes come from the public OpenAPI file
// apps/opportunities.json and have not been seen on a real answer (docs/greenlane/hl-api-notes.md).

// The only Version the OpenAPI file lists for these paths.
const OPPORTUNITY_API_VERSION = "2021-07-28";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
// Proposal, not a measured number: stage writes per tenant per minute.
export const OPPORTUNITY_MOVES_PER_MINUTE = 60;
const MOVE_WINDOW_MS = 60_000;
// One move per deal at a time. Longer than the three calls of one move (10 s timeout each). Given back
// after a clear answer; kept after an unsure write, so a replay cannot write the stage twice.
export const OPPORTUNITY_MOVE_CLAIM_MS = 45_000;
// HighLevel answered and did not apply the write. Anything else may have applied it.
const CLEAR_REFUSALS = new Set([400, 401, 403, 404, 409, 422, 429]);
const NOT_THIS_TENANTS = new Set([400, 403, 404, 422]);

export type OpportunityMoveInput = { opportunityId: string; pipelineId: string; fromStageId: string; toStageId: string };
// moved: HighLevel took the new stage, or the deal was already there (nothing written).
// stale: the deal is no longer open in `fromStageId`, so nothing was written.
// not_found: not this tenant's deal, pipeline or stage. Nothing written.
// refused: HighLevel answered the write and did not apply it.
// unsure: the write got no clear answer and may have applied.
// reconnect / unavailable: no write was sent. busy: the limit was reached, nothing sent.
export type OpportunityMoveOutcome = "moved" | "stale" | "not_found" | "refused" | "unsure" | "reconnect" | "unavailable" | "busy";
export type OpportunityStageBody = { pipelineId: string; pipelineStageId: string };
export type OpportunityMoveRequests = {
  pipelines: (accessToken: string, locationId: string) => Promise<Response>;
  opportunity: (accessToken: string, opportunityId: string) => Promise<Response>;
  updateStage: (accessToken: string, opportunityId: string, body: OpportunityStageBody) => Promise<Response>;
};
export type OpportunityMoveDeps = {
  readLocationId: (tenantId: string) => Promise<string | null>;
  // For the reads: a 401 may refresh the token and repeat the call.
  withToken: (tenantId: string, call: (accessToken: string) => Promise<Response>) => Promise<Response>;
  // For the write: the token is used once, never repeated after a 401 (a repeated PUT could fire the
  // workflows twice). A 401 counts as a clear refusal.
  withTokenOnce: (tenantId: string, call: (accessToken: string) => Promise<Response>) => Promise<Response>;
  requests: OpportunityMoveRequests;
};

const text = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};
const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

export function createOpportunityMoveRequests(baseUrl: string, doFetch: (url: string, init: RequestInit) => Promise<Response> = (url, init) => globalThis.fetch(url, init)): OpportunityMoveRequests {
  const base = baseUrl.replace(/\/+$/, "");
  const send = async (path: string, accessToken: string, method: "GET" | "PUT", body?: string): Promise<Response> => {
    try {
      return await doFetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${accessToken}`,
          version: OPPORTUNITY_API_VERSION,
          accept: "application/json",
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new HighLevelHttpError("HighLevel opportunity call could not reach HighLevel.", null);
    }
  };
  const one = (id: string) => `/opportunities/${encodeURIComponent(id)}`;
  return {
    pipelines: (token, locationId) => send(`/opportunities/pipelines?${new URLSearchParams({ locationId })}`, token, "GET"),
    opportunity: (token, id) => send(one(id), token, "GET"),
    // Only the two stage fields: nothing else on the deal is changed.
    updateStage: (token, id, body) => send(one(id), token, "PUT", JSON.stringify({ pipelineId: body.pipelineId, pipelineStageId: body.pipelineStageId })),
  };
}

class ReadRefused extends Error {
  constructor(readonly status: number) {
    super("refused");
  }
}

async function readBody(response: Response): Promise<unknown> {
  if (Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new Error("too large");
  }
  const body = await response.text();
  if (body.length > MAX_RESPONSE_BYTES) throw new Error("too large");
  return JSON.parse(body);
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new ReadRefused(response.status);
  }
  return readBody(response);
}

// Logs hold the step and the status only, never an id, a token or a response body.
function logFailure(step: string, error: unknown): void {
  const detail =
    error instanceof ReadRefused ? `status=${error.status}`
    : error instanceof HighLevelHttpError ? `status=${error.status ?? "none"}`
    : error instanceof TokenServiceError ? `code=${error.code}`
    : "other";
  console.error(`HighLevel opportunity move failed: step=${step} ${detail}`);
}

function beforeWrite(step: string, error: unknown): OpportunityMoveOutcome {
  logFailure(step, error);
  if (error instanceof TokenServiceError) return error.code === "unavailable" ? "unavailable" : "reconnect";
  const status = error instanceof ReadRefused ? error.status : error instanceof HighLevelHttpError ? error.status : null;
  if (status === 401) return "reconnect";
  if (step === "opportunity" && status !== null && NOT_THIS_TENANTS.has(status)) return "not_found";
  return "unavailable";
}

// The browser's ids are only a question. Before anything is written: the pipeline must be one of this
// tenant's location's own, both stages must be in it, and the deal must be this location's, in that
// pipeline, open and still in `fromStageId`. One attempt, no retry: a repeated stage write can fire
// the workflows twice.
export async function moveOpportunityStage(deps: OpportunityMoveDeps, tenantId: string, input: OpportunityMoveInput): Promise<OpportunityMoveOutcome> {
  let locationId: string | null;
  try {
    locationId = await deps.readLocationId(tenantId);
  } catch (error) {
    return beforeWrite("location", error);
  }
  if (!locationId) return "reconnect";
  const location = locationId;

  try {
    const listed = parsePipelines(await readJson(await deps.withToken(tenantId, (token) => deps.requests.pipelines(token, location))), location);
    const pipeline = listed.pipelines.find((p) => p.id === input.pipelineId);
    const has = (stageId: string) => !!pipeline?.stages.some((s) => s.id === stageId);
    if (!pipeline || !has(input.fromStageId) || !has(input.toStageId)) return "not_found";
  } catch (error) {
    return beforeWrite("pipelines", error);
  }

  try {
    const deal = record(record(await readJson(await deps.withToken(tenantId, (token) => deps.requests.opportunity(token, input.opportunityId))))?.opportunity);
    if (!deal || text(deal.id) !== input.opportunityId || deal.locationId !== location || deal.pipelineId !== input.pipelineId) return "not_found";
    if (deal.status !== "open") return "stale";
    if (deal.pipelineStageId === input.toStageId) return "moved";
    if (deal.pipelineStageId !== input.fromStageId) return "stale";
  } catch (error) {
    return beforeWrite("opportunity", error);
  }

  let response: Response;
  try {
    response = await deps.withTokenOnce(tenantId, (token) =>
      deps.requests.updateStage(token, input.opportunityId, { pipelineId: input.pipelineId, pipelineStageId: input.toStageId }),
    );
  } catch (error) {
    logFailure("write", error);
    // A token failure means nothing was sent. A request that never answered may have arrived.
    if (error instanceof TokenServiceError) return error.code === "unavailable" ? "unavailable" : "reconnect";
    return "unsure";
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    logFailure("write", new HighLevelHttpError("HighLevel opportunity write failed.", response.status));
    return CLEAR_REFUSALS.has(response.status) ? "refused" : "unsure";
  }
  let answer: unknown;
  try {
    answer = await readBody(response);
  } catch {
    // HighLevel said yes. A body that cannot be read does not undo that.
    return "moved";
  }
  const stageId = record(record(answer)?.opportunity)?.pipelineStageId;
  if (stageId !== undefined && stageId !== input.toStageId) {
    logFailure("confirm", new Error("other stage"));
    return "unsure";
  }
  return "moved";
}

export type OpportunityMoveRateLimit = (key: string, limit: number, windowMs: number, now: Date) => Promise<boolean>;
export type OpportunityMoveClaimRelease = (key: string) => Promise<void>;
type FlagEnv = Record<string, string | undefined>;

// Defence in depth: the route already refuses outside live mode, and this refuses again, before any
// limiter, token or HighLevel call. Only exactly "live" (PIPELINE_MOVES) writes. Then the tenant's
// limiter, then a claim on the deal so two moves of the same deal (two tabs, two people, a replay)
// never both write. All three fail closed.
export function createOpportunityMoverFrom(
  getDeps: () => OpportunityMoveDeps,
  hit: OpportunityMoveRateLimit,
  release: OpportunityMoveClaimRelease,
  env: FlagEnv = process.env,
) {
  return async (tenantId: string, input: OpportunityMoveInput): Promise<OpportunityMoveOutcome> => {
    if (env.PIPELINE_MOVES !== "live") {
      console.error("HighLevel opportunity move failed: step=off");
      return "unavailable";
    }
    const now = new Date();
    const claim = `highlevel-opportunity-move-deal:${tenantId}:${input.opportunityId}`;
    try {
      if (!(await hit(`highlevel-opportunity-move:${tenantId}`, OPPORTUNITY_MOVES_PER_MINUTE, MOVE_WINDOW_MS, now))) {
        console.error("HighLevel opportunity move failed: step=throttled");
        return "busy";
      }
      if (!(await hit(claim, 1, OPPORTUNITY_MOVE_CLAIM_MS, now))) {
        console.error("HighLevel opportunity move failed: step=claimed");
        return "busy";
      }
    } catch {
      console.error("HighLevel opportunity move failed: step=limiter");
      return "unavailable";
    }
    let outcome: OpportunityMoveOutcome = "unavailable";
    try {
      let deps: OpportunityMoveDeps;
      try {
        deps = getDeps();
      } catch {
        console.error("HighLevel opportunity move failed: step=env");
        return "unavailable";
      }
      outcome = await moveOpportunityStage(deps, tenantId, input);
      return outcome;
    } finally {
      // An unsure write keeps the claim until it runs out.
      if (outcome !== "unsure") await release(claim).catch(() => console.error("HighLevel opportunity move failed: step=release"));
    }
  };
}

// The tenant's own location token only (the refreshing path). Env is read per call.
export function createTenantOpportunityMover(hit: OpportunityMoveRateLimit, release: OpportunityMoveClaimRelease) {
  return createOpportunityMoverFrom(() => {
    const env = parseEnv("highlevel");
    return {
      readLocationId: async (tenantId) => (await readLocationState(tenantId, env.TOKEN_ENCRYPTION_KEY))?.locationId ?? null,
      withToken: (tenantId, call) => getTokenService().withLocationToken(tenantId, call),
      withTokenOnce: async (tenantId, call) => call(await getTokenService().getLocationToken(tenantId)),
      requests: createOpportunityMoveRequests(env.GHL_API_BASE_URL),
    };
  }, hit, release);
}
