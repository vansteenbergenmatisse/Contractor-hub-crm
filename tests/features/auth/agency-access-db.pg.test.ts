import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config } from "dotenv";
import { randomUUID } from "node:crypto";

// Real Postgres for db/agency-access.ts. Skipped unless RUN_PG_TESTS=1 (it writes a few rows and
// removes them). Needs migration 20261128120000_agency_access applied first. Run it only against Neon
// `develop`: RUN_PG_TESTS=1 pnpm vitest run tests/features/auth/agency-access-db.pg.test.ts
const enabled = process.env.RUN_PG_TESTS === "1";
if (enabled) config({ path: ".env.local", quiet: true });

describe.skipIf(!enabled)("agency access queries on a real database", () => {
  const tag = randomUUID().slice(0, 8);
  const email = (name: string) => `agency-pg-${tag}-${name}@example.test`;
  let db: typeof import("@/features/auth/db/agency-access");
  let prisma: ReturnType<typeof import("@/shared/lib/prisma").getPrisma>;
  const tenantIds: string[] = [];

  const makeTenant = async (name: string) => {
    const tenant = await prisma.tenant.create({ data: { locationId: `test-loc-agency-${tag}-${name}`, companyId: "test-co", name: "pg test" }, select: { id: true } });
    tenantIds.push(tenant.id);
    return tenant.id;
  };
  const makeSession = async (userId: string) => {
    const id = randomUUID();
    const sessionKey = `agency-pg-${tag}-${randomUUID()}`;
    await prisma.session.create({ data: { id, sessionKey, userId, expiresAt: new Date(Date.now() + 86_400_000) } });
    return { id, sessionKey };
  };
  const sessionExists = async (sessionKey: string) => (await prisma.session.count({ where: { sessionKey } })) === 1;

  beforeAll(async () => {
    db = await import("@/features/auth/db/agency-access");
    prisma = (await import("@/shared/lib/prisma")).getPrisma();
  });

  afterAll(async () => {
    if (!enabled) return;
    // Users (cascades sessions, bindings, agency rows), then tenants. Also sweeps leftovers of an
    // interrupted earlier run (emails and locations with this test's prefix).
    await prisma.user.deleteMany({ where: { email: { startsWith: "agency-pg-" } } });
    const stale = await prisma.tenant.findMany({ where: { name: "pg test", locationId: { startsWith: "test-loc-agency-" } }, select: { id: true } });
    await prisma.tenant.deleteMany({ where: { id: { in: [...tenantIds, ...stale.map((t) => t.id)] } } });
  });

  it("creates an agency account (tenantless office + AgencyAccount); a duplicate email throws", async () => {
    const { userId } = await db.createAgencyAccount({ email: email("dup"), name: "Dup" });
    const found = await db.findAgencyCandidate(email("dup"));
    expect(found).toMatchObject({ id: userId, role: "office", tenantId: null, disabledAt: null, agency: true });
    await expect(db.createAgencyAccount({ email: email("dup"), name: "Dup" })).rejects.toThrow();
  });

  it("binds a session of an agency account to an open tenant (the FOR UPDATE query runs)", async () => {
    const tenantId = await makeTenant("open");
    const { userId } = await db.createAgencyAccount({ email: email("ok"), name: "Ok" });
    const session = await makeSession(userId);
    expect(await db.bindAgencySession({ userId, tenantId, sessionToken: session.sessionKey })).toBe(true);
    expect(await db.findAgencyBinding({ sessionId: session.id, userId })).toMatchObject({ tenantId });
  });

  it("refuses and deletes the session for a turned-off account", async () => {
    const tenantId = await makeTenant("off-user");
    const { userId } = await db.createAgencyAccount({ email: email("off"), name: "Off" });
    await prisma.user.update({ where: { id: userId }, data: { disabledAt: new Date() } });
    const session = await makeSession(userId);
    expect(await db.bindAgencySession({ userId, tenantId, sessionToken: session.sessionKey })).toBe(false);
    expect(await sessionExists(session.sessionKey)).toBe(false);
  });

  it("refuses and deletes the session for a login-locked tenant", async () => {
    const tenantId = await makeTenant("locked");
    await prisma.tenantLoginLock.create({ data: { tenantId } });
    const { userId } = await db.createAgencyAccount({ email: email("locked"), name: "L" });
    const session = await makeSession(userId);
    expect(await db.bindAgencySession({ userId, tenantId, sessionToken: session.sessionKey })).toBe(false);
    expect(await sessionExists(session.sessionKey)).toBe(false);
  });

  it("refuses and deletes the session for an uninstalled tenant", async () => {
    const tenantId = await makeTenant("gone");
    await prisma.tenant.update({ where: { id: tenantId }, data: { status: "uninstalled" } });
    const { userId } = await db.createAgencyAccount({ email: email("gone"), name: "G" });
    const session = await makeSession(userId);
    expect(await db.bindAgencySession({ userId, tenantId, sessionToken: session.sessionKey })).toBe(false);
    expect(await sessionExists(session.sessionKey)).toBe(false);
  });

  it("refuses another user's session (and leaves that session alone)", async () => {
    const tenantId = await makeTenant("other");
    const { userId } = await db.createAgencyAccount({ email: email("me"), name: "Me" });
    const other = await db.createAgencyAccount({ email: email("them"), name: "Them" });
    const session = await makeSession(other.userId);
    expect(await db.bindAgencySession({ userId, tenantId, sessionToken: session.sessionKey })).toBe(false);
    expect(await prisma.agencySession.count({ where: { sessionId: session.id } })).toBe(0);
  });

  it("refuses an account that has a tenant", async () => {
    const tenantId = await makeTenant("has-tenant");
    const { userId } = await db.createAgencyAccount({ email: email("tenant"), name: "T" });
    await prisma.user.update({ where: { id: userId }, data: { tenantId } });
    const session = await makeSession(userId);
    expect(await db.bindAgencySession({ userId, tenantId, sessionToken: session.sessionKey })).toBe(false);
    expect(await sessionExists(session.sessionKey)).toBe(false);
  });

  it("findAgencyBinding: void for another user's session and after the user gets a tenant", async () => {
    const tenantId = await makeTenant("void");
    const { userId } = await db.createAgencyAccount({ email: email("void"), name: "V" });
    const session = await makeSession(userId);
    expect(await db.bindAgencySession({ userId, tenantId, sessionToken: session.sessionKey })).toBe(true);
    expect(await db.findAgencyBinding({ sessionId: session.id, userId: "someone-else" })).toMatchObject({ tenantId: null });
    await prisma.user.update({ where: { id: userId }, data: { tenantId } });
    expect(await db.findAgencyBinding({ sessionId: session.id, userId })).toMatchObject({ tenantId: null });
    expect(await db.findAgencyBinding({ sessionId: "never-an-agency-session", userId })).toBeNull();
  });

  it("deleting the session removes the binding; deleting the tenant leaves a void marker", async () => {
    const tenantId = await makeTenant("cascade");
    const { userId } = await db.createAgencyAccount({ email: email("cascade"), name: "C" });
    const first = await makeSession(userId);
    const second = await makeSession(userId);
    expect(await db.bindAgencySession({ userId, tenantId, sessionToken: first.sessionKey })).toBe(true);
    expect(await db.bindAgencySession({ userId, tenantId, sessionToken: second.sessionKey })).toBe(true);
    await prisma.session.delete({ where: { id: first.id } });
    expect(await prisma.agencySession.count({ where: { sessionId: first.id } })).toBe(0);
    await prisma.tenant.delete({ where: { id: tenantId } });
    expect(await db.findAgencyBinding({ sessionId: second.id, userId })).toMatchObject({ tenantId: null });
  });
});
