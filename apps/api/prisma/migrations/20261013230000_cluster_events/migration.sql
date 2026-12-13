-- CreateTable
CREATE TABLE "ClusterEvent" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "applicationId" TEXT,
    "appName" TEXT NOT NULL,
    "fromServerId" TEXT NOT NULL,
    "toServerId" TEXT NOT NULL,
    "fencedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClusterEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClusterEvent_createdAt_idx" ON "ClusterEvent"("createdAt");
