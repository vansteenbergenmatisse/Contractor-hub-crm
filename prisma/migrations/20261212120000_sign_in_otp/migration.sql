-- Sign in with a code by email or text (user request 2026-12-12). New table only; nothing existing is changed.

-- CreateTable
CREATE TABLE "SignInOtp" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SignInOtp_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SignInOtp_userId_idx" ON "SignInOtp"("userId");

-- AddForeignKey
ALTER TABLE "SignInOtp" ADD CONSTRAINT "SignInOtp_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
