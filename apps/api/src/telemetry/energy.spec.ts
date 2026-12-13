import { describe, expect, it } from 'vitest';
import { integrateKwh } from './energy.js';

// Sensores reais publicam a cada 5–30s; os testes usam segundos (a regra de
// gap offline é de 15 min — intervalos de 1h não devem integrar).
const at = (sec: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, 0) + sec * 1000);
const from = at(0);
const to = at(7200);

describe('integrateKwh', () => {
  it('integrates constant 1000 W over 10 min', () => {
    const kwh = integrateKwh(
      [
        { timestamp: at(0), watts: 1000 },
        { timestamp: at(600), watts: 1000 },
      ],
      from,
      to,
    );
    expect(kwh).toBeCloseTo(1000 * 600 / 3_600_000, 6);
  });

  it('uses the trapezoidal rule for varying power', () => {
    const kwh = integrateKwh(
      [
        { timestamp: at(0), watts: 0 },
        { timestamp: at(600), watts: 1000 },
      ],
      from,
      to,
    );
    expect(kwh).toBeCloseTo(500 * 600 / 3_600_000, 6);
  });

  it('does not invent energy across a long offline gap', () => {
    const kwh = integrateKwh(
      [
        { timestamp: at(0), watts: 5000 },
        { timestamp: at(7140), watts: 5000 },
      ],
      from,
      to,
    );
    expect(kwh).toBe(0);
  });

  it('ignores samples outside the window', () => {
    const kwh = integrateKwh(
      [
        { timestamp: at(-600), watts: 1000 },
        { timestamp: at(0), watts: 1000 },
        { timestamp: at(600), watts: 1000 },
      ],
      from,
      to,
    );
    expect(kwh).toBeCloseTo(1000 * 600 / 3_600_000, 6);
  });
});
