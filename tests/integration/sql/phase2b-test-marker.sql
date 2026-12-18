-- ============================================================================
-- Marker persistente para a suíte PostgreSQL real da Fase 2B
-- ============================================================================
-- ATENÇÃO: execute APENAS na instância/banco exclusivo de testes Render
-- dpg-dchugn8u01pc73cb7mu0-a, banco linkmagico_pg_test.
--
-- Pré-requisitos:
--   - O banco deve estar vazio de dados de produção e conter apenas esta
--     tabela marker (o teste falha se houver outras relações).
--   - O token abaixo deve ser aleatório, alto de entropia e idêntico ao
--     valor de TEST_DB_MARKER_TOKEN no processo de teste.
--   - Não commite o token nem a connection string.
--
-- Uso (exemplo; o token deve vir de um segredo/local, não deste arquivo):
--   psql "$TEST_DATABASE_URL" \
--     -v token="$TEST_DB_MARKER_TOKEN" \
--     -v instance_id=dpg-dchugn8u01pc73cb7mu0-a \
--     -f tests/integration/sql/phase2b-test-marker.sql
--
-- Se o usuário de teste não for o dono da tabela, conceda SELECT:
--   GRANT SELECT ON public.phase2b_test_marker TO "<test_user>";
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.phase2b_test_marker (
    id integer PRIMARY KEY DEFAULT 1,
    token text NOT NULL,
    instance_id text NOT NULL,
    database_name text NOT NULL,
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT phase2b_test_marker_singleton CHECK (id = 1)
);

INSERT INTO public.phase2b_test_marker (id, token, instance_id, database_name, is_active)
VALUES (1, :'token', :'instance_id', 'linkmagico_pg_test', true)
ON CONFLICT (id) DO UPDATE
SET token = EXCLUDED.token,
    instance_id = EXCLUDED.instance_id,
    database_name = EXCLUDED.database_name,
    is_active = true;