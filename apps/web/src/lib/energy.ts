import type {ConnectionStatus, TelemetrySample} from './types';

/**
 * Energy engine — pure functions, shared algorithm with the API service.
 * Power (W) is integrated over time (trapezoidal) into energy (kWh).
 * Senders publish every 5–30s, so a pair of samples separated by more than
 * `maxGapMs` means the device was offline in between: it contributes
 * nothing — we never invent energy (or watts) for a silent device.
 */
export const DEFAULT_MAX_GAP_MS = 15 * 60 * 1000;

/** No fresh sample for this long => the device is offline (out of live totals). */
export const OFFLINE_AFTER_MS = 120 * 1000;

export function isFreshSample(
  timestamp: string | Date,
  nowMs: number,
  offlineAfterMs = OFFLINE_AFTER_MS,
): boolean {
  const t = timestamp instanceof Date ? timestamp.getTime() : new Date(timestamp).getTime();
  return !Number.isNaN(t) && nowMs - t <= offlineAfterMs;
}

/**
 * Effective status from the freshest sample we hold: recent => online,
 * stale => offline, never seen => whatever was stored.
 */
export function effectiveConnectionStatus(
  stored: ConnectionStatus | undefined,
  lastSeenAt: string | Date | null | undefined,
  nowMs: number = Date.now(),
  offlineAfterMs = OFFLINE_AFTER_MS,
): ConnectionStatus {
  if (!lastSeenAt) return stored ?? 'unknown';
  return isFreshSample(lastSeenAt, nowMs, offlineAfterMs) ? 'online' : 'offline';
}

export function sortSamples(samples: TelemetrySample[]): TelemetrySample[] {
  return [...samples].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

/**
 * Integrate watts over [from, to] into kWh (trapezoidal rule).
 * Always per-device, then summed — trapezoids across different devices
 * would be meaningless.
 */
export function integrateKwh(
  samples: TelemetrySample[],
  from: Date,
  to: Date,
  maxGapMs = DEFAULT_MAX_GAP_MS,
): number {
  const fromMs = from.getTime();
  const toMs = to.getTime();
  const byDevice = new Map<string, TelemetrySample[]>();
  for (const s of samples) {
    const t = new Date(s.timestamp).getTime();
    if (t < fromMs || t > toMs) continue;
    const list = byDevice.get(s.deviceId) ?? [];
    list.push(s);
    byDevice.set(s.deviceId, list);
  }
  let kwh = 0;
  for (const list of byDevice.values()) {
    const sorted = sortSamples(list);
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const curr = sorted[i];
      const dtMs = new Date(curr.timestamp).getTime() - new Date(prev.timestamp).getTime();
      if (dtMs <= 0 || dtMs > maxGapMs) continue;
      const avgWatts = (prev.watts + curr.watts) / 2;
      kwh += (avgWatts * dtMs) / 3_600_000 / 1000;
    }
  }
  return kwh;
}

export interface EnergyWindow {
  kwh: number;
  costBrl: number;
  sampleCount: number;
}

export function energyInWindow(
  samples: TelemetrySample[],
  from: Date,
  to: Date,
  tariffBrlPerKwh: number,
): EnergyWindow {
  const kwh = integrateKwh(samples, from, to);
  return {
    kwh,
    costBrl: kwh * tariffBrlPerKwh,
    sampleCount: samples.filter(s => {
      const t = new Date(s.timestamp).getTime();
      return t >= from.getTime() && t <= to.getTime();
    }).length,
  };
}

export function startOfDay(d: Date): Date {
  const copy = new Date(d);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

export function addDays(d: Date, days: number): Date {
  const copy = new Date(d);
  copy.setDate(copy.getDate() + days);
  return copy;
}

export interface Bucket {
  start: string; // ISO
  label: string;
  kwh: number;
  avgWatts: number;
  maxWatts: number;
}

/**
 * Aggregate energy into fixed buckets (e.g. 1h for a day, 1d for a month).
 * Integration is per-device (trapezoidal segments attributed to the bucket
 * where the segment starts), then summed — never across devices.
 */
export function bucketize(
  samples: TelemetrySample[],
  from: Date,
  to: Date,
  bucketMs: number,
  labelFmt: (d: Date) => string,
): Bucket[] {
  const buckets: Bucket[] = [];
  for (let t = from.getTime(); t < to.getTime(); t += bucketMs) {
    const start = new Date(t);
    const inBucket = samples.filter(s => {
      const ts = new Date(s.timestamp).getTime();
      return ts >= start.getTime() && ts < start.getTime() + bucketMs;
    });
    buckets.push({
      start: start.toISOString(),
      label: labelFmt(start),
      kwh: 0,
      avgWatts:
        inBucket.length > 0
          ? inBucket.reduce((sum, s) => sum + s.watts, 0) / inBucket.length
          : 0,
      maxWatts: inBucket.length > 0 ? Math.max(...inBucket.map(s => s.watts)) : 0,
    });
  }
  const byDevice = new Map<string, TelemetrySample[]>();
  for (const s of samples) {
    const list = byDevice.get(s.deviceId) ?? [];
    list.push(s);
    byDevice.set(s.deviceId, list);
  }
  for (const list of byDevice.values()) {
    const sorted = sortSamples(list);
    for (let i = 1; i < sorted.length; i++) {
      const prev = new Date(sorted[i - 1].timestamp).getTime();
      const curr = new Date(sorted[i].timestamp).getTime();
      const dt = curr - prev;
      if (dt <= 0 || dt > DEFAULT_MAX_GAP_MS || prev < from.getTime() || prev >= to.getTime()) {
        continue;
      }
      const idx = Math.floor((prev - from.getTime()) / bucketMs);
      if (idx >= 0 && idx < buckets.length) {
        buckets[idx].kwh += (((sorted[i - 1].watts + sorted[i].watts) / 2) * dt) / 3_600_000 / 1000;
      }
    }
  }
  return buckets;
}

/** Per-day totals for the last `days` days (oldest first), ending today. */
export function dailyTotals(
  samples: TelemetrySample[],
  days: number,
  now = new Date(),
): Array<{date: Date; label: string; kwh: number}> {
  const out: Array<{date: Date; label: string; kwh: number}> = [];
  const today = startOfDay(now);
  for (let i = days - 1; i >= 0; i--) {
    const day = addDays(today, -i);
    out.push({
      date: day,
      label: day.toLocaleDateString('pt-BR', {day: '2-digit', month: '2-digit'}),
      kwh: integrateKwh(samples, day, addDays(day, 1)),
    });
  }
  return out;
}

/** Latest sample per device. */
export function latestByDevice(samples: TelemetrySample[]): Map<string, TelemetrySample> {
  const map = new Map<string, TelemetrySample>();
  for (const s of sortSamples(samples)) map.set(s.deviceId, s);
  return map;
}

/**
 * Total watts right now — only devices with a fresh sample count.
 * A device that stopped reporting (process killed, unplugged, no network)
 * drops out of the live total instead of haunting it with its last reading.
 */
export function currentTotalWatts(samples: TelemetrySample[], now: Date = new Date()): number {
  const nowMs = now.getTime();
  let total = 0;
  for (const s of latestByDevice(samples).values()) {
    if (isFreshSample(s.timestamp, nowMs)) total += s.watts;
  }
  return total;
}

export interface LivePowerPoint {
  time: number; // epoch ms
  value: number; // summed fresh watts at that moment
}

/**
 * Trailing live-power curve: walk samples in time order keeping each
 * device's latest watts (only while fresh), snapshot the summed total.
 */
export function livePowerSeries(
  samples: TelemetrySample[],
  fromMs: number,
  toMs: number,
  maxPoints = 240,
): LivePowerPoint[] {
  const sorted = sortSamples(samples).filter(s => {
    const t = new Date(s.timestamp).getTime();
    return t >= fromMs && t <= toMs;
  });
  const last = new Map<string, {watts: number; time: number}>();
  const points: LivePowerPoint[] = [];
  for (const s of sorted) {
    const t = new Date(s.timestamp).getTime();
    last.set(s.deviceId, {watts: s.watts, time: t});
    let sum = 0;
    for (const entry of last.values()) {
      if (t - entry.time <= OFFLINE_AFTER_MS) sum += entry.watts;
    }
    points.push({time: t, value: sum});
  }
  if (points.length <= maxPoints) return points;
  const stride = Math.ceil(points.length / maxPoints);
  const out = points.filter((_, i) => i % stride === 0);
  if (out[out.length - 1] !== points[points.length - 1]) out.push(points[points.length - 1]);
  return out;
}

export function deviceSamples(samples: TelemetrySample[], deviceId: string): TelemetrySample[] {
  return sortSamples(samples.filter(s => s.deviceId === deviceId));
}

/** Milliseconds of "on" time (watts > threshold) inside a window. */
export function onTimeMs(
  samples: TelemetrySample[],
  from: Date,
  to: Date,
  thresholdWatts = 5,
): number {
  const inWindow = sortSamples(samples).filter(s => {
    const t = new Date(s.timestamp).getTime();
    return t >= from.getTime() && t <= to.getTime();
  });
  let ms = 0;
  for (let i = 1; i < inWindow.length; i++) {
    const dt =
      new Date(inWindow[i].timestamp).getTime() -
      new Date(inWindow[i - 1].timestamp).getTime();
    if (dt > 0 && dt <= DEFAULT_MAX_GAP_MS && inWindow[i - 1].watts > thresholdWatts) {
      ms += dt;
    }
  }
  return ms;
}
