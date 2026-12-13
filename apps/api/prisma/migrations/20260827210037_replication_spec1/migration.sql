-- AlterTable
ALTER TABLE "Application" ADD COLUMN     "replicationEnabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "ServerMirror" ADD COLUMN     "imageSizeGb" INTEGER NOT NULL DEFAULT 20,
ADD COLUMN     "lastSyncAt" TIMESTAMP(3),
ADD COLUMN     "lastSyncError" TEXT,
ADD COLUMN     "snapshotIntervalSec" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'PREPARING';
