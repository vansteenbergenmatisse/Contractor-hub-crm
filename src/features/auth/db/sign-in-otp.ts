import { getPrisma } from "@/shared/lib/prisma";
import type { SignInOtpStore } from "../api/sign-in-otp";

// The SignInOtp table (api/sign-in-otp.ts has the rules). Only this file touches it.
export const signInOtpStore: SignInOtpStore = {
  // One live code per user: the older rows of this user go in the same transaction, and so do rows of
  // anyone that expired more than a day ago, so the table does not grow.
  async issue(input) {
    const dayAgo = new Date(Date.now() - 24 * 3600_000);
    await getPrisma().$transaction([
      getPrisma().signInOtp.deleteMany({ where: { OR: [{ userId: input.userId }, { expiresAt: { lt: dayAgo } }] } }),
      getPrisma().signInOtp.create({ data: input }),
    ]);
  },

  // The try is taken by a guarded update (attempts < max, not used, not expired), so parallel tries
  // cannot take more than `max` between them.
  async claimAttempt(userId, now, max) {
    const row = await getPrisma().signInOtp.findFirst({
      where: { userId, usedAt: null, expiresAt: { gt: now }, attempts: { lt: max } },
      orderBy: { createdAt: "desc" },
      select: { id: true, tenantId: true, codeHash: true },
    });
    if (!row) return null;
    const taken = await getPrisma().signInOtp.updateMany({
      where: { id: row.id, usedAt: null, expiresAt: { gt: now }, attempts: { lt: max } },
      data: { attempts: { increment: 1 } },
    });
    return taken.count === 1 ? row : null;
  },

  async consume(id, now) {
    const used = await getPrisma().signInOtp.updateMany({ where: { id, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
    return used.count === 1;
  },

  // A wrong code. Rows older than a day no longer count; they go in the same transaction.
  async recordFailure(userId, now) {
    const dayAgo = new Date(now.getTime() - 24 * 3600_000);
    await getPrisma().$transaction([
      getPrisma().signInOtpFailure.deleteMany({ where: { createdAt: { lt: dayAgo } } }),
      getPrisma().signInOtpFailure.create({ data: { userId, createdAt: now } }),
    ]);
  },

  async countFailures(userId, since) {
    return getPrisma().signInOtpFailure.count({ where: { userId, createdAt: { gte: since } } });
  },
};
