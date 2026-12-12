// Suíte de contrato da interface `Provider`. Roda contra o `FakeProvider` no CI e, na F3-01,
// contra o adapter real no tenant interno (rodada manual). Toda implementação precisa passar
// nela sem ajuste: é ela que garante que trocar de fornecedor não quebra a API (D-02).
//
// Fica fora do build (só testes importam), porque depende do Vitest.
import { isErrorCode } from '@zapet/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { isProviderError, type ProviderErrorCode } from '../errors.js';
import {
  INSTANCE_STATES,
  type MessageKey,
  type OutgoingMessage,
  type Provider,
  type Recipient,
} from '../types.js';

export interface ProviderContractHarness {
  readonly provider: Provider;
  /**
   * Leva a instância de `awaiting_scan` a `connected`. No fake, simula a leitura do QR;
   * no real, espera alguém ler o QR no tenant interno.
   */
  bringOnline(ref: string): Promise<void>;
  /** Destinatário válido para os envios de teste. */
  readonly recipient: Recipient;
}

export interface ProviderContractOptions {
  /** Tempo máximo por teste, em ms. O real precisa de mais por causa da leitura do QR. */
  readonly timeout?: number;
  /** Pula a suíte inteira (ex.: rodada real sem a credencial no ambiente). */
  readonly skip?: boolean;
}

const PNG_DATA_URI = /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/;
const E164 = /^\+[1-9]\d{7,14}$/;

/** Espera que `promise` rejeite com um `ProviderError` deste `code`. */
export async function expectProviderError(
  promise: Promise<unknown>,
  code: ProviderErrorCode,
): Promise<void> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(isProviderError(error), 'esperava ProviderError').toBe(true);
  if (!isProviderError(error)) return;
  expect(error.code).toBe(code);
  expect(isErrorCode(error.code)).toBe(true);
}

export function describeProviderContract(
  name: string,
  setup: () => ProviderContractHarness,
  options: ProviderContractOptions = {},
): void {
  describe.skipIf(options.skip ?? false)(`contrato do Provider: ${name}`, () => {
    const created: { provider: Provider; ref: string }[] = [];

    async function newInstance(h: ProviderContractHarness): Promise<string> {
      const { ref } = await h.provider.create();
      created.push({ provider: h.provider, ref });
      return ref;
    }

    async function onlineInstance(h: ProviderContractHarness): Promise<string> {
      const ref = await newInstance(h);
      await h.provider.connect(ref);
      await h.bringOnline(ref);
      return ref;
    }

    function text(h: ProviderContractHarness, body: string): OutgoingMessage {
      return { to: h.recipient, content: { type: 'text', text: body } };
    }

    // Instância criada em teste nunca fica para trás (no real, ocupa vaga paga).
    afterEach(async () => {
      for (const { provider, ref } of created.splice(0)) {
        await provider.delete(ref);
      }
    });

    const timeout = options.timeout;

    it(
      'create devolve uma ref opaca nova, ainda desconectada',
      async () => {
        const h = setup();
        const a = await h.provider.create();
        created.push({ provider: h.provider, ref: a.ref });
        const b = await h.provider.create();
        created.push({ provider: h.provider, ref: b.ref });

        expect(a.ref).not.toBe('');
        expect(a.ref).not.toBe(b.ref);
        expect(INSTANCE_STATES).toContain(a.state);
        expect(a.state).not.toBe('connected');

        const status = await h.provider.status(a.ref);
        expect(status.state).not.toBe('connected');
        expect(status.phone).toBeNull();
      },
      timeout,
    );

    it(
      'connect devolve QR em PNG e o qr fica disponível até conectar',
      async () => {
        const h = setup();
        const ref = await newInstance(h);
        const result = await h.provider.connect(ref);

        expect(result.state).toBe('awaiting_scan');
        expect(result.qr?.image).toMatch(PNG_DATA_URI);
        expect(result.pairingCode).toBeNull();
        expect((await h.provider.qr(ref))?.image).toMatch(PNG_DATA_URI);
        expect((await h.provider.status(ref)).state).toBe('awaiting_scan');
      },
      timeout,
    );

    it(
      'connect com phone devolve código de pareamento',
      async () => {
        const h = setup();
        const ref = await newInstance(h);
        const result = await h.provider.connect(ref, { phone: '+5511999990000' });

        expect(result.pairingCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      },
      timeout,
    );

    it(
      'connect com phone fora de E.164 dá invalid_phone',
      async () => {
        const h = setup();
        const ref = await newInstance(h);
        await expectProviderError(
          h.provider.connect(ref, { phone: '11999990000' }),
          'invalid_phone',
        );
      },
      timeout,
    );

    it(
      'depois da leitura: connected, com número em E.164 e sem QR',
      async () => {
        const h = setup();
        const ref = await onlineInstance(h);

        const status = await h.provider.status(ref);
        expect(status.state).toBe('connected');
        expect(status.phone).toMatch(E164);
        expect(await h.provider.qr(ref)).toBeNull();

        const again = await h.provider.connect(ref);
        expect(again).toEqual({ state: 'connected', qr: null, pairingCode: null });
      },
      timeout,
    );

    it(
      'send conectado devolve um providerMessageId novo por mensagem',
      async () => {
        const h = setup();
        const ref = await onlineInstance(h);

        const a = await h.provider.send(ref, text(h, 'contrato 1'));
        const b = await h.provider.send(ref, text(h, 'contrato 2'));

        expect(a.providerMessageId).not.toBe('');
        expect(a.providerMessageId).not.toBe(b.providerMessageId);
        expect(Number.isNaN(Date.parse(a.acceptedAt))).toBe(false);
        expect(a.acceptedAt.endsWith('Z')).toBe(true);
      },
      timeout,
    );

    it(
      'send fora de connected dá instance_disconnected',
      async () => {
        const h = setup();
        const ref = await newInstance(h);
        await expectProviderError(h.provider.send(ref, text(h, 'x')), 'instance_disconnected');

        await h.provider.connect(ref);
        await expectProviderError(h.provider.send(ref, text(h, 'x')), 'instance_disconnected');
      },
      timeout,
    );

    it(
      'send para número fora de E.164 dá invalid_phone',
      async () => {
        const h = setup();
        const ref = await onlineInstance(h);
        for (const phone of ['11999990000', '+55 11 99999-0000', '+0123456789', '']) {
          await expectProviderError(
            h.provider.send(ref, { to: { phone }, content: { type: 'text', text: 'x' } }),
            'invalid_phone',
          );
        }
      },
      timeout,
    );

    it(
      'send com conteúdo inválido dá validation_failed e não vaza o conteúdo no erro',
      async () => {
        const h = setup();
        const ref = await onlineInstance(h);
        await expectProviderError(
          h.provider.send(ref, { to: h.recipient, content: { type: 'text', text: '   ' } }),
          'validation_failed',
        );

        const segredo = 'http://conteudo-privado.example/arquivo.png';
        const error = await h.provider
          .send(ref, { to: h.recipient, content: { type: 'image', media: { url: segredo } } })
          .catch((reason: unknown) => reason);
        expect(isProviderError(error)).toBe(true);
        expect(String((error as Error).message)).not.toContain(segredo);
      },
      timeout,
    );

    it(
      'disconnect encerra a sessão, é idempotente e permite reconectar',
      async () => {
        const h = setup();
        const ref = await onlineInstance(h);

        await h.provider.disconnect(ref);
        await h.provider.disconnect(ref);
        expect(await h.provider.status(ref)).toEqual({ state: 'disconnected', phone: null });
        await expectProviderError(h.provider.send(ref, text(h, 'x')), 'instance_disconnected');

        const result = await h.provider.connect(ref);
        expect(result.state).toBe('awaiting_scan');
        expect(result.qr?.image).toMatch(PNG_DATA_URI);
      },
      timeout,
    );

    it(
      'delete apaga de vez e é idempotente',
      async () => {
        const h = setup();
        const ref = await onlineInstance(h);

        await h.provider.delete(ref);
        await h.provider.delete(ref);
        await expectProviderError(h.provider.status(ref), 'not_found');
        await expectProviderError(h.provider.connect(ref), 'not_found');
      },
      timeout,
    );

    // ---- Operações além do envio (F3-11, D-120). Na rodada real, cada uma é a prova no tenant
    // interno: a mensagem de teste chega, é editada e depois some para o destinatário.

    async function sentKey(h: ProviderContractHarness, ref: string): Promise<MessageKey> {
      const { providerMessageId } = await h.provider.send(ref, text(h, 'contrato F3-11'));
      return { chat: h.recipient, providerMessageId, fromMe: true };
    }

    it(
      'editText e deleteForEveryone de uma mensagem enviada pela instância',
      async () => {
        const h = setup();
        const ref = await onlineInstance(h);
        const key = await sentKey(h, ref);

        await expect(h.provider.editText(ref, key, 'contrato F3-11 (editada)')).resolves.toBe(
          undefined,
        );
        await expect(h.provider.deleteForEveryone(ref, key)).resolves.toBeUndefined();
      },
      timeout,
    );

    it(
      'editText recusa texto vazio e mensagem recebida; apagar a recebida exige grupo',
      async () => {
        const h = setup();
        const ref = await onlineInstance(h);
        const key = await sentKey(h, ref);

        await expectProviderError(h.provider.editText(ref, key, '   '), 'validation_failed');
        await expectProviderError(
          h.provider.editText(ref, { ...key, fromMe: false }, 'x'),
          'validation_failed',
        );
        await expectProviderError(
          h.provider.deleteForEveryone(ref, { ...key, fromMe: false }),
          'validation_failed',
        );
        await expectProviderError(h.provider.markRead(ref, []), 'validation_failed');
      },
      timeout,
    );

    it(
      'sendPresence mostra digitando e gravando, dentro do limite de duração',
      async () => {
        const h = setup();
        const ref = await onlineInstance(h);

        await h.provider.sendPresence(ref, h.recipient, { kind: 'typing', durationMs: 1_000 });
        await h.provider.sendPresence(ref, h.recipient, { kind: 'recording', durationMs: 1_000 });
        await expectProviderError(
          h.provider.sendPresence(ref, h.recipient, { kind: 'typing', durationMs: 120_000 }),
          'validation_failed',
        );
      },
      timeout,
    );

    it(
      'checkNumbers devolve um item por número, na ordem, e recusa fora de E.164',
      async () => {
        const h = setup();
        const ref = await onlineInstance(h);
        const phones = 'phone' in h.recipient ? [h.recipient.phone] : [];
        if (phones.length > 0) {
          const [result] = await h.provider.checkNumbers(ref, phones);
          expect(result?.phone).toBe(phones[0]);
          expect(result?.exists).toBe(true);
          expect(result?.whatsappPhone).toMatch(E164);
        }
        await expectProviderError(h.provider.checkNumbers(ref, ['11999990000']), 'invalid_phone');
        await expectProviderError(h.provider.checkNumbers(ref, []), 'validation_failed');
      },
      timeout,
    );

    it(
      'profilePicture devolve URL https ou null',
      async () => {
        const h = setup();
        const ref = await onlineInstance(h);
        const url = await h.provider.profilePicture(ref, h.recipient);
        if (url !== null) expect(url).toMatch(/^https:\/\//);
      },
      timeout,
    );

    it(
      'updateOptions aceita mudança parcial, mesmo desconectada',
      async () => {
        const h = setup();
        const ref = await newInstance(h);
        await h.provider.updateOptions(ref, {
          rejectCalls: true,
          rejectCallMessage: 'Não atendemos ligações por aqui.',
        });
        await h.provider.updateOptions(ref, { rejectCallMessage: null, autoRead: false });
        await expectProviderError(
          h.provider.updateOptions(ref, { rejectCallMessage: ' ' }),
          'validation_failed',
        );
      },
      timeout,
    );

    it(
      'operações de chat fora de connected dão instance_disconnected',
      async () => {
        const h = setup();
        const ref = await newInstance(h);
        const key: MessageKey = { chat: h.recipient, providerMessageId: 'x1', fromMe: true };
        await expectProviderError(h.provider.editText(ref, key, 'x'), 'instance_disconnected');
        await expectProviderError(h.provider.deleteForEveryone(ref, key), 'instance_disconnected');
        await expectProviderError(
          h.provider.sendPresence(ref, h.recipient, { kind: 'typing', durationMs: 1_000 }),
          'instance_disconnected',
        );
        await expectProviderError(
          h.provider.profilePicture(ref, h.recipient),
          'instance_disconnected',
        );
      },
      timeout,
    );

    it(
      'ref desconhecida dá not_found em toda operação, menos delete',
      async () => {
        const h = setup();
        const ref = 'ref_que_nao_existe';
        await expectProviderError(h.provider.status(ref), 'not_found');
        await expectProviderError(h.provider.connect(ref), 'not_found');
        await expectProviderError(h.provider.qr(ref), 'not_found');
        await expectProviderError(h.provider.send(ref, text(h, 'x')), 'not_found');
        await expectProviderError(h.provider.disconnect(ref), 'not_found');
        const key: MessageKey = { chat: h.recipient, providerMessageId: 'x1', fromMe: true };
        await expectProviderError(h.provider.editText(ref, key, 'x'), 'not_found');
        await expectProviderError(h.provider.deleteForEveryone(ref, key), 'not_found');
        await expectProviderError(h.provider.markRead(ref, [key]), 'not_found');
        await expectProviderError(
          h.provider.sendPresence(ref, h.recipient, { kind: 'typing', durationMs: 1_000 }),
          'not_found',
        );
        await expectProviderError(h.provider.checkNumbers(ref, ['+5511999990000']), 'not_found');
        await expectProviderError(h.provider.profilePicture(ref, h.recipient), 'not_found');
        await expectProviderError(h.provider.updateOptions(ref, { autoRead: true }), 'not_found');
        await expect(h.provider.delete(ref)).resolves.toBeUndefined();
      },
      timeout,
    );
  });
}
