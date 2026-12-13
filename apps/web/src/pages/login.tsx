import {useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {apiLogin, apiRegister} from '../lib/api';
import {PageFrame} from '../components/widgets';

const USER_KEY = 'energyhub.user';
const TOKEN_KEY = 'energyhub.accessToken';

export function saveSession(name: string, email: string, token?: string) {
  localStorage.setItem(USER_KEY, JSON.stringify({name, email}));
  if (token) localStorage.setItem(TOKEN_KEY, token);
}

export default function LoginPage() {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  const finish = (userName: string, userEmail: string, token?: string) => {
    saveSession(userName, userEmail, token);
    navigate('/');
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError('Informe e-mail e senha.');
      return;
    }
    setError(undefined);
    setBusy(true);
    try {
      // Real auth first (API). Offline, falls back to a local demo session so
      // the standalone web build remains fully usable.
      const logged = await apiLogin(email.trim(), password);
      if (logged) {
        finish(logged.user.name ?? name.trim() ?? email, logged.user.email, logged.accessToken);
        return;
      }
      const registered = await apiRegister(email.trim(), password);
      if (registered) {
        finish(registered.user.name ?? name.trim() ?? email, registered.user.email, registered.accessToken);
        return;
      }
      finish(name.trim() || email.split('@')[0], email.trim());
    } finally {
      setBusy(false);
    }
  };

  return (
    <PageFrame>
      <Card maxWidth={480}>
        <form onSubmit={submit}>
          <VStack gap={4}>
            <VStack gap={1}>
              <Heading level={3} accessibilityLevel={1}>
                Entrar no EnergyHub
              </Heading>
              <Text type="body" color="secondary">
                Acesse sua central de energia. Sem API disponível, uma sessão
                local de demonstração é criada no navegador.
              </Text>
            </VStack>
            <TextInput
              label="Nome"
              placeholder="Seu nome (opcional)"
              value={name}
              onChange={setName}
              isOptional
              autoComplete="name"
              width="100%"
            />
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
              value={password}
              onChange={value => {
                setPassword(value);
                setError(undefined);
              }}
              isRequired
              autoComplete="current-password"
              status={error ? {type: 'error', message: error} : undefined}
              width="100%"
            />
            <HStack gap={2}>
              <Button label="Entrar" variant="primary" type="submit" isLoading={busy} />
              <Button
                label="Continuar como demonstração"
                variant="secondary"
                onClick={() => finish('Usuário demo', 'demo@energyhub.local')}
              />
            </HStack>
          </VStack>
        </form>
      </Card>
    </PageFrame>
  );
}
