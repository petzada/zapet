// Números mágicos do sandbox (D-93.10): o final do número de destino escolhe o desfecho do
// envio, para o vibecoder testar o tratamento de erro sem número de verdade. Esta tabela é a
// fonte do texto que vai para o `llms.txt` e para a doc (F5); o comportamento sai daqui.
//
// | Final  | O que acontece                                                        |
// |--------|-----------------------------------------------------------------------|
// | `0400` | `422 invalid_phone`: o número não tem WhatsApp.                       |
// | `0409` | `409 instance_disconnected`: simula a instância desconectada.         |
// | `0429` | `429 rate_limited` com `Retry-After`.                                 |
// | `0500` | Envio aceito (`queued`), depois o evento `message.failed` (assíncrono). |
//
// Qualquer outro final: envio aceito, `message.sent` na hora e `message.status` com
// `delivered` e depois `read`.

/** Segundos do `Retry-After` do final `0429`. Constante no código (D-110). */
export const MAGIC_RATE_LIMIT_RETRY_AFTER = 1;

export type MagicOutcome = 'no_whatsapp' | 'disconnected' | 'rate_limited' | 'async_failure';

export interface MagicNumber {
  /** Últimos 4 dígitos do número de destino. */
  readonly ending: string;
  readonly outcome: MagicOutcome;
  /** Resposta (erro) ou evento que o final provoca. */
  readonly result: string;
  /** Explicação em pt-BR, pronta para a doc e o `llms.txt`. */
  readonly description: string;
}

export const SANDBOX_MAGIC_NUMBERS: readonly MagicNumber[] = [
  {
    ending: '0400',
    outcome: 'no_whatsapp',
    result: '422 invalid_phone',
    description: 'O número não tem WhatsApp: o envio é recusado na hora.',
  },
  {
    ending: '0409',
    outcome: 'disconnected',
    result: '409 instance_disconnected',
    description: 'Simula a instância desconectada: o envio é recusado na hora.',
  },
  {
    ending: '0429',
    outcome: 'rate_limited',
    result: '429 rate_limited',
    description: `Simula o limite de envio: o envio é recusado com Retry-After de ${MAGIC_RATE_LIMIT_RETRY_AFTER} s.`,
  },
  {
    ending: '0500',
    outcome: 'async_failure',
    result: 'message.failed',
    description:
      'Falha assíncrona: o envio é aceito como queued e, logo depois, chega o evento message.failed.',
  },
];

/** Desfecho mágico de um número E.164, ou `null` se o final não for mágico. */
export function magicOutcome(phone: string): MagicOutcome | null {
  const ending = phone.slice(-4);
  return SANDBOX_MAGIC_NUMBERS.find((magic) => magic.ending === ending)?.outcome ?? null;
}
