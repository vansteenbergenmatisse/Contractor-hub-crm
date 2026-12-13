import { describe, expect, it } from "vitest";
import { STAGES, knownStageOf, liveStageOptions, liveStagePlans, normaliseStageName } from "@/features/pipeline";

// JCR's pipeline, in HighLevel order.
const JCR = ["New Lead", "Following Up", "Estimate Booked", "Quote to Send", "Quote Sent", "Job to Schedule", "Job Scheduled", "Job Done", "Payment Due", "Check Back Later", "Lost"];

describe("normaliseStageName / knownStageOf", () => {
  it("matches the 11 known stages whatever the case, spacing or punctuation", () => {
    expect(normaliseStageName("  Job  To-Schedule ")).toBe("job to schedule");
    expect(normaliseStageName("Check back & later")).toBe("check back and later");
    expect(knownStageOf("NEW LEAD")).toBe(0);
    expect(knownStageOf("job-done")).toBe(7);
    expect(knownStageOf("Check Back Later")).toBe(9);
    expect(knownStageOf("lost")).toBe(10);
    expect(STAGES.map((s) => knownStageOf(s.name))).toEqual(STAGES.map((s) => s.index));
  });

  it("does not guess at a name it does not know", () => {
    expect(knownStageOf("Follow up")).toBe(-1);
    expect(knownStageOf("Won")).toBe(-1);
    expect(knownStageOf("")).toBe(-1);
  });
});

describe("liveStagePlans on the known pipeline", () => {
  const plans = liveStagePlans(JCR);

  it("gives each stage the design's main button, pointing at the tenant's own column", () => {
    expect(plans.map((p) => p.main && `${p.main.label}>${JCR[p.main.to]}`)).toEqual([
      "Book visit>Estimate Booked",
      "Book visit>Estimate Booked",
      "Visit done>Quote to Send",
      "Approve>Quote Sent",
      "Accepted>Job to Schedule",
      "Book job>Job Scheduled",
      "Job done>Job Done",
      "Invoice>Payment Due",
      "Mark paid>Check Back Later",
      "Reopen>New Lead",
      "Reopen>New Lead",
    ]);
  });

  it("offers Wait (Check Back Later) only where it is not the main button or the current stage", () => {
    expect(plans.map((p) => p.wait)).toEqual([9, 9, 9, 9, 9, 9, 9, 9, null, null, null]);
  });

  it("offers the trash (Lost) on every card except a Lost one", () => {
    expect(plans.map((p) => p.lost)).toEqual([10, 10, 10, 10, 10, 10, 10, 10, 10, 10, null]);
  });

  it("maps 'Ask again later' to Check Back Later; a card already there stays in its own column", () => {
    expect(plans[0].later).toBe(9);
    expect(plans[9].later).toBe(9);
    expect(plans[10].later).toBe(9);
  });

  it("treats every Lost or Check Back Later column as parked when a name is used twice", () => {
    const p = liveStagePlans(["New Lead", "Lost", "Check Back Later", "Lost", "check back later"]);
    expect(p[3]).toEqual({ main: { label: "Reopen", to: 0 }, wait: null, lost: null, later: 2 });
    expect(p[4]).toEqual({ main: { label: "Reopen", to: 0 }, wait: null, lost: 1, later: 4 });
    expect(p[0]).toEqual({ main: null, wait: 2, lost: 1, later: 2 });
  });

  it("follows the tenant's order, not the design's, when stages are reordered or missing", () => {
    const names = ["Lost", "New Lead", "Estimate Booked", "Job Done"];
    const p = liveStagePlans(names);
    expect(p[1].main).toEqual({ label: "Book visit", to: 2 });
    // Estimate Booked's target (Quote to Send) is missing: the next column instead.
    expect(p[2].main).toEqual({ label: "Next stage", to: 3 });
    // Job Done's target (Payment Due) is missing and it is the last column.
    expect(p[3].main).toBeNull();
    expect(p[0].main).toEqual({ label: "Reopen", to: 1 });
    expect(p.map((x) => x.wait)).toEqual([null, null, null, null]);
    expect(p.map((x) => x.lost)).toEqual([null, 0, 0, 0]);
  });
});

describe("liveStagePlans on an unknown pipeline", () => {
  it("has only Next stage, and no Wait or trash without those stages", () => {
    const p = liveStagePlans(["Inbound", "Qualified", "Won"]);
    expect(p.map((x) => x.main)).toEqual([{ label: "Next stage", to: 1 }, { label: "Next stage", to: 2 }, null]);
    expect(p.every((x) => x.wait === null && x.lost === null && x.later === null)).toBe(true);
  });

  it("skips a Lost or Check Back Later column for Next stage, and adds Wait and trash when they exist", () => {
    const p = liveStagePlans(["Inbound", "Lost", "Won", "Check back later"]);
    expect(p[0].main).toEqual({ label: "Next stage", to: 2 });
    expect(p[2].main).toBeNull();
    expect(p[0].wait).toBe(3);
    expect(p[0].lost).toBe(1);
  });
});

describe("liveStageOptions", () => {
  it("lists every other column, none blocked", () => {
    expect(liveStageOptions(["A", "B", "C"], 1)).toEqual([{ index: 0, name: "A" }, { index: 2, name: "C" }]);
  });
});
