#!/usr/bin/env python3
"""
EnergyHub Agent (Windows) — programa unico (.exe) com painel grafico.

- Abrir o .exe mostra um painel (login/senha, tipo notebook/desktop,
  perfil de potencia, "iniciar com o Windows", log ao vivo).
- "Conectar e iniciar" faz login/registro na API, cadastra este PC,
  grava a configuracao em C:\\ProgramData\\EnergyHub\\agent.json e comeca
  a enviar telemetria a cada N segundos.
- Com "Iniciar com o Windows" marcado, instala Tarefa Agendada SYSTEM
  (roda no boot, antes do login, inclusive com a tela bloqueada) que
  executa o mesmo .exe com --service (sem janela). Sem permissao para a
  tarefa, usa a chave Run do usuario como fallback (logon).
- Notebook: so envia com o carregador conectado (AC); desktop: sempre.
- Watts: estimativa TDPxuso, ou reais de bateria (descarga/carga via
  root\\wmi) e CPU package power via LibreHardwareMonitor quando presente.
"""
import json
import os
import platform
import queue
import re
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import uuid
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

# ------------------------------------------------------------------- config

def config_dir() -> Path:
    env_path = os.environ.get("ENERGYHUB_AGENT_CONFIG")
    if env_path:
        return Path(env_path).parent
    program_data = Path(os.environ.get("PROGRAMDATA", r"C:\ProgramData"))
    try:
        candidate = program_data / "EnergyHub"
        candidate.mkdir(parents=True, exist_ok=True)
        probe = candidate / ".write-test"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
        return candidate
    except Exception:
        base = Path(sys.executable).parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parent
        return base


CONFIG_DIR = config_dir()
CONFIG_PATH = Path(os.environ.get("ENERGYHUB_AGENT_CONFIG", str(CONFIG_DIR / "agent.json")))
LOG_PATH = CONFIG_DIR / "agent-win.log"
SPOOL_PATH = CONFIG_DIR / "agent-spool.jsonl"  # legacy (pre-SQLite), migrated on start
QUEUE_PATH = CONFIG_DIR / "agent-queue.db"
LOCK_PATH = CONFIG_DIR / "agent.pid"

DEFAULTS = {
    "apiUrl": "http://localhost:3001",
    "email": "",
    "password": "",
    "accessToken": "",
    # Per-installation agent token (eh_agent_..., scoped to this device).
    # When set, the personal password login is NOT used.
    "agentToken": "",
    "userName": "Agente Windows",
    "deviceName": platform.node() or "Meu PC",
    "externalId": "",
    "deviceId": "",
    "deviceType": "desktop",
    "intervalSec": 5,
    "cpuTdpW": 35,
    "gpuTdpW": 0,
    "baseWatts": 15,
    "monitorCount": 1,
    "monitorWattsEach": 18,
}


def default_external_id():
    host = "".join(ch for ch in (platform.node() or "PC") if ch.isalnum() or ch == "-")
    return f"PC-{host}"


SEED_KEYS = ("apiUrl", "deviceId", "externalId", "deviceName", "deviceType", "agentToken")


def _seed_path() -> Path:
    """Per-device config shipped inside the configured download ZIP.

    Placed next to the exe; applied on first run (a saved config in
    ProgramData always wins afterwards), so the user only has to log in.
    """
    base = Path(sys.executable).parent if getattr(sys, "frozen", False) else Path(__file__).resolve().parent
    return base / "energyhub.seed.json"


def load_config():
    cfg = dict(DEFAULTS)
    seed_path = _seed_path()
    if seed_path.exists():
        try:
            seed_data = json.loads(seed_path.read_text(encoding="utf-8"))
            for key in SEED_KEYS:
                if seed_data.get(key):
                    cfg[key] = seed_data[key]
        except Exception:
            pass
    if CONFIG_PATH.exists():
        try:
            cfg.update(json.loads(CONFIG_PATH.read_text(encoding="utf-8")))
        except Exception:
            pass
    if not cfg.get("externalId"):
        cfg["externalId"] = default_external_id()
    return cfg


def save_config(cfg):
    CONFIG_DIR.mkdir(parents=True, exist_ok=True)
    CONFIG_PATH.write_text(json.dumps(cfg, indent=2), encoding="utf-8")


def file_log(message):
    line = f"[{time.strftime('%Y-%m-%dT%H:%M:%S')}] {message}"
    print(line, flush=True)
    try:
        with open(LOG_PATH, "a", encoding="utf-8") as fh:
            fh.write(line + "\n")
    except Exception:
        pass


# ------------------------------------------------- offline queue (SQLite)
# Every sample is persisted locally FIRST (WAL + synchronous=NORMAL), then a
# flusher sends due rows in chronological order. Survives crashes/reboots;
# retries back off exponentially; the API dedupes by clientSampleId.

MAX_ATTEMPTS = 100
BASE_BACKOFF_MS = 5_000
MAX_BACKOFF_MS = 300_000


class _QueueConnection(sqlite3.Connection):
    """sqlite3's __exit__ only commits; we also need to close (WAL files)."""

    def __exit__(self, *args):
        try:
            return super().__exit__(*args)
        finally:
            self.close()


def _queue_conn():
    conn = sqlite3.connect(str(QUEUE_PATH), timeout=15, factory=_QueueConnection)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute(
        "CREATE TABLE IF NOT EXISTS pending_samples ("
        " rowid INTEGER PRIMARY KEY AUTOINCREMENT,"
        " sample_id TEXT UNIQUE NOT NULL,"
        " created_ms INTEGER NOT NULL,"
        " payload TEXT NOT NULL,"
        " attempts INTEGER NOT NULL DEFAULT 0,"
        " next_attempt_ms INTEGER NOT NULL DEFAULT 0)"
    )
    return conn


def queue_sample(sample):
    """Persist a sample for delivery. Returns its clientSampleId."""
    sample_id = sample.get("clientSampleId") or uuid.uuid4().hex
    sample = dict(sample, clientSampleId=sample_id)
    now_ms = int(time.time() * 1000)
    with _queue_conn() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO pending_samples (sample_id, created_ms, payload) VALUES (?, ?, ?)",
            (sample_id, now_ms, json.dumps(sample)),
        )
    return sample_id


def queue_due(limit=120):
    """Oldest due rows, chronological (created_ms, then insertion order)."""
    now_ms = int(time.time() * 1000)
    with _queue_conn() as conn:
        conn.row_factory = sqlite3.Row
        return conn.execute(
            "SELECT sample_id, payload, attempts FROM pending_samples "
            "WHERE next_attempt_ms <= ? ORDER BY created_ms, rowid LIMIT ?",
            (now_ms, limit),
        ).fetchall()


def queue_ack(sample_id):
    with _queue_conn() as conn:
        conn.execute("DELETE FROM pending_samples WHERE sample_id = ?", (sample_id,))


def queue_fail(sample_id, attempts):
    """Exponential backoff; returns False when the row should be dropped."""
    attempts = int(attempts or 0) + 1
    if attempts >= MAX_ATTEMPTS:
        queue_ack(sample_id)
        return False
    backoff = min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * (2 ** min(attempts, 10)))
    with _queue_conn() as conn:
        conn.execute(
            "UPDATE pending_samples SET attempts = ?, next_attempt_ms = ? WHERE sample_id = ?",
            (attempts, int(time.time() * 1000) + backoff, sample_id),
        )
    return True


def queue_pending_count():
    try:
        with _queue_conn() as conn:
            return conn.execute("SELECT COUNT(*) FROM pending_samples").fetchone()[0]
    except Exception:
        return 0


def migrate_legacy_spool():
    """One-time import of the old JSONL spool into SQLite (then archive it)."""
    if not SPOOL_PATH.exists():
        return
    imported = 0
    try:
        lines = SPOOL_PATH.read_text(encoding="utf-8").splitlines()
        conn = _queue_conn()
        now_ms = int(time.time() * 1000)
        for line in lines:
            line = line.strip()
            if not line:
                continue
            try:
                sample = json.loads(line)
            except Exception:
                continue
            sample_id = sample.get("clientSampleId") or uuid.uuid4().hex
            sample["clientSampleId"] = sample_id
            conn.execute(
                "INSERT OR IGNORE INTO pending_samples (sample_id, created_ms, payload) VALUES (?, ?, ?)",
                (sample_id, now_ms + imported, json.dumps(sample)),
            )
            imported += 1
        conn.commit()
        conn.close()
        SPOOL_PATH.rename(SPOOL_PATH.with_suffix(".jsonl.migrated"))
    except Exception:
        pass


# ------------------------------------------------------------------ metrics

NO_WINDOW = 0x08000000  # CREATE_NO_WINDOW — never flash a console on the desktop.


def _run(cmd, timeout=15):
    # PowerShell/typeperf on pt-BR Windows emit cp1252, not UTF-8.
    if cmd and str(cmd[0]).lower().endswith("powershell.exe") and "-WindowStyle" not in cmd:
        cmd = [cmd[0], "-WindowStyle", "Hidden", *cmd[1:]]
    return subprocess.run(
        cmd, capture_output=True, text=True, encoding="cp1252", errors="replace",
        timeout=timeout, creationflags=NO_WINDOW,
    )


def cpu_percent():
    try:
        r = _run(["typeperf", r"\Processor(_Total)\% Processor Time", "-sc", "1"], timeout=10)
        lines = [ln.strip() for ln in r.stdout.splitlines() if ln.strip()]
        value = float(lines[-1].split(",")[1].replace('"', ""))
        return value
    except Exception:
        r = _run(
            [
                "powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                "(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average",
            ],
            timeout=20,
        )
        return float(r.stdout.strip())


def nvidia_gpu():
    try:
        r = _run(
            ["nvidia-smi", "--query-gpu=power.draw,utilization.gpu,temperature.gpu",
             "--format=csv,noheader,nounits"],
            timeout=6,
        )
        parts = [p.strip() for p in r.stdout.strip().splitlines()[0].split(",")]
        def num(x):
            try:
                return float(x)
            except ValueError:
                return None
        return {"powerW": num(parts[0]), "utilPct": num(parts[1]), "tempC": num(parts[2])}
    except Exception:
        return None


def battery():
    ps = (
        "$s=Get-CimInstance -Namespace root\\wmi -ClassName BatteryStatus;"
        "$c=Get-CimInstance -Namespace root\\wmi -ClassName BatteryFullChargedCapacity;"
        "$b=Get-CimInstance -ClassName Win32_Battery | Select-Object -First 1;"
        "[PSCustomObject]@{PowerOnline=$s.PowerOnline;Charging=$s.Charging;Discharging=$s.Discharging;"
        "Voltage=$s.Voltage;RemainingCapacity=$s.RemainingCapacity;FullChargedCapacity=$c.FullChargedCapacity;"
        "EstimatedChargeRemaining=$b.EstimatedChargeRemaining} "
        "| ConvertTo-Json -Compress"
    )
    r = _run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps], timeout=15)
    row = json.loads(r.stdout.strip())
    if isinstance(row, list):
        row = row[0]
    if row.get("RemainingCapacity") is None:
        return None
    # BatteryStatus.Voltage is millivolts on drivers that expose it (often 0/absent).
    voltage_mv = row.get("Voltage")
    voltage_v = None
    if isinstance(voltage_mv, (int, float)) and 3000 <= voltage_mv <= 30000:
        voltage_v = voltage_mv / 1000
    pct = row.get("EstimatedChargeRemaining")
    return {
        "powerOnline": bool(row.get("PowerOnline")),
        "charging": bool(row.get("Charging")),
        "discharging": bool(row.get("Discharging")),
        "voltageV": voltage_v,
        "pct": int(pct) if isinstance(pct, (int, float)) else None,
        "remainingMwh": float(row["RemainingCapacity"]),
        "fullMwh": float(row["FullChargedCapacity"]) if row.get("FullChargedCapacity") else None,
    }


def lhm_sensors(state):
    """LibreHardwareMonitor WMI sensors; cached negative probe per process."""
    if state.get("lhmAvailable") is False:
        return None
    try:
        ps = (
            "Get-CimInstance -Namespace root\\LibreHardwareMonitor -ClassName Sensor | "
            "Select-Object Name,SensorType,Value | ConvertTo-Json -Compress -Depth 2"
        )
        r = _run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps], timeout=15)
        parsed = json.loads(r.stdout.strip())
        rows = parsed if isinstance(parsed, list) else [parsed]
        sensors = [
            {"name": str(x.get("Name", "")), "type": str(x.get("SensorType", "")), "value": float(x.get("Value"))}
            for x in rows
            if isinstance(x, dict) and x.get("Value") is not None
        ]
        state["lhmAvailable"] = True
        power = [s for s in sensors if "power" in s["type"].lower()]
        cpu_pkg = next(
            (s["value"] for s in power if any(k in s["name"].lower() for k in ("cpu package", "cpu core", "package"))),
            None,
        )
        return {"cpuPackageW": cpu_pkg, "powerSensors": power}
    except Exception:
        state["lhmAvailable"] = False
        return None


def estimate_watts(cpu_pct, gpu, cfg, monitors=None):
    cpu_w = float(cfg["cpuTdpW"]) * (0.12 + 0.88 * min(100, max(0, cpu_pct)) / 100)
    gpu_w = 0.0
    if gpu and gpu.get("powerW") is not None:
        gpu_w = gpu["powerW"]
    elif float(cfg.get("gpuTdpW", 0)) > 0 and gpu and gpu.get("utilPct") is not None:
        gpu_w = float(cfg["gpuTdpW"]) * gpu["utilPct"] / 100
    # HDMI/DP carry no power telemetry: screens are counted for real (WMI),
    # their draw stays an estimate (monitorWattsEach).
    monitor_count_used = monitors if monitors else float(cfg["monitorCount"])
    total = float(cfg["baseWatts"]) + cpu_w + gpu_w + float(monitor_count_used) * float(cfg["monitorWattsEach"])
    return round(total, 1)


def battery_slope_watts(history, now_ms):
    candidates = [h for h in history if 45_000 <= now_ms - h["t"] <= 240_000]
    if not candidates:
        return None
    old = candidates[0]
    current = history[-1]
    hours = (now_ms - old["t"]) / 3_600_000
    if hours <= 0:
        return None
    return round(((old["remainingMwh"] - current["remainingMwh"]) / 1000) / hours, 1)


def collect(cfg, state):
    cpu = cpu_percent()
    gpu = nvidia_gpu()
    # Probe connected displays once per run (WMI enumeration is slow-ish);
    # fall back to the configured count when detection finds nothing.
    if state.get("detectedMonitors") is None:
        try:
            state["detectedMonitors"] = monitor_count()
        except Exception:
            state["detectedMonitors"] = 0
    detected = state.get("detectedMonitors") or None
    return cpu, gpu, estimate_watts(cpu, gpu, cfg, detected)


def is_notebook(cfg):
    return cfg.get("deviceType", "desktop") == "notebook"


# ------------------------------------------------------- LAN server discovery

def _http_json(url, timeout=1.5):
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return json.loads(resp.read().decode())
    except Exception:
        return None


def _lan_prefix():
    """Local LAN IP via UDP route probe -> '192.168.0' prefix (or None)."""
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        return ip.rsplit(".", 1)[0]
    except Exception:
        return None


def discover_server(log=lambda m: None):
    """
    Scan the local subnet for the EnergyHub receiver and HANDSHAKE with it
    (port open is not enough — other services may share 8080 etc.).
    API fingerprint: GET /discovery -> {"service":"energyhub-api"}
    Web fingerprint: GET /discovery.json -> {"service":"energyhub-web","apiPort":3001}
    Returns the verified API base URL or None.
    """
    prefix = _lan_prefix()
    if not prefix:
        log("descoberta: sem interface LAN detectada")
        return None
    log(f"procurando EnergyHub na rede {prefix}.0/24...")
    hosts = [f"{prefix}.{i}" for i in range(1, 255)]
    ports = [3001, 8080, 3000, 8081, 4173]
    open_ports = []

    def probe(task):
        host, port = task
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(0.35)
        try:
            if s.connect_ex((host, port)) == 0:
                open_ports.append((host, port))
        finally:
            s.close()

    tasks = [(h, p) for h in hosts for p in ports]
    with ThreadPoolExecutor(max_workers=64) as ex:
        list(ex.map(probe, tasks))

    web_hosts = []
    for host, port in open_ports:
        if port in (3001, 3000):
            data = _http_json(f"http://{host}:{port}/discovery")
            if data and data.get("service") == "energyhub-api":
                log(f"EnergyHub API confirmado em http://{host}:{port}")
                return f"http://{host}:{port}"
        else:
            data = _http_json(f"http://{host}:{port}/discovery.json")
            if data and data.get("service") == "energyhub-web":
                web_hosts.append(host)

    for host in web_hosts:
        api_port = 3001
        data = _http_json(f"http://{host}:{3001}/discovery")
        if data and data.get("service") == "energyhub-api":
            log(f"EnergyHub web em {host} -> API em http://{host}:{api_port}")
            return f"http://{host}:{api_port}"
    log("EnergyHub nao encontrado na rede local")
    return None


# ------------------------------------------------------------ auto profiling

def cpu_name():
    try:
        r = _run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
             "(Get-CimInstance Win32_Processor | Select-Object -First 1).Name"],
            timeout=15,
        )
        return r.stdout.strip() or platform.processor() or "PC Windows"
    except Exception:
        return platform.processor() or "PC Windows"


def guess_tdp(name):
    """Heuristic sustained-TDP guess from the CPU model string (editable)."""
    n = (name or "").upper()
    if "HX" in n:
        return 55
    if re.search(r"-\d{4}H\b", n):
        return 45
    if re.search(r"-\d{4}U\b", n):
        return 15
    if re.search(r"-\d{4}G\d", n):  # Intel 11th-13th gen U/P with Iris Xe
        return 15
    if "RYZEN 9" in n:
        return 105
    if "RYZEN 7" in n or "RYZEN 5" in n:
        return 65
    if re.search(r"I[79]-", n):
        return 125
    if re.search(r"I[35]-", n):
        return 65
    return 35


def monitor_count():
    for ns, cls in (
        (r"root\wmi", "WmiMonitorConnectionParams"),
        ("root\\cimv2", "Win32_DesktopMonitor"),
    ):
        try:
            r = _run(
                ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
                 f"(Get-CimInstance -Namespace {ns} -ClassName {cls} | Measure-Object).Count"],
                timeout=15,
            )
            count = int(r.stdout.strip().splitlines()[-1])
            if count > 0:
                return count
        except Exception:
            continue
    return 1


def detect_device_type():
    try:
        return "notebook" if battery() is not None else "desktop"
    except Exception:
        return "desktop"


# ---------------------------------------------------------------------- API

class Api:
    def __init__(self, cfg, log):
        self.cfg = cfg
        self.log = log

    def call(self, method, path, body=None):
        url = str(self.cfg["apiUrl"]).rstrip("/") + path
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method)
        if body is not None:
            req.add_header("Content-Type", "application/json")
        token = self.cfg.get("agentToken") or self.cfg.get("accessToken")
        if token:
            req.add_header("Authorization", f"Bearer {token}")
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                text = resp.read().decode()
                return resp.status, (json.loads(text) if text else None)
        except urllib.error.HTTPError as e:
            text = e.read().decode()
            try:
                return e.code, json.loads(text)
            except Exception:
                return e.code, {"message": text}

    def login(self):
        status, data = self.call("POST", "/auth/login", {"email": self.cfg["email"], "password": self.cfg["password"]})
        # NOTE: call() would attach a stale token header if present; login must not.
        if status not in (200, 201) or not data or "accessToken" not in data:
            raise RuntimeError(f"login falhou (HTTP {status}): {(data or {}).get('message', '')}")
        self.cfg["accessToken"] = data["accessToken"]
        save_config(self.cfg)
        return data

    def login_or_register(self):
        if self.cfg.get("agentToken"):
            # Per-installation agent identity: no personal password involved.
            # Validity is proven by the first authenticated call (ensure_device).
            return
        saved_token = self.cfg.get("accessToken", "")
        self.cfg["accessToken"] = ""
        login_status, login_data = 0, None
        try:
            login_status, login_data = self.call(
                "POST", "/auth/login",
                {"email": self.cfg["email"], "password": self.cfg["password"]},
            )
            if login_status in (200, 201) and login_data and "accessToken" in login_data:
                self.cfg["accessToken"] = login_data["accessToken"]
                save_config(self.cfg)
                return
        except Exception:
            pass
        # Public registration only exists on a fresh server (first admin).
        status, info = self.call("GET", "/auth/status")
        if status != 200 or not (info or {}).get("selfRegistration"):
            self.cfg["accessToken"] = saved_token
            message = (login_data or {}).get("message") or "e-mail ou senha inválidos."
            raise RuntimeError(
                f"não foi possível entrar: {message} "
                "Peça ao administrador do painel para criar sua conta com perfil Editor."
            )
        status, data = self.call(
            "POST", "/auth/register",
            {"email": self.cfg["email"], "password": self.cfg["password"], "name": self.cfg.get("userName", "Agente Windows")},
        )
        if status not in (200, 201) or not data or "accessToken" not in data:
            self.cfg["accessToken"] = saved_token
            raise RuntimeError(f"cadastro falhou (HTTP {status}): {(data or {}).get('message', '')}")
        self.cfg["accessToken"] = data["accessToken"]
        save_config(self.cfg)

    def ensure_device(self):
        if self.cfg.get("deviceId"):
            self.call("PATCH", f"/devices/{self.cfg['deviceId']}",
                      {"connectionStatus": "online", "subtype": self.cfg["deviceType"], "category": "Computadores"})
            return
        status, devices = self.call("GET", "/devices")
        if status == 200 and isinstance(devices, list):
            found = next((d for d in devices if d.get("externalId") == self.cfg["externalId"]), None)
            if found:
                self.cfg["deviceId"] = found["id"]
                save_config(self.cfg)
                self.call("PATCH", f"/devices/{found['id']}",
                          {"connectionStatus": "online", "subtype": self.cfg["deviceType"], "category": "Computadores"})
                return
        status, created = self.call("POST", "/devices", {
            "name": self.cfg["deviceName"],
            "manufacturer": "PC Windows",
            "model": platform.processor() or "Windows PC",
            "category": "Computadores",
            "subtype": self.cfg["deviceType"],
            "externalId": self.cfg["externalId"],
            "protocol": "Agente Windows",
            "source": "windows-agent",
        })
        if status not in (200, 201) or not created or "id" not in created:
            raise RuntimeError(f"cadastro do dispositivo falhou (HTTP {status})")
        self.cfg["deviceId"] = created["id"]
        save_config(self.cfg)

    def send(self, sample):
        status, _ = self.call("POST", "/telemetry", sample)
        if status == 401 and not self.cfg.get("agentToken"):
            self.cfg["accessToken"] = ""
            self.login()
            status, _ = self.call("POST", "/telemetry", sample)
        # With an agent token, 401 means revoked/invalid: return False so the
        # offline queue backs off instead of hammering with a personal login.
        return status in (200, 201)


# ------------------------------------------------------------------- runner

class Runner:
    def __init__(self, cfg, log):
        self.cfg = cfg
        self.log = log
        self.api = Api(cfg, log)
        migrate_legacy_spool()
        self.state = {
            "lhmAvailable": None, "batteryHistory": [], "onBattery": False,
            "lastBatteryLogAt": 0, "displayWatts": None, "powerLabel": "",
            "powerState": None, "powerEvents": [],
            "pendingCount": queue_pending_count(), "syncState": "conectado",
        }
        self.stop_event = threading.Event()
        self.thread = None

    def start(self):
        if self.thread and self.thread.is_alive():
            return
        self.stop_event.clear()
        self.thread = threading.Thread(target=self._loop, daemon=True)
        self.thread.start()

    def stop(self):
        self.stop_event.set()

    def _flush_queue(self, max_send=120):
        """Send due samples oldest-first; head-of-line failure backs off."""
        sent = 0
        failed = False
        for row in queue_due(max_send):
            try:
                ok = self.api.send(json.loads(row["payload"]))
            except Exception:
                ok = False
            if ok:
                queue_ack(row["sample_id"])
                sent += 1
            else:
                failed = True
                if not queue_fail(row["sample_id"], row["attempts"]):
                    self.log(f"amostra {row['sample_id']} descartada apos {MAX_ATTEMPTS} tentativas")
                break
        pending = queue_pending_count()
        self.state["pendingCount"] = pending
        self.state["syncState"] = "desconectado" if failed else ("conectado" if pending == 0 else "sincronizando")
        return sent

    def tick(self):
        cfg = self.cfg
        cpu_pct, gpu, estimated = collect(cfg, self.state)
        watts = estimated
        source = "rede (estimado)" if is_notebook(cfg) else "estimado"
        battery_info = None
        charge_w = 0.0

        # Battery presence decides, not the configured device type: a notebook
        # misconfigured as "desktop" must still pause on battery (no wall draw
        # is being consumed, so nothing may be counted/sent).
        try:
            battery_info = battery()
        except Exception:
            battery_info = None
        battery_pct = None
        power_state = None
        if battery_info and battery_info.get("remainingMwh") is not None:
            now_ms = int(time.time() * 1000)
            hist = self.state["batteryHistory"]
            hist.append({"t": now_ms, **battery_info})
            self.state["batteryHistory"] = [h for h in hist if now_ms - h["t"] <= 300_000]
            if battery_info.get("fullMwh"):
                battery_pct = round(battery_info["remainingMwh"] / battery_info["fullMwh"] * 100)
            elif battery_info.get("pct") is not None:
                battery_pct = battery_info["pct"]
            # Three honest states: on battery / AC charging / AC not charging
            # (full or charge-optimized). Voltage is only used when the driver
            # actually exposes it (battery_info["voltageV"]).
            if not battery_info["powerOnline"]:
                power_state = "battery_discharging"
            elif battery_info.get("charging"):
                power_state = "ac_charging"
            else:
                power_state = "ac_not_charging"
            prev_state = self.state.get("powerState")
            if prev_state is not None and power_state != prev_state:
                event = f"evento de energia: {prev_state} -> {power_state} (bat={battery_pct}%)"
                self.state["powerEvents"] = (self.state.get("powerEvents") or [])[-19:] + [event]
                self.log(event)
            self.state["powerState"] = power_state
            self.state["batteryPct"] = battery_pct
            if not battery_info["powerOnline"]:
                self.state["onBattery"] = True
                self.state["displayWatts"] = None
                pct_label = f" ({battery_pct}%)" if battery_pct is not None else ""
                self.state["powerLabel"] = f"na bateria{pct_label} — telemetria pausada"
                if now_ms - self.state["lastBatteryLogAt"] > 120_000:
                    self.log("Notebook na bateria — sem consumo da rede; nada a enviar.")
                    self.state["lastBatteryLogAt"] = now_ms
                return
            self.state["onBattery"] = False
            slope = battery_slope_watts(self.state["batteryHistory"], now_ms)
            if slope is not None and slope < 0:
                charge_w = abs(slope)

        lhm = None
        try:
            lhm = lhm_sensors(self.state)
        except Exception:
            lhm = None
        if lhm and lhm.get("cpuPackageW") is not None:
            watts = round(
                lhm["cpuPackageW"]
                + (gpu["powerW"] if gpu and gpu.get("powerW") is not None else 0)
                + float(cfg["baseWatts"])
                + float(cfg["monitorCount"]) * float(cfg["monitorWattsEach"]),
                1,
            )
            source = "rede (LHM real parcial)" if is_notebook(cfg) else "LHM (real parcial)"

        if charge_w > 0:
            watts = round(watts + charge_w, 1)
            source = "rede (LHM + carga real)" if "LHM" in source else "rede (estimado + carga real)"

        sample = {
            "deviceId": cfg["deviceId"],
            "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "watts": watts,
            "source": "windows-agent",
            # Agent-computed total (TDP/LHM + base + monitors): honest flag so
            # the panel never presents it as a physical wall measurement.
            "estimated": True,
            "clientSampleId": uuid.uuid4().hex,
        }
        if battery_pct is not None:
            sample["batteryPct"] = battery_pct
        if power_state is not None:
            sample["powerState"] = power_state
        if battery_info and battery_info.get("voltageV"):
            sample["voltageV"] = round(float(battery_info["voltageV"]), 2)
        bat_pct = f" bat={battery_pct}%" if battery_pct is not None else ""
        gpu_info = ""
        if gpu:
            gpu_info = f" gpu={gpu['powerW']}W" if gpu.get("powerW") is not None else f" gpu={gpu.get('utilPct')}%"
        mon_info = f" mon={self.state['detectedMonitors']}" if self.state.get("detectedMonitors") else ""
        self.state["displayWatts"] = watts
        pct_label = f" · bat {battery_pct}%" if battery_pct is not None else ""
        self.state["powerLabel"] = f"na tomada · {source}{pct_label}"
        # Persist first, send second: collection never depends on the cloud.
        queue_sample(sample)
        flushed = self._flush_queue()
        pending = queue_pending_count()
        queue_info = f" (fila: {pending} pendente(s), enviadas {flushed})" if pending or flushed > 1 else ""
        if pending == 0:
            self.log(f"ok {watts}W [{source}] cpu={round(cpu_pct)}%{bat_pct}{gpu_info}{mon_info}")
        elif self.state.get("syncState") == "desconectado":
            self.log(f"API indisponível — {watts}W [{source}] na fila ({pending} pendente(s))")
        else:
            self.log(f"ok {watts}W [{source}] cpu={round(cpu_pct)}%{bat_pct}{gpu_info}{mon_info}{queue_info}")

    def _loop(self):
        # Startup retry: at boot the API/Docker may not be up yet — keep
        # trying instead of dying (a service must survive a slow backend).
        while not self.stop_event.is_set():
            try:
                if not self.cfg.get("accessToken") and not self.cfg.get("agentToken"):
                    self.api.login_or_register()
                self.api.ensure_device()
                break
            except Exception as exc:
                self.log(f"aguardando API servico ({exc}) — procurando servidor na rede...")
                try:
                    found = discover_server(self.log)
                    if found and found != self.cfg.get("apiUrl"):
                        self.cfg["apiUrl"] = found
                        save_config(self.cfg)
                        self.api = Api(self.cfg, self.log)
                        self.log(f"servidor EnergyHub detectado na rede: {found}")
                except Exception:
                    pass
                self.log("nova tentativa em 15s")
                self.stop_event.wait(15)
        if self.stop_event.is_set():
            return
        self.log(f"monitorando {self.cfg['deviceName']} a cada {self.cfg['intervalSec']}s")
        while not self.stop_event.is_set():
            try:
                self.tick()
            except Exception as exc:
                self.log(f"tick falhou: {exc}")
            self.stop_event.wait(float(self.cfg.get("intervalSec", 5)))


# ------------------------------------------------------------------ autostart

def _self_command():
    """(execute, argument) for the scheduled task / Run key."""
    if getattr(sys, "frozen", False):
        return sys.executable, "--service"
    return sys.executable, f'"{Path(__file__).resolve()}" --service'


def install_task_elevated():
    """Create SYSTEM AtStartup task via a generated PS1 + ShellExecute runas.
    Returns True if the task appears afterwards."""
    helper = CONFIG_DIR / "install-task.ps1"
    exe_path, exe_arg = _self_command()
    exe_ps = exe_path.replace("'", "''")
    arg_ps = exe_arg.replace("'", "''")
    helper.write_text(
        "$ErrorActionPreference='Stop'\n"
        f"$exe = '{exe_ps}'\n"
        f"$arg = '{arg_ps}'\n"
        "$action = New-ScheduledTaskAction -Execute $exe -Argument $arg\n"
        "$trigger = New-ScheduledTaskTrigger -AtStartup\n"
        "$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest\n"
        "$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)\n"
        "Register-ScheduledTask -TaskName 'EnergyHub Agent' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'EnergyHub Agent (Windows) - telemetria de energia' -Force | Out-Null\n"
        "Start-ScheduledTask -TaskName 'EnergyHub Agent'\n",
        encoding="ascii",
    )
    import ctypes

    rc = ctypes.windll.shell32.ShellExecuteW(
        None, "runas", "powershell.exe",
        f'-NoProfile -ExecutionPolicy Bypass -File "{helper}"', None, 0,
    )
    if rc <= 32:
        return False
    # Poll: the UAC prompt may take a while for the user to approve.
    for _ in range(20):
        time.sleep(3)
        r = subprocess.run(
            ["schtasks.exe", "/query", "/tn", "EnergyHub Agent"],
            capture_output=True, text=True, timeout=20, creationflags=NO_WINDOW,
        )
        if r.returncode == 0:
            return True
    return False


def install_run_key():
    import winreg

    key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Run", 0, winreg.KEY_SET_VALUE)
    winreg.SetValueEx(key, "EnergyHubAgent", 0, winreg.REG_SZ, _self_command())
    winreg.CloseKey(key)


def remove_autostart():
    try:
        import winreg

        key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Run", 0, winreg.KEY_SET_VALUE)
        winreg.DeleteValue(key, "EnergyHubAgent")
        winreg.CloseKey(key)
    except FileNotFoundError:
        pass
    except Exception:
        pass


def acquire_lock():
    if LOCK_PATH.exists():
        try:
            pid = int(LOCK_PATH.read_text(encoding="utf-8").strip())
            if pid != os.getpid():
                os.kill(pid, 0)
                return False
        except (ValueError, ProcessLookupError, PermissionError, OSError):
            pass
    LOCK_PATH.write_text(str(os.getpid()), encoding="utf-8")
    return True


def release_lock():
    try:
        if LOCK_PATH.exists() and LOCK_PATH.read_text(encoding="utf-8").strip() == str(os.getpid()):
            LOCK_PATH.unlink(missing_ok=True)
    except Exception:
        pass


# ------------------------------------------------------------------------ GUI

BG = "#080B09"
CARD = "#101713"
CARD2 = "#18221D"
ACCENT = "#B7F84A"
ACCENT_HOVER = "#CBFF6B"
ACCENT_DIM = "#203018"
TEXT = "#EAF6EF"
SUB = "#8FA89C"
BORDER = "#23302A"
ENTRY = "#0C100E"
DANGER = "#FF7A7A"


def set_dark_titlebar(window):
    """Match the Windows frame to the app: dark title bar, rounded corners."""
    try:
        import ctypes

        window.update_idletasks()
        hwnd = ctypes.windll.user32.GetParent(window.winfo_id())
        if not hwnd:
            hwnd = window.winfo_id()
        # DWMWA_USE_IMMERSIVE_DARK_MODE = 20
        value = ctypes.c_int(1)
        ctypes.windll.dwmapi.DwmSetWindowAttribute(
            hwnd, 20, ctypes.byref(value), ctypes.sizeof(value)
        )
        # DWMWA_CAPTION_COLOR = 35 / TEXT_COLOR = 36 (COLORREF 0x00BBGGRR)
        for attr, colorref in ((35, 0x00090B08), (36, 0x00EFF6EA)):
            c = ctypes.c_int(colorref)
            ctypes.windll.dwmapi.DwmSetWindowAttribute(
                hwnd, attr, ctypes.byref(c), ctypes.sizeof(c)
            )
        # DWMWA_WINDOW_CORNER_PREFERENCE = 33, DWMWCP_ROUND = 2
        corner = ctypes.c_int(2)
        ctypes.windll.dwmapi.DwmSetWindowAttribute(
            hwnd, 33, ctypes.byref(corner), ctypes.sizeof(corner)
        )
    except Exception:
        pass


class AgentApp:
    """Rounded, minimal control panel (CustomTkinter) over the same service."""

    def __init__(self, root):
        import customtkinter as ctk
        from tkinter import messagebox

        try:
            ctk.set_appearance_mode("dark")
        except Exception:
            pass
        self.ctk = ctk
        self.messagebox = messagebox
        self.root = root
        self._had_config = CONFIG_PATH.exists()
        self.cfg = load_config()
        self.runner = None
        self._mode = None  # None | 'gui' | 'task' | 'runkey'
        self.log_queue = queue.Queue()
        self._ui_queue = queue.Queue()  # tray callbacks -> Tk thread
        self._tray = None
        self._build()
        self.root.protocol("WM_DELETE_WINDOW", self._on_close)
        self.root.after(120, self._poll_log)
        self.root.after(320, lambda: set_dark_titlebar(self.root))
        threading.Thread(target=self._autodetect, daemon=True).start()
        threading.Thread(target=self._discover_async, daemon=True).start()

    # -- logging bridge (worker threads -> queue -> Tk)
    def log(self, msg):
        self.log_queue.put(msg)
        file_log(msg)

    def _poll_log(self):
        # Tray menu actions arrive here, on the Tk thread.
        try:
            while True:
                action = self._ui_queue.get_nowait()
                if action == "show":
                    self._show_window()
                elif action == "toggle":
                    self._on_power()
                elif action == "quit":
                    self._quit_app()
        except queue.Empty:
            pass
        # Live power readout from the runner (watts now + tomada/bateria).
        if self.runner is not None:
            if self.runner.state.get("onBattery"):
                self.var_watts.set("— W")
            elif self.runner.state.get("displayWatts") is not None:
                self.var_watts.set(f"{self.runner.state['displayWatts']} W")
            if self.runner.state.get("powerLabel"):
                self.var_src.set(self.runner.state["powerLabel"])
            sync = self.runner.state.get("syncState") or "—"
            pending = self.runner.state.get("pendingCount") or 0
            self.var_sync.set(f"Sincronização: {sync} · {pending} pendente(s)")
        try:
            while True:
                msg = self.log_queue.get_nowait()
                if self.log_text is not None:
                    self.log_text.configure(state="normal")
                    self.log_text.insert("end", msg + "\n")
                    self.log_text.see("end")
                    self.log_text.configure(state="disabled")
                self.var_last.set(msg)
                if msg.startswith("ok "):
                    parts = msg.split()
                    if len(parts) > 1:
                        self.var_watts.set(parts[1])
        except queue.Empty:
            pass
        self.root.after(150, self._poll_log)

    def _entry(self, parent, label, initial, show=None):
        ctk = self.ctk
        ctk.CTkLabel(
            parent, text=label, text_color=SUB, font=self.f_sub,
            fg_color="transparent", anchor="w",
        ).pack(fill="x", pady=(6, 2))
        var = self.ctk.StringVar(value=str(initial))
        entry = ctk.CTkEntry(
            parent, textvariable=var, show=show, height=38, corner_radius=12,
            fg_color=ENTRY, border_width=1, border_color=BORDER,
            text_color=TEXT, font=self.f_body,
        )
        entry.pack(fill="x")
        return var

    def _build(self):
        ctk = self.ctk
        root = self.root
        root.title("EnergyHub Agent")
        root.configure(fg_color=BG)
        root.geometry("560x620+60+20")
        root.minsize(480, 560)

        self.f_brand = ctk.CTkFont("Segoe UI", 18, "bold")
        self.f_sub = ctk.CTkFont("Segoe UI", 11)
        self.f_body = ctk.CTkFont("Segoe UI", 13)
        self.f_card = ctk.CTkFont("Segoe UI", 14, "bold")
        self.f_big = ctk.CTkFont("Segoe UI", 17, "bold")
        self.f_mono = ctk.CTkFont("Consolas", 11)
        self.f_watts = ctk.CTkFont("Segoe UI", 22, "bold")

        # -- header -------------------------------------------------------
        header = ctk.CTkFrame(root, fg_color="transparent")
        header.pack(fill="x", padx=22, pady=(10, 0))
        ctk.CTkLabel(
            header, text="⚡", text_color=ACCENT, font=ctk.CTkFont("Segoe UI", 26, "bold"),
            fg_color="transparent", width=40,
        ).pack(side="left")
        titles = ctk.CTkFrame(header, fg_color="transparent")
        titles.pack(side="left", padx=(4, 0))
        ctk.CTkLabel(
            titles, text="ENERGYHUB AGENT", text_color=TEXT, font=self.f_brand,
            fg_color="transparent", anchor="w",
        ).pack(anchor="w")
        ctk.CTkLabel(
            titles, text="Energia deste PC no seu painel", text_color=SUB,
            font=self.f_sub, fg_color="transparent", anchor="w",
        ).pack(anchor="w")
        self.var_status = self.ctk.StringVar(value="● Parado")
        self.status_pill = ctk.CTkLabel(
            header, textvariable=self.var_status, text_color=SUB, font=self.f_sub,
            fg_color=CARD2, corner_radius=999, height=30, width=96,
        )
        self.status_pill.pack(side="right")

        def card(title):
            outer = ctk.CTkFrame(
                root, fg_color=CARD, corner_radius=20, border_width=1, border_color=BORDER,
            )
            outer.pack(fill="x", padx=22, pady=4)
            ctk.CTkLabel(
                outer, text=title, text_color=TEXT, font=self.f_card,
                fg_color="transparent", anchor="w",
            ).pack(fill="x", padx=16, pady=(10, 1))
            body = ctk.CTkFrame(outer, fg_color="transparent")
            body.pack(fill="x", padx=16, pady=(0, 10))
            return body

        # -- connection card ---------------------------------------------
        body = card("Conexão com o EnergyHub")
        server_row = ctk.CTkFrame(body, fg_color="transparent")
        server_row.pack(fill="x", pady=(2, 0))
        self.var_api = self.ctk.StringVar(value=self.cfg["apiUrl"])
        self.var_server = self.ctk.StringVar(value="procurando o servidor na rede...")
        self.server_label = ctk.CTkLabel(
            server_row, textvariable=self.var_server, text_color=ACCENT,
            font=ctk.CTkFont("Segoe UI", 12, "bold"), fg_color="transparent", anchor="w",
        )
        self.server_label.pack(side="left", fill="x", expand=True)
        ctk.CTkButton(
            server_row, text="Procurar de novo", command=self._on_discover_manual,
            width=124, height=32, corner_radius=10, fg_color=CARD2, hover_color=ACCENT_DIM,
            text_color=TEXT, font=self.f_sub,
        ).pack(side="right")
        self.var_email = self._entry(body, "E-mail da sua conta EnergyHub", self.cfg["email"])
        self.var_pass = self._entry(body, "Senha", self.cfg["password"], show="●")

        # -- detected profile row ----------------------------------------
        profile_row = ctk.CTkFrame(root, fg_color="transparent")
        profile_row.pack(fill="x", padx=22, pady=(6, 0))
        self.var_type_label = self.ctk.StringVar(value="detectando este computador...")
        ctk.CTkLabel(
            profile_row, textvariable=self.var_type_label, text_color=SUB,
            font=self.f_sub, fg_color="transparent", anchor="w", justify="left",
            wraplength=380,
        ).pack(side="left", fill="x", expand=True)
        ctk.CTkButton(
            profile_row, text="⚙  Ajustes", command=self._open_settings,
            width=104, height=32, corner_radius=10, fg_color=CARD2, hover_color=ACCENT_DIM,
            text_color=TEXT, font=ctk.CTkFont("Segoe UI", 12, "bold"),
        ).pack(side="right")

        # -- big power button --------------------------------------------
        power_wrap = ctk.CTkFrame(root, fg_color="transparent")
        power_wrap.pack(fill="x", padx=22, pady=(10, 2))
        self.var_power = self.ctk.StringVar(value="⏻   CONECTAR E INICIAR")
        self.btn_power = ctk.CTkButton(
            power_wrap, textvariable=self.var_power, command=self._on_power,
            height=50, corner_radius=18, fg_color=ACCENT, hover_color=ACCENT_HOVER,
            text_color="#08120A", font=self.f_big,
        )
        self.btn_power.pack(fill="x")

        watts_row = ctk.CTkFrame(root, fg_color="transparent")
        watts_row.pack(fill="x", padx=22, pady=(6, 0))
        ctk.CTkLabel(
            watts_row, text="Agora:", text_color=SUB, font=self.f_body, fg_color="transparent",
        ).pack(side="left")
        self.var_watts = self.ctk.StringVar(value="— W")
        ctk.CTkLabel(
            watts_row, textvariable=self.var_watts, text_color=ACCENT, font=self.f_watts,
            fg_color="transparent",
        ).pack(side="left", padx=(6, 0))
        self.var_src = self.ctk.StringVar(value="")
        ctk.CTkLabel(
            watts_row, textvariable=self.var_src, text_color=SUB, font=self.f_sub,
            fg_color="transparent",
        ).pack(side="left", padx=(8, 0))
        self.var_auto_label = self.ctk.StringVar(value="Iniciar com o Windows: ligado")
        ctk.CTkLabel(
            watts_row, textvariable=self.var_auto_label, text_color=SUB, font=self.f_sub,
            fg_color="transparent",
        ).pack(side="right")

        # -- last activity line -------------------------------------------
        self.log_text = None
        self.var_last = self.ctk.StringVar(value="pronto")
        ctk.CTkLabel(
            root, textvariable=self.var_last, text_color=SUB, font=self.f_sub,
            fg_color="transparent", anchor="w",
        ).pack(fill="x", padx=24, pady=(4, 0))
        self.var_sync = self.ctk.StringVar(value="Sincronização: —")
        ctk.CTkLabel(
            root, textvariable=self.var_sync, text_color=SUB, font=self.f_sub,
            fg_color="transparent", anchor="w",
        ).pack(fill="x", padx=24, pady=(2, 0))

        self._build_settings_modal()

    def _build_settings_modal(self):
        ctk = self.ctk
        modal = ctk.CTkToplevel(self.root)
        modal.withdraw()
        modal.title("Ajustes do agente")
        modal.configure(fg_color=CARD)
        modal.geometry("520x642+120+10")
        modal.resizable(False, False)
        self.settings_modal = modal
        inner = ctk.CTkFrame(modal, fg_color="transparent")
        inner.pack(fill="both", expand=True, padx=18, pady=14)
        ctk.CTkLabel(
            inner, text="Configurar App", text_color=TEXT,
            font=ctk.CTkFont("Segoe UI", 18, "bold"), fg_color="transparent", anchor="w",
        ).pack(fill="x", pady=(2, 2))
        ctk.CTkLabel(
            inner,
            text="Opcional — o agente já detecta tudo. Ajuste só se quiser.",
            text_color=SUB, font=self.f_sub, fg_color="transparent",
            wraplength=460, justify="left", anchor="w",
        ).pack(fill="x", pady=(0, 8))

        ctk.CTkLabel(
            inner, text="Tipo deste computador", text_color=SUB, font=self.f_sub,
            fg_color="transparent", anchor="w",
        ).pack(fill="x", pady=(8, 4))
        self.var_type = ctk.StringVar(value=self.cfg.get("deviceType", "desktop"))
        self.seg_type = ctk.CTkSegmentedButton(
            inner, values=["Notebook", "Desktop"], height=38, corner_radius=12,
            selected_color=ACCENT, selected_hover_color=ACCENT_HOVER,
            unselected_color=CARD2, unselected_hover_color=ACCENT_DIM,
            text_color=TEXT, font=self.f_body, command=self._on_type_seg,
        )
        self.seg_type.pack(fill="x")
        self.seg_type.set("Notebook" if self.var_type.get() == "notebook" else "Desktop")
        ctk.CTkLabel(
            inner, text="Notebook envia só com o carregador; Desktop envia sempre.",
            text_color=SUB, font=self.f_sub, fg_color="transparent", anchor="w",
        ).pack(fill="x", pady=(4, 0))

        cols = ctk.CTkFrame(inner, fg_color="transparent")
        cols.pack(fill="x", pady=(6, 0))
        left = ctk.CTkFrame(cols, fg_color="transparent")
        left.pack(side="left", fill="x", expand=True, padx=(0, 8))
        right = ctk.CTkFrame(cols, fg_color="transparent")
        right.pack(side="left", fill="x", expand=True, padx=(8, 0))
        self.var_cpu = self._entry(left, "TDP do processador (W)", self.cfg["cpuTdpW"])
        self.var_base = self._entry(left, "Base: placa/periféricos (W)", self.cfg["baseWatts"])
        self.var_mon_n = self._entry(right, "Monitores (qtd)", self.cfg["monitorCount"])
        self.var_mon_w = self._entry(right, "W por monitor", self.cfg["monitorWattsEach"])
        self.var_interval = self.ctk.StringVar(value=str(self.cfg["intervalSec"]))
        self.var_api_manual = self._entry(inner, "Endereço do servidor (vazio = detectado na rede)", "")
        self.var_agent_token = self._entry(inner, "Token do agente (opcional, eh_agent_...)", self.cfg.get("agentToken", ""))

        self.var_auto = self.ctk.BooleanVar(value=True)
        ctk.CTkSwitch(
            inner, text="Iniciar com o Windows (serviço em segundo plano)",
            variable=self.var_auto, onvalue=True, offvalue=False,
            progress_color=ACCENT, button_color="#DDE8DF", button_hover_color="#FFFFFF",
            text_color=TEXT, font=ctk.CTkFont("Segoe UI", 12, "bold"),
            fg_color=CARD2,
        ).pack(anchor="w", pady=(10, 0))
        ctk.CTkLabel(
            inner, text="Atividade recente", text_color=SUB, font=self.f_sub,
            fg_color="transparent", anchor="w",
        ).pack(fill="x", pady=(14, 4))
        self.log_text = ctk.CTkTextbox(
            inner, height=76, corner_radius=12, fg_color=ENTRY,
            border_width=1, border_color=BORDER, text_color=SUB,
            font=self.f_mono, wrap="word",
        )
        self.log_text.pack(fill="x")
        self.log_text.configure(state="disabled")
        ctk.CTkButton(
            inner, text="Fechar", command=self._close_settings,
            height=42, corner_radius=12, fg_color=ACCENT, hover_color=ACCENT_HOVER,
            text_color="#08120A", font=ctk.CTkFont("Segoe UI", 13, "bold"),
        ).pack(anchor="e", pady=(10, 0))

    def _on_type_seg(self, value):
        self.var_type.set("notebook" if value == "Notebook" else "desktop")

    def _open_settings(self):
        self.settings_modal.deiconify()
        self.settings_modal.lift()
        self.settings_modal.focus_force()
        set_dark_titlebar(self.settings_modal)

    def _close_settings(self):
        manual = self.var_api_manual.get().strip()
        if manual:
            self.var_api.set(manual)
            self.var_server.set(f"manual: {manual}")
            self.server_label.configure(text_color=ACCENT)
        self.var_auto_label.set(
            "Iniciar com o Windows: ligado" if self.var_auto.get()
            else "Iniciar com o Windows: desligado"
        )
        self.settings_modal.withdraw()

    def _discover_async(self):
        self.log("procurando o servidor EnergyHub na rede local...")
        url = discover_server(self.log)
        def done():
            if url:
                self.var_api.set(url)
                self.var_server.set(f"✓ conectado: {url}")
                self.server_label.configure(text_color=ACCENT)
            else:
                self.var_server.set("✗ não encontrado — verifique a rede")
                self.server_label.configure(text_color=DANGER)
        self.root.after(0, done)

    def _on_discover_manual(self):
        self.var_server.set("procurando na rede...")
        self.server_label.configure(text_color=SUB)
        threading.Thread(target=self._discover_async, daemon=True).start()

    def _autodetect(self):
        try:
            name = cpu_name()
            tdp = guess_tdp(name)
            mons = monitor_count()
            dtype = detect_device_type()

            def apply():
                if not self._had_config:
                    self.var_cpu.set(str(tdp))
                    self.var_mon_n.set(str(mons))
                    self.var_type.set(dtype)
                    self.seg_type.set("Notebook" if dtype == "notebook" else "Desktop")
                    if dtype == "notebook":
                        self.var_base.set("5")
                        self.var_mon_w.set("5")
                tipo = "Notebook" if dtype == "notebook" else "Desktop"
                short_name = name.split("@")[0].strip()
                self.var_type_label.set(f"{tipo} detectado · {short_name} · ~{tdp}W")
                self.log(f"perfil detectado: {name} · TDP sugerido {tdp}W · {mons} monitor(es) · tipo {dtype}")

            self.root.after(0, apply)
        except Exception as exc:
            self.log(f"autodeteccao falhou ({exc}) — usando valores da tela")

    def _collect_cfg(self):
        cfg = dict(self.cfg)
        cfg.update({
            "apiUrl": self.var_api.get().strip() or DEFAULTS["apiUrl"],
            "email": self.var_email.get().strip(),
            "password": self.var_pass.get(),
            "deviceType": self.var_type.get(),
            "deviceName": self.cfg.get("deviceName") or platform.node() or "Meu PC",
            "cpuTdpW": float(self.var_cpu.get().replace(",", ".") or DEFAULTS["cpuTdpW"]),
            "baseWatts": float(self.var_base.get().replace(",", ".") or DEFAULTS["baseWatts"]),
            "monitorCount": int(float(self.var_mon_n.get().replace(",", ".") or 1)),
            "monitorWattsEach": float(self.var_mon_w.get().replace(",", ".") or DEFAULTS["monitorWattsEach"]),
            "intervalSec": max(2, int(float(self.var_interval.get().replace(",", ".") or 5))),
            "agentToken": self.var_agent_token.get().strip(),
        })
        if not cfg["externalId"]:
            cfg["externalId"] = default_external_id()
        return cfg

    def _set_running(self, running, label=None):
        self.status_pill.configure(text_color=ACCENT if running else SUB)
        self.var_status.set(f"● {label}" if label else ("● Rodando" if running else "● Parado"))
        self.var_power.set("⏻   TRANSMITINDO — toque para parar" if running else "⏻   CONECTAR E INICIAR")
        self.btn_power.configure(
            fg_color=DANGER if running else ACCENT,
            hover_color="#FF9A9A" if running else ACCENT_HOVER,
            text_color="#1A0A0A" if running else "#08120A",
        )

    def _on_power(self):
        if self.runner and self.runner.thread and self.runner.thread.is_alive():
            self._on_stop()
        elif self._mode in ("task", "runkey"):
            self._on_stop()
        else:
            self._on_start()

    def _on_start(self):
        try:
            self.cfg = self._collect_cfg()
        except ValueError:
            self.messagebox.showerror("EnergyHub Agent", "Confira os números dos Ajustes (TDP, base, monitores).")
            return
        if not self.cfg["email"] or not self.cfg["password"]:
            self.messagebox.showwarning("EnergyHub Agent", "Informe e-mail e senha da sua conta EnergyHub.")
            return
        if not self._had_config:
            install = self.messagebox.askyesno(
                "EnergyHub Agent",
                "Instalar para iniciar com o Windows e rodar em segundo plano?\n\n"
                "Recomendado: ele volta sozinho no boot, fica no canto da barra "
                "(junto ao relógio) e continua enviando mesmo com a tela bloqueada. "
                "Você pode parar quando quiser no botão abaixo.",
            )
            self.var_auto.set(bool(install))
            self.var_auto_label.set(
                "Iniciar com o Windows: ligado" if install else "Iniciar com o Windows: desligado"
            )
        save_config(self.cfg)
        self.log("conectando...")

        def worker():
            try:
                found = discover_server(self.log)
                if found:
                    self.cfg["apiUrl"] = found
                    self.root.after(0, lambda: (self.var_api.set(found), self.var_server.set(f"✓ conectado: {found}")))
                else:
                    self.log(f"servidor nao detectado na rede — usando endereco configurado ({self.cfg['apiUrl']})")
                api = Api(self.cfg, self.log)
                api.login_or_register()
                self.cfg = api.cfg
                api.ensure_device()
                save_config(self.cfg)
                self.log("conectado!")

                mode = None
                if self.var_auto.get():
                    mode = self._install_autostart()

                if mode:
                    self._mode = mode
                    self.root.after(0, lambda: self._set_running(True, f"Rodando (servico {mode})"))
                    self.log("servico em segundo plano ativo — pode fechar esta janela que ele continua enviando")
                    return

                self._mode = "gui"
                self.runner = Runner(self.cfg, self.log)
                self.runner.start()
                self.root.after(0, lambda: self._set_running(True, "Rodando (nesta janela)"))
            except Exception as exc:
                self.log(f"falha ao conectar: {exc}")
                self.root.after(0, lambda exc=exc: self.messagebox.showerror("EnergyHub Agent", f"Não consegui conectar:\n{exc}"))

        threading.Thread(target=worker, daemon=True).start()

    def _install_autostart(self):
        """Returns 'task'|'runkey'|None. Task mode starts the service now."""
        try:
            if install_task_elevated():
                self.log("instalado: servico do Windows iniciado (roda no boot e com a tela bloqueada)")
                return "task"
            self.log("tarefa SYSTEM nao criada — tentando inicializacao por logon")
        except Exception as exc:
            self.log(f"tarefa agendada falhou ({exc}) — tentando por logon")
        try:
            install_run_key()
            exe, arg = _self_command()
            cmd = [exe, "--service"] if getattr(sys, "frozen", False) else [exe, str(Path(__file__).resolve()), "--service"]
            subprocess.Popen(cmd, creationflags=NO_WINDOW)
            self.log("instalado: inicia ao fazer logon e ja esta rodando em segundo plano")
            return "runkey"
        except Exception as exc:
            self.log(f"nao consegui ativar a inicializacao automatica: {exc}")
            return None

    def _on_stop(self):
        if self._mode == "task":
            if self._stop_task_elevated():
                self._mode = None
                self._set_running(False)
                self.log("servico parado e inicializacao removida")
            else:
                self.log("nao consegui parar o servico (UAC negado) — ele continua rodando")
            return
        if self._mode == "runkey":
            try:
                pid = int(LOCK_PATH.read_text(encoding="utf-8").strip())
                subprocess.run(["taskkill", "/PID", str(pid), "/F"], capture_output=True, timeout=10, creationflags=NO_WINDOW)
            except Exception:
                pass
            remove_autostart()
            self._mode = None
            self._set_running(False)
            self.log("servico local parado e inicializacao removida")
            return
        if self.runner:
            self.runner.stop()
        self._mode = None
        self._set_running(False)
        self.log("monitoramento parado nesta janela")

    def _stop_task_elevated(self):
        helper = CONFIG_DIR / "stop-task.ps1"
        helper.write_text(
            "$ErrorActionPreference='Stop'\n"
            "Stop-ScheduledTask -TaskName 'EnergyHub Agent' -ErrorAction SilentlyContinue\n"
            "Unregister-ScheduledTask -TaskName 'EnergyHub Agent' -Confirm:$false\n",
            encoding="ascii",
        )
        import ctypes

        rc = ctypes.windll.shell32.ShellExecuteW(
            None, "runas", "powershell.exe",
            f'-NoProfile -ExecutionPolicy Bypass -File "{helper}"', None, 0,
        )
        if rc <= 32:
            return False
        for _ in range(10):
            time.sleep(3)
            r = subprocess.run(
                ["schtasks.exe", "/query", "/tn", "EnergyHub Agent"],
                capture_output=True, text=True, timeout=20, creationflags=NO_WINDOW,
            )
            if r.returncode != 0:
                return True
        return False

    # -- system tray (canto da barra, junto ao relógio) -------------------
    def _on_close(self):
        """Closing the window hides it in the tray; the agent keeps running."""
        if self._ensure_tray():
            self.root.withdraw()
            self.log("na bandeja (canto da barra) — clique no ícone para reabrir")
        else:
            self.root.destroy()

    def _ensure_tray(self):
        if self._tray is not None:
            return True
        try:
            import pystray
            from PIL import Image

            def act(action):
                return lambda icon, item: self._ui_queue.put(action)

            menu = pystray.Menu(
                pystray.MenuItem("Abrir painel", act("show"), default=True),
                pystray.MenuItem("Parar / iniciar transmissão", act("toggle")),
                pystray.MenuItem("Sair", act("quit")),
            )
            base = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
            image = Image.open(str(base / "energyhub.ico")).resize((64, 64))
            self._tray = pystray.Icon(
                "EnergyHubAgent", image,
                "EnergyHub Agent — consumo deste PC", menu,
            )
            threading.Thread(target=self._tray.run, daemon=True).start()
            return True
        except Exception:
            self._tray = None
            return False

    def _show_window(self):
        self.root.deiconify()
        self.root.lift()
        try:
            self.root.focus_force()
        except Exception:
            pass

    def _quit_app(self):
        try:
            if self._tray is not None:
                self._tray.stop()
        except Exception:
            pass
        self.root.destroy()


# --------------------------------------------------------------------- main

def service_main():
    cfg = load_config()
    if not acquire_lock():
        file_log("Outra instância já está rodando — encerrando.")
        return 1

    def log(msg):
        file_log(msg)

    runner = Runner(cfg, log)
    try:
        runner.start()
        # Runner thread does the work; join it in the main thread.
        while runner.thread and runner.thread.is_alive():
            runner.thread.join(timeout=1)
    except KeyboardInterrupt:
        runner.stop()
    finally:
        release_lock()
    return 0


def dry_run():
    cfg = load_config()
    state = {}
    cpu_pct, gpu, watts = collect(cfg, state)
    bat = None
    try:
        bat = battery()
    except Exception:
        bat = None
    lhm = None
    try:
        probe = {}
        lhm = lhm_sensors(probe)
    except Exception:
        lhm = None
    print(json.dumps({
        "cpuPct": round(cpu_pct, 1),
        "gpu": gpu,
        "estimatedWatts": watts,
        "battery": bat,
        "lhm": lhm,
        "deviceType": cfg.get("deviceType", "desktop"),
        "wouldSendToPanel": not (bat and not bat["powerOnline"]),
    }, indent=2, default=str))


def main():
    args = sys.argv[1:]
    if "--discover" in args:
        found = discover_server(file_log)
        print(found or "")
        return 0 if found else 1
    if "--service" in args:
        return service_main()
    if "--dry-run" in args:
        dry_run()
        return 0
    if "--help" in args or "-h" in args:
        print("EnergyHub Agent — abra o .exe para o painel grafico.")
        print("Uso: EnergyHubAgent.exe [--service|--dry-run]")
        return 0
    try:
        import customtkinter as ctk
    except ModuleNotFoundError:
        print("CustomTkinter nao instalado. Rode: pip install customtkinter")
        return 1

    root = ctk.CTk()
    try:
        base = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
        root.iconbitmap(str(base / "energyhub.ico"))
    except Exception:
        pass
    AgentApp(root)
    root.mainloop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
