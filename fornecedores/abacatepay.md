# AbacatePay: referência para o Zapet (só cartão de crédito)

Pesquisa feita em 10/12/2026 na documentação oficial (docs.abacatepay.com, lida em markdown bruto via `<url>.md`) e na página de preços. O changelog mais recente visto é de **08 de Dez, 2026**. Toda informação abaixo tem a URL da fonte. Onde a doc não diz nada, está marcado **NÃO DOCUMENTADO**. Onde a doc se contradiz, está marcado **[CONTRADIÇÃO NA DOC]**.

Legenda: **SUPORTADO** / **NÃO SUPORTADO** / **NÃO DOCUMENTADO** / **PARCIAL**

---

## Resumo executivo (para o caso do Zapet)

| Requisito do Zapet | Situação |
| - | - |
| Assinatura mensal recorrente no cartão | **SUPORTADO** (produto com `cycle: "MONTHLY"` + `POST /v2/subscriptions/create`, `methods: ["CARD"]`) |
| Trial de 7 dias com cartão salvo e 1ª cobrança automática no D7 | **SUPORTADO** (`trialDays: 7` no **produto**; checkout cobra R$ 0,00 e salva o cartão; 1ª cobrança no fim do trial chega como `subscription.renewed`). Só via **checkout hospedado** de assinatura. |
| Cobrança avulsa variável (pró-rata) no cartão salvo **da assinatura** | **NÃO SUPORTADO diretamente.** O cartão salvo da assinatura não expõe `cardToken`. Alternativas documentadas: (a) `record-usage` soma o valor na **próxima** cobrança do ciclo; (b) cobrança avulsa por `cardToken`, que só existe para cartões tokenizados no **checkout transparente** (outro cartão/fluxo). |
| Troca de plano com pró-rata | **NÃO SUPORTADO**: `change-plan` fica pendente até a próxima cobrança, "não há cobrança proporcional". |
| Cancelamento | **SUPORTADO** (API/dashboard = `NOW`; portal do cliente = `NEXT_CYCLE`). |
| Reembolso da 1ª cobrança em até 7 dias | **PARCIAL**: reembolso de cobrança de assinatura **não é aceito pela API**; só pelo dashboard ou pelo Portal do cliente (portal cancela a assinatura na hora). Sempre valor total. |
| Retentativas de cobrança falha | **SUPORTADO** (`retryPolicy.maxRetry` 1–10, `retryEvery` 1–30 dias; esgotou → `CANCELLED`). |
| Validação do cartão sem cobrar | **PARCIAL**: só dentro do trial de assinatura (pagamento `amount: 0` descrito como "validação do cartão"). No checkout transparente o mínimo é R$ 1,00. |

---

## 1. Autenticação, base URL, versão, ambiente de teste, SDK Node

**SUPORTADO.**

- **Base URL:** `https://api.abacatepay.com/v2`. "O ambiente (Modo Teste ou produção) vem da chave de API usada, não da URL." — https://docs.abacatepay.com/pages/reference/introduction
- **Autenticação:** header `Authorization: Bearer SUA_CHAVE`. — https://docs.abacatepay.com/pages/reference/introduction
- **Chaves:** Modo Teste começa com `abc_dev_`, produção com `abc_prod_`. Criadas no dashboard em **Integração → API → Nova chave**; exige 2FA ativo na conta; a chave aparece uma única vez; permissões não podem ser editadas depois (crie outra). — https://docs.abacatepay.com/pages/comecar/chaves-de-api
- **Versão:** escolher **API v2** ao criar a chave. "Chaves da v1 e da v2 não se misturam: uma chave v1 numa rota v2 recebe `401 API key version mismatch`." — https://docs.abacatepay.com/pages/comecar/chaves-de-api
- **Permissões relevantes** (escopo por rota) — https://docs.abacatepay.com/pages/comecar/chaves-de-api :
  - `SUBSCRIPTION:CREATE`: `POST /subscriptions/create`, `POST /subscriptions/change-plan`, `POST /subscriptions/record-usage`
  - `SUBSCRIPTION:READ`: `GET /subscriptions/get`, `GET /subscriptions/list`, `GET /subscriptions/checkouts/get`, `GET /subscriptions/checkouts/list`
  - `SUBSCRIPTION:DELETE`: `POST /subscriptions/cancel`, `POST /subscriptions/checkouts/delete`
  - `TRANSPARENT:CREATE`: `POST /transparents/create`, `POST /transparents/simulate-payment`
  - `TRANSPARENT:READ`: `GET /transparents/get`, `GET /transparents/list`, `GET /transparents/check`
  - `REFUND:CREATE`: `POST /checkouts/refund`, `POST /payment-links/refund`, `POST /transparents/refund`
  - `CUSTOMER:CREATE|READ|DELETE`, `PRODUCT:CREATE|READ|DELETE`, `WEBHOOK:CREATE|READ|DELETE`, `DISPUTE:READ`, `DISPUTE:RESPOND`
  - `POST /customer-portal/create`: qualquer uma de `CHECKOUT:CREATE`, `SUBSCRIPTION:CREATE` ou `CUSTOMER:CREATE`
- **Ambiente de teste ("Modo Teste (Sandbox)"):** pagamentos simulados; webhooks separados; toda conta começa nele, sem verificação. — https://docs.abacatepay.com/pages/comecar/modo-teste
  - Cartões de teste (qualquer validade futura e CVV): `4242 4242 4242 4242` Aprovado; `4000 0000 0000 0002` recusado pelo emissor; `4000 0000 0000 0069` expirado; `4000 0000 0000 0127` CVV inválido. — https://docs.abacatepay.com/pages/comecar/modo-teste
  - `cardToken` de teste = `dev_card_` + 4 últimos dígitos (ex.: `dev_card_4242`). — https://docs.abacatepay.com/pages/pagamentos/cartao-de-credito
  - **Assinaturas no Modo Teste:** funcionam sem liberação, mas "As cobranças dos próximos ciclos acontecem na data do ciclo, também no Modo Teste. Não há como adiantar uma renovação." — https://docs.abacatepay.com/pages/cobrar/assinaturas
  - O checkout transparente de cartão precisa estar liberado **também no Modo Teste** (`CARD_TRANSPARENTS is not available for this store`). — https://docs.abacatepay.com/pages/pagamentos/cartao-de-credito
- **SDK oficial Node:** `@abacatepay/sdk` (Node.js 18+), repositório https://github.com/AbacatePay/ecosystem/tree/main/packages/sdk. Inicialização: `AbacatePay({ secret: process.env.ABACATEPAY_API_KEY! })`. A página só exemplifica `abacate.checkouts.create`; **NÃO DOCUMENTADO** na página do SDK se cobre assinaturas/transparente/portal. — https://docs.abacatepay.com/pages/sdks/nodejs e https://docs.abacatepay.com/pages/sdks/sdks
- **Pré-requisito de produção:** conta verificada (só pessoa jurídica: CNPJ; MEI e ME aceitos; site com contato, termos, política de privacidade e CNPJ no rodapé; análise em até 3 dias úteis). — https://docs.abacatepay.com/pages/comecar/conta-e-verificacao
- **Cartão precisa ser ativado** na conta em produção (prazo de recebimento + nome na fatura; adquirente analisa). A ativação libera "assinaturas no cartão e o checkout transparente pela API". — https://docs.abacatepay.com/pages/pagamentos/cartao-de-credito
- **Assinaturas precisam estar liberadas em produção** ("Em produção, a conta precisa ter assinaturas liberadas"; erro `Subscription is not available for this store`). — https://docs.abacatepay.com/pages/cobrar/assinaturas e https://docs.abacatepay.com/pages/subscriptions/create

## 2. Cartão de crédito: transparente x hospedado, salvar cartão, cobrar sem o cliente

**SUPORTADO (os dois modos), com uma ressalva crítica.**

- **Bandeiras:** só **Visa** e **Mastercard** (crédito). — https://docs.abacatepay.com/pages/pagamentos/cartao-de-credito
- **Checkout hospedado:** `methods` com `CARD` em `POST /v2/checkouts/create`. — https://docs.abacatepay.com/pages/pagamentos/cartao-de-credito
- **Checkout transparente (tokenização):** script `https://abacatepay.com/abacatepay.js` (iframe; número/CVV não passam pelo seu código), chave pública `pk_...` no navegador, `AbacatePay.create({ publicKey, amount, onCardChange })`, `checkout.mount('#cartao')`, `checkout.tokenize({ name, email, taxId })` → token `ctok_` (**60 s, uso único**). Backend chama `POST /v2/transparents/create` com `method: "CARD"`. — https://docs.abacatepay.com/pages/pagamentos/cartao-de-credito e https://docs.abacatepay.com/pages/transparents/abacatepay-js
  - `amount` no `AbacatePay.create`: "inteiro, a partir de `100`" e igual ao `amount` da cobrança. — https://docs.abacatepay.com/pages/transparents/abacatepay-js
- **3DS:** "Toda compra com o cliente presente passa pela autenticação 3DS" (checkout e transparente). "A cobrança de um cartão salvo, sem o cliente presente, não passa pelo 3DS." — https://docs.abacatepay.com/pages/pagamentos/cartao-de-credito
- **Salvar cartão / cobrar sem o cliente ("One click buy"):** toda cobrança de cartão do **checkout transparente** devolve `data.cardToken` (sem prazo, "quantas cobranças quiser", até 200 caracteres). A próxima cobrança é a mesma rota com `cardToken` no lugar de `token`: qualquer valor a partir de R$ 1,00 (`100`), sem 3DS, sem cliente presente. — https://docs.abacatepay.com/pages/pagamentos/one-click-buy
  - `cardToken` **não vem no webhook**; só na resposta da cobrança e em `GET /v2/transparents/get`. — https://docs.abacatepay.com/pages/pagamentos/one-click-buy
  - Vale só na loja e no mesmo ambiente. Erro `Card token not found`. — https://docs.abacatepay.com/pages/pagamentos/one-click-buy
  - **"Consigo o cardToken de um cartão pago no checkout da AbacatePay? Não. O `cardToken` vem nas cobranças do checkout transparente."** — https://docs.abacatepay.com/pages/pagamentos/one-click-buy
- **Campos obrigatórios da cobrança de cartão transparente:** `method` (`"CARD"`), `data.amount` (≥ `100`), `data.token` **ou** `data.cardToken`, `data.customer.name`, `data.customer.email`, `data.customer.taxId` (CPF/CNPJ válido), `data.customer.cellphone` (8–20 caracteres). Opcionais: `data.installmentCount` (1–12), `data.coupon`, `data.passFeesToCustomer`, `data.metadata` (valores string). "Outros campos de `data`, como `description` e `externalId`, são ignorados na cobrança de cartão." — https://docs.abacatepay.com/pages/transparents/card
- **Status de pagamento de cartão:** `APPROVED`, `PENDING`, `PAID` (liquidado, sem webhook), `FAILED`, `REFUNDED`, `UNDER_DISPUTE`. ID `card_...`. — https://docs.abacatepay.com/pages/pagamentos/cartao-de-credito
- **Recusa:** mensagem única `Não foi possível processar o pagamento com este cartão` (motivo nunca detalhado, de propósito). — https://docs.abacatepay.com/pages/pagamentos/cartao-de-credito
- Consulta: `GET /v2/transparents/get?id=card_...`. `GET /v2/transparents/check` é só Pix. — https://docs.abacatepay.com/pages/pagamentos/cartao-de-credito

## 3. Assinaturas / recorrência

**SUPORTADO**, apenas por **checkout hospedado de assinatura** (o cliente paga/salva o cartão na `url` da AbacatePay). **NÃO DOCUMENTADO** criar assinatura a partir de um `cardToken` do transparente.

Fonte principal: https://docs.abacatepay.com/pages/cobrar/assinaturas

- **Dois objetos:** checkout de assinatura `bill_...` (criado na API) e assinatura `subs_...` (nasce no 1º pagamento ou início do trial). "Um checkout, um cliente": depois de pago, fica `PAID`.
- **Fluxo API:**
  1. `POST /v2/products/create` com `cycle` (`WEEKLY`, `MONTHLY`, `QUARTERLY`, `SEMIANNUALLY`, `ANNUALLY`) e opcional `trialDays` (1 a 90). Campos obrigatórios do produto: `externalId`, `name`, `price`, `currency`. Exemplo literal da doc: `{"externalId":"plano-mensal","name":"Plano Mensal","price":4990,"currency":"BRL","cycle":"MONTHLY","trialDays":7}`. — https://docs.abacatepay.com/pages/products/create
  2. `POST /v2/subscriptions/create` com `items` (`[{ "id": "prod_...", "quantity": 1 }]`), `customerId`, `externalId`, `completionUrl`, `returnUrl`, `methods: ["CARD"]`, `retryPolicy`, `metadata`, `coupons`, `card` (`maxInstallments`, `passFeesToCustomer`). "Se já existir um checkout com o mesmo `externalId`, a API devolve esse checkout em vez de criar outro." — https://docs.abacatepay.com/pages/subscriptions/create
  3. Mandar o cliente para a `url`; esperar `subscription.completed` ou `subscription.trial_started`.
- **Trial e data da 1ª cobrança:**
  - `trialDays` é definido **no produto**, não no checkout nem na assinatura. "No checkout, o cliente digita o cartão, e o valor cobrado é **R$ 0,00**. O cartão fica salvo para as próximas cobranças."
  - "A assinatura nasce `ACTIVE`, com `trialDays` e `trialEndsAt` preenchidos."
  - Sai `subscription.trial_started` **no lugar** de `subscription.completed`; "A primeira cobrança, no fim do teste, chega como `subscription.renewed`."
  - "Se a assinatura for cancelada durante o teste, nada é cobrado."
  - "A data se repete. A próxima cobrança cai na mesma data da contratação, a cada ciclo. Com teste grátis, a contagem começa no fim do teste. O campo `nextChargeAt` da assinatura traz a data da próxima cobrança."
  - **NÃO SUPORTADO / NÃO DOCUMENTADO:** definir uma data arbitrária para a 1ª cobrança (billing anchor), ou trial por assinatura/cliente diferente do produto. Trial com cupom: "Com teste, o checkout não aceita cupom."
  - Trial só pela API ("Teste grátis (`trialDays`) | Dashboard: Não | API: Sim").
- **Parcelamento:** só semestral e anual; mensal é à vista. — https://docs.abacatepay.com/pages/cobrar/assinaturas
- **Vários produtos:** aceitos em `items` (mesmo ciclo). **[CONTRADIÇÃO NA DOC]**: o texto da referência e o OpenAPI de `subscriptions/create` dizem "aceita **apenas um produto**" (`maxItems: 1`) e "Assinaturas suportam apenas CARD", mas a página de assinaturas e o changelog de 17/11/2026 dizem que aceita mais de um produto e Pix Automático. — https://docs.abacatepay.com/pages/subscriptions/create, https://docs.abacatepay.com/pages/changelog/index
- **Dados do cliente:** as flags `skip_customer` / `skip_address` "não valem em checkout de assinatura, porque a cobrança recorrente precisa dos dados e do endereço do cliente". — https://docs.abacatepay.com/pages/cobrar/checkout
- **Status:** `PENDING` (checkout aguardando), `ACTIVE` (inclui trial e período de retentativa), `CANCELLED` (definitivo; "não volta a ficar ativa"; reativar = novo checkout).
- **Consultar:** `GET /v2/subscriptions/get?id=subs_...` (ou `externalId`, `customerId`; devolve a mais recente). Texto diz que retorna `currentPeriodStart`, `currentPeriodEnd` e `nextChargeAt`; **[CONTRADIÇÃO NA DOC]** o schema OpenAPI da mesma página lista `id, checkoutId, customerId, amount, status, method, coupons, devMode, trialDays, trialEndsAt, retryPolicy, createdAt, updatedAt` e não esses três campos. — https://docs.abacatepay.com/pages/subscriptions/get. Listar: `GET /v2/subscriptions/list?checkoutId=bill_...`.
- **Trocar valor/plano:** `POST /v2/subscriptions/change-plan` com `{"id":"subs_...","items":[{"productId":"prod_plano_pro","quantity":1}]}` (ou `productId` + `quantity`). Regras: fica `PENDING` até a próxima cobrança do ciclo; "O ciclo atual não muda, e não há cobrança proporcional"; uma troca pendente por vez (nova substitui); mesmo ciclo; mínimo R$ 1,00; só assinatura ativa. Dispara `subscription.plan_changed` duas vezes (pedido com `pendingUpdateId`, `newAmount`, `status: "PENDING"`; e na aplicação). Só pela API. — https://docs.abacatepay.com/pages/subscriptions/change-plan, https://docs.abacatepay.com/pages/cobrar/assinaturas
- **Cobrança por uso:** `POST /v2/subscriptions/record-usage` com `{"id":"subs_...","productId":"prod_...","units":50,"action":"add"}` (ou `"subtract"`); produto **sem** `cycle`; o valor "entra na próxima cobrança da assinatura"; cobrança nunca abaixo de R$ 1,00; erro `No pending installment found for this subscription`. — https://docs.abacatepay.com/pages/subscriptions/record-usage
- **Cancelar:** `POST /v2/subscriptions/cancel` com `{"id":"subs_..."}` → imediato (`cancelPolicy: NOW`), "As cobranças pendentes são canceladas junto", irreversível. Pelo Portal do cliente → `NEXT_CYCLE` (acesso até `currentPeriodEnd`, mas o status já vira `CANCELLED` e o webhook sai na hora). **NÃO DOCUMENTADO:** cancelar pela API com efeito no fim do ciclo. — https://docs.abacatepay.com/pages/subscriptions/cancel, https://docs.abacatepay.com/pages/cobrar/assinaturas
- **Troca de cartão:** só pelo Portal do cliente (assinatura ativa no cartão); cobrança em retentativa é cobrada no cartão novo na hora; se recusada, o cartão não é trocado. **NÃO DOCUMENTADO** trocar cartão via API. — https://docs.abacatepay.com/pages/vender/portal-do-cliente
- **Portal do cliente:** `POST /v2/customer-portal/create` com `customerId` e `checkoutId` → `url` `https://portal.abacatepay.com/<token>`; acesso com código de 6 dígitos no e-mail; link não expira e não pode ser desativado; reembolso pelo portal é automático e sem aprovação do lojista. — https://docs.abacatepay.com/pages/vender/portal-do-cliente

## 4. Cobrança avulsa de valor variável no cartão salvo

- **No cartão de uma assinatura: NÃO SUPORTADO** como cobrança imediata. A assinatura usa o cartão salvo no checkout hospedado, e "Consigo o cardToken de um cartão pago no checkout da AbacatePay? Não." — https://docs.abacatepay.com/pages/pagamentos/one-click-buy
  - Única forma documentada de cobrar um valor extra nesse cartão: `record-usage` (entra na **próxima** cobrança). — https://docs.abacatepay.com/pages/subscriptions/record-usage
- **Num cartão tokenizado pelo checkout transparente: SUPORTADO** — `POST /v2/transparents/create` com `data.cardToken` e qualquer `data.amount` ≥ `100`. — https://docs.abacatepay.com/pages/pagamentos/one-click-buy
  - A doc distingue: "Com o `cardToken`, quem decide quando cobrar é você. Para que a cobrança recorrente aconteça sozinha, use Assinaturas." — https://docs.abacatepay.com/pages/pagamentos/one-click-buy
  - **Sem idempotência na cobrança de cartão** (`externalId` é ignorado em CARD). "Timeout ou erro de rede não é recusa [...] Repetir na hora pode cobrar o cliente duas vezes. Confira na listagem ou espere o webhook." — https://docs.abacatepay.com/pages/transparents/card, https://docs.abacatepay.com/pages/pagamentos/one-click-buy

## 5. Validação do cartão sem cobrar (zero-dollar auth / pré-autorização)

- **Dentro do trial de assinatura: SUPORTADO implicitamente** — no `subscription.trial_started`, "o `payment` é a validação do cartão, com `amount: 0`". — https://docs.abacatepay.com/pages/webhooks/events/subscriptions
- **Checkout transparente: NÃO SUPORTADO** — `amount` mínimo `100` no `AbacatePay.create` e em `data.amount`. — https://docs.abacatepay.com/pages/transparents/abacatepay-js, https://docs.abacatepay.com/pages/transparents/card
- **Pré-autorização com captura posterior: NÃO DOCUMENTADO** (nenhuma rota de captura/void).

## 6. Retentativas automáticas e eventos

**SUPORTADO (somente em assinaturas no cartão).** — https://docs.abacatepay.com/pages/cobrar/assinaturas

- `retryPolicy` no `POST /v2/subscriptions/create`: `maxRetry` (total **contando a primeira**; padrão `3`, mín `1`, máx `10`) e `retryEvery` (dias entre tentativas; padrão `1`, mín `1`, máx `30`). Só pela API.
- Cada falha → `subscription.payment_failed` (campos extras `installmentId`, `installmentNumber`, `retryNumber`). Assinatura continua `ACTIVE` durante as tentativas.
- Última falha → `CANCELLED` com `cancelledDueTo: "max_payment_retries_exceeded"` e `subscription.cancelled`.
- **NÃO DOCUMENTADO:** estado intermediário tipo "past_due"/inadimplente, retentativa manual de uma parcela pela API, dunning por e-mail ao cliente.
- **One click buy (cardToken):** **NÃO SUPORTADO** retry automático; a doc recomenda pedir novo cartão e "Não insista no mesmo cartão várias vezes seguidas". — https://docs.abacatepay.com/pages/pagamentos/one-click-buy

## 7. Reembolso

Fonte: https://docs.abacatepay.com/pages/vender/reembolsos

- **Só valor total. "Não existe reembolso parcial"** → **parcial NÃO SUPORTADO** (sugestão da doc: enviar a diferença por Pix).
- Rotas (permissão `REFUND:CREATE`, corpo `{"id": "...", "reason": "..."}` com `reason` opcional até 500 caracteres):
  - `POST /v2/checkouts/refund` (`bill_`, `char_`, `pix_char_`, `card_`)
  - `POST /v2/payment-links/refund`
  - `POST /v2/transparents/refund` (`char_`, `pix_char_`, `card_`)
- **Assinatura: a API NÃO reembolsa** (`Cobranças de assinatura não podem ser reembolsadas pela API v2.`). Só pelo dashboard (**Sua Loja → Assinaturas**) ou pelo Portal do cliente; pelo portal, "o reembolso de uma cobrança de assinatura também cancela a assinatura na hora". **NÃO DOCUMENTADO** se o reembolso pelo dashboard cancela a assinatura.
- Regras: sai do saldo (sem saldo → recusa); **a taxa não volta**; pagamento em disputa não reembolsa; parcelado é estornado inteiro; chega ao cliente em até 10 dias úteis.
- **Cartão já liquidado (`PAID`):** a API recusa com `Não é possível reembolsar pelo cartão porque essa venda já foi liquidada. Faça um Pix para o comprador final.`; pelo dashboard sai por Pix do saldo, com 2FA. Relevante com prazo D+1.
- Prazo máximo: existe o erro `Não é possível reembolsar esta cobrança porque o prazo de reembolso expirou.`, mas o prazo em dias **NÃO DOCUMENTADO**.
- Idempotência: repetir → HTTP 400 `Esta cobrança já foi reembolsada.`
- Webhooks: `checkout.refunded` (checkout, link **e assinatura**), `transparent.refunded`.

## 8. Webhooks

Fontes: https://docs.abacatepay.com/pages/notificacoes/webhooks, https://docs.abacatepay.com/pages/notificacoes/seguranca, https://docs.abacatepay.com/pages/webhooks/events/subscriptions

- **Eventos v2 (lista completa, literal):** `checkout.completed`, `checkout.refunded`, `checkout.disputed`, `checkout.lost`, `transparent.completed`, `transparent.refunded`, `transparent.disputed`, `transparent.lost`, `subscription.completed`, `subscription.trial_started`, `subscription.renewed`, `subscription.payment_failed`, `subscription.plan_changed`, `subscription.cancelled`, `payout.completed`, `payout.failed`, `transfer.completed`, `transfer.failed`, `pix_key.received`, `pix_key.refunded`.
- **Criação:** dashboard (**Integração → Webhooks**, escolher **Webhook v2**) ou `POST /v2/webhooks/create` com `name`, `endpoint`, `secret` (≥ 32 caracteres), `events`. Não pode ser editado (criar outro e excluir). Separados por ambiente (`webh_dev_...` / `webh_prod_...`). URL HTTPS pública; sem redirecionamentos.
- **Envelope:** `{ "id": "log_...", "event": "...", "apiVersion": 2, "devMode": false, "data": { } }`. `id` é o mesmo em todas as retentativas automáticas (reenvio manual gera `id` novo).
- **`data` dos eventos de assinatura:** `subscription` (`id`, `amount`, `currency`, `method`, `status`, `frequency`, `createdAt`, `updatedAt`, `canceledAt`, `cancelPolicy`, `cancelledDueTo`), `customer` (com `taxId` mascarado, ex.: `529.***.247-**`), `checkout` (mesmo `id` em todas as renovações), `payment` (cobrança mais recente; no cartão pago = `APPROVED`), `payerInformation` (`method`, `utms`, `CARD.number` 4 dígitos, `CARD.brand`). `payment_failed` adiciona `installmentId`, `installmentNumber`, `retryNumber`. `plan_changed` adiciona `changeSource` (`API_CHANGE_PLAN`), `pendingUpdateId`, `items`, `productId`, `quantity`, `newAmount`, `status: "PENDING"`, `requestedAt`.
- **Valores de `cancelledDueTo`:** `null` (API/dashboard, `NOW`); texto começando com `Cancelada pelo cliente no portal` (`NEXT_CYCLE`); `Cancelada pelo reembolso pedido pelo cliente no portal` (`NOW`); `max_payment_retries_exceeded`; `dispute_opened`; `pix_automatic_authorization_refused`; `Conta encerrada`. — https://docs.abacatepay.com/pages/cobrar/assinaturas
- **Duplicidade:** cada cobrança paga de assinatura dispara também `checkout.completed` com `frequency: "SUBSCRIPTION"` — "Libere o acesso por um deles só."
- **Ordem de chegada não garantida.**
- **Verificação (duas provas):**
  1. **Secret** em `?webhookSecret=` e no header `X-Webhook-Secret`; comparar em tempo constante.
  2. **Assinatura** no header `X-Webhook-Signature`: HMAC-SHA256 em base64 sobre o **corpo bruto**, usando a **chave pública fixa da AbacatePay** (mesma para todas as contas; o valor literal está nos exemplos da página https://docs.abacatepay.com/pages/notificacoes/seguranca). Como a chave é pública, ela prova integridade; a origem é provada pelo secret.
  - Também: `User-Agent` começa com `AbacatePay/`.
- **Retries:** `2xx` em até **30 s** = entregue. Repete em timeout/erro de conexão/DNS/TLS, `5xx`, `408`, `429`. `410 Gone` desativa o webhook. `3xx`/outros `4xx` não repetem. Agenda: imediato, +5 s, +5 min, +30 min, +2 h, +5 h, +10 h (até 7 tentativas em ~18 h). Logs e reenvio só no dashboard.
- Não validar o payload com schema rígido (campos novos podem surgir).

## 9. Clientes (customer)

Fontes: https://docs.abacatepay.com/pages/vender/clientes, https://docs.abacatepay.com/pages/transparents/card

- `POST /v2/customers/create` (corpo plano): **só `email` é obrigatório**; opcionais `name`, `taxId` (CPF ou CNPJ válido), `cellphone`, `zipCode`, `address` (se enviado: `zipCode`, `street`, `number`, `neighborhood`, `city`, `state`; `complement` opcional), `metadata` (valores string). ID `cust_...`.
- Deduplicação automática por CPF/CNPJ → e-mail → celular (atualiza o existente).
- Checkout pula dados pessoais se o cadastro tem nome, e-mail e CPF/CNPJ — mas em checkout de assinatura as flags de pular não valem (precisa dos dados e do endereço). — https://docs.abacatepay.com/pages/cobrar/checkout
- **Cobrança de cartão transparente exige** `customer.name`, `customer.email`, `customer.taxId`, `customer.cellphone` em toda chamada (inclusive com `cardToken`).
- Webhooks trazem CPF/CNPJ mascarado; completo "depende de liberação para a sua conta".
- Busca: `GET /v2/customers/get` por `id`, `email` ou `taxId`; `GET /v2/customers/list`.

## 10. Taxas, prazos de recebimento, chargeback

- **Taxas de cartão de crédito publicadas** (https://www.abacatepay.com/pricing, lida em 10/12/2026): sem mensalidade; "5,42% a 17,37% + R$ 0,60", variando com prazo e parcelas. Por prazo (faixa 1x–12x): D+1 5,42%–17,37%; D+7 5,03%–16,97%; D+15 4,50%–16,44%; D+30 3,50%–15,45%; sempre + R$ 0,60. À vista em D+1: 5,42% + R$ 0,60. "Assinaturas: [...] com as mesmas taxas do Pix e do cartão." As taxas efetivas da conta ficam em **Perfil → Taxas** e podem ser negociadas por volume. — https://docs.abacatepay.com/pages/comecar/taxas
- **Prazos de recebimento:** D+1, D+7, D+15 ou D+30, escolhido na ativação; após uma troca, a próxima só em 30 dias. — https://docs.abacatepay.com/pages/pagamentos/cartao-de-credito
- **Taxa no reembolso:** não volta. — https://docs.abacatepay.com/pages/comecar/taxas
- **Chargeback:** status `UNDER_DISPUTE`; acompanhar em **Financeiro → Disputas**; webhooks `checkout.disputed` / `transparent.disputed` (status `UNDER_DISPUTE`, depois `PAID` se ganha ou `REFUNDED` se perdida) e `checkout.lost` / `transparent.lost`. Disputa em cobrança de cartão de assinatura **cancela a assinatura** (`dispute_opened`). API de disputas (`GET /v2/disputes/list`, `GET /v2/disputes/get`, envio de evidências) lançada em 08/12/2026, mas o envio de evidência pela API é descrito para **MED de Pix**; para chargeback de cartão, campo `canSubmitEvidence` decide. **Taxa de chargeback: NÃO DOCUMENTADA / não publicada.** — https://docs.abacatepay.com/pages/webhooks/events/checkout, https://docs.abacatepay.com/pages/changelog/index

## 11. NFS-e

**NÃO DOCUMENTADO.** Nenhuma menção a nota fiscal / NFS-e na documentação nem na página de preços. Tratar como não emite.

## 12. Split / afiliados

- **Split:** **SUPORTADO só no Pix** do checkout transparente (`data.splits` com `subAccountId` `sacc_...` e `amount`, 1 a 10 subcontas), com subcontas liberadas pelo suporte. **Split em cartão: NÃO SUPORTADO** ("Só no Pix do checkout transparente"). — https://docs.abacatepay.com/pages/dinheiro/subcontas-e-split
- **Afiliados:** **NÃO DOCUMENTADO.**

## 13. Limitações, rate limits, erros

- **Rate limit:** 100 requisições/segundo por loja (somando teste e produção) → `429 Too many requests`; headers `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`. — https://docs.abacatepay.com/pages/reference/introduction
- **Envelope de resposta:** `{ "data": ..., "success": true|false, "error": null|"mensagem" }`; valores sempre em centavos inteiros. — https://docs.abacatepay.com/pages/reference/introduction
- **HTTP:** `200`; `400` (regra de negócio e também "não encontrado"); `401` (chave: `Unauthorized`, `Invalid or inactive API key`, `API key has expired`, `IP address not whitelisted`, `API key version mismatch`, `Insufficient permissions`, `Invalid API call`); `403` (login da CLI em rota que tira dinheiro); `422` (schema); `429`; `5xx` (retry com backoff 1 s, 2 s, 4 s). — https://docs.abacatepay.com/pages/reference/introduction
- **Paginação:** cursor (`limit` 1–100, `after`, `before`, objeto `pagination`), filtros `startDate`/`endDate` no fuso America/Sao_Paulo. — https://docs.abacatepay.com/pages/reference/introduction
- **Erros específicos de cartão transparente:** `Invalid or expired card token`, `amount does not match the tokenized amount`, `Card token not found`, `Provide exactly one of token (ctok_) or cardToken`, `customer.taxId must be a valid CPF or CNPJ`, `CARD_TRANSPARENTS is not available for this store`, `Card payments are temporarily unavailable. Please try again later.` — https://docs.abacatepay.com/pages/transparents/card
- **Erros de assinatura:** `No subscription product with cycle found for billing`, `Subscription is not available for this store`, `Card installments are only available for semiannual and annual subscriptions`, `Subscription not found or not active`, `Total amount must be at least R$ 1.00`, `Subscription doesn't exists or not active.` — páginas `subscriptions/*`
- Outras limitações: só Visa/Mastercard; Apple Pay/Google Pay não disponíveis em assinaturas (`Apple Pay and Google Pay are not available for subscriptions`, changelog); ciclo não muda depois que a assinatura começa; cupom em assinatura só sem trial; não há renovação acelerada no Modo Teste.

---

## Lacunas para o caso do Zapet

1. **Pró-rata imediata de upgrade/instância extra no cartão da assinatura não existe.** O cartão salvo pela assinatura não expõe `cardToken`; `change-plan` não faz cobrança proporcional; `record-usage` só cobra na próxima renovação. Para cobrar na hora, seria preciso um segundo cartão/fluxo via checkout transparente (`cardToken`), com o cliente digitando o cartão de novo (com 3DS) no mínimo uma vez.
2. **Não há como criar uma assinatura nativa a partir de um `cardToken`** (NÃO DOCUMENTADO). Ou seja: não dá para ter um único cartão salvo servindo à assinatura nativa e às cobranças avulsas.
3. **Trial é do produto**, não por cliente. Trials diferentes (ex.: campanha de 14 dias) exigem produtos diferentes. Não há billing anchor nem como definir a data da 1ª cobrança por API.
4. **Reembolso da 1ª cobrança da assinatura não é possível pela API** — só dashboard (manual) ou Portal do cliente (cancela a assinatura na hora e não passa por aprovação). Também não há reembolso parcial. Com prazo de recebimento D+1, a venda pode já estar liquidada, e aí o reembolso no cartão não existe mais (vira Pix manual do saldo, com 2FA).
5. **Cancelar pela API é sempre imediato** (`NOW`); "cancelar no fim do ciclo" só pelo portal. O Zapet teria de controlar o "cancela ao fim do período" no próprio sistema e chamar `cancel` na data certa.
6. **Troca de cartão só pelo Portal do cliente** (não há rota de API).
7. **Zero-dollar auth fora do trial não existe**; no transparente o mínimo é R$ 1,00.
8. **Sem estado "inadimplente"**: durante as retentativas a assinatura fica `ACTIVE`; o Zapet precisa derivar o estado de `subscription.payment_failed`.
9. **Sem idempotência em cobrança de cartão** (`externalId` ignorado em CARD) — o Zapet precisa de controle próprio contra cobrança dupla.
10. **NFS-e não é emitida** (não documentado) — precisa de outro serviço.
11. **Testar o D7 é lento:** o Modo Teste não adianta renovações; com `trialDays` mínimo de 1, é preciso esperar 1 dia real.
12. Webhooks não trazem `nextChargeAt`/`currentPeriodEnd`; e o schema de `GET /subscriptions/get` contradiz o texto quanto a esses campos — confirmar em teste.

## Riscos

- **Liberações manuais da conta:** cartão (análise da adquirente), assinaturas em produção, checkout transparente de cartão (inclusive no Modo Teste) e repasse de taxa dependem de liberação/suporte. Sem isso, os erros `Subscription is not available for this store` / `CARD_TRANSPARENTS is not available for this store`.
- **Portal do cliente com reembolso automático:** se o Zapet expuser o portal (necessário para troca de cartão), o cliente pode reembolsar **qualquer** cobrança confirmada daquele checkout, sem aprovação e sem limite de 7 dias, e isso cancela a assinatura. Choca com a política "reembolso só da 1ª cobrança em até 7 dias".
- **Chargeback cancela a assinatura automaticamente** (`dispute_opened`); taxa de chargeback não publicada.
- **Taxa de cartão alta** em relação ao mercado (5,42% + R$ 0,60 à vista em D+1; 3,50% + R$ 0,60 em D+30) e não devolvida no reembolso.
- **Contradições na doc** (um produto x vários; só CARD x Pix; campos de `subscriptions/get`) indicam API em evolução rápida — validar no Modo Teste antes de codificar.
- **Ordem e duplicidade de webhooks:** `subscription.renewed` + `checkout.completed` para a mesma cobrança; ordem não garantida. Idempotência obrigatória no Zapet.
- **Fluxo híbrido (assinatura nativa + transparente para avulsas)** obrigaria o cliente a cadastrar o cartão duas vezes e manter dois "cartões salvos" que podem divergir (ex.: troca de cartão pelo portal só afeta a assinatura).
- **Fluxo 100% transparente (cardToken + agendador próprio)** resolveria pró-rata e reembolso pela API, mas perde trial R$ 0 (precisa cobrar ≥ R$ 1,00 na tokenização), perde retentativas automáticas e exige que o Zapet implemente toda a recorrência.
- Só Visa e Mastercard: clientes com Elo/Amex/Hipercard são recusados com a mensagem genérica.
- Apenas pessoa jurídica pode ter conta; verificação em até 3 dias úteis.
