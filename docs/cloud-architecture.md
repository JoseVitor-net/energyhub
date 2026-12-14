# Energy Cloud — arquitetura, identidade e segurança

Decisões tomadas nesta evolução (auditado antes de implementar; nada do que
funcionava foi reconstruído):

## Mapa

```
Agente Windows (SQLite offline) ──HTTPS──▶ Cloudflare Worker (/api/v1)
                                                  │ proxy (mesma origem)
                                                  ▼
Painel/PWA (Android) ────────────HTTPS──▶ API NestJS ──▶ PostgreSQL (fonte única)
                                                  ▲
Casa: Mosquitto/Midea/Tasmota ──MQTT──▶ ingestão da API
```

## Fase 1 — Cloudflare Worker (`apps/cloud-worker`)

- O Worker é a **borda pública**: HTTPS obrigatório, superfície **versionada
  `/api/v1`**, rate limiting na borda (binding `RATE_LIMITER`), exigência de
  `Authorization` nas rotas protegidas e proxy para a origem.
- **Não há segundo banco:** D1 foi avaliado e descartado para telemetria/
  contas — o PostgreSQL existente já é a fonte única (evita sincronizar dois
  bancos). O Worker não guarda estado entre requisições (Workers são
  efêmeros por design; nada de “ping para manter acordado”).
- **Realtime:** Socket.IO (polling + upgrade) atravessa o proxy para a
  origem. Fan-out nativo na borda exigiria Durable Objects — avaliado e
  adiado (custo/complexidade sem ganho enquanto a origem é única).
- **Publicado em 14/12/2026** na conta do projeto via MCP:
  `https://energyhub-cloud.josevitor90p.workers.dev` (validado ao vivo:
  `/api/v1/health` e `/api/v1/meta` 200; rotas protegidas 401 sem token;
  rate limiting por binding). Falta apenas apontar a origem:
  `ORIGIN_API_URL` (segredo do Worker) deve receber a URL **HTTPS** pública
  da API (túnel Cloudflare/VPS — ver README); enquanto não configurada, as
  rotas autenticadas retornam 503 `origin_not_configured` (nada é exposto).
  O Worker também recusa origem `http://` pública (401/503
  `origin_insecure`) para nunca repassar Bearer em claro.
  Testes locais da lógica: `node --test test.mjs` (8 testes).
  Redeploy: `cd apps/cloud-worker && npx wrangler deploy` (após
  `wrangler login`) ou upload do `src/index.mjs` pela API/MCP.

## Fase 2 — Energy Sync (já implementado na rodada anterior)

Agente → fila SQLite → lotes cronológicos → backoff exponencial →
`clientSampleId` idempotente no servidor. A coleta nunca depende da rede.

## Fase 3/4 — Energy Identity (módulo `apps/api/src/auth`)

- **E-mail/senha** (bcrypt, freio de tentativas — já existia) + **refresh
  tokens rotativos** (30 dias, só hash no banco; reuso de token rotacionado
  revoga a família inteira), access token de 1 dia, **sessões listáveis e
  revogáveis** (`GET/DELETE /auth/sessions`), **logout** que revoga.
- **Recuperação de senha:** token de uso único (1h, hash) via
  `/auth/forgot-password` → `/auth/reset-password`; reset revoga todas as
  sessões. Sem SMTP configurado, o token vai ao log do servidor (operador
  entrega manualmente) — configurar envio de e-mail é pendência operacional.
- **Google (OIDC):** `POST /auth/google` valida o `id_token` no Google,
  confere `aud`/`iss`/e-mail verificado, cria ou vincula a conta
  (`googleSub`). Requer `GOOGLE_CLIENT_ID` no servidor +
  `VITE_GOOGLE_CLIENT_ID` no painel; sem eles, o botão nem aparece.
- **Passkeys (WebAuthn/FIDO2):** registro e login com `@simplewebauthn`
  (`/auth/passkeys/...`), credenciais públicas no banco, contador anti-replay.
  No Android, a passkey usa o BiometricPrompt/Keystore do sistema via
  autenticador da plataforma — biometria não sai do aparelho. **Validação
  pendente de um autenticador real** (esta máquina de desenvolvimento não tem).
- **Tokens de agente por instalação:** `eh_agent_…` (hash no banco), escopo de
  **um único equipamento**, emissão/revogação no painel (detalhes do
  equipamento). O agente deixa de usar a senha pessoal; token revogado →
  401 → fila SQLite segura as amostras com backoff. Ingestão cruzada (token
  do PC tentando mandar como outro aparelho) é bloqueada com 403.
- **Rate limiting:** borda (Worker) + origem (`RateLimitGuard`, 300/min/IP)
  + freio de login existente.
- **Isolamento:** papel checado no banco a cada escrita (já existia);
  notificações e sessões são sempre do usuário autenticado.

## Fase 5 — Mobile

O app Android é o **PWA instalável** (Android também aceita pelo navegador;
iOS idem via Safari “Adicionar à Tela Inicial”), com a mesma identidade e
dados reais. Biometria de desbloqueio no app = passkey (WebAuthn) — caminho
suportado pelo Android/Chrome. App nativo (Expo) é evolução futura sobre as
mesmas APIs; não foi gerado código não validado nesta rodada.

Padrões reaproveitados do projeto irmão **ObraFlow** (mesma autoria):
service worker com caches separados (estático cache-first com revalidação,
navegação network-first com shell utilizável e precache), manifest completo
(ícones maskable + shortcuts), code-splitting de vendors no Vite (cache do
PWA reutiliza chunks entre deploys), SW só em produção, pedido de
armazenamento persistente e revalidação ao voltar online/à aba. A fila
offline em si continua no agente (SQLite) — no PWA web não há mutações
pendentes para sincronizar.

## Fase 6 — Smart Connection

No painel: selo **Local/Nuvem** derivado da URL efetiva + endereço de
servidor configurável por dispositivo (testado via `/health` antes de
salvar). Navegadores não fazem broadcast na LAN; a descoberta automática de
servidor continua sendo do agente (handshake `/discovery`), e o endereço
público continua o túnel/VPS documentado no README.

## Fase 7 — Notificações

`notifications` persistidas (equipamento offline → voltou, consumo >1500W),
checagem a cada 60s na API, sino/lista no painel (Configurações). Tokens de
push são **registrados** (`POST /notifications/push-token`) — o envio via
FCM/APNs entra quando houver projeto Firebase: o ponto de envio está marcado
em `NotificationsService.emit`. Nada é enviado a terceiros ainda.

## Relatório de segurança (resumo)

| Item | Estado |
|---|---|
| Senhas | bcrypt (nunca texto puro) |
| Tokens | access 1d + refresh rotativo com hash e revogação; agent tokens com hash e escopo por dispositivo |
| Reset | token único/hash/1h; revoga sessões; resposta uniforme (sem enumeração) |
| Google | validação OIDC completa (aud/iss/exp/e-mail verificado) |
| Passkeys | WebAuthn server-side; pendente validação com autenticador real |
| Rate limit | borda + origem + freio de login |
| Transporte | HTTPS na borda/Worker; origem nunca expõe 3001/5432/1883 (ver README) |
| Segredos | nada de credencial real commitada; `.env` fora do git |
| Pendente | SMTP para reset, FCM, deploy do Worker (conta Cloudflare), validação de passkey em aparelho |
