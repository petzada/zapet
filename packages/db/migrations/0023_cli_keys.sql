-- 0023_cli_keys: origem da API key (F5-02, D-94).
--
-- O `npx zapet login` termina numa key comum do projeto, criada no momento em que o CLI busca o
-- resultado do login (o pedido em si mora num Durable Object e vence em 10 min, sem tabela). A
-- coluna separa essas keys das criadas no painel: a aba API keys › Ferramentas de IA (F5-08)
-- lista as `cli`, e o `zapet logout` só revoga a própria key se ela for `cli`.
--
-- Reversão manual: ALTER TABLE public.api_keys DROP COLUMN source;
ALTER TABLE public.api_keys
  ADD COLUMN source text NOT NULL DEFAULT 'dashboard' CHECK (source IN ('dashboard', 'cli'));
