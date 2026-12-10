# MillionSend: referência para e-mail transacional do Zapet

Pesquisa de 2026-12-10. Fontes: site, docs e termos oficiais, lidos diretamente. Quando algo **não foi encontrado**, isso está dito explicitamente.

Fontes principais:
- Site e preços: https://millionsend.com (tem versão "Português (BR)")
- Docs: https://docs.millionsend.com (índice em /llms.txt, tudo em /llms-full.txt, OpenAPI em /openapi.json; qualquer página também em `.md`)
- API reference: https://docs.millionsend.com/api-reference.md
- POST /emails: https://docs.millionsend.com/api-reference/endpoints/emails/post.md
- Domínios: https://docs.millionsend.com/concepts/domains.md
- Webhooks: https://docs.millionsend.com/concepts/webhooks.md
- Supressões: https://docs.millionsend.com/concepts/suppressions.md
- SMTP: https://docs.millionsend.com/smtp.md
- Billing/planos: https://docs.millionsend.com/billing.md
- SDKs: https://docs.millionsend.com/sdks.md
- Templates: https://docs.millionsend.com/concepts/templates.md
- Termos: https://millionsend.com/terms ; Privacidade: https://millionsend.com/privacy
- GitHub: https://github.com/MillionSend/millionsend

`millionsend.com.br` **não existe** (o DNS não resolve).

---

## 1. O que é

- **Existe, e o site oficial é https://millionsend.com.** A API fica em `https://api.millionsend.com` e o painel em https://app.millionsend.com.
- **Empresa:** CODARI GLOBAL, LLC, uma LLC de Wyoming (EUA) com nome comercial MillionSend. O endereço é 7345 W Sand Lake Rd Ste 210, Office 4592, Orlando, FL, EUA. Os termos seguem a lei de Wyoming (fonte: /terms e /privacy, seção 18).
- **Produto:** plataforma de e-mail **open source (AGPL-3.0)** e **compatível com a API do Resend**. Pode ser usada como cloud ou self-hosted sobre o seu próprio AWS SES. Os SDKs são MIT. O envio é feito por **AWS SES**.
- **Foco:** cobre os dois tipos, transacional (`POST /emails`, SMTP) e marketing (broadcasts, contatos, segmentos, tópicos, unsubscribe RFC 8058). O site diz que não separa "Marketing" de "Transacional". Mesmo assim, a fila do transacional tem **prioridade** sobre a de broadcasts, e o transacional "nunca fica atrás de um broadcast" (docs, seção de broadcasts e domínios).
- **Maturidade:** 311 estrelas, 33 forks e cerca de 1.597 commits no GitHub. A página de releases do GitHub está vazia. Os termos foram atualizados em 18/10/2026 e o rodapé diz "© 2026", então é um produto **recente**.
- Os termos afirmam que o MillionSend não tem afiliação com o Resend (Plus Five Five, Inc.).

## 2. API de envio transacional: existe e está documentada

- **Base URL:** `https://api.millionsend.com`
- **Auth:** `Authorization: Bearer ms_...`. As chaves podem ser `full_access` ou `sending_access`. Uma chave de envio só acessa `/emails*`, e mesmo ali não pode ler os e-mails (o GET exige full access). Também dá para restringir a chave a **um domínio**.
- **Rota:** `POST /emails`, com `Content-Type: application/json` (qualquer outro tipo devolve 415). Há ainda `POST /emails/batch`, `GET /emails/{id}`, `PATCH /emails/{id}` (reagendar) e `POST /emails/{id}/cancel`.
- **Campos do corpo** (do OpenAPI):
  - `from` (obrigatório): `"Nome <user@dominio>"`, e o domínio precisa estar verificado.
  - `to` (obrigatório): string ou lista de até 50.
  - `subject` (obrigatório): 1 a 998 caracteres.
  - `html` e/ou `text`: pelo menos um dos dois.
  - `cc`, `bcc`, `reply_to`: string ou lista de até 50.
  - `headers`: objeto string→string. Cabeçalhos de transporte são rejeitados.
  - `tags`: `[{name, value}]`. Nomes que começam com `millionsend_` são reservados.
  - `attachments`: `{filename, content (base64), content_type, content_id}`. Um `path` remoto é rejeitado com 422.
  - `scheduled_at`: ISO 8601 com offset, ou expressão relativa como "in 2 hours". No máximo 30 dias à frente.
  - `topic_id`: opcional, para envios de marketing por tópico.
  - `template`: **não suportado**. Qualquer valor devolve 422.
- **Resposta 200:** `{ "id": "<uuid>" }`. Quando o limite de domínio novo segura o e-mail, vem também `warning` (`code: "new_domain_limit"`, `sends_after`).
- **Erros:** formato do Resend, `{statusCode, name, message}`. Os códigos documentados são 403 (chave restrita), 409 (conflito de idempotência), 422 (validação, incluindo `all_recipients_suppressed`) e 429 (quota ou rate limit, sempre com `Retry-After`).
- **Limites de taxa:** "An API key makes up to 600 requests a minute by default and a team 3,000" (api-reference, seção Errors).
- **Tamanho:** anexos somam até **10 MiB** por e-mail, e a mensagem inteira precisa caber nos 40 MB do SES. Arquivos executáveis são recusados. Pelo SMTP o limite é 25 MiB por mensagem.
- **SDK:** `npm install millionsend` (`import { MillionSend } from "millionsend"`, "Node 18+"). Há SDKs oficiais em 9 linguagens. O SDK oficial `resend` também funciona: basta apontar o base URL (`RESEND_BASE_URL`). Existem ainda um servidor MCP e uma CLI.

## 3. SMTP

Disponível na cloud (https://docs.millionsend.com/smtp.md):
- Host `smtp.millionsend.com`, porta `587`, com STARTTLS obrigatório. Não há porta 465.
- Usuário `millionsend`; a senha é uma API key `ms_`.
- Limites: 25 MiB por mensagem, 10 MiB de anexos, 50 destinatários e 3.000 mensagens/min por time. O relay só repassa os cabeçalhos `In-Reply-To` e `References`. Cabeçalhos customizados exigem a API HTTP.

## 4. Verificação de domínio

(https://docs.millionsend.com/concepts/domains.md)
- **DKIM:** um único TXT em `millionsend._domainkey`. É BYODKIM com RSA-2048 gerado por domínio, e a chave privada vai para o SES sem ficar armazenada.
- **SPF / MAIL FROM (domínio de retorno):** registros MX e TXT (SPF) num subdomínio de bounce. O campo `custom_return_path` tem padrão `"send"`, o que para o Zapet daria `send.zapet.com.br` (inferência a partir do OpenAPI de `POST /domains`). Só as linhas DKIM e SPF bloqueiam o envio.
- **DMARC:** é verificado e exibido, inclusive quando herdado do domínio pai (RFC 7489), mas **não bloqueia** o envio.
- **Região SES:** escolhida por domínio e fixa. O enum do OpenAPI lista `us-east-1`, `eu-west-1`, `sa-east-1` e `ap-northeast-1`. A cloud oferece "as regiões disponíveis no momento", então não ficou confirmado se `sa-east-1` está aberta na cloud hoje.
- Um domínio não verificado em 72 horas é apagado. A cloud aceita até 10 domínios por hora.
- **Limite de domínio novo:** conta a idade do domínio registrado. Menos de 24 horas: 100/dia. De 1 a 7 dias: 300/dia. De 7 a 30 dias: 2.000/dia. Acima de 30 dias vale só o limite do plano. Como `zapet.com.br` provavelmente tem mais de 30 dias, esse limite não deve se aplicar (confirmar a idade do domínio). O excesso não é recusado: fica em espera e sai depois de 00:00 UTC.
- Rastreamento de abertura e clique é configurado por domínio. Atrás do Cloudflare, o CNAME de tracking precisa ficar "DNS only".

## 5. Webhooks e supressão

(https://docs.millionsend.com/concepts/webhooks.md e /concepts/suppressions.md)
- **Eventos:** `email.scheduled`, `email.sent`, `email.delivered`, `email.delivery_delayed`, `email.bounced` (com `bounce.type` Permanent, Transient ou Undetermined), `email.complained`, `email.failed`, `email.suppressed`, `email.opened`, `email.clicked`, `email.prefetched` (opt-in), `email.received`. Há também eventos de time (`deliverability.warning/paused`, `quota.*`) e de contato/supressão.
- **Assinatura:** padrão Standard Webhooks (o mesmo do Svix e do Resend), com os cabeçalhos `webhook-id`, `webhook-timestamp` e `webhook-signature: v1,<base64 HMAC-SHA256>` e segredo `whsec_...`. Os mesmos valores também chegam como `svix-*`. O conteúdo assinado é `{id}.{timestamp}.{raw body}`. Há rotação de segredo e log de entregas por endpoint.
- **Supressão automática:** hard bounce e reclamação entram sozinhos na lista, e também é possível adicionar manualmente pela API (`/suppressions`). No transacional (sem `topic_id`), destinatários suprimidos por bounce, reclamação ou entrada manual são retirados. Se todos os `to` estiverem suprimidos, a API devolve `422 all_recipients_suppressed`. **Um unsubscribe de marketing não bloqueia o transacional**: o usuário continua recebendo reset de senha, recibos etc.
- Proteções da conta: a conta é pausada se a taxa de hard bounce ou de reclamação passar de um limite.

## 6. Templates, agendamento, idempotência

- **Templates:** existem (`/templates`), mas são **para broadcasts**. Em `POST /emails`, o campo `template` devolve 422. O e-mail transacional precisa receber `html`/`text` prontos, então o Zapet renderiza no próprio Worker.
- **Agendamento:** `scheduled_at` em até 30 dias, com reagendamento (`PATCH`) e cancelamento.
- **Idempotência:** o cabeçalho `Idempotency-Key` é aceito em `POST /emails` e em `/emails/batch`. A mesma chave com o mesmo payload devolve a resposta original; com payload diferente, devolve 409. Um envio recusado não "consome" a chave. **Não encontrei a janela de retenção da chave.**

## 7. Preços (cloud, USD; https://millionsend.com e /billing.md)

| Plano | Preço/mês | Incluído | Excedente / 1.000 |
|---|---|---|---|
| Free | $0 | 100/dia (até +50% de tolerância, depois o excesso espera para o dia seguinte) | — |
| Starter | $9 | 1.500/dia | — |
| Pro 100K | $20 | 100.000/mês | $0,30 |
| Pro 200K | $35 | 200.000/mês | $0,30 |
| Scale 500K / 1M / 1,5M / 2,5M | $75 / $140 / $200 / $330 | idem | $0,25 a $0,16 |

- O plano Free permite 3 domínios e 1.000 contatos; o Starter, 10 domínios. No Free, envios para provedores que reportam reclamação ficam limitados a 10 de imediato e depois 10 por hora (Gmail e iCloud não contam).
- Excedente nos planos Pro e Scale: ligado por padrão, com teto rígido de 5 vezes o volume incluído.
- O pagamento é por Stripe, e **não há volume mínimo nem contrato de fidelidade** mencionados.
- **Self-host:** a plataforma não cobra nada; você paga ao AWS SES (US$ 0,10 por 1.000).

## 8. Política de uso e reputação

- Termos, seção 4 (Acceptable use): enviar só com consentimento ou relação existente, sem listas compradas, respeitando a LGPD e outras leis, sem phishing e sem burlar limites. O MillionSend pode suspender o envio e faz triagem automática de conteúdo contra phishing e malware (TypeSafe). Times novos ("New tier") podem ter mensagens retidas para revisão quando têm links suspeitos.
- A documentação classifica como transacional todo e-mail que não é broadcast nem envio por tópico e que não traz link visível de unsubscribe.
- **IP dedicado: não encontrei nenhuma menção** nas docs nem no site. O envio usa a infraestrutura SES da cloud.
- Também não encontrei SLA de disponibilidade.

## 9. Cloudflare Workers

- **A documentação não cita Workers como ambiente suportado**, e o SDK Node diz "Node 18+".
- Mesmo assim, a API é REST/JSON comum, com `Bearer` e sem dependência de SMTP, então um `fetch` direto do Worker deve funcionar. Isto é inferência, não teste. Exemplo:
  ```ts
  await fetch("https://api.millionsend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${env.MILLIONSEND_API_KEY}`,
               "Content-Type": "application/json",
               "Idempotency-Key": idemKey },
    body: JSON.stringify({ from: "Zapet <avisos@zapet.com.br>", to, subject, html, text }),
  });
  ```
- No Worker, use a **API HTTP, não o SMTP**.
- Recomendação: usar chave `sending_access` restrita ao domínio `zapet.com.br`. Para link mágico, desligar o rastreamento de clique no domínio, já que a docs descreve reescrita de links e detecção de prefetch.

## Riscos e observações

- O produto é novo e a empresa é uma LLC pequena dos EUA, sem SLA nem IP dedicado documentados.
- O dado é processado nos EUA ou na região SES escolhida. A política de privacidade menciona seções para EU/UK e Brasil.
- Como a API é compatível com o Resend, dá para trocar de fornecedor depois mudando só o base URL e a chave.
