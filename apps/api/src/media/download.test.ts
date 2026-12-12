// `GET /media/:token` com conteúdo de terceiro (F3-21): só imagem, áudio e vídeo abrem no
// navegador; HTML, SVG e o resto vão como anexo binário, e `?download=1` força o anexo.
import { describe, expect, it } from 'vitest';
import type { MediaBucket, MediaObject } from './config.js';
import { mediaDownloadRoutes } from './routes.js';
import { signMediaToken } from './signing.js';

const SECRET = 'segredo-das-urls-da-midia-com-32-caracteres-ou-mais';
const NOW = Date.UTC(2026, 11, 12, 12);

function bucketWith(contentType: string, filename?: string): MediaBucket {
  return {
    put: async () => {},
    head: async () => ({ size: 3 }),
    delete: async () => {},
    get: async (): Promise<MediaObject> => ({
      body: new Response('abc').body as ReadableStream,
      size: 3,
      httpMetadata: { contentType },
      customMetadata: filename ? { filename } : undefined,
    }),
  };
}

async function fetchMedia(contentType: string, filename?: string, query = '') {
  const app = mediaDownloadRoutes({
    config: { bucket: bucketWith(contentType, filename), secret: SECRET, baseUrl: null },
    now: () => NOW,
  });
  const token = await signMediaToken(SECRET, {
    mediaId: crypto.randomUUID(),
    key: 'inbound-media/x/y',
    expiresAt: NOW + 60_000,
  });
  return app.request(`/${token}${query}`);
}

describe('download da mídia (conteúdo de terceiro)', () => {
  it('imagem abre no navegador com o tipo de origem', async () => {
    const res = await fetchMedia('image/jpeg', 'foto.jpg');
    expect(res.headers.get('Content-Type')).toBe('image/jpeg');
    expect(res.headers.get('Content-Disposition')).toMatch(/^inline; filename="foto\.jpg"/);
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('`?download=1` força o anexo', async () => {
    const res = await fetchMedia('image/png', 'foto.png', '?download=1');
    expect(res.headers.get('Content-Disposition')).toMatch(/^attachment; /);
  });

  it('HTML e SVG viram binário em anexo, com o nome escapado', async () => {
    for (const type of ['text/html; charset=utf-8', 'image/svg+xml', 'application/javascript']) {
      const res = await fetchMedia(type, 'x"; filename=evil.html\r\n.pdf');
      expect(res.headers.get('Content-Type')).toBe('application/octet-stream');
      const disposition = res.headers.get('Content-Disposition') ?? '';
      expect(disposition).toMatch(/^attachment; filename="x__ filename=evil\.html__\.pdf"/);
      expect(disposition).not.toMatch(/[\r\n]/);
    }
  });

  it('documento sem nome vai como anexo', async () => {
    const res = await fetchMedia('application/pdf');
    expect(res.headers.get('Content-Type')).toBe('application/pdf');
    expect(res.headers.get('Content-Disposition')).toBe('attachment');
  });
});
