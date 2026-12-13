-- CreateTable
CREATE TABLE "AutoHealState" (
    "key" TEXT NOT NULL,
    "rule" TEXT NOT NULL,
    "serverId" TEXT,
    "title" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '',
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastAttemptAt" TIMESTAMP(3),
    "nextAttemptAt" TIMESTAMP(3),
    "gaveUpAt" TIMESTAMP(3),
    "lastError" TEXT,
    "waiting" TEXT,
    "alert" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "AutoHealState_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "AutoHealEvent" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rule" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "serverId" TEXT,
    "serverName" TEXT,
    "title" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '',
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "trigger" TEXT NOT NULL DEFAULT 'auto',
    "userId" TEXT,

    CONSTRAINT "AutoHealEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AutoHealEvent_at_idx" ON "AutoHealEvent"("at");
