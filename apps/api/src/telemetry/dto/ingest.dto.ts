import { Transform } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsNumber, IsOptional, IsString, Max, Min } from 'class-validator';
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

  /** Sender-generated unique id (offline queue): retries dedupe on this. */
  @IsOptional()
  @IsString()
  clientSampleId?: string;

  /** True when watts was computed by the agent, not physically measured. */
  @IsOptional()
  @IsBoolean()
  estimated?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  batteryPct?: number;

  /** ac_charging | ac_not_charging | battery_discharging (agent battery state). */
  @IsOptional()
  @IsString()
  powerState?: string;
}
