import type {ConnectionStatus, TelemetrySample, TelemetrySource} from './types';

/**
 * API client (NestJS backend). The web app is useless without the API session.
 *
 * The Docker image serves the panel and proxies the API on the same origin
 * (see apps/web/nginx.conf), so the same public address works on the LAN, on a
 * VPS and behind a Cloudflare/Tailscale tunnel. The Vite dev server has no
 * proxy, so it talks to port 3001 directly. `VITE_API_URL` overrides both when
 * the API deliberately lives on another host.
 */
const CONFIGURED_API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.trim();

/** Smart connection override (Settings): user-chosen server address, wins over all. */
export const SERVER_URL_KEY = 'energyhub.serverUrl';

export function getStoredServerUrl(): string {
  try {
    return localStorage.getItem(SERVER_URL_KEY) ?? '';
  } catch {
    return '';
  }
}

export function setStoredServerUrl(url: string): void {
  try {
    if (url) localStorage.setItem(SERVER_URL_KEY, url);
    else localStorage.removeItem(SERVER_URL_KEY);
  } catch {
    // storage unavailable — the override simply does not persist
  }
}

function normalizeServerUrl(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    // Keep any path prefix (e.g. the Cloudflare Worker’s /api/v1 mount).
    const prefix = url.pathname.replace(/\/$/, '');
    return `${url.origin}${prefix}`;
  } catch {
    return null;
  }
}

function resolveApiUrl(): string {
  const stored = normalizeServerUrl(getStoredServerUrl());
  if (stored) return stored;
  if (CONFIGURED_API_URL) return CONFIGURED_API_URL;
  const {protocol, hostname, port, origin} = window.location;
  if (port === '5173' || port === '4173') return `${protocol}//${hostname}:3001`;
  return origin;
}

export const API_URL: string = resolveApiUrl();

export type ConnectionKind = 'Local' | 'Nuvem';

/** Where the panel is actually talking to: LAN/host-local vs public cloud. */
export function connectionKind(apiUrl: string = API_URL): ConnectionKind {
  let hostname = '';
  try {
    hostname = new URL(apiUrl).hostname.toLowerCase();
  } catch {
    return 'Nuvem';
  }
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.lan') ||
    /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname) ||
    hostname === '::1'
  ) {
    return 'Local';
  }
  return 'Nuvem';
}

/** Probe a candidate server address (Smart Connection): /health must answer. */
export async function probeServerUrl(raw: string): Promise<{ok: boolean; kind: ConnectionKind | null}> {
  const origin = normalizeServerUrl(raw);
  if (!origin) return {ok: false, kind: null};
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 3000);
  try {
    const res = await fetch(`${origin}/health`, {signal: controller.signal});
    return {ok: res.ok, kind: res.ok ? connectionKind(origin) : null};
  } catch {
    return {ok: false, kind: null};
  } finally {
    window.clearTimeout(timer);
  }
}

async function fetchWithTimeout(path: string, ms = 2500, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(`${API_URL}${path}`, {...init, signal: controller.signal});
  } finally {
    window.clearTimeout(timer);
  }
}

export async function apiHealth(): Promise<boolean> {
  try {
    const res = await fetchWithTimeout('/health', 2000);
    return res.ok;
  } catch {
    return false;
  }
}

export interface ApiUser {
  id: string;
  email: string;
  name: string | null;
  role: 'admin' | 'editor' | 'viewer';
}

export const TOKEN_KEY = 'energyhub.accessToken';
export const USER_KEY = 'energyhub.user';
export const REFRESH_KEY = 'energyhub.refreshToken';
export const SESSION_REFRESHED_EVENT = 'energyhub:session-refreshed';

export class ApiRequestError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
  }
}

async function messageFrom(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as {message?: string | string[]};
    if (Array.isArray(body.message)) return body.message.join(' ');
    if (typeof body.message === 'string') return body.message;
  } catch {
    // non-JSON error body
  }
  return fallback;
}

let refreshInFlight: Promise<string | null> | null = null;

/** Rotate the refresh token once (shared across concurrent 401s). */
export function refreshAccessToken(): Promise<string | null> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    try {
      const refreshToken = localStorage.getItem(REFRESH_KEY);
      if (!refreshToken) return null;
      const res = await fetchWithTimeout(
        '/auth/refresh',
        5000,
        {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({refreshToken}),
        },
      );
      if (!res.ok) return null;
      const data = (await res.json()) as {
        user: ApiUser;
        accessToken: string;
        refreshToken: string;
      };
      localStorage.setItem(TOKEN_KEY, data.accessToken);
      localStorage.setItem(REFRESH_KEY, data.refreshToken);
      localStorage.setItem(USER_KEY, JSON.stringify(data.user));
      window.dispatchEvent(new CustomEvent(SESSION_REFRESHED_EVENT, {detail: data}));
      return data.accessToken;
    } catch {
      return null;
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

async function apiFetch<T>(
  path: string,
  init: RequestInit = {},
  token?: string | null,
  ms = 5000,
  retried = false,
): Promise<T> {
  const res = await fetchWithTimeout(path, ms, {
    ...init,
    headers: {
      ...(init.body ? {'Content-Type': 'application/json'} : {}),
      ...(token ? {Authorization: `Bearer ${token}`} : {}),
      ...(init.headers ?? {}),
    },
  });
  if (res.status === 401 && token && !retried && !path.startsWith('/auth/')) {
    const fresh = await refreshAccessToken();
    if (fresh && fresh !== token) return apiFetch<T>(path, init, fresh, ms, true);
  }
  if (!res.ok) {
    throw new ApiRequestError(
      await messageFrom(res, `Falha na requisição (${res.status}).`),
      res.status,
    );
  }
  return (await res.json()) as T;
}

export type AuthResult =
  | {ok: true; user: ApiUser; accessToken: string; refreshToken?: string}
  | {ok: false; message: string};

export interface AuthStatus {
  hasUsers: boolean;
  selfRegistration: boolean;
}

export async function apiAuthStatus(): Promise<AuthStatus | null> {
  try {
    return await apiFetch<AuthStatus>('/auth/status', {}, null, 3000);
  } catch {
    return null;
  }
}

export async function apiRegister(
  email: string,
  password: string,
  name?: string,
): Promise<AuthResult> {
  try {
    const data = await apiFetch<{user: ApiUser; accessToken: string; refreshToken?: string}>(
      '/auth/register',
      {method: 'POST', body: JSON.stringify({email, password, name})},
      null,
      5000,
    );
    return {ok: true, ...data};
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof ApiRequestError
          ? error.message
          : 'Servidor indisponível. Verifique se a API está no ar.',
    };
  }
}

export async function apiLogin(
  email: string,
  password: string,
): Promise<AuthResult> {
  try {
    const data = await apiFetch<{user: ApiUser; accessToken: string; refreshToken?: string}>(
      '/auth/login',
      {method: 'POST', body: JSON.stringify({email, password})},
      null,
      5000,
    );
    return {ok: true, ...data};
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof ApiRequestError && error.status === 401
          ? 'E-mail ou senha inválidos.'
          : error instanceof ApiRequestError
            ? error.message
            : 'Servidor indisponível. Verifique se a API está no ar.',
    };
  }
}

export async function apiMe(
  token: string,
): Promise<ApiUser | 'unauthorized' | null> {
  try {
    return await apiFetch<ApiUser>('/auth/me', {}, token, 4000);
  } catch (error) {
    // Network/API offline: keep the local session. Only a rejected token logs out.
    return error instanceof ApiRequestError &&
      (error.status === 401 || error.status === 403)
      ? 'unauthorized'
      : null;
  }
}

export async function apiChangePassword(
  token: string,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  await apiFetch('/auth/me/password', {
    method: 'PATCH',
    body: JSON.stringify({currentPassword, newPassword}),
  }, token);
}

export interface ApiManagedUser extends ApiUser {
  createdAt: string;
  updatedAt: string;
}

export async function fetchUsers(token: string): Promise<ApiManagedUser[]> {
  return apiFetch<ApiManagedUser[]>('/users', {}, token);
}

export async function createUser(
  token: string,
  input: {email: string; password: string; name?: string; role: string},
): Promise<ApiManagedUser> {
  return apiFetch<ApiManagedUser>('/users', {
    method: 'POST',
    body: JSON.stringify(input),
  }, token);
}

export async function updateUser(
  token: string,
  id: string,
  patch: {name?: string; role?: string; password?: string},
): Promise<ApiManagedUser> {
  return apiFetch<ApiManagedUser>(`/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  }, token);
}

export async function deleteUser(token: string, id: string): Promise<void> {
  await apiFetch(`/users/${encodeURIComponent(id)}`, {method: 'DELETE'}, token);
}

export interface ApiTelemetryPayload {
  id?: string;
  deviceId: string;
  deviceExternalId?: string;
  timestamp: string;
  watts: number;
  voltageV?: number | null;
  currentA?: number | null;
  cumulativeKwh?: number | null;
  source?: TelemetrySample['source'];
  externalId?: string | null;
  estimated?: boolean;
  batteryPct?: number | null;
  powerState?: string | null;
}

export interface ApiDeviceRecord {
  id: string;
  name: string;
  manufacturer: string;
  model: string;
  category: string;
  subtype?: string | null;
  externalId: string;
  protocol: string;
  source: TelemetrySource;
  connectionStatus: ConnectionStatus;
  profile?: string | null;
  createdAt: string;
}

/** Devices registered in the API (needs the JWT saved at login). */
export async function fetchApiDevices(token: string): Promise<ApiDeviceRecord[] | null> {
  try {
    const res = await fetchWithTimeout('/devices', 4000, {
      headers: {Authorization: `Bearer ${token}`},
    });
    if (!res.ok) return null;
    return (await res.json()) as ApiDeviceRecord[];
  } catch {
    return null;
  }
}

/** Recent stored samples for one API device. */
export async function fetchApiTelemetry(
  token: string,
  deviceId: string,
  limit = 500,
): Promise<ApiTelemetryPayload[] | null> {
  try {
    const res = await fetchWithTimeout(`/telemetry?deviceId=${encodeURIComponent(deviceId)}&limit=${limit}`, 5000, {
      headers: {Authorization: `Bearer ${token}`},
    });
    if (!res.ok) return null;
    return (await res.json()) as ApiTelemetryPayload[];
  } catch {
    return null;
  }
}

export interface MideaPairApiResult {
  ok: boolean;
  error?: string;
  device?: { ip: string; id: number; name: string | null; sn: string | null; type: number | null; version: number | null };
}

/**
 * Asks the Midea connector (via API → MQTT) to cloud-pair the AC with the
 * user's SmartHome credentials. The password is sent once to the local API
 * and forwarded to the connector; neither persists it.
 */
export async function pairMidea(
  token: string,
  input: {email: string; password: string; region?: string; ip?: string},
): Promise<MideaPairApiResult | null> {
  try {
    const res = await fetchWithTimeout('/integrations/midea/pair', 150000, {
      method: 'POST',
      headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'},
      body: JSON.stringify(input),
    });
    return (await res.json()) as MideaPairApiResult;
  } catch {
    return null;
  }
}

/**
 * Download the Windows agent package pre-configured for one device
 * (exe + seed with the public panel URL and the device identity).
 * The user only needs to log in inside the agent.
 */
export async function downloadAgentPackage(deviceId: string, externalId: string): Promise<void> {
  const token = localStorage.getItem(TOKEN_KEY);
  const params = new URLSearchParams({apiUrl: window.location.origin});
  const res = await fetch(`${API_URL}/devices/${deviceId}/agent-package?${params.toString()}`, {
    headers: token ? {Authorization: `Bearer ${token}`} : {},
  });
  if (!res.ok) {
    throw new ApiRequestError(await messageFrom(res, 'Não foi possível gerar o pacote do agente.'), res.status);
  }
  const blob = await res.blob();
  const safeId = (externalId || deviceId).replace(/[^\w-]+/g, '-');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `EnergyHubAgent-${safeId}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Google OIDC: exchange a Google id_token for an EnergyHub session. */
export async function apiGoogleLogin(idToken: string): Promise<AuthResult> {
  try {
    const data = await apiFetch<{user: ApiUser; accessToken: string; refreshToken?: string}>(
      '/auth/google',
      {method: 'POST', body: JSON.stringify({idToken})},
      null,
      8000,
    );
    return {ok: true, ...data};
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof ApiRequestError
          ? error.message
          : 'Não consegui falar com o servidor do Google.',
    };
  }
}

export interface SessionRecord {
  id: string;
  userAgent: string | null;
  ip: string | null;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
}

export async function apiListSessions(token: string): Promise<SessionRecord[]> {
  return apiFetch<SessionRecord[]>('/auth/sessions', {}, token, 8000);
}

export async function apiRevokeSession(token: string, id: string): Promise<void> {
  await apiFetch(`/auth/sessions/${encodeURIComponent(id)}`, {method: 'DELETE'}, token, 8000);
}

export async function apiLogout(token: string): Promise<void> {
  const refreshToken = localStorage.getItem(REFRESH_KEY) ?? undefined;
  try {
    await apiFetch('/auth/logout', {method: 'POST', body: JSON.stringify({refreshToken})}, token, 5000);
  } catch {
    // best-effort: local logout proceeds regardless
  }
}

export interface AppNotification {
  id: string;
  type: string;
  title: string;
  body: string;
  deviceId: string | null;
  readAt: string | null;
  createdAt: string;
}

export async function apiListNotifications(token: string): Promise<AppNotification[]> {
  return apiFetch<AppNotification[]>('/notifications', {}, token, 8000);
}

export async function apiMarkNotificationRead(token: string, id: string): Promise<void> {
  await apiFetch(`/notifications/${encodeURIComponent(id)}/read`, {method: 'PATCH'}, token, 8000);
}

export interface PasskeyRecord {
  id: string;
  name: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export async function apiPasskeyAuthOptions(): Promise<unknown> {
  return apiFetch('/auth/passkeys/auth/options', {method: 'POST', body: JSON.stringify({})}, null, 8000);
}

export async function apiPasskeyAuthVerify(response: unknown): Promise<AuthResult> {
  try {
    const data = await apiFetch<{user: ApiUser; accessToken: string; refreshToken?: string}>(
      '/auth/passkeys/auth/verify',
      {method: 'POST', body: JSON.stringify({response})},
      null,
      8000,
    );
    return {ok: true, ...data};
  } catch (error) {
    return {
      ok: false,
      message: error instanceof ApiRequestError ? error.message : 'Passkey não validada.',
    };
  }
}

export async function apiPasskeyRegisterOptions(token: string): Promise<unknown> {
  return apiFetch('/auth/passkeys/register/options', {method: 'POST', body: JSON.stringify({})}, token, 8000);
}

export async function apiPasskeyRegisterVerify(
  token: string,
  response: unknown,
  name?: string,
): Promise<void> {
  await apiFetch(
    '/auth/passkeys/register/verify',
    {method: 'POST', body: JSON.stringify({response, name})},
    token,
    8000,
  );
}

export async function apiListPasskeys(token: string): Promise<PasskeyRecord[]> {
  return apiFetch<PasskeyRecord[]>('/auth/passkeys', {}, token, 8000);
}

export async function apiDeletePasskey(token: string, id: string): Promise<void> {
  await apiFetch(`/auth/passkeys/${encodeURIComponent(id)}`, {method: 'DELETE'}, token, 8000);
}

export interface AgentTokenRecord {
  id: string;
  label: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

export async function apiCreateAgentToken(
  token: string,
  deviceId: string,
  label?: string,
): Promise<AgentTokenRecord & {token: string}> {
  return apiFetch(
    `/devices/${encodeURIComponent(deviceId)}/agent-tokens`,
    {method: 'POST', body: JSON.stringify({label})},
    token,
    8000,
  );
}

export async function apiListAgentTokens(token: string, deviceId: string): Promise<AgentTokenRecord[]> {
  return apiFetch(`/devices/${encodeURIComponent(deviceId)}/agent-tokens`, {}, token, 8000);
}

export async function apiRevokeAgentToken(token: string, id: string): Promise<void> {
  await apiFetch(`/agent-tokens/${encodeURIComponent(id)}`, {method: 'DELETE'}, token, 8000);
}

/** Subscribe to the API simulator/connector feed. Returns unsubscribe. */
export async function subscribeApiTelemetry(
  onSample: (sample: ApiTelemetryPayload) => void,
): Promise<() => void> {
  const token = localStorage.getItem(TOKEN_KEY);
  if (!token) return () => {};
  const {io} = await import('socket.io-client');
  const socket = io(API_URL, {
    transports: ['websocket', 'polling'],
    auth: {token},
    reconnectionAttempts: 3,
  });
  socket.on('telemetry', (payload: ApiTelemetryPayload) => onSample(payload));
  return () => {
    socket.disconnect();
  };
}
