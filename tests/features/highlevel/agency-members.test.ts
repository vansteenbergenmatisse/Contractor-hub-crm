import { describe, expect, it, vi } from "vitest";
import { checkAgencyMembershipWith, HighLevelHttpError, type HighLevelUser } from "@/features/highlevel";

// The agency access check asks HighLevel, with the agency's own token, whether an email is an active
// agency-level user of that agency (user decision 2026-11-28).
const user = (overrides: Partial<HighLevelUser> = {}): HighLevelUser => ({
  id: "u1", email: "Staff@ForgeForward.test", name: "Staff", deleted: false, roleType: "agency", role: "admin", locationIds: [], ...overrides,
});

function deps(users: HighLevelUser[], token: string | null = "agency-token") {
  return {
    getAgencyToken: vi.fn(async () => token),
    searchCompanyUsers: vi.fn(async () => users),
  };
}

describe("checkAgencyMembershipWith", () => {
  it("member: a not-deleted agency-level user with exactly this email, asked with the agency token", async () => {
    const d = deps([user()]);
    expect(await checkAgencyMembershipWith(d, "co_1", "staff@forgeforward.test")).toBe("member");
    expect(d.searchCompanyUsers).toHaveBeenCalledWith("agency-token", "co_1", "staff@forgeforward.test");
  });

  it.each([
    ["a sub-account user", user({ roleType: "account" })],
    ["a deleted user", user({ deleted: true })],
    ["unknown role type", user({ roleType: null })],
    ["another email that matched the search term", user({ email: "staff@forgeforward.test.evil" })],
  ])("not_member: %s", async (_label, listed) => {
    expect(await checkAgencyMembershipWith(deps([listed]), "co_1", "staff@forgeforward.test")).toBe("not_member");
  });

  it("no_agency when there is no agency token", async () => {
    const d = deps([user()], null);
    expect(await checkAgencyMembershipWith(d, "co_1", "staff@forgeforward.test")).toBe("no_agency");
    expect(d.searchCompanyUsers).not.toHaveBeenCalled();
  });

  it("on a 401 renews the agency token once and asks again", async () => {
    const d = deps([user()]);
    d.searchCompanyUsers.mockRejectedValueOnce(new HighLevelHttpError("no", 401));
    d.getAgencyToken.mockResolvedValueOnce("old").mockResolvedValueOnce("renewed");
    expect(await checkAgencyMembershipWith(d, "co_1", "staff@forgeforward.test")).toBe("member");
    expect(d.getAgencyToken).toHaveBeenLastCalledWith("co_1", { rejectedToken: "old" });
    expect(d.searchCompanyUsers).toHaveBeenLastCalledWith("renewed", "co_1", "staff@forgeforward.test");
  });

  it("any other failure throws (the sign-in is refused)", async () => {
    const d = deps([user()]);
    d.searchCompanyUsers.mockRejectedValue(new HighLevelHttpError("down", 500));
    await expect(checkAgencyMembershipWith(d, "co_1", "staff@forgeforward.test")).rejects.toThrow();
  });
});
