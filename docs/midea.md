# Midea (LAN) — conector do ar-condicionado

Conector Python (`apps/midea-connector`, biblioteca [msmart-ng](https://github.com/mill1000/midea-ac-py)) que fala o protocolo local Midea (TCP/6444, V3 com token/key) com o aparelho e publica telemetria no broker MQTT do EnergyHub a cada ~15s:

- `energyhub/<EXTERNAL_ID>/telemetry` — `{"watts":..., "cumulativeKwh":...}` (vai pro painel)
- `energyhub/<EXTERNAL_ID>/state` — JSON retido com liga/desliga, modo, temperaturas, setpoint, ventilador, frequência do compressor (pronto pra um card de AC no painel em fase futura)

**Formato da potência instantânea (BCD × BINARY):** a biblioteca msmart decodifica o campo de potência nos dois formatos, e cada modelo/firmware usa um — no Ai Volution de referência, o app mostra ~960 W enquanto a decodificação BCD entrega ~250 W (9600 em binário = bytes `00 25 80`, que o BCD lê como 258). O conector portanto decide sozinho: compara as médias dos dois formatos com a inclinação do contador total de energia (ground truth) em segmentos limpos e fixa o formato certo, logando `formato da potencia instantanea: BINARY (acumulado ~815W vs BCD ~248W / BIN ~781W)`. Sem leitura real nos dois formatos, cai na estimativa documentada (`estimate_watts`).

## Aparelho de referência (descoberto na LAN em 13/12/2026)

- **Midea Ai Volution Inverter 12.000 BTU 220V** (42EFVCB/38TAVCB), Wi‑Fi integrado, app SmartHome
- Descoberta broadcast UDP respondeu com 1 aparelho AC tipo 0xAC, **protocolo V3** (exige token/key) — IP/ID atuais ficam no **`.env.midea` local** (não versionado; IP de DHCP pode mudar — fixe reserva no roteador ou atualize `MIDEA_IP`)

## Pareamento (uma vez, com suas credenciais — só na sua máquina)

O token/key V3 são obtidos na nuvem SmartHome **uma única vez**; depois o conector fala só na LAN.

```bash
# na raiz do repo, crie .env.midea (gitignored) a partir do exemplo:
cp apps/midea-connector/.env.example .env.midea   # ou apps/midea-connector/.env.midea

# descubra o aparelho (na LAN, com o AC ligado na tomada):
python apps/midea-connector/main.py --discover    # precisa de: pip install -r apps/midea-connector/requirements.txt

# pareie usando a MESMA conta do app SmartHome (preencha MIDEA_ACCOUNT/MIDEA_PASSWORD no .env.midea):
python apps/midea-connector/main.py --pair        # salva token/key em state/midea-state.json

# rode (local ou via compose com profile):
python apps/midea-connector/main.py
docker compose --profile midea up -d midea-connector
```

> Credenciais SmartHome ficam **somente** nos arquivos locais ignorados pelo git (`.env.midea`, `state/midea-state.json`). Nunca commite nem cole em chat.

## Pareamento pelo painel (recomendado)

Com o conector rodando (`docker compose --profile midea up -d midea-connector`, mesmo sem estar pareado), abra **Equipamentos → Novo equipamento**, categoria **Climatização**, e use o card **“Vincular conta SmartHome (Midea)”**: informe e-mail/senha da conta SmartHome (região Américas, IP do aparelho opcional) e clique **Conectar e parear**. O painel chama `POST /integrations/midea/pair` (JWT), a API repassa via MQTT local ao conector, que faz login na nuvem, busca token/key, **salva só token/key** no estado local e devolve o resultado à tela — a senha não fica salva em nenhum dos dois lados.

Conta criada com **Google** no app SmartHome: a API de nuvem da Midea só aceita e-mail+senha (o login Google é interno do app) — sem senha definida o login responde `3102 this account does not exist`. Defina uma senha para o mesmo e‑mail dentro do SmartHome (perfil → segurança da conta / “esqueci a senha” usando o e‑mail) e pareie com e-mail+essa senha. A região **Automático** (padrão no painel) tenta US → DE → KR, porque contas ficam vinculadas à região de criação.

## Cadastre o equipamento no painel

Equipamentos → Novo equipamento:

- Nome: `Ar-condicionado Midea 12.000 BTU`
- Fabricante/Modelo: `Midea` / `Ai Volution 42EFVCB 220V`
- Categoria: **Climatização**
- Identificador: **`AC-MIDEA-01`** (igual ao `EXTERNAL_ID` do conector)
- Protocolo: `Midea LAN` · Fonte: **MQTT**

## Watts: real ou estimado?

Alguns modelos expõem consumo em tempo real (`get_real_time_power_usage`) — o conector usa quando disponível, senão estima pelo estado (desligado = 4W de standby da ficha técnica; ligado = modelo por frequência do compressor/modo, logado como estimado). Para **watts 100% reais** do AC, a tomada inteligente Shelly (Gen2 já suportado) entre a tomada e o ar é o caminho definitivo — o conector continua cuidando de estado/controle.

## Segurança

- Token/key V3 equivalem à senha do aparelho na LAN: trate `state/` como segredo.
- Broker MQTT segue o modelo de [`docs/mqtt.md`](mqtt.md) (dev em LAN, anônimo; produção = rede isolada + auth/TLS).
