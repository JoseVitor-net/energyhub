/**
 * Simulator load profiles — server copy of the web simulator's behaviour.
 * Every generated record is tagged source='simulator' (badged SIMULADO in UI).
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

function noise(deviceKey: string, minuteKey: number): number {
  return mulberry32(hashString(`${deviceKey}#${minuteKey}`))() * 2 - 1;
}

export function wattsAt(profile: string, deviceKey: string, at: Date): number {
  const hour = at.getHours() + at.getMinutes() / 60;
  const minuteKey = Math.floor(at.getTime() / 60000);
  const n = noise(deviceKey, minuteKey);
  const daySeed = hashString(`${deviceKey}#${at.toDateString()}`) % 10;

  switch (profile) {
    case 'fridge':
      return minuteKey % 65 < 40 ? 165 + n * 25 : 6 + Math.abs(n) * 4;
    case 'freezer':
      return minuteKey % 80 < 45 ? 140 + n * 20 : 5 + Math.abs(n) * 3;
    case 'ac':
      if (hour < 11) return hour < 6 ? 0 : 350 + n * 90;
      if (hour < 18) return 1150 + n * 220;
      if (hour < 22) return 700 + n * 150;
      return 0;
    case 'shower': {
      const morning = hour >= 6.5 && hour < 7.5 && daySeed < 8;
      const evening = hour >= 19 && hour < 20 && daySeed < 7;
      return morning || evening ? 4400 + n * 250 : 0;
    }
    case 'lighting':
      if (hour >= 18 && hour < 23) return 3 * (18 + n * 2);
      if (hour >= 5.5 && hour < 7) return 36 + n * 6;
      return 0;
    case 'tv':
      if (hour >= 19 && hour < 23.5) return 125 + n * 35;
      if (hour >= 12 && hour < 13.5) return 110 + n * 30;
      return 4 + Math.abs(n) * 2;
    case 'washer': {
      const active = daySeed < 5 && hour >= 9 && hour < 17 && minuteKey % 90 < 50;
      return active ? 480 + n * 120 : 3 + Math.abs(n) * 2;
    }
    default:
      return 0;
  }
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
  { name: 'Geladeira Frost Free', manufacturer: 'Electrolux', model: 'TF55', category: 'Refrigeração', profile: 'fridge', online: true },
  { name: 'Ar-condicionado Split 12.000 BTU', manufacturer: 'Philco', model: 'PAC12000', category: 'Climatização', profile: 'ac', online: true },
  { name: 'Chuveiro Elétrico 5.500W', manufacturer: 'Lorenzetti', model: 'Advanced Eletrônica', category: 'Banho', profile: 'shower', online: true },
  { name: 'Iluminação — Sala', manufacturer: 'Osram', model: 'LED 18W ×3', category: 'Iluminação', profile: 'lighting', online: true },
  { name: 'TV + Home Theater', manufacturer: 'Samsung', model: 'Crystal UHD 55"', category: 'Entretenimento', profile: 'tv', online: true },
  { name: 'Máquina de Lavar', manufacturer: 'Brastemp', model: '12 kg', category: 'Lavanderia', profile: 'washer', online: true },
  { name: 'Freezer Horizontal — Garagem', manufacturer: 'Consul', model: 'CHB53', category: 'Refrigeração', profile: 'freezer', online: false },
];
