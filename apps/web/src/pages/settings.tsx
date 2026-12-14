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
      setSecurityNote('Este navegador/dispositivo nÃ£o oferece passkeys (WebAuthn).');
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
      setSecurityNote('Passkey registrada. VocÃª jÃ¡ pode entrar com ela na tela de login.');
      void queryClient.invalidateQueries({queryKey: ['passkeys', token]});
    } catch {
      setSecurityNote('NÃ£o consegui registrar a passkey neste dispositivo/navegador.');
    } finally {
      setPasskeyBusy(false);
    }
  };
  const [serverDraft, setServerDraft] = useState(getStoredServerUrl());
  const [serverNote, setServerNote] = useState<string | undefined>(undefined);
  const [serverBusy, setServerBusy] = useState(false);

  const saveServer = async (clear: boolean) => {
    setServerBusy(true);
    setServerNote(undefined);
    try {
      const value = clear ? '' : serverDraft.trim();
      if (value) {
        const probe = await probeServerUrl(value);
        if (!probe.ok) {
          setServerNote('NÃ£o consegui contatar esse servidor (/health nÃ£o respondeu). Nada foi salvo.');
          return;
        }
        setStoredServerUrl(value);
        setServerNote(`Servidor salvo (${probe.kind}). O painel recarrega para usar o novo endereÃ§o.`);
      } else {
        setStoredServerUrl('');
        setServerNote('EndereÃ§o personalizado removido. O painel volta a usar o endereÃ§o desta pÃ¡gina.');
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
      setTariffError('Informe uma tarifa vÃ¡lida maior que zero (ex.: 0,92).');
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
      setPasswordNote('Senha atualizada. Use a nova senha no prÃ³ximo acesso.');
      setCurrentPassword('');
      setNewPassword('');
    } catch (error) {
      setPasswordError(
        error instanceof ApiRequestError ? error.message : 'NÃ£o foi possÃ­vel trocar a senha.',
      );
    } finally {
      setPasswordBusy(false);
    }
  };

  return (
    <PageFrame>
      <PageHeader
        title="ConfiguraÃ§Ãµes"
        description="Tarifa de energia, agente Windows, integraÃ§Ã£o com a API e sua conta."
      />

      <Card>
        <VStack gap={4}>
          <Heading level={4} accessibilityLevel={3}>
            Tarifa de energia
          </Heading>
          <Text type="body" color="secondary">
            Valor em R$/kWh usado para estimar o custo de todo o consumo medido.
            NÃ£o inclui impostos nem bandeiras tarifÃ¡rias.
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
              pede sÃ³ seu login e jÃ¡ sai enviando a telemetria deste PC (notebook
              sÃ³ no carregador; desktop sempre). Instale com â€œiniciar com o
              Windowsâ€ marcado e ele roda em segundo plano, mesmo bloqueado.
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
            IntegraÃ§Ã£o com a API (NestJS + PostgreSQL)
          </Heading>
          <HStack gap={2} vAlign="center">
            <Badge
              label={
                health.isPending
                  ? 'Verificando APIâ€¦'
                  : health.data
                    ? 'API conectada'
                    : 'API indisponÃ­vel â€” sem dados ao vivo'
              }
              variant={health.data ? 'success' : 'warning'}
            />
            <Badge label="WebSocket: telemetria ao vivo" variant="info" />
          </HStack>
          <Text type="body" color="secondary">
            A telemetria chega pelo backend (`docker compose up`): agente Windows,
            MQTT/Tasmota/Shelly/ESPHome e Midea. Sem a API, o painel fica sem
            dados ao vivo â€” nada Ã© simulado.
          </Text>
          <VStack gap={3}>
            <Text type="body" weight="semibold">
              ConexÃ£o inteligente (este dispositivo)
            </Text>
            <HStack gap={2} vAlign="center">
              <Badge label={`Conectado: ${connectionKind()}`} variant="info" />
              <Text type="supporting" color="secondary">
                {API_URL}
              </Text>
            </HStack>
            <Text type="supporting" color="secondary">
              Em casa, o painel fala direto com o servidor local; fora, usa o
              endereÃ§o pÃºblico (nuvem/tÃºnel) â€” a mesma origem do site. Se este
              dispositivo precisa de outro endereÃ§o (ex.: IP do PC de casa ao
              abrir a nuvem, ou o inverso), informe abaixo: ele Ã© testado
              (/health) antes de salvar e vale sÃ³ neste navegador.
            </Text>
            <HStack gap={3} vAlign="end" wrap="wrap">
              <TextInput
                label="EndereÃ§o do servidor (vazio = o da pÃ¡gina)"
                placeholder="http://192.168.0.10:8080 ou https://painel.exemplo.com"
                value={serverDraft}
                onChange={setServerDraft}
                width={420}
              />
              <Button
                label={serverBusy ? 'Testandoâ€¦' : 'Salvar e testar'}
                variant="secondary"
                isDisabled={serverBusy}
                onClick={() => void saveServer(false)}
              />
              <Button
                label="Limpar e usar o da pÃ¡gina"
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
              sensores ESPHome tambÃ©m. Cadastre o equipamento com o
              Identificador = segmento do tÃ³pico. Detalhes em docs/mqtt.md.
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
            SeguranÃ§a, sessÃµes e notificaÃ§Ãµes
          </Heading>
          <Text type="body" color="secondary">
            SessÃµes usam tokens de atualizaÃ§Ã£o rotativos (30 dias) â€” revogar encerra
            o acesso daquele dispositivo na renovaÃ§Ã£o. Passkeys usam o autenticador
            do sistema (digital/rosto/chave): a biometria nunca sai do dispositivo.
          </Text>

          <VStack gap={2}>
            <Text type="body" weight="semibold">
              SessÃµes ativas
            </Text>
            {(sessionsQuery.data ?? []).map(s => (
              <HStack key={s.id} hAlign="between" vAlign="center" gap={3} wrap="wrap">
                <Text type="supporting" color="secondary">
                  {s.userAgent ?? 'Dispositivo'} Â· desde {new Date(s.createdAt).toLocaleString('pt-BR')}
                  {s.ip ? ` Â· ${s.ip}` : ''}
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
                Nenhuma sessÃ£o com refresh ativo.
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
                  {p.name ?? 'Passkey'} Â· criada em {new Date(p.createdAt).toLocaleDateString('pt-BR')}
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
                label={passkeyBusy ? 'Aguardando autenticadorâ€¦' : 'Registrar passkey (biometria)'}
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
              NotificaÃ§Ãµes recentes
            </Text>
            {(notificationsQuery.data ?? []).slice(0, 10).map(n => (
              <HStack key={n.id} hAlign="between" vAlign="center" gap={3} wrap="wrap">
                <VStack gap={0}>
                  <Text type="body" weight={n.readAt ? undefined : 'semibold'}>
                    {n.title}
                  </Text>
                  <Text type="supporting" color="secondary">
                    {n.body} Â· {new Date(n.createdAt).toLocaleString('pt-BR')}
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
                Nenhuma notificaÃ§Ã£o ainda (equipamento offline, consumo alto etc. aparecem aqui).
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
              {session?.name ?? 'â€”'}
            </Text>
            <Badge
              label={session ? ROLE_LABEL[session.role] : 'Sem sessÃ£o'}
              variant={session?.role === 'admin' ? 'success' : 'neutral'}
            />
          </HStack>
          <Text type="body" color="secondary">
            {session?.email ?? 'Nenhuma sessÃ£o ativa.'}
            {session ? ` Â· ${ROLE_DESCRIPTION[session.role]}` : ''}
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
                  placeholder="MÃ­nimo de 8 caracteres"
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
              <Button label="Gerenciar usuÃ¡rios" variant="secondary" onClick={() => navigate('/usuarios')} />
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
