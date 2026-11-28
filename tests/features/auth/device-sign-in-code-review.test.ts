import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryAdapter } from "better-auth/adapters/memory";
import { clientViewCookieName, createAuth, createInvitedUser, issueDeviceToken, signClientView, SIGN_IN_HINT_COOKIE } from "@/features/auth";
import { hashSignInCode } from "../../../src/features/auth/api/sign-in-code";

// Review fixes for "Sign in with a code": link and code racing each other, a global cap on wrong codes,
// the code preview ("who am I signing into"), the HMAC subkey and a few gaps in the first tests.
const BASE = "https://app.example.test";
const SECRET = Buffer.alloc(32, 7).toString("base64");
const PASSWORD = "correct horse battery staple";

type Db = { user: unknown[]; session: unknown[]; account: unknown[]; verification: Array<{ identifier: string; value: string }>; rateLimit: unknown[] };

async function setup(options: { blocked?: (tenantId: string) => Promise<boolean>; hint?: boolean } = {}) {
  const db: Db = { user: [], session: [], account: [], verification: [], rateLimit: [] };
  const auth = createAuth({
    database: memoryAdapter(db as never),
    secret: SECRET,
    baseURL: BASE,
    emailSender: { send: async () => ({ delivered: false }) },
    embedLogin: { resolveUserId: async () => "" },
    isTenantBlocked: options.blocked,
    deviceSignIn: true,
    tenantName: async () => "Sample Roofing",
    ...(options.hint ? { signInHint: { slugForTenant: async () => "sample-roofing" } } : {}),
  });
  const owner = await createInvitedUser(auth, { email: "olivia@example.test", name: "O", password: PASSWORD, role: "owner", tenantId: "A" });
  return { auth, db, owner };
}

type Auth = Awaited<ReturnType<typeof setup>>["auth"];

let ip = 0;
const nextIp = () => `203.0.113.${(ip = (ip % 250) + 1)}`;
const post = (path: string, body: unknown, headers: Record<string, string | undefined> = {}) => {
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries({ "content-type": "application/json", origin: BASE, "x-forwarded-for": nextIp(), ...headers })) {
    if (value !== undefined) merged[key] = value;
  }
  return new Request(`${BASE}/api/auth${path}`, { method: "POST", headers: merged, body: JSON.stringify(body) });
};
const cookieHeader = (response: Response) => response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

async function passwordCookie(auth: Auth, email = "olivia@example.test") {
  const response = await auth.handler(post("/sign-in/email", { email, password: PASSWORD, rememberMe: true }));
  expect(response.status).toBe(200);
  return cookieHeader(response);
}

async function pairing(auth: Auth): Promise<{ token: string; code: string }> {
  const response = await auth.handler(post("/device-pairing", {}, { cookie: await passwordCookie(auth) }));
  expect(response.status).toBe(200);
  const body = (await response.json()) as { link: string; code: string };
  return { token: body.link.split("#t=")[1], code: body.code };
}

const redeemCode = (auth: Auth, code: unknown, headers: Record<string, string | undefined> = {}) => auth.handler(post("/device-sign-in-code", { code }, headers));
const previewCode = (auth: Auth, code: unknown, headers: Record<string, string | undefined> = {}) => auth.handler(post("/device-sign-in-code-preview", { code }, headers));
const redeemLink = (auth: Auth, token: string) => auth.handler(post("/device-sign-in", { token }));
const sessionCookies = (response: Response) => response.headers.getSetCookie().filter((c) => c.includes("session_token=") && !/Max-Age=0/i.test(c));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("link and code racing", () => {
  it("link and code redeemed at the same time: exactly one session", async () => {
    const { auth } = await setup();
    const { token, code } = await pairing(auth);
    const [link, typed] = await Promise.all([redeemLink(auth, token), redeemCode(auth, code)]);
    expect([link.status, typed.status].sort()).toEqual([200, 403]);
    expect(sessionCookies(link).length + sessionCookies(typed).length).toBe(1);
  });

  it("the same code redeemed twice at the same time: one success", async () => {
    const { auth } = await setup();
    const { code } = await pairing(auth);
    const results = await Promise.all([redeemCode(auth, code), redeemCode(auth, code)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 403]);
  });

  it("refuses a link whose paired code row is already gone", async () => {
    const { auth, owner } = await setup();
    const context = await auth.$context;
    const { token } = await issueDeviceToken(context.internalAdapter as never, { kind: "pairing", userId: owner.userId, tenantId: "A" }, new Date(), "f".repeat(64));
    expect((await redeemLink(auth, token)).status).toBe(403);
  });

  it("a code row without a paired link still works once (pairedHash null)", async () => {
    const { auth, owner } = await setup();
    const context = await auth.$context;
    await context.internalAdapter.createVerificationValue({
      identifier: `device-sign-in-code:${hashSignInCode("ABCDEFGH", SECRET)}`,
      value: JSON.stringify({ kind: "pairing", userId: owner.userId, tenantId: "A" }),
      expiresAt: new Date(Date.now() + 60_000),
    });
    expect((await redeemCode(auth, "ABCD-EFGH")).status).toBe(200);
    expect((await redeemCode(auth, "ABCD-EFGH")).status).toBe(403);
  });
});

describe("global cap on wrong codes", () => {
  it("after 60 wrong codes in a minute from any addresses, every code request answers 429 until the minute passes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-28T10:00:05.000Z"));
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const { auth } = await setup();
    const { code } = await pairing(auth);
    for (let i = 0; i < 60; i++) {
      const response = await redeemCode(auth, "ABCD-EFGH", { "x-forwarded-for": `198.51.100.${Math.floor(i / 10) + 1}` });
      expect(response.status).toBe(403);
    }
    // A fresh address, the right code, and the preview: all held back.
    expect((await redeemCode(auth, code, { "x-forwarded-for": "192.0.2.50" })).status).toBe(429);
    expect((await previewCode(auth, code, { "x-forwarded-for": "192.0.2.51" })).status).toBe(429);
    const reasons = info.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("device_sign_in_code")).map((l) => (JSON.parse(l) as { reason?: string }).reason);
    expect(reasons).toContain("global_cap");
    // The next minute: the right code works again.
    vi.setSystemTime(new Date("2026-11-28T10:01:01.000Z"));
    expect((await redeemCode(auth, code, { "x-forwarded-for": "192.0.2.52" })).status).toBe(200);
  });

  it("wrong previews count toward the same cap", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-28T11:00:05.000Z"));
    const { auth } = await setup();
    for (let i = 0; i < 30; i++) await previewCode(auth, "ABCD-EFGH", { "x-forwarded-for": `198.51.100.${Math.floor(i / 10) + 1}` });
    for (let i = 0; i < 30; i++) await redeemCode(auth, "ABCD-EFGH", { "x-forwarded-for": `198.51.100.${Math.floor(i / 10) + 11}` });
    expect((await redeemCode(auth, "ABCD-EFGH", { "x-forwarded-for": "192.0.2.60" })).status).toBe(429);
  });

  it("does not count a malformed code or another origin", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-28T12:00:05.000Z"));
    const { auth } = await setup();
    const { code } = await pairing(auth);
    for (let i = 0; i < 70; i++) {
      const bad = i % 2 === 0 ? redeemCode(auth, "nope", { "x-forwarded-for": `198.51.100.${Math.floor(i / 10) + 1}` }) : redeemCode(auth, "ABCD-EFGH", { origin: "https://evil.test", "x-forwarded-for": `198.51.101.${Math.floor(i / 10) + 1}` });
      expect((await bad).status).toBe(403);
    }
    expect((await redeemCode(auth, code)).status).toBe(200);
  });
});

describe("code preview", () => {
  it("names the masked person and business without spending the code", async () => {
    const { auth } = await setup();
    const { code } = await pairing(auth);
    const response = await previewCode(auth, code.toLowerCase());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ kind: "pairing", person: "o•••@example.test", business: "Sample Roofing", sameAsCurrent: null });
    expect(response.headers.getSetCookie().filter((c) => c.includes("session_token="))).toEqual([]);
    expect((await redeemCode(auth, code)).status).toBe(200);
  });

  it("gives the same 403 for a wrong code, a used code, and a code whose link was used", async () => {
    const { auth } = await setup();
    const first = await pairing(auth);
    await redeemCode(auth, first.code);
    const second = await pairing(auth);
    await redeemLink(auth, second.token);
    for (const value of ["ABCD-EFGH", first.code, second.code, "x"]) expect((await previewCode(auth, value)).status).toBe(403);
  });

  it("refuses another origin and a missing origin", async () => {
    const { auth } = await setup();
    const { code } = await pairing(auth);
    expect((await previewCode(auth, code, { origin: "https://evil.test" })).status).toBe(403);
    expect((await previewCode(auth, code, { origin: undefined })).status).toBe(403);
  });

  it("refuses a turned-off user and a blocked tenant", async () => {
    let off = false;
    const { auth, owner } = await setup({ blocked: async () => off });
    const { code } = await pairing(auth);
    off = true;
    expect((await previewCode(auth, code)).status).toBe(403);
    off = false;
    const context = await auth.$context;
    await context.internalAdapter.updateUser(owner.userId, { disabledAt: new Date() } as never);
    expect((await previewCode(auth, code)).status).toBe(403);
  });

  it("has its own per-address bucket of 10 a minute", async () => {
    const { auth } = await setup();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await previewCode(auth, "ABCD-EFGH", { "x-forwarded-for": "198.51.100.77" })).status);
    expect(statuses[9]).toBe(403);
    expect(statuses[10]).toBe(429);
  });
});

describe("gaps from the first round", () => {
  it("refuses a code redeem with no Origin header, without spending the code", async () => {
    const { auth } = await setup();
    const { code } = await pairing(auth);
    expect((await redeemCode(auth, code, { origin: undefined })).status).toBe(403);
    expect((await redeemCode(auth, code)).status).toBe(200);
  });

  it("an admin with a View-as-client cookie cannot make a pairing", async () => {
    const { auth } = await setup();
    const admin = await createInvitedUser(auth, { email: "admin@example.test", name: "Ad", password: PASSWORD, role: "admin", tenantId: null });
    const cookie = `${await passwordCookie(auth, "admin@example.test")}; ${clientViewCookieName(BASE)}=${signClientView({ adminId: admin.userId, tenantId: "A" }, SECRET, new Date())}`;
    expect((await auth.handler(post("/device-pairing", {}, { cookie }))).status).toBe(403);
  });

  it("sets the sign-in hint cookie on a code redeem", async () => {
    const { auth } = await setup({ hint: true });
    const { code } = await pairing(auth);
    const response = await redeemCode(auth, code);
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie().some((c) => c.startsWith(`${SIGN_IN_HINT_COOKIE}=`))).toBe(true);
  });

  it("a forged x-forwarded-for next to x-vercel-forwarded-for stays in the same bucket", async () => {
    const { auth } = await setup();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      statuses.push((await redeemCode(auth, "ABCD-EFGH", { "x-vercel-forwarded-for": "198.51.100.88", "x-forwarded-for": `10.0.0.${i + 1}` })).status);
    }
    expect(statuses[10]).toBe(429);
  });

  it("keys the code HMAC with a derived subkey, not the raw secret", () => {
    const subkey = createHmac("sha256", SECRET).update("device-sign-in-code-v1").digest();
    expect(hashSignInCode("ABCDEFGH", SECRET)).toBe(createHmac("sha256", subkey).update("ABCDEFGH").digest("hex"));
  });
});
