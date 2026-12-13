# EnergyHub Agent (Windows)

Agente que roda **sempre** no PC (inclusive após reiniciar) e envia a telemetria de energia do computador para o painel EnergyHub a cada 5 segundos (configurável).

## Como funciona

```
PC Windows ──(a cada 5s)──> POST /telemetry (JWT) ──> API/Docker ──> Painel ao vivo
  CPU %, GPU (nvidia-smi)      deviceId + watts        WebSocket     Overview/Monitoramento
  estimativa TDP×uso           source: windows-agent
```

- **Persistência**: instalado como Tarefa Agendada `EnergyHub Agent` — disparo **na inicialização do Windows**, conta **SYSTEM** (nível mais alto), reinicia sozinho até 999× se cair, sem limite de tempo. Funciona antes do logon.
- **Resiliência**: se a API/Docker estiver fora do ar, as amostras ficam numa fila local (`agent-spool.jsonl`, até 5.000) e são enviadas ao reconectar (a ingestão da API é idempotente).
- **Auth**: o setup faz login/registro na API e guarda o token + credenciais no `agent.config.json` local (arquivo ignorado pelo git; proteja esta pasta).

## Estimativa de watts (leia isto)

PC comum não expõe watts totais. O agente **estima**:

```
watts ≈ baseWatts
      + cpuTdpW × (0,12 + 0,88 × usoCPU%)
      + GPU (nvidia-smi: potência real da placa, se houver)
      + monitores × monitorWattsEach
```

- CPU: contador `\Processor(_Total)\% Processor Time` (fallback CIM `Win32_Processor.LoadPercentage`). Rodando como SYSTEM, o `typeperf` funciona sem o grupo “Usuários de Log de Desempenho”.
- Ajuste no `agent.config.json`: `cpuTdpW` (ex.: 15W laptop Intel U-series, 35W laptop H-series, 65W desktop Ryzen, 125W Intel desktop), `baseWatts` (placa-mãe/RAM/SSD/fans: ~5–15W laptop, ~40W desktop), `gpuTdpW` (só se não houver nvidia-smi), `monitorCount`/`monitorWattsEach`.
- Para precisão de laboratório: meça o PC numa tomada inteligente por 1h e calibre `baseWatts` pela diferença.

### Sensores reais via LibreHardwareMonitor (quando presente)

Se o [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases) estiver rodando nesta máquina (como Administrador na primeira vez para carregar o driver de sensores), o agente lê o namespace WMI `root\LibreHardwareMonitor` e usa a **potência do pacote da CPU real** (Intel RAPL / AMD SMU) no lugar da estimativa por TDP — o log mostra `[LHM (real parcial)]` / `[rede (LHM + carga real)]`. O restante (placa-mãe, periféricos, monitores) continua modelado por `baseWatts`/`monitorWattsEach`, e a GPU dedicada real (nvidia-smi) soma quando presente. Sem o LHM, o agente sonda uma vez, cacheia a ausência e segue na estimativa. Rode `node agent.mjs --dry-run` para ver `lhm.powerSensors` detectados.

### Dois tipos de agente: notebook × desktop (`deviceType`)

A lógica de envio depende de **onde a energia é consumida**:

| | Notebook (`--type notebook`) | Desktop (`--type desktop`) |
|---|---|---|
| Na bateria (desplugado) | **Não envia nada** — consumo da rede da casa é zero | — (não tem bateria) |
| No carregador (AC) | Envia: estimativa do sistema **+ potência real de carga da bateria** (slope de `root\wmi`, ΔmWh/Δtempo) enquanto carrega | Envia sempre: estimativa TDP×uso (+ GPU real via nvidia-smi) |

Ou seja: notebook na bateria fica em silêncio no painel (correto — não está gastando energia da casa); plugou o carregador, o agente volta a enviar na próxima amostra. No cadastro (categoria **Computadores**), o subtype notebook/desktop fica salvo no equipamento e a tela oferece o **download do agente + `agent.config.json` pré-configurado** daquele tipo.

Nenhum software mede watts totais reais no AC para todo PC: aí o caminho real é tomada inteligente (Shelly/Tapo com medição) ou sensores de placa via LibreHardwareMonitor (CPU package power/GPU reais, cobertura parcial).

## Instalar (nesta máquina ou em qualquer PC Windows)

Pré-requisitos: Node.js ≥ 22.13 e a API do EnergyHub acessível (`docker compose up` na máquina do painel, ou URL configurável).

```powershell
cd apps\agent

# 1) Configurar conta + cadastrar este PC na API (interativo ou com flags)
node agent.mjs --setup
#    ou: node agent.mjs --setup --email agent@energyhub.local --password '...' --cpu-tdp 65 --base-watts 40 --monitors 2

# 2) Testar uma coleta/envio sem loop
node agent.mjs --dry-run     # só mede (não envia)
node agent.mjs --once        # mede e envia uma amostra

# 3) Instalar para rodar no boot (PowerShell como Administrador)
.\install.ps1

# 4) Conferir
Get-ScheduledTask -TaskName 'EnergyHub Agent'
Get-Content .\agent.log -Tail 20
```

Ver o PC no painel: no navegador, **entre com a conta do agente** na tela de login e aperte F5 — o painel busca os equipamentos da API e mescla o PC (depois disso a telemetria chega ao vivo via WebSocket).

## Desinstalar

```powershell
.\uninstall.ps1   # remove a tarefa; config/logs ficam na pasta
```

## Troubleshooting

| Sintoma | Verificar |
|---|---|
| Painel não mostra o PC | Logar no painel com a conta do agente + F5; `agent.log` tem `ok ...W` a cada tick? |
| `401` repetido | Token expirou e o login falhou — confira e-mail/senha no `agent.config.json` e rode `--setup` |
| Amostras no spool crescendo | API fora do ar ou URL errada (`apiUrl` no config) |
| Agente não inicia no boot | `Get-ScheduledTask -TaskName 'EnergyHub Agent'` → State deve ser Ready/Running; confira se `node.exe` está no PATH do SYSTEM |
| Watts muito diferentes do real | Ajuste `cpuTdpW`/`baseWatts` (modelo estimado) ou meça na tomada e calibre |
