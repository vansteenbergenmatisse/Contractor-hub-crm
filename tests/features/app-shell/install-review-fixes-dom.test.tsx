// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import { AppShell, buildBusiness } from "@/features/app-shell";
import { INSTALL_GUIDES, detectInstallDevice } from "../../../src/features/app-shell/api/install";
import { InstallSheet } from "../../../src/features/app-shell/components/InstallSheet";

// Review fixes for "Install the app". Made-up business, no real client data.
const business = buildBusiness({ name: "Sample Roofing", owner: "Pat Lee" });
const MAC_CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAC_OPERA = `${MAC_CHROME} OPR/115.0.0.0`;
const MAC_OPERA_NO_CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Safari/605.1.15 OPR/115.0.0.0";

const realUA = navigator.userAgent;
const realFetch = globalThis.fetch;
const setUA = (ua: string) => Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => ua });

beforeEach(() => {
  setUA(MAC_CHROME);
  Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, get: () => 0 });
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ link: "https://crm.example.test/device-sign-in#t=x", expiresAt: "2026-11-28T10:05:00.000Z" }), { status: 200 })) as unknown as typeof fetch;
});

afterEach(() => {
  setUA(realUA);
  globalThis.fetch = realFetch;
});

const promptEvent = (prompt: () => Promise<unknown>, outcome: "accepted" | "dismissed" = "dismissed") =>
  Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome }) });
const shell = () => render(<AppShell business={business} searchRows={[]}><p>page</p></AppShell>);
const installDialog = () => screen.queryByRole("dialog", { name: "Install the app" });
const deviceDialog = () => screen.queryByRole("dialog", { name: "Open on my phone or laptop" });

describe("texts", () => {
  it("treats Opera as other, also on a Mac", () => {
    expect(detectInstallDevice(MAC_OPERA, 0)).toBe("other");
    expect(detectInstallDevice(MAC_OPERA_NO_CHROME, 0)).toBe("other");
  });

  it("explains where Share is on iOS 26 and that Add to Home Screen may need a scroll", () => {
    expect(INSTALL_GUIDES.ios.steps).toContain("Tap Share (in the address bar, or behind ⋯).");
    expect(INSTALL_GUIDES.ios.steps).toContain("Scroll down if needed and tap Add to Home Screen.");
  });

  it("says Add to Dock needs macOS Sonoma or later", () => {
    expect(INSTALL_GUIDES["mac-safari"].note).toContain("Needs macOS Sonoma or later. On older Macs, use Chrome or Edge.");
  });

  it("names home screen, dock and taskbar in the intro", () => {
    render(<InstallSheet open device="android" onClose={() => {}} onInstall={null} />);
    expect(screen.getByText("Open the CRM from your home screen, dock or taskbar, like any other app.")).toBeInTheDocument();
  });
});

describe("sheet layout", () => {
  it("keeps a visible marker on Other devices, in the ink color", () => {
    render(<InstallSheet open device="android" onClose={() => {}} onInstall={null} />);
    const summary = screen.getByText("Other devices").closest("summary") as HTMLElement;
    expect(summary.style.display).toBe("list-item");
    expect(summary.style.color).toBe("var(--fd-ink)");
    expect(summary.classList.contains("fd-fbs")).toBe(false);
  });

  it("keeps the buttons stuck to the bottom, clear of the home indicator", () => {
    render(<InstallSheet open device="android" onClose={() => {}} onInstall={null} />);
    const row = screen.getByRole("button", { name: "Close" }).parentElement as HTMLElement;
    expect(row.style.position).toBe("sticky");
    expect(row.style.paddingBottom).toContain("env(safe-area-inset-bottom)");
  });

  it("gives summary a focus outline in the stylesheet", () => {
    const css = readFileSync("src/app/globals.css", "utf8");
    expect(css).toMatch(/\.fd-app summary:focus-visible\{[^}]*outline:/);
  });
});

describe("install prompt", () => {
  it("survives a prompt that throws and moves focus to Close", async () => {
    const user = userEvent.setup();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      shell();
      act(() => {
        window.dispatchEvent(promptEvent(async () => { throw new Error("already shown"); }));
      });
      await user.click(screen.getByRole("button", { name: "Install the app" }));
      const sheet = installDialog()!;
      await user.click(within(sheet).getByRole("button", { name: "Install" }));
      await waitFor(() => expect(within(sheet).getByRole("button", { name: "Close" })).toHaveFocus());
      expect(installDialog()).not.toBeNull();
      await new Promise((r) => setTimeout(r, 0));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("on accept, says it is installed and closes the sheet", async () => {
    const user = userEvent.setup();
    shell();
    act(() => {
      window.dispatchEvent(promptEvent(async () => {}, "accepted"));
    });
    await user.click(screen.getByRole("button", { name: "Install the app" }));
    await user.click(within(installDialog()!).getByRole("button", { name: "Install" }));
    await waitFor(() => expect(installDialog()).toBeNull());
    expect(screen.getByText("Installed. Open it from your home screen, dock or taskbar.")).toBeInTheDocument();
  });
});

describe("one sheet at a time", () => {
  it("opening Install the app closes the device sheet, and the other way round", async () => {
    const user = userEvent.setup();
    shell();
    await user.click(screen.getByRole("button", { name: "Open on my phone or laptop" }));
    expect(deviceDialog()).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Install the app" }));
    expect(installDialog()).not.toBeNull();
    expect(deviceDialog()).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open on my phone or laptop" }));
    expect(deviceDialog()).not.toBeNull();
    expect(installDialog()).toBeNull();
  });
});
