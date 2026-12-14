import { Body, Controller, Delete, ForbiddenException, Get, Param, Patch, Post, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { DevicesService } from './devices.service.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { Roles } from '../auth/roles.decorator.js';
import { CreateDeviceDto, UpdateDeviceDto } from './dto/device.dto.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/roles.guard.js';

@Controller('devices')
@UseGuards(JwtAuthGuard)
export class DevicesController {
  constructor(private readonly devices: DevicesService) {}

  @Get()
  list() {
    return this.devices.list();
  }

  @Get(':id')
  getById(@Param('id') id: string) {
    return this.devices.getById(id);
  }

  /** ZIP with the agent exe pre-configured for this device (editor+). */
  @Get(':id/agent-package')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'editor')
  async agentPackage(
    @Param('id') id: string,
    @Query('apiUrl') apiUrl: string,
    @Res() res: Response,
  ) {
    const { filename, data } = await this.devices.buildAgentPackage(id, apiUrl ?? '');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(data);
  }

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'editor')
  create(@Body() dto: CreateDeviceDto) {
    return this.devices.create(dto);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'editor')
  update(
    @Param('id') id: string,
    @Body() dto: UpdateDeviceDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    if (user.agentDeviceId && user.agentDeviceId !== id) {
      throw new ForbiddenException('Este token de agente só pode atualizar o próprio equipamento.');
    }
    return this.devices.update(id, dto);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('admin', 'editor')
  remove(@Param('id') id: string) {
    return this.devices.remove(id);
  }
}
