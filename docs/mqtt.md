# MQTT — convenções de telemetria do EnergyHub

O broker **Eclipse Mosquitto** sobe com o `docker compose` (porta `1883`) e a API assina quatro famílias de tópicos, convertendo tudo para o contrato normalizado (`externalId, timestamp, watts, voltageV?, currentA?, cumulativeKwh?`, fonte `mqtt`).

**Pré-requisito em todos os casos:** cadastre o equipamento no painel primeiro (Equipamentos → Novo), com o campo **Identificador** igual ao segmento do tópico (o *externalId* abaixo). Mensagens de dispositivos não cadastrados são ignoradas.

## 1. Genérico (qualquer cliente MQTT — ESP32/ESP8266, script, HA…)

Tópico: `energyhub/<externalId>/telemetry`

```json
{"watts": 450, "voltageV": 220, "currentA": 2.05, "timestamp": "2026-12-13T18:00:00-03:00"}
```

`watts` é obrigatório (número ≥ 0); `timestamp` é opcional (usa o horário de recebimento).

## 2. Tasmota

Tópico: `tele/<externalId>/SENSOR` — o `<externalId>` é o **Topic** configurado no aparelho (Configure MQTT → Topic).

No console do Tasmota:

```
TelePeriod 10
```

Payload esperado (o próprio do Tasmota): `{"Time":"...","ENERGY":{"Power":123,"Voltage":221,"Current":0.56,"Total":42.7}}` — `Power` vira watts, `Total` vira kWh acumulado.

## 3. Shelly (Gen1 e Gen2/Gen3)

Ative **Outbound MQTT** no app Shelly (Settings → Device settings → Internet & security → Outbound MQTT) apontando para o broker (`mqtt://<host>:1883`). Com o prefixo padrão:

- **Gen1:** `shellies/<deviceId>/relay/0/power` → payload numérico em watts (ex.: `87.5`). O `<deviceId>` é o identificador do aparelho (ex.: `shellyplug-s-123456`).
- **Gen2/Gen3:** notificações RPC em `<deviceId>/status/switch:0` (um por canal) com JSON:
  `{"id":0,"apower":87.5,"voltage":231,"current":0.4,"aenergy":{"total":12345.6}}` — `apower` vira watts, `aenergy.total` (Wh) vira kWh acumulado. O `<deviceId>` é o prefixo MQTT do aparelho (ex.: `shellyplug-s-abcdef123456`).

Cadastre o equipamento no painel com o **Identificador** igual a esse deviceId/prefixo.

## 4. ESPHome

Sensores com `mqtt: true` publicando em `esphome/<externalId>/<sensor>/state`. O agente compõe a amostra quando chega o sensor `power` (watts), anexando `voltage`/`current` recebidos nos últimos 30s:

```yaml
mqtt:
  broker: 192.168.0.10
  # discovery implícito NÃO é usado — tópicos manuais abaixo
sensor:
  - platform: cse7766   # exemplo; ajuste ao seu sensor de energia
    power:
      name: "tomada power"
      topic: "esphome/minha-tomada/power/state"
```

## Segurança

O broker de dev usa `allow_anonymous true` (qualquer host na LAN publica). **Em produção:** restrinja a rede/VLAN do broker, troque para autenticação (`password_file`) e, se expor para fora, TLS. A API só **lê** do broker; nada aqui autentica dispositivo individual — a proteção é a rede local.

## Testando na mão

```bash
# com o stack de pé (docker compose up), publique uma amostra p/ um SIM já cadastrado:
mosquitto_pub -h localhost -t 'energyhub/SIM-001/telemetry' \
  -m '{"watts": 321, "voltageV": 219}'
```

O valor aparece no Monitoramento/Overview em segundos (equipamentos simulados do painel têm externalId `SIM-001`…).
