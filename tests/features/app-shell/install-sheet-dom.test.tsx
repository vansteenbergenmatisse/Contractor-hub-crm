// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import { AppShell, buildBusiness } from "@/features/app-shell";
import { InstallSheet } from "../../../src/features/app-shell/components/InstallSheet";

// The "Install the app" menu item and its sheet. Made-up business, no real client data.
const business = buildBusiness({ name: "Sample Roofing", owner: "Pat Lee" });
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const MAC_SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";

const realUA = navigator.userAgent;
const realMatchMedia = window.matchMedia;
const setUA = (ua: string) => Object.defineProperty(navigator, "userAgent", { configurable: true, get: () => ua });
const setStandalone = (on: boolean) =>
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({ matches: on && query === "(display-mode: standalone)", media: query, addEventListener: () => {}, removeEventListener: () => {} }),
  });

beforeEach(() => {
  setUA(ANDROID);
  setStandalone(false);
  Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, get: () => 5 });
});

afterEach(() => {
  setUA(realUA);
  Object.defineProperty(window, "matchMedia", { configurable: true, value: realMatchMedia });
});

const menuItem = () => screen.queryByRole("button", { name: "Install the app" });

describe("Install the app menu item", () => {
  it("shows in a normal tab and opens the sheet with this device's steps", async () => {
    const user = userEvent.setup();
    render(<AppShell business={business} searchRows={[]}><p>page</p></AppShell>);
    const item = menuItem();
    expect(item).not.toBeNull();
    await user.click(item!);
    const sheet = screen.getByRole("dialog", { name: "Install the app" });
    expect(within(sheet).getByRole("heading", { name: "Android phone or tablet" })).toBeInTheDocument();
  });

  it("is hidden when the CRM already runs as an installed app", () => {
    setStandalone(true);
    render(<AppShell business={business} searchRows={[]}><p>page</p></AppShell>);
    expect(menuItem()).toBeNull();
  });

  it("is hidden when the iPhone app is open from the home screen (navigator.standalone)", () => {
    setUA(IPHONE);
    Object.defineProperty(navigator, "standalone", { configurable: true, get: () => true });
    try {
      render(<AppShell business={business} searchRows={[]}><p>page</p></AppShell>);
      expect(menuItem()).toBeNull();
    } finally {
      Object.defineProperty(navigator, "standalone", { configurable: true, get: () => undefined });
    }
  });
});

describe("InstallSheet", () => {
  it("puts iPhone steps first, with the sign-in-once note, and other devices folded below", () => {
    render(<InstallSheet open device="ios" onClose={() => {}} onInstall={null} />);
    const sheet = screen.getByRole("dialog", { name: "Install the app" });
    const headings = within(sheet).getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(headings[0]).toBe("iPhone or iPad");
    expect(sheet.textContent).toContain("Add to Home Screen");
    expect(sheet.textContent).toContain("sign in once");
    expect(sheet.textContent).toContain("Sign in with a code");
    const other = sheet.querySelector("details");
    expect(other).not.toBeNull();
    expect(other!.open).toBe(false);
    expect(within(other!).getByText("Other devices")).toBeInTheDocument();
    expect(within(other!).getByRole("heading", { name: "Android phone or tablet" })).toBeInTheDocument();
    expect(within(other!).getByRole("heading", { name: "Safari on a Mac" })).toBeInTheDocument();
    expect(within(other!).getByRole("heading", { name: "Chrome or Edge on a computer" })).toBeInTheDocument();
  });

  it.each([
    ["android", "Android phone or tablet", "Install app"],
    ["mac-safari", "Safari on a Mac", "Add to Dock"],
    ["desktop-chromium", "Chrome or Edge on a computer", "Install page as app"],
    ["other", "Other browsers", "Safari"],
  ] as const)("shows the %s steps first", (device, heading, step) => {
    render(<InstallSheet open device={device} onClose={() => {}} onInstall={null} />);
    const sheet = screen.getByRole("dialog", { name: "Install the app" });
    const first = within(sheet).getAllByRole("heading", { level: 3 })[0];
    expect(first.textContent).toBe(heading);
    expect(sheet.querySelector("details")!.previousElementSibling?.textContent ?? "").toContain(step);
  });

  it("shows no Install button without a browser install prompt", () => {
    render(<InstallSheet open device="android" onClose={() => {}} onInstall={null} />);
    expect(screen.queryByRole("button", { name: "Install" })).toBeNull();
  });

  it("offers an Install button that runs the browser's install prompt", async () => {
    const user = userEvent.setup();
    const onInstall = vi.fn(async () => {});
    render(<InstallSheet open device="desktop-chromium" onClose={() => {}} onInstall={onInstall} />);
    await user.click(screen.getByRole("button", { name: "Install" }));
    expect(onInstall).toHaveBeenCalledTimes(1);
  });
});

describe("beforeinstallprompt", () => {
  it("turns into an Install button in the sheet, and Install calls prompt()", async () => {
    setUA(MAC_SAFARI.replace("Version/18.5 Safari/605.1.15", "Chrome/131.0.0.0 Safari/537.36"));
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, get: () => 0 });
    const user = userEvent.setup();
    render(<AppShell business={business} searchRows={[]}><p>page</p></AppShell>);
    const prompt = vi.fn(async () => {});
    const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome: "dismissed" as const }) });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    await user.click(menuItem()!);
    const sheet = screen.getByRole("dialog", { name: "Install the app" });
    expect(within(sheet).getAllByRole("heading", { level: 3 })[0].textContent).toBe("Chrome or Edge on a computer");
    await user.click(within(sheet).getByRole("button", { name: "Install" }));
    expect(prompt).toHaveBeenCalledTimes(1);
  });
});
