import type {ConnectionStatus, TelemetrySample, TelemetrySource} from './types';

/**
 * API client (NestJS backend). The web app works standalone with the local
 * simulator store; when the API is reachable it is probed for status and its
 * WebSocket telemetry is merged in (matched by device externalId).
 */
export const API_URL: string =
  (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:3001';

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
}

export async function apiRegister(
  email: string,
  password: string,
): Promise<{user: ApiUser; accessToken: string} | null> {
  try {
    const res = await fetchWithTimeout(
      '/auth/register',
      4000,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({email, password}),
      },
    );
    if (!res.ok) return null;
    return (await res.json()) as {user: ApiUser; accessToken: string};
  } catch {
    return null;
  }
}

export async function apiLogin(
  email: string,
  password: string,
): Promise<{user: ApiUser; accessToken: string} | null> {
  try {
    const res = await fetchWithTimeout(
      '/auth/login',
      4000,
      {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({email, password}),
      },
    );
    if (!res.ok) return null;
    return (await res.json()) as {user: ApiUser; accessToken: string};
  } catch {
    return null;
  }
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

/** Subscribe to the API simulator/connector feed. Returns unsubscribe. */
export async function subscribeApiTelemetry(
  onSample: (sample: ApiTelemetryPayload) => void,
): Promise<() => void> {
  const {io} = await import('socket.io-client');
  const socket = io(API_URL, {transports: ['websocket', 'polling'], reconnectionAttempts: 3});
  socket.on('telemetry', (payload: ApiTelemetryPayload) => onSample(payload));
  return () => {
    socket.disconnect();
  };
}
