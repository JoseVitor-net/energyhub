import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { TelemetryGateway } from '../gateway/telemetry.gateway.js';
import { DeviceSource } from '../generated/prisma/enums.js';
import { integrateKwh } from './energy.js';
import type { IngestTelemetryDto } from './dto/ingest.dto.js';

function toContractSource(source: string): string {
  if (source === 'WINDOWS_AGENT') return 'windows-agent';
  if (source === 'windows_agent') return 'windows-agent';
  return source.toLowerCase();
}

@Injectable()
export class TelemetryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: TelemetryGateway,
  ) {}

  /**
   * Idempotent ingest: a repeated (device, timestamp, source) returns the
   * existing row instead of duplicating the measurement.
   */
  async ingest(dto: IngestTelemetryDto, agentDeviceId?: string) {
    const device = dto.deviceId
      ? await this.prisma.device.findUnique({ where: { id: dto.deviceId } })
      : dto.deviceExternalId
        ? await this.prisma.device.findFirst({ where: { externalId: dto.deviceExternalId } })
        : null;
    if (!device) throw new NotFoundException('Equipamento não encontrado para a telemetria.');
    // Agent tokens are scoped to a single installation/device.
    if (agentDeviceId && device.id !== agentDeviceId) {
      throw new ForbiddenException('Este token de agente só pode enviar para o próprio equipamento.');
    }

    const timestamp = new Date(dto.timestamp);
    const source = dto.source ?? DeviceSource.REST;

    // Offline-queue idempotency: same clientSampleId => same measurement,
    // even if a retry regenerated the timestamp.
    if (dto.clientSampleId) {
      const byClientId = await this.prisma.telemetrySample.findUnique({
        where: { clientSampleId: dto.clientSampleId },
      });
      if (byClientId) {
        return {
          sample: { ...byClientId, source: toContractSource(String(byClientId.source)) },
          duplicated: true,
        };
      }
    }

    const existing = await this.prisma.telemetrySample.findUnique({
      where: {
        deviceId_timestamp_source: { deviceId: device.id, timestamp, source },
      },
    });
    if (existing) {
      return {
        sample: { ...existing, source: toContractSource(String(existing.source)) },
        duplicated: true,
      };
    }

    const sample = await this.prisma.telemetrySample.create({
      data: {
        deviceId: device.id,
        timestamp,
        watts: dto.watts,
        voltageV: dto.voltageV ?? null,
        currentA: dto.currentA ?? null,
        cumulativeKwh: dto.cumulativeKwh ?? null,
        source,
        externalId: dto.externalId ?? device.externalId,
        clientSampleId: dto.clientSampleId ?? null,
        estimated: dto.estimated ?? false,
        batteryPct: dto.batteryPct ?? null,
        powerState: dto.powerState ?? null,
      },
    });

    // Fresh telemetry means the device is communicating right now (even an AC
    // in standby still reports its Wi-Fi draw) — never leave it "unknown".
    if (device.connectionStatus !== 'online') {
      await this.prisma.device.update({
        where: { id: device.id },
        data: { connectionStatus: 'online' },
      });
    }

    this.gateway.emitTelemetry({
      deviceId: device.id,
      deviceExternalId: device.externalId,
      timestamp: sample.timestamp.toISOString(),
      watts: sample.watts,
      voltageV: sample.voltageV,
      currentA: sample.currentA,
      cumulativeKwh: sample.cumulativeKwh,
      source: toContractSource(String(sample.source)),
      externalId: sample.externalId,
      clientSampleId: sample.clientSampleId,
      estimated: sample.estimated,
      batteryPct: sample.batteryPct,
      powerState: sample.powerState,
    });

    return {
      sample: { ...sample, source: toContractSource(String(sample.source)) },
      duplicated: false,
    };
  }

  async list(deviceId: string | undefined, limit = 200) {
    const rows = await this.prisma.telemetrySample.findMany({
      where: deviceId ? { deviceId } : undefined,
      orderBy: { timestamp: 'desc' },
      take: Math.min(Math.max(limit, 1), 1000),
    });
    return rows.map(s => ({ ...s, source: toContractSource(String(s.source)) }));
  }

  async summary(deviceId: string | undefined, fromIso?: string, toIso?: string) {
    const to = toIso ? new Date(toIso) : new Date();
    const from = fromIso ? new Date(fromIso) : new Date(to.getTime() - 24 * 3600 * 1000);
    const setting = await this.prisma.setting.upsert({
      where: { id: 'singleton' },
      create: { id: 'singleton' },
      update: {},
    });
    const samples = await this.prisma.telemetrySample.findMany({
      where: {
        timestamp: { gte: from, lte: to },
        ...(deviceId ? { deviceId } : {}),
      },
      orderBy: { timestamp: 'asc' },
    });

    if (!deviceId) {
      const byDevice = new Map<string, typeof samples>();
      for (const s of samples) {
        const list = byDevice.get(s.deviceId) ?? [];
        list.push(s);
        byDevice.set(s.deviceId, list);
      }
      let totalKwh = 0;
      for (const list of byDevice.values()) totalKwh += integrateKwh(list, from, to);
      return {
        from: from.toISOString(),
        to: to.toISOString(),
        kwh: totalKwh,
        costBrl: totalKwh * setting.tariffBrlPerKwh,
        sampleCount: samples.length,
      };
    }

    const kwh = integrateKwh(samples, from, to);
    return {
      deviceId,
      from: from.toISOString(),
      to: to.toISOString(),
      kwh,
      costBrl: kwh * setting.tariffBrlPerKwh,
      sampleCount: samples.length,
    };
  }
}
