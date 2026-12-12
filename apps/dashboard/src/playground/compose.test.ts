import { describe, expect, it } from 'vitest';
import { codeSnippets, compose, type Draft, emptyDraft } from './compose';
import { duration, formatPhone, httpText, samePhone, thousands } from './format';

const context = {
  apiOrigin: 'https://api.zapet.dev/',
  docsUrl: 'https://docs.zapet.dev',
  instanceId: 'inst_7Kx2aP9',
};
const draft = (patch: Partial<Draft>): Draft => ({ ...emptyDraft('+55 11 99999-0000'), ...patch });
const snippet = (id: string, snippets: ReturnType<typeof codeSnippets>): string =>
  snippets.find((item) => item.id === id)?.text ?? '';

describe('compose', () => {
  it('texto vira { to, text }', () => {
    expect(compose(draft({ text: 'Oi' }))).toEqual({
      body: { to: '+55 11 99999-0000', text: 'Oi' },
      missing: null,
    });
  });

  it('diz o que falta e ainda devolve o corpo para o código acompanhar', () => {
    expect(compose(draft({ to: ' ', text: 'Oi' })).missing).toBe('Falta o número em "Para".');
    expect(compose(draft({ text: '' })).missing).toBe('Escreva a mensagem.');
    const doc = compose(draft({ type: 'document', url: 'https://x.test/a.pdf' }));
    expect(doc.missing).toBe('Falta o nome do arquivo.');
    expect(doc.body?.document?.url).toBe('https://x.test/a.pdf');
  });

  it('mídia, localização, contato e reação seguem o MessageSendRequest', () => {
    expect(
      compose(draft({ type: 'image', url: ' https://x.test/a.jpg ', caption: 'Promo' })).body,
    ).toEqual({
      to: '+55 11 99999-0000',
      image: { url: 'https://x.test/a.jpg', caption: 'Promo' },
    });
    expect(
      compose(draft({ type: 'audio', url: 'https://x.test/a.ogg', voice: true })).body,
    ).toEqual({ to: '+55 11 99999-0000', audio: { url: 'https://x.test/a.ogg', voice: true } });
    const place = compose(draft({ type: 'location', latitude: '-23,56', longitude: '-46.65' }));
    expect(place).toEqual({
      body: { to: '+55 11 99999-0000', location: { latitude: -23.56, longitude: -46.65 } },
      missing: null,
    });
    expect(compose(draft({ type: 'location', latitude: '91', longitude: '0' })).missing).toMatch(
      /Latitude/,
    );
    expect(
      compose(draft({ type: 'contact', contactName: 'Ana', contactPhone: '11 98888-7777' })).body,
    ).toEqual({ to: '+55 11 99999-0000', contact: { name: 'Ana', phone: '11 98888-7777' } });
    expect(compose(draft({ type: 'reaction', messageId: 'msg_1', emoji: '👍' })).body).toEqual({
      to: '+55 11 99999-0000',
      reaction: { message_id: 'msg_1', emoji: '👍' },
    });
  });

  it('botões, lista e enquete ainda estão fechados (D-120): sem corpo', () => {
    for (const type of ['buttons', 'list', 'poll'] as const) {
      const result = compose(draft({ type }));
      expect(result.body).toBeNull();
      expect(result.missing).toMatch(/ainda não está liberado/);
    }
  });
});

describe('codeSnippets', () => {
  const body = { to: '+55 11 99999-0000', text: "Oi, d'Ávila!" };

  it('JavaScript usa o SDK com o id da instância', () => {
    const js = snippet('js', codeSnippets(body, context));
    expect(js).toContain(`import { Zapet } from 'zapet';`);
    expect(js).toContain('await zapet.messages.send("inst_7Kx2aP9", {');
    expect(js).toContain('  to: "+55 11 99999-0000",');
    expect(js).toContain(`  text: "Oi, d'Ávila!",`);
  });

  it('Python e curl chamam a rota pública e leem a key do ambiente', () => {
    const snippets = codeSnippets(body, context);
    const python = snippet('python', snippets);
    expect(python).toContain('"https://api.zapet.dev/v1/instances/inst_7Kx2aP9/messages"');
    expect(python).toContain(`os.environ['ZAPET_API_KEY']`);
    expect(python).toContain('"text": "Oi, d\'Ávila!",');
    const curl = snippet('curl', snippets);
    expect(curl).toContain('curl https://api.zapet.dev/v1/instances/inst_7Kx2aP9/messages \\');
    expect(curl).toContain('-H "Authorization: Bearer $ZAPET_API_KEY"');
    // Aspas simples do texto escapadas para o shell.
    expect(curl).toContain(`-d '{"to":"+55 11 99999-0000","text":"Oi, d'\\''Ávila!"}'`);
  });

  it('booleanos viram True em Python', () => {
    const python = snippet(
      'python',
      codeSnippets({ to: '1', audio: { url: 'https://x.test/a.ogg', voice: true } }, context),
    );
    expect(python).toContain('"voice": True,');
  });

  it('o prompt aponta o llms.txt; com erro, vira o prompt de erro com a resposta', () => {
    const normal = codeSnippets(body, context);
    expect(normal[3]?.label).toBe('Prompt p/ IA');
    expect(normal[3]?.text).toContain('https://docs.zapet.dev/llms.txt');

    const response = { code: 'invalid_phone', hint: 'Use DDD + número.' };
    const failed = codeSnippets(body, context, { body, status: 422, response });
    expect(failed[3]?.label).toBe('Prompt do erro');
    expect(failed[3]?.text).toContain('Response: HTTP 422');
    expect(failed[3]?.text).toContain('"hint": "Use DDD + número."');
    const busy = codeSnippets(body, context, { body, status: 503, response: {} });
    expect(busy[3]?.text).toContain('same Idempotency-Key');
  });

  it('nenhum trecho leva key', () => {
    const all = codeSnippets(body, context)
      .map((item) => item.text)
      .join('\n');
    expect(all).not.toMatch(/zp_(live|test)_/);
  });

  it('tipo fechado mostra o aviso no lugar do código', () => {
    expect(snippet('js', codeSnippets(null, context))).toMatch(/ainda não está liberado/);
  });
});

describe('formatos', () => {
  it('telefone, "você", duração, status HTTP e milhar', () => {
    expect(formatPhone('+5511999990000')).toBe('+55 11 99999-0000');
    expect(formatPhone('+551133334444')).toBe('+55 11 3333-4444');
    expect(formatPhone('+447700900123')).toBe('+44 7700900123');
    expect(samePhone('11 99999-0000', '+5511999990000')).toBe(true);
    expect(samePhone('+55 11 99999-0000', '+5511999990000')).toBe(true);
    expect(samePhone('9999-000', '+5511999990000')).toBe(false);
    expect(duration(184)).toBe('184 ms');
    expect(duration(8000)).toBe('8,0 s');
    expect(httpText(201)).toBe('201 Created');
    expect(httpText(422)).toBe('422 Unprocessable');
    expect(thousands(4096)).toBe('4.096');
  });
});
