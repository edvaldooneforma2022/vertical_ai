'use strict';

/**
 * FASE A6.2 — Validação completa em PostgreSQL 16 REAL isolado.
 *
 * REGRAS DE SEGURANÇA:
 * - Gated por RUN_A62_PG_TESTS=true + A62_TEST_DATABASE_URL (nunca aponta para produção).
 * - Valida estritamente que o destino PostgreSQL é local (127.0.0.1/localhost), porta != 5432,
 *   e banco === a6_canonical_test.
 * - Executa 13 cenários reais contra PostgreSQL 16: resolução canônica, 9 negativos, breakdown +
 *   reconciliação, prova de zero escrita no dry-run, constraints/índices, apply, idempotência e rollback.
 */

const crypto = require('crypto');
const { Client, Pool } = require('pg');
const migration = require('../../../lib/migrations/canonical-assistants');

const RUN_PG = process.env.RUN_A62_PG_TESTS === 'true' && Boolean(process.env.A62_TEST_DATABASE_URL);
const PG_URL = process.env.A62_TEST_DATABASE_URL || '';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const TENANT_C = '33333333-3333-4333-8333-333333333333';
const TENANT_D = '44444444-4444-4444-8444-444444444444';
const TENANT_MISSING = '99999999-9999-4999-8999-999999999999';

const KEY_A = 'LMV7-PG-A62-AAAA';
const KEY_B = 'LMV7-PG-A62-BBBB';
const KEY_C = 'LMV7-PG-A62-CCCC';
const KEY_D = 'LMV7-PG-A62-DDDD';

const sha256 = v => crypto.createHash('sha256').update(String(v)).digest('hex');

function assertIsolatedTestPostgres(connectionString) {
    if (process.env.NODE_ENV === 'production') {
        throw new Error('Abortado: NODE_ENV=production proibido para testes PostgreSQL');
    }
    const parsed = new URL(connectionString);
    const dbName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''));
    const port = Number(parsed.port || 5432);
    const host = parsed.hostname.toLowerCase();
    if (host !== '127.0.0.1' && host !== 'localhost') {
        throw new Error(`Abortado: host PostgreSQL deve ser local (recebido ${host})`);
    }
    if (port === 5432) {
        throw new Error('Abortado: proibido utilizar porta padrão 5432');
    }
    if (dbName !== 'a6_canonical_test') {
        throw new Error(`Abortado: banco deve ser a6_canonical_test (recebido ${dbName})`);
    }
}

async function resetSchema(client, { relaxed = false } = {}) {
    await client.query(`
        DROP SCHEMA IF EXISTS public CASCADE;
        CREATE SCHEMA public;

        CREATE TABLE tenants (
            id UUID PRIMARY KEY,
            name TEXT,
            email TEXT,
            plan TEXT DEFAULT 'business',
            status TEXT DEFAULT 'active',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE api_keys (
            id UUID PRIMARY KEY,
            tenant_id ${relaxed ? 'UUID' : 'UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE'},
            tenant_uuid UUID,
            key_value TEXT NOT NULL,
            key_hash TEXT NOT NULL,
            active BOOLEAN DEFAULT true,
            status VARCHAR(30) DEFAULT 'active',
            revoked_at TIMESTAMP,
            expires_at TIMESTAMP,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE short_urls (
            id SERIAL PRIMARY KEY,
            short_code ${relaxed ? 'VARCHAR(20) NOT NULL' : 'VARCHAR(20) UNIQUE NOT NULL'},
            api_key VARCHAR(255) NOT NULL,
            tenant_uuid UUID,
            long_url TEXT NOT NULL,
            robot_name VARCHAR(255),
            sales_url TEXT,
            instructions TEXT,
            sales_mode VARCHAR(20) DEFAULT 'auto',
            status VARCHAR(20) DEFAULT 'active',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE tenant_assistants (
            id VARCHAR(255) PRIMARY KEY,
            api_key VARCHAR(255) NOT NULL,
            tenant_uuid UUID,
            short_code ${relaxed ? 'VARCHAR(20)' : 'VARCHAR(20) UNIQUE'},
            name VARCHAR(255) NOT NULL,
            sales_url TEXT NOT NULL,
            instructions TEXT DEFAULT '',
            sales_mode VARCHAR(20) DEFAULT 'auto',
            status VARCHAR(20) DEFAULT 'active',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
    `);
}

async function seedBaseTenants(client) {
    await client.query(`INSERT INTO tenants (id, name, plan, status) VALUES ($1, 'Tenant A', 'business', 'active')`, [TENANT_A]);
    await client.query(`INSERT INTO tenants (id, name, plan, status) VALUES ($1, 'Tenant B', 'business', 'active')`, [TENANT_B]);
    await client.query(
        `INSERT INTO api_keys (id, tenant_id, tenant_uuid, key_value, key_hash, active, status)
         VALUES ($1, $2, $2, $3, $4, true, 'active')`,
        ['aaaaaaaa-0000-4000-8000-000000000001', TENANT_A, KEY_A, sha256(KEY_A)]
    );
    await client.query(
        `INSERT INTO api_keys (id, tenant_id, tenant_uuid, key_value, key_hash, active, status)
         VALUES ($1, $2, $2, $3, $4, true, 'active')`,
        ['bbbbbbbb-0000-4000-8000-000000000002', TENANT_B, KEY_B, sha256(KEY_B)]
    );
}

async function snapshotPgState(client) {
    const tablesRes = await client.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = current_schema()
         ORDER BY table_name`
    );
    const colsRes = await client.query(
        `SELECT table_name, column_name, data_type, is_nullable
         FROM information_schema.columns
         WHERE table_schema = current_schema()
         ORDER BY table_name, ordinal_position`
    );
    const idxRes = await client.query(
        `SELECT tablename, indexname, indexdef
         FROM pg_indexes
         WHERE schemaname = current_schema()
         ORDER BY tablename, indexname`
    );
    const consRes = await client.query(
        `SELECT conname, contype, conrelid::regclass::text AS table_name
         FROM pg_constraint
         WHERE connamespace = 'public'::regnamespace
         ORDER BY table_name, conname`
    );

    const rows = {};
    for (const r of tablesRes.rows) {
        const orderCol = r.table_name === 'tenants' || r.table_name === 'api_keys' || r.table_name === 'tenant_assistants'
            ? 'id'
            : (r.table_name === 'short_urls' ? 'id' : '1');
        const tblRows = await client.query(`SELECT * FROM "${r.table_name}" ORDER BY ${orderCol}`);
        rows[r.table_name] = tblRows.rows;
    }

    return {
        tables: tablesRes.rows.map(r => r.table_name),
        columns: colsRes.rows,
        indexes: idxRes.rows,
        constraints: consRes.rows,
        rows
    };
}

const describePg = RUN_PG ? describe : describe.skip;

describePg('A6.2 — PostgreSQL 16 Real Isolado (a6_canonical_test)', () => {
    let client;

    beforeAll(async () => {
        assertIsolatedTestPostgres(PG_URL);
        client = new Client({ connectionString: PG_URL });
        await client.connect();
    });

    afterAll(async () => {
        if (client) {
            await client.end();
        }
    });

    test('1. resolução canônica válida, apply, idempotência na 2a execução e rollback completo (down)', async () => {
        await resetSchema(client, { relaxed: false });
        await seedBaseTenants(client);

        await client.query(
            `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url, robot_name, sales_url, sales_mode)
             VALUES ('pgA1', $1, $2, 'https://ex.com/a1', 'Bot PG A', 'https://ex.com/a1', 'auto')`,
            [KEY_A, TENANT_A]
        );
        await client.query(
            `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url, robot_name, sales_url, sales_mode)
             VALUES ('pgB1', $1, NULL, 'https://ex.com/b1', 'Bot PG B', 'https://ex.com/b1', 'manual')`,
            [KEY_B]
        );
        await client.query(
            `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url, robot_name, sales_url, sales_mode, status)
             VALUES ('pgA2', $1, $2, 'https://ex.com/a2', 'Bot PG A2', 'https://ex.com/a2', 'auto', 'active')`,
            [KEY_A, TENANT_A]
        );
        // Assistente legado do tenant B sem short_code e sem tenant_uuid
        await client.query(
            `INSERT INTO tenant_assistants (id, api_key, name, sales_url, instructions, sales_mode, status)
             VALUES ('legacy_pg_b', $1, 'Legado PG B', 'https://ex.com/b1', 'Inst B', 'manual', 'active')`,
            [KEY_B]
        );
        // Assistente pré-existente já com tenant_uuid (UUID) e status divergente
        await client.query(
            `INSERT INTO tenant_assistants (id, api_key, tenant_uuid, short_code, name, sales_url, instructions, sales_mode, status)
             VALUES ('pre_pg_a2', $1, $2, 'pgA2', 'Pré PG A2', 'https://ex.com/a2', 'Inst A2', 'auto', 'inactive')`,
            [KEY_A, TENANT_A]
        );

        const dry1 = await migration.up(client, { dryRun: true });
        expect(dry1.dialect).toBe('pg');
        expect(dry1.predictedInserts).toBe(1);
        expect(dry1.predictedUpdates).toBe(1);
        expect(dry1.predictedAttachments).toBe(1);
        expect(dry1.reconciliation.balanced).toBe(true);

        const apply1 = await migration.up(client, { dryRun: false });
        expect(apply1.ok).toBe(true);
        expect(apply1.dialect).toBe('pg');
        expect(apply1.inserted).toBe(1);
        expect(apply1.attached).toBe(1);
        expect(apply1.updated).toBe(1);

        const dry2 = await migration.up(client, { dryRun: true });
        expect(dry2.existingMappings).toBe(3);
        expect(dry2.predictedInserts).toBe(0);
        expect(dry2.predictedUpdates).toBe(0);
        expect(dry2.predictedAttachments).toBe(0);

        // Idempotência na 2a execução
        const apply2 = await migration.up(client, { dryRun: false });
        expect(apply2.ok).toBe(true);
        expect(apply2.inserted).toBe(0);
        expect(apply2.updated).toBe(0);
        expect(apply2.attached).toBe(0);
        expect(apply2.existingMappings).toBe(3);

        // Rollback completo
        const downRes = await migration.down(client, { dryRun: false });
        expect(downRes.ok).toBe(true);
        expect(downRes.dialect).toBe('pg');
        expect(downRes.deleted).toBe(1);
        expect(downRes.restored).toBe(2);

        const remaining = await client.query(`SELECT id, tenant_uuid, short_code, status FROM tenant_assistants ORDER BY id`);
        expect(remaining.rows).toHaveLength(2);
        expect(remaining.rows[0]).toMatchObject({ id: 'legacy_pg_b', tenant_uuid: null, short_code: null, status: 'active' });
        expect(remaining.rows[1]).toMatchObject({ id: 'pre_pg_a2', tenant_uuid: TENANT_A, short_code: 'pgA2', status: 'inactive' });

        // Re-apply pós-rollback restaura estado canônico
        const apply3 = await migration.up(client, { dryRun: false });
        expect(apply3.ok).toBe(true);
        expect(apply3.inserted).toBe(1);
        expect(apply3.attached).toBe(1);
        expect(apply3.updated).toBe(1);
    });

    test('2. API key sem correspondência falha fechado no PostgreSQL', async () => {
        await resetSchema(client, { relaxed: true });
        await seedBaseTenants(client);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgNoMatch', 'KEY_NAO_EXISTE', NULL, 'https://ex.com')`);

        const dry = await migration.up(client, { dryRun: true });
        expect(dry.noApiKeyMatch).toBe(1);
        expect(dry.blocked).toBe(1);
        const apply = await migration.up(client, { dryRun: false });
        expect(apply.inserted).toBe(0);
        expect(apply.skipped).toBe(1);
    });

    test('3. API key duplicada falha fechado no PostgreSQL', async () => {
        await resetSchema(client, { relaxed: true });
        await seedBaseTenants(client);
        await client.query(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES ('dddd0001-0000-4000-8000-000000000001', $1, 'KEY_PG_DUP', $2, true, 'active')`, [TENANT_A, sha256('KEY_PG_DUP')]);
        await client.query(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES ('dddd0002-0000-4000-8000-000000000002', $1, 'KEY_PG_DUP', $2, true, 'active')`, [TENANT_B, sha256('KEY_PG_DUP')]);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgDupK', 'KEY_PG_DUP', NULL, 'https://ex.com')`);

        const dry = await migration.up(client, { dryRun: true });
        expect(dry.duplicateApiKey).toBe(1);
        const apply = await migration.up(client, { dryRun: false });
        expect(apply.inserted).toBe(0);
        expect(apply.skipped).toBe(1);
    });

    test('4. tenant inexistente falha fechado no PostgreSQL sem erro de tipo UUID', async () => {
        await resetSchema(client, { relaxed: true });
        await seedBaseTenants(client);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgMissT', $1, $2, 'https://ex.com')`, [KEY_A, TENANT_MISSING]);

        const dry = await migration.up(client, { dryRun: true });
        expect(dry.missingTenant).toBe(1);
        expect(dry.errors).toBe(0);
        const apply = await migration.up(client, { dryRun: false });
        expect(apply.inserted).toBe(0);
        expect(apply.skipped).toBe(1);
    });

    test('5. tenant_id nulo falha fechado no PostgreSQL', async () => {
        await resetSchema(client, { relaxed: true });
        await seedBaseTenants(client);
        await client.query(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES ('eeeeeeee-0000-4000-8000-000000000001', NULL, 'KEY_PG_NULL_T', $1, true, 'active')`, [sha256('KEY_PG_NULL_T')]);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgNullT', 'KEY_PG_NULL_T', NULL, 'https://ex.com')`);

        const dry = await migration.up(client, { dryRun: true });
        expect(dry.nullTenant).toBe(1);
        const apply = await migration.up(client, { dryRun: false });
        expect(apply.inserted).toBe(0);
        expect(apply.skipped).toBe(1);
    });

    test('6. API key revogada falha fechado no PostgreSQL', async () => {
        await resetSchema(client, { relaxed: true });
        await seedBaseTenants(client);
        await client.query(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status, revoked_at) VALUES ('ffffffff-0000-4000-8000-000000000001', $1, 'KEY_PG_REV', $2, true, 'revoked', NOW())`, [TENANT_A, sha256('KEY_PG_REV')]);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgRev', 'KEY_PG_REV', NULL, 'https://ex.com')`);

        const dry = await migration.up(client, { dryRun: true });
        expect(dry.invalidApiKey).toBe(1);
        const apply = await migration.up(client, { dryRun: false });
        expect(apply.inserted).toBe(0);
        expect(apply.skipped).toBe(1);
    });

    test('7. API key inativa falha fechado no PostgreSQL', async () => {
        await resetSchema(client, { relaxed: true });
        await seedBaseTenants(client);
        await client.query(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES ('12121212-0000-4000-8000-000000000001', $1, 'KEY_PG_INACT', $2, false, 'active')`, [TENANT_A, sha256('KEY_PG_INACT')]);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgInact', 'KEY_PG_INACT', NULL, 'https://ex.com')`);

        const dry = await migration.up(client, { dryRun: true });
        expect(dry.invalidApiKey).toBe(1);
        const apply = await migration.up(client, { dryRun: false });
        expect(apply.inserted).toBe(0);
        expect(apply.skipped).toBe(1);
    });

    test('8. API key expirada falha fechado no PostgreSQL', async () => {
        await resetSchema(client, { relaxed: true });
        await seedBaseTenants(client);
        await client.query(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status, expires_at) VALUES ('13131313-0000-4000-8000-000000000001', $1, 'KEY_PG_EXP', $2, true, 'active', '2020-01-01T00:00:00Z')`, [TENANT_A, sha256('KEY_PG_EXP')]);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgExp', 'KEY_PG_EXP', NULL, 'https://ex.com')`);

        const dry = await migration.up(client, { dryRun: true });
        expect(dry.invalidApiKey).toBe(1);
        const apply = await migration.up(client, { dryRun: false });
        expect(apply.inserted).toBe(0);
        expect(apply.skipped).toBe(1);
    });

    test('9. conflito de tenant_uuid falha fechado no PostgreSQL e protege assistente existente', async () => {
        await resetSchema(client, { relaxed: true });
        await seedBaseTenants(client);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgConf1', $1, $2, 'https://ex.com/c1')`, [KEY_B, TENANT_A]);
        await client.query(`INSERT INTO tenant_assistants (id, api_key, tenant_uuid, short_code, name, sales_url, status) VALUES ('pg_owner_b', $1, $2, 'pgConf2', 'Owner B', 'https://ex.com/c2', 'active')`, [KEY_B, TENANT_B]);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgConf2', $1, $2, 'https://ex.com/c2')`, [KEY_A, TENANT_A]);

        const dry = await migration.up(client, { dryRun: true });
        expect(dry.tenantConflict).toBe(2);
        expect(dry.blocked).toBe(2);

        const apply = await migration.up(client, { dryRun: false });
        expect(apply.inserted).toBe(0);
        expect(apply.updated).toBe(0);
        expect(apply.skipped).toBe(2);

        const check = await client.query(`SELECT tenant_uuid FROM tenant_assistants WHERE id = 'pg_owner_b'`);
        expect(check.rows[0].tenant_uuid).toBe(TENANT_B);
    });

    test('10. short_code duplicado falha fechado no PostgreSQL com rollback transacional', async () => {
        await resetSchema(client, { relaxed: true });
        await seedBaseTenants(client);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgDupSC', $1, $2, 'https://ex.com/d')`, [KEY_A, TENANT_A]);
        await client.query(`INSERT INTO tenant_assistants (id, api_key, tenant_uuid, short_code, name, sales_url) VALUES ('pg_d1', $1, $2, 'pgDupSC', 'D1', 'https://ex.com/d')`, [KEY_A, TENANT_A]);
        await client.query(`INSERT INTO tenant_assistants (id, api_key, tenant_uuid, short_code, name, sales_url) VALUES ('pg_d2', $1, $2, 'pgDupSC', 'D2', 'https://ex.com/d')`, [KEY_A, TENANT_A]);

        const dry = await migration.up(client, { dryRun: true });
        expect(dry.duplicateShortCode).toBe(1);
        expect(dry.duplicateShortCodeBlocked).toBe(1);

        await expect(migration.up(client, { dryRun: false })).rejects.toThrow(/short_code duplicado/i);
        const tables = await client.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = $1`, [migration.BACKUP_TABLE]);
        expect(tables.rows).toHaveLength(0);
    });

    test('11. breakdown completo do dry-run com reconciliação exata em PostgreSQL', async () => {
        await resetSchema(client, { relaxed: true });
        await seedBaseTenants(client);
        await client.query(`INSERT INTO tenants (id, name, plan, status) VALUES ($1, 'Tenant C', 'business', 'active')`, [TENANT_C]);
        await client.query(`INSERT INTO tenants (id, name, plan, status) VALUES ($1, 'Tenant D', 'business', 'active')`, [TENANT_D]);
        await client.query(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES ('cccc0000-0000-4000-8000-000000000001', $1, $2, $3, true, 'active')`, [TENANT_C, KEY_C, sha256(KEY_C)]);
        await client.query(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES ('dddd0000-0000-4000-8000-000000000001', $1, $2, $3, true, 'active')`, [TENANT_D, KEY_D, sha256(KEY_D)]);

        await client.query(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES ('d1000000-0000-4000-8000-000000000001', $1, 'PG_DUP_K', $2, true, 'active')`, [TENANT_A, sha256('PG_DUP_K')]);
        await client.query(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES ('d2000000-0000-4000-8000-000000000002', $1, 'PG_DUP_K', $2, true, 'active')`, [TENANT_B, sha256('PG_DUP_K')]);
        await client.query(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES ('00000001-0000-4000-8000-000000000001', NULL, 'PG_NULL_T', $1, true, 'active')`, [sha256('PG_NULL_T')]);
        await client.query(`INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active, status) VALUES ('00000002-0000-4000-8000-000000000002', $1, 'PG_REV_K', $2, true, 'revoked')`, [TENANT_A, sha256('PG_REV_K')]);

        await client.query(`INSERT INTO tenant_assistants (id, api_key, tenant_uuid, short_code, name, sales_url, status) VALUES ('asst_pgExist', $1, $2, 'pgExist', 'Exist', 'https://ex.com', 'active')`, [KEY_A, TENANT_A]);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url, status) VALUES ('pgExist', $1, $2, 'https://ex.com', 'active')`, [KEY_A, TENANT_A]);

        await client.query(`INSERT INTO tenant_assistants (id, api_key, tenant_uuid, short_code, name, sales_url, status) VALUES ('asst_pgUpd', $1, NULL, 'pgUpd', 'Upd', 'https://ex.com', 'active')`, [KEY_A]);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url, status) VALUES ('pgUpd', $1, $2, 'https://ex.com', 'active')`, [KEY_A, TENANT_A]);

        await client.query(`INSERT INTO tenant_assistants (id, api_key, tenant_uuid, short_code, name, sales_url, status) VALUES ('pgAttOld', $1, NULL, NULL, 'Att', 'https://ex.com', 'active')`, [KEY_C]);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgAtt', $1, $2, 'https://ex.com')`, [KEY_C, TENANT_C]);

        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgIns', $1, $2, 'https://ex.com')`, [KEY_D, TENANT_D]);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('', $1, $2, 'https://ex.com')`, [KEY_A, TENANT_A]);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgNoMatch', 'PG_NO_KEY', NULL, 'https://ex.com')`);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgDupKey', 'PG_DUP_K', NULL, 'https://ex.com')`);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgMissTen', $1, $2, 'https://ex.com')`, [KEY_A, TENANT_MISSING]);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgNullTen', 'PG_NULL_T', NULL, 'https://ex.com')`);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgInvKey', 'PG_REV_K', NULL, 'https://ex.com')`);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgConf', $1, $2, 'https://ex.com')`, [KEY_B, TENANT_A]);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgDupRow', $1, $2, 'https://ex.com')`, [KEY_A, TENANT_A]);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgDupRow', $1, $2, 'https://ex.com')`, [KEY_B, TENANT_B]);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgErrRow', 'PG_SIM_ERR', NULL, 'https://ex.com')`);

        const wrappedPg = {
            query: (sql, params = []) => {
                if (Array.isArray(params) && params.includes('PG_SIM_ERR')) {
                    return Promise.reject(new Error('simulated pg error'));
                }
                return client.query(sql, params);
            }
        };

        const dry = await migration.up(wrappedPg, { dryRun: true });
        expect(dry.dialect).toBe('pg');
        expect(dry.totalShortUrls).toBe(14);
        expect(dry.existingMappings).toBe(1);
        expect(dry.predictedUpdates).toBe(1);
        expect(dry.predictedAttachments).toBe(1);
        expect(dry.predictedInserts).toBe(1);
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
        expect(dry.reconciliation.balanced).toBe(true);
    });

    test('12. dry-run sem escrita em PostgreSQL (2 execuções + pg_stat_user_tables + pool/schema idênticos)', async () => {
        await resetSchema(client, { relaxed: false });
        await seedBaseTenants(client);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url, robot_name, sales_url) VALUES ('pgZero1', $1, $2, 'https://ex.com/z', 'Zero Bot', 'https://ex.com/z')`, [KEY_A, TENANT_A]);
        await client.query(`INSERT INTO tenant_assistants (id, api_key, name, sales_url, status) VALUES ('leg_pg_zero', $1, 'Legado Zero', 'https://ex.com/z', 'active')`, [KEY_A]);

        // Força flush de estatísticas para observar n_tup_ins/upd/del delta exato = 0
        await client.query(`SELECT pg_stat_force_next_flush()`).catch(() => {});
        const beforeState = await snapshotPgState(client);
        const beforeStats = await client.query(
            `SELECT relname, n_tup_ins, n_tup_upd, n_tup_del
             FROM pg_stat_user_tables
             WHERE schemaname = current_schema()
             ORDER BY relname`
        );

        const dry1 = await migration.up(client, { dryRun: true });
        const midState = await snapshotPgState(client);
        const dry2 = await migration.up(client, { dryRun: true });
        const downDry = await migration.down(client, { dryRun: true });

        await client.query(`SELECT pg_stat_force_next_flush()`).catch(() => {});
        const afterState = await snapshotPgState(client);
        const afterStats = await client.query(
            `SELECT relname, n_tup_ins, n_tup_upd, n_tup_del
             FROM pg_stat_user_tables
             WHERE schemaname = current_schema()
             ORDER BY relname`
        );

        expect(dry1).toEqual(dry2);
        expect(downDry.backupExists).toBe(false);
        expect(midState).toEqual(beforeState);
        expect(afterState).toEqual(beforeState);
        expect(afterStats.rows).toEqual(beforeStats.rows);
    });

    test('13. constraints únicas, índice parcial idx_tenant_assistants_short_code e transação via Pool em PostgreSQL', async () => {
        await resetSchema(client, { relaxed: true });
        await seedBaseTenants(client);

        // Dois assistentes inativos/legados com short_code NULL são permitidos pelo índice parcial
        await client.query(`INSERT INTO tenant_assistants (id, api_key, short_code, name, sales_url, status) VALUES ('null_sc_1', $1, NULL, 'N1', 'https://ex.com', 'inactive')`, [KEY_A]);
        await client.query(`INSERT INTO tenant_assistants (id, api_key, short_code, name, sales_url, status) VALUES ('null_sc_2', $1, NULL, 'N2', 'https://ex.com', 'inactive')`, [KEY_A]);
        await client.query(`INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url) VALUES ('pgUniqSC', $1, $2, 'https://ex.com/u')`, [KEY_A, TENANT_A]);

        const pool = new Pool({ connectionString: PG_URL, max: 4 });
        try {
            const dbWrapper = { query: (sql, params) => pool.query(sql, params), pool };
            const res = await migration.up(dbWrapper, { dryRun: false });
            expect(res.ok).toBe(true);
            expect(res.dialect).toBe('pg');
            expect(res.inserted).toBe(1);

            const idx = await client.query(
                `SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'tenant_assistants' AND indexname = 'idx_tenant_assistants_short_code'`
            );
            expect(idx.rows).toHaveLength(1);
            expect(idx.rows[0].indexdef).toMatch(/CREATE UNIQUE INDEX idx_tenant_assistants_short_code/i);
            expect(idx.rows[0].indexdef).toMatch(/WHERE \(short_code IS NOT NULL\)/i);

            // Inserir outro assistente com o mesmo short_code deve falhar com SQLSTATE 23505 (unique_violation)
            await expect(
                client.query(`INSERT INTO tenant_assistants (id, api_key, tenant_uuid, short_code, name, sales_url) VALUES ('dup_fail', $1, $2, 'pgUniqSC', 'Dup', 'https://ex.com')`, [KEY_A, TENANT_A])
            ).rejects.toMatchObject({ code: '23505' });
        } finally {
            await pool.end();
        }
    });

    test('14. schema real do database.js (initializeDatabase + DatabaseHelpers.getAssistantIdentity) funciona em PostgreSQL 16', async () => {
        await client.query(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`);

        const prevDbUrl = process.env.DATABASE_URL;
        const prevUsePg = process.env.USE_POSTGRES;
        process.env.DATABASE_URL = PG_URL;
        process.env.USE_POSTGRES = 'true';

        jest.resetModules();
        const dbMod = require('../../../database');
        try {
            await dbMod.initializeDatabase();

            await dbMod.db.query(`INSERT INTO tenants (id, name, plan, status) VALUES ($1, 'Real PG Tenant', 'business', 'active')`, [TENANT_A]);
            await dbMod.db.query(
                `INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active) VALUES ($1, $2, $3, $4, true)`,
                ['aaaaaaaa-1111-4111-8111-111111111111', TENANT_A, KEY_A, sha256(KEY_A)]
            );
            await dbMod.db.query(
                `INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url, robot_name, sales_url, status)
                 VALUES ('pgRealSC', $1, NULL, 'https://ex.com/r', 'Real Bot', 'https://ex.com/r', 'active')`,
                [KEY_A]
            );

            const dry = await migration.up(dbMod.db, { dryRun: true });
            expect(dry.dialect).toBe('pg');
            expect(dry.predictedInserts).toBe(1);
            expect(dry.reconciliation.balanced).toBe(true);

            const apply1 = await migration.up(dbMod.db, { dryRun: false });
            expect(apply1.ok).toBe(true);
            expect(apply1.inserted).toBe(1);

            const resolved = await dbMod.DatabaseHelpers.getAssistantIdentity(KEY_A, 'pgRealSC');
            expect(resolved).toEqual({ tenantUuid: TENANT_A, assistantId: 'asst_pgRealSC' });

            const asst = await dbMod.DatabaseHelpers.getAssistantByShortCode(KEY_A, 'pgRealSC');
            expect(asst).not.toBeNull();
            expect(asst.tenant_uuid).toBe(TENANT_A);

            const apply2 = await migration.up(dbMod.db, { dryRun: false });
            expect(apply2.inserted).toBe(0);
            expect(apply2.updated).toBe(0);
            expect(apply2.attached).toBe(0);
            expect(apply2.existingMappings).toBe(1);

            const downRes = await migration.down(dbMod.db, { dryRun: false });
            expect(downRes.ok).toBe(true);
            expect(downRes.deleted).toBe(1);
            expect(downRes.restored).toBe(0);
        } finally {
            try { await dbMod.db.pool.end(); } catch (_) {}
            if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
            else process.env.DATABASE_URL = prevDbUrl;
            if (prevUsePg === undefined) delete process.env.USE_POSTGRES;
            else process.env.USE_POSTGRES = prevUsePg;
        }
    });
});
