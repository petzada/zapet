---
title: Comece aqui
description: A API do Zapet faz o seu app mandar e receber mensagens no WhatsApp. Veja como fazer a primeira chamada.
---

O Zapet é uma API de WhatsApp para quem constrói com IA. O seu app chama a API pelo servidor, e o Zapet cuida da conexão com o WhatsApp.

## O básico

- **Endereço da API:** `{{api}}`. Toda rota começa com `/v1`.
- **Autenticação:** mande a sua key no header `Authorization: Bearer ...`. Key que começa com `zp_test_` usa o sandbox, que simula o WhatsApp de graça. Key que começa com `zp_live_` usa o WhatsApp de verdade.
- **Instância:** é um número de WhatsApp conectado ao Zapet. O id dela (`inst_...`) vai no caminho de toda chamada.
- **A key fica no servidor.** Chamada feita do navegador é bloqueada com [`browser_requests_blocked`]({{errors}}/browser_requests_blocked). Use uma Edge Function, uma rota de API ou o seu backend.

## A primeira mensagem

Guarde a key e o id da instância em variáveis secretas do servidor (`ZAPET_API_KEY` e `ZAPET_INSTANCE_ID`) e faça a chamada:

```bash
curl -X POST "{{api}}/v1/instances/$ZAPET_INSTANCE_ID/messages" \
  -H "Authorization: Bearer $ZAPET_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"to": "(11) 99999-0000", "text": "Oi! Seu horário está confirmado."}'
```

A resposta `201` quer dizer que o WhatsApp aceitou o envio. A `202` quer dizer que o envio está na fila, e o resultado chega pelo webhook (o endereço do seu app que recebe os eventos do Zapet).

## Quando algo dá errado

Todo erro vem no mesmo formato, com um `code` fixo e um `hint` dizendo o que fazer. Veja o [catálogo de erros]({{errors}}): cada `code` tem a sua página.

## Guias

- [Agentes de IA](/agentes): um agente que responde o WhatsApp do número, com início de conversa por gatilho do seu sistema.
- [Ferramentas do agente](/ferramentas-do-agente): base de conhecimento, transbordo, seu sistema, Google Agenda, leads e etiquetas, por plano.
- [Grupos e comunidades](/grupos): criar e administrar grupos, mandar mensagem no grupo e saber quando o número é mencionado.
- [Histórico e busca](/historico-e-busca): por quanto tempo as mensagens ficam guardadas e como buscar um trecho.
- [MCP](/mcp): o Zapet dentro do Claude, Cursor e outras IAs, com o conteúdo de terceiros marcado.

## Para a sua IA

Esta documentação também existe em texto puro, pronta para colar no Lovable, Bolt, Cursor ou Claude Code:

- [`llms.txt`]({{docs}}/llms.txt): o índice, com um link por página.
- [`llms-full.txt`]({{docs}}/llms-full.txt): a documentação inteira num arquivo só.
- [`openapi.yaml`]({{docs}}/openapi.yaml): o contrato da API em OpenAPI 3.1.

## Referência

A [referência da API]({{reference}}) lista todas as rotas, com os campos, os exemplos e as respostas de cada uma. Para testar uma chamada, use o `curl` acima ou o seu servidor: do navegador, a API responde [`browser_requests_blocked`]({{errors}}/browser_requests_blocked).
