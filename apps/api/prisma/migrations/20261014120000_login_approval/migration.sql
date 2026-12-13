-- AlterTable
ALTER TABLE "User" ADD COLUMN "loginApprovalAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "LoginApproval" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "pollTokenHash" TEXT NOT NULL,
    "ip" TEXT NOT NULL,
    "userAgent" TEXT NOT NULL,
    "location" TEXT,
    "provider" TEXT,
    "rememberMe" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoginApproval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "LoginApproval_pollTokenHash_key" ON "LoginApproval"("pollTokenHash");

-- CreateIndex
CREATE INDEX "LoginApproval_userId_createdAt_idx" ON "LoginApproval"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "LoginApproval" ADD CONSTRAINT "LoginApproval_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
