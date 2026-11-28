import { describe, expect, it } from "vitest";
import { INSTALL_GUIDES, detectInstallDevice, guideOrder, installAvailable, isFramed, isStandalone } from "../../../src/features/app-shell/api/install";

// "Install the app": which device's steps come first, and when the menu item is shown at all.
const UA = {
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
  iphoneChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1",
  ipadDesktopMode: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15",
  android: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15",
  macChrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  winEdge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  winFirefox: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
  macFirefox: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0",
};

describe("detectInstallDevice", () => {
  it.each([
    ["iphone", "ios", 5],
    ["iphoneChrome", "ios", 5],
    ["ipadDesktopMode", "ios", 5],
    ["android", "android", 5],
    ["macSafari", "mac-safari", 0],
    ["macChrome", "desktop-chromium", 0],
    ["winEdge", "desktop-chromium", 0],
    ["winFirefox", "other", 0],
    ["macFirefox", "other", 0],
  ] as const)("maps %s to %s", (key, device, touch) => {
    expect(detectInstallDevice(UA[key], touch)).toBe(device);
  });

  it("is other for an empty user agent", () => {
    expect(detectInstallDevice("", 0)).toBe("other");
  });
});

describe("guideOrder", () => {
  it("puts the detected device first and lists every other guide once after it", () => {
    for (const device of Object.keys(INSTALL_GUIDES) as (keyof typeof INSTALL_GUIDES)[]) {
      const order = guideOrder(device);
      expect(order[0]).toBe(device);
      expect([...order].sort()).toEqual(Object.keys(INSTALL_GUIDES).sort());
    }
  });
});

describe("INSTALL_GUIDES", () => {
  it("tells iPhone users to sign in once inside the app, with a code or email and password", () => {
    const note = INSTALL_GUIDES.ios.note ?? "";
    expect(note).toContain("sign in once");
    expect(note).toContain("Sign in with a code");
    expect(note).toContain("Open on my phone or laptop");
    expect(note).toContain("email and password");
    expect(INSTALL_GUIDES.ios.steps.join(" ")).toContain("Add to Home Screen");
  });

  it("names the real menu items for each browser", () => {
    expect(INSTALL_GUIDES.android.steps.join(" ")).toMatch(/Install app.*Add to Home screen/);
    expect(INSTALL_GUIDES["desktop-chromium"].steps.join(" ")).toContain("Install page as app");
    expect(INSTALL_GUIDES["desktop-chromium"].steps.join(" ")).toContain("App available");
    expect(INSTALL_GUIDES["mac-safari"].steps.join(" ")).toContain("Add to Dock");
  });
});

type Win = Parameters<typeof isStandalone>[0];
const win = ({ standaloneMedia = false, iosStandalone, framed = false, topThrows = false }: { standaloneMedia?: boolean; iosStandalone?: boolean; framed?: boolean; topThrows?: boolean } = {}): Win => {
  const self = {} as Record<string, unknown>;
  const w = {
    matchMedia: (query: string) => ({ matches: query === "(display-mode: standalone)" && standaloneMedia }),
    navigator: iosStandalone === undefined ? {} : { standalone: iosStandalone },
    self,
  } as Record<string, unknown>;
  Object.defineProperty(w, "top", {
    get: () => {
      if (topThrows) throw new Error("cross-origin");
      return framed ? {} : self;
    },
  });
  return w as unknown as Win;
};

describe("isStandalone / isFramed / installAvailable", () => {
  it("is standalone in display-mode standalone or with navigator.standalone on iPhone", () => {
    expect(isStandalone(win({ standaloneMedia: true }))).toBe(true);
    expect(isStandalone(win({ iosStandalone: true }))).toBe(true);
    expect(isStandalone(win({ iosStandalone: false }))).toBe(false);
    expect(isStandalone(win())).toBe(false);
  });

  it("is framed when top is another window, or when reading it throws", () => {
    expect(isFramed(win())).toBe(false);
    expect(isFramed(win({ framed: true }))).toBe(true);
    expect(isFramed(win({ topThrows: true }))).toBe(true);
  });

  it("offers install only in a normal full-screen tab", () => {
    expect(installAvailable(win())).toBe(true);
    expect(installAvailable(win({ standaloneMedia: true }))).toBe(false);
    expect(installAvailable(win({ iosStandalone: true }))).toBe(false);
    expect(installAvailable(win({ framed: true }))).toBe(false);
  });
});
