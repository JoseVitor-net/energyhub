import {useMemo, useState} from 'react';
import {VStack} from '@astryxdesign/core/Layout';
import {Heading} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {SegmentedControl, SegmentedControlItem} from '@astryxdesign/core/SegmentedControl';
import {Selector} from '@astryxdesign/core/Selector';
import {Table, proportional, pixel} from '@astryxdesign/core/Table';
import type {TableColumn} from '@astryxdesign/core/Table';
import {Text} from '@astryxdesign/core/Text';
import {HStack} from '@astryxdesign/core/Layout';
import {useEnergyStore} from '../lib/store';
import {addDays, bucketize, dailyTotals, deviceSamples, startOfDay} from '../lib/energy';
import {fmtBrl, fmtHourLabel, fmtKwh} from '../lib/format';
import {EnergyBarChart} from '../components/charts';
import {PageFrame, PageHeader} from '../components/widgets';

type RangeKey = 'today' | 'week' | 'month';

interface DayRow extends Record<string, unknown> {
  id: string;
  day: string;
  kwh: string;
  cost: string;
}

export default function HistoryPage() {
  const {devices, samples, settings} = useEnergyStore();
  const [range, setRange] = useState<RangeKey>('week');
  const [deviceId, setDeviceId] = useState<string | null>(null); // null = todos

  const now = new Date();
  const todayStart = startOfDay(now);
  const filtered =
    deviceId && deviceId !== 'all'
      ? deviceSamples(samples, deviceId)
      : samples;

  const {from, bucketMs, labelFmt} =
    range === 'today'
      ? {from: todayStart, bucketMs: 3_600_000, labelFmt: fmtHourLabel}
      : range === 'week'
        ? {
            from: addDays(todayStart, -6),
            bucketMs: 6 * 3_600_000,
            labelFmt: (d: Date) =>
              d.toLocaleDateString('pt-BR', {weekday: 'short'}) + ' ' + fmtHourLabel(d),
          }
        : {
            from: addDays(todayStart, -29),
            bucketMs: 24 * 3_600_000,
            labelFmt: (d: Date) => d.toLocaleDateString('pt-BR', {day: '2-digit', month: '2-digit'}),
          };

  const buckets = useMemo(
    () =>
      bucketize(filtered, from, now, bucketMs, labelFmt).map(b => ({
        label: b.label,
        value: Math.round(b.kwh * 100) / 100,
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filtered, range, deviceId],
  );

  const daysCount = range === 'today' ? 1 : range === 'week' ? 7 : 30;
  const dayRows: DayRow[] = dailyTotals(filtered, daysCount, now)
    .reverse()
    .map(d => ({
      id: d.date.toISOString(),
      day: d.date.toLocaleDateString('pt-BR', {day: '2-digit', month: '2-digit', year: 'numeric'}),
      kwh: fmtKwh(d.kwh),
      cost: fmtBrl(d.kwh * settings.tariffBrlPerKwh),
    }));
  const dayColumns: TableColumn<DayRow>[] = [
    {key: 'day', header: 'Dia', width: pixel(160)},
    {key: 'kwh', header: 'Energia', width: proportional(1)},
    {key: 'cost', header: 'Custo estimado', width: proportional(1)},
  ];

  const totalKwh = buckets.reduce((sum, b) => sum + b.value, 0);

  return (
    <PageFrame>
      <PageHeader
        title="Histórico de consumo"
        description="Energia integrada das amostras de potência (W × tempo = kWh), com custo pela tarifa configurada."
      />
      <HStack gap={4} vAlign="end">
        <SegmentedControl value={range} onChange={v => setRange(v as RangeKey)} label="Período">
          <SegmentedControlItem value="today" label="Hoje" />
          <SegmentedControlItem value="week" label="Semana" />
          <SegmentedControlItem value="month" label="Mês" />
        </SegmentedControl>
        <Selector
          label="Equipamento"
          isLabelHidden
          options={[
            {value: 'all', label: 'Todos os equipamentos'},
            ...devices.map(d => ({value: d.id, label: d.name})),
          ]}
          value={deviceId ?? 'all'}
          onChange={setDeviceId}
          width="100%"
        />
      </HStack>

      <Card>
        <VStack gap={4}>
          <HStack hAlign="between" vAlign="center">
            <Heading level={4} accessibilityLevel={3}>
              Energia por período (kWh)
            </Heading>
            <Text type="supporting" color="secondary">
              Total no período: {fmtKwh(totalKwh)} · {fmtBrl(totalKwh * settings.tariffBrlPerKwh)}
            </Text>
          </HStack>
          <EnergyBarChart data={buckets} name="Energia" />
        </VStack>
      </Card>

      <Card>
        <VStack gap={4}>
          <Heading level={4} accessibilityLevel={3}>
            Consumo por dia
          </Heading>
          <Table<DayRow>
            data={dayRows}
            columns={dayColumns}
            idKey="id"
            density="compact"
            dividers="rows"
            hasHover
          />
        </VStack>
      </Card>
    </PageFrame>
  );
}
