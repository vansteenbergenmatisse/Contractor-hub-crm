import { clearRateLimit, getGuards, hitRateLimit } from "@/features/auth";
import { createTenantOpportunityMover } from "@/features/highlevel";
import { handlePipelineMove, pipelineMoveFailure, pipelineMovesMode } from "@/features/pipeline";
import { parseEnv } from "@/shared/config";

export const dynamic = "force-dynamic";

// Moves one deal to another stage in HighLevel. Only when PIPELINE_MOVES is exactly "live": a stage
// change fires the tenant's workflows. Otherwise it answers 404 and nothing is sent.
export async function POST(request: Request): Promise<Response> {
  try {
    const env = parseEnv("auth");
    return await handlePipelineMove(request, {
      appOrigin: new URL(env.APP_URL).origin,
      currentUser: (req) => getGuards().currentUser(req),
      hit: hitRateLimit,
      now: () => new Date(),
      mode: () => pipelineMovesMode(),
      move: (tenantId, input) => createTenantOpportunityMover(hitRateLimit, clearRateLimit)(tenantId, input),
    });
  } catch {
    return pipelineMoveFailure();
  }
}
