export type TelemetrySource =
  | 'simulator'
  | 'manual'
  | 'tuya'
  | 'mqtt'
  | 'tasmota'
  | 'esphome'
  | 'shelly'
  | 'tapo'
  | 'midea'
  | 'zigbee'
  | 'matter'
  | 'snmp'
  | 'rest'
  | 'windows-agent';

export type ConnectionStatus = 'online' | 'offline' | 'unknown';

/** Future connector families (F10 spec §10) — only the contract exists today. */
export const INTEGRATION_SOURCES: Array<{value: TelemetrySource; label: string}> = [
  {value: 'manual', label: 'Manual'},
  {value: 'rest', label: 'API REST'},
  {value: 'mqtt', label: 'MQTT'},
  {value: 'tasmota', label: 'Tasmota'},
  {value: 'esphome', label: 'ESPHome'},
  {value: 'shelly', label: 'Shelly'},
  {value: 'tuya', label: 'Tuya'},
  {value: 'tapo', label: 'TP-Link Tapo'},
  {value: 'midea', label: 'Midea'},
  {value: 'zigbee', label: 'Zigbee'},
  {value: 'matter', label: 'Matter'},
  {value: 'snmp', label: 'SNMP'},
  {value: 'windows-agent', label: 'Agente Windows'},
];

export interface Device {
  id: string;
  name: string;
  manufacturer: string;
  model: string;
  category: string;
  /** Computadores: 'notebook' | 'desktop'. */
  subtype?: string;
  externalId: string;
  protocol: string;
  source: TelemetrySource;
  connectionStatus: ConnectionStatus;
  /** Simulator behaviour profile key (only for source === 'simulator'). */
  profile?: string;
  createdAt: string;
}

/** Normalized telemetry — the contract every future connector must produce. */
export interface TelemetrySample {
  id: string;
  deviceId: string;
  timestamp: string; // ISO 8601
  watts: number;
  voltageV?: number | null;
  currentA?: number | null;
  cumulativeKwh?: number | null;
  source: TelemetrySource;
  externalId?: string | null;
  /** Agent-computed watts (not a physical measurement). */
  estimated?: boolean;
  batteryPct?: number | null;
  powerState?: string | null;
}

export interface Settings {
  tariffBrlPerKwh: number;
  simulatorEnabled: boolean;
  simulatorIntervalSec: number;
}

export interface AppState {
  devices: Device[];
  samples: TelemetrySample[];
  settings: Settings;
  seededAt: string;
}

export const DEVICE_CATEGORIES = [
  'Climatização',
  'Refrigeração',
  'Banho',
  'Cozinha',
  'Lavanderia',
  'Iluminação',
  'Entretenimento',
  'Computadores',
  'Escritório',
  'Energia solar',
  'Outros',
];
