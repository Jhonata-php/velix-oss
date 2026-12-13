ALTER TABLE "VolumeBackupConfig" ADD COLUMN "mountSource" TEXT NOT NULL DEFAULT '';
ALTER TABLE "VolumeBackupConfig" ADD COLUMN "mountType" TEXT NOT NULL DEFAULT 'volume';
