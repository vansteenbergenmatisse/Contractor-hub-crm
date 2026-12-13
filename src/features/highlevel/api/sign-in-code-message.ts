import { parseEnv } from "@/shared/config";
import { findTenantByLocation } from "../db/onboarding";
import { readLocationState } from "../db/token-store";
import { toE164 } from "./contact-create";
import { getTokenService } from "./routes";

// Sign-in codes (auth's "Sign in with a code", user request 2026-12-12) go out through the HighLevel
// sub-account of the person's own client (user decision 2026-12-13): that tenant's connected location
// and its stored location token (refreshed once on a 401 by the token service). A client whose
// connection is not usable gets no code ("not_configured"; the visitor sees the same answer as always).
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
  // False when the HighLevel env is missing.
  configured: boolean;
  // The tenant's own HighLevel location and whether its app connection is usable.
  findSender: (tenantId: string) => Promise<{ locationId: string; connected: boolean } | null>;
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
  async function sender(tenantId: string): Promise<{ tenantId: string; locationId: string } | null> {
    if (!deps.configured) return null;
    try {
      const found = await deps.findSender(tenantId);
      return found?.connected && LOCATION_ID.test(found.locationId) ? { tenantId, locationId: found.locationId } : null;
    } catch {
      return null;
    }
  }

  async function ready(): Promise<boolean> {
    return deps.configured;
  }

  // Sends from the sub-account of `tenantId`, the person's own client.
  async function send(tenantId: string, message: SignInCodeMessage): Promise<SignInCodeOutcome> {
    const from = await sender(tenantId);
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

// The tenant's own sub-account, usable only when its stored connection is connected and that location
// belongs back to the same tenant, which is connected too.
export async function findSignInCodeSender(
  tenantId: string,
  lookups: {
    readLocation: (tenantId: string) => Promise<{ locationId: string; status: string } | null>;
    findTenantByLocation: (locationId: string) => Promise<{ tenantId: string; status: string } | null>;
  },
): Promise<{ locationId: string; connected: boolean } | null> {
  const state = await lookups.readLocation(tenantId);
  if (!state) return null;
  const tenant = await lookups.findTenantByLocation(state.locationId);
  return { locationId: state.locationId, connected: state.status === "connected" && tenant?.tenantId === tenantId && tenant.status === "connected" };
}

// Bound to the env, the token service and the database. Env is read per call, so the build needs none;
// with the HighLevel env missing the messenger is "not set up".
export function createSignInCodeMessengerFromEnv(): SignInCodeMessenger {
  let env: ReturnType<typeof parseEnv<"highlevel">>;
  try {
    env = parseEnv("highlevel");
  } catch {
    return createSignInCodeMessenger({
      configured: false,
      findSender: async () => null,
      withToken: async () => {
        throw new Error("not configured");
      },
      requests: createSignInCodeRequests("https://invalid.invalid"),
    });
  }
  return createSignInCodeMessenger({
    configured: true,
    findSender: (tenantId) =>
      findSignInCodeSender(tenantId, {
        readLocation: (id) => readLocationState(id, env.TOKEN_ENCRYPTION_KEY),
        findTenantByLocation,
      }),
    withToken: getTokenService().withLocationToken,
    requests: createSignInCodeRequests(env.GHL_API_BASE_URL),
  });
}
