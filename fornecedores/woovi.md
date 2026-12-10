# Woovi (OpenPix): referência para o Zapet

Pesquisa feita em 2026-12-10. As fontes são:

- o site https://developers.woovi.com;
- o repositório da documentação, https://github.com/woovibr/woovi-developers (branch `main`, arquivos em `docs/...`);
- o OpenAPI oficial em https://api.woovi.com/api/openapi.json, que é a fonte da página `/api` (veja o `docusaurus.config.js` do repositório);
- a página de preços, https://woovi.com/pricing/.

A página `/api` do site só carrega por JavaScript. Por isso as rotas e os campos abaixo foram lidos direto do `openapi.json`.

Convenção das citações:
- **[OAS]** é o `https://api.woovi.com/api/openapi.json`.
- **[DOC:x]** é `https://developers.woovi.com/docs/x`. Quando a URL do site não foi confirmada, cito o caminho no GitHub (`gh:docs/...`).

Legenda: **SUPORTADO**, **NÃO SUPORTADO**, **NÃO DOCUMENTADO**.

---

## 1. Autenticação, base URL, sandbox e SDK Node

| Item | Status | Detalhe | Fonte |
|---|---|---|---|
| Autenticação | SUPORTADO | O header é `Authorization: <AppID>`, com o valor bruto e **sem** `Bearer`. O AppID é criado em `Api/Plugins > Nova API/Plugin` e exige 2FA. Um AppID inválido retorna HTTP 401 com `{"errors":[{"message":"appID inválido"}]}`. | [DOC:apis/api-getting-started] |
| Escopos | SUPORTADO | O OAS lista escopos por AppID, por exemplo `CHARGE_POST`, `CHARGE_REFUND_POST`, `SUBSCRIPTION_POST`, `SUBSCRIPTION_CANCEL_PUT`, `SUBSCRIPTION_VALUE_PUT`, `SUBSCRIPTION_INSTALLMENT_COBR_POST`, `SUBSCRIPTION_INSTALLMENT_COBR_RETRY_POST`, `REFUND_POST` e `WEBHOOK_POST`. | [OAS] `components.securitySchemes.AppID` |
| Base URL | SUPORTADO | Produção: `https://api.woovi.com`. Sandbox: `https://api.woovi-sandbox.com`. O domínio `api.openpix.com.br` também responde, segundo a página de chaves públicas. | [OAS] `servers`; [DOC:webhook/seguranca/webhook-public-keys] |
| Sandbox | SUPORTADO | Exige cadastro separado em https://app.woovi-sandbox.com/, porque os dados de produção não valem lá. Para o Pix Automático no sandbox: crie a assinatura, use "Simular assinatura" (emite `PIX_AUTOMATIC_APPROVED`) e depois "Simular pagamento" da parcela (emite `PIX_AUTOMATIC_COBR_COMPLETED`), na página `/home/subscription/tab/pixAutomatic/installments/list`. O sandbox tem chave pública de webhook própria. | gh:docs/test-environment/test-environment.md; [DOC:test-environment/pix-automatic-in-sandbox]; gh:docs/webhook/seguranca/webhook-sandbox-public-key.md |
| SDK Node | SUPORTADO, com limitações | Pacote `npm install @woovi/node-sdk`, criado com `createClient({appId})`. Recursos: `account`, `cashback`, `charge`, `chargeRefund`, `customer`, `partner`, `pixQrCode`, `refund`, `subAccount`, `subscription`, `transactions`, `transfer`, `webhook`. O `webhook.handler` só documenta `onChargeCompleted` e `onChargeExpired`. **Para usar o sandbox, a doc manda editar a constante `API_BASE_URL` dentro do código do SDK.** A doc do SDK **não documenta** métodos para installments, COBR, cancelamento, troca de valor ou eventos `PIX_AUTOMATIC_*`. | [DOC:sdk/node/sdk-node-usage]; gh:docs/sdk/node/how-to-configure-for-sandbox.md; gh:docs/sdk/node/resources.md |

---

## 2. Pix Automático

### 2.1 Existe na API?
**SUPORTADO.** O Pix Automático usa a mesma rota de assinatura com `type: "PIX_RECURRING"` e o objeto `pixRecurringOptions` ([DOC:pix-automatic/pix-automatic-how-to-create]; [OAS] `SubscriptionPayload`).

### 2.2 Rotas ([OAS]; [DOC:pix-automatic/pix-api-routes]; [DOC:pix-automatic/pix-automatic-cobr-manual])
| Método | Rota | Uso |
|---|---|---|
| POST | `/api/v1/subscriptions` | Cria a assinatura ou o mandato |
| GET | `/api/v1/subscriptions/{id}` | Consulta. O status do mandato fica em `pixRecurring.status` |
| GET | `/api/v1/subscriptions` | Lista, com paginação `skip` e `limit` |
| GET | `/api/v1/subscriptions/{id}/installments` | Lista as parcelas |
| GET | `/api/v1/installments/{id}` | Consulta uma parcela, que traz o objeto `cobr` |
| POST | `/api/v1/installments/{id}/cobr` | Cria a COBR manualmente, com body opcional `{"value": <centavos>}` |
| POST | `/api/v1/installments/{id}/cobr/retry` | Retentativa manual, com body opcional `{"value": ...}` |
| PUT | `/api/v1/subscriptions/{id}/value` | Muda o valor das próximas parcelas. O `id` pode ser o globalID ou o correlationID. Só funciona se a assinatura foi criada com `minimumValue` |
| PUT | `/api/v1/subscriptions/{id}/cancel` | Cancela a assinatura |

> ⚠️ **Inconsistência na doc.** A página gerada por IA [DOC:woovi-prompts/pix-automatico] é diferente da doc principal e do OAS em três pontos:
> - usa `DELETE /api/v1/subscriptions/{id}` para cancelar;
> - usa o campo `interval` (`YEARLY`);
> - cita os eventos `OPENPIX:SUBSCRIPTION_CREATED`, `OPENPIX:SUBSCRIPTION_AUTHORIZED`, `OPENPIX:SUBSCRIPTION_REJECTED` e `OPENPIX:SUBSCRIPTION_CANCELLED`.
>
> **Nenhum desses aparece no OAS**, nem no `WebhookEventEnum`. Considere a página de prompts não confiável e siga o OAS e as páginas `pix-automatic/*`.

### 2.3 Campos de criação ([DOC:pix-automatic/pix-automatic-how-to-create]; [OAS] `SubscriptionPayload`)
- **Obrigatórios no OAS:** `customer`, `value` (em centavos), `correlationID` e `type`.
- **`customer`:** a doc diz que o endereço é obrigatório no Pix Automático. O campo é idempotente por cliente.
- **`dayGenerateCharge`:** aceita um número de 1 a 31 (padrão 5) **ou** uma data ISO 8601 completa, que vira a data de início. O dia dessa data passa a ser o dia fixo das cobranças seguintes. Se o dia não existir no mês (por exemplo, 31), vale o último dia do mês ([DOC:pix-automatic/pix-automatic-state-machine]).
- **`dayDue`:** número de dias até a cobrança expirar. No OAS, `minimum: 3` e `default: 7`.
- **`comment`:** é o texto do contrato do mandato e deve ter **menos de 30 caracteres**. O pagador vê no app do banco a razão social ou o nome fantasia do CNPJ da conta, e não o `comment`.
- **`frequency`:** no Pix Automático aceita `WEEKLY`, `MONTHLY`, `QUARTERLY`, `SEMIANNUALLY` e `ANNUALLY`. **`BIMONTHLY` não é aceito.**
- **`pixRecurringOptions`:**
  - `journey`: `PAYMENT_ON_APPROVAL`, `ONLY_RECURRENCY` ou `PUSH_NOTIFICATION`;
  - `retryPolicy`: `NON_PERMITED` ou `THREE_RETRIES_7_DAYS`;
  - `minimumValue`: opcional;
  - `debitParty`: só na jornada 1;
  - `splits`: exige habilitação pelo suporte.
- **Resposta:** traz `subscription.pixRecurring.{recurrencyId, emv, journey, status}`, mais `paymentLinkUrl` e `globalID`.

### 2.4 Jornadas ([DOC:pix-automatic/pix-automatic-what-is-it]; [DOC:pix-automatic/pix-automatic-how-to-choose-journey]; [OAS])
| Jornada BC | Enum | Status | Como o pagador autoriza | 1ª cobrança |
|---|---|---|---|---|
| 1. Push | `PUSH_NOTIFICATION` | SUPORTADO, mas **precisa de habilitação pelo suporte** | Não tem QR. A Woovi envia a solicitação ao banco informado em `debitParty` (`psp.id` = ISPB de 8 caracteres, `account.account`, `account.branch`). Não há `paymentLinkUrl` nem e-mail. Sem a habilitação, funciona como a jornada 2. | Pelo menos **3 dias** depois da criação. O pagador pode responder até **9h (horário de Brasília) de dois dias antes** da 1ª cobrança, com limite de 30 dias. Depois disso a recorrência vira `EXPIRED`. A conta do pagador precisa ser de **outro banco**. |
| 2. QR, só autorização | `ONLY_RECURRENCY` | SUPORTADO | O pagador lê o QR (`emv`) ou abre o `paymentLinkUrl` | **Data de início pelo menos 3 dias depois de hoje**; abaixo disso a criação é rejeitada. Nenhuma cobrança acontece na criação. |
| 3. QR com pagamento | `PAYMENT_ON_APPROVAL` | SUPORTADO (é a recomendada pela Woovi) | O mesmo QR autoriza o mandato e paga a 1ª parcela | **`dayGenerateCharge` tem de ser o dia atual.** O pagador não consegue recusar o pagamento e aceitar só a recorrência. |
| 4. Pagamento + oferta de recorrência | (nenhum) | **NÃO SUPORTADO na API** | A jornada é descrita em "O que é", mas não existe no enum `journey` do OAS | (não se aplica) |

**Cuidado na jornada 3.** `PIX_AUTOMATIC_COBR_COMPLETED` e `PIX_AUTOMATIC_APPROVED` chegam de forma independente e em qualquer ordem. Pode acontecer de a 1ª parcela ser paga e a autorização ser recusada (`PIX_AUTOMATIC_REJECTED`). Só considere a assinatura ativa depois de receber `PIX_AUTOMATIC_APPROVED` ([DOC:pix-automatic/pix-automatic-how-to-choose-journey]).

### 2.5 Valor fixo, valor variável e teto
- **Valor fixo:** é o padrão, usando `value`. Em mandato de valor fixo, a doc diz que **só dá para mudar o valor de assinaturas criadas com `minimumValue`** ([DOC:pix-automatic/pix-automatic-dynamic-value]).
- **Valor variável:** envie `pixRecurringOptions.minimumValue`. Ele vai para o BC como `valorMinimoRecebedor` e é o **piso do valor máximo que o pagador pode definir** ao aprovar. Não é o menor valor que você pode cobrar.
  - A Woovi recomenda usar como `minimumValue` o maior valor que você espera cobrar.
  - Cobrança acima do teto do pagador é rejeitada com o código `AM02`.
  - Cobrança de valor diferente do fixado no mandato é rejeitada com `AM09` ([DOC:pix-automatic/pix-api-errors]).
- **Teto definido pelo pagador:** sim, ele define no app do banco e esse teto não pode ser menor que `minimumValue`. A API **não documenta** como você consulta o teto escolhido.

### 2.6 Periodicidade
SUPORTADO: `WEEKLY`, `MONTHLY`, `QUARTERLY`, `SEMIANNUALLY` e `ANNUALLY` ([OAS]).

### 2.7 Data da 1ª cobrança: dá para ser D+7?
**SUPORTADO pela jornada 2 (`ONLY_RECURRENCY`).** Envie `dayGenerateCharge` como uma data ISO 8601 de D+7. A Woovi exige no mínimo 3 dias. A doc tem uma seção específica, "Início no mês seguinte", que recomenda a jornada 2 com data ISO quando a cobrança começa depois ([DOC:pix-automatic/pix-automatic-how-to-create]).

A jornada 1 também serve (mínimo de 3 dias). A jornada 3 **não serve**, porque cobra no D0.

### 2.8 Antecedência do agendamento (regra do BC)
- A doc da Woovi diz o seguinte: "Segundo a documentação do banco central, as cobranças recorrentes podem ser feitas de 2 a 10 dias antes da data da cobrança". A Woovi cria a COBR automaticamente **4 dias antes** da data. Se você quiser criar manualmente, tem **de 5 a 10 dias antes** para isso ([DOC:pix-automatic/pix-automatic-cobr-manual]; [DOC:pix-automatic/webhooks/pix-automatic-flow]).
- Códigos de erro ligados a isso ([DOC:pix-automatic/pix-api-errors]):
  - `FCD1`: agendamento com mais de 10 dias de antecedência;
  - `FCD2`: agendamento com menos de 2 dias;
  - `MSUC`: recorrência não confirmada pelo pagador (status diferente de `CFDB`);
  - `DTED`: data de vencimento incompatível com a periodicidade.

### 2.9 Retentativas
- **`retryPolicy`:**
  - `NON_PERMITED`: sem retentativa;
  - `THREE_RETRIES_7_DAYS`: até 3 novas tentativas em 7 dias. A 1ª é no dia seguinte à data da cobrança, a 2ª no meio do caminho até a expiração e a 3ª na data de expiração.
- Se todas falharem, **a assinatura é cancelada** ([DOC:pix-automatic/pix-automatic-what-is-it]; [DOC:pix-automatic/pix-automatic-state-machine]).
- **Regras do BC citadas pela Woovi** ([DOC:pix-automatic/pix-api-errors]):
  - `QUNT`: mais de 3 tentativas em 7 dias depois do vencimento (D0);
  - `DTNT`: tentativa a partir de D+8;
  - `IRNT`: o mandato não permite retentativa;
  - `EXPR`: o banco do pagador tenta liquidar entre 0h e 8h e de novo entre 18h e 21h. Se faltar saldo ou limite, **o motivo não é informado**, e a Woovi marca `EXPR` no dia seguinte.
- **Retentativa manual:** `POST /api/v1/installments/{id}/cobr/retry`, que aceita um novo valor. Ela só pode ser feita se a última tentativa foi rejeitada ([DOC:pix-automatic/pix-automatic-cobr-manual]; [DOC:pix-automatic/pix-automatic-state-machine]).

### 2.10 Cancelamento
- **Pelo pagador:** SUPORTADO. Ele cancela no app do banco a qualquer momento, e `pixRecurring.status` vai de `APPROVED` para `REJECTED`. O evento documentado é `PIX_AUTOMATIC_REJECTED`; a doc só o descreve para a recusa da autorização, então não fica explícito se ele também dispara quando o pagador revoga depois de aprovar. Os códigos de cancelamento de agendamento são `SLBD` (pagador), `SLCR` (recebedor) e `CCLD` (autorização cancelada) ([DOC:pix-automatic/pix-automatic-state-machine]; [DOC:pix-automatic/pix-api-errors]).
- **Pelo recebedor:** SUPORTADO via `PUT /api/v1/subscriptions/{id}/cancel`. O `pixRecurring.status` vira `CANCELED` e a assinatura vira `INACTIVE`. **Não há webhook documentado** para esse cancelamento.

### 2.11 Mudar o valor (upgrade)
- **Mandato com `minimumValue`:** `PUT /api/v1/subscriptions/{id}/value` com `{"value": ...}` muda o valor **a partir da próxima cobrança**. O novo valor pode ser menor que `minimumValue`, e o teto do pagador continua valendo (`AM02`) ([DOC:pix-automatic/pix-automatic-dynamic-value]).
- **Alternativa por parcela:** `POST /api/v1/installments/{id}/cobr` com `value`, feito de 5 a 10 dias antes da data ([DOC:pix-automatic/pix-automatic-cobr-manual]).
- **Mandato de valor fixo, sem `minimumValue`:** **NÃO SUPORTADO**. A página de prompts sugere cancelar e criar um novo mandato, mas essa página não é confiável.
- **NÃO DOCUMENTADO:** o que acontece se o valor mudar depois que a COBR do ciclo já foi criada (4 dias antes).

### 2.12 Máquinas de estado ([DOC:pix-automatic/pix-automatic-state-machine])
- **Assinatura:** `ACTIVE`, `COMPLETED`, `EXPIRED`, `INACTIVE`.
- **`pixRecurring`:** `CREATED` → `APPROVED` → `REJECTED` ou `CANCELED`. A jornada 1 também tem `EXPIRED`.
- **Parcela:** `SCHEDULED` → `ACTIVE` → `COMPLETED`, `EXPIRED` ou `CANCELED`.
- **COBR:** `CREATED`, `ACTIVE`, `CONCLUDED`, `FAILED_TRY`, `REJECTED`, `CANCELED`.
- **Tentativa:** `REQUESTED`, `SCHEDULED`, `PAID`, `REJECTED`.

---

## 3. Cobrança Pix avulsa com QR

**SUPORTADO** via `POST /api/v1/charge`. Os campos obrigatórios na doc são `value` (em centavos) e `correlationID` ([DOC] gh:docs/charge/how-to-create-charge-using-api.mdx; [OAS]).

- **Expiração:**
  - `expiresIn` em segundos, com **mínimo de 5 minutos**;
  - ou `expiresDate` em ISO 8601;
  - no exemplo da resposta, `expiresIn: 86400`;
  - o padrão da conta é configurado na plataforma ([OAS]; gh:docs/charge/how-to-charge-expiration.md);
  - para alterar depois, use `PATCH /api/v1/charge/{id}`.
- **Copia e cola:** fica em `brCode` (EMV). A resposta também traz `qrCodeImage`, `paymentLinkUrl`, `paymentLinkID` e `globalID`. A imagem também sai por `GET /openpix/charge/brcode/image/{id}.png` ou `GET /api/image/qrcode/base64/{id}` ([OAS]).
- **Idempotência:** use o query `?return_existing=true`, que devolve a cobrança já existente com o mesmo `correlationID` ([OAS]).
- **Outros recursos:**
  - `type`: `DYNAMIC` (padrão), `OVERDUE`, `BOLETO`, `PIX_CREDIT` ou `CREDIT_CARD`;
  - `ensureSameTaxID`;
  - `customer`, que é opcional;
  - `splits`.
- **Consulta, lista e remoção:** `GET /api/v1/charge/{id}`, `GET /api/v1/charge` e `DELETE /api/v1/charge/{id}`.
- Status da cobrança: `ACTIVE`, `COMPLETED`, `EXPIRED`.

---

## 4. Assinaturas Woovi além do Pix Automático

**SUPORTADO: "Cobrança Recorrente".** É a mesma rota `/api/v1/subscriptions` com `type: "RECURRENT"`. A cada ciclo a Woovi gera uma cobrança com **QR Pix dinâmico** e a envia por e-mail, SMS ou WhatsApp. O pagador paga manualmente.
- `chargeType` aceita `DYNAMIC`, `OVERDUE` (com juros e multa) ou `BOLETO` (este exige habilitação).
- `frequency` aceita também `BIMONTHLY`.
- Existe ainda o carnê: `GET /api/v1/subscriptions/{id}/payment-book`.

Fontes: gh:docs/subscription-recurrence/subscription-recurrence.md; [OAS] `SubscriptionPayload.chargeType`.

**NÃO DOCUMENTADO** para esse tipo: trial, pró-rata e retentativa automática.

---

## 5. Reembolso ou devolução Pix

- **Reembolso de uma cobrança:** SUPORTADO via `POST /api/v1/charge/{id}/refund`.
  - O `{id}` é o **correlationID da cobrança**.
  - No body, `correlationID` é obrigatório e funciona como chave de idempotência do reembolso.
  - `value` é opcional: se omitido, devolve o total ou o saldo restante, e um valor menor faz reembolso **parcial**.
  - `comment` é opcional, com até 140 caracteres.
  - Status: `IN_PROCESSING`, `CONFIRMED`, `REJECTED`.
  - Para listar: `GET /api/v1/charge/{id}/refund`.
  - Fontes: [DOC:refund/charge-refund-create-api]; [OAS].
- **Reembolso de uma transação:** SUPORTADO via `POST /api/v1/refund`, com body `{value, transactionEndToEndId, correlationID, comment}`.
  - Status: `IN_PROCESSING`, `REFUNDED`, `NOT_ACCOMPLISHED`.
  - Também existem `GET /api/v1/refund/{id}`, `GET /api/v1/refund` e `GET /api/v1/transaction/{endToEndId}/refund` ([OAS]).
- **Prazo:** o FAQ diz que dá para reembolsar uma transação **"em até 90 dias"**, mas isso se refere à plataforma e a reembolso total ([DOC:faq/faq-transactions]). **NÃO DOCUMENTADO** qual é o prazo pela API.
- **Reembolso de parcela do Pix Automático:** **NÃO DOCUMENTADO.** Nenhuma página do Pix Automático fala de reembolso. O caminho plausível é `POST /api/v1/refund` com `transactionEndToEndId` igual a `cobr.endToEndId` do webhook `PIX_AUTOMATIC_COBR_COMPLETED`, mas ele **não foi confirmado** pela doc. Isso precisa ser validado no sandbox ou com o suporte.
- **Webhooks de reembolso:**
  - `PIX_TRANSACTION_REFUND_SENT_CONFIRMED`;
  - `PIX_TRANSACTION_REFUND_SENT_REJECTED`;
  - `OPENPIX:TRANSACTION_REFUND_RECEIVED`.
  - Fonte: [OAS] `WebhookEventEnum`.

---

## 6. Webhooks

### 6.1 Cadastro
- Pela API: `POST /api/v1/webhook` com body `{"webhook":{name, event, url, authorization, isActive}}`. Se `event` for omitido, vale `OPENPIX:TRANSACTION_RECEIVED`.
- Também existem `GET /api/v1/webhook`, `DELETE /api/v1/webhook/{id}`, `GET /api/v1/webhook/events` e `GET /api/v1/webhook/ips` ([OAS]).
- É possível cadastrar vários eventos num mesmo webhook pela plataforma (gh:docs/webhook/webhook-multiple-events.md).

### 6.2 Eventos relevantes, com nomes literais ([OAS] `WebhookEventEnum`)
- **Cobrança:** `OPENPIX:CHARGE_CREATED`, `OPENPIX:CHARGE_COMPLETED`, `OPENPIX:CHARGE_EXPIRED`.
- **Transação:** `OPENPIX:TRANSACTION_RECEIVED`, `OPENPIX:TRANSACTION_REFUND_RECEIVED`.
- **Reembolso:** `PIX_TRANSACTION_REFUND_RECEIVED_CONFIRMED`, `PIX_TRANSACTION_REFUND_SENT_CONFIRMED`, `PIX_TRANSACTION_REFUND_RECEIVED_REJECTED`, `PIX_TRANSACTION_REFUND_SENT_REJECTED`.
- **Pix Automático:**
  - `PIX_AUTOMATIC_APPROVED`;
  - `PIX_AUTOMATIC_REJECTED`;
  - `PIX_AUTOMATIC_COBR_CREATED`;
  - `PIX_AUTOMATIC_COBR_APPROVED`;
  - `PIX_AUTOMATIC_COBR_REJECTED`: chega **uma única vez**, depois de esgotadas as tentativas, com `rejectCode`;
  - `PIX_AUTOMATIC_COBR_COMPLETED`;
  - `PIX_AUTOMATIC_COBR_TRY_REJECTED`;
  - `PIX_AUTOMATIC_COBR_TRY_REQUESTED`: só ocorre com `THREE_RETRIES_7_DAYS`.
- **Nota fiscal:** `INVOICE_CONFIRMED`, `INVOICE_FAILED`, `INVOICE_CANCELED` (são liberados conta a conta; gh:docs/invoice/invoice-webhooks.md).
- **Disputa:** `OPENPIX:DISPUTE_CREATED`, `OPENPIX:DISPUTE_ACCEPTED`, `OPENPIX:DISPUTE_REJECTED`, `OPENPIX:DISPUTE_CANCELED`.

### 6.3 Payloads do Pix Automático ([DOC:pix-automatic/webhooks/pix-automatic-webhooks])
- **`PIX_AUTOMATIC_APPROVED` e `PIX_AUTOMATIC_REJECTED`:** o payload é a **assinatura**, com `event`, `customer`, `dayGenerateCharge`, `value`, `status`, `correlationID`, `pixRecurring{recurrencyId, emv, journey, status}` e `globalID`.
- **`PIX_AUTOMATIC_COBR_*`:** o payload é a **parcela**, com:
  - `event`, `dateGenerateCharge`, `expiration`, `installmentNumber`, `value`, `status`;
  - `cobr{identifierId, recurrencyId, status, endToEndId, tries[{tryStatus, value, finalityPurpose, requestedExecutionDate, rejectCode}], rejectCode}`;
  - `correlationID` (o da assinatura), `paymentSubscriptionGlobalID` e `globalID` (o da parcela).

### 6.4 Assinatura e verificação
- **Recomendado: header `x-webhook-signature`.** É `base64(RSA-SHA256(corpo bruto))`, verificado com a **chave pública da Woovi**.
  - As chaves vêm de `GET /api/v1/webhook/public-keys`. O endpoint não exige autenticação e retorna `{public_keys:[{key_identifier, key (PEM), is_current}]}` com Cache-Control de 1 hora.
  - **Aceite qualquer chave da lista**, para não quebrar durante uma rotação.
  - Verifique o corpo **antes** de fazer `JSON.parse`, porque reserializar muda os bytes.
  - O sandbox usa uma chave própria.
  - Fontes: [DOC:webhook/seguranca/webhook-public-keys]; [DOC:webhook/seguranca/webhook-signature-validation]; [OAS].
- **Depreciado:** `X-OpenPix-Signature`, um HMAC-SHA1 em base64 com a secret do webhook (gh:docs/webhook/seguranca/webhook-hmac.mdx).
- **Outras proteções:**
  - header `authorization` customizável no cadastro do webhook;
  - lista de IPs via suporte ou `GET /api/v1/webhook/ips` (gh:docs/webhook/seguranca/webhook-ips.md).

### 6.5 Retentativas e timeout do webhook
- **Quando há retentativa:** em resposta HTTP "acima de 400", quando a URL está indisponível ou quando há erro interno da Woovi.
- **Quantas:** **8 tentativas**, com intervalo `10 * 2 ^ tentativa`, ou seja 10, 20, 40, 80, 160, 320, 640 e 1280 segundos. Depois disso só dá para reenviar manualmente pela plataforma ([DOC:webhook/webhook-retry]).
- **Timeout:** 100 segundos (gh:docs/webhook/webhook-timeout.md).
- **Ordem e duplicidade:** a ordem **não é garantida**, como mostra o caso da jornada 3. A doc **não diz** nada sobre deduplicação; recomendo deduplicar por `globalID`, evento e status.

---

## 7. Taxas, NFS-e e split

- **Taxas publicadas** (https://woovi.com/pricing/):
  - Plano Percentual: 0,80% por Pix, com mínimo de R$ 0,50 e máximo de R$ 5,00;
  - Plano Fixo: R$ 0,85 por Pix;
  - sem mensalidade;
  - reembolso: "Grátis";
  - Pix Out: R$ 1,00;
  - saque: grátis, ou R$ 1,00 se for abaixo de R$ 500;
  - NFS-e: R$ 0,99 por nota;
  - split: "Grátis".
- **Nome dos planos:** o FAQ fala em "Plano Essencial" (taxa fixa) e "Plano Integrado" (percentual), nomes diferentes dos da página de preços ([DOC:faq/faq-plans]).
- **Pix avulso:** um Pix enviado direto para a chave, sem cobrança, custa R$ 0,50 ([DOC:faq/faq-transactions]).
- **Pix Automático:** **NÃO DOCUMENTADO.** Não há taxa específica publicada.
- **NFS-e:** SUPORTADO.
  - Emissão: `POST /api/v1/invoice`, com `value` ou `charge` mais `customer`/`customerId`, `billingDate` e `correlationID`.
  - Cancelamento: `POST /api/v1/invoice/{correlationID}/cancel`.
  - Arquivos: `GET /api/v1/invoice/{correlationID}/pdf` e `/xml`.
  - A integração precisa ser **solicitada via chat** e configurada com certificado A1 e dados municipais.
  - Fontes: [DOC:invoice/how-to-issue-invoice-by-api]; gh:docs/integrations/invoice/invoice-how-to-integrate.md; [OAS].
- **Split:** SUPORTADO em cobranças (`splits` com `SPLIT_INTERNAL_TRANSFER`, `SPLIT_SUB_ACCOUNT` ou `SPLIT_PARTNER`) e no Pix Automático (`pixRecurringOptions.splits`). Nos dois casos **exige habilitação pelo suporte**. O OAS menciona uma "split fee", o que contradiz o "Grátis" da página de preços (gh:docs/splits/split-introduction.md; [OAS]).

---

## 8. Limitações e erros

- **Pix Automático entre duas contas Woovi:** não é suportado, segundo a jornada 1 e o código `AG12` ([DOC:pix-automatic/pix-automatic-how-to-create]; [DOC:pix-automatic/pix-api-errors]).
- **Jornada 1:** precisa ser habilitada pelo suporte.
- **Jornada 4:** não existe na API.
- **`BIMONTHLY`:** não existe no Pix Automático.
- **`comment`:** menos de 30 caracteres.
- **Jornada 3:** a 1ª cobrança tem de ser hoje.
- **Jornadas 1 e 2:** a 1ª cobrança precisa estar a pelo menos 3 dias.
- **Erros 400 da criação na jornada 1:** `debitParty` ausente ou indevido, campo fora do formato, conta Woovi, ou 1ª cobrança a menos de 3 dias.
- **Códigos de rejeição da COBR:** `RJCT`, `AB10`, `AC05`, `AC06`, `AG12`, `AM02`, `AM09`, `CRNC`, `DENC`, `DS27`, `DTED`, `EXPR`, `DTNT`, `FCD1`, `FCD2`, `GRER`, `IRNT`, `MIDI`, `MSUC`, `NIEC`, `NIPA`, `NITX`, `QUNT`, `RC09`, `UDEI`.
- **Códigos de cancelamento de agendamento:** `ACCT`, `BLCK`, `CCLD`, `FAIL`, `OTHR`, `SLBD`, `SLCR`.
- **Falha por saldo:** o motivo **não é informado**, aparece só como `EXPR` no dia seguinte ([DOC:pix-automatic/pix-api-errors]).
- **Erro de autenticação:** 401 com "appID inválido".
- **Infraestrutura:** os IPs e certificados da API mudam, então não faça cache deles ([DOC:apis/api-getting-started]).

---

## Lacunas para o caso do Zapet

1. **Trial de 7 dias com autorização no D0.** Dá para fazer com a jornada 2 (`ONLY_RECURRENCY`) e `dayGenerateCharge` como data ISO de D+7. A doc **não diz** até quando o pagador da jornada 2 pode aprovar o QR, nem o que acontece se ele aprovar depois da hora em que a COBR do D7 deveria ter sido criada (D+3). O prazo só é documentado para a jornada 1.
2. **Reembolso da 1ª cobrança (parcela COBR).** **NÃO DOCUMENTADO** para o Pix Automático. O candidato é `POST /api/v1/refund` com `transactionEndToEndId = cobr.endToEndId`, mas precisa ser validado. Também não está documentado se o reembolso mexe no mandato; provavelmente não, então seria preciso cancelar a assinatura à parte.
3. **Upgrade.** O `PUT /value` só funciona com `minimumValue` definido na criação. Por isso o Zapet **precisa criar todos os mandatos com `minimumValue`**, porque o mandato não pode ser convertido depois. O efeito de um `PUT /value` depois que a COBR do ciclo já foi criada não está documentado.
4. **Pró-rata.** Não existe pró-rata nativo. É preciso uma cobrança avulsa (`POST /api/v1/charge`) para a diferença, ou uma COBR manual com valor ajustado entre 5 e 10 dias antes.
5. **Cancelamento.** Não há webhook documentado para o cancelamento feito pelo recebedor. Também não está explícito se a revogação feita pelo pagador **depois** de aprovar dispara `PIX_AUTOMATIC_REJECTED`; a máquina de estados indica que sim.
6. **Taxa do Pix Automático.** Não está publicada.
7. **SDK Node.** Não documenta as rotas do Pix Automático (installments, COBR, cancel, value), e o sandbox exige editar uma constante do SDK. O mais seguro é usar HTTP direto.
8. **Inconsistência de documentação.** A página `woovi-prompts/pix-automatico` cita eventos `OPENPIX:SUBSCRIPTION_*` e rotas que não existem no OAS. Não use essa página.

## Riscos

- **O trial de 7 dias com Pix Automático é compatível com as regras de agendamento? Sim, com condições.**
  - A jornada 2 aceita início em D+7, já que o mínimo da Woovi é 3 dias.
  - A Woovi cria a COBR **4 dias antes** (em D+3), o que fica dentro da janela de 2 a 10 dias do BC citada pela própria Woovi. Fora dela ocorrem `FCD1`/`FCD2`.
  - Condição crítica: o pagador precisa aprovar o mandato **antes** de D+3. Sem aprovação, a COBR falha com `MSUC`.
  - Mitigação: só liberar o trial depois de receber `PIX_AUTOMATIC_APPROVED`. Se a aprovação chegar tarde, empurrar o início com uma nova assinatura ou cobrar o 1º ciclo por QR avulso.
- **Jornada 3.** Ela cobra no D0, então não serve para o trial. Se for usada, há risco de a parcela ser paga e o mandato ser rejeitado.
- **Primeiro débito sem garantia.** O débito do D7 pode falhar por saldo ou por limite do pagador, e o motivo não é informado (`EXPR`). Use `THREE_RETRIES_7_DAYS`: o BC permite até 3 tentativas em 7 dias, e a partir de D+8 retorna `DTNT`. Se todas falharem, a assinatura é **cancelada automaticamente**, e para retomar é preciso uma nova autorização.
- **Teto do pagador.** Se o pagador definir um teto baixo, os upgrades são rejeitados com `AM02`. Mitigação: usar um `minimumValue` igual ao valor do maior plano.
- **Reembolso em até 7 dias.** A rota para reembolsar uma parcela do Pix Automático não está confirmada, e o prazo pela API não está documentado (a plataforma fala em 90 dias). Teste no sandbox ou confirme com o suporte antes de prometer isso no produto.
- **Ordem dos webhooks.** Não é garantida, e há até 8 retentativas. É preciso idempotência por `globalID` e status, e validação de `x-webhook-signature` aceitando todas as chaves de `public-keys`.
- **Dependência de habilitação pelo suporte.** Split, jornada 1, NFS-e e eventos de nota fiscal precisam ser liberados pelo suporte, o que pode atrasar o go-live.
