import { DeviceSource } from '../generated/prisma/enums.js';

export interface ParsedSample {
  externalId: string;
  timestamp: Date;
  watts: number;
  voltageV?: number;
  currentA?: number;
  cumulativeKwh?: number;
  source: typeof DeviceSource.MQTT;
}

export type ParsedMessage =
  | { kind: 'sample'; sample: ParsedSample }
  | { kind: 'esphome-metric'; externalId: string; metric: 'watts' | 'voltageV' | 'currentA'; value: number }
  | null;

function finite(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : (value as number);
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** energyhub/<externalId>/telemetry  {"watts":450,"voltageV":220,"currentA":2.05,"timestamp":"..."} */
function parseGeneric(topic: string, text: string, now: Date): ParsedSample | null {
  const parts = topic.split('/');
  if (parts.length !== 3 || parts[0] !== 'energyhub' || parts[2] !== 'telemetry') return null;
  const obj = parseJson(text);
  if (!obj) return null;
  const watts = finite(obj.watts ?? obj.power);
  if (watts == null) return null;
  const ts = typeof obj.timestamp === 'string' ? new Date(obj.timestamp) : now;
  return {
    externalId: parts[1],
    timestamp: Number.isNaN(ts.getTime()) ? now : ts,
    watts,
    voltageV: finite(obj.voltageV ?? obj.voltage) ?? undefined,
    currentA: finite(obj.currentA ?? obj.current) ?? undefined,
    cumulativeKwh: finite(obj.cumulativeKwh) ?? undefined,
    source: DeviceSource.MQTT,
  };
}

/** tele/<externalId>/SENSOR  {"Time":"...","ENERGY":{"Power":123,"Voltage":220,"Current":0.5,"Total":12.3}} (Tasmota) */
function parseTasmota(topic: string, text: string, now: Date): ParsedSample | null {
  const parts = topic.split('/');
  if (parts.length !== 3 || parts[0] !== 'tele' || parts[2] !== 'SENSOR') return null;
  const obj = parseJson(text);
  const energy = obj?.ENERGY as Record<string, unknown> | undefined;
  if (!energy) return null;
  const watts = finite(energy.Power);
  if (watts == null) return null;
  return {
    externalId: parts[1],
    timestamp: now,
    watts,
    voltageV: finite(energy.Voltage) ?? undefined,
    currentA: finite(energy.Current) ?? undefined,
    cumulativeKwh: finite(energy.Total) ?? undefined,
    source: DeviceSource.MQTT,
  };
}

/** shellies/<externalId>/relay/0/power  "123.45" (Shelly Gen1, outbound MQTT) */
function parseShelly(topic: string, text: string, now: Date): ParsedSample | null {
  const match = /^shellies\/([^/]+)\/relay\/\d+\/power$/.exec(topic);
  if (!match) return null;
  const watts = finite(text.trim());
  if (watts == null) return null;
  return { externalId: match[1], timestamp: now, watts, source: DeviceSource.MQTT };
}

/** esphome/<externalId>/<metric>/state  "123.45" (ESPHome MQTT sensors, composed by the service) */
function parseEsphome(
  topic: string,
  text: string,
): Extract<ParsedMessage, { kind: 'esphome-metric' }> | null {
  const match = /^esphome\/([^/]+)\/(power|voltage|current)\/state$/.exec(topic);
  if (!match) return null;
  const value = finite(text.trim());
  if (value == null) return null;
  const metric =
    match[2] === 'power' ? 'watts' : match[2] === 'voltage' ? 'voltageV' : 'currentA';
  return { kind: 'esphome-metric', externalId: match[1], metric, value };
}

/**
 * Shelly Gen2/Gen3 RPC status: <deviceId>/status/switch:0
 * {"id":0,"apower":87.5,"voltage":231,"current":0.4,"aenergy":{"total":12345.6,...}}
 * aenergy.total is in Wh -> cumulative kWh.
 */
function parseShellyGen2(topic: string, text: string, now: Date): ParsedSample | null {
  const match = /^([^/]+)\/status\/(?:switch|light):\d+$/.exec(topic);
  if (!match) return null;
  const obj = parseJson(text);
  if (!obj) return null;
  const watts = finite(obj.apower);
  if (watts == null) return null;
  const aenergy = obj.aenergy as Record<string, unknown> | undefined;
  const totalWh = aenergy ? finite(aenergy.total) : null;
  return {
    externalId: match[1],
    timestamp: now,
    watts,
    voltageV: finite(obj.voltage) ?? undefined,
    currentA: finite(obj.current) ?? undefined,
    cumulativeKwh: totalWh != null ? totalWh / 1000 : undefined,
    source: DeviceSource.MQTT,
  };
}

export function parseMqttMessage(topic: string, text: string, now = new Date()): ParsedMessage {
  const esphome = parseEsphome(topic, text);
  if (esphome) return esphome;
  const sample =
    parseGeneric(topic, text, now) ??
    parseTasmota(topic, text, now) ??
    parseShelly(topic, text, now) ??
    parseShellyGen2(topic, text, now);
  return sample ? { kind: 'sample', sample } : null;
}

export const MQTT_TOPICS = [
  'energyhub/+/telemetry',
  'tele/+/SENSOR',
  'shellies/+/relay/+/power',
  'esphome/+/+/state',
  '+/status/switch:0',
  '+/status/switch:1',
];
