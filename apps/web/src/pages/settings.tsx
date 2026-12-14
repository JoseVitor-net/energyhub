import {useEffect, useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Badge} from '@astryxdesign/core/Badge';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {updateSettings, useEnergyStore} from '../lib/store';
import {
  API_URL,
  apiChangePassword,
  apiDeletePasskey,
  apiHealth,
  ApiRequestError,
  apiListNotifications,
  apiListPasskeys,
  apiListSessions,
  apiMarkNotificationRead,
  apiPasskeyRegisterOptions,
  apiPasskeyRegisterVerify,
  apiRevokeSession,
  connectionKind,
  getStoredServerUrl,
  probeServerUrl,
  setStoredServerUrl,
} from '../lib/api';

function b64urlToBuffer(input: string): ArrayBuffer {
  const pad = '='.repeat((4 - (input.length % 4)) % 4);
  const base64 = (input + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const buf = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
  return buf.buffer;
}
import {INTEGRATION_SOURCES} from '../lib/types';
import {fmtBrl} from '../lib/format';
import {
  ROLE_DESCRIPTION,
  ROLE_LABEL,
  logout,
  usePermissions,
  useSession,
} from '../lib/auth';
import {PageFrame, PageHeader} from '../components/widgets';

export default function SettingsPage() {
  const {settings} = useEnergyStore();
  const session = useSession();
  const {canEdit, canManageSettings, canManageUsers} = usePermissions();
  const navigate = useNavigate();
  const [tariffDraft, setTariffDraft] = useState(String(settings.tariffBrlPerKwh).replace('.', ','));
  const [tariffError, setTariffError] = useState<string | undefined>(undefined);
  const [savedNote, setSavedNote] = useState('');

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | undefined>(undefined);
  const [passwordNote, setPasswordNote] = useState<string | undefined>(undefined);
  const [passwordBusy, setPasswordBusy] = useState(false);

  const health = useQuery({queryKey: ['api-health'], queryFn: apiHealth, retry: false});
  const queryClient = useQueryClient();
  const token = session?.token ?? '';
  const sessionsQuery = useQuery({
    queryKey: ['sessions', token],
    queryFn: () => apiListSessions(token),
    enabled: Boolean(token),
    retry: false,
  });
  const passkeysQuery = useQuery({
    queryKey: ['passkeys', token],
    queryFn: () => apiListPasskeys(token),
    enabled: Boolean(token),
    retry: false,
  });
  const notificationsQuery = useQuery({
    queryKey: ['notifications', token],
    queryFn: () => apiListNotifications(token),
    enabled: Boolean(token),
    retry: false,
  });
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [securityNote, setSecurityNote] = useState<string | undefined>(undefined);

  const registerPasskey = async () => {
    setSecurityNote(undefined);
    if (!window.PublicKeyCredential) {
      setSecurityNote('Este navegador/dispositivo não oferece passkeys (WebAuthn).');
      return;
    }
    setPasskeyBusy(true);
    try {
      const options = (await apiPasskeyRegisterOptions(token)) as {
        challenge: string;
        rp: {name: string; id: string};
        user: {id: string; name: string; displayName: string};
        pubKeyCredParams: Array<{type: string; alg: number}>;
        timeout?: number;
        excludeCredentials?: Array<{id: string; transports?: string[]}>;
      };
      const credential = (await navigator.credentials.create({
        publicKey: {
          challenge: b64urlToBuffer(options.challenge),
          rp: options.rp,
          user: {
            id: b64urlToBuffer(options.user.id),
            name: options.user.name,
            displayName: options.user.displayName,
          },
          pubKeyCredParams: options.pubKeyCredParams as PublicKeyCredentialParameters[],
          timeout: options.timeout,
          attestation: 'none',
          authenticatorSelection: {userVerification: 'preferred'},
          excludeCredentials: (options.excludeCredentials ?? []).map(c => ({
            type: 'public-key' as const,
            id: b64urlToBuffer(c.id),
            transports: c.transports as AuthenticatorTransport[] | undefined,
          })),
        },
      })) as PublicKeyCredential | null;
      if (!credential) throw new Error('cancelado');
      await apiPasskeyRegisterVerify(token, credential.toJSON(), 'Minha passkey');
      setSecurityNote('Passkey registrada. Você já pode entrar com ela na tela de login.');
      void queryClient.invalidateQueries({queryKey: ['passkeys', token]});
    } catch {
      setSecurityNote('Não consegui registrar a passkey neste dispositivo/navegador.');
    } finally {
      setPasskeyBusy(false);
    }
  };
  const [serverDraft, setServerDraft] = useState(getStoredServerUrl());
  const [serverNote, setServerNote] = useState<string | undefined>(undefined);
  const [serverBusy, setServerBusy] = useState(false);
  const [configCode, setConfigCode] = useState('');
  const [importDraft, setImportDraft] = useState('');

  const saveServer = async (clear: boolean) => {
    setServerBusy(true);
    setServerNote(undefined);
    try {
      const value = clear ? '' : serverDraft.trim();
      if (value) {
        const probe = await probeServerUrl(value);
        if (!probe.ok) {
          setServerNote('Não consegui contatar esse servidor (/health não respondeu). Nada foi salvo.');
          return;
        }
        setStoredServerUrl(value);
        setServerNote(`Servidor salvo (${probe.kind}). O painel recarrega para usar o novo endereço.`);
      } else {
        setStoredServerUrl('');
        setServerNote('Endereço personalizado removido. O painel volta a usar o endereço desta página.');
      }
      window.setTimeout(() => window.location.reload(), 900);
    } finally {
      setServerBusy(false);
    }
  };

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

  const changePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(undefined);
    setPasswordNote(undefined);
    if (!currentPassword || newPassword.length < 8) {
      setPasswordError('Informe a senha atual e uma nova senha com pelo menos 8 caracteres.');
      return;
    }
    if (!session) return;
    setPasswordBusy(true);
    try {
      await apiChangePassword(session.token, currentPassword, newPassword);
      setPasswordNote('Senha atualizada. Use a nova senha no próximo acesso.');
      setCurrentPassword('');
      setNewPassword('');
    } catch (error) {
      setPasswordError(
        error instanceof ApiRequestError ? error.message : 'Não foi possível trocar a senha.',
      );
    } finally {
      setPasswordBusy(false);
    }
  };

  return (
    <PageFrame>
      <PageHeader
        title="Configurações"
        description="Tarifa de energia, agente Windows, integração com a API e sua conta."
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
          {canManageSettings ? (
            <>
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
              {savedNote ? <Badge label={savedNote} variant="success" /> : null}
            </>
          ) : (
            <HStack gap={2} vAlign="center">
              <Badge label={`${fmtBrl(settings.tariffBrlPerKwh)}/kWh`} variant="info" />
              <Text type="supporting" color="secondary">
                Somente o administrador altera a tarifa.
              </Text>
            </HStack>
          )}
        </VStack>
      </Card>

      {canEdit ? (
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
      ) : null}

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
                    : 'API indisponível — sem dados ao vivo'
              }
              variant={health.data ? 'success' : 'warning'}
            />
            <Badge label="WebSocket: telemetria ao vivo" variant="info" />
          </HStack>
          <Text type="body" color="secondary">
            A telemetria chega pelo backend (`docker compose up`): agente Windows,
            MQTT/Tasmota/Shelly/ESPHome e Midea. Sem a API, o painel fica sem
            dados ao vivo — nada é simulado.
          </Text>
          <VStack gap={3}>
            <Text type="body" weight="semibold">
              Conexão inteligente (este dispositivo)
            </Text>
            <HStack gap={2} vAlign="center">
              <Badge label={`Conectado: ${connectionKind()}`} variant="info" />
              <Text type="supporting" color="secondary">
                {API_URL}
              </Text>
            </HStack>
            <Text type="supporting" color="secondary">
              Em casa, o painel fala direto com o servidor local; fora, usa o
              endereço público (nuvem/túnel) — a mesma origem do site. Se este
              dispositivo precisa de outro endereço (ex.: IP do PC de casa ao
              abrir a nuvem, ou o inverso), informe abaixo: ele é testado
              (/health) antes de salvar e vale só neste navegador.
            </Text>
            <HStack gap={3} vAlign="end" wrap="wrap">
              <TextInput
                label="Endereço do servidor (vazio = o da página)"
                placeholder="http://192.168.0.10:8080 ou https://painel.exemplo.com"
                value={serverDraft}
                onChange={setServerDraft}
                width={420}
              />
              <Button
                label={serverBusy ? 'Testando…' : 'Salvar e testar'}
                variant="secondary"
                isDisabled={serverBusy}
                onClick={() => void saveServer(false)}
              />
              <Button
                label="Limpar e usar o da página"
                variant="ghost"
                isDisabled={serverBusy}
                onClick={() => void saveServer(true)}
              />
            </HStack>
            {serverNote ? (
              <Text type="supporting" color="secondary">
                {serverNote}
              </Text>
            ) : null}
            <VStack gap={2}>
              <Text type="body" weight="semibold">
                Código desta casa (para o app)
              </Text>
              <Text type="supporting" color="secondary">
                Gere o código da sua instalação e cole em
                Configurações → Conexão, dentro do app Android. O app passa a
                falar com o servidor desta casa, sem digitar endereço nenhum.
                Cada casa tem o seu código.
              </Text>
              <HStack gap={3} vAlign="end" wrap="wrap">
                <Button
                  label="Gerar código desta casa"
                  variant="secondary"
                  onClick={() =>
                    setConfigCode(
                      btoa(JSON.stringify({v: 1, apiUrl: API_URL}))
                        .replace(/\+/g, '-')
                        .replace(/\//g, '_')
                        .replace(/=+$/, ''),
                    )
                  }
                />
                <TextInput
                  label=""
                  isLabelHidden
                  placeholder="Cole aqui o código recebido (para importar)"
                  value={importDraft}
                  onChange={setImportDraft}
                  width={340}
                />
                <Button
                  label="Aplicar código"
                  variant="ghost"
                  onClick={() => {
                    try {
                      const json = atob(importDraft.trim().replace(/-/g, '+').replace(/_/g, '/'));
                      const parsed = JSON.parse(json) as {apiUrl?: string};
                      if (!parsed.apiUrl || !/^https?:\/\//.test(parsed.apiUrl)) throw new Error('bad');
                      setStoredServerUrl(parsed.apiUrl.replace(/\/$/, ''));
                      setServerNote('Código aplicado. O app recarrega falando com o servidor desta casa.');
                      window.setTimeout(() => window.location.reload(), 700);
                    } catch {
                      setServerNote('Esse código não parece válido. Gere um novo no painel desta casa.');
                    }
                  }}
                />
              </HStack>
              {configCode ? (
                <Text type="supporting" style={{wordBreak: 'break-all'}}>
                  {configCode}
                </Text>
              ) : null}
            </VStack>
          </VStack>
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
            Segurança, sessões e notificações
          </Heading>
          <Text type="body" color="secondary">
            Sessões usam tokens de atualização rotativos (30 dias) — revogar encerra
            o acesso daquele dispositivo na renovação. Passkeys usam o autenticador
            do sistema (digital/rosto/chave): a biometria nunca sai do dispositivo.
          </Text>

          <VStack gap={2}>
            <Text type="body" weight="semibold">
              Sessões ativas
            </Text>
            {(sessionsQuery.data ?? []).map(s => (
              <HStack key={s.id} hAlign="between" vAlign="center" gap={3} wrap="wrap">
                <Text type="supporting" color="secondary">
                  {s.userAgent ?? 'Dispositivo'} · desde {new Date(s.createdAt).toLocaleString('pt-BR')}
                  {s.ip ? ` · ${s.ip}` : ''}
                </Text>
                <Button
                  label="Revogar"
                  variant="ghost"
                  size="sm"
                  onClick={async () => {
                    await apiRevokeSession(token, s.id);
                    void queryClient.invalidateQueries({queryKey: ['sessions', token]});
                  }}
                />
              </HStack>
            ))}
            {sessionsQuery.data?.length === 0 ? (
              <Text type="supporting" color="secondary">
                Nenhuma sessão com refresh ativo.
              </Text>
            ) : null}
          </VStack>

          <VStack gap={2}>
            <Text type="body" weight="semibold">
              Passkeys deste dispositivo
            </Text>
            {(passkeysQuery.data ?? []).map(p => (
              <HStack key={p.id} hAlign="between" vAlign="center" gap={3} wrap="wrap">
                <Text type="supporting" color="secondary">
                  {p.name ?? 'Passkey'} · criada em {new Date(p.createdAt).toLocaleDateString('pt-BR')}
                </Text>
                <Button
                  label="Remover"
                  variant="ghost"
                  size="sm"
                  onClick={async () => {
                    await apiDeletePasskey(token, p.id);
                    void queryClient.invalidateQueries({queryKey: ['passkeys', token]});
                  }}
                />
              </HStack>
            ))}
            <HStack>
              <Button
                label={passkeyBusy ? 'Aguardando autenticador…' : 'Registrar passkey (biometria)'}
                variant="secondary"
                isDisabled={passkeyBusy}
                onClick={() => void registerPasskey()}
              />
            </HStack>
            {securityNote ? (
              <Text type="supporting" color="secondary">
                {securityNote}
              </Text>
            ) : null}
          </VStack>

          <VStack gap={2}>
            <Text type="body" weight="semibold">
              Notificações recentes
            </Text>
            {(notificationsQuery.data ?? []).slice(0, 10).map(n => (
              <HStack key={n.id} hAlign="between" vAlign="center" gap={3} wrap="wrap">
                <VStack gap={0}>
                  <Text type="body" weight={n.readAt ? undefined : 'semibold'}>
                    {n.title}
                  </Text>
                  <Text type="supporting" color="secondary">
                    {n.body} · {new Date(n.createdAt).toLocaleString('pt-BR')}
                  </Text>
                </VStack>
                {!n.readAt ? (
                  <Button
                    label="Marcar lida"
                    variant="ghost"
                    size="sm"
                    onClick={async () => {
                      await apiMarkNotificationRead(token, n.id);
                      void queryClient.invalidateQueries({queryKey: ['notifications', token]});
                    }}
                  />
                ) : null}
              </HStack>
            ))}
            {notificationsQuery.data?.length === 0 ? (
              <Text type="supporting" color="secondary">
                Nenhuma notificação ainda (equipamento offline, consumo alto etc. aparecem aqui).
              </Text>
            ) : null}
          </VStack>
        </VStack>
      </Card>

      <Card>
        <VStack gap={4}>
          <Heading level={4} accessibilityLevel={3}>
            Sua conta
          </Heading>
          <HStack gap={2} vAlign="center">
            <Text type="body" weight="semibold">
              {session?.name ?? '—'}
            </Text>
            <Badge
              label={session ? ROLE_LABEL[session.role] : 'Sem sessão'}
              variant={session?.role === 'admin' ? 'success' : 'neutral'}
            />
          </HStack>
          <Text type="body" color="secondary">
            {session?.email ?? 'Nenhuma sessão ativa.'}
            {session ? ` · ${ROLE_DESCRIPTION[session.role]}` : ''}
          </Text>

          <form onSubmit={changePassword}>
            <VStack gap={3}>
              <Text type="body" weight="semibold">
                Trocar senha
              </Text>
              <HStack gap={3} vAlign="end">
                <TextInput
                  label="Senha atual"
                  type="password"
                  value={currentPassword}
                  onChange={value => {
                    setCurrentPassword(value);
                    setPasswordError(undefined);
                  }}
                  autoComplete="current-password"
                  width="100%"
                />
                <TextInput
                  label="Nova senha"
                  type="password"
                  placeholder="Mínimo de 8 caracteres"
                  value={newPassword}
                  onChange={value => {
                    setNewPassword(value);
                    setPasswordError(undefined);
                  }}
                  autoComplete="new-password"
                  width="100%"
                />
              </HStack>
              <HStack>
                <Button label="Atualizar senha" variant="secondary" type="submit" isLoading={passwordBusy} />
              </HStack>
              {passwordError ? <Badge label={passwordError} variant="error" /> : null}
              {passwordNote ? <Badge label={passwordNote} variant="success" /> : null}
            </VStack>
          </form>

          <HStack gap={2}>
            {canManageUsers ? (
              <Button label="Gerenciar usuários" variant="secondary" onClick={() => navigate('/usuarios')} />
            ) : null}
            <Button
              label="Sair da conta"
              variant="ghost"
              onClick={() => {
                logout();
                navigate('/login');
              }}
            />
          </HStack>
        </VStack>
      </Card>
    </PageFrame>
  );
}
