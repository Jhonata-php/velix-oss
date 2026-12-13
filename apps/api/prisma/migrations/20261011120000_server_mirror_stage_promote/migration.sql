ALTER TABLE "ServerMirror" ADD COLUMN "lastStageAt" TIMESTAMP(3);
ALTER TABLE "ServerMirror" ADD COLUMN "lastStageError" TEXT;
ALTER TABLE "ServerMirror" ADD COLUMN "promotedAt" TIMESTAMP(3);
