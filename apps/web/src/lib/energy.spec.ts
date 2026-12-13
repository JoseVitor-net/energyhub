import {describe, expect, it} from 'vitest';
import {bucketize, integrateKwh} from './energy';
import type {TelemetrySample} from './types';

function sample(deviceId: string, minute: number, watts: number): TelemetrySample {
  return {
    id: `${deviceId}@${minute}`,
    deviceId,
    timestamp: new Date(Date.UTC(2026, 0, 1, 12, 0, 0) + minute * 60_000).toISOString(),
    watts,
    source: 'manual',
  };
}

const from = new Date(Date.UTC(2026, 0, 1, 12, 0, 0));
const to = new Date(Date.UTC(2026, 0, 1, 14, 0, 0));

describe('integrateKwh', () => {
  it('1000 W constantes por 1h = 1 kWh', () => {
    expect(integrateKwh([sample('a', 0, 1000), sample('a', 60, 1000)], from, to)).toBeCloseTo(1, 6);
  });

  it('regra trapezoidal com potência variável', () => {
    expect(integrateKwh([sample('a', 0, 0), sample('a', 60, 1000)], from, to)).toBeCloseTo(0.5, 6);
  });

  it('lacuna longa (offline) não inventa energia', () => {
    expect(integrateKwh([sample('a', 0, 5000), sample('a', 119, 5000)], from, to)).toBe(0);
  });

  it('integra por dispositivo e soma (nunca entre devices)', () => {
    const samples = [
      sample('a', 0, 1000),
      sample('b', 0, 500),
      sample('a', 60, 1000),
      sample('b', 60, 500),
    ];
    // a: 1 kWh/h, b: 0,5 kWh/h -> 1,5 kWh (trapezoides cruzados dariam ~0)
    expect(integrateKwh(samples, from, to)).toBeCloseTo(1.5, 6);
  });
});

describe('bucketize', () => {
  it('integra por dispositivo e soma os buckets', () => {
    const samples = [
      sample('a', 0, 1000),
      sample('a', 60, 1000),
      sample('b', 0, 500),
      sample('b', 60, 500),
    ];
    const buckets = bucketize(samples, from, to, 3_600_000, d => d.toISOString());
    expect(buckets).toHaveLength(2);
    // Segment 12:00->13:00 belongs to bucket 0: (1000 + 500) W * 1h = 1.5 kWh
    expect(buckets[0].kwh).toBeCloseTo(1.5, 6);
    expect(buckets[1].kwh).toBe(0);
  });
});
