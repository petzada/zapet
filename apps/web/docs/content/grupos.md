---
title: Grupos e comunidades
description: Crie e administre grupos e comunidades do WhatsApp pela API, mande mensagem no grupo e saiba quando o seu número é mencionado.
---

O número da instância pode criar grupos, mudar nome, foto, descrição e configurações, cuidar dos participantes e dos convites, ativar mensagens temporárias, sair, e montar comunidades com subgrupos e aprovação de entrada.

**Liberação:** grupos e comunidades só existem em instâncias de produção e estão em liberação gradual, conta a conta. Numa instância de teste, ou numa conta ainda sem a liberação, as rotas de grupo respondem [`not_found`]({{errors}}/not_found).

## O `chat_id` do grupo

Todo grupo e toda comunidade têm um `chat_id` (`chat_...`): o mesmo dos eventos, da Inbox e do envio. Para mandar mensagem no grupo, use o `chat_id` em `to`:

```bash
curl -X POST "{{api}}/v1/instances/$ZAPET_INSTANCE_ID/messages" \
  -H "Authorization: Bearer $ZAPET_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"to": "chat_3Wm9Kd2", "text": "Bom dia! A loja abre às 9h hoje."}'
```

`GET /v1/instances/{instance_id}/groups` lista os grupos e as comunidades de que o número participa, numa página só.

## Criar um grupo

`participants` aceita telefone em qualquer formato ou o `chat_id` de um contato, como o `to` do envio. O número da instância entra como admin.

```bash
curl -X POST "{{api}}/v1/instances/$ZAPET_INSTANCE_ID/groups" \
  -H "Authorization: Bearer $ZAPET_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "Clientes VIP", "description": "Avisos de pedidos e promoções.", "participants": ["(11) 98888-0000", "chat_8Tq1"]}'
```

```json
{
  "chat_id": "chat_3Wm9Kd2",
  "name": "Clientes VIP",
  "description": "Avisos de pedidos e promoções.",
  "is_community": false,
  "community_chat_id": null,
  "size": 3,
  "settings": {
    "send_messages": "all",
    "edit_info": "all",
    "add_members": "admins",
    "disappearing_messages": 0
  }
}
```

O nome tem de 1 a 25 caracteres (limite do WhatsApp). **Não repita a criação sozinho depois de um timeout:** o WhatsApp não tem repetição segura, e a segunda chamada cria outro grupo. Confira a lista de grupos antes.

## Mudar o grupo

`PATCH .../groups/{chat_id}` muda nome, descrição, foto, configurações e mensagens temporárias. Mande só o que muda.

```bash
curl -X PATCH "{{api}}/v1/instances/$ZAPET_INSTANCE_ID/groups/chat_3Wm9Kd2" \
  -H "Authorization: Bearer $ZAPET_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"settings": {"send_messages": "admins"}, "disappearing_messages": 604800}'
```

- `send_messages: "admins"` deixa o grupo só de avisos.
- `edit_info` diz quem muda nome, descrição e foto; `add_members`, quem adiciona gente.
- Mensagens temporárias, em segundos: `0` (desligadas), `86400` (24 h), `604800` (7 dias) ou `7776000` (90 dias).
- A foto vai em `picture`, como JPEG por `url` (https) ou `base64`.

Quase tudo exige que o número da instância seja admin do grupo. Sem isso, o WhatsApp recusa e a resposta é [`validation_failed`]({{errors}}/validation_failed). As mudanças são aplicadas na ordem do corpo: se uma falhar, as anteriores ficam.

## Participantes e convites

| O que | Rota |
| --- | --- |
| Listar participantes e o papel de cada um | `GET .../groups/{chat_id}/participants` |
| Adicionar, remover, promover a admin ou rebaixar | `POST .../groups/{chat_id}/participants` com `action` |
| Ver o convite (código e link) | `GET .../groups/{chat_id}/invite` |
| Trocar o convite (o antigo para de valer) | `POST .../groups/{chat_id}/invite/revoke` |
| Ver o grupo de um convite sem entrar | `GET .../group-invites/{invite_code}` |
| Entrar pelo convite | `POST .../group-invites/{invite_code}/accept` |
| Sair do grupo (sem volta, só com novo convite) | `POST .../groups/{chat_id}/leave` |

```bash
curl -X POST "{{api}}/v1/instances/$ZAPET_INSTANCE_ID/groups/chat_3Wm9Kd2/participants" \
  -H "Authorization: Bearer $ZAPET_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"action": "add", "participants": ["(21) 97777-0000"]}'
```

A resposta `204` só diz que o WhatsApp aceitou o pedido. O resultado de cada pessoa chega no webhook `group.participants_changed`. Quem não pode ser adicionado direto (pela privacidade da pessoa) não aparece no evento: nesse caso, mande o link do convite.

## Comunidades

Uma comunidade junta vários grupos e tem um grupo de avisos, criado junto pelo WhatsApp. Na API, ela é um grupo com `is_community: true`.

```bash
curl -X POST "{{api}}/v1/instances/$ZAPET_INSTANCE_ID/communities" \
  -H "Authorization: Bearer $ZAPET_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "Condomínio Exemplo", "description": "Avisos e grupos por bloco."}'
```

| O que | Rota |
| --- | --- |
| Aprovação de entrada e quem vincula grupos | `PATCH .../communities/{chat_id}` com `join_approval` e `add_groups` |
| Nome, descrição e foto | `PATCH .../groups/{chat_id}` com o `chat_id` da comunidade |
| Listar os grupos da comunidade | `GET .../communities/{chat_id}/groups` |
| Criar um grupo já dentro dela | `POST .../communities/{chat_id}/groups` |
| Vincular ou desvincular um grupo que já existe | `PUT` ou `DELETE .../communities/{chat_id}/groups/{group_chat_id}` |
| Ver e responder os pedidos de entrada | `GET` e `POST .../communities/{chat_id}/join-requests` |

```bash
curl -X POST "{{api}}/v1/instances/$ZAPET_INSTANCE_ID/communities/chat_5Pq2Lx8/join-requests" \
  -H "Authorization: Bearer $ZAPET_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"action": "approve"}'
```

Sem `participants`, a resposta vale para todos os pedidos pendentes. Como na criação de grupo, não repita a criação de comunidade sozinho depois de um timeout.

## Mensagens de grupo e menção

No `message.received` de um grupo, `data.chat` é o grupo e `data.sender` é quem escreveu. Quando a mensagem menciona o número da instância, o evento traz `mentions_me: true`. A menção pode chegar pelo telefone ou pelo identificador interno do WhatsApp (o LID, `@lid`): o Zapet reconhece os dois e você só olha o `mentions_me`.

O [agente](/agentes) segue a mesma regra: **em grupo, ele só responde quando é mencionado**, e responde no próprio grupo.

## Avisos em massa

O mesmo texto mandado para muitos grupos em pouco tempo conta como sinal de disparo para a proteção automática da conta (o kill-switch). Mande avisos só para grupos que esperam receber, como faria pelo celular.
