# Verificação da stack contra documentação oficial (consulta em 2026-12-10)

Legenda: **OK** = documentado e atende ao plano · **PROBLEMA** = documentado, mas conflita ou exige ajuste · **NÃO DOCUMENTADO** = a doc oficial consultada não confirma.

---

## 1. Cloudflare Workers + Hono — esperar um fornecedor externo por ~8 s

- **OK.** No plano pago, o tempo de CPU padrão é 30 s, configurável até 5 min (`limits.cpu_ms` até 300.000). A duração (wall time) de requisições HTTP **não tem limite** enquanto o cliente continuar conectado. Esperar `fetch()` **não conta** como tempo de CPU. — https://developers.cloudflare.com/workers/platform/limits/
- Atenção (não chega a ser problema): cada invocação pode ter **no máximo 6 conexões simultâneas** aguardando headers de resposta; a 7ª fica na fila. Há também limite de 10.000 subrequests por invocação (padrão). — https://developers.cloudflare.com/workers/platform/limits/
- Hono em Workers: a integração do Scalar mostra o padrão `export default app` com `Bindings` tipados para Workers. — https://scalar.com/products/api-references/integrations/hono

## 2. Cloudflare Queues — entrega de webhooks, 8 tentativas em 24 h

- **max_retries: OK.** Padrão 3, configurável. O máximo é **100 retries por mensagem**. Para 8 tentativas no total, use `max_retries = 7` (1 entrega + 7 retries). — https://developers.cloudflare.com/queues/platform/limits/ · https://developers.cloudflare.com/queues/configuration/configure-queues/
- **Retry exponencial: OK, mas não é nativo.** A doc diz que backoff exponencial não vem embutido: você calcula o atraso a partir de `msg.attempts` e chama `msg.retry({ delaySeconds })`. O `retry_delay` no nível da fila é fixo. — https://developers.cloudflare.com/queues/configuration/batching-retries/
- **Delay máximo: OK.** `delaySeconds` vai até **24 h** por mensagem/retry. Um cronograma de 8 tentativas somando ≤ 24 h cabe. — https://developers.cloudflare.com/queues/platform/limits/
- **Retenção: OK.** Padrão de 4 dias (345.600 s), configurável de 60 s até 14 dias. No plano Free é fixa em 24 h. — https://developers.cloudflare.com/queues/configuration/configure-queues/
- **DLQ: OK.** Esgotado `max_retries`, a mensagem vai para a `dead_letter_queue`, que é criada automaticamente se não existir. Sem DLQ, a mensagem é descartada. — https://developers.cloudflare.com/queues/configuration/configure-queues/
- **Cuidados documentados:**
  - A entrega é **at-least-once** e pode duplicar. Use um ID único por mensagem como chave de idempotência. — https://developers.cloudflare.com/queues/reference/delivery-guarantees/
  - Se uma mensagem do lote falhar, **o lote inteiro é reenviado**, a menos que você faça `ack` explícito das que deram certo. Para webhooks, faça `ack`/`retry` por mensagem. — https://developers.cloudflare.com/queues/configuration/batching-retries/
  - O consumidor tem 15 min de wall time por invocação; mensagens até 128 KB; 5.000 msg/s por fila. — https://developers.cloudflare.com/queues/platform/limits/

## 3. Durable Objects — rate limit, dedupe, WebSockets com hibernação

- **Rate limit de 10 msg/s por instância: OK.** O limite suave de um objeto é **1.000 req/s**, então 10 msg/s está muito abaixo. — https://developers.cloudflare.com/durable-objects/platform/limits/
- **Dedupe de 10 s: OK** (implementação própria). Cada objeto SQLite tem até 10 GB de storage no plano pago. — https://developers.cloudflare.com/durable-objects/platform/limits/
- **WebSockets com hibernação (inspetor ao vivo / status ao vivo): OK.** A Hibernation API mantém os clientes conectados enquanto o DO dorme, e ping/pong não interrompe a hibernação. — https://developers.cloudflare.com/durable-objects/best-practices/websockets/
  - Limites documentados:
    - Attachment serializado de até 16.384 bytes.
    - Mensagem recebida de até 32 MiB.
    - Alarms, requisições recebidas e `setTimeout`/`setInterval` impedem a hibernação.
    - Deploy com atualização forçada desconecta os sockets.
  - Fontes: https://developers.cloudflare.com/durable-objects/best-practices/websockets/ · https://developers.cloudflare.com/durable-objects/platform/limits/
  - **Número máximo de conexões WS por objeto: NÃO DOCUMENTADO.** A página só diz "thousands of clients per instance".
- **Túnel tipo "stripe listen": OK em princípio (padrão próprio).** O CLI abre um WS *de entrada* para o DO, que pode hibernar. Pontos a observar:
  - Um WS de **saída** não hiberna e conta no limite de 6 conexões simultâneas. — https://developers.cloudflare.com/workers/platform/limits/
  - Se o DO ficar esperando a resposta do CLI, isso o mantém ativo; essa espera não tem limite rígido de wall time enquanto o chamador estiver conectado. — https://developers.cloudflare.com/workers/platform/limits/

## 4. R2 — URLs pré-assinadas de 24 h e lifecycle de 1 e 30 dias

- **URL pré-assinada de 24 h: OK.** A validade vai de 1 s a 7 dias. Métodos aceitos: GET, HEAD, PUT e DELETE (POST não). — https://developers.cloudflare.com/r2/api/s3/presigned-urls/
- **PROBLEMA (se o plano previa domínio próprio):** URLs pré-assinadas **não funcionam com custom domains**, só no endpoint S3 (`*.r2.cloudflarestorage.com`). — https://developers.cloudflare.com/r2/api/s3/presigned-urls/
- **Lifecycle de 1 e 30 dias: OK.** Use `Expiration: { Days: N }` com filtro por prefixo (ex.: `tmp-1d/`, `keep-30d/`); o máximo é 1000 regras. — https://developers.cloudflare.com/r2/buckets/object-lifecycles/
  - Ressalva: os objetos são removidos "tipicamente em até 24 h" após a expiração. A regra de 1 dia pode, na prática, apagar em até ~2 dias. A granularidade é em dias. — https://developers.cloudflare.com/r2/buckets/object-lifecycles/

## 5. Cron Triggers

- **OK.** Sintaxe cron de 5 campos, sempre em **UTC**. Até 1.000 crons por conta no plano pago. CPU de 30 s (padrão, intervalo < 1 h) a 15 min (intervalo ≥ 1 h). Wall time de 15 min. Mudanças levam até 15 min para propagar. — https://developers.cloudflare.com/workers/configuration/cron-triggers/ · https://developers.cloudflare.com/workers/platform/limits/
- **Intervalo mínimo:** a doc mostra `* * * * *` (1 min), mas não declara o mínimo explicitamente.

## 6. Hyperdrive + PlanetScale Postgres

- **PlanetScale Postgres existe? OK.** A página de branching é específica de PlanetScale Postgres. — https://planetscale.com/docs/postgres/branching
- **Hyperdrive conecta? OK.** Há guia oficial da Cloudflare:
  - Use `pg` ≥ 8.16.3 ou Postgres.js, **não** o driver serverless da PlanetScale.
  - Ative `nodejs_compat`.
  - Recomenda-se placement hint na região do banco.
  - Fonte: https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-database-providers/planetscale-postgres/
- **Região São Paulo: OK.** `aws-sa-east-1` está listada e a página de regiões diz valer para Postgres. GCP `southamerica-east1` **não** está listada. Read-only regions são só para Vitess. — https://planetscale.com/docs/plans/regions
  - O placement hint usa o formato `{provider}:{region}`, ex. `aws:sa-east-1`. A doc mostra apenas `aws:us-east-1` como exemplo. — https://developers.cloudflare.com/workers/configuration/placement/
- **Particionamento: OK.** `pg_partman` 5.5.0 e `pg_partman_bgw` são suportados (o bgw exige restart pelo dashboard). Particionamento declarativo nativo não é citado na página. — https://planetscale.com/docs/postgres/extensions
- **RLS: NÃO DOCUMENTADO** pela PlanetScale como recurso.
  - Só há um post de blog da PlanetScale criticando RLS. Ele lembra que o dono da tabela e superusuários ignoram as políticas. — https://planetscale.com/blog/rls-sounds-great-until-it-isnt
  - **PROBLEMA potencial com Hyperdrive:** o pooling não suporta modificar estado de sessão "não documentado como suportado", nem `PREPARE`, advisory lock de sessão ou LISTEN/NOTIFY. RLS baseada em `SET` de sessão (`app.org_id`) é arriscada. Use `SET LOCAL`/`set_config(..., true)` dentro de transação explícita; isso é inferência minha, a doc não detalha. — https://developers.cloudflare.com/hyperdrive/reference/supported-databases-and-features/
- **Branching: OK, com limitações.**
  - Branches são bancos isolados.
  - Branches criadas pela página Branches vêm **sem schema e sem dados**; só vêm com dados se criadas a partir de backup.
  - **Não há merge automático de schema** (DDL aplicado manualmente em cada branch).
  - A região é fixa na criação.
  - 100 branches de dev por padrão.
  - Fonte: https://planetscale.com/docs/postgres/branching

## 7. Better Auth em Workers + Postgres; Google + magic link; organizações; OAuth provider para MCP

- **Workers: OK, com PROBLEMA de conexão.**
  - O guia Cloudflare do Better Auth exige `nodejs_compat` (padrão a partir de compat date 2026-08-04) e IP via `cf-connecting-ip`.
  - O guia diz que uma instância de auth em escopo de módulo **não pode** manter um cliente com conexões abertas (pool `pg`/`mysql2`) "even through Hyperdrive", e recomenda driver HTTP.
  - A doc **não diz** se criar a instância por requisição com `pg` via Hyperdrive é aceitável (NÃO DOCUMENTADO).
  - Também alerta que KV não serve como `secondaryStorage`.
  - Fonte: https://www.better-auth.com/docs/guides/cloudflare
- **Magic link: OK.** Plugin `magicLink`. O envio do e-mail é seu, no callback `sendMagicLink`. Expira em 300 s por padrão. — https://www.better-auth.com/docs/plugins/magic-link
- **Google:** não verifiquei a página específica de social providers (NÃO VERIFICADO nesta consulta).
- **Organizações: OK.** O plugin cobre membros, papéis, convites e times. — https://www.better-auth.com/docs/plugins/organization
- **OAuth/OIDC provider e MCP: OK.**
  - `@better-auth/oauth-provider` implementa OAuth 2.1 + OIDC. — https://www.better-auth.com/docs/plugins/oauth-provider
  - `@better-auth/mcp` (`mcp()`) é construído sobre ele e serve `/.well-known/oauth-protected-resource`. **Não registre `oauthProvider()` junto com `mcp()`.**
  - DCR vem **desligado** por padrão; é preciso ativar explicitamente (há também suporte a CIMD via `cimd()`).
  - Fonte: https://www.better-auth.com/docs/plugins/mcp

## 8. Sentry (`@sentry/cloudflare`)

- **OK para Workers e Durable Objects.**
  - Exige `nodejs_compat` e compat date ≥ 2024-09-23.
  - O plugin Vite instrumenta automaticamente a entrada e as classes de DO/Agents.
  - Para deploy direto via wrangler, use `instrumentDurableObjectWithSentry` (desde a v9.16.0).
  - Fontes: https://docs.sentry.io/platforms/javascript/guides/cloudflare/ · https://docs.sentry.io/platforms/javascript/guides/cloudflare/features/durableobject/
- **Queues e Hono: NÃO DOCUMENTADO** nas páginas consultadas (Hono aparece apenas como link). Cron só aparece como link "Crons".

## 9. Turnstile invisível, Web Analytics, Cloudflare Access

- **Turnstile invisível: OK.** O modo Invisible existe. **Condição:** a sua política de privacidade precisa referenciar o Turnstile Privacy Addendum da Cloudflare. — https://developers.cloudflare.com/turnstile/concepts/widget/
- **Web Analytics: OK.** Funciona via snippet JS em sites não proxied. Suporta SPA: envia métricas a cada troca de rota. — https://developers.cloudflare.com/web-analytics/get-started/ · https://developers.cloudflare.com/web-analytics/faq/
- **Access para um admin: OK.** Protege um hostname ou caminho público (ex.: `wiki.example.com/admin`). — https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/
  - Plano gratuito até 50 usuários: **NÃO DOCUMENTADO** na página consultada.

## 10. Workers Static Assets (SPA Vite), React Router v7 com prerender, Fumadocs, Scalar

- **Static Assets SPA: OK.**
  - `not_found_handling: "single-page-application"` serve `index.html` com status 200.
  - `run_worker_first: ["/api/*", ...]` manda as rotas de API para o Worker (Wrangler ≥ 4.20.0).
  - Com compat date ≥ 2025-04-01, requisições de navegação vão direto para os assets. Abrir `/api/...` no navegador retorna HTML, enquanto `fetch()` continua chegando ao Worker.
  - Fonte: https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/
- **React Router prerender: OK** (`prerender` + `ssr:false`).
  - Gera `[url].html` + `.data`, e o fallback `__spa-fallback.html` quando `/` é pré-renderizado.
  - Com `ssr:false`, `action`/`headers` são proibidos, e `loader` só é permitido em rotas pré-renderizadas.
  - Ressalva: a página consultada é da versão **8.5.4** ("latest"); a doc v7 fica em `/7.18.7/...` e pode diferir.
  - Fonte: https://reactrouter.com/how-to/pre-rendering
  - **PROBLEMA (configuração):** o fallback precisa ser servido para as rotas não pré-renderizadas. Com prerender de `/`, o arquivo é `__spa-fallback.html`, não `index.html`, e o `not_found_handling` da Cloudflare serve `/index.html`. Isso exige um ajuste; inferência minha cruzando as duas docs.
- **Fumadocs com React Router: OK.**
  - Há instalação oficial "Framework Mode, React Router".
  - A rota de busca `api/search` precisa ser pré-renderizada com `staticGET()` (modo estático do Orama) para funcionar sem SSR.
  - Fontes: https://fumadocs.dev/docs/manual-installation/react-router · https://fumadocs.dev/docs/headless/search/orama
- **Scalar: OK.** Use `@scalar/hono-api-reference`: `app.get('/scalar', Scalar({ url: '/doc' }))`. Funciona em Workers. — https://scalar.com/products/api-references/integrations/hono

## 11. MCP remoto em Workers (Streamable HTTP) com OAuth

- **Streamable HTTP: OK.** SSE foi depreciado. `createMcpHandler` (de `agents/mcp/server`) serve **apenas** Streamable HTTP. — https://developers.cloudflare.com/agents/model-context-protocol/transport/
- **PROBLEMA: `McpAgent` está DEPRECIADO e congelado.** Ele existe só para servidores legados; a recomendação é migrar para `createMcpHandler` (guia "Migrate to MCP SDK v2"). — https://developers.cloudflare.com/agents/model-context-protocol/apis/agent-api/
- **`@cloudflare/workers-oauth-provider`: OK.**
  - `OAuthAuthorizationServer` + `OAuthResourceServer` em volta de `createMcpHandler`.
  - A página `/authorize` é sua (login + consentimento + `completeAuthorization()`).
  - DCR é opcional (`clientRegistrationEndpoint`); CIMD é recomendado.
  - Integração com Better Auth: NÃO DOCUMENTADO (a página cita Stytch, Auth0, WorkOS e Descope).
  - Fonte: https://developers.cloudflare.com/agents/model-context-protocol/authorization/

---

## PROBLEMAS e sugestões de ajuste

1. **`McpAgent` depreciado.** Use `createMcpHandler` (Streamable HTTP). Escolha **um** servidor de autorização:
   - **(a)** plugin `mcp()` do Better Auth, que reaproveita usuários e organizações e evita duas fontes de identidade; ou
   - **(b)** `@cloudflare/workers-oauth-provider`, com o `/authorize` chamando o Better Auth.
   - Não combine `mcp()` com `oauthProvider()`.
2. **Better Auth + Hyperdrive.** O guia oficial proíbe cliente com conexão persistente no escopo do módulo, mesmo via Hyperdrive. Crie a instância de auth (e o `pg.Client`) **por requisição** e feche ao final, ou use um driver HTTP. Valide isso com teste de carga, já que a doc não confirma o padrão por requisição.
3. **RLS sobre Hyperdrive.** A PlanetScale não documenta RLS e o pooling do Hyperdrive não aceita estado de sessão arbitrário. Prefira isolamento por `org_id` na camada de aplicação. Se quiser RLS, use `SET LOCAL` dentro de transação e conecte com uma role que não seja dona das tabelas.
4. **Presigned R2 sem domínio próprio.** As URLs saem em `*.r2.cloudflarestorage.com`. Se precisar de domínio próprio, sirva os downloads por um Worker com token assinado por você.
5. **Lifecycle de "1 dia" pode levar até ~48 h** para apagar. Se o prazo de 24 h for requisito de privacidade ou contrato, complemente com cron + `delete` explícito.
6. **Queues.**
   - Configure `max_retries = 7` e DLQ.
   - Implemente o backoff manualmente via `msg.attempts`.
   - Faça `ack`/`retry` por mensagem para não reenviar o lote todo.
   - Trate duplicatas com chave de idempotência (entrega at-least-once).
7. **SPA + prerender.** Alinhe o fallback do React Router (`__spa-fallback.html`) com o `not_found_handling` da Cloudflare, que serve `index.html`. Pré-renderize a rota de busca do Fumadocs (`staticGET`). Com `ssr:false`, não use `action`.
8. **Região.** Use PlanetScale `aws-sa-east-1` + placement hint `aws:sa-east-1` no Worker da API. Não há réplica de leitura em outras regiões para Postgres.
9. **Turnstile invisível** exige citar o Turnstile Privacy Addendum na política de privacidade.
10. **Itens não verificados ou não documentados:**
    - Máximo de WS por DO.
    - Sentry com Queues e Hono.
    - Limite de usuários do plano gratuito do Access.
    - Provider Google no Better Auth (página não consultada).
    - Doc específica da v7 do React Router (consultei a 8.5.4).
