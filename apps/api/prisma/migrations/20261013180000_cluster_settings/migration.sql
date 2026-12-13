CREATE TABLE "ClusterSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "failoverMode" TEXT NOT NULL DEFAULT 'confirm',
    "failoverAfterSec" INTEGER NOT NULL DEFAULT 120,
    "switchDns" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "ClusterSettings_pkey" PRIMARY KEY ("id")
);
