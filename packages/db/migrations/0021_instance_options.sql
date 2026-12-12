-- 0021_instance_options: opções da instância na API pública (F3-11, D-120).
--
-- O fornecedor só aceita mudar as opções (`PUT /instance/update`) e não tem leitura delas, então
-- o Zapet guarda o último valor aceito: `GET /v1/instances/{id}/settings` lê daqui, e o `PATCH`
-- grava aqui só depois do 2xx do fornecedor (instância de produção). Na instância de teste, o
-- valor fica só aqui (o sandbox não tem fornecedor).
--
-- Os padrões são os do fornecedor ao criar a instância sem as opções (tudo desligado).
-- `reject_call_message` é texto escrito pelo cliente para os contatos: nunca vai para log
-- (D-40, D-73).
ALTER TABLE public.instances
  ADD COLUMN reject_calls boolean NOT NULL DEFAULT false,
  ADD COLUMN reject_call_message text
    CHECK (reject_call_message IS NULL OR length(reject_call_message) BETWEEN 1 AND 500),
  ADD COLUMN ignore_groups boolean NOT NULL DEFAULT false,
  ADD COLUMN always_online boolean NOT NULL DEFAULT false,
  ADD COLUMN auto_read boolean NOT NULL DEFAULT false;
