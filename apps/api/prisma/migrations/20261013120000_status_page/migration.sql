ALTER TABLE "Domain" ADD COLUMN "certExpiresAt" TIMESTAMP(3);
ALTER TABLE "Domain" ADD COLUMN "certCheckedAt" TIMESTAMP(3);
ALTER TABLE "Domain" ADD COLUMN "showOnStatusPage" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "DomainUptimeDay" (
    "domainId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "okCount" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "DomainUptimeDay_pkey" PRIMARY KEY ("domainId","day")
);

ALTER TABLE "DomainUptimeDay" ADD CONSTRAINT "DomainUptimeDay_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "StatusPageSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "title" TEXT NOT NULL DEFAULT 'Status dos serviços',
    "description" TEXT,

    CONSTRAINT "StatusPageSettings_pkey" PRIMARY KEY ("id")
);
