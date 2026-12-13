import { Transform } from 'class-transformer';
import { IsEnum, IsOptional, IsString } from 'class-validator';
import { DeviceSource } from '../../generated/prisma/enums.js';

/** Clients speak the telemetry contract (lowercase); Prisma keys are uppercase. */
export const SOURCE_FROM_CONTRACT: Record<string, DeviceSource> = {
  simulator: DeviceSource.SIMULATOR,
  manual: DeviceSource.MANUAL,
  tuya: DeviceSource.TUYA,
  mqtt: DeviceSource.MQTT,
  tasmota: DeviceSource.TASMOTA,
  esphome: DeviceSource.ESPHOME,
  shelly: DeviceSource.SHELLY,
  tapo: DeviceSource.TAPO,
  midea: DeviceSource.MIDEA,
  zigbee: DeviceSource.ZIGBEE,
  matter: DeviceSource.MATTER,
  snmp: DeviceSource.SNMP,
  rest: DeviceSource.REST,
  'windows-agent': DeviceSource.WINDOWS_AGENT,
};

export function fromContractSource(value: unknown): unknown {
  return typeof value === 'string' ? (SOURCE_FROM_CONTRACT[value] ?? value) : value;
}

export function toContractSource(source: string): string {
  if (source === 'WINDOWS_AGENT') return 'windows-agent';
  return source.toLowerCase();
}

export class CreateDeviceDto {
  @IsString()
  name!: string;

  @IsOptional()
  @IsString()
  manufacturer?: string;

  @IsOptional()
  @IsString()
  model?: string;

  @IsOptional()
  @IsString()
  category?: string;

  /** Computadores: 'notebook' | 'desktop'. */
  @IsOptional()
  @IsString()
  subtype?: string;

  @IsString()
  externalId!: string;

  @IsOptional()
  @IsString()
  protocol?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => fromContractSource(value))
  @IsEnum(DeviceSource)
  source?: DeviceSource;

  @IsOptional()
  @IsString()
  profile?: string;
}

export class UpdateDeviceDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  manufacturer?: string;

  @IsOptional()
  @IsString()
  model?: string;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsString()
  subtype?: string;

  @IsOptional()
  @IsString()
  externalId?: string;

  @IsOptional()
  @IsString()
  protocol?: string;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) => fromContractSource(value))
  @IsEnum(DeviceSource)
  source?: DeviceSource;

  @IsOptional()
  @IsString()
  connectionStatus?: string;

  @IsOptional()
  @IsString()
  profile?: string;
}
