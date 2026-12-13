import { describe, expect, it } from "vitest";
import { canUndoLive, initialLiveMoves, liveBoardColumns, liveMovesReducer, pipelineMovesMode, type LiveColumn } from "@/features/pipeline";

// All values are fake.
const card = (id: string) => ({ id, name: `Name ${id}`, init: "N", detail: "", amount: "", since: "2 days in this stage" });
const columns: LiveColumn[] = [
  { id: "s0", name: "New Lead", cards: [card("a"), card("b")] },
  { id: "s1", name: "Estimate Booked", cards: [card("c")] },
  { id: "s2", name: "Lost", cards: [] },
];
const ids = (cols: ReturnType<typeof liveBoardColumns>) => cols.map((c) => c.cards.map((x) => x.card.id));

describe("pipelineMovesMode", () => {
  it("is live only for exactly 'live'; anything else, also unset, is test mode", () => {
    expect(pipelineMovesMode({ PIPELINE_MOVES: "live" })).toBe("live");
    for (const value of [undefined, "", "LIVE", " live", "true", "test", "on"]) expect(pipelineMovesMode({ PIPELINE_MOVES: value })).toBe("test");
    expect(pipelineMovesMode({})).toBe("test");
  });
});

describe("liveMovesReducer", () => {
  it("moves a card at once and puts it first in its new column, marked as pending", () => {
    const s = liveMovesReducer(initialLiveMoves(), { type: "move", id: "b", from: 0, to: 1 });
    const cols = liveBoardColumns(columns, s);
    expect(ids(cols)).toEqual([["a"], ["b", "c"], []]);
    expect(cols[1].cards[0]).toMatchObject({ moved: true, pending: true, rank: 0 });
    expect(cols[1].cards[1]).toMatchObject({ moved: false, pending: false, rank: 1 });
    expect(s.last).toEqual({ id: "b", from: 0, to: 1, undo: false });
    expect(canUndoLive(s)).toBe(false);
  });

  it("allows Undo once the move settled, and Undo moves it back as a new move", () => {
    let s = liveMovesReducer(initialLiveMoves(), { type: "move", id: "b", from: 0, to: 1 });
    s = liveMovesReducer(s, { type: "settle", id: "b" });
    expect(canUndoLive(s)).toBe(true);
    s = liveMovesReducer(s, { type: "undo" });
    expect(ids(liveBoardColumns(columns, s))).toEqual([["b", "a"], ["c"], []]);
    expect(s.last).toEqual({ id: "b", from: 1, to: 0, undo: true });
    expect(canUndoLive(liveMovesReducer(s, { type: "settle", id: "b" }))).toBe(false);
  });

  it("ignores a move of a card that is still pending, or to the stage it is in", () => {
    const s = liveMovesReducer(initialLiveMoves(), { type: "move", id: "b", from: 0, to: 1 });
    expect(liveMovesReducer(s, { type: "move", id: "b", from: 1, to: 2 })).toBe(s);
    const t = initialLiveMoves();
    expect(liveMovesReducer(t, { type: "move", id: "a", from: 0, to: 0 })).toBe(t);
  });

  it("a failed move puts the card back, drops the Undo and keeps a short error", () => {
    let s = liveMovesReducer(initialLiveMoves(), { type: "move", id: "b", from: 0, to: 2 });
    s = liveMovesReducer(s, { type: "fail", id: "b", from: 0, to: 2, message: "Not moved." });
    expect(ids(liveBoardColumns(columns, s))).toEqual([["a", "b"], ["c"], []]);
    expect(s.last).toBeNull();
    expect(s.error).toBe("Not moved.");
    expect(s.pending).toEqual([]);
    // The next move clears the error.
    expect(liveMovesReducer(s, { type: "move", id: "a", from: 0, to: 1 }).error).toBe("");
  });

  it("a failed Undo puts the card back where it was moved to", () => {
    let s = liveMovesReducer(initialLiveMoves(), { type: "move", id: "b", from: 0, to: 1 });
    s = liveMovesReducer(s, { type: "settle", id: "b" });
    s = liveMovesReducer(s, { type: "undo" });
    s = liveMovesReducer(s, { type: "fail", id: "b", from: 1, to: 0, message: "x" });
    expect(ids(liveBoardColumns(columns, s))).toEqual([["a"], ["b", "c"], []]);
  });

  it("a card that is no longer on the board after a refresh is left out", () => {
    const s = liveMovesReducer(initialLiveMoves(), { type: "move", id: "zz", from: 0, to: 1 });
    expect(ids(liveBoardColumns(columns, s))).toEqual([["a", "b"], ["c"], []]);
  });
});
