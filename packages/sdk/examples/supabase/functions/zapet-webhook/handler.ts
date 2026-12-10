// Lógica da função, separada do `Deno.serve` para rodar também no teste local
// (examples/supabase/run-local.ts).
import { type WebhookEvent, Zapet, ZapetWebhookVerificationError } from 'zapet';

// Lê ZAPET_API_KEY e ZAPET_WEBHOOK_SECRET (e ZAPET_BASE_URL, se houver) dos secrets da função.
const zapet = new Zapet();

export async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') return new Response('Use POST', { status: 405 });

  let event: WebhookEvent;
  try {
    // Lê o corpo cru e confere `Zapet-Signature`. Não chame req.json() antes.
    event = await zapet.webhooks.verify(req);
  } catch (error) {
    if (error instanceof ZapetWebhookVerificationError) {
      return new Response(`Assinatura inválida: ${error.reason}`, { status: 400 });
    }
    throw error;
  }

  // Entrega at-least-once e sem ordem: deduplique pelo event.id no seu banco (D-93.6).
  switch (event.type) {
    case 'message.received': {
      const chat = event.data.chat as { chat_id: string } | undefined;
      if (chat && !event.from_me) {
        // Responde pela mesma instância. O SDK repete sozinho em 429/5xx com a mesma
        // Idempotency-Key; usar o id do evento como key evita resposta dupla se o Zapet
        // reenviar o evento.
        await zapet.messages.send(
          event.instance_id,
          { to: chat.chat_id, text: 'Recebi sua mensagem! Já te respondo.' },
          { idempotencyKey: `reply_${event.id}` },
        );
      }
      break;
    }
    case 'instance.disconnected':
      // Avise a equipe para reconectar o WhatsApp.
      break;
    default:
      // Tipos novos podem chegar dentro da v1 (D-48): ignore sem erro.
      break;
  }

  // Responda 2xx em até 8 s; qualquer outra resposta gera nova tentativa (D-93.17).
  return new Response('ok', { status: 200 });
}
