// `chat` da resposta do envio (D-19, D-93.2): `chat_id` opaco e estável, o mesmo que o sandbox
// põe nos eventos `message.sent` e `message.received` do mesmo contato. A derivação é a do
// `SandboxEngine` (SHA-256 de instância + `phone:<E.164>`); o teste de rota confere que os dois
// lados batem. Na produção, a unificação LID + telefone chega com a F3-03 por esta mesma função.
import type { Chat } from '@zapet/contracts';

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** `chat_id` do contato `phone` (E.164) na instância `instanceId` (uuid interno). */
export async function chatIdFor(instanceId: string, phone: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${instanceId}:phone:${phone}`),
  );
  let out = '';
  for (const byte of new Uint8Array(digest).slice(0, 22)) out += ALPHABET[byte % 62];
  return `chat_${out}`;
}

export async function userChat(
  instanceId: string,
  phone: string,
  name: string | null = null,
): Promise<Chat> {
  return { chat_id: await chatIdFor(instanceId, phone), type: 'user', phone, name };
}
