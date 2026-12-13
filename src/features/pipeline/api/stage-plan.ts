import { CHECK_BACK_LATER, LOST, STAGES } from "./stages";
import type { StageOption } from "./stage-move";

// The buttons of a card on the real board. The stages are the tenant's own, in HighLevel order. A
// stage whose name matches one of the 11 known stages (after normalising) gets the design's main
// button, pointing at the tenant's column of the same name. Any other stage gets "Next stage" (the
// next column). Wait and the trash appear only when the pipeline has a Check Back Later or a Lost
// stage: the board only ever changes a deal's stage, never its status.

export type LiveStagePlan = {
  // The main button and the column it moves the card to. Null: no button.
  main: { label: string; to: number } | null;
  // Column of Check Back Later for the Wait button, or null when Wait is not shown.
  wait: number | null;
  // Column of Lost for the trash button, or null when the trash is not shown.
  lost: number | null;
  // Column the reason "Ask again later" moves to (its own column when it is in Check Back Later
  // already), or null when the pipeline has none.
  later: number | null;
};

export const NEXT_STAGE_LABEL = "Next stage";
const REOPEN_LABEL = "Reopen";

export function normaliseStageName(name: string): string {
  return name.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
}

const KNOWN = new Map(STAGES.map((s) => [normaliseStageName(s.name), s.index]));

// The known stage (0 to 10) this name is, or -1.
export function knownStageOf(name: string): number {
  return KNOWN.get(normaliseStageName(name)) ?? -1;
}

export function liveStagePlans(names: readonly string[]): LiveStagePlan[] {
  const known = names.map(knownStageOf);
  const columnOf = (stage: number) => known.indexOf(stage);
  const cbl = columnOf(CHECK_BACK_LATER);
  const lost = columnOf(LOST);
  // Every column with that name counts, also when a pipeline has two of them.
  const isCbl = (c: number) => known[c] === CHECK_BACK_LATER;
  const isLost = (c: number) => known[c] === LOST;
  const parked = (c: number) => isCbl(c) || isLost(c);
  const nextAfter = (c: number) => {
    for (let n = c + 1; n < names.length; n += 1) if (!parked(n)) return n;
    return -1;
  };

  return names.map((_, c) => {
    const k = known[c];
    let main: LiveStagePlan["main"] = null;
    if (k === CHECK_BACK_LATER || k === LOST) {
      const target = columnOf(0) >= 0 ? columnOf(0) : names.findIndex((__, n) => !parked(n));
      if (target >= 0 && target !== c) main = { label: REOPEN_LABEL, to: target };
    } else {
      const target = k >= 0 ? columnOf(STAGES[k].button.to) : -1;
      if (target >= 0 && target !== c) main = { label: STAGES[k].button.label, to: target };
      else {
        const next = nextAfter(c);
        if (next >= 0) main = { label: NEXT_STAGE_LABEL, to: next };
      }
    }
    return {
      main,
      wait: cbl >= 0 && !parked(c) && !(main && isCbl(main.to)) ? cbl : null,
      lost: lost >= 0 && !isLost(c) ? lost : null,
      // A card already in Check Back Later stays where it is (no move, no error).
      later: isCbl(c) ? c : cbl >= 0 ? cbl : null,
    };
  });
}

// What the stage sheet lists for a card in column `from`: every other column of the tenant's pipeline.
export function liveStageOptions(names: readonly string[], from: number): StageOption[] {
  return names.flatMap((name, index) => (index === from ? [] : [{ index, name }]));
}
