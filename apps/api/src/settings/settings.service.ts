import { Injectable } from '@nestjs/common';
import { IsBoolean, IsNumber, IsOptional, Max, Min } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service.js';

export class UpdateSettingsDto {
  @IsOptional()
  @IsNumber()
  @Min(0.01)
  @Max(20)
  tariffBrlPerKwh?: number;

  @IsOptional()
  @IsBoolean()
  simulatorEnabled?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(3600)
  simulatorIntervalSec?: number;
}

@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  get() {
    return this.prisma.setting.upsert({
      where: { id: 'singleton' },
      create: { id: 'singleton' },
      update: {},
    });
  }

  async update(dto: UpdateSettingsDto) {
    await this.get();
    return this.prisma.setting.update({ where: { id: 'singleton' }, data: dto });
  }
}
