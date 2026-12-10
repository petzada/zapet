# Alinhamento da SPEC com a documentação dos fornecedores (10/12/2026)

As referências fiéis de cada fornecedor estão nesta pasta. Cada uma cita a URL de onde tirou cada informação:

- WhatsMiau: `wm-overview.md`, `wm-instances.md`, `wm-messages-chat.md`, `wm-webhooks.md`, `wm-outros.md`
- Pagamentos: `abacatepay.md`, `woovi.md`
- E-mail: `millionsend.md`
- Infraestrutura: `stack.md`

**Regra:** o adapter de cada fornecedor (`packages/provider`, `packages/billing`, `packages/emails`) segue o que está nesses arquivos. Quando a doc não diz algo, isso fica marcado como "a validar no tenant interno" (D-109) e nunca é tratado como verdade.

Legenda: ✅ a SPEC já bate com a doc · 🔧 ajuste técnico, sem escolha (já aplicado) · ❓ virou enquete (com a decisão tomada) · 📌 pendência com o fornecedor

---

## 1. WhatsMiau

| # | SPEC | O que a doc diz | Ação |
|---|---|---|---|
| W1 | D-18 / §2.1: `instanceName` interno `zp_<tenant>_<id>` | Só aceita letras sem acento, números, `.`, `-` e `_`, até **40 caracteres**, e não pode ser alterado depois | 🔧 Nome interno `zp_<ulid>` (29 caracteres). O tenant fica só no banco do Zapet |
| W2 | §2.1: "webhook sem assinatura, sem retry" | Não há assinatura. A doc **não fala** de retry (nem para dizer que existe nem que não existe). Os logs ficam 24 h e não dá para reenviar dali. `webhook.headers` aceita até 20 cabeçalhos próprios. Sem `webhook.events`, nenhum evento é entregue | 🔧 O `apps/ingress` exige um segredo nosso, enviado em `webhook.headers`, e só responde 2xx depois de gravar o evento na Queue. Toda instância é criada com a lista completa de eventos. 📌 Perguntar ao WhatsMiau se ele retenta entregas |
| W3 | D-24: evento `instance.qr_updated` | Não existe evento de QR. O QR só sai por `GET /instance/connect/:name` (ou pelo PNG). A validade do QR não está documentada | ❓ → D-119: sai da SPEC |
| W4 | D-24: evento `call.received` | O evento `call` aparece marcado "Somente Evolution", e a área de Ligações é "Experimental", dependente de `CALLS_ENABLED=true` no core | ❓ → D-119: sai da SPEC |
| W5 | D-78: `sent → delivered → read \| failed` | `messages.update` só traz `DELIVERY_ACK` e `READ`. A resposta de envio não tem exemplo nem código HTTP documentado. O que a própria instância envia volta em `messages.upsert` com `fromMe: true` | 🔧 `sent` significa resposta 2xx do fornecedor, confirmada pelo eco `fromMe`. `message.failed` sai de erro síncrono ou de timeout sem eco em 60 s. Nunca há reenvio automático ao fornecedor, porque ele não tem idempotência e isso duplicaria a mensagem |
| W6 | D-93.7: `reason` = `logged_out`, `replaced`, `session_terminated`, `account_suspended`, `provider_error` | `connection.update` traz só `open`/`close` e um `statusReason` numérico **sem tabela** (a doc diz "200 = sucesso" e dá `408` de exemplo). A suspensão aparece só pela REST (`suspension_reason`, HTTP 423) | 🔧 O enum continua aberto (D-93.15) e ganha `unknown`. O mapeamento dos códigos é confirmado no tenant interno. Até lá, o gatilho "3 `logged_out` em 7 dias" da D-103 conta só os casos confirmados |
| W7 | D-19: 9º dígito por "consulta de existência" | `POST /chat/whatsappNumbers` existe, mas o formato da resposta e o tratamento do 9º dígito não estão documentados | 🔧 Mantido. O formato é validado no tenant interno antes da F2 |
| W8 | D-19: unificar LID e telefone | O LID é opaco e nunca deve ser convertido em telefone. Quando o mapeamento existe, chegam `remoteJid` e `remoteLid` juntos; sem ele, só o LID | ✅ Bate com a D-19. O `phone` fica `null` enquanto o mapeamento não chega |
| W9 | D-22: tipos de envio | Existem texto, mídia, áudio, lista, botões (no máximo 3, de um único tipo: `reply`, `url` ou `pix`), sticker, localização, contato, enquete (2 a 12 opções), reação, vídeo redondo e status. O payload do clique em botão e do voto de enquete (`pollUpdateMessage`) **não está documentado** | ✅ Os tipos batem. 🔧 `buttons` e `poll` são liberados na API só depois de o payload da resposta ser confirmado no tenant interno |
| W10 | D-22: operações além de enviar | A doc também tem editar, apagar para todos, marcar como lida, "digitando/gravando", verificar número, foto de perfil, gerenciar grupos, comunidades e canais | ❓ → D-120: entram todas |
| W11 | D-23: mídia por `url`, `base64` ou `media_id` | O fornecedor só aceita URL pública. O corpo da requisição tem limite de 4 MiB. O tamanho máximo de mídia não está documentado | ✅ O Zapet converte tudo em URL assinada do R2. 🔧 O limite de 16 MB (D-93.17) é validado no tenant interno |
| W12 | D-20: mídia recebida guardada por 30 dias | Ela chega como `mediaUrl` no storage do WhatsMiau (`saveMedia` vem ligado por padrão), e o prazo dessa URL não está documentado | 🔧 O `apps/ingress` copia a mídia para o R2 assim que recebe o evento |
| W13 | D-15: Inbox com `/chats` e `/contacts` | Não há listagem de chats nem de contatos. Nome e foto chegam por `contacts.upsert`. O histórico só vem por `messages.set`, com `syncFullHistory`, que **só pode ser definido na criação** | ❓ → D-118: sem histórico, `syncFullHistory: false` |
| W14 | D-93.8: reconciliar mensagens perdidas | Não há reenvio. `POST /chat/syncMessages` pede uma âncora, traz no máximo 500 mensagens e a doc pede para "não usar para extração em massa". O MCP Histórico é pago por vaga e não informa retenção | 🔧 Sem reconciliação no MVP. A defesa é um ingress que não cai (W2) mais o alerta de silêncio. `syncMessages` fica só para o suporte, caso a caso |
| W15 | D-107: código de pareamento | `GET /instance/connect/:name?number=55…` devolve `pairingCode`, mas a validade não aparece na doc | ✅ Validade sem resposta na doc nem no FAQ; a tela renova o código a cada 60 s, sem contador (D-128) |
| W16 | D-34 / D-93.12: troca de número na mesma instância | O `logout` mantém a instância, e o `connect` aceita outro número. `connection.update` com `open` traz `wuid` | ✅ `instance.phone_changed` nasce da comparação do `wuid` |
| W17 | D-42: no D5, `logout` + `delete` | O `delete` funciona em duas fases e pode responder 404, 409 ou 502 (este último quer dizer "tente de novo"). A doc não diz se o `delete` encerra a cobrança da vaga | 🔧 O job do D5 tenta de novo enquanto receber 502 e aceita 404 como concluído. 📌 Já estava nas pendências: confirmar a cobrança no `delete` |
| W18 | D-75 / suspensão da conta mestre | `suspension_reason` pode ser `administrative`, `billing_past_due`, `billing_ended` ou `billing`. `connect` responde 423 | 🔧 Um 423 do fornecedor vira `503 provider_unavailable` mais um alerta crítico no Telegram, já que a conta mestre é uma só |
| W19 | D-49: rate limit próprio | O fornecedor não documenta rate limit nem 429 | ✅ O nosso limite (10 msg/s) é a única proteção |
| W20 | Opções da instância (`rejectCall`, `groupsIgnore`, `alwaysOnline`, `readMessages`) | Existem na criação e no `update` | ❓ → D-120: entram todas |

## 2. AbacatePay (cartão)

| # | SPEC | O que a doc diz | Ação |
|---|---|---|---|
| A1 | D-86 / D-44: extra e upgrade cobrados na hora | A assinatura nativa **não expõe o cartão salvo** (`cardToken`). `change-plan` só vale na próxima cobrança e não faz pró-rata. `record-usage` também só soma na próxima | ❓ → D-114: recorrência própria pelo checkout transparente |
| A2 | D-38 / D-89: reembolso da 1ª cobrança em até 7 dias | A API **não reembolsa** cobrança de assinatura; isso só é possível pelo painel ou pelo Portal do cliente, que reembolsa sem aprovação e cancela a assinatura. Cartão já liquidado só pode ser devolvido por Pix manual. Não há reembolso parcial | ❓ → D-114 (recorrência própria) e D-115 (D+1) |
| A3 | D-08: trial de 7 dias | O trial é definido **no produto** (`trialDays`), com validação de R$ 0,00 só no checkout hospedado. No transparente, o valor mínimo é R$ 1,00 | ❓ → D-114: recorrência própria pelo checkout transparente |
| A4 | D-42: retentativas | Na assinatura nativa: `retryPolicy` de 1 a 10 tentativas. Esgotadas as tentativas, a assinatura vai para `CANCELLED` e não volta. No transparente não há retentativa automática | ❓ → D-114: recorrência própria pelo checkout transparente |
| A5 | — | Só aceita Visa e Mastercard. Cartão, assinaturas e checkout transparente dependem de **liberação manual da conta**. Não há idempotência em cobrança de cartão. A NFS-e não é documentada | 🔧 O checkout avisa "Visa ou Mastercard". ✅ Cartão e transparente já liberados (D-123). 🔧 O Zapet grava a tentativa antes de cobrar e nunca repete a cobrança depois de um timeout sem consultar antes |
| A6 | — | O changelog de 17/11/2026 diz que as assinaturas do AbacatePay também aceitam Pix Automático, mas a própria referência contradiz isso (só CARD) | ✅ Mantida a D-106 (Pix pela Woovi). Fica anotado como plano B, caso a Woovi trave |

## 3. Woovi (Pix Automático e Pix avulso)

| # | SPEC | O que a doc diz | Ação |
|---|---|---|---|
| P1 | D-106: trial de 7 dias no Pix Automático | Funciona na **jornada 2** (`ONLY_RECURRENCY`) com `dayGenerateCharge` em D+7, já que o mínimo é de 3 dias. A Woovi agenda a cobrança 4 dias antes, então o mandato precisa estar aprovado até D+3, ou a cobrança falha (`MSUC`). A jornada 3 cobra no próprio dia e não serve para o trial | 🔧 O número real só é liberado depois de `PIX_AUTOMATIC_APPROVED`, e o trial conta a partir dessa aprovação. Se o QR expirar antes da aprovação, a pessoa gera outro (o prazo de aprovação na jornada 2 não está documentado) |
| P2 | D-44 / D-86: subir o valor | `PUT /subscriptions/{id}/value` só funciona se o mandato nasceu com `minimumValue`. O pagador define um teto no app do banco, e uma cobrança acima dele é recusada (`AM02`) | ❓ → D-116: teto = valor do plano, nova autorização ao subir |
| P3 | D-42: retentativas | `THREE_RETRIES_7_DAYS` faz até 3 tentativas em 7 dias, que é a regra do BC. Esgotadas, a assinatura é cancelada e o motivo não é informado (`EXPR`) | 🔧 A régua 2/5/30 continua valendo. Depois do cancelamento pela Woovi, voltar exige uma nova autorização (QR) |
| P4 | D-38: reembolso da 1ª cobrança | O reembolso de cobrança avulsa está documentado (total ou parcial). O de **parcela do Pix Automático não está** (o candidato é `POST /api/v1/refund` com o `endToEndId`) | ✅ Já funciona no Garimpo: `POST /api/v1/refund` com `cobr.endToEndId` de `GET /api/v1/installments/{id}` (D-123) |
| P5 | D-86: Pix avulso por QR | Suportado: `POST /api/v1/charge`, com expiração, e reembolso por `POST /charge/{id}/refund` | ✅ |
| P6 | Checkout | O Pix Automático **exige o endereço** do cliente, e a tela de checkout não pede endereço | 🔧 Quando a pessoa escolhe Pix, o checkout passa a pedir CEP e número, preenchendo o resto pelo CEP. Tela `checkout.html` ajustada (folha S1, "Passo 2 · Pix Automático"), junto com "Visa ou Mastercard" e a validação de R$ 1,00 |
| P7 | D-88: NFS-e | A Woovi emite NFS-e por API (`POST /api/v1/invoice`, R$ 0,99 por nota) a partir de um valor e de um cliente, sem precisar de uma cobrança Woovi. A integração é liberada pelo chat, com certificado A1 | ❓ → D-117: decidir no fim do beta |
| P8 | — | Webhook com assinatura `x-webhook-signature` (chaves públicas em `GET /api/v1/webhook/public-keys`), 8 retentativas e sem ordem garantida. O SDK Node não cobre o Pix Automático. Não use a página `woovi-prompts`, que cita eventos que não existem | 🔧 HTTP direto, idempotência por `globalID` e verificação de todas as chaves públicas |

## 4. MillionSend (e-mail)

| # | SPEC | O que a doc diz | Ação |
|---|---|---|---|
| M1 | D-96 | Tem API transacional: `POST https://api.millionsend.com/emails`, `Authorization: Bearer ms_…`, `Idempotency-Key`, 600 req/min por chave. A API é compatível com a do Resend | ✅ 🔧 Chave `sending_access` restrita a `zapet.com.br`. Por ser compatível com o Resend, o próprio Resend vira o plano B com o mesmo adapter |
| M2 | Link mágico (D-30) | O rastreamento de clique reescreve links e detecta pré-carregamento | 🔧 Rastreamento de abertura e de clique **desligado** no domínio |
| M3 | D-62: "dados hospedados no Brasil" | A região SES é escolhida por domínio, e o `sa-east-1` existe no enum, mas não foi confirmado na nuvem deles. A empresa é dos EUA (Wyoming) | 🔧 Pedir `sa-east-1`. Se não houver, a frase passa a ser "banco e arquivos no Brasil", e o e-mail entra no DPA como transferência internacional |
| M4 | — | O produto é recente (repositório com 311 estrelas, termos de outubro de 2026). O plano grátis permite 100 e-mails por dia | ✅ Cabe no beta. O risco está anotado e o plano B é o M1 |

## 5. Infraestrutura

| # | SPEC | O que a doc diz | Ação |
|---|---|---|---|
| S1 | D-55: MCP remoto | `McpAgent` está **depreciado**. O caminho atual é `createMcpHandler` (Streamable HTTP) | 🔧 `createMcpHandler` mais o plugin `mcp()` do Better Auth como servidor OAuth, sem misturar com `oauthProvider()`. Assim, usuários e organizações ficam numa só fonte |
| S2 | D-57: Better Auth com Postgres | O guia do Better Auth para Workers proíbe manter conexão aberta no escopo do módulo, mesmo via Hyperdrive | 🔧 Instância de auth e cliente `pg` criados por requisição. Validar com teste de carga na F0 |
| S3 | D-56 / D-62: RLS por tenant | A PlanetScale não documenta RLS, e o pool do Hyperdrive não aceita estado de sessão (`SET` comum) | ❓ → D-121: RLS mantida via `SET LOCAL` |
| S4 | D-56: particionamento e branching | `pg_partman` é suportado. A branch nasce sem schema e sem dados, e não há merge automático de schema | ✅ Particionamento mantido. 🔧 Migrations são aplicadas por script no CI, sem depender de branch (isso combina com a D-109) |
| S5 | D-56: São Paulo | `aws-sa-east-1` está disponível | 🔧 Placement hint `aws:sa-east-1` no Worker da API |
| S6 | D-93.17: mídia por URL assinada de 24 h | A URL pré-assinada do R2 sai no domínio `*.r2.cloudflarestorage.com`, e o lifecycle pode levar até cerca de 48 h para apagar | 🔧 Para o fornecedor, URL pré-assinada do R2. Para o cliente, `media.zapet.com.br` servido por Worker com token nosso (o fornecedor não aparece). Um cron apaga o que passou do prazo |
| S7 | D-55: Queues com 8 tentativas em 24 h | `max_retries = 7`, backoff manual por `msg.attempts`, DLQ e entrega at-least-once | ✅ 🔧 `ack` e `retry` mensagem a mensagem |
| S8 | D-101: Turnstile | O modo invisível existe e exige citar o Turnstile Privacy Addendum na política de privacidade | 🔧 Anotado na F1-06 (privacidade) |
| S9 | D-58: site com prerender | O fallback do React Router é `__spa-fallback.html`, enquanto a Cloudflare serve `index.html`. A busca do Fumadocs precisa de `staticGET` | 🔧 Anotado na fatia do site |
| S10 | D-61: suboperadores no DPA | A lista atual tem WhatsMiau, Cloudflare, PlanetScale, AbacatePay e Anthropic | 🔧 Entram Woovi, MillionSend e Sentry |

## 6. Garimpo: cobrança já em produção (referência para portar, D-127)

Código em `Desktop/garimpo/shared/pagamento` (clientes AbacatePay e Woovi), `shared/assinatura` (estados e régua) e `motor/src/cobranca` (rotina, conciliação, avisos).

| Tema | Como o Garimpo faz | No Zapet |
|---|---|---|
| Cartão | Checkout transparente v2 por `fetch`: `abacatepay.js` → `ctok_` (60 s, uso único) → a 1ª cobrança devolve o `cardToken`; uma rotina de hora em hora cobra o `cardToken` | Igual (D-114). Diferença: o Zapet valida com R$ 1,00 estornado no início do trial, como o Garimpo faz na troca de cartão |
| Idempotência no cartão | Chave própria em `metadata` antes de cobrar; conciliação por `GET /transparents/list` quando não há resposta | Igual, com a marca `zapet_cobranca` (D-126) |
| Pix Automático | `POST /api/v1/subscriptions`, `PIX_RECURRING`, `MONTHLY`, `PAYMENT_ON_APPROVAL`, `THREE_RETRIES_7_DAYS`, valor fixo, `dayGenerateCharge` = hoje em UTC | Trial na jornada 2 (D-116); upgrade e extra na `PAYMENT_ON_APPROVAL` (D-124) |
| Mudança de valor no Pix | Encerra a recorrência e pede outra | Igual (D-124) |
| Reembolso | Cartão: `POST /transparents/refund` pelo total; se já liquidado, Pix manual e "só registrar". Pix: `POST /api/v1/refund` com `endToEndId`; não há API que confirme a devolução, então vira alerta | Igual (D-115, D-123); o agente de suporte abre o pedido e o admin conclui |
| Webhooks | AbacatePay: `X-Webhook-Secret` + `X-Webhook-Signature` (HMAC-SHA256 em base64 com a chave pública fixa). Woovi: RSA-SHA256 em `x-webhook-signature`, com reserva em `GET /api/v1/webhook/public-keys` (cache de 1 h). Índice único `(provedor, id)`. Sempre consulta a API antes de aplicar | Igual |
| Dados do cliente | AbacatePay: nome, e-mail, CPF/CNPJ e celular. Woovi: tudo isso mais o endereço completo (CEP pela ViaCEP ou BrasilAPI, número "s/n" se vazio) | Igual (o checkout pede CEP e número só no Pix) |
| Ambiente | Produção com chaves reais; sandbox da Woovi abandonado; dev com simulador | Igual (D-109, D-123) |

**Lições que vêm junto (D-127):**
- A Woovi valida `dayGenerateCharge` pelo dia em UTC. Entre 21h e 0h de Brasília, mandar o dia de Brasília dava 400.
- A borda Cloudflare da Woovi às vezes devolve o desafio "Just a moment". Repetir com pausas de 400 e 1.200 ms e mandar um `User-Agent` próprio.
- O `comment` da recorrência precisa ter menos de 30 caracteres, sem emoji nem travessão.
- A doc da Woovi alterna entre `pixRecurring` e `pixRecurringOptions`.
- A Woovi desiste do aviso depois de ~42 min. Uma conferência a cada 5 min consulta as parcelas.
- O aviso da Woovi pode chegar antes de a parcela aparecer na consulta: reprocessar por até 30 min.
- O QR de autorização continua válido depois da reserva de 24 h, por isso o Garimpo aplica um teto de 3 dias.
- O AbacatePay ignora `description` e `externalId` no cartão, recusa caracteres tipográficos ("Disallowed character"), manda todo evento da conta para todo webhook e não guarda cartão sem cobrar.
- `createdAt` sem fuso dá 3 h de erro no Worker.
