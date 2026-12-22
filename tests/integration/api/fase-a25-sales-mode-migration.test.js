const path = require('path');
const fs = require('fs');
const os = require('os');
const Database = require('better-sqlite3');
const migration = require('../../../lib/migrations/legacy-sales-mode');

function makeDb(withColumn) {
  const tmp = path.join(os.tmpdir(), `a25-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.db`);
  const db = new Database(tmp);
  db.exec(`
    CREATE TABLE short_urls (short_code TEXT PRIMARY KEY, api_key TEXT, tenant_uuid TEXT, sales_mode TEXT);
    CREATE TABLE tenant_assistants (
      id TEXT PRIMARY KEY,
      api_key TEXT,
      tenant_uuid TEXT
      ${withColumn ? ', sales_mode TEXT' : ''}
    );
    INSERT INTO short_urls VALUES ('sc1','k1','t1','whatsapp');
    INSERT INTO short_urls VALUES ('sc2','k2','t2','whatsapp');
  `);
  if (withColumn) {
    db.exec(`INSERT INTO tenant_assistants (id, api_key, tenant_uuid, sales_mode) VALUES
      ('a1','k1','t1',NULL),
      ('a2','k2','t2','manual'),
      ('a3','k3','t3',NULL)`);
  } else {
    db.exec(`INSERT INTO tenant_assistants (id, api_key, tenant_uuid) VALUES
      ('a1','k1','t1')`);
  }
  return { db, tmp };
}

describe('A2.5 migração legada sales_mode (SQLite temp)', () => {
  let db, tmp;

  beforeAll(() => {
    ({ db, tmp } = makeDb(true));
  });

  afterAll(() => {
    try { db.close(); } catch (_) {}
    try { fs.unlinkSync(tmp); } catch (_) {}
  });

  const mode = (id) => db.prepare('SELECT sales_mode FROM tenant_assistants WHERE id=?').get(id).sales_mode;

  test('dry-run não escreve e reporta 1 linha a backfillar', async () => {
    const r = await migration.up(db, { dryRun: true });
    expect(r.ok).toBe(true);
    expect(r.dryRun).toBe(true);
    expect(r.changes).toBe(1);
    expect(mode('a1')).toBeNull();
  });

  test('aplica backfill preservando valor existente e sem tocar em assistente sem legado', async () => {
    const r = await migration.up(db, { dryRun: false });
    expect(r.ok).toBe(true);
    expect(r.changes).toBe(1);
    expect(mode('a1')).toBe('whatsapp');   // NULL -> legado
    expect(mode('a2')).toBe('manual');     // existente preservado
    expect(mode('a3')).toBeNull();         // sem legado, permanece NULL
  });

  test('idempotente: segunda aplicação não altera nada', async () => {
    const r = await migration.up(db, { dryRun: false });
    expect(r.changes).toBe(0);
    expect(mode('a1')).toBe('whatsapp');
  });

  test('down restaura o snapshot (a1 volta a NULL)', async () => {
    const r = await migration.down(db, { dryRun: false });
    expect(r.ok).toBe(true);
    expect(r.restored).toBeGreaterThan(0);
    expect(mode('a1')).toBeNull();
    expect(mode('a2')).toBe('manual');
  });
});

describe('A2.5 migração adiciona coluna ausente (SQLite temp)', () => {
  let db, tmp;
  beforeAll(() => { ({ db, tmp } = makeDb(false)); });
  afterAll(() => {
    try { db.close(); } catch (_) {}
    try { fs.unlinkSync(tmp); } catch (_) {}
  });

  test('cria sales_mode e backfilla', async () => {
    const r = await migration.up(db, { dryRun: false });
    expect(r.ok).toBe(true);
    const cols = db.prepare('PRAGMA table_info(tenant_assistants)').all().map((c) => c.name);
    expect(cols).toContain('sales_mode');
    const row = db.prepare('SELECT sales_mode FROM tenant_assistants WHERE id=?').get('a1');
    expect(row.sales_mode).toBe('whatsapp');
  });
});
