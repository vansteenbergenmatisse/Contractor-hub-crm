// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("next/navigation", () => ({
  usePathname: () => "/pipeline",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
}));
const shell = vi.hoisted(() => ({ askReason: vi.fn() }));
vi.mock("@/features/app-shell", async (original) => ({
  ...(await original<typeof import("@/features/app-shell")>()),
  useSearchRows: () => {},
  useUndoShortcut: () => {},
  useShell: () => ({ sendTimer: vi.fn(), askReason: shell.askReason }),
  PageAction: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { GestureLayer } from "@/features/app-shell";
import { LivePipelinePage, type LiveMovesSetup, type PipelineResult } from "@/features/pipeline";

// JCR's stages, in HighLevel order. All names and ids are fake.
const JCR = ["New Lead", "Following Up", "Estimate Booked", "Quote to Send", "Quote Sent", "Job to Schedule", "Job Scheduled", "Job Done", "Payment Due", "Check Back Later", "Lost"];
const card = (id: string, name: string) => ({ id, name, init: "FN", detail: "", amount: "500", since: "2 days in this stage" });
const ready = (names = JCR): PipelineResult => ({
  state: "ready",
  pipelines: [{ id: "p1", name: "Sales" }],
  pipelineId: "p1",
  columns: names.map((name, i) => ({ id: `s${i}`, name, cards: i === 0 ? [card("o1", "Pat Test"), card("o2", "Sam Fake")] : [] })),
  loadedAt: "2026-03-10T12:00:00.000Z",
  complete: true,
  dropped: 0,
});
const said = vi.fn();
const page = (moves: LiveMovesSetup, result = ready()) =>
  render(<div className="fd-app"><GestureLayer onSay={said}><LivePipelinePage result={result} moves={moves} /></GestureLayer></div>);
const article = (name: string) => document.querySelector<HTMLElement>(`article[aria-label="${name}"]`);
const fetchMock = vi.fn();
const answer = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
const rect = (left: number, right: number, top = 0, bottom = 900) => ({ left, right, top, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  said.mockClear();
  shell.askReason.mockClear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true, writable: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a card on the moving board", () => {
  it("has the main next-stage button, Wait and the trash top right, nothing more", () => {
    page({ mode: "test" });
    const c = article("Pat Test")!;
    const buttons = within(c.querySelector(".fd-kbs")!).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Book visit", "Wait"]);
    expect(buttons[0]).toHaveClass("fd-btn", "fd-k1");
    const trash = within(c).getByRole("button", { name: "Move Pat Test to Lost" });
    expect(trash).toHaveClass("fd-klost");
    expect(trash.closest(".fd-kt")).not.toBeNull();
    expect(within(c).getByRole("button", { name: "Move Pat Test to another stage" })).toHaveAttribute("aria-haspopup", "dialog");
  });

  it("on a pipeline with other names has only Next stage, and no Wait or trash", () => {
    page({ mode: "test" }, ready(["Inbound", "Qualified", "Won"]));
    const c = article("Pat Test")!;
    expect(within(c.querySelector(".fd-kbs")!).getAllByRole("button").map((b) => b.textContent)).toEqual(["Next stage"]);
    expect(within(c).queryByRole("button", { name: /to Lost/ })).toBeNull();
  });

  it("is read-only without moves (View as client): only the disabled Move", () => {
    page(null);
    const buttons = within(article("Pat Test")!).getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toBeDisabled();
  });
});

describe("test mode", () => {
  it("says moves are not sent, moves on screen only, and Undo brings the card back", async () => {
    const user = userEvent.setup();
    page({ mode: "test" });
    expect(screen.getByRole("note")).toHaveTextContent("Test mode: moves are not sent to HighLevel.");
    await user.click(within(article("Pat Test")!).getByRole("button", { name: "Book visit" }));
    expect(article("Pat Test")).toHaveClass("is-s2");
    expect(within(article("Pat Test")!).getByText("Moved just now")).toBeInTheDocument();
    expect(said).toHaveBeenCalledWith("Pat Test moved to Estimate Booked.");
    const stub = document.querySelector<HTMLElement>(".fd-kstub")!;
    expect(stub).toHaveTextContent("Moved to Estimate Booked");
    expect(stub).toHaveTextContent("Test mode: not sent to HighLevel");
    expect(fetchMock).not.toHaveBeenCalled();
    await user.click(within(article("Pat Test")!).getByRole("button", { name: "Undo" }));
    expect(article("Pat Test")).toHaveClass("is-s0");
    expect(said).toHaveBeenLastCalledWith("Undone. Pat Test is back in New Lead.");
    expect(document.querySelector(".fd-kstub")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("Wait moves to Check Back Later; the trash asks the reason and moves to Lost", async () => {
    const user = userEvent.setup();
    page({ mode: "test" });
    await user.click(within(article("Sam Fake")!).getByRole("button", { name: "Wait" }));
    expect(said).toHaveBeenLastCalledWith("Sam Fake moved to Check Back Later.");
    await user.click(within(article("Pat Test")!).getByRole("button", { name: "Move Pat Test to Lost" }));
    expect(shell.askReason).toHaveBeenCalledWith(expect.objectContaining({ name: "Pat Test" }));
    act(() => shell.askReason.mock.calls[0][0].onPick("Said no"));
    expect(said).toHaveBeenLastCalledWith("Pat Test moved to Lost.");
    expect(document.querySelector(".fd-kstub")).toHaveTextContent("Moved to Lost");
    // Show opens Lost, the stage the card went to.
    await user.click(screen.getByRole("button", { name: "Show" }));
    expect(article("Pat Test")).toHaveClass("is-s0");
    expect(screen.getByRole("button", { name: /^Stage 11/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("'Ask again later' on a card already in Check Back Later does nothing and shows no error", async () => {
    const user = userEvent.setup();
    page({ mode: "test" });
    await user.click(within(article("Pat Test")!).getByRole("button", { name: "Wait" }));
    said.mockClear();
    await user.click(screen.getByRole("button", { name: "Show" }));
    await user.click(within(article("Pat Test")!).getByRole("button", { name: "Move Pat Test to Lost" }));
    act(() => shell.askReason.mock.calls[0][0].onPick("later"));
    expect(said).not.toHaveBeenCalledWith(expect.stringContaining("moved"));
    expect(screen.getByRole("alert", { hidden: true })).toHaveTextContent("");
  });

  it("'Ask again later' in the reason sheet moves to Check Back Later", async () => {
    const user = userEvent.setup();
    page({ mode: "test" });
    await user.click(within(article("Pat Test")!).getByRole("button", { name: "Move Pat Test to Lost" }));
    act(() => shell.askReason.mock.calls[0][0].onPick("later"));
    expect(said).toHaveBeenLastCalledWith("Pat Test moved to Check Back Later.");
  });

  it("the stage sheet lists the tenant's other stages and moves there", async () => {
    const user = userEvent.setup();
    page({ mode: "test" });
    await user.click(within(article("Pat Test")!).getByRole("button", { name: "Move Pat Test to another stage" }));
    const dialog = await screen.findByRole("dialog", { name: "Move Pat Test to" });
    const options = within(dialog).getAllByRole("button").map((b) => b.textContent);
    expect(options).toEqual([...JCR.slice(1), "Cancel"]);
    await user.click(within(dialog).getByRole("button", { name: "Quote to Send" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(article("Pat Test")).toHaveClass("is-s3");
  });

  it("drags a card with the mouse to another column", async () => {
    page({ mode: "test" });
    document.querySelectorAll<HTMLElement>(".fd-kh").forEach((h, n) => {
      h.getBoundingClientRect = () => rect(n * 200, (n + 1) * 200);
    });
    document.querySelector<HTMLElement>(".fd-kg")!.getBoundingClientRect = () => rect(0, 1000);
    const mouse = { pointerType: "mouse", button: 0, pointerId: 1 };
    const name = article("Pat Test")!.querySelector(".fd-kn")!;
    act(() => { fireEvent.pointerDown(name, { ...mouse, clientX: 50, clientY: 100 }); });
    act(() => { fireEvent.pointerMove(window, { ...mouse, clientX: 650, clientY: 100 }); });
    act(() => { fireEvent.pointerUp(window, { ...mouse, clientX: 650, clientY: 100 }); });
    expect(article("Pat Test")).toHaveClass("is-s3");
    expect(said).toHaveBeenLastCalledWith("Pat Test moved to Quote to Send.");
    // The drag swallows the click that follows it for a moment; let that pass before the next test.
    await new Promise((resolve) => setTimeout(resolve, 80));
  });
});

describe("live mode", () => {
  it("sends the move to the app's own route with the deal and the tenant's stage ids", async () => {
    fetchMock.mockImplementation(() => answer({ status: "moved" }));
    const user = userEvent.setup();
    page({ mode: "live" });
    expect(screen.queryByRole("note")).toBeNull();
    await user.click(within(article("Pat Test")!).getByRole("button", { name: "Book visit" }));
    expect(article("Pat Test")).toHaveClass("is-s2");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/pipeline/move");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ opportunityId: "o1", pipelineId: "p1", fromStageId: "s0", toStageId: "s2" });
    await waitFor(() => expect(within(article("Pat Test")!).getByRole("button", { name: "Undo" })).toBeInTheDocument());
    expect(document.querySelector(".fd-kstub")).toHaveTextContent("Saved in your CRM");
    await user.click(within(article("Pat Test")!).getByRole("button", { name: "Undo" }));
    expect(JSON.parse((fetchMock.mock.calls[1] as [string, RequestInit])[1].body as string)).toEqual({ opportunityId: "o1", pipelineId: "p1", fromStageId: "s2", toStageId: "s0" });
  });

  it("puts the card back with a short error when the move did not stick", async () => {
    fetchMock.mockImplementation(() => answer({ status: "refused" }));
    const user = userEvent.setup();
    page({ mode: "live" });
    await user.click(within(article("Pat Test")!).getByRole("button", { name: "Book visit" }));
    await waitFor(() => expect(article("Pat Test")).toHaveClass("is-s0"));
    expect(screen.getByRole("alert")).toHaveTextContent("Not moved: your CRM did not accept the change.");
    expect(within(article("Pat Test")!).queryByRole("button", { name: "Undo" })).toBeNull();
    expect(said).toHaveBeenLastCalledWith(expect.stringContaining("Pat Test is back in New Lead."));
  });

  it("disables the card's buttons while its move is on the way", async () => {
    let finish: (r: Response) => void = () => {};
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => { finish = resolve; }));
    const user = userEvent.setup();
    page({ mode: "live" });
    await user.click(within(article("Pat Test")!).getByRole("button", { name: "Book visit" }));
    expect(article("Pat Test")).toHaveAttribute("aria-busy", "true");
    expect(within(article("Pat Test")!).getByRole("button", { name: "Visit done" })).toBeDisabled();
    await act(async () => finish(new Response(JSON.stringify({ status: "moved" }), { status: 200 })));
    await waitFor(() => expect(within(article("Pat Test")!).getByRole("button", { name: "Visit done" })).toBeEnabled());
  });

  it("two presses before the next render send the move once", async () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
    page({ mode: "live" });
    const button = within(article("Pat Test")!).getByRole("button", { name: "Book visit" });
    act(() => {
      button.click();
      button.click();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(article("Pat Test")).toHaveClass("is-s2");
  });

  it("a drag moves the card it started on, even when another card's failed move reorders the board mid-drag", async () => {
    let finish: (r: Response) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
    fetchMock.mockImplementation(() => answer({ status: "moved" }));
    const user = userEvent.setup();
    page({ mode: "live" });
    // Pat's move is on the way: Sam is now the first card of the board.
    await user.click(within(article("Pat Test")!).getByRole("button", { name: "Book visit" }));
    document.querySelectorAll<HTMLElement>(".fd-kh").forEach((h, n) => {
      h.getBoundingClientRect = () => rect(n * 200, (n + 1) * 200);
    });
    document.querySelector<HTMLElement>(".fd-kg")!.getBoundingClientRect = () => rect(0, 1000);
    const mouse = { pointerType: "mouse", button: 0, pointerId: 1 };
    act(() => { fireEvent.pointerDown(article("Sam Fake")!.querySelector(".fd-kn")!, { ...mouse, clientX: 50, clientY: 100 }); });
    act(() => { fireEvent.pointerMove(window, { ...mouse, clientX: 650, clientY: 100 }); });
    // Pat's move fails mid-drag: Pat comes back first in New Lead.
    await act(async () => finish(new Response(JSON.stringify({ status: "refused" }), { status: 200 })));
    await waitFor(() => expect(article("Pat Test")).toHaveClass("is-s0"));
    act(() => { fireEvent.pointerUp(window, { ...mouse, clientX: 650, clientY: 100 }); });
    expect(article("Sam Fake")).toHaveClass("is-s3");
    expect(article("Pat Test")).toHaveClass("is-s0");
    expect(JSON.parse((fetchMock.mock.calls[1] as [string, RequestInit])[1].body as string)).toMatchObject({ opportunityId: "o2", toStageId: "s3" });
    await new Promise((resolve) => setTimeout(resolve, 80));
  });

  it.each([
    [404, "moves are not sent"],
    [429, "too many moves"],
    [403, "can't move deals"],
  ])("a %i answer puts the card back", async (status, text) => {
    fetchMock.mockImplementation(() => answer({ error: "x" }, status));
    const user = userEvent.setup();
    page({ mode: "live" });
    await user.click(within(article("Pat Test")!).getByRole("button", { name: "Book visit" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(new RegExp(text)));
    expect(article("Pat Test")).toHaveClass("is-s0");
  });
});
