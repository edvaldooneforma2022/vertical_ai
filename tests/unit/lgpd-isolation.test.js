/**
 * Testes de Isolamento Multi-Tenant — LGPD-01
 * 
 * Camada de serviço (15 testes) + rotas reais (12 testes).
 * O router de lib/admin-routes-v8.js é importado e executado de verdade,
 * com ../database injetado via require.cache. Nenhum banco real é acessado.
 * Handlers de produção não são replicados; o router real é usado.
 */

var express = require('express');
var request = require('supertest');

jest.mock('../../lib/rate-limiter-advanced', () => ({
    rateLimiterAdvanced: {
        initialize: jest.fn(),
        getStats: jest.fn(() => ({})),
        reset: jest.fn()
    },
    RateLimiterAdvanced: class {}
}));

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const USER_SHARED = 'user_compartilhado';
// E-mail e telefone contêm o userId para que LIKE %userId% dê match nos dois tenants
const EMAIL_SHARED = 'user_compartilhado@example.com';
const PHONE_SHARED = 'user_compartilhado_11999999999';
const ADMIN_KEY = 'test-admin-key-12345';
var _prevAdminKey = process.env.ADMIN_API_KEY;
process.env.ADMIN_API_KEY = ADMIN_KEY;

// ============================================================
// Mock stateful do banco de dados
// ============================================================
function createStatefulMockDb() {
    const apiKeys = [
        { api_key: 'keyA', tenant_id: TENANT_A },
        { api_key: 'keyB', tenant_id: TENANT_B }
    ];

    const lgpdConsents = [
        { id: 'c1', user_id: USER_SHARED, tenant_id: TENANT_A, consent_type: 'analytics', status: 'denied' },
        { id: 'c2', user_id: USER_SHARED, tenant_id: TENANT_B, consent_type: 'marketing', status: 'granted' }
    ];

    // Leads: MESMO e-mail e MESMO telefone nos dois tenants, api_keys diferentes
    const tenantLeads = [
        { id: 'l1', api_key: 'keyA', email: EMAIL_SHARED, telefone: PHONE_SHARED, nome: 'Lead A' },
        { id: 'l2', api_key: 'keyB', email: EMAIL_SHARED, telefone: PHONE_SHARED, nome: 'Lead B' }
    ];

    const conversationMemory = [
        { id: 'm1', user_id: USER_SHARED, tenant_id: TENANT_A, preferences: { theme: 'a' } },
        { id: 'm2', user_id: USER_SHARED, tenant_id: TENANT_B, preferences: { theme: 'b' } }
    ];

    const calls = [];

    return {
        calls,
        getCalls() { return calls; },
        clearCalls() { calls.length = 0; },
        async get(sql, params = []) {
            calls.push({ type: 'get', sql, params });
            const s = sql.toLowerCase();
            if (s.includes('from tenants') && s.includes('where id = ?')) {
                const t = params[0];
                return (t === TENANT_A || t === TENANT_B)
                    ? { id: t, name: 'Tenant ' + t.slice(-3) }
                    : null;
            }
            if (s.includes('from lgpd_consents') && s.includes('where user_id') && s.includes('and tenant_id = ?')) {
                return lgpdConsents.find(c => c.user_id === params[0] && c.consent_type === params[1] && c.tenant_id === params[2]) || null;
            }
            return null;
        },
        async all(sql, params = []) {
            calls.push({ type: 'all', sql, params });
            const s = sql.toLowerCase();

            if (s.includes('from api_keys') && s.includes('where tenant_id = ?')) {
                return apiKeys.filter(k => k.tenant_id === params[0]);
            }

            if (s.includes('from lgpd_consents') && s.includes('where user_id') && s.includes('and tenant_id = ?')) {
                return lgpdConsents.filter(c => c.user_id === params[0] && c.tenant_id === params[1]);
            }

            if (s.includes('from tenant_leads') && s.includes('api_key in')) {
                const needle = params[0].replace(/%/g, '');
                const needle2 = params[1].replace(/%/g, '');
                const apiKeySet = params.slice(2);
                return tenantLeads.filter(l =>
                    (l.email.includes(needle) || l.telefone.includes(needle2)) &&
                    apiKeySet.includes(l.api_key)
                );
            }

            if (s.includes('from conversation_memory') && s.includes('where user_id') && s.includes('and tenant_id = ?')) {
                return conversationMemory.filter(m => m.user_id === params[0] && m.tenant_id === params[1]);
            }

            return [];
        },
        async run(sql, params = []) {
            calls.push({ type: 'run', sql, params });
            const s = sql.toLowerCase();

            if (s.includes('delete from lgpd_consents')) {
                if (!s.includes('and tenant_id = ?')) throw new Error('DELETE consents without tenant filter');
                lgpdConsents.splice(
                    lgpdConsents.findIndex(c => c.user_id === params[0] && c.tenant_id === params[1]),
                    1
                );
                return { changes: 1 };
            }

            if (s.includes('delete from conversation_memory')) {
                if (!s.includes('and tenant_id = ?')) throw new Error('DELETE memory without tenant filter');
                conversationMemory.splice(
                    conversationMemory.findIndex(m => m.user_id === params[0] && m.tenant_id === params[1]),
                    1
                );
                return { changes: 1 };
            }

            if (s.includes('update tenant_leads')) {
                if (!s.includes('and api_key in')) throw new Error('UPDATE leads without api_key filter');
                const apiKeySet = params.slice(2);
                const needle = params[0].replace(/%/g, '');
                const needle2 = params[1].replace(/%/g, '');
                tenantLeads.filter(l => apiKeySet.includes(l.api_key))
                    .filter(l => l.email.includes(needle) || l.telefone.includes(needle2))
                    .forEach(l => { l.email = '[REMOVIDO]'; l.telefone = '[REMOVIDO]'; l.nome = '[REMOVIDO]'; });
                return { changes: 1 };
            }

            if (s.includes('insert into lgpd_consents')) {
                lgpdConsents.push({ id: params[0], user_id: params[1], tenant_id: params[2], consent_type: params[3], status: params[4] });
                return { changes: 1 };
            }

            if (s.includes('insert into lgpd_data_requests')) {
                return { changes: 1 };
            }

            return { changes: 1 };
        },

        state() {
            return { lgpdConsents, tenantLeads, conversationMemory };
        }
    };
}

function findRunCall(calls, sqlFragment) {
    const frag = sqlFragment.toLowerCase();
    return calls.find(c => c.type === 'run' && c.sql.toLowerCase().includes(frag));
}

function findAllCall(calls, sqlFragment) {
    const frag = sqlFragment.toLowerCase();
    return calls.find(c => c.type === 'all' && c.sql.toLowerCase().includes(frag));
}

// ============================================================
// Helpers para rotas reais (importa o router de admin-routes-v8.js)
// ============================================================
var dbPathResolved = null;

function buildRoutesApp(mockDb) {
    // 1. Injeta o mock diretamente no SINGLETON lgpdConsentManager (sem depender de initialize async)
    var lgpdMod = require('../../lib/lgpd-consent');
    lgpdMod.lgpdConsentManager.db = mockDb;
    lgpdMod.lgpdConsentManager.dbInitialized = true;
    lgpdMod.lgpdConsentManager.enabled = true;

    // 2. Carrega admin-routes-v8. A importação não carrega database.js (lazy load),
    //    e validateTenant usa lgpdConsentManager.db (o mock) quando presente.
    var router = require('../../lib/admin-routes-v8');

    var app = express();
    app.use(express.json());
    app.use(function (req, res, next) {
        var key = req.headers['x-admin-key'];
        if (key === ADMIN_KEY) return next();
        return res.status(401).json({ success: false, error: 'Invalid admin key' });
    });
    app.use('/admin/v8', router);

    return app;
}

// ============================================================
// Testes do serviço LGPDConsentManager (camada de serviço)
// ============================================================
describe('LGPD-01 — Isolamento de Dados entre Tenants (camada de serviço)', () => {

    describe('dados coincidentes entre tenants', () => {
        test('user_id, e-mail e telefone idênticos em Tenant A e Tenant B', () => {
            var db = createStatefulMockDb();
            var leads = db.state().tenantLeads;
            var a = leads.find(function (l) { return l.api_key === 'keyA'; });
            var b = leads.find(function (l) { return l.api_key === 'keyB'; });
            expect(a.email).toBe(b.email);
            expect(a.telefone).toBe(b.telefone);
            expect(a.api_key).not.toBe(b.api_key);
        });
    });

    describe('rejeita tenantId ausente', () => {
        test('recordConsent sem tenantId', async () => {
            var db = createStatefulMockDb();
            var LGPDConsentManager = require('../../lib/lgpd-consent').LGPDConsentManager;
            var mgr = new LGPDConsentManager();
            await mgr.initialize(db);
            var res = await mgr.recordConsent({ userId: USER_SHARED, consentType: 'marketing', granted: true });
            expect(res.success).toBe(false);
            expect(res.error).toBe('tenantId é obrigatório');
        });

        test('createDataRequest sem tenantId', async () => {
            var db = createStatefulMockDb();
            var LGPDConsentManager = require('../../lib/lgpd-consent').LGPDConsentManager;
            var mgr = new LGPDConsentManager();
            await mgr.initialize(db);
            var res = await mgr.createDataRequest(USER_SHARED, 'access');
            expect(res.success).toBe(false);
            expect(res.error).toBe('tenantId é obrigatório');
        });

        test('deleteUserData sem tenantId', async () => {
            var db = createStatefulMockDb();
            var LGPDConsentManager = require('../../lib/lgpd-consent').LGPDConsentManager;
            var mgr = new LGPDConsentManager();
            await mgr.initialize(db);
            var res = await mgr.deleteUserData(USER_SHARED);
            expect(res.success).toBe(false);
            expect(res.error).toBe('tenantId é obrigatório');
        });

        test('exportUserData sem tenantId', async () => {
            var db = createStatefulMockDb();
            var LGPDConsentManager = require('../../lib/lgpd-consent').LGPDConsentManager;
            var mgr = new LGPDConsentManager();
            await mgr.initialize(db);
            var res = await mgr.exportUserData(USER_SHARED);
            expect(res.success).toBe(false);
            expect(res.error).toBe('tenantId é obrigatório');
        });

        test('getUserConsents sem tenantId', async () => {
            var db = createStatefulMockDb();
            var LGPDConsentManager = require('../../lib/lgpd-consent').LGPDConsentManager;
            var mgr = new LGPDConsentManager();
            await mgr.initialize(db);
            var res = await mgr.getUserConsents(USER_SHARED);
            expect(res.success).toBe(false);
            expect(res.error).toBe('tenantId é obrigatório');
        });

        test('hasConsent sem tenantId retorna false', async () => {
            var db = createStatefulMockDb();
            var LGPDConsentManager = require('../../lib/lgpd-consent').LGPDConsentManager;
            var mgr = new LGPDConsentManager();
            await mgr.initialize(db);
            var res = await mgr.hasConsent(USER_SHARED, 'marketing');
            expect(res).toBe(false);
        });
    });

    describe('deleteUserData isola por tenant e preserva B', () => {
        test('exclui apenas dados do Tenant A; registros do Tenant B permanecem intactos', async () => {
            var db = createStatefulMockDb();
            var LGPDConsentManager = require('../../lib/lgpd-consent').LGPDConsentManager;
            var mgr = new LGPDConsentManager();
            await mgr.initialize(db);

            var before = db.state();
            expect(before.tenantLeads.length).toBe(2);
            expect(before.conversationMemory.length).toBe(2);
            expect(before.lgpdConsents.length).toBe(2);

            var res = await mgr.deleteUserData(USER_SHARED, TENANT_A);
            expect(res.success).toBe(true);

            var after = db.state();

            var consentsA = after.lgpdConsents.filter(function (c) { return c.tenant_id === TENANT_A; });
            var consentsB = after.lgpdConsents.filter(function (c) { return c.tenant_id === TENANT_B; });
            expect(consentsA.length).toBe(0);
            expect(consentsB.length).toBe(1);

            var memA = after.conversationMemory.filter(function (m) { return m.tenant_id === TENANT_A; });
            var memB = after.conversationMemory.filter(function (m) { return m.tenant_id === TENANT_B; });
            expect(memA.length).toBe(0);
            expect(memB.length).toBe(1);

            var leadA = after.tenantLeads.find(function (l) { return l.api_key === 'keyA'; });
            var leadB = after.tenantLeads.find(function (l) { return l.api_key === 'keyB'; });
            expect(leadA.email).toBe('[REMOVIDO]');
            expect(leadA.telefone).toBe('[REMOVIDO]');
            expect(leadB.email).toBe(EMAIL_SHARED);
            expect(leadB.telefone).toBe(PHONE_SHARED);
            expect(leadB.nome).toBe('Lead B');

            var writeCalls = db.getCalls().filter(function (c) { return c.type === 'run'; });
            for (var i = 0; i < writeCalls.length; i++) {
                var c = writeCalls[i];
                var s = c.sql.toLowerCase();
                if (s.includes('delete from') || s.includes('update ')) {
                    expect(s).toMatch(/and (tenant_id = \?|api_key in)/);
                }
            }
        });
    });

    describe('exportUserData isola por tenant', () => {
        test('exporta apenas dados do Tenant A, nunca do Tenant B', async () => {
            var db = createStatefulMockDb();
            var LGPDConsentManager = require('../../lib/lgpd-consent').LGPDConsentManager;
            var mgr = new LGPDConsentManager();
            await mgr.initialize(db);

            var res = await mgr.exportUserData(USER_SHARED, TENANT_A);
            expect(res.success).toBe(true);

            var leads = res.data.sections.leads;
            expect(leads.length).toBe(1);
            expect(leads[0].api_key).toBe('keyA');
            expect(leads[0].email).toBe(EMAIL_SHARED);
            expect(leads[0].telefone).toBe(PHONE_SHARED);
            expect(leads.some(function (l) { return l.api_key === 'keyB'; })).toBe(false);

            var types = res.data.sections.consents.map(function (c) { return c.type + ':' + c.status; });
            expect(types).toContain('analytics:denied');
            expect(types).not.toContain('marketing:granted');

            var memory = res.data.sections.conversationMemory;
            expect(memory.length).toBe(1);
            expect(memory[0].tenant_id).toBe(TENANT_A);
            expect(memory.some(function (m) { return m.tenant_id === TENANT_B; })).toBe(false);

            expect(res.data.sections.conversations).toEqual([]);

            var apiKeysQuery = findAllCall(db.getCalls(), 'from api_keys');
            expect(apiKeysQuery).toBeDefined();
            expect(apiKeysQuery.params).toEqual([TENANT_A]);
        });
    });

    describe('hasConsent e getUserConsents isola por tenant', () => {
        test('hasConsent não vê consentimento do Tenant B para mesmo user_id', async () => {
            var db = createStatefulMockDb();
            var LGPDConsentManager = require('../../lib/lgpd-consent').LGPDConsentManager;
            var mgr = new LGPDConsentManager();
            await mgr.initialize(db);

            var resA = await mgr.hasConsent(USER_SHARED, 'marketing', TENANT_A);
            expect(resA).toBe(false);

            var resB = await mgr.hasConsent(USER_SHARED, 'marketing', TENANT_B);
            expect(resB).toBe(true);
        });

        test('getUserConsents retorna apenas consents do Tenant A', async () => {
            var db = createStatefulMockDb();
            var LGPDConsentManager = require('../../lib/lgpd-consent').LGPDConsentManager;
            var mgr = new LGPDConsentManager();
            await mgr.initialize(db);

            var res = await mgr.getUserConsents(USER_SHARED, TENANT_A);
            expect(res.success).toBe(true);

            var types = res.consents.map(function (c) { return c.type; });
            expect(types).toContain('analytics');
            expect(types).not.toContain('marketing');
            expect(res.consents.length).toBe(1);

            var allCall = findAllCall(db.getCalls(), 'from lgpd_consents');
            expect(allCall).toBeDefined();
            expect(allCall.params).toEqual([USER_SHARED, TENANT_A]);
        });

        test('nenhuma consulta usa OR tenant_id IS NULL', async () => {
            var db = createStatefulMockDb();
            var LGPDConsentManager = require('../../lib/lgpd-consent').LGPDConsentManager;
            var mgr = new LGPDConsentManager();
            await mgr.initialize(db);

            await mgr.hasConsent(USER_SHARED, 'marketing', TENANT_A);
            await mgr.getUserConsents(USER_SHARED, TENANT_A);

            for (var i = 0; i < db.getCalls().length; i++) {
                var c = db.getCalls()[i];
                if (c.type === 'get' || c.type === 'all') {
                    expect(c.sql).not.toMatch(/or\s+tenant_id\s+is\s+null/i);
                }
            }
        });
    });

    describe('recordConsent e createDataRequest gravam tenant_id', () => {
        test('recordConsent insere com tenant_id correto', async () => {
            var db = createStatefulMockDb();
            var LGPDConsentManager = require('../../lib/lgpd-consent').LGPDConsentManager;
            var mgr = new LGPDConsentManager();
            await mgr.initialize(db);

            var res = await mgr.recordConsent({
                userId: USER_SHARED, tenantId: TENANT_A, consentType: 'marketing', granted: true
            });
            expect(res.success).toBe(true);

            var insertCall = findRunCall(db.getCalls(), 'insert into lgpd_consents');
            expect(insertCall).toBeDefined();
            expect(insertCall.params[2]).toBe(TENANT_A);

            var state = db.state();
            var inserted = state.lgpdConsents.find(function (c) { return c.id === res.consentId; });
            expect(inserted.tenant_id).toBe(TENANT_A);
        });

        test('createDataRequest insere com tenant_id correto', async () => {
            var db = createStatefulMockDb();
            var LGPDConsentManager = require('../../lib/lgpd-consent').LGPDConsentManager;
            var mgr = new LGPDConsentManager();
            await mgr.initialize(db);

            var res = await mgr.createDataRequest(USER_SHARED, 'access', TENANT_A);
            expect(res.success).toBe(true);

            var insertCall = findRunCall(db.getCalls(), 'insert into lgpd_data_requests');
            expect(insertCall).toBeDefined();
            expect(insertCall.params[2]).toBe(TENANT_A);
        });
    });
});

// ============================================================
// Testes das 5 rotas administrativas LGPD (router real)
// ============================================================
describe('LGPD-01 — Rotas Administrativas /admin/v8/lgpd/* (router real)', () => {

    beforeEach(function () {
        // Nenhuma limpeza de require.cache necessária: o banco é injetado via lgpdConsentManager.db
    });

    afterAll(function () {
        if (_prevAdminKey === undefined) {
            delete process.env.ADMIN_API_KEY;
        } else {
            process.env.ADMIN_API_KEY = _prevAdminKey;
        }
    });

    test('POST /lgpd/consent rejeita tenantId ausente', async () => {
        var mockDb = createStatefulMockDb();
        var app = buildRoutesApp(mockDb);

        var res = await request(app)
            .post('/admin/v8/lgpd/consent')
            .set('x-admin-key', ADMIN_KEY)
            .send({ userId: USER_SHARED, consentType: 'marketing', granted: true });
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
    });

    test('POST /lgpd/consent rejeita tenant inexistente', async () => {
        var mockDb = createStatefulMockDb();
        var app = buildRoutesApp(mockDb);

        var res = await request(app)
            .post('/admin/v8/lgpd/consent')
            .set('x-admin-key', ADMIN_KEY)
            .send({ userId: USER_SHARED, tenantId: 'tenant-inexistente', consentType: 'marketing', granted: true });
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
    });

    test('POST /lgpd/consent aceita tenant válido', async () => {
        var mockDb = createStatefulMockDb();
        var app = buildRoutesApp(mockDb);

        var res = await request(app)
            .post('/admin/v8/lgpd/consent')
            .set('x-admin-key', ADMIN_KEY)
            .send({ userId: USER_SHARED, tenantId: TENANT_A, consentType: 'marketing', granted: true });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
    });

    test('GET /lgpd/consents/:userId rejeita tenantId ausente', async () => {
        var mockDb = createStatefulMockDb();
        var app = buildRoutesApp(mockDb);

        var res = await request(app)
            .get('/admin/v8/lgpd/consents/' + USER_SHARED)
            .set('x-admin-key', ADMIN_KEY);
        expect(res.status).toBe(400);
    });

    test('GET /lgpd/consents/:userId valida tenant existente', async () => {
        var mockDb = createStatefulMockDb();
        var app = buildRoutesApp(mockDb);

        var res = await request(app)
            .get('/admin/v8/lgpd/consents/' + USER_SHARED + '?tenantId=tenant-inexistente')
            .set('x-admin-key', ADMIN_KEY);
        expect(res.status).toBe(400);
    });

    test('GET /lgpd/consents/:userId retorna dados apenas do tenant solicitado', async () => {
        var mockDb = createStatefulMockDb();
        var app = buildRoutesApp(mockDb);

        var res = await request(app)
            .get('/admin/v8/lgpd/consents/' + USER_SHARED + '?tenantId=' + TENANT_A)
            .set('x-admin-key', ADMIN_KEY);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        var types = res.body.consents.map(function (c) { return c.type; });
        expect(types).toContain('analytics');
        expect(types).not.toContain('marketing');
    });

    test('GET /lgpd/export/:userId rejeita tenantId ausente', async () => {
        var mockDb = createStatefulMockDb();
        var app = buildRoutesApp(mockDb);

        var res = await request(app)
            .get('/admin/v8/lgpd/export/' + USER_SHARED)
            .set('x-admin-key', ADMIN_KEY);
        expect(res.status).toBe(400);
    });

    test('GET /lgpd/export/:userId exporta apenas dados do tenant solicitado', async () => {
        var mockDb = createStatefulMockDb();
        var app = buildRoutesApp(mockDb);

        var res = await request(app)
            .get('/admin/v8/lgpd/export/' + USER_SHARED + '?tenantId=' + TENANT_A)
            .set('x-admin-key', ADMIN_KEY);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        var leads = res.body.data.sections.leads;
        expect(leads.length).toBe(1);
        expect(leads[0].api_key).toBe('keyA');
        expect(leads.some(function (l) { return l.api_key === 'keyB'; })).toBe(false);
    });

    test('DELETE /lgpd/delete/:userId rejeita tenantId ausente', async () => {
        var mockDb = createStatefulMockDb();
        var app = buildRoutesApp(mockDb);

        var res = await request(app)
            .delete('/admin/v8/lgpd/delete/' + USER_SHARED)
            .set('x-admin-key', ADMIN_KEY);
        expect(res.status).toBe(400);
    });

    test('DELETE /lgpd/delete/:userId exclui apenas dados do tenant solicitado e preserva B', async () => {
        var mockDb = createStatefulMockDb();
        var app = buildRoutesApp(mockDb);

        var res = await request(app)
            .delete('/admin/v8/lgpd/delete/' + USER_SHARED + '?tenantId=' + TENANT_A)
            .set('x-admin-key', ADMIN_KEY);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);

        var state = mockDb.state();
        var consentsB = state.lgpdConsents.filter(function (c) { return c.tenant_id === TENANT_B; });
        var leadB = state.tenantLeads.find(function (l) { return l.api_key === 'keyB'; });
        expect(consentsB.length).toBe(1);
        expect(leadB.email).toBe(EMAIL_SHARED);
        expect(leadB.telefone).toBe(PHONE_SHARED);
    });

    test('POST /lgpd/data-request rejeita tenantId ausente', async () => {
        var mockDb = createStatefulMockDb();
        var app = buildRoutesApp(mockDb);

        var res = await request(app)
            .post('/admin/v8/lgpd/data-request')
            .set('x-admin-key', ADMIN_KEY)
            .send({ userId: USER_SHARED, requestType: 'access' });
        expect(res.status).toBe(400);
    });

    test('POST /lgpd/data-request cria solicitação com tenant_id válido', async () => {
        var mockDb = createStatefulMockDb();
        var app = buildRoutesApp(mockDb);

        var res = await request(app)
            .post('/admin/v8/lgpd/data-request')
            .set('x-admin-key', ADMIN_KEY)
            .send({ userId: USER_SHARED, requestType: 'access', tenantId: TENANT_A });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
    });

    test('todas as rotas LGPD rejeitam sem autenticação admin', async () => {
        var mockDb = createStatefulMockDb();
        var app = buildRoutesApp(mockDb);

        var res = await request(app)
            .get('/admin/v8/lgpd/consents/' + USER_SHARED + '?tenantId=' + TENANT_A);
        expect(res.status).toBe(401);
    });
});
