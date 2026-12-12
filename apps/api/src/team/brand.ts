// Marca do link de conexão (F7-02, D-14, D-135): nome, cor, logo e domínio próprio, por conta.
// Funções puras de validação (cor, logo) e o acesso ao banco, sempre dentro de `withTenant`.
//
// - Cor: só `#rrggbb`. A página usa a cor só se ela tiver contraste AA (4,5:1) com preto ou com
//   branco; senão, fica a do Zapet ("se não tiver contraste, usamos preto e branco").
// - Logo: PNG, JPEG ou WebP, conferido pelos primeiros bytes (o `Content-Type` tem que bater), até
//   `BRAND_LOGO_MAX_BYTES`. SVG nunca: pode carregar script. Vai para o R2 com chave por conta.
// - Nada de CSS ou HTML livre: a página recebe só valores já validados.
import {
  BRAND_COLOR_PATTERN,
  BRAND_LOGO_MAX_BYTES,
  BRAND_LOGO_TYPES,
  BRAND_NAME_MAX_LENGTH,
  type BrandBody,
  type BrandDomainStatus,
  type BrandLogoType,
} from '@zapet/contracts';
import type { Db, TenantTx } from '@zapet/db';
import { ApiError } from '../errors.js';

/** Contraste mínimo (WCAG AA, texto normal) para a cor de destaque valer. */
export const MIN_CONTRAST = 4.5;
/** Texto sobre a cor: o branco e o "preto" dos tokens do Zapet (`--color-text`). */
export const ON_LIGHT = '#121212';
export const ON_DARK = '#ffffff';
/** Prefixo dos logos no R2 `zapet-media`: o expurgo da mídia não passa por ele. */
export const BRAND_LOGO_PREFIX = 'brand-logos';

// ---- Cor ----

export function normalizeColor(raw: unknown): string | null {
  if (raw === null) return null;
  if (typeof raw !== 'string' || !BRAND_COLOR_PATTERN.test(raw.trim())) {
    throw new ApiError('validation_failed', {
      detail: 'A cor precisa ser um hex de 6 dígitos, como #0e7c66.',
      hint: 'Mande `accent_color` como "#rrggbb", ou `null` para voltar à cor do Zapet.',
    });
  }
  return raw.trim().toLowerCase();
}

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const c = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Texto sobre a cor (o de maior contraste) e se a cor serve. */
export function accentOn(color: string): { on: string; usable: boolean } {
  const light = contrast(color, ON_LIGHT);
  const dark = contrast(color, ON_DARK);
  const on = dark >= light ? ON_DARK : ON_LIGHT;
  return { on, usable: Math.max(light, dark) >= MIN_CONTRAST };
}

// ---- Nome ----

export function normalizeName(raw: unknown): string | null {
  if (raw === null) return null;
  const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  // biome-ignore lint/suspicious/noControlCharactersInRegex: é exatamente o que recusamos.
  if (!name || name.length > BRAND_NAME_MAX_LENGTH || /[\u0000-\u001f\u007f<>]/.test(name)) {
    throw new ApiError('validation_failed', {
      detail: `O nome precisa ter de 1 a ${BRAND_NAME_MAX_LENGTH} caracteres, sem < ou >.`,
      hint: 'É o nome que a pessoa vê na página de conexão, ex.: "Agência Pixel".',
    });
  }
  return name;
}

// ---- Logo ----

/** Tipo de verdade do arquivo pelos primeiros bytes, ou `null` se não for PNG, JPEG nem WebP. */
export function sniffImage(bytes: Uint8Array): BrandLogoType | null {
  const at = (i: number) => bytes[i] ?? -1;
  const ascii = (from: number, text: string) =>
    [...text].every((ch, i) => at(from + i) === ch.charCodeAt(0));
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => at(i) === b)) {
    return 'image/png';
  }
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg';
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp';
  return null;
}

/** Confere o logo enviado: tamanho, `Content-Type` permitido e igual ao conteúdo. */
export function checkLogo(bytes: Uint8Array, declared: string | undefined): BrandLogoType {
  if (bytes.byteLength === 0) {
    throw new ApiError('validation_failed', {
      detail: 'O arquivo do logo veio vazio.',
      hint: 'Envie a imagem no corpo da requisição.',
    });
  }
  if (bytes.byteLength > BRAND_LOGO_MAX_BYTES) throw logoTooLarge();
  const type = (declared ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const sniffed = sniffImage(bytes);
  if (!(BRAND_LOGO_TYPES as readonly string[]).includes(type) || sniffed === null) {
    throw new ApiError('validation_failed', {
      detail: 'O logo precisa ser PNG, JPEG ou WebP. SVG e outros formatos não são aceitos.',
      hint: 'Exporte o logo como PNG quadrado, de até 256 KB.',
    });
  }
  if (sniffed !== type) {
    throw new ApiError('validation_failed', {
      detail: 'O tipo do arquivo não bate com o conteúdo.',
      hint: `O arquivo é ${sniffed}: envie com \`Content-Type: ${sniffed}\`.`,
    });
  }
  return sniffed;
}

export function logoTooLarge(): ApiError {
  return new ApiError('validation_failed', {
    detail: `O logo passa de ${BRAND_LOGO_MAX_BYTES / 1024} KB.`,
    hint: 'Diminua a imagem (um PNG de 256 × 256 costuma ter menos de 50 KB) e envie de novo.',
  });
}

export function logoKey(tenantId: string): string {
  return `${BRAND_LOGO_PREFIX}/${tenantId}/${crypto.randomUUID()}`;
}

// ---- Banco ----

export type BrandRow = {
  display_name: string | null;
  accent_color: string | null;
  logo_key: string | null;
  logo_type: BrandLogoType | null;
  logo_size: number | null;
  logo_updated_at: Date | null;
  custom_domain: string | null;
  domain_status: BrandDomainStatus | null;
  domain_hostname_id: string | null;
};

const COLUMNS =
  'display_name, accent_color, logo_key, logo_type, logo_size, logo_updated_at, custom_domain, domain_status, domain_hostname_id';

const EMPTY: BrandRow = {
  display_name: null,
  accent_color: null,
  logo_key: null,
  logo_type: null,
  logo_size: null,
  logo_updated_at: null,
  custom_domain: null,
  domain_status: null,
  domain_hostname_id: null,
};

export async function readBrand(tx: TenantTx, tenantId: string): Promise<BrandRow> {
  const [row] = await tx.query<BrandRow>(
    `SELECT ${COLUMNS} FROM connect_brands WHERE tenant_id = $1`,
    [tenantId],
  );
  return row ?? EMPTY;
}

export function loadBrand(db: Db, tenantId: string): Promise<BrandRow> {
  return db.withTenant(tenantId, (tx) => readBrand(tx, tenantId));
}

/** Grava as colunas dadas (cria a linha na primeira vez). Devolve a marca inteira. */
export async function saveBrand(
  db: Db,
  tenantId: string,
  fields: Partial<BrandRow>,
): Promise<BrandRow> {
  const entries = Object.entries(fields).filter(([, value]) => value !== undefined);
  return db.withTenant(tenantId, async (tx) => {
    await tx.query(
      'INSERT INTO connect_brands (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING',
      [tenantId],
    );
    if (entries.length > 0) {
      const sets = entries.map(([key], i) => `${key} = $${i + 2}`).join(', ');
      await tx.query(`UPDATE connect_brands SET ${sets}, updated_at = now() WHERE tenant_id = $1`, [
        tenantId,
        ...entries.map(([, value]) => value),
      ]);
    }
    return readBrand(tx, tenantId);
  });
}

export function brandBody(
  row: BrandRow,
  options: { domainAvailable: boolean; cnameTarget: string },
): BrandBody {
  const color = row.accent_color;
  const accent = color ? accentOn(color) : null;
  return {
    display_name: row.display_name,
    accent_color: color,
    accent_on: accent ? accent.on : null,
    accent_usable: accent ? accent.usable : true,
    logo:
      row.logo_key && row.logo_type && row.logo_size
        ? {
            type: row.logo_type,
            size: Number(row.logo_size),
            updated_at: new Date(row.logo_updated_at ?? Date.now()).toISOString(),
          }
        : null,
    domain:
      row.custom_domain && row.domain_status
        ? {
            hostname: row.custom_domain,
            status: row.domain_status,
            cname_target: options.cnameTarget,
          }
        : null,
    domain_available: options.domainAvailable,
  };
}
