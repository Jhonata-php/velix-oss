-- CreateTable
CREATE TABLE "JanitorSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "scheduledAt" TEXT NOT NULL DEFAULT '04:00',

    CONSTRAINT "JanitorSettings_pkey" PRIMARY KEY ("id")
);
