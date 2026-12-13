CREATE TABLE "StatusPageGroup" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "expanded" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StatusPageGroup_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Domain" ADD COLUMN "statusPageGroupId" TEXT;
ALTER TABLE "Domain" ADD COLUMN "statusPagePosition" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Domain" ADD CONSTRAINT "Domain_statusPageGroupId_fkey" FOREIGN KEY ("statusPageGroupId") REFERENCES "StatusPageGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Grupos escritos à mão na 1.30.0 viram pastas de verdade.
INSERT INTO "StatusPageGroup" ("id", "name", "position")
SELECT gen_random_uuid()::text, g, (row_number() OVER (ORDER BY g))::int - 1
FROM (SELECT DISTINCT trim("statusPageGroup") AS g FROM "Domain" WHERE coalesce(trim("statusPageGroup"), '') <> '') x;

UPDATE "Domain" d SET "statusPageGroupId" = g."id"
FROM "StatusPageGroup" g
WHERE trim(d."statusPageGroup") = g."name";

ALTER TABLE "Domain" DROP COLUMN "statusPageGroup";
ALTER TABLE "StatusPageSettings" DROP COLUMN "groupByProject";
