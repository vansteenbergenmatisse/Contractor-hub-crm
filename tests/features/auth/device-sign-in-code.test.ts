import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuth, createGuards, createInvitedUser, readSession } from "@/features/auth";
import {
  SIGN_IN_CODE_ALPHABET,
  formatSignInCode,
  hashSignInCode,
  newSignInCode,
  normalizeSignInCode,
} from "../../../src/features/auth/api/sign-in-code";

// "Sign in with a code": the pairing link also comes with a short code for a device that cannot open
// a link (an iPhone Home Screen app has no address bar and its own cookies). Same 5 minutes, single
// use, same person and tenant as the link.
const BASE = "https://app.example.test";
const PASSWORD = "correct horse battery staple";
const YEAR = 60 * 60 * 24 * 365;
const CODE_PATTERN = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/;

type Db = { user: unknown[]; session: unknown[]; account: unknown[]; verification: Array<{ identifier: string; value: string }>; rateLimit: unknown[] };

async function setup(options: { blocked?: (tenantId: string) => Promise<boolean> } = {}) {
  const db: Db = { user: [], session: [], account: [], verification: [], rateLimit: [] };
  const auth = createAuth({
    database: memoryAdapter(db as never),
    secret: Buffer.alloc(32, 7).toString("base64"),
    baseURL: BASE,
    emailSender: { send: async () => ({ delivered: false }) },
    embedLogin: { resolveUserId: async () => "" },
    isTenantBlocked: options.blocked,
    deviceSignIn: true,
  });
  const guards = createGuards({ getSession: (request) => readSession(auth, request.headers) });
  const owner = await createInvitedUser(auth, { email: "o@example.test", name: "O", password: PASSWORD, role: "owner", tenantId: "A" });
  return { auth, guards, db, owner };
}

type Auth = Awaited<ReturnType<typeof setup>>["auth"];

let ip = 0;
const nextIp = () => `203.0.113.${(ip = (ip % 250) + 1)}`;
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${BASE}/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, "x-forwarded-for": nextIp(), ...headers },
    body: JSON.stringify(body),
  });
const cookieHeader = (response: Response) => response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

async function passwordCookie(auth: Auth) {
  const response = await auth.handler(post("/sign-in/email", { email: "o@example.test", password: PASSWORD, rememberMe: true }));
  expect(response.status).toBe(200);
  return cookieHeader(response);
}

async function pairing(auth: Auth): Promise<{ link: string; token: string; code: string; expiresAt: string }> {
  const response = await auth.handler(post("/device-pairing", {}, { cookie: await passwordCookie(auth) }));
  expect(response.status).toBe(200);
  const body = (await response.json()) as { link: string; code: string; expiresAt: string };
  return { ...body, token: body.link.split("#t=")[1] };
}

const redeemCode = (auth: Auth, code: unknown, headers: Record<string, string> = {}) => auth.handler(post("/device-sign-in-code", { code }, headers));
const redeemLink = (auth: Auth, token: string) => auth.handler(post("/device-sign-in", { token }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the code itself", () => {
  it("uses an unambiguous uppercase alphabet with no 0, O, 1, I or L", () => {
    expect(SIGN_IN_CODE_ALPHABET).toHaveLength(31);
    for (const bad of ["0", "O", "1", "I", "L"]) expect(SIGN_IN_CODE_ALPHABET).not.toContain(bad);
    expect(SIGN_IN_CODE_ALPHABET).toBe(SIGN_IN_CODE_ALPHABET.toUpperCase());
  });

  it("is 8 random characters, shown as XXXX-XXXX", () => {
    const codes = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const code = newSignInCode();
      expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
      expect(formatSignInCode(code)).toMatch(CODE_PATTERN);
      codes.add(code);
    }
    expect(codes.size).toBe(200);
  });

  it.each([
    ["abcd-efgh", "ABCDEFGH"],
    ["ABCD EFGH", "ABCDEFGH"],
    [" abcdefgh ", "ABCDEFGH"],
    ["ab cd-ef gh", "ABCDEFGH"],
    ["ABCD—EFGH", "ABCDEFGH"],
  ])("normalises %j", (raw, expected) => {
    expect(normalizeSignInCode(raw)).toBe(expected);
  });

  it.each(["", "ABCDEFG", "ABCDEFGHJ", "ABCD-EFG0", "OOOO-OOOO", "ABCD-EFGI", "ABCD_EFGH", 42, null])("refuses %j", (raw) => {
    expect(normalizeSignInCode(raw)).toBeNull();
  });

  it("hashes with a key: the same code under another secret gives another hash, and neither contains the code", () => {
    const a = hashSignInCode("ABCDEFGH", "secret-one");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(hashSignInCode("ABCDEFGH", "secret-two"));
    expect(a).not.toContain("ABCDEFGH");
  });
});

describe("pairing answers with a code", () => {
  it("returns a XXXX-XXXX code next to the link, and stores only its hash", async () => {
    const { auth, db } = await setup();
    const { code } = await pairing(auth);
    expect(code).toMatch(CODE_PATTERN);
    const stored = JSON.stringify(db.verification);
    expect(stored).not.toContain(code);
    expect(stored).not.toContain(code.replace("-", ""));
    expect(db.verification.filter((row) => row.identifier.startsWith("device-sign-in-code:"))).toHaveLength(1);
  });
});

describe("redeeming a code", () => {
  it("signs this device in with the same long-lived first-party cookie as the link", async () => {
    const { auth, guards } = await setup();
    const { code } = await pairing(auth);
    const response = await redeemCode(auth, code);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const cookie = response.headers.getSetCookie().find((c) => c.includes("session_token")) ?? "";
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/;\s*Secure(;|$)/i);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(Number(/Max-Age=(\d+)/i.exec(cookie)?.[1])).toBe(YEAR);
    const user = await guards.currentUser(new Request(`${BASE}/x`, { headers: { cookie: cookieHeader(response) } }));
    expect(user).toMatchObject({ email: "o@example.test", role: "owner", tenantId: "A" });
  });

  it("accepts the code typed in lowercase, with a space instead of the dash", async () => {
    const { auth } = await setup();
    const { code } = await pairing(auth);
    expect((await redeemCode(auth, ` ${code.toLowerCase().replace("-", " ")} `)).status).toBe(200);
  });

  it("works once", async () => {
    const { auth } = await setup();
    const { code } = await pairing(auth);
    expect((await redeemCode(auth, code)).status).toBe(200);
    const second = await redeemCode(auth, code);
    expect(second.status).toBe(403);
    expect(second.headers.getSetCookie()).toEqual([]);
  });

  it("expires after 5 minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { auth } = await setup();
    const { code } = await pairing(auth);
    vi.setSystemTime(Date.now() + 301_000);
    expect((await redeemCode(auth, code)).status).toBe(403);
  });

  it("still works just before 5 minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { auth } = await setup();
    const { code } = await pairing(auth);
    vi.setSystemTime(Date.now() + 290_000);
    expect((await redeemCode(auth, code)).status).toBe(200);
  });

  it("gives the same generic answer for a wrong, malformed or missing code, with no cookie", async () => {
    const { auth } = await setup();
    await pairing(auth);
    const bodies: string[] = [];
    for (const value of ["ABCD-EFGH", "nope", 42, undefined]) {
      const response = await redeemCode(auth, value);
      expect(response.status).toBe(403);
      expect(response.headers.getSetCookie()).toEqual([]);
      bodies.push(await response.text());
    }
    expect(new Set(bodies).size).toBe(1);
  });

  it("refuses another origin without spending the code", async () => {
    const { auth } = await setup();
    const { code } = await pairing(auth);
    const response = await redeemCode(auth, code, { origin: "https://evil.test" });
    expect(response.status).toBe(403);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect((await redeemCode(auth, code)).status).toBe(200);
  });

  it("refuses a turned-off user", async () => {
    const { auth, owner } = await setup();
    const { code } = await pairing(auth);
    const context = await auth.$context;
    await context.internalAdapter.updateUser(owner.userId, { disabledAt: new Date() } as never);
    expect((await redeemCode(auth, code)).status).toBe(403);
  });

  it("refuses an account that moved to another tenant", async () => {
    const { auth, owner } = await setup();
    const { code } = await pairing(auth);
    const context = await auth.$context;
    await context.internalAdapter.updateUser(owner.userId, { tenantId: "B" } as never);
    expect((await redeemCode(auth, code)).status).toBe(403);
  });

  it("refuses when the client's login was turned off after the code was made", async () => {
    let off = false;
    const { auth } = await setup({ blocked: async () => off });
    const { code } = await pairing(auth);
    off = true;
    expect((await redeemCode(auth, code)).status).toBe(403);
  });

  it("has its own rate-limit bucket: the 11th try from one address inside a minute answers 429", async () => {
    const { auth } = await setup();
    const { token } = await pairing(auth);
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await redeemCode(auth, "ABCD-EFGH", { "x-forwarded-for": "198.51.100.9" })).status);
    expect(statuses.slice(0, 10).every((s) => s === 403)).toBe(true);
    expect(statuses[10]).toBe(429);
    // The link redeem from the same address is a different bucket and still works.
    const link = await auth.handler(post("/device-sign-in", { token }, { "x-forwarded-for": "198.51.100.9" }));
    expect(link.status).toBe(200);
  });

  it("writes audit lines without the code or the email", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const { auth } = await setup();
    const { code } = await pairing(auth);
    await redeemCode(auth, code);
    await redeemCode(auth, code);
    const lines = info.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("device_sign_in_code"));
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line).not.toContain(code);
      expect(line).not.toContain(code.replace("-", ""));
      expect(line).not.toContain("o@example.test");
    }
    expect(lines.map((line) => (JSON.parse(line) as { outcome: string }).outcome)).toEqual(["ok", "denied"]);
  });
});

describe("the code and the link spend each other", () => {
  it("after the code is used, the link no longer works", async () => {
    const { auth } = await setup();
    const { code, token } = await pairing(auth);
    expect((await redeemCode(auth, code)).status).toBe(200);
    expect((await redeemLink(auth, token)).status).toBe(403);
  });

  it("after the link is used, the code no longer works", async () => {
    const { auth } = await setup();
    const { code, token } = await pairing(auth);
    expect((await redeemLink(auth, token)).status).toBe(200);
    expect((await redeemCode(auth, code)).status).toBe(403);
  });
});
