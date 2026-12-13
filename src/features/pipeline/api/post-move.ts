import type { StageMoveInput } from "../types";

// The browser side of POST /api/pipeline/move. Every answer but "moved" puts the card back.
export type MoveAnswer = "moved" | "stale" | "not_found" | "refused" | "unsure" | "reconnect" | "unavailable" | "busy" | "test_mode" | "forbidden";

const SETTLED: readonly string[] = ["moved", "stale", "not_found", "refused", "unsure", "reconnect", "unavailable"];
const MOVE_TIMEOUT_MS = 30_000;

// The short line the board shows when a move did not stick. The card is back in its old stage.
export const MOVE_PROBLEM: Record<Exclude<MoveAnswer, "moved">, string> = {
  stale: "Not moved: this deal changed in your CRM. Refresh to see where it is now.",
  not_found: "Not moved: this deal is no longer in this pipeline. Refresh the page.",
  refused: "Not moved: your CRM did not accept the change. Try again.",
  unsure: "We could not confirm the move. Refresh to see where the deal is now.",
  reconnect: "Not moved: your CRM connection needs attention. Ask your account admin to reconnect it.",
  unavailable: "Not moved: your CRM can't be reached right now. Try again in a moment.",
  busy: "Not moved: too many moves at once. Wait a minute and try again.",
  test_mode: "Not moved: moves are not sent to HighLevel here.",
  forbidden: "Not moved: this account can't move deals.",
};

export async function postStageMove(input: StageMoveInput): Promise<MoveAnswer> {
  try {
    const response = await fetch("/api/pipeline/move", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
      credentials: "same-origin",
      redirect: "error",
      signal: AbortSignal.timeout(MOVE_TIMEOUT_MS),
    });
    if (response.status === 429) return "busy";
    if (response.status === 404) return "test_mode";
    if (response.status === 401 || response.status === 403) return "forbidden";
    if (!response.ok) return response.status >= 500 ? "unsure" : "refused";
    const json = (await response.json()) as { status?: unknown };
    return typeof json.status === "string" && SETTLED.includes(json.status) ? (json.status as MoveAnswer) : "unsure";
  } catch {
    // The request may have reached the server.
    return "unsure";
  }
}
