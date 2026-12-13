import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { compare, hash } from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service.js';
import type {
  ChangePasswordDto,
  LoginDto,
  RegisterDto,
} from './dto/auth.dto.js';

export interface SafeUser {
  id: string;
  email: string;
  name: string | null;
  role: 'admin' | 'editor' | 'viewer';
}

const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_FAILURES = 8;

@Injectable()
export class AuthService {
  /** In-memory brute-force brake per e-mail (the API runs on a single node). */
  private readonly failures = new Map<
    string,
    { count: number; firstAt: number }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  private sign(user: SafeUser) {
    return this.jwt.signAsync({ sub: user.id, email: user.email });
  }

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  private async safeUser(id: string): Promise<SafeUser> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, name: true, role: true },
    });
    if (!user) {
      throw new UnauthorizedException('Conta não encontrada. Entre novamente.');
    }
    return user as SafeUser;
  }

  /** True while there is no account yet — the first one becomes the admin. */
  async status() {
    const hasUsers = (await this.prisma.user.count()) > 0;
    return { hasUsers, selfRegistration: !hasUsers };
  }

  /**
   * Public registration only exists to create the very first administrator.
   * After that, accounts are created by an admin in the panel.
   */
  async register(dto: RegisterDto) {
    const existingUsers = await this.prisma.user.count();
    if (existingUsers > 0) {
      throw new ForbiddenException(
        'O sistema já está configurado. Peça ao administrador para criar sua conta.',
      );
    }
    const email = this.normalizeEmail(dto.email);
    const user = await this.prisma.user.create({
      data: {
        email,
        name: dto.name?.trim() || null,
        passwordHash: await hash(dto.password, 10),
        role: 'admin',
      },
      select: { id: true, email: true, name: true, role: true },
    });
    const safe = user as SafeUser;
    return { user: safe, accessToken: await this.sign(safe) };
  }

  async login(dto: LoginDto) {
    const email = this.normalizeEmail(dto.email);
    const now = Date.now();
    const attempts = this.failures.get(email);
    if (
      attempts &&
      now - attempts.firstAt < LOGIN_WINDOW_MS &&
      attempts.count >= LOGIN_MAX_FAILURES
    ) {
      throw new HttpException(
        'Muitas tentativas. Aguarde alguns minutos e tente de novo.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || !(await compare(dto.password, user.passwordHash))) {
      if (!attempts || now - attempts.firstAt >= LOGIN_WINDOW_MS) {
        this.failures.set(email, { count: 1, firstAt: now });
      } else {
        attempts.count += 1;
      }
      throw new UnauthorizedException('E-mail ou senha inválidos.');
    }

    this.failures.delete(email);
    const safe: SafeUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role as SafeUser['role'],
    };
    return { user: safe, accessToken: await this.sign(safe) };
  }

  me(userId: string) {
    return this.safeUser(userId);
  }

  async changePassword(userId: string, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || !(await compare(dto.currentPassword, user.passwordHash))) {
      throw new UnauthorizedException('Senha atual incorreta.');
    }
    if (dto.currentPassword === dto.newPassword) {
      throw new ConflictException('A nova senha precisa ser diferente da atual.');
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await hash(dto.newPassword, 10) },
    });
    return { updated: true };
  }
}
