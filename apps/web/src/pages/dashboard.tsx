import {useMemo} from 'react';
import {useNavigate} from 'react-router-dom';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Grid} from '@astryxdesign/core/Grid';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {Button} from '@astryxdesign/core/Button';
import {Divider} from '@astryxdesign/core/Divider';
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
  energyInWindow,
  latestByDevice,
  startOfDay,
} from '../lib/energy';
import {fmtBrl, fmtHourLabel, fmtKwh, fmtNumber, fmtTime, fmtTimestamp, fmtWatts, pctChange} from '../lib/format';
import {AnimatedNumber, CHART_COLORS, EnergyBarChart, WattsAreaChart} from '../components/charts';
import {NavIcon} from '@astryxdesign/core/NavIcon';
import {StatusDot} from '@astryxdesign/core/StatusDot';
import {
  BanknotesIcon,
  BoltIcon,
  CalendarDaysIcon,
  ChartBarIcon,
} from '@heroicons/react/24/outline';
import {MetricCard, PageFrame, PageHeader} from '../components/widgets';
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
  const now = new Date();
  const todayStart = startOfDay(now);

  const today = energyInWindow(samples, todayStart, now, tariff);
  const yesterdayWindow = energyInWindow(samples, addDays(todayStart, -1), todayStart, tariff);
  const week = energyInWindow(samples, addDays(todayStart, -6), now, tariff);
  const month = energyInWindow(samples, startOfDay(new Date(now.getFullYear(), now.getMonth(), 1)), now, tariff);
  const totalWatts = currentTotalWatts(samples);
  const onlineCount = devices.filter(d => d.connectionStatus === 'online').length;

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
        title="Central de energia"
        description="Visão em tempo real do consumo elétrico da residência."
        actions={
          <Button
            label="Atualizar agora"
            variant="secondary"
            icon={<Icon icon={RefreshIcon} size="sm" />}
            onClick={() => window.location.reload()}
          />
        }
      />

      {devices.length === 0 ? (
        <Card elevation="med">
          <VStack gap={3}>
            <Heading level={3} accessibilityLevel={2}>
              Bem-vindo à sua central de energia
            </Heading>
            <Text type="body" color="secondary">
              Nenhum equipamento ainda — e agora só entra dado real. Entre com a
              sua conta EnergyHub, adicione um equipamento (ou baixe o agente
              .exe para este computador) e o consumo aparece aqui em tempo real.
            </Text>
            <HStack gap={2}>
              <Button label="Entrar na conta" variant="primary" onClick={() => navigate('/login')} />
              <Button label="Baixar agente (.exe)" variant="secondary" href="/agent/EnergyHubAgent.exe" />
              <Button label="Adicionar equipamento" variant="ghost" onClick={() => navigate('/equipamentos/novo')} />
            </HStack>
          </VStack>
        </Card>
      ) : null}

      <Card elevation="med" className="eh-hero">
        <Grid columns={{minWidth: 300, max: 2, repeat: 'fit'}} gap={6}>
          <VStack gap={3}>
            <HStack gap={2} vAlign="center">
              <VStack className="eh-breathe">
                <NavIcon icon={<Icon icon={BoltIcon} size="md" />} />
              </VStack>
              <Heading level={3} accessibilityLevel={2}>
                Potência total agora
              </Heading>
            </HStack>
            <Heading level={1} type="display-1">
              <AnimatedNumber value={totalWatts} format={fmtWatts} />
            </Heading>
            <HStack gap={2} vAlign="center">
              <StatusDot
                variant={onlineCount > 0 ? 'success' : 'neutral'}
                label={`${onlineCount} de ${devices.length} equipamentos online`}
                isPulsing={onlineCount > 0}
              />
              <Text type="body" color="secondary">
                {onlineCount} de {devices.length} equipamentos online
                {lastSampleAt ? ` · última medição ${fmtTime(lastSampleAt)}` : ''}
              </Text>
            </HStack>
            <ProgressBar value={totalWatts} max={10000} label="Demanda atual" />
            <Text type="supporting" color="secondary">
              Demanda de referência: 10.000 W (chuveiro + ar-condicionado são os maiores vilões)
            </Text>
          </VStack>
          <VStack gap={2}>
            <Heading level={4} accessibilityLevel={3}>
              Atividade recente — {demandPct}% da demanda
            </Heading>
            {recentSamples.slice(0, 5).map(s => (
              <HStack key={s.id} hAlign="between" vAlign="center">
                <Text type="body" color="secondary">
                  {deviceName(s.deviceId)} · {fmtTime(s.timestamp)}
                </Text>
                <Text type="body" weight="semibold">
                  {fmtWatts(s.watts)}
                </Text>
              </HStack>
            ))}
            <Text type="supporting" color="secondary">
              Atualiza em tempo real · pico típico no banho da manhã
            </Text>
          </VStack>
        </Grid>
      </Card>

      <Card elevation="low">
        <VStack gap={4}>
          <Heading level={3} accessibilityLevel={2}>
            Consumo ao longo do dia
          </Heading>
          <WattsAreaChart data={hourly} name="Potência média" />
          <HStack gap={2} vAlign="center">
            <Icon icon={StopIcon} size="xsm" style={{color: CHART_COLORS.watts}} />
            <Text type="supporting" color="secondary">
              Potência média por hora (W) — todos os equipamentos
            </Text>
          </HStack>
        </VStack>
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

      <Divider />

      <Grid columns={{minWidth: 320, max: 2, repeat: 'fit'}} gap={4}>
        <Card>
          <VStack gap={4}>
            <Heading level={4} accessibilityLevel={3}>
              Consumo diário — últimos 7 dias vs. anteriores
            </Heading>
            <EnergyBarChart data={comparison} showPrevious name="Últimos 7 dias" />
          </VStack>
        </Card>
        <Card>
          <VStack gap={4}>
            <Heading level={4} accessibilityLevel={3}>
              Maiores consumidores hoje
            </Heading>
            <VStack gap={3}>
              {topRows.slice(0, 5).map(r => (
                <VStack key={r.id} gap={1}>
                  <HStack hAlign="between" vAlign="center">
                    <Text type="body">{r.name}</Text>
                    <Text type="supporting" color="secondary">
                      {totalTodayKwh > 0
                        ? `${fmtNumber((r.todayKwh / totalTodayKwh) * 100, 0)}% · ${fmtKwh(r.todayKwh)}`
                        : fmtKwh(r.todayKwh)}
                    </Text>
                  </HStack>
                  <ProgressBar value={r.todayKwh} max={maxToday} label={r.name} isLabelHidden />
                </VStack>
              ))}
            </VStack>
          </VStack>
        </Card>
      </Grid>

      <Divider />

      <Grid columns={{minWidth: 360, max: 2, repeat: 'fit'}} gap={4}>
        <Card>
          <VStack gap={4}>
            <Heading level={4} accessibilityLevel={3}>
              Equipamentos com maior consumo hoje
            </Heading>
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
        <Card>
          <VStack gap={4}>
            <Heading level={4} accessibilityLevel={3}>
              Últimas medições
            </Heading>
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
