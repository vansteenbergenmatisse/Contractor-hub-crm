import type { SignInCodeMessenger } from "@/features/highlevel";
import type { SignInOtpDelivery, SignInOtpSender } from "./sign-in-otp";

// Where a sign-in code goes (api/sign-in-otp.ts); it is sent from the person's own client's sub-account. An email only to the account's own email. A text only
// to the phone on the person's own HighLevel user: the CRM's link to that user (GhlUserLink, written by
// the onboarding sync and invites) names the HighLevel user, which is read with that client's own
// token. Nothing the visitor typed is ever a recipient.
export type SignInOtpSenderDeps = {
  messenger: Pick<SignInCodeMessenger, "ready" | "send" | "readUserPhone">;
  findLink: (userId: string) => Promise<{ tenantId: string; ghlUserId: string; deletedAt: Date | null } | null>;
};

export function createSignInOtpSender(deps: SignInOtpSenderDeps): SignInOtpSender {
  return {
    configured: () => deps.messenger.ready(),
    async deliver(input): Promise<SignInOtpDelivery> {
      if (input.channel === "email") return deps.messenger.send(input.tenantId, { channel: "email", email: input.email, code: input.code });
      const link = await deps.findLink(input.userId);
      if (!link || link.deletedAt || link.tenantId !== input.tenantId) return "no_phone";
      const read = await deps.messenger.readUserPhone(input.tenantId, link.ghlUserId, input.email);
      if (!read.ok) return "failed";
      if (!read.phone) return "no_phone";
      return deps.messenger.send(input.tenantId, { channel: "sms", phone: read.phone, code: input.code });
    },
  };
}
