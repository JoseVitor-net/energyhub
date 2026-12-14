import {
  Body,
  Controller,
  Get,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { IsOptional, IsString } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { RolesGuard, type AuthenticatedUser } from '../auth/roles.guard.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { OFFLINE_AFTER_MS } from '../devices/devices.service.js';

const CHECK_INTERVAL_MS = 60 * 1000;
const HIGH_POWER_W = 1500;

@Injectable()
export class NotificationsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Notifications');
  private timer?: NodeJS.Timeout;
  /** deviceId -> episode key already notified. */
  private readonly notified = new Map<string, string>();

  constructor(private readonly prisma: PrismaService) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.check(), CHECK_INTERVAL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async notifyUserIds(device: { ownerId: string | null }): Promise<string[]> {
    if (device.ownerId) return [device.ownerId];
    const admins = await this.prisma.user.findMany({
      where: { role: 'admin' },
      select: { id: true },
    });
    return admins.map(a => a.id);
  }

  private async emit(
    userIds: string[],
    type: string,
    title: string,
    body: string,
    deviceId: string,
  ) {
    for (const userId of userIds) {
      await this.prisma.notification.create({ data: { userId, type, title, body, deviceId } });
    }
    // Push delivery (FCM/APNs) plugs in here: pushTokens are stored per user.
    // No Firebase project is configured in this deployment, so nothing is
    // sent externally yet — the in-panel notification is the record.
    this.logger.log(`notificação ${type}: ${title}`);
  }

  async check(now = new Date()) {
    const devices = await this.prisma.device.findMany({
      select: { id: true, name: true, ownerId: true },
    });
    const lastSeen = await this.prisma.telemetrySample.groupBy({
      by: ['deviceId'],
      _max: { timestamp: true },
    });
    const seenBy = new Map(lastSeen.map(r => [r.deviceId, r._max.timestamp]));
    for (const device of devices) {
      const last = seenBy.get(device.id);
      if (!last) continue;
      const offline = now.getTime() - last.getTime() > OFFLINE_AFTER_MS;
      if (offline) {
        const key = `offline:${last.toISOString()}`;
        if (this.notified.get(device.id) !== key) {
          this.notified.set(device.id, key);
          await this.emit(
            await this.notifyUserIds(device),
            'device_offline',
            `${device.name} ficou offline`,
            `Sem telemetria desde ${last.toLocaleString('pt-BR')}.`,
            device.id,
          );
        }
      } else {
        const key = this.notified.get(device.id);
        if (key?.startsWith('offline:')) {
          this.notified.delete(device.id);
          await this.emit(
            await this.notifyUserIds(device),
            'device_online',
            `${device.name} voltou`,
            'A telemetria voltou a chegar.',
            device.id,
          );
        }
        // High draw: latest sample above the residential threshold.
        const latest = await this.prisma.telemetrySample.findFirst({
          where: { deviceId: device.id },
          orderBy: { timestamp: 'desc' },
          select: { watts: true, timestamp: true },
        });
        if (latest && latest.watts > HIGH_POWER_W) {
          const key = `high:${latest.timestamp.toISOString()}`;
          if (this.notified.get(device.id) !== key) {
            this.notified.set(device.id, key);
            await this.emit(
              await this.notifyUserIds(device),
              'high_consumption',
              `Consumo alto: ${device.name}`,
              `${Math.round(latest.watts)} W agora (limite ${HIGH_POWER_W} W).`,
              device.id,
            );
          }
        }
      }
    }
  }
}

class PushTokenDto {
  @IsString()
  token!: string;

  @IsOptional()
  @IsString()
  platform?: string;
}

@Controller('notifications')
@UseGuards(JwtAuthGuard, RolesGuard)
export class NotificationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly service: NotificationsService,
  ) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Query('unread') unread?: string) {
    return this.prisma.notification.findMany({
      where: { userId: user.sub, ...(unread === '1' ? { readAt: null } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  @Patch(':id/read')
  async markRead(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    await this.prisma.notification.updateMany({
      where: { id, userId: user.sub },
      data: { readAt: new Date() },
    });
    return { ok: true };
  }

  /** Registers an FCM/APNs/WebPush token for future push delivery. */
  @Post('push-token')
  async registerPush(@CurrentUser() user: AuthenticatedUser, @Body() dto: PushTokenDto) {
    await this.prisma.pushToken.upsert({
      where: { token: dto.token },
      update: { userId: user.sub },
      create: { userId: user.sub, token: dto.token, platform: dto.platform ?? 'web' },
    });
    return { registered: true };
  }

  @Get('check')
  async checkNow() {
    await this.service.check();
    return { checked: true };
  }
}
