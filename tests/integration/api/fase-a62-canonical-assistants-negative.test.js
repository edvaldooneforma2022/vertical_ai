'use strict';

/**
 * FASE A6.2 — Suíte negativa dedicada, reconciliação do dry-run e prova de zero escrita (SQLite isolado).
 *
 * Nunca acessa data/linkmagico.db*, WAL, SHM, backups reais ou banco de produção.
 * Todas as fixtures rodam em arquivos SQLite efêmeros dentro de os.tmpdir().
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const migration = require('../../../lib/migrations/canonical-assistants');

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const TENANT_MISSING = '99999999-9999-4999-8999-999999999999';

const KEY_A = 'LMV7-A62-KEY-AAAA';
const KEY_B = 'LMV7-A62-KEY-BBBB';

const sha256 = v => crypto.createHash('sha256').update(String(v)).digest('hex');

const tempDirs = [];

function createIsolatedSqliteDb({ relaxedConstraints = true, legacyNoShortCode = false } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-a62-neg-'));
    tempDirs.push(dir);
    const dbFile = path.join(dir, 'isolated.db');
    if (path.resolve(dbFile).includes(path.resolve(__dirname, '../../../data'))) {
        throw new Error('Abortado: caminho não isolado');
    }

    const sqlite = new Database(dbFile);
    sqlite.pragma('journal_mode = WAL');

    sqlite.exec(`
        CREATE TABLE tenants (
            id TEXT PRIMARY KEY,
            name TEXT,
            email TEXT,
            plan TEXT DEFAULT 'business',
            status TEXT DEFAULT 'active',
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE api_keys (
            id TEXT PRIMARY KEY,
            tenant_id TEXT,
            tenant_uuid TEXT,
            key_value TEXT NOT NULL,
            key_hash TEXT NOT NULL,
            active INTEGER DEFAULT 1,
            status TEXT DEFAULT 'active',
            revoked_at TEXT,
            expires_at TEXT,
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE short_urls (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            short_code ${relaxedConstraints ? 'TEXT' : 'TEXT UNIQUE NOT NULL'},
            api_key TEXT NOT NULL,
            ${legacyNoShortCode ? '' : 'tenant_uuid TEXT,'}
            long_url TEXT NOT NULL,
            robot_name TEXT,
            sales_url TEXT,
            instructions TEXT,
            sales_mode TEXT DEFAULT 'auto',
            status TEXT DEFAULT 'active',
            created_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE tenant_assistants (
            id TEXT PRIMARY KEY,
            api_key TEXT NOT NULL,
            ${legacyNoShortCode ? '' : 'tenant_uuid TEXT,'}
            ${legacyNoShortCode ? '' : (relaxedConstraints ? 'short_code TEXT,' : 'short_code TEXT UNIQUE,')}
            name TEXT NOT NULL,
            sales_url TEXT NOT NULL,
            instructions TEXT DEFAULT '',
            sales_mode TEXT DEFAULT 'auto',
            status TEXT DEFAULT 'active',
            created_at TEXT DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        );
    `);

    const adapter = {
        sqlite,
        dbFile,
        query: async (text, params = []) => {
            const sqliteQuery = text.replace(/\$(\d+)/g, '?');
            const lower = sqliteQuery.toLowerCase().trimStart();
            if (lower.startsWith('select') || lower.startsWith('pragma')) {
                return { rows: sqlite.prepare(sqliteQuery).all(params) };
            }
            const info = sqlite.prepare(sqliteQuery).run(params);
            return { rows: [{ id: info.lastInsertRowid }], changes: info.changes };
        }
    };

    const close = () => {
        try { sqlite.close(); } catch (_) {}
    };

    return { sqlite, db: adapter, dbFile, close };
}

function seedBaseTenantsAndKeys(sqlite) {
    sqlite.prepare(`INSERT INTO tenants (id, name, plan, status) VALUES (?, 'Tenant A', 'business', 'active')`).run(TENANT_A);
    sqlite.prepare(`INSERT INTO tenants (id, name, plan, status) VALUES (?, 'Tenant B', 'business', 'active')`).run(TENANT_B);
    sqlite.prepare(
        `INSERT INTO api_keys (id, tenant_id, tenant_uuid, key_value, key_hash, active, status) VALUES (?, ?, ?, ?, ?, 1, 'active')`
    ).run('ak_a', TENANT_A, TENANT_A, KEY_A, sha256(KEY_A));
    sqlite.prepare(
        `INSERT INTO api_keys (id, tenant_id, tenant_uuid, key_value, key_hash, active, status) VALUES (?, ?, ?, ?, ?, 1, 'active')`
    ).run('ak_b', TENANT_B, TENANT_B, KEY_B, sha256(KEY_B));
}

function snapshotSqliteState(sqlite) {
    const schemaObjects = sqlite
        .prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name`)
        .all();
    const tables = schemaObjects.filter(o => o.type === 'table' && !o.name.startsWith('sqlite_')).map(o => o.name);
    const data = {};
    const columns = {};
    const indexes = {};
    for (const table of tables) {
        data[table] = sqlite.prepare(`SELECT * FROM "${table}"`).all();
        columns[table] = sqlite.prepare(`PRAGMA table_info("${table}")`).all();
        indexes[table] = sqlite.prepare(`PRAGMA index_list("${table}")`).all();
    }
    return { schemaObjects, tables, columns, indexes, data };
}

afterAll(() => {
    for (const dir of tempDirs) {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
});

describe('A6.2 — 10 testes negativos isolados de identidade canônica', () => {
    test('1. API key sem correspondência é bloqueada e classificada como noApiKeyMatch', async () => {
        const ctx = createIsolatedSqliteDb();
        try {
            seedBaseTenantsAndKeys(ctx.sqlite);
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url, robot_name, sales_url) VALUES (?, ?, NULL, ?, ?, ?)`
            ).run('scNoMatch', 'LMV7-UNMATCHED-KEY', 'https://example.com/1', 'Bot 1', 'https://example.com/1');

            const dry = await migration.up(ctx.db, { dryRun: true });
            expect(dry.ok).toBe(true);
            expect(dry.noApiKeyMatch).toBe(1);
            expect(dry.blocked).toBe(1);
            expect(dry.skipped).toBe(1);
            expect(dry.predictedInserts).toBe(0);
            expect(dry.reconciliation.balanced).toBe(true);

            const apply = await migration.up(ctx.db, { dryRun: false });
            expect(apply.ok).toBe(true);
            expect(apply.inserted).toBe(0);
            expect(apply.updated).toBe(0);
            expect(apply.attached).toBe(0);
            expect(apply.skipped).toBe(1);
            expect(ctx.sqlite.prepare(`SELECT COUNT(*) AS c FROM tenant_assistants`).get().c).toBe(0);
        } finally {
            ctx.close();
        }
    });

    test('2. API key duplicada falha fechado e classifica duplicateApiKey', async () => {
        const ctx = createIsolatedSqliteDb();
        try {
            seedBaseTenantsAndKeys(ctx.sqlite);
            const dupKey = 'LMV7-DUP-KEY-0001';
            ctx.sqlite.prepare(
                `INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES (?, ?, ?, ?, 1, 'active')`
            ).run('ak_dup1', TENANT_A, dupKey, sha256(dupKey));
            ctx.sqlite.prepare(
                `INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES (?, ?, ?, ?, 1, 'active')`
            ).run('ak_dup2', TENANT_B, dupKey, sha256(dupKey));
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url, robot_name, sales_url) VALUES (?, ?, NULL, ?, ?, ?)`
            ).run('scDupKey', dupKey, 'https://example.com/2', 'Bot 2', 'https://example.com/2');

            const dry = await migration.up(ctx.db, { dryRun: true });
            expect(dry.duplicateApiKey).toBe(1);
            expect(dry.blocked).toBe(1);
            expect(dry.skipped).toBe(1);
            expect(dry.reconciliation.balanced).toBe(true);

            const apply = await migration.up(ctx.db, { dryRun: false });
            expect(apply.inserted).toBe(0);
            expect(apply.skipped).toBe(1);
            expect(ctx.sqlite.prepare(`SELECT COUNT(*) AS c FROM tenant_assistants`).get().c).toBe(0);
        } finally {
            ctx.close();
        }
    });

    test('3. tenant inexistente é bloqueado tanto via short_urls.tenant_uuid quanto via api_keys.tenant_id', async () => {
        const ctx = createIsolatedSqliteDb();
        try {
            seedBaseTenantsAndKeys(ctx.sqlite);
            const keyOrphanTenant = 'LMV7-ORPHAN-TENANT';
            ctx.sqlite.prepare(
                `INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES (?, ?, ?, ?, 1, 'active')`
            ).run('ak_missing_t', TENANT_MISSING, keyOrphanTenant, sha256(keyOrphanTenant));

            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url, robot_name, sales_url) VALUES (?, ?, ?, ?, ?, ?)`
            ).run('scMiss1', KEY_A, TENANT_MISSING, 'https://example.com/3a', 'Bot 3a', 'https://example.com/3a');
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url, robot_name, sales_url) VALUES (?, ?, NULL, ?, ?, ?)`
            ).run('scMiss2', keyOrphanTenant, 'https://example.com/3b', 'Bot 3b', 'https://example.com/3b');

            const dry = await migration.up(ctx.db, { dryRun: true });
            expect(dry.missingTenant).toBe(2);
            expect(dry.blocked).toBe(2);
            expect(dry.skipped).toBe(2);
            expect(dry.reconciliation.balanced).toBe(true);

            const apply = await migration.up(ctx.db, { dryRun: false });
            expect(apply.inserted).toBe(0);
            expect(apply.skipped).toBe(2);
            expect(ctx.sqlite.prepare(`SELECT COUNT(*) AS c FROM tenant_assistants`).get().c).toBe(0);
        } finally {
            ctx.close();
        }
    });

    test('4. tenant_id nulo em api_keys é bloqueado e classificado como nullTenant', async () => {
        const ctx = createIsolatedSqliteDb();
        try {
            seedBaseTenantsAndKeys(ctx.sqlite);
            const nullKey = 'LMV7-NULL-TENANT';
            ctx.sqlite.prepare(
                `INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES (?, NULL, ?, ?, 1, 'active')`
            ).run('ak_null_t', nullKey, sha256(nullKey));
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url, robot_name, sales_url) VALUES (?, ?, NULL, ?, ?, ?)`
            ).run('scNullT', nullKey, 'https://example.com/4', 'Bot 4', 'https://example.com/4');

            const dry = await migration.up(ctx.db, { dryRun: true });
            expect(dry.nullTenant).toBe(1);
            expect(dry.blocked).toBe(1);
            expect(dry.skipped).toBe(1);
            expect(dry.reconciliation.balanced).toBe(true);

            const apply = await migration.up(ctx.db, { dryRun: false });
            expect(apply.inserted).toBe(0);
            expect(apply.skipped).toBe(1);
            expect(ctx.sqlite.prepare(`SELECT COUNT(*) AS c FROM tenant_assistants`).get().c).toBe(0);
        } finally {
            ctx.close();
        }
    });

    test('5. API key revogada (status=revoked e/ou revoked_at) é bloqueada como invalidApiKey', async () => {
        const ctx = createIsolatedSqliteDb();
        try {
            seedBaseTenantsAndKeys(ctx.sqlite);
            const revStatusKey = 'LMV7-REV-STATUS';
            const revAtKey = 'LMV7-REV-AT';
            ctx.sqlite.prepare(
                `INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES (?, ?, ?, ?, 1, 'revoked')`
            ).run('ak_rev1', TENANT_A, revStatusKey, sha256(revStatusKey));
            ctx.sqlite.prepare(
                `INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status, revoked_at) VALUES (?, ?, ?, ?, 1, 'active', '2026-01-01T00:00:00Z')`
            ).run('ak_rev2', TENANT_B, revAtKey, sha256(revAtKey));

            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES (?, ?, NULL, ?)`
            ).run('scRev1', revStatusKey, 'https://example.com/5a');
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES (?, ?, NULL, ?)`
            ).run('scRev2', revAtKey, 'https://example.com/5b');

            const dry = await migration.up(ctx.db, { dryRun: true });
            expect(dry.invalidApiKey).toBe(2);
            expect(dry.blocked).toBe(2);
            expect(dry.skipped).toBe(2);
            expect(dry.reconciliation.balanced).toBe(true);

            const apply = await migration.up(ctx.db, { dryRun: false });
            expect(apply.inserted).toBe(0);
            expect(apply.skipped).toBe(2);
            expect(ctx.sqlite.prepare(`SELECT COUNT(*) AS c FROM tenant_assistants`).get().c).toBe(0);
        } finally {
            ctx.close();
        }
    });

    test('6. API key inativa (active=0) é bloqueada como invalidApiKey', async () => {
        const ctx = createIsolatedSqliteDb();
        try {
            seedBaseTenantsAndKeys(ctx.sqlite);
            const inactiveKey = 'LMV7-INACTIVE';
            ctx.sqlite.prepare(
                `INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES (?, ?, ?, ?, 0, 'active')`
            ).run('ak_inact', TENANT_A, inactiveKey, sha256(inactiveKey));
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES (?, ?, NULL, ?)`
            ).run('scInact', inactiveKey, 'https://example.com/6');

            const dry = await migration.up(ctx.db, { dryRun: true });
            expect(dry.invalidApiKey).toBe(1);
            expect(dry.blocked).toBe(1);
            expect(dry.skipped).toBe(1);

            const apply = await migration.up(ctx.db, { dryRun: false });
            expect(apply.inserted).toBe(0);
            expect(apply.skipped).toBe(1);
            expect(ctx.sqlite.prepare(`SELECT COUNT(*) AS c FROM tenant_assistants`).get().c).toBe(0);
        } finally {
            ctx.close();
        }
    });

    test('7. API key expirada (passado ou expires_at inválido) é bloqueada como invalidApiKey', async () => {
        const ctx = createIsolatedSqliteDb();
        try {
            seedBaseTenantsAndKeys(ctx.sqlite);
            const expPast = 'LMV7-EXP-PAST';
            const expMalformed = 'LMV7-EXP-BAD';
            ctx.sqlite.prepare(
                `INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status, expires_at) VALUES (?, ?, ?, ?, 1, 'active', '2020-01-01T00:00:00Z')`
            ).run('ak_exp1', TENANT_A, expPast, sha256(expPast));
            ctx.sqlite.prepare(
                `INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status, expires_at) VALUES (?, ?, ?, ?, 1, 'active', 'not-a-valid-date')`
            ).run('ak_exp2', TENANT_B, expMalformed, sha256(expMalformed));

            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES (?, ?, NULL, ?)`
            ).run('scExp1', expPast, 'https://example.com/7a');
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES (?, ?, NULL, ?)`
            ).run('scExp2', expMalformed, 'https://example.com/7b');

            const dry = await migration.up(ctx.db, { dryRun: true });
            expect(dry.invalidApiKey).toBe(2);
            expect(dry.blocked).toBe(2);
            expect(dry.skipped).toBe(2);

            const apply = await migration.up(ctx.db, { dryRun: false });
            expect(apply.inserted).toBe(0);
            expect(apply.skipped).toBe(2);
            expect(ctx.sqlite.prepare(`SELECT COUNT(*) AS c FROM tenant_assistants`).get().c).toBe(0);
        } finally {
            ctx.close();
        }
    });

    test('8. conflito de tenant_uuid bloqueia associação cruzada e protege assistente existente', async () => {
        const ctx = createIsolatedSqliteDb();
        try {
            seedBaseTenantsAndKeys(ctx.sqlite);
            const conflictKey = 'LMV7-CONFLICT-KEY';
            ctx.sqlite.prepare(
                `INSERT INTO api_keys (id, tenant_id, tenant_uuid, key_value, key_hash, active, status) VALUES (?, ?, ?, ?, ?, 1, 'active')`
            ).run('ak_conf', TENANT_A, TENANT_B, conflictKey, sha256(conflictKey));

            // 8a: short_urls declara TENANT_A mas api_key KEY_B pertence a TENANT_B
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES (?, ?, ?, ?)`
            ).run('scConf1', KEY_B, TENANT_A, 'https://example.com/8a');

            // 8b: api_key possui tenant_id != tenant_uuid
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES (?, ?, NULL, ?)`
            ).run('scConf2', conflictKey, 'https://example.com/8b');

            // 8c: tenant_assistants já pertence ao TENANT_B para scConf3 enquanto short_url declara TENANT_A
            ctx.sqlite.prepare(
                `INSERT INTO tenant_assistants (id, api_key, tenant_uuid, short_code, name, sales_url, status) VALUES (?, ?, ?, ?, ?, ?, 'active')`
            ).run('asst_owner_b', KEY_B, TENANT_B, 'scConf3', 'Assistente B', 'https://example.com/b');
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES (?, ?, ?, ?)`
            ).run('scConf3', KEY_A, TENANT_A, 'https://example.com/8c');

            const dry = await migration.up(ctx.db, { dryRun: true });
            expect(dry.tenantConflict).toBe(3);
            expect(dry.blocked).toBe(3);
            expect(dry.skipped).toBe(3);
            expect(dry.predictedInserts).toBe(0);
            expect(dry.predictedUpdates).toBe(0);

            const apply = await migration.up(ctx.db, { dryRun: false });
            expect(apply.inserted).toBe(0);
            expect(apply.updated).toBe(0);
            expect(apply.skipped).toBe(3);

            // Assistente do Tenant B permanece intacto
            const ownerRow = ctx.sqlite.prepare(`SELECT id, api_key, tenant_uuid FROM tenant_assistants WHERE id = 'asst_owner_b'`).get();
            expect(ownerRow.tenant_uuid).toBe(TENANT_B);
            expect(ownerRow.api_key).toBe(KEY_B);
        } finally {
            ctx.close();
        }
    });

    test('9. short_code duplicado em tenant_assistants e short_urls falha fechado sem criar índice ou mapeamentos inválidos', async () => {
        // 9A: Duplicidade em tenant_assistants pré-índice
        const ctxTa = createIsolatedSqliteDb({ relaxedConstraints: true });
        try {
            seedBaseTenantsAndKeys(ctxTa.sqlite);
            ctxTa.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES (?, ?, ?, ?)`
            ).run('scDupTA', KEY_A, TENANT_A, 'https://example.com/9a');
            ctxTa.sqlite.prepare(
                `INSERT INTO tenant_assistants (id, api_key, tenant_uuid, short_code, name, sales_url, status) VALUES (?, ?, ?, ?, ?, ?, 'active')`
            ).run('ta_dup_1', KEY_A, TENANT_A, 'scDupTA', 'Dup 1', 'https://example.com/9a');
            ctxTa.sqlite.prepare(
                `INSERT INTO tenant_assistants (id, api_key, tenant_uuid, short_code, name, sales_url, status) VALUES (?, ?, ?, ?, ?, ?, 'active')`
            ).run('ta_dup_2', KEY_A, TENANT_A, 'scDupTA', 'Dup 2', 'https://example.com/9a');

            const dry = await migration.up(ctxTa.db, { dryRun: true });
            expect(dry.duplicateShortCode).toBe(1);
            expect(dry.duplicateShortCodeBlocked).toBe(1);
            expect(dry.blocked).toBe(1);
            expect(dry.skipped).toBe(1);
            expect(dry.reconciliation.balanced).toBe(true);

            await expect(migration.up(ctxTa.db, { dryRun: false })).rejects.toThrow(/short_code duplicado/i);
            const idx = ctxTa.sqlite
                .prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_tenant_assistants_short_code'`)
                .get();
            expect(idx).toBeUndefined();
            const backupTbl = ctxTa.sqlite
                .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`)
                .get(migration.BACKUP_TABLE);
            expect(backupTbl).toBeUndefined();
        } finally {
            ctxTa.close();
        }

        // 9B: Duplicidade em short_urls sem UNIQUE constraint é detectada e bloqueada
        const ctxSu = createIsolatedSqliteDb({ relaxedConstraints: true });
        try {
            seedBaseTenantsAndKeys(ctxSu.sqlite);
            ctxSu.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES (?, ?, ?, ?)`
            ).run('scDupSU', KEY_A, TENANT_A, 'https://example.com/9b1');
            ctxSu.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES (?, ?, ?, ?)`
            ).run('scDupSU', KEY_B, TENANT_B, 'https://example.com/9b2');

            const dry = await migration.up(ctxSu.db, { dryRun: true });
            expect(dry.duplicateShortCode).toBe(1);
            expect(dry.duplicateShortCodeBlocked).toBe(2);
            expect(dry.blocked).toBe(2);
            expect(dry.skipped).toBe(2);

            const apply = await migration.up(ctxSu.db, { dryRun: false });
            expect(apply.inserted).toBe(0);
            expect(apply.skipped).toBe(2);
            expect(ctxSu.sqlite.prepare(`SELECT COUNT(*) AS c FROM tenant_assistants`).get().c).toBe(0);
        } finally {
            ctxSu.close();
        }
    });

    test('10. dry-run não grava linhas, colunas, índices ou tabelas colaterais em duas execuções consecutivas', async () => {
        const ctx = createIsolatedSqliteDb();
        try {
            seedBaseTenantsAndKeys(ctx.sqlite);
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url, robot_name, sales_url) VALUES (?, ?, ?, ?, ?, ?)`
            ).run('scDry1', KEY_A, TENANT_A, 'https://example.com/10', 'Bot 10', 'https://example.com/10');
            ctx.sqlite.prepare(
                `INSERT INTO tenant_assistants (id, api_key, name, sales_url, status) VALUES (?, ?, ?, ?, 'active')`
            ).run('legacyDry1', KEY_A, 'Legado A', 'https://example.com/10');

            const before = snapshotSqliteState(ctx.sqlite);
            const run1 = await migration.up(ctx.db, { dryRun: true });
            const between = snapshotSqliteState(ctx.sqlite);
            const run2 = await migration.up(ctx.db, { dryRun: true });
            const downDry = await migration.down(ctx.db, { dryRun: true });
            const after = snapshotSqliteState(ctx.sqlite);

            expect(run1).toEqual(run2);
            expect(downDry.ok).toBe(true);
            expect(downDry.dryRun).toBe(true);
            expect(downDry.backupExists).toBe(false);
            expect(between).toEqual(before);
            expect(after).toEqual(before);
            expect(after.tables).not.toContain(migration.BACKUP_TABLE);
            expect(after.tables).not.toContain(migration.STATE_TABLE);
        } finally {
            ctx.close();
        }
    });
});

describe('A6.2 — Breakdown completo do dry-run e reconciliação numérica sem dupla contagem', () => {
    test('cobre todas as 14 categorias com soma exata e compatibilidade em schema pré-A6', async () => {
        const ctx = createIsolatedSqliteDb({ relaxedConstraints: true });
        try {
            seedBaseTenantsAndKeys(ctx.sqlite);

            const TENANT_C = '33333333-3333-4333-8333-333333333333';
            const TENANT_D = '44444444-4444-4444-8444-444444444444';
            const KEY_C = 'LMV7-A62-KEY-CCCC';
            const KEY_D = 'LMV7-A62-KEY-DDDD';
            ctx.sqlite.prepare(`INSERT INTO tenants (id, name, plan, status) VALUES (?, 'Tenant C', 'business', 'active')`).run(TENANT_C);
            ctx.sqlite.prepare(`INSERT INTO tenants (id, name, plan, status) VALUES (?, 'Tenant D', 'business', 'active')`).run(TENANT_D);
            ctx.sqlite.prepare(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES ('ak_c', ?, ?, ?, 1, 'active')`).run(TENANT_C, KEY_C, sha256(KEY_C));
            ctx.sqlite.prepare(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES ('ak_d', ?, ?, ?, 1, 'active')`).run(TENANT_D, KEY_D, sha256(KEY_D));

            // Chaves negativas
            ctx.sqlite.prepare(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES ('ak_dup_1', ?, 'KEY_DUP', ?, 1, 'active')`).run(TENANT_A, sha256('KEY_DUP'));
            ctx.sqlite.prepare(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES ('ak_dup_2', ?, 'KEY_DUP', ?, 1, 'active')`).run(TENANT_B, sha256('KEY_DUP'));
            ctx.sqlite.prepare(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES ('ak_null', NULL, 'KEY_NULL_T', ?, 1, 'active')`).run(sha256('KEY_NULL_T'));
            ctx.sqlite.prepare(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES ('ak_rev', ?, 'KEY_REV', ?, 1, 'revoked')`).run(TENANT_A, sha256('KEY_REV'));
            ctx.sqlite.prepare(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES ('ak_err', ?, 'KEY_QUERY_ERR', ?, 1, 'active')`).run(TENANT_A, sha256('KEY_QUERY_ERR'));

            // 1) Mapeamento existente sincronizado (1)
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url, status) VALUES ('scExist', ?, ?, 'https://ex.com/e', 'active')`
            ).run(KEY_A, TENANT_A);
            ctx.sqlite.prepare(
                `INSERT INTO tenant_assistants (id, api_key, tenant_uuid, short_code, name, sales_url, status) VALUES ('asst_scExist', ?, ?, 'scExist', 'Exist', 'https://ex.com/e', 'active')`
            ).run(KEY_A, TENANT_A);

            // 2) Update em mapeamento existente fora de sincronia (1) + Update via byId legado (1) = predictedUpdates: 2
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url, status) VALUES ('scUpdSync', ?, ?, 'https://ex.com/u1', 'active')`
            ).run(KEY_A, TENANT_A);
            ctx.sqlite.prepare(
                `INSERT INTO tenant_assistants (id, api_key, tenant_uuid, short_code, name, sales_url, status) VALUES ('asst_upd', ?, NULL, 'scUpdSync', 'Upd1', 'https://ex.com/u1', 'active')`
            ).run(KEY_A);

            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url, status) VALUES ('scUpdById', ?, ?, 'https://ex.com/u2', 'active')`
            ).run(KEY_B, TENANT_B);
            ctx.sqlite.prepare(
                `INSERT INTO tenant_assistants (id, api_key, tenant_uuid, short_code, name, sales_url, status) VALUES ('scUpdById', ?, NULL, NULL, 'Upd2', 'https://ex.com/u2', 'active')`
            ).run(KEY_B);

            // 3) Associação a assistente legado único ativo sem short_code (1)
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('scAttach', ?, ?, 'https://ex.com/att')`
            ).run(KEY_C, TENANT_C);
            ctx.sqlite.prepare(
                `INSERT INTO tenant_assistants (id, api_key, tenant_uuid, short_code, name, sales_url, status) VALUES ('oldLegacyC', ?, NULL, NULL, 'Old C', 'https://ex.com/att', 'active')`
            ).run(KEY_C);

            // 4) Insert de novo assistente (1) + segundo short_code na mesma KEY_C que ja consumiu oldLegacyC (1) = predictedInserts: 2
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('scIns1', ?, ?, 'https://ex.com/i1')`
            ).run(KEY_D, TENANT_D);
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('scIns2', ?, ?, 'https://ex.com/i2')`
            ).run(KEY_C, TENANT_C);

            // 5) Registro ignorado sem short_code (1)
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('', ?, ?, 'https://ex.com/empty')`
            ).run(KEY_A, TENANT_A);

            // 6) API key sem correspondência (1)
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('scNoKey', 'KEY_UNKNOWN', NULL, 'https://ex.com/nk')`
            ).run();

            // 7) API key duplicada (1)
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('scDupK', 'KEY_DUP', NULL, 'https://ex.com/dk')`
            ).run();

            // 8) Tenant ausente (1)
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('scMissT', ?, ?, 'https://ex.com/mt')`
            ).run(KEY_A, TENANT_MISSING);

            // 9) tenant_id nulo (1)
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('scNullT', 'KEY_NULL_T', NULL, 'https://ex.com/nt')`
            ).run();

            // 10) Chave inválida (1)
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('scRevK', 'KEY_REV', NULL, 'https://ex.com/rv')`
            ).run();

            // 11) Conflito de tenant_uuid (1)
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('scConf', ?, ?, 'https://ex.com/cf')`
            ).run(KEY_B, TENANT_A);

            // 12) short_code duplicado (2 linhas em short_urls com mesmo short_code -> duplicateShortCode=1, duplicateShortCodeBlocked=2)
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('scDupCode', ?, ?, 'https://ex.com/d1')`
            ).run(KEY_A, TENANT_A);
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('scDupCode', ?, ?, 'https://ex.com/d2')`
            ).run(KEY_B, TENANT_B);

            // 13) Erro inesperado de query em uma linha específica (1)
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('scErrRow', 'KEY_QUERY_ERR', NULL, 'https://ex.com/err')`
            ).run();

            const wrappedDb = {
                sqlite: ctx.sqlite,
                query: async (text, params = []) => {
                    if (Array.isArray(params) && params.includes('KEY_QUERY_ERR')) {
                        throw new Error('simulated query failure for KEY_QUERY_ERR');
                    }
                    return ctx.db.query(text, params);
                }
            };

            const dry = await migration.up(wrappedDb, { dryRun: true });
            expect(dry.ok).toBe(true);
            expect(dry.dryRun).toBe(true);
            expect(dry.totalShortUrls).toBe(16);

            expect(dry.existingMappings).toBe(1);
            expect(dry.predictedUpdates).toBe(2);
            expect(dry.predictedAttachments).toBe(1);
            expect(dry.predictedInserts).toBe(2);

            expect(dry.missingShortCode).toBe(1);
            expect(dry.noApiKeyMatch).toBe(1);
            expect(dry.duplicateApiKey).toBe(1);
            expect(dry.missingTenant).toBe(1);
            expect(dry.nullTenant).toBe(1);
            expect(dry.invalidApiKey).toBe(1);
            expect(dry.tenantConflict).toBe(1);
            expect(dry.duplicateShortCode).toBe(1);
            expect(dry.duplicateShortCodeBlocked).toBe(2);
            expect(dry.errors).toBe(1);
            expect(dry.blocked).toBe(9);
            expect(dry.skipped).toBe(10);

            // Reconciliacao sem dupla contagem
            expect(
                dry.existingMappings +
                dry.predictedInserts +
                dry.predictedUpdates +
                dry.predictedAttachments +
                dry.skipped
            ).toBe(dry.totalShortUrls);

            expect(
                dry.noApiKeyMatch +
                dry.duplicateApiKey +
                dry.missingTenant +
                dry.nullTenant +
                dry.invalidApiKey +
                dry.tenantConflict +
                dry.duplicateShortCodeBlocked +
                dry.errors
            ).toBe(dry.blocked);

            expect(dry.blocked + dry.missingShortCode).toBe(dry.skipped);
            expect(dry.mappedBeforeRun + dry.missingMappings).toBe(dry.totalShortUrls);
            expect(dry.reconciliation.balanced).toBe(true);
        } finally {
            ctx.close();
        }
    });

    test('schema pré-A6 sem tenant_assistants.short_code retorna breakdown real em dry-run sem alterar schema', async () => {
        const ctx = createIsolatedSqliteDb({ legacyNoShortCode: true });
        try {
            seedBaseTenantsAndKeys(ctx.sqlite);
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, long_url) VALUES ('scLeg1', ?, 'https://ex.com/l1')`
            ).run(KEY_A);
            ctx.sqlite.prepare(
                `INSERT INTO short_urls (short_code, api_key, long_url) VALUES ('scLeg2', 'KEY_MISSING_LEG', 'https://ex.com/l2')`
            ).run();
            ctx.sqlite.prepare(
                `INSERT INTO tenant_assistants (id, api_key, name, sales_url, status) VALUES ('legAsstA', ?, 'Leg A', 'https://ex.com/l1', 'active')`
            ).run(KEY_A);

            const before = snapshotSqliteState(ctx.sqlite);
            const dry = await migration.up(ctx.db, { dryRun: true });
            const after = snapshotSqliteState(ctx.sqlite);

            expect(dry.schemaReady).toBe(false);
            expect(dry.totalShortUrls).toBe(2);
            expect(dry.predictedAttachments).toBe(1);
            expect(dry.noApiKeyMatch).toBe(1);
            expect(dry.blocked).toBe(1);
            expect(dry.skipped).toBe(1);
            expect(dry.reconciliation.balanced).toBe(true);
            expect(after).toEqual(before);
        } finally {
            ctx.close();
        }
    });
});
