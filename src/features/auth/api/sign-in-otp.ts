import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { APIError, createAuthEndpoint } from "better-auth/api";
import type { BetterAuthPlugin } from "better-auth";
import { audit, clientKeyFromHeaders } from "./invite-routes";
import { clientTenant, createSessionStarter, type DeviceSignInOptions } from "./device-sign-in";
import { normalizeEmail } from "./invite-check";

// "Sign in with a code" by email or text (user request 2026-12-12). The person types their email and
// picks Email me a code or Text me a code; a 6-digit one-time code goes out through Forge Forward's own
// HighLevel sub-account (SIGN_IN_CODE_SENDER_LOCATION_ID, see the highlevel feature's
// sign-in-code-message.ts). The email goes only to the account's own email, the text only to the
// phone on the person's own HighLevel user, never to anything the visitor typed.
//
// Rules: only an HMAC of the code (keyed with a subkey of the Better Auth secret, bound to the user) is
// stored; 10 minutes; at most 5 tries, each try is claimed in the database before the code is compared,
// so parallel guesses cannot get more; single use; a new code replaces the old one; rate limits per
// email and per address (keys hold keyed hashes, never the email or address). The send answer is the
// same whether or not the email has an account (the work runs after the answer), and every failed
// sign-in gets the same 403. Who may get a code: the same people as the pairing code (clientTenant: an
// owner or office person of a client, not turned off); never an admin or an agency account, which come
// in through HighLevel. The session starts through the same path as the device sign-in
// (createSessionStarter), so a turned-off user, an uninstalled client and TenantLoginLock all refuse.
export const SIGN_IN_OTP_SECONDS = 600;
export const SIGN_IN_OTP_MAX_ATTEMPTS = 5;
// Proposals, not measured numbers.
const SEND_PER_EMAIL = { limit: 5, windowMs: 3600_000 };
const SEND_PER_ADDRESS = { limit: 20, windowMs: 3600_000 };
const VERIFY_PER_EMAIL = { limit: 10, windowMs: 900_000 };
const VERIFY_PER_ADDRESS = { limit: 30, windowMs: 900_000 };
const MAX_EMAIL_LENGTH = 254;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type SignInOtpChannel = "email" | "sms";
export type SignInOtpDelivery = "sent" | "no_phone" | "not_configured" | "failed";

export type SignInOtpStore = {
  // Stores a new code for this user and removes any older one.
  issue(input: { userId: string; tenantId: string; codeHash: string; channel: SignInOtpChannel; expiresAt: Date }): Promise<void>;
  // Takes one try from the user's live code (not used, not expired, fewer than `max` tries) and
  // returns it, or null when there is none left. Atomic: the try counts before the code is compared.
  claimAttempt(userId: string, now: Date, max: number): Promise<{ id: string; tenantId: string; codeHash: string } | null>;
  // Marks the code used. False when it was already used or expired.
  consume(id: string, now: Date): Promise<boolean>;
};

export type SignInOtpSender = {
  // False when SIGN_IN_CODE_SENDER_LOCATION_ID is unset or that sub-account has no usable connection.
  configured(): Promise<boolean>;
  deliver(input: { channel: SignInOtpChannel; userId: string; tenantId: string; email: string; code: string }): Promise<SignInOtpDelivery>;
};

export type SignInOtpOptions = {
  store: SignInOtpStore;
  sender: SignInOtpSender;
  // A fixed-window counter (hitRateLimit). True when the call is allowed; a throw counts as no.
  limit: (key: string, limit: number, windowMs: number) => Promise<boolean>;
  // Runs the lookup and the send after the answer is out (next/server `after` in production), so the
  // answer time does not tell whether the email has an account. Left out, it runs before the answer.
  defer?: (task: () => Promise<void>) => void;
};

export function newSignInOtpCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

// Spaces and any dash a phone keyboard may type. Null when it is not 6 digits.
export function normalizeSignInOtp(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const code = raw.replace(/[\s\-‐‑‒–—−]/g, "");
  return /^\d{6}$/.test(code) ? code : null;
}

export function hashSignInOtp(code: string, userId: string, secret: string): string {
  const subkey = createHmac("sha256", secret).update("sign-in-otp-v1").digest();
  return createHmac("sha256", subkey).update(`${userId}\0${code}`).digest("hex");
}

// Rate-limit keys: a keyed hash, so the RateLimit table holds no email or address.
function limitKey(kind: string, value: string, secret: string): string {
  const subkey = createHmac("sha256", secret).update("sign-in-otp-limit-v1").digest();
  return `${kind}:${createHmac("sha256", subkey).update(value).digest("hex").slice(0, 32)}`;
}

const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function readEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = normalizeEmail(raw);
  return email.length <= MAX_EMAIL_LENGTH && EMAIL_SHAPE.test(email) ? email : null;
}

type FoundUser = { id: string; email: string; role?: unknown; tenantId?: unknown; disabledAt?: unknown };
type UserLookup = { findUserByEmail(email: string): Promise<{ user: unknown } | null> };

export function signInOtpPlugin(options: SignInOtpOptions & { appOrigin: string } & Pick<DeviceSignInOptions, "isTenantBlocked">): BetterAuthPlugin {
  const { blocked, startSession } = createSessionStarter({ isTenantBlocked: options.isTenantBlocked });
  const now = () => new Date(Date.now());
  const allowed = async (keys: Array<[string, { limit: number; windowMs: number }]>) => {
    const results = await Promise.all(keys.map(([key, rule]) => options.limit(key, rule.limit, rule.windowMs).catch(() => false)));
    return results.every(Boolean);
  };
  const findUser = async (adapter: UserLookup, email: string): Promise<FoundUser | null> => {
    const found = await adapter.findUserByEmail(email).catch(() => null);
    return (found?.user as FoundUser | undefined) ?? null;
  };
  const isOtpPath = (path: string) => path === "/sign-in-otp/send" || path === "/sign-in-otp/verify";
  return {
    id: "sign-in-otp",
    // Better Auth's own per-address bucket on top of ours.
    rateLimit: [{ pathMatcher: isOtpPath, window: 60, max: 10 }],
    endpoints: {
      signInOtpSend: createAuthEndpoint("/sign-in-otp/send", { method: "POST" }, async (ctx) => {
        ctx.setHeader("cache-control", "no-store");
        if (ctx.request?.headers.get("origin") !== options.appOrigin) {
          audit("sign_in_otp_send", { outcome: "denied", reason: "origin" });
          throw new APIError("FORBIDDEN", { message: "Forbidden" });
        }
        const body = (ctx.body ?? {}) as { email?: unknown; channel?: unknown };
        const email = readEmail(body.email);
        const channel = body.channel === "email" || body.channel === "sms" ? body.channel : null;
        if (!email || !channel) throw new APIError("BAD_REQUEST", { message: "Bad request", code: "BAD_REQUEST" });
        // Before the email is looked at, so this answer says nothing about accounts.
        const ready = await options.sender.configured().catch(() => false);
        if (!ready) {
          audit("sign_in_otp_send", { outcome: "denied", reason: "not_configured" });
          throw new APIError("SERVICE_UNAVAILABLE", { message: "Code sign-in is not set up yet.", code: "NOT_CONFIGURED" });
        }
        const secret = ctx.context.secret;
        const address = clientKeyFromHeaders(ctx.request?.headers ?? new Headers());
        const ok = await allowed([
          [limitKey("otp-send-email", email, secret), SEND_PER_EMAIL],
          [limitKey("otp-send-ip", address, secret), SEND_PER_ADDRESS],
        ]);
        if (!ok) {
          audit("sign_in_otp_send", { outcome: "denied", reason: "rate_limited", channel });
          throw new APIError("TOO_MANY_REQUESTS", { message: "Too many requests" });
        }
        const adapter = ctx.context.internalAdapter as unknown as UserLookup;
        const work = async () => {
          try {
            const user = await findUser(adapter, email);
            const tenantId = clientTenant(user);
            if (!user || !tenantId) {
              audit("sign_in_otp_send", { outcome: "skipped", reason: "no_client_account", channel });
              return;
            }
            if (await blocked(tenantId)) {
              audit("sign_in_otp_send", { outcome: "skipped", reason: "tenant_blocked", channel });
              return;
            }
            const code = newSignInOtpCode();
            await options.store.issue({ userId: user.id, tenantId, codeHash: hashSignInOtp(code, user.id, secret), channel, expiresAt: new Date(Date.now() + SIGN_IN_OTP_SECONDS * 1000) });
            const delivery = await options.sender.deliver({ channel, userId: user.id, tenantId, email: user.email, code }).catch((): SignInOtpDelivery => "failed");
            audit("sign_in_otp_send", { outcome: delivery, channel, userId: user.id, tenantId });
          } catch (error) {
            audit("sign_in_otp_send", { outcome: "error", channel, error: error instanceof Error ? error.name : "unknown" });
          }
        };
        if (options.defer) options.defer(work);
        else await work();
        return ctx.json({ ok: true });
      }),
      signInOtpVerify: createAuthEndpoint("/sign-in-otp/verify", { method: "POST" }, async (ctx) => {
        ctx.setHeader("cache-control", "no-store");
        // One fixed answer for every failure: the browser never learns which check failed.
        const refuse = (reason: string) => {
          audit("sign_in_otp_verify", { outcome: "denied", reason });
          return new APIError("FORBIDDEN", { message: "Forbidden" });
        };
        if (ctx.request?.headers.get("origin") !== options.appOrigin) throw refuse("origin");
        const body = (ctx.body ?? {}) as { email?: unknown; code?: unknown };
        const email = readEmail(body.email);
        if (!email) throw refuse("bad_request");
        const secret = ctx.context.secret;
        const address = clientKeyFromHeaders(ctx.request?.headers ?? new Headers());
        const ok = await allowed([
          [limitKey("otp-verify-email", email, secret), VERIFY_PER_EMAIL],
          [limitKey("otp-verify-ip", address, secret), VERIFY_PER_ADDRESS],
        ]);
        if (!ok) {
          audit("sign_in_otp_verify", { outcome: "denied", reason: "rate_limited" });
          throw new APIError("TOO_MANY_REQUESTS", { message: "Too many requests" });
        }
        const code = normalizeSignInOtp(body.code);
        if (!code) throw refuse("bad_request");
        const user = await findUser(ctx.context.internalAdapter as unknown as UserLookup, email);
        const tenantId = clientTenant(user);
        if (!user || !tenantId) throw refuse("no_client_account");
        const at = now();
        const row = await options.store.claimAttempt(user.id, at, SIGN_IN_OTP_MAX_ATTEMPTS).catch(() => null);
        if (!row) throw refuse("no_live_code");
        if (!sameHash(hashSignInOtp(code, user.id, secret), row.codeHash)) throw refuse("wrong_code");
        if (!(await options.store.consume(row.id, at).catch(() => false))) throw refuse("used_or_expired");
        // A code never follows a moved account.
        if (row.tenantId !== tenantId) throw refuse("wrong_tenant");
        await startSession(ctx, { kind: "pairing", userId: user.id, tenantId }, (reason) => refuse(reason));
        audit("sign_in_otp_verify", { outcome: "ok", userId: user.id, tenantId });
        return ctx.json({ ok: true });
      }),
    },
  };
}
