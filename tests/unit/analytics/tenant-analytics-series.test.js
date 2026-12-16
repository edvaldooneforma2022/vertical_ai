/**
 * 🧪 Teste Unitário — GET /api/analytics/tenant (Série Diária P2 + Retrocompatibilidade)
 * Completamente isolado com dependências mockadas.
 */

jest.mock('../../../database', () => ({
    DatabaseHelpers: {
        getLeadsByTenant: jest.fn(),
        getLeads: jest.fn()
    },
    USE_POSTGRES: true
}));

jest.mock('../../../cache', () => ({
    CacheManager: {},
    isRedisConnected: jest.fn(() => false),
    OPERATIONAL_CACHE_PREFIXES: [],
    validateOperationalCachePattern: jest.fn()
}));

jest.mock('../../../admin-routes', () => ({ adminAuth: jest.fn((req, res, next) => next()) }));
jest.mock('../../../webhooks', () => ({ webhookManager: { registerWebhook: jest.fn() }, WebhookEvents: {} }));
jest.mock('../../../billing', () => ({ billingManager: {}, PLANS: {} }));
jest.mock('../../../analytics', () => ({ analyticsManager: {} }));
jest.mock('../../../llm-optimizer', () => ({ llmOptimizer: {} }));
jest.mock('../../../knowledge-base', () => ({ knowledgeBaseManager: {} }));
jest.mock('../../../lib/feature-flags', () => ({ featureFlags: null }));

const { DatabaseHelpers } = require('../../../database');
const { setupRoutes } = require('../../../routes');

const TENANT_UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function createMockApp() {
    const routes = { get: {}, post: {}, put: {}, delete: {} };
    return {
        routes,
        get: (p, h) => { routes.get[p] = h; },
        post: (p, h) => { routes.post[p] = h; },
        put: (p, h) => { routes.put[p] = h; },
        delete: (p, h) => { routes.delete[p] = h; }
    };
}

function createMockRes() {
    return {
        statusCode: 200,
        body: null,
        status(code) { this.statusCode = code; return this; },
        json(payload) { this.body = payload; return this; }
    };
}

describe('GET /api/analytics/tenant — Série Diária P2 & Retrocompatibilidade', () => {
    let handler;

    beforeAll(() => {
        const app = createMockApp();
        setupRoutes(app);
        handler = app.routes.get['/api/analytics/tenant'];
    });

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('rejeita requisição sem UUID do tenant com status 401', async () => {
        const req = { query: { days: '7' } };
        const res = createMockRes();
        await handler(req, res);
        expect(res.statusCode).toBe(401);
        expect(res.body.success).toBe(false);
    });

    it('rejeita período inválido com status 400', async () => {
        const req = { cliente: { id: TENANT_UUID }, query: { days: '15' } };
        const res = createMockRes();
        await handler(req, res);
        expect(res.statusCode).toBe(400);
        expect(res.body.success).toBe(false);
    });

    it('retorna series.daily ordenado para 7 dias mantendo period e metrics retrocompatíveis', async () => {
        const nowUtc = new Date();
        const yesterdayUtc = new Date(Date.now() - 24 * 60 * 60 * 1000);

        DatabaseHelpers.getLeadsByTenant.mockResolvedValueOnce([
            {
                id: 'lead-1',
                email: 'lead1@teste.com',
                created_at: nowUtc.toISOString(),
                conversations: [
                    { message: 'Oi', isUser: true, timestamp: nowUtc.toISOString() },
                    { message: 'Olá! Como posso ajudar?', isUser: false, timestamp: nowUtc.toISOString() },
                    { message: 'Pergunta de ontem', isUser: true, timestamp: yesterdayUtc.toISOString() }
                ]
            },
            {
                id: 'lead-2',
                email: 'Não informado',
                telefone: 'Não informado',
                created_at: yesterdayUtc.toISOString(),
                conversations: [
                    { message: 'Oi sem contato', isUser: true, timestamp: yesterdayUtc.toISOString() }
                ]
            }
        ]);

        const req = { cliente: { id: TENANT_UUID }, query: { days: '7' } };
        const res = createMockRes();
        await handler(req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.period.days).toBe(7);
        expect(res.body.metrics).toEqual({
            totalMessages: 4,
            activeLeads: 2,
            leadsCaptured: 2,
            successRate: 50
        });

        expect(res.body.series).toBeDefined();
        expect(Array.isArray(res.body.series.daily)).toBe(true);
        expect(res.body.series.daily).toHaveLength(7);

        // Soma das mensagens diárias == metrics.totalMessages e leadsCaptured == metrics.leadsCaptured
        const sumMsgs = res.body.series.daily.reduce((s, d) => s + d.messages, 0);
        const sumCaptured = res.body.series.daily.reduce((s, d) => s + d.leadsCaptured, 0);
        const sumUser = res.body.series.daily.reduce((s, d) => s + d.userMessages, 0);
        const sumBot = res.body.series.daily.reduce((s, d) => s + d.botMessages, 0);
        expect(sumMsgs).toBe(4);
        expect(sumUser).toBe(3);
        expect(sumBot).toBe(1);
        expect(sumCaptured).toBe(2);

        // Datas em ordem cronológica estrita
        for (let i = 1; i < res.body.series.daily.length; i++) {
            expect(res.body.series.daily[i].date > res.body.series.daily[i - 1].date).toBe(true);
        }
    });
});
