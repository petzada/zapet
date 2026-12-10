// `chat_id` estável por instância (D-19, D-93.2, W8): LID e telefone do mesmo contato viram uma
// conversa só. O fornecedor às vezes só manda o LID (opaco, nunca convertido em telefone) e só
// depois aprende o número; quando um evento traz os dois juntos, a conversa ganha o que faltava.
//
// - Contato visto primeiro pelo telefone: `chat_id` = SHA-256 de `<instância>:phone:<E.164>`,
//   igual ao do sandbox e do envio. Visto primeiro só pelo LID: `<instância>:address:<lid>`.
// - Se o mesmo contato já tinha duas conversas (uma pelo LID, outra pelo telefone), a mais nova
//   é fundida na mais antiga: o `chat_id` antigo continua valendo e o fundido resolve para ele.
//
// Tudo dentro da transação do tenant, com `tenant_id` em toda consulta (PLANO §1.2 regra 3).
import type { TenantTx } from '@zapet/db';
import type { InboundParty } from '@zapet/provider';
import { chatIdForAddress, chatIdForPhone } from './ids.js';

/** Instância dona do evento, já resolvida pela referência do fornecedor. */
export interface InstanceContext {
  readonly tenantId: string;
  /** Uuid interno da instância. */
  readonly instanceId: string;
  /** Uuid interno do projeto. */
  readonly projectId: string;
  readonly mode: 'live' | 'test';
}

/** O `chat` dos eventos (D-19): nunca leva JID, LID nem endereço do fornecedor. */
export interface PublicChat {
  readonly chat_id: string;
  readonly type: 'user' | 'group';
  readonly phone: string | null;
  readonly name: string | null;
}

type ChatRow = {
  id: string;
  type: 'user' | 'group';
  phone: string | null;
  lid: string | null;
  address: string;
  name: string | null;
  merged_into: string | null;
  created_at: Date | string;
};

const COLUMNS = 'id, type, phone, lid, address, name, merged_into, created_at';
const MAX_NAME_LENGTH = 200;

/** Conversa do contato ou grupo do evento, criada ou unificada se preciso. */
export async function resolveChat(
  tx: TenantTx,
  ctx: InstanceContext,
  party: InboundParty,
): Promise<PublicChat | null> {
  if (party.kind === 'other') return null;
  const name = usableName(party);
  if (party.kind === 'group') return resolveGroup(tx, ctx, party.address, name);
  if (!party.phone && !party.lid) return null;
  return resolveUser(tx, ctx, party.phone, party.lid, party.address, name);
}

/** Endereço do fornecedor de um `chat_id` (para responder), seguindo fusões. `null` se não há. */
export async function findChat(
  tx: TenantTx,
  ctx: InstanceContext,
  chatId: string,
): Promise<{ readonly address: string; readonly chat: PublicChat } | null> {
  let id = chatId;
  for (let hop = 0; hop < 4; hop++) {
    const [row] = await tx.query<ChatRow>(
      `SELECT ${COLUMNS} FROM chats WHERE tenant_id = $1 AND instance_id = $2 AND id = $3`,
      [ctx.tenantId, ctx.instanceId, id],
    );
    if (!row) return null;
    if (row.merged_into === null) return { address: row.address, chat: toPublic(row) };
    id = row.merged_into;
  }
  return null;
}

async function resolveGroup(
  tx: TenantTx,
  ctx: InstanceContext,
  address: string,
  name: string | null,
): Promise<PublicChat> {
  const find = async () =>
    (
      await tx.query<ChatRow>(
        `SELECT ${COLUMNS} FROM chats
          WHERE tenant_id = $1 AND instance_id = $2 AND type = 'group' AND address = $3`,
        [ctx.tenantId, ctx.instanceId, address],
      )
    )[0];
  let row = await find();
  if (!row) {
    // Dois consumidores ao mesmo tempo: quem perde o índice único relê a linha do outro.
    await tx.query(
      `INSERT INTO chats (tenant_id, instance_id, id, type, address, name)
       VALUES ($1, $2, $3, 'group', $4, $5) ON CONFLICT DO NOTHING`,
      [
        ctx.tenantId,
        ctx.instanceId,
        await chatIdForAddress(ctx.instanceId, address),
        address,
        name,
      ],
    );
    row = await find();
    if (!row) throw new Error('events: grupo sumiu depois do insert');
  } else if (name && name !== row.name) {
    await tx.query(
      `UPDATE chats SET name = $4, updated_at = now()
        WHERE tenant_id = $1 AND instance_id = $2 AND id = $3`,
      [ctx.tenantId, ctx.instanceId, row.id, name],
    );
    row = { ...row, name };
  }
  return toPublic(row);
}

async function resolveUser(
  tx: TenantTx,
  ctx: InstanceContext,
  phone: string | null,
  lid: string | null,
  address: string,
  name: string | null,
): Promise<PublicChat> {
  const find = () =>
    tx.query<ChatRow>(
      `SELECT ${COLUMNS} FROM chats
        WHERE tenant_id = $1 AND instance_id = $2 AND type = 'user'
          AND (phone = $3 OR lid = $4)
        ORDER BY created_at, id
        FOR UPDATE`,
      [ctx.tenantId, ctx.instanceId, phone, lid],
    );

  let rows = await find();
  if (rows.length === 0) {
    const id = phone
      ? await chatIdForPhone(ctx.instanceId, phone)
      : await chatIdForAddress(ctx.instanceId, lid as string);
    await tx.query(
      `INSERT INTO chats (tenant_id, instance_id, id, type, phone, lid, address, name)
       VALUES ($1, $2, $3, 'user', $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
      [ctx.tenantId, ctx.instanceId, id, phone, lid, address, name],
    );
    rows = await find();
    if (rows.length === 0) {
      // O id derivado já existia como conversa fundida (caso raro): reabre a mesma linha.
      await tx.query(
        `UPDATE chats SET phone = $4, lid = $5, address = $6, merged_into = NULL, updated_at = now()
          WHERE tenant_id = $1 AND instance_id = $2 AND id = $3`,
        [ctx.tenantId, ctx.instanceId, id, phone, lid, address],
      );
      rows = await find();
    }
  }

  const byPhone = phone ? rows.find((row) => row.phone === phone) : undefined;
  const byLid = lid ? rows.find((row) => row.lid === lid) : undefined;
  // A mais antiga fica: é o `chat_id` que o cliente viu primeiro.
  const winner = rows[0];
  if (!winner) throw new Error('events: conversa sumiu depois do insert');
  const loser = [byPhone, byLid].find((row) => row !== undefined && row.id !== winner.id);

  if (loser) {
    // Libera o telefone e o LID da perdedora antes de passá-los à vencedora (índices únicos).
    await tx.query(
      `UPDATE chats SET phone = NULL, lid = NULL, merged_into = $4, updated_at = now()
        WHERE tenant_id = $1 AND instance_id = $2 AND id = $3`,
      [ctx.tenantId, ctx.instanceId, loser.id, winner.id],
    );
  }

  const next = {
    phone: winner.phone ?? phone,
    lid: winner.lid ?? lid,
    // Com telefone, o endereço de resposta passa a ser o do telefone (o mais estável).
    address: phone && !winner.phone ? address : winner.address,
    name: name ?? winner.name ?? loser?.name ?? null,
  };
  if (
    loser ||
    next.phone !== winner.phone ||
    next.lid !== winner.lid ||
    next.address !== winner.address ||
    next.name !== winner.name
  ) {
    await tx.query(
      `UPDATE chats SET phone = $4, lid = $5, address = $6, name = $7, updated_at = now()
        WHERE tenant_id = $1 AND instance_id = $2 AND id = $3`,
      [ctx.tenantId, ctx.instanceId, winner.id, next.phone, next.lid, next.address, next.name],
    );
  }
  return { chat_id: winner.id, type: 'user', phone: next.phone, name: next.name };
}

/** O `pushName` às vezes é o próprio número (histórico): isso não é nome. */
function usableName(party: InboundParty): string | null {
  const name = party.name?.trim();
  if (!name || /^\+?\d+$/.test(name)) return null;
  return name.slice(0, MAX_NAME_LENGTH);
}

function toPublic(row: ChatRow): PublicChat {
  return { chat_id: row.id, type: row.type, phone: row.phone, name: row.name };
}
