import type {TelemetrySample} from './types';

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
