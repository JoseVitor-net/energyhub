import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service.js';
import { sha256Hex } from './token-hash.js';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request & { user?: unknown }>();
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Token ausente.');
    }
    const token = header.slice(7);
    try {
      request.user = await this.jwt.verifyAsync(token);
      return true;
    } catch {
      // Fallback: per-installation agent token (scoped to one device).
      const agent = await this.prisma.agentToken.findUnique({
        where: { tokenHash: sha256Hex(token) },
        include: { user: { select: { email: true } } },
      });
      if (!agent || agent.revokedAt) {
        throw new UnauthorizedException('Token inválido ou expirado.');
      }
      void this.prisma.agentToken.update({
        where: { id: agent.id },
        data: { lastUsedAt: new Date() },
      });
      request.user = {
        sub: agent.userId,
        email: agent.user.email,
        agentDeviceId: agent.deviceId,
        agentTokenId: agent.id,
      };
      return true;
    }
  }
}
