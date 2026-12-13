import { MAX_LIVE_RANK } from "./live-board";
import type { LiveCard, LiveColumn } from "../types";

// The moves on the real board, as pure state. A move shows at once; in live mode the server is asked
// and a failure puts the card back. Undo is a move back to where the card came from.

type FlagEnv = Record<string, string | undefined>;
export type PipelineMovesMode = "live" | "test";

// Fail safe: only exactly "live" sends a move to HighLevel (where it can fire workflows). Anything
// else, also unset, is test mode: the move stays on screen only.
export function pipelineMovesMode(env: FlagEnv = process.env): PipelineMovesMode {
  return env.PIPELINE_MOVES === "live" ? "live" : "test";
}

export type LiveLastMove = { id: string; from: number; to: number; undo: boolean };

export type LiveMovesState = {
  // Column of every card that moved, by card id. Other cards sit where the load put them.
  at: Record<string, number>;
  // Order of the moves (higher = later). A moved card sorts first in its column.
  seq: Record<string, number>;
  n: number;
  last: LiveLastMove | null;
  // Cards whose move the server has not answered yet.
  pending: string[];
  // Where a pending card was before its move (column and order; undefined = where the load put it).
  prev: Record<string, { at?: number; seq?: number }>;
  error: string;
  // Motion only: which class of a pair to use, so a repeated move plays its animation again.
  bumps: number;
};

export type LiveMovesAction =
  | { type: "move"; id: string; from: number; to: number }
  | { type: "undo" }
  | { type: "settle"; id: string }
  | { type: "fail"; id: string; from: number; to: number; message: string }
  | { type: "error"; message: string };

export function initialLiveMoves(): LiveMovesState {
  return { at: {}, seq: {}, n: 0, last: null, pending: [], prev: {}, error: "", bumps: 0 };
}

function place(s: LiveMovesState, id: string, from: number, to: number, undo: boolean): LiveMovesState {
  return {
    ...s,
    at: { ...s.at, [id]: to },
    seq: { ...s.seq, [id]: s.n + 1 },
    n: s.n + 1,
    last: { id, from, to, undo },
    pending: [...s.pending, id],
    prev: { ...s.prev, [id]: { at: s.at[id], seq: s.seq[id] } },
    error: "",
    bumps: s.bumps + 1,
  };
}

function without<T>(map: Record<string, T>, id: string): Record<string, T> {
  const next = { ...map };
  delete next[id];
  return next;
}

function restore(map: Record<string, number>, id: string, value: number | undefined): Record<string, number> {
  return value === undefined ? without(map, id) : { ...map, [id]: value };
}

export function canUndoLive(s: LiveMovesState): boolean {
  return !!s.last && !s.last.undo && !s.pending.includes(s.last.id);
}

export function liveMovesReducer(s: LiveMovesState, a: LiveMovesAction): LiveMovesState {
  switch (a.type) {
    case "move":
      if (a.from === a.to || s.pending.includes(a.id)) return s;
      return place(s, a.id, a.from, a.to, false);
    case "undo":
      if (!canUndoLive(s)) return s;
      return place(s, s.last!.id, s.last!.to, s.last!.from, true);
    case "settle":
      return s.pending.includes(a.id) ? { ...s, pending: s.pending.filter((id) => id !== a.id), prev: without(s.prev, a.id) } : s;
    case "fail": {
      const back = s.at[a.id] === a.to && s.pending.includes(a.id) ? s.prev[a.id] : undefined;
      return {
        ...s,
        at: back ? restore(s.at, a.id, back.at) : s.at,
        seq: back ? restore(s.seq, a.id, back.seq) : s.seq,
        last: s.last?.id === a.id ? null : s.last,
        pending: s.pending.filter((id) => id !== a.id),
        prev: without(s.prev, a.id),
        error: a.message,
      };
    }
    case "error":
      return { ...s, error: a.message };
  }
}

export type LiveBoardCard = { card: LiveCard; column: number; rank: number; moved: boolean; pending: boolean; isNew: boolean };
export type LiveBoardColumn = { id: string; name: string; cards: LiveBoardCard[]; stub: boolean };

// The columns as they are now: every card in the column it moved to, moved cards first (the latest
// on top), then the rest in the load's order. The note a moved card leaves takes the top row of its
// old column.
export function liveBoardColumns(columns: readonly LiveColumn[], s: LiveMovesState): LiveBoardColumn[] {
  const lists: { card: LiveCard; q: number; order: number }[][] = columns.map(() => []);
  let order = 0;
  columns.forEach((column, home) => {
    for (const card of column.cards) {
      const at = s.at[card.id];
      const c = at !== undefined && at >= 0 && at < columns.length ? at : home;
      lists[c].push({ card, q: at !== undefined ? s.seq[card.id] ?? 0 : 0, order: order++ });
    }
  });
  const stubAt = s.last && !s.last.undo && columns[s.last.from] ? s.last.from : -1;
  return columns.map((column, c) => {
    const list = lists[c].sort((x, y) => (x.q || y.q ? y.q - x.q : x.order - y.order));
    const offset = c === stubAt ? 1 : 0;
    return {
      id: column.id,
      name: column.name,
      stub: c === stubAt,
      cards: list.map((x, r) => ({
        card: x.card,
        column: c,
        rank: Math.min(r + offset, MAX_LIVE_RANK),
        moved: x.q > 0,
        pending: s.pending.includes(x.card.id),
        isNew: s.last?.id === x.card.id,
      })),
    };
  });
}

// "-a" or "-b": a repeated move plays its animation again.
export function liveMotion(s: LiveMovesState): string {
  return s.bumps % 2 ? "-a" : "-b";
}
