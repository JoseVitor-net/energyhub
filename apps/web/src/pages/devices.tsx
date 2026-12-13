import {useMemo, useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Grid} from '@astryxdesign/core/Grid';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Table, proportional, pixel} from '@astryxdesign/core/Table';
import type {TableColumn} from '@astryxdesign/core/Table';
import {deleteDevice, useEnergyStore} from '../lib/store';
import {usePermissions} from '../lib/auth';
import {deviceSamples, effectiveConnectionStatus, energyInWindow, isFreshSample, latestByDevice, startOfDay} from '../lib/energy';
import {useNow} from '../lib/useNow';
import {fmtKwh, fmtWatts} from '../lib/format';
import {DeviceStatus, MetricCard, PageFrame, PageHeader, SourceBadge} from '../components/widgets';
import {BrandMark} from '../components/brand';
import type {Device} from '../lib/types';

interface DeviceRow extends Record<string, unknown> {
  id: string;
  device: Device;
  name: string;
  category: string;
  watts: string;
  today: string;
}

export default function DevicesPage() {
  const {devices, samples, settings} = useEnergyStore();
  const {canEdit} = usePermissions();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const now = useNow(10_000);
  const latest = latestByDevice(samples);
  const todayStart = startOfDay(new Date());

  const rows: DeviceRow[] = useMemo(
    () =>
      devices
        .filter(d => {
          const q = query.trim().toLowerCase();
          if (!q) return true;
          return [d.name, d.manufacturer, d.model, d.category, d.externalId]
            .join(' ')
            .toLowerCase()
            .includes(q);
        })
        .map(d => {
          const last = latest.get(d.id);
          const today = energyInWindow(deviceSamples(samples, d.id), todayStart, new Date(), settings.tariffBrlPerKwh);
          return {
            id: d.id,
            device: d,
            name: d.name,
            category: d.category,
            watts: last && isFreshSample(last.timestamp, now.getTime()) ? fmtWatts(last.watts) : '—',
            today: fmtKwh(today.kwh),
          };
        }),
    [devices, samples, query, settings.tariffBrlPerKwh, latest, todayStart],
  );

  const columns: TableColumn<DeviceRow>[] = [
    {
      key: 'name',
      header: 'Equipamento',
      width: proportional(1),
      renderCell: (item: DeviceRow) => (
        <VStack gap={0}>
          <HStack gap={2} vAlign="center">
            <Button
              label={item.device.name}
              variant="ghost"
              size="sm"
              onClick={() => navigate(`/equipamentos/${item.device.id}`)}
            />
            <SourceBadge device={item.device} />
          </HStack>
          <Text type="supporting" color="secondary">
            {item.device.manufacturer} {item.device.model} · {item.device.externalId}
          </Text>
        </VStack>
      ),
    },
    {key: 'category', header: 'Categoria', width: pixel(150)},
    {
      key: 'device',
      header: 'Estado',
      width: pixel(140),
      renderCell: (item: DeviceRow) => (
        <DeviceStatus
          device={item.device}
          lastSeenAt={latest.get(item.device.id)?.timestamp ?? null}
          now={now}
        />
      ),
    },
    {key: 'watts', header: 'Potência atual', width: pixel(130)},
    {key: 'today', header: 'Energia hoje', width: pixel(130)},
  ];

  if (canEdit) {
    columns.push({
      key: 'id',
      header: 'Ações',
      width: pixel(210),
      renderCell: (item: DeviceRow) =>
        confirmDeleteId === item.id ? (
          <HStack gap={2}>
            <Button
              label="Confirmar exclusão"
              variant="destructive"
              size="sm"
              onClick={() => {
                deleteDevice(item.id);
                setConfirmDeleteId(null);
              }}
            />
            <Button label="Cancelar" variant="ghost" size="sm" onClick={() => setConfirmDeleteId(null)} />
          </HStack>
        ) : (
          <HStack gap={2}>
            <Button
              label="Editar"
              variant="secondary"
              size="sm"
              onClick={() => navigate(`/equipamentos/${item.id}/editar`)}
            />
            <Button
              label="Excluir"
              variant="ghost"
              size="sm"
              onClick={() => setConfirmDeleteId(item.id)}
            />
          </HStack>
        ),
    });
  }

  return (
    <PageFrame>
      <PageHeader
        eyebrow="Inventário"
        title="Equipamentos"
        description={`${devices.length} equipamento(s) cadastrado(s). Cadastro manual — a descoberta automática chega numa fase futura.`}
        actions={
          canEdit ? (
            <Button
              label="Novo equipamento"
              variant="primary"
              onClick={() => navigate('/equipamentos/novo')}
            />
          ) : undefined
        }
      />
      <TextInput
        label="Buscar equipamento"
        isLabelHidden
        placeholder="Buscar por nome, fabricante, modelo ou identificador…"
        value={query}
        onChange={value => setQuery(value)}
        startIcon="search"
        width="100%"
      />
      <Grid columns={{minWidth: 200, max: 4, repeat: 'fit'}} gap={4}>
        <MetricCard label="Equipamentos monitorados" displayValue={String(devices.length)} />
        <MetricCard
          label="Online agora"
          displayValue={String(devices.filter(d => effectiveConnectionStatus(d.connectionStatus, latest.get(d.id)?.timestamp, now.getTime()) === 'online').length)}
          note="StatusDot pulsante na tabela abaixo"
        />
        <MetricCard
          label="Offline"
          displayValue={String(devices.filter(d => d.connectionStatus === 'offline').length)}
        />
        <MetricCard
          label="Com medição hoje"
          displayValue={String(devices.filter(d => deviceSamples(samples, d.id).some(s => new Date(s.timestamp) >= todayStart)).length)}
        />
      </Grid>
      <Card padding={6}>
        <VStack gap={4}>
          <HStack hAlign="between" vAlign="center">
            <VStack gap={1}>
              <Text className="eh-eyebrow">Todos os equipamentos</Text>
              <Heading level={4} accessibilityLevel={2}>
                {rows.length} encontrado(s)
              </Heading>
            </VStack>
            <Text type="supporting" color="secondary">
              Dados reais dos conectores ativos
            </Text>
          </HStack>
          {rows.length === 0 ? (
            <VStack gap={3} padding={6} className="eh-empty">
              <BrandMark size={44} glow />
              <Text type="body" color="secondary">
                Nenhum equipamento encontrado. Cadastre o primeiro para começar
                a receber telemetria real.
              </Text>
              {canEdit ? (
                <HStack>
                  <Button
                    label="Adicionar equipamento"
                    variant="primary"
                    onClick={() => navigate('/equipamentos/novo')}
                  />
                </HStack>
              ) : null}
            </VStack>
          ) : (
            <Table<DeviceRow>
              data={rows}
              columns={columns}
              idKey="id"
              density="balanced"
              dividers="rows"
              hasHover
            />
          )}
        </VStack>
      </Card>
    </PageFrame>
  );
}
