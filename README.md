# EnergyHub

Plataforma web de monitoramento energético residencial — potência instantânea (W), energia acumulada (kWh), histórico e custos (R$) de diferentes equipamentos, centralizados num dashboard profissional.

Stack: **React 19 + Astryx Design System (Meta)** no front, **NestJS 12 + Prisma 7 + PostgreSQL** no back, Docker para entrega. Identidade **EnergyHub — Dark Energy Intelligence** (grafite/preto, verde-lime `#B7F84A` do ícone do agente, ciano, dark-first).

> Escopo desta fase: **somente web**. App Android/APK e descoberta automática de dispositivos ficam para fases futuras.

![Painel EnergyHub — central de energia](docs/screenshots/overview.png)

![Monitoramento energético ao vivo](docs/screenshots/monitoramento.png)

![Tela de entrada do EnergyHub](docs/screenshots/login.png)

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

Na primeira subida, a API roda `prisma migrate deploy` e **não há dados simulados**: o painel começa vazio e só mostra telemetria real. Abra http://localhost:8080 e **crie o administrador** (primeiro acesso). Depois disso, o administrador cadastra as demais contas em **Usuários e permissões**.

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

O front **exige login real** na API: sem sessão, ele mostra o painel de entrada. Com a API conectada, os equipamentos cadastrados nela e a telemetria são mesclados em tempo real via WebSocket autenticado (casados por `externalId`).

## Acesso remoto (fora de casa)

O painel foi desenhado para viver atrás de **um único endereço público**: o container `web` (nginx, porta interna 80 → host `8080`) serve o painel **e** faz proxy da API REST (`/auth`, `/devices`, `/telemetry`, …) e do WebSocket (`/socket.io`) na mesma origem. Assim, o navegador, o agente Windows e um futuro app falam com uma só URL do tipo `https://painel.seudominio.com` — sem porta 3001 exposta e sem CORS.

> **Nunca exponha publicamente** as portas `3001` (API direta), `5432` (Postgres) ou `1883` (MQTT). A única porta que o mundo precisa alcançar é a do painel (`8080` local, ou `80/443` no proxy/túnel).

Pré-requisitos para qualquer opção: `.env` com `JWT_SECRET` longo e aleatório (**diferente** do exemplo) e a senha do administrador trocada em **Configurações → Sua conta**. Com o painel no ar, crie uma conta **Editor** dedicada ao agente em **Usuários e permissões**.

### Opção A — Nuvem (VPS + Docker + domínio/HTTPS)

Recomendada se você quer um endereço estável, independente do PC de casa ligado.

1. **Crie uma VPS Linux pequena** (1–2 GB de RAM basta) nos provedores usuais (Hetzner, DigitalOcean, Contabo, etc.) e instale Docker + Compose.
2. **Clone o repositório na VPS**, crie o `.env` a partir do `.env.example` (senhas fortes, `JWT_SECRET` novo) e suba:
   ```bash
   git clone https://github.com/<seu-usuario>/energyhub.git
   cd energyhub
   cp .env.example .env   # ajuste senhas/segredos
   docker compose up -d --build
   ```
3. **Aponte um domínio (ou subdomínio) para a VPS**: crie o registro `A`/`AAAA` no seu provedor DNS apontando para o IP público da máquina.
4. **HTTPS com proxy reverso** — o caminho mais simples é o [Caddy](https://caddyserver.com) (HTTPS automático via Let's Encrypt). Com o Caddy instalado na VPS:
   ```
   # /etc/caddy/Caddyfile
   painel.seudominio.com {
       reverse_proxy 127.0.0.1:8080
   }
   ```
   ```bash
   sudo systemctl reload caddy   # ou: caddy reload --config /etc/caddy/Caddyfile
   ```
   Abra no firewall da VPS somente `80/tcp` e `443/tcp` (o `8080` pode ficar só em loopback, já que o Caddy faz proxy local). Alternativa equivalente: nginx + Certbot na frente do `8080`.
5. **Acesse e crie o administrador** em `https://painel.seudominio.com` (primeiro acesso cria a conta admin).
6. **Aponte o agente Windows para a nuvem**: na GUI do agente, abra **⚙ Ajustes** e preencha **Endereço do servidor** com `https://painel.seudominio.com`, entre com a conta Editor do agente e conecte. (Na LAN ele detecta sozinho; fora dela, o endereço manual é o caminho.)

### Opção B — Em casa, sem abrir portas (Cloudflare Tunnel / Tailscale Funnel)

Recomendada se você quer manter os dados em casa e não quer VPS. O painel continua na sua máquina (`docker compose up` na porta `8080`) e um túnel publica apenas ele.

**Cloudflare Tunnel** (domínio no Cloudflare):

```bash
# na máquina que roda o Docker
cloudflared tunnel login
cloudflared tunnel create energyhub
cloudflared tunnel route dns energyhub painel.seudominio.com
```

Depois crie `~/.cloudflared/config.yml`:

```yaml
tunnel: <id-do-tunel>
credentials-file: /caminho/credenciais.json
ingress:
  - hostname: painel.seudominio.com
    service: http://localhost:8080
  - service: http_status:404
```

```bash
cloudflared tunnel run energyhub   # ou instale como serviço: cloudflared service install
```

**Tailscale Funnel** (sem domínio próprio, URL pública `https://<maquina>.<tailnet>.ts.net`):

```powershell
# no PC do painel (Windows) ou na VPS, com o Tailscale logado
tailscale funnel --bg 8080
tailscale funnel status   # mostra a URL pública gerada
```

> ⚠️ O Funnel é **público**: qualquer pessoa com o endereço abre a tela de login. Proteja com senha forte, `JWT_SECRET` novo e contas com perfil mínimo (o freio de tentativas de login ajuda, mas não substitui senha boa).

Em qualquer opção de túnel, configure o agente com a URL pública em **⚙ Ajustes → Endereço do servidor** (conta Editor), igual ao passo 6 da Opção A. Na rede local, sem túnel, o endereço continua sendo `http://<IP-da-maquina>:8080` — e o agente detecta o servidor sozinho pelo `/discovery`.

## O que está implementado

**Web (Astryx obrigatório — ver `apps/web/AGENTS.md`)**

- Shell com navegação lateral: Visão geral, Monitoramento energético, Equipamentos, Histórico, Relatórios, Configurações e **Usuários e permissões** (só administrador).
- Overview: template `dashboard` do Astryx adaptado — gráfico de potência do dia, KPIs (W atual animado, kWh hoje/semana/mês, custo R$), comparação 7 dias vs. anteriores, maiores consumidores e últimas medições.
- Monitoramento em tempo real com números animados, StatusDot pulsante (respeita `prefers-reduced-motion`).
- Equipamentos: cadastro manual completo (nome, fabricante, modelo, categoria, identificador, protocolo, fonte), edição, exclusão em dois passos, página individual com métricas, gráfico, últimas medições e **registro de medição manual**. Perfis Leitor não veem ações de escrita.
- Histórico: filtros por período/dispositivo, buckets de energia (trapezoidal W→kWh), tabela diária com custos.
- Relatórios: resumo mensal vs. mês anterior, participação por equipamento e exportação CSV.
- Configurações: tarifa R$/kWh (só administrador altera), status da API, roadmap de conectores e troca da própria senha.
- Login obrigatório com JWT e perfis **Administrador / Editor / Leitor**; o painel inteiro fica bloqueado até entrar.
- Tema customizado `src/theme.ts` (`defineTheme` estendendo o neutral) compilado com `astryx theme build`. Páginas começam de templates (`astryx build`/`template`) e componentes são consultados via `astryx component` antes do uso.

**API**

- Auth JWT (bcrypt, login, sessão de 7 dias) com três perfis: **admin** (tudo, inclusive contas), **editor** (equipamentos, medições e pareamento Midea) e **viewer** (somente leitura). O papel é checado no banco em cada rota de escrita, então mudar o perfil vale na hora.
- **Primeiro acesso** cria o administrador; depois o cadastro público fica fechado e só o admin cria contas em `POST /users`. Admin também rebaixa/promove e exclui contas (sem deixar o painel sem administrador).
- Troca da própria senha em `PATCH /auth/me/password`; login com freio contra tentativas repetidas.
- CRUD de equipamentos; telemetria normalizada com **ingestão idempotente** (unique device+timestamp+source); resumo de energia/custo; settings singleton (tarifa).
- Contrato de telemetria único: `POST /telemetry {deviceId|deviceExternalId, timestamp, watts, voltageV?, currentA?, cumulativeKwh?, source}`. Fontes no enum: `simulator, manual, tuya, mqtt, tasmota, esphome, shelly, tapo, midea, zigbee, matter, snmp, rest, windows-agent`.
- **MQTT ativo**: broker Mosquitto no compose + ponte de ingestão (genérico `energyhub/<id>/telemetry`, Tasmota `tele/<id>/SENSOR`, Shelly Gen1, ESPHome) — detalhes e exemplos em [`docs/mqtt.md`](docs/mqtt.md). Agente Windows (notebook só no carregador / desktop sempre) em [`apps/agent`](apps/agent/README.md).
- Motor de energia: integração trapezoidal; lacunas longas (offline) não geram energia fictícia. W ≠ kWh em toda a UI/código.
- WebSocket: evento `telemetry` a cada nova amostra; a conexão exige o mesmo JWT (`auth.token`).

## Sincronização offline, bateria inteligente e app

Evolução da plataforma (preservando monitoramento de desktop, notebook e ar-condicionado já existentes):

- **Fila offline persistente (agente Windows):** toda amostra é gravada **antes** do envio numa fila **SQLite (WAL)** em `C:\ProgramData\EnergyHub\agent-queue.db`, com `clientSampleId` único — o servidor deduplica retries por esse ID (além da idempotência device+timestamp+fonte). O envio sai em ordem cronológica, com backoff exponencial (5s→5min) e descarte após 100 tentativas. Reiniciar/desligar no meio não perde nada; o spool JSONL antigo é migrado automaticamente. A janela do agente mostra `Sincronização: conectado/desconectado/sincronizando · N pendente(s)`. Testes da fila: `cd apps/agent-win && python -m unittest test_agent_queue -v`.
- **Notebook (3 estados):** o agente distingue `battery_discharging` (só bateria — coleta de rede pausada, nada contado), `ac_charging` (tomada carregando) e `ac_not_charging` (tomada sem carregar: bateria cheia/otimização), registra eventos de transição no log, e envia `batteryPct`/`powerState` (e tensão, **somente quando o driver a expõe** — muitos não expõem; nada é inventado). A taxa de carga vem da inclinação do restante de carga (W de carga da bateria ≠ consumo total do equipamento). No painel, os detalhes do equipamento mostram bateria/estado da última amostra.
- **Desktop (honestidade de medição):** os watts do agente são **estimativa** (TDP×uso de CPU + GPU + base + monitores reais contados via WMI, ou sensor LHM parcial) e vão marcados `estimated: true` — o painel rotula "estimado pelo agente". Medição física na tomada continua exigindo tomada medida (Shelly/Tasmota via MQTT).
- **Energy Cloud API:** a mesma API atual já é a nuvem — o painel é servido na mesma origem do proxy REST/WebSocket (ver Acesso remoto), agentes só fazem conexões de saída, e o servidor guarda as últimas medições mesmo com o PC desligado (status por frescor de 120s). Autenticação de agentes = conta Editor/Admin (JWT) + identidade do dispositivo (`deviceId`/`externalId`); cada instalação gera amostras com `clientSampleId` próprio.
- **Conexão inteligente (Fase 5):** o painel detecta o tipo de conexão pela URL efetiva (**Local** × **Nuvem**, selo no topo) e permite fixar um endereço de servidor por dispositivo em **Configurações → Conexão inteligente** (testado via `/health` antes de salvar; vale só naquele navegador/dispositivo).
- **App Android (Fase 6):** o painel web é agora um **PWA instalável** (manifest + ícones + service worker só do app-shell; API/WebSocket nunca são cacheados) — no Android, "Instalar app" a partir do navegador, com a mesma identidade visual dark/lime, dashboard/monitoramento/histórico/relatórios reais e layout mobile-first. Um app nativo (Expo/React Native) segue como evolução futura sobre estas mesmas APIs — nada de dados fictícios em nenhuma das telas.

## Energy Cloud, identidade e segurança

Arquitetura completa em [`docs/cloud-architecture.md`](docs/cloud-architecture.md). Resumo do que está implementado:

- **Borda Cloudflare (`apps/cloud-worker`)**: Worker com API versionada `/api/v1`, HTTPS, rate limiting e proxy para esta API — o PostgreSQL continua sendo a **única** fonte de dados (sem banco duplicado). Deploy: `wrangler deploy` com `ORIGIN_API_URL` secreto.
- **Energy Identity**: senhas (bcrypt), refresh tokens rotativos com revogação, sessões listáveis/revogáveis, recuperação de senha por token único, **login com Google** (OIDC, requer `GOOGLE_CLIENT_ID` + `VITE_GOOGLE_CLIENT_ID`) e **passkeys WebAuthn** (biometria do sistema via autenticador — validação com aparelho real pendente).
- **Tokens de agente por instalação**: cada PC usa seu próprio `eh_agent_…` (escopo de um equipamento, revogável no painel em Equipamentos → token do agente), sem compartilhar a senha pessoal.
- **Notificações**: equipamento offline/voltou e consumo alto geram notificações persistidas no painel; tokens push são registráveis (envio FCM entra com projeto Firebase).
- **App Android**: PWA instalável com a mesma identidade do painel (ver seção anterior).

## Contas e permissões

| Perfil | Ver painel | Editar equipamentos / medições | Alterar tarifa | Gerenciar usuários |
|---|---|---|---|---|
| **Administrador** | ✅ | ✅ | ✅ | ✅ |
| **Editor** | ✅ | ✅ | ❌ | ❌ |
| **Leitor** | ✅ | ❌ | ❌ | ❌ |

- No primeiro acesso (banco vazio), a própria tela de login cria o administrador.
- Depois disso, o cadastro é fechado: o admin cria as contas em **Usuários e permissões**, com a senha inicial e o perfil.
- O agente do PC precisa de uma conta **Editor** ou **Administrador** (o Leitor não envia telemetria).
- Trocar a senha: **Configurações → Sua conta**.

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
| `SIMULATOR_ENABLED` | api | `false` | Mantém o simulador desligado (não use em produção) |
| `SIMULATOR_INTERVAL_SEC` | api | `5` | Intervalo do simulador |
| `VITE_API_URL` | web | vazio (mesma origem) | Só defina se a API ficar em outro host; vazio faz o painel chamar a API na mesma origem (`:8080`/domínio público) |

## Testes e builds

```bash
npm test                    # web (energia) + api (energia/idempotência) + e2e (health/auth)
npm run build               # api + web (produção)
cd apps/web && npx astryx doctor --built dist
```

## Limitações conhecidas / próximos passos

- Conectores cloud (Tuya, Tapo, Midea), Zigbee/Matter/SNMP e descoberta automática: **fases futuras** — a fronteira é o contrato `POST /telemetry` + enum de fontes. MQTT (Tasmota/ESPHome/Shelly/genérico) já está ativo.
- Autenticação protege a API e o painel; os dados de equipamentos são compartilhados entre as contas (o perfil controla o que cada uma pode alterar).
- Rollups/agregações materializadas entram quando o volume de amostras justificar; hoje agregamos na leitura (buckets por dispositivo).
- Bundle inicial do front é grande (Astryx completo); code-splitting por rota é otimização futura.
- Docker Compose validado localmente (web+API+Postgres+Mosquitto+Midea), inclusive o acesso pela LAN (`http://<IP>:8080`) com API e WebSocket na mesma origem. VPS/túneis da seção de acesso remoto seguem os passos documentados, mas a primeira subida pública cabe a cada instalação.
