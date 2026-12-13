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
import subprocess
import sys
import threading
import time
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
SPOOL_PATH = CONFIG_DIR / "agent-spool.jsonl"
LOCK_PATH = CONFIG_DIR / "agent.pid"

DEFAULTS = {
    "apiUrl": "http://localhost:3001",
    "email": "",
    "password": "",
    "accessToken": "",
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


def load_config():
    cfg = dict(DEFAULTS)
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


# ------------------------------------------------------------------ metrics

def _run(cmd, timeout=15):
    # PowerShell/typeperf on pt-BR Windows emit cp1252, not UTF-8.
    return subprocess.run(
        cmd, capture_output=True, text=True, encoding="cp1252", errors="replace",
        timeout=timeout, creationflags=0x08000000,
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
        "[PSCustomObject]@{PowerOnline=$s.PowerOnline;Discharging=$s.Discharging;"
        "RemainingCapacity=$s.RemainingCapacity;FullChargedCapacity=$c.FullChargedCapacity} "
        "| ConvertTo-Json -Compress"
    )
    r = _run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps], timeout=15)
    row = json.loads(r.stdout.strip())
    if isinstance(row, list):
        row = row[0]
    if row.get("RemainingCapacity") is None:
        return None
    return {
        "powerOnline": bool(row.get("PowerOnline")),
        "discharging": bool(row.get("Discharging")),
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


def estimate_watts(cpu_pct, gpu, cfg):
    cpu_w = float(cfg["cpuTdpW"]) * (0.12 + 0.88 * min(100, max(0, cpu_pct)) / 100)
    gpu_w = 0.0
    if gpu and gpu.get("powerW") is not None:
        gpu_w = gpu["powerW"]
    elif float(cfg.get("gpuTdpW", 0)) > 0 and gpu and gpu.get("utilPct") is not None:
        gpu_w = float(cfg["gpuTdpW"]) * gpu["utilPct"] / 100
    total = float(cfg["baseWatts"]) + cpu_w + gpu_w + float(cfg["monitorCount"]) * float(cfg["monitorWattsEach"])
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
    return cpu, gpu, estimate_watts(cpu, gpu, cfg)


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
        if self.cfg.get("accessToken"):
            req.add_header("Authorization", f"Bearer {self.cfg['accessToken']}")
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
        saved_token = self.cfg.get("accessToken", "")
        self.cfg["accessToken"] = ""
        try:
            status, data = self.call("POST", "/auth/login", {"email": self.cfg["email"], "password": self.cfg["password"]})
            if status in (200, 201) and data and "accessToken" in data:
                self.cfg["accessToken"] = data["accessToken"]
                save_config(self.cfg)
                return
        except Exception:
            pass
        status, data = self.call(
            "POST", "/auth/register",
            {"email": self.cfg["email"], "password": self.cfg["password"], "name": self.cfg.get("userName", "Agente Windows")},
        )
        if status not in (200, 201) or not data or "accessToken" not in data:
            self.cfg["accessToken"] = saved_token
            raise RuntimeError(f"login/registro falhou (HTTP {status}): {(data or {}).get('message', '')}")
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
        if status == 401:
            self.cfg["accessToken"] = ""
            self.login()
            status, _ = self.call("POST", "/telemetry", sample)
        return status in (200, 201)


# ------------------------------------------------------------------- runner

class Runner:
    def __init__(self, cfg, log):
        self.cfg = cfg
        self.log = log
        self.api = Api(cfg, log)
        self.state = {"lhmAvailable": None, "batteryHistory": [], "onBattery": False, "lastBatteryLogAt": 0}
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

    def _spool_append(self, sample):
        try:
            with open(SPOOL_PATH, "a", encoding="utf-8") as fh:
                fh.write(json.dumps(sample) + "\n")
        except Exception:
            pass

    def _spool_flush(self, max_send=60):
        if not SPOOL_PATH.exists():
            return 0
        lines = [ln for ln in SPOOL_PATH.read_text(encoding="utf-8").splitlines() if ln.strip()]
        sent = 0
        remaining = list(lines)
        while remaining and sent < max_send:
            try:
                if self.api.send(json.loads(remaining[0])):
                    remaining.pop(0)
                    sent += 1
                else:
                    break
            except Exception:
                break
        SPOOL_PATH.write_text("".join(ln + "\n" for ln in remaining), encoding="utf-8")
        return sent

    def tick(self):
        cfg = self.cfg
        cpu_pct, gpu, estimated = collect(cfg, self.state)
        watts = estimated
        source = "rede (estimado)" if is_notebook(cfg) else "estimado"
        battery_info = None
        charge_w = 0.0

        if is_notebook(cfg):
            try:
                battery_info = battery()
            except Exception:
                battery_info = None
            if battery_info and battery_info.get("remainingMwh") is not None:
                now_ms = int(time.time() * 1000)
                hist = self.state["batteryHistory"]
                hist.append({"t": now_ms, **battery_info})
                self.state["batteryHistory"] = [h for h in hist if now_ms - h["t"] <= 300_000]
                if not battery_info["powerOnline"]:
                    if not self.state["onBattery"] or now_ms - self.state["lastBatteryLogAt"] > 120_000:
                        self.log("Notebook na bateria — sem consumo da rede; nada a enviar.")
                        self.state["onBattery"] = True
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
        }
        bat_pct = ""
        if battery_info and battery_info.get("fullMwh"):
            bat_pct = f" bat={round(battery_info['remainingMwh'] / battery_info['fullMwh'] * 100)}%"
        gpu_info = ""
        if gpu:
            gpu_info = f" gpu={gpu['powerW']}W" if gpu.get("powerW") is not None else f" gpu={gpu.get('utilPct')}%"
        if self.api.send(sample):
            flushed = self._spool_flush()
            self.log(f"ok {watts}W [{source}] cpu={round(cpu_pct)}%{bat_pct}{gpu_info}" + (f" (spool: {flushed})" if flushed else ""))
        else:
            self._spool_append(sample)
            self.log(f"API indisponível — amostra {watts}W [{source}] no spool")

    def _loop(self):
        # Startup retry: at boot the API/Docker may not be up yet — keep
        # trying instead of dying (a service must survive a slow backend).
        while not self.stop_event.is_set():
            try:
                if not self.cfg.get("accessToken"):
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
        f'-NoProfile -ExecutionPolicy Bypass -File "{helper}"', None, 1,
    )
    if rc <= 32:
        return False
    # Poll: the UAC prompt may take a while for the user to approve.
    for _ in range(20):
        time.sleep(3)
        r = subprocess.run(
            ["schtasks.exe", "/query", "/tn", "EnergyHub Agent"],
            capture_output=True, text=True, timeout=20,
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

BG = "#0A0E0C"
CARD = "#121815"
CARD2 = "#1A241F"
ACCENT = "#9BE816"
ACCENT_DIM = "#1E3312"
TEXT = "#E9F6EF"
SUB = "#9FB8AC"
BORDER = "#24352D"
ENTRY = "#0E1310"
DANGER = "#F87171"


def set_dark_titlebar(root):
    """Force Windows 11 dark title bar matching the app background."""
    try:
        import ctypes

        root.update_idletasks()
        hwnd = ctypes.windll.user32.GetParent(root.winfo_id())
        if not hwnd:
            hwnd = root.winfo_id()
        # DWMWA_USE_IMMERSIVE_DARK_MODE = 20
        value = ctypes.c_int(1)
        ctypes.windll.dwmapi.DwmSetWindowAttribute(
            hwnd, 20, ctypes.byref(value), ctypes.sizeof(value)
        )
        # DWMWA_CAPTION_COLOR = 35 (COLORREF 0x00BBGGRR for #0A0E0C), TEXT_COLOR = 36
        for attr, colorref in ((35, 0x000C0E0A), (36, 0x00EFF6E9)):
            c = ctypes.c_int(colorref)
            ctypes.windll.dwmapi.DwmSetWindowAttribute(
                hwnd, attr, ctypes.byref(c), ctypes.sizeof(c)
            )
    except Exception:
        pass


class AgentApp:
    def __init__(self, root):
        import tkinter as tk
        from tkinter import messagebox

        self.tk = tk
        self.messagebox = messagebox
        self.root = root
        self._had_config = CONFIG_PATH.exists()
        self.cfg = load_config()
        self.runner = None
        self._mode = None  # None | 'gui' | 'task' | 'runkey'
        self.log_queue = queue.Queue()
        self._build()
        self.root.after(120, self._poll_log)
        self.root.after(250, lambda: set_dark_titlebar(self.root))
        threading.Thread(target=self._autodetect, daemon=True).start()
        threading.Thread(target=self._discover_async, daemon=True).start()

    # -- logging bridge (worker threads -> queue -> Tk)
    def log(self, msg):
        self.log_queue.put(msg)
        file_log(msg)

    def _poll_log(self):
        try:
            while True:
                msg = self.log_queue.get_nowait()
                self.log_text.configure(state="normal")
                self.log_text.insert("end", msg + "\n")
                self.log_text.see("end")
                self.log_text.configure(state="disabled")
                if msg.startswith("ok "):
                    parts = msg.split()
                    if len(parts) > 1:
                        self.var_watts.set(parts[1])
        except queue.Empty:
            pass
        self.root.after(150, self._poll_log)

    def _entry(self, parent, label, initial, width=None, show=None):
        frame = self.tk.Frame(parent, bg=CARD)
        self.tk.Label(frame, text=label, bg=CARD, fg=SUB, font=("Segoe UI", 9)).pack(anchor="w")
        var = self.tk.StringVar(value=str(initial))
        entry = self.tk.Entry(
            frame, textvariable=var, width=width or 28, show=show,
            bg=ENTRY, fg=TEXT, insertbackground=TEXT, relief="solid", bd=1,
            highlightthickness=1, highlightbackground=BORDER, highlightcolor=ACCENT,
            font=("Segoe UI", 11),
        )
        entry.pack(fill="x", pady=(2, 0))
        frame.pack(fill="x", pady=(4, 0))
        return var

    def _build(self):
        tk = self.tk
        root = self.root
        root.title("EnergyHub Agent")
        root.configure(bg=BG)
        root.geometry("540x800+60+20")
        root.resizable(True, True)

        # header
        header = tk.Frame(root, bg=BG)
        header.pack(fill="x", padx=22, pady=(14, 4))
        tk.Label(header, text="⚡", bg=BG, fg=ACCENT, font=("Segoe UI", 24, "bold")).pack(side="left")
        titles = tk.Frame(header, bg=BG)
        titles.pack(side="left", padx=(8, 0))
        tk.Label(titles, text="ENERGYHUB AGENT", bg=BG, fg=TEXT, font=("Segoe UI", 16, "bold")).pack(anchor="w")
        tk.Label(titles, text="Energia deste PC no seu painel", bg=BG, fg=SUB, font=("Segoe UI", 10)).pack(anchor="w")
        self.status_var = tk.StringVar(value="● Parado")
        self.status_label = tk.Label(header, textvariable=self.status_var, bg=BG, fg=SUB, font=("Segoe UI", 11, "bold"))
        self.status_label.pack(side="right")

        def card(title):
            outer = tk.Frame(root, bg=BORDER, padx=1, pady=1)
            outer.pack(fill="x", padx=22, pady=5)
            inner = tk.Frame(outer, bg=CARD)
            inner.pack(fill="both", expand=True, padx=1, pady=1)
            tk.Label(inner, text=title, bg=CARD, fg=TEXT, font=("Segoe UI", 12, "bold")).pack(anchor="w", padx=14, pady=(8, 1))
            body = tk.Frame(inner, bg=CARD)
            body.pack(fill="x", padx=14, pady=(0, 9))
            return body

        # server status (auto-discovered) + login — only two fields user must fill
        body = card("Conexão com o EnergyHub")
        self.var_api = tk.StringVar(value=self.cfg["apiUrl"])
        server_row = tk.Frame(body, bg=CARD)
        server_row.pack(fill="x", pady=(4, 0))
        self.var_server = tk.StringVar(value="procurando o servidor na rede...")
        self.server_label = tk.Label(server_row, textvariable=self.var_server, bg=CARD, fg=ACCENT, font=("Segoe UI", 11, "bold"))
        self.server_label.pack(side="left")
        tk.Button(
            server_row, text="Procurar de novo", command=self._on_discover_manual,
            bg=CARD2, fg=TEXT, activebackground=CARD2, relief="solid", bd=1,
            highlightthickness=0, font=("Segoe UI", 9), padx=10, pady=3, cursor="hand2",
        ).pack(side="right")
        self.var_email = self._entry(body, "E-mail da sua conta EnergyHub", self.cfg["email"])
        self.var_pass = self._entry(body, "Senha", self.cfg["password"], show="●")

        # auto-detected profile summary (fields live in the settings modal)
        profile_row = tk.Frame(root, bg=BG)
        profile_row.pack(fill="x", padx=22, pady=(6, 0))
        self.var_type_label = tk.StringVar(value="detectando este computador...")
        tk.Label(profile_row, textvariable=self.var_type_label, bg=BG, fg=SUB, font=("Segoe UI", 10), wraplength=380, justify="left").pack(side="left")
        tk.Button(
            profile_row, text="⚙ Ajustes", command=self._open_settings,
            bg=CARD2, fg=TEXT, activebackground=CARD2, relief="solid", bd=1,
            highlightthickness=0, font=("Segoe UI", 10, "bold"), padx=12, pady=4, cursor="hand2",
        ).pack(side="right")

        # big power button (Grass-style)
        power_wrap = tk.Frame(root, bg=BG)
        power_wrap.pack(fill="x", padx=22, pady=(14, 2))
        self.var_power = tk.StringVar(value="⏻  CONECTAR E INICIAR")
        self.btn_power = tk.Button(
            power_wrap, textvariable=self.var_power, command=self._on_power,
            bg=ACCENT, fg="#0A0E0C", activebackground=ACCENT, activeforeground="#0A0E0C",
            relief="flat", font=("Segoe UI", 15, "bold"), pady=12, cursor="hand2",
        )
        self.btn_power.pack(fill="x")
        watts_row = tk.Frame(root, bg=BG)
        watts_row.pack(fill="x", padx=22, pady=(4, 0))
        self.var_watts = tk.StringVar(value="— W")
        tk.Label(watts_row, text="Agora: ", bg=BG, fg=SUB, font=("Segoe UI", 11)).pack(side="left")
        tk.Label(watts_row, textvariable=self.var_watts, bg=BG, fg=ACCENT, font=("Segoe UI", 16, "bold")).pack(side="left")
        self.var_auto_label = tk.StringVar(value="Iniciar com o Windows: ligado (Ajustes)")
        tk.Label(watts_row, textvariable=self.var_auto_label, bg=BG, fg=SUB, font=("Segoe UI", 9)).pack(side="right")

        # log
        body3 = card("Atividade")
        self.log_text = tk.Text(
            body3, height=5, bg=ENTRY, fg=SUB, relief="solid", bd=1,
            highlightthickness=0, font=("Consolas", 9), state="disabled", wrap="word",
        )
        self.log_text.pack(fill="x")
        tk.Label(root, text="Fechar esta janela não para o envio quando o serviço estiver instalado.", bg=BG, fg=SUB, font=("Segoe UI", 8)).pack(pady=(2, 10))
        self._build_settings_modal()

    def _build_settings_modal(self):
        tk = self.tk
        modal = tk.Toplevel(self.root)
        modal.withdraw()
        modal.title("Ajustes do agente")
        modal.configure(bg=CARD)
        modal.geometry("480x560+120+60")
        modal.resizable(False, False)
        self.settings_modal = modal
        inner = tk.Frame(modal, bg=CARD)
        inner.pack(fill="both", expand=True, padx=16, pady=12)
        tk.Label(inner, text="Configurar App", bg=CARD, fg=TEXT, font=("Segoe UI", 16, "bold")).pack(anchor="w", pady=(2, 2))
        tk.Label(
            inner, text="Opcional — o agente detecta tudo sozinho. Ajuste só se quiser outro perfil.",
            bg=CARD, fg=SUB, font=("Segoe UI", 10), wraplength=420, justify="left",
        ).pack(anchor="w", pady=(0, 8))

        tk.Label(inner, text="Tipo deste computador", bg=CARD, fg=SUB, font=("Segoe UI", 9)).pack(anchor="w", pady=(6, 2))
        self.var_type = tk.StringVar(value=self.cfg.get("deviceType", "desktop"))
        for value, label_text in [
            ("notebook", "Notebook — envia só com o carregador conectado"),
            ("desktop", "Computador desktop — sempre no plugue, envia sempre"),
        ]:
            tk.Radiobutton(
                inner, text=label_text, value=value, variable=self.var_type,
                bg=CARD, fg=TEXT, activebackground=CARD, activeforeground=TEXT,
                selectcolor=CARD2, font=("Segoe UI", 10), anchor="w",
            ).pack(anchor="w", pady=1)

        cols = tk.Frame(inner, bg=CARD)
        cols.pack(fill="x", pady=(6, 0))
        left = tk.Frame(cols, bg=CARD)
        left.pack(side="left", fill="x", expand=True, padx=(0, 8))
        right = tk.Frame(cols, bg=CARD)
        right.pack(side="left", fill="x", expand=True, padx=(8, 0))
        self.var_cpu = self._entry(left, "TDP do processador (W)", self.cfg["cpuTdpW"])
        self.var_base = self._entry(left, "Base: placa/periféricos (W)", self.cfg["baseWatts"])
        self.var_mon_n = self._entry(right, "Monitores (qtd)", self.cfg["monitorCount"])
        self.var_mon_w = self._entry(right, "W por monitor", self.cfg["monitorWattsEach"])
        self.var_interval = tk.StringVar(value=str(self.cfg["intervalSec"]))
        self.var_api_manual = self._entry(inner, "Endereço do servidor (vazio = detectado na rede)", "")

        self.var_auto = tk.BooleanVar(value=True)
        tk.Checkbutton(
            inner, text="Iniciar com o Windows (serviço em segundo plano)",
            variable=self.var_auto, bg=CARD, fg=TEXT, activebackground=CARD, activeforeground=TEXT,
            selectcolor=CARD2, font=("Segoe UI", 11, "bold"), anchor="w",
        ).pack(anchor="w", pady=(12, 0))
        tk.Button(
            inner, text="Fechar", command=self._close_settings,
            bg=ACCENT, fg="#0A0E0C", activebackground=ACCENT, relief="flat",
            font=("Segoe UI", 11, "bold"), padx=22, pady=7, cursor="hand2",
        ).pack(anchor="e", pady=(14, 0))

    def _open_settings(self):
        self.settings_modal.deiconify()
        self.settings_modal.lift()
        set_dark_titlebar(self.settings_modal)

    def _close_settings(self):
        manual = self.var_api_manual.get().strip()
        if manual:
            self.var_api.set(manual)
            self.var_server.set(f"manual: {manual}")
            self.server_label.configure(fg=ACCENT)
        self.var_auto_label.set(
            "Iniciar com o Windows: ligado (Ajustes)" if self.var_auto.get()
            else "Iniciar com o Windows: desligado (Ajustes)"
        )
        self.settings_modal.withdraw()

    def _discover_async(self):
        self.log("procurando o servidor EnergyHub na rede local...")
        url = discover_server(self.log)
        def done():
            if url:
                self.var_api.set(url)
                self.var_server.set(f"✓ conectado: {url}")
                self.server_label.configure(fg=ACCENT)
            else:
                self.var_server.set("✗ não encontrado — verifique a rede")
                self.server_label.configure(fg=DANGER)
        self.root.after(0, done)

    def _on_discover_manual(self):
        self.var_server.set("procurando na rede...")
        self.server_label.configure(fg=SUB)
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
            "deviceName": platform.node() or "Meu PC",
            "cpuTdpW": float(self.var_cpu.get().replace(",", ".") or DEFAULTS["cpuTdpW"]),
            "baseWatts": float(self.var_base.get().replace(",", ".") or DEFAULTS["baseWatts"]),
            "monitorCount": int(float(self.var_mon_n.get().replace(",", ".") or 1)),
            "monitorWattsEach": float(self.var_mon_w.get().replace(",", ".") or DEFAULTS["monitorWattsEach"]),
            "intervalSec": max(2, int(float(self.var_interval.get().replace(",", ".") or 5))),
        })
        if not cfg["externalId"]:
            cfg["externalId"] = default_external_id()
        return cfg

    def _set_running(self, running, label=None):
        self.status_label.configure(fg=ACCENT if running else SUB)
        self.status_var.set(f"● {label}" if label else ("● Rodando" if running else "● Parado"))
        self.var_power.set("⏻  TRANSMITINDO — toque para parar" if running else "⏻  CONECTAR E INICIAR")
        self.btn_power.configure(bg=DANGER if running else ACCENT, fg="#0A0E0C")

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
            subprocess.Popen(cmd, creationflags=0x08000000)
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
                subprocess.run(["taskkill", "/PID", str(pid), "/F"], capture_output=True, timeout=10)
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
            f'-NoProfile -ExecutionPolicy Bypass -File "{helper}"', None, 1,
        )
        if rc <= 32:
            return False
        for _ in range(10):
            time.sleep(3)
            r = subprocess.run(
                ["schtasks.exe", "/query", "/tn", "EnergyHub Agent"],
                capture_output=True, text=True, timeout=20,
            )
            if r.returncode != 0:
                return True
        return False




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
    if is_notebook(cfg):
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
        "wouldSendToPanel": not (is_notebook(cfg) and bat and not bat["powerOnline"]),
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
    import tkinter as tk

    root = tk.Tk()
    AgentApp(root)
    root.mainloop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
