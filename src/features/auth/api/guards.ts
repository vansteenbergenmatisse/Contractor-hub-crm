import { isRole, type Role } from "../types";

// Server-side guards. The session lookup is injected (Better Auth in production). Everything fails
// closed: a lookup error, an odd role or a role/tenant mismatch counts as "not signed in".
export type SessionUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  tenantId: string | null;
  disabledAt?: Date | null;
  // Set only on the server pages' user while an admin uses read-only View as client.
  viewing?: boolean;
  // The Better Auth session id (readSession). Used only to look up an agency binding.
  sessionId?: string;
  // Set by currentUser for an agency session (api/agency-access.ts): the user acts as the owner of the
  // session's client. Never admin.
  agency?: boolean;
};

// An agency session lasts at most one day from its sign-in, whatever its cookie says (the session row
// itself also expires after one day: Better Auth's "do not remember" lifetime).
export const AGENCY_SESSION_MAX_MS = 24 * 60 * 60 * 1000;

export class TenancyError extends Error {
  constructor(readonly status: 401 | 403 | 404) {
    super(`Tenancy error: ${status}`);
    this.name = "TenancyError";
  }
}

export type GuardDeps = {
  getSession: (request: Request) => Promise<SessionUser | null>;
  // True when the tenant's app was uninstalled in HighLevel: its users are then signed out at once.
  // A throw counts as "not signed in". Left out, the status is not checked.
  isTenantUninstalled?: (tenantId: string) => Promise<boolean>;
  // The client an agency session is bound to (db/agency-access.ts). Asked only for a tenantless
  // account (an agency account or an admin). null: the session was never an agency session.
  // tenantId null: it was one, but the binding is void (client deleted, account no longer allowed):
  // not signed in. A throw also means not signed in. Left out, no session is treated as an agency one.
  agencyBinding?: (input: { sessionId: string; userId: string }) => Promise<{ tenantId: string | null; createdAt: Date } | null>;
  now?: () => Date;
};

export function createGuards(deps: GuardDeps) {
  async function currentUser(request: Request): Promise<SessionUser | null> {
    let user: SessionUser | null;
    try {
      user = await deps.getSession(request);
    } catch {
      return null;
    }
    if (!user || !isRole(user.role) || user.disabledAt) return null;
    // Agency access: the session, not the browser, names the client. Only a tenantless account can be
    // bound (an agency account is a tenantless office user; an admin acting as an agency user). The
    // effective user is that client's owner, never admin, so pages and tenantOf work unchanged.
    if (user.tenantId === null && (user.role === "admin" || user.role === "office") && deps.agencyBinding) {
      // Fails closed for every tenantless account, admins included: a session we cannot classify
      // grants nothing (an embed-made admin session must never fall back to the admin area).
      if (!user.sessionId) return null;
      let binding: { tenantId: string | null; createdAt: Date } | null;
      try {
        binding = await deps.agencyBinding({ sessionId: user.sessionId, userId: user.id });
      } catch {
        return null;
      }
      if (binding) {
        const age = (deps.now?.() ?? new Date()).getTime() - new Date(binding.createdAt).getTime();
        if (!(age >= 0 && age <= AGENCY_SESSION_MAX_MS)) return null;
        if (typeof binding.tenantId !== "string" || binding.tenantId.length === 0) return null;
        user = { ...user, role: "owner", tenantId: binding.tenantId, agency: true };
      }
    }
    const hasTenant = typeof user.tenantId === "string" && user.tenantId.length > 0;
    if (user.role === "admin" ? user.tenantId !== null : !hasTenant) return null;
    if (deps.isTenantUninstalled && user.tenantId !== null) {
      try {
        if (await deps.isTenantUninstalled(user.tenantId)) return null;
      } catch {
        return null;
      }
    }
    return user;
  }

  async function isAdmin(request: Request): Promise<boolean> {
    return (await currentUser(request))?.role === "admin";
  }

  async function adminId(request: Request): Promise<string | null> {
    const user = await currentUser(request);
    return user?.role === "admin" ? user.id : null;
  }

  // The tenant of a request is the session's tenant. `requested` (for example from a URL) can only
  // confirm it: any other value answers 404, so another tenant's existence is not revealed.
  async function tenantOf(request: Request, requested?: string): Promise<{ user: SessionUser; tenantId: string }> {
    const user = await currentUser(request);
    if (!user) throw new TenancyError(401);
    if (user.role === "admin" || user.tenantId === null) throw new TenancyError(403);
    if (requested !== undefined && requested !== user.tenantId) throw new TenancyError(404);
    return { user, tenantId: user.tenantId };
  }

  return { currentUser, isAdmin, adminId, tenantOf };
}
