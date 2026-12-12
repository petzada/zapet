// Grupos e comunidades (F8-06, D-139): o `FakeProvider` (base dos testes da API) e o adapter real
// contra o fornecedor simulado, com o formato dos pedidos de `fornecedores/wm-outros.md` §1 e §2
// e as respostas ASSUMIDAS no padrão Evolution/Baileys (a doc não mostra nenhuma).
import { describe, expect, it } from 'vitest';
import {
  FakeProvider,
  hasGroups,
  type ProviderAlert,
  ProviderError,
  WhatsMiauProvider,
} from './index.js';
import { expectProviderError } from './testing/contract.js';
import { SimulatedWhatsMiau } from './testing/whatsmiau-sim.js';

const OWN = '+5511900009999';
const ALICE = '+5511900001111';
const BOB = '+5511900002222';

async function fakeOnline() {
  const provider = new FakeProvider();
  const { ref } = await provider.create();
  await provider.connect(ref);
  provider.simulateScan(ref, OWN);
  return { provider, ref };
}

describe('FakeProvider: grupos', () => {
  it('tem a capacidade de grupos', () => {
    expect(hasGroups(new FakeProvider())).toBe(true);
  });

  it('cria com o número da instância como dono e participantes como membros', async () => {
    const { provider, ref } = await fakeOnline();
    const group = await provider.createGroup(ref, {
      name: ' Clientes VIP ',
      description: 'Avisos',
      participants: [{ phone: ALICE }, { phone: BOB }],
    });
    expect(group).toMatchObject({
      name: 'Clientes VIP',
      description: 'Avisos',
      isCommunity: false,
      communityAddress: null,
      size: 3,
      settings: {
        sendMessages: 'all',
        editInfo: 'all',
        addMembers: 'admins',
        disappearingSeconds: 0,
      },
    });
    const people = await provider.groupParticipants(ref, group.address);
    expect(people.map((p) => [p.party.phone, p.role])).toEqual([
      [OWN, 'owner'],
      [ALICE, 'member'],
      [BOB, 'member'],
    ]);
    expect(await provider.listGroups(ref)).toHaveLength(1);
  });

  it('nome, descrição, foto, configurações e mensagens temporárias', async () => {
    const { provider, ref } = await fakeOnline();
    const { address } = await provider.createGroup(ref, { name: 'Loja' });
    await provider.setGroupName(ref, address, 'Loja Centro');
    await provider.setGroupDescription(ref, address, 'Horário 9h-18h');
    await provider.setGroupPicture(ref, address, { url: 'https://exemplo.test/logo.jpg' });
    await provider.setGroupSettings(ref, address, { sendMessages: 'admins', addMembers: 'all' });
    await provider.setDisappearing(ref, address, 604_800);
    expect(await provider.getGroup(ref, address)).toMatchObject({
      name: 'Loja Centro',
      description: 'Horário 9h-18h',
      settings: {
        sendMessages: 'admins',
        editInfo: 'all',
        addMembers: 'all',
        disappearingSeconds: 604_800,
      },
    });
    await provider.setGroupDescription(ref, address, '');
    expect((await provider.getGroup(ref, address)).description).toBeNull();
  });

  it('valida antes de ir à rede: nome de 1 a 25, prazo só nos quatro valores', async () => {
    const { provider, ref } = await fakeOnline();
    await expectProviderError(provider.createGroup(ref, { name: '' }), 'validation_failed');
    await expectProviderError(
      provider.createGroup(ref, { name: 'x'.repeat(26) }),
      'validation_failed',
    );
    await expectProviderError(
      provider.createGroup(ref, { name: 'Ok', participants: [{ phone: '11999' }] }),
      'invalid_phone',
    );
    const { address } = await provider.createGroup(ref, { name: 'Ok' });
    await expectProviderError(
      provider.setDisappearing(ref, address, 3600 as never),
      'validation_failed',
    );
  });

  it('participantes: adicionar, promover, rebaixar e remover', async () => {
    const { provider, ref } = await fakeOnline();
    const { address } = await provider.createGroup(ref, { name: 'Equipe' });
    await provider.updateParticipants(ref, address, 'add', [{ phone: ALICE }, { phone: BOB }]);
    await provider.updateParticipants(ref, address, 'promote', [{ phone: ALICE }]);
    await provider.updateParticipants(ref, address, 'remove', [{ phone: BOB }]);
    const roles = (await provider.groupParticipants(ref, address)).map((p) => [
      p.party.phone,
      p.role,
    ]);
    expect(roles).toEqual([
      [OWN, 'owner'],
      [ALICE, 'admin'],
    ]);
    await provider.updateParticipants(ref, address, 'demote', [{ phone: ALICE }]);
    await expectProviderError(
      provider.updateParticipants(ref, address, 'remove', [{ phone: BOB }]),
      'validation_failed',
    );
  });

  it('convite: código, troca, dados sem entrar, entrar e sair', async () => {
    const owner = await fakeOnline();
    const { address } = await owner.provider.createGroup(owner.ref, { name: 'Clube' });
    const code = await owner.provider.inviteCode(owner.ref, address);
    const renewed = await owner.provider.revokeInvite(owner.ref, address);
    expect(renewed).not.toBe(code);
    await expectProviderError(owner.provider.inviteInfo(owner.ref, code), 'not_found');
    expect(await owner.provider.inviteInfo(owner.ref, renewed)).toEqual({
      name: 'Clube',
      description: null,
      size: 1,
    });

    await owner.provider.leaveGroup(owner.ref, address);
    await expectProviderError(owner.provider.getGroup(owner.ref, address), 'not_found');
    expect(await owner.provider.acceptInvite(owner.ref, renewed)).toBe(address);
    // Entrou como membro comum: não é admin, o WhatsApp recusa mudar o nome.
    await expectProviderError(
      owner.provider.setGroupName(owner.ref, address, 'Outro'),
      'validation_failed',
    );
  });

  it('comunidade: grupo de avisos, subgrupo, vincular, desvincular e aprovação de entrada', async () => {
    const { provider, ref } = await fakeOnline();
    const community = await provider.createCommunity(ref, { name: 'Bairro' });
    expect(community.isCommunity).toBe(true);
    const [announcements] = await provider.communityGroups(ref, community.address);
    expect(announcements).toMatchObject({ communityAddress: community.address });

    const sub = await provider.createCommunityGroup(ref, community.address, {
      name: 'Feira',
      participants: [{ phone: ALICE }],
    });
    expect(sub.communityAddress).toBe(community.address);
    const loose = await provider.createGroup(ref, { name: 'Avulso' });
    await provider.linkGroup(ref, community.address, loose.address);
    expect(await provider.communityGroups(ref, community.address)).toHaveLength(3);
    await provider.unlinkGroup(ref, community.address, loose.address);
    expect(await provider.communityGroups(ref, community.address)).toHaveLength(2);
    await expectProviderError(provider.communityGroups(ref, loose.address), 'not_found');

    await provider.setJoinApproval(ref, community.address, true);
    await provider.setCommunityAddGroups(ref, community.address, 'all');
    provider.simulateJoinRequest(ref, community.address, BOB, '2026-12-10T10:00:00.000Z');
    provider.simulateJoinRequest(ref, community.address, ALICE);
    const requests = await provider.joinRequests(ref, community.address);
    expect(requests.map((r) => r.party.phone)).toEqual([BOB, ALICE]);
    await provider.answerJoinRequests(ref, community.address, 'approve', [
      requests[0]?.party.address ?? '',
    ]);
    await provider.answerJoinRequests(ref, community.address, 'reject');
    expect(await provider.joinRequests(ref, community.address)).toEqual([]);
  });

  it('instância desconectada: instance_disconnected; ref desconhecida: not_found', async () => {
    const { provider, ref } = await fakeOnline();
    provider.simulateDisconnect(ref);
    await expectProviderError(provider.listGroups(ref), 'instance_disconnected');
    await expectProviderError(provider.listGroups('fake_nada'), 'not_found');
  });

  it('falha injetada em grupos', async () => {
    const { provider, ref } = await fakeOnline();
    provider.failNext('groups', new ProviderError('provider_unavailable', 'fora do ar'));
    await expectProviderError(provider.listGroups(ref), 'provider_unavailable');
    expect(await provider.listGroups(ref)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------

const INGRESS_URL = 'https://ingress.zapet.test/whatsapp';
const INGRESS_SECRET = 'segredo-de-teste-do-ingress-0123456789';
const GROUP = '120363000000000001@g.us';
const COMMUNITY = '120363000000000099@g.us';

function json(body: unknown, status = 200): () => Response {
  return () =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

async function adapterOnline(alerts: ProviderAlert[] = []) {
  const sim = new SimulatedWhatsMiau();
  const provider = new WhatsMiauProvider({
    apiKey: sim.apiKey,
    ingressUrl: INGRESS_URL,
    ingressSecret: INGRESS_SECRET,
    fetch: sim.fetch,
    onAlert: (alert) => alerts.push(alert),
  });
  const { ref } = await provider.create();
  await provider.connect(ref);
  sim.scan(ref, OWN);
  sim.requests.length = 0;
  /** Só as chamadas de grupo e comunidade (tira o `connectionState` de antes de cada uma). */
  const calls = () =>
    sim.requests
      .filter((r) => r.path.startsWith('/group/') || r.path.startsWith('/community/'))
      .map((r) => ({ method: r.method, path: r.path, search: r.search, body: r.body }));
  return { sim, provider, ref, calls };
}

const METADATA = {
  id: GROUP,
  subject: 'Clientes VIP',
  desc: 'Avisos',
  size: 3,
  announce: true,
  restrict: false,
  memberAddMode: false,
  ephemeralDuration: 86400,
  participants: [
    { id: '5511900009999@s.whatsapp.net', admin: 'superadmin' },
    { id: '100000000000002@lid', phoneNumber: '5511900001111@s.whatsapp.net', admin: 'admin' },
    { id: '100000000000003@lid', admin: null },
  ],
};

describe('WhatsMiauProvider: grupos (fornecedor simulado)', () => {
  it('tem a capacidade de grupos', async () => {
    const { provider } = await adapterOnline();
    expect(hasGroups(provider)).toBe(true);
  });

  it('cria com subject, participantes sem símbolos e lê os metadados', async () => {
    const { sim, provider, ref, calls } = await adapterOnline();
    sim.respondOnce(/^POST \/group\/create\//, json(METADATA));
    const group = await provider.createGroup(ref, {
      name: 'Clientes VIP',
      description: 'Avisos',
      participants: [{ phone: ALICE }, { address: '100000000000003@lid' }],
      admins: true,
    });
    expect(calls()).toEqual([
      {
        method: 'POST',
        path: `/group/create/${ref}`,
        search: '',
        body: {
          subject: 'Clientes VIP',
          description: 'Avisos',
          participants: ['5511900001111', '100000000000003@lid'],
          promoteParticipants: true,
        },
      },
    ]);
    expect(group).toMatchObject({
      address: GROUP,
      name: 'Clientes VIP',
      description: 'Avisos',
      size: 3,
      settings: {
        sendMessages: 'admins',
        editInfo: 'all',
        addMembers: 'admins',
        disappearingSeconds: 86400,
      },
    });
    expect(group.participants?.map((p) => [p.party.phone, p.party.lid, p.role])).toEqual([
      [OWN, null, 'owner'],
      [ALICE, '100000000000002@lid', 'admin'],
      [null, '100000000000003@lid', 'member'],
    ]);
  });

  it('criação aceita sem id do grupo: provider_unavailable (não repetir)', async () => {
    const { sim, provider, ref } = await adapterOnline();
    sim.respondOnce(/^POST \/group\/create\//, json({ ok: true }));
    await expectProviderError(provider.createGroup(ref, { name: 'X' }), 'provider_unavailable');
  });

  it('cada mudança vai na rota e no corpo da doc', async () => {
    const { sim, provider, ref, calls } = await adapterOnline();
    for (let i = 0; i < 8; i++) sim.respondOnce(/^POST \/group\//, json({}));
    await provider.setGroupName(ref, GROUP, 'Novo');
    await provider.setGroupDescription(ref, GROUP, '');
    await provider.setGroupPicture(ref, GROUP, { base64: 'data:image/jpeg;base64,/9j/4AAQ' });
    await provider.setGroupSettings(ref, GROUP, {
      sendMessages: 'all',
      editInfo: 'admins',
      addMembers: 'all',
    });
    await provider.setDisappearing(ref, GROUP, 7_776_000);
    await provider.updateParticipants(ref, GROUP, 'demote', [{ phone: BOB }]);
    expect(calls().map((c) => [c.path.split('/').slice(0, 3).join('/'), c.body])).toEqual([
      ['/group/updateGroupSubject', { groupJid: GROUP, subject: 'Novo' }],
      ['/group/updateGroupDescription', { groupJid: GROUP, description: '' }],
      ['/group/updateGroupPicture', { groupJid: GROUP, image: 'data:image/jpeg;base64,/9j/4AAQ' }],
      ['/group/updateSetting', { groupJid: GROUP, action: 'not_announcement' }],
      ['/group/updateSetting', { groupJid: GROUP, action: 'locked' }],
      ['/group/setMemberAddMode', { groupJid: GROUP, mode: 'all_member_add' }],
      ['/group/toggleEphemeral', { groupJid: GROUP, expiration: 7_776_000 }],
      [
        '/group/updateParticipant',
        { groupJid: GROUP, action: 'demote', participants: ['5511900002222'] },
      ],
    ]);
  });

  it('leituras por query: informações, participantes, convite, convite de fora, sair', async () => {
    const { sim, provider, ref, calls } = await adapterOnline();
    sim.respondOnce(
      /^GET \/group\/findGroupInfos\//,
      json({ ...METADATA, participants: undefined }),
    );
    sim.respondOnce(/^GET \/group\/participants\//, json({ participants: METADATA.participants }));
    sim.respondOnce(
      /^GET \/group\/inviteCode\//,
      json({ inviteUrl: 'https://chat.whatsapp.com/AbC123xyz' }),
    );
    sim.respondOnce(/^POST \/group\/revokeInviteCode\//, json({ inviteCode: 'NoVo456' }));
    sim.respondOnce(/^GET \/group\/inviteInfo\//, json({ id: GROUP, subject: 'Clube', size: 7 }));
    sim.respondOnce(/^GET \/group\/acceptInviteCode\//, json({ accepted: true, groupJid: GROUP }));
    sim.respondOnce(/^DELETE \/group\/leaveGroup\//, json({}));
    sim.respondOnce(/^GET \/group\/fetchAllGroups\//, json([METADATA, { id: 'lixo' }]));

    expect((await provider.getGroup(ref, GROUP)).participants).toBeNull();
    expect(await provider.groupParticipants(ref, GROUP)).toHaveLength(3);
    expect(await provider.inviteCode(ref, GROUP)).toBe('AbC123xyz');
    expect(await provider.revokeInvite(ref, GROUP)).toBe('NoVo456');
    expect(await provider.inviteInfo(ref, 'AbC123xyz')).toEqual({
      name: 'Clube',
      description: null,
      size: 7,
    });
    expect(await provider.acceptInvite(ref, 'AbC123xyz')).toBe(GROUP);
    await provider.leaveGroup(ref, GROUP);
    expect(await provider.listGroups(ref, { participants: true })).toHaveLength(1);

    const query = encodeURIComponent(GROUP);
    expect(
      calls().map((c) => `${c.method} ${c.path.split('/').slice(0, 3).join('/')}${c.search}`),
    ).toEqual([
      `GET /group/findGroupInfos?groupJid=${query}`,
      `GET /group/participants?groupJid=${query}`,
      `GET /group/inviteCode?groupJid=${query}`,
      'POST /group/revokeInviteCode',
      'GET /group/inviteInfo?inviteCode=AbC123xyz',
      'GET /group/acceptInviteCode?inviteCode=AbC123xyz',
      `DELETE /group/leaveGroup?groupJid=${query}`,
      'GET /group/fetchAllGroups?getParticipants=true',
    ]);
  });

  it('comunidades: criar, subgrupo, vincular, aprovação, pedidos', async () => {
    const { sim, provider, ref, calls } = await adapterOnline();
    sim.respondOnce(/^POST \/community\/create\//, json({ id: COMMUNITY, subject: 'Bairro' }));
    sim.respondOnce(/^POST \/community\/createSubGroup\//, json({ id: GROUP, subject: 'Feira' }));
    for (let i = 0; i < 5; i++) sim.respondOnce(/^POST \/community\/(?!create)/, json({}));
    sim.respondOnce(/^GET \/community\/subGroups\//, json([{ id: GROUP, subject: 'Feira' }]));
    sim.respondOnce(
      /^GET \/community\/requestParticipants\//,
      json([{ jid: '100000000000004@lid', request_time: 1765360800 }]),
    );

    const community = await provider.createCommunity(ref, { name: 'Bairro' });
    expect(community).toMatchObject({ address: COMMUNITY, isCommunity: true });
    const sub = await provider.createCommunityGroup(ref, COMMUNITY, {
      name: 'Feira',
      participants: [{ phone: ALICE }],
    });
    expect(sub.communityAddress).toBe(COMMUNITY);
    await provider.linkGroup(ref, COMMUNITY, GROUP);
    await provider.unlinkGroup(ref, COMMUNITY, GROUP);
    await provider.setJoinApproval(ref, COMMUNITY, true);
    await provider.setCommunityAddGroups(ref, COMMUNITY, 'admins');
    await provider.answerJoinRequests(ref, COMMUNITY, 'approve', ['100000000000004@lid']);
    expect(await provider.communityGroups(ref, COMMUNITY)).toEqual([
      expect.objectContaining({ address: GROUP, communityAddress: COMMUNITY }),
    ]);
    expect(await provider.joinRequests(ref, COMMUNITY)).toEqual([
      {
        party: expect.objectContaining({ lid: '100000000000004@lid', phone: null }),
        requestedAt: '2025-12-10T10:00:00.000Z',
      },
    ]);

    expect(calls().map((c) => [c.path.split('/').slice(0, 3).join('/'), c.body])).toEqual([
      ['/community/create', { subject: 'Bairro' }],
      [
        '/community/createSubGroup',
        { subject: 'Feira', parentJid: COMMUNITY, participants: ['5511900001111'] },
      ],
      ['/community/linkGroup', { parentJid: COMMUNITY, childJid: GROUP }],
      ['/community/unlinkGroup', { parentJid: COMMUNITY, childJid: GROUP }],
      ['/community/setJoinApprovalMode', { communityJid: COMMUNITY, mode: true }],
      ['/community/setGroupAddMode', { communityJid: COMMUNITY, mode: 'admin_add' }],
      [
        '/community/requestParticipants',
        { communityJid: COMMUNITY, action: 'approve', participants: ['100000000000004@lid'] },
      ],
      ['/community/subGroups', undefined],
      ['/community/requestParticipants', undefined],
    ]);
  });

  it('erros: 403 é recusa do WhatsApp (sem alerta de credencial), 404 é grupo inexistente', async () => {
    const alerts: ProviderAlert[] = [];
    const { sim, provider, ref } = await adapterOnline(alerts);
    sim.respondOnce(/^POST \/group\/updateGroupSubject\//, json({ error: 'not admin' }, 403));
    await expectProviderError(provider.setGroupName(ref, GROUP, 'X'), 'validation_failed');
    sim.respondOnce(/^GET \/group\/findGroupInfos\//, json({ error: 'x' }, 404));
    await expectProviderError(provider.getGroup(ref, GROUP), 'not_found');
    sim.respondOnce(/^POST \/group\/updateParticipant\//, json({ error: 'x' }, 400));
    await expectProviderError(
      provider.updateParticipants(ref, GROUP, 'remove', [{ phone: BOB }]),
      'validation_failed',
    );
    expect(alerts).toEqual([]);
  });

  it('sem rede: endereço que não é de grupo, nome inválido, convite inválido; desconectada', async () => {
    const { sim, provider, ref, calls } = await adapterOnline();
    await expectProviderError(provider.getGroup(ref, '5511900001111@s.whatsapp.net'), 'not_found');
    await expectProviderError(provider.setGroupName(ref, GROUP, ''), 'validation_failed');
    await expectProviderError(provider.inviteInfo(ref, 'abc/../x'), 'validation_failed');
    expect(calls()).toEqual([]);

    const other = new WhatsMiauProvider({
      apiKey: sim.apiKey,
      ingressUrl: INGRESS_URL,
      ingressSecret: INGRESS_SECRET,
      fetch: sim.fetch,
    });
    const { ref: offline } = await other.create();
    await expectProviderError(other.listGroups(offline), 'instance_disconnected');
    expect(calls()).toEqual([]);
  });
});
