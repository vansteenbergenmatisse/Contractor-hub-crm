// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SignInForm } from "../../../src/features/auth/components/SignInForm";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace }) }));

// /sign-in offers "Sign in with a code" for a device that cannot open a sign-in link, such as the
// CRM added to an iPhone Home Screen.
const HIGHLEVEL = { href: "https://app.example-hl.test/", direct: false };
const INSTALLED_LINE = "In the installed app, sign in with a code from your CRM on another device, or with your email and password.";
// With HighLevel (user request 2026-12-12) the code option first asks for an email to send a code to;
// the pairing code is behind "I have a code from my computer".
const INSTALLED_LINE_HL = "In the installed app, sign in with a code. We email or text it to you.";

function stubFetch(status: number) {
  const fetchMock = vi.fn(async () => new Response("{}", { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function stubStandalone(standalone: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: standalone && query.includes("standalone"), media: query, addEventListener() {}, removeEventListener() {} }));
}

beforeEach(() => replace.mockClear());
afterEach(() => vi.unstubAllGlobals());

const openCodeForm = () => {
  fireEvent.click(screen.getByRole("button", { name: "Sign in with a code" }));
  const pairing = screen.queryByRole("button", { name: "I have a code from my computer" });
  if (pairing) fireEvent.click(pairing);
};
const codeInput = () => screen.getByLabelText("Code") as HTMLInputElement;

describe("Sign in with a code on /sign-in", () => {
  it("shows the option next to Sign in with HighLevel, with HighLevel still the main action", () => {
    render(<SignInForm highLevel={HIGHLEVEL} />);
    const option = screen.getByRole("button", { name: "Sign in with a code" });
    expect(option.className).toContain("is-plain");
    expect(screen.getByRole("link", { name: "Sign in with HighLevel" }).className).toContain("is-fill");
    // Visible without scrolling: it comes before the link to the email and password form.
    const password = screen.getByRole("button", { name: "Use a password instead" });
    expect(option.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("also shows the option without HighLevel", () => {
    render(<SignInForm />);
    expect(screen.getByRole("button", { name: "Sign in with a code" })).toBeInTheDocument();
  });

  it("renders a code input made for typing a code", () => {
    render(<SignInForm highLevel={HIGHLEVEL} />);
    openCodeForm();
    const input = codeInput();
    expect(input.getAttribute("inputmode")).toBe("text");
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(input.getAttribute("autocapitalize")).toBe("characters");
    expect(input.getAttribute("spellcheck")).toBe("false");
  });

  it("checks the normalised code, then Continue redeems it and goes to /", async () => {
    const preview = { kind: "pairing", person: "o•••@example.test", business: "Sample Roofing", sameAsCurrent: null };
    const fetchMock = vi.fn(async (url: string) =>
      url === "/api/auth/device-sign-in-code-preview" ? new Response(JSON.stringify(preview), { status: 200 }) : new Response("{}", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<SignInForm highLevel={HIGHLEVEL} />);
    openCodeForm();
    fireEvent.change(codeInput(), { target: { value: "abcd efgh" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in with this code" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([url]) => url)).toEqual(["/api/auth/device-sign-in-code-preview", "/api/auth/device-sign-in-code"]);
    for (const [, init] of calls) {
      expect(init).toMatchObject({ method: "POST", credentials: "same-origin" });
      expect(JSON.parse(init.body as string)).toEqual({ code: "ABCDEFGH" });
    }
  });

  it("says how to get a new code when the code did not work", async () => {
    stubFetch(403);
    render(<SignInForm />);
    openCodeForm();
    fireEvent.change(codeInput(), { target: { value: "ABCD-EFGH" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in with this code" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("That code did not work. Make a new one in the CRM: Open on my phone or laptop."),
    );
    expect(replace).not.toHaveBeenCalled();
  });

  it("says a code that is not 8 characters did not work, without asking the server", async () => {
    const fetchMock = stubFetch(200);
    render(<SignInForm />);
    openCodeForm();
    fireEvent.change(codeInput(), { target: { value: "ABC" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in with this code" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("That code did not work."));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the rate-limit message", async () => {
    stubFetch(429);
    render(<SignInForm />);
    openCodeForm();
    fireEvent.change(codeInput(), { target: { value: "ABCD-EFGH" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in with this code" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Too many tries. Wait a minute and try again."));
  });

  it("in a browser tab, does not show the installed-app line", () => {
    stubStandalone(false);
    render(<SignInForm highLevel={HIGHLEVEL} />);
    expect(screen.queryByText(INSTALLED_LINE)).toBeNull();
    expect(screen.queryByText(INSTALLED_LINE_HL)).toBeNull();
    expect(screen.queryByLabelText("Code")).toBeNull();
  });

  it("in the installed app, puts the code first and open, with one line of help", async () => {
    stubStandalone(true);
    render(<SignInForm highLevel={HIGHLEVEL} />);
    await waitFor(() => expect(screen.getByText(INSTALLED_LINE_HL)).toBeInTheDocument());
    const input = screen.getByLabelText("Email");
    const highLevel = screen.getByRole("link", { name: "Sign in with HighLevel" });
    expect(input.compareDocumentPosition(highLevel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
