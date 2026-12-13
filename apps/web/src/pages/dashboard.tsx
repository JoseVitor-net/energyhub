import {useMemo} from 'react';
import {useNavigate} from 'react-router-dom';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Grid} from '@astryxdesign/core/Grid';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {Button} from '@astryxdesign/core/Button';
import {Table, proportional, pixel} from '@astryxdesign/core/Table';
import type {TableColumn} from '@astryxdesign/core/Table';
import {ProgressBar} from '@astryxdesign/core/ProgressBar';
import {Icon} from '@astryxdesign/core/Icon';
import {StopIcon} from '@heroicons/react/24/solid';
import {ArrowPathIcon as RefreshIcon} from '@heroicons/react/24/outline';
import {useEnergyStore} from '../lib/store';
import {
  addDays,
  bucketize,
  currentTotalWatts,
  dailyTotals,
  deviceSamples,
  effectiveConnectionStatus,
  energyInWindow,
  latestByDevice,
  livePowerSeries,
  startOfDay,
} from '../lib/energy';
import {useNow} from '../lib/useNow';
import {fmtBrl, fmtHourLabel, fmtKwh, fmtNumber, fmtTime, fmtTimestamp, fmtWatts, pctChange} from '../lib/format';
import {AnimatedNumber, CHART_COLORS, EnergyBarChart, WattsAreaChart} from '../components/charts';
import {
  BanknotesIcon,
  BoltIcon,
  CalendarDaysIcon,
  ChartBarIcon,
} from '@heroicons/react/24/outline';
import {MetricCard, PageFrame, PageHeader} from '../components/widgets';
import {BrandMark} from '../components/brand';
import type {Device} from '../lib/types';

interface DeviceRow extends Record<string, unknown> {
  id: string;
  device: Device;
  name: string;
  watts: number;
  todayKwh: number;
  cost: number;
}

export default function OverviewPage() {
  const state = useEnergyStore();
  const navigate = useNavigate();
  const {samples, devices, settings} = state;
  const tariff = settings.tariffBrlPerKwh;
  const now = useNow(10_000);
  const todayStart = startOfDay(now);

  const today = energyInWindow(samples, todayStart, now, tariff);
  const yesterdayWindow = energyInWindow(samples, addDays(todayStart, -1), todayStart, tariff);
  const week = energyInWindow(samples, addDays(todayStart, -6), now, tariff);
  const month = energyInWindow(samples, startOfDay(new Date(now.getFullYear(), now.getMonth(), 1)), now, tariff);
  const totalWatts = currentTotalWatts(samples, now);
  const latestMap = useMemo(() => latestByDevice(samples), [samples]);
  const onlineCount = devices.filter(
    d =>
      effectiveConnectionStatus(d.connectionStatus, latestMap.get(d.id)?.timestamp, now.getTime()) ===
      'online',
  ).length;

  const todayChange = pctChange(today.kwh, yesterdayWindow.kwh);
  const prevWeek = energyInWindow(samples, addDays(todayStart, -13), addDays(todayStart, -6), tariff);
  const weekChange = pctChange(week.kwh, prevWeek.kwh);
  const prevMonthWindow = energyInWindow(
    samples,
    startOfDay(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
    startOfDay(new Date(now.getFullYear(), now.getMonth(), 1)),
    tariff,
  );
  const monthChange = pctChange(month.kwh, prevMonthWindow.kwh);
  const lastSampleAt = samples.length > 0 ? samples[samples.length - 1].timestamp : null;
  const demandPct = Math.round((totalWatts / 10000) * 100);

  const hourly = useMemo(
    () =>
      bucketize(samples, todayStart, addDays(todayStart, 1), 3_600_000, fmtHourLabel)
        .filter(b => new Date(b.start) <= new Date())
        .map(b => ({
          label: b.label,
          value: Math.round(b.avgWatts),
        })),
    [samples, todayStart],
  );

  // Trailing live curve (last 30 min) replacing the old readings list.
  const liveSeries = useMemo(
    () =>
      livePowerSeries(samples, now.getTime() - 30 * 60_000, now.getTime()).map(p => ({
        label: fmtTime(new Date(p.time).toISOString()),
        value: Math.round(p.value),
      })),
    [samples, now],
  );
  const liveStats = useMemo(() => {
    if (liveSeries.length === 0) return null;
    const values = liveSeries.map(p => p.value);
    return {
      min: Math.min(...values),
      max: Math.max(...values),
      avg: Math.round(values.reduce((a, b) => a + b, 0) / values.length),
    };
  }, [liveSeries]);

  const last7 = dailyTotals(samples, 7, now);
  const prev7 = dailyTotals(samples, 14, now).slice(0, 7);
  const comparison = last7.map((d, i) => ({
    label: d.label,
    value: Math.round(d.kwh * 100) / 100,
    previous: Math.round((prev7[i]?.kwh ?? 0) * 100) / 100,
  }));

  const daily14 = dailyTotals(samples, 14, now);
  const topRows: DeviceRow[] = useMemo(
    () =>
      devices
        .map(d => {
          const devSamples = deviceSamples(samples, d.id);
          const e = energyInWindow(devSamples, todayStart, now, tariff);
          const latest = latestByDevice(devSamples).get(d.id);
          return {
            id: d.id,
            device: d,
            name: d.name,
            watts: latest?.watts ?? 0,
            todayKwh: e.kwh,
            cost: e.costBrl,
          };
        })
        .sort((a, b) => b.todayKwh - a.todayKwh),
    [devices, samples, tariff, todayStart],
  );
  const maxToday = Math.max(0.0001, ...topRows.map(r => r.todayKwh));
  const totalTodayKwh = topRows.reduce((sum, r) => sum + r.todayKwh, 0);

  const recentSamples = [...samples].sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, 8);
  const deviceName = (id: string) => devices.find(d => d.id === id)?.name ?? id;

  const topColumns: TableColumn<DeviceRow>[] = [
    {
      key: 'name',
      header: 'Equipamento',
      width: pixel(220),
      renderCell: (item: DeviceRow) => (
        <Button
          label={item.name}
          variant="ghost"
          size="sm"
          onClick={() => navigate(`/equipamentos/${item.id}`)}
        />
      ),
    },
    {
      key: 'todayKwh',
      header: 'Consumo hoje',
      width: proportional(1),
      renderCell: (item: DeviceRow) => (
        <VStack gap={1}>
          <ProgressBar value={item.todayKwh} max={maxToday} label={fmtKwh(item.todayKwh)} isLabelHidden />
          <Text type="supporting">{fmtKwh(item.todayKwh)}</Text>
        </VStack>
      ),
    },
    {
      key: 'watts',
      header: 'Potência atual',
      width: pixel(130),
      renderCell: (item: DeviceRow) => fmtWatts(item.watts),
    },
    {
      key: 'cost',
      header: 'Custo hoje',
      width: pixel(120),
      renderCell: (item: DeviceRow) => fmtBrl(item.cost),
    },
  ];

  interface RecentRow extends Record<string, unknown> {
    id: string;
    when: string;
    device: string;
    watts: string;
    voltage: string;
  }
  const recentRows: RecentRow[] = recentSamples.map(s => ({
    id: s.id,
    when: fmtTimestamp(s.timestamp),
    device: deviceName(s.deviceId),
    watts: fmtWatts(s.watts),
    voltage: s.voltageV != null ? `${fmtNumber(s.voltageV, 0)} V` : '—',
  }));
  const recentColumns: TableColumn<RecentRow>[] = [
    {key: 'when', header: 'Quando', width: pixel(150)},
    {key: 'device', header: 'Equipamento', width: proportional(1)},
    {key: 'watts', header: 'Potência', width: pixel(110)},
    {key: 'voltage', header: 'Tensão', width: pixel(100)},
  ];

  return (
    <PageFrame>
      <PageHeader
        eyebrow="Ao vivo"
        title="Central de energia"
        description="Potência, consumo e custo da residência, atualizados em tempo real."
        actions={
          <Button
            label="Atualizar"
            variant="secondary"
            icon={<Icon icon={RefreshIcon} size="sm" />}
            onClick={() => window.location.reload()}
          />
        }
      />

      {devices.length === 0 ? (
        <Card elevation="med" padding={8} className="eh-empty">
          <HStack gap={8} vAlign="center" hAlign="between" wrap="wrap">
            <VStack gap={3} maxWidth={560}>
              <BrandMark size={56} glow />
              <Heading level={2} accessibilityLevel={2}>
                Sua central está pronta para os primeiros watts.
              </Heading>
              <Text type="body" color="secondary">
                Cadastre um equipamento ou baixe o agente para este computador.
                A partir da primeira medição real, esta tela ganha vida — sem
                dados simulados.
              </Text>
              <HStack gap={2} wrap="wrap">
                <Button
                  label="Baixar agente (.exe)"
                  variant="primary"
                  href="/agent/EnergyHubAgent.exe"
                />
                <Button
                  label="Adicionar equipamento"
                  variant="secondary"
                  onClick={() => navigate('/equipamentos/novo')}
                />
              </HStack>
            </VStack>
            <VStack gap={2}>
              <Text className="eh-eyebrow">Como começar</Text>
              <Text type="supporting" color="secondary">
                1. Rode o agente no PC e entre com sua conta Editor.
              </Text>
              <Text type="supporting" color="secondary">
                2. Ou cadastre um medidor MQTT/Midea em Equipamentos.
              </Text>
              <Text type="supporting" color="secondary">
                3. A telemetria aparece aqui em segundos.
              </Text>
            </VStack>
          </HStack>
        </Card>
      ) : null}

      <Card elevation="med" padding={6} className="eh-live-card">
        <Grid columns={{minWidth: 320, max: 2, repeat: 'fit'}} gap={8}>
          <VStack gap={4}>
            <HStack gap={3} vAlign="center" wrap="wrap">
              <HStack gap={2} vAlign="center" className="eh-live-pill">
                <Text type="supporting">Ao vivo</Text>
              </HStack>
              <Text type="supporting" color="secondary">
                {onlineCount} de {devices.length} equipamentos online
                {lastSampleAt ? ` · ${fmtTime(lastSampleAt)}` : ''}
              </Text>
            </HStack>
            <VStack gap={1}>
              <Text className="eh-eyebrow">Potência total agora</Text>
              <Heading level={1} type="display-1" className="eh-live-number">
                <AnimatedNumber value={totalWatts} format={fmtWatts} />
              </Heading>
            </VStack>
            <HStack gap={6} wrap="wrap">
              <VStack gap={0}>
                <Text className="eh-eyebrow">Hoje</Text>
                <Text type="large">{fmtKwh(today.kwh)}</Text>
                <Text type="supporting" color="secondary">
                  {fmtBrl(today.costBrl)}
                </Text>
              </VStack>
              <VStack gap={0}>
                <Text className="eh-eyebrow">7 dias</Text>
                <Text type="large">{fmtKwh(week.kwh)}</Text>
                <Text type="supporting" color="secondary">
                  {fmtBrl(week.costBrl)}
                </Text>
              </VStack>
              <VStack gap={0}>
                <Text className="eh-eyebrow">Mês</Text>
                <Text type="large">{fmtKwh(month.kwh)}</Text>
                <Text type="supporting" color="secondary">
                  {fmtBrl(month.costBrl)}
                </Text>
              </VStack>
            </HStack>
            <VStack gap={2}>
              <HStack hAlign="between" gap={3}>
                <Text type="supporting" color="secondary">
                  Demanda de referência
                </Text>
                <Text type="supporting">{demandPct}% de 10 kW</Text>
              </HStack>
              <ProgressBar value={totalWatts} max={10000} label="Demanda atual" isLabelHidden />
            </VStack>
          </VStack>

          <VStack gap={2}>
            <HStack hAlign="between" vAlign="center">
              <Text className="eh-eyebrow">Potência total — últimos 30 min</Text>
              <Text type="supporting" color="secondary">
                ao vivo
              </Text>
            </HStack>
            {liveSeries.length > 1 ? (
              <>
                <WattsAreaChart data={liveSeries} name="Watts totais" height={170} animate />
                {liveStats ? (
                  <HStack gap={5} wrap="wrap">
                    <VStack gap={0}>
                      <Text className="eh-eyebrow">Mínimo</Text>
                      <Text type="body" weight="semibold">
                        {fmtWatts(liveStats.min)}
                      </Text>
                    </VStack>
                    <VStack gap={0}>
                      <Text className="eh-eyebrow">Média</Text>
                      <Text type="body" weight="semibold">
                        {fmtWatts(liveStats.avg)}
                      </Text>
                    </VStack>
                    <VStack gap={0}>
                      <Text className="eh-eyebrow">Máximo</Text>
                      <Text type="body" weight="semibold">
                        {fmtWatts(liveStats.max)}
                      </Text>
                    </VStack>
                  </HStack>
                ) : null}
              </>
            ) : (
              <Text type="body" color="secondary">
                Assim que as medições recentes chegarem, a curva ao vivo aparece aqui.
              </Text>
            )}
          </VStack>
        </Grid>
      </Card>

      <Grid columns={{minWidth: 240, max: 4, repeat: 'fit'}} gap={4}>
        <MetricCard
          label="Potência total atual"
          icon={<Icon icon={BoltIcon} size="sm" color="accent" />}
          numericValue={totalWatts}
          format={fmtWatts}
          note={`${onlineCount} de ${devices.length} equipamentos online`}
          sparkline={hourly.map(h => h.value)}
        />
        <MetricCard
          label="Consumo hoje"
          icon={<Icon icon={CalendarDaysIcon} size="sm" color="accent" />}
          numericValue={today.kwh}
          format={fmtKwh}
          trendPct={todayChange}
          trendLabel="vs. ontem"
          note={todayChange === null ? 'Sem dia anterior completo para comparar' : undefined}
          sparkline={daily14.map(d => d.kwh)}
          sparkColor={CHART_COLORS.energy}
        />
        <MetricCard
          label="Últimos 7 dias"
          icon={<Icon icon={ChartBarIcon} size="sm" color="accent" />}
          numericValue={week.kwh}
          format={fmtKwh}
          trendPct={weekChange}
          trendLabel="vs. semana anterior"
          note={`Custo estimado: ${fmtBrl(week.costBrl)}`}
          sparkline={last7.map(d => d.kwh)}
          sparkColor={CHART_COLORS.energy}
        />
        <MetricCard
          label="Este mês"
          icon={<Icon icon={BanknotesIcon} size="sm" color="accent" />}
          numericValue={month.kwh}
          format={fmtKwh}
          trendPct={monthChange}
          trendLabel="vs. mês anterior"
          note={`Custo estimado: ${fmtBrl(month.costBrl)} · tarifa ${fmtBrl(tariff)}/kWh`}
          sparkline={daily14.map(d => d.kwh)}
        />
      </Grid>

      <Card padding={6}>
        <VStack gap={4}>
          <HStack hAlign="between" vAlign="center" gap={4} wrap="wrap">
            <VStack gap={1}>
              <Text className="eh-eyebrow">Curva de carga</Text>
              <Heading level={4} accessibilityLevel={2}>
                Consumo ao longo do dia
              </Heading>
            </VStack>
            <Text type="supporting" color="secondary">
              Potência média por hora · todos os equipamentos
            </Text>
          </HStack>
          <WattsAreaChart data={hourly} name="Potência média" />
          <HStack gap={2} vAlign="center">
            <Icon icon={StopIcon} size="xsm" style={{color: CHART_COLORS.watts}} />
            <Text type="supporting" color="secondary">
              Watts médios por hora — picos típicos no banho da manhã e no ar-condicionado à tarde
            </Text>
          </HStack>
        </VStack>
      </Card>

      <Grid columns={{minWidth: 320, max: 2, repeat: 'fit'}} gap={4}>
        <Card padding={6}>
          <VStack gap={4}>
            <VStack gap={1}>
              <Text className="eh-eyebrow">Comparativo</Text>
              <Heading level={4} accessibilityLevel={2}>
                Últimos 7 dias vs. anteriores
              </Heading>
            </VStack>
            <EnergyBarChart data={comparison} showPrevious name="Últimos 7 dias" />
          </VStack>
        </Card>
        <Card padding={6}>
          <VStack gap={4}>
            <VStack gap={1}>
              <Text className="eh-eyebrow">Ranking de hoje</Text>
              <Heading level={4} accessibilityLevel={2}>
                Maiores consumidores
              </Heading>
            </VStack>
            <VStack gap={3}>
              {topRows.slice(0, 5).map((r, index) => (
                <VStack key={r.id} gap={1}>
                  <HStack hAlign="between" vAlign="center" gap={3}>
                    <HStack gap={2} vAlign="center">
                      <Text className="eh-rank">{index + 1}</Text>
                      <Text type="body">{r.name}</Text>
                    </HStack>
                    <Text type="supporting" color="secondary">
                      {totalTodayKwh > 0
                        ? `${fmtNumber((r.todayKwh / totalTodayKwh) * 100, 0)}% · ${fmtKwh(r.todayKwh)}`
                        : fmtKwh(r.todayKwh)}
                    </Text>
                  </HStack>
                  <ProgressBar value={r.todayKwh} max={maxToday} label={r.name} isLabelHidden />
                </VStack>
              ))}
              {topRows.length === 0 ? (
                <Text type="supporting" color="secondary">
                  Nenhum consumo registrado hoje.
                </Text>
              ) : null}
            </VStack>
          </VStack>
        </Card>
      </Grid>

      <Grid columns={{minWidth: 360, max: 2, repeat: 'fit'}} gap={4}>
        <Card padding={6}>
          <VStack gap={4}>
            <VStack gap={1}>
              <Text className="eh-eyebrow">Equipamentos</Text>
              <Heading level={4} accessibilityLevel={2}>
                Maior consumo hoje
              </Heading>
            </VStack>
            <Table<DeviceRow>
              data={topRows}
              columns={topColumns}
              idKey="id"
              density="compact"
              dividers="rows"
              hasHover
            />
          </VStack>
        </Card>
        <Card padding={6}>
          <VStack gap={4}>
            <VStack gap={1}>
              <Text className="eh-eyebrow">Telemetria</Text>
              <Heading level={4} accessibilityLevel={2}>
                Últimas medições
              </Heading>
            </VStack>
            <Table<RecentRow>
              data={recentRows}
              columns={recentColumns}
              idKey="id"
              density="compact"
              dividers="rows"
              hasHover
            />
          </VStack>
        </Card>
      </Grid>
    </PageFrame>
  );
}
