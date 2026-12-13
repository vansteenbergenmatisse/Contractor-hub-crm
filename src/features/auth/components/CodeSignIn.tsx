"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, type FormEvent } from "react";
import { Field } from "./Field";
import { SignInCode } from "./SignInCode";

// "Sign in with a code" on /sign-in (user request 2026-12-12). The person types their email and picks
// Email me a code or Text me a code (POST /api/auth/sign-in-otp/send); the 6-digit code that arrives is
// typed in (POST /api/auth/sign-in-otp/verify) and starts the same long session as every other way in.
// The answer to a send never says whether the email has an account. "I have a code from my computer"
// opens the pairing code (XXXX-XXXX, SignInCode) made with Open on my phone or laptop.
// Closed it is one plain button; `open` and `onOpen` let the page keep one form open at a time.
const NOT_SET_UP = "Code sign-in is not set up yet. Use Sign in with HighLevel.";
const LIMITED = "Too many tries. Wait a minute and try again.";
const BROKEN = "Something went wrong. Try again.";
const OFFLINE = "No connection. Check your internet and try again.";
const NO_EMAIL = "Enter the email for your account.";
const WRONG_CODE = "That code did not work. Check it, or send a new code.";

type Channel = "email" | "sms";
type Step = "request" | "sent" | "pairing";

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" });

// `focus`: put the cursor in the email field when the form opens (not on page load in the installed app).
export function CodeSignIn({ open, onOpen, focus = true }: { open: boolean; onOpen: () => void; focus?: boolean }) {
  const router = useRouter();
  const id = useId();
  const [step, setStep] = useState<Step>("request");
  const [email, setEmail] = useState("");
  const [channel, setChannel] = useState<Channel>("email");
  const [code, setCode] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set at the first tap, before any re-render, so a double tap signs in once.
  const verifying = useRef(false);

  async function send(chosen: Channel) {
    if (busy) return;
    setError(null);
    setEmailError(null);
    const typed = email.trim();
    if (!typed.includes("@")) {
      setEmailError(NO_EMAIL);
      return;
    }
    setBusy(true);
    try {
      const response = await post("/api/auth/sign-in-otp/send", { email: typed, channel: chosen });
      if (response.ok) {
        setChannel(chosen);
        setCode("");
        setStep("sent");
      } else if (response.status === 400) setEmailError(NO_EMAIL);
      else setError(response.status === 503 ? NOT_SET_UP : response.status === 429 ? LIMITED : BROKEN);
    } catch {
      setError(OFFLINE);
    }
    setBusy(false);
  }

  async function verify(event: FormEvent) {
    event.preventDefault();
    if (verifying.current) return;
    verifying.current = true;
    setBusy(true);
    setError(null);
    try {
      const response = await post("/api/auth/sign-in-otp/verify", { email: email.trim(), code });
      if (response.ok) {
        router.replace("/");
        router.refresh();
        return;
      }
      setError(response.status === 429 ? LIMITED : response.status >= 500 ? BROKEN : WRONG_CODE);
    } catch {
      setError(OFFLINE);
    }
    verifying.current = false;
    setBusy(false);
  }

  const back = (label: string) => (
    <button
      type="button"
      className="fd-link fd-lalt"
      disabled={busy}
      onClick={() => {
        setStep("request");
        setError(null);
      }}
    >
      {label}
    </button>
  );

  if (!open) {
    return (
      <button type="button" className="fd-btn is-plain fd-lgo" onClick={onOpen}>
        Sign in with a code
      </button>
    );
  }

  if (step === "pairing") {
    return (
      <div className="fd-lhl">
        <p className="fd-lsub">Type the code from Open on my phone or laptop in your CRM.</p>
        <SignInCode startOpen />
        {back("Get a code by email or text instead")}
      </div>
    );
  }

  if (step === "sent") {
    return (
      <div className="fd-lhl">
        <form className="fd-lf" onSubmit={verify} noValidate>
          <p className="fd-lsub" role="status">
            {channel === "email"
              ? "If that email has an account, we emailed it a code. It works for 10 minutes."
              : "If that email has an account, we texted a code to the phone number on its HighLevel user. It works for 10 minutes."}
          </p>
          {channel === "sms" ? <p className="fd-lsub">No text? There may be no phone number on your HighLevel user. Use email instead.</p> : null}
          <label className="fd-ll" htmlFor={id}>Code</label>
          <input
            id={id}
            name="one-time-code"
            className={`fd-lin${error ? " is-bad" : ""}`}
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            autoCorrect="off"
            spellCheck={false}
            maxLength={9}
            autoFocus
            value={code}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${id}-err` : undefined}
            onChange={(event) => setCode(event.target.value)}
          />
          {error ? <p className="fd-lerr" id={`${id}-err`} role="alert">{error}</p> : null}
          <button type="submit" className="fd-btn is-fill fd-lgo" disabled={busy || code.trim().length === 0}>
            {busy ? "Signing in" : "Sign in"}
          </button>
        </form>
        {back("Send a new code")}
      </div>
    );
  }

  return (
    <div className="fd-lhl">
      <form
        className="fd-lf"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void send("email");
        }}
      >
        <Field label="Email" name="email" type="email" autoComplete="username" value={email} onChange={setEmail} error={emailError} autoFocus={focus} />
        <button type="submit" className="fd-btn is-fill fd-lgo" disabled={busy}>
          Email me a code
        </button>
        <button type="button" className="fd-btn is-plain fd-lgo" disabled={busy} onClick={() => void send("sms")}>
          Text me a code
        </button>
        <p className="fd-lsub">A text goes to the phone number on your HighLevel user.</p>
        {error ? <p className="fd-lerr" role="alert">{error}</p> : null}
      </form>
      <button
        type="button"
        className="fd-link fd-lalt"
        disabled={busy}
        onClick={() => {
          setStep("pairing");
          setError(null);
        }}
      >
        I have a code from my computer
      </button>
    </div>
  );
}
