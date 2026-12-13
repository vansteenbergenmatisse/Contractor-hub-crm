// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { DeviceLinkSheet, requestPairingLink } from "../../../src/features/app-shell/components/DeviceLinkSheet";

// "Open on my phone or laptop" also shows the short sign-in code, for a device that cannot open the
// link (an iPhone Home Screen app has no address bar).
const LINK = "https://crm.example.test/device-sign-in#t=x";
const reply = (body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;

afterEach(() => vi.unstubAllGlobals());

describe("the pairing answer with a code", () => {
  it("keeps the code from the answer", async () => {
    const state = await requestPairingLink(reply({ link: LINK, code: "ABCD-EFGH", expiresAt: "2026-11-24T10:05:00.000Z" }));
    expect(state).toEqual({ kind: "ready", link: LINK, code: "ABCD-EFGH", expiresAt: "2026-11-24T10:05:00.000Z" });
  });

  it("drops a code that is not a string", async () => {
    const state = await requestPairingLink(reply({ link: LINK, code: 7, expiresAt: "2026-11-24T10:05:00.000Z" }));
    expect(state.kind === "ready" && state.code).toBeFalsy();
  });
});

describe("DeviceLinkSheet", () => {
  it("shows the code large next to the link, with how to use it, and keeps the link texts", async () => {
    vi.stubGlobal("fetch", reply({ link: LINK, code: "ABCD-EFGH", expiresAt: "2026-11-24T10:05:00.000Z" }));
    render(<DeviceLinkSheet open onClose={() => {}} />);
    const code = await screen.findByText("ABCD-EFGH");
    expect(code.className).toContain("fd-dl-code");
    expect(
      screen.getByText("On an iPhone app or any device without the link: open the CRM, tap Sign in with a code, and type this code. It works once, for 5 minutes."),
    ).toBeInTheDocument();
    expect((screen.getByLabelText("Sign-in link") as HTMLInputElement).value).toBe(LINK);
    expect(screen.getByText("Open this link on the other device within 5 minutes. It works once and keeps that device signed in.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy link" })).toBeInTheDocument();
  });

  it("shows no code block when the answer has none", async () => {
    vi.stubGlobal("fetch", reply({ link: LINK, expiresAt: "2026-11-24T10:05:00.000Z" }));
    render(<DeviceLinkSheet open onClose={() => {}} />);
    await waitFor(() => expect(screen.getByLabelText("Sign-in link")).toBeInTheDocument());
    expect(screen.queryByText(/tap Sign in with a code/)).toBeNull();
  });
});
