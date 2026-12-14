# EnergyHub Agent.exe (Windows)

Programa único compilado (PyInstaller, ~14 MB, GUI escura arredondada em CustomTkinter) — **sem Node, sem JSON na mão, sem comandos**. Baixe pelo painel em Equipamentos → Computadores → “Baixar programa (.exe)” ou da pasta `apps/web/public/agent/` deste repo.

## Uso (usuário final)

> **Pacote configurado por dispositivo (recomendado):** na página do equipamento (perfil Editor/Administrador), o botão **Baixar agente configurado** baixa um ZIP com o `EnergyHubAgent.exe` + `energyhub.seed.json` (endereço do painel + identificador deste equipamento). Extraia, abra o exe e **só faça login** — ele já sabe que é aquele dispositivo e qual servidor usar. Sem o ZIP, o exe genérico continua funcionando: ele procura o servidor sozinho na rede.

1. Abra `EnergyHubAgent.exe`
2. Ele **procura o servidor EnergyHub sozinho na rede** (scan + handshake `/discovery` — sem conflito de porta) e **detecta este PC sozinho** (CPU/TDP sugerido, monitores, notebook × desktop pela bateria) — veja a linha de status
3. Digite **e-mail e senha** da sua conta EnergyHub (precisa ter perfil **Editor** ou **Administrador**, criado pelo admin do painel) — só isso é manual
4. Clique no botão grande **Conectar e iniciar** — ele cadastra este PC e começa a telemetria. Na primeira vez, pergunta se pode **instalar para iniciar com o Windows e rodar em segundo plano**

**Comportamento em segundo plano (perguntas frequentes)**

- **Fechar a janela:** ela vai para a **bandeja** (ícone do raio no canto da barra, junto ao relógio) e o envio continua — clique no ícone para reabrir, usar **Parar / iniciar transmissão** ou **Sair** pelo menu do ícone. Com “Iniciar com o Windows” ligado (padrão), quem envia é o **serviço** (`--service`, Tarefa Agendada SYSTEM), que nem depende da janela aberta.
- **Notebook na bateria:** nada é enviado nem contado (não há consumo da rede) — a janela mostra `— W · na bateria (NN%) — telemetria pausada`. Voltou para a tomada, o envio continua automaticamente. Os três estados são detectados e registrados como evento no log: `battery_discharging` (só bateria), `ac_charging` (tomada carregando) e `ac_not_charging` (tomada sem carregar — bateria cheia ou otimização de carga). Tensão da bateria só entra na telemetria quando o driver a expõe de verdade (muitos não expõem — nunca é inventada).
- **Sem internet/API:** a coleta **nunca para**. Cada amostra entra numa fila persistente em SQLite (`C:\ProgramData\EnergyHub\agent-queue.db`, modo WAL) com ID único (`clientSampleId`), sai em ordem cronológica quando o servidor volta, com backoff exponencial (5s → 5min) e dedupe no servidor — reiniciar o PC no meio não perde nada. A janela mostra `Sincronização: conectado/desconectado/sincronizando · N pendente(s)`. O spool antigo em JSONL é migrado automaticamente na primeira execução.
- **Estimativa honesta:** os watts do agente são cálculo (TDP×uso + GPU + base + monitores; ou sensor LHM parcial + carga real da bateria via inclinação) — a amostra vai marcada `estimated: true` e o painel rotula como estimado, nunca como medição física na tomada. Para medição física, use tomada medida (Shelly/Tasmota).
- **Consumo atual:** a janela mostra os watts do momento (e a fonte: tomada/bateria); o mesmo valor aparece ao vivo no painel. Processos auxiliares (PowerShell/typeperf/nvidia-smi/schtasks) rodam **sem janela** (`CREATE_NO_WINDOW`).
- **Reiniciar o PC:** o serviço sobe **sozinho no boot** (antes do logon), redescobre o servidor se o IP mudou e volta a enviar assim que a API responde.
- **Tela bloqueada:** continua rodando e enviando normalmente. **Suspender/hibernar:** o Windows pausa tudo (inclusive o serviço) e ele retoma ao acordar — só o intervalo dormido fica sem amostras.
- Perfil de potência (TDP/base/monitores) e tipo ficam no botão **⚙ Ajustes** — a tela principal não pede configuração nenhuma além do login. Configuração salva em `C:\ProgramData\EnergyHub\agent.json`.

## Desenvolvimento / recompilar

Pré-requisitos: Python 3.11+ com Tkinter (incluso no instalador oficial do Windows), `customtkinter` e `pystray`/`pillow` (ícone da bandeja).

```powershell
cd apps\agent-win
python main.py --dry-run   # testa coleta de métricas sem enviar
python -m pip install pyinstaller customtkinter pystray pillow
cd ..\..   # raiz do repo (o .spec usa caminhos a partir dela)
python -m PyInstaller apps\agent-win\EnergyHubAgent.spec --noconfirm
copy dist\EnergyHubAgent.exe apps\web\public\agent\EnergyHubAgent.exe
```

A interface principal mostra só o essencial (servidor detectado, login e o botão **Conectar e iniciar**); o perfil de potência, o tipo do PC e o log ficam no modal **⚙ Ajustes**. Tudo com cantos arredondados, título escuro e o mesmo verde do painel.

O agente Node em `apps/agent` continua sendo a versão de desenvolvimento/script; este `.exe` é a distribuição para usuários finais (mesma lógica de telemetria, estimativas, bateria/LHM e lógica notebook×desktop).
