-- AlterTable
ALTER TABLE "ClusterSettings" ADD COLUMN "autoProtect" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "ProjectService" ADD COLUMN "replicationOptOut" BOOLEAN NOT NULL DEFAULT false;
