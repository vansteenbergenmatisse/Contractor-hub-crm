"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, type FormEvent } from "react";
import { normalizeSignInCode } from "../api/sign-in-code-format";
import type { DeviceSignInPreview } from "../api/device-sign-in";

// "Sign in with a code": for a device that cannot open a sign-in link, such as the CRM added to an
// iPhone Home Screen (its own cookies, no address bar). The person makes a code in the CRM on another
// device (Open on my phone or laptop) and types it here. Like the link page, the code is first checked
// without spending it (POST /api/auth/device-sign-in-code-preview), the page says who and which business
// it signs in, and only Continue redeems it (POST /api/auth/device-sign-in-code), which starts the same
// long session as the link. Closed it is one plain button; `startOpen` shows the form at once.
const FAILED = "That code did not work. Make a new one in the CRM: Open on my phone or laptop.";
const LIMITED = "Too many tries. Wait a minute and try again.";
const BROKEN = "Something went wrong. Try again.";
const OFFLINE = "No connection. Check your internet and try again.";

const post = (url: string, code: string) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }), credentials: "same-origin" });

const failure = (status: number) => (status === 429 ? LIMITED : status >= 500 ? BROKEN : FAILED);

function isPreview(value: unknown): value is DeviceSignInPreview {
  const v = value as Partial<DeviceSignInPreview> | null;
  return typeof v === "object" && v !== null && typeof v.person === "string" && (v.business === null || typeof v.business === "string");
}

// `focus`: put the cursor in the field on open; by default only when it was opened by a tap.
export function SignInCode({ startOpen = false, focus }: { startOpen?: boolean; focus?: boolean }) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(startOpen);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<{ code: string; preview: DeviceSignInPreview } | null>(null);
  // Set at the first tap, before any re-render, so a double tap redeems once.
  const redeeming = useRef(false);

  async function check(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError(null);
    const code = normalizeSignInCode(value);
    if (!code) {
      setError(FAILED);
      return;
    }
    setBusy(true);
    try {
      const response = await post("/api/auth/device-sign-in-code-preview", code);
      const body: unknown = response.ok ? await response.json().catch(() => null) : null;
      if (isPreview(body)) setChecked({ code, preview: body });
      else setError(response.ok ? FAILED : failure(response.status));
    } catch {
      setError(OFFLINE);
    }
    setBusy(false);
  }

  async function redeem() {
    if (!checked || redeeming.current) return;
    redeeming.current = true;
    setBusy(true);
    setError(null);
    try {
      const response = await post("/api/auth/device-sign-in-code", checked.code);
      if (response.ok) {
        router.replace("/");
        router.refresh();
        return;
      }
      // Refused or spent: back to the input with the reason.
      setChecked(null);
      setError(failure(response.status));
    } catch {
      setError(OFFLINE);
    }
    redeeming.current = false;
    setBusy(false);
  }

  if (!open) {
    return (
      <button type="button" className="fd-btn is-plain fd-lgo" onClick={() => setOpen(true)}>
        Sign in with a code
      </button>
    );
  }

  if (checked) {
    const at = checked.preview.business ? ` at ${checked.preview.business}` : "";
    return (
      <div className="fd-lhl">
        <p className="fd-lsub">{`This code signs in ${checked.preview.person}${at}.`}</p>
        {error ? <p className="fd-lerr" role="alert">{error}</p> : null}
        <button type="button" className="fd-btn is-fill fd-lgo" onClick={() => void redeem()} disabled={busy}>
          {busy ? "Signing in" : "Continue"}
        </button>
        <button
          type="button"
          className="fd-btn is-plain fd-lgo"
          disabled={busy}
          onClick={() => {
            setChecked(null);
            setError(null);
          }}
        >
          Use another code
        </button>
      </div>
    );
  }

  return (
    <form className="fd-lf" onSubmit={check} noValidate>
      <label className="fd-ll" htmlFor={id}>Code</label>
      <input
        id={id}
        name="code"
        className={`fd-lin${error ? " is-bad" : ""}`}
        type="text"
        inputMode="text"
        autoComplete="off"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        placeholder="XXXX-XXXX"
        maxLength={16}
        autoFocus={focus ?? !startOpen}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-err` : undefined}
        onChange={(event) => setValue(event.target.value)}
      />
      {error ? <p className="fd-lerr" id={`${id}-err`} role="alert">{error}</p> : null}
      <button type="submit" className="fd-btn is-fill fd-lgo" disabled={busy || value.trim().length === 0}>
        {busy ? "Checking the code" : "Sign in with this code"}
      </button>
    </form>
  );
}
