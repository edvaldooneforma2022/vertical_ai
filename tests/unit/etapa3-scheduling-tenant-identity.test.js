/**
 * Testes de Isolamento Multi-Tenant — Etapa 3 (getPublicSlots / tenant_appointments)
 *
 * Foco: getPublicSlots consulta tenant_appointments por tenant_uuid (canônico),
 * rejeita UUID inválido/ausente e apiKey incompatível, e propaga erro de consulta
 * (não devolve slots como livres). Mock de database — nenhum banco real.
 * scheduling-manager.js NÃO importa server.js.
 */

const crypto = require('crypto');
const mockDb = { query: jest.fn() };

jest.mock('../../database', () => ({
    db: mockDb,
    USE_POSTGRES: false
}), { virtual: true });

const { schedulingManager } = require('../../scheduling-manager');

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const API_KEY_A = 'lm_live_key_a_1234567890';
const API_KEY_B = 'lm_live_key_b_0987654321';
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const SHA_A = sha256(API_KEY_A);
const SHA_B = sha256(API_KEY_B);
const PREFIX_A = API_KEY_A.slice(0, 12);
const PREFIX_B = API_KEY_B.slice(0, 12);

function tomorrowStr() {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(0, 0, 0, 0);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Mock de db que simula o filtro real por tenant_uuid / tenant_id / credencial.
 */
function setupDb({ appointments = [], availability = {}, blocked = {}, bySha = {}, byPrefix = {} } = {}) {
    mockDb.query.mockImplementation(async (sql, params) => {
        const s = String(sql);
        if (s.includes('tenant_appointments')) {
            const [tenantId, apiKey] = params;
            const rows = appointments.filter(a => {
                const tenantMatch = a.tenant_uuid === tenantId;
                const nullTuuidCredMatch = (a.tenant_uuid === null || a.tenant_uuid === undefined) && apiKey && a.api_key === apiKey;
                const statusOk = a.status !== 'cancelado';
                return (tenantMatch || nullTuuidCredMatch) && statusOk;
            });
            return { rows };
        }
        if (s.includes('tenant_availability')) return { rows: availability[params[0]] || [] };
        if (s.includes('tenant_blocked_dates')) return { rows: blocked[params[0]] || [] };
        if (s.includes('api_keys_v2')) {
            const t = byPrefix[params[0]];
            return { rows: t ? [{ tenant_id: t }] : [] };
        }
        if (s.includes('api_keys')) {
            const t = bySha[params[0]];
            return { rows: t ? [{ tenant_id: t }] : [] };
        }
        return { rows: [] };
    });
}

describe('Etapa 3 — _resolveTenantId fail-closed', () => {
    beforeEach(() => {
        mockDb.query.mockReset();
    });

    test('retorna tenant UUID canônico quando apiKey resolve', async () => {
        mockDb.query.mockResolvedValueOnce({ rows: [{ tenant_id: TENANT_A }] });
        const result = await schedulingManager._resolveTenantId(API_KEY_A);
        expect(result).toBe(TENANT_A);
    });

    test('FAIL-CLOSED: retorna null quando apiKey não resolve (sem fallback)', async () => {
        mockDb.query.mockResolvedValueOnce({ rows: [] });
        expect(await schedulingManager._resolveTenantId(API_KEY_A)).toBeNull();
    });

    test('FAIL-CLOSED: retorna null quando tenant_id não é UUID', async () => {
        mockDb.query.mockResolvedValueOnce({ rows: [{ tenant_id: 'not-a-uuid' }] });
        expect(await schedulingManager._resolveTenantId(API_KEY_A)).toBeNull();
    });

    test('FAIL-CLOSED: retorna null quando o banco lança erro', async () => {
        mockDb.query.mockRejectedValueOnce(new Error('DB down'));
        expect(await schedulingManager._resolveTenantId(API_KEY_A)).toBeNull();
    });

    test('nunca retorna a própria apiKey como tenant', async () => {
        mockDb.query.mockResolvedValueOnce({ rows: [{ tenant_id: API_KEY_A }] });
        expect(await schedulingManager._resolveTenantId(API_KEY_A)).toBeNull();
    });
});

describe('Etapa 3 — getPublicSlots: isolamento via tenant_appointments/tenant_uuid', () => {
    beforeEach(() => {
        mockDb.query.mockReset();
        schedulingManager.cache.clear();
    });

    const availA = (dow) => [{ id: 1, day_of_week: dow, start_time: '09:00', end_time: '11:00', slot_duration_minutes: 60 }];

    test('Agendamento do tenant A bloqueia horário de A', async () => {
        const t = tomorrowStr();
        const dow = new Date(t + 'T00:00:00').getDay();
        setupDb({
            appointments: [{ id: 'a1', tenant_uuid: TENANT_A, api_key: API_KEY_A, datetime: `${t} 09:00`, status: 'pendente' }],
            availability: { [TENANT_A]: availA(dow) },
            bySha: { [SHA_A]: TENANT_A },
            byPrefix: { [PREFIX_A]: TENANT_A }
        });
        const slots = await schedulingManager.getPublicSlots(TENANT_A, 1, API_KEY_A);
        const day = slots.find(s => s.date === t);
        expect(day).toBeDefined();
        expect(day.times).not.toContain('09:00'); // bloqueado pelo próprio A
        expect(day.times).toContain('10:00');    // mas 10:00 segue livre
    });

    test('Agendamento do tenant B não bloqueia horário de A', async () => {
        const t = tomorrowStr();
        const dow = new Date(t + 'T00:00:00').getDay();
        setupDb({
            appointments: [{ id: 'b1', tenant_uuid: TENANT_B, api_key: API_KEY_B, datetime: `${t} 09:00`, status: 'pendente' }],
            availability: { [TENANT_A]: availA(dow) },
            bySha: { [SHA_A]: TENANT_A },
            byPrefix: { [PREFIX_A]: TENANT_A }
        });
        const slots = await schedulingManager.getPublicSlots(TENANT_A, 1, API_KEY_A);
        const day = slots.find(s => s.date === t);
        expect(day.times).toContain('09:00'); // B não bloqueia A
    });

    test('Agendamento cancelado não bloqueia', async () => {
        const t = tomorrowStr();
        const dow = new Date(t + 'T00:00:00').getDay();
        setupDb({
            appointments: [{ id: 'a1', tenant_uuid: TENANT_A, api_key: API_KEY_A, datetime: `${t} 09:00`, status: 'cancelado' }],
            availability: { [TENANT_A]: availA(dow) },
            bySha: { [SHA_A]: TENANT_A },
            byPrefix: { [PREFIX_A]: TENANT_A }
        });
        const slots = await schedulingManager.getPublicSlots(TENANT_A, 1, API_KEY_A);
        const day = slots.find(s => s.date === t);
        expect(day.times).toContain('09:00'); // cancelado não bloqueia
    });

    test('UUID e API Key incompatíveis são rejeitados', async () => {
        setupDb({ bySha: { [SHA_B]: TENANT_B }, byPrefix: { [PREFIX_B]: TENANT_B } });
        await expect(schedulingManager.getPublicSlots(TENANT_A, 7, API_KEY_B))
            .rejects.toThrow(/nao corresponde ao tenant/);
    });

    test('Ausência de UUID é rejeitada', async () => {
        await expect(schedulingManager.getPublicSlots(null, 7, API_KEY_A)).rejects.toThrow(/tenantId ausente/);
        await expect(schedulingManager.getPublicSlots('', 7, API_KEY_A)).rejects.toThrow(/tenantId ausente/);
        await expect(schedulingManager.getPublicSlots('not-a-uuid', 7, API_KEY_A)).rejects.toThrow(/tenantId ausente/);
    });

    test('Erro de consulta de agendamentos não retorna slots como livres (propaga)', async () => {
        const t = tomorrowStr();
        const dow = new Date(t + 'T00:00:00').getDay();
        setupDb({
            appointments: [],
            availability: { [TENANT_A]: availA(dow) },
            bySha: { [SHA_A]: TENANT_A },
            byPrefix: { [PREFIX_A]: TENANT_A }
        });
        // força falha na consulta a tenant_appointments, mas resolve a apiKey
        mockDb.query.mockImplementation(async (sql, params) => {
            const s = String(sql);
            if (s.includes('tenant_appointments')) throw new Error('db unavailable');
            if (s.includes('api_keys_v2')) return { rows: params[0] === PREFIX_A ? [{ tenant_id: TENANT_A }] : [] };
            if (s.includes('api_keys')) return { rows: params[0] === SHA_A ? [{ tenant_id: TENANT_A }] : [] };
            if (s.includes('tenant_availability')) return { rows: availA(dow) };
            if (s.includes('tenant_blocked_dates')) return { rows: [] };
            return { rows: [] };
        });
        await expect(schedulingManager.getPublicSlots(TENANT_A, 7, API_KEY_A))
            .rejects.toThrow(/falha ao verificar agendamentos|db unavailable/);
    });

    test('Caller ativo: tenantId canônico + apiKey do mesmo tenant consulta tenant_appointments por tenant_uuid', async () => {
        const t = tomorrowStr();
        const dow = new Date(t + 'T00:00:00').getDay();
        setupDb({
            appointments: [{ id: 'a1', tenant_uuid: TENANT_A, api_key: API_KEY_A, datetime: `${t} 09:00`, status: 'pendente' }],
            availability: { [TENANT_A]: availA(dow) },
            bySha: { [SHA_A]: TENANT_A },
            byPrefix: { [PREFIX_A]: TENANT_A }
        });
        await schedulingManager.getPublicSlots(TENANT_A, 1, API_KEY_A);

        const apptCall = mockDb.query.mock.calls.find(([sql]) => String(sql).includes('tenant_appointments'));
        expect(apptCall).toBeDefined();
        expect(String(apptCall[0])).toContain('tenant_uuid');
        expect(apptCall[0]).not.toMatch(/FROM appointments\s*$/); // não usa a tabela inexistente
        expect(apptCall[1][0]).toBe(TENANT_A);
        // não usa UUID como api_key: o parâmetro de api_key é a credencial real
        expect(apptCall[1][1]).toBe(API_KEY_A);
        expect(apptCall[1][1]).not.toBe(TENANT_A);
    });

    test('Sem apiKey, consulta apenas por tenant_uuid (não usa UUID como api_key)', async () => {
        const t = tomorrowStr();
        const dow = new Date(t + 'T00:00:00').getDay();
        setupDb({
            appointments: [{ id: 'a1', tenant_uuid: TENANT_A, api_key: API_KEY_A, datetime: `${t} 09:00`, status: 'pendente' }],
            availability: { [TENANT_A]: availA(dow) }
        });
        const slots = await schedulingManager.getPublicSlots(TENANT_A, 1);
        const apptCall = mockDb.query.mock.calls.find(([sql]) => String(sql).includes('tenant_appointments'));
        expect(apptCall).toBeDefined();
        expect(String(apptCall[0])).toContain('tenant_uuid');
        expect(apptCall[1]).toEqual([TENANT_A]); // sem parâmetro api_key
        const day = slots.find(s => s.date === t);
        expect(day).toBeDefined();
        expect(day.times).not.toContain('09:00');
        expect(day.times).toContain('10:00');
    });
});
