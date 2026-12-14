import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {BrowserRouter} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {Theme} from '@astryxdesign/core/theme';
import {InternationalizationProvider} from '@astryxdesign/core/i18n';
import ptBR from '@astryxdesign/core/locales/pt-BR.generated.js';
import './index.css';
import './energyhub.css';
import {energyhubTheme} from './energyhub.js';
import App from './App.tsx';

const queryClient = new QueryClient({
  defaultOptions: {queries: {retry: false, refetchOnWindowFocus: false}},
});

// PWA: installable on Android/desktop; register only in production so dev
// sessions never serve a stale shell (pattern from ObraFlow).
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}

// Ask the browser to keep app data persistent (best-effort).
if (navigator.storage?.persist) {
  void navigator.storage.persist().catch(() => undefined);
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <QueryClientProvider client={queryClient}>
        <InternationalizationProvider locale="pt-BR" messages={{'pt-BR': ptBR}}>
          <Theme theme={energyhubTheme} mode="dark">
            <App />
          </Theme>
        </InternationalizationProvider>
      </QueryClientProvider>
    </BrowserRouter>
  </StrictMode>,
);
