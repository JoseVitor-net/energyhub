import {useState} from 'react';
import {useNavigate, useParams} from 'react-router-dom';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Selector} from '@astryxdesign/core/Selector';
import {addDevice, updateDevice, useEnergyStore} from '../lib/store';
import {usePermissions} from '../lib/auth';
import {DEVICE_CATEGORIES, INTEGRATION_SOURCES} from '../lib/types';
import type {TelemetrySource} from '../lib/types';
import {PageFrame, PageHeader} from '../components/widgets';
import {pairMidea} from '../lib/api';

/**
 * Device create/edit form — frame adapted from the Astryx `contact-form`
 * template (single-column form, full-width submit), fields per spec §6.
 * Electrical fields are optional by design.
 */
export default function DeviceFormPage() {
  const {id} = useParams();
  const navigate = useNavigate();
  const {devices} = useEnergyStore();
  const {canEdit} = usePermissions();
  const existing = id ? devices.find(d => d.id === id) : undefined;
  const isEdit = Boolean(existing);

  const [name, setName] = useState(existing?.name ?? '');
  const [manufacturer, setManufacturer] = useState(existing?.manufacturer ?? '');
  const [model, setModel] = useState(existing?.model ?? '');
  const [category, setCategory] = useState(existing?.category ?? '');
  const [subtype, setSubtype] = useState(existing?.subtype ?? 'notebook');
  const [pairEmail, setPairEmail] = useState('');
  const [pairPassword, setPairPassword] = useState('');
  const [pairRegion, setPairRegion] = useState('AUTO');
  const [pairIp, setPairIp] = useState('');
  const [pairBusy, setPairBusy] = useState(false);
  const [pairResult, setPairResult] = useState<{ok: boolean; text: string} | null>(null);
  const [externalId, setExternalId] = useState(existing?.externalId ?? '');
  const [protocol, setProtocol] = useState(existing?.protocol ?? '');
  const [source, setSource] = useState(existing?.source ?? 'manual');
  const [nameError, setNameError] = useState<string | undefined>(undefined);

  if (!canEdit) {
    return (
      <PageFrame>
        <PageHeader title="Sem permissão" />
        <Text type="body" color="secondary">
          Seu perfil é somente leitura. Peça ao administrador para alterar seu
          perfil para Editor ou Administrador.
        </Text>
        <Button label="Voltar para equipamentos" variant="secondary" onClick={() => navigate('/equipamentos')} />
      </PageFrame>
    );
  }

  if (id && !existing) {
    return (
      <PageFrame>
        <PageHeader title="Equipamento não encontrado" />
        <Button label="Voltar para equipamentos" variant="secondary" onClick={() => navigate('/equipamentos')} />
      </PageFrame>
    );
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setNameError('Informe o nome do equipamento.');
      return;
    }
    const payload = {
      name: name.trim(),
      manufacturer: manufacturer.trim(),
      model: model.trim(),
      category: category || 'Outros',
      subtype: category === 'Computadores' ? subtype || 'notebook' : undefined,
      externalId:
        externalId.trim() || `DEV-${Math.floor(Math.random() * 9000 + 1000).toString()}`,
      protocol: protocol.trim() || 'Manual',
      source: (source || 'manual') as TelemetrySource,
    };
    if (existing) {
      updateDevice(existing.id, payload);
      navigate(`/equipamentos/${existing.id}`);
    } else {
      const created = addDevice(payload);
      navigate(`/equipamentos/${created.id}`);
    }
  };

  return (
    <PageFrame>
      <PageHeader
        title={isEdit ? 'Editar equipamento' : 'Novo equipamento'}
        description="Cadastro manual. Campos elétricos são opcionais e podem ser informados depois pelas integrações."
      />
      <form onSubmit={handleSubmit}>
        <Card elevation="low">
          <VStack gap={4}>
          <TextInput
            label="Nome"
            placeholder="Ex.: Ar-condicionado da sala"
            value={name}
            onChange={value => {
              setName(value);
              setNameError(undefined);
            }}
            isRequired
            status={nameError ? {type: 'error', message: nameError} : undefined}
            width="100%"
          />
          <HStack gap={4}>
            <TextInput
              label="Fabricante"
              placeholder="Ex.: Philco"
              value={manufacturer}
              onChange={setManufacturer}
              isOptional
              width="100%"
            />
            <TextInput
              label="Modelo"
              placeholder="Ex.: PAC12000"
              value={model}
              onChange={setModel}
              isOptional
              width="100%"
            />
          </HStack>
          <HStack gap={4}>
            <Selector
              label="Categoria"
              options={DEVICE_CATEGORIES}
              value={category || undefined}
              onChange={v => {
                setCategory(v ?? '');
                if (v === 'Computadores') setSource('windows-agent' as TelemetrySource);
              }}
              placeholder="Selecione…"
              width="100%"
            />
            <TextInput
              label="Identificador"
              placeholder="Ex.: SIM-001 ou MAC/serial"
              value={externalId}
              onChange={setExternalId}
              isOptional
              description="Identificador único no fabricante/protocolo. Gerado se vazio."
              width="100%"
            />
          </HStack>
          <HStack gap={4}>
            <TextInput
              label="Protocolo"
              placeholder="Ex.: Wi-Fi, Zigbee, MQTT"
              value={protocol}
              onChange={setProtocol}
              isOptional
              width="100%"
            />
            <Selector
              label="Fonte dos dados"
              options={INTEGRATION_SOURCES.map(s => ({value: s.value, label: s.label}))}
              value={source}
              onChange={v => setSource((v ?? 'manual') as TelemetrySource)}
              width="100%"
            />
          </HStack>
          {category === 'Computadores' ? (
            <Selector
              label="Tipo de computador"
              options={[
                {value: 'notebook', label: 'Notebook (envia só no carregador)'},
                {value: 'desktop', label: 'Computador desktop (sempre no plugue)'},
              ]}
              value={subtype}
              onChange={v => setSubtype(v ?? 'notebook')}
              description="Notebook na bateria não consome energia da casa — o agente dele só envia medições com o carregador conectado."
              width="100%"
            />
          ) : null}
          <Text type="supporting" color="secondary">
            Nesta fase Manual, Agente Windows e API REST produzem dados. As
            demais fontes aparecem como contrato pronto para conectores futuros.
          </Text>
          {category === 'Computadores' ? (
            <Card elevation="low">
              <VStack gap={3}>
                <Heading level={4} accessibilityLevel={3}>
                  Agente Windows — baixar e rodar neste computador
                </Heading>
                <Text type="body" color="secondary">
                  1) Baixe o **programa (.exe)** — recomendado: abre um painel com login/senha na tela, sem
                  instalar nada. Ou baixe o pacote (.zip) com a versão script. 2) Se usar o .zip, baixe a
                  configuração pronta e coloque ao lado do agent.mjs. 3) No programa, digite e-mail/senha e
                  clique **Conectar e iniciar** — ele cadastra este PC e instala a inicialização com o
                  Windows. (Versão script: <Text type="body" weight="semibold">node agent.mjs --setup</Text>{' '}
                  + install.ps1 como Admin.) O agente{' '}
                  {subtype === 'notebook'
                    ? 'de notebook só envia quando o carregador está conectado'
                    : 'de desktop envia sempre (está sempre no plugue)'}
                  .
                </Text>
                <HStack gap={2} wrap="wrap">
                  <Button label="Baixar programa (.exe)" variant="primary" href="/agent/EnergyHubAgent.exe" />
                  <Button label="Baixar agente (.zip)" variant="ghost" href="/agent/energyhub-agent.zip" />
                  <Button
                    label="Baixar configuração pronta"
                    variant="secondary"
                    onClick={() => {
                      const isNotebook = subtype !== 'desktop';
                      const config = {
                        apiUrl:
                          (import.meta.env.VITE_API_URL as string | undefined) ??
                          'http://localhost:3001',
                        email: '',
                        password: '',
                        userName: 'Agente Windows',
                        deviceName: name.trim() || 'Meu PC',
                        externalId: externalId.trim() || 'PC-MEU-PC',
                        deviceType: isNotebook ? 'notebook' : 'desktop',
                        intervalSec: 5,
                        cpuTdpW: isNotebook ? 15 : 65,
                        gpuTdpW: 0,
                        baseWatts: isNotebook ? 5 : 40,
                        monitorCount: 1,
                        monitorWattsEach: isNotebook ? 5 : 18,
                      };
                      const blob = new Blob([JSON.stringify(config, null, 2)], {
                        type: 'application/json',
                      });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = 'agent.config.json';
                      a.click();
                      URL.revokeObjectURL(url);
                    }}
                  />
                </HStack>
              </VStack>
            </Card>
          ) : null}
          {category === 'Climatização' ? (
            <Card elevation="low">
              <VStack gap={3}>
                <Heading level={4} accessibilityLevel={3}>
                  Vincular conta SmartHome (Midea)
                </Heading>
                <Text type="body" color="secondary">
                  Para o conector Midea parear o ar-condicionado (protocolo V3), ele faz login uma vez na
                  nuvem SmartHome com estas credenciais, busca token/key do aparelho e passa a falar só na
                  rede local. A senha **não fica salva** no painel nem no conector — só o token do aparelho,
                  no arquivo local do conector. Conta criada com Google? Defina uma senha para o mesmo
                  e-mail dentro do app SmartHome (conta → segurança) e use e-mail+senha aqui.
                </Text>
                <HStack gap={3}>
                  <TextInput
                    label="E-mail SmartHome"
                    type="email"
                    placeholder="voce@exemplo.com"
                    value={pairEmail}
                    onChange={setPairEmail}
                    autoComplete="username"
                    width="100%"
                  />
                  <TextInput
                    label="Senha SmartHome"
                    type="password"
                    placeholder="Senha da conta"
                    value={pairPassword}
                    onChange={setPairPassword}
                    autoComplete="current-password"
                    width="100%"
                  />
                </HStack>
                <HStack gap={3}>
                  <Selector
                    label="Região da conta"
                    options={[
                      {value: 'AUTO', label: 'Automático (testa US → DE → KR)'},
                      {value: 'US', label: 'Américas (US)'},
                      {value: 'DE', label: 'Europa (DE)'},
                      {value: 'KR', label: 'Ásia (KR)'},
                    ]}
                    value={pairRegion}
                    onChange={v => setPairRegion(v ?? 'AUTO')}
                    width="100%"
                  />
                  <TextInput
                    label="IP do ar-condicionado"
                    placeholder="Opcional (ex.: 192.168.0.58)"
                    value={pairIp}
                    onChange={setPairIp}
                    isOptional
                    description="Vazio = usa o IP configurado no conector."
                    width="100%"
                  />
                </HStack>
                <HStack gap={2}>
                  <Button
                    label="Conectar e parear"
                    variant="primary"
                    isLoading={pairBusy}
                    onClick={async () => {
                      const token = localStorage.getItem('energyhub.accessToken');
                      if (!token) {
                        setPairResult({
                          ok: false,
                          text: 'Entre primeiro com a sua conta EnergyHub (botão Conta) — o pareamento usa a API local.',
                        });
                        return;
                      }
                      if (!pairEmail.trim() || !pairPassword) {
                        setPairResult({ok: false, text: 'Informe e-mail e senha SmartHome.'});
                        return;
                      }
                      setPairBusy(true);
                      setPairResult(null);
                      const result = await pairMidea(token, {
                        email: pairEmail.trim(),
                        password: pairPassword,
                        region: pairRegion,
                        ip: pairIp.trim() || undefined,
                      });
                      setPairBusy(false);
                      if (result?.ok && result.device) {
                        setPairResult({
                          ok: true,
                          text: `Pareado: ${result.device.name ?? 'ar-condicionado'} em ${result.device.ip} (id ${result.device.id}). Salve o equipamento — a telemetria já está a caminho.`,
                        });
                      } else {
                        setPairResult({
                          ok: false,
                          text: result?.error ?? 'Falha ao parear (timeout ou conector offline).',
                        });
                      }
                    }}
                  />
                </HStack>
                {pairResult ? (
                  <Text type="body" color={pairResult.ok ? 'secondary' : 'secondary'}>
                    {pairResult.ok ? '✓ ' : '✗ '}
                    {pairResult.text}
                  </Text>
                ) : null}
              </VStack>
            </Card>
          ) : null}
          <HStack gap={2}>
            <Button label={isEdit ? 'Salvar alterações' : 'Cadastrar equipamento'} variant="primary" type="submit" />
            <Button
              label="Cancelar"
              variant="secondary"
              onClick={() => navigate(existing ? `/equipamentos/${existing.id}` : '/equipamentos')}
            />
          </HStack>
          </VStack>
        </Card>
      </form>
    </PageFrame>
  );
}
