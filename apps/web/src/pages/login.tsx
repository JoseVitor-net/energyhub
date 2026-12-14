import {useEffect, useRef, useState} from 'react';
import {Navigate, useNavigate} from 'react-router-dom';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Grid} from '@astryxdesign/core/Grid';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Icon} from '@astryxdesign/core/Icon';
import {StatusDot} from '@astryxdesign/core/StatusDot';
import {
  ArrowRightIcon,
  BoltIcon,
  CpuChipIcon,
  EnvelopeIcon,
  ExclamationTriangleIcon,
  LockClosedIcon,
  ServerStackIcon,
  ShieldCheckIcon,
  UserIcon,
} from '@heroicons/react/24/outline';
import {
  apiAuthStatus,
  apiGoogleLogin,
  apiLogin,
  apiPasskeyAuthOptions,
  apiPasskeyAuthVerify,
  apiRegister,
} from '../lib/api';

const GOOGLE_CLIENT_ID = (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim();

function b64urlToBuffer(input: string): ArrayBuffer {
  const pad = '='.repeat((4 - (input.length % 4)) % 4);
  const base64 = (input + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const buf = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
  return buf.buffer;
}
import {saveSession, useSession} from '../lib/auth';
import {BrandMark} from '../components/brand';

type Mode = 'loading' | 'login' | 'setup' | 'offline';

export default function LoginPage() {
  const navigate = useNavigate();
  const session = useSession();
  const [mode, setMode] = useState<Mode>('loading');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const checkServer = async () => {
    setMode('loading');
    const status = await apiAuthStatus();
    if (!status) {
      setMode('offline');
      return;
    }
    setMode(status.selfRegistration ? 'setup' : 'login');
  };

  useEffect(() => {
    void checkServer();
  }, []);

  // Google Identity Services (only when VITE_GOOGLE_CLIENT_ID is configured).
  const googleSlotRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!GOOGLE_CLIENT_ID || mode !== 'login' || !googleSlotRef.current) return;
    const w = window as unknown as {google?: {accounts: {id: {
      initialize: (cfg: unknown) => void;
      renderButton: (el: HTMLElement, opts: unknown) => void;
    }}}};
    const render = () => {
      if (!w.google || !googleSlotRef.current || googleSlotRef.current.childElementCount > 0) return;
      w.google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: async (resp: {credential: string}) => {
          setError(undefined);
          setBusy(true);
          try {
            const result = await apiGoogleLogin(resp.credential);
            if (!result.ok) {
              setError(result.message);
              return;
            }
            saveSession(result.user, result.accessToken, result.refreshToken);
            navigate('/', {replace: true});
          } finally {
            setBusy(false);
          }
        },
      });
      w.google.accounts.id.renderButton(googleSlotRef.current, {theme: 'outline', size: 'large', width: 320});
    };
    const existing = document.querySelector<HTMLScriptElement>('script[src*="accounts.google.com/gsi/client"]');
    if (existing) {
      render();
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.onload = render;
    document.head.appendChild(script);
  }, [mode, navigate]);

  const loginWithPasskey = async () => {
    setError(undefined);
    if (!window.PublicKeyCredential) {
      setError('Este navegador/dispositivo não oferece passkeys (WebAuthn).');
      return;
    }
    setBusy(true);
    try {
      const options = (await apiPasskeyAuthOptions()) as {
        challenge: string;
        rpId: string;
        timeout?: number;
        userVerification?: string;
        allowCredentials?: Array<{id: string; transports?: string[]}>;
      };
      const credential = (await navigator.credentials.get({
        publicKey: {
          challenge: b64urlToBuffer(options.challenge),
          rpId: options.rpId,
          timeout: options.timeout,
          userVerification: options.userVerification as UserVerificationRequirement | undefined,
          allowCredentials: (options.allowCredentials ?? []).map(c => ({
            type: 'public-key' as const,
            id: b64urlToBuffer(c.id),
            transports: c.transports as AuthenticatorTransport[] | undefined,
          })),
        },
      })) as PublicKeyCredential | null;
      if (!credential) throw new Error('cancelado');
      const result = await apiPasskeyAuthVerify(credential.toJSON());
      if (!result.ok) {
        setError(result.message);
        return;
      }
      saveSession(result.user, result.accessToken, result.refreshToken);
      navigate('/', {replace: true});
    } catch {
      setError('A passkey não foi concluída ou validada. Tente o login com senha.');
    } finally {
      setBusy(false);
    }
  };

  if (session) return <Navigate to="/" replace />;

  const isSetup = mode === 'setup';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(undefined);
    if (!email.trim() || !password) {
      setError('Informe e-mail e senha.');
      return;
    }
    if (isSetup) {
      if (password.length < 8) {
        setError('A senha precisa ter pelo menos 8 caracteres.');
        return;
      }
      if (password !== confirm) {
        setError('As senhas não conferem.');
        return;
      }
    }
    setBusy(true);
    try {
      const result = isSetup
        ? await apiRegister(email.trim(), password, name.trim() || undefined)
        : await apiLogin(email.trim(), password);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      saveSession(result.user, result.accessToken, result.refreshToken);
      navigate('/', {replace: true});
    } finally {
      setBusy(false);
    }
  };

  return (
    <VStack
      minHeight="100dvh"
      hAlign="center"
      justify="center"
      padding={4}
      gap={4}
      className="eh-auth-shell"
    >
      <Card padding={0} width="100%" maxWidth={1080} className="eh-auth-card">
        <Grid columns={{minWidth: 430, max: 2, repeat: 'fit'}} gap={0}>
          <VStack className="eh-auth-brand" gap={8} padding={8} justify="between">
            <HStack gap={3} vAlign="center">
              <BrandMark size={44} />
              <VStack gap={0}>
                <Text className="eh-wordmark">ENERGYHUB</Text>
                <Text type="supporting" color="secondary" className="eh-wordmark-sub">
                  Energy Intelligence
                </Text>
              </VStack>
            </HStack>

            <VStack gap={6} hAlign="center">
              <VStack className="eh-orbit">
                <BrandMark size={112} glow />
              </VStack>
              <VStack gap={2} align="center" width="100%">
                <Text className="eh-eyebrow">Dark energy intelligence</Text>
                <Heading level={2} type="display-2" className="eh-auth-title">
                  A energia da casa inteira, num só painel.
                </Heading>
                <Text type="body" color="secondary">
                  Potência, consumo e custo em tempo real — com os dados reais
                  dos seus equipamentos, sem simulação.
                </Text>
              </VStack>
            </VStack>

            <VStack gap={3}>
              <HStack gap={3} vAlign="center" className="eh-feature">
                <HStack className="eh-feature-icon">
                  <Icon icon={BoltIcon} size="sm" />
                </HStack>
                <VStack gap={0}>
                  <Text type="body" weight="semibold">
                    Tempo real de verdade
                  </Text>
                  <Text type="supporting" color="secondary">
                    Agente Windows, MQTT e Midea no mesmo painel.
                  </Text>
                </VStack>
              </HStack>
              <HStack gap={3} vAlign="center" className="eh-feature">
                <HStack className="eh-feature-icon">
                  <Icon icon={ShieldCheckIcon} size="sm" />
                </HStack>
                <VStack gap={0}>
                  <Text type="body" weight="semibold">
                    Acesso por perfil
                  </Text>
                  <Text type="supporting" color="secondary">
                    Administrador, Editor e Leitor com permissões reais na API.
                  </Text>
                </VStack>
              </HStack>
              <HStack gap={3} vAlign="center" className="eh-feature">
                <HStack className="eh-feature-icon">
                  <Icon icon={ServerStackIcon} size="sm" />
                </HStack>
                <VStack gap={0}>
                  <Text type="body" weight="semibold">
                    Os dados ficam com você
                  </Text>
                  <Text type="supporting" color="secondary">
                    Painel local ou no seu servidor, acessível de qualquer lugar.
                  </Text>
                </VStack>
              </HStack>
            </VStack>
          </VStack>

          <VStack className="eh-auth-form" gap={6} padding={8} justify="center">
            <VStack gap={1}>
              <Text className="eh-eyebrow">
                {isSetup ? 'Primeiro acesso' : 'Bem-vindo de volta'}
              </Text>
              <Heading level={2} accessibilityLevel={1}>
                {isSetup ? 'Criar o administrador' : 'Entrar no EnergyHub'}
              </Heading>
              <Text type="body" color="secondary">
                {isSetup
                  ? 'Esta primeira conta administra o painel e cria as demais. Depois, o cadastro fica fechado.'
                  : 'Use o e-mail e a senha da sua conta EnergyHub para abrir a central de energia.'}
              </Text>
            </VStack>

            {mode === 'loading' ? (
              <VStack gap={2}>
                <HStack gap={2} vAlign="center">
                  <StatusDot variant="neutral" label="Verificando servidor" isPulsing />
                  <Text type="body" color="secondary">
                    Verificando o servidor…
                  </Text>
                </HStack>
                <HStack height={36} width="100%" className="eh-skeleton" />
              </VStack>
            ) : null}

            {mode === 'offline' ? (
              <VStack gap={3} padding={4} className="eh-form-error">
                <HStack gap={2} vAlign="center">
                  <Icon icon={ExclamationTriangleIcon} size="sm" color="warning" />
                  <Text type="body" weight="semibold">
                    Servidor indisponível
                  </Text>
                </HStack>
                <Text type="supporting" color="secondary">
                  O login acontece no servidor EnergyHub. Ligue a API
                  (`docker compose up`) — ou confira o endereço público
                  configurado — e tente novamente.
                </Text>
                <HStack>
                  <Button
                    label="Tentar de novo"
                    variant="secondary"
                    onClick={() => void checkServer()}
                  />
                </HStack>
              </VStack>
            ) : null}

            {isSetup || mode === 'login' ? (
              <form onSubmit={submit}>
                <VStack gap={4}>
                  {isSetup ? (
                    <TextInput
                      label="Nome"
                      placeholder="Como devemos chamar você?"
                      value={name}
                      onChange={setName}
                      isOptional
                      autoComplete="name"
                      startIcon={<Icon icon={UserIcon} size="sm" />}
                      width="100%"
                    />
                  ) : null}
                  <TextInput
                    label="E-mail"
                    type="email"
                    placeholder="voce@exemplo.com"
                    value={email}
                    onChange={value => {
                      setEmail(value);
                      setError(undefined);
                    }}
                    isRequired
                    autoComplete="email"
                    startIcon={<Icon icon={EnvelopeIcon} size="sm" />}
                    width="100%"
                  />
                  <TextInput
                    label="Senha"
                    type="password"
                    placeholder={isSetup ? 'Mínimo de 8 caracteres' : undefined}
                    value={password}
                    onChange={value => {
                      setPassword(value);
                      setError(undefined);
                    }}
                    isRequired
                    autoComplete={isSetup ? 'new-password' : 'current-password'}
                    startIcon={<Icon icon={LockClosedIcon} size="sm" />}
                    width="100%"
                  />
                  {isSetup ? (
                    <TextInput
                      label="Confirmar senha"
                      type="password"
                      placeholder="Repita a senha"
                      value={confirm}
                      onChange={value => {
                        setConfirm(value);
                        setError(undefined);
                      }}
                      isRequired
                      autoComplete="new-password"
                      startIcon={<Icon icon={LockClosedIcon} size="sm" />}
                      width="100%"
                    />
                  ) : null}

                  {error ? (
                    <HStack gap={2} vAlign="center" padding={3} className="eh-form-error">
                      <Icon icon={ExclamationTriangleIcon} size="sm" color="error" />
                      <Text type="supporting">{error}</Text>
                    </HStack>
                  ) : null}

                  <Button
                    label={isSetup ? 'Criar administrador e entrar' : 'Entrar'}
                    variant="primary"
                    type="submit"
                    isLoading={busy}
                    width="100%"
                    endContent={<Icon icon={ArrowRightIcon} size="sm" />}
                  />
                </VStack>
              </form>
            ) : null}

            {mode === 'login' ? (
              <VStack gap={3}>
                {GOOGLE_CLIENT_ID ? <div ref={googleSlotRef} /> : null}
                <Button
                  label="Entrar com passkey (biometria do dispositivo)"
                  variant="secondary"
                  width="100%"
                  isLoading={busy}
                  onClick={() => void loginWithPasskey()}
                />
                <Text type="supporting" color="secondary">
                  A passkey usa o autenticador do sistema (impressão digital, rosto
                  ou chave de segurança) — a biometria nunca sai do dispositivo.
                </Text>
                <Button
                  label="Baixar app Android (.apk)"
                  variant="ghost"
                  width="100%"
                  href="/agent/EnergyHubApp.apk"
                />
                <Text type="supporting" color="secondary">
                  O app já vem configurado para a nuvem EnergyHub — é só instalar,
                  abrir e entrar com sua conta. Sem app, o PWA instala pelo menu
                  do navegador (⋮ → Instalar app) na versão HTTPS.
                </Text>
              </VStack>
            ) : null}

            <VStack gap={2} className="eh-auth-note">
              <HStack gap={2} vAlign="center">
                <StatusDot
                  variant={mode === 'offline' ? 'error' : 'success'}
                  label={mode === 'offline' ? 'API indisponível' : 'Servidor conectado'}
                  isPulsing={mode !== 'offline' && mode !== 'loading'}
                />
                <Text type="supporting" color="secondary">
                  {mode === 'offline' ? 'API indisponível' : 'Servidor conectado'}
                </Text>
              </HStack>
              <HStack gap={2} vAlign="center">
                <Icon icon={CpuChipIcon} size="xsm" />
                <Text type="supporting" color="secondary">
                  Sessão protegida por JWT · o perfil vale na hora, direto no servidor.
                </Text>
              </HStack>
              {isSetup ? (
                <Text type="supporting" color="secondary">
                  Só o primeiro acesso cria conta. Depois, as contas são criadas
                  pelo administrador em Usuários e permissões.
                </Text>
              ) : null}
            </VStack>
          </VStack>
        </Grid>
      </Card>

      <Text type="supporting" color="secondary">
        ENERGYHUB · ENERGY INTELLIGENCE · dados reais, sem simulação
      </Text>
    </VStack>
  );
}
