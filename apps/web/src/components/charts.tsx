import {useEffect, useRef, useState} from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {VStack} from '@astryxdesign/core/Layout';
import {Text} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {HStack} from '@astryxdesign/core/Layout';
import {Icon} from '@astryxdesign/core/Icon';
import {StopIcon} from '@heroicons/react/24/solid';

export const CHART_COLORS = {
  watts: 'var(--color-data-categorical-green)',
  energy: 'var(--color-data-categorical-cyan)',
  previous: 'var(--color-data-categorical-blue)',
};

const tickStyle = {
  fontSize: 'var(--font-size-sm, 12px)',
  fill: 'var(--color-text-secondary)',
};

interface TooltipEntry {
  name: string;
  value: number;
  color?: string;
}

function ChartTooltip({
  active,
  payload,
  label,
  unit,
}: {
  active?: boolean;
  payload?: TooltipEntry[];
  label?: string;
  unit: string;
}) {
  if (!active || !payload?.length) return null;
  return (
    <Card padding={3}>
      <VStack gap={1}>
        {label ? (
          <Text type="supporting" color="secondary">
            {label}
          </Text>
        ) : null}
        {payload.map(entry => (
          <Text key={entry.name} type="supporting">
            {entry.name}: {entry.value.toLocaleString('pt-BR', {maximumFractionDigits: 2})}{' '}
            {unit}
          </Text>
        ))}
      </VStack>
    </Card>
  );
}

export interface SeriesPoint {
  label: string;
  value: number;
  previous?: number;
}

export function WattsAreaChart({
  data,
  unit = 'W',
  height = 300,
  name = 'Potência',
  animate = false,
}: {
  data: SeriesPoint[];
  unit?: string;
  height?: number;
  name?: string;
  /** Morph smoothly between updates (live trailing curve). */
  animate?: boolean;
}) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{top: 8, right: 12, left: 0, bottom: 0}}>
        <defs>
          <linearGradient id="wattsFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={CHART_COLORS.watts} stopOpacity={0.35} />
            <stop offset="100%" stopColor={CHART_COLORS.watts} stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <CartesianGrid horizontal vertical={false} stroke="var(--color-border)" />
        <XAxis
          dataKey="label"
          tick={tickStyle}
          axisLine={false}
          tickLine={false}
          minTickGap={24}
        />
        <YAxis
          tick={tickStyle}
          axisLine={false}
          tickLine={false}
          width={52}
          tickFormatter={(v: number) => `${Math.round(v)}`}
        />
        <Tooltip content={<ChartTooltip unit={unit} />} cursor={{stroke: 'var(--color-border)'}} />
        <Area
          type="monotone"
          dataKey="value"
          name={name}
          stroke={CHART_COLORS.watts}
          strokeWidth={2}
          fill="url(#wattsFill)"
          dot={false}
          isAnimationActive={animate}
          animationDuration={animate ? 700 : 0}
          animationEasing="ease-out"
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function EnergyBarChart({
  data,
  unit = 'kWh',
  height = 260,
  name = 'Consumo',
  showPrevious = false,
}: {
  data: SeriesPoint[];
  unit?: string;
  height?: number;
  name?: string;
  showPrevious?: boolean;
}) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{top: 8, right: 12, left: 0, bottom: 0}} barCategoryGap="28%">
        <CartesianGrid horizontal vertical={false} stroke="var(--color-border)" />
        <XAxis
          dataKey="label"
          tick={tickStyle}
          axisLine={false}
          tickLine={false}
          minTickGap={16}
        />
        <YAxis
          tick={tickStyle}
          axisLine={false}
          tickLine={false}
          width={52}
          tickFormatter={(v: number) => `${Math.round(v * 10) / 10}`}
        />
        <Tooltip content={<ChartTooltip unit={unit} />} cursor={{fill: 'var(--color-border)'}} />
        <Bar
          dataKey="value"
          name={name}
          fill={CHART_COLORS.energy}
          radius={[6, 6, 0, 0]}
          isAnimationActive={false}
          maxBarSize={36}
        />
        {showPrevious ? (
          <Bar
            dataKey="previous"
            name="Período anterior"
            fill={CHART_COLORS.previous}
            radius={[6, 6, 0, 0]}
            isAnimationActive={false}
            maxBarSize={36}
          />
        ) : null}
      </BarChart>
    </ResponsiveContainer>
  );
}

export function Sparkline({data, color = CHART_COLORS.watts}: {data: number[]; color?: string}) {
  const chartData = data.map((v, i) => ({i, v}));
  return (
    <ResponsiveContainer width="100%" height={40}>
      <LineChart data={chartData} margin={{top: 2, right: 0, left: 0, bottom: 2}}>
        <Line
          type="monotone"
          dataKey="v"
          stroke={color}
          strokeWidth={1.5}
          dot={false}
          isAnimationActive={false}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}

/** Smoothly animates between numeric values; honours prefers-reduced-motion. */
export function AnimatedNumber({value, format}: {value: number; format: (v: number) => string}) {
  const [display, setDisplay] = useState(value);
  const prevRef = useRef(value);

  useEffect(() => {
    const from = prevRef.current;
    prevRef.current = value;
    if (from === value) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      setDisplay(value);
      return;
    }
    const start = performance.now();
    const duration = 450;
    let raf = 0;
    const step = (t: number) => {
      const p = Math.max(0, Math.min(1, (t - start) / duration));
      const eased = 1 - Math.pow(1 - p, 3);
      setDisplay(from + (value - from) * eased);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);

  return <>{format(display)}</>;
}

export function ChartLegend({items}: {items: Array<{color: string; label: string}>}) {
  return (
    <HStack gap={6} vAlign="center">
      {items.map(item => (
        <HStack key={item.label} gap={2} vAlign="center">
          <Icon icon={StopIcon} size="xsm" style={{color: item.color}} />
          <Text type="supporting" color="secondary">
            {item.label}
          </Text>
        </HStack>
      ))}
    </HStack>
  );
}
