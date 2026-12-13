import {useEffect, useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Badge} from '@astryxdesign/core/Badge';
import {useQuery} from '@tanstack/react-query';
import {updateSettings, useEnergyStore} from '../lib/store';
import {apiHealth} from '../lib/api';
import {INTEGRATION_SOURCES} from '../lib/types';
import {fmtBrl} from '../lib/format';
import {PageFrame, PageHeader} from '../components/widgets';

export default function SettingsPage() {
  const {settings} = useEnergyStore();
  const navigate = useNavigate();
  const [tariffDraft, setTariffDraft] = useState(String(settings.tariffBrlPerKwh).replace('.', ','));
  const [tariffError, setTariffError] = useState<string | undefined>(undefined);
  const [savedNote, setSavedNote] = useState('');

  const health = useQuery({queryKey: ['api-health'], queryFn: apiHealth, retry: false});

  useEffect(() => {
    setTariffDraft(String(settings.tariffBrlPerKwh).replace('.', ','));
  }, [settings.tariffBrlPerKwh]);

  const saveTariff = () => {
    const value = Number(tariffDraft.trim().replace(',', '.'));
    if (!Number.isFinite(value) || value <= 0) {
      setTariffError('Informe uma tarifa válida maior que zero (ex.: 0,92).');
      return;
    }
    setTariffError(undefined);
    updateSettings({tariffBrlPerKwh: value});
    setSavedNote(`Tarifa salva: ${fmtBrl(value)}/kWh. Todos os custos foram recalculados.`);
  };

  const userRaw = localStorage.getItem('energyhub.user');
  const user = userRaw ? (JSON.parse(userRaw) as {name?: string; email?: string}) : null;

  return (
    <PageFrame>
      <PageHeader
        title="Configurações"
        description="Tarifa, simulador de demonstração, integração com a API e conta."
      />

      <Card>
        <VStack gap={4}>
          <Heading level={4} accessibilityLevel={3}>
            Tarifa de energia
          </Heading>
          <Text type="body" color="secondary">
            Valor em R$/kWh usado para estimar o custo de todo o consumo medido.
            Não inclui impostos nem bandeiras tarifárias.
          </Text>
          <HStack gap={3} vAlign="end">
            <TextInput
              label="Tarifa (R$/kWh)"
              inputMode="decimal"
              value={tariffDraft}
              onChange={v => {
                setTariffDraft(v);
                setSavedNote('');
              }}
              isRequired
              status={tariffError ? {type: 'error', message: tariffError} : undefined}
              width={220}
            />
            <Button label="Salvar tarifa" variant="primary" onClick={saveTariff} />
          </HStack>
          {savedNote ? (
            <Badge label={savedNote} variant="success" />
          ) : null}
        </VStack>
      </Card>

      <Card>
        <VStack gap={4}>
          <Heading level={4} accessibilityLevel={3}>
            Agente Windows (este computador)
          </Heading>
          <Text type="body" color="secondary">
            O programa EnergyHubAgent.exe encontra o painel sozinho na rede,
            pede só seu login e já sai enviando a telemetria deste PC (notebook
            só no carregador; desktop sempre). Instale com “iniciar com o
            Windows” marcado e ele roda em segundo plano, mesmo bloqueado.
          </Text>
          <HStack gap={2}>
            <Button label="Baixar EnergyHubAgent.exe" variant="primary" href="/agent/EnergyHubAgent.exe" />
            <Button
              label="Adicionar computador"
              variant="secondary"
              onClick={() => navigate('/equipamentos/novo')}
            />
          </HStack>
        </VStack>
      </Card>

      <Card>
        <VStack gap={4}>
          <Heading level={4} accessibilityLevel={3}>
            Integração com a API (NestJS + PostgreSQL)
          </Heading>
          <HStack gap={2} vAlign="center">
            <Badge
              label={
                health.isPending
                  ? 'Verificando API…'
                  : health.data
                    ? 'API conectada'
                    : 'API indisponível — modo local'
              }
              variant={health.data ? 'success' : 'warning'}
            />
            <Badge label="WebSocket: telemetria ao vivo" variant="info" />
          </HStack>
          <Text type="body" color="secondary">
            Sem a API, o EnergyHub roda 100% no navegador com o simulador local
            (localStorage). Com a API de pé (`docker compose up`), a telemetria
            do backend é mesclada por identificador do equipamento.
          </Text>
          <VStack gap={2}>
            <Text type="body" weight="semibold">
              Conectores ativos
            </Text>
            <HStack gap={2}>
              {INTEGRATION_SOURCES.filter(s =>
                ['mqtt', 'tasmota', 'esphome', 'shelly', 'windows-agent', 'rest'].includes(s.value),
              ).map(s => (
                <Badge key={s.value} label={s.label} variant="success" />
              ))}
            </HStack>
            <Text type="supporting" color="secondary">
              Broker MQTT no ar (docker compose): dispositivos publicam em
              energyhub/&lt;id&gt;/telemetry, Tasmota em tele/&lt;id&gt;/SENSOR, Shelly e
              sensores ESPHome também. Cadastre o equipamento com o
              Identificador = segmento do tópico. Detalhes em docs/mqtt.md.
            </Text>
            <Text type="body" weight="semibold">
              Em breve (contrato pronto)
            </Text>
            <HStack gap={2}>
              {INTEGRATION_SOURCES.filter(s =>
                ['tuya', 'tapo', 'midea', 'zigbee', 'matter', 'snmp'].includes(s.value),
              ).map(s => (
                <Badge key={s.value} label={s.label} variant="neutral" />
              ))}
            </HStack>
          </VStack>
        </VStack>
      </Card>

      <Card>
        <VStack gap={4}>
          <Heading level={4} accessibilityLevel={3}>
            Conta
          </Heading>
          <Text type="body" color="secondary">
            {user
              ? `Sessão local como ${user.name ?? ''} (${user.email ?? ''}). A autenticação real (JWT) é feita pela API.`
              : 'Nenhuma sessão ativa. Entre para vincular sua conta à API.'}
          </Text>
          <HStack gap={2}>
            <Button label={user ? 'Trocar de conta' : 'Entrar'} variant="secondary" onClick={() => navigate('/login')} />
          </HStack>
        </VStack>
      </Card>
    </PageFrame>
  );
}
