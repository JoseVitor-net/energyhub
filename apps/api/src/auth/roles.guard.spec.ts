import { ForbiddenException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard.js';
import type { PrismaService } from '../prisma/prisma.service.js';

function contextFor(user: { sub: string; email: string }) {
  const request = { user };
  return {
    request,
    ctx: {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => undefined,
      getClass: () => undefined,
    } as unknown as ExecutionContext,
  };
}

function buildGuard(role: 'admin' | 'editor' | 'viewer', required?: string[]) {
  const reflector = {
    getAllAndOverride: vi.fn().mockReturnValue(required),
  };
  const prisma = {
    user: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'u1',
        email: 'pessoa@energyhub.local',
        name: 'Pessoa',
        role,
      }),
    },
  };
  return {
    guard: new RolesGuard(
      reflector as unknown as Reflector,
      prisma as unknown as PrismaService,
    ),
    request: contextFor({ sub: 'u1', email: 'pessoa@energyhub.local' }),
  };
}

describe('RolesGuard', () => {
  it('blocks a viewer from an admin-only route', async () => {
    const { guard, request } = buildGuard('viewer', ['admin']);
    await expect(guard.canActivate(request.ctx)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('allows an editor on an editor route and exposes the fresh role', async () => {
    const { guard, request } = buildGuard('editor', ['admin', 'editor']);
    await expect(guard.canActivate(request.ctx)).resolves.toBe(true);
    expect(request.request.user).toMatchObject({ sub: 'u1', role: 'editor' });
  });
});
