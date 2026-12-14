#!/usr/bin/env python3
"""
EnergyHub Midea connector (local LAN protocol via msmart-ng).

Polls a Midea Wi-Fi split AC (tested model family: Ai Volution 42EFVCB
12.000 BTU) over the LAN protocol (TCP/6444, V3 auth) and publishes
normalized telemetry to the EnergyHub MQTT broker:

  energyhub/<EXTERNAL_ID>/telemetry  {"watts":..., "cumulativeKwh":...}
  energyhub/<EXTERNAL_ID>/state      retained JSON (on/mode/temps/fan)

Watts: uses the device's real-time power usage when the model reports it;
otherwise estimates from compressor frequency / operating mode (standby
4W when off, per the manufacturer's spec). For laboratory-accurate AC
consumption, put the unit behind a metering smart plug (Shelly Gen2
support already exists in the API) — see docs/midea.md.

Credentials (MSmartHome account) are ONLY read from the local environment
or a gitignored .env.midea / state file on this machine — never committed.

Modes:
  python main.py --discover   List Midea devices on the LAN (UDP broadcast)
  python main.py --pair       Cloud-login, fetch token/key, connect+save state
  python main.py              Poll loop publishing to MQTT (default)
"""
import asyncio
import json
import os
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load_dotenv_files():
    for candidate in (HERE / ".env.midea", HERE / ".env", Path.cwd() / ".env.midea"):
        if not candidate.exists():
            continue
        for line in candidate.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def env(name, default=""):
    return os.environ.get(name, default) or default


def log(message):
    print(f"[{time.strftime('%Y-%m-%dT%H:%M:%S')}] {message}", flush=True)


def state_path():
    return Path(env("MIDEA_STATE_FILE", str(HERE / "midea-state.json")))


def load_state():
    path = state_path()
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return {}
    return {}


def save_state(data):
    path = state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    log(f"estado salvo em {path}")


# ---------------------------------------------------------------- discovery

async def run_discover():
    from msmart.discover import Discover

    target = env("DISCOVER_TARGET", "255.255.255.255")
    account = env("MIDEA_ACCOUNT") or None
    password = env("MIDEA_PASSWORD") or None
    region = env("MIDEA_CLOUD_REGION", "US")
    devices = await Discover.discover(
        target=target,
        timeout=10,
        discovery_packets=5,
        auto_connect=False,
        account=account,
        password=password,
        region=region,
    )
    found = []
    for d in devices:
        info = {
            "ip": d.ip,
            "id": d.id,
            "type": int(d.type) if d.type is not None else None,
            "name": d.name,
            "sn": d.sn,
            "version": d.version,
        }
        found.append(info)
        print(json.dumps(info))
    print(f"total: {len(found)} dispositivo(s)")
    return found


# ------------------------------------------------------------------- pairing

async def pair_and_connect(account_override=None, password_override=None, region_override=None, ip_override=None):
    """Discover+authenticate via cloud credentials; persist token/key."""
    from msmart.discover import Discover

    ip = ip_override or env("MIDEA_IP")
    account = account_override or env("MIDEA_ACCOUNT")
    password = password_override or env("MIDEA_PASSWORD")
    region = region_override or env("MIDEA_CLOUD_REGION", "US")
    if not ip:
        found = await run_discover()
        if not found:
            raise RuntimeError("Nenhum dispositivo Midea encontrado na LAN (modo --pair precisa de MIDEA_IP).")
        ip = found[0]["ip"]
    if not account or not password:
        raise RuntimeError(
            "Para parear (V3) defina MIDEA_ACCOUNT e MIDEA_PASSWORD "
            "(conta do app SmartHome) no ambiente/arquivo .env.midea local."
        )
    log(f"pareando via nuvem SmartHome (regiao {region}) com {ip}...")
    device = await Discover.discover_single(
        ip, account=account, password=password, region=region
    )
    if device is None:
        raise RuntimeError("discover_single nao retornou dispositivo (IP/rede errados?).")
    token = getattr(device, "token", None)
    key = getattr(device, "key", None)
    # token/key podem vir como bytes ou str hex conforme a versao da lib
    def to_hex(value):
        if value is None:
            return None
        if isinstance(value, (bytes, bytearray)):
            return value.hex()
        return str(value)

    save_state(
        {
            "ip": device.ip,
            "device_id": device.id,
            "token": to_hex(token),
            "key": to_hex(key),
        }
    )
    await device.get_capabilities()
    await device.refresh()
    summary = summarize(device)
    log(f"pareado e conectado: {json.dumps(summary, default=str)}")
    return device


# ------------------------------------------------------------------ polling

def summarize(device):
    def g(name, *fallbacks):
        for attr in (name, *fallbacks):
            if hasattr(device, attr):
                value = getattr(device, attr)
                return value() if callable(value) else value
        return None

    def fmt_value(getter_name, fmt_name):
        """Energy/power values exist in BCD and BINARY decodings; some models
        encode the instant power in binary while the totals stay BCD."""
        fmt_cls = getattr(type(device), "EnergyDataFormat", None)
        fn = getattr(device, getter_name, None)
        if fmt_cls is None or not callable(fn):
            return None
        try:
            value = fn(getattr(fmt_cls, fmt_name))
        except Exception:
            return None
        return value if isinstance(value, (int, float)) else None

    return {
        "power": g("power_state", "power"),
        "mode": str(g("operational_mode", "mode")),
        "indoor_temperature": g("indoor_temperature"),
        "outdoor_temperature": g("outdoor_temperature"),
        "target_temperature": g("target_temperature", "setpoint_temperature"),
        "fan_speed": str(g("fan_speed")),
        "compressor_frequency": g("compressor_frequency"),
        "target_humidity": g("target_humidity"),
        "indoor_humidity": g("indoor_humidity"),
        "error_code": g("error_code"),
        "real_time_power_usage": fmt_value("get_real_time_power_usage", "BCD"),
        "real_time_power_usage_binary": fmt_value("get_real_time_power_usage", "BINARY"),
        "total_energy_usage": fmt_value("get_total_energy_usage", "BCD"),
        "total_energy_usage_binary": fmt_value("get_total_energy_usage", "BINARY"),
    }


def decide_power_format(history, current):
    """Pick BCD vs BINARY for instant power using the energy-total slope.

    Entries are (epoch, bcd_w, binary_w, total_bcd_kwh). The slope of the
    total counter over >=5 min is ground truth for average watts; whichever
    decoding's average sits closer to it wins. Sticky: only switch on clear
    evidence. Returns (choice, evidence_str_or_None)."""
    entries = [e for e in history if e[3] is not None]
    if len(entries) < 2:
        return current, None
    # A corrupt frame can make the total jump backwards once; split at drops
    # and use the longest clean (monotonic) segment for the slope.
    segments, segment = [], [entries[0]]
    for e in entries[1:]:
        if e[3] < segment[-1][3] - 1e-9:
            segments.append(segment)
            segment = [e]
        else:
            segment.append(e)
    segments.append(segment)
    segment = max(segments, key=lambda s: s[-1][0] - s[0][0])
    first, last = segment[0], segment[-1]
    span = last[0] - first[0]
    delta = last[3] - first[3]
    if span < 300 or delta <= 0.002:
        return current, None
    implied = delta / (span / 3600) * 1000
    if implied < 30:  # standby: both decodings are noise-level
        return current, None

    def avg(idx):
        vals = [e[idx] for e in segment if e[idx] is not None]
        return sum(vals) / len(vals) if vals else None

    avg_bcd, avg_bin = avg(1), avg(2)
    if avg_bcd is None or avg_bin is None:
        return current, None
    err_bcd = abs(avg_bcd - implied) / implied
    err_bin = abs(avg_bin - implied) / implied
    chosen = "BINARY" if err_bin < err_bcd else "BCD"
    if chosen != current and min(err_bcd, err_bin) > 0.35:
        return current, None
    evidence = f"acumulado ~{implied:.0f}W vs BCD ~{avg_bcd:.0f}W / BIN ~{avg_bin:.0f}W"
    return chosen, evidence


def estimate_watts(state):
    """Fallback estimate (documented): standby 4W off; compressor model on."""
    if not state.get("power"):
        return 4.0  # Modo Espera oficial do modelo (ficha tecnica)
    freq = state.get("compressor_frequency")
    if isinstance(freq, (int, float)) and freq > 0:
        return round(min(1350.0, 120.0 + freq * 11.0), 1)
    mode = str(state.get("mode") or "").lower()
    if "fan" in mode:
        return 60.0
    return 800.0


async def connect_device():
    ip = env("MIDEA_IP")
    device_id = env("MIDEA_DEVICE_ID")
    token = env("MIDEA_TOKEN")
    key = env("MIDEA_KEY")
    state = load_state()
    ip = ip or state.get("ip", "")
    device_id = device_id or str(state.get("device_id", ""))
    token = token or state.get("token", "")
    key = key or state.get("key", "")

    if token and key and ip and device_id:
        from msmart.device import AirConditioner

        device = AirConditioner(ip=ip, device_id=int(device_id), port=6444)
        log(f"conectando {ip} (id {device_id}) com token/key salvos...")
        await device.authenticate(token, key)
        return device

    if env("MIDEA_ACCOUNT") and env("MIDEA_PASSWORD"):
        return await pair_and_connect()

    raise SystemExit(
        "Sem credenciais: defina MIDEA_IP+MIDEA_DEVICE_ID+MIDEA_TOKEN+MIDEA_KEY, "
        "ou MIDEA_ACCOUNT+MIDEA_PASSWORD (e rode --pair uma vez), ou rode --discover."
    )


async def pair_via_smarthome(account, password, region, ip):
    """Pair via the NEW Midea SmartHome cloud (separate account backend from
    NetHome Plus — accounts do not cross, hence the classic 3102 error).
    LAN discovery (no auth) -> cloud login -> getToken -> V3 authenticate."""
    from msmart.cloud import SmartHomeCloud
    from msmart.device import AirConditioner
    from msmart.discover import Discover, Security

    if not ip:
        found = await run_discover()
        if not found:
            raise RuntimeError("Nenhum dispositivo Midea encontrado na LAN (informe o IP do aparelho).")
        ip = found[0]["ip"]

    log(f"pareando via SmartHomeCloud (regiao {region}) com {ip}...")
    info_device = await Discover.discover_single(ip, auto_connect=False)
    if info_device is None:
        raise RuntimeError(f"discover_single nao respondeu em {ip} (aparelho desligado ou IP errado).")

    cloud = SmartHomeCloud(region, account=account, password=password)
    await cloud.login()
    log(f"login SmartHomeCloud OK (regiao {region})")

    def to_hex(value):
        if value is None:
            return None
        return value.hex() if isinstance(value, (bytes, bytearray)) else str(value)

    candidates = []
    for endian in ("little", "big"):
        udpid = Security.udpid(info_device.id.to_bytes(6, endian)).hex()
        try:
            token, key = await cloud.get_token(udpid, info_device.id)
            candidates.append((endian, token, key))
            log(f"getToken OK (endian={endian}, tokenlen={len(str(token))}, keylen={len(str(key))})")
        except Exception as exc:  # noqa: BLE001 - try other endian
            log(f"getToken endian={endian} falhou: {exc}")
    if not candidates:
        raise RuntimeError("SmartHomeCloud nao retornou token/key para este aparelho em nenhum endian.")

    last_exc = None
    for endian, token, key in candidates:
        device = AirConditioner(ip=info_device.ip, device_id=info_device.id, port=info_device.port or 6444)
        try:
            await device.authenticate(token, key)
        except Exception as exc:  # noqa: BLE001 - try next candidate
            last_exc = exc
            log(f"authenticate endian={endian} recusado pelo aparelho: {exc}")
            continue
        log(f"authenticate OK (endian={endian})")
        save_state({"ip": device.ip, "device_id": device.id, "token": to_hex(token), "key": to_hex(key)})
        try:
            await device.get_capabilities()
            await device.refresh()
            log(f"pareado via SmartHomeCloud: {json.dumps(summarize(device), default=str)}")
        except Exception as exc:  # noqa: BLE001 - auth worked; state already saved
            log(f"auth OK, mas capabilities/refresh falhou (aparelho pareado mesmo assim): {exc}")
        return device

    raise RuntimeError(
        f"Cloud login OK e token obtido, mas a autenticacao LAN foi recusada pelo aparelho ({last_exc})."
    )


async def pair_with_regions(account, password, region, ip):
    """Try clouds/regions in order until login+pairing works.
    AUTO = SmartHome US/DE/KR, then NetHomePlus US/DE/KR (the library's
    discover() only speaks NetHome Plus; SmartHome accounts live on the
    other backend and always fail there with 3102)."""
    if (region or "AUTO") == "AUTO":
        attempts = [
            ("smarthome", "US"),
            ("smarthome", "DE"),
            ("smarthome", "KR"),
            ("nethomeplus", "US"),
            ("nethomeplus", "DE"),
            ("nethomeplus", "KR"),
        ]
    else:
        attempts = [("smarthome", region), ("nethomeplus", region)]

    errors = []
    for cloud_name, r in attempts:
        try:
            if cloud_name == "smarthome":
                return await pair_via_smarthome(account, password, r, ip)
            return await pair_and_connect(account, password, r, ip)
        except Exception as exc:  # noqa: BLE001 - try next cloud/region
            errors.append(f"{cloud_name}/{r}: {exc}")
            log(f"{cloud_name}/{r}: {exc}")
    raise RuntimeError(
        f"Login SmartHome falhou em todas as nuvens/regioes ({', '.join(f'{c} {r}' for c, r in attempts)}): {'; '.join(errors)[:500]}. "
        "Confira: e-mail EXATO exibido no perfil do app, senha definida para esse e-mail "
        "(contas Google precisam de senha criada no app: conta > seguranca / esqueci a senha) "
        "e em qual app o ar esta cadastrado (SmartHome ou NetHome Plus) — ambos sao tentados aqui."
    )


async def run_poll_loop():
    import paho.mqtt.publish as publish  # noqa: F401  (checked at import time below)

    broker = env("MQTT_URL", "mqtt://localhost:1883")
    host = broker.replace("mqtt://", "").replace("mqtts://", "").split(":")[0].split("/")[0]
    port = 1883
    if ":" in broker.split("//")[-1]:
        try:
            port = int(broker.split("//")[-1].split(":")[1].split("/")[0])
        except Exception:
            port = 1883
    external_id = env("EXTERNAL_ID", "AC-MIDEA-01")
    interval = max(5, int(env("POLL_INTERVAL_SEC", "15")))
    energy_every = 6  # total-energy request is heavier; every ~6th poll
    tick = 0

    import paho.mqtt.client as mqtt

    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="energyhub-midea")
    client.connect(host, port, keepalive=60)
    client.loop_start()
    log(f"MQTT conectado em {broker} — publicando em energyhub/{external_id}/telemetry")

    loop = asyncio.get_running_loop()
    device = None

    async def handle_pair_request(payload):
        request_id = str(payload.get("requestId") or "")
        result_topic = f"energyhub/midea/pair-result/{request_id}"
        try:
            paired = await pair_with_regions(
                payload.get("email") or None,
                payload.get("password") or None,
                payload.get("region") or None,
                payload.get("ip") or None,
            )
            nonlocal_device[0] = paired
            client.publish(
                result_topic,
                json.dumps(
                    {
                        "requestId": request_id,
                        "ok": True,
                        "device": {
                            "ip": paired.ip,
                            "id": paired.id,
                            "name": paired.name,
                            "sn": paired.sn,
                            "type": int(paired.type) if paired.type is not None else None,
                            "version": paired.version,
                        },
                    }
                ),
            )
            log(f"pareamento concluido via painel (request {request_id})")
        except Exception as exc:
            client.publish(
                result_topic,
                json.dumps({"requestId": request_id, "ok": False, "error": str(exc)[:300]}),
            )
            log(f"pareamento via painel falhou (request {request_id}): {exc}")

    nonlocal_device = [None]

    def on_message(_client, _userdata, msg):
        if msg.topic != "energyhub/midea/pair-request":
            return
        try:
            payload = json.loads(msg.payload.decode())
        except Exception:
            return
        asyncio.run_coroutine_threadsafe(handle_pair_request(payload), loop)

    client.on_message = on_message
    client.subscribe("energyhub/midea/pair-request")
    log("escuta de pareamento ativa em energyhub/midea/pair-request")

    try:
        device = await connect_device()
    except SystemExit as exc:
        log(f"{exc} Aguardando pareamento pelo painel ou via --pair.")
        device = None
    except Exception as exc:
        log(f"conexao inicial falhou ({exc}) — aguardando pareamento pelo painel.")
        device = None
    if device is not None:
        nonlocal_device[0] = device
        try:
            await device.get_capabilities()
        except Exception as exc:  # capabilities are best-effort
            log(f"capabilities indisponiveis: {exc}")

    # Instant power may arrive BCD- or BINARY-encoded depending on the model;
    # decide from the total-energy slope (see decide_power_format).
    power_format = "BCD"
    power_history = []

    while True:
        tick += 1
        if nonlocal_device[0] is not None and device is None:
            device = nonlocal_device[0]
            nonlocal_device[0] = None
            try:
                await device.get_capabilities()
            except Exception:
                pass
            log("aparelho conectado via pareamento — iniciando polling")
        if device is None:
            try:
                device = await connect_device()
                await device.get_capabilities()
            except (Exception, SystemExit) as exc:
                if tick % 4 == 1:
                    log(f"aguardando pareamento/dispositivo ({exc})")
                await asyncio.sleep(interval)
                continue
        try:
            await device.refresh()
            state = summarize(device)

            bcd_w = state.get("real_time_power_usage")
            bin_w = state.get("real_time_power_usage_binary")
            total_bcd = state.get("total_energy_usage")
            total_bcd = total_bcd if isinstance(total_bcd, (int, float)) else None
            if bcd_w is not None or bin_w is not None:
                power_history.append((time.time(), bcd_w, bin_w, total_bcd))
                power_history = [e for e in power_history if time.time() - e[0] <= 1200]
                new_format, evidence = decide_power_format(power_history, power_format)
                if new_format != power_format:
                    power_format = new_format
                    log(f"formato da potencia instantanea: {power_format} ({evidence})")
            watts = bin_w if power_format == "BINARY" else bcd_w
            fmt_used = power_format
            if watts is None:
                watts = bcd_w if power_format == "BINARY" else bin_w
            # Plausibility guard: a residential split never draws >3.5 kW.
            if isinstance(watts, (int, float)) and watts > 3500:
                other = bcd_w if power_format == "BINARY" else bin_w
                if isinstance(other, (int, float)) and other <= 3500:
                    watts = other
                    fmt_used = "BINARY" if power_format == "BCD" else "BCD"
            if isinstance(watts, (int, float)):
                source = f"real/{fmt_used.lower()}"
            else:
                watts = estimate_watts(state)
                source = "estimado"

            payload = {"watts": round(float(watts), 1), "timestamp": time.strftime("%Y-%m-%dT%H:%M:%Sz", time.gmtime())}
            # Total counter (BCD) rides along whenever the device reported it;
            # the format decision above uses its slope as ground truth.
            if total_bcd is not None:
                payload["cumulativeKwh"] = total_bcd

            client.publish(f"energyhub/{external_id}/telemetry", json.dumps(payload))
            client.publish(
                f"energyhub/{external_id}/state",
                json.dumps(state, default=str),
                retain=True,
            )
            log(f"ok {payload['watts']}W [{source}] (BCD={bcd_w} BIN={bin_w}) power={state.get('power')} modo={state.get('mode')} indoor={state.get('indoor_temperature')}C alvo={state.get('target_temperature')}C freq={state.get('compressor_frequency')}")
        except Exception as exc:
            log(f"poll falhou ({exc}) — voltando a aguardar/reconectar")
            device = None
        await asyncio.sleep(interval)


async def main():
    load_dotenv_files()
    args = sys.argv[1:]
    if "--discover" in args:
        await run_discover()
    elif "--pair" in args:
        try:
            await pair_and_connect()
        except RuntimeError as exc:
            log(f"pair falhou: {exc}")
            raise SystemExit(1) from exc
    else:
        await run_poll_loop()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        log("encerrado pelo usuário")
