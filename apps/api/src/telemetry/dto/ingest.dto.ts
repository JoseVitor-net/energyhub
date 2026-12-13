import { Transform } from 'class-transformer';
import { IsDateString, IsEnum, IsNumber, IsOptional, IsString, Min } from 'class-validator';
import { DeviceSource } from '../../generated/prisma/enums.js';
import { fromContractSource } from '../../devices/dto/device.dto.js';

/** Normalized telemetry contract — every connector (current or future) posts this shape. */
export class IngestTelemetryDto {
  @IsOptional()
  @IsString()
  deviceId?: string;

  @IsOptional()
  @IsString()
  deviceExternalId?: string;

  @IsDateString()
  timestamp!: string;

  @IsNumber()
  @Min(0)
  watts!: number;

  @IsOptional()
  @IsNumber()
  voltageV?: number;

  @IsOptional()
  @IsNumber()
  currentA?: number;

  @IsOptional()
  @IsNumber()
  cumulativeKwh?: number;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => fromContractSource(value))
  @IsEnum(DeviceSource)
  source?: DeviceSource;

  @IsOptional()
  @IsString()
  externalId?: string;
}
