import {
  BadRequestException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthService, type SafeUser, type SessionMeta } from './auth.service.js';

interface ChallengeEntry {
  value: string;
  userId?: string;
  expiresAt: number;
}

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

/**
 * WebAuthn/FIDO2 passkeys (platform authenticators: Windows Hello, Android
 * BiometricPrompt-backed credentials, security keys). Server-side only; the
 * client proves possession with a cryptographic signature — no biometric
 * data ever leaves the device authenticator.
 */
@Injectable()
export class PasskeysService {
  private readonly logger = new Logger('Passkeys');
  private readonly regChallenges = new Map<string, ChallengeEntry>();
  private readonly authChallenges = new Map<string, ChallengeEntry>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
  ) {}

  private rpId(origin: string): string {
    return process.env.WEBAUTHN_RP_ID || new URL(origin).hostname;
  }

  async registrationOptions(userId: string, origin: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('Conta não encontrada.');
    const existing = await this.prisma.webAuthnCredential.findMany({ where: { userId } });
    const options = await generateRegistrationOptions({
      rpName: 'EnergyHub',
      rpID: this.rpId(origin),
      userName: user.email,
      userID: new TextEncoder().encode(user.id),
      attestationType: 'none',
      excludeCredentials: existing.map(c => ({
        id: c.credentialId,
        transports: c.transports ? (JSON.parse(c.transports) as string[]) : undefined,
      })),
    });
    this.regChallenges.set(userId, {
      value: options.challenge,
      userId,
      expiresAt: Date.now() + CHALLENGE_TTL_MS,
    });
    return options;
  }

  async verifyRegistration(
    userId: string,
    origin: string,
    response: RegistrationResponseJSON,
    name?: string,
  ) {
    const expected = this.regChallenges.get(userId);
    if (!expected || expected.expiresAt < Date.now()) {
      throw new BadRequestException('Desafio expirado. Tente de novo.');
    }
    this.regChallenges.delete(userId);
    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge: expected.value,
      expectedOrigin: origin,
      expectedRPID: this.rpId(origin),
    });
    if (!verification.verified || !verification.registrationInfo) {
      throw new UnauthorizedException('Não consegui validar a passkey.');
    }
    const { credential } = verification.registrationInfo;
    await this.prisma.webAuthnCredential.create({
      data: {
        userId,
        credentialId: credential.id,
        publicKey: Buffer.from(credential.publicKey).toString('base64url'),
        counter: BigInt(credential.counter),
        transports: credential.transports ? JSON.stringify(credential.transports) : null,
        name: name ?? null,
      },
    });
    this.logger.log(`passkey registrada para ${userId}`);
    return { registered: true };
  }

  async listCredentials(userId: string) {
    return this.prisma.webAuthnCredential.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, createdAt: true, lastUsedAt: true },
    });
  }

  async removeCredential(userId: string, credentialRowId: string) {
    const { count } = await this.prisma.webAuthnCredential.deleteMany({
      where: { id: credentialRowId, userId },
    });
    if (count === 0) throw new UnauthorizedException('Passkey não encontrada.');
    return { removed: true };
  }

  async authenticationOptions(origin: string) {
    const options = await generateAuthenticationOptions({ rpID: this.rpId(origin) });
    this.authChallenges.set(options.challenge, {
      value: options.challenge,
      expiresAt: Date.now() + CHALLENGE_TTL_MS,
    });
    return options;
  }

  async verifyAuthentication(
    origin: string,
    response: AuthenticationResponseJSON,
    meta: SessionMeta = {},
  ) {
    // Challenge lookup: the stored challenge is the one we issued last for
    // this RP; authentication responses don't echo it back, so we keep a
    // single active challenge per RP (single-node deployment).
    const entry = [...this.authChallenges.values()].find(c => c.expiresAt >= Date.now());
    if (!entry) throw new BadRequestException('Desafio expirado. Tente de novo.');
    for (const [key, c] of this.authChallenges) {
      if (c === entry) this.authChallenges.delete(key);
    }
    const credential = await this.prisma.webAuthnCredential.findUnique({
      where: { credentialId: response.id },
      include: { user: true },
    });
    if (!credential) throw new UnauthorizedException('Passkey não reconhecida.');
    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: entry.value,
      expectedOrigin: origin,
      expectedRPID: this.rpId(origin),
      credential: {
        id: credential.credentialId,
        publicKey: new Uint8Array(Buffer.from(credential.publicKey, 'base64url')),
        counter: Number(credential.counter),
        transports: credential.transports
          ? (JSON.parse(credential.transports) as string[])
          : undefined,
      },
    });
    if (!verification.verified) {
      throw new UnauthorizedException('Não consegui validar a passkey.');
    }
    await this.prisma.webAuthnCredential.update({
      where: { id: credential.id },
      data: { counter: BigInt(verification.authenticationInfo.newCounter), lastUsedAt: new Date() },
    });
    const safe: SafeUser = {
      id: credential.user.id,
      email: credential.user.email,
      name: credential.user.name,
      role: credential.user.role as SafeUser['role'],
    };
    this.logger.log(`login por passkey: ${safe.email}`);
    return this.auth.issueSession(safe, meta);
  }
}
