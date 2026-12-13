-- CreateEnum
CREATE TYPE "DeviceSource" AS ENUM ('simulator', 'manual', 'tuya', 'mqtt', 'tasmota', 'esphome', 'shelly', 'tapo', 'midea', 'zigbee', 'matter', 'snmp', 'rest', 'windows-agent');

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "passwordHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "devices" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "manufacturer" TEXT NOT NULL DEFAULT '',
    "model" TEXT NOT NULL DEFAULT '',
    "category" TEXT NOT NULL DEFAULT 'Outros',
    "externalId" TEXT NOT NULL,
    "protocol" TEXT NOT NULL DEFAULT 'Manual',
    "source" "DeviceSource" NOT NULL DEFAULT 'manual',
    "connectionStatus" TEXT NOT NULL DEFAULT 'unknown',
    "profile" TEXT,
    "ownerId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "telemetry_samples" (
    "id" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL,
    "watts" DOUBLE PRECISION NOT NULL,
    "voltageV" DOUBLE PRECISION,
    "currentA" DOUBLE PRECISION,
    "cumulativeKwh" DOUBLE PRECISION,
    "source" "DeviceSource" NOT NULL DEFAULT 'rest',
    "externalId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "telemetry_samples_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settings" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "tariffBrlPerKwh" DOUBLE PRECISION NOT NULL DEFAULT 0.92,
    "simulatorEnabled" BOOLEAN NOT NULL DEFAULT true,
    "simulatorIntervalSec" INTEGER NOT NULL DEFAULT 5,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "devices_externalId_idx" ON "devices"("externalId");

-- CreateIndex
CREATE INDEX "devices_source_idx" ON "devices"("source");

-- CreateIndex
CREATE INDEX "telemetry_samples_deviceId_timestamp_idx" ON "telemetry_samples"("deviceId", "timestamp");

-- CreateIndex
CREATE UNIQUE INDEX "telemetry_samples_deviceId_timestamp_source_key" ON "telemetry_samples"("deviceId", "timestamp", "source");

-- AddForeignKey
ALTER TABLE "devices" ADD CONSTRAINT "devices_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "telemetry_samples" ADD CONSTRAINT "telemetry_samples_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "devices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
