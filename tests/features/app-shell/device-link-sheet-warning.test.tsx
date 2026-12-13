// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { DeviceLinkSheet, requestPairingLink } from "../../../src/features/app-shell/components/DeviceLinkSheet";

// The sheet warns against sharing the code, and its errors speak of the link or code.
const reply = (status: number, body: unknown = {}) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

afterEach(() => vi.unstubAllGlobals());

describe("DeviceLinkSheet warning", () => {
  it("says never to share the code", async () => {
    vi.stubGlobal("fetch", reply(200, { link: "https://crm.example.test/device-sign-in#t=x", code: "ABCD-EFGH", expiresAt: "2026-11-24T10:05:00.000Z" }));
    render(<DeviceLinkSheet open onClose={() => {}} />);
    expect(await screen.findByText("Never share this code. Forge Forward will never ask for it.")).toBeInTheDocument();
  });

  it.each([
    [429, "Too many links or codes. Wait a minute and try again."],
    [403, "This account cannot make a sign-in link or code."],
    [500, "Could not make a link or code. Try again."],
  ])("a %s answer speaks of the link or code", async (status, text) => {
    expect(await requestPairingLink(reply(status))).toEqual({ kind: "error", message: text });
  });
});
