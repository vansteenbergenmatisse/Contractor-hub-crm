"use client";

import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { normalizeSignInCode } from "../api/sign-in-code-format";

// "Sign in with a code": for a device that cannot open a sign-in link, such as the CRM added to an
// iPhone Home Screen (its own cookies, no address bar). The person makes a code in the CRM on another
// device (Open on my phone or laptop) and types it here. POST /api/auth/device-sign-in-code starts the
// same long session as the link. Closed it is one plain button; `startOpen` shows the form at once.
const FAILED = "That code did not work. Make a new one in the CRM: Open on my phone or laptop.";

export function SignInCode({ startOpen = false }: { startOpen?: boolean }) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(startOpen);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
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
      const response = await fetch("/api/auth/device-sign-in-code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
        credentials: "same-origin",
      });
      if (response.ok) {
        router.replace("/");
        router.refresh();
        return;
      }
      setError(response.status === 429 ? "Too many tries. Wait a minute and try again." : response.status >= 500 ? "Something went wrong. Try again." : FAILED);
    } catch {
      setError("No connection. Check your internet and try again.");
    }
    setBusy(false);
  }

  if (!open) {
    return (
      <button type="button" className="fd-btn is-plain fd-lgo" onClick={() => setOpen(true)}>
        Sign in with a code
      </button>
    );
  }

  return (
    <form className="fd-lf" onSubmit={submit} noValidate>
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
        autoFocus={!startOpen}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-err` : undefined}
        onChange={(event) => setValue(event.target.value)}
      />
      {error ? <p className="fd-lerr" id={`${id}-err`} role="alert">{error}</p> : null}
      <button type="submit" className="fd-btn is-fill fd-lgo" disabled={busy || value.trim().length === 0}>
        {busy ? "Signing in" : "Sign in with this code"}
      </button>
    </form>
  );
}
