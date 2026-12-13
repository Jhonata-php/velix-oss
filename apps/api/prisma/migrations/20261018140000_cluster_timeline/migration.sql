-- CreateTable
CREATE TABLE "ClusterTimelineEntry" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "ts" TIMESTAMP(3) NOT NULL,
    "type" TEXT NOT NULL,
    "app" TEXT NOT NULL DEFAULT '',
    "detail" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClusterTimelineEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClusterTimelineEntry_key_key" ON "ClusterTimelineEntry"("key");

-- CreateIndex
CREATE INDEX "ClusterTimelineEntry_ts_idx" ON "ClusterTimelineEntry"("ts");
