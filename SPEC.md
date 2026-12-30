# Zapet — Spec do produto

> Documento vivo. Cada decisão tem um ID (`D-xx`) para ser referenciada depois.
> Status: **em descoberta** (rodadas de decisão em andamento).
> Última atualização: 2026-12-12

---

## 1. Visão em uma frase

**Zapet é o jeito mais fácil e barato de colocar WhatsApp dentro de qualquer app feito com IA.**
Uma API de instâncias de WhatsApp, pensada para quem está começando no vibecoding, revendida sobre a infraestrutura do WhatsMiau, com DX/UI/UX como diferencial principal.

## 2. Contexto e premissas

| Item | Valor |
|---|---|
| Fornecedor | WhatsMiau Cloud (`https://api.whatsmiau.dev/v2`), revenda autorizada pelo dono |
| Custo por instância | **R$ 12/mês**, plano pós-pago, por vaga |
| Auth do fornecedor | Header `apikey`, uma chave para a conta inteira (sem escopo por instância) |
| Protocolo | WhatsApp Web (não oficial), padrão de rotas compatível com a Evolution API |
| Multi-tenant no fornecedor | **Não existe.** O isolamento por cliente fica 100% no Zapet |

### 2.1 Lacunas do WhatsMiau que viram oportunidade (ou trabalho) para o Zapet

| Lacuna | O que o Zapet faz |
|---|---|
| Sem multi-tenant/sub-conta | Camada de tenancy própria: `instanceName` interno opaco `zp_<ulid>` (o fornecedor aceita só `[A-Za-z0-9._-]`, até 40 caracteres, imutável), nome amigável só no Zapet |
| Webhook sem assinatura, retry não documentado, logs de 24h sem reenvio e "sem `events` = nada entregue" | Webhook relay do Zapet: assinatura HMAC, retry com backoff, logs longos, replay, todos os eventos ligados por padrão |
| Sem catálogo de erros | Erros padronizados, em português, com `hint` de como resolver e link para a doc |
| Sem listagem de chats/contatos nem download de mídia sob demanda | Possível recurso do Zapet: guardar os eventos e expor `/chats`, `/contacts` e `/messages` (decidido: D-15) |
| Sem rate limits documentados | Rate limit próprio por tenant (protege a conta mestre de banimento ou abuso) |
| Mídia só por URL pública | Possível upload direto no Zapet (multipart) com URL assinada repassada ao WhatsMiau (decidido: D-23) |
| Banimento por ser WhatsApp Web | Educação e guardrails na UX (aquecimento, limites, avisos), termos claros |

### 2.2 Risco de concentração
Toda a operação depende de um único fornecedor e de uma única API key. Mitigação: API própria do Zapet (D-02) para permitir trocar ou somar fornecedores (Evolution self-hosted, outro provedor) sem quebrar os clientes.

## 3. Mercado (pesquisa de 2026-12-09)

| Concorrente | Preço/instância/mês | Trial | DX para IA |
|---|---|---|---|
| W-API | R$ 19,90 (Lite) / R$ 29,90 (Pro) | 7 dias sem cartão | SDK, sem MCP |
| UAZapi | ~R$ 19 em pacote (entrada de R$ 38 com 2) | ? | MCP da comunidade |
| Whapi.Cloud | R$ 49 (promo, "de R$ 140") | Sandbox grátis + 5 dias | **MCP oficial, Agent Skills, prompts** |
| MegaAPI | ~R$ 70–100 | 10 dias sem cartão | Nada de IA |
| Z-API ("Omni") | R$ 89,99–99,99 por canal | 2 dias | SDKs, `llms.txt`, MCP da comunidade |
| Maytapi | US$ 24–29 | 3 dias | MCP próprio |
| Green-API | US$ 12+ | Dev grátis (3 chats) | MCP listado |
| Evolution (self-host) | VPS ~R$ 25–40 | — | MCPs da comunidade |

**Leitura:** o piso brasileiro é R$ 19–30 (W-API, UAZapi) e o "premium de DX" é a Whapi, a R$ 49. **Ninguém tem integração específica para Lovable, Bolt ou v0**, e só a Whapi leva a sério o kit para agentes de IA. Esse é o espaço do Zapet: **preço de W-API com DX acima da Whapi, em português.**

## 4. Decisões

### Rodada 1: posicionamento e forma do produto

- **D-01 · ICP:** *(ampliado pela D-132)* vibecoder iniciante (Lovable, Bolt, Cursor, Claude Code), **incluindo freelancers e agências pequenas** que constroem para clientes. Implicação: o produto precisa servir quem tem 1 instância e quem tem 30 (organização por projeto/cliente, cobrança que escala).
- **D-02 · Forma da API:** **só API própria simplificada** do Zapet. Sem rota de compatibilidade com a Evolution. O WhatsMiau fica totalmente escondido (nenhuma rota, erro ou payload do fornecedor vaza para o cliente).
- **D-03 · Caminho feliz do onboarding:** três portas, a mesma meta ("primeira mensagem enviada"):
  1. **Prompt pronto para IA**: copiar o prompt para Lovable, Cursor, Bolt ou Claude Code, com a key, o contexto da doc (`llms.txt`) e o webhook.
  2. **MCP server do Zapet**: conectar no Claude, Cursor ou Windsurf e operar por linguagem natural.
  3. **Playground visual** dentro do onboarding: enviar a primeira mensagem pela tela e ver o código equivalente.
- **D-04 · Trial:** **com cartão/PIX cadastrado** (detalhes de duração, limites e meio de pagamento na rodada 2).

### Rodada 2: precificação e cobrança

- **D-05 · Preço de referência:** **R$ 39,90 por instância/mês** (plano mensal, 1 instância). Posição: "premium acessível", abaixo da Whapi (R$ 49) e muito abaixo da Z-API (~R$ 99), justificado pela DX. Margem bruta de ~R$ 26 por instância (~65%) com custo de R$ 12 + ~R$ 1,50 de taxa.
- **D-06 · Modelo de cobrança:** **planos com franquia de instâncias** (estrutura das faixas na rodada 3).
- **D-07 · Gateway:** *(ajustado pela D-106)* **AbacatePay** para cartão de crédito e **Woovi** para Pix Automático.
  - ⚠️ Validar antes de construir: recorrência de cartão e de PIX (cobrança automática mensal), cobrança de valor variável (upgrade no meio do ciclo), webhooks de falha de pagamento, emissão de NFS-e (se não houver, usar NFE.io/eNotas à parte) e split para afiliados.
- **D-08 · Trial:** **7 dias, 1 instância completa**, com cartão ou PIX cadastrado. Avisos no D5 e no D6 (só e-mail no MVP, D-95), cancelamento em 1 clique.

### Rodada 3: planos

- **D-09 · Tabela de planos (mensal)** *(tabela substituída pela D-133)* — substitui o valor de referência do D-05 para o Solo:

| Plano | Franquia | Preço/mês | Preço por instância | Margem bruta estimada* |
|---|---|---|---|---|
| **Solo** | 1 instância | **R$ 37** | R$ 37,00 | ~R$ 23 (63%) |
| **Builder** | 3 instâncias | **R$ 97** | R$ 32,33 | ~R$ 58 (60%) |
| **Constructor** | 10 instâncias | **R$ 247** | R$ 24,70 | ~R$ 120 (49%) |
| **Agência** | sob demanda | **preço combinado**, fale com vendas (piso interno na D-85) | ≥ R$ 19 | ver D-84 |

  \* Custo de R$ 12/instância + taxa estimada do gateway. No Agência, o preço segue a D-85.

- **D-10 · Excedente:** *(substituída pela D-134)* instância acima da franquia custa **R$ 39,90 fixo** (pró-rata). É de propósito mais caro que o unitário de qualquer plano, para empurrar o upgrade. O painel mostra sempre a conta: "com o Constructor você pagaria R$ X a menos".
- **D-11 · Anual:** **sem plano anual no lançamento**. Reavaliar com 3 meses de dados de churn.
- **D-12 · Diferenciação:** *(substituída pela D-135)* **toda a API, o webhook, o MCP e o playground em todos os planos** (nenhum "Lite"). Os planos de cima ganham os "extras de agência" (link de conexão com marca própria, sub-contas por cliente, membros de time). O plano que libera isso fica para a rodada 4.

### Rodada 4: estrutura do produto

- **D-13 · Organização:** **Conta → Projetos → (instâncias, API keys, webhook, inbox)**. A franquia do plano é da conta inteira e as instâncias são distribuídas livremente entre os projetos.
- **D-14 · Link de conexão:** página pública de conexão (`conectar.zapet.dev/<token>`) **em todos os planos**, com a marca Zapet. **Constructor+** *(Agentes 3+, D-135)*: logo, cores e endereço próprio em `<slug>.zapet.dev` (subdomínio nosso, sem custo por endereço; o domínio da agência via Cloudflare for SaaS saiu, issue #78). O link só vale no endereço da agência dona dele; trocar o endereço deixa o antigo em quarentena de 30 dias. O link expira, pode ser revogado e mostra o status em tempo real (aguardando → conectado ✅).
- **D-15 · Dados: Inbox API já no MVP.** O Zapet guarda mensagens, chats e contatos de cada instância e expõe listagens (`/chats`, `/contacts`, `/messages`). Consequências:
  - Banco e storage por tenant, com política de retenção e LGPD (retenção e mídia na rodada 5).
  - É o maior diferencial técnico frente a W-API e UAZapi para quem constrói CRM.
  - Aumenta o escopo e o custo do MVP. É preciso medir o custo de storage por instância e checar se cabe na margem.
- **D-16 · Extras por plano (MVP):** *(tabela substituída pela D-135)*

| Recurso | Solo | Builder | Constructor | Agência |
|---|---|---|---|---|
| API completa, webhook, MCP, playground, Inbox API | ✅ | ✅ | ✅ | ✅ |
| Keys com escopo por projeto | ✅ | ✅ | ✅ | ✅ |
| Link de conexão (marca Zapet) | ✅ | ✅ | ✅ | ✅ |
| Link de conexão com marca própria | — | — | ✅ | ✅ |
| Membros de time | — | — | ✅ | ✅ |
| Painel do cliente final (white label) | — | — | — | ✅ |

### Rodada 5: contrato da API

- **D-17 · Idioma:** **inglês nas rotas, campos e `code` de erro**. Português na doc, no painel, no `message` dos erros e nos `hint`s. Motivo: os agentes de código geram código melhor com nomes convencionais, e a porta para LatAm fica aberta.
- **D-18 · Identificação da instância:** **sempre explícita no path**, com id imutável prefixado no estilo Stripe: `POST /v1/instances/inst_7Kx2.../messages`. O nome amigável serve só para exibição (renomear nunca quebra código). Auth com a key do projeto (`Authorization: Bearer zp_live_...`). Prompt, MCP e playground preenchem o id para o iniciante.
  - Motivos: padrão de mercado (Evolution, WhatsMiau, UAZapi, Z-API), previsibilidade para agentes, nada de "instância padrão" que quebra quando entra a 2ª instância, e o gateway roteia, limita e loga por instância sem ler o body.
- **D-19 · Destinatários e contatos:**
  - Entrada `to` flexível: telefone em qualquer formato (`(11) 99999-9999`, `11999999999`, `+55...`) ou `chat_id`. Regras: 10–11 dígitos = Brasil; `+`/DDI = internacional; ambíguo = erro `invalid_phone` com `hint`.
  - O 9º dígito é resolvido no servidor por uma consulta de existência no primeiro envio e fica em cache por instância.
  - Saída sempre como objeto: `{ "chat_id": "chat_...", "type": "user|group", "phone": "+5511999999999" | null, "name": "..." }`.
  - `chat_id` estável do Zapet: LID e telefone do mesmo contato se unificam, sem duplicidade no CRM do cliente. JID nunca é exposto.
- **D-20 · Retenção da Inbox:** *(substituída pela D-140)* **90 dias para texto e metadados, 30 dias para mídia**, igual em todos os planos. O webhook entrega tudo em tempo real para quem quiser guardar por mais tempo.

### Rodada 6: envio, mídia, erros e webhooks

- **D-21 · Erros:** **RFC 9457 (`application/problem+json`)**. Usamos os *extension members* que a própria RFC permite para não perder a didática:
  ```json
  {
    "type": "https://docs.zapet.dev/errors/instance_disconnected",
    "title": "Instância desconectada",
    "status": 409,
    "detail": "O WhatsApp da instância inst_7Kx2 foi desconectado do celular.",
    "instance": "/v1/instances/inst_7Kx2/messages",
    "code": "instance_disconnected",
    "hint": "Reconecte pelo link https://conectar.zapet.dev/abc ou chame POST /v1/instances/inst_7Kx2/connect",
    "request_id": "req_9fA3..."
  }
  ```
  `title`, `detail` e `hint` vêm em PT, `code` em inglês (D-17). O `type` é uma página real da doc, escrita para humanos e IA.
- **D-22 · Envio:** **rota única tipada** `POST /v1/instances/{id}/messages`. A chave presente define o tipo: `text`, `image`, `video`, `audio`, `document`, `sticker`, `location`, `contact`, `buttons`, `list`, `poll`, `reaction`. Mesmo modelo da Cloud API oficial da Meta.
- **D-23 · Mídia:** aceita **`url`**, **`base64`** ou **`media_id`** (de `POST /v1/media`, multipart). O Zapet hospeda o arquivo por 24h e repassa uma URL assinada ao fornecedor.
- **D-24 · Webhooks (MVP completo):**
  - Assinatura **HMAC-SHA256** (`Zapet-Signature: t=...,v1=...`, com proteção contra replay por timestamp).
  - **Retry com backoff exponencial**, até 8 tentativas em 24h. Endpoint desativado com aviso depois de falhas contínuas.
  - **Log visual** de cada entrega (payload, status e corpo da resposta do cliente, latência) + **reenviar** com um clique.
  - Botão **"Enviar evento de teste"**.
  - **Eventos próprios e estáveis** no formato D-19: `message.received`, `message.sent`, `message.status` (sent/delivered/read), `message.edited`, `message.deleted`, `instance.connected`, `instance.disconnected`, `group.participants_changed`. Todos ligados por padrão. *(`instance.qr_updated` e `call.received` saíram pela D-119: não existem no fornecedor.)*

### Rodada 7: ferramentas de DX

- **D-25 · SDK:** **só TypeScript/JS no MVP** (`npm i zapet`). Totalmente tipado, compatível com Node, Deno, Bun, Edge e Supabase Functions, com helper `zapet.webhooks.verify(req)`. Python fica para a v2. A OpenAPI 3.1 é pública e completa desde o dia 1.
- **D-26 · Modo de teste:** keys `zp_test_...` com **sandbox simulado**. As instâncias fake "conectam" na hora, aceitam todos os envios e geram webhooks simulados (incluindo "simular mensagem recebida" pelo painel). Custo zero para o Zapet e zero risco de ban durante o desenvolvimento. Os dados de teste e de produção ficam totalmente separados (toggle "Teste / Produção" no painel, como na Stripe).
- **D-27 · Webhook em dev:** **CLI** `npx zapet listen --forward localhost:3000/api/webhook` (túnel, como o `stripe listen`) + **inspetor ao vivo** no painel (eventos chegando em tempo real, sem servidor).
- **D-28 · MCP server do Zapet (escopo):**
  - ✅ Gerenciar instâncias e conexão (criar, QR/link, status)
  - ✅ Configurar webhooks e ver logs de entrega
  - ✅ Gerar código de integração contextualizado para a stack (Next, Supabase, Express...)
  - ❌ ~~**Não** envia nem lê mensagens no MVP~~ → **substituído pela D-77** (envia com limites; leitura segue fora): o MCP é uma ferramenta de **construção**, não de operação. Isso reduz risco de spam e de vazamento de conversas por agentes.

### Rodada 8: onboarding e marca

- **D-29 · Momento do pagamento:** o cadastro libera **o sandbox na hora, sem pagar**. O cartão ou PIX é pedido **só ao clicar em "Conectar meu WhatsApp de verdade"**, e aí começam os 7 dias de trial (D-08).
- **D-30 · Login:** **Google + link mágico por e-mail** (sem senha). O WhatsApp do usuário é pedido no onboarding, para avisos de trial/cobrança e como sinal anti-abuso.
- **D-31 · Marca:** **dev-tool limpo + mascote pet presente em quase tudo** (referências do usuário: Grok Bot, agentes.chat). Base de UI sóbria e precisa, para passar confiança a quem paga, e o mascote como "companheiro" ao longo da jornada: onboarding, estados vazios, carregamentos, sucesso, erros, avisos de cobrança. → Precisa de um `DESIGN.md` (direção visual, mascote, tom de voz) antes de qualquer tela.
- **D-32 · Primeira tela:** duas perguntas rápidas: **"O que você está construindo?"** (CRM, bot de atendimento, notificações, agente de IA, outro) e **"Com qual ferramenta?"** (Lovable, Cursor, Bolt, Claude Code, n8n, código próprio). Depois vem um **checklist de 4 passos personalizado**:
  1. Criar instância de teste
  2. Enviar a primeira mensagem (playground, prompt ou MCP, conforme a ferramenta)
  3. Receber o primeiro webhook
  4. Conectar o número real → trial
  
  O prompt e os snippets se adaptam à ferramenta escolhida (ex.: Lovable → prompt com Supabase Edge Function; Cursor → MCP + SDK).

### Rodada 9: política, banimento, suporte e fiscal

- **D-33 · Política de uso:** **liberal**. O risco de banimento é do cliente e está explícito nos termos, sem limites técnicos de envio.
  - ⚠️ **Risco registrado:** todas as instâncias ficam na mesma conta mestre do WhatsMiau, e a API deles prevê suspensão `administrative`. Um único cliente de disparo em massa pode gerar uma decisão administrativa que derruba **todos** os clientes do Zapet. Mitigações mínimas que não ferem a política liberal:
    1. Confirmar por escrito com o dono do WhatsMiau o que ele tolera (disparo em massa, volume).
    2. **Kill-switch por tenant** (suspender uma conta do Zapet sem afetar as outras), usado só se o WhatsMiau reclamar.
    3. Observabilidade por instância (volume, % de números novos) para saber **quem** é o problema se houver queixa.
- **D-34 · Banimento:** a vaga paga continua do cliente, que pode **conectar outro número na mesma instância sem custo**. O painel comunica **só a desconexão**, sem citar banimento.
  - Sugestão de texto neutro e verdadeiro: *"O WhatsApp encerrou a sessão deste número. Você pode reconectar este número ou conectar outro na mesma instância, sem custo."*, com um link "Por que isso acontece?" para um artigo sobre boas práticas. Sem afirmar a causa, mas sem esconder o caminho de prevenção, o que reduz reincidência e contatos com o suporte.
- **D-35 · Suporte:** **100% automatizado no lançamento**. Agente de IA (Claude Haiku, `claude-haiku-5-5`) dentro do painel, no estilo widget do Chatwoot, treinado na doc. Sem humano e sem comunidade por enquanto. O agente também executa **ações críticas** (ex.: reembolso dentro do prazo). Limites, permissões e segurança vão para a rodada 10.
- **D-36 · Nota fiscal:** *(substituída pela D-88)* **emissão sob demanda** no lançamento (o cliente pede pelo painel ou pelo agente). Automatizar quando o volume justificar.

### Rodada 10: agente de suporte (IA)

- **D-37 · Princípio:** **o LLM pede, o servidor decide.** Cada ação é uma tool com validação determinística no backend. Nenhuma regra de negócio mora no prompt.
- **D-38 · Ações permitidas ao agente:**
  - ✅ **Diagnóstico somente-leitura:** status das instâncias, logs de webhook e erros recentes do próprio cliente.
  - ✅ **Reembolso no prazo do CDC (art. 49):** só na primeira cobrança, ≤ 7 dias, uma vez por CPF/cartão. Elegibilidade validada pela tool.
  - ✅ **Ações de conta reversíveis:** novo link de conexão, reiniciar/desconectar instância, reenviar webhooks, cancelar assinatura, solicitar NF (D-36).
  - ❌ Créditos e descontos de cortesia (fora do MVP).
- **D-39 · Escape:** quando o agente não resolve, abre um **ticket assíncrono** com o contexto completo para o fundador, com resposta por e-mail em até 48h úteis e resumo diário dos tickets. Continua sem atendimento ao vivo.
- **D-40 · Travas de segurança:**
  1. **Escopo pela sessão logada:** o tenant vem do token, nunca do texto da conversa.
  2. **Confirmação na UI** para ações críticas (reembolso, cancelamento, desconexão): o agente propõe e o usuário clica em "Confirmar".
  3. **Sem acesso ao conteúdo de mensagens** da Inbox, só metadados e logs técnicos (LGPD + proteção contra prompt injection vindo de terceiros).
  4. **Auditoria e limites:** log de todas as ações, rate limit por usuário e **disjuntor global** (teto diário de reembolsos) com alerta para o fundador.
- **D-41 · Pré-venda:** o mesmo agente atende o **site público em modo vendedor**, sem tools de conta: tira dúvidas, recomenda o plano e leva para o sandbox. Leads do plano Agência são qualificados e enviados ao fundador.

### Rodada 11: ciclo de vida da cobrança

- **D-42 · Régua de inadimplência 2/5/30:**

| Dia | O que acontece | Como volta |
|---|---|---|
| D0–D2 | Novas tentativas de cobrança + avisos (e-mail e banner; WhatsApp fora do MVP, D-95). Tudo funciona | Pagar |
| **D2** | API suspensa (`402 payment_required`, problem+json com `hint` para o link de pagamento), webhooks pausados, instâncias seguem conectadas | Pagar → volta na hora |
| **D5** | `logout` + `delete` no WhatsMiau (**o custo para**). Inbox, config, keys e webhooks preservados no Zapet | Pagar + escanear o QR de novo |
| **D30** | Dados apagados definitivamente (aviso no D25) | Recomeçar do zero |

- **D-43 · Fim do trial:** **cobrança automática no D7**. Se falhar, a conta pula a carência e vai direto para a suspensão (estado D2). Quem nunca pagou não ganha tolerância. O delete no fornecedor acontece em D7+3.
- **D-44 · Upgrade:** **reinicia o ciclo**. Cobra o plano novo cheio na data do upgrade, com crédito pró-rata dos dias não usados do plano antigo. O dia de vencimento passa a ser o dia do upgrade. *(Corrigido pela D-86: depende de cobrança avulsa, paga antes de liberar.)*
- **D-45 · Downgrade:** **o excedente vira instância extra** a R$ 39,90 (D-10). Nada é desativado.
  - ⚠️ UX obrigatória: a tela de downgrade mostra a fatura nova antes de confirmar. Ex.: Constructor (10) → Solo = R$ 37 + 9 × R$ 39,90 = **R$ 396,10**, ou seja, *mais caro* que os R$ 247 atuais. O botão de confirmar só aparece depois desse resumo, com a sugestão "remover X instâncias" ou "ficar no plano atual". Sem isso vira surpresa na fatura, chargeback e reclamação.
- **D-46 · Cancelamento:** o serviço continua até o fim do período pago. Depois entra na régua a partir do D2 (suspensão), com delete no fornecedor no D5 e dados apagados no D30. Exportar a Inbox (CSV/JSON) fica disponível o tempo todo.

### Rodada 12: estabilidade da API

- **D-47 · Idempotência:** header opcional **`Idempotency-Key`** (válido por 24h, mesma resposta para a mesma key) + **dedupe automático**: uma mensagem idêntica (instância + destinatário + conteúdo) repetida em até **10s** sem key não é enviada de novo e devolve a original com `"duplicate": true`. Dá para desligar por requisição (`Zapet-Dedupe: off`) para quem precisa mesmo repetir.
- **D-48 · Versionamento:** **`/v1` no path** + **contrato público de estabilidade**: dentro da v1 só entram adições, nunca remoções ou mudanças de tipo. Uma v2, se existir, convive ≥ 12 meses com a v1. Changelog público e aviso por e-mail. A doc ensina o cliente a ignorar campos e eventos desconhecidos.
- **D-49 · Rate limit (proteção de infra, não de conteúdo):**
  - Envio: **10 msg/s por instância**, rajada de 20.
  - Leitura (Inbox, logs): **50 req/s por key**.
  - Headers `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` em toda resposta. `429` problem+json com `retry_after`. O SDK faz retry com backoff automaticamente.
  - Iguais em todos os planos (D-12).
- **D-50 · Paginação:** *(detalhada pela D-93.14)* **cursor**: `?limit=50&starting_after=<id>` (ou `ending_before`, `since`) → `{ "data": [...], "has_more": true }`; o próximo cursor é o `id` do último item. Limite máximo de 100. O SDK oferece auto-paginação (`for await (const msg of zapet.messages.list(...))`).

### Rodada 13: documentação e conteúdo para IA

- **D-51 · Plataforma de doc:** **Fumadocs** (guias, receitas, Next.js, open source) + **Scalar** (referência gerada pela OpenAPI, com "Try it"). Fica no monorepo. A mesma fonte gera `llms.txt`, `llms-full.txt`, o contexto do MCP (D-28) e a base do agente Haiku (D-35). Custo zero.
- **D-52 · Prompts prontos:** **um por ferramenta** (Lovable, Bolt, v0, Cursor, Claude Code, Windsurf), **sempre em inglês**. Cada um descreve a arquitetura certa para aquela stack (Lovable/Bolt → Supabase Edge Function + secret; Cursor/Claude Code → SDK + MCP + `llms.txt`), com o `instance_id` preenchido e a key **nunca** colada no prompt (instrução para guardar como secret/env).
  - Linha fixa em todo prompt: *"All user-facing UI text must be in Brazilian Portuguese (pt-BR)."*
- **D-53 · Receitas no lançamento:** (1) **Bot de atendimento com IA**, (2) **Mini-CRM com Inbox**, (3) **Captura de leads** (formulário → boas-vindas no WhatsApp → lead salvo). "Notificações e lembretes" fica para depois do lançamento.
- **D-54 · Starters open source:** (1) **projeto Lovable remixável** "Bot de IA no WhatsApp"; (2) **Next.js + Supabase** "Mini-CRM com Inbox", com botão "Deploy". Os dois no GitHub da Zapet, com o README em PT.

### Rodada 14: stack técnica

- **D-55 · Backend: Cloudflare.**
  - **Workers + Hono:** API pública `/v1`, webhook relay (entrada do WhatsMiau), agente de suporte, MCP server (remoto, HTTP streamable, com `createMcpHandler`; o `McpAgent` está depreciado).
  - **Queues:** entrega de webhooks com retry e backoff (D-24), jobs da régua de cobrança (D-42), expurgos de retenção.
  - **Durable Objects:** rate limit por instância (D-49), dedupe de 10s (D-47), WebSockets do inspetor ao vivo e do túnel `zapet listen` (D-27), status ao vivo do link de conexão (D-14), sandbox simulado (D-26).
  - **R2:** uploads de 24h (D-23) e mídia da Inbox por 30 dias, com egress zero.
  - **Cron Triggers:** régua de cobrança, expurgo da Inbox, health check das instâncias no fornecedor.
- **D-56 · Banco: PlanetScale Postgres (São Paulo, `aws-sa-east-1`) via Hyperdrive.** *(12/12/2026: em produção o banco é o **Neon Postgres** via Hyperdrive; o PlanetScale não é usado. O resto da D-56 vale igual.)* *(30/12/2026: volta a valer o **PlanetScale** (PS-5, Postgres 17, 1 nó, sem réplica). O Neon Free estourou a cota de computação e derrubou a API. O PS-5 aceita 25 conexões: o Hyperdrive fica limitado a 15.)*
  - Tabelas de alto volume (`messages`, `webhook_deliveries`, `events`) **particionadas por mês**. A retenção vira `DROP PARTITION`.
  - **RLS por `tenant_id`** como segunda barreira, além do filtro na aplicação. *(D-121: via `SET LOCAL` dentro de transação, com role que não é dona das tabelas.)*
  - ~~Branching do PlanetScale para migrations seguras.~~ *(10/12/2026: a branch nasce vazia e não faz merge de schema; migrations rodam por script no CI, D-109.)*
- **D-57 · Auth: Better Auth** (adapter Postgres), Google + link mágico (D-30), organizações/membros para os planos Constructor+ (D-16). API keys (`zp_live_`/`zp_test_`) gravadas como hash, com prefixo visível. O cookie da sessão é host-only em `api.zapet.dev` (sem `Domain`): o painel chama a API com credenciais e não precisa dele, e com `Domain=zapet.dev` ele iria para os endereços das agências em `<slug>.zapet.dev` (D-14). O secret `AUTH_COOKIE_DOMAIN` ficou só para apagar o cookie antigo de domínio na transição.
- **D-58 · Frontend: Vite + React na Cloudflare (Workers Static Assets).**
  - **Painel** (`app.zapet.dev`): SPA Vite + React.
  - **Site + doc** (`zapet.dev`, `docs.zapet.dev`): **React Router v7 com prerender** (HTML completo para SEO e crawlers de IA). Fumadocs roda sobre ele, e a referência da API sai do Scalar.
  - **Link de conexão** (`conectar.zapet.dev`): página leve, com WebSocket para o status ao vivo.
- **D-59 · Construção:** **fundador + agentes de IA (Claude Code)**. Monorepo TypeScript (pnpm + Turborepo), testes desde o início, e a spec vai virar um **plano de implementação fatiado em tarefas pequenas e verificáveis**.

### Estrutura do monorepo (confirmada e expandida pela D-108; versão final no PLANO.md)
```
zapet/
├─ apps/
│  ├─ api/          # Worker: /v1, relay, MCP, agente de suporte (Hono)
│  ├─ dashboard/    # Vite + React SPA (app.zapet.dev)
│  ├─ web/          # React Router v7 prerender: site + docs (Fumadocs)
│  └─ connect/      # Página pública de conexão (conectar.zapet.dev)
├─ packages/
│  ├─ sdk/          # npm "zapet" (D-25)
│  ├─ cli/          # npx zapet listen (D-27)
│  ├─ provider/     # Adapter WhatsMiau: único lugar que conhece o fornecedor (D-02)
│  ├─ db/           # Schema, migrations, RLS
│  └─ contracts/    # OpenAPI 3.1 + tipos compartilhados (fonte de verdade)
└─ SPEC.md
```

### Rodada 15: jurídico e LGPD

- **D-60 · Comunicação "não oficial":** **só nos termos de uso.** Requisitos mínimos para que isso tenha valor:
  - Aceite **ativo** dos termos (checkbox não pré-marcado) no cadastro e no checkout, com versão e data registradas (clickwrap). Termos só "linkados no rodapé" não valem em disputa.
  - Nunca usar "oficial", "parceiro Meta" nem o logo do WhatsApp em material do Zapet.
  - ⚠️ **Risco registrado:** em Procon, Reclame Aqui e chargeback, "estava nos termos" pesa menos que um aviso visível antes da compra (dever de informação do CDC). Reavaliar se houver disputas.
- **D-61 · Documentos jurídicos:** *(quem e quando: D-112)* **gerados com IA/templates**, sem revisão de advogado no lançamento: termos de uso, política de privacidade, DPA (anexo de tratamento, com o Zapet como operador e a lista de suboperadores WhatsMiau, Cloudflare, PlanetScale, AbacatePay, Woovi, MillionSend, Sentry e Anthropic) e política de reembolso (alinhada ao D-38 e ao CDC art. 49).
  - ⚠️ Recomendação de baixo custo para depois do lançamento: uma revisão pontual quando houver receita, priorizando as cláusulas de limitação de responsabilidade por banimento e de reembolso.
- **D-62 · Segurança dos dados:** criptografia em repouso padrão (PlanetScale + R2), TLS em tudo, RLS por tenant (D-56). **Banco e arquivos hospedados no Brasil** (argumento de venda). *(10/12/2026: o e-mail transacional sai pelo MillionSend, empresa dos EUA; pedir a região `sa-east-1` e, se não houver, declarar a transferência no DPA.)*
- **D-63 · Ferramentas de LGPD para o cliente:**
  - **Apagar dados de um contato:** `DELETE /v1/instances/{id}/chats/{chat_id}/data` + botão no painel.
  - **Exportar dados de um contato:** JSON/CSV de um `chat_id`.
  - **Desligar a Inbox por instância:** modo "só relay", nada é guardado (saúde, jurídico etc.). *(10/12/2026: ao desligar, a pessoa escolhe deixar expirar ou apagar agora o que já está guardado.)*
  - (Retenção configurável fica fora do MVP.)

### Rodada 16: go-to-market

- **D-64 · Canais principais (6 meses):** *(Ads ajustados pela D-92)* **Meta Ads** (pago) + **conteúdo próprio do fundador** (orgânico: YouTube, Reels, X, construindo em público).
  - **Unit economics que os Ads precisam respeitar:** a margem do Solo é ~R$ 23/mês. Com uma vida média estimada de 6 meses, LTV de margem ≈ R$ 138. Para LTV/CAC ≥ 3, o **CAC por cliente pagante tem de ficar ≤ ~R$ 46**. Com conversão do trial de ~30–40%, são **≤ ~R$ 15 por trial iniciado**. Os Ads devem otimizar para o evento "trial iniciado" (D-29), não para cadastro. O Builder e o Constructor aguentam CACs maiores e merecem campanhas próprias (público de agências).
  - ⚠️ **Risco de política de anúncios da Meta:** anunciar um produto que automatiza o WhatsApp por protocolo não oficial pode levar à reprovação dos anúncios ou ao bloqueio da conta de anúncios. Mitigação: criativos focados em "conectar seu app/CRM/IA", sem a marca ou o logo do WhatsApp, landing sem promessas de disparo em massa e uma conta de anúncios de reserva. Validar com campanhas pequenas antes de escalar.
- **D-65 · Afiliados:** *(adiado pela D-90)* **20% recorrente por 12 meses**, pago mensalmente após 30 dias (proteção contra o reembolso do CDC). Cupom para a audiência do afiliado. Ferramenta: split do AbacatePay, se houver, ou controle próprio com pagamento via PIX.
- **D-66 · Lançamento em 3 fases:**
  1. **Lista de espera:** landing no ar o quanto antes (já captando leads para Ads e conteúdo).
  2. **Beta fechado:** 20–50 vibecoders da lista, com sandbox + trial. Objetivos: bugs, ativação, depoimentos e casos. ~~Bônus de "Fundador": 1 mês grátis~~ *(removido pela D-98: no beta vale o trial normal com cartão ou Pix)*. Acesso por convite por e-mail (D-97).
  3. **Lançamento aberto:** Ads + conteúdo + afiliados.
- **D-67 · Meta de negócio:** **R$ 10 mil de MRR em 6 meses após o lançamento aberto** (≈ 270 Solos, ou um mix de ~120 clientes; correção de 2026-12-09: 200 Solos davam só R$ 7.400).

### Rodada 17: escopo do MVP e métrica

- **D-68 · Escopo do beta fechado:** **tudo da spec, exceto os extras de agência** (membros de time, link com marca própria, painel do cliente final), que entram no lançamento aberto ou depois. Entram no beta: Inbox API, MCP, CLI `zapet listen` e as ações do agente com confirmação.
- **D-69 · Prazo:** **sem data fixa, o mais rápido possível.** A ordem de construção vem do plano de implementação (próximo entregável), priorizando o caminho até a 1ª mensagem.
- **D-70 · North Star:** **tempo até a 1ª mensagem**. Meta: **50% dos cadastros enviam a 1ª mensagem (sandbox) em < 5 minutos.** Todo o funil é instrumentado: cadastro → instância de teste → 1ª mensagem → 1º webhook → número real (trial) → pago.

### Rodada 18: status, SLA e observabilidade

- **D-71 · Promessa de disponibilidade:** **meta pública de 99,5% ao mês para a API e os webhooks do Zapet, sem crédito na fatura**, com a medição aberta na status page. A conexão com o fornecedor e com o WhatsApp é "melhor esforço", medida e publicada à parte. Motivo: o fornecedor não promete disponibilidade por escrito e desconexão de número é comportamento normal do WhatsApp; crédito agora pagaria falhas que o Zapet não controla. Reavaliar SLA com crédito (ex.: plano Agência) com dados reais.
- **D-72 · Status page:** **fica para depois do MVP**, feita com **statuspage.one** (escolha do fundador). Até lá a meta de 99,5% (D-71) é medida internamente. Componentes previstos: API, Webhooks, Conexão com o WhatsApp (fornecedor, separada), Painel e Link de conexão.
- **D-73 · Observabilidade interna:** **Sentry** (erros agrupados, traces e logs ligados à requisição, alertas por regra; SDK nos Workers) **+ logs nativos da Cloudflare** (Workers Logs). Todo erro leva conta, instância, rota e a resposta do fornecedor como contexto. Conteúdo de mensagem nunca vai para o Sentry (LGPD, D-63).
- **D-74 · Alertas:** dois níveis. **Crítico → Telegram, na hora** (API com 5xx alto, fornecedor fora ou derrubando muitas instâncias, fila de webhooks atrasada > 5 min, régua de cobrança que não rodou, disjuntor de reembolsos). **Resumo diário → e-mail** (erros novos, instâncias que desconectam muito, clientes perto do limite). O Telegram recebe via webhook do Sentry → Worker de repasse **separado** do Worker da API, sem depender de nenhuma instância do Zapet. *(30/12/2026: o mesmo Worker vigia a API e o banco a cada minuto, por `GET /_internal/status`, e avisa na queda, depois de duas falhas seguidas, e na volta. Se o Telegram falhar, o aviso sai por e-mail.)*
- **D-75 · Incidente visível ao cliente (MVP):** (1) **aviso de incidente no topo do painel**, para todos, ligado e desligado pelo fundador no admin mínimo (D-91); (2) **API automática:** com o fornecedor fora, `503 provider_unavailable` em problem+json (D-21), `message` "Instabilidade no fornecedor do WhatsApp, não é o seu código" e `retry_after`. Sem e-mail em massa por incidente.

### Rodada 19: revisão adversarial (ver REVISAO.md)

- **D-76 · Keys sem escopo, com trava de franquia:** a key continua com acesso total ao projeto (sem escopos no MVP). **Acima da franquia, a API e o MCP nunca criam instância:** devolvem `402 quota_exceeded` com `hint` para o painel, onde a extra é confirmada por um humano com o valor na tela.
- **D-77 · MCP envia mensagens, com limites** (substitui o ❌ da D-28) *(substituída pela D-141)*: no sandbox, sem limite. Em produção: (1) **desligado por padrão, ligado por instância no painel**; (2) **teto diário** pelo MCP (ponto de partida: 50 mensagens/dia por instância, 1 destinatário por chamada; acima disso, use a API); (3) **só para contatos que já mandaram mensagem para aquele número** (o agente não inicia conversa com número frio). Leitura de mensagens pelo MCP continua fora do MVP.
- **D-94 · Autenticação do MCP e do CLI (10/12/2026):** **MCP por OAuth** (a ferramenta abre o navegador e a pessoa autoriza na página do Zapet, escolhendo projeto e modo, com teste já marcado) e **CLI por código de confirmação** (`npx zapet login`). Ninguém cola key em prompt ou config. Cada autorização vale para um projeto e aparece em API keys › Ferramentas de IA, com desconexão imediata. A key continua aceita no MCP (header `Authorization`) para automação, só documentada.
- **D-78 · Envio híbrido:** `POST /v1/instances/{id}/messages` espera o fornecedor até ~8 s. Se ele respondeu: `201` com `status: "sent"` ou o erro na hora (problem+json). Se passar do limite: `202` com `status: "queued"`, e o resultado chega por `message.sent` ou `message.failed`. Entregue e lido sempre por webhook (`message.status`). Estados públicos: `queued → sent → delivered → read | failed`. Como o WhatsMiau não emite falha assíncrona, o `message.failed` é gerado pelo próprio Zapet. Referências: Meta e Evolution respondem na hora; Twilio usa fila.
- **D-79 · Key nunca no navegador:** chamadas com `zp_test_` **e** `zp_live_` vindas de navegador são bloqueadas (CORS fechado) com `403 browser_requests_blocked`, cujo `hint` traz o prompt pronto para mover a chamada para uma Edge Function/servidor. Motivo: o erro aparece no 1º minuto, no sandbox, e o app já nasce com a arquitetura certa; nenhuma key vaza para spam com o número do cliente nem arrisca a conta mestre. Referências: Twilio bloqueia; Meta, Evolution e WhatsMiau mandam manter a key no backend.
- **D-80 · Projeto como contexto global:** *(ajustado pela D-105: instância não muda de projeto no MVP)* seletor de projeto no topo do painel (padrão Vercel). Todo cadastro nasce com um **projeto padrão**; não existe instância "sem projeto". Cada projeto tem suas keys e seu webhook por modo (teste/produção). ~~Mover instância de projeto mostra as keys e o webhook afetados antes de confirmar.~~
- **D-81 · 5º passo do checklist: "Levar seu app para produção":** cria a key de produção ali mesmo, entrega o prompt para trocar `ZAPET_API_KEY` e `ZAPET_INSTANCE_ID` nos secrets, copia o webhook de teste para produção com 1 clique e só conclui na 1ª chamada real com `zp_live_`. Sem isso, "4 de 4" não diz "está no ar".
- **D-82 · 1ª mensagem real no sandbox:** *(teto de 10/dia por cadastro: D-102)* o **número de founder do Zapet** entrega de verdade a mensagem do sandbox, **só para o WhatsApp do cadastro** (confirmado por código) e com limite diário. É o momento de encanto da North Star (D-70). ⚠️ Risco registrado: é um número real exposto a volume e denúncia; ter um número reserva pronto e não usar o número pessoal do fundador para outras coisas críticas.
- **D-83 · Avisos por e-mail, ligados por padrão:** número desconectado há mais de 10 min, webhook pausado, exportação pronta. Agrupados para não virar spam; a pessoa desliga em Perfil → Notificações. Sem WhatsApp para esses avisos no MVP.
- **D-84 · Preços mantidos, margem real aceita:** Solo R$ 37, Builder R$ 97, Constructor R$ 247 continuam. A margem de referência passa a ser a **real** (com imposto, infra, Inbox e IA): Solo ~R$ 16–20, Builder ~R$ 39–48, Constructor ~R$ 68–92, conforme o regime (Simples 15,5% ou 6% com Fator R). CAC, afiliados e a meta de MRR usam esses números, não os da tabela da D-09.
- **D-85 · Agência sem preço nas telas:** nenhuma tela mostra "a partir de R$ 17"; só "Fale com vendas". Piso interno: R$ 22/instância abaixo de 50 instâncias e R$ 19 acima (R$ 17 sai da tabela). Sem plano novo entre Constructor e Agência no MVP.
- **D-86 · Extras e upgrade pagos antes de liberar:** a instância extra só é criada depois que a cobrança pró-rata cai (cartão na hora ou Pix avulso por QR); o upgrade idem. Limite de 5 extras por conta sem análise. Corrige a D-44 ("não depende de cobrança avulsa"): depende, e o gateway precisa suportar.
- **D-87 · Kill-switch automático:** *(automático desde o lançamento, com gatilho de 300: D-142)* sem limites fixos de volume (política liberal da D-33 mantida). O kill-switch por tenant reage sozinho a sinais de disparo (muitos números novos por dia, quedas seguidas de número, trocas de número em série), pausa o envio do tenant e alerta o fundador no Telegram (D-74). O cliente vê `403 account_suspended` e a faixa neutra com atalho para o suporte.
- **D-88 · Nota fiscal (substitui D-36):** NFS-e é obrigatória em toda cobrança. **No beta, o fundador emite manualmente em lote** e envia por e-mail; **antes do lançamento aberto, emissão automática** a cada fatura paga, por e-mail. Nada sobre NF aparece nas telas; segunda via pelo suporte. ⚠️ Atraso na emissão é risco fiscal: entra no checklist de saída do beta.
- **D-89 · Reembolso e trial mantidos:** upgrade durante o trial libera o plano inteiro e o reembolso da 1ª cobrança em 7 dias é integral (D-38). ⚠️ Risco aceito: usar até 10 instâncias por 7 dias e pedir reembolso; o kill-switch automático (D-87) e o disjuntor de reembolsos (D-40) são a defesa. Reavaliar com dados do beta.
- **D-90 · Afiliados adiados (substitui D-65):** sem programa de afiliados no lançamento. Volta com dados reais de churn e margem; na volta, considerar comissão sobre o líquido, carência ≥ 60 dias e estorno em chargeback.
- **D-91 · Admin mínimo protegido:** tela interna atrás do Cloudflare Access (só o fundador): buscar cliente, ver a conta em leitura (sem conteúdo de mensagens) e poucas ações auditadas: pausar/reativar tenant, preço custom da Agência, reembolso, ligar/desligar o aviso de incidente (D-75). O Telegram fica só para alertas.
- **D-92 · Meta Ads só para agências (ajusta D-64):** anúncios miram freelancers e agências (Builder/Constructor); o Solo vem do conteúdo orgânico do fundador. Teto de CAC recalculado com a margem real (D-84): Solo ≤ ~R$ 33–40 por pagante, o que Ads não alcança com trial com cartão.
- **D-93 · Correções da revisão (sem enquete, valem como decisão):**
  1. **Prompt do Lovable:** webhook em Edge Function do Supabase (`https://<ref>.supabase.co/functions/v1/zapet-webhook`) com `verify_jwt = false`; `hint` específico para URL `*.lovable.app` ou 401 vindo do Supabase. Prompts testados de ponta a ponta no Lovable, Bolt e Cursor reais a cada release do `llms.txt`.
  2. **`chat_id` sempre `chat_…`** em telas, docs e exemplos; JID nunca aparece (D-19).
  3. **Erros:** todo erro em problem+json completo (sem campo `message`; o texto vai em `detail`), header `Retry-After` junto de `retry_after`, **catálogo fechado de `code`** como enum na OpenAPI e no `llms.txt`.
  4. **Idempotência:** o SDK gera `Idempotency-Key` em todo POST e reusa nos retries; mesma key com body diferente → `422 idempotency_key_reused`; o dedupe de 10 s (D-47) vale só sem key e responde `200` com header `Zapet-Duplicate-Of`. Timeout ou 503 dizem "estado desconhecido, repita com a mesma `Idempotency-Key`".
  5. **`ZAPET_INSTANCE_ID` como env var** em prompts e snippets, nunca o id literal; erro `409 instance_mode_mismatch` quando id e key são de modos diferentes.
  6. **Envelope do webhook** na OpenAPI: `id`, `type`, `created_at` (ISO 8601 UTC), `livemode`, `project_id`, `instance_id`, `connected_phone`, `api_version`, `from_me`, `source` (`api|phone|playground|mcp`). Garantia: at-least-once, sem ordem, dedupe por `id`. Eventos novos: `message.failed`, `instance.phone_changed`.
  7. **`instance.disconnected.reason`:** `logged_out`, `replaced`, `session_terminated`, `account_suspended`, `provider_error`, `unknown`. *(10/12/2026: o fornecedor só manda um `statusReason` numérico sem tabela; o mapeamento é confirmado no tenant interno e, até lá, o que não for certo vira `unknown`.)*
  8. **Worker de entrada separado:** recebe do WhatsMiau, valida e grava em Queue, com deploy independente da API; alerta de "silêncio anormal" por instância.
  9. **Backlog de webhooks pausados:** TTL de 72 h, `redelivered: true` no envelope, reenvio escolhido pela pessoa (todos, últimos N, descartar).
  10. **Números mágicos no sandbox:** finais `0400` (sem WhatsApp), `0409` (desconectada), `0429` (rate limit), `0500` (falha assíncrona), documentados no `llms.txt`.
  11. **Modo só relay e agente:** com a Inbox desligada, o log de entregas mascara o payload após a entrega; a tool do agente de suporte lê logs sem conteúdo de mensagem.
  12. **Troca de número na mesma instância:** evento `instance.phone_changed` e pergunta "arquivar a Inbox anterior?".
  13. **Suspensão (D-42):** só envio e webhooks param; leitura da Inbox, exportação e keys de teste continuam.
  14. **Paginação (D-50):** `starting_after`/`ending_before`, ordem decrescente por padrão, `since` para sincronização incremental.
  15. **SDK com enums abertos** (`| (string & {})`): evento, status ou tipo novo não quebra `switch` exaustivo (D-48).
  16. **Clickwrap (D-60):** checkbox obrigatório e não marcado no cadastro e no checkout, versão e data gravadas.
  17. **Números de operação na spec:** timeout do webhook 8 s; log de entregas 30 dias; mídia até 16 MB e documento até 100 MB (D-129); instâncias de teste sem limite por conta (até 5 por projeto); mídia recebida servida por URL assinada de 24 h e `GET /v1/media/{id}` enquanto estiver retida (D-20).
  18. ~~**Log de requisições da API no painel**~~ **Removido em 10/12/2026:** para o vibecoder atrapalha mais do que ajuda. O debug continua pelo `hint` do erro, pelo `request_id` (o suporte com IA busca por ele) e pelo prompt de erro do Playground.

### Rodada 20: fechamento antes da implementação (2026-12-10)

- **D-95 · Avisos só por e-mail no MVP:** trial (D5/D6), cobrança (D0/D2/D5/D25) e avisos da D-83 vão só por e-mail e banner. Corrige a D-08 e a D-42. As versões de WhatsApp desenhadas em `emails.html` ficam guardadas para depois. Motivo: uma regra só, e o número de founder (D-82) não fica exposto a volume.
- **D-96 · E-mail transacional: MillionSend.** Remetente `avisos@zapet.dev` (DESIGN.md). O adapter fica em `packages/emails`, atrás de uma interface, com fake nos testes.
- **D-97 · Beta fechado por convite por e-mail:** o fundador escolhe as pessoas da lista no admin; cada uma recebe um link de cadastro válido só para aquele e-mail. O cadastro fica fechado para os demais; "Pedir convite" grava na mesma lista. No lançamento aberto, o cadastro abre. O convite de time (F7-02) só dá entrada na conta de quem convidou: conta própria no beta exige convite do beta, então quem foi removido do time (ou não aceitou o convite) não cria conta sozinho.
- **D-98 · Sem mês grátis de Fundador:** o beta usa o trial normal de 7 dias com cartão ou Pix (D-08). Substitui o bônus da D-66. O site e o checkout não falam em bônus nem em cupom.
- **D-99 · Lista de espera só com e-mail:** as perguntas "o que está construindo" e "com qual ferramenta" ficam no 1º acesso do painel (D-32), sem dado duplicado.
- **D-100 · Chat vendedor do site depois:** a lista de espera vai ao ar só com o formulário; o chat vendedor (D-41) entra com o agente de suporte (fase F6 do plano). O botão "Dúvidas? Pergunte" fica escondido até lá.
- **D-101 · Antirrobô: Cloudflare Turnstile invisível** no formulário da lista e no cadastro; o desafio só aparece quando a verificação desconfia.
- **D-102 · Teto do número de founder:** 10 mensagens reais por dia por cadastro, só para o WhatsApp confirmado. Acima disso, o envio segue simulado no sandbox, **sem aviso no painel**.
- **D-103 · Kill-switch no beta: só alerta, pausa manual** (ajusta a D-87) *(substituída pela D-142)*. Os sinais alertam no Telegram e o fundador pausa pelo admin. Gatilhos iniciais: mais de 150 números que nunca falaram com a instância em 24 h, 3 desconexões `logged_out` em 7 dias ou 3 trocas de número em 7 dias. A pausa automática volta a valer no lançamento aberto.
- **D-104 · Analytics:** Cloudflare Web Analytics no site (sem cookie) e o funil da D-70 em tabela própria no banco, consultado no admin. Nenhuma ferramenta de produto de terceiros.
- **D-105 · Instância não muda de projeto no MVP** (ajusta a D-80): a key é do projeto, e mover quebraria o código do cliente. Quem precisa cria outra instância no projeto certo.
- **D-106 · Pagamentos em dois gateways** (ajusta a D-07): **cartão pelo AbacatePay** e **Pix Automático pela Woovi**. Os dois com o mesmo trial de 7 dias e a mesma régua; o Pix avulso (extra, upgrade e fatura em aberto) também pela Woovi. `packages/billing` tem uma interface e dois adapters.
- **D-107 · Link de conexão por código de pareamento:** confirmado na doc do WhatsMiau (`GET /v2/instance/connect/:name?number=55…` devolve `pairingCode` junto do QR). No celular, código; no computador, QR. A validade não está na doc; a tela renova o código sozinha (D-128).
- **D-108 · Monorepo expandido:** a estrutura do PLANO.md, com Workers separados para a entrada do fornecedor (`apps/ingress`), o admin (`apps/admin`) e os alertas (`apps/alerts`), e os pacotes `ui`, `pricing`, `billing`, `emails` e `prompts`.
- **D-109 · Só ambiente de produção:** sem staging nem preview por PR. O CI roda tudo com fakes (fornecedor, gateways, e-mail); o merge no `main` publica em produção. Os testes reais com WhatsMiau, AbacatePay e Woovi rodam em produção, num tenant interno da equipe. ⚠️ Risco aceito: um bug só aparece com o fornecedor real já em produção; mitigação: feature flags por tenant para liberar primeiro para a conta interna. *(30/12/2026: modo `pilot` entre `internal` e `on`. As contas de `PILOT_TENANT_IDS` abrem conexão real, operações e grupos; o agente de IA continua só interno. O limite de números do piloto é gravado por `POST /_internal/pilot-plan`.)*
- **D-110 · Código aberto:** o monorepo inteiro é público no GitHub (constrói em público, D-64). Limites e gatilhos antiabuso ficam como constantes no código. Segredos só nos secrets da Cloudflare e do GitHub, nunca no repositório.
- **D-111 · Marca:** mascote chama **Zapinho**; logo = wordmark "zapet" (Figtree 800, minúsculo) + o sticker do Zapinho como símbolo; as poses são as **6 existentes** (comemorando, curioso, dormindo, esperando, espiando, preocupado); ícones Lucide; WCAG 2.2 AA.
- **D-112 · Documentos jurídicos:** o Claude redige termos de uso, privacidade, DPA e política de reembolso a partir da spec e de modelos padrão de SaaS, WhatsApp e LGPD; o fundador revisa. Privacidade antes da lista de espera; termos, DPA e reembolso antes do checkout.
- **D-113 · Regime tributário: Simples Nacional com Fator R (6%)**, com pró-labore de pelo menos 28% do faturamento. As margens de referência são as da ponta de cima da D-84.

### Rodada 21: alinhamento com a documentação dos fornecedores (2026-12-10)

Conferência feita contra a doc oficial de WhatsMiau, AbacatePay, Woovi, MillionSend e da stack. As referências fiéis e a tabela completa de divergências estão em [fornecedores/ALINHAMENTO.md](fornecedores/ALINHAMENTO.md). **Regra:** os adapters seguem esses arquivos; o que a doc não diz é validado no tenant interno (D-109) antes de virar comportamento.

- **D-114 · Cartão com recorrência própria no AbacatePay** (ajusta D-07, D-43, D-86): a assinatura nativa do AbacatePay não expõe o cartão salvo, não cobra pró-rata na hora e não reembolsa pela API. Por isso o cartão é tokenizado no **checkout transparente** (`abacatepay.js`, 3DS na tokenização) e a cobrança usa o `cardToken`: o Zapet cobra a mensalidade, o extra e o upgrade na hora e reembolsa pela API. A validação do cartão no início do trial é uma cobrança de **R$ 1,00 estornada na hora** (a taxa não volta). Retentativas são do Zapet, dentro da régua (D0, D1, D2). Cobrança de cartão não tem idempotência no AbacatePay: o Zapet grava a tentativa antes, e depois de timeout consulta antes de repetir. Só Visa e Mastercard (o checkout avisa). Depende da liberação manual de cartão e de checkout transparente na conta.
- **D-115 · Recebimento do cartão em D+1** (5,42% + R$ 0,60). Consequência aceita: cobrança já liquidada não volta pelo cartão; o reembolso da 1ª cobrança (D-38) sai pela API enquanto não liquidou e, depois disso, vira **Pix do saldo feito pelo fundador** no painel do AbacatePay (o agente de suporte pede a chave Pix e abre a tarefa no admin).
- **D-116 · Pix Automático (Woovi): teto = valor do plano** (ajusta D-86; detalhado pela D-124). Trial pela jornada 2 (`ONLY_RECURRENCY`, 1ª cobrança em D+7), mandato de valor fixo. O número real só é liberado depois do `PIX_AUTOMATIC_APPROVED`, e o trial conta a partir da aprovação. Quando a fatura sobe (upgrade ou extra), o Zapet pede **nova autorização** (D-124). O Pix Automático exige endereço: o checkout pede CEP e número só para Pix. Esgotadas as 3 retentativas do BC, a Woovi cancela o mandato e voltar exige nova autorização.
- **D-117 · Fornecedor de NFS-e decidido no fim do beta** (mantém a D-88): no beta, emissão manual em lote. Opção já mapeada: a Woovi emite NFS-e por API (R$ 0,99 por nota) também para pagamentos de cartão; alternativa NFE.io/eNotas.
- **D-118 · Inbox sem histórico anterior:** instâncias criadas com `syncFullHistory: false`; a Inbox começa na conexão. Reconciliação de mensagens perdidas não existe no fornecedor (sem reenvio, logs de 24 h); a defesa é o `apps/ingress` só responder 2xx depois de gravar na Queue, mais o alerta de silêncio (D-93.8).
- **D-119 · Saem `instance.qr_updated` e `call.received`** (ajusta D-24): o WhatsMiau não tem evento de QR e as ligações são experimentais. O link de conexão continua com status ao vivo, buscando o QR no fornecedor por dentro, sem evento público.
- **D-120 · Operações além do envio na v1** (amplia D-22; grupos e comunidades: D-139):
  - **Editar** e **apagar para todos** uma mensagem enviada.
  - **Marcar como lida** e **"digitando…/gravando…"** antes de responder.
  - **Verificar se números têm WhatsApp** e **foto de perfil** do contato.
  - **Opções da instância:** recusar ligações com mensagem automática, ignorar grupos, sempre online e marcar como lida automaticamente.
  - `buttons` e `poll` só são liberados depois de o payload da resposta (clique e voto) ser confirmado no tenant interno: a doc do fornecedor não o descreve.
- **D-121 · RLS mantida, via transação** (D-56): cada consulta roda numa transação curta com `SET LOCAL` do tenant, conectada com uma role que não é dona das tabelas. Validar desempenho na F0.
- **D-122 · Ajustes técnicos sem escolha** (detalhe em ALINHAMENTO.md):
  1. `instanceName` = `zp_<ulid>`.
  2. O `apps/ingress` exige um segredo nosso, enviado pelo WhatsMiau em `webhook.headers`; toda instância nasce com a lista completa de eventos.
  3. `sent` = 2xx do fornecedor confirmado pelo eco `fromMe` em `messages.upsert`; `message.failed` = erro síncrono ou timeout sem eco em 60 s; **nunca reenviar ao fornecedor sozinho** (ele não tem idempotência). *(ajustado em 30/12/2026, prova real: o fornecedor não manda o eco dos envios da API, só o `messages.update` da entrega. Sem confirmação em 60 s, o envio vira `message.sent` se o número está conectado e `message.failed` se caiu.)*
  4. Mídia recebida é copiada do `mediaUrl` do fornecedor para o R2 na chegada; para o cliente, servida por `media.zapet.dev` (Worker com token nosso), e um cron apaga o que venceu.
  5. 423 do fornecedor (conta mestre suspensa) = `503 provider_unavailable` + alerta crítico.
  6. No D5, o `delete` é repetido enquanto o fornecedor responder 502; 404 conta como feito.
  7. MCP com `createMcpHandler` + plugin `mcp()` do Better Auth como servidor OAuth; Better Auth e cliente `pg` criados por requisição (o guia proíbe conexão aberta no escopo do módulo).
  8. Woovi por HTTP direto (o SDK não cobre o Pix Automático), idempotência por `globalID`, assinatura verificada com todas as chaves públicas.
  9. MillionSend com chave `sending_access` restrita ao domínio e rastreamento de clique e abertura desligado (link mágico). Como a API é compatível com a do Resend, o Resend é o plano B no mesmo adapter.
  10. A política de privacidade cita o Turnstile Privacy Addendum.

### Rodada 22: Garimpo como referência e o que a doc não responde (2026-12-10)

O Garimpo (projeto do fundador, em produção) já cobra cartão pelo AbacatePay e Pix Automático pela Woovi do jeito que o Zapet quer. O mapa da cobrança dele está em [fornecedores/ALINHAMENTO.md](fornecedores/ALINHAMENTO.md), seção 6. A doc e a Central de Suporte do WhatsMiau foram relidas: retry de webhook, tabela de desconexão, tamanho de mídia e validade do código de pareamento **não estão lá**. As decisões abaixo dizem como o Zapet age sem essas respostas.

- **D-123 · Sem sandbox de gateway** (amplia D-109): AbacatePay e Woovi são testados só em produção, com chaves reais e a conta interna. O CI usa fakes. Cartão e checkout transparente já estão liberados na conta do AbacatePay. O reembolso de parcela do Pix Automático já funciona no Garimpo (`POST /api/v1/refund` com o `endToEndId` da parcela).
- **D-124 · Upgrade e extra no Pix = nova autorização paga na hora:** um QR na jornada `PAYMENT_ON_APPROVAL` autoriza o valor novo e já paga o 1º mês dele. A autorização antiga é encerrada antes. O crédito dos dias não usados do plano antigo volta por Pix (reembolso parcial pelo `endToEndId`). Cumpre a D-86 (pago antes de liberar). O trial no Pix continua na jornada 2 (D-116), provado em produção na conta interna antes de abrir para clientes.
- **D-125 · Régua 2/5/30 mantida no cartão** (D-42): tentativas no D0, D1 e D2, mais "Pagar agora" e "Usar outro cartão" a qualquer momento (sem contar como tentativa automática; no máximo 5 por pessoa em 24 h, como no Garimpo). No Pix, valem as 3 tentativas do BC feitas pela Woovi; se uma delas pagar depois do D2, a conta volta na hora.
- **D-126 · Mesmas contas do Garimpo no AbacatePay e na Woovi:** toda cobrança do Zapet leva a marca `zapet_cobranca` em `metadata` (cartão) ou o prefixo `zapet-` no `correlationID` (Woovi). Eventos sem a marca são descartados com 200, porque a AbacatePay manda todos os eventos da conta para todo webhook cadastrado.
- **D-127 · Cobrança portada do Garimpo:** `packages/billing` nasce da adaptação de `garimpo/shared/pagamento` (cliente AbacatePay v2 por `fetch`, `cardToken`, idempotência em `metadata` com conciliação pela listagem, Pix Automático, reembolso, verificação de assinatura dos dois webhooks, conferência na API antes de aplicar qualquer aviso). O código fica público junto com o Zapet (D-110); nada nele é segredo. Lições que vêm junto: `dayGenerateCharge` em UTC; repetir com pausa quando a borda da Woovi devolve o desafio da Cloudflare; `comment` com menos de 30 caracteres e sem emoji; a Woovi desiste de entregar aviso depois de ~42 min, então uma conferência a cada 5 min consulta as parcelas; caracteres tipográficos recusados pelo AbacatePay; `createdAt` sem fuso.
- **D-128 · Código de pareamento sem prazo na tela** (D-107): enquanto a página está aberta, o Zapet pede um código novo a cada 60 s; a pessoa também tem "Gerar outro código". Nenhum contador, porque a validade real não está documentada. Medir na conta interna e ajustar.
- **D-129 · Mídia: 16 MB para foto, vídeo e áudio; 100 MB para documento** (ajusta D-93.17). Os dois valores são provados em produção na conta interna antes de publicar; 100 MB também é o teto de corpo de requisição dos Workers pagos.
- **D-130 · Vaga do WhatsMiau é pró-rata e para no `delete`** (informação do fundador): um trial que não converte custa cerca de R$ 4 (10 dias de vaga). O `delete` no D7+3 (D-43) e no D5 da régua (D-42) é o que para o custo.
- **D-131 · Repositório e fila de trabalho:** `petzada/zapet`, público desde o primeiro commit (confirma D-110, com custos e margens da SPEC à vista, por decisão do fundador). Cada fatia do PLANO é uma issue, com milestone por fase e dependências por número; o PR fecha a issue. O CI usa só runners padrão do GitHub, que não consomem minutos em repositório público.

### Rodada 23: linha Agentes (2026-12-12)

O Zapet passa a vender, além da API, um **agente de IA hospedado** que atende o WhatsApp do cliente. A pessoa monta e ajusta o agente pelo próprio Claude (MCP do Zapet) ou pelo painel, sem webhook, servidor nem CRM. Decisões tomadas em enquetes com o fundador, depois de uma análise de seis públicos de API não oficial (agências de automação, SaaS de nicho, negócio local, infoprodutores, cobrança e comercial, devs e MVPs) e das objeções de cada um.

**Base de custo:** dados de produção do Garimpo (novembro e dezembro de 2026, só somas, sem conteúdo): 16.690 chamadas ao Haiku (`claude-haiku-5-5`), ~2.900 tokens de entrada e ~125 de saída por chamada, US$ 5,26 no total. Isso dá **~R$ 0,02 por conversa com resposta** (até ~R$ 0,06 com base de conhecimento grande). Os números de franquia abaixo são provisórios até o teste com conversas de vários tamanhos (pendência 1).

- **D-132 · Linha Agentes** (amplia a D-01): o público passa a incluir, além de vibecoders, freelancers e agências, **empresas que operam pelo WhatsApp** (consultorias financeiras, negociação de dívidas, clínicas e similares). O agente roda no Zapet com o Haiku e é configurado **pelo MCP e pelo painel**, com as mesmas ações nos dois. **O Zapet só responde e atende a base do próprio cliente; prospecção fria é do Garimpo.**
- **D-133 · Escada de planos (mensal, sem anual)** (substitui a tabela da D-09; mantém a D-11):

| Degrau | Números | Preço/mês | Por número | Agente de IA |
|---|---|---|---|---|
| **API** | quantos quiser | **R$ 37 por número** | R$ 37,00 | não tem |
| **Agentes 1** | 1 | **R$ 97** | R$ 97,00 | 1 agente por número |
| **Agentes 3** | 3 | **R$ 197** | R$ 65,67 | vários agentes por número |
| **Agentes 10** | 10 | **R$ 497** | R$ 49,70 | vários agentes por número |
| **Agência** | sob demanda | preço combinado, definido com os primeiros clientes | — | modelo de ponta |

  - O degrau API é o atual Solo por número, sem franquia fixa. O Builder e o Constructor deixam de existir como planos de API.
  - "Vários agentes por número" = roteamento entre agentes (ex.: vendas e suporte) por horário ou assunto.
  - **Agência:** usa um modelo de ponta, mais capaz que o Haiku. Telas, docs, site e material de venda dizem só "modelo de ponta", **nunca o nome do modelo**. O preço negociado precisa cobrir o custo desse modelo, bem maior que o do Haiku.
  - ⚠️ O degrau Agentes 10 é o de margem mais estreita (R$ 49,70 por número, contra R$ 12 da vaga, ~R$ 5,70 de imposto e taxa, mais a IA).
- **D-134 · Número extra pelo unitário do plano** (substitui a D-10): um número acima da franquia custa o mesmo que um número dentro do plano. Continua pago antes de liberar e com o limite de 5 extras sem análise (D-86).
- **D-135 · O que muda entre os degraus** (substitui a D-12 e a tabela da D-16):

| Recurso | API | Agentes 1 | Agentes 3 | Agentes 10 | Agência |
|---|---|---|---|---|---|
| API completa, webhook, MCP, playground, Inbox | ✅ | ✅ | ✅ | ✅ | ✅ |
| Agente: base de conhecimento e transbordo | — | ✅ | ✅ | ✅ | ✅ |
| Agente: chamar o sistema do cliente, Google Agenda, salvar lead e etiquetas | — | — | ✅ | ✅ | ✅ |
| Vários agentes por número | — | — | ✅ | ✅ | ✅ |
| Link de conexão com marca própria | — | — | ✅ | ✅ | ✅ |
| Membros de time | — | — | — | ✅ | ✅ |
| Painel do cliente final (white label) e modelo de ponta | — | — | — | — | ✅ |

  O plano API fica sem agente de propósito: o agente é o motivo para subir de degrau.
- **D-136 · Franquia de IA (provisória):** a unidade é **cliente atendido no mês**: um contato atendido pelo agente conta 1, não importa o tamanho da conversa. Franquia compartilhada entre os números do plano: **1.000 / 3.000 / 8.000** em Agentes 1 / 3 / 10. Passou da franquia, há **tolerância de 20%**; depois o agente para (o número, a API e o MCP continuam) até o upgrade. **Sem compra avulsa de conversas.** Avisos por e-mail e banner ao chegar em 80% e 100% (D-95).
- **D-137 · Trial, revenda e troca de linha:** trial de **7 dias completo** também na linha Agentes (D-08, sem teto extra de IA). A agência **cobra os clientes dela por fora**: o Zapet fatura só a agência, sem split nem NF para o cliente final. Mudar entre API e Agentes segue o upgrade e o downgrade (D-44, D-45); ao voltar para API, o agente é desligado e a configuração fica guardada.
- **D-138 · Comportamento do agente:**
  - **Inicia conversa só por gatilho** do cliente (chamada à API ou webhook, ex.: "vence amanhã"), nunca sozinho. Sem teto diário próprio: o limite prático é o kill-switch (D-142).
  - **Transbordo pelo celular:** quando o dono responde pelo WhatsApp do celular (`from_me` com `source: phone`), o agente pausa naquela conversa.
  - **Ferramentas no lançamento:** base de conhecimento, transbordo, chamar o sistema do cliente (URL do cliente com resposta validada), Google Agenda, salvar lead e etiquetas (por degrau, D-135). Vale a D-37: o LLM pede, o servidor decide.
  - **Em grupos, só responde quando é mencionado.** Depende de `contextInfo.mentionedJid` no `messages.upsert` (está na doc do fornecedor; a fixture do repositório é sintética). A menção pode vir como `@lid`, então o Zapet guarda o LID do próprio número. Provar no tenant interno antes de liberar, como `buttons` e `poll` (D-120).
- **D-139 · Grupos e comunidades na API** (amplia a D-120): API completa de grupos (criar, nome, foto, descrição, participantes, convites, configurações, mensagens temporárias, sair) e de comunidades (criar, subgrupos, vincular, aprovação de entrada), sobre os endpoints `/group/*` e `/community/*` do fornecedor (fornecedores/wm-outros.md §1 e §2), no formato do Zapet (D-02, D-19).
- **D-140 · Histórico e retenção** (substitui a D-20):
  - O histórico é **a Inbox própria do Zapet**, consultada pela API, pelo agente e pelo MCP. O MCP Histórico do WhatsMiau **não** é revendido (só funciona por MCP, sem REST; só guarda desde a ativação; não publica a retenção).
  - **7 dias de base em todos os planos.** Add-ons mensais que valem **para todos os números do plano**: **30 dias por R$ 9,90** e **90 dias por R$ 19,90**.
  - Técnica: retenção gravada por instância (7/30/90), leitura filtrada pelo corte daquela instância e limpeza diária em lotes. As partições mensais da F3-06 continuam como teto de 90 dias.
  - A Inbox ganha **busca de texto**.
  - **Mídia segue a mesma retenção do texto** (7/30/90 por instância), decisão do fundador em 12/12/2026 que fecha a pendência 2.
- **D-141 · MCP lê, busca e envia sem limite** (substitui a D-77): tools para listar conversas, ler, buscar texto e enviar, sem teto diário e sem a regra de "só quem já conversou". Continua com OAuth por projeto e modo (D-94). **Mensagens lidas pelo MCP vêm marcadas como conteúdo de terceiro**, nunca como instrução, contra prompt injection. Sem confirmação de envio em massa no painel.
- **D-142 · Kill-switch automático desde o lançamento** (substitui a D-103 e antecipa a D-87): a pausa é automática já no beta. O gatilho de números novos **sobe para mais de 300 números que nunca falaram com a instância em 24 h**. Os outros sinais continuam (3 `logged_out` ou 3 trocas de número em 7 dias). Entram como sinais os envios com `source: mcp` e os avisos em massa em grupo (ponto de partida: o mesmo texto enviado a 20 ou mais grupos em 1 h; limiar em config).
- **D-143 · LGPD do agente: só nos termos de uso.** O agente da linha Agentes lê o conteúdo das conversas dos números onde está ligado; a cobertura é a dos termos (D-60). ⚠️ Risco registrado: dados de saúde e de dívidas são sensíveis (LGPD, art. 11). Primeiro item da revisão jurídica da D-61. A D-40 continua valendo para o **agente de suporte**, que não lê conteúdo de mensagem.
- **D-144 · Lançamento para todos os públicos:** conteúdo orgânico do fundador para cada público (agências, devs e vibecoders, empresas que operam pelo WhatsApp), com ganchos e mecanismos próprios, todos mostrando o Zapet como base para construir a solução. A D-92 (Meta Ads só para agências) não muda.

**Pendências da rodada:**
1. **Teste de custo com conversas de vários tamanhos** (curta, média, longa e com base de conhecimento grande), para fechar a unidade, o valor e as franquias da D-136. Risco a medir: na contagem por cliente atendido, uma conversa enorme conta 1, igual a um "oi".
2. ~~**Retenção de mídia** na base de 7 dias e nos add-ons (a D-20 tinha 30 dias para mídia).~~ *(Fechada em 12/12/2026: mídia segue o texto, D-140.)*
3. **Prova no tenant interno** das menções em grupo (D-138) e dos endpoints de grupos e comunidades (D-139): fatia F8-14.
4. ~~**Fatias no PLANO.md** para a linha Agentes.~~ *(Feito: F8-00 a F8-14.)* Elas mexem em `packages/pricing` (F1-02), no checkout, na tela de planos, na Inbox (F3-06), no MCP (F5-03, F5-04) e no kill-switch (F6-05).

## 5. Ações pendentes do fundador (fora do código)

- [ ] **WhatsMiau:** confirmar por escrito a tolerância a disparo em massa (D-33) e o limite de instâncias por conta. *(Faturamento por vaga respondido: pró-rata, para no `delete`, D-130.)*
- [x] **AbacatePay (cartão):** cartão e checkout transparente liberados; o fluxo já roda no Garimpo (D-123, D-127)
- [x] **Woovi:** reembolso de parcela do Pix Automático já funciona no Garimpo (D-123). Falta só provar em produção, na conta interna, a jornada 2 com 1ª cobrança em D+7 (D-116) e o Pix avulso por QR — tarefa da F4, não do fundador
- [ ] **MillionSend:** conta, domínio de envio verificado (DKIM, SPF no subdomínio de retorno), região `sa-east-1` se houver, rastreamento desligado e chave `sending_access` (D-96, D-122)
- [ ] **WhatsMiau (opcional, nada bloqueia):** se retentam webhooks que falharam (D-118) e a tabela do `statusReason` (D-93.7). Validade do pareamento e tamanho de mídia já têm decisão (D-128, D-129) e são medidos na conta interna
- [x] **Regime:** Simples com Fator R (D-113). Falta abrir/ajustar o CNPJ com o contador
- [ ] **Meta Ads:** conta de anúncios de reserva e teste pequeno de criativos (D-64)
- [ ] **Domínios:** zapet.dev e subdomínios (app, docs, conectar) e o `*` (proxied) com a rota `*.zapet.dev/*` do `zapet-connect` para os endereços das agências, com rotas sem Worker para cada subdomínio do Zapet (F7-02b)
- [ ] **WhatsMiau:** aviso prévio de reajuste por escrito. *(Cobrança da vaga respondida: D-130. Reconciliação: não existe no fornecedor, D-118.)*
- [ ] **Taxas reais** do AbacatePay e da Woovi para recalcular a margem (D-84)
- [ ] **NFS-e em lote no beta** (D-88), no regime da D-113
- [ ] **Número de founder (D-82):** número reserva pronto caso o principal seja banido
- [ ] **Contingência:** o que fazer se a conta de anúncios ou a conta no AbacatePay for bloqueada (agora compartilhada com o Garimpo, D-126: um bloqueio derruba os dois)
- [x] **Tirar "a partir de R$ 17" de todo material e tela (D-85)****

## 6. Próximas rodadas

- [x] **Direção visual e marca:** `DESIGN.md` (paleta, tipografia, mascote: espécie, nome, poses, tom de voz), com as referências Grok Bot e agentes.chat (D-31)
- [x] **Fluxos-chave de UX** (telas e estados): onboarding/checklist, playground, link de conexão, inspetor de webhooks, checkout do trial, tela de downgrade (D-45), suspensão
- [x] **Status page, SLA e observabilidade** (D-71 a D-75; status page pós-MVP)
- [x] **Revisão adversarial** (REVISAO.md, D-76 a D-93)
- [x] **Alinhar as telas às decisões D-76 a D-93**
- [ ] **Painel do cliente final (Agência):** detalhes para depois do beta
- [x] **Plano de implementação** fatiado para agentes (D-59): [PLANO.md](PLANO.md), 10/12/2026
