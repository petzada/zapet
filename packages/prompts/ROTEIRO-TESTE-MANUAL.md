# Roteiro do teste manual (F5-06, D-93.1)

O "Pronto quando" da F5-06 pede o teste de ponta a ponta no **Lovable**, no **Bolt** e no **Cursor** reais. Repita a cada release do `llms.txt`. Registre o resultado no PR (print ou link do projeto, sem key).

## Antes

1. No painel do Zapet, no projeto interno, crie uma **instância de teste** e uma **key `zp_test_`**. Anote o `inst_...`.
2. Gere os prompts com o id preenchido:
   ```bash
   pnpm --filter @zapet/prompts build
   node -e "import('./packages/prompts/dist/index.js').then(m => console.log(m.buildToolPrompt('lovable', { instanceId: 'inst_...' }).prompt))"
   ```
   Troque `lovable` por `bolt` e `cursor`.
3. Não cole a key em nenhum chat. Ela só entra no formulário de secrets da ferramenta.

## Em cada ferramenta (Lovable, Bolt, Cursor)

1. Projeto novo (no Lovable e no Bolt, com Supabase ligado). Cole o prompt inteiro.
2. Quando a ferramenta pedir, guarde `ZAPET_API_KEY`, `ZAPET_INSTANCE_ID` e, depois do passo 4, `ZAPET_WEBHOOK_SECRET` como secret do servidor.
3. Confira no código gerado: a key só aparece como `Deno.env.get(...)` ou `process.env...` em código de servidor; nenhum `VITE_`/`NEXT_PUBLIC_` com Zapet; `verify_jwt = false` só no `zapet-webhook`.
4. No painel do Zapet, em Webhooks, cadastre `https://<ref>.supabase.co/functions/v1/zapet-webhook` (no Cursor: `npx zapet listen --forward localhost:<porta>/api/zapet/webhook`). Copie o `whsec_...` para o secret.
5. Prova, no app gerado:
   - [ ] Envio para um número comum volta `201` e aparece na lista.
   - [ ] Envio para final `0400` mostra o `hint` do erro na tela.
   - [ ] Envio para final `0500` volta `202` e depois chega `message.failed`.
   - [ ] "Enviar evento de teste" em Webhooks no painel aparece no app; reenviar o mesmo evento não duplica.
   - [ ] Um `curl` no webhook com assinatura errada recebe `400`.
   - [ ] Duplo clique em Enviar não manda duas mensagens (mesma `Idempotency-Key`).
   - [ ] Uma conta nova, que não é admin do app, não vê a lista de mensagens nem consegue enviar.
6. Anote o que a ferramenta errou ou perguntou. Se o prompt precisou de ajuste, corrija em `src/` e rode `pnpm --filter @zapet/prompts test`.

## Receitas de agente (opcional, Claude Code com o MCP)

Cole `recipeMcpPrompt('clinic')` (ou `agency`, `collections`, `dev`) no Claude Code com o MCP do Zapet conectado. Confira que ele cria o agente desligado, testa com `test_agent` e só liga depois do seu "sim".
