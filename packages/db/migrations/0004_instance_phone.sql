-- 0004_instance_phone: número conectado da instância de produção (F3-04, D-34).
--
-- O fornecedor informa o número quando a instância conecta; o Zapet guarda para devolver em
-- `connected_phone` sem chamar o fornecedor a cada leitura. Fica `NULL` fora de `connected` e em
-- toda instância de teste (o número do sandbox é simulado e sai do id). Trocar de número (D-34)
-- é desconectar e conectar outro na mesma instância: a coluna só muda de valor.
-- Dado de conta, não de mensagem: nunca vai para log (D-40, D-73).
ALTER TABLE public.instances
  ADD COLUMN connected_phone text
    CHECK (connected_phone ~ '^\+[1-9][0-9]{7,14}$'),
  ADD CONSTRAINT instances_phone_only_live_connected
    CHECK (connected_phone IS NULL OR (mode = 'live' AND status = 'connected'));
