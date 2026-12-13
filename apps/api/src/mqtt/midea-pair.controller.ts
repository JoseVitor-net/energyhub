import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { IsEmail, IsIn, IsOptional, IsString, Matches, MinLength } from 'class-validator';
import { MideaPairService } from './midea-pair.service.js';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { RolesGuard } from '../auth/roles.guard.js';
import { Roles } from '../auth/roles.decorator.js';

export class MideaPairDto {
  @IsEmail()
  email!: string;

  @IsString()
  @MinLength(1)
  password!: string;

  @IsOptional()
  @IsIn(['US', 'DE', 'KR', 'AUTO'])
  region?: string;

  @IsOptional()
  @Matches(/^\d{1,3}(\.\d{1,3}){3}$/)
  ip?: string;
}

@Controller('integrations/midea')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('admin', 'editor')
export class MideaPairController {
  constructor(private readonly pairService: MideaPairService) {}

  @Post('pair')
  @HttpCode(200)
  pair(@Body() dto: MideaPairDto) {
    return this.pairService.pair(dto);
  }
}
