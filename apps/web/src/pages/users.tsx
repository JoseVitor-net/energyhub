import {useState} from 'react';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {VStack, HStack} from '@astryxdesign/core/Layout';
import {Grid} from '@astryxdesign/core/Grid';
import {Heading, Text} from '@astryxdesign/core/Text';
import {Card} from '@astryxdesign/core/Card';
import {Button} from '@astryxdesign/core/Button';
import {TextInput} from '@astryxdesign/core/TextInput';
import {Selector} from '@astryxdesign/core/Selector';
import {Badge} from '@astryxdesign/core/Badge';
import {Table, proportional, pixel} from '@astryxdesign/core/Table';
import type {TableColumn} from '@astryxdesign/core/Table';
import {PageFrame, PageHeader} from '../components/widgets';
import {
  ApiRequestError,
  createUser,
  deleteUser,
  fetchUsers,
  updateUser,
  type ApiManagedUser,
} from '../lib/api';
import {
  ROLE_DESCRIPTION,
  ROLE_LABEL,
  usePermissions,
  useSession,
  type Role,
} from '../lib/auth';

const ROLE_OPTIONS = (Object.keys(ROLE_LABEL) as Role[]).map(role => ({
  value: role,
  label: ROLE_LABEL[role],
}));

interface UserRow extends Record<string, unknown> {
  id: string;
  user: ApiManagedUser;
  name: string;
  email: string;
  role: Role;
  created: string;
}

export default function UsersPage() {
  const session = useSession();
  const {canManageUsers} = usePermissions();
  const queryClient = useQueryClient();
  const token = session?.token ?? '';

  const usersQuery = useQuery({
    queryKey: ['users', token],
    queryFn: () => fetchUsers(token),
    enabled: canManageUsers && Boolean(token),
  });

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('viewer');
  const [formError, setFormError] = useState<string | undefined>(undefined);
  const [formNote, setFormNote] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | undefined>(undefined);

  if (!canManageUsers) {
    return (
      <PageFrame>
        <PageHeader title="Usuários e permissões" />
        <Card>
          <Text type="body" color="secondary">
            Apenas administradores podem gerenciar contas e permissões.
          </Text>
        </Card>
      </PageFrame>
    );
  }

  const refresh = () => queryClient.invalidateQueries({queryKey: ['users', token]});

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(undefined);
    setFormNote(undefined);
    if (!email.trim() || !password) {
      setFormError('Informe e-mail e senha.');
      return;
    }
    if (password.length < 8) {
      setFormError('A senha precisa ter pelo menos 8 caracteres.');
      return;
    }
    setBusy(true);
    try {
      await createUser(token, {
        email: email.trim(),
        password,
        name: name.trim() || undefined,
        role,
      });
      setFormNote(`Conta criada para ${email.trim()} com perfil ${ROLE_LABEL[role]}.`);
      setName('');
      setEmail('');
      setPassword('');
      setRole('viewer');
      await refresh();
    } catch (error) {
      setFormError(
        error instanceof ApiRequestError ? error.message : 'Não foi possível criar a conta.',
      );
    } finally {
      setBusy(false);
    }
  };

  const changeRole = async (user: ApiManagedUser, next: Role) => {
    setRowError(undefined);
    try {
      await updateUser(token, user.id, {role: next});
      await refresh();
    } catch (error) {
      setRowError(
        error instanceof ApiRequestError ? error.message : 'Não foi possível alterar o perfil.',
      );
    }
  };

  const remove = async (user: ApiManagedUser) => {
    setRowError(undefined);
    try {
      await deleteUser(token, user.id);
      setConfirmDeleteId(null);
      await refresh();
    } catch (error) {
      setRowError(
        error instanceof ApiRequestError ? error.message : 'Não foi possível excluir a conta.',
      );
    }
  };

  const users = usersQuery.data ?? [];
  const rows: UserRow[] = users.map(u => ({
    id: u.id,
    user: u,
    name: u.name || '—',
    email: u.email,
    role: u.role,
    created: new Date(u.createdAt).toLocaleDateString('pt-BR'),
  }));

  const columns: TableColumn<UserRow>[] = [
    {
      key: 'name',
      header: 'Pessoa',
      width: proportional(1),
      renderCell: (item: UserRow) => (
        <VStack gap={0}>
          <HStack gap={2} vAlign="center">
            <Text type="body" weight="semibold">
              {item.name}
            </Text>
            {item.id === session?.id ? <Badge label="você" variant="info" /> : null}
          </HStack>
          <Text type="supporting" color="secondary">
            {item.email}
          </Text>
        </VStack>
      ),
    },
    {
      key: 'role',
      header: 'Perfil e permissões',
      width: pixel(260),
      renderCell: (item: UserRow) =>
        item.id === session?.id ? (
          <Badge label={ROLE_LABEL[item.role]} variant="success" />
        ) : (
          <Selector
            label={`Perfil de ${item.email}`}
            isLabelHidden
            value={item.role}
            options={ROLE_OPTIONS}
            onChange={value => {
              if (value && value !== item.role) void changeRole(item.user, value as Role);
            }}
            width={220}
          />
        ),
    },
    {key: 'created', header: 'Criado em', width: pixel(120)},
    {
      key: 'id',
      header: 'Ações',
      width: pixel(190),
      renderCell: (item: UserRow) =>
        item.id === session?.id ? (
          <Text type="supporting" color="secondary">
            Conta atual
          </Text>
        ) : confirmDeleteId === item.id ? (
          <HStack gap={2}>
            <Button
              label="Confirmar"
              variant="destructive"
              size="sm"
              onClick={() => void remove(item.user)}
            />
            <Button
              label="Cancelar"
              variant="ghost"
              size="sm"
              onClick={() => setConfirmDeleteId(null)}
            />
          </HStack>
        ) : (
          <Button
            label="Excluir"
            variant="ghost"
            size="sm"
            onClick={() => setConfirmDeleteId(item.id)}
          />
        ),
    },
  ];

  return (
    <PageFrame>
      <PageHeader
        title="Usuários e permissões"
        description="Crie contas para outras pessoas e escolha o que cada uma pode fazer no painel."
      />

      <Grid columns={{minWidth: 240, max: 3, repeat: 'fit'}} gap={4}>
        {(Object.keys(ROLE_LABEL) as Role[]).map(r => (
          <Card key={r} elevation="low">
            <VStack gap={2}>
              <Badge
                label={ROLE_LABEL[r]}
                variant={r === 'admin' ? 'success' : r === 'editor' ? 'info' : 'neutral'}
              />
              <Text type="supporting" color="secondary">
                {ROLE_DESCRIPTION[r]}
              </Text>
            </VStack>
          </Card>
        ))}
      </Grid>

      <Card>
        <form onSubmit={create}>
          <VStack gap={4}>
            <VStack gap={1}>
              <Heading level={4} accessibilityLevel={3}>
                Nova conta
              </Heading>
              <Text type="body" color="secondary">
                A pessoa entra com este e-mail e senha no painel e no agente do
                computador. Perfis Leitor e Editor não gerenciam usuários.
              </Text>
            </VStack>
            <HStack gap={3} vAlign="end">
              <TextInput
                label="Nome"
                placeholder="Ex.: Maria Souza"
                value={name}
                onChange={setName}
                isOptional
                width="100%"
              />
              <TextInput
                label="E-mail"
                type="email"
                placeholder="pessoa@exemplo.com"
                value={email}
                onChange={value => {
                  setEmail(value);
                  setFormError(undefined);
                }}
                isRequired
                width="100%"
              />
            </HStack>
            <HStack gap={3} vAlign="end">
              <TextInput
                label="Senha inicial"
                type="password"
                placeholder="Mínimo de 8 caracteres"
                value={password}
                onChange={value => {
                  setPassword(value);
                  setFormError(undefined);
                }}
                isRequired
                width="100%"
              />
              <VStack width={240}>
                <Selector
                  label="Perfil"
                  value={role}
                  options={ROLE_OPTIONS}
                  onChange={value => setRole((value ?? 'viewer') as Role)}
                  width="100%"
                />
              </VStack>
            </HStack>
            <HStack>
              <Button label="Criar conta" variant="primary" type="submit" isLoading={busy} />
            </HStack>
            {formError ? <Badge label={formError} variant="error" /> : null}
            {formNote ? <Badge label={formNote} variant="success" /> : null}
          </VStack>
        </form>
      </Card>

      <Card>
        <VStack gap={4}>
          <Heading level={4} accessibilityLevel={3}>
            Contas do painel
          </Heading>
          {rowError ? <Badge label={rowError} variant="error" /> : null}
          <Table<UserRow>
            data={rows}
            columns={columns}
            idKey="id"
            density="balanced"
            dividers="rows"
            hasHover
            emptyState={
              <Text type="body" color="secondary">
                Nenhuma conta encontrada.
              </Text>
            }
          />
        </VStack>
      </Card>
    </PageFrame>
  );
}
