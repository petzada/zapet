// Envio para o Telegram (Bot API `sendMessage`). Token e chat id só dos secrets do Worker
// (#88, D-110). A URL leva o token: nunca vai para log nem para mensagem de erro.

export const TELEGRAM_API = 'https://api.telegram.org';

/** Tempo máximo de uma chamada ao Telegram. */
export const TELEGRAM_TIMEOUT_MS = 10_000;

export interface TelegramConfig {
  readonly botToken: string;
  readonly chatId: string;
}

export type SendResult = { readonly ok: true } | { readonly ok: false; readonly status: number };

export async function sendTelegram(
  fetcher: typeof fetch,
  config: TelegramConfig,
  text: string,
): Promise<SendResult> {
  try {
    const response = await fetcher(`${TELEGRAM_API}/bot${config.botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: config.chatId,
        text,
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(TELEGRAM_TIMEOUT_MS),
    });
    // Consome o corpo para liberar a conexão; o conteúdo não interessa.
    await response.arrayBuffer().catch(() => undefined);
    return response.ok ? { ok: true } : { ok: false, status: response.status };
  } catch {
    // Rede ou timeout. Status 0 marca "sem resposta".
    return { ok: false, status: 0 };
  }
}
