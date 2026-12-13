"use client";

import type { LiveMovesSetup } from "../hooks/use-live-moves";
import type { PipelineResult } from "../types";
import { LivePipelineBoard } from "./LivePipelineBoard";
import { LivePipelineStatus } from "./LivePipelineStatus";

// Page content only. The shell adds the .fd-view wrapper. The server page loads `result` and decides
// `moves`: null (or left out) is read-only, { mode } lets a client user move cards.
export function LivePipelinePage({ result, moves = null }: { result: PipelineResult; moves?: LiveMovesSetup }) {
  if (result.state === "ready") return <LivePipelineBoard key={result.pipelineId} result={result} moves={moves} />;
  if (result.state === "empty") return <LivePipelineStatus state="empty" pipelines={result.pipelines} current={result.pipelineId} />;
  return <LivePipelineStatus state={result.state} />;
}
