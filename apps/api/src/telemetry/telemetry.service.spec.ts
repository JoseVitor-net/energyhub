import { describe, expect, it, vi } from 'vitest';
import { TelemetryService } from './telemetry.service.js';

function makeService(existingSample: object | null) {
  const sample = {
    id: 'sample-1',
    deviceId: 'dev-1',
    timestamp: new Date('2026-01-01T12:00:00.000Z'),
    watts: 450,
    voltageV: 220,
    currentA: 2.05,
    cumulativeKwh: null,
    source: 'manual',
    externalId: 'DEV-1',
  };
  const prisma = {
    device: {
      findUnique: vi.fn().mockResolvedValue({ id: 'dev-1', externalId: 'DEV-1', connectionStatus: 'unknown' }),
      findFirst: vi.fn(),
      update: vi.fn().mockResolvedValue({ id: 'dev-1', connectionStatus: 'online' }),
    },
    telemetrySample: {
      findUnique: vi.fn().mockResolvedValue(existingSample),
      create: vi.fn().mockResolvedValue(sample),
    },
  };
  const gateway = { emitTelemetry: vi.fn() };
  const service = new TelemetryService(prisma as never, gateway as never);
  return { service, prisma, gateway, sample };
}

describe('TelemetryService.ingest', () => {
  const dto = {
    deviceId: 'dev-1',
    timestamp: '2026-01-01T12:00:00.000Z',
    watts: 450,
    source: 'manual' as never,
  };

  it('creates and broadcasts a new sample', async () => {
    const { service, gateway } = makeService(null);
    const result = await service.ingest(dto);
    expect(result.duplicated).toBe(false);
    expect(gateway.emitTelemetry).toHaveBeenCalledOnce();
  });

  it('marks the device online when fresh telemetry arrives', async () => {
    const { service, prisma } = makeService(null);
    await service.ingest(dto);
    expect(prisma.device.update).toHaveBeenCalledWith({
      where: { id: 'dev-1' },
      data: { connectionStatus: 'online' },
    });
  });

  it('dedupes offline-queue retries by clientSampleId', async () => {
    const { service, prisma } = makeService({ id: 'sample-1', watts: 450, source: 'manual' });
    const result = await service.ingest({ ...dto, clientSampleId: 'agent-uuid-1' });
    expect(result.duplicated).toBe(true);
    expect(prisma.telemetrySample.create).not.toHaveBeenCalled();
  });

  it('persists sync metadata (estimated/battery/powerState/clientSampleId)', async () => {
    const { service, prisma } = makeService(null);
    await service.ingest({
      ...dto,
      clientSampleId: 'agent-uuid-2',
      estimated: true,
      batteryPct: 82,
      powerState: 'ac_charging',
    });
    expect(prisma.telemetrySample.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        clientSampleId: 'agent-uuid-2',
        estimated: true,
        batteryPct: 82,
        powerState: 'ac_charging',
      }),
    });
  });

  it('is idempotent: a duplicate (device, timestamp, source) returns the existing sample', async () => {
    const existing = { id: 'sample-1', watts: 450 };
    const { service, prisma, gateway } = makeService(existing);
    const result = await service.ingest(dto);
    expect(result.duplicated).toBe(true);
    expect(prisma.telemetrySample.create).not.toHaveBeenCalled();
    expect(gateway.emitTelemetry).not.toHaveBeenCalled();
  });
});
