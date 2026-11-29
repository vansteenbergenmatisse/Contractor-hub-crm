import { randomUUID } from "node:crypto";
import { getPrisma } from "@/shared/lib/prisma";

// Agency access (user decision 2026-11-28; api/agency-access.ts). Only this file touches Prisma for it.
// An agency account is a User with role `office`, no tenant and an AgencyAccount row; every other path
// treats a tenantless office user as "not signed in". AgencySession binds one session to one client.

type Client = ReturnType<typeof getPrisma>;

// Creates the agency account in one transaction: the user (no password, no credential account) and
// its AgencyAccount row. A duplicate email throws (the caller looks the email up again).
export async function createAgencyAccount(input: { email: string; name: string }, getClient: () => Client = getPrisma): Promise<{ userId: string }> {
  const id = randomUUID();
  await getClient().$transaction(async (tx) => {
    await tx.user.create({ data: { id, email: input.email, name: input.name, emailVerified: true, role: "office", tenantId: null } });
    await tx.agencyAccount.create({ data: { userId: id } });
  });
  return { userId: id };
}

// The account behind an email, as the agency check needs it.
export type AgencyAccountRow = { id: string; role: string; tenantId: string | null; disabledAt: Date | null; agency: boolean };

export async function findAgencyCandidate(email: string, getClient: () => Client = getPrisma): Promise<AgencyAccountRow | null> {
  const user = await getClient().user.findUnique({
    where: { email },
    select: { id: true, role: true, tenantId: true, disabledAt: true, agencyAccount: { select: { userId: true } } },
  });
  if (!user) return null;
  return { id: user.id, role: user.role, tenantId: user.tenantId, disabledAt: user.disabledAt, agency: user.agencyAccount !== null };
}

// After the session row is inserted, under the user row lock: the account must still be an agency
// account (or a Forge Forward admin), not turned off, and the client must still be open (connected or
// needs_reconnect, login on). Then the session is bound to that client. Otherwise the session is
// deleted and false comes back: no cookie may be sent.
export async function bindAgencySession(
  input: { userId: string; tenantId: string; sessionToken: string },
  getClient: () => Client = getPrisma,
): Promise<boolean> {
  return getClient().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${input.userId} FOR UPDATE`;
    const user = await tx.user.findUnique({
      where: { id: input.userId },
      select: { role: true, tenantId: true, disabledAt: true, agencyAccount: { select: { userId: true } } },
    });
    const tenant = await tx.tenant.findUnique({ where: { id: input.tenantId }, select: { status: true, loginLock: { select: { tenantId: true } } } });
    const session = await tx.session.findUnique({ where: { sessionKey: input.sessionToken }, select: { id: true, userId: true } });
    const accountOk = !!user && !user.disabledAt && user.tenantId === null && (user.role === "admin" || (user.role === "office" && user.agencyAccount !== null));
    const tenantOk = !!tenant && tenant.status !== "uninstalled" && tenant.loginLock === null;
    if (!accountOk || !tenantOk || !session || session.userId !== input.userId) {
      await tx.session.deleteMany({ where: { sessionKey: input.sessionToken, userId: input.userId } });
      return false;
    }
    await tx.agencySession.create({ data: { sessionId: session.id, tenantId: input.tenantId } });
    return true;
  });
}

// The client a session is bound to. null: this session was never an agency session. tenantId null:
// it was one but is void (the client was deleted: the row stays with tenantId set to null; another
// user's session; the account got a tenant or is no longer an agency account or admin). The guards
// then refuse it, so an embed-made admin session never falls back to the admin area.
export async function findAgencyBinding(
  input: { sessionId: string; userId: string },
  getClient: () => Client = getPrisma,
): Promise<{ tenantId: string | null; createdAt: Date } | null> {
  const row = await getClient().agencySession.findUnique({
    where: { sessionId: input.sessionId },
    select: {
      tenantId: true,
      createdAt: true,
      session: { select: { userId: true, user: { select: { role: true, tenantId: true, agencyAccount: { select: { userId: true } } } } } },
    },
  });
  if (!row) return null;
  const void_ = { tenantId: null, createdAt: row.createdAt };
  if (row.session.userId !== input.userId) return void_;
  const user = row.session.user;
  if (user.tenantId !== null) return void_;
  if (user.role !== "admin" && !(user.role === "office" && user.agencyAccount !== null)) return void_;
  return { tenantId: row.tenantId, createdAt: row.createdAt };
}
