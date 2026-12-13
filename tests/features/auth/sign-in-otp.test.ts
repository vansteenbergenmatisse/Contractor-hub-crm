import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuth, createGuards, createInvitedUser, readSession } from "@/features/auth";
import {
  hashSignInOtp,
  newSignInOtpCode,
  normalizeSignInOtp,
  SIGN_IN_OTP_MAX_ATTEMPTS,
  SIGN_IN_OTP_SECONDS,
  type SignInOtpDelivery,
  type SignInOtpStore,
} from "../../../src/features/auth/api/sign-in-otp";

// "Sign in with a code" by email or text (user request 2026-12-12): a 6-digit one-time code sent
// through Forge Forward's own HighLevel sub-account. Hashed at rest, 10 minutes, 5 wrong tries, single
// use, rate limited, and the same answer whether or not the email has an account.
const BASE = "https://app.example.test";
const PASSWORD = "correct horse battery staple";
const SECRET = Buffer.alloc(32, 7).toString("base64");

type Row = { id: string; userId: string; tenantId: string; codeHash: string; channel: string; attempts: number; expiresAt: Date; usedAt: Date | null };

// The database store's rules, in memory (db/sign-in-otp.ts is the Prisma version).
function memoryStore() {
  const rows: Row[] = [];
  let next = 0;
  const store: SignInOtpStore = {
    async issue(input) {
      for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i].userId === input.userId) rows.splice(i, 1);
      rows.push({ id: `otp${(next += 1)}`, ...input, attempts: 0, usedAt: null });
    },
    async claimAttempt(userId, now, max) {
      const row = rows.find((r) => r.userId === userId && r.usedAt === null && r.expiresAt > now && r.attempts < max);
      if (!row) return null;
      row.attempts += 1;
      return { id: row.id, tenantId: row.tenantId, codeHash: row.codeHash };
    },
    async consume(id, now) {
      const row = rows.find((r) => r.id === id && r.usedAt === null && r.expiresAt > now);
      if (!row) return false;
      row.usedAt = now;
      return true;
    },
  };
  return { rows, store };
}

type Sent = { channel: string; userId: string; tenantId: string; email: string; code: string };

async function setup(options: { configured?: boolean; blocked?: (tenantId: string) => Promise<boolean>; limit?: (key: string) => Promise<boolean>; delivery?: SignInOtpDelivery } = {}) {
  const db = { user: [], session: [], account: [], verification: [], rateLimit: [] };
  const { rows, store } = memoryStore();
  const sent: Sent[] = [];
  const limitKeys: string[] = [];
  const auth = createAuth({
    database: memoryAdapter(db as never),
    secret: SECRET,
    baseURL: BASE,
    emailSender: { send: async () => ({ delivered: false }) },
    isTenantBlocked: options.blocked,
    signInOtp: {
      store,
      limit: async (key) => {
        limitKeys.push(key);
        return options.limit ? options.limit(key) : true;
      },
      sender: {
        configured: async () => options.configured ?? true,
        deliver: async (input) => {
          sent.push(input);
          return options.delivery ?? "sent";
        },
      },
    },
  });
  const guards = createGuards({ getSession: (request) => readSession(auth, request.headers) });
  const owner = await createInvitedUser(auth, { email: "o@example.test", name: "O", password: PASSWORD, role: "owner", tenantId: "A" });
  const admin = await createInvitedUser(auth, { email: "admin@example.test", name: "Ad", password: PASSWORD, role: "admin", tenantId: null });
  return { auth, guards, rows, sent, limitKeys, owner, admin };
}

type Auth = Awaited<ReturnType<typeof setup>>["auth"];

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${BASE}/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, "x-forwarded-for": "203.0.113.9", ...headers },
    body: JSON.stringify(body),
  });
const cookieHeader = (response: Response) => response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const send = (auth: Auth, email: string, channel: unknown = "email", headers: Record<string, string> = {}) => auth.handler(post("/sign-in-otp/send", { email, channel }, headers));
const verify = (auth: Auth, email: string, code: unknown, headers: Record<string, string> = {}) => auth.handler(post("/sign-in-otp/verify", { email, code }, headers));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the one-time code", () => {
  it("is 6 random digits", () => {
    const codes = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const code = newSignInOtpCode();
      expect(code).toMatch(/^\d{6}$/);
      codes.add(code);
    }
    expect(codes.size).toBeGreaterThan(190);
  });

  it("normalises spaces and dashes and refuses anything that is not 6 digits", () => {
    expect(normalizeSignInOtp(" 123 456 ")).toBe("123456");
    expect(normalizeSignInOtp("123-456")).toBe("123456");
    for (const bad of ["12345", "1234567", "abcdef", "ABCD-EFGH", 123456, null]) expect(normalizeSignInOtp(bad)).toBeNull();
  });

  it("is stored only as a keyed hash bound to the user", () => {
    const hash = hashSignInOtp("123456", "user-1", SECRET);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain("123456");
    expect(hashSignInOtp("123456", "user-2", SECRET)).not.toBe(hash);
    expect(hashSignInOtp("123456", "user-1", Buffer.alloc(32, 8).toString("base64"))).not.toBe(hash);
  });

  it("lives 10 minutes and allows 5 tries", () => {
    expect(SIGN_IN_OTP_SECONDS).toBe(600);
    expect(SIGN_IN_OTP_MAX_ATTEMPTS).toBe(5);
  });
});

describe("sending a code", () => {
  it("sends a code to the account's own email and stores only its hash", async () => {
    const { auth, rows, sent, owner } = await setup();
    const response = await send(auth, "  O@Example.test ");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ channel: "email", userId: owner.userId, tenantId: "A", email: "o@example.test" });
    expect(rows).toHaveLength(1);
    expect(rows[0].codeHash).toBe(hashSignInOtp(sent[0].code, owner.userId, SECRET));
    expect(JSON.stringify(rows)).not.toContain(sent[0].code);
    expect(rows[0].expiresAt.getTime() - Date.now()).toBeGreaterThan(590_000);
    expect(rows[0].expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(600_000);
  });

  it("passes the text channel on (the phone is looked up on the server, never typed)", async () => {
    const { auth, sent } = await setup();
    const response = await auth.handler(post("/sign-in-otp/send", { email: "o@example.test", channel: "sms", phone: "+15550000000" }));
    expect(response.status).toBe(200);
    expect(sent[0].channel).toBe("sms");
    expect(sent[0]).not.toHaveProperty("phone");
  });

  it("answers the same for an unknown email and sends nothing", async () => {
    const { auth, sent, rows } = await setup();
    const known = await send(auth, "o@example.test");
    const unknown = await send(auth, "nobody@example.test");
    expect(unknown.status).toBe(known.status);
    expect(await unknown.json()).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(rows).toHaveLength(1);
  });

  it("answers the same when the text could not go (no phone on the HighLevel user)", async () => {
    const { auth } = await setup({ delivery: "no_phone" });
    const response = await send(auth, "o@example.test", "sms");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("sends nothing to an admin or a tenantless (agency) account, like the pairing code", async () => {
    const { auth, sent } = await setup();
    expect((await send(auth, "admin@example.test")).status).toBe(200);
    expect(sent).toHaveLength(0);
  });

  it("sends nothing while the client's login is off", async () => {
    const { auth, sent } = await setup({ blocked: async () => true });
    expect((await send(auth, "o@example.test")).status).toBe(200);
    expect(sent).toHaveLength(0);
  });

  it("says code sign-in is not set up when no sender is configured, before looking at the email", async () => {
    const { auth, sent, limitKeys } = await setup({ configured: false });
    const response = await send(auth, "o@example.test");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "NOT_CONFIGURED" });
    expect(sent).toHaveLength(0);
    expect(limitKeys).toHaveLength(0);
  });

  it("refuses another origin and a bad channel", async () => {
    const { auth, sent } = await setup();
    expect((await send(auth, "o@example.test", "email", { origin: "https://evil.example" })).status).toBe(403);
    expect((await send(auth, "o@example.test", "fax")).status).toBe(400);
    expect((await send(auth, "not-an-email")).status).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it("is rate limited per email and per address, with no email in the key", async () => {
    const { auth, sent, limitKeys } = await setup({ limit: async (key) => !key.startsWith("otp-send-email:") });
    const response = await send(auth, "o@example.test");
    expect(response.status).toBe(429);
    expect(sent).toHaveLength(0);
    expect(limitKeys.some((key) => key.startsWith("otp-send-email:"))).toBe(true);
    expect(limitKeys.some((key) => key.startsWith("otp-send-ip:"))).toBe(true);
    expect(limitKeys.join(" ")).not.toContain("example.test");
  });

  it("fails closed when the rate limit cannot be counted", async () => {
    const { auth, sent } = await setup({
      limit: async () => {
        throw new Error("db down");
      },
    });
    expect((await send(auth, "o@example.test")).status).toBe(429);
    expect(sent).toHaveLength(0);
  });

  it("a new code replaces the old one", async () => {
    const { auth, sent } = await setup();
    await send(auth, "o@example.test");
    await send(auth, "o@example.test");
    const [first, second] = sent;
    if (first.code !== second.code) expect((await verify(auth, "o@example.test", first.code)).status).toBe(403);
    expect((await verify(auth, "o@example.test", second.code)).status).toBe(200);
  });
});

describe("signing in with the code", () => {
  it("starts the normal long session for the account", async () => {
    const { auth, guards, sent, owner } = await setup();
    await send(auth, "o@example.test");
    const response = await verify(auth, "O@example.test", ` ${sent[0].code.slice(0, 3)} ${sent[0].code.slice(3)}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const user = await guards.currentUser(new Request(BASE, { headers: { cookie: cookieHeader(response) } }));
    expect(user?.id).toBe(owner.userId);
    expect(user?.tenantId).toBe("A");
  });

  it("is single use", async () => {
    const { auth, sent } = await setup();
    await send(auth, "o@example.test");
    expect((await verify(auth, "o@example.test", sent[0].code)).status).toBe(200);
    expect((await verify(auth, "o@example.test", sent[0].code)).status).toBe(403);
  });

  it("dies after 5 wrong tries, even with the right code after", async () => {
    const { auth, sent } = await setup();
    await send(auth, "o@example.test");
    const wrong = sent[0].code === "000000" ? "111111" : "000000";
    for (let i = 0; i < SIGN_IN_OTP_MAX_ATTEMPTS; i += 1) expect((await verify(auth, "o@example.test", wrong)).status).toBe(403);
    expect((await verify(auth, "o@example.test", sent[0].code)).status).toBe(403);
  });

  it("expires after 10 minutes", async () => {
    const { auth, sent } = await setup();
    await send(auth, "o@example.test");
    const later = Date.now() + 601_000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    expect((await verify(auth, "o@example.test", sent[0].code)).status).toBe(403);
  });

  it("does not work for another email", async () => {
    const { auth, sent } = await setup();
    await createInvitedUser(auth, { email: "p@example.test", name: "P", password: PASSWORD, role: "office", tenantId: "A" });
    await send(auth, "o@example.test");
    expect((await verify(auth, "p@example.test", sent[0].code)).status).toBe(403);
  });

  it("gives the same answer for an unknown email, a malformed code and a wrong code", async () => {
    const { auth } = await setup();
    const answers = await Promise.all([verify(auth, "nobody@example.test", "123456"), verify(auth, "o@example.test", "12"), verify(auth, "o@example.test", "123456")]);
    for (const answer of answers) expect(answer.status).toBe(403);
    const bodies = await Promise.all(answers.map((answer) => answer.text()));
    expect(new Set(bodies).size).toBe(1);
  });

  it("refuses while the client's login is off (TenantLoginLock)", async () => {
    let blocked = false;
    const { auth, sent } = await setup({ blocked: async () => blocked });
    await send(auth, "o@example.test");
    blocked = true;
    expect((await verify(auth, "o@example.test", sent[0].code)).status).toBe(403);
  });

  it("refuses another origin", async () => {
    const { auth, sent } = await setup();
    await send(auth, "o@example.test");
    expect((await verify(auth, "o@example.test", sent[0].code, { origin: "https://evil.example" })).status).toBe(403);
  });

  it("is rate limited per email and per address", async () => {
    const { auth, sent, limitKeys } = await setup({ limit: async (key) => !key.startsWith("otp-verify-ip:") });
    await send(auth, "o@example.test");
    expect((await verify(auth, "o@example.test", sent[0].code)).status).toBe(429);
    expect(limitKeys.some((key) => key.startsWith("otp-verify-email:"))).toBe(true);
    expect(limitKeys.join(" ")).not.toContain("example.test");
  });
});
