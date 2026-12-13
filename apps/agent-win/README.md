# EnergyHub Agent.exe (Windows)

Programa único compilado (PyInstaller, ~14 MB, GUI escura arredondada em CustomTkinter) — **sem Node, sem JSON na mão, sem comandos**. Baixe pelo painel em Equipamentos → Computadores → “Baixar programa (.exe)” ou da pasta `apps/web/public/agent/` deste repo.

## Uso (usuário final)

1. Abra `EnergyHubAgent.exe`
2. Ele **procura o servidor EnergyHub sozinho na rede** (scan + handshake `/discovery` — sem conflito de porta) e **detecta este PC sozinho** (CPU/TDP sugerido, monitores, notebook × desktop pela bateria) — veja a linha de status
3. Digite **e-mail e senha** da sua conta EnergyHub (precisa ter perfil **Editor** ou **Administrador**, criado pelo admin do painel) — só isso é manual
4. Clique no botão grande **Conectar e iniciar** — ele cadastra este PC e começa a telemetria

**Comportamento em segundo plano (perguntas frequentes)**

- **Fechar a janela:** com “Iniciar com o Windows” ligado (padrão), quem envia é o **serviço** (`--service`, Tarefa Agendada SYSTEM) — fechar a janela **não** para o envio. Sem o serviço, fechar a janela para o monitoramento local.
- **Reiniciar o PC:** o serviço sobe **sozinho no boot** (antes do logon), redescobre o servidor se o IP mudou e volta a enviar assim que a API responde.
- **Tela bloqueada:** continua rodando e enviando normalmente. **Suspender/hibernar:** o Windows pausa tudo (inclusive o serviço) e ele retoma ao acordar — só o intervalo dormido fica sem amostras.
- Perfil de potência (TDP/base/monitores) e tipo ficam no botão **⚙ Ajustes** — a tela principal não pede configuração nenhuma além do login. Configuração salva em `C:\ProgramData\EnergyHub\agent.json`.

## Desenvolvimento / recompilar

Pré-requisitos: Python 3.11+ com Tkinter (incluso no instalador oficial do Windows) e `customtkinter`.

```powershell
cd apps\agent-win
python main.py --dry-run   # testa coleta de métricas sem enviar
python -m pip install pyinstaller customtkinter
python -m PyInstaller --onefile --windowed --name EnergyHubAgent --icon energyhub.ico --add-data "energyhub.ico;." --collect-all customtkinter --distpath dist main.py
copy dist\EnergyHubAgent.exe ..\web\public\agent\EnergyHubAgent.exe
```

A interface principal mostra só o essencial (servidor detectado, login e o botão **Conectar e iniciar**); o perfil de potência, o tipo do PC e o log ficam no modal **⚙ Ajustes**. Tudo com cantos arredondados, título escuro e o mesmo verde do painel.

O agente Node em `apps/agent` continua sendo a versão de desenvolvimento/script; este `.exe` é a distribuição para usuários finais (mesma lógica de telemetria, estimativas, bateria/LHM e lógica notebook×desktop).
