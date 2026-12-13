import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaService } from '../prisma/prisma.service.js';
import { createStoredZip } from './agent-zip.js';
import { toContractSource } from './dto/device.dto.js';
import type { CreateDeviceDto, UpdateDeviceDto } from './dto/device.dto.js';

type DeviceRow = Awaited<ReturnType<PrismaService['device']['findMany']>>[number];

/** No fresh sample for this long => offline (senders publish every 5–30s). */
export const OFFLINE_AFTER_MS = 120 * 1000;

/**
 * Status is derived from the newest sample we hold: recent => online,
 * stale => offline (it stopped reporting: killed, unplugged, no network),
 * never sampled => the stored value.
 */
function serialize(device: DeviceRow, lastSeenAt?: Date | null) {
  const connectionStatus = lastSeenAt
    ? Date.now() - lastSeenAt.getTime() <= OFFLINE_AFTER_MS
      ? 'online'
      : 'offline'
    : device.connectionStatus;
  return { ...device, source: toContractSource(device.source), connectionStatus };
}

@Injectable()
export class DevicesService {
  constructor(private readonly prisma: PrismaService) {}

  async list() {
    const rows = await this.prisma.device.findMany({ orderBy: { createdAt: 'asc' } });
    const lastSeen = await this.prisma.telemetrySample.groupBy({
      by: ['deviceId'],
      _max: { timestamp: true },
    });
    const byDevice = new Map(lastSeen.map(r => [r.deviceId, r._max.timestamp]));
    return rows.map(device => serialize(device, byDevice.get(device.id) ?? null));
  }

  async getById(id: string) {
    const device = await this.prisma.device.findUnique({ where: { id } });
    if (!device) throw new NotFoundException('Equipamento não encontrado.');
    const latest = await this.prisma.telemetrySample.findFirst({
      where: { deviceId: id },
      orderBy: { timestamp: 'desc' },
      select: { timestamp: true },
    });
    return serialize(device, latest?.timestamp ?? null);
  }

  async getByExternalId(externalId: string) {
    return this.prisma.device.findFirst({ where: { externalId } });
  }

  async create(dto: CreateDeviceDto) {
    const device = await this.prisma.device.create({
      data: {
        name: dto.name,
        manufacturer: dto.manufacturer ?? '',
        model: dto.model ?? '',
        category: dto.category ?? 'Outros',
        subtype: dto.subtype ?? null,
        externalId: dto.externalId,
        protocol: dto.protocol ?? 'Manual',
        source: dto.source,
        profile: dto.profile ?? null,
      },
    });
    return serialize(device);
  }

  async update(id: string, dto: UpdateDeviceDto) {
    await this.getById(id);
    const device = await this.prisma.device.update({ where: { id }, data: dto });
    return serialize(device);
  }

  async remove(id: string) {
    await this.getById(id);
    await this.prisma.device.delete({ where: { id } });
    return { deleted: true, id };
  }

  /**
   * Per-device Windows agent package: EnergyHubAgent.exe + a seed config
   * (server URL + this device's identity) + a short README. The user only
   * logs in with an editor account — the agent then reports as this device.
   */
  async buildAgentPackage(id: string, apiUrlRaw: string): Promise<{ filename: string; data: Buffer }> {
    const device = await this.prisma.device.findUnique({ where: { id } });
    if (!device) throw new NotFoundException('Equipamento não encontrado.');

    let apiUrl: string;
    try {
      const url = new URL(apiUrlRaw);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
      apiUrl = url.origin;
    } catch {
      throw new BadRequestException('Informe a URL pública do painel (apiUrl) para gerar o pacote.');
    }

    const exePath = await resolveAgentExePath();
    if (!exePath) {
      throw new ServiceUnavailableException(
        'EnergyHubAgent.exe não encontrado no servidor (defina AGENT_EXE_PATH).',
      );
    }
    const exe = await readFile(exePath);

    const seed = {
      apiUrl,
      deviceId: device.id,
      externalId: device.externalId,
      deviceName: device.name,
      deviceType: device.subtype === 'notebook' ? 'notebook' : 'desktop',
    };

    const readme = [
      'EnergyHub Agent — pacote configurado para este dispositivo',
      '===========================================================',
      '',
      `Equipamento: ${device.name}`,
      `Identificador: ${device.externalId}`,
      `Servidor:    ${apiUrl}`,
      '',
      'Como usar:',
      '1. Extraia este ZIP numa pasta (ex.: C:\\EnergyHub).',
      '2. Abra o EnergyHubAgent.exe.',
      '3. Entre com o e-mail e a senha da sua conta (perfil Editor ou Administrador).',
      '4. Toque em CONECTAR E INICIAR. Na primeira vez ele pergunta se pode',
      '   instalar para iniciar com o Windows e rodar em segundo plano',
      '   (ele fica no canto da barra, junto ao relógio — clique para reabrir).',
      '',
      'O consumo atual aparece no próprio programa e no painel em tempo real.',
      'No notebook, a telemetria só é enviada com o cabo da tomada conectado:',
      'na bateria, nada é contado (sem consumo da rede).',
      '',
    ].join('\n');

    const data = createStoredZip([
      { name: 'EnergyHubAgent.exe', data: exe },
      { name: 'energyhub.seed.json', data: Buffer.from(JSON.stringify(seed, null, 2) + '\n', 'utf8') },
      { name: 'LEIA-ME.txt', data: Buffer.from(readme, 'utf8') },
    ]);

    const safeId = (device.externalId || device.id).replace(/[^\w-]+/g, '-');
    return { filename: `EnergyHubAgent-${safeId}.zip`, data };
  }
}

async function resolveAgentExePath(): Promise<string | null> {
  const candidates = [
    process.env.AGENT_EXE_PATH,
    '/agent-dist/EnergyHubAgent.exe',
    join(import.meta.dirname, '../../../web/public/agent/EnergyHubAgent.exe'),
    join(process.cwd(), 'apps/web/public/agent/EnergyHubAgent.exe'),
    join(process.cwd(), '../web/public/agent/EnergyHubAgent.exe'),
  ].filter((p): p is string => Boolean(p));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}
