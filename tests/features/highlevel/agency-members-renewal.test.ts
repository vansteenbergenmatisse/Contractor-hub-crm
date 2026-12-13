import { describe, expect, it, vi } from "vitest";
import { checkAgencyMembershipWith, HighLevelHttpError, type HighLevelUser } from "@/features/highlevel";

// The agency check's 401 path (review fix): at most one forced agency-token renewal, and only when
// the per-agency claim allows it, so repeated 401s cannot rotate the refresh token on every CRM open.
const member: HighLevelUser = { id: "u1", email: "staff@forgeforward.test", name: "S", deleted: false, roleType: "agency", role: "admin", locationIds: [] };
const unauthorized = () => new HighLevelHttpError("no", 401);

describe("agency check renewal", () => {
  it("401, renew, 401 again: throws, with exactly 2 token calls", async () => {
    const getAgencyToken = vi.fn().mockResolvedValueOnce("t1").mockResolvedValueOnce("t2");
    const searchCompanyUsers = vi.fn().mockRejectedValue(unauthorized());
    await expect(checkAgencyMembershipWith({ getAgencyToken, searchCompanyUsers, claimRenewal: async () => true }, "co_1", "staff@forgeforward.test")).rejects.toThrow();
    expect(getAgencyToken).toHaveBeenCalledTimes(2);
    expect(searchCompanyUsers).toHaveBeenCalledTimes(2);
  });

  it("renewal gives no token: no_agency", async () => {
    const getAgencyToken = vi.fn().mockResolvedValueOnce("t1").mockResolvedValueOnce(null);
    const searchCompanyUsers = vi.fn().mockRejectedValue(unauthorized());
    expect(await checkAgencyMembershipWith({ getAgencyToken, searchCompanyUsers, claimRenewal: async () => true }, "co_1", "staff@forgeforward.test")).toBe("no_agency");
  });

  it("no claim (another renewal in this window): throws without renewing", async () => {
    const getAgencyToken = vi.fn().mockResolvedValue("t1");
    const searchCompanyUsers = vi.fn().mockRejectedValue(unauthorized());
    const claimRenewal = vi.fn(async () => false);
    await expect(checkAgencyMembershipWith({ getAgencyToken, searchCompanyUsers, claimRenewal }, "co_1", "staff@forgeforward.test")).rejects.toThrow();
    expect(getAgencyToken).toHaveBeenCalledTimes(1);
    expect(claimRenewal).toHaveBeenCalledWith("co_1");
  });

  it("a failing claim counts as no claim", async () => {
    const getAgencyToken = vi.fn().mockResolvedValue("t1");
    const searchCompanyUsers = vi.fn().mockRejectedValue(unauthorized());
    await expect(checkAgencyMembershipWith({ getAgencyToken, searchCompanyUsers, claimRenewal: async () => { throw new Error("db"); } }, "co_1", "staff@forgeforward.test")).rejects.toThrow();
    expect(getAgencyToken).toHaveBeenCalledTimes(1);
  });

  it("with the claim, the renewed token is used once", async () => {
    const getAgencyToken = vi.fn().mockResolvedValueOnce("t1").mockResolvedValueOnce("t2");
    const searchCompanyUsers = vi.fn().mockRejectedValueOnce(unauthorized()).mockResolvedValueOnce([member]);
    expect(await checkAgencyMembershipWith({ getAgencyToken, searchCompanyUsers, claimRenewal: async () => true }, "co_1", "staff@forgeforward.test")).toBe("member");
    expect(getAgencyToken).toHaveBeenLastCalledWith("co_1", { rejectedToken: "t1" });
  });
});
