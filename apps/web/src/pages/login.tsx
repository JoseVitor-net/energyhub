import {useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {VStack} from '@astryxdesign/core/Layout';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Icon} from '@astryxdesign/core/Icon';
import {NavIcon} from '@astryxdesign/core/NavIcon';
import {BoltIcon} from '@heroicons/react/24/outline';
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
      // Real auth only: try to sign in, then create the account on first use.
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
      setError('Não foi possível entrar. Confira e-mail e senha e se o servidor está online.');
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
                  Entrar no EnergyHub
                </Heading>
                <Text type="body" color="secondary">
                  Acesse sua central de energia para ver os dados reais dos seus equipamentos.
                </Text>
              </VStack>
              <VStack gap={4}>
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
              </VStack>
              <Button label="Entrar" variant="primary" type="submit" isLoading={busy} width="100%" />
            </VStack>
          </form>
        </Card>
      </VStack>
    </PageFrame>
  );
}

