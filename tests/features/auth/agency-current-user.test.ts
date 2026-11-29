import { beforeEach, describe, expect, it, vi } from "vitest";

// The server pages' user (currentUserFromHeaders) for an agency session: that client's owner, never
// admin, so every /admin page (role admin check) stays closed. A View as client cookie changes nothing.
const { readSession, findAgencyBinding, parseEnv } = vi.hoisted(() => ({ readSession: vi.fn(), findAgencyBinding: vi.fn(), parseEnv: vi.fn() }));
vi.mock("../../../src/features/auth/api/session", () => ({ readSession }));
vi.mock("../../../src/features/auth/db/agency-access", () => ({ findAgencyBinding, bindAgencySession: vi.fn(), createAgencyAccount: vi.fn(), findAgencyCandidate: vi.fn() }));
vi.mock("../../../src/features/auth/db/tenant-status", () => ({
  isTenantLoginBlocked: vi.fn(async () => false),
  isTenantUninstalled: vi.fn(async () => false),
  isTenantLoginOff: vi.fn(async () => false),
  setTenantLoginDisabled: vi.fn(),
}));
vi.mock("@/shared/config", () => ({ parseEnv }));
vi.mock("../../../src/features/auth/db/auth-database", async () => {
  const { memoryAdapter } = await import("better-auth/adapters/memory");
  return { prismaAuthDatabase: () => memoryAdapter({ user: [], session: [], account: [], verification: [], rateLimit: [] }) };
});

import { currentUserFromHeaders } from "../../../src/features/auth/api/instance";

const BASE = "https://app.example.test";
beforeEach(() => {
  vi.clearAllMocks();
  parseEnv.mockImplementation(() => ({ APP_URL: BASE, BETTER_AUTH_URL: BASE, BETTER_AUTH_SECRET: Buffer.alloc(32, 7).toString("base64") }));
});

describe("currentUserFromHeaders for agency sessions", () => {
  it("an admin's agency session is that client's owner, not admin, even with a View as client cookie", async () => {
    readSession.mockResolvedValue({ id: "adm", email: "a@forgeforward.test", name: "A", role: "admin", tenantId: null, disabledAt: null, sessionId: "s1" });
    findAgencyBinding.mockResolvedValue({ tenantId: "tA", createdAt: new Date() });
    const user = await currentUserFromHeaders(new Headers({ cookie: "crm_client_view=anything" }));
    expect(user).toMatchObject({ role: "owner", tenantId: "tA", agency: true });
    expect(user?.role).not.toBe("admin");
    expect(user?.viewing).toBeUndefined();
  });

  it("an agency account's session is that client's owner", async () => {
    readSession.mockResolvedValue({ id: "ag", email: "s@forgeforward.test", name: "S", role: "office", tenantId: null, disabledAt: null, sessionId: "s2" });
    findAgencyBinding.mockResolvedValue({ tenantId: "tB", createdAt: new Date() });
    expect(await currentUserFromHeaders(new Headers())).toMatchObject({ role: "owner", tenantId: "tB", agency: true });
  });

  it("an admin's session with a void binding gets nothing", async () => {
    readSession.mockResolvedValue({ id: "adm", email: "a@forgeforward.test", name: "A", role: "admin", tenantId: null, disabledAt: null, sessionId: "s1" });
    findAgencyBinding.mockResolvedValue({ tenantId: null, createdAt: new Date() });
    expect(await currentUserFromHeaders(new Headers())).toBeNull();
  });

  it("an admin's own session (never an agency one) stays admin", async () => {
    readSession.mockResolvedValue({ id: "adm", email: "a@forgeforward.test", name: "A", role: "admin", tenantId: null, disabledAt: null, sessionId: "s3" });
    findAgencyBinding.mockResolvedValue(null);
    expect(await currentUserFromHeaders(new Headers())).toMatchObject({ role: "admin", tenantId: null });
  });
});
