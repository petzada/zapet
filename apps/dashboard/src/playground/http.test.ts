import { describe, expect, it } from 'vitest';
import { createPlaygroundApi, PlaygroundRequestError } from './http';

const API = 'https://api.exemplo.test';

interface Call {
  readonly url: string;
  readonly init: RequestInit;
}

function server(status: number, response: unknown, headers: Record<string, string> = {}) {
  const calls: Call[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify(response), {
      status,
      headers: { 'Content-Type': 'application/json', ...headers },
    });
  }) as typeof globalThis.fetch;
  let tick = 0;
  const clock = () => {
    tick += 92;
    return tick;
  };
  return { calls, api: createPlaygroundApi({ baseUrl: `${API}/`, fetch, clock }) };
}

describe('createPlaygroundApi', () => {
  it('carrega o setup do modo pela rota de sessão do painel', async () => {
    const { api, calls } = server(200, {
      instances: [
        {
          id: 'inst_1',
          name: 'Atendimento',
          status: 'connected',
          phone: '+5511900000001',
          disconnected_at: null,
        },
        {
          id: 'inst_2',
          name: 'Bot',
          status: 'disconnected',
          disconnected_at: '2026-12-10T17:30:00Z',
        },
        { quebrada: true },
      ],
      own_phone: '+5511999990000',
      first_message_at: null,
      started_at: '2026-12-10T12:00:00Z',
    });

    const setup = await api.load('proj_1', 'test');

    expect(calls[0]?.url).toBe(`${API}/dashboard/playground/proj_1?mode=test`);
    expect(calls[0]?.init.credentials).toBe('include');
    expect(setup).toEqual({
      instances: [
        {
          id: 'inst_1',
          name: 'Atendimento',
          connected: true,
          phone: '+5511900000001',
          disconnectedAt: null,
        },
        {
          id: 'inst_2',
          name: 'Bot',
          connected: false,
          phone: null,
          disconnectedAt: '2026-12-10T17:30:00Z',
        },
      ],
      ownPhone: '+5511999990000',
      firstMessageAt: null,
      startedAt: '2026-12-10T12:00:00Z',
    });
  });

  it('envio devolve a resposta da API como veio, com tempo e cabeçalhos', async () => {
    const body = { id: 'msg_1', status: 'sent' };
    const { api, calls } = server(201, body);

    const result = await api.send('proj_1', 'inst_1', { to: '11 99999-0000', text: 'Oi' });

    expect(calls[0]?.url).toBe(`${API}/dashboard/playground/proj_1/instances/inst_1/messages`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.cache).toBe('no-store');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ to: '11 99999-0000', text: 'Oi' });
    expect(result).toEqual({
      path: '/v1/instances/inst_1/messages',
      status: 201,
      durationMs: 92,
      body,
      retryAfter: null,
      duplicateOf: null,
    });
  });

  it('erro da API não lança: vira resposta, com Retry-After e a duplicata', async () => {
    const limited = server(429, { code: 'rate_limited' }, { 'Retry-After': '1' });
    const result = await limited.api.send('p', 'inst_1', { to: '1', text: 'x' });
    expect(result.status).toBe(429);
    expect(result.retryAfter).toBe(1);

    const dup = server(200, { id: 'msg_1' }, { 'Zapet-Duplicate-Of': 'msg_1' });
    expect((await dup.api.send('p', 'inst_1', { to: '1', text: 'x' })).duplicateOf).toBe('msg_1');
  });

  it('sessão expirada no envio lança erro do painel', async () => {
    const { api } = server(401, { code: 'unauthorized' });
    await expect(api.send('p', 'inst_1', { to: '1', text: 'x' })).rejects.toBeInstanceOf(
      PlaygroundRequestError,
    );
  });

  it('conversa e simulação mandam o destino no corpo, nunca na URL', async () => {
    const conv = server(200, {
      contact: { name: null, phone: '+447700900123' },
      messages: [
        {
          id: 'msg_1',
          direction: 'out',
          text: 'Oi',
          status: 'read',
          created_at: '2026-12-10T14:00:00Z',
        },
        {
          id: 'msg_2',
          direction: 'in',
          simulated: true,
          text: 'Olá',
          created_at: '2026-12-10T14:01:00Z',
        },
        { id: 'ruim' },
      ],
    });
    const conversation = await conv.api.conversation('p', 'inst_1', '+44 7700 900123');
    expect(conv.calls[0]?.url).toBe(`${API}/dashboard/playground/p/instances/inst_1/conversation`);
    expect(conv.calls[0]?.url).not.toContain('7700');
    expect(conversation.contact).toEqual({ name: null, phone: '+447700900123' });
    expect(conversation.messages.map((message) => message.id)).toEqual(['msg_1', 'msg_2']);
    expect(conversation.messages[1]).toMatchObject({ simulated: true, status: null });

    const sim = server(200, {
      message: { id: 'msg_3', direction: 'in', simulated: true, text: 'Oi', created_at: 'x' },
      event: { event: 'message.received' },
      delivery_status: 200,
    });
    const inbound = await sim.api.simulateInbound('p', 'inst_1', '11 99999-0000');
    expect(sim.calls[0]?.url).toBe(
      `${API}/dashboard/playground/p/instances/inst_1/simulate-inbound`,
    );
    expect(inbound.deliveryStatus).toBe(200);
    expect(inbound.event).toEqual({ event: 'message.received' });
  });

  it('corpo fora do formato vira erro', async () => {
    const { api } = server(200, { nada: true });
    await expect(api.load('p', 'live')).rejects.toBeInstanceOf(PlaygroundRequestError);
    const failed = server(500, { code: 'internal_error', detail: 'Falhou.' });
    await expect(failed.api.load('p', 'live')).rejects.toMatchObject({
      status: 500,
      code: 'internal_error',
    });
  });
});
