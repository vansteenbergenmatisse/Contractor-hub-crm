import { Suspense } from "react";
import { hitRateLimit } from "@/features/auth";
import { createTenantPipelineReader } from "@/features/highlevel";
import { LivePipelinePage, LivePipelineSkeleton, loadPipeline, pipelineMovesMode } from "@/features/pipeline";
import { getRequestUser } from "../../session";

export const dynamic = "force-dynamic";

type Search = Promise<{ pipeline?: string | string[] }>;

// The signed-in tenant's board. The tenant comes from the session only; `pipeline` only picks among
// that tenant's own pipelines. An admin's client view reads without refreshing the client's token and
// cannot move cards. PIPELINE_MOVES decides whether a move is sent to HighLevel ("live") or stays on
// screen (test mode, the default).
async function PipelineData({ searchParams }: { searchParams: Search }) {
  const [user, { pipeline }] = await Promise.all([getRequestUser(), searchParams]);
  const read = user?.viewing ? createTenantPipelineReader(hitRateLimit, { viewerId: user.id }) : createTenantPipelineReader(hitRateLimit);
  const result = await loadPipeline(user?.tenantId, read, typeof pipeline === "string" ? pipeline : undefined);
  const canMove = !!user && !user.viewing && (user.role === "owner" || user.role === "office") && !!user.tenantId;
  return <LivePipelinePage result={result} moves={canMove ? { mode: pipelineMovesMode() } : null} />;
}

export default function Page({ searchParams }: { searchParams: Search }) {
  return (
    <Suspense fallback={<LivePipelineSkeleton />}>
      <PipelineData searchParams={searchParams} />
    </Suspense>
  );
}
