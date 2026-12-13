/**
 * Energy engine (server copy — same algorithm as apps/web/src/lib/energy.ts).
 * Power (W) integrated trapezoidally over time into energy (kWh).
 * Segments longer than maxGapMs contribute nothing (device offline/unknown).
 */
export const DEFAULT_MAX_GAP_MS = 90 * 60 * 1000;

export interface PowerSample {
  timestamp: Date;
  watts: number;
}

export function integrateKwh(
  samples: PowerSample[],
  from: Date,
  to: Date,
  maxGapMs = DEFAULT_MAX_GAP_MS,
): number {
  const sorted = [...samples]
    .filter((s) => s.timestamp >= from && s.timestamp <= to)
    .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
  let kwh = 0;
  for (let i = 1; i < sorted.length; i++) {
    const dtMs = sorted[i].timestamp.getTime() - sorted[i - 1].timestamp.getTime();
    if (dtMs <= 0 || dtMs > maxGapMs) continue;
    kwh += (((sorted[i - 1].watts + sorted[i].watts) / 2) * dtMs) / 3_600_000 / 1000;
  }
  return kwh;
}
