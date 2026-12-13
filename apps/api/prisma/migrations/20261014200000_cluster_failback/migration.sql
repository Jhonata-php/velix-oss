-- AlterTable
ALTER TABLE "ClusterSettings" ADD COLUMN "failbackAfterMin" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "ClusterEvent" ADD COLUMN "failedBackAt" TIMESTAMP(3);
