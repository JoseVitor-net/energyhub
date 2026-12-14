import {useCallback, useEffect, useMemo, useState} from 'react';
import {useNavigate, useParams} from 'react-router-dom';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Grid} from '@astryxdesign/core/Grid';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Table, proportional, pixel} from '@astryxdesign/core/Table';
import type {TableColumn} from '@astryxdesign/core/Table';
import {addManualReading, useEnergyStore} from '../lib/store';
import {
  apiCreateAgentToken,
  apiListAgentTokens,
  apiRevokeAgentToken,
  downloadAgentPackage,
  type AgentTokenRecord,
} from '../lib/api';
import {useSession} from '../lib/auth';
import {usePermissions} from '../lib/auth';
import {Icon} from '@astryxdesign/core/Icon';
import {ArrowDownTrayIcon} from '@heroicons/react/24/outline';
import {
  addDays,
  bucketize,
  deviceSamples,
  energyInWindow,
  isFreshSample,
  latestByDevice,
  onTimeMs,
  startOfDay,
} from '../lib/energy';
import {useNow} from '../lib/useNow';
import {fmtBrl, fmtDurationMs, fmtHourLabel, fmtKwh, fmtNumber, fmtTime, fmtWatts} from '../lib/format';
import {WattsAreaChart} from '../components/charts';
import {DeviceStatus, MetricCard, PageFrame, PageHeader, SourceBadge} from '../components/widgets';

interface ReadingRow extends Record<string, unknown> {
  id: string;
  time: string;
  watts: string;
  voltage: string;
  current: string;
  source: string;
}

/** Local store ids are `api-<apiId>` for API-merged devices. */
function realDeviceId(localId: string): string {
  return localId.startsWith('api-') ? localId.slice(4) : localId;
}

function AgentTokenPanel({deviceId}: {deviceId: string}) {
  const session = useSession();
  const [tokens, setTokens] = useState<AgentTokenRecord[]>([]);
  const [freshToken, setFreshToken] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    if (!session) return;
    try {
      setTokens(await apiListAgentTokens(session.token, deviceId));
    } catch {
      setError('Não consegui listar os tokens do agente.');
    }
  }, [session, deviceId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  if (!session) return null;
  return (
    <Card padding={6}>
      <VStack gap={3}>
        <Heading level={4} accessibilityLevel={3}>
          Token do agente (identidade desta instalação)
        </Heading>
        <Text type="body" color="secondary">
          Cada agente usa seu próprio token — sem compartilhar sua senha pessoal.
          O token vale só para este equipamento, pode ser revogado a qualquer
          momento e é mostrado uma única vez: cole nos Ajustes do agente
          (campo “Token do agente”) ou no pacote configurado.
        </Text>
        {freshToken ? (
          <VStack gap={1}>
            <Text type="body" weight="semibold">
              Novo token (copie agora — não será exibido de novo):
            </Text>
            <Text type="supporting">{freshToken}</Text>
          </VStack>
        ) : null}
        {tokens.map(t => (
          <HStack key={t.id} hAlign="between" vAlign="center" gap={3} wrap="wrap">
            <Text type="supporting" color="secondary">
              {t.label ?? 'Token do agente'} · criado em{' '}
              {new Date(t.createdAt).toLocaleDateString('pt-BR')}
              {t.lastUsedAt ? ` · último uso ${new Date(t.lastUsedAt).toLocaleString('pt-BR')}` : ' · nunca usado'}
            </Text>
            <Button
              label="Revogar"
              variant="ghost"
              size="sm"
              onClick={async () => {
                await apiRevokeAgentToken(session.token, t.id);
                void reload();
              }}
            />
          </HStack>
        ))}
        {error ? (
          <Text type="supporting" color="secondary">
            {error}
          </Text>
        ) : null}
        <HStack>
          <Button
            label={busy ? 'Gerando…' : 'Gerar token para este agente'}
            variant="secondary"
            isDisabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(undefined);
              try {
                const created = await apiCreateAgentToken(session.token, deviceId, 'Agente Windows');
                setFreshToken(created.token);
                void reload();
              } catch {
                setError('Não consegui gerar o token do agente.');
              } finally {
                setBusy(false);
              }
            }}
          />
        </HStack>
      </VStack>
    </Card>
  );
}

export default function DeviceDetailPage() {
  const {id} = useParams();
  const navigate = useNavigate();
  const {devices, samples, settings} = useEnergyStore();
  const {canEdit} = usePermissions();
  const device = devices.find(d => d.id === id);

  const [manualWatts, setManualWatts] = useState('');
  const [manualVoltage, setManualVoltage] = useState('');
  const [manualCurrent, setManualCurrent] = useState('');
  const [manualError, setManualError] = useState<string | undefined>(undefined);
  const [packageError, setPackageError] = useState<string | undefined>(undefined);
  const [packageBusy, setPackageBusy] = useState(false);

  const tariff = settings.tariffBrlPerKwh;
  const now = new Date();
  const todayStart = startOfDay(now);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

  const devSamples = useMemo(
    () => (id ? deviceSamples(samples, id) : []),
    [samples, id],
  );
  const currentTime = useNow(10_000);
  const latest = id ? latestByDevice(devSamples).get(id) : undefined;
  const latestFresh = latest && isFreshSample(latest.timestamp, currentTime.getTime()) ? latest : undefined;
  const today = energyInWindow(devSamples, todayStart, now, tariff);
  const month = energyInWindow(devSamples, monthStart, now, tariff);
  const onMs = onTimeMs(devSamples, todayStart, now);

  const hourly = useMemo(
    () =>
      bucketize(devSamples, todayStart, addDays(todayStart, 1), 3_600_000, fmtHourLabel).map(b => ({
        label: b.label,
        value: Math.round(b.avgWatts),
      })),
    [devSamples, todayStart],
  );

  if (!device) {
    return (
      <PageFrame>
        <PageHeader title="Equipamento não encontrado" />
        <Button label="Voltar para equipamentos" variant="secondary" onClick={() => navigate('/equipamentos')} />
      </PageFrame>
    );
  }

  const recentRows: ReadingRow[] = [...devSamples]
    .reverse()
    .slice(0, 10)
    .map(s => ({
      id: s.id,
      time: fmtTime(s.timestamp),
      watts: fmtWatts(s.watts),
      voltage: s.voltageV != null ? `${fmtNumber(s.voltageV, 0)} V` : '—',
      current: s.currentA != null ? `${fmtNumber(s.currentA, 2)} A` : '—',
      source: s.source === 'simulator' ? 'Simulador' : s.source === 'manual' ? 'Manual' : s.source,
    }));
  const readingColumns: TableColumn<ReadingRow>[] = [
    {key: 'time', header: 'Hora', width: pixel(110)},
    {key: 'watts', header: 'Potência', width: pixel(120)},
    {key: 'voltage', header: 'Tensão', width: proportional(1)},
    {key: 'current', header: 'Corrente', width: proportional(1)},
    {key: 'source', header: 'Fonte', width: pixel(120)},
  ];

  const parseOptional = (v: string): number | null => {
    const trimmed = v.trim().replace(',', '.');
    if (!trimmed) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  };

  const submitReading = (e: React.FormEvent) => {
    e.preventDefault();
    const watts = parseOptional(manualWatts);
    if (watts === null || watts < 0) {
      setManualError('Informe a potência em watts (ex.: 450).');
      return;
    }
    setManualError(undefined);
    addManualReading(device.id, {
      watts,
      voltageV: parseOptional(manualVoltage),
      currentA: parseOptional(manualCurrent),
    });
    setManualWatts('');
    setManualVoltage('');
    setManualCurrent('');
  };

  const infoRows: Array<{label: string; value: string}> = [
    {label: 'Fabricante', value: device.manufacturer || '—'},
    {label: 'Modelo', value: device.model || '—'},
    {label: 'Categoria', value: device.category},
    ...(device.subtype
      ? [
          {
            label: 'Tipo de computador',
            value: device.subtype === 'notebook' ? 'Notebook' : 'Computador (desktop)',
          },
        ]
      : []),
    {label: 'Identificador', value: device.externalId},
    ...(latest?.estimated
      ? [
          {
            label: 'Origem dos watts',
            value:
              device.source === 'windows-agent'
                ? 'Estimado pelo agente (TDP/sensores) — não é medição na tomada'
                : 'Estimado pelo agente',
          },
        ]
      : []),
    ...(latest?.batteryPct != null
      ? [
          {
            label: 'Bateria',
            value: `${latest.batteryPct}%${
              latest.powerState === 'ac_charging'
                ? ' · na tomada, carregando'
                : latest.powerState === 'ac_not_charging'
                  ? ' · na tomada, sem carregar'
                  : latest.powerState === 'battery_discharging'
                    ? ' · só na bateria'
                    : ''
            }`,
          },
        ]
      : []),
    {label: 'Protocolo', value: device.protocol},
    {label: 'Fonte dos dados', value: device.source === 'simulator' ? 'Simulador' : device.source},
    {label: 'Cadastrado em', value: new Date(device.createdAt).toLocaleDateString('pt-BR')},
  ];

  return (
    <PageFrame>
      <PageHeader
        title={device.name}
        description={`${device.manufacturer} ${device.model} · ${device.category}`}
        actions={
          <>
            <SourceBadge device={device} />
            {canEdit ? (
              <Button
                label={packageBusy ? 'Gerando pacote…' : 'Baixar agente configurado'}
                variant="primary"
                icon={<Icon icon={ArrowDownTrayIcon} size="sm" />}
                isDisabled={packageBusy}
                onClick={async () => {
                  setPackageBusy(true);
                  setPackageError(undefined);
                  try {
                    await downloadAgentPackage(realDeviceId(device.id), device.externalId);
                  } catch (err) {
                    setPackageError(
                      err instanceof Error ? err.message : 'Não foi possível gerar o pacote.',
                    );
                  } finally {
                    setPackageBusy(false);
                  }
                }}
              />
            ) : null}
            {canEdit ? (
              <Button
                label="Editar"
                variant="secondary"
                onClick={() => navigate(`/equipamentos/${device.id}/editar`)}
              />
            ) : null}
          </>
        }
      />

      {packageError ? (
        <Text type="body" color="secondary">
          Não consegui gerar o pacote do agente: {packageError}
        </Text>
      ) : null}

      {canEdit && device.source === 'windows-agent' ? (
        <AgentTokenPanel deviceId={realDeviceId(device.id)} />
      ) : null}

      <HStack gap={3} vAlign="center">
        <DeviceStatus device={device} lastSeenAt={latest?.timestamp ?? null} now={currentTime} />
        <Text type="supporting" color="secondary">
          {latest
            ? latestFresh
              ? `Última medição ${fmtTime(latest.timestamp)}`
              : `Sem comunicação desde ${fmtTime(latest.timestamp)} — offline`
            : 'Sem medições registradas'}
        </Text>
      </HStack>

      <Grid columns={{minWidth: 200, max: 5, repeat: 'fit'}} gap={4}>
        <MetricCard
          label="Potência instantânea"
          numericValue={latestFresh?.watts ?? 0}
          format={fmtWatts}
          note={latest && !latestFresh ? 'Offline — última leitura fora da janela ao vivo' : undefined}
        />
        <MetricCard label="Energia hoje" numericValue={today.kwh} format={fmtKwh} />
        <MetricCard
          label="Energia no mês"
          numericValue={month.kwh}
          format={fmtKwh}
          note={`Custo no mês: ${fmtBrl(month.costBrl)}`}
        />
        <MetricCard label="Custo hoje" numericValue={today.costBrl} format={fmtBrl} />
        <MetricCard label="Tempo ligado hoje" displayValue={fmtDurationMs(onMs)} />
      </Grid>

      <Card>
        <VStack gap={4}>
          <Heading level={4} accessibilityLevel={3}>
            Potência ao longo do dia (W)
          </Heading>
          <WattsAreaChart data={hourly} name="Potência média" height={260} />
        </VStack>
      </Card>

      <Grid columns={{minWidth: 340, max: 2, repeat: 'fit'}} gap={4}>
        <Card>
          <VStack gap={4}>
            <Heading level={4} accessibilityLevel={3}>
              Últimas medições
            </Heading>
            <Table<ReadingRow>
              data={recentRows}
              columns={readingColumns}
              idKey="id"
              density="compact"
              dividers="rows"
              hasHover
              emptyState={
                <Text type="supporting" color="secondary">
                  Nenhuma medição ainda. Registre uma leitura manual ou conecte um agente/integração.
                </Text>
              }
            />
          </VStack>
        </Card>

        <VStack gap={4}>
          <Card>
            <VStack gap={3}>
              <Heading level={4} accessibilityLevel={3}>
                Informações do equipamento
              </Heading>
              {infoRows.map(row => (
                <HStack key={row.label} hAlign="between">
                  <Text type="body" color="secondary">
                    {row.label}
                  </Text>
                  <Text type="body">{row.value}</Text>
                </HStack>
              ))}
            </VStack>
          </Card>

          {canEdit ? (
            <Card>
              <form onSubmit={submitReading}>
                <VStack gap={3}>
                  <Heading level={4} accessibilityLevel={3}>
                    Registrar medição manual
                  </Heading>
                  <TextInput
                    label="Potência (W)"
                    inputMode="decimal"
                    placeholder="Ex.: 450"
                    value={manualWatts}
                    onChange={setManualWatts}
                    isRequired
                    status={manualError ? {type: 'error', message: manualError} : undefined}
                    width="100%"
                  />
                  <HStack gap={3}>
                    <TextInput
                      label="Tensão (V)"
                      inputMode="decimal"
                      value={manualVoltage}
                      onChange={setManualVoltage}
                      isOptional
                      width="100%"
                    />
                    <TextInput
                      label="Corrente (A)"
                      inputMode="decimal"
                      value={manualCurrent}
                      onChange={setManualCurrent}
                      isOptional
                      width="100%"
                    />
                  </HStack>
                  <Button label="Salvar medição" variant="primary" type="submit" />
                </VStack>
              </form>
            </Card>
          ) : null}
        </VStack>
      </Grid>
    </PageFrame>
  );
}
