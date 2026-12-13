"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { useGestures, useShell, useUndoShortcut } from "@/features/app-shell";
import { canUndoLive, initialLiveMoves, liveBoardColumns, liveMovesReducer, type PipelineMovesMode } from "../api/live-moves";
import { MOVE_PROBLEM, postStageMove } from "../api/post-move";
import { liveStagePlans } from "../api/stage-plan";
import type { LiveColumn } from "../types";

// Null: the board is read-only (an admin's View as client).
export type LiveMovesSetup = { mode: PipelineMovesMode } | null;

const NO_LATER = "Not moved: this pipeline has no Check Back Later stage.";
const NO_LOST = "Not moved: this pipeline has no Lost stage.";

// The moves of the real board. Every change of a card's stage passes through `run`: the card moves on
// screen at once, a screen reader is told, and in live mode the server writes it to HighLevel. Any
// answer but "moved" puts the card back with a short line. In test mode nothing leaves the browser.
export function useLiveMoves(columns: readonly LiveColumn[], pipelineId: string, setup: LiveMovesSetup) {
  const [state, dispatch] = useReducer(liveMovesReducer, undefined, initialLiveMoves);
  const { askReason } = useShell();
  const { say } = useGestures();
  const board = useMemo(() => liveBoardColumns(columns, state), [columns, state]);
  const plans = useMemo(() => liveStagePlans(columns.map((c) => c.name)), [columns]);
  const latest = useRef({ board, state, columns });
  useEffect(() => {
    latest.current = { board, state, columns };
  });
  const mode = setup?.mode ?? null;
  // Kept in step synchronously, so two presses before the next render cannot send the same card twice
  // or start the second from a stale column.
  const inFlight = useRef(new Set<string>());
  const placed = useRef(new Map<string, number>());

  const where = useCallback((id: string) => {
    for (const column of latest.current.board) {
      const found = column.cards.find((x) => x.card.id === id);
      if (found) return { column: placed.current.get(id) ?? found.column, name: found.card.name, pending: inFlight.current.has(id) };
    }
    return null;
  }, []);

  const send = useCallback(
    (id: string, from: number, to: number, name: string, undone: boolean) => {
      const cols = latest.current.columns;
      say(undone ? `Undone. ${name} is back in ${cols[to].name}.` : `${name} moved to ${cols[to].name}.`);
      placed.current.set(id, to);
      if (mode !== "live") {
        dispatch({ type: "settle", id });
        return;
      }
      inFlight.current.add(id);
      void postStageMove({ opportunityId: id, pipelineId, fromStageId: cols[from].id, toStageId: cols[to].id }).then((answer) => {
        inFlight.current.delete(id);
        if (answer === "moved") {
          dispatch({ type: "settle", id });
          return;
        }
        if (placed.current.get(id) === to) placed.current.set(id, from);
        dispatch({ type: "fail", id, from, to, message: MOVE_PROBLEM[answer] });
        say(`${name} is back in ${cols[from].name}. ${MOVE_PROBLEM[answer]}`);
      });
    },
    [mode, pipelineId, say],
  );

  const move = useCallback(
    (id: string, to: number) => {
      if (!mode) return;
      const at = where(id);
      if (!at || at.pending || at.column === to || to < 0 || to >= latest.current.columns.length) return;
      dispatch({ type: "move", id, from: at.column, to });
      send(id, at.column, to, at.name, false);
    },
    [mode, where, send],
  );

  const undo = useCallback(() => {
    const s = latest.current.state;
    if (!mode || !canUndoLive(s) || !s.last) return;
    const { id, from, to } = s.last;
    const at = where(id);
    if (!at || at.pending) return;
    const name = at.name;
    dispatch({ type: "undo" });
    send(id, to, from, name, true);
  }, [mode, where, send]);

  // ⌘Z (Ctrl Z) runs the same Undo as the button, while that button shows.
  useUndoShortcut(mode && canUndoLive(state) ? undo : null);

  // The trash: the design's reason sheet. "Ask again later" goes to Check Back Later, the other four
  // reasons to Lost. The reason itself is not written to HighLevel.
  const lose = useCallback(
    (id: string) => {
      const at = where(id);
      if (!mode || !at || at.pending) return;
      askReason({
        name: at.name,
        onPick: (reason) => {
          const plan = plans[at.column];
          const to = reason === "later" ? plan.later : plan.lost;
          if (to === null) dispatch({ type: "error", message: reason === "later" ? NO_LATER : NO_LOST });
          // Already in Check Back Later: `move` does nothing.
          else move(id, to);
        },
      });
    },
    [mode, where, askReason, plans, move],
  );

  return { state, board, plans, canMove: !!mode, mode, move, undo, lose, canUndo: !!mode && canUndoLive(state) };
}
