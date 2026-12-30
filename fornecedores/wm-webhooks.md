# WhatsMiau Cloud — Referência de Webhooks (fiel à documentação)

Fonte: `scratchpad/dl/wm/webhooks.txt` (texto extraído do HTML da documentação "Documentação da API | Whatsmiau Cloud", 3.041 linhas). O arquivo contém a página de Webhooks **duas vezes, idênticas** (linhas 21–655 e 1677–2311) e também trechos de outras páginas (Visão geral, Instâncias, Mensagens, Ligações, Grupos, Central de suporte). Tudo o que afeta webhooks nessas outras páginas foi trazido para cá, com a linha de origem.

Convenções deste documento:
- Texto entre aspas `>` ou em blocos de código = cópia literal da doc.
- **[Nota]** = observação minha (não está na doc). Quando digo "não documentado", significa que procurei (grep por retry, tentativa, timeout, hmac, signature, ordem, SERVER_ACK, qrcode etc.) e não existe no arquivo.

Base URL: `https://api.whatsmiau.dev/v2` — autenticação pelo header `apikey` (linhas 692–698).

---

## 1. Endpoints de configuração

### 1.1 `POST /webhook/set/:instance` — Configurar Webhook

> Define ou atualiza a configuração de webhook para uma instância. Permite configurar URL de destino, eventos que serão enviados e formato do payload.

Parâmetros (5) — todos dentro do objeto `webhook`:

| Parâmetro | Tipo | Obrigatoriedade | Descrição (literal) |
|---|---|---|---|
| `webhook.enabled` | boolean | Opcional | Ativa ou desativa o webhook. |
| `webhook.url` | string | Opcional | URL que receberá os eventos via POST. |
| `webhook.headers` | object | Opcional | Headers HTTP enviados junto com cada evento (ex: Authorization). Aceita até 20, nomes únicos ignorando maiúsculas, e exige URL https. |
| `webhook.events` | string[] | Opcional | Lista de eventos para filtrar. Se omitida, nenhum evento é entregue |
| `webhook.base64` | boolean | Opcional | Se true, codifica o payload em base64. |

Exemplo cURL (literal):
```bash
curl -X POST https://api.whatsmiau.dev/v2/webhook/set/MinhaInstancia \
  -H "Content-Type: application/json" \
  -H "apikey: SUA_CHAVE_AQUI" \
  -d '{
    "webhook": {
      "enabled": true,
      "url": "https://meusite.com/webhook",
      "events": ["messages.upsert", "connection.update", "call"]
    }
  }'
```

Exemplo JavaScript (literal):
```js
const response = await fetch(
  "https://api.whatsmiau.dev/v2/webhook/set/MinhaInstancia",
  {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "apikey": "SUA_CHAVE_AQUI"
    },
    body: JSON.stringify({
      webhook: {
        enabled: true,
        url: "https://meusite.com/webhook",
        events: ["messages.upsert", "connection.update", "call"]
      }
    })
  }
);
```

Resposta: **não documentada** (nenhum exemplo de corpo ou status de resposta).

### 1.2 `GET /webhook/find/:instance` — Consultar Webhook

> Retorna a configuração atual de webhook para uma instância.

Sem parâmetros além do path. Exemplos (literais):
```bash
curl -X GET https://api.whatsmiau.dev/v2/webhook/find/MinhaInstancia \
  -H "apikey: SUA_CHAVE_AQUI"
```
```js
const response = await fetch(
  "https://api.whatsmiau.dev/v2/webhook/find/MinhaInstancia",
  {
    headers: {
      "apikey": "SUA_CHAVE_AQUI"
    }
  }
);
const data = await response.json();
console.log(data.webhook);
```

Resposta: **sem exemplo de corpo**. A única pista é `data.webhook` no exemplo JS, ou seja, a config vem dentro de uma chave `webhook`. [Nota] Não se sabe se os `headers` configurados são devolvidos (ou mascarados).

### 1.3 Webhook também configurável em outros endpoints (página Instâncias)

**`POST /instance/create`** (linhas 709–736): mesmo bloco `webhook.*`, com descrições **diferentes**:

| Parâmetro | Tipo | Obrig. | Descrição (literal) |
|---|---|---|---|
| `webhook.enabled` | boolean | Opcional | Ativa o webhook na criação. O webhook só é configurado se uma URL válida também for fornecida. |
| `webhook.url` | string | Opcional | URL HTTPS pública que receberá os eventos. Bloqueado: localhost, IPs privados e redes internas (proteção SSRF). |
| `webhook.headers` | object | Opcional | Headers HTTP enviados junto com cada evento (ex: Authorization). Aceita até 20, nomes únicos ignorando maiúsculas, e exige URL https. |
| `webhook.events` | string[] | Opcional | Lista de eventos para filtrar. Se omitida, nenhum evento é entregue |
| `webhook.base64` | boolean | Opcional | Se true, mídias nos eventos vêm codificadas em base64. |

Outros parâmetros de `/instance/create` que mudam o que chega no webhook:
- `groupsIgnore` boolean Opcional — "Ignora eventos de grupos no webhook."
- `syncFullHistory` boolean Opcional — "Sincroniza o histórico completo do WhatsApp ao conectar." (pré-requisito de `messages.set`)
- `saveMedia` boolean Opcional — "Se false, a mídia recebida não é armazenada (o webhook fica sem mediaUrl). Default: true (armazena)."
- `rejectCall` boolean Opcional — "Rejeita automaticamente chamadas recebidas." / `msgCall` string Opcional — "Mensagem enviada automaticamente ao rejeitar uma chamada."
- `readMessages` boolean Opcional — "Marca automaticamente as mensagens como lidas."

**`PUT /instance/update/:name`** (linhas 872–897): "Todos os campos são opcionais: envie apenas os que deseja alterar, os demais permanecem inalterados. 'syncFullHistory' não é alterável por este endpoint."

| Parâmetro | Tipo | Obrig. | Descrição (literal) |
|---|---|---|---|
| `webhook.enabled` | boolean | Opcional | Ativa/desativa o webhook. |
| `webhook.url` | string | Opcional | URL HTTPS que receberá os eventos. Bloqueado: localhost, IPs privados e redes internas. |
| `webhook.headers` | object | Opcional | Headers HTTP enviados junto com cada evento (ex: Authorization). Aceita até 20, nomes únicos ignorando maiúsculas, e exige URL https. |
| `webhook.events` | string[] | Opcional | Filtro de eventos (ex: messages.upsert, connection.update). |
| `webhook.base64` | boolean | Opcional | Se true, mídias nos eventos vêm codificadas em base64. |

(Também aceita `groupsIgnore`, `saveMedia`, `readMessages`, `rejectCall`, `msgCall` com as mesmas descrições; `msgCall`: "Envie \"\" para remover a mensagem.")

[Nota] **Divergência na doc sobre `base64`**: em `/webhook/set` "codifica o payload em base64"; em `/instance/create` e `/instance/update` "mídias nos eventos vêm codificadas em base64". Nenhum payload de exemplo mostra campo `base64`. Testar antes de depender.

---

## 2. Regras de entrega (o que a doc diz — e o que não diz)

| Tema | O que a doc diz (literal / origem) |
|---|---|
| Transporte | "Todos os eventos são enviados como HTTP POST para a URL configurada, dentro de um envelope padrão." (l. 84) |
| Filtro de eventos | `webhook.events`: "Se omitida, nenhum evento é entregue" — **lista vazia/omitida = nada chega**. |
| HTTPS | `/instance/create`: "URL HTTPS pública"; `/instance/update`: "URL HTTPS"; `webhook.headers`: "exige URL https". Em `/webhook/set` a descrição da URL não menciona https. [Nota] Na prática, trate https como obrigatório. |
| Bloqueio SSRF | "Bloqueado: localhost, IPs privados e redes internas (proteção SSRF)." (create) / "Bloqueado: localhost, IPs privados e redes internas." (update) |
| Headers enviados | Apenas os headers customizados: "Headers HTTP enviados junto com cada evento (ex: Authorization). Aceita até 20, nomes únicos ignorando maiúsculas". Nenhum header próprio da plataforma (User-Agent, ID de entrega, timestamp) é documentado. |
| Assinatura (HMAC etc.) | **Não documentada.** O único mecanismo de autenticação do receptor é o header customizado (ex.: `Authorization`). |
| Critério de sucesso | "A plataforma registra a entrega como bem-sucedida quando recebe um código 2xx (200–299); isso não indica se o app processou o evento internamente." (l. 675) |
| Falha | "Falhas são os demais códigos, inclusive quando não houve resposta HTTP." (l. 3008) |
| Timeout | **Não documentado.** |
| Retry / reentrega | **Não documentado.** A única menção: os logs "não reenvia[m] nenhuma entrega" (l. 3013). Não há botão/endpoint de reenvio documentado. |
| Ordem | **Não documentada.** |
| Desativação automática | **Não documentada.** Só existe `webhook.enabled` manual ("Ativa ou desativa o webhook."). |
| Eventos de grupo | "eventos de grupos não serão enviados quando a opção de ignorar grupos estiver ativa." (l. 3020) |
| Envio ≠ entrega | "Ao enviar uma mensagem, não confirma que o destinatário a recebeu ou leu. Essa atualização pode chegar depois em messages.update, se o evento estiver habilitado." (l. 671) |

### 2.1 Logs de Webhook (painel)

- Indicadores: "Total é o número de entregas registradas no período; Entregues são respostas HTTP de 200 a 299; Falhas são os demais códigos, inclusive quando não houve resposta HTTP. A taxa é a proporção de entregas 2xx sobre o total." (l. 3008)
- "Os indicadores e o gráfico acompanham o período e a seleção de instância. Os filtros de evento e resultado refinam a lista de entregas, mas não alteram esses totais."
- Atualização: "Enquanto a página estiver aberta e visível, ela consulta novos registros aproximadamente a cada 10 segundos. Também é possível atualizar manualmente. A atualização só busca os logs mais recentes; ela não reenvia nenhuma entrega."
- Status 200: "Não necessariamente. O status 200 indica que seu sistema recebeu a requisição e respondeu com sucesso, mas isso não garante que o evento tenha sido processado corretamente."
- Evento ausente: "Verifique se o evento está habilitado na configuração do webhook, se existe uma URL de destino válida e se a instância não está configurada para ignorar esse tipo de evento. [...] Os logs mostram apenas as entregas direcionadas ao endpoint. Eventos filtrados antes do envio ou sem um destino configurado não aparecem nos registros."
- Conteúdo: "A tela guarda um resumo sanitizado para diagnóstico, não uma cópia integral do corpo enviado. Campos como texto de mensagem e dados de mídia são omitidos; eventos de chamada usam uma lista reduzida de campos."
- **Retenção**: "Os logs ficam disponíveis por até 24 horas. Após esse período, os registros são excluídos automaticamente." / "recomendamos registrar as requisições e respostas no seu próprio sistema, já que os logs da plataforma não funcionam como backup."

[Nota] Não há API documentada para consultar os logs; apenas a tela do painel.

---

## 3. Envelope

```ts
{
  event: string           // Tipo do evento (ex: "messages.upsert")
  instance: string        // ID da instância
  data: T                 // Payload específico do evento (ver abaixo)
  date_time: string       // Timestamp ISO 8601
  sender: string          // Remetente (quando aplicável)
  server_url: string      // URL do servidor
}
```

[Nota] `server_url` não aparece em nenhum exemplo; `sender` só aparece no exemplo de `group-participants.update`. `messages.set` acrescenta `isLatest` e `progress` no envelope.

---

## 4. Lista completa de eventos documentados

| # | Nome exato | Quando dispara (resumo) |
|---|---|---|
| 1 | `messages.upsert` | nova mensagem recebida ou enviada |
| 2 | `messages.edited` | mensagem editada |
| 3 | `messages.undecryptable` | mensagem recebida que não pôde ser lida |
| 4 | `messages.update` | mudança de status de entrega (DELIVERY_ACK / READ) |
| 5 | `messages.set` | lotes da sincronização de histórico completo |
| 6 | `connection.update` | mudança de estado da conexão |
| 7 | `contacts.upsert` | contato/grupo criado ou atualizado |
| 8 | `messages.delete` | mensagem apagada para todos (revoke) |
| 9 | `group-participants.update` | add/remove/promote/demote em grupo |
| 10 | `call` | ciclo de vida de ligação (badge "Somente Evolution" na doc) |

**Não existem na doc**: `qrcode.updated`, `send.message`, `presence.update`, `chats.*`, `groups.upsert`/`groups.update`, `messages.reaction` etc. Reações chegam em `messages.upsert` (`reactionMessage`). A página de Mensagens diz em `sendPoll`: "O voto chega via webhook como evento pollUpdateMessage." — mas não há seção/payload para `pollUpdateMessage` (provavelmente um `messageType` dentro de `messages.upsert`; não confirmado).

---

### 4.1 `messages.upsert`

> Disparado quando uma nova mensagem é recebida ou enviada. Inclui mensagens de texto, imagens, vídeos, áudios, documentos, reações, contatos, listas e botões.

Campos do payload (`data`) — literal:

- `key` object — Identificador da mensagem.
  - `remoteJid` string — JID do chat (ex: 5511999999999@s.whatsapp.net).
  - `fromMe` boolean — Se a mensagem foi enviada por você.
  - `id` string — ID único da mensagem.
  - `participant` string? — JID do remetente em grupos.
- `pushName` string — Nome de exibição do remetente.
- `status` string — "sent" ou "received".
- `message` object — Conteúdo da mensagem. Apenas um dos campos abaixo estará presente por vez:
  - `conversation` string? — Mensagem de texto simples.
  - `imageMessage` ImageMessage? — Imagem com url, mimetype, caption, width, height.
  - `videoMessage` VideoMessage? — Vídeo com url, mimetype, caption, seconds.
  - `audioMessage` AudioMessage? — Áudio com url, mimetype, seconds, ptt (voz).
  - `documentMessage` DocumentMessage? — Documento com url, mimetype, fileName, title.
  - `reactionMessage` ReactionMessage? — Reação com key (mensagem alvo) e text (emoji).
  - `contactMessage` ContactMessage? — Contato com displayName e vCard.
  - `listResponseMessage` ListResponseMessage? — Resposta de lista com title e singleSelectReply.selectedRowId.
  - `mediaUrl` string? — URL pública da mídia (imagem, áudio, vídeo, documento) após upload no storage.
- `messageType` string — Tipo da mensagem (ex: "conversation", "imageMessage", "audioMessage").
- `messageTimestamp` number — Unix timestamp em segundos.
- `instanceId` string — ID da instância que recebeu a mensagem.
- `recovered` boolean? — "recovered: true quando a mensagem só chega depois que a instância pede uma nova cópia. O mesmo id pode ter sido notificado antes em messages.undecryptable. Ausente nas demais mensagens."
- `contextInfo` object? — Contexto da mensagem (presente quando é resposta, menção ou mensagem efêmera).
  - `stanzaId` string? — ID da mensagem original (quando é resposta).
  - `participant` string? — JID do autor da mensagem original.
  - `quotedMessage` Message? — Conteúdo da mensagem citada (mesma estrutura de message).
  - `mentionedJid` string[]? — Lista de JIDs mencionados na mensagem.
  - `expiration` number? — Tempo de expiração em segundos (mensagens efêmeras).

[Nota] Nos exemplos, `mediaUrl` aparece **dentro de `message`** (irmão de `imageMessage`), não em `data`. O exemplo de texto traz `"source": "android"`, campo não listado. Os exemplos de mídia **não** trazem `url` dentro de `imageMessage`/`audioMessage`, apesar da descrição citar "url"; trazem `fileLength` (string), não listado. `contextInfo` é listado no nível de `data` — não há exemplo mostrando onde ele fica de fato. Não há exemplo para vídeo, documento, contato, lista, botões, grupo (`participant`), nem de `fromMe: true`/`status: "sent"`.

Exemplo — Texto:
```json
{
  "event": "messages.upsert",
  "instance": "Atendimento01",
  "date_time": "2026-03-30T14:32:00Z",
  "data": {
    "key": {
      "remoteJid": "5511999999999@s.whatsapp.net",
      "fromMe": false,
      "id": "3EB04A2D1F75..."
    },
    "pushName": "Maria Silva",
    "status": "received",
    "message": {
      "conversation": "Olá! Gostaria de saber o status do meu pedido."
    },
    "messageType": "conversation",
    "messageTimestamp": 1743349920,
    "instanceId": "Atendimento01",
    "source": "android"
  }
}
```

Exemplo — Imagem:
```json
{
  "event": "messages.upsert",
  "instance": "Atendimento01",
  "date_time": "2026-03-30T14:35:00Z",
  "data": {
    "key": {
      "remoteJid": "5511999999999@s.whatsapp.net",
      "fromMe": false,
      "id": "3EB04B3C2E86..."
    },
    "pushName": "Maria Silva",
    "status": "received",
    "message": {
      "imageMessage": {
        "mimetype": "image/jpeg",
        "caption": "Foto do produto",
        "height": 1080,
        "width": 1920,
        "fileLength": "245832"
      },
      "mediaUrl": "https://storage.whatsmiau.io/media/3EB04B3C2E86.jpg"
    },
    "messageType": "imageMessage",
    "messageTimestamp": 1743350100,
    "instanceId": "Atendimento01"
  }
}
```

Exemplo — Áudio:
```json
{
  "event": "messages.upsert",
  "instance": "Atendimento01",
  "date_time": "2026-03-30T14:40:00Z",
  "data": {
    "key": {
      "remoteJid": "5511999999999@s.whatsapp.net",
      "fromMe": false,
      "id": "3EB04C4D3F97..."
    },
    "pushName": "Maria Silva",
    "status": "received",
    "message": {
      "audioMessage": {
        "mimetype": "audio/ogg; codecs=opus",
        "seconds": 12,
        "ptt": true,
        "fileLength": "18432"
      },
      "mediaUrl": "https://storage.whatsmiau.io/media/3EB04C4D3F97.ogg"
    },
    "messageType": "audioMessage",
    "messageTimestamp": 1743350400,
    "instanceId": "Atendimento01"
  }
}
```

Exemplo — Reação:
```json
{
  "event": "messages.upsert",
  "instance": "Atendimento01",
  "date_time": "2026-03-30T14:42:00Z",
  "data": {
    "key": {
      "remoteJid": "5511999999999@s.whatsapp.net",
      "fromMe": false,
      "id": "3EB04E6F5BA9..."
    },
    "pushName": "Maria Silva",
    "status": "received",
    "message": {
      "reactionMessage": {
        "key": {
          "remoteJid": "5511999999999@s.whatsapp.net",
          "fromMe": true,
          "id": "3EB04A2D1F75..."
        },
        "text": "👍"
      }
    },
    "messageType": "reactionMessage",
    "messageTimestamp": 1743350520,
    "instanceId": "Atendimento01"
  }
}
```

Relacionado (página Mensagens): em `sendList`, `sections[].rows[].rowId` — "ID único da opção (retornado no webhook)."; em `sendButtons`, `buttons[].id` — "ID do botão (retornado no webhook ao clicar). Usado com type \"reply\"." Nenhum payload de resposta de botão é exemplificado.

---

### 4.2 `messages.edited`

> Disparado quando uma mensagem é editada. O campo key identifica a mensagem original e editedMessage traz o conteúdo novo. Mensagens editadas são entregues exclusivamente por este evento; inclua-o na configuração do webhook para recebê-las.

Campos (`data`):
- `key` object — Chave da mensagem original (remoteJid, id, fromMe).
- `editedMessage` object — Conteúdo novo da mensagem.
- `messageType` string — Tipo da mensagem (ex: conversation).
- `pushName` string — Nome de exibição de quem editou.
- `status` "received" | "sent" — Se a edição foi recebida ou enviada pela instância.
- `messageTimestamp` number — Timestamp da edição.
- `source` string — Sempre "whatsapp".
- `instanceId` string — ID da instância.

```json
{
  "event": "messages.edited",
  "instance": "Atendimento01",
  "date_time": "2026-03-30T16:00:00Z",
  "data": {
    "key": {
      "remoteJid": "5511999999999@s.whatsapp.net",
      "id": "3EB04A2D1F75...",
      "fromMe": false
    },
    "editedMessage": {
      "conversation": "Texto editado"
    },
    "messageType": "conversation",
    "instanceId": "Atendimento01",
    "pushName": "Pedro Client",
    "status": "received",
    "messageTimestamp": 1708123456,
    "source": "whatsapp"
  }
}
```

---

### 4.3 `messages.undecryptable`

> Disparado quando a instância recebe uma mensagem mas não consegue ler o conteúdo dela. Traz apenas metadados, nunca o conteúdo. É enviado uma vez por mensagem. A instância pede automaticamente uma nova cópia da mensagem; se ela chegar, é entregue por messages.upsert com o mesmo id e recovered: true. Mensagens de status e de grupos ignorados não geram este evento.

Campos (`data`):
- `key` object — Chave da mensagem (remoteJid, id, participant, fromMe, addressingMode), no mesmo formato do messages.upsert.
- `pushName` string — Nome de exibição do remetente.
- `messageTimestamp` number — Unix timestamp em segundos.
- `isUnavailable` boolean — true quando o remetente não enviou uma cópia para essa conexão; false quando a descriptografia falhou.
- `unavailableType` string? — Tipo de mensagem indisponível informado pelo WhatsApp, quando houver.
- `decryptFailMode` string? — Como o WhatsApp pede para tratar a falha, quando informado.
- `instanceId` string — ID da instância.

```json
{
  "event": "messages.undecryptable",
  "instance": "Atendimento01",
  "date_time": "2026-03-30T16:00:00Z",
  "data": {
    "key": {
      "remoteJid": "120363000000000000@g.us",
      "id": "3EB04A2D1F75...",
      "participant": "5511999999999@s.whatsapp.net",
      "fromMe": false,
      "addressingMode": "jid"
    },
    "pushName": "Pedro Client",
    "messageTimestamp": 1708123456,
    "isUnavailable": false,
    "instanceId": "Atendimento01"
  }
}
```

[Nota] `addressingMode` só aparece aqui (valor `"jid"`); valores possíveis não listados (provavelmente `"jid"`/`"lid"`, não confirmado).

---

### 4.4 `messages.update`

[Prova real, 30/12/2026] O corpo chega **sem `fromMe`**. Envios feitos pela API não geram `messages.upsert`: a confirmação é só este evento. Em todos os eventos, `instance` vem com um sufixo (`<instanceName>_<hex>`).

> Disparado quando o status de entrega de uma mensagem muda. Ocorre quando a mensagem é entregue no dispositivo do destinatário ( DELIVERY_ACK) ou quando é lida ( READ).

Campos (`data`):
- `messageId` string — ID interno da mensagem.
- `keyId` string — ID da chave da mensagem.
- `remoteJid` string — JID do chat.
- `fromMe` boolean — Se a mensagem foi enviada por você.
- `participant` string — JID do participante (em grupos).
- `status` "DELIVERY_ACK" | "READ" — Novo status da mensagem.
- `instanceId` string — ID da instância.

**Valores de status documentados: apenas `DELIVERY_ACK` e `READ`.** Não há `SERVER_ACK`, `PENDING`, `ERROR`, `PLAYED` nem `DELETED` neste evento. (`"DELETED"` só existe em `messages.delete`; `"sent"`/`"received"` em `messages.upsert`/`messages.edited`.)

Exemplo — Entregue:
```json
{
  "event": "messages.update",
  "instance": "Atendimento01",
  "date_time": "2026-03-30T14:33:00Z",
  "data": {
    "messageId": "3EB04A2D1F75...",
    "keyId": "3EB04A2D1F75...",
    "remoteJid": "5511999999999@s.whatsapp.net",
    "fromMe": true,
    "participant": "",
    "status": "DELIVERY_ACK",
    "instanceId": "Atendimento01"
  }
}
```

Exemplo — Lido:
```json
{
  "event": "messages.update",
  "instance": "Atendimento01",
  "date_time": "2026-03-30T14:45:00Z",
  "data": {
    "messageId": "3EB04A2D1F75...",
    "keyId": "3EB04A2D1F75...",
    "remoteJid": "5511999999999@s.whatsapp.net",
    "fromMe": true,
    "participant": "",
    "status": "READ",
    "instanceId": "Atendimento01"
  }
}
```

[Nota] Nos exemplos `messageId` == `keyId` == `key.id` do upsert. A descrição diz "ID interno" para `messageId`; correlacione pelo `keyId` por segurança. `participant` vem `""` fora de grupos.

---

### 4.5 `messages.set`

> Disparado durante a sincronização do histórico completo ao conectar a instância. O WhatsApp envia lotes (batches) de mensagens antigas. Este evento é emitido para cada lote recebido. O payload é um array de mensagens no mesmo formato do messages.upsert.
>
> Para receber este evento, é necessário habilitar a opção Sincronizar Histórico no momento da criação de uma nova instância (parâmetro syncFullHistory: true) e adicionar o evento messages.set na lista de eventos do webhook.

Campos extras do envelope:
- `isLatest` boolean — Indica se é o último lote da sincronização ( true quando progress ≥ 100).
- `progress` number — Percentual da sincronização (0–100). Útil para mostrar barra de progresso.

Campos do payload (`data[]`) — "Cada item do array segue o mesmo formato de mensagem do evento messages.upsert.":
- `key` object — Chave da mensagem ( remoteJid, id, fromMe).
- `pushName` string — Nome de exibição do remetente.
- `message` object — Conteúdo da mensagem (mesmo formato do messages.upsert).
- `messageType` string — Tipo da mensagem ( conversation, imageMessage, etc).
- `messageTimestamp` number — Timestamp Unix da mensagem original.
- `instanceId` string — ID da instância.

Exemplo — Payload:
```json
{
  "event": "messages.set",
  "instance": "Atendimento01",
  "date_time": "2026-07-04T10:00:00Z",
  "isLatest": false,
  "progress": 45,
  "data": [
    {
      "key": {
        "remoteJid": "5511999999999@s.whatsapp.net",
        "id": "3EB04A2D1F75...",
        "fromMe": false
      },
      "pushName": "5511999999999",
      "message": {
        "conversation": "Olá, tudo bem?"
      },
      "messageType": "conversation",
      "messageTimestamp": 1719878400,
      "instanceId": "Atendimento01"
    }
  ]
}
```

Exemplo — Último lote:
```json
{
  "event": "messages.set",
  "instance": "Atendimento01",
  "date_time": "2026-07-04T10:02:30Z",
  "isLatest": true,
  "progress": 100,
  "data": []
}
```

[Nota] Itens de `messages.set` não trazem `status` ("sent"/"received"). `pushName` pode vir como o próprio número.

---

### 4.6 `connection.update`

> Disparado quando o estado da conexão muda. Ocorre ao conectar com sucesso (escaneou QR Code), ao desconectar (logout, perda de sessão) ou em falhas de conexão.

Campos (`data`):
- `instance` string — ID da instância.
- `wuid` string — WhatsApp UID (número conectado). Presente apenas quando state = "open".
- `profileName` string — Nome do perfil do WhatsApp. Presente apenas quando state = "open".
- `profilePictureUrl` string? — URL da foto de perfil (quando disponível).
- `state` "open" | "close" — Estado atual da conexão.
- `statusReason` number — Código do motivo (200 = sucesso, outros = erro).

Exemplo — Conectado:
```json
{
  "event": "connection.update",
  "instance": "Atendimento01",
  "date_time": "2026-03-30T10:00:00Z",
  "data": {
    "instance": "Atendimento01",
    "wuid": "5511999998888@s.whatsapp.net",
    "profileName": "Meu Negócio",
    "profilePictureUrl": "https://pps.whatsapp.net/v/t61...",
    "state": "open",
    "statusReason": 200
  }
}
```

Exemplo — Desconectado:
```json
{
  "event": "connection.update",
  "instance": "Atendimento01",
  "date_time": "2026-03-30T18:00:00Z",
  "data": {
    "instance": "Atendimento01",
    "wuid": "",
    "profileName": "",
    "state": "close",
    "statusReason": 408
  }
}
```

**Estados de conexão**:
- No webhook: `"open" | "close"` (apenas estes dois).
- No endpoint `GET /instance/connectionState/:name` (l. 844): "Valores: 'open', 'closed', 'connecting' e 'qr-code'. Quando suspensa, retorna 'closed', suspended: true e suspension_reason: administrative, billing_past_due, billing_ended ou billing." — [Nota] repare `close` (webhook) vs `closed` (REST).
- `POST /instance/create` retorna `state: "connecting"` (exemplo JS, l. 793).

**Motivos de desconexão (`statusReason`)**: a doc só diz "200 = sucesso, outros = erro" e exemplifica `408`. **Não há tabela de códigos** (ex.: 401 logout, 428, 440, 500, 515 não são mencionados). Motivos de **suspensão** (REST, não webhook): `administrative`, `billing_past_due`, `billing_ended`, `billing`; `GET /instance/connect/:name` em instância suspensa retorna HTTP 423 `{"error": "instance suspended", "suspension_reason": "administrative"}`. Não está documentado se suspensão gera `connection.update`.

**QR Code**: não existe evento `qrcode.updated`. O QR é obtido via REST: `GET /instance/connect/:name` (base64 + `pairingCode`) ou `GET /instance/connect/:name/image` (PNG; 204 se já conectada).

---

### 4.7 `contacts.upsert`

> Disparado quando um contato ou grupo é criado ou atualizado. Inclui mudanças de nome de exibição (push name), nome comercial, foto de perfil, informações de grupo e sincronização de histórico. O payload é um array de contatos.

Campos (`data[]`):
- `remoteJid` string — JID do contato ou grupo.
- `remoteLid` string — LID do contato (identificador alternativo).
- `pushName` string — Nome de exibição do contato.
- `profilePicUrl` string — URL da foto de perfil.
- `instanceId` string — ID da instância.

> Gatilhos: Mudança de push name, nome comercial (WhatsApp Business), foto de perfil, criação/atualização de grupo, sincronização de histórico de contatos.

Exemplo — Contato:
```json
{
  "event": "contacts.upsert",
  "instance": "Atendimento01",
  "date_time": "2026-03-30T15:00:00Z",
  "data": [
    {
      "remoteJid": "5511999999999@s.whatsapp.net",
      "remoteLid": "",
      "pushName": "Maria Silva",
      "profilePicUrl": "https://pps.whatsapp.net/v/t61...",
      "instanceId": "Atendimento01"
    }
  ]
}
```

Exemplo — Grupo:
```json
{
  "event": "contacts.upsert",
  "instance": "Atendimento01",
  "date_time": "2026-03-30T15:05:00Z",
  "data": [
    {
      "remoteJid": "120363001234567890@g.us",
      "remoteLid": "",
      "pushName": "Grupo de Vendas",
      "profilePicUrl": "https://pps.whatsapp.net/v/t61...",
      "instanceId": "Atendimento01"
    }
  ]
}
```

[Nota] Atualização de nome/info de grupo chega **aqui** (não há `groups.update`).

---

### 4.8 `messages.delete`

> Disparado quando uma mensagem é apagada para todos (revoke). Ocorre quando o remetente apaga uma mensagem que já foi entregue — o WhatsApp envia um protocolo de revogação que dispara este evento.

Campos (`data`):
- `id` string — ID da mensagem apagada.
- `remoteJid` string — JID do chat.
- `fromMe` boolean — Se a mensagem apagada era sua.
- `participant` string — JID do participante (em grupos).
- `status` "DELETED" — Sempre "DELETED".
- `instanceId` string — ID da instância.

```json
{
  "event": "messages.delete",
  "instance": "Atendimento01",
  "date_time": "2026-03-30T16:00:00Z",
  "data": {
    "id": "3EB04A2D1F75...",
    "remoteJid": "5511999999999@s.whatsapp.net",
    "fromMe": false,
    "participant": "",
    "status": "DELETED",
    "instanceId": "Atendimento01"
  }
}
```

---

### 4.9 `group-participants.update`

> Disparado quando a composição de participantes de um grupo é alterada — adição, remoção, promoção ou rebaixamento de membros. O campo action indica qual tipo de alteração ocorreu.

Campos (`data`):
- `id` string — JID do grupo (ex: 120363429994246808@g.us).
- `author` string — LID de quem executou a ação (ex: 158437669392517@lid).
- `action` "add" | "remove" | "promote" | "demote" — Tipo da alteração ocorrida.
- `participants` array — Lista de participantes afetados. Cada item contém:
  - `id` string — LID do participante.
  - `phoneNumber` string — Número do WhatsApp.
  - `admin` boolean | null — true se promovido a admin, false se rebaixado, null em add/remove.
- `participantsData` array — Mesmos dados de participants em formato aninhado (compatibilidade Evolution API).
- `instanceId` string — ID da instância.

```json
{
  "event": "group-participants.update",
  "instance": "Atendimento01",
  "date_time": "2026-03-30T16:00:00Z",
  "data": {
    "id": "120363429994246808@g.us",
    "author": "158437669392517@lid",
    "participants": [
      {
        "id": "35026011992289@lid",
        "phoneNumber": "558599999999@s.whatsapp.net",
        "admin": false
      }
    ],
    "action": "promote",
    "participantsData": [
      {
        "jid": {
          "id": "35026011992289@lid",
          "phoneNumber": "558599999999@s.whatsapp.net",
          "admin": false
        }
      }
    ]
  },
  "sender": "558590909090@s.whatsapp.net"
}
```

[Nota] Incoerência na doc: o exemplo usa `"action": "promote"` com `"admin": false` (a descrição diz que promote → true). O exemplo não traz `instanceId`, apesar de listado. `phoneNumber` vem como JID completo (`...@s.whatsapp.net`), não só dígitos. `sender` (envelope) = número da própria instância, aparentemente.

---

### 4.10 `call` (badge na doc: "Somente Evolution")

> Disparado durante o ciclo de vida de uma ligação. Adicione call à lista de eventos do webhook para recebê-lo. Os status possíveis são offer, preaccept, accept, transport, relaylatency, reject e terminate.
>
> Este é um evento de sinalização segura: não inclui conteúdo ou binários de áudio/vídeo, SDP, endpoints de relay, mídia criptografada nem chaves da chamada.

Campos (`data`):
- `callId` string — ID usado nos endpoints de controle e áudio.
- `from` string? — JID que originou o evento.
- `callCreator` / `callCreatorAlt` string? — Identificadores do criador da ligação, quando disponíveis.
- `groupJid` string? — JID do grupo em sinalizações de grupo.
- `status` string — Transição do ciclo de vida da ligação.
- `media` "audio" | "video" | "" — Tipo anunciado na oferta, quando conhecido.
- `isVideo` / `isGroup` boolean? — Características da ligação.
- `remotePlatform` / `remoteVersion` string? — Metadados do cliente remoto, quando informados.
- `reason` string? — Motivo informado ao encerrar a ligação.
- `rtcMediaAvailable` boolean — Permanece false; a mídia RTC bruta não é exposta no webhook.

**Status de ligação**: `offer`, `preaccept`, `accept`, `transport`, `relaylatency`, `reject`, `terminate`. Valores de `reason`: só o exemplo `"timeout"`.

Exemplo — Oferta:
```json
{
  "event": "call",
  "instance": "Atendimento01",
  "date_time": "2026-08-15T12:00:00Z",
  "data": {
    "callId": "ABCD1234",
    "from": "5511999999999@s.whatsapp.net",
    "callCreator": "5511999999999@s.whatsapp.net",
    "status": "offer",
    "media": "audio",
    "isVideo": false,
    "isGroup": false,
    "rtcMediaAvailable": false
  }
}
```

Exemplo — Encerrada:
```json
{
  "event": "call",
  "instance": "Atendimento01",
  "date_time": "2026-08-15T12:05:00Z",
  "data": {
    "callId": "ABCD1234",
    "from": "5511999999999@s.whatsapp.net",
    "status": "terminate",
    "reason": "timeout",
    "isGroup": false,
    "rtcMediaAvailable": false
  }
}
```

Contexto (página Ligações, marcada "Experimental"): endpoints REST `/instance/:instance/calls` (iniciar/listar), `/calls/:callID/answer|reject|hangup`, WebSocket de áudio `/calls/:callID/audio`. "O operador da infraestrutura deve configurar CALLS_ENABLED=true no core." O estado REST usa outros nomes (ex.: `"State": "ringing"`, `"Direction": "incoming"`). `rejectCall`/`msgCall` da instância rejeitam chamadas automaticamente.

---

## 5. LID vs telefone (JID)

Literal da Central de suporte (l. 3031–3041):

> JID é um identificador de conversa ou participante usado pelo WhatsApp. Um JID de usuário associado ao número costuma terminar em @s.whatsapp.net. LID é outro identificador de usuário, opaco, que termina em @lid; ele não deve ser tratado como um número de telefone.
>
> Em mensagens, observe os campos remoteJid e remoteLid. Quando o mapeamento está disponível, remoteJid pode trazer o JID associado ao número e remoteLid manter o identificador LID correspondente.

> O core consulta o armazenamento local do cliente WhatsApp para tentar mapear o LID ao JID associado ao número. Se o mapeamento ainda não estiver disponível, o evento preserva o LID como identificador e não inventa um número.
>
> Um evento posterior pode trazer o JID se o armazenamento aprender esse mapeamento, mas esperar não força uma nova consulta nem garante que ele aparecerá. Use o LID como identificador opaco e confira eventos posteriores da mesma conversa.

> Não tente converter o LID em telefone nem descarte o identificador. Mantenha o valor completo do LID para correlacionar mensagens e aguarde eventos ou sincronizações posteriores do WhatsApp, que podem atualizar o mapeamento local.

Formatos que aparecem nos payloads:
- Usuário por telefone: `5511999999999@s.whatsapp.net`
- Usuário por LID: `158437669392517@lid`, `35026011992289@lid`
- Grupo: `120363001234567890@g.us`
- Canal: `...@newsletter`
- `group-participants.update`: `author` e `participants[].id` são **LID**; o telefone vem em `participants[].phoneNumber`.
- `contacts.upsert`: `remoteLid` (vazio `""` nos exemplos).
- `messages.undecryptable`: `key.addressingMode` (`"jid"` no exemplo).

[Nota] Consequência: `key.remoteJid` em `messages.upsert` pode chegar como `...@lid` quando não houver mapeamento. A doc menciona `remoteLid` "em mensagens", mas nenhum exemplo de `messages.upsert` mostra esse campo (nem dentro de `key`).

---

## 6. Pontos que importam para um wrapper

**Garantias de entrega**
- Sucesso = HTTP 2xx; qualquer outro código ou ausência de resposta = falha. **Retry, timeout, ordem e desativação automática não são documentados** — assuma *at-most-once*, sem ordem garantida, até prova em contrário (testar: responder 500 e ver se reenvia).
- Responda 2xx rápido e processe de forma assíncrona (fila). Como não há retry documentado, uma falha do seu endpoint pode significar evento perdido; reconcilie via REST (`/chat/syncMessages`, `/instance/connectionState`) quando necessário.
- Logs do painel duram **24 h**, são resumos sanitizados (sem texto/mídia) e **não permitem reenvio**. Faça seu próprio log bruto.
- **Sem assinatura HMAC**: autentique o receptor com um segredo em `webhook.headers` (ex.: `Authorization: Bearer <segredo>`) — exige URL https; até 20 headers. Valide também `instance` do envelope.
- URL precisa ser https pública (localhost/IP privado bloqueados): para dev local use túnel público.
- `webhook.events` vazio/omitido = **nada é entregue**. Sempre envie a lista explícita. Note que `messages.edited` e `messages.set` precisam estar na lista explicitamente.

**Duplicidade / idempotência**
- Deduplicar por `(instance, key.id)` (e `remoteJid`). Casos conhecidos de mesmo `id` em mais de um evento:
  - `messages.undecryptable` → depois `messages.upsert` com mesmo `id` e `recovered: true`.
  - `messages.set` (histórico) pode sobrepor mensagens já vistas em `messages.upsert`.
  - Mensagens enviadas pela própria instância (via API ou celular) chegam em `messages.upsert` com `fromMe: true` / `status: "sent"` — não trate como entrada do cliente.
- Edições chegam **só** em `messages.edited` (não em upsert); reações chegam em `messages.upsert` como `reactionMessage` (alvo em `message.reactionMessage.key.id`); revogação em `messages.delete`.
- `messages.update` pode chegar DELIVERY_ACK e READ separadamente; trate como transição monotônica (não regredir READ → DELIVERY_ACK se vierem fora de ordem).

**Como identificar falha de envio**
- A resposta da API de envio "não confirma que o destinatário a recebeu ou leu".
- `messages.update` só tem `DELIVERY_ACK` e `READ` — **não existe status de erro/falha nem `SERVER_ACK`/`PENDING` documentados**. Logo, falha de envio só é detectável por: (a) erro HTTP na própria chamada de envio; (b) ausência de `DELIVERY_ACK` após um timeout seu (ex.: X minutos) — heurística, não garantia (destinatário offline também não gera ACK).
- `connection.update` com `state: "close"` e `statusReason` ≠ 200 indica que a instância caiu (sem tabela de códigos; só `408` exemplificado). Para estado detalhado (`connecting`, `qr-code`, suspensão) use `GET /instance/connectionState/:name`.

**Eventos de grupo**
- `group-participants.update` (add/remove/promote/demote), com `author`/`participants[].id` em LID e telefone em `participants[].phoneNumber`; `participantsData` é duplicação para compat Evolution.
- Mudanças de nome/foto/info de grupo chegam em `contacts.upsert` (com `remoteJid` `@g.us`).
- Mensagens de grupo: `key.remoteJid` = `@g.us`, remetente em `key.participant`.
- `groupsIgnore: true` suprime eventos de grupos (e não gera `messages.undecryptable` de grupos ignorados).

**Eventos de chamada**
- `call` com status `offer` → … → `terminate` (`reason` opcional). Badge "Somente Evolution" e página de Ligações "Experimental"; ligação 1:1 requer `CALLS_ENABLED=true` no core. Não há mídia no webhook (`rtcMediaAvailable` sempre false).
- Para auto-rejeitar: `rejectCall` + `msgCall` na instância.

**Outros cuidados**
- `mediaUrl` só existe se `saveMedia` ≠ false; nos exemplos está dentro de `message`. Não há prazo de validade documentado da URL do storage.
- Divergência sobre `webhook.base64` (payload inteiro vs. só mídias) — testar.
- Estado `close` (webhook) vs `closed` (REST).
- `pollUpdateMessage` é citado para votos de enquete mas sem payload documentado.
- O `instance` do envelope é o `instanceName` (ex.: `Atendimento01`); `data.instanceId` repete o mesmo valor nos exemplos.
