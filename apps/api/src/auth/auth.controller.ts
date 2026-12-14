import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { AuthService, type SessionMeta } from './auth.service.js';
import { PasskeysService } from './passkeys.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { CurrentUser } from './current-user.decorator.js';
import { RolesGuard, type AuthenticatedUser } from './roles.guard.js';
import {
  ChangePasswordDto,
  ForgotPasswordDto,
  GoogleLoginDto,
  LoginDto,
  RefreshDto,
  RegisterDto,
  ResetPasswordDto,
} from './dto/auth.dto.js';

function metaOf(req: Request): SessionMeta {
  return {
    userAgent: req.headers['user-agent'],
    ip: req.ip ?? req.headers['x-forwarded-for']?.toString().split(',')[0]?.trim(),
  };
}

function originOf(req: Request): string {
  const origin = req.headers.origin;
  if (origin) return origin;
  const proto = req.headers['x-forwarded-proto']?.toString() ?? 'http';
  const host = req.headers['x-forwarded-host']?.toString() ?? req.headers.host ?? 'localhost';
  return `${proto}://${host}`;
}

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly passkeys: PasskeysService,
  ) {}

  @Get('status')
  status() {
    return this.auth.status();
  }

  @Post('register')
  register(@Body() dto: RegisterDto, @Req() req: Request) {
    return this.auth.register(dto, metaOf(req));
  }

  @Post('login')
  login(@Body() dto: LoginDto, @Req() req: Request) {
    return this.auth.login(dto, metaOf(req));
  }

  @Post('google')
  google(@Body() dto: GoogleLoginDto, @Req() req: Request) {
    return this.auth.googleLogin(dto.idToken, metaOf(req));
  }

  @Post('refresh')
  refresh(@Body() dto: RefreshDto, @Req() req: Request) {
    return this.auth.refresh(dto.refreshToken, metaOf(req));
  }

  @Post('forgot-password')
  forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.auth.forgotPassword(dto.email);
  }

  @Post('reset-password')
  resetPassword(@Body() dto: ResetPasswordDto) {
    return this.auth.resetPassword(dto.token, dto.newPassword);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard, RolesGuard)
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.me(user.sub);
  }

  @Patch('me/password')
  @UseGuards(JwtAuthGuard, RolesGuard)
  changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ChangePasswordDto,
  ) {
    return this.auth.changePassword(user.sub, dto);
  }

  @Post('logout')
  @UseGuards(JwtAuthGuard, RolesGuard)
  logout(@CurrentUser() user: AuthenticatedUser, @Body() dto: RefreshDto) {
    return this.auth.logout(user.sub, dto?.refreshToken);
  }

  @Get('sessions')
  @UseGuards(JwtAuthGuard, RolesGuard)
  sessions(@CurrentUser() user: AuthenticatedUser) {
    return this.auth.listSessions(user.sub);
  }

  @Delete('sessions/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  revokeSession(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.auth.revokeSession(user.sub, id);
  }

  // -- Passkeys (WebAuthn) -------------------------------------------------

  @Post('passkeys/register/options')
  @UseGuards(JwtAuthGuard, RolesGuard)
  passkeyRegisterOptions(@CurrentUser() user: AuthenticatedUser, @Req() req: Request) {
    return this.passkeys.registrationOptions(user.sub, originOf(req));
  }

  @Post('passkeys/register/verify')
  @UseGuards(JwtAuthGuard, RolesGuard)
  passkeyRegisterVerify(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
    @Body() body: { response: RegistrationResponseJSON; name?: string },
  ) {
    return this.passkeys.verifyRegistration(user.sub, originOf(req), body.response, body.name);
  }

  @Get('passkeys')
  @UseGuards(JwtAuthGuard, RolesGuard)
  listPasskeys(@CurrentUser() user: AuthenticatedUser) {
    return this.passkeys.listCredentials(user.sub);
  }

  @Delete('passkeys/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  removePasskey(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.passkeys.removeCredential(user.sub, id);
  }

  @Post('passkeys/auth/options')
  passkeyAuthOptions(@Req() req: Request) {
    return this.passkeys.authenticationOptions(originOf(req));
  }

  @Post('passkeys/auth/verify')
  passkeyAuthVerify(
    @Req() req: Request,
    @Body() body: { response: AuthenticationResponseJSON },
  ) {
    return this.passkeys.verifyAuthentication(originOf(req), body.response, metaOf(req));
  }
}
