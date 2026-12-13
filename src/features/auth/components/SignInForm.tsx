"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { AuthCard } from "./AuthCard";
import { Field } from "./Field";
import { clientHref } from "./client-href";
import { MaskedEmail } from "./MaskedEmail";
import { SignInCode } from "./SignInCode";
import { CodeSignIn } from "./CodeSignIn";
import { useInstalledApp } from "../hooks/use-installed-app";
import type { SignInBrand } from "@/features/brand";
import type { HighLevelSignIn } from "../api/highlevel-sign-in";

// With `highLevel`, "Sign in with HighLevel" is the main action (user decision 2026-11-24: one login,
// the HighLevel one), "Sign in with a code" (email, text or a code from another device) the second, and
// email and password sit behind "Use a password instead" (user request 2026-12-12).
// `hint` (a masked email from the sign-in hint cookie): this browser was signed in before, so the page
// says which HighLevel login to use and where to reset that password.
// In an app added to the Home Screen, HighLevel signs in Safari instead of the app, so the code comes
// first and open.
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
  // Which second way in is open on the HighLevel page: none, the code or the password form.
  const [panel, setPanel] = useState<"none" | "code" | "password">("none");
  // True once the person opened a panel: from then on an opened form takes the focus (in the installed
  // app the code panel is open on page load and must not grab it then).
  const [tapped, setTapped] = useState(false);
  const openPanel = (next: "code" | "password") => {
    setTapped(true);
    setPanel(next);
  };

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

  const passwordForm = (
    <form className="fd-lf" onSubmit={submit} noValidate>
      <Field label="Email" name="email" type="email" autoComplete="username" value={email} onChange={setEmail} autoFocus={highLevel ? true : undefined} />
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
  );

  // Without a HighLevel target (not the case on /sign-in, which always has one) the page keeps its
  // older look: the pairing code and the password form.
  if (!highLevel) {
    return (
      <AuthCard title="Sign in" subtitle={subtitle} brand={brand}>
        {installed ? (
          <div className="fd-lhl">
            <p className="fd-lsub">In the installed app, sign in with a code from your CRM on another device, or with your email and password.</p>
            <SignInCode startOpen />
          </div>
        ) : (
          <div className="fd-lhl">
            <SignInCode />
          </div>
        )}
        {passwordForm}
      </AuthCard>
    );
  }

  // Two choices (user request 2026-12-12): Sign in with HighLevel and Sign in with a code. Email and
  // password sit behind "Use a password instead". One form is open at a time. In the installed app
  // HighLevel signs in Safari instead, so the code comes first and open there.
  const codeOpen = panel === "code" || (installed && panel === "none");
  const code = <CodeSignIn open={codeOpen} onOpen={() => openPanel("code")} focus={!installed || tapped} />;
  return (
    <AuthCard title="Sign in" subtitle={subtitle} brand={brand}>
      {installed ? (
        <div className="fd-lhl">
          <p className="fd-lsub">In the installed app, sign in with a code. We email or text it to you.</p>
          {code}
        </div>
      ) : null}
      <div className="fd-lhl">
        {/* One filled main action: plain while the code panel (with its own filled button) is open. */}
        <a className={`fd-btn ${codeOpen ? "is-plain" : "is-fill"} fd-lgo`} href={highLevel.href} rel="noopener noreferrer" aria-describedby="fd-lhl-hint">Sign in with HighLevel</a>
        <p className="fd-lsub" id="fd-lhl-hint">
          {highLevel.direct
            ? "HighLevel opens your CRM page. Sign in there if it asks, then you come back here."
            : "Sign in to HighLevel if it asks, open your business, then tap CRM in the left menu."}
        </p>
        {hint ? (
          <p className="fd-lsub">Forgot that password? Reset it on the HighLevel login screen.</p>
        ) : null}
        {installed ? null : code}
      </div>
      {panel === "password" ? (
        passwordForm
      ) : (
        <button type="button" className="fd-link fd-lalt" onClick={() => openPanel("password")}>
          Use a password instead
        </button>
      )}
    </AuthCard>
  );
}
