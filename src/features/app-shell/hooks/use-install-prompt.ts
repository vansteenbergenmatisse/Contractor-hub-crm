"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { detectInstallDevice, installAvailable, type InstallDevice } from "../api/install";

// Chrome and Edge fire `beforeinstallprompt` when the page can be installed. Kept here so the sheet can
// offer its own Install button; other browsers never fire it and the sheet shows only the steps.
type InstallPromptEvent = Event & { prompt: () => Promise<unknown>; userChoice?: Promise<{ outcome: "accepted" | "dismissed" }> };

const noSubscribe = () => () => {};
const subscribeDisplayMode = (onChange: () => void) => {
  const query = window.matchMedia?.("(display-mode: standalone)");
  query?.addEventListener?.("change", onChange);
  return () => query?.removeEventListener?.("change", onChange);
};

export type InstallState = {
  // The menu item shows only in a normal full-screen tab (not installed, not inside HighLevel's frame).
  available: boolean;
  device: InstallDevice;
  // Runs the browser's own install dialog; null when the browser offered none.
  install: (() => Promise<InstallOutcome>) | null;
};

// "failed": the browser refused to show its dialog (it throws if the prompt was already used).
export type InstallOutcome = "accepted" | "dismissed" | "failed";

export function useInstallPrompt(): InstallState {
  // The server and hydration assume no install item; the browser decides after hydration.
  const tab = useSyncExternalStore(subscribeDisplayMode, () => installAvailable(window), () => false);
  const device = useSyncExternalStore(noSubscribe, () => detectInstallDevice(navigator.userAgent, navigator.maxTouchPoints), () => "other" as InstallDevice);
  const [event, setEvent] = useState<InstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setEvent(e as InstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setEvent(null);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const run = useCallback(async (): Promise<InstallOutcome> => {
    if (!event) return "failed";
    // A prompt can be shown once; the browser fires a new event if it can ask again.
    setEvent(null);
    try {
      await event.prompt();
      const choice = await event.userChoice;
      if (choice?.outcome !== "accepted") return "dismissed";
    } catch {
      return "failed";
    }
    setInstalled(true);
    return "accepted";
  }, [event]);

  return { available: tab && !installed, device, install: event ? run : null };
}
