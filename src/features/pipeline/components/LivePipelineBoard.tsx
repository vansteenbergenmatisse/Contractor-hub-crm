"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { PageAction, useHorizontalSwipe, useRowFocus, useSearchRows } from "@/features/app-shell";
import { CHUNK_SIZE, boardChunks, chunkLabel, chunkOfStage, chunkSpan, columnScroll, liveSearchRows, slotOfStage } from "../api/live-board";
import { liveMotion } from "../api/live-moves";
import { liveStageOptions } from "../api/stage-plan";
import { useCardDrag } from "../hooks/use-card-drag";
import { useLiveBoard } from "../hooks/use-live-board";
import { useLiveMoves, type LiveMovesSetup } from "../hooks/use-live-moves";
import type { LiveColumn, PipelineResult } from "../types";
import { Arrow } from "./Arrow";
import { LivePipelineCard } from "./LivePipelineCard";
import { LivePipelineHeader } from "./LivePipelineHeader";
import { MoveStub } from "./MoveStub";
import { PipelineSwitcher } from "./PipelineSwitcher";
import { StageEmpty } from "./StageEmpty";
import { StagePicker } from "./StagePicker";

type Ready = Extract<PipelineResult, { state: "ready" }>;

const ROW_PREFIX = "pipeline-";

// The real board, on the design's classes. Computer: tabs of up to five stage columns, drag a card to
// a column. Phone: the list of stages, tap one to see its deals; the card's buttons and its stage sheet
// move it. `moves` null: read-only (an admin's View as client), nothing can be moved.
export function LivePipelineBoard({ result, moves = null }: { result: Ready; moves?: LiveMovesSetup }) {
  const { pipelines, pipelineId, complete, dropped } = result;
  const m = useLiveMoves(result.columns, pipelineId, moves);
  // The columns as they are now, after the moves on this screen.
  const columns: LiveColumn[] = useMemo(() => m.board.map((c) => ({ id: c.id, name: c.name, cards: c.cards.map((x) => x.card) })), [m.board]);
  const b = useLiveBoard(columns);
  const noteId = useId();
  const grid = useRef<HTMLDivElement | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const rows = useMemo(() => liveSearchRows(columns, pipelineId), [columns, pipelineId]);
  useSearchRows("pipeline", rows);
  useHorizontalSwipe(grid, { onSwipeLeft: b.next, onSwipeRight: b.prev, enabled: b.open });
  useRowFocus(columns[b.stage].cards.map((card) => `${ROW_PREFIX}${card.id}`));
  // On a narrow computer or tablet the board scrolls sideways: keep the chosen stage in view.
  useEffect(() => {
    const wrap = grid.current?.parentElement;
    const header = grid.current?.querySelector<HTMLElement>(".fd-kh.is-sel");
    if (!wrap || !header) return;
    const left = columnScroll({ left: header.offsetLeft, width: header.offsetWidth }, { scrollLeft: wrap.scrollLeft, viewWidth: wrap.clientWidth });
    if (left !== wrap.scrollLeft) wrap.scrollTo({ left });
  }, [b.stage]);

  const ids = useMemo(() => columns.flatMap((c) => c.cards.map((card) => card.id)), [columns]);
  // The dragged card is named by the row id read when the drag started, never by its index.
  const idOf = (row: string | null) => (row?.startsWith(ROW_PREFIX) ? row.slice(ROW_PREFIX.length) : "");
  const columnOfId = (id: string) => m.board.findIndex((c) => c.cards.some((x) => x.card.id === id));
  // Computer: drag a card to a column with the mouse. Holding over a stage tab opens that tab.
  const over = useCardDrag(grid, ids.length, {
    stage: b.stage,
    canDrag: (_i, row) => m.canMove && !!idOf(row) && !m.state.pending.includes(idOf(row)),
    canDrop: (_i, to, row) => m.canMove && columnOfId(idOf(row)) >= 0 && to !== columnOfId(idOf(row)),
    onDrop: (_i, to, row) => m.move(idOf(row), to),
    onView: (stage) => b.pick(stage),
    indexOfRow: (row) => (row?.startsWith(ROW_PREFIX) ? ids.indexOf(row.slice(ROW_PREFIX.length)) : -1),
    groupOf: chunkOfStage,
    groupFirst: (g) => g * CHUNK_SIZE,
  });

  const chunks = boardChunks(columns.length);
  const inView = chunkOfStage(b.stage);
  const chunk = chunks[inView];
  const visible = m.board.slice(chunk.first, chunk.last + 1);
  const current = columns[b.stage];
  const lineStage = over >= 0 && chunkOfStage(over) === inView ? over : b.stage;
  const count = (first: number, last: number) => columns.slice(first, last + 1).reduce((sum, column) => sum + column.cards.length, 0);
  const notes = [!complete ? "Not every deal is shown. Your CRM has the full list." : "", dropped > 0 ? `${dropped} ${dropped === 1 ? "deal" : "deals"} could not be read.` : ""].filter(Boolean);
  const last = m.state.last;
  const stub = m.canMove && last && !last.undo && chunkOfStage(last.from) === inView ? last : null;
  const stubName = stub ? m.board[stub.to]?.cards.find((x) => x.card.id === stub.id)?.card.name ?? "" : "";
  const stubPending = stub ? m.state.pending.includes(stub.id) : false;
  const pickingAt = picking ? m.board.findIndex((c) => c.cards.some((x) => x.card.id === picking)) : -1;
  const pickingName = pickingAt >= 0 ? m.board[pickingAt].cards.find((x) => x.card.id === picking)!.card.name : "";

  // The stage sheet's choice. The card may leave the screen, so focus goes to the Undo of the note it
  // leaves behind.
  const choose = useCallback(
    (to: number) => {
      if (!picking) return;
      const id = picking;
      setPicking(null);
      m.move(id, to);
      setTimeout(() => document.querySelector<HTMLElement>(".fd-kstub:not(.is-off) .fd-sun")?.focus(), 0);
    },
    [picking, m],
  );
  const undo = useCallback(() => {
    const id = m.state.last?.id;
    m.undo();
    // The pressed Undo is gone now. If focus was left there or nowhere, it goes to the card that came back.
    setTimeout(() => {
      const now = document.activeElement;
      if (now && now !== document.body) return;
      const row = document.querySelector<HTMLElement>(`[data-row-id="${ROW_PREFIX}${id}"]`);
      (row?.querySelector<HTMLElement>(".fd-k1") ?? row?.querySelector<HTMLElement>('[aria-haspopup="dialog"]'))?.focus();
    }, 0);
  }, [m]);

  const arrows = (
    <>
      <button type="button" className={"fd-ibtn fd-sprev" + (b.isFirst ? " is-dis" : "")} aria-label="Previous stage" aria-disabled={b.isFirst || undefined} onClick={b.prev}><Arrow size={20} /></button>
      <button type="button" className={"fd-ibtn" + (b.isLast ? " is-dis" : "")} aria-label="Next stage" aria-disabled={b.isLast || undefined} onClick={b.next}><Arrow size={20} /></button>
    </>
  );

  return (
    <div className={`fd-kb is-g0 is-st${slotOfStage(b.stage)}${b.open ? " is-open" : ""}`}>
      {b.open ? (
        <PageAction>
          <span className="fx-accg">
            <span className="fx-accst"><b aria-live="polite">{current.name}</b> <span>{current.cards.length}</span></span>
            {arrows}
          </span>
        </PageAction>
      ) : null}

      <LivePipelineHeader noteId={noteId} mode={m.mode} />
      <PipelineSwitcher pipelines={pipelines} current={pipelineId} />
      {notes.length > 0 ? <p className="fd-pw" role="status">{notes.join(" ")}</p> : null}
      {m.canMove ? <p className="fd-pw" role="alert" style={m.state.error ? undefined : { display: "none" }}>{m.state.error}</p> : null}

      <nav className="fd-smapw fd-in" style={{ "--i": 1 } as React.CSSProperties} aria-label="Stages">
        <div className="fd-smap">
          {chunks.map((c, j) => {
            const label = chunkLabel(c, columns.length);
            return (
              <div key={c.first} className="fd-sg" style={{ "--n": c.last - c.first + 1 } as React.CSSProperties}>
                <p className="fd-sgl">{label}</p>
                <button type="button" className={"fd-sgb" + (j === inView ? " is-on" : "")} aria-pressed={j === inView} onClick={() => b.pick(c.first)}>
                  <span className="fd-sgn">{label}</span>
                  <span className="fd-sgc">{count(c.first, c.last)}</span>
                  <span className="fd-sgs">{chunkSpan(c, columns.map((column) => column.name))}</span>
                </button>
                <div className="fd-sgt">
                  {columns.slice(c.first, c.last + 1).map((column, n) => {
                    const stage = c.first + n;
                    return (
                      <button key={column.id} type="button" className={"fd-sti" + (j === inView ? " is-in" : "") + (stage === b.stage ? " is-on" : "")} aria-pressed={stage === b.stage} onClick={() => b.pick(stage, true)}>
                        <span className="fd-kcn">{column.cards.length}</span>
                        <span className="fd-stn">{column.name}</span>
                        <Arrow size={16} />
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </nav>

      <div className="fd-snav">
        <button type="button" className="fd-link fd-sback" onClick={b.toList}><Arrow size={16} />Stages</button>
        <p className="fd-snow"><span className="fd-snn" aria-live="polite">{current.name}</span><span className="fd-kcn">{current.cards.length}</span></p>
        <span className="fd-sarr">{arrows}</span>
      </div>

      <section className="fd-kwrap fd-in" style={{ "--i": 2 } as React.CSSProperties} aria-label="The board" tabIndex={0}>
        <div className="fd-kls" aria-hidden="true">
          {visible.map((column, slot) => <i key={column.id} className={slot === slotOfStage(lineStage) ? "is-sel" : ""} />)}
        </div>
        <div ref={grid} className="fd-kg">
          {visible.map((column, slot) => (
            <header key={column.id} className={`fd-kh is-s${slot}${slot === slotOfStage(b.stage) ? " is-sel" : ""}`} data-stage={chunk.first + slot}>
              <h2 className="fd-khn">{column.name}</h2>
              <span className="fd-kcn">{column.cards.length}</span>
            </header>
          ))}
          {visible.flatMap((column, slot) =>
            column.cards.map((item) => (
              <LivePipelineCard
                key={item.card.id}
                item={item}
                slot={slot}
                noteId={noteId}
                actions={
                  m.canMove
                    ? {
                        plan: m.plans[item.column],
                        showUndo: m.canUndo && last?.id === item.card.id,
                        motion: liveMotion(m.state),
                        onMove: (to) => m.move(item.card.id, to),
                        onTrash: () => m.lose(item.card.id),
                        onUndo: undo,
                        onPick: () => setPicking(item.card.id),
                      }
                    : undefined
                }
              />
            )),
          )}
          {stub ? (
            <MoveStub
              view={{
                className: `fd-kstub is-s${slotOfStage(stub.from)} is-r0 is-new${liveMotion(m.state)}${stubPending ? " is-nou" : ""}`,
                name: stubName,
                to: columns[stub.to]?.name ?? "",
                auto: m.mode === "test" ? "Test mode: not sent to HighLevel" : stubPending ? "Saving to your CRM" : "Saved in your CRM",
                showClassName: "fd-btn fd-kshow" + (chunkOfStage(stub.to) === chunkOfStage(stub.from) ? " is-same" : ""),
              }}
              onShow={() => b.pick(stub.to, true)}
              onUndo={undo}
            />
          ) : null}
          {visible.map((column, slot) => <StageEmpty key={column.id} className={`fd-kempty is-s${slot}${column.cards.length || column.stub ? " is-off" : ""}`} />)}
        </div>
        {!b.isLast ? (
          <button type="button" className="fd-btn is-plain fd-knext" onClick={b.next}>
            <span>{`Next stage: ${columns[b.stage + 1].name} (${columns[b.stage + 1].cards.length})`}</span>
            <Arrow size={16} />
          </button>
        ) : null}
      </section>
      {picking && pickingAt >= 0 ? (
        <StagePicker name={pickingName} stage={pickingAt} options={liveStageOptions(columns.map((c) => c.name), pickingAt)} onPick={choose} onClose={() => setPicking(null)} />
      ) : null}
    </div>
  );
}
