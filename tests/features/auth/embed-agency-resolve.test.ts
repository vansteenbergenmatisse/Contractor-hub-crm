import CryptoJS from "crypto-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

// resolveEmbedSession for agency logins (user decision 2026-11-28): HighLevel's agency user list,
// asked with the client's own agency token, decides; the payload's `type` never admits anyone.
const { findEmbedCandidate, findEmbedTenant, listTenantUsers, checkAgencyMembership, parseEnv, findAgencyCandidate, createAgencyAccount } = vi.hoisted(() => ({
  findEmbedCandidate: vi.fn(),
  findEmbedTenant: vi.fn(),
  listTenantUsers: vi.fn(),
  checkAgencyMembership: vi.fn(),
  parseEnv: vi.fn(),
  findAgencyCandidate: vi.fn(),
  createAgencyAccount: vi.fn(),
}));
vi.mock("@/features/embed", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/features/embed")>()), findEmbedCandidate, findEmbedTenant }));
vi.mock("@/features/highlevel", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/features/highlevel")>()), listTenantUsers, checkAgencyMembership }));
vi.mock("@/shared/config", () => ({ parseEnv }));
vi.mock("../../../src/features/auth/db/auth-database", async () => {
  const { memoryAdapter } = await import("better-auth/adapters/memory");
  return { prismaAuthDatabase: () => memoryAdapter({ user: [], session: [], account: [], verification: [], rateLimit: [] }) };
});
vi.mock("../../../src/features/auth/db/agency-access", () => ({ findAgencyCandidate, createAgencyAccount, bindAgencySession: vi.fn(), findAgencyBinding: vi.fn() }));

import { resolveEmbedSession, resolveEmbedLogin } from "../../../src/features/auth/api/instance";
import { embedDenialCode } from "../../../src/features/auth/api/embed-login";

const SECRET = "shared-secret-1";
const payload = (value: object) => CryptoJS.AES.encrypt(JSON.stringify(value), SECRET).toString();
const tenants: Record<string, { tenantId: string; status: string; companyId: string | null; loginDisabledAt?: Date | null }> = {
  loc_a: { tenantId: "tA", status: "connected", companyId: "co_ff" },
  loc_b: { tenantId: "tB", status: "connected", companyId: "co_ff" },
};
const agencyPayload = (location = "loc_a", extra: object = {}) =>
  payload({ email: "staff@forgeforward.test", activeLocation: location, companyId: "co_ff", type: "agency", role: "admin", ...extra });

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "info").mockImplementation(() => {});
  parseEnv.mockImplementation(() => ({ GHL_APP_SHARED_SECRET: SECRET }));
  findEmbedCandidate.mockResolvedValue(null);
  findEmbedTenant.mockImplementation(async (locationId: string) => tenants[locationId] ?? null);
  listTenantUsers.mockResolvedValue([{ id: "g1", email: "owner@biz.test", name: "Owner", deleted: false, roleType: "account", role: "admin", locationIds: [] }]);
  checkAgencyMembership.mockResolvedValue("member");
  findAgencyCandidate.mockResolvedValue(null);
  createAgencyAccount.mockResolvedValue({ userId: "agency-1" });
});

describe("agency login inside a client's sub-account", () => {
  it("a verified agency user is signed in to that client, as an agency session", async () => {
    expect(await resolveEmbedSession(agencyPayload())).toEqual({ userId: "agency-1", tenantId: "tA", access: "agency" });
    // Asked with the tenant's stored company, not the payload's.
    expect(checkAgencyMembership).toHaveBeenCalledWith("co_ff", "staff@forgeforward.test");
  });

  it("the same person in another sub-account gets that client", async () => {
    findAgencyCandidate.mockResolvedValue({ id: "agency-1", role: "office", tenantId: null, disabledAt: null, agency: true });
    expect(await resolveEmbedSession(agencyPayload("loc_b"))).toEqual({ userId: "agency-1", tenantId: "tB", access: "agency" });
  });

  it("a payload that says type agency but whose email is not in our agency is refused", async () => {
    // Another email: a confirmed member is remembered for a minute (cachedMembership).
    checkAgencyMembership.mockResolvedValue("not_member");
    const result = await resolveEmbedSession(agencyPayload("loc_a", { email: "someone@other-agency.test" }));
    expect(result).toEqual({ reason: "agency_not_member", who: { type: "agency", role: "admin" } });
    expect(embedDenialCode("agency_not_member", { type: "agency" })).toBe("agency_user");
    expect(createAgencyAccount).not.toHaveBeenCalled();
  });

  it("listed by the sub-account as agency-level (whatever the payload says) is checked the same way", async () => {
    listTenantUsers.mockResolvedValue([{ id: "g9", email: "staff@forgeforward.test", name: "Staff", deleted: false, roleType: "agency", role: "admin", locationIds: [] }]);
    const result = await resolveEmbedSession(agencyPayload("loc_a", { type: "account" }));
    expect(result).toEqual({ userId: "agency-1", tenantId: "tA", access: "agency" });
    expect(createAgencyAccount).toHaveBeenCalledWith({ email: "staff@forgeforward.test", name: "Staff" });
  });

  it("a login-off client refuses before any agency check", async () => {
    findEmbedTenant.mockResolvedValue({ ...tenants.loc_a, loginDisabledAt: new Date() });
    expect(await resolveEmbedSession(agencyPayload())).toEqual({ reason: "tenant_login_off", who: { type: "agency", role: "admin" } });
    expect(checkAgencyMembership).not.toHaveBeenCalled();
  });

  it("an uninstalled client refuses before any agency check", async () => {
    findEmbedTenant.mockResolvedValue({ ...tenants.loc_a, status: "uninstalled" });
    expect(await resolveEmbedSession(agencyPayload())).toEqual({ reason: "tenant_uninstalled", who: { type: "agency", role: "admin" } });
    expect(checkAgencyMembership).not.toHaveBeenCalled();
  });

  it("an email that belongs to a client's person is refused with account_conflict", async () => {
    findAgencyCandidate.mockResolvedValue({ id: "p1", role: "owner", tenantId: "t9", disabledAt: null, agency: false });
    const result = await resolveEmbedSession(agencyPayload());
    expect(result).toEqual({ reason: "skipped_conflict", who: { type: "agency", role: "admin" } });
  });

  it("someone not on the list whose payload does not say agency is still not_in_location (no agency call)", async () => {
    const result = await resolveEmbedSession(payload({ email: "new@x.test", activeLocation: "loc_a", type: "account" }));
    expect(result).toEqual({ reason: "not_in_location", who: { type: "account" } });
    expect(checkAgencyMembership).not.toHaveBeenCalled();
  });

  it("a HighLevel failure refuses", async () => {
    checkAgencyMembership.mockRejectedValue(new Error("down"));
    expect(await resolveEmbedSession(agencyPayload("loc_a", { email: "fresh@forgeforward.test" }))).toEqual({ reason: "agency_check_failed", who: { type: "agency", role: "admin" } });
  });

  it("the plain-id helper never returns an agency user without its client", async () => {
    expect(await resolveEmbedLogin(agencyPayload())).toEqual({ reason: "agency_needs_session" });
  });
});
