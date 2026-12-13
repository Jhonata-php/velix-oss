CREATE TABLE "ScheduledTask" (
    "id" TEXT NOT NULL,
    "projectServiceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "schedule" TEXT NOT NULL,
    "command" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "timeoutSec" INTEGER NOT NULL DEFAULT 1800,
    "lastRunAt" TIMESTAMP(3),
    "lastStatus" TEXT,
    "lastExitCode" INTEGER,
    "lastDurationMs" INTEGER,
    "lastOutput" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScheduledTask_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ScheduledTask_projectServiceId_idx" ON "ScheduledTask"("projectServiceId");

ALTER TABLE "ScheduledTask" ADD CONSTRAINT "ScheduledTask_projectServiceId_fkey" FOREIGN KEY ("projectServiceId") REFERENCES "ProjectService"("id") ON DELETE CASCADE ON UPDATE CASCADE;
