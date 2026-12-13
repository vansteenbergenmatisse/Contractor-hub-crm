import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuth, issueDeviceToken, type Auth } from "@/features/auth";
import type { EmbedResolution } from "../../../src/features/auth/api/embed-login";

// Review fixes for agency access, end to end on the memory adapter: a turned-off agency account gets
// no session, a pairing grant can never carry an agency account, and a handoff whose client was
// blocked in the meantime is refused.
const BASE = "https://app.example.test";

async function setup() {
  const db = { user: [] as Array<Record<string, unknown>>, session: [] as unknown[], account: [], verification: [], rateLimit: [] };
  const blocked = new Set<string>();
  let next: EmbedResolution = null;
  const auth: Auth = createAuth({
    database: memoryAdapter(db as never),
    secret: Buffer.alloc(32, 7).toString("base64"),
    baseURL: BASE,
    emailSender: { send: async () => ({ delivered: false }) },
    embedLogin: { resolveUserId: async () => next, confirmSession: async () => true, bindAgencySession: async ({ tenantId }) => !blocked.has(tenantId) },
    isTenantBlocked: async (tenantId) => blocked.has(tenantId),
    deviceSignIn: true,
  });
  const context = await auth.$context;
  const agency = await context.internalAdapter.createUser({ email: "staff@forgeforward.test", name: "Staff", emailVerified: true, role: "office", tenantId: null } as never, { method: "email-password" } as never);
  return { auth, db, blocked, context, agencyId: agency.id, resolveTo: (value: EmbedResolution) => (next = value) };
}

let ip = 0;
const post = (path: string, body: unknown) =>
  new Request(`${BASE}/api/auth${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, "x-forwarded-for": `192.0.2.${(ip = (ip % 250) + 1)}` },
    body: JSON.stringify(body),
  });

afterEach(() => vi.restoreAllMocks());

describe("agency sessions, review cases", () => {
  it("a turned-off agency account gets no session from inside HighLevel", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { auth, db, context, agencyId, resolveTo } = await setup();
    await context.internalAdapter.updateUser(agencyId, { disabledAt: new Date() } as never);
    resolveTo({ userId: agencyId, tenantId: "A", access: "agency" });
    const response = await auth.handler(post("/embed-login", { payload: "cipher" }));
    expect(response.status).toBe(403);
    expect(db.session).toHaveLength(0);
  });

  it("a pairing grant that names an agency account is never redeemed", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { auth, db, context, agencyId } = await setup();
    const { token } = await issueDeviceToken(context.internalAdapter as never, { kind: "pairing", userId: agencyId, tenantId: "A", agency: true } as never);
    const response = await auth.handler(post("/device-sign-in", { token }));
    expect(response.status).toBe(403);
    expect(db.session).toHaveLength(0);
  });

  it("a handoff redeemed after its client was blocked is refused", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { auth, db, blocked, agencyId, resolveTo } = await setup();
    resolveTo({ userId: agencyId, tenantId: "A", access: "agency" });
    const framed = await auth.handler(post("/embed-login", { payload: "cipher" }));
    const { handoff } = (await framed.json()) as { handoff?: string };
    expect(handoff).toBeTruthy();
    blocked.add("A");
    const sessionsBefore = db.session.length;
    const response = await auth.handler(post("/device-sign-in", { token: handoff }));
    expect(response.status).toBe(403);
    expect(db.session).toHaveLength(sessionsBefore);
  });
});
