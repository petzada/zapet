# WhatsMiau Cloud — Referência fiel: Mensagens + Chat & Presença (API v2)

Fonte: `dl/wm/messages.txt` e `dl/wm/chat.txt` (texto extraído do HTML da documentação). Os dois arquivos trazem o mesmo dump do site inteiro; só muda a página que aparece primeiro (diff confirmado: idêntico daí em diante). Textos entre aspas e descrições de parâmetros foram copiados literalmente. Quando digo "a doc não informa", é porque o item não aparece em nenhum dos dois arquivos.

---

## 0. Base, autenticação e convenções

- **Base URL:** `https://api.whatsmiau.dev/v2`
- **Auth:** header `apikey: <chave>` em toda requisição. Doc: "Envie a chave no header apikey em cada requisição. Mantenha-a no backend ou em uma variável de ambiente; não a exponha no navegador."
- **`:instance`** no path é o `instanceName` escolhido na criação (ex.: `Marketing01`). "Nas rotas que contêm o parâmetro :name, a API o utiliza para localizar a instância na sua conta. Assim, não é preciso consultar nem informar um ID interno."
- **Content-Type:** `application/json` (todos os exemplos).
- **Compatibilidade Evolution:** "As rotas compatíveis com Evolution API estão identificadas na referência." / "Não presuma que todos os endpoints e comportamentos sejam equivalentes." Nos arquivos baixados, as páginas de Mensagens e de Chat **não trazem selo de compatível por rota**. O único selo que aparece é "Somente Evolution", no evento `call`.
- **Resposta da API x entrega:** "Informa o resultado da chamada. Ao enviar uma mensagem, não confirma que o destinatário a recebeu ou leu. Essa atualização pode chegar depois em messages.update, se o evento estiver habilitado."
- **Modelo de conexão:** "As sessões utilizam o modelo de conexão do WhatsApp Web. Esse modelo é diferente da WhatsApp Business Platform (Cloud API), disponibilizada oficialmente pela Meta."

### Exemplos de resposta e códigos HTTP
**Nenhum endpoint de Mensagens nem de Chat & Presença traz exemplo de resposta JSON nem lista de códigos HTTP.** As abas de exemplo dessas rotas são só `cURL`/`JS`/`JavaScript`. Também conferi o HTML: as 7 abas "Resposta" que existem pertencem a Instâncias e Ligações. Os códigos HTTP documentados no site são todos de outras seções:
- `400`: instanceName inválido em `/instance/create`; JID inválido em `/group/updateParticipant` ("IDs inválidos retornam erro 400").
- `423`: instância suspensa em `/instance/connect/:name`, com corpo `{"error": "instance suspended", "suspension_reason": "administrative"}`.
- `204`: `/instance/connect/:name/image` quando a instância já está conectada.
- `404` / `409` / `502`: em `/instance/delete/:name`.
- `201`: ao iniciar uma ligação.

---

## 1. Destinatário: número, JID, LID, grupo, canal

O que a doc diz, campo a campo:

| Onde | Texto literal |
|---|---|
| `sendText.number` | "Número do destinatário com DDI e DDD, ou JID de canal terminado em @newsletter." |
| `sendMedia.number` / `sendWhatsAppAudio.number` | "Número do destinatário." |
| demais envios | "Número do destinatário (ex: 5511999998888)." |
| `sendPoll.number` | "Número do destinatário, ou JID de canal terminado em @newsletter." |
| `fetchProfilePictureUrl.number` / `syncMessages.number` | "Número do contato (ex: 5511999998888), JID completo (5511...@s.whatsapp.net) ou JID de grupo (120363...@g.us)." |
| `key.remoteJid` (reação/edição) | "JID do chat (ex: 5511...@s.whatsapp.net)." |
| `deleteMessageForEveryone.remoteJid` | "JID do chat (ex: 5511999998888@s.whatsapp.net ou grupo@g.us)." |
| `mentioned` | "Lista de JIDs a mencionar." |
| Ligação `number` | "Número com DDI e DDD ou JID do WhatsApp do destinatário." |
| Criar grupo | "Participantes precisam estar no formato 5511999998888 (com DDI)." |

**FAQ "Identificadores do WhatsApp" (literal):**
- "JID é um identificador de conversa ou participante usado pelo WhatsApp. Um JID de usuário associado ao número costuma terminar em @s.whatsapp.net. LID é outro identificador de usuário, opaco, que termina em @lid; ele não deve ser tratado como um número de telefone."
- "Em mensagens, observe os campos remoteJid e remoteLid. Quando o mapeamento está disponível, remoteJid pode trazer o JID associado ao número e remoteLid manter o identificador LID correspondente."
- "O core consulta o armazenamento local do cliente WhatsApp para tentar mapear o LID ao JID associado ao número. Se o mapeamento ainda não estiver disponível, o evento preserva o LID como identificador e não inventa um número."
- "Um evento posterior pode trazer o JID se o armazenamento aprender esse mapeamento, mas esperar não força uma nova consulta nem garante que ele aparecerá. Use o LID como identificador opaco e confira eventos posteriores da mesma conversa."
- "Não tente converter o LID em telefone nem descarte o identificador. Mantenha o valor completo do LID para correlacionar mensagens e aguarde eventos ou sincronizações posteriores do WhatsApp, que podem atualizar o mapeamento local."

**A doc não informa:**
- Regra do **9º dígito** (BR). Nenhuma menção.
- Se os endpoints de envio aceitam `@lid` ou `@g.us` no campo `number`. Os exemplos de envio usam só o número puro. O `@g.us` aparece explicitamente só em fetchProfilePictureUrl, syncMessages e deleteMessage, mas há parâmetros "em grupos" nos envios (`mentionsEveryOne`, `quoted.key.participant`).
- Formato da resposta de `whatsappNumbers` (ver §3.4).

---

## 2. Mensagens (envio)

### Parâmetros comuns (texto literal, repetido em vários endpoints)
- `delay` (number, Opcional): "Atraso em milissegundos (máx: 110000)." No sendText e no sendSticker o texto é "Atraso em milissegundos antes de enviar (máx: 110000)."
- `quoted` (object, Opcional): "Mensagem a ser respondida (key.id obrigatório; em grupos, informe key.participant com o número de quem enviou a mensagem, senão a citação não é exibida)."
- `mentionsEveryOne` (boolean, Opcional): "Mencionar todos em grupos. O texto precisa conter o literal @all para o destaque aparecer."
- `mentioned` (string[], Opcional): "Lista de JIDs a mencionar."

Quem aceita o quê:

| Endpoint | delay | quoted | mentionsEveryOne | mentioned |
|---|---|---|---|---|
| sendText | sim | sim | sim | sim |
| sendMedia | sim | sim | sim | sim |
| sendWhatsAppAudio | sim | sim | sim | sim |
| sendList | — | — | — | — |
| sendButtons | — | — | — | — |
| sendSticker | sim | sim | sim | sim |
| sendLocation | sim | sim | — | — |
| sendContact | sim | sim | — | — |
| sendPoll | sim | sim | — | — |
| sendPtv | sim | sim | sim | sim |
| sendStatus | — | — | — | — |

---

### 2.1 Enviar Texto
- **POST** `/message/sendText/:instance`
- "Envia uma mensagem de texto simples. Suporta emojis. Para publicar em um canal, use o JID terminado em @newsletter."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| number | string | Obrigatório | Número do destinatário com DDI e DDD, ou JID de canal terminado em @newsletter. |
| text | string | Obrigatório | O texto a ser enviado. |
| question | boolean | Opcional | Em canais, publica o texto como pergunta para seguidores responderem em particular. |
| delay | number | Opcional | Atraso em milissegundos antes de enviar (máx: 110000). |
| linkPreview | boolean | Opcional | Exibe uma prévia do link com título, descrição e imagem obtidos da página. A URL deve estar no texto. Quando aparece no início, é substituída pela prévia, mantendo o restante da mensagem. |
| linkPreviewImage | string | Opcional | Customização do card: imagem (URL http(s) ou base64 puro ou data URI). A imagem é limitada a 5 MiB; enviada em base64, o limite é da requisição inteira (4 MiB), o que dá ~3 MiB de imagem. Ao enviar, o card é montado com os seus valores e a página não é buscada. |
| linkPreviewTitle | string | Opcional | Customização do card: título. Vazio com linkPreviewImage envia um card só com a imagem. |
| linkPreviewDescription | string | Opcional | Customização do card: descrição. |
| linkPreviewLarge | boolean | Opcional | Envia a imagem em tamanho cheio para o card grande (padrão: true). Use false para o card pequeno. Vale para o card automático e o customizado. |
| mentionsEveryOne | boolean | Opcional | Mencionar todos em grupos. O texto precisa conter o literal @all para o destaque aparecer. |
| mentioned | string[] | Opcional | Lista de JIDs a mencionar. |
| quoted | object | Opcional | Mensagem a ser respondida (key.id obrigatório; em grupos, informe key.participant com o número de quem enviou a mensagem, senão a citação não é exibida). |

```bash
curl -X POST https://api.whatsmiau.dev/v2/message/sendText/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "number": "5511999998888",
  "text": "Olá! 👋",
  "delay": 1200
}'
```
Respostas: não documentadas.
Nota: o **limite de 4 MiB por requisição** aparece só aqui, mas vale para "a requisição inteira".

---

### 2.2 Enviar Mídia (imagem, vídeo, documento)
- **POST** `/message/sendMedia/:instance`
- "Envia imagens, vídeos ou documentos via URL pública."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| number | string | Obrigatório | Número do destinatário. |
| mediatype | string | Obrigatório | "image", "video" ou "document". |
| media | string | Obrigatório | URL pública do arquivo. |
| caption | string | Opcional | Legenda da mídia. |
| fileName | string | Opcional | Nome do arquivo (para documentos). |
| mimetype | string | Opcional | MIME type do arquivo. |
| delay | number | Opcional | Atraso em milissegundos (máx: 110000). |
| quoted | object | Opcional | (texto comum, ver acima) |
| mentionsEveryOne | boolean | Opcional | (texto comum) |
| mentioned | string[] | Opcional | Lista de JIDs a mencionar. |

```bash
curl -X POST https://api.whatsmiau.dev/v2/message/sendMedia/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "number": "5511999998888",
  "mediatype": "image",
  "media": "https://example.com/image.png",
  "caption": "Confira!"
}'
```
Respostas: não documentadas.

**A doc não informa:**
- Tamanho máximo da mídia e formatos aceitos por tipo.
- Se `media` aceita base64 (a doc diz só "URL pública do arquivo").
- `mediatype: "audio"`: áudio vai por endpoint próprio.

O cabeçalho da seção diz "Envie mensagens de texto, imagens, vídeos, áudios e documentos para qualquer número do WhatsApp."

---

### 2.3 Enviar Áudio (PTT)
- **POST** `/message/sendWhatsAppAudio/:instance`
- "Envia um arquivo de áudio como se fosse gravado na hora (Push-To-Talk)."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| number | string | Obrigatório | Número do destinatário. |
| audio | string | Obrigatório | URL pública do arquivo MP3/OGG. |
| delay | number | Opcional | Atraso em milissegundos (máx: 110000). |
| encoding | boolean | Opcional | Re-encodar o áudio antes de enviar. |
| quoted | object | Opcional | (texto comum) |
| mentionsEveryOne | boolean | Opcional | (texto comum) |
| mentioned | string[] | Opcional | Lista de JIDs a mencionar. |

```bash
curl -X POST https://api.whatsmiau.dev/v2/message/sendWhatsAppAudio/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "number": "5511999998888",
  "audio": "https://example.com/voice.mp3"
}'
```
Respostas: não documentadas. Formatos aceitos: "MP3/OGG". Limite de tamanho e de duração: não documentados.

---

### 2.4 Enviar Lista
- **POST** `/message/sendList/:instance`
- "Envia uma mensagem interativa com lista de opções para o usuário selecionar. Ideal para menus, catálogos e formulários simples."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| number | string | Obrigatório | Número do destinatário (ex: 5511999998888). |
| title | string | Opcional | Título da mensagem. |
| description | string | Obrigatório | Descrição/corpo da mensagem. |
| buttonText | string | Opcional | Texto do botão que abre a lista. |
| footerText | string | Opcional | Texto do rodapé. |
| sections | array | Obrigatório | Seções da lista, cada uma com title e rows[]. |
| sections[].title | string | Opcional | Título da seção. |
| sections[].rows[].title | string | Obrigatório | Título da opção. |
| sections[].rows[].description | string | Opcional | Descrição da opção. |
| sections[].rows[].rowId | string | Obrigatório | ID único da opção (retornado no webhook). |

```bash
curl -X POST https://api.whatsmiau.dev/v2/message/sendList/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "number": "5511999998888",
  "title": "Nossos Planos",
  "description": "Escolha o plano ideal para você:",
  "buttonText": "Ver opções",
  "footerText": "Whatsmiau Cloud",
  "sections": [
    {
      "title": "Planos",
      "rows": [
        { "title": "Starter", "description": "R$ 30/mês - 1 instância", "rowId": "plan_starter" },
        { "title": "Pro", "description": "R$ 90/mês - 5 instâncias", "rowId": "plan_pro" },
        { "title": "Enterprise", "description": "R$ 200/mês - 15 instâncias", "rowId": "plan_enterprise" }
      ]
    }
  ]
}'
```
Respostas: não documentadas.
- Limites de quantidade de seções/linhas: não documentados.
- A resposta do usuário chega no webhook como `listResponseMessage`: "Resposta de lista com title e singleSelectReply.selectedRowId."
- Nota de nomenclatura: aqui o rodapé é `footerText`; em sendButtons é `footer`.

---

### 2.5 Enviar Botões
- **POST** `/message/sendButtons/:instance`
- "Envia uma mensagem com botões interativos de resposta rápida, URL (abre o link ao tocar) ou PIX. Use apenas um tipo de botão por mensagem."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| number | string | Obrigatório | Número do destinatário (ex: 5511999998888). |
| title | string | Opcional | Título da mensagem. |
| description | string | Obrigatório | Corpo da mensagem. |
| footer | string | Opcional | Texto do rodapé. |
| buttons | array | Obrigatório | Lista de botões (máximo 3). |
| buttons[].type | string | Obrigatório | "reply" para resposta rápida, "url" para abrir um link ou "pix" para pagamento. Use o mesmo tipo em todos os botões da mensagem. |
| buttons[].displayText | string | Obrigatório | Texto exibido no botão. |
| buttons[].id | string | Opcional | ID do botão (retornado no webhook ao clicar). Usado com type "reply". |
| buttons[].url | string | Opcional | URL absoluta http(s) aberta ao tocar no botão. Obrigatória quando type é "url". |
| buttons[].currency | string | Opcional | Moeda do PIX (ex: "BRL"). Obrigatório quando type é "pix". |
| buttons[].name | string | Opcional | Nome do recebedor PIX. Obrigatório quando type é "pix". |
| buttons[].keyType | string | Opcional | Tipo da chave PIX: "email", "cpf", "cnpj", "phone" ou "random". Obrigatório quando type é "pix". |
| buttons[].key | string | Opcional | Chave PIX do recebedor. Obrigatório quando type é "pix". |

```bash
# botão URL
curl -X POST https://api.whatsmiau.dev/v2/message/sendButtons/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "number": "5511999998888",
  "title": "Acesse nosso site",
  "description": "Toque no botão abaixo para abrir a página.",
  "buttons": [
    { "type": "url", "displayText": "Abrir site", "url": "https://example.com" }
  ]
}'

# botões reply
curl -X POST https://api.whatsmiau.dev/v2/message/sendButtons/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "number": "5511999998888",
  "title": "Confirmar Pedido",
  "description": "Deseja confirmar o pedido #1234?",
  "footer": "Whatsmiau Cloud",
  "buttons": [
    { "type": "reply", "displayText": "Sim, confirmar", "id": "confirm_yes" },
    { "type": "reply", "displayText": "Não, cancelar", "id": "confirm_no" }
  ]
}'
```
Respostas: não documentadas.
- **Máximo 3 botões, todos do mesmo tipo.**
- A doc não traz exemplo de PIX nem dá o nome do campo/evento do clique no webhook. Diz apenas "retornado no webhook ao clicar". O `messages.upsert` lista `listResponseMessage`, mas não lista um tipo de resposta de botão.

---

### 2.6 Enviar Figurinha (sticker)
- **POST** `/message/sendSticker/:instance`
- "Envia uma figurinha (sticker) a partir de uma URL pública. O arquivo precisa estar em formato WebP para uso direto; outros formatos podem ser convertidos automaticamente."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| number | string | Obrigatório | Número do destinatário (ex: 5511999998888). |
| sticker | string | Obrigatório | URL pública do arquivo WebP. |
| delay | number | Opcional | Atraso em milissegundos antes de enviar (máx: 110000). |
| notConvertSticker | boolean | Opcional | Se true, não tenta converter o arquivo antes de enviar. |
| quoted | object | Opcional | (texto comum) |
| mentionsEveryOne | boolean | Opcional | (texto comum) |
| mentioned | string[] | Opcional | Lista de JIDs a mencionar. |

```bash
curl -X POST https://api.whatsmiau.dev/v2/message/sendSticker/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "number": "5511999998888",
  "sticker": "https://example.com/sticker.webp"
}'
```
Respostas: não documentadas.

---

### 2.7 Enviar Localização
- **POST** `/message/sendLocation/:instance`
- "Envia um pin de localização geográfica. Funciona com coordenadas em graus decimais."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| number | string | Obrigatório | Número do destinatário (ex: 5511999998888). |
| latitude | number | Obrigatório | Latitude em graus decimais (ex: -23.55052). |
| longitude | number | Obrigatório | Longitude em graus decimais (ex: -46.633308). |
| name | string | Opcional | Nome/rótulo do local (ex: "Av. Paulista, 1000"). |
| address | string | Opcional | Endereço textual complementar. |
| delay | number | Opcional | Atraso em milissegundos (máx: 110000). |
| quoted | object | Opcional | (texto comum) |

```bash
curl -X POST https://api.whatsmiau.dev/v2/message/sendLocation/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "number": "5511999998888",
  "latitude": -23.55052,
  "longitude": -46.633308,
  "name": "MASP",
  "address": "Av. Paulista, 1578"
}'
```
Respostas: não documentadas.

---

### 2.8 Enviar Contato (vCard)
- **POST** `/message/sendContact/:instance`
- "Envia um ou mais cartões de contato (vCard). Para múltiplos contatos, envie um único array — o WhatsApp agrupa automaticamente."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| number | string | Obrigatório | Número do destinatário (ex: 5511999998888). |
| contact | array | Obrigatório | Lista de contatos a enviar. |
| contact[].fullName | string | Obrigatório | Nome completo do contato. |
| contact[].phoneNumber | string | Obrigatório | Número de telefone do contato. |
| contact[].wuid | string | Opcional | WhatsApp UID do contato (se souber). |
| contact[].organization | string | Opcional | Organização/empresa. |
| contact[].email | string | Opcional | E-mail do contato. |
| contact[].url | string | Opcional | Website do contato. |
| delay | number | Opcional | Atraso em milissegundos (máx: 110000). |
| quoted | object | Opcional | (texto comum) |

```bash
curl -X POST https://api.whatsmiau.dev/v2/message/sendContact/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "number": "5511999998888",
  "contact": [
    {
      "fullName": "Ivo Silva",
      "phoneNumber": "5511999997777",
      "organization": "Verboo",
      "email": "ivo@verboo.com.br"
    }
  ]
}'
```
Respostas: não documentadas.

---

### 2.9 Enviar Enquete
- **POST** `/message/sendPoll/:instance`
- "Cria uma enquete para o destinatário votar. Em canais, use um JID terminado em @newsletter. O voto chega via webhook como evento pollUpdateMessage."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| number | string | Obrigatório | Número do destinatário, ou JID de canal terminado em @newsletter. |
| name | string | Obrigatório | Pergunta da enquete. |
| values | string[] | Obrigatório | Opções de resposta (mínimo 2, máximo 12). |
| selectableCount | number | Opcional | Quantas opções o usuário pode escolher. 0 = apenas 1 voto (padrão). Use 1..N para múltipla escolha. |
| correctAnswer | string | Opcional | Em canais, marca a enquete como quiz. O valor deve ser uma das opções em values. |
| delay | number | Opcional | Atraso em milissegundos (máx: 110000). |
| quoted | object | Opcional | (texto comum) |

```bash
curl -X POST https://api.whatsmiau.dev/v2/message/sendPoll/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "number": "5511999998888",
  "name": "Qual o melhor horário?",
  "values": ["Manhã", "Tarde", "Noite"],
  "selectableCount": 1
}'
```
Respostas: não documentadas.
- **Opções: mínimo 2, máximo 12.**
- O "evento pollUpdateMessage" citado aqui **não aparece** na lista de eventos de webhook da própria doc.

---

### 2.10 Enviar Vídeo Redondo (PTV)
- **POST** `/message/sendPtv/:instance`
- "Envia uma mensagem de vídeo circular curto (Push-To-Video), similar ao áudio PTT mas com vídeo. Use arquivos curtos (<= 60s) em MP4."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| number | string | Obrigatório | Número do destinatário (ex: 5511999998888). |
| video | string | Obrigatório | URL pública do arquivo MP4. |
| delay | number | Opcional | Atraso em milissegundos (máx: 110000). |
| quoted | object | Opcional | (texto comum) |
| mentionsEveryOne | boolean | Opcional | (texto comum) |
| mentioned | string[] | Opcional | Lista de JIDs a mencionar. |

```bash
curl -X POST https://api.whatsmiau.dev/v2/message/sendPtv/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "number": "5511999998888",
  "video": "https://example.com/short.mp4"
}'
```
Respostas: não documentadas. Limite documentado: "<= 60s" em MP4.

---

### 2.11 Enviar Status (stories)
- **POST** `/message/sendStatus/:instance`
- "Publica um status (broadcast) visível para todos os contatos ou apenas para uma lista específica. Suporta texto, imagem, áudio e vídeo."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| type | string | Obrigatório | "text", "image", "audio" ou "video". |
| content | string | Obrigatório | Texto do status OU URL pública do arquivo de mídia. |
| caption | string | Opcional | Legenda (apenas para imagem/vídeo). |
| backgroundColor | string | Opcional | Cor de fundo em HEX para status de texto (ex: "#FF5733"). |
| font | number | Opcional | Índice da fonte para texto (0-5). |
| allContacts | boolean | Opcional | Se true, envia para todos os contatos. |
| statusJidList | string[] | Opcional | Lista de JIDs específicos que vão ver o status (ignorado se allContacts=true). |

```bash
curl -X POST https://api.whatsmiau.dev/v2/message/sendStatus/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "type": "text",
  "content": "Estamos com desconto hoje! 🎉",
  "backgroundColor": "#FF5733",
  "font": 2,
  "allContacts": true
}'

curl -X POST https://api.whatsmiau.dev/v2/message/sendStatus/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "type": "image",
  "content": "https://example.com/promo.jpg",
  "caption": "Promoção relâmpago!",
  "statusJidList": ["5511999998888@s.whatsapp.net"]
}'
```
Respostas: não documentadas.

---

### 2.12 Tipos **sem** endpoint na documentação
- **Encaminhar (forward):** não existe.
- **Menção:** não há endpoint próprio. Usa-se `mentioned` (lista de JIDs) e/ou `mentionsEveryOne` com `@all` no texto, nos envios marcados na tabela de parâmetros comuns.
- **Resposta/citação:** via `quoted` (não há endpoint próprio).
- **Envio de mídia por base64 ou upload multipart:** não documentado. Só "URL pública". A exceção é `linkPreviewImage`, que aceita base64.
- **Template, carrossel, catálogo/produto, evento:** não documentados.

---

## 3. Chat & Presença

### 3.1 Enviar Reação
- **POST** `/message/sendReaction/:instance` (path em `/message`, mas a doc lista a rota em Chat & Presença)
- "Reage a uma mensagem específica com um emoji."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| reaction | string | Obrigatório | Emoji da reação (ex: 👍, ❤️). String de 1 caractere. |
| key | object | Obrigatório | Chave da mensagem alvo. |
| key.remoteJid | string | Obrigatório | JID do chat (ex: 5511...@s.whatsapp.net). |
| key.id | string | Obrigatório | ID da mensagem alvo. |
| key.fromMe | boolean | Obrigatório | Se a mensagem foi enviada por você. |

```bash
curl -X POST https://api.whatsmiau.dev/v2/message/sendReaction/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "reaction": "👍",
  "key": {
    "remoteJid": "5511999998888@s.whatsapp.net",
    "id": "3EB0XXXXXXXX",
    "fromMe": false
  }
}'
```
Respostas: não documentadas.
- A doc não diz como remover uma reação (ex.: string vazia).
- A doc não traz `key.participant` para grupos.

### 3.2 Enviar Presença (digitando / gravando / online)
- **POST** `/chat/sendPresence/:instance`
- "Simula o status de presença (digitando, gravando áudio, online) em um chat."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| number | string | Obrigatório | Número do chat alvo (ex: 5511999998888). |
| presence | string | Obrigatório | "composing" (digitando) ou "available" (online). |
| type | string | Opcional | "text" ou "audio". Define o tipo de presença. |
| delay | number | Opcional | Duração em milissegundos (máx: 110000). |

```bash
curl -X POST https://api.whatsmiau.dev/v2/chat/sendPresence/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "number": "5511999998888",
  "presence": "composing",
  "type": "text",
  "delay": 3000
}'
```
Respostas: não documentadas.
- "Gravando áudio" não é um valor de `presence`. Ele é `presence: "composing"` combinado com `type: "audio"`, conforme a descrição.
- Valores como `paused`, `recording` e `unavailable` não são documentados.
- A doc não diz se a chamada bloqueia durante o `delay`.

### 3.3 Marcar como Lido
- **POST** `/chat/markMessageAsRead/:instance`
- "Marca mensagens específicas como lidas."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| readMessages | object[] | Obrigatório | Array de mensagens a marcar como lidas. |
| readMessages[].remoteJid | string | Obrigatório | JID do chat (ex: 5511...@s.whatsapp.net). |
| readMessages[].id | string | Obrigatório | ID da mensagem. |
| readMessages[].sender | string | Opcional | JID do remetente (obrigatório em grupos). |

```bash
curl -X POST https://api.whatsmiau.dev/v2/chat/markMessageAsRead/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "readMessages": [
    {
      "remoteJid": "5511999998888@s.whatsapp.net",
      "id": "3EB0XXXXXXXX"
    }
  ]
}'
```
Respostas: não documentadas.
- Alternativa automática: na instância, `readMessages: true`, descrito como "Marca automaticamente as mensagens como lidas." Fica em `/instance/create` e `PUT /instance/update/:name`.
- Não existe "marcar chat inteiro como lido/não lido" nem arquivar.

### 3.4 Verificar Número
- **POST** `/chat/whatsappNumbers/:instance`
- "Verifica se um número está registrado no WhatsApp."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| numbers | string[] | Obrigatório | Lista de números para verificar. |

```bash
curl -X POST https://api.whatsmiau.dev/v2/chat/whatsappNumbers/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "numbers": ["5511999998888"]
}'
```
[Prova real, 30/12/2026] A resposta é `{ "response": "<JSON em texto>" }`, com `exists` por número.

Respostas: **não documentadas**. A doc não mostra o formato do retorno (exists/jid/lid), o tratamento do 9º dígito nem o limite de números por chamada.

### 3.5 Editar Mensagem *(marcado "novo" no menu)*
- **POST** `/chat/updateMessage/:instance`
- "Edita o texto de uma mensagem enviada por você."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| number | string | Obrigatório | Número do chat alvo (ex: 5511999998888). |
| text | string | Obrigatório | Novo texto da mensagem. |
| key | object | Obrigatório | Chave da mensagem original a ser editada. |
| key.remoteJid | string | Obrigatório | JID do chat (ex: 5511...@s.whatsapp.net). |
| key.id | string | Obrigatório | ID da mensagem original. |
| key.fromMe | boolean | Obrigatório | Se a mensagem foi enviada por você. |

```bash
curl -X POST https://api.whatsmiau.dev/v2/chat/updateMessage/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "number": "5511999998888",
  "text": "Mensagem editada",
  "key": {
    "remoteJid": "5511999998888@s.whatsapp.net",
    "id": "3EB0XXXXXXXX",
    "fromMe": true
  }
}'
```
Respostas: não documentadas.
- A doc não fala em janela de tempo para editar nem em edição de legenda de mídia.
- Edições recebidas chegam pelo evento `messages.edited` (§5).

### 3.6 Buscar Foto de Perfil *(marcado "novo")*
- **POST** `/chat/fetchProfilePictureUrl/:instance`
- "Retorna a URL da foto de perfil em resolução cheia de um número, contato ou grupo. Retorna profilePictureUrl como null quando o alvo não tem foto ou a escondeu."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| number | string | Obrigatório | Número do contato (ex: 5511999998888), JID completo (5511...@s.whatsapp.net) ou JID de grupo (120363...@g.us). |

```bash
curl -X POST https://api.whatsmiau.dev/v2/chat/fetchProfilePictureUrl/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "number": "5511999998888"
}'
```
Resposta: não há exemplo JSON. A descrição cita o campo `profilePictureUrl` (pode ser `null`).

### 3.7 Deletar Mensagem (apagar para todos)
- **DELETE** `/chat/deleteMessageForEveryone/:instance` (DELETE **com corpo JSON**)
- "Revoga (apaga para todos) uma mensagem enviada ou recebida em um chat individual ou grupo."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| id | string | Obrigatório | ID da mensagem a ser deletada. |
| remoteJid | string | Obrigatório | JID do chat (ex: 5511999998888@s.whatsapp.net ou grupo@g.us). |
| fromMe | boolean | Obrigatório | Se a mensagem foi enviada por você (true) ou recebida (false). |
| participant | string | Opcional | JID do remetente original. Obrigatório ao deletar mensagem de outro participante em grupos. |

```bash
curl -X DELETE https://api.whatsmiau.dev/v2/chat/deleteMessageForEveryone/Marketing01 \
  -H "apikey: SUA_CHAVE" \
  -H "Content-Type: application/json" \
  -d '{
  "id": "3EB0XXXXXXXX",
  "remoteJid": "5511999998888@s.whatsapp.net",
  "fromMe": true
}'

# grupo
curl -X DELETE https://api.whatsmiau.dev/v2/chat/deleteMessageForEveryone/Marketing01 \
  -H "apikey: SUA_CHAVE" \
  -H "Content-Type: application/json" \
  -d '{
  "id": "3EB0XXXXXXXX",
  "remoteJid": "120363XXXXX@g.us",
  "fromMe": false,
  "participant": "5511999998888"
}'
```
Respostas: não documentadas.
- No exemplo de grupo, `participant` vai como número puro, embora a descrição diga "JID".
- "Apagar só para mim" não é documentado.

### 3.8 Sincronizar Mensagens do Chat *(marcado "novo")*
- **POST** `/chat/syncMessages/:instance`
- "Solicita o histórico de mensagens de um chat diretamente do dispositivo principal do usuário. Requer que a conta do WhatsApp (número) esteja com uma sessão autenticada e conectada aos servidores no dispositivo primário. A busca é retroativa a partir da mensagem âncora informada (`id`), que é obrigatória. O limite máximo por requisição é de 500 mensagens."

| Nome | Tipo | Obrig. | Descrição |
|---|---|---|---|
| number | string | Obrigatório | Número do contato (ex: 5511999998888), JID completo (5511...@s.whatsapp.net) ou JID de grupo (120363...@g.us). |
| id | string | Obrigatório | ID de uma mensagem conhecida do chat (de um webhook anterior). Define a âncora: retorna as mensagens anteriores a ela. |
| count | number | Opcional | Quantidade de mensagens por página. Padrão: 50. |
| since | string | Opcional | Data limite (YYYY-MM-DD ou RFC3339). Pagina o histórico até atingir essa data. |
| fromMe | boolean | Opcional | Se a mensagem âncora foi enviada por você (true) ou recebida (false). Recomenda-se enviar para maior confiabilidade na localização da âncora pelo celular. |

```bash
curl -X POST https://api.whatsmiau.dev/v2/chat/syncMessages/Marketing01 \
  -H "apikey: KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "number": "5511999998888@s.whatsapp.net",
  "id": "3EB0XXXXXXXX",
  "fromMe": true,
  "count": 50
}'
```
Respostas: **não documentadas**. A doc não diz se as mensagens voltam na resposta HTTP ou chegam por webhook (por exemplo, `messages.set`).
Nota literal: "Uso recomendado: esta rota recupera o histórico de mensagens por chat. Recomendamos que esta rota não seja utilizada para extração em massa de histórico."
Limites: máximo 500 por requisição; padrão 50.

---

## 4. Configurações de instância que afetam mensagens/chat

Literal, de `/instance/create` e `PUT /instance/update/:name`:
- `alwaysOnline` (boolean): "Mantém a conta sempre online no WhatsApp."
- `readMessages` (boolean): "Marca automaticamente as mensagens como lidas."
- `syncFullHistory` (boolean, só na criação): "Sincroniza o histórico completo do WhatsApp ao conectar." O update avisa: "'syncFullHistory' não é alterável por este endpoint."
- `saveMedia` (boolean): "Se false, a mídia recebida não é armazenada (o webhook fica sem mediaUrl). Default: true (armazena)."
- `groupsIgnore` (boolean): "Ignora eventos de grupos no webhook."
- `rejectCall` / `msgCall`: rejeitar chamadas e mandar mensagem automática.
- `webhook.base64` (boolean): "Se true, mídias nos eventos vêm codificadas em base64." Em `/webhook/set` o texto é "Se true, codifica o payload em base64."
- `webhook.events` (string[]): "Lista de eventos para filtrar. Se omitida, nenhum evento é entregue".
- `webhook.url`: "URL HTTPS pública que receberá os eventos. Bloqueado: localhost, IPs privados e redes internas (proteção SSRF)."
- `webhook.headers`: "Headers HTTP enviados junto com cada evento (ex: Authorization). Aceita até 20, nomes únicos ignorando maiúsculas, e exige URL https."

---

## 5. Webhooks relevantes para mensagens (literal, resumido aos campos)

Envelope: `{ event, instance, data, date_time (ISO 8601), sender, server_url }`.

- **`messages.upsert`**: "Disparado quando uma nova mensagem é recebida ou enviada."
  - Campos: `key{remoteJid, fromMe, id, participant?}`, `pushName`, `status` ("sent" ou "received"), `message{conversation | imageMessage | videoMessage | audioMessage | documentMessage | reactionMessage | contactMessage | listResponseMessage}`, `mediaUrl?` ("URL pública da mídia (imagem, áudio, vídeo, documento) após upload no storage."), `messageType`, `messageTimestamp` (segundos), `instanceId`, `recovered?`, `contextInfo{stanzaId, participant, quotedMessage, mentionedJid[], expiration}`.
  - Nos exemplos, `mediaUrl` aparece **dentro de `message`**, por exemplo `"mediaUrl": "https://storage.whatsmiau.io/media/3EB04B3C2E86.jpg"`.
  - O exemplo de texto traz ainda `"source": "android"`, que não está na tabela de campos.
- **`messages.update`**: "Disparado quando o status de entrega de uma mensagem muda. Ocorre quando a mensagem é entregue no dispositivo do destinatário ( DELIVERY_ACK) ou quando é lida ( READ)."
  - Campos: `messageId`, `keyId`, `remoteJid`, `fromMe`, `participant`, `status: "DELIVERY_ACK" | "READ"`, `instanceId`.
  - Exemplo:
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
    Igual com `"status": "READ"`.
- **`messages.edited`**: "Mensagens editadas são entregues exclusivamente por este evento; inclua-o na configuração do webhook para recebê-las."
  - Campos: `key`, `editedMessage`, `messageType`, `pushName`, `status`, `messageTimestamp`, `source` ("Sempre \"whatsapp\""), `instanceId`.
- **`messages.delete`**: revoke.
  - Campos: `id`, `remoteJid`, `fromMe`, `participant`, `status: "DELETED"`, `instanceId`.
- **`messages.undecryptable`**: "Traz apenas metadados, nunca o conteúdo. É enviado uma vez por mensagem. A instância pede automaticamente uma nova cópia da mensagem; se ela chegar, é entregue por messages.upsert com o mesmo id e recovered: true."
  - Campos: `key{..., addressingMode}`, `isUnavailable`, `unavailableType?`, `decryptFailMode?`.
- **`messages.set`**: lotes do histórico ao conectar. Exige `syncFullHistory: true` na criação **e** o evento na lista. Campos extras do envelope: `isLatest`, `progress` (0–100).
- **`contacts.upsert`**: array de `{remoteJid, remoteLid, pushName, profilePicUrl, instanceId}`. "Gatilhos: Mudança de push name, nome comercial (WhatsApp Business), foto de perfil, criação/atualização de grupo, sincronização de histórico de contatos."
- **`connection.update`**: `state "open" | "close"`, `statusReason` ("200 = sucesso, outros = erro"), `wuid`, `profileName`, `profilePictureUrl`.
- Entrega do webhook: considerada bem-sucedida com 2xx. Logs ficam no painel por até 24 h. A doc **não descreve retry/reenvio**. Diz apenas que "A atualização só busca os logs mais recentes; ela não reenvia nenhuma entrega".

---

## Pontos que importam para um wrapper

1. **Existe falha assíncrona?**
   - A resposta HTTP do envio "não confirma que o destinatário a recebeu ou leu". Depois só vêm `DELIVERY_ACK` e `READ` em `messages.update`.
   - A doc **não documenta** status de erro/falha (ERROR, PENDING, SERVER_ACK) nem evento de falha de envio.
   - Também **não documenta o corpo da resposta de nenhum envio**: nem se devolve `key.id`, nem códigos de erro.
   - Para o wrapper: tratar a resposta do envio como opaca no início, logar tudo e descobrir empiricamente onde vem o ID da mensagem (provavelmente `key.id`, no padrão Evolution, mas **não confirmado**).
2. **Como saber entregue/lido?**
   - Assinar `messages.update` em `webhook.events` (se omitido, "nenhum evento é entregue").
   - Status possíveis: `DELIVERY_ACK` | `READ`.
   - Correlacionar por `keyId`/`messageId` + `remoteJid`.
   - Mensagens enviadas também aparecem em `messages.upsert` com `status: "sent"` e `fromMe: true`.
3. **Há listagem de chats/mensagens/contatos?**
   - **Não**. Não há `findChats`, `findMessages` nem `findContacts` na API REST.
   - O que existe:
     - `POST /chat/syncMessages`: retroativo por chat, exige um ID-âncora vindo de webhook, máximo 500 por requisição, "não utilizada para extração em massa". O formato do retorno não é documentado.
     - `messages.set` / `contacts.upsert` via webhook, com `syncFullHistory` na criação.
     - O "MCP Histórico" (opcional e pago), que lista conversas, mensagens e contatos, mas só **a partir da ativação**.
   - Conclusão: o wrapper precisa persistir as mensagens localmente a partir dos webhooks.
4. **Há download de mídia?**
   - **Não há endpoint de download/getBase64.**
   - A mídia recebida chega como `mediaUrl` (storage da plataforma) no `messages.upsert`, desde que `saveMedia` não seja `false`. Com `webhook.base64: true`, a mídia vem em base64 no evento.
   - A doc não informa por quanto tempo a URL fica válida. O MCP Histórico avisa que links de mídia "podem ficar disponíveis por menos tempo que o período de retenção". Para o wrapper: baixar e guardar a mídia na hora de receber.
5. **Há delay/typing?**
   - Sim. `delay` em ms (máx. 110000) em quase todos os envios. Não existe em sendList, sendButtons e sendStatus.
   - `POST /chat/sendPresence` com `presence: "composing"|"available"`, `type: "text"|"audio"` e `delay` (máx. 110000).
   - A doc não diz se o `delay` do envio já simula "digitando" nem se a chamada HTTP bloqueia durante ele. Atenção a timeouts do cliente HTTP com delays longos.
6. **Destinatário**
   - Número com DDI+DDD (ex.: `5511999998888`) nos envios. `@newsletter` vale em sendText e sendPoll.
   - JIDs `@s.whatsapp.net`/`@g.us` aparecem em reação, leitura, edição, exclusão, foto e sync.
   - **9º dígito: sem orientação.** O formato da resposta de `whatsappNumbers` também não é documentado. Para o wrapper: normalizar no lado do cliente e validar com `whatsappNumbers` empiricamente.
   - **LID (`@lid`)** é opaco. Nunca converter em telefone. Guardar `remoteJid` e `remoteLid`.
7. **Grupos**
   - `quoted.key.participant` é necessário para a citação aparecer.
   - Em markAsRead, `sender` é obrigatório em grupos.
   - Na exclusão, `participant` é obrigatório para mensagem de outro membro.
   - Menção a todos: `mentionsEveryOne` + literal `@all` no texto.
8. **Interativos**
   - Botões: máximo 3, todos do mesmo tipo (`reply` | `url` | `pix`).
   - Lista: limites não documentados.
   - Enquete: 2 a 12 opções. O voto chega como `pollUpdateMessage`, evento **ausente** da lista de eventos.
   - O nome do evento/campo do clique em botão não é documentado. Só `listResponseMessage` aparece.
9. **Limites**
   - Requisição inteira: 4 MiB. Por isso, prefira URL pública para mídia.
   - Imagem do link preview: 5 MiB.
   - PTV: <= 60 s em MP4.
   - Sticker: WebP (com conversão automática, desligável via `notConvertSticker`).
   - Áudio: MP3/OGG.
   - Fontes de status: 0–5.
   - Tamanho máximo de mídia em sendMedia: **não documentado**.
10. **Inexistentes na doc**
    - Encaminhar (forward).
    - Apagar só para mim.
    - Arquivar, fixar, silenciar chat.
    - Bloquear contato.
    - Atualizar o próprio perfil (nome, foto, recado).
    - Buscar status/"about" de contato.
    - Rate limit / HTTP 429.
    - Retry de webhook.
    - Idempotência de envio.
11. **Quirks HTTP**
    - `deleteMessageForEveryone` é **DELETE com corpo JSON**: alguns clientes HTTP descartam o corpo em DELETE.
    - `sendReaction` fica em `/message/...`, enquanto as demais operações de chat ficam em `/chat/...`.
    - O rodapé se chama `footerText` (lista) e `footer` (botões).
