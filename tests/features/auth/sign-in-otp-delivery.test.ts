import { describe, expect, it, vi } from "vitest";
import { createSignInOtpSender, type SignInOtpSenderDeps } from "../../../src/features/auth/api/sign-in-otp-delivery";
import { readSignInCodeSenderLocationId } from "@/shared/config";

// Where a sign-in code goes: an email only to the account's own email, a text only to the phone on the
// person's own HighLevel user (found through the CRM's link to that user), never anything typed.
const INPUT = { userId: "u1", tenantId: "A", email: "o@example.test", code: "123456" };

function setup(overrides: Partial<SignInOtpSenderDeps> = {}) {
  const send = vi.fn(async () => "sent" as const);
  const readUserPhone = vi.fn(async () => ({ ok: true as const, phone: "+15551234567" }));
  const deps: SignInOtpSenderDeps = {
    messenger: { ready: async () => true, send, readUserPhone },
    findLink: async (userId) => (userId === "u1" ? { tenantId: "A", ghlUserId: "hl-1", deletedAt: null } : null),
    ...overrides,
  };
  return { sender: createSignInOtpSender(deps), send, readUserPhone };
}

describe("delivering a sign-in code", () => {
  it("emails the account's own email", async () => {
    const { sender, send, readUserPhone } = setup();
    expect(await sender.deliver({ ...INPUT, channel: "email" })).toBe("sent");
    expect(send).toHaveBeenCalledWith({ channel: "email", email: "o@example.test", code: "123456" });
    expect(readUserPhone).not.toHaveBeenCalled();
  });

  it("texts the phone on the person's own HighLevel user, read with their tenant", async () => {
    const { sender, send, readUserPhone } = setup();
    expect(await sender.deliver({ ...INPUT, channel: "sms" })).toBe("sent");
    expect(readUserPhone).toHaveBeenCalledWith("A", "hl-1", "o@example.test");
    expect(send).toHaveBeenCalledWith({ channel: "sms", phone: "+15551234567", code: "123456" });
  });

  it.each([
    ["no link to a HighLevel user", { findLink: async () => null }],
    ["a link that HighLevel no longer lists", { findLink: async () => ({ tenantId: "A", ghlUserId: "hl-1", deletedAt: new Date() }) }],
    ["a link to another client", { findLink: async () => ({ tenantId: "B", ghlUserId: "hl-1", deletedAt: null }) }],
  ])("sends no text with %s", async (_name, overrides) => {
    const { sender, send } = setup(overrides as Partial<SignInOtpSenderDeps>);
    expect(await sender.deliver({ ...INPUT, channel: "sms" })).toBe("no_phone");
    expect(send).not.toHaveBeenCalled();
  });

  it("sends no text when the HighLevel user has no phone", async () => {
    const { sender, send } = setup();
    const readUserPhone = vi.fn(async () => ({ ok: true as const, phone: null }));
    const s = createSignInOtpSender({ messenger: { ready: async () => true, send, readUserPhone }, findLink: async () => ({ tenantId: "A", ghlUserId: "hl-1", deletedAt: null }) });
    expect(await s.deliver({ ...INPUT, channel: "sms" })).toBe("no_phone");
    expect(send).not.toHaveBeenCalled();
    expect(sender).toBeDefined();
  });

  it("reports a failed phone read as failed", async () => {
    const send = vi.fn(async () => "sent" as const);
    const s = createSignInOtpSender({ messenger: { ready: async () => true, send, readUserPhone: async () => ({ ok: false }) }, findLink: async () => ({ tenantId: "A", ghlUserId: "hl-1", deletedAt: null }) });
    expect(await s.deliver({ ...INPUT, channel: "sms" })).toBe("failed");
    expect(send).not.toHaveBeenCalled();
  });

  it("is configured only when the messenger is ready", async () => {
    expect(await setup().sender.configured()).toBe(true);
    expect(await setup({ messenger: { ready: async () => false, send: vi.fn(), readUserPhone: vi.fn() } }).sender.configured()).toBe(false);
  });
});

describe("SIGN_IN_CODE_SENDER_LOCATION_ID", () => {
  it("is optional and read as a location id", () => {
    expect(readSignInCodeSenderLocationId({})).toBeNull();
    expect(readSignInCodeSenderLocationId({ SIGN_IN_CODE_SENDER_LOCATION_ID: "  " })).toBeNull();
    expect(readSignInCodeSenderLocationId({ SIGN_IN_CODE_SENDER_LOCATION_ID: " abcDEF123 " })).toBe("abcDEF123");
    expect(readSignInCodeSenderLocationId({ SIGN_IN_CODE_SENDER_LOCATION_ID: "../x?y" })).toBeNull();
  });
});
