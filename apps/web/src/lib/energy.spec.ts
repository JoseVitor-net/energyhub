import {describe, expect, it} from 'vitest';
import {
  bucketize,
  currentTotalWatts,
  effectiveConnectionStatus,
  integrateKwh,
  livePowerSeries,
  OFFLINE_AFTER_MS,
} from './energy';
import type {TelemetrySample} from './types';

// Sensores reais publicam a cada 5–30s; os testes usam segundos (a regra de
// gap offline é de 15 min — intervalos de 1h não devem integrar).
function sample(deviceId: string, sec: number, watts: number): TelemetrySample {
  return {
    id: `${deviceId}@${sec}`,
    deviceId,
    timestamp: new Date(Date.UTC(2026, 0, 1, 12, 0, 0) + sec * 1000).toISOString(),
    watts,
    source: 'manual',
  };
}

const from = new Date(Date.UTC(2026, 0, 1, 12, 0, 0));
const to = new Date(Date.UTC(2026, 0, 1, 14, 0, 0));
const base = from.getTime();
const kwhOf = (watts: number, sec: number) => (watts * sec) / 3_600_000; // W·s -> kWh

describe('integrateKwh', () => {
  it('1000 W constantes por 10 min', () => {
    expect(integrateKwh([sample('a', 0, 1000), sample('a', 600, 1000)], from, to)).toBeCloseTo(kwhOf(1000, 600), 6);
  });

  it('regra trapezoidal com potência variável', () => {
    expect(integrateKwh([sample('a', 0, 0), sample('a', 600, 1000)], from, to)).toBeCloseTo(kwhOf(500, 600), 6);
  });

  it('lacuna longa (offline) não inventa energia', () => {
    expect(integrateKwh([sample('a', 0, 5000), sample('a', 7140, 5000)], from, to)).toBe(0);
  });

  it('integra por dispositivo e soma (nunca entre devices)', () => {
    const samples = [
      sample('a', 0, 1000),
      sample('b', 0, 500),
      sample('a', 600, 1000),
      sample('b', 600, 500),
    ];
    // a + b por 600 s = 1500 W * 600 s
    expect(integrateKwh(samples, from, to)).toBeCloseTo(kwhOf(1500, 600), 6);
  });
});

describe('frescor / offline', () => {
  it('currentTotalWatts ignora dispositivo que parou de reportar', () => {
    const samples = [
      sample('a', 0, 100),
      sample('a', 60, 110),
      sample('b', 0, 900), // b morreu logo depois da primeira leitura
    ];
    // 1 min depois: ambos frescos -> 1010 W
    expect(currentTotalWatts(samples, new Date(base + 60_000))).toBe(1010);
    // bem depois da janela offline: ninguém fresco -> 0 W
    expect(currentTotalWatts(samples, new Date(base + OFFLINE_AFTER_MS + 120_000))).toBe(0);
    const later = [...samples, sample('a', 600, 120)];
    expect(currentTotalWatts(later, new Date(base + 600_000))).toBe(120);
  });

  it('effectiveConnectionStatus: recente=online, velho=offline, sem amostra=mantém', () => {
    const recent = new Date(base).toISOString();
    expect(effectiveConnectionStatus('unknown', recent, base + 30_000)).toBe('online');
    expect(effectiveConnectionStatus('online', recent, base + OFFLINE_AFTER_MS + 1)).toBe('offline');
    expect(effectiveConnectionStatus('unknown', null, base)).toBe('unknown');
    expect(effectiveConnectionStatus(undefined, undefined, base)).toBe('unknown');
  });

  it('livePowerSeries soma só dispositivos frescos em cada instante', () => {
    const samples = [sample('a', 0, 100), sample('b', 0, 900), sample('a', 60, 100), sample('a', 1800, 100)];
    const series = livePowerSeries(samples, base, base + 1860_000);
    expect(series[1].value).toBe(1000); // depois das duas amostras em t=0
    // em t=30min, b já está fora da janela: só a (100 W)
    expect(series[series.length - 1].value).toBe(100);
  });
});

describe('bucketize', () => {
  it('integra por dispositivo e soma os buckets', () => {
    const samples = [
      sample('a', 0, 1000),
      sample('a', 600, 1000),
      sample('b', 0, 500),
      sample('b', 600, 500),
    ];
    const buckets = bucketize(samples, from, to, 3_600_000, d => d.toISOString());
    expect(buckets).toHaveLength(2);
    // Segmento 12:00->12:10 vai ao bucket 0: (1000 + 500) W por 600 s
    expect(buckets[0].kwh).toBeCloseTo(kwhOf(1500, 600), 6);
    expect(buckets[1].kwh).toBe(0);
  });
});
