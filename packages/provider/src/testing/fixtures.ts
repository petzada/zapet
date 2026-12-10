// Só para testes (Node): corpos de webhook do WhatsMiau gravados em `fixtures/whatsmiau/`.
// Saem dos exemplos de `fornecedores/wm-webhooks.md` (§4 e §5), com telefone, nome, LID e ids
// trocados por valores fictícios (faixa `+55 11 9 0000-xxxx`, que nunca recebe nada).
import { readFileSync } from 'node:fs';

export function whatsMiauFixture(name: string): Record<string, unknown> {
  const url = new URL(`./fixtures/whatsmiau/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as Record<string, unknown>;
}
