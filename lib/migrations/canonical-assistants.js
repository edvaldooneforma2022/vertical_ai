'use strict';

const BACKUP_TABLE = '_migration_canonical_assistants_backup';
const STATE_TABLE = '_migration_canonical_assistants_state';

function isSqlite(db) {
    return Boolean(db && (db.sqlite || /Database/i.test((db.constructor && db.constructor.name) || '')));
}

function rowsOf(result) {
    if (!result) return [];
    if (Array.isArray(result)) return result;
    return result.rows || [];
}

function normalizeId(value) {
    if (value === undefined || value === null) return null;
    const trimmed = String(value).trim();
    return trimmed.length > 0 ? trimmed : null;
}

function normalizeUuid(value) {
    const normalized = normalizeId(value);
    return normalized ? normalized.toLowerCase() : null;
}

function normalizeStatus(value) {
    const normalized = normalizeId(value);
    return normalized ? normalized.toLowerCase() : 'active';
}

function isApiKeyActiveFlag(activeValue) {
    if (activeValue === true || activeValue === 1) return true;
    if (typeof activeValue === 'string') {
        const norm = activeValue.trim().toLowerCase();
        return norm === '1' || norm === 't' || norm === 'true';
    }
    return false;
}

function isKeyRevoked(revokedAt) {
    if (revokedAt === undefined || revokedAt === null) return false;
    if (revokedAt instanceof Date) return true;
    if (typeof revokedAt === 'boolean') return revokedAt;
    const norm = String(revokedAt).trim().toLowerCase();
    return norm !== '' && norm !== 'false' && norm !== '0';
}

function isKeyExpired(expiresAt) {
    if (expiresAt === undefined || expiresAt === null) return false;
    if (typeof expiresAt === 'string' && expiresAt.trim() === '') return false;
    const ms = expiresAt instanceof Date ? expiresAt.getTime() : new Date(expiresAt).getTime();
    return !Number.isFinite(ms) || ms <= Date.now();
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

async function getTableColumns(db, sqlite, table) {
    return sqlite ? sqliteColumns(db, table) : pgColumns(db, table);
}

async function tableExists(db, sqlite, table) {
    if (sqlite) {
        const res = await db.query(
            `SELECT name FROM sqlite_master WHERE type = 'table' AND name = $1 LIMIT 1`,
            [table]
        );
        return rowsOf(res).length > 0;
    }
    const res = await db.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = current_schema() AND table_name = $1 LIMIT 1`,
        [table]
    );
    return rowsOf(res).length > 0;
}

async function withTransaction(db, sqlite, fn) {
    if (sqlite && db.sqlite) {
        const nested = Boolean(db.sqlite.inTransaction);
        if (nested) {
            await db.query(`SAVEPOINT a62_canonical_mig`);
            try {
                const res = await fn(db);
                await db.query(`RELEASE SAVEPOINT a62_canonical_mig`);
                return res;
            } catch (err) {
                try { await db.query(`ROLLBACK TO SAVEPOINT a62_canonical_mig`); } catch (_) {}
                throw err;
            }
        }
        await db.query(`BEGIN IMMEDIATE`);
        try {
            const res = await fn(db);
            await db.query(`COMMIT`);
            return res;
        } catch (err) {
            try { await db.query(`ROLLBACK`); } catch (_) {}
            throw err;
        }
    }

    if (!sqlite && db && db.pool && typeof db.pool.connect === 'function') {
        const client = await db.pool.connect();
        try {
            await client.query(`BEGIN`);
            const res = await fn(client);
            await client.query(`COMMIT`);
            return res;
        } catch (err) {
            try { await client.query(`ROLLBACK`); } catch (_) {}
            throw err;
        } finally {
            client.release();
        }
    }

    const isPgClient = Boolean(
        !sqlite &&
        db &&
        typeof db.query === 'function' &&
        (typeof db.connect === 'function' || (db.constructor && db.constructor.name === 'Client'))
    );
    if (isPgClient) {
        await db.query(`BEGIN`);
        try {
            const res = await fn(db);
            await db.query(`COMMIT`);
            return res;
        } catch (err) {
            try { await db.query(`ROLLBACK`); } catch (_) {}
            throw err;
        }
    }

    return fn(db);
}

/**
 * Resolve o tenant canonico de uma linha de short_urls de forma fail-closed.
 * Compartilhado entre dry-run e apply para evitar divergencia de classificacao.
 */
async function resolveTenantForShortUrl(db, shortRow) {
    const label = shortRow.id || shortRow.short_code || 'sem-id';
    try {
        const shortTenantUuid = normalizeId(shortRow.tenant_uuid);
        const apiKey = typeof shortRow.api_key === 'string' ? shortRow.api_key.trim() : '';

        if (shortTenantUuid) {
            const tenant = rowsOf(await db.query(
                `SELECT id FROM tenants WHERE LOWER(CAST(id AS TEXT)) = $1 LIMIT 1`,
                [shortTenantUuid.toLowerCase()]
            ))[0];
            if (!tenant) {
                return { ok: false, reason: 'missingTenant', error: `tenant inexistente para short_url ${label}` };
            }

            if (apiKey) {
                const keys = rowsOf(await db.query(
                    `SELECT * FROM api_keys WHERE key_value = $1`,
                    [apiKey]
                ));
                const conflict = keys.some(k => {
                    const keyTenantId = normalizeUuid(k.tenant_id);
                    const keyTenantUuid = normalizeUuid(k.tenant_uuid);
                    if (keyTenantId && keyTenantUuid && keyTenantId !== keyTenantUuid) {
                        return true;
                    }
                    const effectiveKeyTenant = keyTenantId || keyTenantUuid;
                    return Boolean(effectiveKeyTenant && effectiveKeyTenant !== shortTenantUuid.toLowerCase());
                });
                if (conflict) {
                    return { ok: false, reason: 'tenantConflict', error: `conflito de tenant para short_url ${label}` };
                }
            }

            return { ok: true, tenantUuid: normalizeId(tenant.id) || shortTenantUuid };
        }

        if (!apiKey) {
            return { ok: false, reason: 'noApiKeyMatch', error: `API key ausente para short_url ${label}` };
        }

        const keys = rowsOf(await db.query(
            `SELECT * FROM api_keys WHERE key_value = $1`,
            [apiKey]
        ));

        if (keys.length === 0) {
            return { ok: false, reason: 'noApiKeyMatch', error: `API key sem correspondencia para short_url ${label}: 0` };
        }
        if (keys.length > 1) {
            return { ok: false, reason: 'duplicateApiKey', error: `API key duplicada para short_url ${label}: ${keys.length}` };
        }

        const key = keys[0];
        const keyTenantId = normalizeId(key.tenant_id);
        const keyTenantUuid = normalizeId(key.tenant_uuid);

        if (keyTenantId && keyTenantUuid && keyTenantId.toLowerCase() !== keyTenantUuid.toLowerCase()) {
            return { ok: false, reason: 'tenantConflict', error: `conflito de tenant_uuid na API key para short_url ${label}` };
        }

        if (!keyTenantId) {
            return { ok: false, reason: 'nullTenant', error: `API key sem tenant para short_url ${label}` };
        }

        const tenant = rowsOf(await db.query(
            `SELECT id FROM tenants WHERE LOWER(CAST(id AS TEXT)) = $1 LIMIT 1`,
            [keyTenantId.toLowerCase()]
        ))[0];
        if (!tenant) {
            return { ok: false, reason: 'missingTenant', error: `tenant inexistente para API key de short_url ${label}` };
        }

        if (!isApiKeyActiveFlag(key.active)) {
            return { ok: false, reason: 'invalidApiKey', error: `API key inativa para short_url ${label}` };
        }
        if (key.status !== undefined && key.status !== null && String(key.status).trim() !== '' && String(key.status).trim().toLowerCase() !== 'active') {
            return { ok: false, reason: 'invalidApiKey', error: `API key revogada/desativada para short_url ${label}` };
        }
        if (isKeyRevoked(key.revoked_at)) {
            return { ok: false, reason: 'invalidApiKey', error: `API key revogada para short_url ${label}` };
        }
        if (isKeyExpired(key.expires_at)) {
            return { ok: false, reason: 'invalidApiKey', error: `API key expirada para short_url ${label}` };
        }

        return { ok: true, tenantUuid: normalizeId(tenant.id) || keyTenantId };
    } catch (err) {
        return { ok: false, reason: 'error', error: err && err.message ? err.message : String(err) };
    }
}

function collectDuplicateShortCodes(rows) {
    const counts = new Map();
    for (const r of rows) {
        const sc = normalizeId(r.short_code);
        if (!sc) continue;
        counts.set(sc, (counts.get(sc) || 0) + 1);
    }
    const duplicates = new Set();
    for (const [code, count] of counts.entries()) {
        if (count > 1) duplicates.add(code);
    }
    return duplicates;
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
    await db.query(`CREATE TABLE IF NOT EXISTS ${STATE_TABLE} (
        id TEXT PRIMARY KEY,
        backup_complete INTEGER NOT NULL DEFAULT 1
    )`);

    const state = rowsOf(await db.query(
        `SELECT id FROM ${STATE_TABLE} WHERE id = 'canonical' LIMIT 1`
    ))[0];
    if (state) return;

    await snapshotBackup(db, sqlite);
    if (sqlite) {
        await db.query(`INSERT OR IGNORE INTO ${STATE_TABLE} (id, backup_complete) VALUES ('canonical', 1)`);
    } else {
        await db.query(`INSERT INTO ${STATE_TABLE} (id, backup_complete) VALUES ('canonical', 1) ON CONFLICT (id) DO NOTHING`);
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

function hasTenantConflictWithAssistant(assistantRow, resolvedTenantUuid) {
    const existingTenant = normalizeUuid(assistantRow && assistantRow.tenant_uuid);
    const targetTenant = normalizeUuid(resolvedTenantUuid);
    return Boolean(existingTenant && targetTenant && existingTenant !== targetTenant);
}

async function backfillShortUrls(db) {
    const shorts = rowsOf(await db.query(
        `SELECT id, short_code, api_key, tenant_uuid, robot_name,
                sales_url, instructions, sales_mode, status
         FROM short_urls
         ORDER BY id`
    ));

    const suDuplicateCodes = collectDuplicateShortCodes(shorts);

    let inserted = 0;
    let updated = 0;
    let attached = 0;
    let unchanged = 0;
    let skipped = 0;

    for (const s of shorts) {
        const shortCode = normalizeId(s.short_code);
        if (!shortCode) {
            skipped++;
            continue;
        }
        if (suDuplicateCodes.has(shortCode)) {
            skipped++;
            continue;
        }

        const resolution = await resolveTenantForShortUrl(db, s);
        if (!resolution.ok || !resolution.tenantUuid) {
            skipped++;
            continue;
        }
        const tenantUuid = resolution.tenantUuid;
        const targetStatus = s.status || 'active';

        const byShort = rowsOf(await db.query(
            `SELECT id, api_key, tenant_uuid, short_code, status
             FROM tenant_assistants
             WHERE short_code = $1
             LIMIT 1`,
            [shortCode]
        ))[0];

        if (byShort) {
            if (hasTenantConflictWithAssistant(byShort, tenantUuid)) {
                skipped++;
                continue;
            }
            const alreadySynced =
                byShort.api_key === s.api_key &&
                normalizeUuid(byShort.tenant_uuid) === normalizeUuid(tenantUuid) &&
                normalizeStatus(byShort.status) === normalizeStatus(targetStatus);
            if (alreadySynced) {
                unchanged++;
                continue;
            }

            await db.query(
                `UPDATE tenant_assistants
                 SET api_key = $1, tenant_uuid = $2, status = $3, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $4`,
                [s.api_key, tenantUuid, targetStatus, byShort.id]
            );
            updated++;
            continue;
        }

        const byId = rowsOf(await db.query(
            `SELECT id, api_key, tenant_uuid, short_code, status
             FROM tenant_assistants
             WHERE id = $1
             LIMIT 1`,
            [shortCode]
        ))[0];

        if (byId) {
            const conflictingShortCode = Boolean(normalizeId(byId.short_code) && normalizeId(byId.short_code) !== shortCode);
            if (hasTenantConflictWithAssistant(byId, tenantUuid) || conflictingShortCode) {
                skipped++;
                continue;
            }

            await db.query(
                `UPDATE tenant_assistants
                 SET api_key = $1, tenant_uuid = $2, short_code = $3, status = $4, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $5`,
                [s.api_key, tenantUuid, shortCode, targetStatus, byId.id]
            );
            updated++;
            continue;
        }

        const unlinked = rowsOf(await db.query(
            `SELECT id, tenant_uuid
             FROM tenant_assistants
             WHERE api_key = $1 AND short_code IS NULL AND status = 'active'
             ORDER BY created_at ASC`,
            [s.api_key]
        ));

        if (unlinked.some(u => hasTenantConflictWithAssistant(u, tenantUuid))) {
            skipped++;
            continue;
        }

        if (unlinked.length === 1) {
            await db.query(
                `UPDATE tenant_assistants
                 SET tenant_uuid = $1, short_code = $2, api_key = $3, status = $4, updated_at = CURRENT_TIMESTAMP
                 WHERE id = $5`,
                [tenantUuid, shortCode, s.api_key, targetStatus, unlinked[0].id]
            );
            attached++;
            continue;
        }

        const baseId = `asst_${shortCode}`;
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
                shortCode,
                s.robot_name || 'Assistente IA',
                s.sales_url || '',
                s.instructions || '',
                s.sales_mode || 'auto',
                targetStatus
            ]
        );
        inserted++;
    }

    return { inserted, updated, attached, existingMappings: unchanged, unchanged, skipped };
}

async function analyzeDryRun(db, sqlite) {
    let taCols = [];
    let suCols = [];
    try {
        taCols = await getTableColumns(db, sqlite, 'tenant_assistants');
    } catch (_) {
        taCols = [];
    }
    try {
        suCols = await getTableColumns(db, sqlite, 'short_urls');
    } catch (_) {
        suCols = [];
    }

    const suHasTenantUuid = suCols.includes('tenant_uuid');
    const suHasStatus = suCols.includes('status');
    const taHasShortCode = taCols.includes('short_code');
    const taHasTenantUuid = taCols.includes('tenant_uuid');

    const suSelect = [
        'id',
        'short_code',
        'api_key',
        suHasTenantUuid ? 'tenant_uuid' : 'NULL AS tenant_uuid',
        suHasStatus ? 'status' : `'active' AS status`
    ].join(', ');
    const taSelect = [
        'id',
        'api_key',
        taHasShortCode ? 'short_code' : 'NULL AS short_code',
        taHasTenantUuid ? 'tenant_uuid' : 'NULL AS tenant_uuid',
        'status'
    ].join(', ');

    const shorts = rowsOf(await db.query(`SELECT ${suSelect} FROM short_urls ORDER BY id`));
    const dbAssistants = rowsOf(await db.query(`SELECT ${taSelect} FROM tenant_assistants`));

    const taDuplicateCodes = taHasShortCode ? collectDuplicateShortCodes(dbAssistants) : new Set();
    const suDuplicateCodes = collectDuplicateShortCodes(shorts);
    const allDuplicateCodes = new Set([...taDuplicateCodes, ...suDuplicateCodes]);
    const duplicateShortCode = allDuplicateCodes.size;

    const initialMappedShortCodes = new Set(
        dbAssistants.map(a => normalizeId(a.short_code)).filter(Boolean)
    );
    const mappedBeforeRun = shorts.filter(s => {
        const sc = normalizeId(s.short_code);
        return Boolean(sc && initialMappedShortCodes.has(sc));
    }).length;
    const missingMappings = shorts.length - mappedBeforeRun;

    // Clonar estado em memoria para que multiplas short_urls com a mesma api_key
    // ou id legados reflitam exatamente a ordem de consumo do apply().
    const virtualAssistants = dbAssistants.map(a => ({ ...a }));

    let existingMappings = 0;
    let predictedInserts = 0;
    let predictedUpdates = 0;
    let predictedAttachments = 0;
    let skipped = 0;
    let noApiKeyMatch = 0;
    let duplicateApiKey = 0;
    let missingTenant = 0;
    let nullTenant = 0;
    let invalidApiKey = 0;
    let tenantConflict = 0;
    let duplicateShortCodeBlocked = 0;
    let missingShortCode = 0;
    let errors = 0;

    for (const s of shorts) {
        const shortCode = normalizeId(s.short_code);
        if (!shortCode) {
            missingShortCode++;
            skipped++;
            continue;
        }

        if (allDuplicateCodes.has(shortCode)) {
            duplicateShortCodeBlocked++;
            skipped++;
            continue;
        }

        const resolution = await resolveTenantForShortUrl(db, s);
        if (!resolution.ok || !resolution.tenantUuid) {
            switch (resolution.reason) {
                case 'noApiKeyMatch': noApiKeyMatch++; break;
                case 'duplicateApiKey': duplicateApiKey++; break;
                case 'missingTenant': missingTenant++; break;
                case 'nullTenant': nullTenant++; break;
                case 'invalidApiKey': invalidApiKey++; break;
                case 'tenantConflict': tenantConflict++; break;
                default: errors++; break;
            }
            skipped++;
            continue;
        }

        const tenantUuid = resolution.tenantUuid;
        const targetStatus = s.status || 'active';

        const byShort = virtualAssistants.find(a => normalizeId(a.short_code) === shortCode);
        if (byShort) {
            if (hasTenantConflictWithAssistant(byShort, tenantUuid)) {
                tenantConflict++;
                skipped++;
                continue;
            }
            const alreadySynced =
                byShort.api_key === s.api_key &&
                normalizeUuid(byShort.tenant_uuid) === normalizeUuid(tenantUuid) &&
                normalizeStatus(byShort.status) === normalizeStatus(targetStatus);
            if (alreadySynced) {
                existingMappings++;
                continue;
            }

            predictedUpdates++;
            byShort.api_key = s.api_key;
            byShort.tenant_uuid = tenantUuid;
            byShort.status = targetStatus;
            continue;
        }

        const byId = virtualAssistants.find(a => normalizeId(a.id) === shortCode);
        if (byId) {
            const conflictingShortCode = Boolean(normalizeId(byId.short_code) && normalizeId(byId.short_code) !== shortCode);
            if (hasTenantConflictWithAssistant(byId, tenantUuid) || conflictingShortCode) {
                tenantConflict++;
                skipped++;
                continue;
            }

            predictedUpdates++;
            byId.api_key = s.api_key;
            byId.tenant_uuid = tenantUuid;
            byId.short_code = shortCode;
            byId.status = targetStatus;
            continue;
        }

        const unlinked = virtualAssistants.filter(
            a => a.api_key === s.api_key &&
                 normalizeId(a.short_code) === null &&
                 normalizeStatus(a.status) === 'active'
        );
        if (unlinked.some(u => hasTenantConflictWithAssistant(u, tenantUuid))) {
            tenantConflict++;
            skipped++;
            continue;
        }

        if (unlinked.length === 1) {
            predictedAttachments++;
            unlinked[0].tenant_uuid = tenantUuid;
            unlinked[0].short_code = shortCode;
            unlinked[0].api_key = s.api_key;
            unlinked[0].status = targetStatus;
            continue;
        }

        predictedInserts++;
        const baseId = `asst_${shortCode}`;
        const idExists = virtualAssistants.some(a => normalizeId(a.id) === baseId);
        virtualAssistants.push({
            id: idExists ? `${baseId}_${s.id}` : baseId,
            api_key: s.api_key,
            tenant_uuid: tenantUuid,
            short_code: shortCode,
            status: targetStatus
        });
    }

    const blocked =
        noApiKeyMatch +
        duplicateApiKey +
        missingTenant +
        nullTenant +
        invalidApiKey +
        tenantConflict +
        duplicateShortCodeBlocked +
        errors;

    const actionBreakdownTotal =
        existingMappings +
        predictedInserts +
        predictedUpdates +
        predictedAttachments +
        skipped;

    return {
        ok: true,
        dryRun: true,
        dialect: sqlite ? 'sqlite' : 'pg',
        schemaReady: taHasShortCode && suHasTenantUuid,
        totalShortUrls: shorts.length,
        mappedBeforeRun,
        existingMappings,
        predictedInserts,
        predictedUpdates,
        predictedAttachments,
        skipped,
        noApiKeyMatch,
        duplicateApiKey,
        missingTenant,
        nullTenant,
        invalidApiKey,
        tenantConflict,
        duplicateShortCode,
        duplicateShortCodeBlocked,
        missingShortCode,
        blocked,
        errors,
        missingMappings,
        reconciliation: {
            totalShortUrls: shorts.length,
            actionBreakdownTotal,
            blockedBreakdownTotal: blocked,
            skippedTotal: blocked + missingShortCode,
            balanced:
                actionBreakdownTotal === shorts.length &&
                skipped === blocked + missingShortCode &&
                mappedBeforeRun + missingMappings === shorts.length
        }
    };
}

async function up(db, opts = {}) {
    const dryRun = opts.dryRun !== false;
    const sqlite = isSqlite(db);

    if (dryRun) {
        return analyzeDryRun(db, sqlite);
    }

    return withTransaction(db, sqlite, async txDb => {
        const preCols = await getTableColumns(txDb, sqlite, 'tenant_assistants');
        if (preCols.includes('short_code')) {
            await assertNoDuplicateShortCodes(txDb);
        }

        await ensureColumns(txDb, sqlite);
        await createBackup(txDb, sqlite);
        await ensureBackupSnapshot(txDb, sqlite);
        await assertNoDuplicateShortCodes(txDb);

        await txDb.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_assistants_short_code
             ON tenant_assistants(short_code) WHERE short_code IS NOT NULL`
        );

        const counts = await backfillShortUrls(txDb);
        return { ok: true, dryRun: false, dialect: sqlite ? 'sqlite' : 'pg', ...counts };
    });
}

async function down(db, opts = {}) {
    const dryRun = opts.dryRun !== false;
    const sqlite = isSqlite(db);
    if (dryRun) {
        let backupExists = false;
        let wouldRestore = 0;
        let wouldDelete = 0;
        try {
            backupExists = await tableExists(db, sqlite, BACKUP_TABLE);
            if (backupExists) {
                const backupIds = rowsOf(await db.query(`SELECT id FROM ${BACKUP_TABLE}`)).map(r => r.id);
                wouldRestore = backupIds.length;
                if (backupIds.length === 0) {
                    const countResult = await db.query(`SELECT COUNT(*) AS c FROM tenant_assistants`);
                    wouldDelete = Number(rowsOf(countResult)[0]?.c || 0);
                } else {
                    const placeholders = backupIds.map((_, i) => `$${i + 1}`).join(',');
                    const countResult = await db.query(
                        `SELECT COUNT(*) AS c FROM tenant_assistants WHERE id NOT IN (${placeholders})`,
                        backupIds
                    );
                    wouldDelete = Number(rowsOf(countResult)[0]?.c || 0);
                }
            }
        } catch (_) {
            backupExists = false;
        }
        return {
            ok: true,
            dryRun: true,
            dialect: sqlite ? 'sqlite' : 'pg',
            backupExists,
            restored: wouldRestore,
            deleted: wouldDelete
        };
    }

    return withTransaction(db, sqlite, async txDb => {
        const hasBackup = await tableExists(txDb, sqlite, BACKUP_TABLE);
        if (!hasBackup) {
            throw new Error(`Tabela de backup ${BACKUP_TABLE} inexistente; rollback abortado.`);
        }

        const backup = rowsOf(await txDb.query(
            `SELECT id, api_key, tenant_uuid, short_code, name, sales_url, instructions,
                    sales_mode, status, created_at, updated_at
             FROM ${BACKUP_TABLE}`
        ));

        const ids = backup.map(r => r.id);
        let deleted = 0;
        if (ids.length === 0) {
            const countResult = await txDb.query(`SELECT COUNT(*) AS c FROM tenant_assistants`);
            deleted = Number(rowsOf(countResult)[0]?.c || 0);
            await txDb.query(`DELETE FROM tenant_assistants`);
        } else {
            const placeholders = ids.map((_, i) => `$${i + 1}`).join(',');
            const countResult = await txDb.query(
                `SELECT COUNT(*) AS c FROM tenant_assistants WHERE id NOT IN (${placeholders})`,
                ids
            );
            deleted = Number(rowsOf(countResult)[0]?.c || 0);
            await txDb.query(
                `DELETE FROM tenant_assistants WHERE id NOT IN (${placeholders})`,
                ids
            );
        }

        for (const r of backup) {
            const updatedRes = await txDb.query(
                `UPDATE tenant_assistants
                 SET api_key = $1, tenant_uuid = $2, short_code = $3, name = $4,
                     sales_url = $5, instructions = $6, sales_mode = $7, status = $8,
                     created_at = $9, updated_at = $10
                 WHERE id = $11`,
                [r.api_key, r.tenant_uuid, r.short_code, r.name, r.sales_url,
                 r.instructions, r.sales_mode, r.status, r.created_at, r.updated_at, r.id]
            );
            const affected = typeof updatedRes?.rowCount === 'number'
                ? updatedRes.rowCount
                : (typeof updatedRes?.changes === 'number' ? updatedRes.changes : 1);
            if (affected === 0) {
                await txDb.query(
                    `INSERT INTO tenant_assistants
                     (id, api_key, tenant_uuid, short_code, name, sales_url, instructions, sales_mode, status, created_at, updated_at)
                     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
                    [r.id, r.api_key, r.tenant_uuid, r.short_code, r.name, r.sales_url,
                     r.instructions, r.sales_mode, r.status, r.created_at, r.updated_at]
                );
            }
        }

        return { ok: true, dryRun: false, restored: backup.length, deleted, dialect: sqlite ? 'sqlite' : 'pg' };
    });
}

module.exports = { up, down, resolveTenantForShortUrl, BACKUP_TABLE, STATE_TABLE };
