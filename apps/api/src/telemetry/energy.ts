/**
 * Energy engine (server copy — same algorithm as apps/web/src/lib/energy.ts).
 * Power (W) integrated trapezoidally over time into energy (kWh).
 * Segments longer than maxGapMs contribute nothing (device offline/unknown).
 */
// Senders publish every 5–30s; silence longer than this means offline —
// never integrate energy across it (same rule as the web engine).
export const DEFAULT_MAX_GAP_MS = 15 * 60 * 1000;

export interface PowerSample {
  timestamp: Date;
  watts: number;
}

export function integrateKwh(
  samples: Array<PowerSample & { deviceId?: string }>,
  from: Date,
  to: Date,
  maxGapMs = DEFAULT_MAX_GAP_MS,
): number {
  // Per-device integration, then summed (never across devices).
  const byDevice = new Map<string, PowerSample[]>();
  for (const s of samples) {
    if (s.timestamp < from || s.timestamp > to) continue;
    const key = s.deviceId ?? 'single';
    const list = byDevice.get(key) ?? [];
    list.push(s);
    byDevice.set(key, list);
  }
  let kwh = 0;
  for (const list of byDevice.values()) {
    const sorted = [...list].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
    for (let i = 1; i < sorted.length; i++) {
      const dtMs = sorted[i].timestamp.getTime() - sorted[i - 1].timestamp.getTime();
      if (dtMs <= 0 || dtMs > maxGapMs) continue;
      kwh += (((sorted[i - 1].watts + sorted[i].watts) / 2) * dtMs) / 3_600_000 / 1000;
    }
  }
  return kwh;
}
