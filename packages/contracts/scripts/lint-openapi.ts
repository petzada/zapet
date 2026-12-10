// `pnpm lint:openapi`: lint da OpenAPI com o Redocly (regras em redocly.yaml).
// Qualquer problema, inclusive aviso, falha o comando.
import { formatProblems, getTotals } from '@redocly/openapi-core';
import { lintOpenApi } from './openapi.ts';

const problems = await lintOpenApi();
const totals = getTotals(problems);
formatProblems(problems, { format: 'stylish', totals, version: 'openapi-core' });

if (problems.length > 0) {
  process.exitCode = 1;
} else {
  process.stdout.write('openapi.yaml: lint sem problemas.\n');
}
