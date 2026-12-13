-- AlterTable
ALTER TABLE "ServerMetricSample" ADD COLUMN "cpuTicksTotal" BIGINT;
ALTER TABLE "ServerMetricSample" ADD COLUMN "cpuTicksIdle" BIGINT;
