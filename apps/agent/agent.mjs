#!/usr/bin/env node
/**
 * EnergyHub Windows Agent
 * ------------------------
 * Runs on a Windows PC, estimates its power draw from CPU/GPU utilization
 * and posts normalized telemetry ({deviceId, timestamp, watts, source:
 * "windows-agent"}) to the EnergyHub API every N seconds.
 *
 * Installed to run at boot (Scheduled Task "EnergyHub Agent", SYSTEM) via
 * install.ps1 — survives reboots and works before user logon.
 *
 * Honesty note: most PCs don't expose whole-system watts. CPU power is
 * ESTIMATED from the configured TDP x utilization; an NVIDIA GPU reports
 * real board power via nvidia-smi when present. Tune `cpuTdpW`, `baseWatts`
 * and `monitorCount` in agent.config.json for your machine. For laboratory
 * accuracy, measure the PC on a smart plug and calibrate `baseWatts`.
 */
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import os from 'node:os';

const execFileAsync = promisify(execFile);
const DIR = dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = join(DIR, 'agent.config.json');
const LOG_PATH = join(DIR, 'agent.log');
const SPOOL_PATH = join(DIR, 'agent-spool.jsonl');
const SPOOL_MAX_LINES = 5000;

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  try {
    if (existsSync(LOG_PATH) && statSync(LOG_PATH).size > 2_000_000) {
      renameSync(LOG_PATH, `${LOG_PATH}.old`);
    }
    appendFileSync(LOG_PATH, `${line}\n`);
  } catch {
    // logging to file is best-effort
  }
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      args[key] = next;
      i++;
    } else {
      args[key] = true;
    }
  }
  return args;
}

function loadConfig() {
  if (!existsSync(CONFIG_PATH)) return null;
  return JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
}

function saveConfig(config) {
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
}

function defaultExternalId() {
  return `PC-${os.hostname().replace(/[^A-Za-z0-9-]/g, '')}`;
}

// ---------------------------------------------------------------- metrics

async function cpuPercentViaTypeperf() {
  const { stdout } = await execFileAsync(
    'typeperf',
    ['\\Processor(_Total)\\% Processor Time', '-sc', '1'],
    { timeout: 8000, windowsHide: true },
  );
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const last = lines[lines.length - 1];
  const value = Number(last.split(',')[1]?.replaceAll('"', ''));
  if (!Number.isFinite(value)) throw new Error(`typeperf parse failed: ${last}`);
  return value;
}

async function cpuPercentViaCim() {
  const { stdout } = await execFileAsync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average',
    ],
    { timeout: 15000, windowsHide: true },
  );
  const value = Number(stdout.trim());
  if (!Number.isFinite(value)) throw new Error(`CIM parse failed: ${stdout}`);
  return value;
}

async function collectCpuPercent() {
  try {
    return await cpuPercentViaTypeperf();
  } catch {
    return cpuPercentViaCim();
  }
}

async function collectNvidiaGpu() {
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=power.draw,utilization.gpu,temperature.gpu', '--format=csv,noheader,nounits'],
      { timeout: 5000, windowsHide: true },
    );
    const [power, util, temp] = stdout.trim().split('\n')[0].split(',').map((v) => Number(v.trim()));
    return {
      powerW: Number.isFinite(power) ? power : null,
      utilPct: Number.isFinite(util) ? util : null,
      tempC: Number.isFinite(temp) ? temp : null,
    };
  } catch {
    return null;
  }
}

/** Documented estimation model (see header comment). */
export function estimateWatts({ cpuPct, gpu }, config) {
  const cpuTdpW = Number(config.cpuTdpW ?? 35);
  const baseWatts = Number(config.baseWatts ?? 15);
  const gpuTdpW = Number(config.gpuTdpW ?? 0);
  const monitorCount = Number(config.monitorCount ?? 1);
  const monitorWattsEach = Number(config.monitorWattsEach ?? 18);

  const cpuW = cpuTdpW * (0.12 + 0.88 * Math.min(100, Math.max(0, cpuPct)) / 100);
  let gpuW = 0;
  if (gpu?.powerW != null) gpuW = gpu.powerW; // real board power
  else if (gpuTdpW > 0 && gpu?.utilPct != null) gpuW = gpuTdpW * (gpu.utilPct / 100);

  const total = baseWatts + cpuW + gpuW + monitorCount * monitorWattsEach;
  return Math.round(total * 10) / 10;
}

async function collectSample(config) {
  const cpuPct = await collectCpuPercent();
  const gpu = await collectNvidiaGpu();
  const watts = estimateWatts({ cpuPct, gpu }, config);
  return { cpuPct: Math.round(cpuPct * 10) / 10, gpu, watts };
}

// ------------------------------------------------------------------- API

function apiUrl(config) {
  return String(config.apiUrl ?? 'http://localhost:3001').replace(/\/$/, '');
}

async function apiFetch(config, path, { method = 'GET', body } = {}) {
  const res = await fetch(`${apiUrl(config)}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(config.accessToken ? { Authorization: `Bearer ${config.accessToken}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // empty/non-JSON body
  }
  return { status: res.status, json };
}

async function login(config) {
  const res = await apiFetch(
    { ...config, accessToken: undefined },
    '/auth/login',
    { method: 'POST', body: { email: config.email, password: config.password } },
  );
  if (res.status !== 200) throw new Error(`login falhou (HTTP ${res.status})`);
  config.accessToken = res.json.accessToken;
  saveConfig(config);
  return config;
}

async function ensureToken(config, { registerIfNeeded = false } = {}) {
  if (config.accessToken) return config;
  if (!config.email || !config.password) {
    throw new Error('Sem credenciais no agent.config.json — rode: node agent.mjs --setup');
  }
  try {
    return await login(config);
  } catch (err) {
    if (registerIfNeeded) {
      const res = await apiFetch(
        { ...config, accessToken: undefined },
        '/auth/register',
        { method: 'POST', body: { email: config.email, password: config.password, name: config.userName ?? 'Agente Windows' } },
      );
      if (res.status === 201 || res.status === 200) {
        config.accessToken = res.json.accessToken;
        saveConfig(config);
        return config;
      }
    }
    throw err;
  }
}

async function ensureDevice(config) {
  if (config.deviceId) return config;
  const list = await apiFetch(config, '/devices');
  if (list.status === 200 && Array.isArray(list.json)) {
    const found = list.json.find((d) => d.externalId === config.externalId);
    if (found) {
      config.deviceId = found.id;
      saveConfig(config);
      return config;
    }
  }
  const created = await apiFetch(config, '/devices', {
    method: 'POST',
    body: {
      name: config.deviceName,
      manufacturer: 'PC Windows',
      model: os.cpus()[0]?.model ?? 'Windows',
      category: 'Escritório',
      externalId: config.externalId,
      protocol: 'Agente Windows',
      source: 'windows-agent',
    },
  });
  if (created.status !== 201 && created.status !== 200) {
    throw new Error(`cadastro do dispositivo falhou (HTTP ${created.status}): ${JSON.stringify(created.json)}`);
  }
  config.deviceId = created.json.id;
  saveConfig(config);
  await apiFetch(config, `/devices/${config.deviceId}`, {
    method: 'PATCH',
    body: { connectionStatus: 'online' },
  });
  return config;
}

async function sendSample(config, sample) {
  const res = await apiFetch(config, '/telemetry', { method: 'POST', body: sample });
  if (res.status === 401) {
    // token expired — re-login once and retry
    delete config.accessToken;
    await ensureToken(config);
    const retry = await apiFetch(config, '/telemetry', { method: 'POST', body: sample });
    return retry.status === 200 || retry.status === 201;
  }
  return res.status === 200 || res.status === 201;
}

// ----------------------------------------------------------------- spool

function spoolAppend(sample) {
  try {
    appendFileSync(SPOOL_PATH, `${JSON.stringify(sample)}\n`);
    const lines = readFileSync(SPOOL_PATH, 'utf8').split('\n').filter(Boolean);
    if (lines.length > SPOOL_MAX_LINES) {
      writeFileSync(SPOOL_PATH, `${lines.slice(-SPOOL_MAX_LINES).join('\n')}\n`);
    }
  } catch {
    // spool is best-effort
  }
}

async function spoolFlush(config, max = 60) {
  if (!existsSync(SPOOL_PATH)) return 0;
  const lines = readFileSync(SPOOL_PATH, 'utf8').split('\n').filter(Boolean);
  if (lines.length === 0) return 0;
  let sent = 0;
  const remaining = [...lines];
  while (remaining.length > 0 && sent < max) {
    const sample = JSON.parse(remaining[0]);
    if (await sendSample(config, sample)) {
      remaining.shift();
      sent++;
    } else {
      break;
    }
  }
  writeFileSync(SPOOL_PATH, remaining.length ? `${remaining.join('\n')}\n` : '');
  return sent;
}

// ------------------------------------------------------------------- setup

async function prompt(question, fallback) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((resolve) =>
    rl.question(fallback ? `${question} [${fallback}]: ` : `${question}: `, resolve),
  );
  rl.close();
  return answer.trim() || fallback || '';
}

async function setup(args) {
  const existing = loadConfig() ?? {};
  const config = {
    apiUrl: args.apiUrl ?? existing.apiUrl ?? 'http://localhost:3001',
    email: args.email ?? existing.email ?? (await prompt('E-mail da conta EnergyHub', 'agent@energyhub.local')),
    password: args.password ?? existing.password ?? (await prompt('Senha', 'TroqueEstaSenha')),
    userName: args.name ?? existing.userName ?? 'Agente Windows',
    deviceName: args.device ?? existing.deviceName ?? os.hostname(),
    externalId: args.externalId ?? existing.externalId ?? defaultExternalId(),
    deviceId: existing.deviceId,
    accessToken: existing.accessToken,
    intervalSec: Number(args.interval ?? existing.intervalSec ?? 5),
    cpuTdpW: Number(args.cpuTdp ?? existing.cpuTdpW ?? 35),
    gpuTdpW: Number(args.gpuTdp ?? existing.gpuTdpW ?? 0),
    baseWatts: Number(args.baseWatts ?? existing.baseWatts ?? 15),
    monitorCount: Number(args.monitors ?? existing.monitorCount ?? 1),
    monitorWattsEach: Number(args.monitorWatts ?? existing.monitorWattsEach ?? 18),
  };
  log(`setup: ${config.apiUrl} como ${config.email}, dispositivo ${config.externalId}`);
  delete config.accessToken;
  await ensureToken(config, { registerIfNeeded: true });
  await ensureDevice(config);
  saveConfig(config);
  log(`setup concluído. deviceId=${config.deviceId} — rode "node agent.mjs --once" para testar.`);
  return config;
}

// -------------------------------------------------------------------- main

async function tick(config, state) {
  if (state.busy) return;
  state.busy = true;
  try {
    const { cpuPct, gpu, watts } = await collectSample(config);
    const sample = {
      deviceId: config.deviceId,
      timestamp: new Date().toISOString(),
      watts,
      source: 'windows-agent',
    };
    const sent = await sendSample(config, sample).catch(() => false);
    if (sent) {
      const flushed = await spoolFlush(config).catch(() => 0);
      log(`ok ${watts}W cpu=${cpuPct}%${gpu ? ` gpu=${gpu.powerW ?? gpu.utilPct ?? '?'}${gpu.powerW != null ? 'W' : '%'}` : ''}${flushed ? ` (spool liberado: ${flushed})` : ''}`);
    } else {
      spoolAppend(sample);
      log(`API indisponível — amostra ${watts}W guardada no spool`);
    }
  } catch (err) {
    log(`tick falhou: ${String(err)}`);
  } finally {
    state.busy = false;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.setup) {
    await setup(args);
    return;
  }

  const config = loadConfig();

  if (args['dry-run']) {
    const m = await collectSample(config ?? {});
    console.log(JSON.stringify(m, null, 2));
    return;
  }

  if (!config) {
    log('agent.config.json não encontrado — rode: node agent.mjs --setup');
    process.exit(1);
  }

  await ensureToken(config);
  await ensureDevice(config);

  if (args.once) {
    const state = { busy: false };
    await tick(config, state);
    return;
  }

  log(`EnergyHub Agent iniciado — ${config.deviceName} (${config.externalId}) a cada ${config.intervalSec}s para ${config.apiUrl}`);
  const state = { busy: false };
  await tick(config, state);
  const timer = setInterval(() => void tick(config, state), Math.max(1, Number(config.intervalSec ?? 5)) * 1000);
  const shutdown = () => {
    clearInterval(timer);
    log('EnergyHub Agent encerrado');
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  log(`erro fatal: ${String(err)}`);
  process.exit(1);
});
