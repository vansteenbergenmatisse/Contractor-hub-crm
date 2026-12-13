// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SignInForm } from "../../../src/features/auth/components/SignInForm";
import { SignInCode } from "../../../src/features/auth/components/SignInCode";

const replace = vi.fn();
const push = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh, replace }) }));

// Review fixes on /sign-in: the code preview ("who am I signing into"), more error messages, the
// installed app without HighLevel, and the same navigation for every success.
const PREVIEW = "/api/auth/device-sign-in-code-preview";
const REDEEM = "/api/auth/device-sign-in-code";
const PERSON = { kind: "pairing", person: "o•••@example.test", business: "Sample Roofing", sameAsCurrent: null };

type Answer = number | { status: number; body: unknown } | "offline";
function stubFetch(answers: Record<string, Answer>) {
  const fetchMock = vi.fn(async (url: string) => {
    const answer = answers[url] ?? 200;
    if (answer === "offline") throw new Error("offline");
    if (typeof answer === "number") return new Response("{}", { status: answer });
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, calls: (url: string) => fetchMock.mock.calls.filter(([u]) => u === url) as unknown as Array<[string, RequestInit]> };
}

function stubStandalone(standalone: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: standalone && query.includes("standalone"), media: query, addEventListener() {}, removeEventListener() {} }));
}

beforeEach(() => {
  replace.mockClear();
  push.mockClear();
  refresh.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

const typeCode = (value: string) => {
  fireEvent.change(screen.getByLabelText("Code"), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in with this code" }));
};

describe("the code preview", () => {
  it("shows who the code signs in, and only Continue redeems it", async () => {
    const { calls } = stubFetch({ [PREVIEW]: { status: 200, body: PERSON }, [REDEEM]: 200 });
    render(<SignInCode startOpen />);
    typeCode("abcd efgh");
    expect(await screen.findByText("This code signs in o•••@example.test at Sample Roofing.")).toBeInTheDocument();
    expect(calls(REDEEM)).toHaveLength(0);
    expect(JSON.parse(calls(PREVIEW)[0][1].body as string)).toEqual({ code: "ABCDEFGH" });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(JSON.parse(calls(REDEEM)[0][1].body as string)).toEqual({ code: "ABCDEFGH" });
  });

  it("names only the person when the business is unknown", async () => {
    stubFetch({ [PREVIEW]: { status: 200, body: { ...PERSON, business: null } } });
    render(<SignInCode startOpen />);
    typeCode("ABCD-EFGH");
    expect(await screen.findByText("This code signs in o•••@example.test.")).toBeInTheDocument();
  });

  it("Use another code goes back to the input", async () => {
    stubFetch({ [PREVIEW]: { status: 200, body: PERSON } });
    render(<SignInCode startOpen />);
    typeCode("ABCD-EFGH");
    fireEvent.click(await screen.findByRole("button", { name: "Use another code" }));
    expect(screen.getByLabelText("Code")).toBeInTheDocument();
  });

  it("a wrong code still shows the generic error", async () => {
    stubFetch({ [PREVIEW]: 403 });
    render(<SignInCode startOpen />);
    typeCode("ABCD-EFGH");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("That code did not work. Make a new one in the CRM: Open on my phone or laptop."));
  });

  it("a refused Continue goes back to the input with the generic error", async () => {
    stubFetch({ [PREVIEW]: { status: 200, body: PERSON }, [REDEEM]: 403 });
    render(<SignInCode startOpen />);
    typeCode("ABCD-EFGH");
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("That code did not work."));
    expect(replace).not.toHaveBeenCalled();
  });

  it.each([
    [500, "Something went wrong. Try again."],
    ["offline" as const, "No connection. Check your internet and try again."],
    [429, "Too many tries. Wait a minute and try again."],
  ])("explains a %s answer to the preview", async (answer, text) => {
    stubFetch({ [PREVIEW]: answer });
    render(<SignInCode startOpen />);
    typeCode("ABCD-EFGH");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(text));
  });

  it.each([
    [500, "Something went wrong. Try again."],
    ["offline" as const, "No connection. Check your internet and try again."],
  ])("explains a %s answer to Continue", async (answer, text) => {
    stubFetch({ [PREVIEW]: { status: 200, body: PERSON }, [REDEEM]: answer });
    render(<SignInCode startOpen />);
    typeCode("ABCD-EFGH");
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(text));
  });
});

describe("SignInForm", () => {
  it("in the installed app without HighLevel: one code form and the password form", async () => {
    stubStandalone(true);
    render(<SignInForm />);
    await waitFor(() => expect(screen.getAllByLabelText("Code")).toHaveLength(1));
    expect(screen.queryByRole("button", { name: "Sign in with a code" })).toBeNull();
    expect(screen.getByLabelText("Email")).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
  });
});
