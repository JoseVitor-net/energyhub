# EnergyHub Agent.exe (Windows)

Programa único compilado (PyInstaller, ~12 MB) — **sem Node, sem JSON na mão, sem comandos**. Baixe pelo painel em Equipamentos → Computadores → “Baixar programa (.exe)” ou da pasta `apps/web/public/agent/` deste repo.

## Uso (usuário final)

1. Abra `EnergyHubAgent.exe`
2. Preencha endereço do painel (API), e‑mail e senha da sua conta EnergyHub
3. Escolha o tipo: **Notebook** (só envia com o carregador conectado) ou **Computador desktop** (sempre no plugue)
4. (Opcional) ajuste o perfil de potência — TDP da CPU, base, monitores
5. Deixe **“Iniciar com o Windows”** marcado e clique **Conectar e iniciar**

O programa faz login/registro, cadastra este PC, salva a configuração em `C:\ProgramData\EnergyHub\agent.json` e instala a inicialização automática (Tarefa Agendada SYSTEM no boot — roda em segundo plano mesmo com a tela bloqueada; se você negar a elevação, cai para a inicialização por logon do usuário). A janela pode ser fechada: se o serviço foi instalado, o agente continua como serviço pelo executável com `--service`.

## Desenvolvimento / recompilar

Pré-requisitos: Python 3.11+ com Tkinter (incluso no instalador oficial do Windows).

```powershell
cd apps\agent-win
python main.py --dry-run   # testa coleta de métricas sem enviar
python -m pip install pyinstaller
python -m PyInstaller --onefile --windowed --name EnergyHubAgent --distpath dist main.py
copy dist\EnergyHubAgent.exe ..\web\public\agent\EnergyHubAgent.exe
```

O agente Node em `apps/agent` continua sendo a versão de desenvolvimento/script; este `.exe` é a distribuição para usuários finais (mesma lógica de telemetria, estimativas, bateria/LHM e lógica notebook×desktop).
