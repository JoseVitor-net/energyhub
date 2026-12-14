import {useNavigate} from 'react-router-dom';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Grid} from '@astryxdesign/core/Grid';
import {Heading} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {Button} from '@astryxdesign/core/Button';
import {Text} from '@astryxdesign/core/Text';
import {useEnergyStore} from '../lib/store';
import {addDays, bucketize, currentTotalWatts, deviceSamples, effectiveConnectionStatus, latestByDevice, startOfDay} from '../lib/energy';
import {useNow} from '../lib/useNow';
import {fmtHourLabel, fmtNumber, fmtTime, fmtWatts} from '../lib/format';
import {AnimatedNumber, Sparkline} from '../components/charts';
import {ProgressBar} from '@astryxdesign/core/ProgressBar';
import {DeviceStatus, PageFrame, PageHeader, SourceBadge} from '../components/widgets';
import {BrandMark} from '../components/brand';

export default function MonitoringPage() {
  const {devices, samples} = useEnergyStore();
  const navigate = useNavigate();
  const now = useNow(10_000);
  const latest = latestByDevice(samples);
  const total = currentTotalWatts(samples, now);
  const statusOf = (d: (typeof devices)[number]) =>
    effectiveConnectionStatus(d.connectionStatus, latest.get(d.id)?.timestamp, now.getTime());
  const lastAt = samples.length > 0 ? samples[samples.length - 1].timestamp : null;

  return (
    <PageFrame>
      <PageHeader
        eyebrow="Tempo real"
        title="Monitoramento energético"
        description="Atualização ao vivo dos seus dispositivos: agente Windows, MQTT e Midea."
        actions={
          <Text type="supporting" color="secondary">
            {lastAt ? `Última medição ${fmtTime(lastAt)}` : ''}
          </Text>
        }
      />

      <Grid columns={{minWidth: 300, max: 3, repeat: 'fit'}} gap={4}>
        <Card elevation="med" padding={6} className="eh-live-card">
          <VStack gap={2}>
            <Text className="eh-eyebrow">Potência total da residência</Text>
            <Heading level={1} type="display-1" className="eh-live-number">
              <AnimatedNumber value={total} format={fmtWatts} />
            </Heading>
            <Text type="supporting" color="secondary">
              Soma dos equipamentos comunicando agora — quem fica offline sai da conta.
            </Text>
          </VStack>
        </Card>
        <Card elevation="low">
          <VStack gap={3}>
            <Heading level={4} accessibilityLevel={3}>
              Demanda atual
            </Heading>
            <Heading level={2} accessibilityLevel={4}>
              {Math.round((total / 10000) * 100)}%
            </Heading>
            <ProgressBar value={total} max={10000} label="Demanda atual em watts" />
            <Text type="supporting" color="secondary">
              de 10.000 W de referência · chuveiro e ar-condicionado lideram o pico
            </Text>
          </VStack>
        </Card>
        <Card elevation="low">
          <VStack gap={3}>
            <Heading level={4} accessibilityLevel={3}>
              Rede de equipamentos
            </Heading>
            <VStack gap={1}>
              <Text type="body">
                {devices.filter(d => statusOf(d) === 'online').length} online ·{' '}
                {devices.filter(d => statusOf(d) === 'offline').length} offline
              </Text>
              <Text type="supporting" color="secondary">
                Agente Windows e conectores (MQTT/Midea) enviando amostras em tempo real
              </Text>
              <Text type="supporting" color="secondary">
                Pico do dia costuma vir do chuveiro (manhã) e do ar-condicionado (tarde).
              </Text>
            </VStack>
          </VStack>
        </Card>
      </Grid>

      {devices.length === 0 ? (
        <Card padding={8} className="eh-empty">
          <VStack gap={3}>
            <BrandMark size={48} glow />
            <Heading level={4} accessibilityLevel={3}>
              Nenhum equipamento monitorado ainda
            </Heading>
            <Text type="body" color="secondary">
              Adicione um equipamento ou baixe o agente (.exe) para este
              computador — as medições reais aparecem aqui ao vivo.
            </Text>
            <HStack gap={2}>
              <Button label="Adicionar equipamento" variant="primary" onClick={() => navigate('/equipamentos/novo')} />
              <Button label="Baixar agente (.exe)" variant="secondary" href="/agent/EnergyHubAgent.exe" />
            </HStack>
          </VStack>
        </Card>
      ) : (
        <Grid columns={{minWidth: 280, max: 3, repeat: 'fit'}} gap={4}>
          {devices.map(device => {
            const devSamples = deviceSamples(samples, device.id);
            const last = latest.get(device.id);
            const dayStart = startOfDay(new Date());
            const spark = bucketize(devSamples, dayStart, addDays(dayStart, 1), 3_600_000, fmtHourLabel)
              .filter(b => new Date(b.start) <= new Date())
              .map(b => Math.round(b.avgWatts));
            return (
              <Card key={device.id} padding={5} className="eh-tile">
                <VStack gap={3}>
                  <HStack hAlign="between" vAlign="start">
                    <VStack gap={1}>
                      <Heading level={4} accessibilityLevel={3}>
                        {device.name}
                      </Heading>
                      <Text type="supporting" color="secondary">
                        {device.manufacturer} · {device.category}
                      </Text>
                    </VStack>
                    <SourceBadge device={device} />
                  </HStack>
                  <DeviceStatus device={device} lastSeenAt={last?.timestamp ?? null} now={now} />
                  <Heading level={2} accessibilityLevel={4}>
                    {last ? <AnimatedNumber value={last.watts} format={fmtWatts} /> : '—'}
                  </Heading>
                  {last?.estimated ? (
                    <Text type="supporting" color="secondary">
                      estimado pelo agente
                      {last.batteryPct != null ? ` · bateria ${last.batteryPct}%` : ''}
                    </Text>
                  ) : null}
                  {spark.length > 1 ? <Sparkline data={spark} /> : null}
                  <Text type="supporting" color="secondary">
                    {last
                      ? `${last.voltageV != null ? `${fmtNumber(last.voltageV, 0)} V` : '—'} · ${
                          last.currentA != null ? `${fmtNumber(last.currentA, 2)} A` : '—'
                        } · ${fmtTime(last.timestamp)}`
                      : 'Sem medições ainda'}
                  </Text>
                  <HStack gap={2}>
                    <Button
                      label="Detalhes"
                      variant="secondary"
                      size="sm"
                      onClick={() => navigate(`/equipamentos/${device.id}`)}
                    />
                    <Text type="supporting" color="secondary">
                      {devSamples.length} medições
                    </Text>
                  </HStack>
                </VStack>
              </Card>
            );
          })}
        </Grid>
      )}
    </PageFrame>
  );
}
