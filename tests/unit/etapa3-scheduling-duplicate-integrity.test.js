/**
 * 🧪 Etapa 3 — Integridade de agendamentos: falha fechada em duplicidade preexistente
 *
 * Prova que a migration não apaga/consolida registros conflitantes, não cria o
 * índice único e permite recuperação legítima após cancelamento de uma das linhas.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-eti3-duplicate-'));
process.env.DB_PATH = path.join(TMP_DIR, 'test.db');
process.env.USE_POSTGRES = 'false';
delete process.env.DATABASE_URL;

const {
    db,
    initializeDatabase,
    DatabaseHelpers,
    runTenantAppointmentIntegrityMigrations
} = require('../../database');

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const API_KEY_A = 'legacy_key_a_0123456789abcdef';
const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

const INDEX_NAME = 'ux_tenant_appointments_tenant_slot';

async function insertTenant() {
    await db.query('INSERT INTO tenants (id, name) VALUES ($1, $2)', [TENANT_A, 'Tenant Duplicidade']);
}

async function insertApiKey() {
    await db.query(
        `INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active)
         VALUES ($1, $2, $3, $4, 1)`,
        ['key-duplicate', TENANT_A, API_KEY_A, sha256(API_KEY_A)]
    );
}

async function insertDuplicate(id, status) {
    await db.query(
        `INSERT INTO tenant_appointments
            (id, api_key, lead_id, tenant_uuid, datetime, slot_key, status, notes, metadata, schedule_ref_id)
         VALUES ($1, $2, NULL, $3, '2026-12-18 10:00', '2026-12-18 10:00', $4, 'teste duplicidade', '{}', NULL)`,
        [id, API_KEY_A, TENANT_A, status]
    );
}

async function getRow(id) {
    const result = await db.query('SELECT * FROM tenant_appointments WHERE id = $1', [id]);
    return (result.rows || [])[0];
}

async function indexExists() {
    const result = await db.query(
        `SELECT name FROM sqlite_master WHERE type = 'index' AND name = $1`,
        [INDEX_NAME]
    );
    return (result.rows || []).length > 0;
}

beforeAll(async () => {
    await initializeDatabase();
    await insertTenant();
    await insertApiKey();
    // Remove a proteção para simular dados legados com duplicidade preexistente.
    await db.query('DROP INDEX IF EXISTS ux_tenant_appointments_tenant_slot');
}, 30000);

afterAll(() => {
    try { if (db.sqlite) db.sqlite.close(); } catch (_) {}
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

describe('Etapa 3 — duplicidade preexistente e falha fechada', () => {
    test('aborta sem criar índice e preserva ambas as reservas conflitantes', async () => {
        await insertDuplicate('dup-1', 'confirmado');
        await insertDuplicate('dup-2', 'pendente');

        const before = await Promise.all([getRow('dup-1'), getRow('dup-2')]);
        expect(before).toHaveLength(2);

        const integrity = await runTenantAppointmentIntegrityMigrations(db, false);

        expect(integrity.success).toBe(false);
        expect(integrity.stats.duplicates).toBeGreaterThanOrEqual(1);
        expect(integrity.stats.indexCreated).toBe(false);
        expect(await indexExists()).toBe(false);

        const after = await Promise.all([getRow('dup-1'), getRow('dup-2')]);
        expect(after).toHaveLength(2);
        for (const row of after) {
            expect(row.tenant_uuid).toBe(TENANT_A);
            expect(row.slot_key).toBe('2026-12-18 10:00');
            expect(row.datetime).toBe('2026-12-18 10:00');
        }
        expect(after[0].id).toBe('dup-1');
        expect(after[1].id).toBe('dup-2');
        expect(after[0].status).toBe('confirmado');
        expect(after[1].status).toBe('pendente');
        const countResult = await db.query('SELECT COUNT(*) AS c FROM tenant_appointments');
        expect(Number(countResult.rows[0].c)).toBe(2);
    });

    test('após cancelamento legítimo a migration cria o índice e concorrência/cancelamento/rebook funcionam', async () => {
        // Cancelar uma das linhas conflitantes é a resolução explícita do operador.
        await db.query("UPDATE tenant_appointments SET status = 'cancelado' WHERE id = 'dup-2'");

        const recovery = await runTenantAppointmentIntegrityMigrations(db, false);
        expect(recovery.success).toBe(true);
        expect(recovery.stats.duplicates).toBe(0);
        expect(recovery.stats.indexCreated).toBe(true);
        expect(await indexExists()).toBe(true);

        const attempts = await Promise.allSettled([
            DatabaseHelpers.createAppointment({
                apiKey: API_KEY_A,
                tenantId: TENANT_A,
                appointmentData: { datetime: '2026-12-18 11:00', status: 'confirmado' }
            }),
            DatabaseHelpers.createAppointment({
                apiKey: API_KEY_A,
                tenantId: TENANT_A,
                appointmentData: { datetime: '2026-12-18 11:00', status: 'confirmado' }
            })
        ]);
        const fulfilled = attempts.filter(a => a.status === 'fulfilled');
        const rejected = attempts.filter(a => a.status === 'rejected');
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(rejected[0].reason.code === 'SLOT_CONFLICT' || /UNIQUE|slot_key/i.test(rejected[0].reason.message || '')).toBe(true);

        const activeAt11 = await db.query(
            `SELECT COUNT(*) AS c FROM tenant_appointments
             WHERE tenant_uuid = $1 AND slot_key = $2 AND status != 'cancelado'`,
            [TENANT_A, '2026-12-18 11:00']
        );
        expect(Number(activeAt11.rows[0].c)).toBe(1);

        const created = fulfilled[0].value;
        const canceled = await DatabaseHelpers.updateAppointmentStatus(API_KEY_A, created.id, 'cancelado', {
            tenantUuid: TENANT_A
        });
        expect(canceled).not.toBeNull();
        expect(canceled.status).toBe('cancelado');

        const rebooked = await DatabaseHelpers.createAppointment({
            apiKey: API_KEY_A,
            tenantId: TENANT_A,
            appointmentData: { datetime: '2026-12-18 11:00', status: 'confirmado' }
        });
        expect(rebooked).not.toBeNull();
        expect(rebooked.id).not.toBe(created.id);
        expect(rebooked.tenant_uuid).toBe(TENANT_A);
        expect(rebooked.slot_key).toBe('2026-12-18 11:00');

        const activeAfterRebook = await db.query(
            `SELECT COUNT(*) AS c FROM tenant_appointments
             WHERE tenant_uuid = $1 AND slot_key = $2 AND status != 'cancelado'`,
            [TENANT_A, '2026-12-18 11:00']
        );
        expect(Number(activeAfterRebook.rows[0].c)).toBe(1);
    });
});