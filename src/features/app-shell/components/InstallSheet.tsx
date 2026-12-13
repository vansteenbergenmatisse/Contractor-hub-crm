"use client";

import { useEffect, useRef } from "react";
import { useDialog } from "../hooks/use-dialog";
import { sheetOnTop } from "../api/gestures";
import { INSTALL_GUIDES, guideOrder, type InstallDevice } from "../api/install";
import { InstallGuideBlock } from "./InstallGuideBlock";

// "Install the app": this device's steps first, the other devices folded under "Other devices"
// (progressive disclosure). Where Chrome or Edge offered an install dialog, an Install button runs it.
// Same sheet look and focus rules as Send feedback.
export function InstallSheet({ open, device, onClose, onInstall }: { open: boolean; device: InstallDevice; onClose: () => void; onInstall: (() => Promise<unknown>) | null }) {
  const box = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useDialog(box, onClose, open, { yieldTo: () => sheetOnTop(box.current) });

  useEffect(() => {
    if (!open) return;
    const id = setTimeout(() => closeButton.current?.focus(), 80);
    return () => clearTimeout(id);
  }, [open]);

  // The Install button goes away once the browser's dialog has been used, so focus moves to Close. An
  // accepted install closes the sheet (the parent does that), so focus is left to it.
  const install = async (run: () => Promise<unknown>) => {
    const outcome = await run().catch(() => "failed");
    if (outcome !== "accepted") closeButton.current?.focus();
  };

  const [first, ...rest] = guideOrder(device);

  return (
    <section
      ref={box}
      className={`fd-fb${open ? " is-open" : ""}`}
      style={{ maxHeight: "calc(100dvh - 96px)", overflowY: "auto" }}
      role="dialog"
      aria-modal={open ? true : undefined}
      aria-labelledby="fd-in-h"
      aria-hidden={!open}
    >
      <div className="fd-part">
        <h2 className="fd-fbt" id="fd-in-h">Install the app</h2>
        <p className="fd-fbs">Open the CRM from your home screen, dock or taskbar, like any other app.</p>
        <InstallGuideBlock guide={INSTALL_GUIDES[first]} />
        <details style={{ marginTop: 12 }}>
          {/* list-item keeps the browser's open/closed triangle; 12px above and below gives a 44px target. */}
          <summary style={{ display: "list-item", cursor: "pointer", padding: "12px 0", color: "var(--fd-ink)", fontSize: "0.9375rem", lineHeight: "1.25rem" }}>Other devices</summary>
          {rest.map((key) => (
            <InstallGuideBlock key={key} guide={INSTALL_GUIDES[key]} />
          ))}
        </details>
        {/* Stuck to the bottom of the scrolling sheet (over its 18px padding), clear of the home indicator. */}
        <div
          className="fd-fbb"
          style={{ position: "sticky", bottom: -18, marginTop: 0, marginBottom: -18, paddingTop: 12, paddingBottom: "calc(18px + env(safe-area-inset-bottom))", background: "var(--fd-card)" }}
        >
          <button type="button" ref={closeButton} className="fd-btn is-plain" onClick={onClose}>Close</button>
          {onInstall ? (
            <button type="button" className="fd-btn is-fill" onClick={() => void install(onInstall)}>Install</button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
