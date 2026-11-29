import { describe, expect, it, vi } from "vitest";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuth, provisionGhlUser, type ProvisionDeps } from "@/features/auth";

// An agency account (tenantless office user, user decision 2026-11-28) never becomes a client's user,
// never gets a password mail, and holds no session the guards accept outside an agency binding.
const BASE = "https://app.example.test";

describe("an agency account stays out of the clients' user lists", () => {
  it("provisioning a sub-account user with the same email is a conflict: no link, no move, no mail", async () => {
    const agency = { id: "a1", name: "Staff", role: "office" as const, tenantId: null, disabledAt: null, email: "staff@forgeforward.test" };
    const insertLink = vi.fn();
    const sendSetPassword = vi.fn();
    const deps: ProvisionDeps = {
      createUser: vi.fn(async () => { throw new Error("duplicate"); }),
      updateUser: vi.fn(),
      setDisabled: vi.fn(),
      sendSetPassword,
      randomPassword: () => "x".repeat(40),
      store: {
        findLink: async () => null,
        findLinkByUserId: async () => null,
        relinkUser: vi.fn(),
        insertLink,
        setLinkDeleted: vi.fn(),
        findUserByEmail: async (email) => (email === agency.email ? agency : null),
        findUserById: async () => agency,
      },
      now: () => new Date(),
    };
    const result = await provisionGhlUser(deps, { tenantId: "t1", ghlUserId: "g1", email: agency.email, name: "Staff", ghlRole: "admin", ghlRoleType: "account" });
    expect(result).toEqual({ outcome: "skipped_conflict", userId: null });
    expect(insertLink).not.toHaveBeenCalled();
    expect(sendSetPassword).not.toHaveBeenCalled();
  });

  it("forgot password sends no mail to an agency account", async () => {
    const send = vi.fn(async () => ({ delivered: false }));
    const auth = createAuth({
      database: memoryAdapter({ user: [], session: [], account: [], verification: [], rateLimit: [] }),
      secret: Buffer.alloc(32, 7).toString("base64"),
      baseURL: BASE,
      emailSender: { send },
    });
    await (await auth.$context).internalAdapter.createUser({ email: "staff@forgeforward.test", name: "Staff", emailVerified: true, role: "office", tenantId: null } as never, { method: "email-password" } as never);
    await auth.api.requestPasswordReset({ body: { email: "staff@forgeforward.test", redirectTo: `${BASE}/reset-password` } });
    expect(send).not.toHaveBeenCalled();
  });
});
