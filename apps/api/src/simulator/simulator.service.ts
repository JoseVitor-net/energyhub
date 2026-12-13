import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { TelemetryService } from '../telemetry/telemetry.service.js';
import { DeviceSource } from '../generated/prisma/enums.js';
import { SEED_DEVICES, wattsAt } from './profiles.js';

const HISTORY_DAYS = 30;

/**
 * Demo telemetry simulator. Seeds the same SIM-xxx devices the web UI ships
 * with, backfills hourly history, then ticks live samples through the normal
 * telemetry ingest path (so dashboards see it exactly like a connector).
 * Disable with SIMULATOR_ENABLED=false.
 */
@Injectable()
export class SimulatorService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SimulatorService.name);
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly telemetry: TelemetryService,
  ) {}

  private get enabled(): boolean {
    return process.env.SIMULATOR_ENABLED !== 'false';
  }

  private get intervalMs(): number {
    const sec = Number(process.env.SIMULATOR_INTERVAL_SEC ?? 5);
    return (Number.isFinite(sec) && sec > 0 ? sec : 5) * 1000;
  }

  async onModuleInit(): Promise<void> {
    if (!this.enabled) return;
    try {
      await this.seed();
      this.timer = setInterval(() => {
        void this.tick().catch((err: unknown) =>
          this.logger.warn(`simulator tick failed: ${String(err)}`),
        );
      }, this.intervalMs);
      this.timer.unref?.();
    } catch (err) {
      this.logger.warn(`simulator seed skipped: ${String(err)}`);
    }
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async seed(): Promise<void> {
    for (const [i, spec] of SEED_DEVICES.entries()) {
      const externalId = `SIM-${String(i + 1).padStart(3, '0')}`;
      const existing = await this.prisma.device.findFirst({
        where: { externalId, source: DeviceSource.SIMULATOR },
      });
      if (!existing) {
        await this.prisma.device.create({
          data: {
            name: spec.name,
            manufacturer: spec.manufacturer,
            model: spec.model,
            category: spec.category,
            externalId,
            protocol: 'Simulador',
            source: DeviceSource.SIMULATOR,
            connectionStatus: spec.online ? 'online' : 'offline',
            profile: spec.profile,
          },
        });
      }
    }

    const sampleCount = await this.prisma.telemetrySample.count({
      where: { source: DeviceSource.SIMULATOR },
    });
    if (sampleCount > 0) return;

    const devices = await this.prisma.device.findMany({
      where: { source: DeviceSource.SIMULATOR },
    });
    const now = new Date();
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - HISTORY_DAYS);

    const rows: Array<{
      deviceId: string;
      timestamp: Date;
      watts: number;
      voltageV: number;
      currentA: number;
      source: typeof DeviceSource.SIMULATOR;
      externalId: string;
    }> = [];

    for (const device of devices) {
      const offlineSince = new Date(now.getTime() - 2 * 24 * 3600 * 1000);
      for (let t = start.getTime(); t <= now.getTime(); t += 3_600_000) {
        const at = new Date(t);
        if (device.connectionStatus === 'offline' && at > offlineSince) continue;
        const watts = Math.max(0, Math.round(wattsAt(device.profile ?? '', device.externalId, at) * 10) / 10);
        const voltageV = 220 + (watts % 7) - 3;
        rows.push({
          deviceId: device.id,
          timestamp: at,
          watts,
          voltageV,
          currentA: watts > 1 ? Math.round((watts / voltageV) * 100) / 100 : 0,
          source: DeviceSource.SIMULATOR,
          externalId: device.externalId,
        });
      }
    }

    for (let i = 0; i < rows.length; i += 500) {
      await this.prisma.telemetrySample.createMany({
        data: rows.slice(i, i + 500),
        skipDuplicates: true,
      });
    }
    this.logger.log(`simulator seeded ${rows.length} historical samples`);
  }

  private async tick(): Promise<void> {
    const setting = await this.prisma.setting.findUnique({ where: { id: 'singleton' } });
    if (setting && !setting.simulatorEnabled) return;
    const devices = await this.prisma.device.findMany({
      where: { source: DeviceSource.SIMULATOR, connectionStatus: 'online' },
    });
    const now = new Date();
    for (const device of devices) {
      const watts = Math.max(
        0,
        Math.round(wattsAt(device.profile ?? '', device.externalId, now) * 10) / 10,
      );
      const voltageV = 220;
      await this.telemetry.ingest({
        deviceId: device.id,
        timestamp: now.toISOString(),
        watts,
        voltageV,
        currentA: watts > 1 ? Math.round((watts / voltageV) * 100) / 100 : 0,
        source: DeviceSource.SIMULATOR,
      });
    }
  }
}
