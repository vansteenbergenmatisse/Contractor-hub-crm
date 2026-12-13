// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SignInForm } from "../../../src/features/auth/components/SignInForm";

const replace = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh, replace }) }));

// /sign-in with HighLevel (user request 2026-12-12): two choices, Sign in with HighLevel and Sign in
// with a code (Email me a code / Text me a code); email and password behind "Use a password instead".
const HIGHLEVEL = { href: "https://app.example-hl.test/", direct: false };
const SEND = "/api/auth/sign-in-otp/send";
const VERIFY = "/api/auth/sign-in-otp/verify";

type Answer = number | "offline";
function stubFetch(answers: Record<string, Answer>) {
  const fetchMock = vi.fn(async (url: string) => {
    const answer = answers[url] ?? 200;
    if (answer === "offline") throw new Error("offline");
    return new Response("{}", { status: answer });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, bodies: (url: string) => (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>).filter(([u]) => u === url).map(([, init]) => JSON.parse(init.body as string)) };
}

beforeEach(() => {
  replace.mockClear();
  refresh.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

const openCode = () => fireEvent.click(screen.getByRole("button", { name: "Sign in with a code" }));
const typeEmail = (value: string) => fireEvent.change(screen.getByLabelText("Email"), { target: { value } });

describe("the sign-in choices", () => {
  it("shows two choices and hides email and password behind a link", () => {
    render(<SignInForm highLevel={HIGHLEVEL} />);
    expect(screen.getByRole("link", { name: "Sign in with HighLevel" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in with a code" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(screen.queryByLabelText("Password")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Use a password instead" }));
    expect(screen.getByLabelText("Email")).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
  });

  it("keeps the HighLevel help line under the HighLevel button only", () => {
    render(<SignInForm highLevel={HIGHLEVEL} />);
    openCode();
    expect(screen.getAllByText(/Sign in to HighLevel if it asks/)).toHaveLength(1);
    const link = screen.getByRole("link", { name: "Sign in with HighLevel" });
    expect(link.getAttribute("aria-describedby")).toBe("fd-lhl-hint");
  });

  it("keeps one form open at a time", () => {
    render(<SignInForm highLevel={HIGHLEVEL} />);
    openCode();
    expect(screen.getAllByLabelText("Email")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Use a password instead" }));
    expect(screen.getAllByLabelText("Email")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Email me a code" })).toBeNull();
  });
});

describe("Sign in with a code by email or text", () => {
  it("emails a code, then the typed code signs in and goes to /", async () => {
    const { bodies } = stubFetch({});
    render(<SignInForm highLevel={HIGHLEVEL} />);
    openCode();
    typeEmail(" o@example.test ");
    fireEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    expect(await screen.findByText("If that email has an account, we emailed it a code. It works for 10 minutes.")).toBeInTheDocument();
    expect(bodies(SEND)).toEqual([{ email: "o@example.test", channel: "email" }]);
    const code = screen.getByLabelText("Code");
    expect(code.getAttribute("inputmode")).toBe("numeric");
    expect(code.getAttribute("autocomplete")).toBe("one-time-code");
    fireEvent.change(code, { target: { value: "123 456" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(bodies(VERIFY)).toEqual([{ email: "o@example.test", code: "123 456" }]);
  });

  it("texts a code and says to use email when no text comes", async () => {
    const { bodies } = stubFetch({});
    render(<SignInForm highLevel={HIGHLEVEL} />);
    openCode();
    typeEmail("o@example.test");
    fireEvent.click(screen.getByRole("button", { name: "Text me a code" }));
    expect(await screen.findByText(/we texted a code to the phone number on its HighLevel user/)).toBeInTheDocument();
    expect(screen.getByText("No text? There may be no phone number on your HighLevel user. Use email instead.")).toBeInTheDocument();
    expect(bodies(SEND)).toEqual([{ email: "o@example.test", channel: "sms" }]);
  });

  it("never asks for a phone number", () => {
    render(<SignInForm highLevel={HIGHLEVEL} />);
    openCode();
    expect(screen.queryByLabelText(/phone/i)).toBeNull();
    expect(document.querySelector('input[type="tel"]')).toBeNull();
  });

  it("asks for an email before sending", async () => {
    const { fetchMock } = stubFetch({});
    render(<SignInForm highLevel={HIGHLEVEL} />);
    openCode();
    fireEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Enter the email for your account."));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [503, "Code sign-in is not set up yet. Use Sign in with HighLevel."],
    [429, "Too many tries. Wait a minute and try again."],
    [500, "Something went wrong. Try again."],
    ["offline" as const, "No connection. Check your internet and try again."],
  ])("explains a %s answer to the send", async (answer, text) => {
    stubFetch({ [SEND]: answer });
    render(<SignInForm highLevel={HIGHLEVEL} />);
    openCode();
    typeEmail("o@example.test");
    fireEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(text));
  });

  it.each([
    [403, "That code did not work. Check it, or send a new code."],
    [429, "Too many tries. Wait a minute and try again."],
    [500, "Something went wrong. Try again."],
  ])("explains a %s answer to the code", async (answer, text) => {
    stubFetch({ [VERIFY]: answer });
    render(<SignInForm highLevel={HIGHLEVEL} />);
    openCode();
    typeEmail("o@example.test");
    fireEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    fireEvent.change(await screen.findByLabelText("Code"), { target: { value: "000000" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(text));
    expect(replace).not.toHaveBeenCalled();
  });

  it("Send a new code goes back with the email kept", async () => {
    stubFetch({});
    render(<SignInForm highLevel={HIGHLEVEL} />);
    openCode();
    typeEmail("o@example.test");
    fireEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    fireEvent.click(await screen.findByRole("button", { name: "Send a new code" }));
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe("o@example.test");
  });

  it("still takes a code made on another device", async () => {
    stubFetch({});
    render(<SignInForm highLevel={HIGHLEVEL} />);
    openCode();
    fireEvent.click(screen.getByRole("button", { name: "I have a code from my computer" }));
    expect(screen.getByLabelText("Code").getAttribute("placeholder")).toBe("XXXX-XXXX");
    expect(screen.getByRole("button", { name: "Sign in with this code" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Get a code by email or text instead" }));
    expect(screen.getByRole("button", { name: "Email me a code" })).toBeInTheDocument();
  });
});
