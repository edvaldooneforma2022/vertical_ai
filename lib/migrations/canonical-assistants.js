'use strict';



const BACKUP_TABLE = '_migration_canonical_assistants_backup';

function isSqlite(db) {
    return Boolean(db && (db.sqlite || /Database/i.test((db.constructor && db.constructor.name) || '')));
}

async function sqliteColumns(db, table) {
    const result = await db.query(`PRAGMA table_info(${table})`);
    return rowsOf(result).map(c => c.name);
}

async function pgColumns(db, table) {
    const result = await db.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = $1`,
        [table]
    );
    return rowsOf(result).map(c => c.column_name);
}

function rowsOf(result) {
    if (!result) return [];
    if (Array.isArray(result)) return result;
    return result.rows || [];
}

async function ensureColumns(db, sqlite) {
    if (sqlite) {
        const ta = await sqliteColumns(db, 'tenant_assistants');
        if (!ta.includes('tenant_uuid')) {
            await db.query(`ALTER TABLE tenant_assistants ADD COLUMN tenant_uuid TEXT`);
        }
        if (!ta.includes('short_code')) {
            await db.query(`ALTER TABLE tenant_assistants ADD COLUMN short_code TEXT`);
        }
        const su = await sqliteColumns(db, 'short_urls');
        if (!su.includes('tenant_uuid')) {
            await db.query(`ALTER TABLE short_urls ADD COLUMN tenant_uuid TEXT`);
        }
        return;
    }

    const ta = await pgColumns(db, 'tenant_assistants');
    if (!ta.includes('tenant_uuid')) {
        await db.query(`ALTER TABLE tenant_assistants ADD COLUMN IF NOT EXISTS tenant_uuid UUID`);
    }
    if (!ta.includes('short_code')) {
        await db.query(`ALTER TABLE tenant_assistants ADD COLUMN IF NOT EXISTS short_code VARCHAR(10)`);
    }
    const su = await pgColumns(db, 'short_urls');
    if (!su.includes('tenant_uuid')) {
        await db.query(`ALTER TABLE short_urls ADD COLUMN IF NOT EXISTS tenant_uuid UUID`);
    }
}

async function createBackup(db, sqlite) {
    if (sqlite) {
        await db.query(`CREATE TABLE IF NOT EXISTS ${BACKUP_TABLE} (
            id TEXT PRIMARY KEY,
            api_key TEXT,
            tenant_uuid TEXT,
            short_code TEXT,
            name TEXT,
            sales_url TEXT,
            instructions TEXT,
            sales_mode TEXT,
            status TEXT,
            created_at TEXT,
            updated_at TEXT,
            was_preexisting INTEGER NOT NULL DEFAULT 1,
            backed_up_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`);
    } else {
        await db.query(`CREATE TABLE IF NOT EXISTS ${BACKUP_TABLE} (
            id TEXT PRIMARY KEY,
            api_key TEXT,
            tenant_uuid TEXT,
            short_code TEXT,
            name TEXT,
            sales_url TEXT,
            instructions TEXT,
            sales_mode TEXT,
            status TEXT,
            created_at TEXT,
            updated_at TEXT,
            was_preexisting INTEGER NOT NULL DEFAULT 1,
            backed_up_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )`);
    }
}

async function snapshotBackup(db, sqlite) {
    const rows = rowsOf(await db.query(
        `SELECT id, api_key, tenant_uuid, short_code, name, sales_url, instructions,
                sales_mode, status, created_at, updated_at
         FROM tenant_assistants`
    ));

    if (sqlite) {
        for (const r of rows) {
            await db.query(
                `INSERT OR IGNORE INTO ${BACKUP_TABLE}
                 (id, api_key, tenant_uuid, short_code, name, sales_url, instructions,
                  sales_mode, status, created_at, updated_at, was_preexisting)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,1)`,
                [r.id, r.api_key, r.tenant_uuid, r.short_code, r.name, r.sales_url,
                 r.instructions, r.sales_mode, r.status, r.created_at, r.updated_at]
            );
        }
        return;
    }

    for (const r of rows) {
        await db.query(
            `INSERT INTO ${BACKUP_TABLE}
             (id, api_key, tenant_uuid, short_code, name, sales_url, instructions,
              sales_mode, status, created_at, updated_at, was_preexisting)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,1)
             ON CONFLICT (id) DO NOTHING`,
            [r.id, r.api_key, r.tenant_uuid, r.short_code, r.name, r.sales_url,
             r.instructions, r.sales_mode, r.status, r.created_at, r.updated_at]
        );
    }
}

async function ensureBackupSnapshot(db, sqlite) {
    if (sqlite) {
        await db.query(`CREATE TABLE IF NOT EXISTS _migration_canonical_assistants_state (
            id TEXT PRIMARY KEY,
            backup_complete INTEGER NOT NULL DEFAULT 1
        )`);
    } else {
        await db.query(`CREATE TABLE IF NOT EXISTS _migration_canonical_assistants_state (
            id TEXT PRIMARY KEY,
            backup_complete INTEGER NOT NULL DEFAULT 1
        )`);
    }

    const state = rowsOf(await db.query(
        `SELECT id FROM _migration_canonical_assistants_state WHERE id = 'canonical' LIMIT 1`
    ))[0];
    if (state) return;

    await snapshotBackup(db, sqlite);
    if (sqlite) {
        await db.query(`INSERT OR IGNORE INTO _migration_canonical_assistants_state (id, backup_complete) VALUES ('canonical', 1)`);
    } else {
        await db.query(`INSERT INTO _migration_canonical_assistants_state (id, backup_complete) VALUES ('canonical', 1) ON CONFLICT (id) DO NOTHING`);
    }
}

async function assertNoDuplicateShortCodes(db) {
    const duplicates = rowsOf(await db.query(
        `SELECT short_code, COUNT(*) AS c
         FROM tenant_assistants
         WHERE short_code IS NOT NULL
         GROUP BY short_code
         HAVING COUNT(*) > 1`
    ));
    if (duplicates.length > 0) {
        throw new Error(`tenant_assistants.short_code duplicado: ${duplicates.map(d => d.short_code).join(', ')}`);
    }
}

async function backfillShortUrls(db, sqlite) {
    const shorts = rowsOf(await db.query(
        `SELECT id, short_code, api_key, tenant_uuid, robot_name,
                sales_url, instructions, sales_mode, status
         FROM short_urls
         ORDER BY id`
    ));

    let inserted = 0;
    let updated = 0;
    let attached = 0;
    let skipped = 0;

    for (const s of shorts) {
        const tenantUuid = s.tenant_uuid;
        if (!s.short_code || !tenantUuid) {
            skipped++;
            continue;
        }

        const byShort = rowsOf(await db.query(
            `SELECT id FROM tenant_assistants WHERE short_code = $1 LIMIT 1`,
            [s.short_code]
        ))[0];

        if (byShort) {
            await db.query(
                `UPDATE tenant_assistants
                 SET api_key = $1, tenant_uuid = $2, status = $3, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $4`,
                [s.api_key, tenantUuid, s.status || 'active', byShort.id]
            );
            updated++;
            continue;
        }

        const byId = rowsOf(await db.query(
            `SELECT id FROM tenant_assistants WHERE id = $1 LIMIT 1`,
            [s.short_code]
        ))[0];

        if (byId) {
            await db.query(
                `UPDATE tenant_assistants
                 SET api_key = $1, tenant_uuid = $2, short_code = $3, status = $4, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $5`,
                [s.api_key, tenantUuid, s.short_code, s.status || 'active', byId.id]
            );
            updated++;
            continue;
        }

        const unlinked = rowsOf(await db.query(
            `SELECT id FROM tenant_assistants
             WHERE api_key = $1 AND short_code IS NULL AND status = 'active'
             ORDER BY created_at ASC`,
            [s.api_key]
        ));

        if (unlinked.length === 1) {
            await db.query(
                `UPDATE tenant_assistants
                 SET tenant_uuid = $1, short_code = $2, api_key = $3, status = $4, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $5`,
                [tenantUuid, s.short_code, s.api_key, s.status || 'active', unlinked[0].id]
            );
            attached++;
            continue;
        }

        const baseId = `asst_${s.short_code}`;
        const idExists = rowsOf(await db.query(
            `SELECT id FROM tenant_assistants WHERE id = $1 LIMIT 1`,
            [baseId]
        ))[0];
        const assistantId = idExists ? `${baseId}_${s.id}` : baseId;

        await db.query(
            `INSERT INTO tenant_assistants
             (id, api_key, tenant_uuid, short_code, name, sales_url, instructions, sales_mode, status)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [
                assistantId,
                s.api_key,
                tenantUuid,
                s.short_code,
                s.robot_name || 'Assistente IA',
                s.sales_url || '',
                s.instructions || '',
                s.sales_mode || 'auto',
                s.status || 'active'
            ]
        );
        inserted++;
    }

    return { inserted, updated, attached, skipped };
}

async function up(db, opts = {}) {
    const dryRun = opts.dryRun !== false;
    const sqlite = isSqlite(db);

    if (dryRun) {
        let hasShortCode = false;
        try {
            const cols = sqlite ? await sqliteColumns(db, 'tenant_assistants') : await pgColumns(db, 'tenant_assistants');
            hasShortCode = cols.includes('short_code');
        } catch (_) {
            hasShortCode = false;
        }
        const result = hasShortCode
            ? await db.query(`SELECT COUNT(*) AS c FROM short_urls s LEFT JOIN tenant_assistants ta ON ta.short_code = s.short_code WHERE ta.id IS NULL`)
            : await db.query(`SELECT COUNT(*) AS c FROM short_urls`);
        return {
            ok: true,
            dryRun: true,
            dialect: sqlite ? 'sqlite' : 'pg',
            missingMappings: Number(rowsOf(result)[0]?.c || 0)
        };
    }

    await ensureColumns(db, sqlite);
    await createBackup(db, sqlite);
    await ensureBackupSnapshot(db, sqlite);
    await assertNoDuplicateShortCodes(db);

    if (sqlite) {
        await db.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_assistants_short_code
             ON tenant_assistants(short_code) WHERE short_code IS NOT NULL`
        );
    } else {
        await db.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_assistants_short_code
             ON tenant_assistants(short_code) WHERE short_code IS NOT NULL`
        );
    }

    const counts = await backfillShortUrls(db, sqlite);
    return { ok: true, dryRun: false, dialect: sqlite ? 'sqlite' : 'pg', ...counts };
}

async function down(db, opts = {}) {
    const dryRun = opts.dryRun !== false;
    const sqlite = isSqlite(db);
    if (dryRun) return { ok: true, dryRun: true, restored: 0, deleted: 0 };

    const backup = rowsOf(await db.query(
        `SELECT id, api_key, tenant_uuid, short_code, name, sales_url, instructions,
                sales_mode, status, created_at, updated_at
         FROM ${BACKUP_TABLE}`
    ));

    const ids = backup.map(r => r.id);
    let deleted = 0;
    if (ids.length === 0) {
        const countResult = await db.query(`SELECT COUNT(*) AS c FROM tenant_assistants`);
        deleted = Number(rowsOf(countResult)[0]?.c || 0);
        await db.query(`DELETE FROM tenant_assistants`);
    } else {
        const placeholders = ids.map((_, i) => `$${i + 1}`).join(',');
        const countResult = await db.query(
            `SELECT COUNT(*) AS c FROM tenant_assistants WHERE id NOT IN (${placeholders})`,
            ids
        );
        deleted = Number(rowsOf(countResult)[0]?.c || 0);
        await db.query(
            `DELETE FROM tenant_assistants WHERE id NOT IN (${placeholders})`,
            ids
        );
    }

    for (const r of backup) {
        await db.query(
            `UPDATE tenant_assistants
             SET api_key = $1, tenant_uuid = $2, short_code = $3, name = $4,
                 sales_url = $5, instructions = $6, sales_mode = $7, status = $8,
                 created_at = $9, updated_at = $10
             WHERE id = $11`,
            [r.api_key, r.tenant_uuid, r.short_code, r.name, r.sales_url,
             r.instructions, r.sales_mode, r.status, r.created_at, r.updated_at, r.id]
        );
    }

    return { ok: true, dryRun: false, restored: backup.length, deleted, dialect: sqlite ? 'sqlite' : 'pg' };
}

module.exports = { up, down, BACKUP_TABLE };