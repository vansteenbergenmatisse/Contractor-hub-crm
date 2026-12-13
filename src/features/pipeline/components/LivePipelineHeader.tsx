import type { PipelineMovesMode } from "../api/live-moves";

// The page heading of the real board. Read-only (no `mode`), the line says plainly why nothing can be
// moved. In test mode a second line says a move stays on this screen.
export function LivePipelineHeader({ noteId, mode }: { noteId?: string; mode?: PipelineMovesMode | null }) {
  return (
    <section className="fd-phd fd-in" style={{ "--i": 0 } as React.CSSProperties}>
      <h1 className="fd-pt">Pipeline</h1>
      {mode ? (
        <>
          <p className="fd-pw" id={noteId}>
            <span className="fd-wd">Your open deals. Drag a card to another stage, or use its buttons.</span>
            <span className="fd-wm">Your open deals. Tap a stage to see its customers.</span>
          </p>
          {mode === "test" ? <p className="fd-pw" role="note">Test mode: moves are not sent to HighLevel.</p> : null}
        </>
      ) : (
        <p className="fd-pw" id={noteId}>Your open deals. Moving a card is off for now, because a stage change can start an automation.</p>
      )}
    </section>
  );
}
