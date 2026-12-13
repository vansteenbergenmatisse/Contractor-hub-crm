import { describe, expect, it, vi } from "vitest";
import {
  createSignInCodeMessenger,
  createSignInCodeRequests,
  SIGN_IN_CODE_TEXT,
  type SignInCodeMessengerDeps,
} from "@/features/highlevel";

// Sign-in codes go out through Forge Forward's own HighLevel sub-account (SIGN_IN_CODE_SENDER_LOCATION_ID):
// upsert a contact there for the recipient, then POST /conversations/messages. Fixtures follow
// HighLevel's OpenAPI files (apps/contacts.json, apps/conversations.json, apps/users.json); no live call.
const SENDER = "senderLoc01";
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

type Call = { what: string; token: string; arg: unknown };

function setup(overrides: Partial<SignInCodeMessengerDeps> = {}, answers: { upsert?: Response; send?: Response; user?: Response } = {}) {
  const calls: Call[] = [];
  const deps: SignInCodeMessengerDeps = {
    senderLocationId: SENDER,
    findSender: async (locationId) => (locationId === SENDER ? { tenantId: "ff-tenant", connected: true } : null),
    withToken: async (tenantId, call) => call(`token-of-${tenantId}`),
    requests: {
      upsertContact: async (token, body) => {
        calls.push({ what: "upsert", token, arg: body });
        return answers.upsert ?? json(200, { new: true, contact: { id: "contact-1", locationId: SENDER } });
      },
      sendMessage: async (token, body) => {
        calls.push({ what: "send", token, arg: body });
        return answers.send ?? json(200, { conversationId: "c1", messageId: "m1", status: "pending" });
      },
      getUser: async (token, userId) => {
        calls.push({ what: "user", token, arg: userId });
        return answers.user ?? json(200, { id: "hl-user-1", email: "Owner@Example.test", phone: "(555) 123-4567" });
      },
    },
    ...overrides,
  };
  return { messenger: createSignInCodeMessenger(deps), calls };
}

describe("is code sign-in set up", () => {
  it("is ready with a sender location that is a connected tenant", async () => {
    expect(await setup().messenger.ready()).toBe(true);
  });

  it.each([
    ["no sender location", { senderLocationId: null }],
    ["an unknown location", { findSender: async () => null }],
    ["a disconnected sender", { findSender: async () => ({ tenantId: "ff-tenant", connected: false }) }],
    [
      "a failing lookup",
      {
        findSender: async () => {
          throw new Error("db down");
        },
      },
    ],
  ])("is not ready with %s", async (_name, overrides) => {
    const { messenger, calls } = setup(overrides as Partial<SignInCodeMessengerDeps>);
    expect(await messenger.ready()).toBe(false);
    expect(await messenger.send({ channel: "email", email: "o@example.test", code: "123456" })).toBe("not_configured");
    expect(calls).toHaveLength(0);
  });
});

describe("sending the code", () => {
  it("emails: upserts the contact by email only, then sends an Email message to it", async () => {
    const { messenger, calls } = setup();
    expect(await messenger.send({ channel: "email", email: "o@example.test", code: "123456" })).toBe("sent");
    expect(calls.map((c) => c.what)).toEqual(["upsert", "send"]);
    expect(calls[0]).toEqual({ what: "upsert", token: "token-of-ff-tenant", arg: { locationId: SENDER, email: "o@example.test" } });
    const body = calls[1].arg as Record<string, unknown>;
    expect(body).toMatchObject({ type: "Email", contactId: "contact-1", emailTo: "o@example.test" });
    expect(body.subject).toBe("Your Contractor Hub sign-in code");
    expect(body.message).toBe(SIGN_IN_CODE_TEXT("123456"));
    expect(body.html).toContain("123456");
  });

  it("texts: upserts the contact by phone only, then sends an SMS message to it", async () => {
    const { messenger, calls } = setup();
    expect(await messenger.send({ channel: "sms", phone: "+15551234567", code: "654321" })).toBe("sent");
    expect(calls[0].arg).toEqual({ locationId: SENDER, phone: "+15551234567" });
    expect(calls[1].arg).toEqual({ type: "SMS", contactId: "contact-1", toNumber: "+15551234567", message: SIGN_IN_CODE_TEXT("654321") });
  });

  it("the text says what it is, how long it works and to ignore it if not asked", () => {
    expect(SIGN_IN_CODE_TEXT("123456")).toBe("Your Contractor Hub sign-in code is 123456. It works for 10 minutes. If you did not ask for it, ignore this message.");
  });

  it.each([
    ["a refused upsert", { upsert: json(422, { message: "bad" }) }],
    ["an upsert answer without a contact id", { upsert: json(200, { new: true }) }],
    ["a contact from another location", { upsert: json(200, { contact: { id: "c", locationId: "other" } }) }],
    ["a refused message", { send: json(400, { message: "no phone number" }) }],
    ["a message answer without a message id", { send: json(200, { status: "failed" }) }],
  ])("fails on %s", async (_name, answers) => {
    const { messenger } = setup({}, answers);
    expect(await messenger.send({ channel: "sms", phone: "+15551234567", code: "123456" })).toBe("failed");
  });

  it("fails when HighLevel cannot be reached or the token is gone", async () => {
    const { messenger } = setup({
      withToken: async () => {
        throw new Error("not_connected");
      },
    });
    expect(await messenger.send({ channel: "email", email: "o@example.test", code: "123456" })).toBe("failed");
  });
});

describe("the phone on the person's own HighLevel user", () => {
  it("reads it with the user's own tenant token, in E.164", async () => {
    const { messenger, calls } = setup();
    expect(await messenger.readUserPhone("client-tenant", "hl-user-1", "owner@example.test")).toEqual({ ok: true, phone: "+15551234567" });
    expect(calls).toEqual([{ what: "user", token: "token-of-client-tenant", arg: "hl-user-1" }]);
  });

  it.each([
    ["no phone", { id: "hl-user-1", email: "owner@example.test" }],
    ["an empty phone", { id: "hl-user-1", email: "owner@example.test", phone: "" }],
    ["a phone that is not a number", { id: "hl-user-1", email: "owner@example.test", phone: "call me" }],
  ])("has no phone with %s", async (_name, user) => {
    const { messenger } = setup({}, { user: json(200, user) });
    expect(await messenger.readUserPhone("client-tenant", "hl-user-1", "owner@example.test")).toEqual({ ok: true, phone: null });
  });

  it.each([
    ["another user id", { id: "someone-else", email: "owner@example.test", phone: "+15551234567" }],
    ["another email", { id: "hl-user-1", email: "other@example.test", phone: "+15551234567" }],
  ])("never uses the phone of %s", async (_name, user) => {
    const { messenger } = setup({}, { user: json(200, user) });
    expect(await messenger.readUserPhone("client-tenant", "hl-user-1", "owner@example.test")).toEqual({ ok: true, phone: null });
  });

  it("reports a failed read", async () => {
    const { messenger } = setup({}, { user: json(500, {}) });
    expect(await messenger.readUserPhone("client-tenant", "hl-user-1", "owner@example.test")).toEqual({ ok: false });
  });
});

describe("the requests", () => {
  it("send the documented paths, Version headers and bodies", async () => {
    const fetchMock = vi.fn(async () => json(200, {}));
    const requests = createSignInCodeRequests("https://services.example-hl.test/", fetchMock as unknown as typeof fetch);
    await requests.upsertContact("tok", { locationId: SENDER, email: "o@example.test" });
    await requests.sendMessage("tok", { type: "SMS" });
    await requests.getUser("tok", "user/1");
    const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(calls.map(([url, init]) => [url, init.method, (init.headers as Record<string, string>).version])).toEqual([
      ["https://services.example-hl.test/contacts/upsert", "POST", "2021-07-28"],
      ["https://services.example-hl.test/conversations/messages", "POST", "2021-04-15"],
      ["https://services.example-hl.test/users/user%2F1", "GET", "2021-07-28"],
    ]);
    expect((calls[0][1].headers as Record<string, string>).authorization).toBe("Bearer tok");
    expect(JSON.parse(calls[0][1].body as string)).toEqual({ locationId: SENDER, email: "o@example.test" });
  });
});
