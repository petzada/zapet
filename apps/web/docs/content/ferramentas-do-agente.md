---
title: Ferramentas do agente
description: 'O que o agente consegue fazer além de conversar, em cada plano: base de conhecimento, transbordo, consulta ao seu sistema, Google Agenda, leads e etiquetas.'
---

Ferramentas são o que o agente pode fazer além de escrever: consultar a base de conhecimento, chamar uma pessoa, perguntar ao seu sistema, marcar horário. O agente **pede** a ferramenta, e o Zapet **decide**: confere o plano, a configuração e os limites antes de cada uso. Uma ferramenta que o plano não libera nunca chega ao agente.

Ligue as ferramentas no campo `tools` do [agente](/agentes) e configure as que precisam de dados seus nas rotas abaixo.

## Por plano

| `tools` | O que faz | Plano |
| --- | --- | --- |
| `knowledge_base` | Consulta os textos que você ensinou | Agentes 1+ |
| `handoff` | Passa a conversa para uma pessoa da equipe | Agentes 1+ |
| `customer_api` | Pergunta ao seu sistema (pedido, boleto, saldo) | Agentes 3+ |
| `google_calendar` | Consulta horários livres e marca na Google Agenda | Agentes 3+ |
| `save_lead` | Salva nome, e-mail, interesse e notas do contato | Agentes 3+ |
| `labels` | Põe e tira etiquetas da conversa, de uma lista sua | Agentes 3+ |

No Agentes 1, ligar uma ferramenta de integração responde [`plan_upgrade_required`]({{errors}}/plan_upgrade_required), com o plano que libera no `hint`. Se a conta desce de plano, as ferramentas que saíram do plano param de ser oferecidas ao agente na hora.

## Base de conhecimento

É o que o agente consulta para responder: preços, horários, políticas, perguntas frequentes. Mande texto colado em `text` ou um arquivo `.txt`, `.md` ou `.csv` (UTF-8, em base64) em `file`, um dos dois.

```bash
curl -X POST "{{api}}/v1/agents/$AGENT_ID/knowledge" \
  -H "Authorization: Bearer $ZAPET_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"title": "Horários e entregas", "text": "Abrimos de segunda a sábado, das 8h às 19h. Entregamos em todo o centro em até 2 horas."}'
```

```json
{
  "id": "kdoc_5Hq2LmN8pR4tVx7ZcB1sWd",
  "agent_id": "agt_2Qw8LrT5xP1nVk7ZcM3sYb",
  "title": "Horários e entregas",
  "source": "text",
  "filename": null,
  "characters": 96,
  "created_at": "2026-12-12T10:00:00Z"
}
```

- Limites: até 100.000 caracteres por documento, 500.000 por agente e 50 documentos.
- PDF ou planilha: copie o texto e mande em `text`.
- `GET .../knowledge` lista os documentos (sem o texto) e `DELETE .../knowledge/{document_id}` remove um. Vale a partir da próxima mensagem.
- A base de um agente nunca aparece para outro agente nem para outra conta.

## Transbordo

Com `handoff` ligado, o agente passa a conversa para uma pessoa quando não sabe responder ou quando as instruções mandam (ex.: "reclamação, passe para uma pessoa"). Ele avisa o contato e pausa naquela conversa. O transbordo também acontece sozinho quando você responde pelo WhatsApp do celular: veja [como o agente se comporta](/agentes#como-o-agente-se-comporta).

## Chamar o seu sistema

Com `customer_api`, o agente pergunta ao seu sistema o que só ele sabe: a situação de um pedido, a segunda via de um boleto, o saldo. Configure a URL e o formato da resposta:

```bash
curl -X PUT "{{api}}/v1/agents/$AGENT_ID/integrations/customer_api" \
  -H "Authorization: Bearer $ZAPET_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://api.exemplo.com.br/zapet/pedidos",
    "description": "Situação do pedido pelo número do pedido ou pelo telefone do cliente.",
    "auth_token": "token-do-seu-sistema",
    "response_schema": {
      "type": "object",
      "required": ["status"],
      "properties": {"status": {"type": "string"}, "previsao": {"type": "string"}}
    }
  }'
```

Quando o agente precisa do dado, o Zapet faz um `POST` na sua URL:

```jsonc
{
  "agent_id": "agt_2Qw8LrT5xP1nVk7ZcM3sYb",
  "chat_id": "chat_7Hq2Zt9LmX4cVb8NrK3sWd",
  "phone": "+5511999990000",
  "query": "situação do pedido 123"
}
```

- O `auth_token` vai no header `Authorization: Bearer ...`, fica guardado cifrado e nunca volta nas respostas da API (só `auth_token_set: true`). Omitido numa troca, o token guardado continua; `null` apaga.
- Só endereço `https` público, na porta 443. Redirect não é seguido.
- Responda em até 8 s, com JSON de até 32 KB que siga o `response_schema` (subconjunto de JSON Schema: `type`, `properties`, `required`, `items`, `enum`, `maxLength`, `additionalProperties`). Resposta fora disso não chega ao agente: ele só fica sabendo que o sistema não respondeu.
- `description` é para o agente: diga o que o seu sistema responde e quando vale consultar.
- `DELETE .../integrations/customer_api` apaga a URL e o token.

## Google Agenda

Com `google_calendar`, o agente consulta horários livres e marca eventos numa agenda do Google. Peça o link de autorização:

```bash
curl -X POST "{{api}}/v1/agents/$AGENT_ID/integrations/google_calendar" \
  -H "Authorization: Bearer $ZAPET_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"calendar_id": "primary", "slot_minutes": 30}'
```

Abra o `authorize_url` da resposta no navegador de quem é dono da agenda e autorize. O link vale 10 minutos. Quando a autorização volta, a integração fica `connected`. O agente só marca dentro do `schedule` (padrão: segunda a sexta, das 8h às 18h, horário de Brasília) e com a duração de `slot_minutes` (padrão 60).

A Google Agenda está em liberação gradual: contas fora dela recebem [`not_found`]({{errors}}/not_found) nesta rota.

## Leads e etiquetas

Com `save_lead`, o agente salva o que descobriu do contato (nome, e-mail, interesse, notas). Com `labels`, ele marca a conversa com etiquetas, mas só as da lista que você definir:

```bash
curl -X PUT "{{api}}/v1/agents/$AGENT_ID/integrations/labels" \
  -H "Authorization: Bearer $ZAPET_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"labels": ["quente", "frio", "retorno"]}'
```

Até 20 etiquetas, de até 40 caracteres. O agente nunca cria etiqueta fora da lista, e uma lista vazia desliga a ferramenta.

Os leads saem em `GET /v1/agents/{agent_id}/leads`, do mais novo para o mais antigo, um por conversa, já com as etiquetas:

```bash
curl "{{api}}/v1/agents/$AGENT_ID/leads?limit=20" \
  -H "Authorization: Bearer $ZAPET_API_KEY"
```

Apagar a conversa de um contato pela LGPD apaga o lead junto.

## Ver tudo o que está configurado

`GET /v1/agents/{agent_id}/integrations` mostra a configuração de `customer_api`, `google_calendar` e `labels`. Tokens nunca voltam: só se existem.
