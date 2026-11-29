import { describe, expect, it, vi } from "vitest";
import { AGENCY_SESSION_MAX_MS, createGuards, type GuardDeps, type SessionUser } from "../../../src/features/auth/api/guards";
import { cachedMembership, type AgencyAccessDeps } from "../../../src/features/auth/api/agency-access";

// Review fixes for agency access (2026-11-28): the guards fail closed for every tenantless account
// whose binding cannot be read or is void, the one-day limit is exact, and the member memory keeps
// only confirmed members.
const NOW = new Date("2026-11-28T12:00:00.000Z");
const request = new Request("https://app.example.test/x");
const base = { id: "u1", email: "s@forgeforward.test", name: "S", disabledAt: null, sessionId: "s1" } as const;

function guardsFor(user: SessionUser, binding: GuardDeps["agencyBinding"], extra: Partial<GuardDeps> = {}) {
  return createGuards({ getSession: async () => user, agencyBinding: binding, now: () => NOW, ...extra });
}
const bound = (createdAt: Date, tenantId: string | null = "A") => async () => ({ tenantId, createdAt });

describe("binding age", () => {
  it("exactly 24 hours old still passes", async () => {
    const guards = guardsFor({ ...base, role: "office", tenantId: null }, bound(new Date(NOW.getTime() - AGENCY_SESSION_MAX_MS)));
    expect(await guards.currentUser(request)).toMatchObject({ role: "owner", tenantId: "A", agency: true });
  });

  it("24 hours and 1 ms is refused", async () => {
    const guards = guardsFor({ ...base, role: "office", tenantId: null }, bound(new Date(NOW.getTime() - AGENCY_SESSION_MAX_MS - 1)));
    expect(await guards.currentUser(request)).toBeNull();
  });

  it("a binding dated in the future is refused", async () => {
    const guards = guardsFor({ ...base, role: "office", tenantId: null }, bound(new Date(NOW.getTime() + 1000)));
    expect(await guards.currentUser(request)).toBeNull();
  });
});

describe("tenantless accounts fail closed", () => {
  it("an admin whose binding lookup throws is not signed in (no admin area)", async () => {
    const guards = guardsFor({ ...base, role: "admin", tenantId: null }, async () => { throw new Error("db down"); });
    expect(await guards.currentUser(request)).toBeNull();
    expect(await guards.isAdmin(request)).toBe(false);
    expect(await guards.adminId(request)).toBeNull();
  });

  it("an admin's embed session whose binding is void (client deleted) is not signed in", async () => {
    const guards = guardsFor({ ...base, role: "admin", tenantId: null }, bound(NOW, null));
    expect(await guards.currentUser(request)).toBeNull();
    expect(await guards.isAdmin(request)).toBe(false);
  });

  it("an agency account whose binding is void is not signed in", async () => {
    const guards = guardsFor({ ...base, role: "office", tenantId: null }, bound(NOW, null));
    expect(await guards.currentUser(request)).toBeNull();
  });

  it("a session without an id cannot be classified: not signed in", async () => {
    const guards = guardsFor({ id: "u1", email: "a@x.test", name: "A", disabledAt: null, role: "admin", tenantId: null }, async () => null);
    expect(await guards.currentUser(request)).toBeNull();
  });

  it("a turned-off agency account is refused even with a valid binding", async () => {
    const guards = guardsFor({ ...base, role: "office", tenantId: null, disabledAt: new Date() }, bound(NOW));
    expect(await guards.currentUser(request)).toBeNull();
  });

  it("an agency session asking for another tenant gets 404", async () => {
    const guards = guardsFor({ ...base, role: "office", tenantId: null }, bound(NOW));
    expect((await guards.tenantOf(request)).tenantId).toBe("A");
    expect((await guards.tenantOf(request, "B").catch((e) => e)).status).toBe(404);
  });
});

describe("cachedMembership keeps only confirmed members", () => {
  it("does not remember a throw", async () => {
    const check = vi.fn<AgencyAccessDeps["checkMembership"]>().mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce("not_member");
    const cached = cachedMembership(check);
    await expect(cached("co_1", "a@x.test")).rejects.toThrow();
    expect(await cached("co_1", "a@x.test")).toBe("not_member");
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("does not remember no_agency", async () => {
    const check = vi.fn<AgencyAccessDeps["checkMembership"]>().mockResolvedValueOnce("no_agency").mockResolvedValueOnce("member");
    const cached = cachedMembership(check);
    expect(await cached("co_1", "a@x.test")).toBe("no_agency");
    expect(await cached("co_1", "a@x.test")).toBe("member");
    expect(check).toHaveBeenCalledTimes(2);
  });
});
