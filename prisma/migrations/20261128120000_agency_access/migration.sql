-- Agency access (user decision 2026-11-28). New tables only; nothing existing is changed.

-- CreateTable
CREATE TABLE "AgencyAccount" (
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgencyAccount_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "AgencySession" (
    "sessionId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgencySession_pkey" PRIMARY KEY ("sessionId")
);

-- CreateIndex
CREATE INDEX "AgencySession_tenantId_idx" ON "AgencySession"("tenantId");

-- AddForeignKey
ALTER TABLE "AgencyAccount" ADD CONSTRAINT "AgencyAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgencySession" ADD CONSTRAINT "AgencySession_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "Session"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgencySession" ADD CONSTRAINT "AgencySession_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
