ALTER TABLE "BackupSettings" ADD COLUMN "destinationId" TEXT;
ALTER TABLE "BackupRun" ADD COLUMN "uploadedRemote" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "BackupRun" ADD COLUMN "remoteError" TEXT;
