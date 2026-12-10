# WhatsMiau Cloud — Referência de Instâncias (API v2)

Fonte: página "Instâncias" da documentação WhatsMiau Cloud (texto extraído de HTML, `dl/wm/instances.txt`, linhas 20–262; as linhas 311–553 repetem a mesma página e são idênticas). Trechos de outras páginas do mesmo arquivo foram usados **só** quando tocam instâncias e estão marcados como "[outra página]".

Convenção: texto entre aspas ou em blocos de citação é cópia literal da documentação. Onde a documentação não traz algo (ex.: exemplo de resposta), está escrito **"não documentado"** — nada foi inventado.

## Geral

- **Base URL:** `https://api.whatsmiau.dev/v2` [outra página: "Primeira integração"]
- **Autenticação:** header `apikey: SUA_CHAVE` em toda requisição. "Mantenha-a no backend ou em uma variável de ambiente; não a exponha no navegador." [outra página] As chaves gerais "não ficam limitadas a uma instância específica." [outra página: FAQ]
- **Descrição da seção:** "Gerencie suas sessões do WhatsApp. Cada instância representa um número de telefone conectado."
- **Identificador:** o `instanceName` escolhido na criação é usado como `:name` (ou `:instance`) em todas as rotas — "não existe mais ObjectID separado."
- **Compatibilidade:** "Para integrações que utilizam a Evolution API, é importante verificar a compatibilidade de cada operação antes de substituir a Base URL. Não presuma que todos os endpoints e comportamentos sejam equivalentes." [outra página: Visão geral]
- **Modelo de conexão:** "As sessões utilizam o modelo de conexão do WhatsApp Web. Esse modelo é diferente da WhatsApp Business Platform (Cloud API), disponibilizada oficialmente pela Meta." [outra página]

### Resumo dos endpoints

| # | Método | Path | Nome |
|---|---|---|---|
| 1 | POST | `/instance/create` | Criar Instância |
| 2 | GET | `/instance/fetchInstances` | Listar Instâncias |
| 3 | GET | `/instance/connect/:name` | Conectar Instância |
| 4 | GET | `/instance/connect/:name/image` | QR Code como PNG |
| 5 | GET | `/instance/connectionState/:name` | Estado da Conexão |
| 6 | PUT | `/instance/update/:name` | Atualizar Instância |
| 7 | DELETE | `/instance/logout/:name` | Desconectar (Logout) |
| 8 | DELETE | `/instance/delete/:name` | Deletar Instância |

---

## 1. POST `/instance/create` — Criar Instância

**Descrição (literal):**
> Cria uma nova instância com configuração completa: webhook, comportamento (rejeição de chamada, marcar como lido, sincronização de histórico) e opcionalmente proxy (Enterprise). O 'instanceName' que você escolher será o identificador usado em todas as outras chamadas — não existe mais ObjectID separado.

**Parâmetros (19)** — body JSON. Campos `webhook.*` são aninhados no objeto `webhook` (ver exemplo).

| Nome | Tipo | Obrigatório | Descrição (literal) |
|---|---|---|---|
| `instanceName` | string | Obrigatório | Identificador único da instância dentro da sua conta. Será usado como :name em todos os outros endpoints, então não pode ser alterado depois. Aceita letras sem acento, números, ponto, hífen e underline, até 40 caracteres, com pelo menos uma letra ou número. Nomes fora dessa regra são recusados com status 400. |
| `rejectCall` | boolean | Opcional | Rejeita automaticamente chamadas recebidas. |
| `msgCall` | string | Opcional | Mensagem enviada automaticamente ao rejeitar uma chamada. |
| `groupsIgnore` | boolean | Opcional | Ignora eventos de grupos no webhook. |
| `alwaysOnline` | boolean | Opcional | Mantém a conta sempre online no WhatsApp. |
| `readMessages` | boolean | Opcional | Marca automaticamente as mensagens como lidas. |
| `syncFullHistory` | boolean | Opcional | Sincroniza o histórico completo do WhatsApp ao conectar. |
| `saveMedia` | boolean | Opcional | Se false, a mídia recebida não é armazenada (o webhook fica sem mediaUrl). Default: true (armazena). |
| `webhook.enabled` | boolean | Opcional | Ativa o webhook na criação. O webhook só é configurado se uma URL válida também for fornecida. |
| `webhook.url` | string | Opcional | URL HTTPS pública que receberá os eventos. Bloqueado: localhost, IPs privados e redes internas (proteção SSRF). |
| `webhook.headers` | object | Opcional | Headers HTTP enviados junto com cada evento (ex: Authorization). Aceita até 20, nomes únicos ignorando maiúsculas, e exige URL https. |
| `webhook.events` | string[] | Opcional | Lista de eventos para filtrar. Se omitida, nenhum evento é entregue |
| `webhook.base64` | boolean | Opcional | Se true, mídias nos eventos vêm codificadas em base64. |
| `proxyHost` | string | Opcional | Proxy: host público (Enterprise). |
| `proxyPort` | string | Opcional | Proxy: porta (Enterprise). |
| `proxyProtocol` | string | Opcional | Proxy: "http", "https" ou "socks5" (Enterprise). |
| `proxyUsername` | string | Opcional | Proxy: usuário (Enterprise). |
| `proxyPassword` | string | Opcional | Proxy: senha (Enterprise). |
| `migration` | object | Opcional | Migração de sessão Baileys já autenticada. Restrito ao plano Enterprise. Estrutura: { creds: object, preKeys: array }. Resposta inclui migration: { jid, preKeysImported, connected }. |

Observações sobre tipos: `proxyPort` é **string** (não number).

**Exemplo cURL (simples):**
```bash
curl -X POST https://api.whatsmiau.dev/v2/instance/create \
  -H "apikey: SUA_CHAVE" \
  -H "Content-Type: application/json" \
  -d '{
  "instanceName": "Marketing01"
}'
```

**Exemplo cURL (completo):**
```bash
curl -X POST https://api.whatsmiau.dev/v2/instance/create \
  -H "apikey: SUA_CHAVE" \
  -H "Content-Type: application/json" \
  -d '{
  "instanceName": "Marketing01",
  "rejectCall": true,
  "msgCall": "Não atendemos ligações neste número.",
  "alwaysOnline": true,
  "readMessages": true,
  "webhook": {
    "enabled": true,
    "url": "https://meusite.com/webhook",
    "events": ["messages.upsert", "connection.update"]
  }
}'
```

**Respostas:**
- Sucesso: **não há exemplo JSON documentado.** O único indício é o exemplo em JavaScript, que faz:
  ```js
  console.log(data.id);          // "Marketing01"
  console.log(data.state);       // "connecting"
  ```
  Ou seja, a resposta contém ao menos `id` (= instanceName) e `state` (`"connecting"` logo após criar). Código HTTP de sucesso não documentado.
- Com `migration`: "Resposta inclui migration: { jid, preKeysImported, connected }."
- Erro: **400** se `instanceName` fora da regra (corpo do erro não documentado).

**Notas:**
- Regra de webhook no create: o webhook só é configurado se `webhook.enabled` **e** uma URL válida forem fornecidos. `webhook.events` omitido (ou vazio) ⇒ **nenhum evento é entregue**.
- `webhook.headers` exige URL https; máx. 20 headers; nomes únicos case-insensitive.
- `syncFullHistory` **só pode ser definido aqui** (não é alterável pelo update). [outra página — evento `messages.set`]: "Para receber este evento, é necessário habilitar a opção Sincronizar Histórico no momento da criação de uma nova instância (parâmetro syncFullHistory: true) e adicionar o evento messages.set na lista de eventos do webhook."
- `saveMedia` default `true`; com `false` o webhook não traz `mediaUrl`.
- Proxy e `migration`: plano Enterprise.

---

## 2. GET `/instance/fetchInstances` — Listar Instâncias

**Descrição (literal):**
> Retorna todas as instâncias da sua conta com o estado atual. Uma suspensão nunca é causada apenas por exceder o limite do plano. Itens suspensos vêm com state: 'closed', suspended: true e suspension_reason.

**Parâmetros:** nenhum.

**Exemplo cURL:**
```bash
curl -X GET https://api.whatsmiau.dev/v2/instance/fetchInstances \
  -H "apikey: SUA_CHAVE"
```

**Respostas:**
- Aba "Instância suspensa" (único exemplo documentado):
```json
{
  "id": "Marketing01",
  "instanceName": "Marketing01",
  "state": "closed",
  "suspended": true,
  "suspension_reason": "billing_past_due"
}
```
- Exemplo de item não suspenso / formato da lista completa: **não documentado.** O exemplo mostra um objeto isolado, apesar de a descrição dizer "todas as instâncias" — provavelmente é um item do array, mas a doc não mostra o envelope.

---

## 3. GET `/instance/connect/:name` — Conectar Instância

**Descrição (literal):**
> Inicia a conexão e retorna o QR Code (base64) + pairing code quando disponível. Se o acesso estiver suspenso, retorna HTTP 423 com suspension_reason; uma decisão administrativa só pode ser revertida no painel Admin.

**Parâmetros (2)**

| Nome | Tipo | Obrigatório | Descrição (literal) |
|---|---|---|---|
| `name` | string | Obrigatório | Nome da instância (o mesmo "instanceName" usado ao criar). |
| `number` | string | Opcional | Número de telefone com DDI para receber pairing code em vez de QR Code (ex: 5511999998888). |

`name` é path param. A doc **não diz** como `number` é enviado (o método é GET; provavelmente query string `?number=`, mas isso não está escrito).

**Exemplo cURL:**
```bash
curl -X GET https://api.whatsmiau.dev/v2/instance/connect/Marketing01 \
  -H "apikey: SUA_CHAVE"
```

**Respostas:**
- Aba "Resposta" (sucesso):
```json
{
  "id": "Marketing01",
  "connected": false,
  "base64": "data:image/png;base64,iVBORw0KGgoAAAANS...",
  "pairingCode": "ABCD-1234"
}
```
- Aba "HTTP 423" (suspensa):
```json
{
  "error": "instance suspended",
  "suspension_reason": "administrative"
}
```

**Notas:**
- `base64` já vem como data URI (`data:image/png;base64,...`).
- `pairingCode` só "quando disponível" (com `number`).
- Suspensão `administrative` "só pode ser revertida no painel Admin".
- Resposta para instância já conectada: não documentada (provavelmente `connected: true`, mas não está escrito).

---

## 4. GET `/instance/connect/:name/image` — QR Code como PNG

**Descrição (literal):**
> Retorna o QR Code como imagem PNG pura (Content-Type: image/png). Útil para incorporar em páginas HTML via <img />. Retorna 204 No Content se a instância já estiver conectada.

**Parâmetros (1)**

| Nome | Tipo | Obrigatório | Descrição (literal) |
|---|---|---|---|
| `name` | string | Obrigatório | Nome da instância. |

**Exemplo cURL:**
```bash
curl -X GET https://api.whatsmiau.dev/v2/instance/connect/Marketing01/image \
  -H "apikey: SUA_CHAVE" \
  -o qr.png
```

**Respostas:**
- Sucesso: corpo binário PNG, `Content-Type: image/png`.
- **204 No Content** se já conectada.
- Comportamento em suspensão (423?) não documentado para esta rota.

**Nota:** exige header `apikey`, então um `<img src>` direto no navegador não funciona sem proxy pelo backend (a doc pede para não expor a chave no navegador).

---

## 5. GET `/instance/connectionState/:name` — Estado da Conexão

**Descrição (literal):**
> Retorna o estado atual da instância. Valores: 'open', 'closed', 'connecting' e 'qr-code'. Quando suspensa, retorna 'closed', suspended: true e suspension_reason: administrative, billing_past_due, billing_ended ou billing.

**Parâmetros (1)**

| Nome | Tipo | Obrigatório | Descrição (literal) |
|---|---|---|---|
| `name` | string | Obrigatório | Nome da instância. |

**Exemplo cURL:**
```bash
curl -X GET https://api.whatsmiau.dev/v2/instance/connectionState/Marketing01 \
  -H "apikey: SUA_CHAVE"
```

**Respostas:**
- Aba "Resposta":
```json
{
  "id": "Marketing01",
  "state": "open",
  "instance": {
    "instanceName": "Marketing01",
    "state": "open"
  }
}
```
- Aba "Suspensa":
```json
{
  "id": "Marketing01",
  "state": "closed",
  "suspended": true,
  "suspension_reason": "billing_ended",
  "instance": {
    "instanceName": "Marketing01",
    "state": "closed"
  }
}
```

**Estados possíveis (`state`):** `open`, `closed`, `connecting`, `qr-code`.

**`suspension_reason` possíveis:** `administrative`, `billing_past_due`, `billing_ended`, `billing`.

**Nota:** `state` aparece duplicado (raiz e `instance.state`), formato estilo Evolution API.

---

## 6. PUT `/instance/update/:name` — Atualizar Instância

**Descrição (literal):**
> Atualiza webhook, comportamento e/ou proxy de uma instância existente. Todos os campos são opcionais: envie apenas os que deseja alterar, os demais permanecem inalterados. 'syncFullHistory' não é alterável por este endpoint. Campos de proxy são restritos ao plano Enterprise.

**Parâmetros (17)**

| Nome | Tipo | Obrigatório | Descrição (literal) |
|---|---|---|---|
| `name` | string | Obrigatório | Nome da instância (path param). |
| `rejectCall` | boolean | Opcional | Rejeita automaticamente chamadas recebidas. |
| `msgCall` | string | Opcional | Mensagem enviada automaticamente ao rejeitar uma chamada. Envie "" para remover a mensagem. |
| `groupsIgnore` | boolean | Opcional | Ignora eventos de grupos no webhook. |
| `alwaysOnline` | boolean | Opcional | Mantém a conta sempre online no WhatsApp. |
| `readMessages` | boolean | Opcional | Marca automaticamente as mensagens como lidas. |
| `saveMedia` | boolean | Opcional | Se false, a mídia recebida não é armazenada (o webhook fica sem mediaUrl). Default: true (armazena). |
| `webhook.enabled` | boolean | Opcional | Ativa/desativa o webhook. |
| `webhook.url` | string | Opcional | URL HTTPS que receberá os eventos. Bloqueado: localhost, IPs privados e redes internas. |
| `webhook.headers` | object | Opcional | Headers HTTP enviados junto com cada evento (ex: Authorization). Aceita até 20, nomes únicos ignorando maiúsculas, e exige URL https. |
| `webhook.events` | string[] | Opcional | Filtro de eventos (ex: messages.upsert, connection.update). |
| `webhook.base64` | boolean | Opcional | Se true, mídias nos eventos vêm codificadas em base64. |
| `proxyHost` | string | Opcional | Host público do proxy (Enterprise). |
| `proxyPort` | string | Opcional | Porta do proxy (Enterprise). |
| `proxyProtocol` | string | Opcional | "http", "https" ou "socks5" (Enterprise). |
| `proxyUsername` | string | Opcional | Usuário do proxy (Enterprise). |
| `proxyPassword` | string | Opcional | Senha do proxy (Enterprise). |

**Exemplo cURL (comportamento):**
```bash
curl -X PUT https://api.whatsmiau.dev/v2/instance/update/Marketing01 \
  -H "apikey: SUA_CHAVE" \
  -H "Content-Type: application/json" \
  -d '{
  "rejectCall": true,
  "msgCall": "Não atendemos ligações neste número.",
  "alwaysOnline": true,
  "readMessages": true
}'
```

**Exemplo cURL (webhook):**
```bash
curl -X PUT https://api.whatsmiau.dev/v2/instance/update/Marketing01 \
  -H "apikey: SUA_CHAVE" \
  -H "Content-Type: application/json" \
  -d '{
  "webhook": {
    "enabled": true,
    "url": "https://meusite.com/webhook",
    "events": ["messages.upsert", "connection.update"]
  }
}'
```

**Respostas:** não documentadas (nem sucesso nem erro).

**Notas:**
- Semântica PATCH (apesar do verbo PUT): só os campos enviados mudam.
- Não aceita `instanceName` (nome imutável), `syncFullHistory` nem `migration`.
- `msgCall: ""` remove a mensagem.
- A doc do update não repete a frase "Se omitida, nenhum evento é entregue" para `webhook.events`; não está claro se enviar `webhook` sem `events` zera o filtro. [outra página] `POST /webhook/set/:instance` existe como rota alternativa para webhook e repete: "Lista de eventos para filtrar. Se omitida, nenhum evento é entregue".

---

## 7. DELETE `/instance/logout/:name` — Desconectar (Logout)

**Descrição (literal):**
> Encerra a sessão WhatsApp mas mantém a instância criada. Para reconectar depois, basta chamar /instance/connect/:name novamente. Para remover permanentemente, use Deletar Instância.

**Parâmetros (1)**

| Nome | Tipo | Obrigatório | Descrição (literal) |
|---|---|---|---|
| `name` | string | Obrigatório | Nome da instância. |

**Exemplo cURL:**
```bash
curl -X DELETE https://api.whatsmiau.dev/v2/instance/logout/Marketing01 \
  -H "apikey: SUA_CHAVE"
```

**Respostas:** não documentadas.

**Nota:** [outra página — evento `connection.update`] é disparado "ao desconectar (logout, perda de sessão)" com `state: "close"`.

---

## 8. DELETE `/instance/delete/:name` — Deletar Instância

**Descrição (literal):**
> Remove permanentemente a instância no Core e, somente após essa confirmação, no Manager. Aceita o nome público, o ID completo do Core ou o ID interno retornado pelas APIs legadas. Pode responder 404 (não encontrada), 409 (exclusão já em andamento) ou 502 (Core não confirmou; o registro foi preservado para nova tentativa).

**Parâmetros (1)**

| Nome | Tipo | Obrigatório | Descrição (literal) |
|---|---|---|---|
| `name` | string | Obrigatório | Nome da instância (o mesmo "instanceName" usado ao criar). |

**Exemplo cURL:**
```bash
curl -X DELETE https://api.whatsmiau.dev/v2/instance/delete/Marketing01 -H "apikey: SUA_CHAVE"
```

**Respostas:**
- Sucesso: corpo/código não documentados.
- **404** — não encontrada.
- **409** — exclusão já em andamento.
- **502** — Core não confirmou; o registro foi preservado para nova tentativa.
- Corpos JSON dos erros: não documentados.

---

## Evento de webhook relacionado: `connection.update` [outra página: Webhooks]

> Disparado quando o estado da conexão muda. Ocorre ao conectar com sucesso (escaneou QR Code), ao desconectar (logout, perda de sessão) ou em falhas de conexão.

| Campo (data) | Tipo | Descrição (literal) |
|---|---|---|
| `instance` | string | ID da instância. |
| `wuid` | string | WhatsApp UID (número conectado). Presente apenas quando state = "open". |
| `profileName` | string | Nome do perfil do WhatsApp. Presente apenas quando state = "open". |
| `profilePictureUrl` | string? | URL da foto de perfil (quando disponível). |
| `state` | "open" \| "close" | Estado atual da conexão. |
| `statusReason` | number | Código do motivo (200 = sucesso, outros = erro). |

Conectado:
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

Desconectado:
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

Atenção: no webhook o estado desconectado é **`"close"`**, enquanto `connectionState` usa **`"closed"`**.

---

## Pontos que importam para um wrapper

1. **Nome = ID, imutável.** `instanceName` vira `:name` em todas as rotas e não pode ser renomeado. Validar no cliente: letras sem acento, números, `.`, `-`, `_`, até 40 caracteres, pelo menos uma letra ou número; senão 400.
2. **Webhook no create é "tudo ou nada":** só é configurado com `enabled` + URL válida (HTTPS pública; localhost/IP privado são bloqueados por SSRF). **`events` omitido/vazio ⇒ nenhum evento entregue.** O wrapper deve sempre mandar uma lista explícita (ex.: `messages.upsert`, `messages.update`, `connection.update`, e `messages.set` se usar histórico).
3. **`syncFullHistory` só no create.** Não dá para ligar depois via update; mudar exige recriar a instância. Para receber o histórico é preciso também incluir `messages.set` em `webhook.events`.
4. **`saveMedia` default `true`.** Com `false`, os eventos não trazem `mediaUrl`.
5. **Update funciona como PATCH** (só altera os campos enviados); `msgCall: ""` remove a mensagem. Não altera nome, `syncFullHistory` nem `migration`. Há rota alternativa `POST /webhook/set/:instance` para o webhook.
6. **Estados inconsistentes entre rotas:** `connectionState` → `open | closed | connecting | qr-code`; webhook `connection.update` → `open | close` (+ `statusReason`, 200 = ok, ex.: 408 em desconexão). Normalizar no wrapper.
7. **Suspensão:** `suspended: true` + `state: "closed"` + `suspension_reason ∈ {administrative, billing_past_due, billing_ended, billing}`. Em `/connect` volta **HTTP 423** `{"error":"instance suspended","suspension_reason":...}`. `administrative` só é revertida no painel Admin. A doc afirma que "uma suspensão nunca é causada apenas por exceder o limite do plano". Tratar 423 como erro tipado, não como falha transitória.
8. **Pairing code:** `GET /connect/:name` com `number` (DDI+número) devolve `pairingCode` (ex.: `ABCD-1234`) "quando disponível"; a doc não diz se `number` vai na query (é GET). `base64` já vem como data URI.
9. **QR PNG** (`/connect/:name/image`): binário `image/png`; **204** se já conectada. Precisa de `apikey`, então servir via backend, nunca `<img>` direto com a chave.
10. **Logout ≠ delete.** Logout encerra a sessão WhatsApp e mantém a instância (reconecta com `/connect`). Delete é permanente, em duas fases (Core → Manager), aceita nome, ID do Core ou ID legado, e pode dar **404 / 409 (já em andamento) / 502 (Core não confirmou; registro preservado, dá para tentar de novo)**. O wrapper deve tratar 502 com retry e 409 como "em andamento"/idempotente.
11. **Respostas pouco documentadas:** create (só sabemos `id` e `state: "connecting"`), update, logout, delete e fetchInstances (envelope da lista) **não têm exemplo de sucesso**. O exemplo de fetchInstances mostra um objeto isolado. Validar empiricamente antes de tipar rigidamente.
12. **Enterprise only:** campos de proxy (`proxyHost`, `proxyPort` **string**, `proxyProtocol` http/https/socks5, usuário/senha) e `migration` (sessão Baileys `{creds, preKeys}` → resposta `migration: {jid, preKeysImported, connected}`).
13. **Webhook:** `headers` exige https, no máx. 20, nomes únicos (case-insensitive). `base64: true` envia mídias em base64 dentro dos eventos. `groupsIgnore` filtra eventos de grupo antes do envio (não aparecem nem nos logs). [FAQ] Entrega conta como sucesso em qualquer 2xx; logs de webhook da plataforma ficam só 24 h.
14. **Cobrança [FAQ, outra página]:** renovação segue o ciclo da Stripe (sem dia fixo); troca de plano é proporcional, com a diferença cobrada na hora; atraso de pagamento é regularizado pelo portal da Stripe (relacionado a `billing_past_due`). O MCP Histórico é cobrado **por vaga**: desassociar uma instância **não** encerra a cobrança da vaga; o cancelamento vale na próxima renovação. A página não diz se deletar ou fazer logout de uma instância afeta a cobrança do plano principal (**não documentado**).
15. **Chave de API** é por conta (não por instância): um wrapper multi-tenant precisa isolar as instâncias por conta do próprio lado.
