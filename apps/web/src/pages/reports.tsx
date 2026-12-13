import {useMemo} from 'react';
import {VStack} from '@astryxdesign/core/Layout';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {Button} from '@astryxdesign/core/Button';
import {Grid} from '@astryxdesign/core/Grid';
import {Table, proportional, pixel} from '@astryxdesign/core/Table';
import type {TableColumn} from '@astryxdesign/core/Table';
import {ProgressBar} from '@astryxdesign/core/ProgressBar';
import {DocumentArrowDownIcon} from '@heroicons/react/24/outline';
import {Icon} from '@astryxdesign/core/Icon';
import {useEnergyStore} from '../lib/store';
import {addDays, deviceSamples, energyInWindow, startOfDay} from '../lib/energy';
import {fmtBrl, fmtKwh, fmtNumber, pctChange} from '../lib/format';
import {MetricCard, PageFrame, PageHeader} from '../components/widgets';

interface ReportRow extends Record<string, unknown> {
  id: string;
  name: string;
  category: string;
  kwh: number;
  share: string;
}

export default function ReportsPage() {
  const {devices, samples, settings} = useEnergyStore();
  const tariff = settings.tariffBrlPerKwh;
  const now = new Date();
  const monthStart = startOfDay(new Date(now.getFullYear(), now.getMonth(), 1));
  const prevMonthStart = startOfDay(new Date(now.getFullYear(), now.getMonth() - 1, 1));

  const month = energyInWindow(samples, monthStart, now, tariff);
  const prevMonth = energyInWindow(samples, prevMonthStart, monthStart, tariff);
  const last30 = energyInWindow(samples, addDays(startOfDay(now), -29), now, tariff);
  const change = pctChange(month.kwh, prevMonth.kwh);

  const rows: ReportRow[] = useMemo(
    () =>
      devices
        .map(d => {
          const e = energyInWindow(deviceSamples(samples, d.id), monthStart, now, tariff);
          return {id: d.id, name: d.name, category: d.category, kwh: e.kwh, share: ''};
        })
        .sort((a, b) => b.kwh - a.kwh),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [devices, samples, tariff],
  );
  const total = rows.reduce((sum, r) => sum + r.kwh, 0);
  const maxKwh = Math.max(0.0001, ...rows.map(r => r.kwh));

  const columns: TableColumn<ReportRow>[] = [
    {key: 'name', header: 'Equipamento', width: proportional(1)},
    {key: 'category', header: 'Categoria', width: pixel(160)},
    {
      key: 'kwh',
      header: 'Energia no mês',
      width: proportional(1),
      renderCell: (item: ReportRow) => (
        <VStack gap={1}>
          <ProgressBar value={item.kwh} max={maxKwh} label={`${item.name}: ${fmtKwh(item.kwh)}`} isLabelHidden />
          <Text type="supporting">{fmtKwh(item.kwh)}</Text>
        </VStack>
      ),
    },
    {
      key: 'share',
      header: 'Participação',
      width: pixel(130),
      renderCell: (item: ReportRow) =>
        total > 0 ? `${fmtNumber((item.kwh / total) * 100, 1)}% · ${fmtBrl(item.kwh * tariff)}` : '—',
    },
  ];

  const exportCsv = () => {
    const header = 'equipamento;categoria;energia_mes_kwh;custo_estimado_brl';
    const lines = rows.map(
      r => `${r.name};${r.category};${r.kwh.toFixed(3).replace('.', ',')};${(r.kwh * tariff).toFixed(2).replace('.', ',')}`,
    );
    const blob = new Blob([[header, ...lines].join('\n')], {type: 'text/csv;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'energyhub-relatorio-mensal.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <PageFrame>
      <PageHeader
        title="Relatórios"
        description="Resumo mensal de energia e custos por equipamento, com exportação."
        actions={
          <Button
            label="Exportar CSV"
            variant="primary"
            icon={<Icon icon={DocumentArrowDownIcon} size="sm" />}
            onClick={exportCsv}
          />
        }
      />

      <Grid columns={{minWidth: 220, max: 4, repeat: 'fit'}} gap={4}>
        <MetricCard
          label="Energia neste mês"
          numericValue={month.kwh}
          format={fmtKwh}
          note={
            change === null
              ? 'Sem mês anterior completo'
              : `${change >= 0 ? '+' : ''}${fmtNumber(change, 1)}% vs. mês anterior (${fmtKwh(prevMonth.kwh)})`
          }
        />
        <MetricCard label="Custo estimado no mês" numericValue={month.costBrl} format={fmtBrl} />
        <MetricCard
          label="Últimos 30 dias"
          numericValue={last30.kwh}
          format={fmtKwh}
          note={`Custo: ${fmtBrl(last30.costBrl)}`}
        />
        <MetricCard
          label="Tarifa aplicada"
          displayValue={`${fmtBrl(tariff)}/kWh`}
          note="Configurável em Configurações"
        />
      </Grid>

      <Card>
        <VStack gap={4}>
          <Heading level={4} accessibilityLevel={3}>
            Consumo mensal por equipamento
          </Heading>
          <Table<ReportRow>
            data={rows}
            columns={columns}
            idKey="id"
            density="balanced"
            dividers="rows"
            hasHover
          />
        </VStack>
      </Card>

      <Text type="supporting" color="secondary">
        Estimativas calculadas pela integração das amostras de potência no tempo,
        sem impostos ou bandeiras tarifárias além da tarifa configurada.
      </Text>
    </PageFrame>
  );
}
