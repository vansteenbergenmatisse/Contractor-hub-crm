import { parseEnv, readSignInCodeSenderLocationId } from "@/shared/config";
import { findTenantByLocation } from "../db/onboarding";
import { readLocationState } from "../db/token-store";
import { toE164 } from "./contact-create";
import { getTokenService } from "./routes";

// Sign-in codes (auth's "Sign in with a code", user request 2026-12-12) go out through Forge Forward's
// own HighLevel sub-account, named by SIGN_IN_CODE_SENDER_LOCATION_ID. The app must be installed there:
// its stored location token is used (refreshed once on a 401 by the token service).
// 1. POST /contacts/upsert (scope contacts.write, Version 2021-07-28) with only the locationId and the
//    one field the code goes to (email or phone), so an existing contact's other fields are not changed.
//    The answer's contact.id is the recipient.
// 2. POST /conversations/messages (scope conversations/message.write, Version 2021-04-15) with type
//    "Email" or "SMS". The answer must carry a messageId.
// The phone for a text is read from the person's own HighLevel user: GET /users/{userId} (users.readonly,
// Version 2021-07-28) with that client's own token, and only when the answer is that user (same id and
// email). Contracts from HighLevel's OpenAPI files; not yet seen on a real answer
// (docs/greenlane/hl-api-notes.md). Log lines never carry the code, an email or a phone number.
const CONTACT_API_VERSION = "2021-07-28";
const MESSAGE_API_VERSION = "2021-04-15";
const USER_API_VERSION = "2021-07-28";
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const LOCATION_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const SIGN_IN_CODE_SUBJECT = "Your Contractor Hub sign-in code";
export const SIGN_IN_CODE_TEXT = (code: string) =>
  `Your Contractor Hub sign-in code is ${code}. It works for 10 minutes. If you did not ask for it, ignore this message.`;

export type SignInCodeRequests = {
  upsertContact: (token: string, body: Record<string, unknown>) => Promise<Response>;
  sendMessage: (token: string, body: Record<string, unknown>) => Promise<Response>;
  getUser: (token: string, userId: string) => Promise<Response>;
};

export type SignInCodeMessengerDeps = {
  senderLocationId: string | null;
  // The CRM tenant of the sender location and whether its app connection is usable.
  findSender: (locationId: string) => Promise<{ tenantId: string; connected: boolean } | null>;
  withToken: (tenantId: string, call: (token: string) => Promise<Response>) => Promise<Response>;
  requests: SignInCodeRequests;
};

export type SignInCodeMessage = { channel: "email"; email: string; code: string } | { channel: "sms"; phone: string; code: string };
export type SignInCodeOutcome = "sent" | "not_configured" | "failed";
export type UserPhoneRead = { ok: true; phone: string | null } | { ok: false };

export function createSignInCodeRequests(baseUrl: string, doFetch: typeof fetch = fetch): SignInCodeRequests {
  const base = baseUrl.replace(/\/+$/, "");
  const headers = (token: string, version: string) => ({ authorization: `Bearer ${token}`, version, accept: "application/json", "content-type": "application/json" });
  const signal = () => AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  return {
    upsertContact: (token, body) => doFetch(`${base}/contacts/upsert`, { method: "POST", headers: headers(token, CONTACT_API_VERSION), body: JSON.stringify(body), redirect: "error", signal: signal() }),
    sendMessage: (token, body) => doFetch(`${base}/conversations/messages`, { method: "POST", headers: headers(token, MESSAGE_API_VERSION), body: JSON.stringify(body), redirect: "error", signal: signal() }),
    getUser: (token, userId) => doFetch(`${base}/users/${encodeURIComponent(userId)}`, { method: "GET", headers: headers(token, USER_API_VERSION), redirect: "error", signal: signal() }),
  };
}

async function readObject(response: Response): Promise<Record<string, unknown> | null> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  try {
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) return null;
    const json: unknown = JSON.parse(text);
    return typeof json === "object" && json !== null && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;

export function createSignInCodeMessenger(deps: SignInCodeMessengerDeps) {
  async function sender(): Promise<{ tenantId: string; locationId: string } | null> {
    const locationId = deps.senderLocationId;
    if (!locationId || !LOCATION_ID.test(locationId)) return null;
    try {
      const found = await deps.findSender(locationId);
      return found?.connected ? { tenantId: found.tenantId, locationId } : null;
    } catch {
      return null;
    }
  }

  async function ready(): Promise<boolean> {
    return (await sender()) !== null;
  }

  async function send(message: SignInCodeMessage): Promise<SignInCodeOutcome> {
    const from = await sender();
    if (!from) return "not_configured";
    try {
      const target = message.channel === "email" ? { email: message.email } : { phone: message.phone };
      const upserted = await readObject(await deps.withToken(from.tenantId, (token) => deps.requests.upsertContact(token, { locationId: from.locationId, ...target })));
      const contact = upserted?.contact as Record<string, unknown> | undefined;
      if (!contact || !isText(contact.id) || (contact.locationId !== undefined && contact.locationId !== from.locationId)) {
        console.error("Sign-in code: contact upsert failed.");
        return "failed";
      }
      const text = SIGN_IN_CODE_TEXT(message.code);
      const body =
        message.channel === "email"
          ? { type: "Email", contactId: contact.id, emailTo: message.email, subject: SIGN_IN_CODE_SUBJECT, message: text, html: `<p>${text}</p>` }
          : { type: "SMS", contactId: contact.id, toNumber: message.phone, message: text };
      const sent = await readObject(await deps.withToken(from.tenantId, (token) => deps.requests.sendMessage(token, body)));
      if (!sent || !isText(sent.messageId)) {
        console.error(`Sign-in code: ${message.channel} message failed.`);
        return "failed";
      }
      return "sent";
    } catch {
      console.error(`Sign-in code: ${message.channel} could not reach HighLevel.`);
      return "failed";
    }
  }

  // The phone on this HighLevel user, only when HighLevel answers for exactly this user and email.
  async function readUserPhone(tenantId: string, hlUserId: string, email: string): Promise<UserPhoneRead> {
    try {
      const user = await readObject(await deps.withToken(tenantId, (token) => deps.requests.getUser(token, hlUserId)));
      if (!user) return { ok: false };
      const sameUser = user.id === hlUserId && isText(user.email) && user.email.trim().toLowerCase() === email.trim().toLowerCase();
      if (!sameUser || !isText(user.phone)) return { ok: true, phone: null };
      return { ok: true, phone: toE164(user.phone) };
    } catch {
      return { ok: false };
    }
  }

  return { ready, send, readUserPhone };
}

export type SignInCodeMessenger = ReturnType<typeof createSignInCodeMessenger>;

// Bound to the env, the token service and the database. Env is read per call, so the build needs none;
// with the HighLevel env missing the messenger is "not set up".
export function createSignInCodeMessengerFromEnv(): SignInCodeMessenger {
  const senderLocationId = readSignInCodeSenderLocationId();
  let env: ReturnType<typeof parseEnv<"highlevel">>;
  try {
    env = parseEnv("highlevel");
  } catch {
    return createSignInCodeMessenger({
      senderLocationId: null,
      findSender: async () => null,
      withToken: async () => {
        throw new Error("not configured");
      },
      requests: createSignInCodeRequests("https://invalid.invalid"),
    });
  }
  return createSignInCodeMessenger({
    senderLocationId,
    findSender: async (locationId) => {
      const tenant = await findTenantByLocation(locationId);
      if (!tenant) return null;
      const state = await readLocationState(tenant.tenantId, env.TOKEN_ENCRYPTION_KEY);
      return { tenantId: tenant.tenantId, connected: tenant.status === "connected" && state?.status === "connected" && state.locationId === locationId };
    },
    withToken: getTokenService().withLocationToken,
    requests: createSignInCodeRequests(env.GHL_API_BASE_URL),
  });
}
