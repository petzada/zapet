# Zapet — Plano de implementação (D-59)

> Fonte das decisões: [SPEC.md](SPEC.md) (`D-xx`), [REVISAO.md](REVISAO.md) e [DESIGN.md](DESIGN.md).
> Telas aprovadas: `design/telas/*.html`. Tokens e componentes: `design/tokens.css` e `design/components.css`.
> Criado em 10/12/2026, com as decisões até a D-131 aplicadas; a F8 (linha Agentes) entrou em 12/12/2026 com as D-132 a D-144. **O andamento vive nas issues do GitHub** (`petzada/zapet`, uma issue por fatia, milestone por fase); este arquivo é a definição das fatias.

---

## 1. Como este plano funciona

### 1.1 A fatia
Cada fatia é **uma tarefa para um agente, um PR, até ~1 dia de trabalho**, e termina em algo que dá para verificar com um comando ou um clique. Toda fatia traz:

- **ID:** fase e número, por exemplo `F2-05`.
- **Faz:** o que entrega, em uma ou duas frases.
- **Depende de:** as fatias que precisam estar no `main` antes. Fatias sem dependência entre si rodam **em paralelo**, cada uma no seu worktree.
- **Área:** pastas que a fatia pode mexer. Duas fatias paralelas nunca mexem na mesma área.
- **Pronto quando:** o critério verificável. Na maioria das fatias é um teste automatizado; nas de tela, o quadro correspondente do `design/telas` renderizado e comparado.
- **Refs:** decisões (`D-xx`) e telas que o agente precisa ler.

### 1.2 Regras para todo agente
1. **Contrato primeiro.** Rotas, eventos e erros nascem em `packages/contracts` (OpenAPI 3.1 + tipos). A implementação vem depois e tem teste de contrato contra a OpenAPI.
2. **O fornecedor só existe em `packages/provider`** (D-02). Nenhum outro pacote importa nada do WhatsMiau. Em teste, roda sempre o `FakeProvider`.
3. **Tenant em tudo.** Toda consulta filtra por `tenant_id`, e a RLS é a segunda barreira, aplicada com `SET LOCAL` dentro de transação (D-56, D-121). Toda fatia com acesso a dados tem um teste "o tenant B não vê o tenant A".
4. **Erro é problem+json completo** (D-21, D-93.3), com `code` que já está no enum do catálogo. `code` novo entra primeiro no catálogo.
5. **Conteúdo de mensagem nunca vai para log, Sentry ou agente de suporte** (D-40, D-73, D-93.11).
6. **Telas usam só os tokens e componentes do design** (`packages/ui`). Valor solto de cor ou espaço em tela reprova a revisão.
7. **Textos de interface em pt-BR**, voz do DESIGN.md. Campos, rotas e `code` em inglês (D-17).
8. **Repositório público (D-110).** Segredo nunca entra no código: só nos secrets da Cloudflare e do GitHub. Limites e gatilhos antiabuso ficam como constantes no código.
9. **Só produção (D-109).** Não existe staging nem preview. O CI roda tudo com fakes (fornecedor, gateways, e-mail). O merge no `main` publica em produção. Tudo que toca fornecedor ou gateway real nasce atrás de **feature flag por tenant**, liberada primeiro para o tenant interno da equipe.
10. **Definição de pronto:** typecheck e lint limpos, testes da fatia passando no CI e o "Pronto quando" demonstrado no PR. Quando a fatia exige prova real, ela é feita em produção, no tenant interno.

### 1.3 Mapa das fases

| Fase | Entrega | Quem usa no fim |
|---|---|---|
| **F0** Fundação | Monorepo, CI com deploy em produção, feature flags, banco, contratos, UI kit | Só a gente |
| **F1** Lista de espera | `zapet.dev` no ar captando e-mails (D-66 fase 1) | Público |
| **F2** Sandbox até a 1ª mensagem | Cadastro → instância de teste → 1ª mensagem → 1º webhook, tudo simulado (D-70) | Beta interno |
| **F3** WhatsApp de verdade | Fornecedor, link de conexão, Inbox, mídia, número de founder | Beta interno |
| **F4** Cobrança | Trial com cartão/Pix, planos, extras, régua 2/5/30 | Beta fechado |
| **F5** Ferramentas de DX | SDK, CLI, MCP, docs, `llms.txt`, prompts, starters | Beta fechado |
| **F6** Operação | Suporte com IA, admin, kill-switch, alertas, e-mails | Beta fechado |
| **F7** Saída do beta | NFS-e automática, extras de agência, checklist de lançamento | Lançamento aberto |

**Caminho crítico:** F0 → F2 → F3 → F4 → beta fechado. A F1 sai logo depois da F0, em paralelo com a F2. A F5 e a F6 andam em paralelo com a F3 e a F4.

---

## 2. Pré-requisitos do fundador (bloqueiam fases)

| Bloqueia | O que fazer | Ref |
|---|---|---|
| F0 | Contas: Cloudflare (Workers, Queues, R2, DO, Access, Turnstile, Web Analytics), PlanetScale Postgres (D-56; Neon de 12/12 a 30/12/2026), Sentry, repositório **público** `petzada/zapet` no GitHub (D-131), domínio `zapet.dev` no Cloudflare | D-55..58, D-110 |
| F1 | **MillionSend:** conta, domínio de envio verificado (SPF/DKIM) e chave de API | D-96 |
| F3 | **Key do WhatsMiau** para o tenant interno + respostas por escrito (tolerância a disparo em massa, limite de instâncias). Cobrança da vaga e pareamento já decididos (D-128, D-130) | §5 SPEC |
| F3 | Número de founder + número reserva (D-82) | D-82 |
| F4 | Nada externo: cartão e transparente liberados e o fluxo já roda no Garimpo (mesmas contas, D-126). Só a **jornada 2 com trial (D+7)** e o **Pix avulso por QR** ainda não rodaram em lugar nenhum: provar em produção na conta interna (D-123) | D-116, D-123, D-126 |
| F4 | CNPJ no Simples com Fator R; revisão dos termos, DPA e reembolso que o Claude redigir (F4-09) | D-112, D-113 |
| F6 | Bot do Telegram para alertas | D-74 |

---

## 3. Fatias

### F0 · Fundação

| ID | Faz | Depende de | Área | Pronto quando | Refs |
|---|---|---|---|---|---|
| F0-01 | Monorepo pnpm + Turborepo com os apps e pacotes da estrutura proposta, TS estrito, Biome, Vitest | — | raiz | `pnpm build && pnpm test` verde num repo vazio | D-59 |
| F0-02 | CI no GitHub Actions: typecheck, lint, test e build por pacote afetado; o merge no `main` publica os Workers em produção; feature flags por tenant | F0-01 | `.github/`, `packages/flags` | PR de exemplo mostra os checks; o merge publica; uma flag liga só para o tenant interno | D-55, D-109 |
| F0-03 | `packages/contracts`: esqueleto da OpenAPI 3.1, envelope de erro problem+json, **catálogo fechado de `code`** (enum), envelope de evento de webhook, paginação `starting_after`/`ending_before`/`since` | F0-01 | `packages/contracts` | Lint da OpenAPI passa; tipos gerados compilam; teste valida exemplos contra o schema | D-21, D-50, D-93.3, D-93.6, D-93.14 |
| F0-04 | `packages/db`: conexão via Hyperdrive, migrations, tabelas base (`tenants`, `users`, `projects`, `api_keys`, `instances`), RLS por `tenant_id`, helper de tenant | F0-01 | `packages/db` | Migration sobe pelo script do CI; RLS com `SET LOCAL` em transação e role que não é dona das tabelas; teste "tenant B não lê tenant A" passa; medição de latência da transação por consulta | D-13, D-56, D-80, D-121 |
| F0-05 | `packages/ui`: tokens (`tokens.css`), componentes de `components.css`, `shell.css`, ícones Lucide, mascote em WebP, temas claro/escuro com `data-theme` e sem flash | F0-01 | `packages/ui` | Página de vitrine renderiza os quadros de `guide-components.html` iguais ao desenho, nos dois temas | DESIGN.md, item 9 |
| F0-06 | `apps/api` com Hono: `/v1/health`, `request_id`, handler de erro problem+json, Sentry (sem conteúdo de mensagem) | F0-03 | `apps/api` | `curl /v1/health` em produção responde; um erro forçado aparece no Sentry com `request_id` | D-21, D-73 |
| F0-07 | `packages/provider`: interface `Provider` (criar/conectar/QR/status/enviar/desconectar/apagar) + `FakeProvider` em memória | F0-03 | `packages/provider` | Suite de contrato roda contra o `FakeProvider` | D-02 |

### F1 · Lista de espera (sai logo depois da F0)

| ID | Faz | Depende de | Área | Pronto quando | Refs |
|---|---|---|---|---|---|
| F1-01 | `apps/web` com React Router v7 + prerender: landing completa (hero, bento, para quem é, FAQ, preços com recomendador e comparativo, FAQ de cobrança, fechamento, rodapé), claro/escuro e celular | F0-05 | `apps/web` | Quadros 01, 05, 06 e 07 de `site.html` batem com o render; Lighthouse ≥ 90 em performance e acessibilidade | D-58, D-66, D-85, `site.html` |
| F1-02 | Recomendador de plano como função pura e testada (Solo/Builder/Constructor + extras a R$ 39,90; Agência a partir de 50, sem preço) | F0-01 | `packages/pricing` | Testes cobrem 1, 2, 3, 4, 7, 10, 12 e 50 números com os textos do quadro S4 | D-09, D-10, D-85 |
| F1-03 | `POST /v1/waitlist` (rota interna): e-mail validado, aceite LGPD gravado com versão e data, dedupe ("já está na lista"), Turnstile invisível com desafio quando desconfia | F0-04, F0-06 | `apps/api`, `packages/db` | Testes dos 8 estados do quadro S1 de `site.html` (inválido, sem aceite, duplicado, falha, robô…) | D-60, `site.html` S1 |
| F1-04 | Formulário ligado à API: o campo vira a mensagem de sucesso sem mover o hero; e-mail de confirmação (sem bônus, D-98) | F1-01, F1-03 | `apps/web`, `packages/emails` | E2E (Playwright) com o fake de e-mail: enviar → mensagem no lugar do campo → e-mail de confirmação gerado; em produção, o e-mail chega pelo MillionSend | D-96, `site.html` 02, `emails.html` |
| F1-05 | Deploy em `zapet.dev` com Cloudflare Web Analytics | F1-04, F1-06 | infra | Site no domínio, envio real gravando na base de produção | D-104 |
| F1-06 | Política de privacidade redigida pelo Claude a partir da spec e de modelos de SaaS e LGPD; página no site | F1-01 | `apps/web/legal` | Fundador aprovou o texto no PR | D-61, D-112 |

> O **chat vendedor** do site (D-41) entra na F6, junto do agente de suporte (D-100). Até lá, o botão "Dúvidas? Pergunte" fica fora do ar.

### F2 · Sandbox até a 1ª mensagem (caminho crítico)

**Backend**

| ID | Faz | Depende de | Área | Pronto quando | Refs |
|---|---|---|---|---|---|
| F2-01 | Better Auth: Google + link mágico, sessão do painel, Turnstile no cadastro; no 1º login cria tenant, **projeto padrão** e grava o aceite dos termos (clickwrap) | F0-04, F0-06 | `apps/api/auth`, `packages/db` | E2E: cadastro por link mágico cria tenant + projeto padrão + aceite com versão | D-30, D-57, D-80, D-93.16 |
| F2-02 | Projetos: CRUD, seletor global, regra "nenhuma instância sem projeto" | F2-01 | `apps/api/projects` | Testes de CRUD e de isolamento entre tenants | D-80 |
| F2-03 | API keys `zp_test_`/`zp_live_`: criar, listar com prefixo, revogar, hash no banco; middleware Bearer resolve tenant + projeto + modo | F2-02 | `apps/api/keys` | Key revogada → 401; key de um projeto não alcança outro | D-18, D-57, D-76 |
| F2-04 | Bloqueio de navegador: CORS fechado e `403 browser_requests_blocked` com o prompt de correção no `hint` | F2-03 | `apps/api/middleware` | Teste com `Origin` de navegador recebe 403 com `hint` | D-79 |
| F2-05 | Instâncias de teste: `POST/GET/PATCH/DELETE /v1/instances`, ids `inst_…`, até 5 por projeto, `409 instance_mode_mismatch` | F2-03, F0-07 | `apps/api/instances` | Testes de contrato contra a OpenAPI e dos limites | D-18, D-26, D-93.5, D-93.17 |
| F2-06 | **Sandbox em Durable Object:** instância "conecta" na hora, aceita envios, gera eventos; números mágicos `0400/0409/0429/0500`; "simular mensagem recebida" | F2-05 | `apps/api/sandbox` | Teste de cada número mágico devolve o erro ou evento documentado | D-26, D-93.10 |
| F2-07 | Envio `POST /v1/instances/{id}/messages`: tipos da D-22, normalização de `to` (D-19), resposta híbrida 201/202 em ~8 s, estados `queued → sent → delivered → read \| failed` | F2-06 | `apps/api/messages` | Testes: telefone em 5 formatos, `invalid_phone` com `hint`, timeout vira 202 + `message.sent` | D-19, D-22, D-78 |
| F2-08 | Idempotência (`Idempotency-Key` 24 h, `422 idempotency_key_reused`) + dedupe de 10 s sem key (`200` + `Zapet-Duplicate-Of`) em DO | F2-07 | `apps/api/messages` | Testes das três situações da D-93.4 | D-47, D-93.4 |
| F2-09 | Rate limit em DO: 10 msg/s por instância (rajada 20), 50 req/s por key de leitura, headers `RateLimit-*`, `429` com `Retry-After` | F2-07 | `apps/api/ratelimit` | Teste com o runtime local do Workers estoura no número certo | D-49 |
| F2-10 | Webhooks de saída: endpoint por projeto e modo, segredo, assinatura HMAC `Zapet-Signature`, entrega por Queue com 8 tentativas em 24 h, timeout de 8 s, pausa após falhas contínuas | F2-06 | `apps/api/webhooks` | Teste ponta a ponta: evento do sandbox chega num receptor de teste com assinatura válida; receptor fora → retries e pausa | D-24, D-93.6, D-93.17 |
| F2-11 | Log de entregas (30 dias, tabela particionada), reenviar, "enviar evento de teste", backlog de pausados com TTL 72 h e `redelivered: true` | F2-10 | `apps/api/webhooks`, `packages/db` | Testes de reenviar, descartar e "últimos N" | D-24, D-93.9 |
| F2-12 | Inspetor ao vivo em WebSocket (DO): eventos do projeto em tempo real para o painel | F2-10 | `apps/api/live` | Painel de teste recebe o evento em menos de 1 s | D-27 |
| F2-13 | Funil instrumentado em tabela própria: cadastro, instância de teste, 1ª mensagem, 1º webhook, número real, pago; tempo até a 1ª mensagem | F2-07 | `apps/api/metrics` | Consulta de funil devolve os tempos de um cadastro de teste | D-70, D-104 |
| F2-14 | **Convites do beta:** cadastro fechado; link de convite válido só para o e-mail convidado; "Pedir convite" grava na lista de espera; flag global para abrir o cadastro no lançamento | F2-01, F1-03 | `apps/api/invites`, `packages/db` | Testes: e-mail sem convite não cria conta; convite de outro e-mail é recusado; flag aberta libera todos | D-97 |

**Painel (`apps/dashboard`)**

| ID | Faz | Depende de | Área | Pronto quando | Refs |
|---|---|---|---|---|---|
| F2-20 | Casca do painel: lateral, seletor de projeto, toggle Teste/Produção, menu do avatar (Conta, Tema, Sair), tema claro/escuro, rotas | F0-05, F2-01 | `apps/dashboard/shell` | Quadros de casca de `inicio.html` e `tema-escuro.html` batem | D-80, `inicio.html` |
| F2-21 | Entrada: login, cadastro, link mágico enviado/expirado, duas perguntas da D-32, aceite dos termos | F2-20 | `apps/dashboard/auth` | Todos os quadros de `entrada.html` reproduzidos e E2E do cadastro passa | D-30, D-32, `entrada.html` |
| F2-22 | **Início com checklist de 5 passos** personalizado pela ferramenta, com prompt, MCP e Playground como portas | F2-21, F2-05 | `apps/dashboard/inicio` | Quadros de `inicio.html` batem; checklist avança com eventos reais do sandbox | D-03, D-32, D-81, `inicio.html` |
| F2-23 | Playground: compor envio, ver resposta, código equivalente em curl/JS/Python, prompt de erro | F2-22, F2-07 | `apps/dashboard/playground` | Quadros de `playground.html`; envio no sandbox mostra 201 e o código | D-03, `playground.html` |
| F2-24 | Instâncias de teste: lista, criar, renomear, configurações, excluir (sem mover de projeto, D-105) | F2-22 | `apps/dashboard/instancias` | Quadros de teste de `instancias.html` | D-80, `instancias.html` |
| F2-25 | API keys: criar, copiar uma vez, revogar, seção "Ferramentas de IA" (vazia até a F5) | F2-22, F2-03 | `apps/dashboard/keys` | Quadros de `keys.html` | D-94, `keys.html` |
| F2-26 | Webhooks: configurar endpoint, log de entregas, reenviar, evento de teste, inspetor ao vivo, backlog de pausados | F2-22, F2-11, F2-12 | `apps/dashboard/webhooks` | Quadros de `webhooks.html` | D-24, D-27, `webhooks.html` |
| F2-27 | Erros e casos de borda do painel: 404, 500, sessão expirada, sem conexão | F2-20 | `apps/dashboard/erros` | Quadros de `erros.html` | `erros.html` |

> **Marco F2:** um cadastro novo manda a 1ª mensagem no sandbox em menos de 5 minutos, medido pela F2-13, sem tocar no WhatsMiau.

### F3 · WhatsApp de verdade

| ID | Faz | Depende de | Área | Pronto quando | Refs |
|---|---|---|---|---|---|
| F3-01 | `WhatsMiauProvider` implementando a interface; `instanceName` opaco `zp_<ulid>`; criação com todos os eventos, segredo do ingress em `webhook.headers` e `syncFullHistory: false`; mapa de erros do fornecedor para o catálogo (423 → `503 provider_unavailable`); segue `fornecedores/wm-*.md` | F0-07 | `packages/provider` | Suite de contrato passa contra o WhatsMiau real no tenant interno (rodada manual, com o secret só na Cloudflare) | D-02, §2.1, D-118, D-122 |
| F3-02 | **Worker de entrada separado:** recebe do WhatsMiau, confere o segredo do header, grava em Queue e só então responde 2xx; copia a mídia recebida (`mediaUrl`) para o R2; deploy independente; alerta de silêncio anormal por instância | F3-01 | `apps/ingress` | Teste: evento do fornecedor vira evento Zapet na Queue; API fora não perde evento | D-93.8 |
| F3-03 | Tradução de eventos do fornecedor para os eventos Zapet (D-24), `chat_id` estável com LID + telefone unificados, `instance.disconnected.reason` (com `unknown`), `instance.phone_changed` pelo `wuid`, eco `fromMe` confirmando `sent`; dedupe por `key.id` (`undecryptable` + `recovered`, `messages.set`) | F3-02 | `apps/api/events` | Testes com payloads reais gravados (fixtures) | D-19, D-93.6, D-93.7, D-93.12, D-119, D-122 |
| F3-04 | Instâncias de produção: criar só dentro da franquia (`402 quota_exceeded` acima), conectar, QR, status, desconectar, trocar número | F3-01, F2-05 | `apps/api/instances` | Testes de franquia; conexão real feita no tenant interno, em produção | D-34, D-76, D-109 |
| F3-05 | `apps/connect` (`conectar.zapet.dev/<token>`): link que expira em 24 h, pode ser revogado; no celular, código de pareamento (`pairingCode` do WhatsMiau) renovado a cada 60 s, sem contador (D-128); no computador, QR; status ao vivo em WebSocket | F3-04 | `apps/connect` | Quadros de `conexao.html` em 390 px; conexão real por código pelo celular, no tenant interno | D-14, D-107, `conexao.html` |
| F3-06 | Inbox: guardar mensagens, chats e contatos; `GET /chats`, `/contacts`, `/messages` com paginação e `since`; retenção 90 dias por partição | F3-03 | `apps/api/inbox`, `packages/db` | Testes de paginação e de expurgo por `DROP PARTITION` | D-15, D-20, D-93.14 |
| F3-07 | Mídia: `POST /v1/media` (16 MB para foto, vídeo e áudio; 100 MB para documento; 24 h no R2), envio por `url`/`base64`/`media_id`, mídia recebida por URL assinada e `GET /v1/media/{id}` por 30 dias | F3-06 | `apps/api/media` | Testes de upload, URL assinada expirada e expurgo | D-23, D-93.17, D-129 |
| F3-08 | LGPD por contato: apagar (`DELETE …/chats/{chat_id}/data`), exportar; Inbox desligada por instância (modo só relay, payload mascarado no log) | F3-06 | `apps/api/inbox` | Testes de apagar, exportar e do mascaramento | D-63, D-93.11 |
| F3-09 | 1ª mensagem real do sandbox pelo **número de founder**, só para o WhatsApp do cadastro confirmado por código, até 10 por dia por cadastro; acima disso segue simulado, sem aviso no painel | F3-01, F2-07 | `apps/api/sandbox` | Testes do teto e do destino; prova real no tenant interno: mensagem chega no celular do cadastro | D-82, D-102 |
| F3-10 | Health check das instâncias por Cron e aviso por e-mail de número desconectado há mais de 10 min | F3-04 | `apps/api/cron` | Teste com o fake derrubando instâncias gera o e-mail agrupado | D-83, D-95 |
| F3-11 | Operações além do envio: editar e apagar para todos (`PATCH`/`DELETE …/messages/{id}`), marcar como lida e "digitando…/gravando…" por chat, verificar números e foto de perfil, opções da instância (recusar ligações com mensagem, ignorar grupos, sempre online, ler automaticamente); `buttons` e `poll` liberados só após confirmar o payload de resposta | F3-03 | `apps/api/messages`, `apps/api/instances` | Contrato na OpenAPI; prova real de cada operação no tenant interno | D-120 |
| F3-20 | Painel: instâncias de produção (conectar, QR, link, trocar número, arquivar Inbox anterior, excluídas recentemente) | F3-04, F3-05 | `apps/dashboard/instancias` | Quadros de produção de `instancias.html` | `instancias.html` |
| F3-21 | Painel: Inbox (lista, conversa, mídia, apagar e exportar contato, Inbox desligada) | F3-06, F3-08 | `apps/dashboard/inbox` | Quadros de `inbox.html` | `inbox.html` |
| F3-22 | Checklist passo 5, "Levar seu app para produção": key de produção, prompt de troca, copiar webhook, conclui na 1ª chamada `zp_live_` | F3-04, F2-22 | `apps/dashboard/inicio` | E2E com fakes fecha o passo 5; prova real no tenant interno | D-81 |

### F4 · Cobrança

| ID | Faz | Depende de | Área | Pronto quando | Refs |
|---|---|---|---|---|---|
| F4-01 | `packages/billing`, **portado de `garimpo/shared/pagamento`** (D-127): interface de gateway + fake + **adapter AbacatePay (cartão, checkout transparente)**, marca `zapet_cobranca` em `metadata` e descarte de eventos sem ela (D-126), conciliação pela listagem; tokenização com `abacatepay.js`, validação de R$ 1,00 estornada, cobrança por `cardToken` (mensalidade, extra, upgrade) sem repetir após timeout, reembolso pela API, webhooks com assinatura verificada | F0-04 | `packages/billing` | Suite de contrato contra o fake e contra o AbacatePay real no tenant interno | D-106, D-114, D-115, D-126, D-127 |
| F4-10 | **Adapter Woovi (Pix), portado do Garimpo:** Pix Automático na jornada 2 para o trial (D+7, valor fixo = valor do plano) e `PAYMENT_ON_APPROVAL` para upgrade e extra (nova autorização paga na hora, crédito devolvido por reembolso parcial), `correlationID` com prefixo `zapet-`, conferência das parcelas a cada 5 min, lições da D-127, Pix avulso por QR (extra, upgrade, fatura em aberto), webhooks com `x-webhook-signature` e idempotência por `globalID` | F4-01 | `packages/billing` | A mesma suite de contrato passa com a Woovi | D-106, D-116, D-124, D-126, D-127 |
| F4-02 | Modelo de planos, franquia e extras (até 5 sem análise), usando `packages/pricing` | F4-01, F1-02 | `packages/billing`, `packages/db` | Testes de franquia e do teto de extras | D-09, D-10, D-86 |
| F4-03 | Checkout do trial: aceite ativo dos termos, cartão Visa/Mastercard (AbacatePay) ou Pix Automático (Woovi, com CEP e número), 7 dias nos dois, sem cupom; no Pix, o número real só libera após a aprovação do mandato | F4-02, F4-10, F4-09, F2-21 | `apps/api/billing`, `apps/dashboard/checkout` | Quadros de `checkout.html`; trial começa em produção, no tenant interno, nos dois meios (D-123) | D-08, D-29, D-98, D-106, `checkout.html` |
| F4-04 | Fim do trial no D7, cobrança automática; falha leva direto à suspensão; delete no fornecedor no D7+3 | F4-03 | `apps/api/billing` | Testes de máquina de estados com relógio simulado | D-43 |
| F4-05 | Upgrade, downgrade (fatura nova antes de confirmar) e extra pago antes de liberar | F4-02 | `apps/api/billing`, `apps/dashboard/plano` | Quadros de `plano.html`; caso Constructor → Solo mostra R$ 396,10 | D-44, D-45, D-86, `plano.html` |
| F4-06 | Régua 2/5/30: `402 payment_required`, webhooks pausados, `logout` + `delete` no D5, apagar no D30 com aviso no D25; leitura e keys de teste seguem na suspensão | F4-04 | `apps/api/billing`, `apps/api/cron` | Testes com relógio simulado de cada dia da régua | D-42, D-93.13 |
| F4-07 | Cancelamento em 1 clique, exportação da Inbox a qualquer momento, reembolso da 1ª cobrança em 7 dias com disjuntor (cartão: `/transparents/refund`, liquidado vira tarefa de Pix no admin; Pix: `/api/v1/refund` pelo `endToEndId`, como no Garimpo) | F4-04 | `apps/api/billing` | Testes de elegibilidade (uma vez por CPF/cartão) e do caminho "já liquidado" | D-38, D-46, D-89, D-115 |
| F4-09 | Termos de uso, DPA e política de reembolso redigidos pelo Claude a partir da spec e de modelos de SaaS, WhatsApp e LGPD; versão gravada para o clickwrap | F1-06 | `apps/web/legal` | Fundador aprovou os textos no PR | D-60, D-61, D-112 |
| F4-08 | Painel: Conta e Plano (faturas, meio de pagamento, cancelar) e tela de suspensão | F4-05, F4-06 | `apps/dashboard/conta`, `apps/dashboard/suspensao` | Quadros de `conta.html`, `plano.html` e `suspensao.html` | `conta.html`, `suspensao.html` |

### F5 · Ferramentas de DX (paralela à F3 e à F4)

| ID | Faz | Depende de | Área | Pronto quando | Refs |
|---|---|---|---|---|---|
| F5-01 | SDK `zapet` (npm) gerado da OpenAPI + camada à mão: `Idempotency-Key` automático, retry com backoff, auto-paginação, `webhooks.verify`, enums abertos | F2-11 | `packages/sdk` | Roda em Node, Deno, Bun e numa Supabase Edge Function de exemplo | D-25, D-93.4, D-93.15 |
| F5-02 | CLI: `npx zapet login` por código de confirmação e `npx zapet listen --forward` com túnel em DO | F5-01, F2-12 | `packages/cli`, `apps/api/tunnel` | E2E: evento do sandbox chega num `localhost` de teste | D-27, D-94 |
| F5-03 | MCP remoto (`createMcpHandler`, HTTP streamable) com OAuth pelo plugin `mcp()` do Better Auth, por projeto e modo; tools de instâncias, conexão, webhooks, logs e código | F2-11 | `apps/api/mcp` | Conecta no Claude e no Cursor; autorização aparece em "Ferramentas de IA" | D-28, D-94 |
| F5-04 | MCP envia mensagens com os limites: ligado por instância, 50/dia, só para quem já conversou | F5-03, F3-06 | `apps/api/mcp` | Testes de cada limite | D-77 |
| F5-05 | Docs: Fumadocs + Scalar em `docs.zapet.dev`; páginas de cada `code` de erro; `llms.txt` e `llms-full.txt` gerados da mesma fonte | F0-03, F1-01 | `apps/web/docs` | Cada `code` do catálogo tem página; `llms.txt` publicado | D-21, D-51 |
| F5-06 | Prompts por ferramenta (Lovable, Bolt, v0, Cursor, Claude Code, Windsurf), em inglês, com `ZAPET_INSTANCE_ID` e Edge Function do Supabase | F5-05 | `packages/prompts` | **Teste de ponta a ponta manual** no Lovable, Bolt e Cursor reais, registrado no PR | D-52, D-93.1, D-93.5 |
| F5-07 | Receitas (bot de IA, mini-CRM, captura de leads) e starters open source (Lovable remixável, Next.js + Supabase) | F5-06 | `apps/web/docs`, repos de starter | Starter Next.js sobe com o botão Deploy e manda mensagem no sandbox | D-53, D-54 |
| F5-08 | Painel: Ferramentas de IA (MCP e CLI autorizados, desconectar) | F5-03, F2-25 | `apps/dashboard/ferramentas` | Quadros de `ferramentas.html` | D-94, `ferramentas.html` |

### F6 · Operação

| ID | Faz | Depende de | Área | Pronto quando | Refs |
|---|---|---|---|---|---|
| F6-01 | E-mails transacionais em `packages/emails` (adapter MillionSend + fake; só e-mail, sem WhatsApp, D-95): link mágico, boas-vindas, trial D5/D6, recibo, cobrança falhou, D2/D5/D25, webhook pausado, número caiu, exportação pronta; agrupamento e preferências | F2-01 | `packages/emails` | Quadros de `emails.html` renderizados nos clientes de e-mail de teste | D-83, `emails.html` |
| F6-02 | Agente de suporte (Haiku) com tools determinísticas, escopo pela sessão, confirmação na UI, sem conteúdo de mensagem, auditoria e disjuntor | F4-07, F3-08 | `apps/api/support` | Testes: o agente não age em outro tenant; reembolso sem clique não executa | D-35, D-37..40 |
| F6-03 | Widget de suporte no painel: conversa, card de confirmação, ticket aberto, fallback | F6-02 | `apps/dashboard/suporte` | Quadros de `suporte.html` | D-39, `suporte.html` |
| F6-04 | Chat vendedor no site (mesmo agente, sem tools de conta) e envio de lead de Agência ao fundador | F6-02, F1-04 | `apps/web`, `apps/api/support` | Quadros 03 e 04 e S2 de `site.html` | D-41, `site.html` |
| F6-05 | Kill-switch do beta: sinais (mais de 150 números novos em 24 h, 3 `logged_out` em 7 dias, 3 trocas de número em 7 dias) **só alertam** no Telegram; a pausa é manual pelo admin e gera `403 account_suspended` com a faixa neutra | F3-03, F6-07 | `apps/api/abuse` | Teste com sinais sintéticos gera o alerta sem pausar; a pausa manual bloqueia o envio | D-87, D-103 |
| F6-06 | Admin mínimo atrás do Cloudflare Access: buscar cliente, ver conta sem mensagens, pausar/reativar, preço custom da Agência, reembolso, aviso de incidente, **convidar pessoas da lista de espera** e ver o funil | F6-05, F4-07, F2-14 | `apps/admin` | Só o e-mail do fundador entra; toda ação gera log de auditoria | D-75, D-85, D-91, D-97, D-104 |
| F6-07 | Alertas: Sentry → Worker de repasse separado → Telegram (críticos); resumo diário por e-mail | F0-06 | `apps/alerts` | Erro forçado em produção (rota de teste protegida) chega no Telegram | D-74 |
| F6-08 | `503 provider_unavailable` automático com o fornecedor fora e aviso de incidente no topo do painel | F3-01, F6-06 | `apps/api`, `apps/dashboard/shell` | Teste com o `FakeProvider` derrubado | D-75 |
| F6-09 | Painel no celular mínimo: login, pagar fatura, status e reconectar por código | F4-08, F3-20 | `apps/dashboard` | Quadros de `celular.html` em 390 px | `celular.html` |

> **Marco do beta fechado:** F2 (com os convites da F2-14), F3, F4 e F6-01, F6-02, F6-05, F6-06 e F6-07 no ar, e o checklist de pré-requisitos do fundador fechado.

### F7 · Saída do beta (antes do lançamento aberto)

| ID | Faz | Refs |
|---|---|---|
| F7-01 | NFS-e automática a cada fatura paga, por e-mail; fornecedor escolhido no fim do beta (Woovi ou NFE.io/eNotas) | D-88, D-117 |
| F7-02 | Extras de agência: membros de time, link de conexão com marca própria | D-16, D-68 |
| F7-03 | Revisão das métricas do beta (ativação, tempo até a 1ª mensagem, reembolsos) e dos limites do MCP | D-70, D-77, D-89 |
| F7-04 | Status page no statuspage.one | D-72 |
| F7-05 | Kill-switch automático: a pausa passa a acontecer sozinha nos gatilhos da F6-05 | D-87, D-103 |
| F7-06 | Abrir o cadastro (flag da F2-14) e trocar o botão do site para "Começar teste grátis" | D-66, D-97 |

---

### F8 · Linha Agentes (Rodada 23, D-132 a D-144)

Entra no beta fechado junto com a F4. As fatias abaixo **refazem** partes já entregues (F1-01, F1-02, F3-04, F3-06, F4-02) para a escada nova; o resto é novo. Fatias com tela pedem o quadro em `design/telas` antes (F8-00).

| ID | Faz | Depende de | Área | Pronto quando | Refs |
|---|---|---|---|---|---|
| F8-00 | Design das telas novas: Agentes (lista, criar por modelo, instruções, base de conhecimento, ferramentas, testar no sandbox, ligar/desligar, uso da franquia), planos e preços na escada nova, add-ons de retenção, busca na Inbox | — | `design/telas` | Quadros aprovados pelo fundador no PR, nos dois temas e em 390 px | D-133, D-135, D-136, D-140, DESIGN.md |
| F8-01 | Escada nova em `packages/pricing` e `packages/billing`: API por número (R$ 37, quantidade livre), Agentes 1/3/10 (R$ 97/197/497), extra pelo unitário, add-ons de retenção do plano (R$ 9,90 e R$ 19,90), recursos por degrau como dados; migração dos planos antigos | — | `packages/pricing`, `packages/billing`, `packages/db` | Testes do recomendador e da franquia com a escada nova; nenhum preço solto fora do pacote | D-133, D-134, D-135, D-140 |
| F8-02 | Retenção por instância (7/30/90) gravada na instância, leitura filtrada pelo corte da instância, limpeza diária em lotes (partições mensais como teto de 90 dias) e busca de texto em `GET /v1/instances/{id}/messages?q=` | F8-01 | `apps/api/inbox`, `packages/db`, `packages/contracts` | Testes: instância de 7 dias não lê o 8º dia; limpeza apaga só o vencido; busca acha por trecho; tenant B não vê tenant A | D-140, D-93.14 |
| F8-03 | Contrato e cadastro do agente: `/v1/agents` (CRUD) ligado a instâncias, modelo de agente, instruções, horário, ferramentas ligadas, roteamento entre agentes (Agentes 3+); limites do degrau validados no servidor | F8-01 | `packages/contracts`, `apps/api/agents`, `packages/db` | Contrato na OpenAPI; testes de limite por degrau (1 agente por número no Agentes 1) | D-132, D-135, D-138 |
| F8-04 | Execução do agente: consome `message.received`, junta mensagens em sequência, chama o Haiku com as tools, responde; pausa na conversa quando o dono responde pelo celular (`source: phone`); início por gatilho (`POST …/agents/{id}/start`); conta clientes atendidos no mês, tolerância de 20% e parada; grava tokens por tenant e mês (como `uso_por_mes` do Garimpo); conteúdo nunca em log | F8-03 | `apps/api/agent-runtime`, `packages/db` | Testes com modelo fake: resposta, transbordo, gatilho, parada em 120%; prova real no tenant interno | D-136, D-138, D-37, D-40 |
| F8-05 | Ferramentas do agente: base de conhecimento (texto e arquivos), transbordo, chamar o sistema do cliente (URL do cliente, resposta validada), Google Agenda (OAuth Google), salvar lead e etiquetas; liberadas por degrau | F8-04 | `apps/api/agent-tools`, `packages/db` | Testes de cada ferramenta com fakes e do bloqueio por degrau; Agenda provada no tenant interno | D-135, D-138 |
| F8-06 | Grupos e comunidades na API (no formato do Zapet, sobre `/group/*` e `/community/*`) e menção em grupo para o agente (`contextInfo.mentionedJid`, incluindo `@lid` do próprio número) | F3-01 | `packages/provider`, `apps/api/groups`, `packages/contracts` | Contrato na OpenAPI; prova real de criar grupo, adicionar, avisar e da menção chegando | D-138, D-139 |
| F8-07 | MCP do agente: tools para criar, ajustar, testar no sandbox e ligar o agente, e ver o uso da franquia | F8-03, F5-03 | `apps/api/mcp` | Agente criado e testado de ponta a ponta pelo Claude Code no sandbox | D-132, D-94 |
| F8-08 | Painel: tela Agentes, uso da franquia, add-ons de retenção e busca na Inbox | F8-00, F8-03, F8-02 | `apps/dashboard/agentes`, `apps/dashboard/inbox` | Quadros da F8-00 batem | F8-00 |
| F8-09 | Site na escada nova: preços, recomendador, comparativo, FAQ de cobrança, "modelo de ponta" sem nome de modelo, páginas por público | F8-00, F8-01 | `apps/web` | Quadros de preços da F8-00 batem; nenhum texto cita o modelo da Agência | D-133, D-144 |
| F8-10 | Bancada de custo do agente: conversas curtas, médias, longas e com base de conhecimento grande, rodadas no Haiku real; relatório de custo por cliente atendido para fechar a D-136 | F8-04 | `apps/api/agent-runtime/bancada` | Relatório anexado ao PR e decisão do fundador sobre franquia e preço | D-136 |
| F8-11 | Textos legais com o agente: termos, privacidade e DPA cobrindo o agente que lê conversas, dados sensíveis (art. 11) e a Anthropic como suboperadora | F4-09 | `apps/web/legal`, `packages/contracts` | Fundador aprovou no PR; versão nova do clickwrap gravada | D-143, D-61 |
| F8-12 | Docs da linha Agentes: agentes e gatilho, ferramentas por degrau, franquia, grupos e comunidades, busca e retenção, MCP sem limite, `llms.txt` e erros novos | F8-02, F8-03, F8-06, F5-04 | `apps/web/docs` | Páginas no ar, exemplos conferidos contra a OpenAPI; nenhum texto cita o modelo da Agência | D-132, D-138..141 |
| F8-13 | Painel do cliente final com a marca da agência (white label), só no degrau Agência; escopo por cliente final, sem preço nem fatura do Zapet | F8-00, F8-01, F8-03, F7-02 | `apps/dashboard/cliente-final`, `apps/api/client-portal`, `packages/db` | Quadro da F8-00 bate; cliente final A não vê B; domínio da agência no tenant interno | D-135, D-137 |
| F8-14 | Prova real de grupos, comunidades e menção em grupo como `@lid` | F8-06 | — (prova e flag) | Prova comentada na issue e flag liberada | D-138, D-139 |

> O id do modelo da Agência vem de variável de ambiente (secret), nunca de constante no código: o repositório é público (D-110) e o modelo não é divulgado (D-133).

## 4. Paralelismo sugerido

| Onda | Fatias que rodam juntas |
|---|---|
| 1 | F0-01 |
| 2 | F0-02, F0-03, F0-04, F0-05, F1-02 |
| 3 | F0-06, F0-07, F1-01 |
| 4 | F1-03, F2-01, F3-01 (se a key do WhatsMiau já existir), F4-01 |
| 5 | F1-04, F2-02, F2-20, F6-07 |
| 6+ | Backend e painel da F2 em duas filas paralelas; F5-05 assim que a F1-01 estiver no `main` |

Cada onda tem no máximo **quatro implementadores ao mesmo tempo**, cada um com seu revisor (ORQUESTRADOR.md).

## 5. Como passar uma fatia para um agente

Cada fatia já é uma issue em `petzada/zapet` com tudo abaixo; o briefing é "implemente a issue #n" (ver ORQUESTRADOR.md). Modelo, para uso fora do orquestrador:

```
Fatia: <ID> · <Faz>
Leia: PLANO.md §1.2, as decisões <Refs> no SPEC.md e, se for tela, design/telas/<arquivo>.html
Área permitida: <Área>. Não mexa fora dela.
Pronto quando: <critério>. Mostre a prova no PR (saída do teste ou print do quadro lado a lado).
Abra o PR com o título "<ID>: <Faz>".
```

## 6. Pendências restantes

Nenhuma decisão de produto está em aberto: a rodada de 10/12/2026 fechou todas (D-95 a D-113), e o alinhamento com a doc dos fornecedores e com o Garimpo fechou as que apareceram depois (D-114 a D-130, `fornecedores/ALINHAMENTO.md`). Ficam só confirmações externas, que não bloqueiam o começo:

- **WhatsMiau:** se retenta webhooks, tabela do `statusReason`, formato de `whatsappNumbers` e payload de clique/voto. Validados no tenant interno na F3; `buttons` e `poll` só liberam depois (D-120).
- **Jornada 2 com trial e Pix avulso por QR** na Woovi: ainda não rodaram no Garimpo; são provados em produção na conta interna durante a F4 (D-123).
- **Taxas reais dos dois gateways**, para recalcular a margem da D-84 (não mexe em código).
