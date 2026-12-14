# EnergyHub Mobile (Android)

App oficial do EnergyHub: **Capacitor** empacotando o mesmo painel web
(mesma identidade visual dark/lime, mesmos dados reais, sem código de UI
duplicado). iOS pode reusar o mesmo `www` com `npx cap add ios` no futuro.

## Como ele se conecta (pré-configurado)

Na primeira abertura, o boot do app (`index.html`) grava
`energyhub.serverUrl = https://energyhub-cloud.josevitor90p.workers.dev/api/v1`
— a Energy Cloud na Cloudflare (Worker). O usuário só faz login; nenhuma URL
manual é necessária. Em **Configurações → Conexão inteligente** dá para
trocar o endereço (ex.: voltar para o servidor de casa na LAN), igual ao web.

> A cadeia é: app → Worker `/api/v1` (HTTPS, certificado Cloudflare) →
> origem (túnel HTTPS/VPS) → API. Sem domínio próprio.

## Build do APK

Pré-requisitos: JDK 17 + Android SDK (`ANDROID_HOME`).

```powershell
# 1) build do painel e cópia para www (sem o .exe do agente, p/ manter leve)
cd apps/web && npm run build
cd ../.. 
robocopy apps/web/dist apps/mobile/www /E /XF EnergyHubAgent.exe EnergyHubApp.apk

# 2) sincroniza e compila
cd apps/mobile
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
npx cap sync android
cd android
.\gradlew.bat assembleDebug
# APK: android/app/build/outputs/apk/debug/app-debug.apk
```

O APK de debug é copiado para `apps/web/public/agent/EnergyHubApp.apk` e
oferecido na tela de login (“Baixar app Android (.apk)”). Para distribuição
ampla, assinar com chave própria (`assembleRelease` + signing config) e/ou
publicar na Play Store.

## Estrutura

- `capacitor.config.json` — appId `br.com.energyhub.app`, scheme https.
- `android/` — projeto gerado pelo Capacitor (committed; `local.properties`
  e outputs de build ficam no `.gitignore`).
- `www/` — cópia do build web (gerada; não commitar).
