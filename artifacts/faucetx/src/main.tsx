import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';
import { TonConnectUIProvider } from '@tonconnect/ui-react';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TonConnectUIProvider manifestUrl={new URL('/tonconnect-manifest.json', window.location.origin).toString()}>
      <App />
    </TonConnectUIProvider>
  </StrictMode>
);
