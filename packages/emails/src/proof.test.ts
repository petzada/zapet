// Rodada real: manda todos os quadros pelo MillionSend para uma caixa de teste, para conferir nos
// clientes de e-mail (Gmail, Outlook, Apple Mail; claro, escuro e celular). Pulada sem as variáveis
// (o CI nunca tem a chave: D-109). Manual, com a chave só no ambiente de quem roda:
//
//   MILLIONSEND_API_KEY=ms_...  EMAIL_FROM='Zapet <avisos@zapet.dev>'  \
//   EMAIL_APP_URL=https://app.zapet.dev  EMAILS_PROOF_TO=<caixa de teste>  \
//   [EMAIL_REPLY_TO=...] [EMAIL_MASCOT_URL=https://.../comemorando.png] [MILLIONSEND_API_URL=...] \
//   pnpm --filter @zapet/emails test proof
//
// `EMAILS_PROOF_TO` é uma caixa da equipe: fica só no ambiente, nunca no repositório.
import { describe, expect, it } from 'vitest';
import { emailConfigFromEnv } from './config.js';
import { millionSendFromEnv } from './millionsend.js';
import { renderAllSamples } from './samples.js';

const env = process.env;
const to = env.EMAILS_PROOF_TO?.trim();
const ready = Boolean(env.MILLIONSEND_API_KEY?.trim() && env.EMAIL_FROM && env.EMAIL_APP_URL && to);

describe('rodada real do MillionSend', () => {
  it.skipIf(!ready)(
    'manda os 14 quadros para a caixa de teste',
    async () => {
      const config = emailConfigFromEnv(env);
      const sender = millionSendFromEnv(env);
      if (!config || !sender || !to) throw new Error('configuração incompleta');
      const run = new Date().toISOString().slice(0, 16);
      const ids: string[] = [];
      for (const { id, kind, email } of renderAllSamples(config)) {
        const sent = await sender.send({
          from: config.from,
          to,
          subject: `[prova F6-01 ${id}] ${email.subject}`,
          html: email.html,
          text: email.text,
          tags: [
            { name: 'kind', value: kind },
            { name: 'proof', value: 'f6-01' },
          ],
          idempotencyKey: `zapet-proof-f6-01-${id}-${run}`,
          ...(config.replyTo ? { replyTo: config.replyTo } : {}),
        });
        ids.push(sent.id);
      }
      expect(ids).toHaveLength(14);
    },
    120_000,
  );

  it.skipIf(ready)(
    'fica pulada sem MILLIONSEND_API_KEY, EMAIL_FROM, EMAIL_APP_URL e EMAILS_PROOF_TO',
    () => {
      expect(ready).toBe(false);
    },
  );
});
