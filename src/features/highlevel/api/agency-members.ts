import { HighLevelHttpError } from "./client";
import type { HighLevelUser } from "../types";

// Is this email an active agency-level user of this agency (company)? Asked of HighLevel with the
// agency's own token (GET /users/search, companyId, no locationId), never taken from the sign-in
// payload: hl-api-notes.md calls the payload's `type` unreliable. Used by the agency access check in
// auth (user decision 2026-11-28).
//  - "member": HighLevel lists a not-deleted user with exactly this email and roles.type "agency".
//  - "not_member": it does not (a sub-account user, a deleted user, or nobody).
//  - "no_agency": this app has no usable agency token for the company, so nothing can be confirmed.
// Any other failure throws (the caller refuses the sign-in). On a 401 only, one refresh-and-retry.
export type AgencyMembership = "member" | "not_member" | "no_agency";

export async function checkAgencyMembershipWith(
  deps: {
    getAgencyToken: (companyId: string, options?: { rejectedToken?: string }) => Promise<string | null>;
    searchCompanyUsers: (agencyAccessToken: string, companyId: string, query: string) => Promise<HighLevelUser[]>;
    // One forced agency-token renewal per agency per window (like the location tokens'
    // claimForcedRefresh): a 401 that a new token does not fix (a missing scope) must not rotate the
    // agency refresh token on every CRM open. false or a throw: no renewal, the check fails.
    claimRenewal?: (companyId: string) => Promise<boolean>;
  },
  companyId: string,
  email: string,
): Promise<AgencyMembership> {
  const wanted = email.trim().toLowerCase();
  const token = await deps.getAgencyToken(companyId);
  if (!token) return "no_agency";
  let users: HighLevelUser[];
  try {
    users = await deps.searchCompanyUsers(token, companyId, wanted);
  } catch (error) {
    if (!(error instanceof HighLevelHttpError) || error.status !== 401) throw error;
    if (deps.claimRenewal && !(await deps.claimRenewal(companyId).catch(() => false))) throw error;
    const renewed = await deps.getAgencyToken(companyId, { rejectedToken: token });
    if (!renewed) return "no_agency";
    users = await deps.searchCompanyUsers(renewed, companyId, wanted);
  }
  const member = users.some(
    (user) => !user.deleted && user.roleType?.toLowerCase() === "agency" && user.email.trim().toLowerCase() === wanted,
  );
  return member ? "member" : "not_member";
}
