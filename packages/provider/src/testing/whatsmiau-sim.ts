// Fornecedor simulado por `fetch`, para rodar o adapter real sem rede (CI, D-109).
//
// Cada resposta segue `fornecedores/wm-*.md`. Onde a doc não mostra a resposta, o simulador usa o
// formato que o adapter assume, marcado com "ASSUMIDO" (a rodada real no tenant interno confirma):
// - 404 para instância inexistente fora do `delete`;
// - resposta de envio `{ key: { id } }` (padrão Evolution);
// - `ownerJid` no item de `fetchInstances` de uma instância conectada;
// - `connect` de instância já conectada devolve `{ connected: true }`;
// - rotas de `/chat/*` (F3-11) respondem `{ status: 'ok' }`, `whatsappNumbers` devolve
//   `[{ exists, jid, number }]` e `fetchProfilePictureUrl` devolve `{ profilePictureUrl }`.
//
// Fica fora do build (só testes importam).

/** PNG 1x1: o simulador não precisa de um QR legível. */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** `instanceName` da doc (`wm-instances.md` §1). */
const INSTANCE_NAME = /^(?=.*[A-Za-z0-9])[A-Za-z0-9._-]{1,40}$/;

type SimState = 'open' | 'closed' | 'connecting' | 'qr-code';

interface SimInstance {
  state: SimState;
  ownerJid: string | null;
  webhook?: unknown;
  readonly createBody: Record<string, unknown>;
  /** Campos aceitos pelo `PUT /instance/update` (F3-11). */
  options: Record<string, unknown>;
}

/** Campos obrigatórios das rotas de `/chat` (`wm-messages-chat.md` §3). */
const CHAT_REQUIRED: Record<string, { method: string; fields: readonly string[] }> = {
  updateMessage: { method: 'POST', fields: ['number', 'text', 'key'] },
  deleteMessageForEveryone: { method: 'DELETE', fields: ['id', 'remoteJid', 'fromMe'] },
  markMessageAsRead: { method: 'POST', fields: ['readMessages'] },
  sendPresence: { method: 'POST', fields: ['number', 'presence'] },
  whatsappNumbers: { method: 'POST', fields: ['numbers'] },
  fetchProfilePictureUrl: { method: 'POST', fields: ['number'] },
};

/** Campos aceitos pelo `PUT /instance/update` (`wm-instances.md` §6, sem webhook e proxy). */
const UPDATE_FIELDS = new Set([
  'rejectCall',
  'msgCall',
  'groupsIgnore',
  'alwaysOnline',
  'readMessages',
  'saveMedia',
]);

export interface SimRequest {
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly headers: Headers;
  readonly body: unknown;
}

export interface SimulatedWhatsMiauOptions {
  readonly apiKey?: string;
}

/** Campos obrigatórios de cada rota de envio (`wm-messages-chat.md`). */
const SEND_REQUIRED: Record<string, readonly string[]> = {
  sendText: ['number', 'text'],
  sendMedia: ['number', 'mediatype', 'media'],
  sendWhatsAppAudio: ['number', 'audio'],
  sendSticker: ['number', 'sticker'],
  sendLocation: ['number', 'latitude', 'longitude'],
  sendContact: ['number', 'contact'],
  sendReaction: ['reaction', 'key'],
};

export class SimulatedWhatsMiau {
  readonly apiKey: string;
  readonly requests: SimRequest[] = [];
  readonly #instances = new Map<string, SimInstance>();
  readonly #overrides: { match: RegExp; response: () => Response }[] = [];
  #suspended: string | null = null;
  #seq = 0;
  /** Números (só dígitos) sem WhatsApp. */
  readonly #unregistered = new Set<string>();
  /** Foto de perfil por `number` pedido. */
  readonly #pictures = new Map<string, string>();

  constructor(options: SimulatedWhatsMiauOptions = {}) {
    this.apiKey = options.apiKey ?? 'chave-simulada';
  }

  /** O celular leu o QR: a instância abre com este número (E.164). */
  scan(name: string, phone: string): void {
    const instance = this.#instances.get(name);
    if (!instance) throw new Error(`instância simulada ${name} não existe`);
    instance.state = 'open';
    instance.ownerJid = `${phone.slice(1)}@s.whatsapp.net`;
  }

  /** Conta mestre suspensa (`wm-instances.md` §3 e §5). `null` reativa. */
  suspend(reason: string | null): void {
    this.#suspended = reason;
  }

  /** A próxima requisição cujo `MÉTODO caminho` casar com `match` recebe `response`. */
  respondOnce(match: RegExp, response: () => Response): void {
    this.#overrides.push({ match, response });
  }

  /** O número (E.164) não tem WhatsApp em `whatsappNumbers`. */
  unregister(phone: string): void {
    this.#unregistered.add(phone.replace(/\D/g, ''));
  }

  /** Foto de perfil devolvida para este `number` (dígitos ou JID). */
  setPicture(number: string, url: string): void {
    this.#pictures.set(number, url);
  }

  /** Opções gravadas pelo `PUT /instance/update`. */
  optionsOf(name: string): Record<string, unknown> | undefined {
    return this.#instances.get(name)?.options;
  }

  /** Webhook gravado pelo `POST /webhook/set`. */
  webhookOf(name: string): unknown {
    return this.#instances.get(name)?.webhook;
  }

  has(name: string): boolean {
    return this.#instances.has(name);
  }

  createBodyOf(name: string): Record<string, unknown> | undefined {
    return this.#instances.get(name)?.createBody;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    const path = url.pathname.replace(/^\/v2/, '');
    this.requests.push({ method, path, search: url.search, headers, body });

    const key = `${method} ${path}`;
    const override = this.#overrides.findIndex((o) => o.match.test(key));
    if (override >= 0) {
      const [hit] = this.#overrides.splice(override, 1);
      if (hit) return hit.response();
    }
    if (headers.get('apikey') !== this.apiKey) return json({ error: 'unauthorized' }, 401);
    return this.#route(method, path, url.searchParams, asRecord(body));
  };

  #route(method: string, path: string, query: URLSearchParams, body: Record<string, unknown>) {
    const parts = path.split('/').filter(Boolean);
    const [area, action, name, extra] = parts;

    if (area === 'instance' && action === 'create' && method === 'POST') {
      const instanceName = body.instanceName;
      if (typeof instanceName !== 'string' || !INSTANCE_NAME.test(instanceName)) {
        return json({ error: 'invalid instanceName' }, 400);
      }
      if (this.#instances.has(instanceName)) return json({ error: 'already exists' }, 409);
      this.#instances.set(instanceName, {
        state: 'closed',
        ownerJid: null,
        createBody: body,
        options: {},
      });
      // Doc: o exemplo em JS lê `data.id` e `data.state` ("connecting").
      return json({ id: instanceName, state: 'connecting' });
    }

    if (area === 'instance' && action === 'fetchInstances' && method === 'GET') {
      return json(
        [...this.#instances.entries()].map(([id, i]) => ({
          id,
          instanceName: id,
          state: this.#suspended ? 'closed' : i.state,
          ...(this.#suspended ? { suspended: true, suspension_reason: this.#suspended } : {}),
          // ASSUMIDO: número conectado em `ownerJid`.
          ...(i.state === 'open' && i.ownerJid ? { ownerJid: i.ownerJid } : {}),
        })),
      );
    }

    const instance = name === undefined ? undefined : this.#instances.get(name);

    if (area === 'instance' && action === 'delete' && method === 'DELETE') {
      if (!instance || name === undefined) return json({ error: 'not found' }, 404);
      this.#instances.delete(name);
      return json({ status: 'deleted' });
    }

    // ASSUMIDO: 404 para instância inexistente nas demais rotas.
    if (!instance) return json({ error: 'not found' }, 404);

    if (area === 'webhook' && action === 'set' && method === 'POST') {
      instance.webhook = body.webhook;
      return json({ webhook: body.webhook });
    }

    if (area === 'instance' && action === 'connectionState' && method === 'GET') {
      if (this.#suspended) {
        return json({
          id: name,
          state: 'closed',
          suspended: true,
          suspension_reason: this.#suspended,
          instance: { instanceName: name, state: 'closed' },
        });
      }
      return json({
        id: name,
        state: instance.state,
        instance: { instanceName: name, state: instance.state },
      });
    }

    if (area === 'instance' && action === 'connect' && method === 'GET') {
      if (this.#suspended) {
        return json({ error: 'instance suspended', suspension_reason: this.#suspended }, 423);
      }
      if (extra === 'image') {
        if (instance.state === 'open') return new Response(null, { status: 204 });
        return new Response(
          Uint8Array.from(atob(PNG_BASE64), (c) => c.charCodeAt(0)),
          {
            headers: { 'content-type': 'image/png' },
          },
        );
      }
      // ASSUMIDO: já conectada responde `connected: true`, sem QR.
      if (instance.state === 'open') return json({ id: name, connected: true });
      instance.state = 'qr-code';
      const number = query.get('number');
      return json({
        id: name,
        connected: false,
        base64: `data:image/png;base64,${PNG_BASE64}`,
        ...(number ? { pairingCode: this.#pairingCode() } : {}),
      });
    }

    if (area === 'instance' && action === 'logout' && method === 'DELETE') {
      instance.state = 'closed';
      instance.ownerJid = null;
      return json({ status: 'SUCCESS' });
    }

    if (area === 'instance' && action === 'update' && method === 'PUT') {
      if (Object.keys(body).some((field) => !UPDATE_FIELDS.has(field))) {
        return json({ error: 'bad request' }, 400);
      }
      instance.options = { ...instance.options, ...body };
      return json({ status: 'ok' });
    }

    if (area === 'chat' && action !== undefined) {
      const route = CHAT_REQUIRED[action];
      if (!route || route.method !== method) return json({ error: 'not found' }, 404);
      if (route.fields.some((field) => body[field] === undefined)) {
        return json({ error: 'bad request' }, 400);
      }
      if (instance.state !== 'open') return json({ error: 'instance not connected' }, 400);
      if (action === 'whatsappNumbers') {
        const numbers = Array.isArray(body.numbers) ? body.numbers.map(String) : [];
        return json(
          numbers.map((number) => {
            const exists = !this.#unregistered.has(number);
            return { exists, jid: `${number}@s.whatsapp.net`, number };
          }),
        );
      }
      if (action === 'fetchProfilePictureUrl') {
        const number = String(body.number);
        return json({ wuid: number, profilePictureUrl: this.#pictures.get(number) ?? null });
      }
      return json({ status: 'ok' });
    }

    if (area === 'message' && action !== undefined && method === 'POST') {
      const required = SEND_REQUIRED[action];
      if (!required) return json({ error: 'not found' }, 404);
      if (required.some((field) => body[field] === undefined)) {
        return json({ error: 'bad request' }, 400);
      }
      if (instance.state !== 'open') return json({ error: 'instance not connected' }, 400);
      this.#seq += 1;
      // ASSUMIDO: resposta de envio no formato Evolution.
      return json({
        key: {
          remoteJid: `${String(body.number)}@s.whatsapp.net`,
          fromMe: true,
          id: `3EB0SIM${this.#seq}`,
        },
        messageTimestamp: Math.floor(Date.now() / 1000),
        status: 'PENDING',
      });
    }

    return json({ error: 'not found' }, 404);
  }

  #pairingCode(): string {
    this.#seq += 1;
    const digits = this.#seq.toString(36).toUpperCase().padStart(8, '0');
    return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}
