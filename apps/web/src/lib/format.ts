const BRL = new Intl.NumberFormat('pt-BR', {style: 'currency', currency: 'BRL'});

export function fmtWatts(w: number): string {
  if (!Number.isFinite(w)) return '—';
  return `${Math.round(w).toLocaleString('pt-BR')} W`;
}

export function fmtKwh(kwh: number): string {
  if (!Number.isFinite(kwh)) return '—';
  return `${kwh.toLocaleString('pt-BR', {minimumFractionDigits: 2, maximumFractionDigits: 2})} kWh`;
}

export function fmtBrl(value: number): string {
  return BRL.format(Number.isFinite(value) ? value : 0);
}

export function fmtNumber(value: number, digits = 1): string {
  return value.toLocaleString('pt-BR', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function fmtTimestamp(iso: string): string {
  return new Date(iso).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function fmtDurationMs(ms: number): string {
  const totalMin = Math.round(ms / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h <= 0) return `${m} min`;
  return `${h}h ${String(m).padStart(2, '0')}min`;
}

export function fmtHourLabel(d: Date): string {
  return d.toLocaleTimeString('pt-BR', {hour: '2-digit', minute: '2-digit'});
}

/** Percent change from previous to current; null when previous is zero. */
export function pctChange(current: number, previous: number): number | null {
  if (!previous || previous === 0) return null;
  return ((current - previous) / previous) * 100;
}
