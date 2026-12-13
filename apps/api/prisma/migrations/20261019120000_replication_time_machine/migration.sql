-- AlterTable
ALTER TABLE "ServerMirror" ADD COLUMN "keepMinutes" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN "keepHours" INTEGER NOT NULL DEFAULT 24,
ADD COLUMN "keepDays" INTEGER NOT NULL DEFAULT 7,
ADD COLUMN "lagAlertSec" INTEGER NOT NULL DEFAULT 300,
ADD COLUMN "verifyEveryHours" INTEGER NOT NULL DEFAULT 24;

-- CreateTable
CREATE TABLE "ReplicationSample" (
    "id" TEXT NOT NULL,
    "sourceServerId" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "lagSec" INTEGER NOT NULL,
    "bytes" BIGINT NOT NULL DEFAULT 0,
    "secs" INTEGER NOT NULL DEFAULT 0,
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "kind" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "ReplicationSample_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReplicationCheck" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "serviceName" TEXT NOT NULL,
    "sourceServerId" TEXT NOT NULL,
    "targetServerId" TEXT NOT NULL,
    "snapshot" TEXT NOT NULL DEFAULT '',
    "ok" BOOLEAN NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '',
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReplicationCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReplicationSample_sourceServerId_at_idx" ON "ReplicationSample"("sourceServerId", "at");

-- CreateIndex
CREATE INDEX "ReplicationSample_sub_at_idx" ON "ReplicationSample"("sub", "at");

-- CreateIndex
CREATE INDEX "ReplicationCheck_applicationId_serviceName_checkedAt_idx" ON "ReplicationCheck"("applicationId", "serviceName", "checkedAt");
