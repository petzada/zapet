// @zapet/provider: único lugar que conhece o fornecedor de WhatsApp (D-02).
// O resto do monorepo usa só a interface `Provider`; em teste, o `FakeProvider`.
export * from './errors.js';
export * from './fake.js';
export * from './groups.js';
export * from './inbound.js';
export * from './types.js';
export * from './validation.js';
export * from './webhook-envelope.js';
export * from './whatsmiau.js';
