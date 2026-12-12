// Só no `pnpm dev`: `VITE_FAKE_CONNECT` abre a página com respostas falsas, sem API.
// `aguardando` (padrão), `conectado`, `expirado`, `cancelado`, `inexistente` ou `marca` (com o
// nome e a cor de uma agência, F7-02). No modo
// `aguardando`, o status ao vivo conecta 40 s depois de aberto, para ver o quadro 04.
// `?celular` na URL força o fluxo do celular.
import type { SocketFactory } from '../live';

const QR =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABc3UBGAAAAABJRU5ErkJggg==';
const MASKED = '+55 11 •••••-0000';

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export function devFetch(scenario: string): typeof fetch {
  const gone: Record<string, [number, string]> = {
    expirado: [410, 'connect_link_expired'],
    cancelado: [410, 'connect_link_revoked'],
    inexistente: [404, 'not_found'],
  };
  return async (input) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    const url = String(input);
    const problem = gone[scenario];
    if (problem) return reply(problem[0], { status: problem[0], code: problem[1] });
    const connected = scenario === 'conectado';
    if (url.endsWith('/qr')) {
      return reply(200, {
        status: 'waiting',
        qr_code: QR,
        refresh_in: 20,
        connected_phone_masked: null,
      });
    }
    if (url.endsWith('/pairing-code')) {
      return reply(200, {
        status: 'waiting',
        pairing_code: 'K7QM-2XPA',
        refresh_in: 60,
        connected_phone_masked: null,
      });
    }
    return reply(200, {
      status: connected ? 'connected' : 'waiting',
      expires_at: new Date(Date.now() + 23.5 * 3600_000).toISOString(),
      inviter_name: 'Agência Exemplo',
      instance_name: 'Clínica Exemplo Odontologia Integrada',
      mode: 'live',
      connected_phone_masked: connected ? MASKED : null,
      connected_at: connected ? new Date(Date.now() - 86_400_000).toISOString() : null,
      brand:
        scenario === 'marca'
          ? {
              name: 'Agência Pixel',
              logo_url: null,
              accent_color: '#0e7c66',
              accent_on: '#ffffff',
            }
          : null,
    });
  };
}

export const devSocket: SocketFactory = () => {
  const socket = new EventTarget() as EventTarget & { readyState: number };
  socket.readyState = 1;
  const timer = setTimeout(() => {
    const message = {
      type: 'status',
      status: 'connected',
      connected_phone_masked: MASKED,
      at: new Date().toISOString(),
    };
    socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }, 40_000);
  Object.assign(socket, {
    send: () => {},
    close: () => clearTimeout(timer),
  });
  return socket as unknown as WebSocket;
};
