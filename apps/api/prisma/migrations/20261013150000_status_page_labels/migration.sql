ALTER TABLE "Domain" ADD COLUMN "statusPageName" TEXT;
ALTER TABLE "Domain" ADD COLUMN "statusPageGroup" TEXT;
ALTER TABLE "StatusPageSettings" ADD COLUMN "groupByProject" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "StatusPageSettings" ADD COLUMN "showHostnames" BOOLEAN NOT NULL DEFAULT true;
