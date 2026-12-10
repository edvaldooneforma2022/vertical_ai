'use strict';

/**
 * Testes Isolados — Segurança de /api/cache/clear e /api/cache/stats + Proteção Anti-FLUSHALL
 *
 * Executa 100% em memória com Supertest + módulos reais (cache.js, admin-routes.js,
 * routes.js, widget-token.js, lib/public-assistant-context.js e requireApiKey do server.js),
 * sem tocar SQLite, PostgreSQL, Redis externo ou sistema de arquivos.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');

const mockDbQuery = jest.fn().mockResolvedValue({ rows: [{ ok: 1 }] });

jest.mock('../../database', () => ({
    db: {
        query: mockDbQuery
    },
    DatabaseHelpers: {
        getShortUrl: jest.fn().mockResolvedValue(null),
        getShortUrlsByApiKey: jest.fn().mockResolvedValue([]),
        deleteShortUrl: jest.fn().mockResolvedValue(null),
        getLeads: jest.fn().mockResolvedValue([]),
        run: jest.fn().mockResolvedValue({})
    },
    USE_POSTGRES: false
}));

jest.mock('../../analytics', () => ({
    analyticsManager: {
        trackEvent: jest.fn(),
        getStats: jest.fn().mockResolvedValue({})
    }
}));

jest.mock('../../webhooks', () => ({
    webhookManager: {
        getStats: jest.fn().mockReturnValue({}),
        registerWebhook: jest.fn()
    },
    WebhookEvents: {}
}));

jest.mock('../../billing', () => ({
    billingManager: {
        getPlan: jest.fn().mockReturnValue({ id: 'free' })
    },
    PLANS: {
        free: { id: 'free', name: 'Gratuito', price: 0, features: {}, limits: {} },
        starter: { id: 'starter', name: 'Starter', price: 29, features: {}, limits: {} }
    }
}));

jest.mock('../../llm-optimizer', () => ({
    llmOptimizer: {
        getUsageStats: jest.fn().mockReturnValue({}),
        getSavingsSummary: jest.fn().mockReturnValue({}),
        getCacheStats: jest.fn().mockReturnValue({})
    }
}));

jest.mock('../../knowledge-base', () => ({
    knowledgeBaseManager: {}
}));

jest.mock('../../billing-metrics', () => ({
    getBillingMetrics: () => ({
        getOverview: jest.fn().mockResolvedValue({ subscriptions: { active: 0, total: 0 } }),
        getUsageSummary: jest.fn().mockResolvedValue({ byPlan: [], byTenant: [] }),
        getSystemHealth: jest.fn().mockResolvedValue({ status: 'healthy', database: true })
    })
}));

jest.mock('../../billing-audit', () => ({
    getAuditLedger: () => ({
        getFinancialMetrics: jest.fn().mockResolvedValue({}),
        getRecentEvents: jest.fn().mockResolvedValue([]),
        getTenantHistory: jest.fn().mockResolvedValue([])
    })
}));

jest.mock('../../anti-fraud', () => ({
    getAntiFraud: () => ({
        listQuarantined: jest.fn().mockResolvedValue([]),
        getAlerts: jest.fn().mockReturnValue([])
    })
}));

jest.mock('../../api-key-manager', () => ({
    getApiKeyManager: () => ({
        listKeys: jest.fn().mockResolvedValue([])
    })
}));

const origSetInterval = global.setInterval;
let widgetTokenModule;
let rateLimiterModule;
global.setInterval = (...args) => {
    const handle = origSetInterval(...args);
    if (handle && typeof handle.unref === 'function') {
        handle.unref();
    }
    return handle;
};
try {
    widgetTokenModule = require('../../widget-token');
    rateLimiterModule = require('../../lib/rate-limiter-advanced');
} finally {
    global.setInterval = origSetInterval;
}

const cacheModule = require('../../cache');
const { setupAdminRoutes, adminAuth } = require('../../admin-routes');
const { setupRoutes } = require('../../routes');
const {
    createPublicAssistantMiddleware,
    issuePublicChatToken
} = require('../../lib/public-assistant-context');
const { ShortUrlGenerator } = require('../../short-url-generator');
const { featureFlags } = require('../../lib/feature-flags');

const FAKE_TENANT_KEY = 'LMV7-FAKE-TENA-0001';
const FAKE_TENANT_UUID = '11111111-1111-4111-8111-111111111111';
const ADMIN_SECRET = 'admin-secret-cache-test-key-12345';
const WRONG_ADMIN_V8_KEY = 'wrong-v8-admin-api-key-99999';

function extractRequireApiKey(validateApiKeyFn) {
    const serverSrc = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
    const startIdx = serverSrc.indexOf('async function requireApiKey(');
    const endIdx = serverSrc.indexOf('\n// ===== WIDGET TOKEN MIDDLEWARE', startIdx);
    if (startIdx === -1 || endIdx === -1) {
        throw new Error('Não foi possível extrair requireApiKey de server.js');
    }

    const sandbox = {
        validateApiKey: validateApiKeyFn,
        getApiKeyManager: () => ({
            validateKey: async (key) => {
                const res = await validateApiKeyFn(key);
                return res.success
                    ? { valid: true, tenantId: res.tenant.id, tenantName: res.tenant.name, tenantPlan: res.tenant.plan, tenantStatus: res.tenant.status, keyId: 'key-1' }
                    : { valid: false, reason: res.reasonCode };
            }
        }),
        logger: { info: () => {}, warn: () => {}, error: () => {} },
        console
    };
    vm.createContext(sandbox);
    vm.runInContext(serverSrc.slice(startIdx, endIdx), sandbox);
    return sandbox.requireApiKey;
}

function mountHealthzRoute(targetApp, rlAdvanced, customRequire) {
    const serverSrc = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
    const startIdx = serverSrc.indexOf('app.get("/healthz",');
    const endIdx = serverSrc.indexOf('\n// ===== Static Files with API Key Protection', startIdx);
    if (startIdx === -1 || endIdx === -1) {
        throw new Error('Não foi possível extrair /healthz de server.js');
    }

    const reqFn = customRequire || ((mod) => {
        if (mod === './database') return require('../../database');
        if (mod === './cache') return require('../../cache');
        if (mod === './llm-optimizer') return require('../../llm-optimizer');
        return require(mod);
    });

    const sandbox = {
        app: targetApp,
        require: reqFn,
        rateLimiterAdvanced: rlAdvanced,
        featureFlags,
        process,
        setImmediate,
        Promise,
        Date,
        Math,
        console
    };
    vm.createContext(sandbox);
    vm.runInContext(serverSrc.slice(startIdx, endIdx), sandbox);
}

describe('Segurança Isolada — /api/cache/clear, /api/cache/stats e Anti-FLUSHALL', () => {
    const origAdminSecret = process.env.ADMIN_SECRET_KEY;
    const origAdminApi = process.env.ADMIN_API_KEY;
    const origRedisUrl = process.env.REDIS_URL;
    const origUseRedis = process.env.USE_REDIS;
    const origCacheEncKey = process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
    const TEST_CACHE_ENC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    let app;
    let cacheClient;

    beforeAll(() => {
        delete process.env.REDIS_URL;
        delete process.env.USE_REDIS;
    });

    beforeEach(async () => {
        mockDbQuery.mockReset();
        mockDbQuery.mockResolvedValue({ rows: [{ ok: 1 }] });
        process.env.ADMIN_SECRET_KEY = ADMIN_SECRET;
        process.env.ADMIN_API_KEY = WRONG_ADMIN_V8_KEY;
        process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = TEST_CACHE_ENC_KEY;

        cacheClient = await cacheModule.initializeCache();

        const mockValidateApiKey = async (key) => {
            if (key === FAKE_TENANT_KEY) {
                return {
                    success: true,
                    tenant: { id: FAKE_TENANT_UUID, name: 'Tenant Teste', status: 'active', plan: 'pro', apiKey: FAKE_TENANT_KEY }
                };
            }
            return { success: false, reasonCode: 'INVALID_KEY', error: 'API Key inválida' };
        };

        const requireApiKey = extractRequireApiKey(mockValidateApiKey);

        app = express();
        app.use(express.json());
        app.use((req, res, next) => {
            const sessKey = req.headers['x-test-session-key'];
            const sessTenant = req.headers['x-test-session-tenant'];
            req.session = sessKey ? { validatedApiKey: sessKey, tenantId: sessTenant } : {};
            next();
        });

        widgetTokenModule.registerWidgetTokenMiddleware(app);
        app.use(createPublicAssistantMiddleware({
            featureFlags,
            CacheManager: cacheModule.CacheManager,
            getCacheClient: cacheModule.getCacheClient,
            DatabaseHelpers: {
                getShortUrl: async (code) => (code === 'acHA1Q' ? {
                    short_code: 'acHA1Q',
                    api_key: FAKE_TENANT_KEY,
                    tenant_uuid: FAKE_TENANT_UUID,
                    status: 'active'
                } : null)
            },
            ShortUrlGenerator,
            validateApiKey: mockValidateApiKey
        }));

        app.use(requireApiKey);
        mountHealthzRoute(app, rateLimiterModule.rateLimiterAdvanced);
        app.use(rateLimiterModule.rateLimiterAdvanced.middleware());
        setupAdminRoutes(app);
        setupRoutes(app);
    });

    afterAll(() => {
        if (origAdminSecret === undefined) delete process.env.ADMIN_SECRET_KEY;
        else process.env.ADMIN_SECRET_KEY = origAdminSecret;

        if (origAdminApi === undefined) delete process.env.ADMIN_API_KEY;
        else process.env.ADMIN_API_KEY = origAdminApi;

        if (origRedisUrl === undefined) delete process.env.REDIS_URL;
        else process.env.REDIS_URL = origRedisUrl;

        if (origUseRedis === undefined) delete process.env.USE_REDIS;
        else process.env.USE_REDIS = origUseRedis;

        if (origCacheEncKey === undefined) delete process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
        else process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = origCacheEncKey;
    });

    test('rejeita acesso sem credenciais, com API Key de tenant, sessão, pct_, wt_ e ADMIN_API_KEY divergente em /api/cache/clear e /api/cache/stats', async () => {
        const { token: pctToken } = await issuePublicChatToken(
            { tenantId: FAKE_TENANT_UUID, apiKey: FAKE_TENANT_KEY },
            { getCacheClient: cacheModule.getCacheClient }
        );
        await cacheClient.setEx('extraction:https://loja.exemplo/p1', 3600, '{"ok":true}');

        const forbiddenClearAttempts = [
            request(app).post('/api/cache/clear').send({}),
            request(app).post('/api/cache/clear').set('x-api-key', FAKE_TENANT_KEY).send({}),
            request(app).post('/api/cache/clear').query({ apiKey: FAKE_TENANT_KEY }).send({}),
            request(app).post('/api/cache/clear/').query({ apiKey: FAKE_TENANT_KEY }).send({}),
            request(app).post('/API/Cache/Clear/').set('x-api-key', FAKE_TENANT_KEY).send({}),
            request(app).post('/api/cache/clear').set('Authorization', `Bearer ${FAKE_TENANT_KEY}`).send({}),
            request(app).post('/api/cache/clear').send({ apiKey: FAKE_TENANT_KEY }),
            request(app).post('/api/cache/clear')
                .set('x-test-session-key', FAKE_TENANT_KEY)
                .set('x-test-session-tenant', FAKE_TENANT_UUID)
                .send({}),
            request(app).post('/api/cache/clear').send({ publicChatToken: pctToken }),
            request(app).post('/api/cache/clear').set('x-admin-key', pctToken).send({}),
            request(app).post('/api/cache/clear').send({ widgetToken: 'wt_0123456789abcdef0123456789abcdef' }),
            request(app).post('/api/cache/clear').set('x-admin-key', 'wt_0123456789abcdef0123456789abcdef').send({}),
            request(app).post('/api/cache/clear').set('x-admin-key', FAKE_TENANT_KEY).send({}),
            request(app).post('/api/cache/clear').set('x-admin-key', WRONG_ADMIN_V8_KEY).send({}),
            request(app).post('/api/cache/clear').send({ shortCode: 'acHA1Q' })
        ];

        for (const attempt of forbiddenClearAttempts) {
            const res = await attempt;
            expect(res.status).toBe(401);
            expect(res.body.success).toBe(false);
        }

        // Mesmo para GET /api/cache/stats (expõe contadores globais multi-tenant)
        for (const statsAttempt of [
            request(app).get('/api/cache/stats'),
            request(app).get('/api/cache/stats').set('x-api-key', FAKE_TENANT_KEY),
            request(app).get('/api/cache/stats').query({ apiKey: FAKE_TENANT_KEY }),
            request(app).get('/api/cache/stats/').query({ apiKey: FAKE_TENANT_KEY }),
            request(app).get('/API/Cache/Stats').set('x-api-key', FAKE_TENANT_KEY),
            request(app).get('/api/cache/stats')
                .set('x-test-session-key', FAKE_TENANT_KEY)
                .set('x-test-session-tenant', FAKE_TENANT_UUID),
            request(app).get('/api/cache/stats').set('x-admin-key', pctToken),
            request(app).get('/api/cache/stats').set('x-admin-key', WRONG_ADMIN_V8_KEY)
        ]) {
            const res = await statsAttempt;
            expect(res.status).toBe(401);
            expect(res.body.success).toBe(false);
        }

        // Nada foi removido pelos ataques
        expect(await cacheClient.get('extraction:https://loja.exemplo/p1')).toBe('{"ok":true}');
    });

    test('adminAuth compara buffers UTF-8 com segurança e não gera erro 500 para comprimentos de bytes diferentes ou faltando ADMIN_SECRET_KEY', async () => {
        // String com mesmo length UTF-16 de ADMIN_SECRET mas byteLength UTF-8 diferente (multi-byte)
        const multiByteKey = 'á'.repeat(ADMIN_SECRET.length);
        expect(multiByteKey.length).toBe(ADMIN_SECRET.length);
        expect(Buffer.from(multiByteKey, 'utf8').length).not.toBe(Buffer.from(ADMIN_SECRET, 'utf8').length);

        const utf8Res = await request(app)
            .post('/api/cache/clear')
            .set('x-admin-key', multiByteKey)
            .send({});
        expect(utf8Res.status).toBe(401);
        expect(utf8Res.body.success).toBe(false);

        const shortRes = await request(app)
            .post('/api/cache/clear')
            .set('x-admin-key', 'curta')
            .send({});
        expect(shortRes.status).toBe(401);

        // Sem ADMIN_SECRET_KEY configurada -> 503 fail-closed
        delete process.env.ADMIN_SECRET_KEY;
        const missingEnvRes = await request(app)
            .post('/api/cache/clear')
            .set('x-admin-key', ADMIN_SECRET)
            .send({});
        expect(missingEnvRes.status).toBe(503);
        expect(missingEnvRes.body.success).toBe(false);
    });

    test('admin autenticado via ADMIN_SECRET_KEY (independente de tenant API Key) limpa apenas namespaces operacionais sem usar FLUSHALL e preserva sessões, pct_ e rate limits', async () => {
        const flushSpy = jest.spyOn(cacheClient, 'flushAll');

        // Namespaces operacionais autorizados
        await cacheClient.setEx('extraction:https://loja.exemplo/a', 3600, '{"title":"A"}');
        await cacheClient.setEx('response:bot1:hash123', 3600, '{"reply":"Oi"}');
        await cacheClient.setEx('short_url:acHA1Q', 3600, '{"short_code":"acHA1Q"}');

        // Namespaces protegidos que JAMAIS podem ser apagados
        const { token: pctToken } = await issuePublicChatToken(
            { tenantId: FAKE_TENANT_UUID, apiKey: FAKE_TENANT_KEY },
            { getCacheClient: cacheModule.getCacheClient }
        );
        const pctStorageKey = `public_chat_token:${crypto.createHash('sha256').update(pctToken).digest('hex')}`;
        await cacheClient.setEx('linkmagico:sess_abc123', 3600, '{"validatedApiKey":"secret"}');
        await cacheClient.setEx('session:conv_123', 3600, '[{"role":"user","text":"oi"}]');
        await cacheClient.setEx(`ratelimit:${FAKE_TENANT_KEY}`, 60, '42');

        // GET /api/cache/stats funciona para admin sem API Key de tenant
        const statsRes = await request(app)
            .get('/api/cache/stats')
            .set('x-admin-key', ADMIN_SECRET)
            .expect(200);
        expect(statsRes.body.success).toBe(true);
        expect(statsRes.body.stats.extractions).toBe(1);
        expect(statsRes.body.stats.responses).toBe(1);

        // POST /api/cache/clear sem pattern: limpa apenas extraction:*, response:*, short_url:*
        const clearRes = await request(app)
            .post('/api/cache/clear')
            .set('x-admin-key', ADMIN_SECRET)
            .send({})
            .expect(200);

        expect(clearRes.body.success).toBe(true);
        expect(clearRes.body.cleared).toBe(3);
        expect(clearRes.body.namespaces).toEqual(['extraction:', 'response:', 'short_url:']);
        expect(flushSpy).not.toHaveBeenCalled();

        // Operacionais foram limpos
        expect(await cacheClient.get('extraction:https://loja.exemplo/a')).toBeNull();
        expect(await cacheClient.get('response:bot1:hash123')).toBeNull();
        expect(await cacheClient.get('short_url:acHA1Q')).toBeNull();

        // Protegidos permanecem 100% preservados
        expect(await cacheClient.get(pctStorageKey)).toBeTruthy();
        expect(await cacheClient.get('linkmagico:sess_abc123')).toBe('{"validatedApiKey":"secret"}');
        expect(await cacheClient.get('session:conv_123')).toBe('[{"role":"user","text":"oi"}]');
        expect(await cacheClient.get(`ratelimit:${FAKE_TENANT_KEY}`)).toBe('42');

        flushSpy.mockRestore();
    });

    test('POST /api/cache/clear com pattern aceita apenas namespaces operacionais e rejeita patterns protegidos ou globais (400)', async () => {
        await cacheClient.setEx('extraction:https://loja.exemplo/a', 3600, 'ext-a');
        await cacheClient.setEx('extraction:https://loja.exemplo/b', 3600, 'ext-b');
        await cacheClient.setEx('response:bot1:hash1', 3600, 'resp-1');
        await cacheClient.setEx('public_chat_token:deadbeef', 3600, 'pct-record');
        await cacheClient.setEx('linkmagico:sid1', 3600, 'express-sess');
        await cacheClient.setEx('session:s1', 3600, 'conv-sess');
        await cacheClient.setEx('ratelimit:k1', 60, '99');

        const disallowedPatterns = [
            '*',
            'public_chat_token:*',
            'linkmagico:*',
            'session:*',
            'ratelimit:*',
            'extraction*',
            'response*',
            'short_url*',
            '.*',
            { nested: true }
        ];

        for (const bad of disallowedPatterns) {
            const res = await request(app)
                .post('/api/cache/clear')
                .set('x-admin-key', ADMIN_SECRET)
                .send({ pattern: bad });
            expect(res.status).toBe(400);
            expect(res.body.success).toBe(false);
            expect(res.body.code).toBe('INVALID_CACHE_PATTERN');
        }

        // Pattern operacional específico remove apenas chaves correspondentes dentro do namespace permitido
        const okPatternRes = await request(app)
            .post('/api/cache/clear')
            .set('x-admin-key', ADMIN_SECRET)
            .send({ pattern: 'extraction:https://loja.exemplo/a*' })
            .expect(200);

        expect(okPatternRes.body.success).toBe(true);
        expect(okPatternRes.body.cleared).toBe(1);
        expect(await cacheClient.get('extraction:https://loja.exemplo/a')).toBeNull();
        expect(await cacheClient.get('extraction:https://loja.exemplo/b')).toBe('ext-b');
        expect(await cacheClient.get('response:bot1:hash1')).toBe('resp-1');
        expect(await cacheClient.get('public_chat_token:deadbeef')).toBe('pct-record');
        expect(await cacheClient.get('linkmagico:sid1')).toBe('express-sess');
        expect(await cacheClient.get('session:s1')).toBe('conv-sess');
        expect(await cacheClient.get('ratelimit:k1')).toBe('99');
    });

    test('Admin Billing V8.0 continua operando normalmente com ADMIN_SECRET_KEY e AdminRoutes reutiliza adminAuth sem regressão', async () => {
        const healthRes = await request(app)
            .get('/api/admin/health')
            .set('x-admin-key', ADMIN_SECRET)
            .expect(200);
        expect(healthRes.body.success).toBe(true);

        const overviewRes = await request(app)
            .get('/api/admin/billing/overview')
            .set('x-admin-key', ADMIN_SECRET)
            .expect(200);
        expect(overviewRes.body.success).toBe(true);

        // Tenant comum continua bloqueado em /api/admin/*
        await request(app)
            .get('/api/admin/health')
            .set('x-api-key', FAKE_TENANT_KEY)
            .expect(401);

        expect(typeof adminAuth).toBe('function');
    });

    test('CacheManager.clearAllCache() e clearCacheByPattern() rejeitam namespaces protegidos e usam scanIterator no cliente estilo Redis sem chamar flushAll()', async () => {
        const store = new Map([
            ['extraction:url1', 'v1'],
            ['short_url:code1', 'v2'],
            ['public_chat_token:tok1', 'secret'],
            ['linkmagico:sid1', 'session'],
            ['ratelimit:k1', '10']
        ]);
        const flushAllMock = jest.fn();
        const delMock = jest.fn(async (k) => { store.delete(k); return 1; });

        const redisLikeClient = {
            scanIterator: async function* ({ MATCH }) {
                const escaped = MATCH.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
                const re = new RegExp(`^${escaped}$`);
                for (const key of Array.from(store.keys())) {
                    if (re.test(key)) yield key;
                }
            },
            del: delMock,
            flushAll: flushAllMock,
            setEx: jest.fn(async () => 'OK'),
            get: jest.fn(async (k) => store.get(k) || null)
        };

        // Simular cacheClient Redis injetado via jest.isolateModules para validar scanIterator real-shaped
        await new Promise((resolve, reject) => {
            jest.isolateModules(async () => {
                try {
                    process.env.REDIS_URL = 'redis://mock-local:6379';
                    jest.doMock('redis', () => ({
                        createClient: () => ({
                            ...redisLikeClient,
                            on: jest.fn(),
                            connect: jest.fn().mockResolvedValue(undefined)
                        })
                    }));
                    const isolatedCache = require('../../cache');
                    await isolatedCache.initializeCache();

                    const ok = await isolatedCache.CacheManager.clearAllCache();
                    expect(ok).toBe(true);
                    expect(flushAllMock).not.toHaveBeenCalled();
                    expect(store.has('extraction:url1')).toBe(false);
                    expect(store.has('short_url:code1')).toBe(false);
                    expect(store.get('public_chat_token:tok1')).toBe('secret');
                    expect(store.get('linkmagico:sid1')).toBe('session');
                    expect(store.get('ratelimit:k1')).toBe('10');

                    await expect(
                        isolatedCache.CacheManager.clearCacheByPattern('public_chat_token:*')
                    ).rejects.toMatchObject({ code: 'INVALID_CACHE_PATTERN', status: 400 });

                    jest.dontMock('redis');
                    delete process.env.REDIS_URL;
                    resolve();
                } catch (err) {
                    jest.dontMock('redis');
                    delete process.env.REDIS_URL;
                    reject(err);
                }
            });
        });
    });

    test('normalização de rotas aceita barra final e variação de caixa para admin e mantém bloqueio para tenants', async () => {
        await cacheClient.setEx('extraction:https://loja.exemplo/norm', 3600, 'v');

        const statsSlash = await request(app)
            .get('/api/cache/stats/')
            .set('x-admin-key', ADMIN_SECRET)
            .expect(200);
        expect(statsSlash.body.success).toBe(true);
        expect(statsSlash.body.stats.extractions).toBe(1);

        const clearUpperSlash = await request(app)
            .post('/API/Cache/Clear/')
            .set('x-admin-key', ADMIN_SECRET)
            .send({})
            .expect(200);
        expect(clearUpperSlash.body.success).toBe(true);
        expect(clearUpperSlash.body.cleared).toBe(1);

        // Tenant continua bloqueado mesmo enviando x-api-key em rotas normalizadas
        await request(app)
            .post('/api/cache/clear/')
            .set('x-api-key', FAKE_TENANT_KEY)
            .send({})
            .expect(401);
        await request(app)
            .get('/API/Cache/Stats/')
            .set('x-api-key', FAKE_TENANT_KEY)
            .expect(401);
    });

    test('/healthz preserva contrato de disponibilidade sem expor contagens globais nem executar KEYS no Redis', async () => {
        await cacheClient.setEx('extraction:https://loja.exemplo/h1', 3600, 'e1');
        await cacheClient.setEx('session:s_healthz', 3600, 'privado');
        const keysSpy = jest.spyOn(cacheClient, 'keys');

        const okRes = await request(app)
            .get('/healthz')
            .expect(200);

        expect(okRes.body.status).toBe('ok');
        expect(okRes.body.version).toBe('v9');
        expect(okRes.body.services).toBeDefined();
        expect(okRes.body.services.database.status).toBe('up');
        expect(okRes.body.services.cache.status).toBe('up');
        expect(okRes.body.services.cache.backend).toBe('in-memory');
        expect(okRes.body.services.cache.redisConnected).toBe(false);
        expect(okRes.body.services.cache.extractions).toBeUndefined();
        expect(okRes.body.services.cache.responses).toBeUndefined();
        expect(okRes.body.services.cache.sessions).toBeUndefined();
        expect(okRes.body.services.cache.total).toBeUndefined();
        expect(keysSpy).not.toHaveBeenCalled();

        keysSpy.mockRestore();

        // DB indisponível -> /healthz responde 503 degraded
        mockDbQuery.mockRejectedValueOnce(new Error('DB down'));
        const degradedRes = await request(app)
            .get('/healthz')
            .expect(503);
        expect(degradedRes.body.status).toBe('degraded');
        expect(degradedRes.body.services.database.status).toBe('down');
    });

    test('matcher glob iterativo suporta entradas adversariais com asteriscos repetidos e grande volume sem travar event loop', async () => {
        const longValue = 'extraction:' + 'a'.repeat(4000);
        const adversarialPattern = 'extraction:' + '*'.repeat(120) + 'z';

        const t0 = performance.now();
        expect(cacheModule._matchGlob(adversarialPattern, longValue)).toBe(false);
        expect(cacheModule._matchGlob('extraction:' + '*'.repeat(120), longValue)).toBe(true);
        expect(cacheModule._matchGlob('extraction:https://loja.exemplo/p?id=1*', 'extraction:https://loja.exemplo/p?id=1&ref=x')).toBe(true);
        expect(cacheModule._matchGlob('extraction:https://loja.exemplo/p?id=1*', 'extraction:https://loja.exemplo/pXid=1')).toBe(false);

        for (let i = 0; i < 2000; i++) {
            await cacheClient.setEx(`extraction:https://loja.exemplo/item-${i}`, 3600, String(i));
        }
        await cacheClient.setEx('session:keep_me', 3600, 'keep');

        const matched = await cacheClient.keys('extraction:*item-199*');
        expect(matched.length).toBe(11); // item-199 + item-1990..1999

        const elapsedMs = performance.now() - t0;
        expect(elapsedMs).toBeLessThan(1500);
        expect(await cacheClient.get('session:keep_me')).toBe('keep');
    });

    test('limpeza em lotes remove grandes volumes sem FLUSHALL e informa partialCleared, quantidade e erro sem retry automático', async () => {
        await new Promise((resolve, reject) => {
            jest.isolateModules(async () => {
                try {
                    process.env.REDIS_URL = 'redis://mock-batch:6379';
                    process.env.ADMIN_SECRET_KEY = ADMIN_SECRET;

                    const store = new Map();
                    for (let i = 0; i < 250; i++) {
                        store.set(`extraction:item_${i}`, `val_${i}`);
                    }
                    store.set('public_chat_token:p1', 'tok');
                    store.set('linkmagico:s1', 'sess');

                    const unlinkMock = jest.fn(async (keysArg) => {
                        const arr = Array.isArray(keysArg) ? keysArg : [keysArg];
                        for (const k of arr) store.delete(k);
                        return arr.length;
                    });

                    let currentClient = {
                        isOpen: true,
                        isReady: true,
                        scanIterator: async function* ({ MATCH }) {
                            for (const k of Array.from(store.keys())) {
                                if (cacheModule._matchGlob(MATCH, k)) yield k;
                            }
                        },
                        unlink: unlinkMock,
                        del: jest.fn(),
                        flushAll: jest.fn(),
                        on: jest.fn(),
                        connect: jest.fn().mockResolvedValue(undefined)
                    };

                    jest.doMock('redis', () => ({
                        createClient: () => currentClient
                    }));

                    const isoCache = require('../../cache');
                    const { setupRoutes: isoSetupRoutes } = require('../../routes');
                    await isoCache.initializeCache();

                    const isoApp = express();
                    isoApp.use(express.json());
                    isoSetupRoutes(isoApp);

                    // 1. Sucesso em 3 lotes (100 + 100 + 50 = 250)
                    const okClear = await request(isoApp)
                        .post('/api/cache/clear')
                        .set('x-admin-key', ADMIN_SECRET)
                        .send({ pattern: 'extraction:*' })
                        .expect(200);
                    expect(okClear.body.cleared).toBe(250);
                    expect(unlinkMock).toHaveBeenCalledTimes(3);
                    expect(currentClient.flushAll).not.toHaveBeenCalled();
                    expect(store.get('public_chat_token:p1')).toBe('tok');
                    expect(store.get('linkmagico:s1')).toBe('sess');

                    // 2. Falha intermediária no lote 2 após remover 100 chaves -> 503 + partialCleared=true + sem retry
                    for (let i = 0; i < 150; i++) {
                        store.set(`response:bot:k_${i}`, `r_${i}`);
                    }
                    let callIdx = 0;
                    unlinkMock.mockImplementation(async (keysArg) => {
                        callIdx++;
                        const arr = Array.isArray(keysArg) ? keysArg : [keysArg];
                        if (callIdx === 2) {
                            const closedErr = new Error('The client is closed');
                            closedErr.name = 'ClientClosedError';
                            throw closedErr;
                        }
                        for (const k of arr) store.delete(k);
                        return arr.length;
                    });

                    const partialRes = await request(isoApp)
                        .post('/api/cache/clear')
                        .set('x-admin-key', ADMIN_SECRET)
                        .send({ pattern: 'response:*' })
                        .expect(503);

                    expect(unlinkMock).toHaveBeenCalledTimes(3 + 2); // sem retry automático no lote 2
                    expect(partialRes.body.success).toBe(false);
                    expect(partialRes.body.partialCleared).toBe(true);
                    expect(partialRes.body.cleared).toBe(100);
                    expect(partialRes.body.details).toContain('The client is closed');

                    // 3. Falha intermediária entre namespaces em clearOperationalCache()
                    store.clear();
                    store.set('extraction:ok1', '1');
                    store.set('extraction:ok2', '2');
                    store.set('response:fail1', '3');
                    unlinkMock.mockImplementation(async (keysArg) => {
                        const arr = Array.isArray(keysArg) ? keysArg : [keysArg];
                        if (arr.some((k) => k.startsWith('response:'))) {
                            throw new Error('Unexpected Redis internal error');
                        }
                        for (const k of arr) store.delete(k);
                        return arr.length;
                    });

                    const nsPartialRes = await request(isoApp)
                        .post('/api/cache/clear')
                        .set('x-admin-key', ADMIN_SECRET)
                        .send({})
                        .expect(500);

                    expect(nsPartialRes.body.success).toBe(false);
                    expect(nsPartialRes.body.code).toBe('CACHE_INTERNAL_ERROR');
                    expect(nsPartialRes.body.partialCleared).toBe(true);
                    expect(nsPartialRes.body.cleared).toBe(2);
                    expect(nsPartialRes.body.failedNamespace).toBe('response:');

                    jest.dontMock('redis');
                    delete process.env.REDIS_URL;
                    resolve();
                } catch (err) {
                    jest.dontMock('redis');
                    delete process.env.REDIS_URL;
                    reject(err);
                }
            });
        });
    });

    test('distingue cliente ausente, Redis fechado, Redis desconectado (503) e erro interno (500) em /clear e /stats, usando scanIterator em /stats', async () => {
        await new Promise((resolve, reject) => {
            jest.isolateModules(async () => {
                try {
                    process.env.REDIS_URL = 'redis://mock-states:6379';
                    process.env.ADMIN_SECRET_KEY = ADMIN_SECRET;

                    let fakeClientRef = null;
                    jest.doMock('redis', () => ({
                        createClient: () => fakeClientRef
                    }));

                    const isoCache = require('../../cache');
                    const { setupRoutes: isoSetupRoutes } = require('../../routes');
                    const isoApp = express();
                    isoApp.use(express.json());
                    isoSetupRoutes(isoApp);
                    mountHealthzRoute(isoApp, rateLimiterModule.rateLimiterAdvanced, (mod) => {
                        if (mod === './cache') return isoCache;
                        if (mod === './database') return require('../../database');
                        if (mod === './llm-optimizer') return require('../../llm-optimizer');
                        return require(mod);
                    });

                    // A) Cliente ainda não inicializado (!cacheClient) -> 503 CACHE_CLIENT_MISSING
                    const missingClear = await request(isoApp)
                        .post('/api/cache/clear')
                        .set('x-admin-key', ADMIN_SECRET)
                        .send({})
                        .expect(503);
                    expect(missingClear.body.code).toBe('CACHE_CLIENT_MISSING');
                    expect(missingClear.body.partialCleared).toBe(false);
                    expect(missingClear.body.cleared).toBe(0);

                    const missingStats = await request(isoApp)
                        .get('/api/cache/stats')
                        .set('x-admin-key', ADMIN_SECRET)
                        .expect(503);
                    expect(missingStats.body.code).toBe('CACHE_CLIENT_MISSING');

                    // Inicializar cliente fake estilo redis@4.7.1
                    const keysMock = jest.fn(() => {
                        throw new Error('KEYS não deve ser chamado quando scanIterator existe');
                    });
                    fakeClientRef = {
                        isOpen: true,
                        isReady: true,
                        scanIterator: async function* ({ MATCH }) {
                            const sample = ['extraction:e1', 'response:r1', 'session:s1'];
                            for (const k of sample) {
                                if (cacheModule._matchGlob(MATCH, k)) yield k;
                            }
                        },
                        keys: keysMock,
                        unlink: jest.fn(async () => 0),
                        on: jest.fn(),
                        connect: jest.fn().mockResolvedValue(undefined)
                    };
                    await isoCache.initializeCache();

                    // B) GET /api/cache/stats usa scanIterator (nunca keys())
                    const statsOk = await request(isoApp)
                        .get('/api/cache/stats')
                        .set('x-admin-key', ADMIN_SECRET)
                        .expect(200);
                    expect(statsOk.body.stats).toMatchObject({ extractions: 1, responses: 1, sessions: 1, total: 3 });
                    expect(keysMock).not.toHaveBeenCalled();

                    // C) Redis fechado (isOpen: false) -> 503 REDIS_CLIENT_CLOSED + /healthz sem crash/vazamento
                    fakeClientRef.isOpen = false;
                    const closedClear = await request(isoApp)
                        .post('/api/cache/clear')
                        .set('x-admin-key', ADMIN_SECRET)
                        .send({})
                        .expect(503);
                    expect(closedClear.body.code).toBe('REDIS_CLIENT_CLOSED');

                    const closedStats = await request(isoApp)
                        .get('/api/cache/stats')
                        .set('x-admin-key', ADMIN_SECRET)
                        .expect(503);
                    expect(closedStats.body.code).toBe('REDIS_CLIENT_CLOSED');

                    const healthzClosed = await request(isoApp)
                        .get('/healthz')
                        .expect(200);
                    expect(healthzClosed.body.services.cache.status).toBe('not-available');
                    expect(healthzClosed.body.services.cache.redisConnected).toBe(false);

                    // D) Redis aberto mas desconectado (isOpen: true, isReady: false) -> 503 REDIS_DISCONNECTED
                    fakeClientRef.isOpen = true;
                    fakeClientRef.isReady = false;
                    const disconnClear = await request(isoApp)
                        .post('/api/cache/clear')
                        .set('x-admin-key', ADMIN_SECRET)
                        .send({ pattern: 'extraction:*' })
                        .expect(503);
                    expect(disconnClear.body.code).toBe('REDIS_DISCONNECTED');

                    // E) Erro interno não classificado durante scan -> 500 CACHE_INTERNAL_ERROR
                    fakeClientRef.isReady = true;
                    fakeClientRef.scanIterator = () => ({
                        async next() {
                            throw new Error('Unexpected parser crash');
                        },
                        [Symbol.asyncIterator]() { return this; }
                    });

                    const err500Clear = await request(isoApp)
                        .post('/api/cache/clear')
                        .set('x-admin-key', ADMIN_SECRET)
                        .send({ pattern: 'extraction:*' })
                        .expect(500);
                    expect(err500Clear.body.code).toBe('CACHE_INTERNAL_ERROR');
                    expect(err500Clear.body.partialCleared).toBe(false);

                    const err500Stats = await request(isoApp)
                        .get('/api/cache/stats')
                        .set('x-admin-key', ADMIN_SECRET)
                        .expect(500);
                    expect(err500Stats.body.code).toBe('CACHE_INTERNAL_ERROR');

                    // F) F11-ACH-01: Redação de URLs/senhas/segredos em `details` no POST /api/cache/clear
                    fakeClientRef.scanIterator = () => ({
                        async next() {
                            throw new Error('redis://default:TopSecretRedisPass@10.0.0.5:6379?apiKey=LMV7-SECRET-LEAK-9999');
                        },
                        [Symbol.asyncIterator]() { return this; }
                    });
                    const redactedErr = await request(isoApp)
                        .post('/api/cache/clear')
                        .set('x-admin-key', ADMIN_SECRET)
                        .send({ pattern: 'extraction:*' })
                        .expect(500);
                    expect(redactedErr.body.details).not.toContain('TopSecretRedisPass');
                    expect(redactedErr.body.details).not.toContain('LMV7-SECRET-LEAK-9999');
                    expect(redactedErr.body.details).toContain('[REDACTED]');

                    // G) F11-ACH-02a: Interrupção / queda mid-scanIterator classifica 503 com falha explícita
                    fakeClientRef.scanIterator = () => {
                        let yielded = false;
                        return {
                            async next() {
                                if (!yielded) {
                                    yielded = true;
                                    return { value: 'extraction:first', done: false };
                                }
                                const err = new Error('read ECONNRESET');
                                err.code = 'ECONNRESET';
                                fakeClientRef.isReady = false;
                                throw err;
                            },
                            [Symbol.asyncIterator]() { return this; }
                        };
                    };
                    const midScanDrop = await request(isoApp)
                        .post('/api/cache/clear')
                        .set('x-admin-key', ADMIN_SECRET)
                        .send({ pattern: 'extraction:*' })
                        .expect(503);
                    expect(midScanDrop.body.success).toBe(false);
                    expect(midScanDrop.body.partialCleared).toBe(false);

                    // H) F11-ACH-02b: Fallback del-only (sem client.unlink) com falha intermediária preserva partialCleared e cleared parcial
                    fakeClientRef.isReady = true;
                    fakeClientRef.scanIterator = async function* ({ MATCH }) {
                        if (MATCH.startsWith('extraction:')) {
                            for (let i = 0; i < 80; i++) {
                                yield `extraction:item:${i}`;
                            }
                        }
                    };
                    delete fakeClientRef.unlink;
                    let delCall = 0;
                    fakeClientRef.del = jest.fn(async () => {
                        delCall += 1;
                        if (delCall <= 50) return 1;
                        const dropErr = new Error('Socket closed unexpectedly');
                        fakeClientRef.isOpen = false;
                        throw dropErr;
                    });

                    const delFallbackFail = await request(isoApp)
                        .post('/api/cache/clear')
                        .set('x-admin-key', ADMIN_SECRET)
                        .send({})
                        .expect(503);
                    expect(delFallbackFail.body.partialCleared).toBe(true);
                    expect(delFallbackFail.body.cleared).toBe(50);
                    expect(delFallbackFail.body.failedNamespace).toBe('extraction:');
                    expect(delFallbackFail.body.code).toBe('CACHE_UNAVAILABLE');

                    // I) F11-ACH-02c: initializeCache() com falha em client.connect() cai no fallback in-memory seguro
                    jest.resetModules();
                    const failingConnectClient = {
                        isOpen: false,
                        isReady: false,
                        on: jest.fn(),
                        connect: jest.fn().mockRejectedValue(new Error('ECONNREFUSED 127.0.0.1:6399')),
                        quit: jest.fn().mockResolvedValue(undefined)
                    };
                    jest.doMock('redis', () => ({
                        createClient: jest.fn(() => failingConnectClient)
                    }));
                    process.env.REDIS_URL = 'redis://127.0.0.1:6399';
                    const fallbackCache = require('../../cache');
                    const fallbackClient = await fallbackCache.initializeCache();
                    expect(fallbackCache.isRedisConnected()).toBe(false);
                    await fallbackClient.setEx('extraction:fallback-check', 60, '1');
                    expect(await fallbackClient.get('extraction:fallback-check')).toBe('1');

                    jest.dontMock('redis');
                    delete process.env.REDIS_URL;
                    resolve();
                } catch (err) {
                    jest.dontMock('redis');
                    delete process.env.REDIS_URL;
                    reject(err);
                }
            });
        });
    });
});
