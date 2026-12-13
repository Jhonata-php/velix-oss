ALTER TABLE "Domain"
  ADD COLUMN "maintenanceEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "maintenanceTitle" TEXT,
  ADD COLUMN "maintenanceDescription" TEXT,
  ADD COLUMN "maintenanceAllowedIps" TEXT;
