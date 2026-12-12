import '@zapet/ui/tokens.css';
import '@zapet/ui/components.css';
import './connect.css';
import { connectSubdomainFromHost } from '@zapet/contracts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { type ConnectApi, createConnectApi, tokenFromPath } from './api';
import { Connect } from './Connect';
import { isPhoneDevice } from './device';
import type { SocketFactory } from './live';

async function services(): Promise<{ api: ConnectApi; socket?: SocketFactory; phone: boolean }> {
  const fake = import.meta.env.DEV ? import.meta.env.VITE_FAKE_CONNECT : undefined;
  if (fake) {
    const dev = await import('./testing/dev');
    return {
      api: createConnectApi({ baseUrl: 'http://localhost', fetch: dev.devFetch(fake) }),
      socket: dev.devSocket,
      phone: new URLSearchParams(window.location.search).has('celular') || isPhoneDevice(),
    };
  }
  const apiUrl = import.meta.env.VITE_API_URL;
  if (!apiUrl) throw new Error('Falta VITE_API_URL na configuração do build da página de conexão.');
  return { api: createConnectApi({ baseUrl: apiUrl }), phone: isPhoneDevice() };
}

const root = document.getElementById('root');
if (!root) throw new Error('Falta o elemento #root no index.html.');

const { api, socket, phone } = await services();
createRoot(root).render(
  <StrictMode>
    <Connect
      token={tokenFromPath(window.location.pathname)}
      api={api}
      phoneDevice={phone}
      agency={connectSubdomainFromHost(window.location.hostname)}
      {...(socket && { socket })}
    />
  </StrictMode>,
);
