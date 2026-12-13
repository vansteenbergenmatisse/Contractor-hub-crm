import { normalizeEmail } from "./invite-check";

// Agency access (user decision 2026-11-28, reverses the 24 Nov rule): Forge Forward's agency users in
// HighLevel get into every client's CRM from the CRM menu, with owner-level access to that one client,
// no extra step. The admin area is NOT granted. Every action stays audited with their own user id.
//
// Who counts: the decrypted HighLevel payload names the email (it is encrypted with our shared secret,
// so HighLevel wrote it), and HighLevel's API, asked with the AGENCY token of the client's own agency
// (the tenant's stored companyId), must list that email as a not-deleted agency-level user. The
// payload's `type` is never trusted (hl-api-notes.md); it only decides whether the check is tried.
//
// The account: one CRM account per email. A new agency user gets an agency account (role `office`, no
// tenant, an AgencyAccount row, no password). An existing Forge Forward admin account is allowed too:
// that session is bound to the client and acts as an owner there, never as admin. An email that
// belongs to a client's person (owner or office of a tenant) is refused (account_conflict, unchanged
// "one email = one account" rule).
//
// Reason codes (log only; embed-login.ts turns them into the public code):
//  agency_unverifiable (no companyId or no agency token), agency_check_failed (HighLevel or the database
//  failed), agency_not_member, skipped_conflict, user_disabled, agency_account_failed.
export type AgencyMembership = "member" | "not_member" | "no_agency";

export type AgencyAccessDeps = {
  checkMembership(companyId: string, email: string): Promise<AgencyMembership>;
  findAccount(email: string): Promise<{ id: string; role: string; tenantId: string | null; disabledAt: Date | null; agency: boolean } | null>;
  createAccount(input: { email: string; name: string }): Promise<{ userId: string }>;
};

export type AgencyAccessResult = { userId: string; tenantId: string; access: "agency" } | { reason: string };

export async function resolveAgencyAccess(
  deps: AgencyAccessDeps,
  input: { email: string; name?: string | null; tenantId: string; companyId: string | null },
): Promise<AgencyAccessResult> {
  const email = normalizeEmail(input.email);
  if (!input.companyId) return { reason: "agency_unverifiable" };
  let membership: AgencyMembership;
  try {
    membership = await deps.checkMembership(input.companyId, email);
  } catch {
    return { reason: "agency_check_failed" };
  }
  if (membership === "no_agency") return { reason: "agency_unverifiable" };
  if (membership !== "member") return { reason: "agency_not_member" };

  const decide = (account: NonNullable<Awaited<ReturnType<AgencyAccessDeps["findAccount"]>>>): AgencyAccessResult => {
    if (account.disabledAt) return { reason: "user_disabled" };
    const isAdmin = account.role === "admin" && account.tenantId === null;
    const isAgency = account.agency && account.role === "office" && account.tenantId === null;
    if (!isAdmin && !isAgency) return { reason: "skipped_conflict" };
    return { userId: account.id, tenantId: input.tenantId, access: "agency" };
  };
  try {
    const existing = await deps.findAccount(email);
    if (existing) return decide(existing);
    const name = input.name?.trim() || email.split("@")[0];
    try {
      const created = await deps.createAccount({ email, name });
      return { userId: created.userId, tenantId: input.tenantId, access: "agency" };
    } catch {
      // Two sign-ins at once: the other one created it first.
      const raced = await deps.findAccount(email);
      return raced ? decide(raced) : { reason: "agency_account_failed" };
    }
  } catch {
    return { reason: "agency_check_failed" };
  }
}

// A short per-instance memory of confirmed members, so reopening the CRM a few times does not ask
// HighLevel each time. Only "member" is kept, for AGENCY_MEMBER_CACHE_MS; a "not_member" or a failure
// is asked again next time. Someone removed in HighLevel can still sign in for at most that long.
export const AGENCY_MEMBER_CACHE_MS = 60_000;
const MAX_CACHED = 500;

export function cachedMembership(
  check: AgencyAccessDeps["checkMembership"],
  now: () => number = Date.now,
): AgencyAccessDeps["checkMembership"] {
  const confirmed = new Map<string, number>();
  return async (companyId, email) => {
    const key = `${companyId}\n${email}`;
    const until = confirmed.get(key);
    if (until !== undefined && until > now()) return "member";
    confirmed.delete(key);
    const result = await check(companyId, email);
    if (result === "member") {
      if (confirmed.size >= MAX_CACHED) confirmed.delete(confirmed.keys().next().value as string);
      confirmed.set(key, now() + AGENCY_MEMBER_CACHE_MS);
    }
    return result;
  };
}
