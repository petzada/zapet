# Revisão adversarial da spec — 2026-12-09

Três revisões independentes (DX/API, UX/UI, monetização/negócio) sobre `SPEC.md` (D-01 a D-75), `DESIGN.md` e as 11 telas, mais a leitura do Claude. Itens repetidos entre revisores foram fundidos. Gravidade: **C** crítico, **A** alto, **M** médio.

A conclusão geral: **o caminho completo "cadastro → app em produção pagando" não fecha hoje em nenhuma das três portas do onboarding**, e **a margem real é cerca de metade da usada na spec**. O resto é ajuste.

---

## Parte 1 — Correções sem decisão (aplicar direto)

São erros ou contradições com uma resposta óbvia. Viram texto na spec e ajuste nas telas.

| # | Onde | Correção |
|---|---|---|
| 1 | D-52 × Início passo 3 × Webhooks | **O prompt do Lovable manda criar `POST /api/zapet/webhook` num SPA que não tem rota POST.** O endpoint certo é a Edge Function do Supabase (`https://<ref>.supabase.co/functions/v1/zapet-webhook`) com `verify_jwt = false`. Corrigir prompt, exemplos de URL e `hint` específico quando a URL for `*.lovable.app` ou o 401 vier do Supabase. |
| 2 | Inbox 01/02 × D-19 | A tela mostra `5511981234567@c.us` (JID), que a D-19 proíbe. Trocar por `chat_…` em tudo. |
| 3 | Conta, Instâncias, Checkout × D-09 | As telas oferecem "Agência a partir de R$ 17" para 12–13 instâncias; a D-09 só libera R$ 17 acima de 50. Ver decisão M-2. |
| 4 | D-67 | **Conta errada:** 200 Solos × R$ 37 = R$ 7.400, não R$ 10 mil. São ~270 Solos (ou ~68 novos pagantes/mês com vida média de 6 meses). |
| 5 | D-36 × D-38 × DESIGN | D-36 diz "cliente pede NF pelo painel"; a decisão de 09/12 é "nada nas telas". Ver decisão N-1 (há um problema legal). |
| 6 | D-21 × D-75 × Playground | O 503 usa `message`, que não existe no D-21; 429 e 503 sem `type/title/status/request_id`. Todo erro em problem+json completo + header `Retry-After`. **Catálogo fechado de `code`** como enum na OpenAPI e no `llms.txt`. |
| 7 | D-47/D-49 × SDK | O SDK faz retry sem idempotência → mensagens duplicadas. **O SDK gera `Idempotency-Key` em todo POST** e reusa nos retries. Mesma key com body diferente → `422 idempotency_key_reused`. O dedupe de 10 s vira rede só para quem não manda key; resposta `200` com `Zapet-Duplicate-Of`. |
| 8 | D-75 | "A mensagem não foi enviada" pode ser falso num timeout. Texto: "estado desconhecido; repita com a mesma `Idempotency-Key`". |
| 9 | D-18 × D-52 | Prompts e snippets usam **`ZAPET_INSTANCE_ID` como env var**, nunca o id literal. Erro dedicado `409 instance_mode_mismatch` ("este id é do modo teste; sua key é de produção"). |
| 10 | D-24 | Envelope único do evento na OpenAPI: `id`, `type`, `created_at` (ISO UTC), `livemode`, `project_id`, `instance_id`, `connected_phone`, `api_version`, `from_me`, `source` (`api/phone/playground`). Garantia documentada: **at-least-once, sem ordem, dedupe por `evt_id`**. |
| 11 | D-24 | `instance.disconnected` ganha `reason` neutro: `logged_out`, `replaced`, `session_terminated` (cobre ban sem afirmar), `account_suspended`, `provider_error`. |
| 12 | §2.1 × D-55 | O WhatsMiau não faz retry: **Worker de entrada mínimo e separado** (valida e grava em Queue), com deploy independente da API. Alerta de "silêncio anormal" por instância. Perguntar ao WhatsMiau se dá para buscar histórico e reconciliar. |
| 13 | D-24 × D-42 | Backlog de webhooks pausados: TTL de 72 h, envelope com `redelivered: true` e escolha no reenvio ("todos", "últimos N", "descartar"). A receita de bot (D-53) já ignora mensagens velhas, grupos e `from_me`. |
| 14 | D-26 | **Números mágicos no sandbox** (como cartões de teste da Stripe): `…-0400` sem WhatsApp, `…-0409` desconectada, `…-0429` rate limit, `…-0500` falha assíncrona. No `llms.txt`. |
| 15 | D-63 × D-40 × Webhooks | O log de entregas guarda o texto por 30 dias, e o agente de suporte o lê. **Modo só relay mascara o payload após a entrega**; a tool do agente devolve logs sem `message.*`. |
| 16 | D-34 × D-13 × Instâncias | Trocar número na mesma instância: `instance.phone_changed` + pergunta "arquivar a Inbox anterior?". Mover de projeto: confirmação listando keys e webhook afetados. |
| 17 | Telas | Unificar rótulos: Conectada/Desconectada; plano na lateral como "Constructor · 12/10 (2 extras)"; "Pix"; datas dd/mm; corrigir "Solo · 3 de 3"; "Instâncias de teste 1 de 1" × "sem limite"; um caso de referência com uma data de ciclo só (Conta × Suspensão divergem). |
| 18 | Telas → spec | Números que só existem nas telas viram decisão: timeout do webhook (8 s), retenção do log (30 dias), mídia até 16 MB, limite de instâncias de teste. Definir o contrato da **mídia recebida** (URL assinada, prazo, `GET /v1/media/{id}`). |
| 19 | Checkout × D-60 | Aceite passivo ("Ao confirmar você aceita") não é clickwrap. **Checkbox obrigatório** no cadastro e no checkout, versão e data gravadas. |
| 20 | Kill-switch D-33 | Estado próprio: `403 account_suspended`, faixa vermelha neutra ("Conta pausada pela equipe do Zapet") e atalho para ticket. |
| 21 | Suspensão × D-42 | Durante a suspensão, `GET` da Inbox, exportação e keys `zp_test_` continuam funcionando; só envio e webhooks param. |
| 22 | D-50 | Paginação: `starting_after` na entrada e `next_cursor` na saída se contradizem. Padronizar `starting_after`/`ending_before`, ordem decrescente por padrão e `since` para sincronização. |
| 23 | D-48 × SDK | Enums abertos no SDK (`| (string & {})`) para que um evento ou status novo não quebre `switch` exaustivo. |

---

## Parte 2 — Decisões (a rodada de enquetes)

### Bloco 1 · Contrato da API e DX

- **D1 (C) · O MCP envia mensagem?** D-28 diz que não; D-03, a tela Início e o checklist mostram "manda um oi pelo MCP". A porta quebra exatamente no momento da North Star.
- **D2 (C) · Escopos de key, criação de instância e auth do MCP.** A key é de projeto, a cobrança é da conta, o MCP cria instâncias e nada impede um agente em loop de gerar 15 extras. Falta escopo, `402 quota_exceeded` e como o MCP autentica (key colada no `mcp.json` vai para o git).
- **D3 (C) · Envio síncrono ou fila?** Não existe `failed`; a tela já mostra 201 "sent" seguido de falha. Fornecedor lento + Edge Function com timeout curto.
- **D4 (A) · Key de produção no navegador.** A tela só avisa. CORS não está decidido. Key vazada = spam = ban do cliente e risco para a conta mestre.

### Bloco 2 · Produto e UX

- **D5 (C) · Projetos.** Só existem como etiqueta: não dá para criar/renomear; webhook é 1 por modo, não por projeto; o checkout cria instância "sem projeto" que nenhuma key alcança.
- **D6 (C) · Passagem do teste para a produção.** Depois do QR o app continua em `zp_test_`, o webhook de produção está vazio e a tela diz "4 de 4, está no ar".
- **D7 (A) · A 1ª mensagem do sandbox chega no celular?** Hoje é simulada: a métrica fica verde sem a pessoa ver nada no telefone.
- **D8 (A) · Avisos fora do painel.** Número caiu ou webhook pausado só aparecem dentro do painel.

### Bloco 3 · Monetização

- **D9 (C) · Margem real.** Com imposto (Simples 6% ou 15,5%), taxa, infra, Inbox e IA, o Solo cai de R$ 23 para R$ 16–20; o Constructor de R$ 120 para R$ 68–92; Solo com afiliado ~R$ 9. Instância pesada (4 mil msg/dia) pode custar R$ 8–17 só de infra.
- **D10 (C) · Agência a R$ 17 nas telas.** Margem de R$ 0,50–2 por instância; a tela convida um cliente de R$ 326 a pagar R$ 204.
- **D11 (A) · Extras e Pix Automático.** Extra e upgrade são cobranças avulsas variáveis (contradiz D-44); Pix Automático tem teto (R$ 37) e agenda; não há limite de extras.
- **D12 (C) · Abuso e conta mestre.** Política liberal + troca de número grátis + 10 msg/s = máquina de rodar chips banidos. Um cliente derruba todos.

### Bloco 4 · Negócio, jurídico e operação

- **N1 (C) · Nota fiscal.** Prestador de serviço emite NFS-e a cada serviço cobrado, pedida ou não; "sob demanda" é omissão de receita. Compatível com "nada nas telas"?
- **N2 (A) · Reembolso e trial.** Dá para fazer upgrade no trial para Constructor, usar 10 instâncias por 7 dias e pedir reembolso. Quem já usou o trial vê "assine com reembolso em 7 dias" — um segundo trial.
- **N3 (A) · Afiliados.** 20% do bruto = ~45% da margem real do Solo; 30 dias de retenção não cobrem chargeback (até ~120 dias); autoindicação.
- **N4 (M) · Operação do fundador.** Kill-switch, preço da Agência, NF, tickets, disjuntor de reembolso e visão do tenant não cabem em comando de Telegram.
- **N5 (C) · Meta e canais.** Com a margem real, o CAC máximo é R$ 33–40 (R$ 11–14 por trial). Trial com cartão via Meta Ads deve custar mais. Ads para Solo não se paga.

---

## Parte 3 — Superfícies que faltam (trabalho de desenho, sem decisão)

- Login, cadastro, link mágico (estados de erro), as 2 perguntas da D-32 e onde pedir o WhatsApp
- Widget de suporte com IA: conversa, card de confirmação de ação (D-40), ticket aberto, fallback
- Configuração do MCP e autorização da CLI `zapet listen`
- Configurações da instância (Inbox ligada/desligada, excluir, "excluídas recentemente")
- Menu do avatar (Conta, Tema, Sair) e item "Ajuda"
- Preferências de notificação
- E-mails: link mágico, boas-vindas, trial D5/D6, recibo, cobrança falhou/D2/D5/D25, webhook pausado, número caiu, exportação pronta
- 404/500, sessão expirada
- Celular mínimo: login, pagar fatura, status e reconectar por código
- Tema escuro das telas principais
- Site, landing com lista de espera e página de preços
- ~~**Log de requisições da API no painel**~~: removido em 10/12/2026 (ver D-93.18 no SPEC)

## Parte 4 — Ações do fundador que viram pré-requisito do plano de implementação

- **WhatsMiau, por escrito:** cobrança da vaga (mês cheio ou pró-rata? para ao `delete`?), tolerância a volume, limite de instâncias, aviso prévio de reajuste, busca de histórico. Se a vaga é cobrada pelo mês cheio, cada pagante carrega ~R$ 22 de trials não convertidos.
- **AbacatePay, prova técnica no sandbox:** recorrência com cartão salvo, validação sem cobrar, Pix Automático (teto, agendamento), cobrança avulsa, split, taxas reais, NFS-e.
- **Regime tributário:** Simples com Fator R ≥ 28% (6%) × sem (15,5%). MEI não serve.
- **Plano de contingência** se a conta de anúncios ou a conta no AbacatePay for bloqueada.

---

## Resultado da rodada (2026-12-09)

| Item | Decisão |
|---|---|
| D1 MCP | D-77: envia, com 3 limites (ligar por instância, 50/dia, só quem já conversou) |
| D2 Keys | D-76: sem escopo; 402 acima da franquia |
| D3 Envio | D-78: híbrido (até ~8 s síncrono, depois fila) |
| D4 Navegador | D-79: bloqueado no teste e na produção |
| D5 Projetos | D-80: contexto global, projeto padrão |
| D6 Produção | D-81: 5º passo no checklist |
| D7 1ª mensagem | D-82: entrega real pelo número de founder, só para o próprio cadastro |
| D8 Avisos | D-83: e-mail, ligado por padrão |
| D9 Preços | D-84: mantidos; margem real aceita |
| D10 Agência | D-85: sem preço na tela; piso R$ 22/R$ 19 |
| D11 Extras | D-86: pagar antes de liberar; 5 extras |
| D12 Abuso | D-87: kill-switch automático, sem limites fixos |
| N1 NF | D-88: manual em lote no beta, automática antes do lançamento aberto |
| N2 Reembolso | D-89: mantido (risco aceito) |
| N3 Afiliados | D-90: adiados |
| N4 Operação | D-91: admin mínimo atrás do Cloudflare Access |
| N5 Ads | D-92: só para agências |
| Parte 1 | D-93: 18 correções registradas |
