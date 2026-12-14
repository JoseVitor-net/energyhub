import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { TelemetryService } from './telemetry.service.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/roles.guard.js';
import { IngestTelemetryDto } from './dto/ingest.dto.js';

@Controller('telemetry')
export class TelemetryController {
  constructor(private readonly telemetry: TelemetryService) {}

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'editor')
  ingest(@Body() dto: IngestTelemetryDto, @CurrentUser() user: AuthenticatedUser) {
    return this.telemetry.ingest(dto, user.agentDeviceId);
  }

  @Get()
  @UseGuards(JwtAuthGuard)
  list(@Query('deviceId') deviceId?: string, @Query('limit') limit?: string) {
    return this.telemetry.list(deviceId, limit ? Number(limit) : undefined);
  }

  @Get('summary')
  @UseGuards(JwtAuthGuard)
  summary(
    @Query('deviceId') deviceId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.telemetry.summary(deviceId, from, to);
  }
}
