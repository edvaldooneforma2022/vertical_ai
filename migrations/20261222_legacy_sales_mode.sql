-- Migração A2.5: legado sales_mode (short_urls) -> tenant_assistants.sales_mode (autoridade)
-- ============================================================================
-- ATENÇÃO: este arquivo é a PLANILHA DE REFERÊNCIA (PostgreSQL). A implementação
-- executável e dialect-aware está em lib/migrations/legacy-sales-mode.js, invocada
-- pelo runner tools/apply-legacy-sales-mode-migration.js.
--
-- REGRA DE OURO: default é DRY-RUN (só leitura + plano). Execução exige
-- --apply --confirm e backup automático. Nunca rodar contra produção sem autorização.
--
-- Semântica A2.3 (autoridade): tenant_assistants.sales_mode > short_urls.sales_mode > 'auto'.
-- Esta migração apenas backfilla NULL no assistente a partir do legado, PRESERVANDO
-- qualquer valor já existente no assistente. Não cria linhas, não dropa colunas.
--
-- Mapeamento: short_urls.api_key == tenant_assistants.api_key (identidade do assistente).
-- Se o mapeamento real for por short_code, ajustar no JS (ver "Mapeamento" abaixo).
-- ============================================================================

-- Snapshot de auditoria/rollback (opcional, criado pelo runner com backup completo)
CREATE TABLE IF NOT EXISTS _migration_a25_backup_assistants (
  assistant_id  TEXT PRIMARY KEY,
  sales_mode_old TEXT,
  backed_up_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Backfill conservador: só onde o assistente ainda é NULL e existe legado não-null.
-- PostgreSQL:
UPDATE tenant_assistants ta
SET sales_mode = s.sales_mode
FROM short_urls s
WHERE s.api_key = ta.api_key
  AND ta.sales_mode IS NULL
  AND s.sales_mode IS NOT NULL;

-- SQLite (equivalente, suportado pelo runner):
-- UPDATE tenant_assistants
-- SET sales_mode = (
--   SELECT s.sales_mode FROM short_urls s
--   WHERE s.api_key = tenant_assistants.api_key AND s.sales_mode IS NOT NULL
--   LIMIT 1
-- )
-- WHERE sales_mode IS NULL
--   AND EXISTS (
--     SELECT 1 FROM short_urls s2
--     WHERE s2.api_key = tenant_assistants.api_key AND s2.sales_mode IS NOT NULL
--   );

-- Idempotência: o WHERE sales_mode IS NULL torna a reexecução sem efeito.
-- Rollback: restaurar tenant_assistants.sales_mode a partir de
-- _migration_a25_backup_assistants (ou do backup completo do runner).
