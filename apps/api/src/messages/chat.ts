// `chat` da resposta do envio (D-19, D-93.2): `chat_id` opaco e estável, o mesmo que o sandbox
// põe nos eventos `message.sent` e `message.received` do mesmo contato. A derivação tem uma
// fonte só, `phoneChatId` do `SandboxEngine`; o teste de rota confere que os dois lados batem.
// Na produção, a unificação LID + telefone chega com a F3-03 por esta mesma função.
import type { Chat } from '@zapet/contracts';
import { phoneChatId } from '../sandbox/engine.js';

export async function userChat(
  instanceId: string,
  phone: string,
  name: string | null = null,
): Promise<Chat> {
  return { chat_id: await phoneChatId(instanceId, phone), type: 'user', phone, name };
}
