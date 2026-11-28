"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { AuthCard } from "./AuthCard";
import { Field } from "./Field";
import { clientHref } from "./client-href";
import { MaskedEmail } from "./MaskedEmail";
import { SignInCode } from "./SignInCode";
import { useInstalledApp } from "../hooks/use-installed-app";
import type { SignInBrand } from "@/features/brand";
import type { HighLevelSignIn } from "../api/highlevel-sign-in";

// With `highLevel`, "Sign in with HighLevel" is the main action (user decision 2026-11-24: one login,
// the HighLevel one) and email and password stay as the second way in.
// `hint` (a masked email from the sign-in hint cookie): this browser was signed in before, so the page
// says which HighLevel login to use and where to reset that password.
// "Sign in with a code" sits under the HighLevel button (or above the form without one). In an app added
// to the Home Screen, HighLevel signs in Safari instead of the app, so the code comes first and open.
export function SignInForm({
  brand,
  highLevel,
  hint,
}: {
  brand?: SignInBrand | null;
  highLevel?: HighLevelSignIn | null;
  hint?: { email: string } | null;
}) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [keep, setKeep] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const installed = useInstalledApp();

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, password, rememberMe: keep }),
      });
      if (response.ok) {
        // push, not replace like the code sign-in: the existing sign-in tests mock a router with only
        // push and refresh, so switching needs a test change. Kept as it was.
        router.push("/");
        router.refresh();
        return;
      }
      setError(
        response.status === 429
          ? "Too many tries. Wait a minute and try again."
          : response.status === 403
            ? "This login is turned off. Ask Forge Forward."
            : "That email and password do not match.",
      );
    } catch {
      setError("No connection. Check your internet and try again.");
    }
    setBusy(false);
  }

  // With a hint the HighLevel path is the one to take, and the subtitle names the login to use. The
  // wording is true after an expiry and after a sign-out alike.
  const subtitle = highLevel ? (
    hint ? (
      <>
        Sign in again with HighLevel. Use <MaskedEmail email={hint.email} />.
      </>
    ) : (
      "Use your HighLevel login."
    )
  ) : (
    "Use the email and password for your account."
  );

  return (
    <AuthCard title="Sign in" subtitle={subtitle} brand={brand}>
      {installed ? (
        <div className="fd-lhl">
          <p className="fd-lsub">In the installed app, sign in with a code from your CRM on another device, or with your email and password.</p>
          <SignInCode startOpen />
        </div>
      ) : null}
      {highLevel ? (
        <div className="fd-lhl">
          <a className="fd-btn is-fill fd-lgo" href={highLevel.href} rel="noopener noreferrer" aria-describedby="fd-lhl-hint">Sign in with HighLevel</a>
          <p className="fd-lsub" id="fd-lhl-hint">
            {highLevel.direct
              ? "HighLevel opens your CRM page. Sign in there if it asks, then you come back here."
              : "Sign in to HighLevel if it asks, open your business, then tap CRM in the left menu."}
          </p>
          {hint ? (
            <p className="fd-lsub">Forgot that password? Reset it on the HighLevel login screen.</p>
          ) : null}
          {installed ? null : <SignInCode />}
          <p className="fd-lor">Or use your email and password</p>
        </div>
      ) : installed ? null : (
        <div className="fd-lhl">
          <SignInCode />
        </div>
      )}
      <form className="fd-lf" onSubmit={submit} noValidate>
        <Field label="Email" name="email" type="email" autoComplete="username" value={email} onChange={setEmail} />
        <Field label="Password" name="password" type="password" autoComplete="current-password" value={password} onChange={setPassword} />
        <div className="fd-lrow">
          <label className="fd-lkeep">
            <input type="checkbox" checked={keep} onChange={(event) => setKeep(event.target.checked)} />
            <span>Keep me signed in</span>
          </label>
          <Link className="fd-link fd-lforgot" href={clientHref("/forgot-password", brand)}>Forgot password?</Link>
        </div>
        {error ? <p className="fd-lerr" role="alert">{error}</p> : null}
        <button type="submit" className={`fd-btn ${highLevel ? "is-plain" : "is-fill"} fd-lgo`} disabled={busy || email.length === 0 || password.length === 0}>
          {busy ? "Signing in" : "Sign in"}
        </button>
      </form>
    </AuthCard>
  );
}
