CREATE TABLE "StatusPageSubscriber" (
    "id" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StatusPageSubscriber_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "StatusPageSubscriber_endpoint_key" ON "StatusPageSubscriber"("endpoint");
