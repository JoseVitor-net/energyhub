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
 * Honesty note: most PCs don't expose whole-system watts on AC power. CPU
 * power is ESTIMATED from the configured TDP x utilization there; an NVIDIA
 * GPU reports real board power via nvidia-smi when present. Tune `cpuTdpW`,
 * `baseWatts` and `monitorCount` in agent.config.json. For laboratory
 * accuracy on AC, measure the PC on a smart plug.
 *
 * Two device types (`deviceType` in config):
 * - "desktop": no battery, always on AC — always sends telemetry.
 * - "notebook": home energy is only consumed with the charger plugged in.
 *   On battery it sends NOTHING (house draw = 0). On AC it sends the system
 *   estimate plus the real battery-charging power (root\wmi slope) while
 *   charging.
 */
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
const LOCK_PATH = join(DIR, 'agent.pid');

/** Single-instance guard: a second loop process would double-send telemetry. */
function acquireLock() {
  if (existsSync(LOCK_PATH)) {
    const pid = Number(readFileSync(LOCK_PATH, 'utf8').trim());
    if (pid && pid !== process.pid) {
      try {
        process.kill(pid, 0);
        return false; // previous owner still alive
      } catch {
        // stale lock from a dead process — take over
      }
    }
  }
  writeFileSync(LOCK_PATH, String(process.pid));
  return true;
}

function releaseLock() {
  try {
    if (readFileSync(LOCK_PATH, 'utf8').trim() === String(process.pid)) rmSync(LOCK_PATH);
  } catch {
    // best-effort
  }
}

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

/**
 * Real battery discharge measurement (laptops): root\wmi exposes remaining
 * and full-charge capacity in mWh. (delta mWh / delta time) = real watts
 * drawn from the battery — the whole system at that moment. Only valid
 * while discharging (unplugged); on AC power there is no battery-side
 * measurement, so the TDP estimate remains the fallback.
 */
async function collectBattery() {
  const ps =
    "$s=Get-CimInstance -Namespace root\\wmi -ClassName BatteryStatus;" +
    "$c=Get-CimInstance -Namespace root\\wmi -ClassName BatteryFullChargedCapacity;" +
    '[PSCustomObject]@{PowerOnline=$s.PowerOnline;Discharging=$s.Discharging;RemainingCapacity=$s.RemainingCapacity;FullChargedCapacity=$c.FullChargedCapacity} | ConvertTo-Json -Compress';
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', ps],
    { timeout: 12000, windowsHide: true },
  );
  const parsed = JSON.parse(stdout.trim());
  const row = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!row || row.RemainingCapacity == null) return null;
  return {
    powerOnline: Boolean(row.PowerOnline),
    discharging: Boolean(row.Discharging),
    remainingMwh: Number(row.RemainingCapacity),
    fullMwh: row.FullChargedCapacity != null ? Number(row.FullChargedCapacity) : null,
  };
}

/**
 * Real hardware sensors via LibreHardwareMonitor's WMI namespace
 * (root\LibreHardwareMonitor). Requires LHM running (admin first run for
 * the sensor driver). Probes once per process: if the namespace is absent
 * we never ask again. Returns CPU package power (Intel RAPL / AMD SMU —
 * real silicon power) when exposed; whole-system AC watts still need the
 * remainder (fans/PSU losses/displays) estimated via baseWatts/monitors.
 */
async function collectLhmSensors(state) {
  if (state.lhmAvailable === false) return null;
  const ps =
    'Get-CimInstance -Namespace root\\LibreHardwareMonitor -ClassName Sensor | ' +
    'Select-Object Name,SensorType,Value | ConvertTo-Json -Compress -Depth 2';
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', ps],
    { timeout: 12000, windowsHide: true },
  );
  state.lhmAvailable = true;
  const parsed = JSON.parse(stdout.trim());
  const rows = (Array.isArray(parsed) ? parsed : [parsed])
    .map((r) => ({ name: String(r.Name ?? ''), type: String(r.SensorType ?? ''), value: Number(r.Value) }))
    .filter((s) => Number.isFinite(s.value));
  const powerSensors = rows.filter((s) => /power/i.test(s.type));
  const cpuPackage =
    powerSensors.find((s) => /cpu package|cpu core|package/i.test(s.name)) ?? null;
  return { cpuPackageW: cpuPackage?.value ?? null, powerSensors };
}

/**
 * Signed battery slope from capacity history (needs a >=45s-old sample):
 * positive = discharging watts, negative = charging watts (absolute returned
 * by callers). Null when the window is too short/noisy.
 */
function batterySlopeWatts(history, now) {
  const candidates = history.filter((h) => now - h.t >= 45_000 && now - h.t <= 240_000);
  if (candidates.length === 0) return null;
  const old = candidates[0]; // oldest within the window -> best slope
  const current = history[history.length - 1];
  const hours = (now - old.t) / 3_600_000;
  if (hours <= 0) return null;
  const deltaMwh = old.remainingMwh - current.remainingMwh;
  return Math.round(((deltaMwh / 1000) / hours) * 10) / 10;
}

function isNotebook(config) {
  return (config.deviceType ?? 'desktop') === 'notebook';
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
  if (res.status !== 200 && res.status !== 201) throw new Error(`login falhou (HTTP ${res.status})`);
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
  if (config.deviceId) {
    // Keep subtype/category in sync on the already-registered device.
    if (config.deviceType) {
      await apiFetch(config, `/devices/${config.deviceId}`, {
        method: 'PATCH',
        body: { connectionStatus: 'online', subtype: config.deviceType, category: 'Computadores' },
      }).catch(() => {});
    }
    return config;
  }
  const list = await apiFetch(config, '/devices');
  if (list.status === 200 && Array.isArray(list.json)) {
    const found = list.json.find((d) => d.externalId === config.externalId);
    if (found) {
      config.deviceId = found.id;
      saveConfig(config);
      if (config.deviceType) {
        await apiFetch(config, `/devices/${found.id}`, {
          method: 'PATCH',
          body: { connectionStatus: 'online', subtype: config.deviceType, category: 'Computadores' },
        });
      }
      return config;
    }
  }
  const created = await apiFetch(config, '/devices', {
    method: 'POST',
    body: {
      name: config.deviceName,
      manufacturer: 'PC Windows',
      model: os.cpus()[0]?.model ?? 'Windows',
      category: 'Computadores',
      externalId: config.externalId,
      protocol: 'Agente Windows',
      subtype: config.deviceType ?? 'desktop',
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
  const deviceTypeArg = args.type ?? args['device-type'] ?? args.deviceType;
  if (deviceTypeArg && !['notebook', 'desktop'].includes(deviceTypeArg)) {
    throw new Error(`--type deve ser notebook ou desktop (recebido: ${deviceTypeArg})`);
  }
  const config = {
    apiUrl: args.apiUrl || existing.apiUrl || 'http://localhost:3001',
    email: args.email || existing.email || (await prompt('E-mail da conta EnergyHub', 'agent@energyhub.local')),
    password: args.password || existing.password || (await prompt('Senha (obrigatoria)')),
    userName: args.name || existing.userName || 'Agente Windows',
    deviceName: args.device || existing.deviceName || os.hostname(),
    externalId: args.externalId || existing.externalId || defaultExternalId(),
    deviceType: deviceTypeArg || existing.deviceType || 'desktop',
    deviceId: existing.deviceId,
    accessToken: existing.accessToken,
    intervalSec: Number(args.interval ?? existing.intervalSec ?? 5),
    cpuTdpW: Number(args['cpu-tdp'] ?? args.cpuTdp ?? existing.cpuTdpW ?? 35),
    gpuTdpW: Number(args['gpu-tdp'] ?? args.gpuTdp ?? existing.gpuTdpW ?? 0),
    baseWatts: Number(args['base-watts'] ?? args.baseWatts ?? existing.baseWatts ?? 15),
    monitorCount: Number(args.monitors ?? existing.monitorCount ?? 1),
    monitorWattsEach: Number(args['monitor-watts'] ?? args.monitorWatts ?? existing.monitorWattsEach ?? 18),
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
    const { cpuPct, gpu, watts: estimatedWatts } = await collectSample(config);

    let watts = estimatedWatts;
    let wattsSource = isNotebook(config) ? 'rede (estimado)' : 'estimado';
    let battery = null;
    let chargeW = 0;

    if (isNotebook(config)) {
      // NOTEBOOK LOGIC: home (AC) energy is only consumed with the charger
      // plugged in. On battery the house draw is zero — send nothing.
      try {
        battery = await collectBattery();
      } catch {
        battery = null;
      }
      if (battery && battery.remainingMwh != null) {
        state.batteryHistory ??= [];
        const nowMs = Date.now();
        state.batteryHistory.push({ t: nowMs, ...battery });
        state.batteryHistory = state.batteryHistory.filter((h) => nowMs - h.t <= 300_000);

        if (!battery.powerOnline) {
          if (!state.onBattery || nowMs - (state.lastBatteryLogAt ?? 0) > 120_000) {
            log('Notebook na bateria — sem consumo da rede elétrica; nada a enviar.');
            state.onBattery = true;
            state.lastBatteryLogAt = nowMs;
          }
          return;
        }
        state.onBattery = false;

        // On AC while charging: real power flowing into the battery
        // (capacity slope) is added below, on top of the system draw.
        const slope = batterySlopeWatts(state.batteryHistory, nowMs);
        if (slope != null && slope < 0) chargeW = Math.abs(slope);
      }
    }
    // DESKTOP LOGIC: no battery — always plugged, always sends.
    // Real silicon power (LibreHardwareMonitor) beats the TDP estimate
    // whenever the sensor is exposed; remainder stays modeled.
    const lhm = await collectLhmSensors(state).catch(() => null);
    if (lhm?.cpuPackageW != null) {
      watts =
        Math.round(
          (lhm.cpuPackageW +
            (gpu?.powerW ?? 0) +
            Number(config.baseWatts ?? 15) +
            Number(config.monitorCount ?? 1) * Number(config.monitorWattsEach ?? 18)) *
            10,
        ) / 10;
      wattsSource = isNotebook(config) ? 'rede (LHM real parcial)' : 'LHM (real parcial)';
    }
    if (chargeW > 0) {
      watts = Math.round((watts + chargeW) * 10) / 10;
      wattsSource = wattsSource.includes('LHM')
        ? 'rede (LHM + carga real)'
        : 'rede (estimado + carga real)';
    }

    const sample = {
      deviceId: config.deviceId,
      timestamp: new Date().toISOString(),
      watts,
      source: 'windows-agent',
    };
    const sent = await sendSample(config, sample).catch(() => false);
    const batteryInfo =
      battery && battery.fullMwh
        ? ` bat=${Math.round((battery.remainingMwh / battery.fullMwh) * 100)}%`
        : '';
    if (sent) {
      const flushed = await spoolFlush(config).catch(() => 0);
      log(`ok ${watts}W [${wattsSource}] cpu=${cpuPct}%${batteryInfo}${gpu ? ` gpu=${gpu.powerW ?? gpu.utilPct ?? '?'}${gpu.powerW != null ? 'W' : '%'}` : ''}${flushed ? ` (spool liberado: ${flushed})` : ''}`);
    } else {
      spoolAppend(sample);
      log(`API indisponível — amostra ${watts}W [${wattsSource}] guardada no spool`);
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
    const battery = isNotebook(config ?? {})
      ? await collectBattery().catch(() => null)
      : null;
    const lhmState = {};
    const lhm = await collectLhmSensors(lhmState).catch(() => null);
    const wouldSend = !(isNotebook(config ?? {}) && battery && !battery.powerOnline);
    console.log(JSON.stringify({ ...m, battery, lhm, deviceType: config?.deviceType ?? 'desktop', wouldSendToPanel: wouldSend }, null, 2));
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

  if (!acquireLock()) {
    log('Outra instância do agente já está rodando — encerrando esta.');
    process.exit(1);
  }
  log(`EnergyHub Agent iniciado — ${config.deviceName} (${config.externalId}) a cada ${config.intervalSec}s para ${config.apiUrl}`);
  const state = { busy: false };
  await tick(config, state);
  const timer = setInterval(() => void tick(config, state), Math.max(1, Number(config.intervalSec ?? 5)) * 1000);
  const shutdown = () => {
    clearInterval(timer);
    releaseLock();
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
