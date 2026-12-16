/**
 * Testes Unitários e de Integração Isolados — P3.2-B (Autorização Multi-Tenant em Leituras Privadas)
 * Cobre Knowledge Base GET/stats, WhiteLabel GET privado fail-closed, Analytics GET/export e contenção de arquivos,
 * LLM Stats escopado e contrato real de requireApiKeyV3 + /api/session/me + loadLLMStats().
 * Execução 100% isolada com mocks de database.js e diretórios temporários em os.tmpdir(), sem acessar data/linkmagico.db*.
 */

jest.mock('../../database', () => ({
    db: { query: jest.fn(), sqlite: null },
    DatabaseHelpers: {
        get: jest.fn().mockResolvedValue(null),
        all: jest.fn().mockResolvedValue([]),
        run: jest.fn().mockResolvedValue({})
    },
    USE_POSTGRES: false
}));

jest.mock('../../webhooks', () => ({
    webhookManager: {
        registerWebhook: jest.fn(),
        listWebhooks: jest.fn(() => []),
        getStats: jest.fn(() => ({}))
    },
    WebhookEvents: {}
}));

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');

const { createStrictDbQueryAdapter, createCanonicalChatbotOwnershipMiddleware } = require('../../lib/chatbot-ownership');
const { verifyCredentialAndTenantInDb } = require('../../api-key-manager');

describe('P3.2-B — Isolamento Multi-Tenant, Fail-Closed, Contenção e Contratos', () => {
    const UUID_A = '11111111-1111-4111-8111-111111111111';
    const UUID_B = '22222222-2222-4222-8222-222222222222';
    const UUID_SUSPENDED = '55555555-5555-4555-8555-555555555555';
    const KEY_A = 'LMV7-TSTA-1111-AAAA';
    const KEY_B = 'LMV7-TSTB-2222-BBBB';
    const KEY_V2_A = 'lm_live_validkey_32b_0000000001';
    const KEY_V2_B = 'lm_live_foreign_32b_0000000002';

    let HASH_V2_A;
    let HASH_V2_B;
    let tmpRootDir;
    let tmpKbDir;
    let tmpAnalyticsDir;
    let routesMod;
    let kbMod;
    let analyticsMod;
    let llmMod;
    let whitelabelMod;
    let databaseMod;

    function createRichMockDb(overrides = {}) {
        const tenants = overrides.tenants || {
            [UUID_A]: { id: UUID_A, name: 'Tenant A', plan: 'business', status: 'active' },
            [UUID_B]: { id: UUID_B, name: 'Tenant B', plan: 'business', status: 'active' },
            [UUID_SUSPENDED]: { id: UUID_SUSPENDED, name: 'Tenant Suspenso', plan: 'business', status: 'suspended' }
        };

        const apiKeys = overrides.apiKeys || {
            [KEY_A]: { id: 'ka', tenant_id: UUID_A, key_value: KEY_A, key_hash: crypto.createHash('sha256').update(KEY_A).digest('hex'), active: 1 },
            [KEY_B]: { id: 'kb', tenant_id: UUID_B, key_value: KEY_B, key_hash: crypto.createHash('sha256').update(KEY_B).digest('hex'), active: 1 }
        };

        const apiKeysV2 = overrides.apiKeysV2 || [
            { id: 1, key_prefix: KEY_V2_A.substring(0, 12), key_hash: HASH_V2_A, tenant_id: UUID_A, status: 'active', expires_at: null, scopes: ['*'], allowed_ips: [], allowed_domains: [] },
            { id: 2, key_prefix: KEY_V2_B.substring(0, 12), key_hash: HASH_V2_B, tenant_id: UUID_B, status: 'active', expires_at: null, scopes: ['*'], allowed_ips: [], allowed_domains: [] }
        ];

        const shortUrls = overrides.shortUrls || {
            scA: { short_code: 'scA', tenant_uuid: UUID_A, api_key: KEY_A, status: 'active' },
            scB: { short_code: 'scB', tenant_uuid: UUID_B, api_key: KEY_B, status: 'active' },
            scLegacyA: { short_code: 'scLegacyA', tenant_uuid: null, api_key: KEY_A, status: 'active' },
            scInactA: { short_code: 'scInactA', tenant_uuid: UUID_A, api_key: KEY_A, status: 'inactive' }
        };

        const chatbots = overrides.chatbots || {
            cbA: { id: 'cbA', tenant_uuid: UUID_A, api_key: KEY_A, status: 'active' }
        };

        const assistants = overrides.assistants || {
            asstA: { id: 'asstA', api_key: KEY_A, status: 'active' }
        };

        const whitelabelRows = overrides.whitelabelRows || {
            scA: {
                id: 'wl_scA',
                chatbot_id: 'scA',
                plan_type: 'business',
                company_name: 'Empresa Secreta A',
                logo_url: 'https://cdn.example.invalid/a.png',
                primary_color: '#112233',
                secondary_color: '#445566',
                powered_by_text: 'Alpha',
                show_powered_by: 0,
                custom_domain: 'alpha.example.invalid',
                favicon_url: null,
                custom_css: '',
                welcome_message: 'Oi Alpha'
            }
        };

        return {
            async get(sql, params = []) {
                if (overrides.forceDbError) throw new Error('ECONNREFUSED simulated DB outage');
                const target = params[0];
                if (sql.includes('FROM whitelabel_settings')) return whitelabelRows[target] || null;
                if (sql.includes('FROM short_urls')) return shortUrls[target] || null;
                if (sql.includes('FROM chatbots')) return chatbots[target] || null;
                if (sql.includes('FROM tenant_assistants')) return assistants[target] || null;
                if (sql.includes('FROM api_keys_v2')) return apiKeysV2.find((r) => r.key_prefix === target) || null;
                if (sql.includes('FROM api_keys WHERE key_value')) return apiKeys[target] || null;
                if (sql.includes('FROM api_keys WHERE key_hash')) return Object.values(apiKeys).find((r) => r.key_hash === target) || null;
                if (sql.includes('FROM api_keys WHERE tenant_id')) return Object.values(apiKeys).find((r) => r.tenant_id === target) || null;
                if (sql.includes('FROM tenants')) return tenants[target] || null;
                return null;
            },
            async all(sql, params = []) {
                if (overrides.forceDbError) throw new Error('ECONNREFUSED simulated DB outage');
                const target = params[0];
                if (sql.includes('FROM api_keys_v2 WHERE key_prefix')) {
                    return apiKeysV2.filter((r) => r.key_prefix === target);
                }
                if (sql.includes('FROM api_keys WHERE tenant_id')) {
                    return Object.values(apiKeys).filter((r) => r.tenant_id === target);
                }
                return [];
            },
            async run(sql) {
                if (overrides.forceRunError) throw new Error('ECONNREFUSED simulated DDL outage');
                return { changes: 1 };
            }
        };
    }

    let trackedIntervals = [];
    let origWhitelabelInitialized;
    beforeAll(() => {
        HASH_V2_A = bcrypt.hashSync(KEY_V2_A, 4);
        HASH_V2_B = bcrypt.hashSync(KEY_V2_B, 4);

        tmpRootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-p32b-suite-'));
        tmpKbDir = path.join(tmpRootDir, 'knowledge');
        tmpAnalyticsDir = path.join(tmpRootDir, 'analytics');
        fs.mkdirSync(tmpKbDir, { recursive: true });
        fs.mkdirSync(tmpAnalyticsDir, { recursive: true });

        const origSetInterval = global.setInterval;
        global.setInterval = (...args) => {
            const handle = origSetInterval(...args);
            trackedIntervals.push(handle);
            if (handle && typeof handle.unref === 'function') handle.unref();
            return handle;
        };
        try {
            databaseMod = require('../../database');
            kbMod = require('../../knowledge-base');
            analyticsMod = require('../../analytics');
            llmMod = require('../../llm-optimizer');
            whitelabelMod = require('../../whitelabel');
            origWhitelabelInitialized = whitelabelMod.whitelabelManager._initialized;
            routesMod = require('../../routes');
        } finally {
            global.setInterval = origSetInterval;
        }

        kbMod.knowledgeBaseManager.dataPath = tmpKbDir;
        kbMod.knowledgeBaseManager.usePostgres = false;
        kbMod.knowledgeBaseManager.db = null;

        analyticsMod.analyticsManager.dataPath = tmpAnalyticsDir;
    });

    afterAll(() => {
        if (whitelabelMod && whitelabelMod.whitelabelManager) {
            whitelabelMod.whitelabelManager._initialized = origWhitelabelInitialized;
        }
        for (const h of trackedIntervals) {
            try { clearInterval(h); } catch (_) {}
        }
        trackedIntervals = [];
        try {
            fs.rmSync(tmpRootDir, { recursive: true, force: true });
        } catch (_) {}
    });

    beforeEach(() => {
        jest.restoreAllMocks();
        if (whitelabelMod && whitelabelMod.whitelabelManager) {
            whitelabelMod.whitelabelManager._initialized = false;
        }
        for (const f of fs.readdirSync(tmpKbDir)) fs.rmSync(path.join(tmpKbDir, f), { recursive: true, force: true });
        for (const f of fs.readdirSync(tmpAnalyticsDir)) fs.rmSync(path.join(tmpAnalyticsDir, f), { recursive: true, force: true });
        kbMod.knowledgeBaseManager.knowledgeBases.clear();
        analyticsMod.analyticsManager.metricsBuffer.clear();
        llmMod.llmOptimizer.usageStats.clear();
        llmMod.llmOptimizer.responseCache.clear();
    });

    afterEach(() => {
        jest.restoreAllMocks();
        if (whitelabelMod && whitelabelMod.whitelabelManager) {
            whitelabelMod.whitelabelManager._initialized = origWhitelabelInitialized;
        }
    });

    function wireDbMock(dbMock) {
        databaseMod.DatabaseHelpers.get = jest.fn((sql, params) => dbMock.get(sql, params));
        databaseMod.DatabaseHelpers.all = jest.fn((sql, params) => dbMock.all(sql, params));
        databaseMod.DatabaseHelpers.run = jest.fn((sql, params) => dbMock.run(sql, params));
    }

    function extractServerMiddlewareAndHandlers(dbMock) {
        const serverSrc = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
        const reqV3Start = serverSrc.indexOf('async function requireApiKeyV3(');
        const reqV3End = serverSrc.indexOf('\n// ===== MIDDLEWARE DE VALIDAÇÃO DE PROPRIEDADE DO CHATBOT =====', reqV3Start);
        const reqV1Start = serverSrc.indexOf('async function requireApiKey(');
        const reqV1End = serverSrc.indexOf('\n// ===== WIDGET TOKEN MIDDLEWARE', reqV1Start);
        const sessionMeStart = serverSrc.indexOf('app.get("/api/session/me"');
        const sessionMeEnd = serverSrc.indexOf('\napp.get("/app"', sessionMeStart);
        const wlStart = serverSrc.indexOf('// ✅ P3.2-B: Middleware canônico de posse multi-tenant apenas no GET privado de WhiteLabel');
        const wlEnd = serverSrc.indexOf('\n    // 🎨 Endpoint PÚBLICO para widget externo', wlStart);

        expect(reqV3Start).toBeGreaterThan(-1);
        expect(reqV1Start).toBeGreaterThan(-1);
        expect(sessionMeStart).toBeGreaterThan(-1);
        expect(wlStart).toBeGreaterThan(-1);

        const strictAdapter = createStrictDbQueryAdapter(dbMock);
        const validateFromDb = async (key) => {
            const res = await verifyCredentialAndTenantInDb(strictAdapter, key, { updateLastUsed: false });
            return res.valid
                ? { success: true, tenant: { id: res.tenantId, name: res.tenantName, plan: res.tenantPlan, status: res.tenantStatus, apiKey: key, keyId: res.keyId } }
                : { success: false, reasonCode: res.reasonCode, isInfraError: res.isInfraError, error: res.reason };
        };

        const sessionInitMiddleware = (req, _res, next) => {
            const sessKey = req.headers['x-test-sess-key'];
            const sessUuid = req.headers['x-test-sess-uuid'];
            const cliMismatchUuid = req.headers['x-test-inconsistent-cli-uuid'];
            req.body = req.body || {};
            req.session = {};
            if (sessKey) req.session.validatedApiKey = sessKey;
            if (sessUuid) req.session.tenantId = sessUuid;
            if (cliMismatchUuid) {
                req.cliente = { id: cliMismatchUuid, apiKey: KEY_A };
                req.session.tenantId = UUID_B;
                req.session.validatedApiKey = KEY_A;
            }
            next();
        };

        const app = express();
        app.use(express.json());
        app.use(sessionInitMiddleware);

        const sandbox = {
            app,
            DatabaseHelpers: databaseMod.DatabaseHelpers,
            createCanonicalChatbotOwnershipMiddleware,
            whitelabelManager: whitelabelMod.whitelabelManager,
            validateApiKey: validateFromDb,
            getApiKeyManager: () => ({
                validateKey: async (key) => verifyCredentialAndTenantInDb(strictAdapter, key, { updateLastUsed: false })
            }),
            logger: { info: () => {}, warn: () => {}, error: () => {} },
            console
        };
        vm.createContext(sandbox);
        vm.runInContext(serverSrc.slice(reqV1Start, reqV1End), sandbox);
        vm.runInContext(serverSrc.slice(reqV3Start, reqV3End), sandbox);

        // Quando header x-test-inconsistent-cli-uuid ou x-test-direct-unauth existir, pular middleware V1/V3 apenas para validar rejeição direta no middleware canônico
        const authSelector = (req, res, next) => {
            if (req.headers['x-test-inconsistent-cli-uuid'] || req.headers['x-test-direct-unauth']) {
                return next();
            }
            return sandbox.requireApiKeyV3(req, res, next);
        };

        vm.runInContext(serverSrc.slice(sessionMeStart, sessionMeEnd), sandbox);

        const wlApp = express();
        wlApp.use(express.json());
        wlApp.use(sessionInitMiddleware);
        const wlSnippet = serverSrc.slice(wlStart, wlEnd).replace('requireApiKeyV3', 'wlAuthMiddleware');
        const wlSandbox = {
            app: wlApp,
            wlAuthMiddleware: authSelector,
            DatabaseHelpers: databaseMod.DatabaseHelpers,
            createCanonicalChatbotOwnershipMiddleware,
            whitelabelManager: whitelabelMod.whitelabelManager,
            logger: { info: () => {}, warn: () => {}, error: () => {} },
            console
        };
        vm.createContext(wlSandbox);
        vm.runInContext(wlSnippet, wlSandbox);

        const routesApp = express();
        routesApp.use(express.json());
        routesApp.use(sessionInitMiddleware);
        routesApp.use(authSelector);
        routesMod.setupRoutes(routesApp);

        return {
            routesApp,
            wlApp,
            sessionApp: app,
            requireApiKeyV3: sandbox.requireApiKeyV3,
            serverSrc
        };
    }

    test('1. Contratos multi-formato (7 formatos) e isolamento cruzado em todas as 6 rotas P3.2-B', async () => {
        const dbMock = createRichMockDb();
        wireDbMock(dbMock);
        const { routesApp, wlApp } = extractServerMiddlewareAndHandlers(dbMock);

        // Seed dados em memória/disco isolado para Tenant A nos targets necessários
        const today = new Date().toISOString().split('T')[0];
        const legitimateTargetsA = [KEY_A, KEY_V2_A, UUID_A, 'scA', 'cbA', 'asstA', 'scLegacyA'];

        for (const target of legitimateTargetsA) {
            analyticsMod.analyticsManager.trackEvent(target, 'message_received', { sessionId: 's1', message: `Msg ${target}` });
            llmMod.llmOptimizer.trackUsage(target, 'openai', 1000, 500, 'gpt-4');
            llmMod.llmOptimizer.cacheResponse(target, `Pergunta ${target}`, `Resposta ${target}`);
        }
        await analyticsMod.analyticsManager.flushMetrics();

        // Todos os 7 formatos aceitos pelo proprietário autenticado (testando via V1 KEY_A e V2 KEY_V2_A)
        for (const target of legitimateTargetsA) {
            const authKey = target === KEY_V2_A ? KEY_V2_A : KEY_A;
            const enc = encodeURIComponent(target);

            const kbGet = await request(routesApp).get(`/api/knowledge/${enc}`).set('x-api-key', authKey);
            const kbStats = await request(routesApp).get(`/api/knowledge/${enc}/stats`).set('x-api-key', authKey);
            const wlGet = await request(wlApp).get(`/api/whitelabel/${enc}`).set('x-api-key', authKey);
            const anGet = await request(routesApp).get(`/api/analytics/${enc}?days=30`).set('x-api-key', authKey);
            const anExp = await request(routesApp).get(`/api/analytics/${enc}/export?startDate=${today}&endDate=${today}`).set('x-api-key', authKey);
            const llmGet = await request(routesApp).get(`/api/llm/stats/${enc}?days=30`).set('x-api-key', authKey);

            expect(kbGet.status).toBe(200);
            expect(kbStats.status).toBe(200);
            expect(wlGet.status).toBe(200);
            expect(anGet.status).toBe(200);
            expect(anExp.status).toBe(200);
            expect(llmGet.status).toBe(200);
        }

        // Tenant B tentando acessar todos os 7 formatos de Tenant A -> HTTP 403 em TODAS as 6 rotas
        for (const target of legitimateTargetsA) {
            const enc = encodeURIComponent(target);
            expect((await request(routesApp).get(`/api/knowledge/${enc}`).set('x-api-key', KEY_B)).status).toBe(403);
            expect((await request(routesApp).get(`/api/knowledge/${enc}/stats`).set('x-api-key', KEY_B)).status).toBe(403);
            expect((await request(wlApp).get(`/api/whitelabel/${enc}`).set('x-api-key', KEY_B)).status).toBe(403);
            expect((await request(routesApp).get(`/api/analytics/${enc}?days=7`).set('x-api-key', KEY_B)).status).toBe(403);
            expect((await request(routesApp).get(`/api/analytics/${enc}/export?startDate=${today}&endDate=${today}`).set('x-api-key', KEY_B)).status).toBe(403);
            expect((await request(routesApp).get(`/api/llm/stats/${enc}?days=30`).set('x-api-key', KEY_B)).status).toBe(403);
        }

        // Identidade inconsistente, inativo, inexistente, 'default' e sem autenticação
        expect((await request(routesApp).get('/api/knowledge/scA').set('x-test-inconsistent-cli-uuid', UUID_A)).status).toBe(401);
        expect((await request(wlApp).get('/api/whitelabel/scA').set('x-test-inconsistent-cli-uuid', UUID_A)).status).toBe(401);
        expect((await request(routesApp).get('/api/knowledge/scInactA').set('x-api-key', KEY_A)).status).toBe(404);
        expect((await request(wlApp).get('/api/whitelabel/nonexistent_id').set('x-api-key', KEY_A)).status).toBe(404);
        expect((await request(routesApp).get('/api/analytics/default').set('x-api-key', KEY_A)).status).toBe(400);
        expect((await request(routesApp).get('/api/knowledge/scA')).status).toBe(401);
        expect((await request(wlApp).get('/api/whitelabel/scA')).status).toBe(401);
    }, 15000);

    test('2. Knowledge Base GET e /stats: zero chamada a getKnowledgeBase/loadFromPostgres/initializeKnowledgeBase/getStats antes da rejeição', async () => {
        const dbMock = createRichMockDb();
        wireDbMock(dbMock);
        const { routesApp } = extractServerMiddlewareAndHandlers(dbMock);

        const spyGetKb = jest.spyOn(kbMod.knowledgeBaseManager, 'getKnowledgeBase');
        const spyInitKb = jest.spyOn(kbMod.knowledgeBaseManager, 'initializeKnowledgeBase');
        const spyPgLoad = jest.spyOn(kbMod.knowledgeBaseManager, 'loadFromPostgres');
        const spyGetStats = jest.spyOn(kbMod.knowledgeBaseManager, 'getStats');

        const rejectedCalls = [
            request(routesApp).get('/api/knowledge/scA').set('x-api-key', KEY_B),
            request(routesApp).get('/api/knowledge/scA/stats').set('x-api-key', KEY_B),
            request(routesApp).get('/api/knowledge/default').set('x-api-key', KEY_A),
            request(routesApp).get('/api/knowledge/default/stats').set('x-api-key', KEY_A),
            request(routesApp).get('/api/knowledge/scInactA').set('x-api-key', KEY_A),
            request(routesApp).get('/api/knowledge/..%2Foutside').set('x-api-key', KEY_A),
            request(routesApp).get('/api/knowledge/scA').set('x-test-direct-unauth', '1')
        ];

        for (const callPromise of rejectedCalls) {
            const res = await callPromise;
            expect([400, 401, 403, 404]).toContain(res.status);
        }

        expect(spyGetKb).not.toHaveBeenCalled();
        expect(spyInitKb).not.toHaveBeenCalled();
        expect(spyPgLoad).not.toHaveBeenCalled();
        expect(spyGetStats).not.toHaveBeenCalled();
        expect(fs.existsSync(path.join(tmpKbDir, 'scA.json'))).toBe(false);
        expect(fs.existsSync(path.join(tmpKbDir, 'default.json'))).toBe(false);

        // Falha de DB -> 503 sem chamar manager
        wireDbMock(createRichMockDb({ forceDbError: true }));
        const dbErrKb = await request(routesApp).get('/api/knowledge/scA').set('x-api-key', KEY_A);
        expect(dbErrKb.status).toBe(503);
        expect(spyInitKb).not.toHaveBeenCalled();
    });

    test('3. WhiteLabel GET privado fail-closed (inclusive ensureInitialized) e preservação de legados/P3.2-C', async () => {
        const savedWlInit = whitelabelMod.whitelabelManager._initialized;
        whitelabelMod.whitelabelManager._initialized = false;
        try {
            const dbMock = createRichMockDb();
            wireDbMock(dbMock);
            const { wlApp, serverSrc } = extractServerMiddlewareAndHandlers(dbMock);

            // Proprietário sem registro salvo recebe isDefault: true quando DB está saudável
            const ownerDefaultRes = await request(wlApp).get(`/api/whitelabel/${encodeURIComponent(KEY_A)}`).set('x-api-key', KEY_A);
            expect(ownerDefaultRes.status).toBe(200);
            expect(ownerDefaultRes.body.config.isDefault).toBe(true);

            // DB falha dentro de initialize() durante ensureInitialized({ failClosed: true }) -> 503 (nunca 200 isDefault)
            whitelabelMod.whitelabelManager._initialized = false;
            const ddlFailMock = createRichMockDb({ forceRunError: true });
            wireDbMock(ddlFailMock);
            const ddlErrRes = await request(wlApp).get('/api/whitelabel/scA').set('x-api-key', KEY_A);
            expect(ddlErrRes.status).toBe(503);
            expect(ddlErrRes.body.success).toBe(false);
            expect(whitelabelMod.whitelabelManager._initialized).toBe(false);

            // Chamador legado sem failClosed continua mantendo fallback silencioso em falha de banco
            wireDbMock(createRichMockDb({ forceRunError: true, forceDbError: true }));
            const legacyFallback = await whitelabelMod.whitelabelManager.getConfig('scA');
            expect(legacyFallback.success).toBe(true);
            expect(legacyFallback.isDefault).toBe(true);

            // Restaurar DB saudável para verificar erro isolado de ensureInitialized
            wireDbMock(dbMock);

            // DB falha se ensureInitialized rejeitar diretamente (além de initialize() retornar false) -> 503
            const ensureSpy = jest.spyOn(whitelabelMod.whitelabelManager, 'ensureInitialized').mockRejectedValueOnce(new Error('ensureInit rejected'));
            const ensureErrRes = await request(wlApp).get('/api/whitelabel/scA').set('x-api-key', KEY_A);
            expect(ensureErrRes.status).toBe(503);
            expect(ensureErrRes.body.success).toBe(false);
            ensureSpy.mockRestore();

            // DB falha após inicialização durante DatabaseHelpers.get -> 503
            whitelabelMod.whitelabelManager._initialized = true;
            const okGetMiddlewareDb = createRichMockDb();
            let allowOwnershipQuery = true;
            databaseMod.DatabaseHelpers.get = jest.fn(async (sql, params) => {
                if (allowOwnershipQuery && !sql.includes('FROM whitelabel_settings')) {
                    return okGetMiddlewareDb.get(sql, params);
                }
                throw new Error('ECONNRESET whitelabel query');
            });
            databaseMod.DatabaseHelpers.all = jest.fn((sql, params) => okGetMiddlewareDb.all(sql, params));
            const queryErrRes = await request(wlApp).get('/api/whitelabel/scA').set('x-api-key', KEY_A);
            expect(queryErrRes.status).toBe(503);
            expect(queryErrRes.body.success).toBe(false);

            // Confirmação estática: POST WhiteLabel, whitelabel-public e GET /api/assistants intactos (P3.2-C)
            expect(serverSrc).toContain("app.post('/api/whitelabel/:chatbotId', requireApiKeyV3, ...[billingMiddleware].filter(Boolean), validateChatbotOwnership");
            expect(serverSrc).toContain("app.get('/api/whitelabel-public/:chatbotId'");
            expect(serverSrc).toContain("app.get('/api/assistants'");
        } finally {
            whitelabelMod.whitelabelManager._initialized = savedWlInit;
        }
    });

    test('4. Analytics: contenção real, symlinks pre/post-open sem O_NOFOLLOW/sem O_TRUNC, limites exatos (366 vs 367) e Content-Disposition', async () => {
        const dbMock = createRichMockDb();
        wireDbMock(dbMock);
        const { routesApp } = extractServerMiddlewareAndHandlers(dbMock);

        const manager = analyticsMod.analyticsManager;
        const today = new Date().toISOString().split('T')[0];

        // 4a) Rejeição antes de tocar analyticsManager/fs quando cruzado ou traversal
        const spySummary = jest.spyOn(manager, 'getSummary');
        const spyExport = jest.spyOn(manager, 'exportToCSV');
        expect((await request(routesApp).get('/api/analytics/..%2Foutside').set('x-api-key', KEY_A)).status).toBe(400);
        expect((await request(routesApp).get(`/api/analytics/${encodeURIComponent('scA;bad=1')}/export?startDate=${today}&endDate=${today}`).set('x-api-key', KEY_A)).status).toBe(400);
        expect(spySummary).not.toHaveBeenCalled();
        expect(spyExport).not.toHaveBeenCalled();

        // 4b) Contenção direta em analytics.js: traversal e escape realpath bloqueados
        await expect(manager.getAnalytics('../outside', '2026-01-01', '2026-01-01')).rejects.toThrow(/inválido/i);

        // 4c) Simulação determinística de symlink / troca de inode pós-abertura (sem O_NOFOLLOW no Windows) -> falha ANTES de ftruncateSync
        const ftruncSpy = jest.spyOn(fs, 'ftruncateSync');
        const origLstat = fs.lstatSync;
        const targetWritePath = path.resolve(tmpAnalyticsDir, `scA_${today}.json`);
        manager.trackEvent('scA', 'message_received', { sessionId: 'seed4', message: 'Seed analytics' });
        await manager.flushMetrics();

        // 1) Pós-abertura na leitura: pré-checagem (chamada 1) passa; pós-abertura (chamada 2) retorna symlink -> aborta fail-closed
        let readLstatHits = 0;
        const readSwapSpy = jest.spyOn(fs, 'lstatSync').mockImplementation((p, ...rest) => {
            const res = origLstat.call(fs, p, ...rest);
            if (path.resolve(String(p)) === targetWritePath) {
                readLstatHits++;
                if (readLstatHits === 2) {
                    return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false, dev: 999, ino: 999 };
                }
            }
            return res;
        });
        await expect(manager.getAnalytics('scA', today, today)).rejects.toThrow(/Symlink|symlink/i);
        readSwapSpy.mockRestore();

        // 2) Pós-abertura na gravação (sem O_NOFOLLOW/O_TRUNC): pré-checagem passa, openSync executa, pós-abertura detecta troca de inode -> falha ANTES de ftruncateSync
        ftruncSpy.mockClear();
        let writeLstatHits = 0;
        const writeSwapSpy = jest.spyOn(fs, 'lstatSync').mockImplementation((p, ...rest) => {
            const res = origLstat.call(fs, p, ...rest);
            if (path.resolve(String(p)) === targetWritePath) {
                writeLstatHits++;
                if (writeLstatHits === 2) {
                    return { isSymbolicLink: () => false, isFile: () => true, isDirectory: () => false, nlink: 1, dev: res.dev, ino: Number(res.ino || 1) + 777 };
                }
            }
            return res;
        });
        expect(() => manager._writeAnalyticsFileSafely('scA', today, () => '{"mutated":true}')).toThrow(/Inconsistência de descritor/i);
        expect(ftruncSpy).not.toHaveBeenCalled();
        writeSwapSpy.mockRestore();

        // 3) Proteção contra hard links (nlink > 1) na leitura e na gravação ANTES de ftruncateSync
        const origFstat = fs.fstatSync;
        ftruncSpy.mockClear();
        const hardlinkFstatSpy = jest.spyOn(fs, 'fstatSync').mockImplementation((fd, ...rest) => {
            const st = origFstat.call(fs, fd, ...rest);
            return new Proxy(st, {
                get(target, prop) {
                    if (prop === 'nlink') return 2;
                    const val = Reflect.get(target, prop);
                    return typeof val === 'function' ? val.bind(target) : val;
                }
            });
        });
        await expect(manager.getAnalytics('scA', today, today)).rejects.toThrow(/Hard link/i);
        expect(() => manager._writeAnalyticsFileSafely('scA', today, () => '{"mutated":true}')).toThrow(/Hard link/i);
        expect(ftruncSpy).not.toHaveBeenCalled();
        hardlinkFstatSpy.mockRestore();

        // 4) Hard link via lstatSync (nlink > 1) detectado pós-abertura -> falha ANTES de ftruncateSync
        ftruncSpy.mockClear();
        let hlLstatHits = 0;
        const hardlinkLstatSpy = jest.spyOn(fs, 'lstatSync').mockImplementation((p, ...rest) => {
            const res = origLstat.call(fs, p, ...rest);
            if (path.resolve(String(p)) === targetWritePath) {
                hlLstatHits++;
                if (hlLstatHits === 2) {
                    return { isSymbolicLink: () => false, isFile: () => true, isDirectory: () => false, nlink: 2, dev: res.dev, ino: res.ino };
                }
            }
            return res;
        });
        expect(() => manager._writeAnalyticsFileSafely('scA', today, () => '{"mutated":true}')).toThrow(/Hard link/i);
        expect(ftruncSpy).not.toHaveBeenCalled();
        hardlinkLstatSpy.mockRestore();
        ftruncSpy.mockRestore();

        // Arquivo regular direto de diretório com mesmo nome bloqueado
        const dirNamePath = path.join(tmpAnalyticsDir, 'scA_2026-01-05.json');
        fs.mkdirSync(dirNamePath);
        try {
            await expect(manager.getAnalytics('scA', '2026-01-05', '2026-01-05')).rejects.toThrow(/diretório|regular/i);
        } finally {
            fs.rmSync(dirNamePath, { recursive: true, force: true });
        }

        // 4d) Limite exato de datas: days=1..365 vs 0/366 e export 366 datas incluídas vs 367 datas incluídas
        expect((await request(routesApp).get('/api/analytics/scA?days=1').set('x-api-key', KEY_A)).status).toBe(200);
        expect((await request(routesApp).get('/api/analytics/scA?days=365').set('x-api-key', KEY_A)).status).toBe(200);
        expect((await request(routesApp).get('/api/analytics/scA?days=0').set('x-api-key', KEY_A)).status).toBe(400);
        expect((await request(routesApp).get('/api/analytics/scA?days=366').set('x-api-key', KEY_A)).status).toBe(400);
        expect((await request(routesApp).get('/api/analytics/scA?days=abc').set('x-api-key', KEY_A)).status).toBe(400);

        // 2024-01-01..2024-12-31 = 366 datas incluídas (permitido; sem arquivo retorna 404 JSON)
        expect((await request(routesApp).get('/api/analytics/scA/export?startDate=2024-01-01&endDate=2024-12-31').set('x-api-key', KEY_A)).status).toBe(404);
        // 2025-01-01..2026-01-01 = 366 datas incluídas (permitido)
        expect((await request(routesApp).get('/api/analytics/scA/export?startDate=2025-01-01&endDate=2026-01-01').set('x-api-key', KEY_A)).status).toBe(404);
        // 2025-01-01..2026-01-02 = 367 datas incluídas -> REJEITADO HTTP 400
        expect((await request(routesApp).get('/api/analytics/scA/export?startDate=2025-01-01&endDate=2026-01-02').set('x-api-key', KEY_A)).status).toBe(400);
        expect((await request(routesApp).get('/api/analytics/scA/export?startDate=2026-02-30&endDate=2026-03-01').set('x-api-key', KEY_A)).status).toBe(400);
        expect((await request(routesApp).get('/api/analytics/scA/export?startDate=2026-05-10&endDate=2026-05-09').set('x-api-key', KEY_A)).status).toBe(400);

        // Content-Disposition formatado entre aspas e sanitizado
        manager.trackEvent('scA', 'message_sent', { responseTime: 100 });
        await manager.flushMetrics();
        const csvOk = await request(routesApp).get(`/api/analytics/scA/export?startDate=${today}&endDate=${today}`).set('x-api-key', KEY_A);
        expect(csvOk.status).toBe(200);
        expect(csvOk.headers['content-disposition']).toBe('attachment; filename="analytics-scA.csv"');
    }, 15000);

    test('5. LLM Stats escopado entre dois tenants, entradas expiradas/malformadas, /healthz global e contrato /api/session/me + loadLLMStats', async () => {
        const dbMock = createRichMockDb();
        wireDbMock(dbMock);
        const { routesApp, sessionApp } = extractServerMiddlewareAndHandlers(dbMock);

        const opt = llmMod.llmOptimizer;
        opt.trackUsage('scA', 'openai', 2000, 1000, 'gpt-4');
        opt.trackUsage('scB', 'openai', 9000, 9000, 'gpt-4');
        opt.cacheResponse('scA', 'Pergunta Alpha', 'Resposta Alpha');
        opt.cacheResponse('scB', 'Pergunta Beta', 'Resposta Beta');
        opt.cacheResponse('scB', 'Pergunta Beta 2', 'Resposta Beta 2');

        // Expirada em scA
        opt.responseCache.cache.set('scA:' + opt.responseCache.generateHash('Pergunta Expirada'), {
            question: 'Pergunta Expirada',
            response: 'Old',
            timestamp: Date.now() - opt.responseCache.ttlMs - 5000,
            hits: 99
        });
        // Chaves malformadas
        opt.responseCache.cache.set('scA', { question: 'Sem dois pontos', response: 'X', timestamp: Date.now(), hits: 50 });
        opt.responseCache.cache.set('scA:not-a-valid-md5-hash', { question: 'Bad hash', response: 'X', timestamp: Date.now(), hits: 50 });
        opt.responseCache.cache.set('scA:0123456789abcdef0123456789abcdef:extra', { question: 'Extra colon', response: 'X', timestamp: Date.now(), hits: 50 });
        opt.responseCache.cache.set('scA_other:0123456789abcdef0123456789abcdef', { question: 'Prefix similar', response: 'X', timestamp: Date.now(), hits: 50 });
        opt.usageStats.set('scA:bad-date', { chatbotId: 'scA', totalCalls: 999, totalCost: 999, cacheHits: 999 });

        const resA = await request(routesApp).get('/api/llm/stats/scA?days=30').set('x-api-key', KEY_A);
        const resB = await request(routesApp).get('/api/llm/stats/scB?days=30').set('x-api-key', KEY_B);

        expect(resA.status).toBe(200);
        expect(resA.body.cache).toMatchObject({ scope: 'chatbot', size: 1, hits: 0 });
        expect(resA.body.savings.totalCalls).toBe(1);
        expect(resB.status).toBe(200);
        expect(resB.body.cache).toMatchObject({ scope: 'chatbot', size: 2, hits: 0 });
        expect(resB.body.savings.totalCalls).toBe(1);

        // /healthz preserva estatística global via getCacheStats()
        const globalStats = opt.getCacheStats();
        expect(globalStats.maxSize).toBe(1000);
        expect(globalStats.size).toBeGreaterThanOrEqual(3);

        // Validação de days no /api/llm/stats/:chatbotId
        expect((await request(routesApp).get('/api/llm/stats/scA?days=0').set('x-api-key', KEY_A)).status).toBe(400);
        expect((await request(routesApp).get('/api/llm/stats/scA?days=366').set('x-api-key', KEY_A)).status).toBe(400);

        // Contrato real de /api/session/me + frontend loadLLMStats() sem currentApiKey e sem 'default'
        const meRes = await request(sessionApp).get('/api/session/me').set('x-api-key', KEY_A);
        expect(meRes.status).toBe(200);
        expect(meRes.body).toMatchObject({ success: true, tenantId: UUID_A, apiKey: KEY_A });

        const htmlSrc = fs.readFileSync(path.join(__dirname, '../../public/index_app.html'), 'utf8');
        expect(htmlSrc).not.toContain('currentApiKey');
        expect(htmlSrc).not.toContain("'/api/llm/stats/' + 'default'");
        expect(htmlSrc).toContain('/api/session/me');

        const fnStart = htmlSrc.indexOf('async function loadLLMStats()');
        const fnEnd = htmlSrc.indexOf('\n        async function loadSystemStatus()', fnStart);
        expect(fnStart).toBeGreaterThan(-1);
        expect(fnEnd).toBeGreaterThan(fnStart);

        const domElements = {
            'llm-cache-hits': { textContent: '' },
            'llm-savings': { textContent: '' },
            'llm-cache-rate': { textContent: '' }
        };
        const fetchedUrls = [];
        const frontendSandbox = {
            document: { getElementById: (id) => domElements[id] },
            fetch: async (url) => {
                fetchedUrls.push(url);
                if (url === '/api/session/me') {
                    return { json: async () => meRes.body };
                }
                const r = await request(routesApp).get(url).set('x-api-key', KEY_A);
                return { json: async () => r.body };
            },
            console: { error: () => {}, warn: () => {} }
        };
        vm.createContext(frontendSandbox);
        vm.runInContext(htmlSrc.slice(fnStart, fnEnd), frontendSandbox);
        await frontendSandbox.loadLLMStats();

        expect(fetchedUrls).toEqual(['/api/session/me', `/api/llm/stats/${encodeURIComponent(KEY_A)}?days=30`]);
        expect(domElements['llm-cache-hits'].textContent).toBe(0);
        expect(domElements['llm-savings'].textContent).toBe('R$ 0.00');
        expect(domElements['llm-cache-rate'].textContent).toBe(0 + '%');

        // Quando sessão não autenticada -> não consulta /api/llm/stats/*
        const unauthUrls = [];
        const unauthSandbox = {
            document: { getElementById: (id) => domElements[id] },
            fetch: async (url) => {
                unauthUrls.push(url);
                return { json: async () => ({ success: false }) };
            },
            console: { error: () => {}, warn: () => {} }
        };
        vm.createContext(unauthSandbox);
        vm.runInContext(htmlSrc.slice(fnStart, fnEnd), unauthSandbox);
        await unauthSandbox.loadLLMStats();
        expect(unauthUrls).toEqual(['/api/session/me']);
    });
});
