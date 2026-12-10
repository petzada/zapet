# WhatsMiau Cloud — Grupos, Comunidades, Canais, Ligações, MCP e MCP Histórico (referência compacta)

Fonte: páginas da documentação do WhatsMiau Cloud (groups, calls, communities, newsletters, mcp, mcp-connect, mcp-history), complementadas com a Central de suporte (FAQ) e trechos da referência que vêm embutidos nos mesmos arquivos.

Convenções gerais (de todas as páginas):
- Base URL: `https://api.whatsmiau.dev/v2`. Auth REST: header `apikey: SUA_CHAVE` (em Ligações também aceita Bearer JWT).
- `:instance` aceita o nome curto da instância (ex.: `Marketing01`) ou o ID completo.
- Números sempre com DDI, sem caracteres especiais (`5511999998888`). JIDs: grupo `...@g.us`, usuário `...@s.whatsapp.net`, canal `...@newsletter`, LID `...@lid` (opaco, não é telefone).
- Body JSON em POST; parâmetros marcados "(query)" vão na query string.

---

## 1. Grupos (`/group/...`)

"Todos os endpoints abaixo aceitam o nome curto da instância (ex: Marketing01) ou o ID completo no path."

| Método | Path | Descrição | Obrigatórios (opcionais) |
|---|---|---|---|
| POST | `/group/create/:instance` | Cria grupo; você vira admin automaticamente. Retorna `id` (`120363xxxxxxx@g.us`). | `subject` (1–25 caracteres). (`description`, `participants` string[], `promoteParticipants` bool) |
| POST | `/group/updateGroupSubject/:instance` | Altera o nome. Requer admin. | `groupJid`, `subject` (1–25) |
| POST | `/group/updateGroupPicture/:instance` | Define foto. URL pública de JPEG ou base64 (data URI ou puro). Requer admin. | `groupJid`, `image` |
| POST | `/group/updateGroupDescription/:instance` | Altera descrição; `""` remove. | `groupJid` (`description`) |
| GET | `/group/findGroupInfos/:instance?groupJid={jid}` | Metadados completos: nome, descrição, owner, admins, configurações, contagem de membros. | `groupJid` (query) |
| GET | `/group/fetchAllGroups/:instance?getParticipants={bool}` | Todos os grupos da instância; `getParticipants=true` inclui membros (mais lento). | — (`getParticipants` "true"/"false") |
| GET | `/group/participants/:instance?groupJid={jid}` | Só os participantes, com flags `admin` e `superAdmin`. | `groupJid` (query) |
| GET | `/group/inviteCode/:instance?groupJid={jid}` | Gera/recupera código de convite. Link: `https://chat.whatsapp.com/{inviteCode}`. | `groupJid` (query) |
| GET | `/group/inviteInfo/:instance?inviteCode={code}` | Inspeciona convite sem entrar (nome, descrição, nº de membros). | `inviteCode` (query) |
| GET | `/group/acceptInviteCode/:instance?inviteCode={code}` | Instância entra no grupo pelo código. (Observação: é GET com efeito colateral.) | `inviteCode` (query) |
| POST | `/group/sendInvite/:instance` | Envia link de convite por DM para lista de números. | `groupJid`, `numbers` string[] (`description`) |
| POST | `/group/revokeInviteCode/:instance` | Invalida o código atual e gera outro. Requer admin. | `groupJid` |
| POST | `/group/updateParticipant/:instance` | Adiciona/remove/promove/rebaixa. JID inválido em remove/demote → 400. | `groupJid`, `action` (`"add"`, `"remove"`, `"promote"`, `"demote"`), `participants` string[] (JIDs ou números) |
| POST | `/group/updateSetting/:instance` | Quem envia mensagens / quem edita metadados. | `groupJid`, `action` (`"announcement"` só admin envia, `"not_announcement"` todos enviam, `"locked"` só admin edita info, `"unlocked"` todos editam) |
| POST | `/group/setMemberAddMode/:instance` | Quem pode adicionar membros. Vale para grupos comuns e subgrupos de comunidade; JID de comunidade pai é rejeitado pelo WhatsApp. | `groupJid`, `mode` (`"admin_add"` / `"all_member_add"`) |
| POST | `/group/toggleEphemeral/:instance` | Mensagens temporárias. | `groupJid` (`expiration` em segundos: só `0`, `86400` (24h), `604800` (7 dias), `7776000` (90 dias); omitir = 0) |
| DELETE | `/group/leaveGroup/:instance?groupJid={jid}` | Sai do grupo. Irreversível (só volta com novo convite). | `groupJid` (query) |

Limitações relevantes: nome de grupo de 1 a 25 caracteres; várias operações exigem que a instância seja admin; `expiration` aceita apenas os 4 valores listados; `fetchAllGroups` com participantes é mais lento.

---

## 2. Comunidades (`/community/...`)

Cada comunidade tem um grupo de anúncios (criado automaticamente) e sub-grupos vinculados. **Para gerenciar membros de um sub-grupo, use os endpoints de Grupos.**

| Método | Path | Descrição | Obrigatórios (opcionais) |
|---|---|---|---|
| POST | `/community/create/:instance` | Cria comunidade; grupo de anúncios criado como sub-grupo padrão. | `subject` (1–25) (`description`) |
| POST | `/community/createSubGroup/:instance` | Cria grupo já vinculado (= criar grupo + linkGroup). | `subject` (1–25), `parentJid` (`participants` string[]) |
| POST | `/community/linkGroup/:instance` | Anexa grupo existente como sub-grupo. Precisa ser admin de ambos. | `parentJid`, `childJid` |
| POST | `/community/unlinkGroup/:instance` | Remove sub-grupo da comunidade (o grupo continua existindo). | `parentJid`, `childJid` |
| GET | `/community/subGroups/:instance?communityJid={jid}` | Lista sub-grupos vinculados. | `communityJid` (query) |
| GET | `/community/linkedGroupsParticipants/:instance?communityJid={jid}` | União deduplicada dos membros de todos os sub-grupos. | `communityJid` (query) |
| POST | `/community/setJoinApprovalMode/:instance` | Exige aprovação de admin para quem entra por link. | `communityJid` (`mode` bool; `false` padrão) |
| POST | `/community/setGroupAddMode/:instance` | Quem pode adicionar/vincular **grupos** à comunidade (não afeta quem adiciona pessoas). Só aceita JID pai; JIDs de grupos/subgrupos são rejeitados. | `communityJid`, `mode` (`"admin_add"` / `"all_member_add"`) |
| GET | `/community/requestParticipants/:instance?communityJid={jid}` | Solicitações pendentes (só se setJoinApprovalMode ativo). | `communityJid` (query) |
| POST | `/community/requestParticipants/update/:instance` | Aprova/rejeita solicitações em lote. | `communityJid`, `action` (`"approve"` / `"reject"`) (`participants` string[], JIDs vindos de requestParticipants) |

---

## 3. Canais / Newsletters (`/newsletter/...`)

Identifique o canal pelo JID terminado em `@newsletter`.

| Método | Path | Descrição | Obrigatórios (opcionais) |
|---|---|---|---|
| GET | `/newsletter/fetchAll/:instance` | Canais que a instância segue ou administra. | — |
| GET | `/newsletter/info/:instance?newsletterJid={jid}` | Dados de um canal por JID ou ID numérico. | `newsletterJid` (query) |
| GET | `/newsletter/inviteInfo/:instance?inviteCode={code}` | Info do canal pelo código ou link `https://whatsapp.com/channel/`. | `inviteCode` (query) |
| POST | `/newsletter/create/:instance` | Cria canal administrado pela instância. | `name` (`description`, `picture`: URL, data URI ou base64) |
| POST | `/newsletter/follow/:instance` | Seguir canal. | `newsletterJid` |
| POST | `/newsletter/unfollow/:instance` | Deixar de seguir. | `newsletterJid` |
| POST | `/newsletter/mute/:instance` | Silenciar notificações. | `newsletterJid` |
| POST | `/newsletter/unmute/:instance` | Reativar notificações. | `newsletterJid` |

Limitação: a página não documenta endpoint para **publicar** mensagens no canal, editar canal, nem listar posts — apenas consulta, criação, seguir/silenciar.

---

## 4. Ligações (`/instance/:instance/calls...`) — **Experimental**

- Ligações de **áudio diretas (1:1)**; endpoints "seguem o contrato Evolution".
- Pré-requisito: o operador da infraestrutura deve configurar `CALLS_ENABLED=true` no core e **reconectar a instância** depois.
- Auth REST: header `apikey` ou Bearer JWT. WebSocket de áudio: `apikey` no handshake; **credenciais em query string não são aceitas**.

| Método | Path | Descrição | Obrigatórios |
|---|---|---|---|
| POST | `/instance/:instance/calls` | Inicia ligação. HTTP 201, resposta `{"ID","Recipient"}` (chaves capitalizadas fazem parte do contrato). Acompanhe via evento `call` ou listagem. | `number` (número com DDI+DDD ou JID) |
| GET | `/instance/:instance/calls` | Lista sessões de ligação: `ID`, `Peer`, `Direction` (ex. `incoming`), `Media` (`audio`), `State` (ex. `ringing`), `Reason`, `CanAnswer`, `CanReject`, `CanHangup`, `CreatedAt`, `UpdatedAt`. Nunca expõe mídia, SDP, relays, chaves. | — |
| POST | `/instance/:instance/calls/:callID/answer` | Atende ligação tocando (checar `CanAnswer`). Resposta `{"status":"ok"}`. | `callID` (path) |
| POST | `/instance/:instance/calls/:callID/reject` | Rejeita ligação tocando (checar `CanReject`). | `callID` |
| POST | `/instance/:instance/calls/:callID/hangup` | Encerra ligação tocando, conectando ou ativa (checar `CanHangup`). | `callID` |
| GET (WS) | `/instance/:instance/calls/:callID/audio` | Ponte de áudio bidirecional por WebSocket. | `callID` |

Formato do áudio (WS): cada mensagem **binária** com exatamente **3.840 bytes** = 960 amostras float32 little-endian, PCM mono 16 kHz = 60 ms. Texto, tamanho diferente ou vários frames agregados **encerram a conexão**. Só PCM trafega.
Limitações: WebSocket nativo do navegador não define header `apikey` → fazer handshake num backend e retransmitir; conexão pública dura **até 60 minutos** (tratar fechamento e reconectar enquanto a sessão estiver ativa). Sem vídeo, sem chamada em grupo documentada.

---

## 5. MCP do WhatsMiau

**O que é:** servidor MCP (Model Context Protocol, "padrão aberto, criado pela Anthropic") que conecta clientes/agentes de IA à conta WhatsMiau; o agente descobre as ferramentas e executa operações sem integração específica por cliente.

- **URL:** `https://mcp.whatsmiau.dev`
- **Transporte:** HTTP / streamable HTTP (comandos documentados: `claude mcp add --transport http ...`; `openclaw ... --transport streamable-http`).
- **Autenticação (alternativas, basta uma):**
  - OAuth pelo navegador (Hermes, Claude Code, Codex).
  - Chave de API REST (a mesma de "Chaves de API") via header `Authorization: Bearer SUA_CHAVE_API` (OpenClaw; Hermes com `--auth header`). "Com um pacote MCP ativo, sua chave comum funciona tanto na API REST quanto neste endpoint."
- **Comandos documentados:**
  - Hermes: `hermes mcp add whatsmiau --url https://mcp.whatsmiau.dev --auth oauth` → `hermes mcp login whatsmiau` → `hermes mcp test whatsmiau`; ou `--auth header`.
  - Claude Code: `claude mcp add --transport http --scope user whatsmiau https://mcp.whatsmiau.dev` → `claude mcp login whatsmiau`.
  - OpenClaw: `openclaw mcp add whatsmiau --url https://mcp.whatsmiau.dev --transport streamable-http --header "Authorization: Bearer SUA_CHAVE_API"` → `openclaw mcp doctor whatsmiau --probe`.
  - Codex: `codex mcp add whatsmiau --url https://mcp.whatsmiau.dev` → `codex mcp login whatsmiau` → `codex mcp list`.
  - Validação: reiniciar cliente, ver `whatsmiau` conectado, enviar "liste minhas instâncias do WhatsApp".
- **Capacidades declaradas:** criar e gerenciar instâncias; conectar sessões; enviar mensagens; configurar webhooks; consultar comunidades e subgrupos; consultar dados históricos (se histórico habilitado).
- **Três MCPs/pacotes:** "Gestão de instâncias" (incluído no plano), "Operações no WhatsApp" (incluído no plano — mensagens, chats, grupos, comunidades), "Histórico de conversas" (**opcional**, pago à parte).
- **Ferramentas com nome literal citadas na documentação:** apenas `list_instances`, `list_communities`, `list_community_subgroups`. Campos citados: `id`, `instance` / `instance_id`, `history_enabled`, `media_url`. **A documentação não publica a lista completa de tools** (os links "Ver recursos" não estão nos arquivos).

---

## 6. MCP Histórico (o mais importante)

### O que é
Recurso **opcional** que "captura e retém dados de uma instância para permitir consultas posteriores". Gestão de instâncias e operações comuns funcionam sem ele. A propriedade `history_enabled` (da instância) indica se está ativo.

### O que guarda / permite consultar
| Recurso | O que permite |
|---|---|
| Conversas | Listar conversas salvas, com resumos, nomes, prévias e atividade recente. |
| Mensagens | Consultar mensagens por conversa e **pesquisar texto** dentro do período de retenção. |
| Contatos | Consultar telefones, nomes e outros dados capturados. |
| Grupos e subgrupos | Dados salvos e detalhes conhecidos dos grupos. |
| Grupos ao vivo | Grupos atuais, regras e participantes (ao vivo). |
| Comunidades | Participantes e pedidos de entrada pendentes. |

### Regras de utilização
1. Use `list_instances` e pegue o identificador no campo `id` (usado como `instance` ou `instance_id` nas tools).
2. Verifique `history_enabled` antes de consultar dados históricos.
3. Se `history_enabled` = `false`, não consultar dados salvos; `list_communities` e `list_community_subgroups` continuam disponíveis (dados ao vivo).
4. Criar instância e conectar normalmente; ativar o Histórico é etapa separada e opcional.

### Captura
- **Começa só quando o Histórico é ativado** para a instância; **mensagens anteriores não são recuperadas**.
- Usa um **webhook interno da plataforma**, independente do webhook configurado pela aplicação.
- Áudio pode trazer `media_url` (endereço do storage de origem). O MCP **não copia nem transcreve** mídia; os links podem expirar **antes** do fim da retenção.

### Retenção
- **A documentação não publica valores literais de retenção** (nenhum "X dias" para o Histórico em nenhum dos arquivos). O que existe: há "planos de retenção" / "vagas com retenção maior" (portanto prazos variam por plano), "período de retenção", "prazo de expiração original".
- Ao **desativar** o Histórico: captura e acesso param; dados armazenados seguem o **prazo de expiração original**.
- Ao trocar para vaga com retenção maior: o prazo maior pode se aplicar aos dados que ainda existem; **dados já excluídos não são recuperados**.

### Modelo de vagas (FAQ "MCP Histórico")
- Cobrança mensal por **vaga** (Stripe); uma vaga por instância; associar exige assinatura ativa, vaga disponível, **instância conectada**, sem outra vaga ou cancelamento pendente.
- Histórico é **por conta + instância** (não por vaga). Desassociar: captura para, dados são **arquivados** ("Dados arquivados"), vaga fica livre — mas a cobrança continua até cancelar a vaga. Reassociar a mesma instância **reativa** o histórico.
- Histórico **não é transferido** para outra instância; cada instância tem o seu, iniciado quando a vaga é associada.
- Cancelamento vale na próxima renovação (reversível até lá); um cancelamento pendente por plano de retenção; cancelar a última vaga encerra a assinatura do Histórico na renovação.

### Dá para buscar histórico / reconciliar mensagens perdidas?
- **Pelo MCP Histórico:** só o que foi capturado **após a ativação** e dentro da retenção; permite listar conversas, ler mensagens por conversa e buscar texto. É acessível **via MCP (tools)** — não há endpoint REST documentado para ele.
- **Pela API REST (fora do MCP)**, há dois mecanismos relacionados:
  - `POST /chat/syncMessages/:instance` — pede histórico de um chat **ao celular principal** (precisa estar conectado). Obrigatórios: `number` (número, JID ou JID de grupo) e `id` (mensagem âncora conhecida, ex. de webhook anterior; retorna as **anteriores** a ela). Opcionais: `count` (padrão 50), `since` (YYYY-MM-DD ou RFC3339), `fromMe`. Máximo **500 mensagens por requisição**. "Recomendamos que esta rota não seja utilizada para extração em massa de histórico."
  - Evento webhook `messages.set` — lotes de mensagens antigas na sincronização completa ao conectar; exige `syncFullHistory: true` **na criação** da instância (não alterável depois pelo update) e `messages.set` na lista de eventos. Envelope traz `isLatest` e `progress` (0–100); itens no formato de `messages.upsert`.
- Logs de webhook do painel ficam só **24 horas** e guardam resumo sanitizado (sem texto/mídia) — não servem de backup nem para reprocessar; atualizar logs **não reenvia** entregas. Não há reenvio/replay de webhooks documentado.

---

## Pontos que importam para um wrapper

1. **Reconciliação de mensagens perdidas não é nativa.** Não há replay de webhook; logs duram 24 h e são sanitizados. Opções: (a) persistir tudo do seu lado a partir de `messages.upsert`; (b) `POST /chat/syncMessages/:instance` por chat, com âncora `id` conhecida, até 500/req, uso não massivo e dependente do celular online; (c) MCP Histórico (pago, só via MCP, só desde a ativação).
2. **Retenção do Histórico não tem número publicado** — tratar como desconhecida/variável por plano; confirmar com o fornecedor antes de prometer qualquer prazo. Mídia (`media_url`) pode expirar antes; copiar mídia para storage próprio.
3. **`syncFullHistory` só na criação da instância** — o wrapper deve decidir isso no momento do create; não dá para ligar depois via update.
4. **Identificadores:** aceitar nome curto ou ID em `:instance`; normalizar números com DDI sem símbolos; tratar `@lid` como opaco (nunca converter em telefone) e guardar `remoteJid` + `remoteLid`.
5. **Validações locais baratas:** `subject` 1–25 chars; enums literais (`add/remove/promote/demote`, `announcement/not_announcement/locked/unlocked`, `admin_add/all_member_add`, `approve/reject`); `expiration` ∈ {0, 86400, 604800, 7776000}; `setGroupAddMode` só com JID pai e `setMemberAddMode` nunca com JID pai.
6. **Estilos de API inconsistentes:** parâmetros ora em query (GETs e `DELETE leaveGroup`), ora em body; `GET acceptInviteCode` tem efeito colateral; ligações usam `/instance/:instance/calls` com respostas em chaves Capitalizadas (contrato Evolution) — o wrapper deve normalizar.
7. **Ligações são experimentais** e dependem de `CALLS_ENABLED=true` no core + reconexão; WS exige frames binários exatos de 3.840 bytes (PCM float32 LE, 16 kHz, 60 ms), `apikey` só no handshake (nunca na query), máx. 60 min por conexão — precisa de proxy backend para navegador.
8. **Canais:** sem endpoint documentado de publicação/edição — apenas consulta, criação, follow/unfollow, mute/unmute.
9. **MCP:** `https://mcp.whatsmiau.dev`, streamable HTTP, OAuth ou `Authorization: Bearer <apikey>`; só 3 nomes de tools são literais na doc (`list_instances`, `list_communities`, `list_community_subgroups`) — descobrir o resto via `tools/list`. A mesma chave serve REST e MCP (com pacote MCP ativo); chaves gerais não são limitadas por instância (escopo = conta inteira).
10. **Comunidades:** membros de sub-grupos são geridos pelos endpoints de Grupos; `linkGroup` exige admin em ambos.
