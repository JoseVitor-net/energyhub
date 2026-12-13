import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { toContractSource } from './dto/device.dto.js';
import type { CreateDeviceDto, UpdateDeviceDto } from './dto/device.dto.js';

type DeviceRow = Awaited<ReturnType<PrismaService['device']['findMany']>>[number];

function serialize(device: DeviceRow) {
  return { ...device, source: toContractSource(device.source) };
}

@Injectable()
export class DevicesService {
  constructor(private readonly prisma: PrismaService) {}

  async list() {
    const rows = await this.prisma.device.findMany({ orderBy: { createdAt: 'asc' } });
    return rows.map(serialize);
  }

  async getById(id: string) {
    const device = await this.prisma.device.findUnique({ where: { id } });
    if (!device) throw new NotFoundException('Equipamento não encontrado.');
    return serialize(device);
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
}
