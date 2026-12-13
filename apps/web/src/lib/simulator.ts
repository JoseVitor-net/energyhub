import type {AppState, Device, TelemetrySample} from './types';
import {addDays, startOfDay} from './energy';

/**
 * Demo simulator — produces NORMALIZED telemetry exactly like a real connector
 * would (its output goes through the same TelemetrySample contract). Every
 * record is tagged source='simulator' and badged "SIMULADO" in the UI.
 * Replacing it with Tuya/MQTT/etc. means swapping this module's output for a
 * connector's — pages never change.
 */

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VOLTAGE = 220;

function noise(deviceId: string, minuteKey: number): number {
  const rng = mulberry32(hashString(`${deviceId}#${minuteKey}`));
  return rng() * 2 - 1; // -1..1, stable per minute
}

/** Deterministic load profile per simulated device (watts at a given time). */
export function wattsAt(profile: string, deviceId: string, at: Date): number {
  const hour = at.getHours() + at.getMinutes() / 60;
  const minuteKey = Math.floor(at.getTime() / 60000);
  const n = noise(deviceId, minuteKey);
  const daySeed = hashString(`${deviceId}#${at.toDateString()}`) % 10;

  switch (profile) {
    case 'fridge': {
      // Compressor cycles ~40 min on / 25 min off.
      const cycle = (minuteKey % 65) < 40;
      return cycle ? 165 + n * 25 : 6 + Math.abs(n) * 4;
    }
    case 'freezer': {
      const cycle = (minuteKey % 80) < 45;
      return cycle ? 140 + n * 20 : 5 + Math.abs(n) * 3;
    }
    case 'ac': {
      // Strong in the afternoon heat, mild in the morning, off at night.
      if (hour < 11) return hour < 6 ? 0 : 350 + n * 90;
      if (hour < 18) return 1150 + n * 220;
      if (hour < 22) return 700 + n * 150;
      return 0;
    }
    case 'shower': {
      const morning = hour >= 6.5 && hour < 7.5 && daySeed < 8;
      const evening = hour >= 19 && hour < 20 && daySeed < 7;
      return morning || evening ? 4400 + n * 250 : 0;
    }
    case 'lighting': {
      if (hour >= 18 && hour < 23) return 3 * (18 + n * 2);
      if (hour >= 5.5 && hour < 7) return 36 + n * 6;
      return 0;
    }
    case 'tv': {
      if (hour >= 19 && hour < 23.5) return 125 + n * 35;
      if (hour >= 12 && hour < 13.5) return 110 + n * 30;
      return 4 + Math.abs(n) * 2;
    }
    case 'washer': {
      const active = daySeed < 5 && hour >= 9 && hour < 17 && minuteKey % 90 < 50;
      return active ? 480 + n * 120 : 3 + Math.abs(n) * 2;
    }
    default:
      return 0;
  }
}

function makeSample(device: Device, at: Date): TelemetrySample {
  const watts = Math.max(0, Math.round(wattsAt(device.profile ?? '', device.id, at) * 10) / 10);
  const voltage = Math.round((VOLTAGE + noise(device.id, Math.floor(at.getTime() / 60000)) * 4) * 10) / 10;
  const current = watts > 1 ? Math.round((watts / voltage) * 100) / 100 : 0;
  return {
    id: `${device.id}@${at.toISOString()}@simulator`,
    deviceId: device.id,
    timestamp: at.toISOString(),
    watts,
    voltageV: voltage,
    currentA: current,
    cumulativeKwh: null,
    source: 'simulator',
    externalId: device.externalId,
  };
}

export interface SeedDeviceSpec {
  name: string;
  manufacturer: string;
  model: string;
  category: string;
  profile: string;
  online: boolean;
}

export const SEED_DEVICES: SeedDeviceSpec[] = [
  {name: 'Geladeira Frost Free', manufacturer: 'Electrolux', model: 'TF55', category: 'Refrigeração', profile: 'fridge', online: true},
  {name: 'Ar-condicionado Split 12.000 BTU', manufacturer: 'Philco', model: 'PAC12000', category: 'Climatização', profile: 'ac', online: true},
  {name: 'Chuveiro Elétrico 5.500W', manufacturer: 'Lorenzetti', model: 'Advanced Eletrônica', category: 'Banho', profile: 'shower', online: true},
  {name: 'Iluminação — Sala', manufacturer: 'Osram', model: 'LED 18W ×3', category: 'Iluminação', profile: 'lighting', online: true},
  {name: 'TV + Home Theater', manufacturer: 'Samsung', model: 'Crystal UHD 55"', category: 'Entretenimento', profile: 'tv', online: true},
  {name: 'Máquina de Lavar', manufacturer: 'Brastemp', model: '12 kg', category: 'Lavanderia', profile: 'washer', online: true},
  {name: 'Freezer Horizontal — Garagem', manufacturer: 'Consul', model: 'CHB53', category: 'Refrigeração', profile: 'freezer', online: false},
];

export function seededState(now = new Date()): AppState {
  const devices: Device[] = SEED_DEVICES.map((spec, i) => ({
    id: `sim-${spec.profile}`,
    name: spec.name,
    manufacturer: spec.manufacturer,
    model: spec.model,
    category: spec.category,
    externalId: `SIM-${String(i + 1).padStart(3, '0')}`,
    protocol: 'Simulador',
    source: 'simulator',
    connectionStatus: spec.online ? 'online' : 'offline',
    profile: spec.profile,
    createdAt: addDays(now, -30).toISOString(),
  }));

  const samples: TelemetrySample[] = [];
  const historyStart = startOfDay(addDays(now, -30));
  for (const device of devices) {
    for (let t = historyStart.getTime(); t <= now.getTime(); t += 3_600_000) {
      const at = new Date(t);
      // The freezer went offline 2 days ago — history stops there.
      if (device.connectionStatus === 'offline' && at > addDays(now, -2)) continue;
      samples.push(makeSample(device, at));
    }
  }

  return {
    devices,
    samples,
    settings: {tariffBrlPerKwh: 0.92, simulatorEnabled: true, simulatorIntervalSec: 3},
    seededAt: now.toISOString(),
  };
}

/** One live tick for a simulated device (called on the simulator interval). */
export function nextLiveSample(device: Device, at = new Date()): TelemetrySample {
  return makeSample(device, at);
}
