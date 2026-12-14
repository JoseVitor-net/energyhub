import {useSyncExternalStore} from 'react';
import {
  REFRESH_KEY,
  SESSION_REFRESHED_EVENT,
  TOKEN_KEY,
  USER_KEY,
  type ApiUser,
} from './api';

export type Role = 'admin' | 'editor' | 'viewer';

export interface Session {
  id: string;
  name: string;
  email: string;
  role: Role;
  token: string;
}

export const ROLE_LABEL: Record<Role, string> = {
  admin: 'Administrador',
  editor: 'Editor',
  viewer: 'Leitor',
};

export const ROLE_DESCRIPTION: Record<Role, string> = {
  admin: 'Acesso total: equipamentos, configurações e usuários.',
  editor: 'Vê tudo e pode cadastrar/editar equipamentos e medições.',
  viewer: 'Somente leitura: acompanha os dados, sem alterar nada.',
};

function loadSession(): Session | null {
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    const raw = localStorage.getItem(USER_KEY);
    if (!token || !raw) return null;
    const user = JSON.parse(raw) as Partial<Session>;
    if (!user?.email || !user.role || !user.id) return null;
    return {
      id: user.id,
      name: user.name || user.email,
      email: user.email,
      role: user.role as Role,
      token,
    };
  } catch {
    return null;
  }
}

let session: Session | null = loadSession();
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach(l => l());
}

export function saveSession(user: ApiUser, token: string, refreshToken?: string) {
  session = {
    id: user.id,
    name: user.name || user.email,
    email: user.email,
    role: user.role,
    token,
  };
  localStorage.setItem(USER_KEY, JSON.stringify({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
  }));
  localStorage.setItem(TOKEN_KEY, token);
  if (refreshToken) localStorage.setItem(REFRESH_KEY, refreshToken);
  emit();
}

// Silent refresh (api.ts) updates storage and broadcasts the new pair.
if (typeof window !== 'undefined') {
  window.addEventListener(SESSION_REFRESHED_EVENT, (event: Event) => {
    const detail = (event as CustomEvent<{user: ApiUser; accessToken: string; refreshToken?: string}>).detail;
    if (detail?.user && detail.accessToken) {
      saveSession(detail.user, detail.accessToken, detail.refreshToken);
    }
  });
}

export function updateSessionUser(user: ApiUser) {
  if (!session) return;
  saveSession(user, session.token);
}

export function logout() {
  session = null;
  localStorage.removeItem(USER_KEY);
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_KEY);
  emit();
}

export function getSession(): Session | null {
  return session;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSession(): Session | null {
  return useSyncExternalStore(subscribe, getSession, getSession);
}

export interface Permissions {
  role: Role | null;
  isAdmin: boolean;
  canEdit: boolean;
  canManageSettings: boolean;
  canManageUsers: boolean;
}

export function permissionsFor(role: Role | null | undefined): Permissions {
  const isAdmin = role === 'admin';
  return {
    role: role ?? null,
    isAdmin,
    canEdit: isAdmin || role === 'editor',
    canManageSettings: isAdmin,
    canManageUsers: isAdmin,
  };
}

export function usePermissions(): Permissions {
  const current = useSession();
  return permissionsFor(current?.role ?? null);
}
