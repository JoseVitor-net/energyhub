-- Sync/quality metadata: idempotent offline queue (clientSampleId), estimate
-- honesty for agent-computed watts, and notebook battery context.
ALTER TABLE "telemetry_samples" ADD COLUMN "clientSampleId" TEXT;
ALTER TABLE "telemetry_samples" ADD COLUMN "estimated" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "telemetry_samples" ADD COLUMN "batteryPct" INTEGER;
ALTER TABLE "telemetry_samples" ADD COLUMN "powerState" TEXT;
CREATE UNIQUE INDEX "telemetry_samples_clientSampleId_key" ON "telemetry_samples"("clientSampleId");
