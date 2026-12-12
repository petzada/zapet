// Marca do link de conexão no painel (F7-02, F7-02b, D-14, D-135), em `/dashboard/brand`, pela sessão.
// Contrato em `@zapet/contracts` (`dashboard-team.ts`).
//
// - `GET    /dashboard/brand`               → nome, cor, logo e endereço (`<slug>.zapet.dev`)
// - `PATCH  /dashboard/brand`               → `{ display_name?, accent_color? }` (hex validado)
// - `PUT    /dashboard/brand/logo`          → imagem crua (PNG, JPEG ou WebP, até 256 KB) → R2
// - `GET    /dashboard/brand/logo`          → a imagem, para a prévia do painel
// - `DELETE /dashboard/brand/logo`
// - `GET    /dashboard/brand/subdomain/check?slug=` → o endereço serve? (não muda nada)
// - `PUT    /dashboard/brand/subdomain`     → `{ slug }`: passa a usar `<slug>.zapet.dev`
// - `DELETE /dashboard/brand/subdomain`     → volta para `conectar.zapet.dev` (quarentena de 30 dias)
//
// Do Agentes 3 em diante (`402 plan_upgrade_required` abaixo). Escrita: dono e administrador
// (`403 permission_denied` para membro), conferido pela sessão do painel.
//
// O domínio próprio da agência (Cloudflare for SaaS) saiu na F7-02b (issue #78): no lugar, o
// subdomínio nosso, sem custo por endereço.
import type { BrandBody, BrandUpdateRequest } from '@zapet/contracts';
import { BRAND_LOGO_MAX_BYTES } from '@zapet/contracts';
import { loadPlan } from '@zapet/db';
import { type Context, Hono } from 'hono';
import { type DashboardEnv, dashboardSession } from '../dashboard/session.js';
import { ApiError } from '../errors.js';
import type { MediaBucket } from '../media/config.js';
import {
  type BrandRow,
  brandBody,
  checkLogo,
  loadBrand,
  logoKey,
  logoTooLarge,
  normalizeColor,
  normalizeName,
  saveBrand,
} from './brand.js';
import { requireBrandPlan } from './roles.js';
import { readJson } from './routes.js';
import { checkSubdomain, claimSubdomain, loadSubdomain, releaseSubdomain } from './subdomain.js';

const LOGO_EXTENSIONS: Readonly<Record<NonNullable<BrandRow['logo_type']>, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

export function brandRoutes(): Hono<DashboardEnv> {
  const app = new Hono<DashboardEnv>();

  app.use(dashboardSession({ originHint: 'Configure a marca pelo painel.' }));
  app.use(async (c, next) => {
    const plan = await loadPlan(c.get('db'), c.get('tenantId'));
    requireBrandPlan(plan?.state.plan ?? null);
    await next();
  });

  const body = async (c: Context<DashboardEnv>, row?: BrandRow): Promise<BrandBody> => {
    const db = c.get('db');
    const tenantId = c.get('tenantId');
    return brandBody(row ?? (await loadBrand(db, tenantId)), await loadSubdomain(db, tenantId));
  };

  app.get('/', async (c) => noStore(c, await body(c)));

  app.patch('/', async (c) => {
    const input = (await readJson(c.req.raw)) as Record<keyof BrandUpdateRequest, unknown>;
    const fields: Partial<BrandRow> = {};
    if ('display_name' in input) fields.display_name = normalizeName(input.display_name);
    if ('accent_color' in input) fields.accent_color = normalizeColor(input.accent_color);
    return noStore(c, await body(c, await saveBrand(c.get('db'), c.get('tenantId'), fields)));
  });

  app.put('/logo', async (c) => {
    const bucket = requireBucket(c);
    const length = Number(c.req.header('Content-Length') ?? '0');
    if (length > BRAND_LOGO_MAX_BYTES) throw logoTooLarge();
    const bytes = await readLimited(c.req.raw, BRAND_LOGO_MAX_BYTES);
    const type = checkLogo(bytes, c.req.header('Content-Type'));
    const tenantId = c.get('tenantId');
    const previous = await loadBrand(c.get('db'), tenantId);
    const key = logoKey(tenantId);
    await bucket.put(key, bytes, { httpMetadata: { contentType: type } });
    const saved = await saveBrand(c.get('db'), tenantId, {
      logo_key: key,
      logo_type: type,
      logo_size: bytes.byteLength,
      logo_updated_at: new Date(),
    });
    if (previous.logo_key) await bucket.delete(previous.logo_key).catch(() => undefined);
    return noStore(c, await body(c, saved));
  });

  app.get('/logo', async (c) => {
    const brand = await loadBrand(c.get('db'), c.get('tenantId'));
    return logoResponse(requireBucket(c), brand, 'private, max-age=60');
  });

  app.delete('/logo', async (c) => {
    const tenantId = c.get('tenantId');
    const previous = await loadBrand(c.get('db'), tenantId);
    const saved = await saveBrand(c.get('db'), tenantId, {
      logo_key: null,
      logo_type: null,
      logo_size: null,
      logo_updated_at: null,
    });
    if (previous.logo_key) {
      await requireBucket(c)
        .delete(previous.logo_key)
        .catch(() => undefined);
    }
    return noStore(c, await body(c, saved));
  });

  app.get('/subdomain/check', async (c) => {
    const slug = c.req.query('slug') ?? '';
    return noStore(c, await checkSubdomain(c.get('db'), c.get('tenantId'), slug));
  });

  app.put('/subdomain', async (c) => {
    await claimSubdomain(c.get('db'), c.get('tenantId'), (await readJson(c.req.raw)).slug);
    return noStore(c, await body(c));
  });

  app.delete('/subdomain', async (c) => {
    await releaseSubdomain(c.get('db'), c.get('tenantId'));
    return noStore(c, await body(c));
  });

  return app;
}

/** Bucket do R2. Sem ele, o logo não tem onde morar: a rota não existe. */
function requireBucket(c: Context<DashboardEnv>): MediaBucket {
  const bucket = c.env?.MEDIA_BUCKET as unknown as MediaBucket | undefined;
  if (!bucket) {
    throw new ApiError('not_found', {
      detail: 'O envio de logo não está disponível agora.',
      hint: 'A marca continua com o nome e a cor; tente o logo mais tarde.',
    });
  }
  return bucket;
}

/**
 * Logo servido com o tipo gravado (sempre PNG, JPEG ou WebP) e cabeçalhos que impedem o navegador
 * de interpretar o arquivo como outra coisa.
 */
export async function logoResponse(
  bucket: Pick<MediaBucket, 'get'>,
  brand: BrandRow,
  cacheControl: string,
): Promise<Response> {
  const object = brand.logo_key ? await bucket.get(brand.logo_key) : null;
  if (!object || !brand.logo_type) {
    throw new ApiError('not_found', {
      detail: 'Esta conta não tem logo.',
      hint: 'Envie o logo em Time e marca, no painel.',
    });
  }
  return new Response(object.body, {
    status: 200,
    headers: {
      'Content-Type': brand.logo_type,
      'Content-Length': String(object.size),
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
      // Aberto direto na aba, o navegador mostra a imagem com nome neutro; nunca como página.
      'Content-Disposition': `inline; filename="logo.${LOGO_EXTENSIONS[brand.logo_type]}"`,
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'cross-origin',
    },
  });
}

/** Lê o corpo sem passar do limite (o `Content-Length` pode mentir ou faltar). */
async function readLimited(request: Request, max: number): Promise<Uint8Array> {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw logoTooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function noStore(c: Context<DashboardEnv>, payload: unknown): Response {
  c.header('Cache-Control', 'no-store');
  return c.json(payload, 200);
}
