import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { DevicesService } from './devices.service.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CreateDeviceDto, UpdateDeviceDto } from './dto/device.dto.js';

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

  @Post()
  create(@Body() dto: CreateDeviceDto) {
    return this.devices.create(dto);
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateDeviceDto) {
    return this.devices.update(id, dto);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.devices.remove(id);
  }
}
