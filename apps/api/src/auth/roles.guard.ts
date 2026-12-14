import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service.js';
import { ROLES_KEY } from './roles.decorator.js';

export type UserRole = 'admin' | 'editor' | 'viewer';

export interface AuthenticatedUser {
  sub: string;
  email: string;
  name: string | null;
  role: UserRole;
  /** Set when authenticated with a per-device agent token. */
  agentDeviceId?: string;
  agentTokenId?: string;
}

/**
 * Reads the role straight from the database (so a permission change applies
 * immediately, without waiting for the 7-day token to expire) and blocks the
 * request unless the account profile is allowed on the route.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<Request & { user?: AuthenticatedUser }>();

    const payload = request.user;
    if (!payload?.sub) {
      throw new UnauthorizedException('Token ausente.');
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: { id: true, email: true, name: true, role: true },
    });
    if (!user) {
      throw new UnauthorizedException('Conta não encontrada. Entre novamente.');
    }

    request.user = {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role as UserRole,
      agentDeviceId: payload.agentDeviceId,
      agentTokenId: payload.agentTokenId,
    };

    const required = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (required?.length && !required.includes(user.role as UserRole)) {
      throw new ForbiddenException(
        'Seu perfil não tem permissão para esta ação.',
      );
    }
    return true;
  }
}
