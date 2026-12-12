// Instâncias da API pública (F2-05, D-18, D-26, D-80, D-93.5, D-93.17). Tudo dentro da
// transação do tenant (`withTenant`), com filtro por `tenant_id` em toda consulta e a RLS como
// segunda barreira (PLANO §1.2 regra 3, D-56, D-121).
//
// Alcance da key (D-76): só o projeto dela (outro projeto = `404`, como um id que não existe) e
// só o modo dela (outro modo = `409 instance_mode_mismatch`, D-93.5). O store recebe a key já
// resolvida pelo `apiKeyAuth` e o uuid interno da instância; a rota cuida do id público.
//
// Instância de teste é do sandbox (D-26): nasce conectada pelo `Provider` do sandbox (hoje o
// `FakeProvider` com `autoConnect`; o Durable Object da F2-06 entra pela mesma porta) e não
// guarda referência de fornecedor. O número simulado sai do próprio id, sempre o mesmo.
//
// Instância de produção (F3-04) nasce no fornecedor real, pela interface `Provider` (D-02), e só
// dentro da franquia da conta: acima dela, `402 quota_exceeded` com o caminho do painel, onde um
// humano confirma o extra com o valor na tela (D-76). A API nunca compra extra sozinha. Trocar de
// número (D-34) é desconectar e conectar outro na mesma instância, sem custo e sem nova vaga.
import { checkNewInstance, type Db, isUuid, type TenantTx } from '@zapet/db';
import {
  FakeProvider,
  type InstanceState,
  isE164,
  type Provider,
  ProviderError,
} from '@zapet/provider';
import { ApiError } from '../errors.js';
import { fromPublicId, toPublicId } from '../ids.js';
import { type ApiKeyAuth, assertSameProject } from '../keys/middleware.js';
import { projectForNewInstance } from '../projects/store.js';

/** Instâncias de teste por projeto (D-93.17). Constante no código (D-110). */
export const MAX_TEST_INSTANCES_PER_PROJECT = 5;
/** Mesmo limite do `CHECK` de `instances.name` na migration 0001. */
export const MAX_INSTANCE_NAME_LENGTH = 100;
export const DEFAULT_TEST_INSTANCE_NAME = 'Instância de teste';
export const DEFAULT_LIVE_INSTANCE_NAME = 'Instância de produção';
export const LIST_LIMIT_DEFAULT = 50;
export const LIST_LIMIT_MAX = 100;

export type InstanceMode = 'test' | 'live';
export type InstanceStatus = 'created' | 'connecting' | 'connected' | 'disconnected';

export interface Instance {
  id: string;
  projectId: string;
  name: string;
  mode: InstanceMode;
  status: InstanceStatus;
  connectedPhone: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Provider do sandbox para uma instância nova, já com o número simulado dela. Injetável: os
 * testes e a F2-06 trocam a implementação sem mexer nas rotas.
 */
export type SandboxProviderFactory = (phone: string) => Provider;

export const fakeSandbox: SandboxProviderFactory = (phone) =>
  new FakeProvider({ autoConnect: { phone } });

/** Fornecedor real da requisição (F3-04). Montado pela rota a partir da configuração. */
export interface LiveContext {
  /** A flag da F3-04 está ligada para a conta (D-109). */
  readonly enabled: boolean;
  /** `null`: fornecedor não configurado no Worker. */
  readonly provider: Provider | null;
}

export const LIVE_DISABLED: LiveContext = { enabled: false, provider: null };

/** Resultado de `connect`: a instância atualizada e o que a pessoa usa para parear. */
export interface ConnectView {
  instance: Instance;
  /** QR como data URI PNG, ou `null` se já conectada. */
  qrCode: string | null;
  /** Código de pareamento, quando pedido com `phone` e disponível (D-107). */
  pairingCode: string | null;
}

export interface QrView {
  instance: Instance;
  qrCode: string | null;
}

export interface ListOptions {
  limit?: string | null;
  startingAfter?: string | null;
  endingBefore?: string | null;
  since?: string | null;
}

export interface InstancePage {
  data: Instance[];
  hasMore: boolean;
}

type InstanceRow = {
  id: string;
  project_id: string;
  name: string;
  mode: InstanceMode;
  status: InstanceStatus;
  provider_instance_name: string | null;
  connected_phone: string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

const COLUMNS =
  'id, project_id, name, mode, status, provider_instance_name, connected_phone, created_at, updated_at';

/**
 * Número simulado de uma instância de teste, em E.164, derivado do id (sempre o mesmo para a
 * mesma instância). Faixa `+55 11 9 0000-xxxx`: nunca recebe nada, o sandbox não sai do Zapet.
 */
export function sandboxPhone(instanceId: string): string {
  const tail = Number.parseInt(instanceId.replace(/-/g, '').slice(-4), 16) % 10_000;
  return `+551190000${String(tail).padStart(4, '0')}`;
}

/**
 * Cria uma instância no projeto da key. De teste: no sandbox, até 5 por projeto. De produção: no
 * fornecedor real, só dentro da franquia (F3-04).
 */
export async function createInstance(
  db: Db,
  auth: ApiKeyAuth,
  rawName: unknown,
  sandbox: SandboxProviderFactory = fakeSandbox,
  live: LiveContext = LIVE_DISABLED,
): Promise<Instance> {
  if (auth.mode !== 'test') return createLiveInstance(db, auth, rawName, live);
  const name = rawName === undefined ? DEFAULT_TEST_INSTANCE_NAME : requireName(rawName);
  return db.withTenant(auth.tenantId, async (tx) => {
    // Serializa criações no mesmo projeto: o teto de 5 não corre entre requisições paralelas.
    await tx.query('SELECT id FROM projects WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [
      auth.tenantId,
      auth.projectId,
    ]);
    // Regra "nenhuma instância sem projeto" (D-80): o projeto da key precisa existir na conta.
    const projectId = await projectForNewInstance(
      tx,
      auth.tenantId,
      toPublicId('proj', auth.projectId),
    );
    const [count] = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM instances
        WHERE tenant_id = $1 AND project_id = $2 AND mode = 'test'`,
      [auth.tenantId, projectId],
    );
    if (Number(count?.n ?? 0) >= MAX_TEST_INSTANCES_PER_PROJECT) {
      throw new ApiError('validation_failed', {
        detail: `O projeto já tem ${MAX_TEST_INSTANCES_PER_PROJECT} instâncias de teste, o máximo por projeto.`,
        hint: 'Exclua uma instância de teste sem uso (DELETE /v1/instances/{id}) ou crie outro projeto no painel.',
      });
    }

    const id = crypto.randomUUID();
    const status = await connectInSandbox(sandbox(sandboxPhone(id)));
    const [row] = await tx.query<InstanceRow>(
      `INSERT INTO instances (id, tenant_id, project_id, mode, name, status)
       VALUES ($1, $2, $3, 'test', $4, $5)
       RETURNING ${COLUMNS}`,
      [id, auth.tenantId, projectId, name, status],
    );
    if (!row) throw new Error('instances: INSERT sem retorno');
    return toInstance(row);
  });
}

/** Sem plano ativo: a mesma resposta de antes da F3-04 para quem ainda não tem a flag. */
function noPlan(): ApiError {
  return new ApiError('payment_required', {
    detail: 'Instância de produção exige um plano ativo.',
    hint: 'Para testar de graça, use uma key zp_test_: a instância de teste conecta na hora.',
  });
}

type NewInstanceDecision = NonNullable<Awaited<ReturnType<typeof checkNewInstance>>>;

/**
 * Reserva de vaga sem resposta do fornecedor há mais que isto é de uma requisição que morreu
 * entre a reserva e a confirmação: a próxima criação da conta libera a vaga. Bem acima do tempo
 * máximo de uma chamada ao fornecedor (15 s).
 */
export const LIVE_RESERVATION_STALE_SECONDS = 300;

/**
 * Instância de produção em três passos, sem transação aberta durante a chamada ao fornecedor
 * (até 15 s): (1) com a assinatura travada (`FOR UPDATE`), confere a franquia e **reserva** a
 * vaga gravando a linha sem `provider_instance_name`; a reserva já conta no uso, então duas
 * criações juntas não passam da franquia. (2) Fora do lock, abre a instância no fornecedor.
 * (3) Confirma a reserva com a referência; se o fornecedor falhou, **estorna** a reserva; se a
 * confirmação falhou, apaga a instância no fornecedor (senão ficaria órfã e cobrando, D-130).
 */
async function createLiveInstance(
  db: Db,
  auth: ApiKeyAuth,
  rawName: unknown,
  live: LiveContext,
): Promise<Instance> {
  if (!live.enabled) throw noPlan();
  if (auth.tenantStatus !== 'active') throw accountSuspended();
  const name = rawName === undefined ? DEFAULT_LIVE_INSTANCE_NAME : requireName(rawName);
  const provider = requireProvider(live);

  // (1) Reserva, com o plano travado só pelo tempo das consultas.
  const reservedId = await db.withTenant(auth.tenantId, async (tx) => {
    // Regra "nenhuma instância sem projeto" (D-80): o projeto da key precisa existir na conta.
    const projectId = await projectForNewInstance(
      tx,
      auth.tenantId,
      toPublicId('proj', auth.projectId),
    );
    // Reservas abandonadas (a requisição morreu no meio) não seguram a vaga para sempre.
    await tx.query(
      `DELETE FROM instances
        WHERE tenant_id = $1 AND mode = 'live' AND provider_instance_name IS NULL
          AND created_at < now() - make_interval(secs => $2)`,
      [auth.tenantId, LIVE_RESERVATION_STALE_SECONDS],
    );
    // Trava a assinatura até o fim desta transação: quem chega junto espera e já conta a reserva.
    const decision = await checkNewInstance(tx, auth.tenantId);
    if (!decision) throw noPlan();
    if (decision.kind !== 'included') throw quotaExceeded(decision);
    const [row] = await tx.query<{ id: string }>(
      `INSERT INTO instances (tenant_id, project_id, mode, name, status)
       VALUES ($1, $2, 'live', $3, 'created')
       RETURNING id`,
      [auth.tenantId, projectId, name],
    );
    if (!row) throw new Error('instances: INSERT sem retorno');
    return String(row.id);
  });

  // (2) Fornecedor, fora de qualquer transação.
  let ref: string;
  try {
    ref = (await provider.create()).ref;
  } catch (error) {
    await releaseReservation(db, auth, reservedId).catch(() => undefined);
    throw fromProviderError(error);
  }

  // (3) Confirma a reserva com a referência do fornecedor.
  try {
    const [row] = await db.withTenant(auth.tenantId, (tx) =>
      tx.query<InstanceRow>(
        `UPDATE instances SET provider_instance_name = $3, updated_at = now()
          WHERE tenant_id = $1 AND id = $2 AND provider_instance_name IS NULL
          RETURNING ${COLUMNS}`,
        [auth.tenantId, reservedId, ref],
      ),
    );
    // Sem linha: a reserva foi excluída (DELETE) ou dada por abandonada no meio do caminho.
    if (!row) throw new Error('instances: reserva de vaga sumiu antes da confirmação');
    return toInstance(row);
  } catch (error) {
    await provider.delete(ref).catch(() => undefined);
    await releaseReservation(db, auth, reservedId).catch(() => undefined);
    throw error;
  }
}

/** Estorna a reserva de vaga (só se ainda não foi confirmada com a referência do fornecedor). */
async function releaseReservation(db: Db, auth: ApiKeyAuth, instanceId: string): Promise<void> {
  await db.withTenant(auth.tenantId, (tx) =>
    tx.query(
      `DELETE FROM instances
        WHERE tenant_id = $1 AND id = $2 AND mode = 'live' AND provider_instance_name IS NULL`,
      [auth.tenantId, instanceId],
    ),
  );
}

/** `402 quota_exceeded` (D-76): a API e o MCP nunca criam acima da franquia. O extra custa o unitário do plano (D-134). */
function quotaExceeded(decision: Exclude<NewInstanceDecision, { kind: 'included' }>): ApiError {
  const detail = `A franquia da conta é de ${decision.allowance} ${
    decision.allowance === 1 ? 'instância' : 'instâncias'
  } de produção, e todas estão em uso.`;
  switch (decision.kind) {
    case 'extra_required':
      return new ApiError('quota_exceeded', {
        detail,
        hint: `Confirme um número extra no painel, em Instâncias, pelo unitário do plano ${decision.planName}: ${brl(decision.extraCents)}/mês, pró-rata (D-134). Pela API, nenhuma instância é criada acima da franquia.`,
      });
    case 'extras_limit_reached':
      return new ApiError('quota_exceeded', {
        detail: `${detail} A conta chegou ao teto de ${decision.limit} extras sem análise.`,
        hint: 'Fale com o suporte pelo painel para analisar mais extras, ou exclua uma instância sem uso.',
      });
    case 'contact_sales':
      return new ApiError('quota_exceeded', {
        detail,
        hint: 'Fale com a equipe comercial pelo painel para ampliar o contrato, ou exclua uma instância sem uso.',
      });
  }
}

function brl(cents: number): string {
  return `R$ ${(cents / 100).toFixed(2).replace('.', ',')}`;
}

function accountSuspended(): ApiError {
  return new ApiError('account_suspended', {
    detail: 'A conta está suspensa: instâncias de produção não podem ser criadas nem conectadas.',
    hint: 'Fale com o suporte pelo painel para revisar a conta. O sandbox (keys zp_test_) segue funcionando.',
  });
}

function requireProvider(live: LiveContext): Provider {
  if (live.provider) return live.provider;
  throw new ApiError('provider_unavailable', {
    detail: 'O WhatsApp de produção está indisponível no momento.',
    hint: 'Tente de novo em alguns minutos. Se repetir, mande o request_id ao suporte.',
    retryAfter: 60,
  });
}

/** A instância da key, lida numa transação curta e sem lock (`404`/`409` como em toda rota). */
async function readForKey(db: Db, auth: ApiKeyAuth, instanceId: string): Promise<InstanceRow> {
  return db.withTenant(auth.tenantId, (tx) => findForKey(tx, auth, instanceId));
}

/**
 * Fornecedor e referência para falar com uma instância de produção. A chamada ao fornecedor
 * acontece fora de transação (até 15 s sem segurar conexão nem lock); o resultado é gravado
 * depois, numa transação curta, por `saveLive`. A flag da F3-04 vale também aqui: com ela
 * desligada para a conta, nada chega ao fornecedor (D-109).
 */
function liveTarget(
  auth: ApiKeyAuth,
  row: InstanceRow,
  live: LiveContext,
  options: { requireActive?: boolean } = {},
): { provider: Provider; ref: string } {
  if (!live.enabled) throw noPlan();
  if (options.requireActive && auth.tenantStatus !== 'active') throw accountSuspended();
  const provider = requireProvider(live);
  return { provider, ref: providerRef(row) };
}

/**
 * Grava o estado lido no fornecedor. Relê a linha travada: se ela sumiu no meio do caminho, o
 * `findForKey` responde `404`; se trocou de referência (não acontece hoje), nada é gravado.
 */
async function saveLive(
  db: Db,
  auth: ApiKeyAuth,
  instanceId: string,
  ref: string,
  state: InstanceState,
  phone: string | null,
  requested = false,
): Promise<Instance> {
  return db.withTenant(auth.tenantId, async (tx) => {
    const row = await findForKey(tx, auth, instanceId, true);
    if (row.provider_instance_name !== ref) return toInstance(row);
    return saveStatus(tx, auth, row, statusFromLive(state, row.status), phone, requested);
  });
}

/**
 * Inicia (ou retoma) a conexão e devolve o QR e, com `phone`, o código de pareamento (D-107).
 * No sandbox, a instância reconecta na hora, sem QR (D-26).
 */
export async function connectInstance(
  db: Db,
  auth: ApiKeyAuth,
  instanceId: string,
  rawPhone: unknown,
  live: LiveContext = LIVE_DISABLED,
): Promise<ConnectView> {
  const row = await readForKey(db, auth, instanceId);
  if (row.mode === 'test') {
    pairingPhone(rawPhone);
    const instance = await db.withTenant(auth.tenantId, async (tx) =>
      saveStatus(tx, auth, await findForKey(tx, auth, instanceId, true), 'connected', null),
    );
    return { instance, qrCode: null, pairingCode: null };
  }
  const { provider, ref } = liveTarget(auth, row, live, { requireActive: true });
  const phone = pairingPhone(rawPhone);
  let state: InstanceState;
  let qrCode: string | null;
  let pairingCode: string | null;
  let connectedPhone: string | null = null;
  try {
    const result = await provider.connect(ref, phone === undefined ? {} : { phone });
    state = result.state;
    qrCode = result.qr?.image ?? null;
    pairingCode = result.pairingCode;
    if (state === 'connected') connectedPhone = (await provider.status(ref)).phone;
  } catch (error) {
    throw fromProviderError(error);
  }
  const instance = await saveLive(db, auth, instanceId, ref, state, connectedPhone);
  return { instance, qrCode, pairingCode };
}

/** QR atual. `null` quando a instância já está conectada (ou sem conexão aberta). */
export async function instanceQr(
  db: Db,
  auth: ApiKeyAuth,
  instanceId: string,
  live: LiveContext = LIVE_DISABLED,
): Promise<QrView> {
  const row = await readForKey(db, auth, instanceId);
  if (row.mode === 'test') return { instance: toInstance(row), qrCode: null };
  const { provider, ref } = liveTarget(auth, row, live);
  let qrCode: string | null;
  let state: InstanceState;
  let phone: string | null = null;
  try {
    qrCode = (await provider.qr(ref))?.image ?? null;
    if (qrCode !== null) {
      state = 'awaiting_scan';
    } else {
      // Sem QR: ou conectou, ou a conexão não está aberta. O status diz qual.
      const status = await provider.status(ref);
      state = status.state;
      phone = status.phone;
    }
  } catch (error) {
    throw fromProviderError(error);
  }
  return { instance: await saveLive(db, auth, instanceId, ref, state, phone), qrCode };
}

/** Estado lido agora no fornecedor (produção) e gravado; no sandbox, o que está no banco. */
export async function refreshInstanceStatus(
  db: Db,
  auth: ApiKeyAuth,
  instanceId: string,
  live: LiveContext = LIVE_DISABLED,
): Promise<Instance> {
  const row = await readForKey(db, auth, instanceId);
  if (row.mode === 'test') return toInstance(row);
  const { provider, ref } = liveTarget(auth, row, live);
  let state: InstanceState;
  let phone: string | null;
  try {
    ({ state, phone } = await provider.status(ref));
  } catch (error) {
    throw fromProviderError(error);
  }
  return saveLive(db, auth, instanceId, ref, state, phone);
}

/**
 * Encerra a sessão do WhatsApp e mantém a instância (a vaga segue da conta). Para trocar de
 * número (D-34), desconecte e conecte o outro número na mesma instância, sem custo.
 */
export async function disconnectInstance(
  db: Db,
  auth: ApiKeyAuth,
  instanceId: string,
  live: LiveContext = LIVE_DISABLED,
): Promise<Instance> {
  const row = await readForKey(db, auth, instanceId);
  if (row.mode === 'test') {
    return db.withTenant(auth.tenantId, async (tx) =>
      saveStatus(tx, auth, await findForKey(tx, auth, instanceId, true), 'disconnected', null),
    );
  }
  const { provider, ref } = liveTarget(auth, row, live);
  try {
    await provider.disconnect(ref);
  } catch (error) {
    throw fromProviderError(error);
  }
  return saveLive(db, auth, instanceId, ref, 'disconnected', null, true);
}

/**
 * Grava status e número. O número só fica guardado em produção e conectada.
 *
 * Episódio de queda (F3-10, migration 0007): em produção, sair de `connected` sem ninguém pedir
 * (o status, o QR ou o connect leram a queda antes do Cron) abre o episódio com o número que caiu,
 * para o Cron avisar do mesmo jeito. Voltar a `connected` ou desconectar de propósito
 * (`requested`) fecha o episódio.
 */
async function saveStatus(
  tx: TenantTx,
  auth: ApiKeyAuth,
  row: InstanceRow,
  status: InstanceStatus,
  phone: string | null,
  requested = false,
): Promise<Instance> {
  const connectedPhone =
    row.mode === 'live' && status === 'connected' && phone !== null && isE164(phone) ? phone : null;
  if (status === row.status && connectedPhone === (row.connected_phone ?? null)) {
    return toInstance(row);
  }
  const episode =
    row.mode !== 'live'
      ? 'keep'
      : status === 'connected' || requested
        ? 'close'
        : row.status === 'connected'
          ? 'open'
          : 'keep';
  const [updated] = await tx.query<InstanceRow>(
    `UPDATE instances
        SET status = $3, connected_phone = $4, updated_at = now(),
            down_since = CASE $5::text WHEN 'close' THEN NULL
                                       WHEN 'open' THEN COALESCE(down_since, now())
                                       ELSE down_since END,
            down_phone = CASE $5::text WHEN 'close' THEN NULL
                                       WHEN 'open' THEN CASE WHEN down_since IS NULL
                                                             THEN connected_phone ELSE down_phone END
                                       ELSE down_phone END,
            down_notified_at = CASE $5::text WHEN 'close' THEN NULL ELSE down_notified_at END
      WHERE tenant_id = $1 AND id = $2
      RETURNING ${COLUMNS}`,
    [auth.tenantId, row.id, status, connectedPhone, episode],
  );
  if (!updated) throw new Error('instances: UPDATE sem retorno');
  return toInstance(updated);
}

/** `phone` opcional do corpo de `connect`, em E.164 (D-107). */
function pairingPhone(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const phone = typeof raw === 'string' ? raw.trim() : '';
  if (!isE164(phone)) {
    throw new ApiError('invalid_phone', {
      detail: '`phone` precisa estar no formato E.164.',
      hint: 'Envie o número com + e DDI, ex.: "+5511999999999", ou omita para receber só o QR.',
    });
  }
  return phone;
}

/**
 * Referência no fornecedor. Sem ela, a instância é uma vaga reservada cuja criação no fornecedor
 * ainda está em andamento (`createLiveInstance`): responde `503` com `Retry-After` curto.
 */
function providerRef(row: InstanceRow): string {
  if (row.provider_instance_name === null) {
    throw new ApiError('provider_unavailable', {
      detail: 'A instância ainda está sendo criada no WhatsApp de produção.',
      hint: 'Tente de novo em alguns segundos.',
      retryAfter: 5,
    });
  }
  return row.provider_instance_name;
}

/** Estado do provider → status público. Desconectada que nunca conectou segue `created`. */
function statusFromLive(state: InstanceState, current: InstanceStatus): InstanceStatus {
  switch (state) {
    case 'connected':
      return 'connected';
    case 'connecting':
    case 'awaiting_scan':
      return 'connecting';
    case 'disconnected':
      return current === 'created' ? 'created' : 'disconnected';
  }
}

/**
 * Falha do fornecedor real em problem+json, sem texto nem payload do fornecedor (D-02). `not_found`
 * do fornecedor não é `404` aqui: a instância existe no Zapet, quem falhou foi o outro lado.
 */
function fromProviderError(error: unknown): unknown {
  if (!(error instanceof ProviderError)) return error;
  switch (error.code) {
    case 'invalid_phone':
      return new ApiError('invalid_phone', {
        detail: 'O número do pareamento não foi aceito.',
        hint: 'Envie o número com + e DDI, ex.: "+5511999999999".',
      });
    case 'validation_failed':
      return new ApiError('validation_failed', {
        detail: 'O fornecedor do WhatsApp recusou o pedido.',
        hint: 'Confira os dados enviados. Se repetir, mande o request_id ao suporte.',
      });
    case 'instance_disconnected':
      return new ApiError('instance_disconnected', {
        detail: 'A instância não está conectada.',
        hint: 'Conecte de novo com POST /v1/instances/{instance_id}/connect.',
      });
    case 'rate_limited':
      return new ApiError('rate_limited', {
        detail: 'Muitas chamadas ao WhatsApp em pouco tempo.',
        hint: 'Espere o tempo do Retry-After e tente de novo.',
        retryAfter: error.retryAfter ?? 30,
      });
    case 'not_found':
    case 'provider_unavailable':
      return new ApiError('provider_unavailable', {
        detail: 'O WhatsApp de produção não respondeu.',
        hint: 'Tente de novo em instantes. Se repetir, mande o request_id ao suporte.',
        retryAfter: error.retryAfter ?? 30,
      });
  }
}

/** Instâncias do projeto e do modo da key, da mais nova para a mais antiga (D-50, D-93.14). */
export async function listInstances(
  db: Db,
  auth: ApiKeyAuth,
  options: ListOptions = {},
): Promise<InstancePage> {
  const limit = parseLimit(options.limit);
  const since = parseSince(options.since);
  const startingAfter = presentOrNull(options.startingAfter);
  const endingBefore = presentOrNull(options.endingBefore);
  if (startingAfter !== null && endingBefore !== null) {
    throw new ApiError('validation_failed', {
      detail: 'Use `starting_after` ou `ending_before`, não os dois juntos.',
      hint: 'Para a próxima página, mande só `starting_after` com o id do último item.',
    });
  }

  return db.withTenant(auth.tenantId, async (tx) => {
    const params: unknown[] = [auth.tenantId, auth.projectId, auth.mode];
    const where = ['tenant_id = $1', 'project_id = $2', 'mode = $3'];
    if (since !== null) {
      params.push(since);
      where.push(`created_at >= $${params.length}`);
    }
    const cursorRaw = startingAfter ?? endingBefore;
    const newer = endingBefore !== null;
    if (cursorRaw !== null) {
      // A comparação fica no banco: o `timestamptz` tem microssegundos e o `Date` do JS não.
      params.push(await findCursor(tx, auth, cursorRaw));
      const op = newer ? '>' : '<';
      where.push(
        `(created_at, id) ${op} (SELECT c.created_at, c.id FROM instances c
                                   WHERE c.tenant_id = $1 AND c.id = $${params.length})`,
      );
    }
    params.push(limit + 1);
    const order = newer ? 'ASC' : 'DESC';
    const rows = await tx.query<InstanceRow>(
      `SELECT ${COLUMNS} FROM instances
        WHERE ${where.join(' AND ')}
        ORDER BY created_at ${order}, id ${order}
        LIMIT $${params.length}`,
      params,
    );
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    if (newer) page.reverse();
    return { data: page.map(toInstance), hasMore };
  });
}

/** Uma instância da key. Outro projeto ou inexistente: `404`; outro modo: `409`. */
export async function getInstance(db: Db, auth: ApiKeyAuth, instanceId: string): Promise<Instance> {
  return db.withTenant(auth.tenantId, async (tx) =>
    toInstance(await findForKey(tx, auth, instanceId)),
  );
}

/** Renomeia. O id não muda, então nada quebra no código de quem usa a instância (D-18). */
export async function renameInstance(
  db: Db,
  auth: ApiKeyAuth,
  instanceId: string,
  rawName: unknown,
): Promise<Instance> {
  return db.withTenant(auth.tenantId, async (tx) => {
    // A instância é conferida antes do nome: id errado responde 404/409, não 422.
    await findForKey(tx, auth, instanceId, true);
    const name = requireName(rawName);
    const [row] = await tx.query<InstanceRow>(
      `UPDATE instances SET name = $3, updated_at = now()
        WHERE tenant_id = $1 AND id = $2
        RETURNING ${COLUMNS}`,
      [auth.tenantId, instanceId, name],
    );
    if (!row) throw new Error('instances: UPDATE sem retorno');
    return toInstance(row);
  });
}

/** Exclui. A de teste some na hora (sem os 7 dias da produção, `instancias.html`). */
export async function deleteInstance(db: Db, auth: ApiKeyAuth, instanceId: string): Promise<void> {
  await db.withTenant(auth.tenantId, async (tx) => {
    const row = await findForKey(tx, auth, instanceId, true);
    if (row.provider_instance_name !== null) {
      // Instância com número de verdade precisa sair do fornecedor e guardar a Inbox por 7 dias
      // (`instancias.html`): isso chega numa fatia própria. Apagar só a linha deixaria a vaga
      // órfã no fornecedor, cobrando (D-130).
      throw new ApiError('validation_failed', {
        detail: 'A exclusão de instância de produção ainda não está disponível pela API.',
        hint: 'Para liberar o número, desconecte com POST /v1/instances/{instance_id}/disconnect. A vaga continua sua.',
      });
    }
    await tx.query('DELETE FROM instances WHERE tenant_id = $1 AND id = $2', [
      auth.tenantId,
      instanceId,
    ]);
  });
}

/**
 * A instância pelo uuid, no tenant da key. Ordem das checagens: existe no tenant → é do projeto
 * da key (senão `404`, a mesma resposta de "não existe") → é do modo da key (senão `409`).
 */
async function findForKey(
  tx: TenantTx,
  auth: ApiKeyAuth,
  instanceId: string,
  forUpdate = false,
): Promise<InstanceRow> {
  if (!isUuid(instanceId)) notInThisProject(auth);
  const [row] = await tx.query<InstanceRow>(
    `SELECT ${COLUMNS} FROM instances
      WHERE tenant_id = $1 AND id = $2${forUpdate ? ' FOR UPDATE' : ''}`,
    [auth.tenantId, instanceId],
  );
  if (!row) notInThisProject(auth);
  assertSameProject(auth, String(row.project_id));
  if (row.mode !== auth.mode) throw modeMismatch(String(row.id), row.mode);
  return row;
}

/**
 * Id que não existe responde igual a um id de outro projeto (D-76): o mesmo `404` do
 * `assertSameProject`, sem oráculo para saber se a instância existe em outro lugar.
 */
function notInThisProject(auth: ApiKeyAuth): never {
  assertSameProject(auth, '');
  throw new Error('instances: assertSameProject deveria ter lançado');
}

async function findCursor(tx: TenantTx, auth: ApiKeyAuth, raw: string): Promise<string> {
  const uuid = fromPublicId('inst', raw);
  const [row] = uuid
    ? await tx.query<{ id: string }>(
        `SELECT id FROM instances
          WHERE tenant_id = $1 AND project_id = $2 AND mode = $3 AND id = $4`,
        [auth.tenantId, auth.projectId, auth.mode, uuid],
      )
    : [];
  if (!row) {
    throw new ApiError('validation_failed', {
      detail: 'O cursor não é uma instância desta lista.',
      hint: 'Use em `starting_after` ou `ending_before` o `id` de um item recebido nesta lista.',
    });
  }
  return String(row.id);
}

function modeMismatch(instanceId: string, mode: InstanceMode): ApiError {
  const id = toPublicId('inst', instanceId);
  if (mode === 'test') {
    return new ApiError('instance_mode_mismatch', {
      detail: `A instância ${id} é de teste e a key é de produção (zp_live_).`,
      hint: 'Use uma key zp_test_ com esta instância, ou troque ZAPET_INSTANCE_ID pelo id de uma instância de produção.',
    });
  }
  return new ApiError('instance_mode_mismatch', {
    detail: `A instância ${id} é de produção e a key é de teste (zp_test_).`,
    hint: 'Use uma key zp_live_ com esta instância, ou troque ZAPET_INSTANCE_ID pelo id de uma instância de teste.',
  });
}

/** Conecta no sandbox e devolve o status gravado. Falha do provider vira problem+json. */
async function connectInSandbox(provider: Provider): Promise<InstanceStatus> {
  try {
    const created = await provider.create();
    const connected = await provider.connect(created.ref);
    return statusFromState(connected.state);
  } catch (error) {
    if (error instanceof ProviderError) {
      throw new ApiError(error.code, {
        detail: 'O sandbox não conseguiu criar a instância de teste.',
        hint: 'Tente de novo em instantes.',
        ...(error.retryAfter !== undefined && { retryAfter: error.retryAfter }),
      });
    }
    throw error;
  }
}

function statusFromState(state: InstanceState): InstanceStatus {
  switch (state) {
    case 'connected':
      return 'connected';
    case 'connecting':
    case 'awaiting_scan':
      return 'connecting';
    case 'disconnected':
      return 'created';
  }
}

/** Nome sem espaços nas pontas, de 1 a 100 caracteres. */
export function requireName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (!name || [...name].length > MAX_INSTANCE_NAME_LENGTH) {
    throw new ApiError('validation_failed', {
      detail: `O nome da instância precisa ter de 1 a ${MAX_INSTANCE_NAME_LENGTH} caracteres.`,
      hint: 'Envie `name` com o nome de exibição, ex.: "Atendimento da Loja".',
    });
  }
  return name;
}

function parseLimit(raw: string | null | undefined): number {
  const value = presentOrNull(raw);
  if (value === null) return LIST_LIMIT_DEFAULT;
  const n = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > LIST_LIMIT_MAX) {
    throw new ApiError('validation_failed', {
      detail: `\`limit\` precisa ser um número inteiro de 1 a ${LIST_LIMIT_MAX}.`,
      hint: `Omita \`limit\` para receber ${LIST_LIMIT_DEFAULT} itens.`,
    });
  }
  return n;
}

const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function parseSince(raw: string | null | undefined): Date | null {
  const value = presentOrNull(raw);
  if (value === null) return null;
  const date = ISO_UTC_RE.test(value) ? new Date(value) : new Date(Number.NaN);
  if (Number.isNaN(date.getTime())) {
    throw new ApiError('validation_failed', {
      detail: '`since` precisa ser uma data ISO 8601.',
      hint: 'Exemplo: since=2026-12-10T00:00:00Z',
    });
  }
  return date;
}

function presentOrNull(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  return value ? value : null;
}

function toInstance(row: InstanceRow): Instance {
  const id = String(row.id);
  const connected = row.status === 'connected';
  return {
    id,
    projectId: String(row.project_id),
    name: row.name,
    mode: row.mode,
    status: row.status,
    // No sandbox o número é simulado e sai do id; em produção, o que o fornecedor informou.
    connectedPhone: connected
      ? row.mode === 'test'
        ? sandboxPhone(id)
        : row.connected_phone
      : null,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}
