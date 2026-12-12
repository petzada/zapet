-- 0026_agent_sandbox_tests: testes do agente no sandbox pelo MCP (F8-07, D-132, D-136).
--
-- Cada `test_agent` chama o modelo de verdade (até 4 chamadas) sem contar cliente na franquia.
-- Para o custo ter teto, o uso do mês guarda quantos testes a conta fez; o limite por mês fica no
-- código (`SANDBOX_TESTS_PER_MONTH`, apps/api/src/mcp/agents.ts), nunca no banco. Só conta:
-- nenhuma coluna guarda conversa, instrução ou resposta (D-40).
--
-- Reversão manual: ALTER TABLE public.agent_usage_monthly DROP COLUMN sandbox_tests;
ALTER TABLE public.agent_usage_monthly
  ADD COLUMN sandbox_tests integer NOT NULL DEFAULT 0 CHECK (sandbox_tests >= 0);
