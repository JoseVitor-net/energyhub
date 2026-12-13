import { describe, expect, it } from 'vitest';
import { integrateKwh } from './energy.js';

const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, 0) + min * 60_000);
const from = at(0);
const to = at(120);

describe('integrateKwh', () => {
  it('integrates constant 1000 W over 1h into 1 kWh', () => {
    const kwh = integrateKwh(
      [
        { timestamp: at(0), watts: 1000 },
        { timestamp: at(60), watts: 1000 },
      ],
      from,
      to,
    );
    expect(kwh).toBeCloseTo(1, 6);
  });

  it('uses the trapezoidal rule for varying power', () => {
    const kwh = integrateKwh(
      [
        { timestamp: at(0), watts: 0 },
        { timestamp: at(60), watts: 1000 },
      ],
      from,
      to,
    );
    expect(kwh).toBeCloseTo(0.5, 6);
  });

  it('does not invent energy across a long offline gap', () => {
    const kwh = integrateKwh(
      [
        { timestamp: at(0), watts: 5000 },
        { timestamp: at(119), watts: 5000 },
      ],
      from,
      to,
    );
    expect(kwh).toBe(0);
  });

  it('ignores samples outside the window', () => {
    const kwh = integrateKwh(
      [
        { timestamp: at(-60), watts: 1000 },
        { timestamp: at(0), watts: 1000 },
        { timestamp: at(30), watts: 1000 },
      ],
      from,
      to,
    );
    expect(kwh).toBeCloseTo(0.5, 6);
  });
});
