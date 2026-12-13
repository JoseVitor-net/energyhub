import {useSyncExternalStore} from 'react';
import type {AppState, Device, Settings, TelemetrySample} from './types';
import {addDays} from './energy';

const STORAGE_KEY = 'energyhub.v1';
const MAX_SAMPLES = 60_000;

function loadInitialState(): AppState {
  // Real-data only: start empty; simulated demo fleet is gone for good.
  const empty: AppState = {
    devices: [],
    samples: [],
    settings: {tariffBrlPerKwh: 0.92, simulatorEnabled: false, simulatorIntervalSec: 5},
    seededAt: new Date().toISOString(),
  };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as AppState;
      if (parsed.devices && parsed.samples && parsed.settings) {
        // Strip any legacy locally-seeded simulated devices + their samples.
        const removedIds = new Set(
          parsed.devices.filter(d => d.source === 'simulator' && d.id.startsWith('sim-')).map(d => d.id),
        );
        if (removedIds.size > 0) {
          return {
            ...parsed,
            devices: parsed.devices.filter(d => !removedIds.has(d.id)),
            samples: parsed.samples.filter(s => !removedIds.has(s.deviceId)),
          };
        }
        return parsed;
      }
    }
  } catch {
    // corrupted storage -> start empty below
  }
  return empty;
}

let state: AppState = loadInitialState();
const listeners = new Set<() => void>();

let persistTimer: number | undefined;
function schedulePersist() {
  window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    try {
      // Prune anything older than 35 days so storage stays bounded.
      const cutoff = addDays(new Date(), -35).toISOString();
      const pruned: AppState = {
        ...state,
        samples: state.samples.filter(s => s.timestamp >= cutoff).slice(-MAX_SAMPLES),
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(pruned));
    } catch {
      // storage full/unavailable — in-memory state still works
    }
  }, 1500);
}

function emit() {
  listeners.forEach(l => l());
  schedulePersist();
}

export function getState(): AppState {
  return state;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useEnergyStore(): AppState {
  return useSyncExternalStore(subscribe, getState, getState);
}

/** Idempotent insert: same id OR same (deviceId, timestamp) is ignored. */
export function addSamples(newSamples: TelemetrySample[]) {
  if (newSamples.length === 0) return;
  const ids = new Set(state.samples.map(s => s.id));
  const keys = new Set(state.samples.map(s => `${s.deviceId}|${s.timestamp}`));
  const fresh = newSamples.filter(
    s => !ids.has(s.id) && !keys.has(`${s.deviceId}|${s.timestamp}`),
  );
  if (fresh.length === 0) return;
  const samples = [...state.samples, ...fresh]
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
    .slice(-MAX_SAMPLES);
  state = {...state, samples};
  emit();
}

export interface DeviceInput {
  name: string;
  manufacturer: string;
  model: string;
  category: string;
  subtype?: string;
  externalId: string;
  protocol: string;
  source: Device['source'];
}

export function addDevice(input: DeviceInput): Device {
  const device: Device = {
    ...input,
    id: `dev-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
    connectionStatus: 'unknown',
    createdAt: new Date().toISOString(),
  };
  state = {...state, devices: [...state.devices, device]};
  emit();
  return device;
}

export function updateDevice(id: string, input: DeviceInput) {
  state = {
    ...state,
    devices: state.devices.map(d => (d.id === id ? {...d, ...input} : d)),
  };
  emit();
}

export function deleteDevice(id: string) {
  state = {
    ...state,
    devices: state.devices.filter(d => d.id !== id),
    samples: state.samples.filter(s => s.deviceId !== id),
  };
  emit();
}

export function setDeviceStatus(id: string, status: Device['connectionStatus']) {
  state = {
    ...state,
    devices: state.devices.map(d => (d.id === id ? {...d, connectionStatus: status} : d)),
  };
  emit();
}

export function addManualReading(
  deviceId: string,
  reading: {watts: number; voltageV?: number | null; currentA?: number | null},
) {
  const device = state.devices.find(d => d.id === deviceId);
  if (!device) return;
  const now = new Date();
  addSamples([
    {
      id: `${deviceId}@${now.toISOString()}@manual`,
      deviceId,
      timestamp: now.toISOString(),
      watts: reading.watts,
      voltageV: reading.voltageV ?? null,
      currentA: reading.currentA ?? null,
      cumulativeKwh: null,
      source: 'manual',
      externalId: device.externalId,
    },
  ]);
  setDeviceStatus(deviceId, 'online');
}

export interface ApiDeviceLike {
  id: string;
  name: string;
  manufacturer: string;
  model: string;
  category: string;
  subtype?: string | null;
  externalId: string;
  protocol: string;
  source: Device['source'];
  connectionStatus: Device['connectionStatus'];
  profile?: string | null;
  createdAt: string;
}

/**
 * Merge an API-registered device into the local store, matched by externalId
 * (simulator devices already exist locally and are reused, never duplicated).
 * Returns the local device id.
 */
export function upsertApiDevice(api: ApiDeviceLike): string {
  const existing = state.devices.find(d => d.externalId === api.externalId);
  if (existing) {
    // Keep the local id (samples are keyed by it) but always sync the fields:
    // the API is the source of truth, otherwise stale cached values (status,
    // category typos from older writes) would haunt the panel forever.
    const synced: Device = {
      ...existing,
      name: api.name,
      manufacturer: api.manufacturer ?? '',
      model: api.model ?? '',
      category: api.category ?? 'Outros',
      subtype: api.subtype ?? undefined,
      protocol: api.protocol ?? '',
      source: api.source,
      connectionStatus: api.connectionStatus ?? 'unknown',
      profile: api.profile ?? undefined,
      createdAt: api.createdAt,
    };
    const changed =
      synced.name !== existing.name ||
      synced.manufacturer !== existing.manufacturer ||
      synced.model !== existing.model ||
      synced.category !== existing.category ||
      synced.subtype !== existing.subtype ||
      synced.protocol !== existing.protocol ||
      synced.source !== existing.source ||
      synced.connectionStatus !== existing.connectionStatus ||
      synced.profile !== existing.profile;
    if (changed) {
      state = {...state, devices: state.devices.map(d => (d.id === existing.id ? synced : d))};
      emit();
    }
    return existing.id;
  }
  const device: Device = {
    id: `api-${api.id}`,
    name: api.name,
    manufacturer: api.manufacturer ?? '',
    model: api.model ?? '',
    category: api.category ?? 'Outros',
    subtype: api.subtype ?? undefined,
    externalId: api.externalId,
    protocol: api.protocol ?? '',
    source: api.source,
    connectionStatus: api.connectionStatus ?? 'unknown',
    profile: api.profile ?? undefined,
    createdAt: api.createdAt,
  };
  state = {...state, devices: [...state.devices, device]};
  emit();
  return device.id;
}

/**
 * Remove the locally-seeded simulated demo devices (and their samples).
 * Called after a successful API merge that brings real devices — the panel
 * then shows only equipment the user actually added/connected.
 */
export function purgeSeededSimulators() {
  const removed = state.devices.filter(d => d.source === 'simulator' && d.id.startsWith('sim-'));
  if (removed.length === 0) return;
  const removedIds = new Set(removed.map(d => d.id));
  state = {
    ...state,
    devices: state.devices.filter(d => !removedIds.has(d.id)),
    samples: state.samples.filter(s => !removedIds.has(s.deviceId)),
  };
  emit();
}

export function updateSettings(patch: Partial<Settings>) {
  state = {...state, settings: {...state.settings, ...patch}};
  emit();
}

export function clearLocalData() {
  state = {
    devices: [],
    samples: [],
    settings: state.settings,
    seededAt: new Date().toISOString(),
  };
  emit();
}
