import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuth, createGuards, createInvitedUser, readSession, type Auth, type SessionUser } from "@/features/auth";
import type { EmbedResolution } from "../../../src/features/auth/api/embed-login";

// Agency access (user decision 2026-11-28) end to end on Better Auth's memory adapter: an agency sign-in
// from inside HighLevel gives a session bound to that one client, acting as its owner and never as
// admin; another sub-account switches the client; the full-screen handoff keeps it; pairing is refused.
// The binding store is a small fake with the same contract as db/agency-access.ts.
const BASE = "https://app.example.test";
const DAY = 24 * 60 * 60 * 1000;

type Binding = { tenantId: string; createdAt: Date; userId: string };

async function setup(options: { bind?: boolean } = {}) {
  const db = { user: [] as Array<Record<string, unknown>>, session: [] as Array<Record<string, unknown>>, account: [], verification: [], rateLimit: [] };
  const bindings = new Map<string, Binding>();
  const blocked = new Set<string>();
  let next: EmbedResolution = null;
  const bindAgencySession = async (input: { userId: string; tenantId: string; sessionToken: string }) => {
    if (blocked.has(input.tenantId)) return false;
    const found = await (await auth.$context).internalAdapter.findSession(input.sessionToken);
    if (!found || found.session.userId !== input.userId) return false;
    bindings.set(found.session.id, { tenantId: input.tenantId, createdAt: new Date(), userId: input.userId });
    return true;
  };
  const auth: Auth = createAuth({
    database: memoryAdapter(db as never),
    secret: Buffer.alloc(32, 7).toString("base64"),
    baseURL: BASE,
    emailSender: { send: async () => ({ delivered: false }) },
    embedLogin: { resolveUserId: async () => next, confirmSession: async () => true, ...(options.bind === false ? {} : { bindAgencySession }) },
    isTenantBlocked: async (tenantId) => blocked.has(tenantId),
    deviceSignIn: true,
  });
  const guards = createGuards({
    getSession: (request) => readSession(auth, request.headers),
    isTenantUninstalled: async (tenantId) => blocked.has(tenantId),
    agencyBinding: async ({ sessionId, userId }) => {
      const found = bindings.get(sessionId);
      return found && found.userId === userId ? { tenantId: found.tenantId, createdAt: found.createdAt } : null;
    },
  });
  const context = await auth.$context;
  const agency = await context.internalAdapter.createUser({ email: "staff@forgeforward.test", name: "Staff", emailVerified: true, role: "office", tenantId: null } as never, { method: "email-password" } as never);
  return { auth, guards, db, bindings, blocked, agencyId: agency.id, resolveTo: (value: EmbedResolution) => (next = value) };
}

let ip = 0;
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${BASE}/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, "x-forwarded-for": `198.51.100.${(ip = (ip % 250) + 1)}`, ...headers },
    body: JSON.stringify(body),
  });
const cookieOf = (response: Response) => response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const asRequest = (cookie: string) => new Request(`${BASE}/x`, { headers: { cookie } });

afterEach(() => vi.restoreAllMocks());

describe("agency sign-in from inside HighLevel", () => {
  it("binds the session to that client with owner-level access, never admin, and other clients are 404", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { auth, guards, agencyId, resolveTo } = await setup();
    resolveTo({ userId: agencyId, tenantId: "A", access: "agency" });
    const response = await auth.handler(post("/embed-login", { payload: "cipher" }));
    expect(response.status).toBe(200);
    const request = asRequest(cookieOf(response));
    expect(await guards.currentUser(request)).toMatchObject({ id: agencyId, role: "owner", tenantId: "A", agency: true });
    expect(await guards.isAdmin(request)).toBe(false);
    expect(await guards.adminId(request)).toBeNull();
    expect((await guards.tenantOf(request)).tenantId).toBe("A");
    expect((await guards.tenantOf(request, "B").catch((e) => e)).status).toBe(404);
  });

  it("opening the CRM in another sub-account switches to that client", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { auth, guards, agencyId, resolveTo } = await setup();
    resolveTo({ userId: agencyId, tenantId: "A", access: "agency" });
    await auth.handler(post("/embed-login", { payload: "cipher" }));
    resolveTo({ userId: agencyId, tenantId: "B", access: "agency" });
    const second = await auth.handler(post("/embed-login", { payload: "cipher" }));
    expect(second.status).toBe(200);
    const request = asRequest(cookieOf(second));
    expect((await guards.tenantOf(request)).tenantId).toBe("B");
    expect((await guards.tenantOf(request, "A").catch((e) => e)).status).toBe(404);
  });

  it("is a one-day session, like every sign-in inside HighLevel", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { auth, db, agencyId, resolveTo } = await setup();
    resolveTo({ userId: agencyId, tenantId: "A", access: "agency" });
    await auth.handler(post("/embed-login", { payload: "cipher" }));
    const expiresAt = new Date(db.session[0].expiresAt as Date).getTime();
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(DAY + 60_000);
  });

  it("a client that is login-off or uninstalled refuses: no session, no cookie", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { auth, db, blocked, agencyId, resolveTo } = await setup();
    blocked.add("A");
    resolveTo({ userId: agencyId, tenantId: "A", access: "agency" });
    const response = await auth.handler(post("/embed-login", { payload: "cipher" }));
    expect(response.status).toBe(403);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(db.session).toHaveLength(0);
  });

  it("is signed out at once when the client is uninstalled later", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { auth, guards, blocked, agencyId, resolveTo } = await setup();
    resolveTo({ userId: agencyId, tenantId: "A", access: "agency" });
    const request = asRequest(cookieOf(await auth.handler(post("/embed-login", { payload: "cipher" }))));
    blocked.add("A");
    expect(await guards.currentUser(request)).toBeNull();
  });

  it("refuses an agency sign-in when no binding store is configured", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { auth, db, agencyId, resolveTo } = await setup({ bind: false });
    resolveTo({ userId: agencyId, tenantId: "A", access: "agency" });
    const response = await auth.handler(post("/embed-login", { payload: "cipher" }));
    expect(response.status).toBe(403);
    expect(db.session).toHaveLength(0);
  });
});

describe("full screen and other devices", () => {
  it("the handoff keeps the client: the redeemed session is bound to it, one day, owner-level", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { auth, guards, db, agencyId, resolveTo } = await setup();
    resolveTo({ userId: agencyId, tenantId: "A", access: "agency" });
    const framed = await auth.handler(post("/embed-login", { payload: "cipher" }));
    const { handoff } = (await framed.json()) as { handoff?: string };
    expect(handoff).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const redeemed = await auth.handler(post("/device-sign-in", { token: handoff }));
    expect(redeemed.status).toBe(200);
    const request = asRequest(cookieOf(redeemed));
    expect(await guards.currentUser(request)).toMatchObject({ id: agencyId, role: "owner", tenantId: "A", agency: true });
    expect(await guards.isAdmin(request)).toBe(false);
    const newest = db.session[db.session.length - 1];
    expect(new Date(newest.expiresAt as Date).getTime() - Date.now()).toBeLessThanOrEqual(DAY + 60_000);
  });

  it("an agency account cannot ask for a pairing link or code", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { auth, agencyId, resolveTo } = await setup();
    resolveTo({ userId: agencyId, tenantId: "A", access: "agency" });
    const cookie = cookieOf(await auth.handler(post("/embed-login", { payload: "cipher" })));
    const response = await auth.handler(post("/device-pairing", {}, { cookie }));
    expect(response.status).toBe(403);
  });

  it("a handoff made for an owner never signs in an agency account, and the other way round", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { auth, guards, agencyId, resolveTo } = await setup();
    const owner = await createInvitedUser(auth, { email: "o@biz.test", name: "O", password: "correct horse battery", role: "owner", tenantId: "A" });
    resolveTo({ userId: owner.userId, tenantId: "A" });
    const framed = await auth.handler(post("/embed-login", { payload: "cipher" }));
    const { handoff } = (await framed.json()) as { handoff?: string };
    const redeemed = await auth.handler(post("/device-sign-in", { token: handoff }));
    const user = await guards.currentUser(asRequest(cookieOf(redeemed)));
    expect(user).toMatchObject({ id: owner.userId, role: "owner", tenantId: "A" });
    expect(user?.agency).toBeUndefined();
    expect(user?.id).not.toBe(agencyId);
  });
});

describe("guards for agency sessions", () => {
  const base = { id: "u1", email: "s@forgeforward.test", name: "S", disabledAt: null, sessionId: "s1" } as const;
  const guardsFor = (user: SessionUser, binding: { tenantId: string; createdAt: Date } | null | "throw", now = new Date()) =>
    createGuards({
      getSession: async () => user,
      agencyBinding: async () => {
        if (binding === "throw") throw new Error("db down");
        return binding;
      },
      now: () => now,
    });
  const request = new Request(`${BASE}/x`);

  it("an agency account without a bound session (for example a password sign-in) is not signed in", async () => {
    const guards = guardsFor({ ...base, role: "office", tenantId: null }, null);
    expect(await guards.currentUser(request)).toBeNull();
  });

  it("a binding older than one day is not signed in", async () => {
    const guards = guardsFor({ ...base, role: "office", tenantId: null }, { tenantId: "A", createdAt: new Date(Date.now() - DAY - 1000) });
    expect(await guards.currentUser(request)).toBeNull();
  });

  it("a failed binding lookup grants nothing", async () => {
    const guards = guardsFor({ ...base, role: "office", tenantId: null }, "throw");
    expect(await guards.currentUser(request)).toBeNull();
  });

  it("an admin who signs in as an agency user acts as that client's owner in that session, not as admin", async () => {
    const guards = guardsFor({ ...base, role: "admin", tenantId: null }, { tenantId: "A", createdAt: new Date() });
    expect(await guards.currentUser(request)).toMatchObject({ role: "owner", tenantId: "A", agency: true });
    expect(await guards.isAdmin(request)).toBe(false);
    expect(await guards.adminId(request)).toBeNull();
  });

  it("the same admin's own session (no binding) keeps the admin area", async () => {
    const guards = guardsFor({ ...base, role: "admin", tenantId: null }, null);
    expect(await guards.isAdmin(request)).toBe(true);
  });

  it("an owner of a tenant is never re-bound to another client", async () => {
    const lookup = vi.fn(async () => ({ tenantId: "B", createdAt: new Date() }));
    const guards = createGuards({ getSession: async () => ({ ...base, role: "owner", tenantId: "A" }), agencyBinding: lookup });
    expect((await guards.tenantOf(request)).tenantId).toBe("A");
    expect(lookup).not.toHaveBeenCalled();
  });
});
