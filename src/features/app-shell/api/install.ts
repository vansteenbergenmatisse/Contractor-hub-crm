// "Install the app": which device's steps to show first, and whether the menu item makes sense here.
// The steps follow what each browser shows (checked 2026-11-28; see docs/tenant-branding.md). The
// installed app has the business's own name and icon from the manifest (brand feature).

export type InstallDevice = "ios" | "android" | "mac-safari" | "desktop-chromium" | "other";

export type InstallGuide = { title: string; steps: readonly string[]; note?: string };

export const INSTALL_GUIDES: Record<InstallDevice, InstallGuide> = {
  ios: {
    title: "iPhone or iPad",
    steps: ["Open this page in Safari.", "Tap Share (in the address bar, or behind ⋯).", "Scroll down if needed and tap Add to Home Screen.", "If you see Open as Web App, leave it on. Tap Add."],
    note: "The app on your home screen asks you to sign in once. Choose Sign in with a code and get the code from Open on my phone or laptop in the menu, on a device where you are signed in. Or sign in with your email and password.",
  },
  android: {
    title: "Android phone or tablet",
    steps: ["Open this page in Chrome.", "Tap ⋮ (the menu).", "Tap Install app or Add to Home screen.", "Tap Install."],
    note: "You stay signed in.",
  },
  "mac-safari": {
    title: "Safari on a Mac",
    steps: ["In the menu bar, click File, then Add to Dock.", "Click Add."],
    note: "The app keeps your sign-in from Safari. Needs macOS Sonoma or later. On older Macs, use Chrome or Edge.",
  },
  "desktop-chromium": {
    title: "Chrome or Edge on a computer",
    steps: [
      "Chrome: click the install icon in the address bar. Or open ⋮, then Cast, save, and share, then Install page as app.",
      "Edge: click App available in the address bar, then Install.",
    ],
    note: "You stay signed in.",
  },
  other: {
    title: "Other browsers",
    steps: ["Some browsers cannot install apps. Open this page in Safari on an iPhone, iPad or Mac, or in Chrome or Edge."],
  },
};

const ORDER: readonly InstallDevice[] = ["ios", "android", "mac-safari", "desktop-chromium", "other"];

// The detected device first, then every other guide once.
export function guideOrder(device: InstallDevice): InstallDevice[] {
  return [device, ...ORDER.filter((d) => d !== device)];
}

// From the user agent. An iPad in desktop mode reports a Mac, so a "Mac" with a touch screen is an iPad.
// Every browser on an iPhone or iPad gets the iPhone steps (they start with "Open this page in Safari").
export function detectInstallDevice(ua: string, maxTouchPoints = 0): InstallDevice {
  if (/iPhone|iPad|iPod/.test(ua)) return "ios";
  const mac = /Macintosh/.test(ua);
  if (mac && maxTouchPoints > 1) return "ios";
  if (/Android/.test(ua)) return /Firefox/.test(ua) ? "other" : "android";
  // Opera's install steps differ and are not checked; without this, Opera on a Mac reads as Safari.
  if (/Firefox|FxiOS|OPR\//.test(ua)) return "other";
  if (/Edg\/|Chrome\/|Chromium\//.test(ua)) return "desktop-chromium";
  if (mac && /Safari\//.test(ua)) return "mac-safari";
  return "other";
}

type InstallWindow = {
  matchMedia?: (query: string) => { matches: boolean };
  // `standalone` exists only in Safari on iPhone and iPad, so it is not in the DOM types.
  navigator: object;
  self: unknown;
  top: unknown;
};

// Already running as the installed app (Chrome, Edge, Android) or from the iPhone home screen.
export function isStandalone(win: InstallWindow): boolean {
  return win.matchMedia?.("(display-mode: standalone)").matches === true || (win.navigator as { standalone?: unknown }).standalone === true;
}

// Inside another page's frame (HighLevel). Reading top across origins can throw: that is a frame too.
export function isFramed(win: InstallWindow): boolean {
  try {
    return win.self !== win.top;
  } catch {
    return true;
  }
}

// Installing works only from the full-screen CRM in a normal browser tab.
export function installAvailable(win: InstallWindow): boolean {
  return !isStandalone(win) && !isFramed(win);
}
