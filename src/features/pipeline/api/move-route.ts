import type { StageMoveInput, StageMoveOutcome } from "../types";
import type { PipelineMovesMode } from "./live-moves";

// POST /api/pipeline/move: one card's new stage. User and tenant come from the session only; the
// body names the deal and the stages, and HighLevel's own data is read again before the write
// (highlevel/api/opportunity-move.ts). Client users only: an admin, also in View as client, is refused.
// In test mode (PIPELINE_MOVES not "live") the route answers as if it did not exist.

const MAX_BODY_BYTES = 1024;
const MINUTE_MS = 60_000;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const FIELDS = ["opportunityId", "pipelineId", "fromStageId", "toStageId"] as const;
// Proposal, not a measured number.
export const MOVES_PER_MINUTE_PER_USER = 30;

type MoveUser = { id: string; role: "owner" | "office" | "admin"; tenantId: string | null; viewing?: boolean; agency?: boolean };
export type PipelineMoveDeps = {
  appOrigin: string;
  currentUser: (request: Request) => Promise<MoveUser | null>;
  hit: (key: string, limit: number, windowMs: number, now: Date) => Promise<boolean>;
  now: () => Date;
  mode: () => PipelineMovesMode;
  move: (tenantId: string, input: StageMoveInput) => Promise<StageMoveOutcome>;
};

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "cache-control": "no-store", "content-type": "application/json" } });

export const pipelineMoveFailure = () => reply(500, { error: "failed" });

async function readInput(request: Request): Promise<StageMoveInput | null> {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json") || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let raw = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    raw += decoder.decode(value, { stream: true });
  }
  let json: unknown;
  try {
    json = JSON.parse(raw + decoder.decode());
  } catch {
    return null;
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const body = json as Record<string, unknown>;
  if (Object.keys(body).length !== FIELDS.length) return null;
  if (!FIELDS.every((name) => typeof body[name] === "string" && ID.test(body[name] as string))) return null;
  const input = Object.fromEntries(FIELDS.map((name) => [name, body[name] as string])) as StageMoveInput;
  return input.fromStageId === input.toStageId ? null : input;
}

// One line per answer, ids only: never a name, a token or a body. Refusals are logged too.
function audit(outcome: string, user: MoveUser | null, input: StageMoveInput | null = null): void {
  console.info(JSON.stringify({
    audit: "pipeline-move",
    outcome,
    tenantId: user?.tenantId ?? null,
    userId: user?.id ?? null,
    agency: !!user?.agency,
    ...(input ? { opportunityId: input.opportunityId, pipelineId: input.pipelineId, fromStageId: input.fromStageId, toStageId: input.toStageId } : {}),
  }));
}

export async function handlePipelineMove(request: Request, deps: PipelineMoveDeps): Promise<Response> {
  // A missing Origin, "null" or another site never reaches the session lookup.
  if (request.headers.get("origin") !== deps.appOrigin) {
    audit("bad_origin", null);
    return reply(403, { error: "forbidden" });
  }
  const user = await deps.currentUser(request);
  if (!user) {
    audit("unauthorized", null);
    return reply(401, { error: "unauthorized" });
  }
  if (user.viewing || (user.role !== "owner" && user.role !== "office") || !user.tenantId) {
    audit("forbidden", user);
    return reply(403, { error: "forbidden" });
  }
  const tenantId = user.tenantId;
  if (deps.mode() !== "live") {
    audit("test_mode", user);
    return reply(404, { error: "test_mode" });
  }
  let allowed = false;
  try {
    allowed = await deps.hit(`pipeline-move-user:${user.id}`, MOVES_PER_MINUTE_PER_USER, MINUTE_MS, deps.now());
  } catch {
    console.error("Pipeline move failed: step=limiter");
  }
  if (!allowed) {
    audit("too_many", user);
    return reply(429, { error: "too_many" });
  }
  const input = await readInput(request);
  if (!input) {
    audit("invalid", user);
    return reply(400, { error: "invalid" });
  }
  let outcome: StageMoveOutcome;
  try {
    outcome = await deps.move(tenantId, input);
  } catch {
    console.error("Pipeline move failed: step=move");
    outcome = "unsure";
  }
  audit(outcome, user, input);
  if (outcome === "busy") return reply(429, { error: "too_many" });
  return reply(200, { status: outcome });
}
