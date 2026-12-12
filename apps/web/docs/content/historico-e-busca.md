---
title: Histórico e busca
description: Quanto tempo o Zapet guarda as mensagens de cada número ({{retention_base}}, {{retention_addons}} dias, texto e mídia) e como buscar um trecho com ?q=.
---

O Zapet guarda as mensagens dos seus números de produção na Inbox: o texto, os metadados e a mídia recebida. Você lê esse histórico pela API, o agente lê para responder, e o seu assistente de IA lê pelo [MCP](/mcp).

## Por quanto tempo

| Histórico | Preço por mês |
| --- | --- |
| {{retention_base}} dias | incluído em todos os planos |
| 30 dias | {{retention_30_price}} |
| 90 dias | {{retention_90_price}} |

- O add-on vale **para todos os números do plano**, por um preço só. A escolha fica no painel, em Conta e plano.
- **A mídia segue o mesmo prazo do texto.** Um áudio recebido num número de {{retention_base}} dias some junto com a mensagem.
- O que passou do prazo não aparece mais na API, mesmo antes da limpeza diária apagar.
- A Inbox começa na conexão do número: o que veio antes não é importado.
- Instância de teste (sandbox) não tem Inbox: as listas vêm vazias.

Para guardar por mais tempo, use o webhook: ele entrega cada mensagem na hora, e o seu banco guarda pelo prazo que você quiser.

## Ler as mensagens

```bash
curl "{{api}}/v1/instances/$ZAPET_INSTANCE_ID/messages?chat_id=chat_8Tq1&limit=20" \
  -H "Authorization: Bearer $ZAPET_API_KEY"
```

As mensagens vêm da mais nova para a mais antiga. `chat_id` filtra uma conversa, `since` traz a partir de um instante (para sincronizar aos poucos) e `starting_after` pede a próxima página.

```json
{
  "data": [
    {
      "id": "msg_Zr5y",
      "instance_id": "inst_Lc4n7R",
      "chat_id": "chat_8Tq1",
      "sender_chat_id": null,
      "from_me": false,
      "source": "phone",
      "status": null,
      "type": "text",
      "text": "Pode ser às 15h?",
      "created_at": "2026-12-10T14:32:08Z",
      "edited_at": null,
      "deleted_at": null
    }
  ],
  "has_more": true
}
```

Mensagem apagada para todos continua na lista com `deleted_at` e sem o conteúdo. Mensagem editada traz o conteúdo novo e `edited_at`. `GET .../chats` lista as conversas e `GET .../contacts`, os contatos.

## Buscar um trecho

Mande o trecho em `q`:

```bash
curl "{{api}}/v1/instances/$ZAPET_INSTANCE_ID/messages?q=pedido" \
  -H "Authorization: Bearer $ZAPET_API_KEY"
```

- A busca olha o texto e a legenda da mídia, sem diferenciar maiúsculas e minúsculas: `q=pedido` acha "Seu PEDIDO saiu".
- O trecho vale ao pé da letra (`%` e `_` não são curingas) e tem de 3 a 100 caracteres. Fora disso, [`validation_failed`]({{errors}}/validation_failed).
- Só acha o que está dentro do prazo do histórico do número.
- Combina com `chat_id`, `since` e a paginação. Ao passar o cursor, repita os mesmos filtros.

## Limites de leitura

A leitura aceita 50 requisições por segundo por key (o [MCP](/mcp) segue o mesmo limite). Passou disso, a resposta é [`rate_limited`]({{errors}}/rate_limited) com `Retry-After`. Para acompanhar mensagens novas, prefira o webhook a consultar a API em laço.

## LGPD

Você pode exportar e apagar os dados de um contato (`GET` e `DELETE .../chats/{chat_id}/data`) e desligar a Inbox de um número (`PATCH .../inbox` com `{"enabled": false}`, o modo "só relay"), em que nada é guardado.
