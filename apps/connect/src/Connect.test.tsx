import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { connectSubdomainFromHost } from '@zapet/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConnectApi, tokenFromPath } from './api';
import { Connect } from './Connect';
import { isPhoneDevice } from './device';
import { QR_MAX_RENEWALS } from './QrPanel';
import {
  createFakeApi,
  FAKE_API,
  FAKE_TOKEN,
  FakeSocket,
  fakeSocketFactory,
  json,
  MASKED,
  pageBody,
  pairingBody,
  problem,
  qrBody,
} from './testing/fakes';

const NOW = new Date('2026-12-10T14:02:00');

function open(
  fake: ReturnType<typeof createFakeApi>,
  { phone = false, token = FAKE_TOKEN as string | null, agency = null as string | null } = {},
) {
  const api = createConnectApi({ baseUrl: FAKE_API, fetch: fake.fetch });
  render(
    <Connect
      token={token}
      api={api}
      phoneDevice={phone}
      socket={fakeSocketFactory}
      agency={agency}
    />,
  );
  return userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
}

const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const heading = (name: string | RegExp) => screen.findByRole('heading', { name });
/**
 * O status ao vivo abre num efeito passivo, que o React roda depois de pintar: o cartão pode
 * aparecer antes do socket existir. Espera o socket (com relógio de verdade) em vez de supor.
 */
const liveSocket = () => vi.waitFor(() => FakeSocket.last());

// Relógio falso e parado: o tempo só anda quando o teste manda (`advance`). Sem
// `shouldAdvanceTime`, o contador do QR não depende da velocidade da máquina. Só os timers e a
// data: o `setImmediate` fica de verdade, porque o jsdom o usa por dentro (ex.: a leitura da área
// de transferência). O Testing Library só avança relógio falso no `findBy`/`waitFor` se achar um
// `jest` global; este é o mínimo.
const fakeTimersForTestingLibrary = {
  advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms),
};

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
  vi.setSystemTime(NOW);
  vi.stubGlobal('jest', fakeTimersForTestingLibrary);
  FakeSocket.all = [];
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('computador (quadro 01)', () => {
  it('mostra quem pediu, o QR, a validade e conecta pelo status ao vivo (quadro 04)', async () => {
    const fake = createFakeApi({});
    open(fake);

    expect(await heading('Conecte o WhatsApp da Clínica Exemplo')).toBeTruthy();
    expect(screen.getByText('Agência Exemplo pediu para conectar')).toBeTruthy();
    expect(screen.getByText('Link válido por mais 23 h')).toBeTruthy();
    expect(await screen.findByAltText('QR code para escanear com o WhatsApp')).toBeTruthy();
    expect(screen.getByText(/novo código em 0:(20|19)/)).toBeTruthy();
    expect(screen.getByText('Aguardando você escanear')).toBeTruthy();
    expect(fake.calls[0]?.route).toBe('page');

    const socket = await liveSocket();
    expect(socket.url).toBe(`wss://api.example.test/connect/${FAKE_TOKEN}/live`);
    act(() => {
      socket.open();
      socket.emit({ status: 'waiting' });
    });
    expect(screen.getByText('Aguardando você escanear')).toBeTruthy();
    act(() =>
      socket.emit({
        status: 'connected',
        connected_phone_masked: MASKED,
        at: new Date('2026-12-10T14:06:00').toISOString(),
      }),
    );

    expect(await heading('Pronto, conectado!')).toBeTruthy();
    expect(screen.getByText(MASKED)).toBeTruthy();
    expect(screen.getByText('Conectado às 14h06')).toBeTruthy();
    expect(screen.queryByAltText('QR code para escanear com o WhatsApp')).toBeNull();
    expect(screen.queryByText(/Link válido/)).toBeNull();
    expect(socket.closedWith).toBe(1000);
  });

  it('renova o QR a cada 20 s e pausa depois de 5 renovações', async () => {
    const fake = createFakeApi({});
    const user = open(fake);
    await screen.findByAltText('QR code para escanear com o WhatsApp');
    expect(fake.count('qr')).toBe(1);

    await advance(20_000);
    expect(fake.count('qr')).toBe(2);
    for (let i = 1; i < QR_MAX_RENEWALS; i += 1) await advance(20_000);
    expect(fake.count('qr')).toBe(1 + QR_MAX_RENEWALS);

    await advance(20_000);
    expect(fake.count('qr')).toBe(1 + QR_MAX_RENEWALS);
    const resume = screen.getByRole('button', { name: 'Mostrar novo código' });
    expect(screen.getByText(/Pausamos para economizar/)).toBeTruthy();

    await user.click(resume);
    await advance(0);
    expect(fake.count('qr')).toBe(2 + QR_MAX_RENEWALS);
    expect(screen.queryByRole('button', { name: 'Mostrar novo código' })).toBeNull();
  });

  it('429 no QR: avisa e tenta de novo sozinho depois do Retry-After', async () => {
    const fake = createFakeApi({
      qr: [problem(429, 'rate_limited', { 'Retry-After': '5' }), json(200, qrBody())],
    });
    open(fake);
    expect(
      await screen.findByText(/Muitas tentativas seguidas\. Novo código em 0:0[45]/),
    ).toBeTruthy();
    await advance(5_000);
    expect(await screen.findByAltText('QR code para escanear com o WhatsApp')).toBeTruthy();
    expect(fake.count('qr')).toBe(2);
  });

  it('falha no QR fica no QR, com "Tentar de novo"', async () => {
    const fake = createFakeApi({ qr: [problem(503, 'provider_unavailable'), json(200, qrBody())] });
    const user = open(fake);
    expect(await screen.findByText('Não conseguimos gerar o código agora.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Conecte o WhatsApp/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await screen.findByAltText('QR code para escanear com o WhatsApp')).toBeTruthy();
  });

  it('troca para o código e volta para o QR', async () => {
    const fake = createFakeApi({});
    const user = open(fake);
    await user.click(await screen.findByRole('button', { name: 'Está no celular? Use um código' }));
    expect(screen.getByLabelText('Número do WhatsApp')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Prefiro usar o QR' }));
    expect(await screen.findByAltText('QR code para escanear com o WhatsApp')).toBeTruthy();
  });

  it('sem internet: faixa no topo e o QR embaçado; volta sozinho', async () => {
    const fake = createFakeApi({});
    open(fake);
    await screen.findByAltText('QR code para escanear com o WhatsApp');
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.getByText('Sem internet neste computador.')).toBeTruthy();
    expect(document.querySelector('.qrbox.exp')).not.toBeNull();

    online.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await advance(0);
    expect(screen.queryByText('Sem internet neste computador.')).toBeNull();
    expect(fake.count('qr')).toBe(2);
    online.mockRestore();
  });
});

describe('celular (quadro 02)', () => {
  it('número → código de 8 letras, renovado a cada 60 s sem contador (D-128) → conectado', async () => {
    const fake = createFakeApi({
      pairing: [
        json(200, pairingBody()),
        json(200, pairingBody({ pairing_code: 'ABCD-EFGH' })),
        json(200, pairingBody({ pairing_code: 'JKLM-NPQR' })),
      ],
    });
    const user = open(fake, { phone: true });

    expect(await heading('Conecte o WhatsApp da Clínica Exemplo')).toBeTruthy();
    expect(screen.getByText(/Você está no celular/)).toBeTruthy();
    expect(screen.getByText('Válido por 23 h')).toBeTruthy();
    expect(fake.count('qr')).toBe(0);

    await user.type(screen.getByLabelText('Número do WhatsApp'), '11 90000-0000');
    await user.click(screen.getByRole('button', { name: 'Gerar código' }));

    expect(await heading('Digite este código no WhatsApp')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Código de pareamento: K 7 Q M 2 X P A' })).toBeTruthy();
    expect(fake.calls.find((call) => call.route === 'pairing')?.body).toEqual({
      phone: '11 90000-0000',
    });
    // O número digitado não aparece na tela do código.
    expect(document.body.textContent).not.toContain('90000-0000');
    // Sem contador de validade.
    expect(document.body.textContent).not.toMatch(/\d:\d\d/);

    await user.click(screen.getByRole('button', { name: 'Copiar código' }));
    expect(await navigator.clipboard.readText()).toBe('K7QM2XPA');
    expect(screen.getByRole('button', { name: 'Código copiado' })).toBeTruthy();

    await advance(60_000);
    expect(await screen.findByRole('img', { name: /A B C D E F G H/ })).toBeTruthy();
    expect(fake.count('pairing')).toBe(2);

    await user.click(screen.getByRole('button', { name: 'Gerar outro código' }));
    expect(await screen.findByRole('img', { name: /J K L M N P Q R/ })).toBeTruthy();
    expect(fake.count('pairing')).toBe(3);

    act(() => {
      FakeSocket.last().open();
      FakeSocket.last().emit({ status: 'connected', connected_phone_masked: MASKED });
    });
    expect(await heading('Pronto, conectado!')).toBeTruthy();
    expect(screen.getByText(MASKED)).toBeTruthy();
  });

  it('número inválido (422 invalid_phone) mostra o erro no campo', async () => {
    const fake = createFakeApi({ pairing: [problem(422, 'invalid_phone')] });
    const user = open(fake, { phone: true });
    await user.type(await screen.findByLabelText('Número do WhatsApp'), '11 0000-00000');
    await user.click(screen.getByRole('button', { name: 'Gerar código' }));
    expect(
      await screen.findByText('Este número não parece certo. Confira o DDD e os dígitos.'),
    ).toBeTruthy();
    expect(screen.getByLabelText('Número do WhatsApp').getAttribute('aria-invalid')).toBe('true');
  });

  it('número curto nem chama a API', async () => {
    const fake = createFakeApi({});
    const user = open(fake, { phone: true });
    await user.type(await screen.findByLabelText('Número do WhatsApp'), '1234');
    await user.click(screen.getByRole('button', { name: 'Gerar código' }));
    expect(screen.getByText('Digite o número com DDD, ex.: 11 98765-4321.')).toBeTruthy();
    expect(fake.count('pairing')).toBe(0);
  });

  it('429 no código pede para esperar', async () => {
    const fake = createFakeApi({
      pairing: [problem(429, 'rate_limited', { 'Retry-After': '30' })],
    });
    const user = open(fake, { phone: true });
    await user.type(await screen.findByLabelText('Número do WhatsApp'), '11 90000-0000');
    await user.click(screen.getByRole('button', { name: 'Gerar código' }));
    expect(
      await screen.findByText('Muitas tentativas seguidas. Espere 30 s e tente de novo.'),
    ).toBeTruthy();
  });

  it('"Mudar o número" volta ao campo com o número', async () => {
    const fake = createFakeApi({});
    const user = open(fake, { phone: true });
    await user.type(await screen.findByLabelText('Número do WhatsApp'), '11 90000-0000');
    await user.click(screen.getByRole('button', { name: 'Gerar código' }));
    await user.click(await screen.findByRole('button', { name: 'Mudar o número' }));
    expect((screen.getByLabelText('Número do WhatsApp') as HTMLInputElement).value).toBe(
      '11 90000-0000',
    );
    await advance(120_000);
    expect(fake.count('pairing')).toBe(1);
  });
});

describe('o link (quadro 05 e folha S1)', () => {
  it('410 connect_link_expired: "Este link expirou"', async () => {
    open(createFakeApi({ page: [problem(410, 'connect_link_expired')] }));
    expect(await heading('Este link expirou')).toBeTruthy();
    expect(screen.getByText(/Peça um novo para quem te enviou este/)).toBeTruthy();
  });

  it('410 connect_link_revoked: "Este link não vale mais"', async () => {
    open(createFakeApi({ page: [problem(410, 'connect_link_revoked')] }));
    expect(await heading('Este link não vale mais')).toBeTruthy();
  });

  it('404: "Não achamos este link"; sem token nem chama a API', async () => {
    open(createFakeApi({ page: [problem(404, 'not_found')] }));
    expect(await heading('Não achamos este link')).toBeTruthy();
    cleanup();
    const fake = createFakeApi({});
    open(fake, { token: null });
    expect(await heading('Não achamos este link')).toBeTruthy();
    expect(fake.fetch).not.toHaveBeenCalled();
  });

  it('já conectado: não mostra QR', async () => {
    const fake = createFakeApi({
      page: [
        json(
          200,
          pageBody({
            status: 'connected',
            connected_phone_masked: MASKED,
            connected_at: new Date('2026-12-09T14:06:00').toISOString(),
          }),
        ),
      ],
    });
    open(fake);
    expect(await heading('Este WhatsApp já está conectado')).toBeTruthy();
    expect(
      screen.getByText(`${MASKED} · desde 9 de dez., 14h06. Não precisa fazer mais nada.`),
    ).toBeTruthy();
    expect(fake.count('qr')).toBe(0);
    expect(FakeSocket.all).toHaveLength(0);
  });

  it('vence com a página aberta e vira "expirado" sozinho', async () => {
    const fake = createFakeApi({
      page: [json(200, pageBody({ expires_at: new Date(NOW.getTime() + 90_000).toISOString() }))],
    });
    open(fake);
    await heading(/Conecte o WhatsApp/);
    expect(screen.getByText('Link válido por mais 2 min')).toBeTruthy();
    await advance(91_000);
    expect(await heading('Este link expirou')).toBeTruthy();
    const card = screen.getByRole('heading', { name: 'Este link expirou' }).closest('section');
    expect(within(card as HTMLElement).getByText(/Agência Exemplo/)).toBeTruthy();
    expect(screen.getByText('Expirou hoje às 14h03')).toBeTruthy();
  });

  it('cancelado pelo status ao vivo troca o cartão', async () => {
    open(createFakeApi({}));
    await heading(/Conecte o WhatsApp/);
    const socket = await liveSocket();
    act(() => {
      socket.open();
      socket.emit({ status: 'revoked' });
    });
    expect(await heading('Este link não vale mais')).toBeTruthy();
    expect(screen.getByText('Agência Exemplo')).toBeTruthy();
  });

  it('o status ao vivo reconecta se cair sem estado final, e não reconecta depois do 4002', async () => {
    open(createFakeApi({}));
    await heading(/Conecte o WhatsApp/);
    const first = await liveSocket();
    act(() => {
      first.open();
      first.drop(1006);
    });
    expect(FakeSocket.all).toHaveLength(1);
    await advance(1_000);
    expect(FakeSocket.all).toHaveLength(2);

    await advance(25_000);
    act(() => FakeSocket.last().open());
    await advance(25_000);
    expect(FakeSocket.last().sent).toContain('ping');

    act(() => FakeSocket.last().drop(4002));
    await advance(60_000);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it('falha ao abrir: "Tentar de novo"', async () => {
    const fake = createFakeApi({ page: [problem(500, 'internal_error'), json(200, pageBody())] });
    const user = open(fake);
    expect(await heading('Não conseguimos abrir este link agora')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(await heading(/Conecte o WhatsApp/)).toBeTruthy();
  });

  it('429 ao abrir: espera o Retry-After e tenta sozinho', async () => {
    const fake = createFakeApi({
      page: [problem(429, 'rate_limited', { 'Retry-After': '3' }), json(200, pageBody())],
    });
    open(fake);
    expect(await heading('Muitas tentativas seguidas')).toBeTruthy();
    await advance(3_000);
    expect(await heading(/Conecte o WhatsApp/)).toBeTruthy();
  });

  it('sem o nome de quem convidou, usa um texto neutro', async () => {
    open(createFakeApi({ page: [json(200, pageBody({ inviter_name: null }))] }));
    expect(await screen.findByText('Pediram para você conectar')).toBeTruthy();
    expect(screen.getByText(/ao sistema de quem te enviou este link/)).toBeTruthy();
  });
});

describe('peças', () => {
  it('lê o token do caminho', () => {
    expect(tokenFromPath(`/${FAKE_TOKEN}`)).toBe(FAKE_TOKEN);
    expect(tokenFromPath(`/${FAKE_TOKEN}/`)).toBe(FAKE_TOKEN);
    expect(tokenFromPath('/')).toBeNull();
    expect(tokenFromPath('/a/b')).toBeNull();
  });

  it('distingue celular de computador', () => {
    expect(
      isPhoneDevice({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' }),
    ).toBe(true);
    expect(isPhoneDevice({ userAgent: 'Mozilla/5.0 (Linux; Android 15) Mobile' })).toBe(true);
    expect(isPhoneDevice({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' })).toBe(false);
    expect(isPhoneDevice({ userAgent: 'qualquer', userAgentData: { mobile: true } })).toBe(true);
  });
});

describe('marca de quem gerou o link (F7-02)', () => {
  it('mostra logo, nome e a cor da conta no lugar do Zapet', async () => {
    const brand = {
      name: 'Agência Pixel',
      logo_url: `${FAKE_API}/connect/${FAKE_TOKEN}/logo?v=1`,
      accent_color: '#0e7c66',
      accent_on: '#ffffff',
    };
    open(createFakeApi({ page: [json(200, pageBody({ brand }))] }));
    expect(await screen.findByText('Agência Pixel')).toBeTruthy();
    expect(screen.queryByText('zapet')).toBeNull();
    const root = document.querySelector('.cn') as HTMLElement;
    expect(root.style.getPropertyValue('--color-primary')).toBe('#0e7c66');
    expect(root.style.getPropertyValue('--color-on-primary')).toBe('#ffffff');
    expect(document.querySelector('.cn-top img')?.getAttribute('src')).toBe(brand.logo_url);
  });

  it('cor fora do formato e logo fora de https não entram', async () => {
    open(
      createFakeApi({
        page: [
          json(
            200,
            pageBody({
              brand: {
                name: null,
                logo_url: 'javascript:alert(1)',
                accent_color: 'red;}body{display:none',
                accent_on: '#ffffff',
              },
            }),
          ),
        ],
      }),
    );
    expect(await screen.findByText('zapet')).toBeTruthy();
    const root = document.querySelector('.cn') as HTMLElement;
    expect(root.style.getPropertyValue('--color-primary')).toBe('');
    expect(document.querySelector('.cn-top img')).toBeNull();
  });
});

describe('endereço da agência em <slug>.zapet.dev (F7-02b)', () => {
  it('a agência vem do Host: um nível, formato válido e fora dos reservados', () => {
    expect(connectSubdomainFromHost('pixel.zapet.dev')).toBe('pixel');
    expect(connectSubdomainFromHost('Agencia-Pixel.zapet.dev')).toBe('agencia-pixel');
    for (const host of [
      'conectar.zapet.dev',
      'api.zapet.dev',
      'a.pixel.zapet.dev',
      'pixel.zapet.dev.evil.test',
      'zapet.dev',
      'pi--xel.zapet.dev',
      'localhost',
    ]) {
      expect(connectSubdomainFromHost(host), host).toBeNull();
    }
  });

  it('carregando num endereço de agência, o topo não pisca o Zapet; depois mostra a marca', async () => {
    const brand = {
      name: 'Agência Pixel',
      logo_url: null,
      accent_color: null,
      accent_on: null,
    };
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fake = createFakeApi({ page: [json(200, pageBody({ brand }))] });
    const slow: typeof fake = {
      ...fake,
      fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        await gate;
        return fake.fetch(input, init);
      }),
    };
    open(slow, { agency: 'pixel' });
    expect(screen.queryByText('zapet')).toBeNull();
    release();
    expect(await screen.findByText('Agência Pixel')).toBeTruthy();
  });

  it('link de outra agência (404 da API): "Não achamos este link"', async () => {
    open(createFakeApi({ page: [problem(404, 'not_found')] }), { agency: 'pixel' });
    expect(await heading('Não achamos este link')).toBeTruthy();
  });
});
