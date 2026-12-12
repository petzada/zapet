// Rotas de grupos e comunidades da API pública (F8-06, D-139), em `/v1/instances/:id/...`, pela
// key do projeto (D-18). Contrato em `@zapet/contracts/openapi.yaml` (tag Grupos).
//
// Grupos:
// - `GET    /:id/groups`                                 → lista (lida agora no WhatsApp).
// - `POST   /:id/groups`                                 → cria `{ name, description?, participants?, admins? }`.
// - `GET    /:id/groups/:chat_id`                        → um grupo (ou comunidade).
// - `PATCH  /:id/groups/:chat_id`                        → nome, descrição, foto, configurações, temporárias.
// - `GET    /:id/groups/:chat_id/participants`           → participantes com papel.
// - `POST   /:id/groups/:chat_id/participants`           → add/remove/promote/demote (204).
// - `GET    /:id/groups/:chat_id/invite`                 → código e link.
// - `POST   /:id/groups/:chat_id/invite/revoke`          → troca o convite.
// - `POST   /:id/groups/:chat_id/leave`                  → sai (204).
// - `GET    /:id/group-invites/:code`                    → dados do convite sem entrar.
// - `POST   /:id/group-invites/:code/accept`             → entra.
// Comunidades:
// - `POST   /:id/communities`                            → cria.
// - `PATCH  /:id/communities/:chat_id`                   → aprovação de entrada, quem vincula grupos.
// - `GET    /:id/communities/:chat_id/groups`            → subgrupos.
// - `POST   /:id/communities/:chat_id/groups`            → cria subgrupo.
// - `PUT    /:id/communities/:chat_id/groups/:group`     → vincula (204).
// - `DELETE /:id/communities/:chat_id/groups/:group`     → desvincula (204).
// - `GET    /:id/communities/:chat_id/join-requests`     → pedidos pendentes.
// - `POST   /:id/communities/:chat_id/join-requests`     → aprova/recusa (204).
//
// Ordem: key → flag da conta (desligada: `404`, D-109) → instância (outro projeto `404`, outro
// modo `409`) → sandbox não tem grupos (`404`) → conta suspensa bloqueia escrita (`403`) →
// fornecedor (`503` sem ele) → corpo → WhatsApp. Montada sob `/v1/instances` depois das
// instâncias: a key e o rate limit de leitura (D-49) já passaram pelo middleware delas.
// Erros em problem+json pelo `onError` do app (D-21).
import { hasGroups, type ProviderAlert } from '@zapet/provider';
import { type Context, Hono } from 'hono';
import { ApiError } from '../errors.js';
import { fromPublicId } from '../ids.js';
import { type LiveEnv, type LiveProviderFactory, whatsMiauFromEnv } from '../instances/live.js';
import { type ApiKeyAuthOptions, type ApiKeyEnv, apiKeyAuth } from '../keys/middleware.js';
import { findInstanceForSend } from '../messages/store.js';
import {
  parseCommunityGroup,
  parseCommunityUpdate,
  parseCreateCommunity,
  parseCreateGroup,
  parseGroupUpdate,
  parseJoinAnswer,
  parseParticipantsUpdate,
  readBody,
} from './body.js';
import { groupsEnabled } from './flag.js';
import {
  call,
  contactAddresses,
  contextFor,
  type GroupTarget,
  groupAddress,
  INVITE_BASE_URL,
  memberRecipients,
  publicGroup,
  publicGroups,
  publicPeople,
} from './service.js';

export interface GroupsRoutesOptions extends ApiKeyAuthOptions {
  /** Provider de produção. Padrão: `WhatsMiauProvider` pelos secrets `WHATSMIAU_*`. */
  readonly live?: LiveProviderFactory;
  /** Alerta crítico do fornecedor (conta suspensa, credencial recusada). Só metadados. */
  readonly onProviderAlert?: (alert: ProviderAlert) => void;
}

const PATHS = [
  '/:id/groups',
  '/:id/groups/*',
  '/:id/group-invites/*',
  '/:id/communities',
  '/:id/communities/*',
];

export function groupsRoutes(options: GroupsRoutesOptions = {}): Hono<ApiKeyEnv> {
  const app = new Hono<ApiKeyEnv>();
  const auth = apiKeyAuth(options);
  const liveFactory = options.live ?? whatsMiauFromEnv;
  const onAlert = options.onProviderAlert ?? (() => {});

  // Montada sob `/v1/instances`, a key já foi resolvida pelo middleware das instâncias. Montada
  // sozinha (testes), autentica aqui.
  for (const path of PATHS) {
    app.use(path, async (c, next) => {
      if (c.get('apiKey') && c.get('db')) return next();
      return auth(c, next);
    });
  }

  /** Instância de produção com o fornecedor de grupos, depois de todas as barreiras. */
  const target = async (c: Context<ApiKeyEnv>, write: boolean): Promise<GroupTarget> => {
    const key = c.get('apiKey');
    const env = (c.env ?? {}) as LiveEnv;
    if (!groupsEnabled(env, key.tenantId)) {
      throw new ApiError('not_found', {
        detail: 'Grupos e comunidades ainda não estão liberados para esta conta.',
        hint: 'A liberação é feita pela equipe do Zapet, conta por conta. Fale com o suporte.',
      });
    }
    const instance = await findInstanceForSend(
      c.get('db'),
      key,
      fromPublicId('inst', c.req.param('id')) ?? '',
    );
    if (instance.mode === 'test') {
      throw new ApiError('not_found', {
        detail: 'O sandbox não tem grupos: eles só existem em instâncias de produção.',
        hint: 'Use uma key zp_live_ com uma instância de produção conectada.',
      });
    }
    if (write && key.tenantStatus === 'suspended') {
      throw new ApiError('account_suspended', {
        detail: 'A conta está suspensa: grupos e comunidades não podem ser alterados.',
        hint: 'Regularize o pagamento no painel, em Cobrança.',
      });
    }
    const provider = liveFactory(env, onAlert);
    if (!provider || !hasGroups(provider) || instance.providerRef === null) {
      throw new ApiError('provider_unavailable', {
        detail: 'O WhatsApp de produção está indisponível no momento.',
        hint: 'Tente de novo em alguns minutos. Se repetir, mande o request_id ao suporte.',
        retryAfter: instance.providerRef === null ? 5 : 60,
      });
    }
    return {
      db: c.get('db'),
      ctx: contextFor(key, instance),
      provider,
      ref: instance.providerRef,
    };
  };

  // ---- Grupos ----

  app.get('/:id/groups', async (c) => {
    const t = await target(c, false);
    const infos = await call(() => t.provider.listGroups(t.ref));
    return json(c, { data: await publicGroups(t, infos), has_more: false });
  });

  app.post('/:id/groups', async (c) => {
    const t = await target(c, true);
    const body = parseCreateGroup(await readBody(c.req.raw));
    const participants = await memberRecipients(t, body.participants);
    const info = await call(() =>
      t.provider.createGroup(t.ref, {
        name: body.name,
        ...(body.description !== undefined && { description: body.description }),
        participants,
        ...(body.admins !== undefined && { admins: body.admins }),
      }),
    );
    return json(c, await publicGroup(t, info), 201);
  });

  app.get('/:id/groups/:chat_id', async (c) => {
    const t = await target(c, false);
    const address = await groupAddress(t, c.req.param('chat_id'));
    return json(c, await publicGroup(t, await call(() => t.provider.getGroup(t.ref, address))));
  });

  app.patch('/:id/groups/:chat_id', async (c) => {
    const t = await target(c, true);
    const address = await groupAddress(t, c.req.param('chat_id'));
    const changes = parseGroupUpdate(await readBody(c.req.raw));
    for (const change of changes) {
      await call(() => {
        switch (change.kind) {
          case 'name':
            return t.provider.setGroupName(t.ref, address, change.name);
          case 'description':
            return t.provider.setGroupDescription(t.ref, address, change.description);
          case 'picture':
            return t.provider.setGroupPicture(t.ref, address, change.picture);
          case 'settings':
            return t.provider.setGroupSettings(t.ref, address, change.settings);
          case 'disappearing':
            return t.provider.setDisappearing(t.ref, address, change.seconds);
        }
      });
    }
    return json(c, await publicGroup(t, await call(() => t.provider.getGroup(t.ref, address))));
  });

  app.get('/:id/groups/:chat_id/participants', async (c) => {
    const t = await target(c, false);
    const address = await groupAddress(t, c.req.param('chat_id'));
    const list = await call(() => t.provider.groupParticipants(t.ref, address));
    const data = await publicPeople(
      t,
      list,
      (item) => item.party,
      (chat, item) => ({ chat, role: item.role }),
    );
    return json(c, { data, has_more: false });
  });

  app.post('/:id/groups/:chat_id/participants', async (c) => {
    const t = await target(c, true);
    const address = await groupAddress(t, c.req.param('chat_id'));
    const body = parseParticipantsUpdate(await readBody(c.req.raw));
    const people = await memberRecipients(t, body.participants);
    await call(() => t.provider.updateParticipants(t.ref, address, body.action, people));
    return empty(c);
  });

  app.get('/:id/groups/:chat_id/invite', async (c) => {
    const t = await target(c, false);
    const address = await groupAddress(t, c.req.param('chat_id'));
    return json(c, invite(await call(() => t.provider.inviteCode(t.ref, address))));
  });

  app.post('/:id/groups/:chat_id/invite/revoke', async (c) => {
    const t = await target(c, true);
    const address = await groupAddress(t, c.req.param('chat_id'));
    return json(c, invite(await call(() => t.provider.revokeInvite(t.ref, address))));
  });

  app.post('/:id/groups/:chat_id/leave', async (c) => {
    const t = await target(c, true);
    const address = await groupAddress(t, c.req.param('chat_id'));
    await call(() => t.provider.leaveGroup(t.ref, address));
    return empty(c);
  });

  app.get('/:id/group-invites/:code', async (c) => {
    const t = await target(c, false);
    const code = inviteCodeParam(c);
    const info = await call(() => t.provider.inviteInfo(t.ref, code));
    return json(c, { name: info.name, description: info.description, size: info.size });
  });

  app.post('/:id/group-invites/:code/accept', async (c) => {
    const t = await target(c, true);
    const code = inviteCodeParam(c);
    const address = await call(() => t.provider.acceptInvite(t.ref, code));
    return json(c, await publicGroup(t, await call(() => t.provider.getGroup(t.ref, address))));
  });

  // ---- Comunidades ----

  app.post('/:id/communities', async (c) => {
    const t = await target(c, true);
    const body = parseCreateCommunity(await readBody(c.req.raw));
    const info = await call(() => t.provider.createCommunity(t.ref, body));
    return json(c, await publicGroup(t, info), 201);
  });

  app.patch('/:id/communities/:chat_id', async (c) => {
    const t = await target(c, true);
    const address = await groupAddress(t, c.req.param('chat_id'));
    const change = parseCommunityUpdate(await readBody(c.req.raw));
    if (change.joinApproval !== undefined) {
      const enabled = change.joinApproval;
      await call(() => t.provider.setJoinApproval(t.ref, address, enabled));
    }
    if (change.addGroups !== undefined) {
      const access = change.addGroups;
      await call(() => t.provider.setCommunityAddGroups(t.ref, address, access));
    }
    return json(c, await publicGroup(t, await call(() => t.provider.getGroup(t.ref, address))));
  });

  app.get('/:id/communities/:chat_id/groups', async (c) => {
    const t = await target(c, false);
    const address = await groupAddress(t, c.req.param('chat_id'));
    const infos = await call(() => t.provider.communityGroups(t.ref, address));
    return json(c, { data: await publicGroups(t, infos), has_more: false });
  });

  app.post('/:id/communities/:chat_id/groups', async (c) => {
    const t = await target(c, true);
    const address = await groupAddress(t, c.req.param('chat_id'));
    const body = parseCommunityGroup(await readBody(c.req.raw));
    const participants = await memberRecipients(t, body.participants);
    const info = await call(() =>
      t.provider.createCommunityGroup(t.ref, address, { name: body.name, participants }),
    );
    return json(c, await publicGroup(t, info), 201);
  });

  app.put('/:id/communities/:chat_id/groups/:group_chat_id', async (c) => {
    const t = await target(c, true);
    const community = await groupAddress(t, c.req.param('chat_id'));
    const group = await groupAddress(t, c.req.param('group_chat_id'));
    await call(() => t.provider.linkGroup(t.ref, community, group));
    return empty(c);
  });

  app.delete('/:id/communities/:chat_id/groups/:group_chat_id', async (c) => {
    const t = await target(c, true);
    const community = await groupAddress(t, c.req.param('chat_id'));
    const group = await groupAddress(t, c.req.param('group_chat_id'));
    await call(() => t.provider.unlinkGroup(t.ref, community, group));
    return empty(c);
  });

  app.get('/:id/communities/:chat_id/join-requests', async (c) => {
    const t = await target(c, false);
    const address = await groupAddress(t, c.req.param('chat_id'));
    const list = await call(() => t.provider.joinRequests(t.ref, address));
    const data = await publicPeople(
      t,
      list,
      (item) => item.party,
      (chat, item) => ({ chat, requested_at: item.requestedAt }),
    );
    return json(c, { data, has_more: false });
  });

  app.post('/:id/communities/:chat_id/join-requests', async (c) => {
    const t = await target(c, true);
    const address = await groupAddress(t, c.req.param('chat_id'));
    const body = parseJoinAnswer(await readBody(c.req.raw));
    const people =
      body.participants === undefined ? undefined : await contactAddresses(t, body.participants);
    await call(() => t.provider.answerJoinRequests(t.ref, address, body.action, people));
    return empty(c);
  });

  return app;
}

function invite(code: string) {
  return { code, url: `${INVITE_BASE_URL}${code}` };
}

/** Código do convite do path, ou o próprio link colado. Fora do formato: `404`. */
function inviteCodeParam(c: Context<ApiKeyEnv>): string {
  const raw = c.req.param('code') ?? '';
  if (!/^[A-Za-z0-9]{1,64}$/.test(raw)) {
    throw new ApiError('not_found', {
      detail: 'O código de convite está malformado.',
      hint: 'Use só o código, o final do link https://chat.whatsapp.com/<código>.',
    });
  }
  return raw;
}

function json(c: Context<ApiKeyEnv>, body: unknown, status: 200 | 201 = 200): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(body, status);
}

function empty(c: Context<ApiKeyEnv>): Response {
  c.header('Cache-Control', 'no-store');
  return c.body(null, 204);
}
