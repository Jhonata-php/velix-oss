-- CreateTable
CREATE TABLE "HostInstall" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "version" TEXT,
    "platform" TEXT,
    "installerUrl" TEXT,
    "installerSha256" TEXT,
    "status" TEXT NOT NULL DEFAULT 'INSTALLING',
    "lastError" TEXT,
    "uiHostname" TEXT,
    "informHostname" TEXT,
    "informZoneId" TEXT,
    "informRecordId" TEXT,
    "apiKeyEnc" TEXT,
    "snapshotJson" TEXT,
    "snapshotAt" TIMESTAMP(3),
    "snapshotError" TEXT,
    "backupEnabled" BOOLEAN NOT NULL DEFAULT false,
    "backupDestinationIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lastBackupAt" TIMESTAMP(3),
    "lastBackupFile" TEXT,
    "lastBackupError" TEXT,
    "standbyServerId" TEXT,
    "standbyVersion" TEXT,
    "standbyBackupAt" TIMESTAMP(3),
    "standbyBackupFile" TEXT,
    "lastServerId" TEXT,
    "restorePending" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HostInstall_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HostInstall_applicationId_key" ON "HostInstall"("applicationId");

-- AddForeignKey
ALTER TABLE "HostInstall" ADD CONSTRAINT "HostInstall_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;
