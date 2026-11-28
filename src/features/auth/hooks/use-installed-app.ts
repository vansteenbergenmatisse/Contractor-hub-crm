"use client";

import { useSyncExternalStore } from "react";

// True when the page runs as an app added to the Home Screen (its own window, no address bar).
// iPhone and iPad Safari set navigator.standalone; other browsers answer the display-mode query.
export function isInstalledApp(): boolean {
  try {
    if (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches) return true;
    return typeof navigator !== "undefined" && (navigator as Navigator & { standalone?: boolean }).standalone === true;
  } catch {
    return false;
  }
}

const subscribe = () => () => {};

// False on the server and during hydration, then the real answer: the page never mismatches.
export const useInstalledApp = () => useSyncExternalStore(subscribe, isInstalledApp, () => false);
