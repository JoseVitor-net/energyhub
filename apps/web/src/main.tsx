import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {BrowserRouter} from 'react-router-dom';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {Theme} from '@astryxdesign/core/theme';
import './index.css';
import './energyhub.css';
import {energyhubTheme} from './energyhub.js';
import App from './App.tsx';

const queryClient = new QueryClient({
  defaultOptions: {queries: {retry: false, refetchOnWindowFocus: false}},
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <QueryClientProvider client={queryClient}>
        <Theme theme={energyhubTheme} mode="dark">
          <App />
        </Theme>
      </QueryClientProvider>
    </BrowserRouter>
  </StrictMode>,
);
