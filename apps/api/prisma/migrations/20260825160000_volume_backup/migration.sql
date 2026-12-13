CREATE TABLE "VolumeBackupConfig" (
    "id" TEXT NOT NULL,
    "projectServiceId" TEXT NOT NULL,
    "volumeName" TEXT NOT NULL,
    "scheduledAt" TEXT,
    "retentionDays" INTEGER NOT NULL DEFAULT 14,
    "destinationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VolumeBackupConfig_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "VolumeBackupConfig_projectServiceId_volumeName_key" ON "VolumeBackupConfig"("projectServiceId", "volumeName");

CREATE TABLE "VolumeBackupRun" (
    "id" TEXT NOT NULL,
    "configId" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "fileName" TEXT,
    "sizeBytes" INTEGER,
    "uploadedRemote" BOOLEAN NOT NULL DEFAULT false,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "VolumeBackupRun_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "VolumeBackupRun_configId_startedAt_idx" ON "VolumeBackupRun"("configId", "startedAt");

ALTER TABLE "VolumeBackupConfig" ADD CONSTRAINT "VolumeBackupConfig_projectServiceId_fkey" FOREIGN KEY ("projectServiceId") REFERENCES "ProjectService"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VolumeBackupConfig" ADD CONSTRAINT "VolumeBackupConfig_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "BackupDestination"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "VolumeBackupRun" ADD CONSTRAINT "VolumeBackupRun_configId_fkey" FOREIGN KEY ("configId") REFERENCES "VolumeBackupConfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
