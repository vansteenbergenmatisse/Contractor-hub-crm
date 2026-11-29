import { describe, expect, it, vi } from "vitest";
import { AGENCY_MEMBER_CACHE_MS, cachedMembership, resolveAgencyAccess, type AgencyAccessDeps } from "../../../src/features/auth/api/agency-access";
import { embedDenialCode } from "../../../src/features/auth/api/embed-login";

// Who counts as a Forge Forward agency user, and which CRM account they get (user decision 2026-11-28).
type Account = Awaited<ReturnType<AgencyAccessDeps["findAccount"]>>;

function deps(overrides: Partial<AgencyAccessDeps> = {}, account: Account = null) {
  return {
    checkMembership: vi.fn<AgencyAccessDeps["checkMembership"]>(async () => "member"),
    findAccount: vi.fn<AgencyAccessDeps["findAccount"]>(async () => account),
    createAccount: vi.fn<AgencyAccessDeps["createAccount"]>(async () => ({ userId: "new-agency" })),
    ...overrides,
  };
}
const input = { email: "Staff@ForgeForward.test", name: "Staff", tenantId: "t1", companyId: "co_1" };

describe("resolveAgencyAccess", () => {
  it("a confirmed agency user with no account gets a new agency account, bound to this client", async () => {
    const d = deps();
    expect(await resolveAgencyAccess(d, input)).toEqual({ userId: "new-agency", tenantId: "t1", access: "agency" });
    expect(d.checkMembership).toHaveBeenCalledWith("co_1", "staff@forgeforward.test");
    expect(d.createAccount).toHaveBeenCalledWith({ email: "staff@forgeforward.test", name: "Staff" });
  });

  it("reuses the existing agency account", async () => {
    const d = deps({}, { id: "a1", role: "office", tenantId: null, disabledAt: null, agency: true });
    expect(await resolveAgencyAccess(d, input)).toEqual({ userId: "a1", tenantId: "t1", access: "agency" });
    expect(d.createAccount).not.toHaveBeenCalled();
  });

  it("allows a Forge Forward admin account (the session acts as owner, see the guards)", async () => {
    const d = deps({}, { id: "adm", role: "admin", tenantId: null, disabledAt: null, agency: false });
    expect(await resolveAgencyAccess(d, input)).toEqual({ userId: "adm", tenantId: "t1", access: "agency" });
  });

  it("an email that belongs to a client's person is refused (account_conflict)", async () => {
    for (const role of ["owner", "office"]) {
      const d = deps({}, { id: "p1", role, tenantId: "t9", disabledAt: null, agency: false });
      const result = await resolveAgencyAccess(d, input);
      expect(result).toEqual({ reason: "skipped_conflict" });
      expect(embedDenialCode((result as { reason: string }).reason)).toBe("account_conflict");
    }
  });

  it("a turned-off account is refused (user_off)", async () => {
    const d = deps({}, { id: "a1", role: "office", tenantId: null, disabledAt: new Date(), agency: true });
    const result = await resolveAgencyAccess(d, input);
    expect(result).toEqual({ reason: "user_disabled" });
    expect(embedDenialCode("user_disabled")).toBe("user_off");
  });

  it("an email HighLevel does not list as one of this agency's users is refused, nothing created", async () => {
    const d = deps({ checkMembership: vi.fn(async () => "not_member" as const) });
    const result = await resolveAgencyAccess(d, input);
    expect(result).toEqual({ reason: "agency_not_member" });
    expect(embedDenialCode("agency_not_member")).toBe("agency_user");
    expect(d.findAccount).not.toHaveBeenCalled();
    expect(d.createAccount).not.toHaveBeenCalled();
  });

  it("no companyId or no agency token: cannot be confirmed, refused", async () => {
    expect(await resolveAgencyAccess(deps(), { ...input, companyId: null })).toEqual({ reason: "agency_unverifiable" });
    expect(await resolveAgencyAccess(deps({ checkMembership: vi.fn(async () => "no_agency" as const) }), input)).toEqual({ reason: "agency_unverifiable" });
    expect(embedDenialCode("agency_unverifiable")).toBe("other");
  });

  it("a HighLevel failure refuses (fails closed)", async () => {
    const d = deps({ checkMembership: vi.fn(async () => { throw new Error("hl down"); }) });
    expect(await resolveAgencyAccess(d, input)).toEqual({ reason: "agency_check_failed" });
    expect(embedDenialCode("agency_check_failed")).toBe("other");
  });

  it("two sign-ins at once: the second finds the account the first created", async () => {
    const findAccount = vi.fn<AgencyAccessDeps["findAccount"]>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "a1", role: "office", tenantId: null, disabledAt: null, agency: true });
    const d = deps({ findAccount, createAccount: vi.fn(async () => { throw new Error("duplicate"); }) });
    expect(await resolveAgencyAccess(d, input)).toEqual({ userId: "a1", tenantId: "t1", access: "agency" });
  });
});

describe("cachedMembership", () => {
  it("remembers a confirmed member briefly, never a refusal", async () => {
    let now = 1_000;
    const check = vi.fn<AgencyAccessDeps["checkMembership"]>(async () => "member");
    const cached = cachedMembership(check, () => now);
    await cached("co_1", "a@x.test");
    await cached("co_1", "a@x.test");
    expect(check).toHaveBeenCalledTimes(1);
    now += AGENCY_MEMBER_CACHE_MS + 1;
    await cached("co_1", "a@x.test");
    expect(check).toHaveBeenCalledTimes(2);

    check.mockResolvedValue("not_member");
    await cached("co_1", "b@x.test");
    await cached("co_1", "b@x.test");
    expect(check).toHaveBeenCalledTimes(4);
  });

  it("is per agency", async () => {
    const check = vi.fn<AgencyAccessDeps["checkMembership"]>(async (companyId) => (companyId === "co_1" ? "member" : "not_member"));
    const cached = cachedMembership(check);
    expect(await cached("co_1", "a@x.test")).toBe("member");
    expect(await cached("co_2", "a@x.test")).toBe("not_member");
  });
});
