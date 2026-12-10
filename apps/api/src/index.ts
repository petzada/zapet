// Entrada do Worker da API (D-55). O `withSentry` liga o Sentry por requisição a partir dos
// bindings; sem `SENTRY_DSN`, ele fica desligado e a API responde igual.
import * as Sentry from '@sentry/cloudflare';
import { createApp } from './app.js';
import type { Env } from './env.js';
import { sentryOptions } from './sentry.js';

// Durable Objects do wrangler.jsonc: a classe precisa sair do módulo principal.
export { SandboxInstance } from './sandbox/durable-object.js';

const app = createApp();

export default Sentry.withSentry<Env>((env) => sentryOptions(env), {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
} satisfies ExportedHandler<Env>);
