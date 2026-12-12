-- 0020_instance_own_lid: LID do próprio número da instância (F8-06, D-138, D-139).
--
-- Em grupo, a menção ao número da instância pode chegar em `contextInfo.mentionedJid` como LID
-- (`...@lid`, opaco), e não como telefone. Para reconhecer "esta mensagem menciona este número",
-- o Zapet guarda o LID do próprio número ao lado do último número conectado (0008). Ele é
-- aprendido dos eventos: do `connection.update`, quando trouxer, ou do eco `fromMe` da própria
-- instância num grupo (o autor é o próprio número). Troca de número zera o LID.
--
-- Como o telefone, o LID é dado pessoal: nunca vai para log (D-40, D-73). A RLS da tabela já vale.
ALTER TABLE public.instance_connections
  ADD COLUMN IF NOT EXISTS lid text CHECK (lid ~ '^[0-9]{1,32}@lid$');
