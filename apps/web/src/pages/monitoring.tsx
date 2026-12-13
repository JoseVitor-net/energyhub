import {useNavigate} from 'react-router-dom';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Grid} from '@astryxdesign/core/Grid';
import {Heading} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {Button} from '@astryxdesign/core/Button';
import {Skeleton} from '@astryxdesign/core/Skeleton';
import {Text} from '@astryxdesign/core/Text';
import {useEnergyStore} from '../lib/store';
import {currentTotalWatts, deviceSamples, latestByDevice} from '../lib/energy';
import {fmtNumber, fmtTime, fmtWatts} from '../lib/format';
import {AnimatedNumber} from '../components/charts';
import {DeviceStatus, PageFrame, PageHeader, SourceBadge} from '../components/widgets';

export default function MonitoringPage() {
  const {devices, samples, settings} = useEnergyStore();
  const navigate = useNavigate();
  const latest = latestByDevice(samples);
  const total = currentTotalWatts(samples);
  const lastAt = samples.length > 0 ? samples[samples.length - 1].timestamp : null;

  return (
    <PageFrame>
      <PageHeader
        title="Monitoramento energético"
        description={
          settings.simulatorEnabled
            ? `Atualização ao vivo a cada ${settings.simulatorIntervalSec}s pelo simulador de telemetria.`
            : 'Simulador desligado — ativando nas Configurações volta a atualização em tempo real.'
        }
        actions={
          <Text type="supporting" color="secondary">
            {lastAt ? `Última medição ${fmtTime(lastAt)}` : ''}
          </Text>
        }
      />

      <Card>
        <VStack gap={2}>
          <Heading level={4} accessibilityLevel={3}>
            Potência total da residência
          </Heading>
          <Heading level={1}>
            <AnimatedNumber value={total} format={fmtWatts} />
          </Heading>
          <Text type="supporting" color="secondary">
            Soma da última medição de cada equipamento monitorado.
          </Text>
        </VStack>
      </Card>

      {devices.length === 0 ? (
        <Skeleton height={120} />
      ) : (
        <Grid columns={{minWidth: 280, max: 3, repeat: 'fit'}} gap={4}>
          {devices.map(device => {
            const devSamples = deviceSamples(samples, device.id);
            const last = latest.get(device.id);
            return (
              <Card key={device.id}>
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
                  <DeviceStatus device={device} />
                  <Heading level={2} accessibilityLevel={4}>
                    {last ? <AnimatedNumber value={last.watts} format={fmtWatts} /> : '—'}
                  </Heading>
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
