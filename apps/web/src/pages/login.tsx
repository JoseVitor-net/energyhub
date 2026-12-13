import {useEffect, useState} from 'react';
import {Navigate, useNavigate} from 'react-router-dom';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Badge} from '@astryxdesign/core/Badge';
import {Icon} from '@astryxdesign/core/Icon';
import {NavIcon} from '@astryxdesign/core/NavIcon';
import {BoltIcon} from '@heroicons/react/24/outline';
import {apiAuthStatus, apiLogin, apiRegister} from '../lib/api';
import {saveSession, useSession} from '../lib/auth';
import {PageFrame} from '../components/widgets';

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

  if (session) return <Navigate to="/" replace />;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(undefined);
    if (!email.trim() || !password) {
      setError('Informe e-mail e senha.');
      return;
    }
    if (mode === 'setup') {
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
      const result =
        mode === 'setup'
          ? await apiRegister(email.trim(), password, name.trim() || undefined)
          : await apiLogin(email.trim(), password);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      saveSession(result.user, result.accessToken);
      navigate('/', {replace: true});
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageFrame>
      <VStack hAlign="center">
        <Card maxWidth={460} className="eh-hero">
          <form onSubmit={submit}>
            <VStack gap={5}>
              <VStack gap={2} align="center">
                <VStack className="eh-breathe">
                  <NavIcon icon={<Icon icon={BoltIcon} size="md" />} />
                </VStack>
                <Heading level={2} accessibilityLevel={1}>
                  {mode === 'setup' ? 'Criar o administrador' : 'Entrar no EnergyHub'}
                </Heading>
                <Text type="body" color="secondary">
                  {mode === 'setup'
                    ? 'Primeiro acesso: esta conta será a administradora do painel e poderá criar as demais.'
                    : 'Acesse sua central de energia com o e-mail e a senha cadastrados pelo administrador.'}
                </Text>
              </VStack>

              {mode === 'loading' ? (
                <Text type="body" color="secondary">
                  Verificando o servidor…
                </Text>
              ) : null}

              {mode === 'offline' ? (
                <VStack gap={3}>
                  <Badge label="API indisponível" variant="warning" />
                  <Text type="body" color="secondary">
                    O login é feito pelo servidor EnergyHub. Ligue a API
                    (`docker compose up`) e tente novamente.
                  </Text>
                  <Button label="Tentar de novo" variant="secondary" onClick={() => void checkServer()} />
                </VStack>
              ) : null}

              {mode === 'setup' || mode === 'login' ? (
                <VStack gap={4}>
                  {mode === 'setup' ? (
                    <TextInput
                      label="Nome"
                      placeholder="Seu nome"
                      value={name}
                      onChange={setName}
                      isOptional
                      autoComplete="name"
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
                    width="100%"
                  />
                  <TextInput
                    label="Senha"
                    type="password"
                    placeholder={mode === 'setup' ? 'Mínimo de 8 caracteres' : undefined}
                    value={password}
                    onChange={value => {
                      setPassword(value);
                      setError(undefined);
                    }}
                    isRequired
                    autoComplete={mode === 'setup' ? 'new-password' : 'current-password'}
                    width="100%"
                  />
                  {mode === 'setup' ? (
                    <TextInput
                      label="Confirmar senha"
                      type="password"
                      value={confirm}
                      onChange={value => {
                        setConfirm(value);
                        setError(undefined);
                      }}
                      isRequired
                      autoComplete="new-password"
                      width="100%"
                    />
                  ) : null}
                </VStack>
              ) : null}

              {error ? (
                <Badge label={error} variant="error" />
              ) : null}

              {mode === 'setup' || mode === 'login' ? (
                <Button
                  label={mode === 'setup' ? 'Criar administrador e entrar' : 'Entrar'}
                  variant="primary"
                  type="submit"
                  isLoading={busy}
                  width="100%"
                />
              ) : null}

              {mode === 'setup' ? (
                <Text type="supporting" color="secondary">
                  Só o primeiro acesso cria conta. Depois disso, apenas o
                  administrador cadastra novos usuários em Usuários.
                </Text>
              ) : null}
            </VStack>
          </form>
        </Card>
        <HStack gap={2} vAlign="center">
          <Text type="supporting" color="secondary">
            ENERGYHUB · DARK ENERGY INTELLIGENCE
          </Text>
        </HStack>
      </VStack>
    </PageFrame>
  );
}
