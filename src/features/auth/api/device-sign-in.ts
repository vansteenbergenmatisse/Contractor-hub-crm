import { createHash, randomBytes } from "node:crypto";
import { APIError, createAuthEndpoint, getSessionFromCtx } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { BetterAuthPlugin, GenericEndpointContext } from "better-auth";
import { audit } from "./invite-routes";
import { maskEmail } from "./email-sender";
import { maskEmailHint } from "./sign-in-hint";
import { cleanBusinessName } from "./set-password-email";
import { formatSignInCode, hashSignInCode, newSignInCode, normalizeSignInCode } from "./sign-in-code";

// Sign a phone or laptop in with the HighLevel login (user decision 2026-11-24, "one login").
// Two kinds of single-use token, both bound to one CRM user and one tenant:
// - "handoff": made by the /embed sign-in inside HighLevel's frame, lives 2 minutes, carries the person
//   from the frame to the full-screen CRM.
// - "pairing": made by a signed-in person ("Open on my phone or laptop"), lives 5 minutes, opened on the
//   other device by QR code or link.
// Before the tap, POST /api/auth/device-sign-in-preview names the masked person and the business a token
// signs in, without spending it, so a link someone else sent cannot silently switch accounts.
// Both are redeemed by POST /api/auth/device-sign-in from the /device-sign-in page, which starts a
// normal first-party session (SameSite=Lax, Secure, HttpOnly, the long keep-me-signed-in lifetime).
//
// Storage: Better Auth's verification table, identifier `device-sign-in:<sha256 of the token>`, so the
// token itself is never stored. Redeem uses Better Auth's atomic single-use consume: a second use and
// an expired token both fail. The token is 32 random bytes and travels only in a URL fragment and a
// POST body, never in a query string, a log line or the session cookie.
//
// A pairing also has a short code (XXXX-XXXX, api/sign-in-code.ts) for a device that cannot open the
// link, such as an iPhone Home Screen app (own cookies, no address bar). Same person, tenant, 5 minutes
// and single use; stored as an HMAC under `device-sign-in-code:`. Redeemed by POST
// /api/auth/device-sign-in-code from /sign-in. Spending the link or the code also spends the other.
export type DeviceTokenKind = "handoff" | "pairing";

export const DEVICE_TOKEN_SECONDS: Record<DeviceTokenKind, number> = { handoff: 120, pairing: 300 };
export const DEVICE_SIGN_IN_PATH = "/device-sign-in";

const IDENTIFIER_PREFIX = "device-sign-in:";
// The pairing's short code (api/sign-in-code.ts): `device-sign-in-code:<HMAC of the code>`.
const CODE_IDENTIFIER_PREFIX = "device-sign-in-code:";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/; // 32 bytes, base64url, no padding
const RATE_WINDOW_SECONDS = 60;
const RATE_MAX_REQUESTS = 10; // proposal, not a measured number

export const newDeviceToken = () => randomBytes(32).toString("base64url");
export const hashDeviceToken = (token: string) => createHash("sha256").update(token).digest("hex");
export const isDeviceToken = (value: unknown): value is string => typeof value === "string" && TOKEN_PATTERN.test(value);

// The link a person opens on the other device. The token is in the fragment: browsers never send it
// to a server, so it is not in access logs or a Referer header.
export const deviceSignInLink = (appOrigin: string, token: string) => `${appOrigin.replace(/\/+$/, "")}${DEVICE_SIGN_IN_PATH}#t=${token}`;

// `agency`: a handoff made by an agency sign-in (api/agency-access.ts). The redeem binds the new session
// to `tenantId` again (AgencySession) and keeps it short. Only ever a handoff: an agency account can
// never ask for a pairing (clientTenant is null for it), so it always comes in through HighLevel.
type Grant = { kind: DeviceTokenKind; userId: string; tenantId: string; agency?: true };

type InternalAdapter = {
  createVerificationValue(data: { identifier: string; value: string; expiresAt: Date }): Promise<unknown>;
  consumeVerificationValue(identifier: string): Promise<{ value: string; expiresAt: Date } | null>;
  findVerificationValue(identifier: string): Promise<{ value: string; expiresAt: Date } | null>;
};

// A stored row back to a grant: null when it is missing, expired or not what issueDeviceToken wrote.
function grantFromRow(row: { value: string; expiresAt: Date } | null): Grant | null {
  if (!row || new Date(row.expiresAt).getTime() <= Date.now()) return null;
  try {
    const grant = JSON.parse(row.value) as Partial<Grant>;
    if ((grant.kind !== "handoff" && grant.kind !== "pairing") || typeof grant.userId !== "string" || typeof grant.tenantId !== "string") return null;
    if (grant.agency === true) return grant.kind === "handoff" ? { kind: "handoff", userId: grant.userId, tenantId: grant.tenantId, agency: true } : null;
    return { kind: grant.kind, userId: grant.userId, tenantId: grant.tenantId };
  } catch {
    return null;
  }
}

// The other half of a pairing: a link row names its code's hash (`code`) and a code row its link's hash
// (`link`), so spending one also spends the other.
function pairedHash(row: { value: string } | null, key: "code" | "link"): string | null {
  if (!row) return null;
  try {
    const value = (JSON.parse(row.value) as Record<string, unknown>)[key];
    return typeof value === "string" && /^[0-9a-f]{64}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

// Stores a new token for this user and tenant and returns it (the caller hands it to the browser once).
// `codeHash`: the pairing's sign-in code, spent together with the link.
export async function issueDeviceToken(adapter: InternalAdapter, grant: Grant, now: Date = new Date(), codeHash?: string): Promise<{ token: string; expiresAt: Date }> {
  const token = newDeviceToken();
  const expiresAt = new Date(now.getTime() + DEVICE_TOKEN_SECONDS[grant.kind] * 1000);
  const value = JSON.stringify(codeHash ? { ...grant, code: codeHash } : grant);
  await adapter.createVerificationValue({ identifier: IDENTIFIER_PREFIX + hashDeviceToken(token), value, expiresAt });
  return { token, expiresAt };
}

// Single use: the row is gone after this call whatever the outcome. Expired, unknown and used tokens
// all give null. A pairing link also takes its sign-in code with it.
//
// Link and code racing: the link row is the lock. Both redeems consume the link row first (the code
// redeem only reads its code row before that), so whoever gets the link row wins and the other gets
// null. A redeem whose paired row is already gone is refused too.
export async function consumeDeviceToken(adapter: InternalAdapter, token: string): Promise<Grant | null> {
  const row = await adapter.consumeVerificationValue(IDENTIFIER_PREFIX + hashDeviceToken(token)).catch(() => null);
  const code = pairedHash(row, "code");
  if (code && !(await adapter.consumeVerificationValue(CODE_IDENTIFIER_PREFIX + code).catch(() => null))) return null;
  return grantFromRow(row);
}

// A pairing with both ways in: the link (token) and the short code, same person, tenant and expiry.
export async function issuePairing(adapter: InternalAdapter, grant: Omit<Grant, "kind">, secret: string, now: Date = new Date()): Promise<{ token: string; code: string; expiresAt: Date }> {
  const code = newSignInCode();
  const codeHash = hashSignInCode(code, secret);
  const issued = await issueDeviceToken(adapter, { ...grant, kind: "pairing" }, now, codeHash);
  await adapter.createVerificationValue({
    identifier: CODE_IDENTIFIER_PREFIX + codeHash,
    value: JSON.stringify({ kind: "pairing", userId: grant.userId, tenantId: grant.tenantId, link: hashDeviceToken(issued.token) }),
    expiresAt: issued.expiresAt,
  });
  return { token: issued.token, code: formatSignInCode(code), expiresAt: issued.expiresAt };
}

// Single use, like the token: the code row is gone after a success and its link is spent too. `code` is
// already normalised (normalizeSignInCode). Takes the link row first (see consumeDeviceToken).
export async function consumeSignInCode(adapter: InternalAdapter, code: string, secret: string): Promise<Grant | null> {
  const identifier = CODE_IDENTIFIER_PREFIX + hashSignInCode(code, secret);
  const found = await adapter.findVerificationValue(identifier).catch(() => null);
  if (!grantFromRow(found)) return null;
  const link = pairedHash(found, "link");
  if (link && !(await adapter.consumeVerificationValue(IDENTIFIER_PREFIX + link).catch(() => null))) return null;
  const grant = grantFromRow(await adapter.consumeVerificationValue(identifier).catch(() => null));
  return grant?.kind === "pairing" ? grant : null;
}

// Read only, for the code preview: null when the code is unknown, expired, used, or its link was used.
// A database error is thrown (the preview answers 500, not "wrong code").
export async function peekSignInCode(adapter: InternalAdapter, code: string, secret: string): Promise<Grant | null> {
  const row = await adapter.findVerificationValue(CODE_IDENTIFIER_PREFIX + hashSignInCode(code, secret));
  const grant = grantFromRow(row);
  if (grant?.kind !== "pairing") return null;
  const link = pairedHash(row, "link");
  if (link && !grantFromRow(await adapter.findVerificationValue(IDENTIFIER_PREFIX + link))) return null;
  return grant;
}

// The global cap on wrong codes, across every address: each wrong code (redeem or preview) adds one
// verification row named after its one-minute window; at CODE_FAIL_MAX rows in the current window every
// code request answers 429 until the window ends. Durable (database), so it holds across serverless
// instances. Inserting one row per failure needs no read-modify-write, so parallel failures all count.
export const CODE_FAIL_WINDOW_SECONDS = 60;
export const CODE_FAIL_MAX = 60;
const CODE_FAIL_PREFIX = "device-sign-in-code-fail:";

type CountingAdapter = {
  count(data: { model: string; where: Array<{ field: string; value: string | Date; operator?: string }> }): Promise<number>;
  create(data: { model: string; data: Record<string, unknown> }): Promise<unknown>;
  deleteMany(data: { model: string; where: Array<{ field: string; value: string | Date; operator?: string }> }): Promise<unknown>;
};

const failWindow = (now: number) => {
  const start = Math.floor(now / (CODE_FAIL_WINDOW_SECONDS * 1000)) * CODE_FAIL_WINDOW_SECONDS * 1000;
  return { identifier: `${CODE_FAIL_PREFIX}${start}`, end: new Date(start + CODE_FAIL_WINDOW_SECONDS * 1000) };
};

async function codeCapReached(adapter: CountingAdapter, now = Date.now()): Promise<boolean> {
  const { identifier } = failWindow(now);
  return (await adapter.count({ model: "verification", where: [{ field: "identifier", value: identifier }] })) >= CODE_FAIL_MAX;
}

async function recordCodeFailure(adapter: CountingAdapter, now = Date.now()): Promise<void> {
  const { identifier, end } = failWindow(now);
  try {
    await adapter.create({ model: "verification", data: { identifier, value: "1", expiresAt: end, createdAt: new Date(now), updatedAt: new Date(now) } });
    // Old windows are no longer counted; clear them so the table does not grow.
    await adapter.deleteMany({
      model: "verification",
      where: [
        { field: "identifier", operator: "starts_with", value: CODE_FAIL_PREFIX },
        { field: "expiresAt", operator: "lte", value: new Date(now) },
      ],
    });
  } catch {
    // A failed count write never changes the answer to the person.
  }
}

// Read only: the row stays, so only the redeem ever spends a token. A database error is thrown, not
// turned into "no token", so the page never calls a link expired because the database was down.
export async function peekDeviceToken(adapter: InternalAdapter, token: string): Promise<Grant | null> {
  return grantFromRow(await adapter.findVerificationValue(IDENTIFIER_PREFIX + hashDeviceToken(token)));
}

// What the /device-sign-in page may show before the tap. No full email, no ids, no token.
export type DeviceSignInPreview = { kind: DeviceTokenKind; person: string; business: string | null; sameAsCurrent: boolean | null };

type ClientUser = { id: string; role?: unknown; tenantId?: unknown; disabledAt?: unknown };

// Only a client's person (owner or office, with a tenant, not turned off) can use a device token.
// Admins keep their own password sign-in; View as client never reaches this (it is not a session).
export function clientTenant(user: ClientUser | null): string | null {
  if (!user || user.disabledAt) return null;
  if (user.role !== "owner" && user.role !== "office") return null;
  return typeof user.tenantId === "string" && user.tenantId.length > 0 ? user.tenantId : null;
}

// The account an agency handoff may sign in: tenantless and not turned off (an agency account or an
// admin). bindAgencySession re-checks the full rule under the user lock.
function agencyGrantFits(user: ClientUser | null, grant: Grant): boolean {
  return !!user && grant.agency === true && grant.kind === "handoff" && !user.disabledAt && (user.tenantId === null || user.tenantId === undefined);
}

const grantFits = (user: ClientUser | null, grant: Grant) => (grant.agency ? agencyGrantFits(user, grant) : clientTenant(user) === grant.tenantId);

export type DeviceSignInOptions = {
  appOrigin: string;
  // Binds a new agency session to its client (db/agency-access.ts), or deletes it and answers false.
  // Left out, an agency handoff is refused.
  bindAgencySession?: (input: { userId: string; tenantId: string; sessionToken: string }) => Promise<boolean>;
  // True when the tenant was uninstalled or its login is off. A throw counts as blocked.
  isTenantBlocked?: (tenantId: string) => Promise<boolean>;
  // The business name the preview shows (null or a throw: no name is shown).
  describeTenant?: (tenantId: string) => Promise<string | null>;
};

export type SessionGrant = Grant;

// The one way a spent link or code becomes a session: the device sign-in below and the emailed or
// texted sign-in code (api/sign-in-otp.ts) both use it, so the account, tenant and login-lock checks
// and the cookie are the same for every way in.
export function createSessionStarter(options: Pick<DeviceSignInOptions, "isTenantBlocked" | "bindAgencySession">) {
  const blocked = async (tenantId: string) => {
    if (!options.isTenantBlocked) return false;
    try {
      return await options.isTenantBlocked(tenantId);
    } catch {
      return true;
    }
  };
  // After a link or code was spent: the account must still be this tenant's person and the tenant open,
  // then a normal first-party session starts on this device. Throws refuse(...) otherwise.
  const startSession = async (ctx: GenericEndpointContext, grant: Grant, refuse: (reason: string, kind?: DeviceTokenKind) => APIError) => {
    const user = (await ctx.context.internalAdapter.findUserById(grant.userId)) as (ClientUser & { email: string; name: string }) | null;
    if (!user) throw refuse("no_user", grant.kind);
    // A token never follows a moved account.
    if (!grantFits(user, grant)) throw refuse("wrong_user", grant.kind);
    if (await blocked(grant.tenantId)) throw refuse("tenant_blocked", grant.kind);
    if (grant.agency) {
      // Agency: the same one-day session as inside HighLevel (do not remember), bound to the client.
      if (!options.bindAgencySession) throw refuse("agency_not_configured", grant.kind);
      const session = await ctx.context.internalAdapter.createSession(grant.userId, true).catch(() => null);
      if (!session) throw refuse("no_session", grant.kind);
      const isBound = await Promise.resolve()
        .then(() => options.bindAgencySession?.({ userId: grant.userId, tenantId: grant.tenantId, sessionToken: session.token }) ?? false)
        .catch(() => false);
      if (!isBound) {
        await ctx.context.internalAdapter.deleteSession(session.token).catch(() => {});
        throw refuse("agency_bind_failed", grant.kind);
      }
      await setSessionCookie(ctx, { session, user: user as never }, true);
      return;
    }
    // The session create hook (api/auth.ts) also refuses a turned-off user or a blocked tenant.
    const session = await ctx.context.internalAdapter.createSession(grant.userId, false).catch(() => null);
    if (!session) throw refuse("no_session", grant.kind);
    // A first-party session: SameSite=Lax (Better Auth's default), Secure on https, HttpOnly, the
    // long lifetime. It also expires an old "do not remember" cookie left by the framed sign-in.
    await setSessionCookie(ctx, { session, user: user as never }, false);
  };
  return { blocked, startSession };
}

export function deviceSignInPlugin(options: DeviceSignInOptions): BetterAuthPlugin {
  const { blocked, startSession } = createSessionStarter(options);
  // Better Auth keys each rule on address and path, so every path below is its own 10-a-minute bucket.
  const isRateLimited = (path: string) =>
    path === "/device-sign-in" || path === "/device-sign-in-preview" || path === "/device-pairing" || path === "/device-sign-in-code" || path === "/device-sign-in-code-preview";
  // What a preview (link or code) answers: the masked person, the business name, and whether this
  // browser is already signed in as that person.
  const previewOf = async (ctx: GenericEndpointContext, grant: Grant, user: { email: string }): Promise<DeviceSignInPreview> => {
    let business: string | null = null;
    if (options.describeTenant) {
      try {
        // The client's admin types this name in HighLevel: same cleaning and length cap as the mail.
        business = cleanBusinessName(await options.describeTenant(grant.tenantId));
      } catch {
        business = null; // the page then names the person only
      }
    }
    const current = await getSessionFromCtx(ctx).catch(() => null);
    const sameAsCurrent = current ? current.user.id === grant.userId : null;
    return { kind: grant.kind, person: maskEmailHint(user.email) ?? maskEmail(user.email), business, sameAsCurrent };
  };
  // The global cap on wrong codes (see CODE_FAIL_MAX): 429 for everyone until the window ends, with its
  // own audit reason so it can be alerted on.
  const holdAtGlobalCap = async (counter: CountingAdapter, auditName: string) => {
    if (!(await codeCapReached(counter))) return;
    audit(auditName, { outcome: "denied", reason: "global_cap" });
    throw new APIError("TOO_MANY_REQUESTS", { message: "Too many requests" });
  };
  return {
    id: "device-sign-in",
    rateLimit: [{ pathMatcher: isRateLimited, window: RATE_WINDOW_SECONDS, max: RATE_MAX_REQUESTS }],
    endpoints: {
      // Redeem a handoff or pairing token on this device.
      deviceSignIn: createAuthEndpoint("/device-sign-in", { method: "POST" }, async (ctx) => {
        ctx.setHeader("cache-control", "no-store");
        // One fixed answer for every failure: the browser never learns which check failed.
        const refuse = (reason: string, kind?: DeviceTokenKind) => {
          audit("device_sign_in", { outcome: "denied", reason, ...(kind ? { kind } : {}) });
          return new APIError("FORBIDDEN", { message: "Forbidden" });
        };
        if (ctx.request?.headers.get("origin") !== options.appOrigin) throw refuse("origin");
        const token = (ctx.body as { token?: unknown } | null)?.token;
        if (!isDeviceToken(token)) throw refuse("bad_request");
        const grant = await consumeDeviceToken(ctx.context.internalAdapter as unknown as InternalAdapter, token);
        if (!grant) throw refuse("invalid_or_used");
        await startSession(ctx, grant, refuse);
        audit("device_sign_in", { outcome: "ok", kind: grant.kind, userId: grant.userId, tenantId: grant.tenantId });
        return ctx.json({ ok: true });
      }),
      // Redeem a pairing's short code, typed on /sign-in (an installed iPhone app cannot open the link).
      // Same checks and cookie as the link redeem, the same fixed 403 for a wrong, expired, used or
      // malformed code, and its own rate-limit bucket. The audit line never has the code or an email.
      deviceSignInCode: createAuthEndpoint("/device-sign-in-code", { method: "POST" }, async (ctx) => {
        ctx.setHeader("cache-control", "no-store");
        const refuse = (reason: string) => {
          audit("device_sign_in_code", { outcome: "denied", reason });
          return new APIError("FORBIDDEN", { message: "Forbidden" });
        };
        if (ctx.request?.headers.get("origin") !== options.appOrigin) throw refuse("origin");
        const counter = ctx.context.adapter as unknown as CountingAdapter;
        await holdAtGlobalCap(counter, "device_sign_in_code");
        const code = normalizeSignInCode((ctx.body as { code?: unknown } | null)?.code);
        if (!code) throw refuse("bad_request");
        const grant = await consumeSignInCode(ctx.context.internalAdapter as unknown as InternalAdapter, code, ctx.context.secret);
        if (!grant) {
          await recordCodeFailure(counter);
          throw refuse("invalid_or_used");
        }
        await startSession(ctx, grant, refuse);
        audit("device_sign_in_code", { outcome: "ok", userId: grant.userId, tenantId: grant.tenantId });
        return ctx.json({ ok: true });
      }),
      // Who and which business a code signs in, before Continue: the link preview for a typed code.
      // Nothing spent, no cookie. Same origin check, its own per-address bucket, the same global cap
      // (a wrong code here counts too), the same fixed 403; a database error is a 500.
      deviceSignInCodePreview: createAuthEndpoint("/device-sign-in-code-preview", { method: "POST" }, async (ctx) => {
        ctx.setHeader("cache-control", "no-store");
        const refuse = (reason: string) => {
          audit("device_sign_in_code_preview", { outcome: "denied", reason });
          return new APIError("FORBIDDEN", { message: "Forbidden" });
        };
        if (ctx.request?.headers.get("origin") !== options.appOrigin) throw refuse("origin");
        const counter = ctx.context.adapter as unknown as CountingAdapter;
        await holdAtGlobalCap(counter, "device_sign_in_code_preview");
        const code = normalizeSignInCode((ctx.body as { code?: unknown } | null)?.code);
        if (!code) throw refuse("bad_request");
        let grant: Grant | null;
        let user: (ClientUser & { email: string }) | null;
        try {
          grant = await peekSignInCode(ctx.context.internalAdapter as unknown as InternalAdapter, code, ctx.context.secret);
          user = grant ? ((await ctx.context.internalAdapter.findUserById(grant.userId)) as (ClientUser & { email: string }) | null) : null;
        } catch {
          audit("device_sign_in_code_preview", { outcome: "error" });
          throw new APIError("INTERNAL_SERVER_ERROR", { message: "Server error" });
        }
        if (!grant) {
          await recordCodeFailure(counter);
          throw refuse("invalid_or_used");
        }
        if (!user) throw refuse("no_user");
        if (!grantFits(user, grant)) throw refuse("wrong_user");
        if (await blocked(grant.tenantId)) throw refuse("tenant_blocked");
        const body = await previewOf(ctx, grant, user);
        audit("device_sign_in_code_preview", { outcome: "ok", userId: grant.userId, tenantId: grant.tenantId });
        return ctx.json(body);
      }),
      // Who and which business a token signs in, before the tap. Same checks as the redeem, nothing spent,
      // no cookie set. The same fixed 403 for every refusal; a database error is a 500 instead, so it
      // never reads as an expired link. Its own rate-limit bucket (Better Auth keys on address and path).
      deviceSignInPreview: createAuthEndpoint("/device-sign-in-preview", { method: "POST" }, async (ctx) => {
        ctx.setHeader("cache-control", "no-store");
        const refuse = (reason: string, kind?: DeviceTokenKind) => {
          audit("device_sign_in_preview", { outcome: "denied", reason, ...(kind ? { kind } : {}) });
          return new APIError("FORBIDDEN", { message: "Forbidden" });
        };
        if (ctx.request?.headers.get("origin") !== options.appOrigin) throw refuse("origin");
        const token = (ctx.body as { token?: unknown } | null)?.token;
        if (!isDeviceToken(token)) throw refuse("bad_request");
        const failed = () => {
          audit("device_sign_in_preview", { outcome: "error" });
          return new APIError("INTERNAL_SERVER_ERROR", { message: "Server error" });
        };
        let grant: Grant | null;
        let user: (ClientUser & { email: string }) | null;
        try {
          grant = await peekDeviceToken(ctx.context.internalAdapter as unknown as InternalAdapter, token);
          user = grant ? ((await ctx.context.internalAdapter.findUserById(grant.userId)) as (ClientUser & { email: string }) | null) : null;
        } catch {
          throw failed();
        }
        if (!grant) throw refuse("invalid_or_used");
        if (!user) throw refuse("no_user", grant.kind);
        if (!grantFits(user, grant)) throw refuse("wrong_user", grant.kind);
        if (await blocked(grant.tenantId)) throw refuse("tenant_blocked", grant.kind);
        const body = await previewOf(ctx, grant, user);
        audit("device_sign_in_preview", { outcome: "ok", kind: grant.kind, userId: grant.userId, tenantId: grant.tenantId, sameAsCurrent: String(body.sameAsCurrent) });
        return ctx.json(body);
      }),
      // A signed-in client person asks for a pairing link for another device.
      devicePairing: createAuthEndpoint("/device-pairing", { method: "POST" }, async (ctx) => {
        ctx.setHeader("cache-control", "no-store");
        const refuse = (reason: string) => {
          audit("device_pairing", { outcome: "denied", reason });
          return new APIError("FORBIDDEN", { message: "Forbidden" });
        };
        if (ctx.request?.headers.get("origin") !== options.appOrigin) throw refuse("origin");
        const current = await getSessionFromCtx(ctx).catch(() => null);
        if (!current) throw new APIError("UNAUTHORIZED", { message: "Unauthorized" });
        const user = current.user as ClientUser;
        const tenantId = clientTenant(user);
        if (!tenantId) throw refuse("not_a_client");
        if (await blocked(tenantId)) throw refuse("tenant_blocked");
        const issued = await issuePairing(ctx.context.internalAdapter as unknown as InternalAdapter, { userId: user.id, tenantId }, ctx.context.secret);
        audit("device_pairing", { outcome: "ok", userId: user.id, tenantId });
        return ctx.json({ link: deviceSignInLink(options.appOrigin, issued.token), code: issued.code, expiresAt: issued.expiresAt.toISOString() });
      }),
    },
  };
}
