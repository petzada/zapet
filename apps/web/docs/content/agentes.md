---
title: Agentes de IA
description: Um agente de IA responde o WhatsApp de um número por você. Veja como criar, testar, ligar e iniciar conversa por gatilho com /v1/agents.
---

Um agente é uma IA hospedada no Zapet que atende o WhatsApp de um número: lê o que o contato escreveu, consulta o que você ensinou e responde. Você monta o agente pela API, pelo painel ou pelo seu assistente de IA com o [MCP](/mcp). Não precisa de servidor, webhook nem CRM.

## Em quais planos

O agente existe nos planos Agentes. O plano API não tem agente: criar ou ligar um responde [`plan_upgrade_required`]({{errors}}/plan_upgrade_required).

| Recurso | API | Agentes 1 | Agentes 3 | Agentes 10 | Agência |
| --- | --- | --- | --- | --- | --- |
| Agente com base de conhecimento e transbordo | — | ✅ | ✅ | ✅ | ✅ |
| Ferramentas de integração (seu sistema, Google Agenda, leads, etiquetas) | — | — | ✅ | ✅ | ✅ |
| Vários agentes no mesmo número | — | 1 por número | ✅ | ✅ | ✅ |
| Clientes atendidos por mês | — | {{ai_clients_agents_1}} | {{ai_clients_agents_3}} | {{ai_clients_agents_10}} | por contrato |

No Agência, o agente usa um {{frontier_model}}, mais capaz que o dos outros planos. O que cada plano libera é conferido pela API em toda chamada, não só no painel. As ferramentas estão em [Ferramentas do agente](/ferramentas-do-agente).

**Liberação:** a execução do agente (responder pelo número e o gatilho) está em liberação gradual, conta a conta. Fora dela, você já cria, ajusta e liga o agente, mas ele ainda não responde, e o gatilho e o teste no sandbox respondem [`provider_unavailable`]({{errors}}/provider_unavailable).

## Como o agente se comporta

- **Responde quem escreve.** Fora isso, ele só começa uma conversa quando o seu sistema pede, pelo [gatilho](#iniciar-conversa-por-gatilho). Nunca escreve sozinho.
- **Para quando você assume.** Se você responde a conversa pelo WhatsApp do celular, o agente pausa naquela conversa por algumas horas, contadas da sua última resposta. Ele também pausa quando passa a conversa para uma pessoa (ferramenta `handoff`). Para devolver antes a conversa ao agente, use **Devolver ao agente** na Inbox do painel.
- **Em grupo, só quando é mencionado.** Veja [Grupos e comunidades](/grupos).
- **Respeita o horário.** Com `schedule`, ele só responde dentro das faixas que você definir. Sem `schedule`, responde o tempo todo.
- **Junta mensagens seguidas.** Se o contato manda três mensagens em sequência, o agente responde uma vez, cobrindo as três.

## Criar um agente

O agente nasce de um modelo (`template`), que já traz nome, instruções e ferramentas. O que você mandar no corpo substitui o do modelo.

```bash
curl -X POST "{{api}}/v1/agents" \
  -H "Authorization: Bearer $ZAPET_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"instance_id": "inst_Lc4n7R", "template": "support", "name": "Atendimento da loja"}'
```

A resposta `201` traz o agente, sempre desligado (`draft`):

```json
{
  "id": "agt_2Qw8LrT5xP1nVk7ZcM3sYb",
  "project_id": "proj_9Tr4",
  "mode": "live",
  "instance_id": "inst_Lc4n7R",
  "name": "Atendimento da loja",
  "template": "support",
  "instructions": "Você atende os clientes pelo WhatsApp. Responda dúvidas usando a base de conhecimento.",
  "schedule": null,
  "tools": ["knowledge_base", "handoff"],
  "routing": null,
  "status": "draft",
  "created_at": "2026-12-12T10:00:00Z",
  "updated_at": "2026-12-12T10:00:00Z"
}
```

O agente é do projeto e do modo da key. Com uma key `zp_test_`, ele fica numa instância de teste e nunca fala com ninguém de verdade.

### Modelos

| `template` | Para quê | Ferramentas | Plano |
| --- | --- | --- | --- |
| `support` | Atendimento e dúvidas | `knowledge_base`, `handoff` | Agentes 1+ |
| `scheduling` | Marcar, remarcar e desmarcar horários | `google_calendar`, `knowledge_base`, `handoff` | Agentes 3+ |
| `reminders` | Cobrança e lembretes, só quando o seu sistema chama | `customer_api`, `handoff` | Agentes 3+ |
| `lead_qualification` | Entender o que o contato procura e salvar o lead | `save_lead`, `labels`, `handoff` | Agentes 3+ |
| `post_sale` | Pós-venda consultando o seu sistema | `customer_api`, `knowledge_base`, `handoff` | Agentes 3+ |
| `blank` | Do zero, sem instruções nem ferramentas | nenhuma | Agentes 1+ |

O modelo não muda depois de criado. Para trocar, crie outro agente.

## Ajustar as instruções e o horário

`PATCH` muda só os campos enviados. A mudança vale a partir da próxima mensagem.

```bash
curl -X PATCH "{{api}}/v1/agents/$AGENT_ID" \
  -H "Authorization: Bearer $ZAPET_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "instructions": "Você atende a Pet Exemplo. Responda dúvidas sobre horários e entregas. Se não souber, passe para uma pessoa.",
    "schedule": {
      "timezone": "America/Sao_Paulo",
      "windows": [
        {"days": ["mon", "tue", "wed", "thu", "fri"], "start": "08:00", "end": "19:00"},
        {"days": ["sat"], "start": "08:00", "end": "12:00"}
      ]
    }
  }'
```

Escreva as instruções como você explicaria para alguém novo na equipe: o que o agente faz, como fala e quando chama uma pessoa. Até 20.000 caracteres. O que o agente precisa saber (preços, horários, políticas) vai melhor na [base de conhecimento](/ferramentas-do-agente#base-de-conhecimento).

## Testar antes de ligar

Teste o agente antes de deixá-lo falar com clientes. A tool `test_agent` do [MCP](/mcp#testar-um-agente-no-sandbox) simula uma conversa e devolve a resposta que ele daria, sem mandar mensagem de WhatsApp a ninguém e sem contar na franquia. As consultas rodam de verdade: se o agente usa `customer_api`, o seu sistema recebe a chamada, marcada como teste. Cada conta tem um teto de testes por mês.

## Ligar e desligar

```bash
curl -X PATCH "{{api}}/v1/agents/$AGENT_ID" \
  -H "Authorization: Bearer $ZAPET_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"enabled": true}'
```

Para ligar, o agente precisa de número e de instruções; sem eles, a resposta é [`validation_failed`]({{errors}}/validation_failed). `{"enabled": false}` desliga na hora.

O campo `status` diz em que pé o agente está:

| `status` | Quer dizer |
| --- | --- |
| `draft` | Criado e nunca ligado. |
| `enabled` | Ligado, respondendo no número. |
| `disabled` | Desligado por você. |
| `kept` | Desligado pelo plano: a conta voltou para o API, ou desceu para um plano com menos agentes por número. A configuração fica guardada; ligue de novo num plano Agentes. |

Novos valores podem aparecer com o tempo: trate um `status` desconhecido como "não está respondendo".

Excluir (`DELETE /v1/agents/{agent_id}`) apaga o agente e a configuração dele, sem volta. As conversas que ele teve continuam na Inbox.

## Iniciar conversa por gatilho

O agente só escreve primeiro quando o seu sistema pede. Mande o contato em `to` (telefone em qualquer formato ou o `chat_id` de um contato; grupo não vale) e, em `context`, o motivo do contato (até 2.000 caracteres). O `context` é para o agente e não é enviado como está.

```bash
curl -X POST "{{api}}/v1/agents/$AGENT_ID/start" \
  -H "Authorization: Bearer $ZAPET_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: pedido-123-saiu" \
  -d '{"to": "(11) 99999-0000", "context": "O pedido 123 saiu para entrega e chega hoje até as 18h."}'
```

A resposta `202` traz a execução na fila:

```json
{
  "id": "arun_5Kp2Wq8LxT3nRv9ZcB1sYd",
  "agent_id": "agt_2Qw8LrT5xP1nVk7ZcM3sYb",
  "instance_id": "inst_Lc4n7R",
  "chat_id": "chat_7Hq2Zt9LmX4cVb8NrK3sWd",
  "status": "queued",
  "created_at": "2026-12-12T13:00:00Z"
}
```

A mensagem do agente sai pelo número e chega no seu webhook como `message.sent`. Use a `Idempotency-Key` com algo que identifique o aviso (o id do pedido, da fatura): repetir o pedido com a mesma key não faz o agente escrever duas vezes.

O gatilho só funciona com o agente ligado, num número de produção e com a franquia do mês aberta:

- Agente desligado, guardado, sem número ou de teste: [`validation_failed`]({{errors}}/validation_failed).
- Plano sem agente, ou franquia esgotada para um contato novo: [`plan_upgrade_required`]({{errors}}/plan_upgrade_required).
- Conta suspensa: [`account_suspended`]({{errors}}/account_suspended).
- Conta fora da liberação da execução do agente: [`provider_unavailable`]({{errors}}/provider_unavailable).

## Vários agentes no mesmo número

Do Agentes 3 em diante, um número pode ter mais de um agente (ex.: vendas e suporte). Cada agente diz como o número é dividido em `routing`, e todos os agentes do mesmo número dividem do mesmo jeito:

- `"by": "schedule"`: cada agente responde no próprio horário (`schedule`).
- `"by": "topic"`: cada agente responde os assuntos de `topics` (até 20).
- `"fallback": true`: o agente que responde o resto (fora do horário dos outros, ou assunto que ninguém cobre). No máximo um por número.

```bash
curl -X PATCH "{{api}}/v1/agents/$AGENT_ID" \
  -H "Authorization: Bearer $ZAPET_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"routing": {"by": "topic", "topics": ["segunda via de boleto", "negociação"], "fallback": false}}'
```

No Agentes 1, `routing` e um segundo agente no mesmo número respondem [`plan_upgrade_required`]({{errors}}/plan_upgrade_required).

## Franquia de clientes atendidos

A franquia conta **clientes atendidos no mês**: cada contato que o agente atende conta 1, não importa o tamanho da conversa. Ela é da conta inteira, dividida entre todos os números do plano.

| Plano | Clientes por mês | Para de atender em |
| --- | --- | --- |
| Agentes 1 | {{ai_clients_agents_1}} | {{ai_limit_agents_1}} |
| Agentes 3 | {{ai_clients_agents_3}} | {{ai_limit_agents_3}} |
| Agentes 10 | {{ai_clients_agents_10}} | {{ai_limit_agents_10}} |

- Você recebe aviso por e-mail e no painel ao chegar em {{ai_warnings}} da franquia.
- Passou da franquia, há uma tolerância de {{ai_tolerance}}. Acabou a tolerância, o agente não atende contato novo até o mês seguinte ou até o upgrade. O número, a API e o MCP seguem funcionando.
- O mês é o do horário de Brasília. Não há compra avulsa de conversas.
- Testes no sandbox não contam.

O uso do mês aparece no painel, em Agentes, e na tool `get_agent_usage` do [MCP](/mcp).

## Privacidade

O agente lê o conteúdo das conversas do número onde está ligado, para conseguir responder. Nada desse conteúdo vai para os logs do Zapet. Antes de ligar um agente que vai tratar dados sensíveis (saúde, dívidas), leia os termos de uso.
