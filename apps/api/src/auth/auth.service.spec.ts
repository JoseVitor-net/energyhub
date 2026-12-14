import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AuthService } from './auth.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { JwtService } from '@nestjs/jwt';

function buildService(overrides: {
  count?: number;
  create?: (args: unknown) => unknown;
}) {
  const prisma = {
    user: {
      count: vi.fn().mockResolvedValue(overrides.count ?? 0),
      create: vi.fn(overrides.create),
    },
    refreshToken: {
      create: vi.fn().mockResolvedValue({ id: 'rt1' }),
    },
  };
  const jwt = { signAsync: vi.fn().mockResolvedValue('token-123') };
  return new AuthService(
    prisma as unknown as PrismaService,
    jwt as unknown as JwtService,
  );
}

describe('AuthService.register', () => {
  it('closes public registration once the panel already has accounts', async () => {
    const service = buildService({ count: 1 });
    await expect(
      service.register({ email: 'novo@energyhub.local', password: 'segredo123' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('creates the very first account as administrator', async () => {
    const service = buildService({
      count: 0,
      create: () => ({
        id: 'u1',
        email: 'admin@energyhub.local',
        name: 'Admin',
        role: 'admin',
      }),
    });
    const result = await service.register({
      email: 'ADMIN@energyhub.local',
      password: 'segredo123',
      name: 'Admin',
    });
    expect(result.user.role).toBe('admin');
    expect(result.accessToken).toBe('token-123');
    expect(result.refreshToken).toBeTypeOf('string');
    expect(result.refreshToken.length).toBeGreaterThan(20);
  });
});
