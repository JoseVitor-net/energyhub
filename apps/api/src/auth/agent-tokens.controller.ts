import { randomBytes } from 'node:crypto';
import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { IsOptional, IsString } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { RolesGuard, type AuthenticatedUser } from '../auth/roles.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { CurrentUser } from '../auth/current-user.decorator.js';

import { sha256Hex } from './token-hash.js';

class CreateAgentTokenDto {
  @IsOptional()
  @IsString()
  label?: string;
}

/**
 * Per-installation agent credentials. Each token is scoped to ONE device and
 * issued by an editor/admin user; the plaintext is shown once (only the hash
 * is stored). Agents must not share personal passwords anymore.
 */
@Controller()
export class AgentTokensController {
  constructor(private readonly prisma: PrismaService) {}

  @Post('devices/:id/agent-tokens')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'editor')
  async create(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') deviceId: string,
    @Body() dto: CreateAgentTokenDto,
  ) {
    const device = await this.prisma.device.findUnique({ where: { id: deviceId } });
    if (!device) throw new NotFoundException('Equipamento não encontrado.');
    const token = `eh_agent_${randomBytes(32).toString('hex')}`;
    const record = await this.prisma.agentToken.create({
      data: {
        deviceId,
        userId: user.sub,
        tokenHash: sha256Hex(token),
        label: dto?.label?.trim() || null,
      },
      select: { id: true, deviceId: true, label: true, createdAt: true },
    });
    return { ...record, token };
  }

  @Get('devices/:id/agent-tokens')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'editor')
  list(@Param('id') deviceId: string) {
    return this.prisma.agentToken.findMany({
      where: { deviceId, revokedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true, label: true, lastUsedAt: true, createdAt: true },
    });
  }

  @Delete('agent-tokens/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'editor')
  async revoke(@Param('id') id: string) {
    const { count } = await this.prisma.agentToken.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (count === 0) throw new NotFoundException('Token não encontrado.');
    return { revoked: true };
  }
}
