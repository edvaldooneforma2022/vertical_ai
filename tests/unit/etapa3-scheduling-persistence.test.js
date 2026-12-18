/**
 * 🧪 Etapa 3 — Persistência real em SQLite descartável (DB_PATH isolado)
 *
 * Cobre: UUID canônico na gravação, slot_key, isolamento de leitura,
 * legado tenant_uuid NULL, backfill, ambiguidade, cancelamento liberando
 * slot e concorrência (índice único), sem usar o banco real.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-eti3-persist-'));
process.env.DB_PATH = path.join(TMP_DIR, 'test.db');
process.env.USE_POSTGRES = 'false';
delete process.env.DATABASE_URL;

const {
    db,
    initializeDatabase,
    DatabaseHelpers,
    runTenantAppointmentIntegrityMigrations
} = require('../../database');
const { schedulingManager } = require('../../scheduling-manager');

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const API_KEY_A = 'legacy_key_a_0123456789abcdef';
const API_KEY_B = 'legacy_key_b_0123456789abcdef';
const AMBIGUOUS_KEY = 'legacy_key_ambiguous_0123456789';

const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

async function insertTenant(id, name) {
    await db.query(`INSERT INTO tenants (id, name) VALUES ($1, $2)`, [id, name]);
}

async function insertApiKey(keyId, tenantId, keyValue) {
    await db.query(
        `INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active)
         VALUES ($1, $2, $3, $4, 1)`,
        [keyId, tenantId, keyValue, sha256(keyValue)]
    );
}

async function insertAppointmentRaw({ id, tenantUuid = null, apiKey, datetime, slotKey = null, status = 'confirmado' }) {
    await db.query(
        `INSERT INTO tenant_appointments
            (id, api_key, lead_id, tenant_uuid, datetime, slot_key, status, notes, metadata)
         VALUES ($1, $2, NULL, $3, $4, $5, $6, 'teste', '{}')`,
        [id, apiKey, tenantUuid, datetime, slotKey, status]
    );
}

async function getRow(id) {
    const result = await db.query('SELECT * FROM tenant_appointments WHERE id = $1', [id]);
    return (result.rows || [])[0];
}

beforeAll(async () => {
    await initializeDatabase();
    await insertTenant(TENANT_A, 'Tenant A');
    await insertTenant(TENANT_B, 'Tenant B');
    await insertApiKey('key-a', TENANT_A, API_KEY_A);
    await insertApiKey('key-b', TENANT_B, API_KEY_B);
}, 30000);

afterAll(() => {
    try { if (db.sqlite) db.sqlite.close(); } catch (_) {}
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

describe('Etapa 3 — escrita canônica e índice único', () => {
    test('grava tenant_uuid e slot_key canônicos', async () => {
        const apt = await DatabaseHelpers.createAppointment({
            apiKey: API_KEY_A,
            tenantId: TENANT_A,
            appointmentData: { datetime: '2026-12-18 10:00', status: 'confirmado', notes: 'canonical' }
        });
        expect(apt.tenant_uuid).toBe(TENANT_A);
        expect(apt.slot_key).toBe('2026-12-18 10:00');
        expect(apt.datetime).toBe('2026-12-18 10:00');
    });

    test('rejeita duplicata concorrente no mesmo tenant/slot', async () => {
        const attempts = await Promise.allSettled([
            DatabaseHelpers.createAppointment({
                apiKey: API_KEY_A,
                tenantId: TENANT_A,
                appointmentData: { datetime: '2026-12-19 10:00', status: 'confirmado' }
            }),
            DatabaseHelpers.createAppointment({
                apiKey: API_KEY_A,
                tenantId: TENANT_A,
                appointmentData: { datetime: '2026-12-19 10:00', status: 'confirmado' }
            })
        ]);
        const fulfilled = attempts.filter(a => a.status === 'fulfilled');
        const rejected = attempts.filter(a => a.status === 'rejected');
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        const reason = rejected[0].reason;
        expect(reason.code === 'SLOT_CONFLICT' || /UNIQUE|slot_key/i.test(reason.message || '')).toBe(true);

        const rows = await db.query(
            `SELECT COUNT(*) AS c FROM tenant_appointments
             WHERE tenant_uuid = $1 AND slot_key = $2 AND status != 'cancelado'`,
            [TENANT_A, '2026-12-19 10:00']
        );
        expect(Number(rows.rows[0].c)).toBe(1);
    });

    test('permite mesmo slot em tenants diferentes', async () => {
        const apt = await DatabaseHelpers.createAppointment({
            apiKey: API_KEY_B,
            tenantId: TENANT_B,
            appointmentData: { datetime: '2026-12-18 10:00', status: 'confirmado' }
        });
        expect(apt.tenant_uuid).toBe(TENANT_B);
        expect(apt.slot_key).toBe('2026-12-18 10:00');
    });

    test('recusa apiKey de outro tenant para o tenant informado', async () => {
        await expect(DatabaseHelpers.createAppointment({
            apiKey: API_KEY_A,
            tenantId: TENANT_B,
            appointmentData: { datetime: '2026-12-22 10:00' }
        })).rejects.toMatchObject({ code: 'TENANT_IDENTITY_MISMATCH' });
    });
});

describe('Etapa 3 — leitura isolada e legado', () => {
    test('tenant B não vê agendamentos de A e vice-versa', async () => {
        const aRows = await DatabaseHelpers.getAppointmentsByTenant(TENANT_A);
        const bRows = await DatabaseHelpers.getAppointmentsByTenant(TENANT_B);
        expect(aRows.some(r => r.datetime === '2026-12-18 10:00' && r.tenant_uuid === TENANT_A)).toBe(true);
        expect(bRows.some(r => r.datetime === '2026-12-18 10:00' && r.tenant_uuid === TENANT_A)).toBe(false);
        expect(bRows.some(r => r.datetime === '2026-12-18 10:00' && r.tenant_uuid === TENANT_B)).toBe(true);
    });

    test('legado tenant_uuid NULL com apiKey do tenant é bloqueado para ele e não para o outro', async () => {
        const legacyId = 'legacy-0001';
        await insertAppointmentRaw({
            id: legacyId,
            tenantUuid: null,
            apiKey: API_KEY_A,
            datetime: '2026-12-20 10:00',
            slotKey: '2026-12-20 10:00'
        });

        const bookedA = await schedulingManager._loadBookedSlots(TENANT_A, API_KEY_A);
        const bookedB = await schedulingManager._loadBookedSlots(TENANT_B, API_KEY_B);
        expect(bookedA.has('2026-12-20 10:00')).toBe(true);
        expect(bookedB.has('2026-12-20 10:00')).toBe(false);

        // Backfill idempotente deve atribuir ao tenant correto pela apiKey única
        const integrity = await runTenantAppointmentIntegrityMigrations(db, false);
        expect(integrity.success).toBe(true);
        const row = await getRow(legacyId);
        expect(row.tenant_uuid).toBe(TENANT_A);
        expect(row.slot_key).toBe('2026-12-20 10:00');
    });

    test('legado com chave ambígua permanece NULL e é contabilizado', async () => {
        // Mesma apiKey em dois tenants => ambiguidade; não atribuir a nenhum
        await insertApiKey('key-amb-a', TENANT_A, AMBIGUOUS_KEY);
        await insertApiKey('key-amb-b', TENANT_B, AMBIGUOUS_KEY);
        const ambiguousId = 'legacy-ambiguous-1';
        await insertAppointmentRaw({
            id: ambiguousId,
            tenantUuid: null,
            apiKey: AMBIGUOUS_KEY,
            datetime: '2026-12-23 10:00',
            slotKey: '2026-12-23 10:00'
        });

        const integrity = await runTenantAppointmentIntegrityMigrations(db, false);
        expect(integrity.success).toBe(true);
        expect(integrity.stats.ambiguousTenant).toBeGreaterThanOrEqual(1);
        const row = await getRow(ambiguousId);
        expect(row.tenant_uuid).toBeNull();
        expect(row.slot_key).toBe('2026-12-23 10:00');
    });

    test('backfill de slot_key a partir de datetime legado', async () => {
        const legacyId = 'legacy-slot-1';
        await insertAppointmentRaw({
            id: legacyId,
            tenantUuid: TENANT_A,
            apiKey: API_KEY_A,
            datetime: '2026-12-21T10:00:00',
            slotKey: null
        });
        const integrity = await runTenantAppointmentIntegrityMigrations(db, false);
        expect(integrity.success).toBe(true);
        const row = await getRow(legacyId);
        expect(row.slot_key).toBe('2026-12-21 10:00');
    });
});

describe('Etapa 3 — cancelamento e concorrência', () => {
    test('cancelamento libera o slot para o mesmo tenant', async () => {
        const canceled = await DatabaseHelpers.updateAppointmentStatus(
            API_KEY_A,
            'legacy-0001',
            'cancelado',
            { tenantUuid: TENANT_A }
        );
        expect(canceled).not.toBeNull();
        expect(canceled.status).toBe('cancelado');

        const newApt = await DatabaseHelpers.createAppointment({
            apiKey: API_KEY_A,
            tenantId: TENANT_A,
            appointmentData: { datetime: '2026-12-20 10:00', status: 'confirmado' }
        });
        expect(newApt.tenant_uuid).toBe(TENANT_A);
        expect(newApt.slot_key).toBe('2026-12-20 10:00');
    });

    test('getPublicBlocks não vaza ocupação de outro tenant', async () => {
        // Slot só do tenant A
        await DatabaseHelpers.createAppointment({
            apiKey: API_KEY_A,
            tenantId: TENANT_A,
            appointmentData: { datetime: '2026-12-18 11:00', status: 'confirmado' }
        });

        const slotsA = await schedulingManager.getPublicSlots(TENANT_A, 14, API_KEY_A);
        const slotsB = await schedulingManager.getPublicSlots(TENANT_B, 14, API_KEY_B);
        const has = (slots, date, time) => !!slots.find(d => d.date === date)?.times.includes(time);

        // A vê seu próprio slot como ocupado
        expect(has(slotsA, '2026-12-18', '11:00')).toBe(false);
        // B não vê o slot de A como ocupado
        expect(has(slotsB, '2026-12-18', '11:00')).toBe(true);
        // O slot 10:00 é ocupado pelo próprio B (não é vazamento; é o agendamento de B)
        expect(has(slotsB, '2026-12-18', '10:00')).toBe(false);
    });
});