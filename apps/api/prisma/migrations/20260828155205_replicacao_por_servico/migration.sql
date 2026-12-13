/*
  Warnings:

  - You are about to drop the column `replicationEnabled` on the `Application` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "Application" DROP COLUMN "replicationEnabled";

-- AlterTable
ALTER TABLE "ProjectService" ADD COLUMN     "replicationEnabled" BOOLEAN NOT NULL DEFAULT false;
