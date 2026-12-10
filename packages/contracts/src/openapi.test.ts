import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateTypes } from '../scripts/codegen.ts';
import { GENERATED_TYPES_PATH, type JsonObject, lintOpenApi } from '../scripts/openapi.ts';
import { ERROR_CATALOG, isErrorCode, problemTypeUrl } from './errors.js';
import { PAGE_LIMIT_DEFAULT, PAGE_LIMIT_MAX } from './pagination.js';
import { collectMediaExamples, createValidator, resolveRef } from './test-helpers.js';

const validator = createValidator();
const { doc } = validator;

describe('openapi.yaml', () => {
  it('passa no lint do Redocly sem nenhum problema', async () => {
    const problems = await lintOpenApi();
    const summary = problems.map((p) => `${p.severity} ${p.ruleId}: ${p.message}`);
    expect(summary).toEqual([]);
  });

  it('src/generated/schemas.ts está em dia com a OpenAPI', async () => {
    expect(readFileSync(GENERATED_TYPES_PATH, 'utf8')).toBe(await generateTypes());
  });
});

describe('exemplos da OpenAPI', () => {
  const examples = collectMediaExamples(doc);

  it('existem exemplos de erro, de webhook e de resposta', () => {
    expect(examples.length).toBeGreaterThanOrEqual(8);
  });

  it.each(examples.map((e) => [e.where, e] as const))('%s respeita o schema', (_where, example) => {
    const validate = validator.compile(example.schema);
    const ok = validate(example.value);
    expect(validate.errors ?? []).toEqual([]);
    expect(ok).toBe(true);
  });

  it('todo exemplo de erro bate com o catálogo (status, title e type)', () => {
    const problems = examples
      .filter((e) => e.where.startsWith('#/components/responses/Problem'))
      .map((e) => e.value as { code: string; status: number; title: string; type: string });
    expect(problems.length).toBeGreaterThan(0);
    for (const problem of problems) {
      if (!isErrorCode(problem.code)) throw new Error(`code fora do catálogo: ${problem.code}`);
      const entry = ERROR_CATALOG[problem.code];
      expect(problem.status).toBe(entry.status);
      expect(problem.title).toBe(entry.title);
      expect(problem.type).toBe(problemTypeUrl(problem.code));
    }
  });
});

describe('schema Problem (D-21, D-93.3)', () => {
  const validate = validator.schema('Problem');
  const base = {
    type: 'https://docs.zapet.com.br/errors/not_found',
    title: 'Não encontrado',
    status: 404,
    detail: 'A instância inst_x não existe neste projeto.',
    instance: '/v1/instances/inst_x',
    code: 'not_found',
    request_id: 'req_abc123',
  };

  it('aceita um erro completo', () => {
    expect(validate(base)).toBe(true);
  });

  it('recusa `code` fora do catálogo fechado', () => {
    expect(validate({ ...base, code: 'something_new' })).toBe(false);
  });

  it('recusa o campo `message` (o texto vai em `detail`)', () => {
    expect(validate({ ...base, message: 'x' })).toBe(false);
  });

  it.each(['type', 'title', 'status', 'detail', 'instance', 'code', 'request_id'])(
    'exige `%s`',
    (field) => {
      const { [field as keyof typeof base]: _removed, ...rest } = base;
      expect(validate(rest)).toBe(false);
    },
  );

  it('recusa `type` fora da doc de erros e `request_id` sem prefixo', () => {
    expect(validate({ ...base, type: 'https://example.com/errors/not_found' })).toBe(false);
    expect(validate({ ...base, request_id: 'abc123' })).toBe(false);
  });
});

describe('schema WebhookEvent (D-93.6)', () => {
  const validate = validator.schema('WebhookEvent');
  const messageReceived = (
    resolveRef(doc, { $ref: '#/components/examples/WebhookMessageReceived' }) as {
      value: JsonObject;
    }
  ).value;

  it('recusa `source` desconhecido', () => {
    expect(validate({ ...messageReceived, source: 'email' })).toBe(false);
  });

  it('recusa `created_at` fora de UTC', () => {
    expect(validate({ ...messageReceived, created_at: '2026-12-10T11:32:08-03:00' })).toBe(false);
  });

  it('recusa `id` sem o prefixo `evt_` e telefone fora do E.164', () => {
    expect(validate({ ...messageReceived, id: '2bN7xR' })).toBe(false);
    expect(validate({ ...messageReceived, connected_phone: '11999990000' })).toBe(false);
  });

  it('exige todos os campos do envelope', () => {
    const { redelivered: _removed, ...rest } = messageReceived;
    expect(validate(rest)).toBe(false);
  });
});

describe('paginação (D-50, D-93.14)', () => {
  const parameters = (doc.components as { parameters: Record<string, JsonObject> }).parameters;

  it('define starting_after, ending_before, since e limit', () => {
    const names = Object.values(parameters).map((p) => p.name);
    expect(names).toEqual(
      expect.arrayContaining(['limit', 'starting_after', 'ending_before', 'since']),
    );
  });

  it('limit da OpenAPI bate com as constantes do pacote', () => {
    const schema = parameters.Limit?.schema as { default: number; maximum: number };
    expect(schema.default).toBe(PAGE_LIMIT_DEFAULT);
    expect(schema.maximum).toBe(PAGE_LIMIT_MAX);
  });

  it('ListEnvelope exige data e has_more', () => {
    const validate = validator.schema('ListEnvelope');
    expect(validate({ data: [], has_more: false })).toBe(true);
    expect(validate({ data: [] })).toBe(false);
  });
});
