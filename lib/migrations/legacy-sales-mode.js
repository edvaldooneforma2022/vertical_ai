'use strict';

/**
 * A2.5 — Migração legada sales_mode (short_urls) -> tenant_assistants.sales_mode (autoridade).
 *
 * Conservador e idempotente:
 *  - só backfilla tenant_assistants.sales_mode onde está NULL (unset);
 *  - preserva qualquer valor já existente no assistente;
 *  - não cria linhas, não dropa colunas;
 *  - mapeia por api_key (identidade do assistente). Se o mapeamento real for por
 *    short_code, ajustar MAP_BY_SHORT_CODE / o JOIN abaixo.
 *
 * Default do runner é DRY-RUN (só leitura). Execução exige --apply --confirm + backup.
 * Ver tools/apply-legacy-sales-mode-migration.js e migrations/20261222_legacy_sales_mode.sql.
 */

const MAP_BY_SHORT_CODE = false;

function isSqlite(db) {
  return db && /Database/i.test(db.constructor && db.constructor.name || '');
}

// A coluna autoritativa deve ser NULLável (sem DEFAULT) para o backfill funcionar.
// O runtime (getEffectiveSalesMode) aplica 'auto' quando NULL.
const COLUMN_DDL = 'sales_mode VARCHAR(20)';

const COUNT_SQL = `
  SELECT COUNT(*) AS c
  FROM tenant_assistants ta
  WHERE ta.sales_mode IS NULL
    AND EXISTS (
      SELECT 1 FROM short_urls s
      WHERE s.api_key = ta.api_key AND s.sales_mode IS NOT NULL
    )`;

const UPDATE_SQLITE = `
  UPDATE tenant_assistants
  SET sales_mode = (
    SELECT s.sales_mode FROM short_urls s
    WHERE s.api_key = tenant_assistants.api_key AND s.sales_mode IS NOT NULL
    LIMIT 1
  )
  WHERE sales_mode IS NULL
    AND EXISTS (SELECT 1 FROM short_urls s2
      WHERE s2.api_key = tenant_assistants.api_key AND s2.sales_mode IS NOT NULL)`;

const UPDATE_PG = `
  UPDATE tenant_assistants ta
  SET sales_mode = s.sales_mode
  FROM short_urls s
  WHERE s.api_key = ta.api_key
    AND ta.sales_mode IS NULL
    AND s.sales_mode IS NOT NULL`;

async function up(db, opts = {}) {
  const dryRun = opts.dryRun !== false;
  const sqlite = isSqlite(db);

  if (dryRun) {
    // Somente leitura: nada é escrito, inclusive backup.
    const c = sqlite
      ? db.prepare(COUNT_SQL).get().c
      : (await db.query(COUNT_SQL)).rows[0].c;
    return { ok: true, dryRun: true, changes: Number(c), dialect: sqlite ? 'sqlite' : 'pg' };
  }

  // Aplica: garante coluna (idempotente), backup original, depois backfill.
  if (sqlite) {
    const info = db.prepare('PRAGMA table_info(tenant_assistants)').all();
    if (!info.some((c) => c.name === 'sales_mode')) {
      db.exec(`ALTER TABLE tenant_assistants ADD COLUMN ${COLUMN_DDL}`);
    }
    db.exec(`CREATE TABLE IF NOT EXISTS _migration_a25_backup_assistants (
      assistant_id TEXT PRIMARY KEY,
      sales_mode_old TEXT,
      backed_up_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`);
    // Captura o ORIGINAL uma única vez (não sobrescreve em reexecução).
    db.prepare(`INSERT OR IGNORE INTO _migration_a25_backup_assistants (assistant_id, sales_mode_old)
      SELECT id, sales_mode FROM tenant_assistants`).run();
    const r = db.prepare(UPDATE_SQLITE).run();
    return { ok: true, dryRun: false, changes: r.changes, dialect: 'sqlite' };
  }

  await db.query(`ALTER TABLE tenant_assistants ADD COLUMN IF NOT EXISTS ${COLUMN_DDL}`);
  await db.query(`CREATE TABLE IF NOT EXISTS _migration_a25_backup_assistants (
    assistant_id TEXT PRIMARY KEY,
    sales_mode_old TEXT,
    backed_up_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  await db.query(`INSERT INTO _migration_a25_backup_assistants (assistant_id, sales_mode_old)
    SELECT id, sales_mode FROM tenant_assistants ON CONFLICT (assistant_id) DO NOTHING`);
  const r = await db.query(UPDATE_PG);
  return { ok: true, dryRun: false, changes: r.rowCount || 0, dialect: 'pg' };
}

async function down(db, opts = {}) {
  const dryRun = opts.dryRun !== false;
  const sqlite = isSqlite(db);
  if (dryRun) return { ok: true, dryRun: true, changes: 0, restored: 0 };

  let restored = 0;
  if (sqlite) {
    const r = db.prepare(`UPDATE tenant_assistants
      SET sales_mode = (SELECT b.sales_mode_old FROM _migration_a25_backup_assistants b
        WHERE b.assistant_id = tenant_assistants.id)
      WHERE EXISTS (SELECT 1 FROM _migration_a25_backup_assistants b
        WHERE b.assistant_id = tenant_assistants.id)`).run();
    restored = r.changes;
  } else {
    const r = await db.query(`UPDATE tenant_assistants ta
      SET sales_mode = b.sales_mode_old
      FROM _migration_a25_backup_assistants b
      WHERE b.assistant_id = ta.id`);
    restored = r.rowCount || 0;
  }
  return { ok: true, dryRun: false, restored };
}

module.exports = { up, down, MAP_BY_SHORT_CODE };
