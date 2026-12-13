# EnergyHub

Plataforma web de monitoramento energético residencial — potência instantânea (W), energia acumulada (kWh), histórico e custos (R$) de diferentes equipamentos, centralizados num dashboard profissional.

Stack: **React 19 + Astryx Design System (Meta)** no front, **NestJS 12 + Prisma 7 + PostgreSQL** no back, Docker para entrega. Identidade **EnergyHub — Dark Energy Intelligence** (grafite/preto, verde elétrico, ciano, dark-first).

> Escopo desta fase: **somente web**. App Android/APK e descoberta automática de dispositivos ficam para fases futuras.

![Painel EnergyHub — central de energia](docs/screenshots/overview.png)

![Monitoramento energético ao vivo](docs/screenshots/monitoramento.png)

## Estrutura

```
energyhub/
  apps/
    web/   Vite + React 19 + TypeScript + Astryx 0.7.23 (tema customizado dark)
    api/   NestJS 12 (ESM) + Prisma + PostgreSQL + WebSocket (Socket.IO)
  docker-compose.yml
  .env.example
```

## Quickstart com Docker (recomendado)

Pré-requisitos: Docker + Docker Compose.

```bash
cp .env.example .env        # ajuste senhas/segredos
docker compose up --build
```

- Web: http://localhost:8080
- API: http://localhost:3001/health

Na primeira subida, a API roda `prisma migrate deploy` e o **simulador** semeia 7 equipamentos de demonstração (SIM-001…SIM-007, badges **SIMULADO**) com 30 dias de histórico horário e telemetria ao vivo a cada 5s.

## Desenvolvimento local (sem Docker)

Pré-requisitos: Node.js ≥ 22.13, npm. Banco: rode `npx prisma dev` em `apps/api` (Postgres local do Prisma) **ou** qualquer PostgreSQL 16.

```bash
# API
cd apps/api
cp .env.example .env        # aponte DATABASE_URL para o seu Postgres
npm install
npx prisma migrate dev      # cria/atualiza tabelas
npm run start:dev           # http://localhost:3001

# Web (outro terminal)
cd apps/web
npm install
npm run dev                 # http://localhost:5173
```

Sem a API de pé, o front roda **standalone** com o simulador local (estado em `localStorage`): dashboard, CRUD, histórico e custos funcionam completos para demonstração. Com a API conectada, a telemetria do backend é mesclada em tempo real via WebSocket (casada por `externalId` do equipamento) e o simulador local pausa automaticamente.

## O que está implementado

**Web (Astryx obrigatório — ver `apps/web/AGENTS.md`)**

- Shell com navegação lateral: Overview, Monitoramento energético, Equipamentos, Histórico, Relatórios, Configurações (+ Conta/Login).
- Overview: template `dashboard` do Astryx adaptado — gráfico de potência do dia, KPIs (W atual animado, kWh hoje/semana/mês, custo R$), comparação 7 dias vs. anteriores, maiores consumidores e últimas medições.
- Monitoramento em tempo real com números animados, StatusDot pulsante (respeita `prefers-reduced-motion`).
- Equipamentos: cadastro manual completo (nome, fabricante, modelo, categoria, identificador, protocolo, fonte), edição, exclusão em dois passos, página individual com métricas, gráfico, últimas medições e **registro de medição manual**.
- Histórico: filtros por período/dispositivo, buckets de energia (trapezoidal W→kWh), tabela diária com custos.
- Relatórios: resumo mensal vs. mês anterior, participação por equipamento e exportação CSV.
- Configurações: tarifa R$/kWh (recalcula custos), liga/desliga e intervalo do simulador, status da API, roadmap de conectores.
- Tema customizado `src/theme.ts` (`defineTheme` estendendo o neutral) compilado com `astryx theme build`. Páginas começam de templates (`astryx build`/`template`) e componentes são consultados via `astryx component` antes do uso.

**API**

- Auth JWT (register/login, bcrypt, guard nas rotas de negócio).
- CRUD de equipamentos; telemetria normalizada com **ingestão idempotente** (unique device+timestamp+source); resumo de energia/custo; settings singleton (tarifa).
- Contrato de telemetria único: `POST /telemetry {deviceId|deviceExternalId, timestamp, watts, voltageV?, currentA?, cumulativeKwh?, source}`. Fontes no enum: `simulator, manual, tuya, mqtt, tasmota, esphome, shelly, tapo, midea, zigbee, matter, snmp, rest, windows-agent`.
- **MQTT ativo**: broker Mosquitto no compose + ponte de ingestão (genérico `energyhub/<id>/telemetry`, Tasmota `tele/<id>/SENSOR`, Shelly Gen1, ESPHome) — detalhes e exemplos em [`docs/mqtt.md`](docs/mqtt.md). Agente Windows (notebook só no carregador / desktop sempre) em [`apps/agent`](apps/agent/README.md).
- Motor de energia: integração trapezoidal; lacunas longas (offline) não geram energia fictícia. W ≠ kWh em toda a UI/código.
- WebSocket: evento `telemetry` a cada nova amostra.

## Agente Windows (PC → painel, roda no boot)

`apps/agent` é um agente Node sem dependências que roda sempre no PC (Tarefa Agendada do Windows como SYSTEM: inicia no boot, reinicia se cair), estima os watts do computador (TDP × uso de CPU + GPU via nvidia-smi quando presente) e envia telemetria a cada 5s para `POST /telemetry` (`source: windows-agent`), com fila offline em spool.

```powershell
cd apps\agent
node agent.mjs --setup        # conta + cadastro do PC na API
.\install.ps1                 # Administrador: instala a tarefa do boot
```

Detalhes, modelo de estimativa e troubleshooting em [`apps/agent/README.md`](apps/agent/README.md). No painel, entre com a conta do agente e aperte F5 para o PC aparecer mesclado aos equipamentos.

## Variáveis de ambiente

| Variável | Onde | Default | Para quê |
|---|---|---|---|
| `DATABASE_URL` | api | — | PostgreSQL (Prisma) |
| `JWT_SECRET` | api | segredo dev | Assinatura dos tokens (**trocar em produção**) |
| `PORT` | api | `3001` | Porta da API |
| `SIMULATOR_ENABLED` | api | `true` | Desliga o simulador do backend (`false`) |
| `SIMULATOR_INTERVAL_SEC` | api | `5` | Intervalo do simulador |
| `VITE_API_URL` | web | `http://localhost:3001` | URL da API no navegador |

## Testes e builds

```bash
npm test                    # web (energia) + api (energia/idempotência) + e2e (health/auth)
npm run build               # api + web (produção)
cd apps/web && npx astryx doctor --built dist
```

## Limitações conhecidas / próximos passos

- Conectores cloud (Tuya, Tapo, Midea), Zigbee/Matter/SNMP e descoberta automática: **fases futuras** — a fronteira é o contrato `POST /telemetry` + enum de fontes. MQTT (Tasmota/ESPHome/Shelly/genérico) já está ativo.
- Autenticação protege a API; o modo local do front usa sessão de demonstração no navegador quando a API está ausente.
- Rollups/agregações materializadas entram quando o volume de amostras justificar; hoje agregamos na leitura (buckets por dispositivo).
- Bundle inicial do front é grande (Astryx completo); code-splitting por rota é otimização futura.
- Docker não foi executado neste ambiente de desenvolvimento (sem daemon) — compose/Dockerfiles foram revisados, mas o primeiro `docker compose up --build` é a validação final em máquina com Docker.
