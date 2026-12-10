# WhatsMiau Cloud — Referência fiel (Visão geral, Começando, Documentação)

Fontes: `api-overview.txt`, `getting-started.txt` e `docs.txt` (texto extraído do HTML). **Os três arquivos têm o mesmo conteúdo**, exceto o bloco de abertura (linhas ~19–48): cada um traz o texto de sua página (Visão geral / Primeira integração / capa da Documentação) e depois **o mesmo dump completo** da referência (Instâncias, Mensagens, Chat, Ligações, Webhooks, Grupos, Comunidades, Canais, MCP, Suporte/FAQ). Esta referência usa tudo isso. Texto entre aspas ou em bloco é cópia literal. Quando digo "a doc não diz", foi verificado por busca no texto.

Observação de extração: selos visuais (ex.: "compatível com Evolution") **não sobreviveram** à extração de texto. Os únicos marcadores que sobraram são `Experimental` (seção Ligações) e `Somente Evolution` (evento `call`).

---

## 1. Base URL, versão, autenticação

### Base URL / versão
- Base URL: `https://api.whatsmiau.dev/v2`
- Versão: "API v2". Literal: "A API v2 da Whatsmiau Cloud permite integrar aplicações ao WhatsApp por meio de operações HTTP."
- Transporte: "A comunicação utiliza HTTPS e JSON como formato padrão. Algumas operações possuem formatos específicos, como o retorno de QR Codes em PNG e a transmissão de áudio de ligações por WebSocket."
- WebSocket de áudio: `wss://api.whatsmiau.dev/v2/instance/:instance/calls/:callID/audio`
- Servidor MCP: `https://mcp.whatsmiau.dev`
- Domínio de storage visto nos exemplos de mídia: `https://storage.whatsmiau.io/media/<id>.<ext>` (apenas em exemplos de payload).

### Autenticação
- Header: `apikey`. Literal (Começando): "Envie a chave no header `apikey` em cada requisição. Mantenha-a no backend ou em uma variável de ambiente; não a exponha no navegador."
- Alternativa citada **somente na seção Ligações**: "Use o header `apikey` ou um Bearer JWT nos endpoints REST. No WebSocket de áudio, envie `apikey` durante o handshake; credenciais em query string não são aceitas."
- MCP: OAuth **ou** chave da API. No exemplo OpenClaw a chave vai como `Authorization: Bearer SUA_CHAVE_API`. "OAuth e API key são alternativas. Com um pacote MCP ativo, sua chave comum funciona tanto na API REST quanto neste endpoint."
- Formato da chave: **a doc não especifica** (prefixo, tamanho, charset). Exemplos usam placeholders `SUA_CHAVE`, `SUA_CHAVE_API`, `SUA_CHAVE_AQUI`, `KEY`.
- Escopo (FAQ "Chaves de API"):
  - "É uma credencial que autentica suas integrações na API REST e em clientes MCP compatíveis. A chave geral fica associada à sua conta; as chamadas podem acessar os recursos da sua conta conforme as permissões e regras de cada endpoint."
  - "Ela não é uma senha de login e não substitui a autenticação do painel. As chaves gerais não ficam limitadas a uma instância específica."
- Criação/revogação: no painel, "Chaves de API" → "Nova chave" (dar um nome). "A chave aparece para copiar após a criação; depois, você também pode abrir seus detalhes na lista para mostrá-la ou copiá-la." Revogar: abrir detalhes → "Revogar chave". "As próximas chamadas feitas com ela deixam de autenticar."
- Segurança: "Trate a chave como uma senha [...] Envie-a em um header de autenticação, não na URL [...]". Se vazar: "revogue a chave no painel e atualize a integração para usar outra."
- WebSocket no navegador: "A API nativa `WebSocket` dos navegadores não permite definir o header `apikey`. Para aplicações web, faça o handshake em um backend autorizado e retransmita o áudio ao navegador sem expor sua chave."

### Exemplos
Primeira requisição (Começando):
```bash
curl -X GET https://api.whatsmiau.dev/v2/instance/fetchInstances \
  -H "apikey: SUA_CHAVE_API"
```
Criar instância (simples):
```bash
curl -X POST https://api.whatsmiau.dev/v2/instance/create \
  -H "apikey: SUA_CHAVE" \
  -H "Content-Type: application/json" \
  -d '{
  "instanceName": "Marketing01"
}'
```
Resposta comentada no exemplo JS: `data.id` → `"Marketing01"`, `data.state` → `"connecting"`.

---

## 2. instanceName e identificadores

### instanceName
- Regra literal (parâmetro de `POST /instance/create`): "Identificador único da instância dentro da sua conta. Será usado como :name em todos os outros endpoints, então não pode ser alterado depois. Aceita letras sem acento, números, ponto, hífen e underline, até 40 caracteres, com pelo menos uma letra ou número. Nomes fora dessa regra são recusados com status 400."
  - Regex equivalente (derivada, não está na doc): `^[A-Za-z0-9._-]{1,40}$` + pelo menos um `[A-Za-z0-9]`.
- Descrição do endpoint: "O 'instanceName' que você escolher será o identificador usado em todas as outras chamadas — não existe mais ObjectID separado."
- Começando: "Nas rotas que contêm o parâmetro `:name`, a API o utiliza para localizar a instância na sua conta. Assim, não é preciso consultar nem informar um ID interno."
- Visão geral: "O `instanceName` identifica a instância nas rotas da API e determina qual sessão receberá cada operação. Uma mesma conta pode gerenciar várias instâncias."
- Nomes de path usados na doc: `:name` (rotas `/instance/...`), `:instance` (mensagens, chat, webhook, grupos, comunidades, canais, ligações). A doc não afirma explicitamente que `:instance` = `instanceName`, mas todos os exemplos usam o nome (ex.: `Marketing01`, `Atendimento01`, `MinhaInstancia`).
- Grupos: "Todos os endpoints abaixo aceitam o nome curto da instância (ex: `Marketing01`) ou o ID completo no path."
- Delete: "Aceita o nome público, o ID completo do Core ou o ID interno retornado pelas APIs legadas."
- Unicidade é "dentro da sua conta" (não global).
- No MCP Histórico, a instância tem um `id` próprio, "utilizado como `instance` ou `instance_id` nas ferramentas"; obter via `list_instances`, campo `id`.

### Identificadores do WhatsApp (FAQ)
- JID: "identificador de conversa ou participante usado pelo WhatsApp. Um JID de usuário associado ao número costuma terminar em `@s.whatsapp.net`."
- LID: "outro identificador de usuário, opaco, que termina em `@lid`; ele não deve ser tratado como um número de telefone."
- Grupo: `...@g.us` (ex.: `120363...@g.us`). Canal: `...@newsletter`.
- "Em mensagens, observe os campos `remoteJid` e `remoteLid`. Quando o mapeamento está disponível, `remoteJid` pode trazer o JID associado ao número e `remoteLid` manter o identificador LID correspondente."
- Só LID: "Se o mapeamento ainda não estiver disponível, o evento preserva o LID como identificador e não inventa um número." "Um evento posterior pode trazer o JID [...] mas esperar não força uma nova consulta nem garante que ele aparecerá. Use o LID como identificador opaco e confira eventos posteriores da mesma conversa."
- JID não resolvido: "Não tente converter o LID em telefone nem descarte o identificador. Mantenha o valor completo do LID para correlacionar mensagens [...]". Para suporte: enviar nome da instância, horário e exemplo do evento com `remoteJid` e `remoteLid`.
- Números: formato com DDI (ex.: `5511999998888`). Em `group/create`: "Participantes precisam estar no formato 5511999998888 (com DDI)" / "com DDI, sem caracteres especiais".
- `callId`: "ID usado nos endpoints de controle e áudio."

---

## 3. Planos, limites, cobrança, suspensão

### Planos (instância)
- **A doc não lista planos, preços nem quantidade de instâncias por plano.** Única menção de plano nomeado: **Enterprise**, para proxy (`proxyHost`, `proxyPort`, `proxyProtocol`, `proxyUsername`, `proxyPassword`) e `migration` ("Restrito ao plano Enterprise"). Em `PUT /instance/update`: "Campos de proxy são restritos ao plano Enterprise."
- Atenção: o exemplo de `sendList` contém "Starter R$ 30/mês - 1 instância", "Pro R$ 90/mês - 5 instâncias", "Enterprise R$ 200/mês - 15 instâncias". **Isso é conteúdo de exemplo de uma mensagem de lista**, não tabela oficial de preços. Não usar como fonte.
- "Limite do plano": só aparece em "Uma suspensão nunca é causada apenas por exceder o limite do plano." O valor do limite não é documentado, nem o erro ao excedê-lo.

### Suspensão
- `GET /instance/fetchInstances`: "Itens suspensos vêm com state: 'closed', suspended: true e suspension_reason."
- `GET /instance/connectionState/:name`: "Quando suspensa, retorna 'closed', suspended: true e suspension_reason: administrative, billing_past_due, billing_ended ou billing."
- Valores de `suspension_reason` listados: `administrative`, `billing_past_due`, `billing_ended`, `billing` (significado de cada um **não** é descrito além do nome).
- `GET /instance/connect/:name`: "Se o acesso estiver suspenso, retorna HTTP 423 com suspension_reason; uma decisão administrativa só pode ser revertida no painel Admin."
- Exemplo 423:
```json
{
  "error": "instance suspended",
  "suspension_reason": "administrative"
}
```
- Exemplo suspenso em fetchInstances:
```json
{
  "id": "Marketing01",
  "instanceName": "Marketing01",
  "state": "closed",
  "suspended": true,
  "suspension_reason": "billing_past_due"
}
```

### Cobrança da assinatura (FAQ)
- Cobrador: Stripe. "Não há um dia fixo igual para todas as contas. A renovação segue o período da assinatura registrado pela Stripe, iniciado na contratação".
- Troca de plano: "a plataforma atualiza a assinatura existente e calcula o valor proporcional da mudança para o período restante. O valor correspondente ao período não utilizado do plano anterior é aplicado como crédito no novo plano; a diferença, quando houver, é cobrada imediatamente. A mudança não cria um novo Checkout."
- Falha de cobrança: "Quando a assinatura está com pagamento atrasado, a plataforma direciona essa regularização pelo portal da Stripe em vez de iniciar uma assinatura duplicada." "contas com cobrança administrada externamente podem ter outro fluxo."
- A doc **não** diz quantos dias de atraso levam a `billing_past_due`, nem se a instância é desconectada imediatamente.

### MCP Histórico — vagas (FAQ, literal)
- Desassociar instância: "A captura para, os dados existentes são arquivados e a vaga fica disponível para outra instância."
- Desassociar não encerra cobrança: "A vaga continua contratada e a cobrança mensal continua até o cancelamento da vaga."
- "Por conta e instância. A mesma instância reutiliza um único histórico, independentemente da vaga associada."
- Reassociar: "o histórico é reativado"; sair de "Dados arquivados" "não significa que os dados foram apagados".
- Retenção maior "não" recupera dados já excluídos.
- Histórico não é transferido para outra instância; "Cada instância tem seu próprio histórico, iniciado quando a vaga é associada."
- Cancelamento de vaga: entra em vigor "Na próxima renovação. Até lá, a vaga continua ativa." Cobrança menor só na próxima renovação. Cancelar a última vaga: "A assinatura do MCP Histórico termina na próxima renovação."
- "Só pode haver um cancelamento pendente por plano de retenção." Pode reverter antes da renovação ("Reverter cancelamento").
- Cancelamento agendado bloqueia adicionar vagas no mesmo plano; "A tentativa bloqueada não altera a cobrança."
- Requisitos para associar: "A assinatura deve estar ativa, a vaga disponível e a instância conectada, sem outra vaga ou cancelamento pendente."
- "Cada instância pode ter apenas uma vaga de Histórico associada."
- Planos MCP: "Gestão de instâncias" e "Operações no WhatsApp" = "Incluído no plano"; "Histórico de conversas" = "Opcional". Prazos de retenção e preços das vagas **não** constam.

### Rate limits / quotas
- **A doc não documenta rate limit, quotas, cabeçalhos de limite, nem código 429.**

### Tamanhos e limites numéricos (literais)
| Item | Limite |
|---|---|
| `instanceName` | até 40 caracteres; letras sem acento, números, `.`, `-`, `_`; ≥1 letra ou número; senão 400 |
| Corpo da requisição | "o limite é da requisição inteira (4 MiB)" (citado em `linkPreviewImage`) |
| `linkPreviewImage` | "A imagem é limitada a 5 MiB; enviada em base64, o limite é da requisição inteira (4 MiB), o que dá ~3 MiB de imagem." |
| `delay` (envios e presença) | "máx: 110000" ms |
| `sendButtons.buttons` | "máximo 3"; um único tipo por mensagem |
| `sendPoll.values` | "mínimo 2, máximo 12" |
| `sendPoll.selectableCount` | "0 = apenas 1 voto (padrão). Use 1..N para múltipla escolha." |
| `sendPtv` | "Use arquivos curtos (<= 60s) em MP4." |
| `sendStatus.font` | "(0-5)" |
| `sendReaction.reaction` | "String de 1 caractere." |
| `chat/syncMessages` | "O limite máximo por requisição é de 500 mensagens."; `count` padrão 50 |
| Grupo/comunidade/sub-grupo `subject` | "1 a 25 caracteres" |
| `toggleEphemeral.expiration` | "0 (desativado), 86400 (24h), 604800 (7 dias), 7776000 (90 dias). Omitir equivale a 0." |
| `webhook.headers` | "Aceita até 20, nomes únicos ignorando maiúsculas, e exige URL https." |
| Frame de áudio WS | "exatamente 3.840 bytes: 960 amostras float32 little-endian, PCM mono a 16 kHz, equivalentes a 60 ms" |
| Conexão WS de áudio | "Uma conexão pública pode durar até 60 minutos" |
| Logs de webhook (painel) | "disponíveis por até 24 horas"; atualização da tela "aproximadamente a cada 10 segundos" |
| Link de redefinição de senha | "expira após 1 hora"; senha nova ≥ 8 caracteres |

Tamanho máximo de mídia enviada por URL (`sendMedia`, `sendWhatsAppAudio` etc.): **não documentado**.

---

## 4. Formato de erros

- **Não há seção de erros nem envelope de erro padronizado na doc.** O único corpo de erro exemplificado é o 423:
```json
{ "error": "instance suspended", "suspension_reason": "administrative" }
```
- Códigos HTTP citados (literal e onde):
| Código | Onde | Significado na doc |
|---|---|---|
| 2xx (200–299) | webhooks | "A plataforma registra a entrega como bem-sucedida quando recebe um código 2xx (200–299); isso não indica se o app processou o evento internamente." |
| 201 | `POST /instance/:instance/calls` | "Retorna HTTP 201 com o ID da ligação" |
| 204 | `GET /instance/connect/:name/image` | "Retorna 204 No Content se a instância já estiver conectada." |
| 400 | `instance/create` | nome fora da regra "recusados com status 400" |
| 400 | `group/updateParticipant` | "Operações destrutivas (remove/demote) exigem que o JID esteja correto — IDs inválidos retornam erro 400." |
| 404 | `instance/delete` | "(não encontrada)" |
| 409 | `instance/delete` | "(exclusão já em andamento)" |
| 423 | `instance/connect` | acesso suspenso, com `suspension_reason` |
| 502 | `instance/delete` | "(Core não confirmou; o registro foi preservado para nova tentativa)" |
- Códigos não citados: 401, 403, 413, 422, 429, 500, 503.
- `connection.update.statusReason`: "Código do motivo (200 = sucesso, outros = erro)". Exemplo de desconexão usa `408`. Tabela de códigos não existe.
- Respostas de sucesso de ligação: `{"status": "ok"}` (answer/reject/hangup).

---

## 5. Recursos e endpoints

Recursos listados na Visão geral: Instâncias, Mensagens, Chat e presença, Ligações, Webhooks e eventos, Grupos, Comunidades, Canais.

### Instâncias
| Método | Path | Resumo |
|---|---|---|
| POST | `/instance/create` | Cria instância (webhook, comportamento, proxy Enterprise, migração Baileys Enterprise). 19 parâmetros. |
| GET | `/instance/fetchInstances` | Lista instâncias da conta com estado; suspensas com `suspended`/`suspension_reason`. |
| GET | `/instance/connect/:name` | Inicia conexão; retorna QR (base64) + `pairingCode` se houver; `?number=` (com DDI) para pairing code; 423 se suspensa. |
| GET | `/instance/connect/:name/image` | QR como PNG puro (`image/png`); 204 se já conectada. |
| GET | `/instance/connectionState/:name` | Estado: `open`, `closed`, `connecting`, `qr-code`. |
| PUT | `/instance/update/:name` | Atualiza webhook/comportamento/proxy (parcial). `syncFullHistory` não alterável. |
| DELETE | `/instance/logout/:name` | Encerra sessão, mantém instância. |
| DELETE | `/instance/delete/:name` | Remove permanentemente (Core e depois Manager); 404/409/502. |

Parâmetros de `create` (literais resumidos): `instanceName` (obrig.), `rejectCall`, `msgCall`, `groupsIgnore` ("Ignora eventos de grupos no webhook."), `alwaysOnline`, `readMessages`, `syncFullHistory`, `saveMedia` ("Se false, a mídia recebida não é armazenada (o webhook fica sem mediaUrl). Default: true (armazena)."), `webhook.enabled` ("O webhook só é configurado se uma URL válida também for fornecida."), `webhook.url` ("URL HTTPS pública [...] Bloqueado: localhost, IPs privados e redes internas (proteção SSRF)."), `webhook.headers`, `webhook.events` ("Se omitida, nenhum evento é entregue"), `webhook.base64`, `proxyHost`, `proxyPort` (string), `proxyProtocol` (`"http"`, `"https"`, `"socks5"`), `proxyUsername`, `proxyPassword`, `migration` (`{ creds: object, preKeys: array }`; resposta inclui `migration: { jid, preKeysImported, connected }`).
`update`: `msgCall` — "Envie "" para remover a mensagem."

### Mensagens (`/message/...`)
| Método | Path | Resumo |
|---|---|---|
| POST | `/message/sendText/:instance` | Texto; aceita JID `@newsletter`; `linkPreview*`, `question` (canais), `mentionsEveryOne` (texto precisa conter `@all`), `mentioned`, `quoted`. |
| POST | `/message/sendMedia/:instance` | `mediatype` `image`/`video`/`document`, `media` = URL pública. |
| POST | `/message/sendWhatsAppAudio/:instance` | Áudio PTT; `audio` URL MP3/OGG; `encoding` re-encoda. |
| POST | `/message/sendList/:instance` | Lista interativa; `sections[].rows[].rowId` volta no webhook. |
| POST | `/message/sendButtons/:instance` | Botões `reply`/`url`/`pix` (máx. 3, um tipo por mensagem). |
| POST | `/message/sendSticker/:instance` | Figurinha por URL (WebP; outros formatos podem ser convertidos; `notConvertSticker`). |
| POST | `/message/sendLocation/:instance` | Pin de localização (graus decimais). |
| POST | `/message/sendContact/:instance` | vCard(s) em array `contact`. |
| POST | `/message/sendPoll/:instance` | Enquete; voto chega via webhook "como evento pollUpdateMessage"; `correctAnswer` (quiz em canais). |
| POST | `/message/sendPtv/:instance` | Vídeo redondo, MP4 ≤ 60s. |
| POST | `/message/sendStatus/:instance` | Status: `text`/`image`/`audio`/`video`; `allContacts` ou `statusJidList`. |
| POST | `/message/sendReaction/:instance` | Reação a `key {remoteJid,id,fromMe}`. |

`quoted`: "key.id obrigatório; em grupos, informe key.participant com o número de quem enviou a mensagem, senão a citação não é exibida".

### Chat & Presença (`/chat/...`)
| Método | Path | Resumo |
|---|---|---|
| POST | `/chat/sendPresence/:instance` | `presence` `"composing"` ou `"available"`; `type` `"text"`/`"audio"`; `delay` = duração (máx. 110000). |
| POST | `/chat/markMessageAsRead/:instance` | `readMessages[]` com `remoteJid`, `id`, `sender` (obrigatório em grupos). |
| POST | `/chat/whatsappNumbers/:instance` | Verifica se números estão no WhatsApp. |
| POST | `/chat/updateMessage/:instance` | Edita texto de mensagem sua. |
| POST | `/chat/fetchProfilePictureUrl/:instance` | URL da foto; `profilePictureUrl` null se sem foto/escondida. |
| DELETE | `/chat/deleteMessageForEveryone/:instance` | Revoga mensagem (com body JSON); `participant` obrigatório para mensagem de outro em grupo. |
| POST | `/chat/syncMessages/:instance` | Histórico por chat a partir de âncora `id` (obrigatória); máx. 500/req; `since`; `fromMe` recomendado. |

Aviso literal de `syncMessages`: "Recomendamos que esta rota não seja utilizada para extração em massa de histórico." Requer "sessão autenticada e conectada aos servidores no dispositivo primário".

### Ligações — marcada "Experimental"
Literal: "Os endpoints seguem o contrato Evolution." "O operador da infraestrutura deve configurar `CALLS_ENABLED=true` no core. Depois de habilitar a opção, reconecte a instância antes de iniciar uma ligação."
| Método | Path | Resumo |
|---|---|---|
| POST | `/instance/:instance/calls` | Inicia ligação de áudio 1:1; 201 com `{ "ID", "Recipient" }` ("as chaves capitalizadas da resposta fazem parte do contrato de compatibilidade"). |
| GET | `/instance/:instance/calls` | Lista sessões: `ID, Peer, Direction, Media, State, Reason, CanAnswer, CanReject, CanHangup, CreatedAt, UpdatedAt`. |
| POST | `/instance/:instance/calls/:callID/answer` | Atende (ver `CanAnswer`). |
| POST | `/instance/:instance/calls/:callID/reject` | Rejeita (ver `CanReject`). |
| POST | `/instance/:instance/calls/:callID/hangup` | Encerra (ver `CanHangup`). |
| GET (WS) | `/instance/:instance/calls/:callID/audio` | Ponte PCM bidirecional; "Texto, tamanhos diferentes e mensagens agregando vários frames encerram a conexão." |

### Webhooks
| Método | Path | Resumo |
|---|---|---|
| POST | `/webhook/set/:instance` | Define/atualiza webhook (`webhook.enabled/url/headers/events/base64`). Aqui `base64`: "Se true, codifica o payload em base64." |
| GET | `/webhook/find/:instance` | Retorna configuração (`data.webhook`). |

Nota: em `create`/`update` a descrição de `webhook.base64` é "mídias nos eventos vêm codificadas em base64"; em `webhook/set` é "codifica o payload em base64". Divergência textual da própria doc.

### Grupos (`/group/...`)
| Método | Path | Resumo |
|---|---|---|
| POST | `/group/create/:instance` | Cria grupo (`subject` 1–25, `description`, `participants`, `promoteParticipants`). |
| POST | `/group/updateGroupSubject/:instance` | Altera nome (admin). |
| POST | `/group/updateGroupPicture/:instance` | Foto: URL JPEG ou base64 (admin). |
| POST | `/group/updateGroupDescription/:instance` | Descrição; `""` limpa. |
| GET | `/group/findGroupInfos/:instance?groupJid={jid}` | Metadados completos. |
| GET | `/group/fetchAllGroups/:instance?getParticipants={bool}` | Todos os grupos; `true` inclui membros ("mais lento"). |
| GET | `/group/participants/:instance?groupJid={jid}` | Participantes com flags admin/superAdmin. |
| GET | `/group/inviteCode/:instance?groupJid={jid}` | Código de convite (`https://chat.whatsapp.com/{inviteCode}`). |
| GET | `/group/inviteInfo/:instance?inviteCode={code}` | Prévia do convite sem entrar. |
| GET | `/group/acceptInviteCode/:instance?inviteCode={code}` | Entra no grupo. |
| POST | `/group/sendInvite/:instance` | Envia link por DM a `numbers[]`. |
| POST | `/group/revokeInviteCode/:instance` | Invalida e gera novo código (admin). |
| POST | `/group/updateParticipant/:instance` | `action` add/remove/promote/demote; JID inválido → 400. |
| POST | `/group/updateSetting/:instance` | `announcement`/`not_announcement`/`locked`/`unlocked`. |
| POST | `/group/toggleEphemeral/:instance` | 0/86400/604800/7776000. |
| DELETE | `/group/leaveGroup/:instance?groupJid={jid}` | Sai do grupo ("Operação irreversível"). |

### Comunidades (`/community/...`)
| Método | Path | Resumo |
|---|---|---|
| POST | `/community/create/:instance` | Cria comunidade (grupo de anúncios criado automaticamente). |
| POST | `/community/createSubGroup/:instance` | Cria grupo já vinculado (`parentJid`). |
| POST | `/community/linkGroup/:instance` | Vincula grupo existente (admin de ambos). |
| POST | `/community/unlinkGroup/:instance` | Desvincula sub-grupo. |
| GET | `/community/subGroups/:instance?communityJid={jid}` | Lista sub-grupos. |
| GET | `/community/linkedGroupsParticipants/:instance?communityJid={jid}` | União deduplicada dos membros dos sub-grupos. |
| POST | `/community/setJoinApprovalMode/:instance` | `mode` true exige aprovação (padrão false). |
| POST | `/community/setGroupAddMode/:instance` | `"admin_add"` ou `"all_member_add"`; JIDs de grupos comuns/subgrupos rejeitados. |
| GET | `/community/requestParticipants/:instance?communityJid={jid}` | Solicitações pendentes. |
| POST | `/community/requestParticipants/update/:instance` | `action` `approve`/`reject` em lote. |

### Canais (`/newsletter/...`)
| Método | Path | Resumo |
|---|---|---|
| GET | `/newsletter/fetchAll/:instance` | Canais seguidos/administrados. |
| GET | `/newsletter/info/:instance?newsletterJid={jid}` | Dados por JID ou ID numérico (exemplo URL-encoda `@` como `%40`). |
| GET | `/newsletter/inviteInfo/:instance?inviteCode={code}` | Por código ou link `https://whatsapp.com/channel/`. |
| POST | `/newsletter/create/:instance` | Cria canal (`name`, `description`, `picture` URL/data URI/base64). |
| POST | `/newsletter/follow/:instance` | Segue. |
| POST | `/newsletter/unfollow/:instance` | Deixa de seguir. |
| POST | `/newsletter/mute/:instance` | Silencia. |
| POST | `/newsletter/unmute/:instance` | Reativa notificações. |
Publicar em canal: usar `sendText`/`sendPoll` com JID `@newsletter`.

### Compatibilidade com Evolution API
- Literal (Visão geral): "Para integrações que utilizam a Evolution API, é importante verificar a compatibilidade de cada operação antes de substituir a Base URL. Não presuma que todos os endpoints e comportamentos sejam equivalentes."
- Literal (Começando): "As rotas compatíveis com Evolution API estão identificadas na referência." / "Confira se os endpoints da sua integração estão marcados como compatíveis e atualize a Base URL para a Whatsmiau Cloud."
- Itens explicitamente Evolution no texto: Ligações ("seguem o contrato Evolution"; chaves capitalizadas "fazem parte do contrato de compatibilidade"); evento `call` marcado "Somente Evolution"; `group-participants.update.participantsData` "(compatibilidade Evolution API)".
- Diferenças explícitas: `instanceName` é o identificador, "não existe mais ObjectID separado"; `webhook.events` omitido ⇒ **nenhum** evento entregue; `messages.edited` é o único canal de edições ("Mensagens editadas são entregues exclusivamente por este evento"). A lista de quais rotas são compatíveis **não pôde ser extraída** (selos perdidos).

### Proxy
- "O proxy atua na conexão de saída da sessão com o WhatsApp. Ele não interfere nas chamadas HTTP realizadas pela aplicação à API."
- Proxy gerenciado: "A sessão se conecta ao gateway do proxy gerenciado, que encaminha cada túnel a um upstream selecionado do pool. A seleção considera a carga de conexões e o histórico de falhas." "caso um upstream falhe durante a abertura do túnel, o gateway pode tentar outro disponível. Essa alternativa não migra conexões que já foram estabelecidas."
- Proxy próprio: campos `proxy*` (Enterprise), protocolos `http`, `https`, `socks5`. Em `create`, `proxyHost` = "host público".

### Webhooks — regras gerais
- "A resposta da API e os webhooks são fluxos distintos." Entrega por "HTTP POST ao endereço configurado para a instância".
- "Ao enviar uma mensagem, [a resposta] não confirma que o destinatário a recebeu ou leu. Essa atualização pode chegar depois em `messages.update`, se o evento estiver habilitado."
- Envelope:
```
{
  event: string           // Tipo do evento (ex: "messages.upsert")
  instance: string        // ID da instância
  data: T                 // Payload específico do evento
  date_time: string       // Timestamp ISO 8601
  sender: string          // Remetente (quando aplicável)
  server_url: string      // URL do servidor
}
```
- Eventos não aparecem nos logs se: evento não habilitado, sem URL válida, ou instância configurada para ignorar (ex.: `groupsIgnore`). "Eventos filtrados antes do envio ou sem um destino configurado não aparecem nos registros."
- Logs do painel guardam "resumo sanitizado", não o corpo inteiro; "Campos como texto de mensagem e dados de mídia são omitidos".
- Atualização da tela de logs "não reenvia nenhuma entrega".

### Eventos (lista completa documentada)
| Evento | Significado (literal/resumo fiel) |
|---|---|
| `messages.upsert` | "Disparado quando uma nova mensagem é recebida ou enviada." Campos: `key{remoteJid,fromMe,id,participant?}`, `pushName`, `status` (`"sent"`/`"received"`), `message` (um de `conversation`, `imageMessage`, `videoMessage`, `audioMessage`, `documentMessage`, `reactionMessage`, `contactMessage`, `listResponseMessage`), `mediaUrl?`, `messageType`, `messageTimestamp` (s), `instanceId`, `recovered?`, `contextInfo?{stanzaId,participant,quotedMessage,mentionedJid,expiration}`. Exemplo também traz `source: "android"` e, em mídia, `mediaUrl` dentro de `message`. |
| `messages.edited` | Mensagem editada; `key` original + `editedMessage`; `source` "Sempre "whatsapp"". Entregue exclusivamente por este evento. |
| `messages.undecryptable` | Mensagem recebida mas ilegível; só metadados; "enviado uma vez por mensagem"; a instância pede nova cópia, que vem em `messages.upsert` com mesmo `id` e `recovered: true`. Campos `isUnavailable`, `unavailableType?`, `decryptFailMode?`. "Mensagens de status e de grupos ignorados não geram este evento." |
| `messages.update` | Mudança de status de entrega: `"DELIVERY_ACK"` ou `"READ"`. Campos `messageId`, `keyId`, `remoteJid`, `fromMe`, `participant`, `status`, `instanceId`. |
| `messages.set` | Lotes da sincronização de histórico completo; `data` é array no formato de upsert; envelope extra `isLatest` (true quando `progress` ≥ 100) e `progress` (0–100). Requer `syncFullHistory: true` **na criação** + evento na lista. |
| `connection.update` | Mudança de conexão. `state` `"open"`/`"close"`, `statusReason` (200 = sucesso), `wuid` e `profileName` só quando `open`, `profilePictureUrl?`. |
| `contacts.upsert` | Contato/grupo criado/atualizado (push name, nome comercial, foto, info de grupo, sync de histórico). `data` array: `remoteJid`, `remoteLid`, `pushName`, `profilePicUrl`, `instanceId`. |
| `messages.delete` | Apagada para todos (revoke). `status` "Sempre "DELETED"". |
| `group-participants.update` | `action` `add`/`remove`/`promote`/`demote`; `participants[]{id (LID), phoneNumber, admin}` (`admin` null em add/remove); `participantsData` (formato aninhado Evolution); `author` (LID). |
| `call` (Somente Evolution) | Ciclo de vida da ligação; status `offer`, `preaccept`, `accept`, `transport`, `relaylatency`, `reject`, `terminate`. Campos `callId`, `from?`, `callCreator/callCreatorAlt?`, `groupJid?`, `media`, `isVideo/isGroup?`, `remotePlatform/remoteVersion?`, `reason?`, `rtcMediaAvailable` ("Permanece false"). "não inclui conteúdo ou binários de áudio/vídeo, SDP, endpoints de relay, mídia criptografada nem chaves da chamada." |
| `pollUpdateMessage` | Citado apenas em `sendPoll`: "O voto chega via webhook como evento pollUpdateMessage." Sem payload documentado. |

Estados de instância (REST): `open`, `closed`, `connecting`, `qr-code`. Estados em `connection.update`: `open`, `close` (grafia diferente).

### Retenção de mídia / histórico
- `saveMedia`: default true; false ⇒ webhook sem `mediaUrl`. `mediaUrl`: "URL pública da mídia [...] após upload no storage." **Prazo de retenção da mídia não documentado.**
- MCP Histórico: "A captura começa quando o MCP Histórico é ativado para uma instância; mensagens anteriores não são recuperadas. Ela utiliza um webhook interno da plataforma e não depende do webhook configurado pela aplicação."
- "Mensagens de áudio podem incluir `media_url` [...]. O MCP não copia nem transcreve esses arquivos, e os links podem ficar disponíveis por menos tempo que o período de retenção do histórico."
- "Ao desativar o MCP Histórico para uma instância, a captura e o acesso aos dados são interrompidos; os dados armazenados seguem o prazo de expiração original."
- Regras: checar `history_enabled` antes; se false, não consultar dados salvos; `list_communities` e `list_community_subgroups` continuam (dados ao vivo).
- Logs de webhook: até 24 h; "os logs da plataforma não funcionam como backup".
- Prazos de retenção do Histórico: **não documentados** (apenas "plano de retenção").

---

## 6. Avisos, limitações, política

- Modelo de conexão: "As sessões utilizam o modelo de conexão do WhatsApp Web. Esse modelo é diferente da WhatsApp Business Platform (Cloud API), disponibilizada oficialmente pela Meta."
- Ligações: "Experimental"; dependem de `CALLS_ENABLED=true` no core + reconexão; WS até 60 min, "trate o fechamento e reconecte enquanto a sessão continuar ativa".
- `syncMessages`: não usar para extração em massa.
- Webhook URL: só HTTPS pública; bloqueia localhost, IPs privados, redes internas (SSRF). Headers customizados exigem https.
- `webhook.events` omitido ⇒ nada é entregue.
- 2xx não significa processamento: "isso não garante que o evento tenha sido processado corretamente".
- Suspensão administrativa: "só pode ser revertida no painel Admin".
- `instanceName` imutável.
- `syncFullHistory` só na criação ("não é alterável por este endpoint").
- `delete` é em duas fases (Core, depois Manager); 502 preserva registro para nova tentativa.
- `leaveGroup` irreversível.
- `fetchAllGroups?getParticipants=true` é "mais lento".
- Troca de e-mail de login: "Ainda não" suportada; usuários Google: falar com suporte antes de mudar o e-mail.
- **SLA, política de uso aceitável, regras anti-banimento/anti-spam, limites de envio por número: não constam na doc.**

---

## 7. Lacunas (o que a doc não responde e um wrapper precisaria)

1. **Envelope de erro**: formato padrão de erro (além de `{error, suspension_reason}` no 423)? Há `code`/`message`/`details`? Erros de validação por campo?
2. **401/403**: qual código e corpo para chave ausente/inválida/revogada? Chave válida acessando instância de outra conta → 403 ou 404?
3. **Rate limit**: existe? Por chave, por instância, por número? Há 429 e `Retry-After`? Limites de envio para evitar ban?
4. **Idempotência**: há header `Idempotency-Key`? Reenviar `sendText` após timeout duplica a mensagem? `create` com `instanceName` já existente retorna 409 ou o objeto existente?
5. **Retry de webhook**: a plataforma retenta entregas não-2xx? Quantas vezes, com que backoff, timeout de resposta do endpoint? Há reenvio manual?
6. **Assinatura de webhook**: existe HMAC/assinatura para validar origem, ou só `webhook.headers` customizados?
7. **Ordem e duplicidade de eventos**: há garantia de ordem (ex.: `messages.update` READ antes de DELIVERY_ACK)? Entrega at-least-once? Chave de deduplicação (`key.id` + `event`?)?
8. **Resposta de envio**: estrutura exata do retorno de `sendText`/`sendMedia` (contém `key.id` para correlacionar com `messages.update`)? Não exemplificada.
9. **Limites de mídia**: tamanho máximo por tipo em `sendMedia`/`sendWhatsAppAudio`/`sendPtv`, timeout para baixar a URL pública, formatos aceitos de vídeo/documento.
10. **Retenção de `mediaUrl`**: por quanto tempo a URL de storage fica válida? É pública sem autenticação?
11. **Significado de cada `suspension_reason`** (`billing` vs `billing_past_due` vs `billing_ended`), prazo até suspensão, e se a sessão é derrubada / webhooks param durante a suspensão.
12. **Limite de instâncias por plano** e erro retornado ao exceder na criação (já que suspensão "nunca é causada apenas por exceder o limite").
13. **Códigos de `statusReason`** em `connection.update` (só 200 e exemplo 408). Quais indicam logout definitivo vs reconexão automática? A plataforma reconecta sozinha?
14. **Diferença `closed` (REST) vs `close` (evento)** e quando aparece `qr-code` vs `connecting`.
15. **Tempo de vida do QR / pairing code** e frequência de renovação; há evento de QR atualizado (Evolution tem `qrcode.updated`, não documentado aqui)?
16. **Quais rotas são compatíveis com Evolution** (selos perdidos na extração) e quais eventos Evolution não existem (ex.: `presence.update`, `chats.upsert`, `send.message`, `qrcode.updated` — nenhum citado).
17. **`pollUpdateMessage`**: é um `event` próprio ou `messageType` dentro de `messages.upsert`? Payload e votos descriptografados?
18. **Resposta de clique em botão** (`sendButtons` `id`): qual evento/`messageType` traz? Só `listResponseMessage` está documentado.
19. **`webhook.base64`**: codifica só mídias ou o payload inteiro (doc diverge)?
20. **Bearer JWT**: como obter o JWT citado em Ligações; vale para todas as rotas REST?
21. **Paginação**: `fetchInstances`, `fetchAllGroups`, `newsletter/fetchAll` são paginados? Formato de resposta de `syncMessages` (cursor?).
22. **Timeouts de requisição** do lado da API e comportamento com `delay` alto (até 110 s): a chamada bloqueia até enviar?
23. **Concorrência**: várias chamadas simultâneas na mesma instância são enfileiradas? Ordem de envio garantida?
24. **Fuso/formato de tempo**: `date_time` ISO 8601 sempre UTC (`Z`)? `messageTimestamp` em segundos (documentado), mas `messages.edited` diz só "Timestamp da edição".
25. **`server_url`/`sender`** no envelope: quando presentes e com qual valor.
26. **SLA/uptime**, janela de manutenção, status page, política de uso e banimento.
27. **Versionamento**: política de mudanças/depreciação da v2.
