import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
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
const REFRESH_TTL_MS = 30 * 24 * 3600 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;

export interface SessionMeta {
  userAgent?: string;
  ip?: string;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger('EnergyIdentity');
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

  /** Access token + rotating refresh token (only the hash is stored). */
  async issueSession(user: SafeUser, meta: SessionMeta = {}) {
    const refreshToken = randomBytes(32).toString('base64url');
    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: sha256Hex(refreshToken),
        expiresAt: new Date(Date.now() + REFRESH_TTL_MS),
        userAgent: meta.userAgent?.slice(0, 300) ?? null,
        ip: meta.ip ?? null,
      },
    });
    return {
      user,
      accessToken: await this.sign(user),
      refreshToken,
    };
  }

  async refresh(refreshToken: string, meta: SessionMeta = {}) {
    const tokenHash = sha256Hex(refreshToken);
    const stored = await this.prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (!stored) throw new UnauthorizedException('Sessão inválida. Entre novamente.');
    if (stored.revokedAt) {
      // Reuse of a rotated token: kill the whole session family.
      await this.prisma.refreshToken.updateMany({
        where: { userId: stored.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      throw new UnauthorizedException('Sessão revogada. Entre novamente.');
    }
    if (stored.expiresAt.getTime() < Date.now()) {
      throw new UnauthorizedException('Sessão expirada. Entre novamente.');
    }
    await this.prisma.refreshToken.update({
      where: { id: stored.id },
      data: { revokedAt: new Date(), lastUsedAt: new Date() },
    });
    const user = await this.safeUser(stored.userId);
    return this.issueSession(user, meta);
  }

  async logout(userId: string, refreshToken?: string) {
    if (refreshToken) {
      await this.prisma.refreshToken.updateMany({
        where: { userId, tokenHash: sha256Hex(refreshToken), revokedAt: null },
        data: { revokedAt: new Date() },
      });
    } else {
      await this.prisma.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    return { loggedOut: true };
  }

  async listSessions(userId: string) {
    const rows = await this.prisma.refreshToken.findMany({
      where: { userId, revokedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true, userAgent: true, ip: true, expiresAt: true, createdAt: true, lastUsedAt: true },
    });
    return rows;
  }

  async revokeSession(userId: string, sessionId: string) {
    const { count } = await this.prisma.refreshToken.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (count === 0) throw new UnauthorizedException('Sessão não encontrada.');
    return { revoked: true };
  }

  /** Always answers the same way (no account enumeration). */
  async forgotPassword(emailRaw: string) {
    const email = this.normalizeEmail(emailRaw);
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (user) {
      const token = randomBytes(32).toString('base64url');
      await this.prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: sha256Hex(token),
          expiresAt: new Date(Date.now() + RESET_TTL_MS),
        },
      });
      // No mailer configured in this deployment: the token goes to the server
      // log for the operator. Configure SMTP to deliver it by e-mail.
      this.logger.warn(`reset de senha para ${email}: ${token} (envio por e-mail não configurado)`);
    }
    return { sent: true };
  }

  async resetPassword(token: string, newPassword: string) {
    const stored = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash: sha256Hex(token) },
    });
    if (!stored || stored.usedAt || stored.expiresAt.getTime() < Date.now()) {
      throw new UnauthorizedException('Link inválido ou expirado.');
    }
    await this.prisma.user.update({
      where: { id: stored.userId },
      data: { passwordHash: await hash(newPassword, 10) },
    });
    await this.prisma.passwordResetToken.update({
      where: { id: stored.id },
      data: { usedAt: new Date() },
    });
    await this.prisma.refreshToken.updateMany({
      where: { userId: stored.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { updated: true };
  }

  /** Google OIDC via id_token validation (requires GOOGLE_CLIENT_ID). */
  async googleLogin(idToken: string, meta: SessionMeta = {}) {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) {
      throw new HttpException(
        'Login com Google não configurado (defina GOOGLE_CLIENT_ID).',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
    let info: Record<string, unknown>;
    try {
      const res = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`,
      );
      if (!res.ok) throw new Error('bad token');
      info = (await res.json()) as Record<string, unknown>;
    } catch {
      throw new UnauthorizedException('Token do Google inválido.');
    }
    const sub = String(info.sub ?? '');
    const email = String(info.email ?? '').toLowerCase();
    const emailVerified = info.email_verified === true || info.email_verified === 'true';
    if (
      !sub || !email || !emailVerified ||
      info.aud !== clientId ||
      (info.iss !== 'https://accounts.google.com' && info.iss !== 'accounts.google.com')
    ) {
      throw new UnauthorizedException('Token do Google inválido ou não pertence a este app.');
    }
    let user = await this.prisma.user.findUnique({ where: { googleSub: sub } });
    if (!user) user = await this.prisma.user.findUnique({ where: { email } });
    if (user) {
      if (!user.googleSub) {
        await this.prisma.user.update({ where: { id: user.id }, data: { googleSub: sub, emailVerified: true } });
      }
    } else {
      const first = (await this.prisma.user.count()) === 0;
      user = await this.prisma.user.create({
        data: {
          email,
          name: info.name ? String(info.name) : null,
          googleSub: sub,
          emailVerified: true,
          passwordHash: null,
          role: first ? 'admin' : 'viewer',
        },
      });
    }
    const safe: SafeUser = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role as SafeUser['role'],
    };
    this.logger.log(`login Google: ${email}`);
    return this.issueSession(safe, meta);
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
  async register(dto: RegisterDto, meta: SessionMeta = {}) {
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
    return this.issueSession(safe, meta);
  }

  async login(dto: LoginDto, meta: SessionMeta = {}) {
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
    if (!user || !user.passwordHash || !(await compare(dto.password, user.passwordHash))) {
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
    this.logger.log(`login: ${email}`);
    return this.issueSession(safe, meta);
  }

  me(userId: string) {
    return this.safeUser(userId);
  }

  async changePassword(userId: string, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || !user.passwordHash || !(await compare(dto.currentPassword, user.passwordHash))) {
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
