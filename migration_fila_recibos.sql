-- migration_fila_recibos.sql (19/12/2026)
--
-- Recibo automático pelo WhatsApp da Rubia.
-- O app, ao fechar a venda, grava a imagem do recibo no bucket privado `recibos` e põe uma
-- linha em `fila_recibos`. O robô (scripts/whatsapp-rubia.mjs servico), com a service_role,
-- lê a fila, envia do WhatsApp dela para a cliente e marca a situação.
--
-- Travas no banco:
--   * venda_id UNIQUE: uma venda nunca entra duas vezes na fila (nunca 2 recibos).
--   * situacao com CHECK: só os valores que o robô e o app conhecem.
--   * bucket privado: o recibo tem nome e valores da cliente; ninguém abre pela URL.
--   * `authenticated` só insere e lê; quem marca ENVIADO é o robô (service_role ignora RLS).
--
-- Idempotente: pode rodar de novo sem erro.

BEGIN;

CREATE TABLE IF NOT EXISTS public.fila_recibos (
    id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    venda_id    UUID NOT NULL UNIQUE REFERENCES public.vendas(id) ON DELETE CASCADE,
    telefone    TEXT NOT NULL,
    imagem      TEXT NOT NULL,           -- caminho no bucket `recibos`
    legenda     TEXT NOT NULL,
    situacao    TEXT NOT NULL DEFAULT 'PENDENTE'
                CHECK (situacao IN ('PENDENTE', 'ENVIANDO', 'ENVIADO', 'FALHOU', 'DUVIDA', 'VENCIDO')),
    detalhe     TEXT,
    criado_em   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    enviado_em  TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS fila_recibos_pendentes ON public.fila_recibos (criado_em) WHERE situacao = 'PENDENTE';

ALTER TABLE public.fila_recibos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.fila_recibos FROM anon;

DROP POLICY IF EXISTS "fila_recibos_insere" ON public.fila_recibos;
CREATE POLICY "fila_recibos_insere" ON public.fila_recibos FOR INSERT TO authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "fila_recibos_le" ON public.fila_recibos;
CREATE POLICY "fila_recibos_le" ON public.fila_recibos FOR SELECT TO authenticated USING (true);

-- Bucket privado do recibo.
INSERT INTO storage.buckets (id, name, public)
VALUES ('recibos', 'recibos', false)
ON CONFLICT (id) DO UPDATE SET public = false;

DROP POLICY IF EXISTS "recibos_envia" ON storage.objects;
CREATE POLICY "recibos_envia" ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'recibos');

COMMIT;

-- Conferência (rode depois; tem de voltar 1 linha em cada):
-- SELECT count(*) FROM public.fila_recibos;
-- SELECT id, public FROM storage.buckets WHERE id = 'recibos';
