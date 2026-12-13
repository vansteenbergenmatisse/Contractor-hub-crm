import { beforeEach, describe, expect, it, vi } from "vitest";

// Agency accounts have no tenant (user decision 2026-11-28). The client's Users panel and the user
// lists filter on the tenant, so an agency account can never be listed as one of the client's users.
const { findMany, findUnique } = vi.hoisted(() => ({ findMany: vi.fn(), findUnique: vi.fn() }));
vi.mock("@/shared/lib/prisma", () => ({
  getPrisma: () => ({ user: { findMany }, tenant: { findUnique }, ghlUserLink: { findMany: vi.fn(async () => []) } }),
}));

import { listTenantAccounts } from "../../../src/features/auth/db/sign-in-link";
import { listTenantUserIds } from "../../../src/features/auth/db/tenant-users";

beforeEach(() => {
  findMany.mockReset();
  findMany.mockResolvedValue([]);
  findUnique.mockResolvedValue({ id: "t1" });
});

describe("Users panel queries", () => {
  it("the panel's account list asks only for users of that tenant", async () => {
    await listTenantAccounts("t1");
    const where = findMany.mock.calls[0][0].where;
    expect(where.tenantId).toBe("t1");
  });

  it("the tenant's user ids ask only for users of that tenant", async () => {
    await listTenantUserIds("t1");
    const where = findMany.mock.calls[0][0].where;
    expect(where.tenantId).toBe("t1");
  });
});
