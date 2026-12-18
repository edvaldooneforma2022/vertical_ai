'use strict';

/**
 * Testes de Integração End-to-End — Fluxo Público de Links Curtos, Chatbot e Widget (Correção P0)
 *
 * Valida com Express + Supertest + módulos reais da aplicação:
 * - Criação de short URL sem expor apiKey em longUrl ou logs
 * - Redirecionamento HTTP 302 de /l/:shortCode (novo e legado) sem apiKey na Location
 * - Renderização real de generateFullChatbotHTML sem apiKey no HTML/JS
 * - Endpoints públicos (/api/process-chat-inteligente, /api/chat-universal, /api/capture-lead,
 *   /api/link-conversation, /api/track-conversion, /api/whitelabel-public/:id) com shortCode / publicChatToken / widgetToken
 * - Isolamento multi-tenant, billing req.tenantId e bloqueio total de escalonamento de privilégio em rotas privadas
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');

const {
    redactSecretsFromUrl,
    maskApiKey,
    encryptShortUrlCacheRecord,
    issuePublicChatToken,
    verifyPublicChatToken,
    revokePublicChatToken,
    resolvePublicAssistantContext,
    resolveFromPublicChatToken,
    createPublicAssistantMiddleware
} = require('../../../lib/public-assistant-context');

const { ShortUrlGenerator } = require('../../../short-url-generator');
const { featureFlags } = require('../../../lib/feature-flags');

const FAKE_KEY_A = 'LMV7-FAKE-AAAA-0001';
const FAKE_KEY_B = 'LMV7-FAKE-BBBB-0002';
const FAKE_KEY_SUSPENDED = 'LMV7-FAKE-SUSP-0003';

function sliceBetween(source, startMarker, endMarker) {
    const startIdx = source.indexOf(startMarker);
    if (startIdx === -1) {
        throw new Error(`Marcador inicial não encontrado em server.js: ${startMarker}`);
    }
    const endIdx = source.indexOf(endMarker, startIdx);
    if (endIdx === -1) {
        throw new Error(`Marcador final não encontrado em server.js: ${endMarker}`);
    }
    return source.slice(startIdx, endIdx);
}

function loadServerHelpers(validateApiKeyMock) {
    const serverSrc = fs.readFileSync(path.join(__dirname, '../../../server.js'), 'utf8');
    const htmlHelpersSrc = sliceBetween(serverSrc, 'function escapeHtml(', '\nconst logger = winston.createLogger') + sliceBetween(serverSrc, 'function escapeForJS(', '\nfunction generateChatbotHTML(');
    const requireKeySrc = sliceBetween(serverSrc, 'async function requireApiKey(', '\n// ===== WIDGET TOKEN MIDDLEWARE');

    const sandbox = {
        validateApiKey: validateApiKeyMock,
        getApiKeyManager: () => ({
            validateApiKey: validateApiKeyMock,
            validateKey: async (key) => {
                const res = await validateApiKeyMock(key);
                return res.success
                    ? { valid: true, tenantId: res.tenant.id, tenantName: res.tenant.name, tenantPlan: res.tenant.plan, tenantStatus: res.tenant.status, keyId: 'key-1' }
                    : { valid: false, reason: res.reasonCode };
            }
        }),
        logger: {
            info: () => {},
            warn: () => {},
            error: () => {}
        },
        gerarBotoesFixos: () => '',
        _chatFirstEnabled: true,
        process: { env: process.env },
        console,
        JSON,
        String,
        encodeURIComponent
    };

    vm.createContext(sandbox);
    vm.runInContext(`${htmlHelpersSrc}\n${requireKeySrc}`, sandbox);

    return {
        generateFullChatbotHTML: sandbox.generateFullChatbotHTML,
        requireApiKey: sandbox.requireApiKey
    };
}

describe('P0 Fluxo Completo — Short Link, Chatbot, Widget, Leads e Isolamento', () => {
    const originalFlag = process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT;
    const originalSecret = process.env.PUBLIC_CHAT_TOKEN_SECRET;
    const originalCacheEncKey = process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
    const TEST_CACHE_ENC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    let app;
    let stores;
    let capturedLogs;
    let billingSeenTenantIds;

    const schedulingManager = {
        generatePublicHash(apiKey) {
            return crypto.createHash('sha256').update(`calendar_${apiKey}`).digest('hex').slice(0, 16);
        }
    };

    async function mockValidateApiKey(key) {
        if (key === FAKE_KEY_A) {
            return {
                success: true,
                tenant: { id: 'tenant-a-uuid', name: 'Tenant Alpha', status: 'active', plan: 'pro', apiKey: FAKE_KEY_A }
            };
        }
        if (key === FAKE_KEY_B) {
            return {
                success: true,
                tenant: { id: 'tenant-b-uuid', name: 'Tenant Beta', status: 'active', plan: 'pro', apiKey: FAKE_KEY_B }
            };
        }
        if (key === FAKE_KEY_SUSPENDED) {
            return {
                success: false,
                reasonCode: 'TENANT_SUSPENDED',
                error: 'Tenant suspenso'
            };
        }
        return { success: false, reasonCode: 'INVALID_KEY', error: 'API Key inválida' };
    }

    beforeAll(() => {
        process.env.PUBLIC_CHAT_TOKEN_SECRET = 'p0-integration-test-hmac-secret';
        process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = TEST_CACHE_ENC_KEY;
    });

    afterAll(() => {
        if (originalFlag === undefined) delete process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT;
        else process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT = originalFlag;

        if (originalSecret === undefined) delete process.env.PUBLIC_CHAT_TOKEN_SECRET;
        else process.env.PUBLIC_CHAT_TOKEN_SECRET = originalSecret;

        if (originalCacheEncKey === undefined) delete process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
        else process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = originalCacheEncKey;
    });

    beforeEach(() => {
        delete process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT;
        process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = TEST_CACHE_ENC_KEY;
        capturedLogs = [];
        billingSeenTenantIds = [];

        stores = {
            shortUrls: new Map([
                ['acHA1Q', {
                    short_code: 'acHA1Q',
                    original_url: '/chatbot?name=Ana&url=https%3A%2F%2Floja-a.exemplo&wlId=acHA1Q',
                    robot_name: 'Consultora Ana',
                    sales_url: 'https://loja-a.exemplo',
                    instructions: 'Atendimento consultivo Alpha',
                    api_key: FAKE_KEY_A,
                    tenant_uuid: 'tenant-a-uuid',
                    status: 'active',
                    access_count: 0
                }],
                // Link legado criado antes da correção P0 (continha apiKey na original_url)
                ['oldLnK', {
                    short_code: 'oldLnK',
                    original_url: `/chatbot?name=Legacy&url=https%3A%2F%2Flegacy-a.exemplo&apiKey=${FAKE_KEY_A}`,
                    robot_name: 'Bot Legado',
                    sales_url: 'https://legacy-a.exemplo',
                    instructions: 'Legado preservado',
                    api_key: FAKE_KEY_A,
                    tenant_uuid: 'tenant-a-uuid',
                    status: 'active',
                    access_count: 5
                }],
                ['bEtA02', {
                    short_code: 'bEtA02',
                    original_url: '/chatbot?name=Beto&wlId=bEtA02',
                    robot_name: 'Vendedor Beto',
                    sales_url: 'https://loja-b.exemplo',
                    instructions: 'Atendimento Beta',
                    api_key: FAKE_KEY_B,
                    tenant_uuid: 'tenant-b-uuid',
                    status: 'active',
                    access_count: 0
                }],
                ['sUsP03', {
                    short_code: 'sUsP03',
                    original_url: '/chatbot?name=Susp&wlId=sUsP03',
                    robot_name: 'Bot Suspenso',
                    sales_url: 'https://susp.exemplo',
                    api_key: FAKE_KEY_SUSPENDED,
                    tenant_uuid: 'tenant-susp-uuid',
                    status: 'active',
                    access_count: 0
                }]
            ]),
            cache: new Map(),
            leads: new Map([
                ['lead-b-999', { id: 'lead-b-999', tenant_uuid: 'tenant-b-uuid', nome: 'Lead Beta' }]
            ]),
            conversations: [],
            conversions: [],
            whitelabel: {
                [FAKE_KEY_A]: {
                    success: true,
                    settings: {
                        primaryColor: '#112233',
                        secondaryColor: '#445566',
                        companyName: 'Alpha Store',
                        logoUrl: 'https://loja-a.exemplo/logo.png',
                        welcomeMessage: 'Bem-vindo à Alpha!'
                    }
                }
            }
        };

        let cacheDown = false;
        const cacheClient = {
            setEx: async (k, ttlSeconds, v) => {
                if (cacheDown) throw new Error('Redis down');
                stores.cache.set(k, v);
                stores.cacheTtls = stores.cacheTtls || new Map();
                stores.cacheTtls.set(k, ttlSeconds);
                return 'OK';
            },
            get: async (k) => {
                if (cacheDown) throw new Error('Redis down');
                return stores.cache.get(k) || null;
            },
            del: async (k) => {
                if (cacheDown) throw new Error('Redis down');
                const existed = stores.cache.delete(k);
                return existed ? 1 : 0;
            }
        };
        const getCacheClient = () => (cacheDown ? null : cacheClient);
        stores._setCacheDown = (flag) => { cacheDown = flag; };
        stores._cacheClient = cacheClient;

        const CacheManager = {
            get: async (k) => stores.cache.get(k) || null,
            set: async (k, v) => { stores.cache.set(k, v); return true; },
            del: async (k) => { stores.cache.delete(k); return true; }
        };

        const DatabaseHelpers = {
            getShortUrl: async (code) => stores.shortUrls.get(code) || null,
            createShortUrl: async (data) => {
                const record = {
                    short_code: data.shortCode,
                    original_url: data.originalUrl,
                    robot_name: data.robotName,
                    sales_url: data.salesUrl,
                    instructions: data.instructions,
                    api_key: data.apiKey,
                    tenant_uuid: data.tenantUuid || 'tenant-a-uuid',
                    status: 'active',
                    access_count: 0
                };
                stores.shortUrls.set(data.shortCode, record);
                return record;
            },
            incrementShortUrlAccess: async (code) => {
                const row = stores.shortUrls.get(code);
                if (row) row.access_count += 1;
            }
        };

        const { generateFullChatbotHTML, requireApiKey } = loadServerHelpers(mockValidateApiKey);

        app = express();
        app.use(express.json());

        // Simula sessao isolada no teste sem depender de Redis externo
        app.use((req, res, next) => {
            const testSessionKey = req.headers['x-test-session-key'];
            const testSessionTenantId = req.headers['x-test-session-tenant'];
            req.session = testSessionKey
                ? { validatedApiKey: testSessionKey, tenantId: testSessionTenantId }
                : {};
            next();
        });

        // Middleware público real P0 antes do requireApiKey
        app.use(createPublicAssistantMiddleware({
            featureFlags,
            CacheManager,
            getCacheClient,
            DatabaseHelpers,
            ShortUrlGenerator,
            validateApiKey: mockValidateApiKey,
            schedulingManager
        }));

        app.use(requireApiKey);

        // Simulação de billingEnforcement registrando a credencial de billing e o tenant canônico
        function mockBillingMiddleware(req, res, next) {
            billingSeenTenantIds.push(req.billingApiKey || req.tenantId);
            next();
        }

        app.post('/api/create-short-url', async (req, res) => {
            const apiKey = req.session?.validatedApiKey || req.body?.apiKey;
            if (!apiKey) return res.status(400).json({ success: false, error: 'apiKey obrigatória' });
            const val = await mockValidateApiKey(apiKey);
            if (!val.success) return res.status(401).json({ success: false, error: 'Chave inválida' });

            const { robotName, salesUrl, instructions } = req.body;
            const shortCode = await ShortUrlGenerator.generateUnique(async (c) => stores.shortUrls.has(c));
            const longParams = new URLSearchParams();
            if (robotName) longParams.append('name', robotName);
            if (salesUrl) longParams.append('url', salesUrl);
            if (instructions) longParams.append('instructions', instructions);
            longParams.append('wlId', shortCode);
            const longUrl = `/chatbot?${longParams.toString()}`;

            await DatabaseHelpers.createShortUrl({
                shortCode,
                originalUrl: longUrl,
                robotName,
                salesUrl,
                instructions,
                apiKey,
                tenantUuid: val.tenant.id
            });

            const encShort = encryptShortUrlCacheRecord(shortCode, {
                short_code: shortCode,
                api_key: apiKey,
                long_url: longUrl,
                robot_name: robotName,
                sales_url: salesUrl,
                instructions: instructions || '',
                status: 'active'
            });
            if (encShort.ok) {
                await CacheManager.set(`short_url:${shortCode}`, encShort.serialized, 3600);
            }

            capturedLogs.push(`✅ Short URL criado: /l/${shortCode} para tenant ${maskApiKey(apiKey)}`);
            return res.json({
                success: true,
                shortCode,
                shortUrl: `https://linkmagico.app.br/l/${shortCode}`,
                longUrl: `https://linkmagico.app.br${longUrl}`,
                calendarHash: schedulingManager.generatePublicHash(apiKey)
            });
        });

        app.get('/l/:shortCode', async (req, res) => {
            const flagEnabled = process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT !== 'false'
                && featureFlags.isEnabled('FEATURE_PUBLIC_ASSISTANT_CONTEXT') !== false;
            if (!flagEnabled) {
                return res.status(503).send('Link temporariamente indisponível');
            }

            const { shortCode } = req.params;
            const ctx = await resolvePublicAssistantContext(shortCode, {
                CacheManager,
                getCacheClient,
                DatabaseHelpers,
                ShortUrlGenerator,
                validateApiKey: mockValidateApiKey,
                schedulingManager
            });
            if (!ctx.valid) {
                return res.status(ctx.status || 404).send(ctx.error);
            }

            await DatabaseHelpers.incrementShortUrlAccess(shortCode);

            const params = new URLSearchParams();
            params.append('name', ctx.robotName || 'Assistente IA');
            if (ctx.salesUrl) params.append('url', ctx.salesUrl);
            if (ctx.instructions) params.append('instructions', ctx.instructions);
            params.append('wlId', shortCode);

            const redirectUrl = `/chatbot?${params.toString()}`;
            capturedLogs.push(`🔗 Redirect 302 ${shortCode} -> ${redactSecretsFromUrl(redirectUrl)} tenant=${maskApiKey(ctx._internalApiKey)}`);
            return res.redirect(302, redirectUrl);
        });

        app.get('/chat.html', async (req, res) => {
            try {
                const wlId = typeof req.query.wlId === 'string' ? req.query.wlId.trim() : '';
                const rawAuthKey = req.session?.validatedApiKey || req.query.apiKey || null;
                let publicShortCode = '';
                let publicChatToken = '';
                let calHash = '';
                let robotName = req.query.name || 'Assistente IA';
                let url = req.query.url || '';
                let instructions = req.query.instructions || '';
                let serverApiKey = null;

                if (wlId) {
                    const ctx = await resolvePublicAssistantContext(wlId, {
                        CacheManager,
                        DatabaseHelpers,
                        ShortUrlGenerator,
                        validateApiKey: mockValidateApiKey,
                        schedulingManager
                    });
                    if (!ctx.valid) return res.status(ctx.status || 404).send(ctx.error);
                    publicShortCode = wlId;
                    calHash = ctx.calendarHash || '';
                    robotName = ctx.robotName || robotName;
                    url = ctx.salesUrl || url;
                    instructions = ctx.instructions || instructions;
                    serverApiKey = ctx._internalApiKey;
                } else if (rawAuthKey) {
                    const val = await mockValidateApiKey(rawAuthKey);
                    if (val.success) {
                        const tokenRes = await issuePublicChatToken(
                            { tenantId: val.tenant.id, apiKey: rawAuthKey },
                            { CacheManager, getCacheClient }
                        );
                        if (!tokenRes.issued || !tokenRes.token) {
                            return res.status(503).send('Serviço temporariamente indisponível para sessão pública');
                        }
                        serverApiKey = rawAuthKey;
                        publicChatToken = tokenRes.token;
                        calHash = schedulingManager.generatePublicHash(rawAuthKey);
                    }
                }

                const wl = (serverApiKey && stores.whitelabel[serverApiKey]?.settings) || {};
                const html = generateFullChatbotHTML(
                    { url, title: robotName },
                    robotName,
                    instructions,
                    '',
                    wl,
                    { shortCode: publicShortCode, publicChatToken, calHash }
                );
                return res.status(200).type('html').send(html);
            } catch (err) {
                return res.status(500).send(err.message);
            }
        });

        app.get('/chatbot', async (req, res) => {
            try {
                const wlId = typeof req.query.wlId === 'string' ? req.query.wlId.trim() : '';
                const rawAuthKey = req.session?.validatedApiKey || req.query.apiKey || null;
                let publicShortCode = '';
                let publicChatToken = '';
                let calHash = '';
                let robotName = req.query.name || 'Assistente IA';
                let url = req.query.url || '';
                let instructions = req.query.instructions || '';
                let serverApiKey = null;

                if (wlId) {
                    const ctx = await resolvePublicAssistantContext(wlId, {
                        CacheManager,
                        DatabaseHelpers,
                        ShortUrlGenerator,
                        validateApiKey: mockValidateApiKey,
                        schedulingManager
                    });
                    if (!ctx.valid) return res.status(ctx.status || 404).send(ctx.error);
                    publicShortCode = wlId;
                    calHash = ctx.calendarHash || '';
                    robotName = ctx.robotName || robotName;
                    url = ctx.salesUrl || url;
                    instructions = ctx.instructions || instructions;
                    serverApiKey = ctx._internalApiKey;
                } else if (rawAuthKey) {
                    const val = await mockValidateApiKey(rawAuthKey);
                    if (val.success) {
                        const tokenRes = await issuePublicChatToken(
                            { tenantId: val.tenant.id, apiKey: rawAuthKey },
                            { CacheManager, getCacheClient }
                        );
                        if (!tokenRes.issued || !tokenRes.token) {
                            return res.status(503).send('Serviço temporariamente indisponível para sessão pública');
                        }
                        serverApiKey = rawAuthKey;
                        publicChatToken = tokenRes.token;
                        calHash = schedulingManager.generatePublicHash(rawAuthKey);
                    }
                }

                const wl = (serverApiKey && stores.whitelabel[serverApiKey]?.settings) || {};
                const html = generateFullChatbotHTML(
                    { url, title: robotName },
                    robotName,
                    instructions,
                    '',
                    wl,
                    { shortCode: publicShortCode, publicChatToken, calHash }
                );
                return res.status(200).type('html').send(html);
            } catch (err) {
                return res.status(500).send(err.message);
            }
        });

        app.post('/api/process-chat-inteligente', mockBillingMiddleware, (req, res) => {
            const ctx = req._publicAssistantContext;
            const resolvedRobot = req.body.robotName || ctx?.robotName || 'Assistente IA';
            return res.json({
                success: true,
                response: `Olá! Sou ${resolvedRobot}.`,
                tenantId: req.cliente.id,
                calendarHash: ctx?.calendarHash || schedulingManager.generatePublicHash(req.tenantId)
            });
        });

        app.post('/api/chat-universal', mockBillingMiddleware, (req, res) => {
            return res.json({
                success: true,
                response: 'Resposta universal OK',
                tenantId: req.cliente.id
            });
        });

        app.post('/api/capture-lead', async (req, res) => {
            const publicCtx = req._publicAssistantContext;
            let tenantUuid = publicCtx?.tenantId || req.cliente?.id || null;
            if (!tenantUuid && req.body.apiKey) {
                const val = await mockValidateApiKey(req.body.apiKey);
                if (val.success) tenantUuid = val.tenant.id;
            }
            if (!tenantUuid) {
                return res.status(401).json({ success: false, error: 'Não autorizado' });
            }

            const sanitizedUrlOrigem = redactSecretsFromUrl(req.body.url_origem || '');
            const id = `lead-${stores.leads.size + 1}`;
            const lead = {
                id,
                tenant_uuid: tenantUuid,
                nome: req.body.nome,
                email: req.body.email,
                url_origem: sanitizedUrlOrigem
            };
            stores.leads.set(id, lead);
            return res.json({ success: true, lead: { id: lead.id, nome: lead.nome } });
        });

        app.post('/api/link-conversation', async (req, res) => {
            const publicCtx = req._publicAssistantContext;
            const tenantUuid = publicCtx?.tenantId || req.cliente?.id || null;
            if (!tenantUuid) return res.status(401).json({ success: false, error: 'Não autorizado' });

            const lead = stores.leads.get(req.body.leadId);
            if (!lead || lead.tenant_uuid !== tenantUuid) {
                return res.status(403).json({ success: false, error: 'Lead não pertence ao tenant' });
            }
            stores.conversations.push({ leadId: lead.id, tenantUuid, conversationId: req.body.conversationId });
            return res.json({ success: true });
        });

        app.post('/api/track-conversion', (req, res) => {
            const tenantUuid = req._publicAssistantContext?.tenantId || req.cliente?.id;
            if (!tenantUuid) return res.status(401).json({ success: false, error: 'Não autorizado' });
            stores.conversions.push({
                tenantUuid,
                type: req.body.type,
                url: redactSecretsFromUrl(req.body.url || '')
            });
            return res.json({ success: true });
        });

        app.get('/api/whitelabel-public/:chatbotId', async (req, res) => {
            const { chatbotId } = req.params;
            let result = stores.whitelabel[chatbotId] || null;
            let calHash = null;
            if (!/^LMV7-|^lm_live_/i.test(chatbotId)) {
                const ctx = await resolvePublicAssistantContext(chatbotId, {
                    CacheManager,
                    DatabaseHelpers,
                    ShortUrlGenerator,
                    validateApiKey: mockValidateApiKey,
                    schedulingManager
                });
                if (ctx.valid && ctx._internalApiKey) {
                    result = stores.whitelabel[ctx._internalApiKey] || result;
                    calHash = ctx.calendarHash;
                }
            }
            return res.json({
                success: true,
                config: {
                    primaryColor: result?.settings?.primaryColor || '#3b82f6',
                    companyName: result?.settings?.companyName || null,
                    calendarHash: calHash
                }
            });
        });

        // Rotas administrativas/autenticadas que JAMAIS podem aceitar identificador público
        app.post('/validate-api-key', async (req, res) => {
            const candidate = req.body.apiKey || req.headers['x-api-key'] || '';
            const val = await mockValidateApiKey(candidate);
            if (!val.success) return res.status(401).json({ success: false, error: 'API Key inválida' });
            return res.json({ success: true });
        });

        app.get('/app', (req, res) => {
            if (!req.session?.validatedApiKey) return res.redirect('/login.html');
            return res.status(200).send('Dashboard OK');
        });

        app.get('/admin/leads', (req, res) => {
            if (!req.cliente) return res.status(401).json({ success: false });
            return res.json({ success: true, leads: [] });
        });

        app.get('/api/assistants', (req, res) => {
            if (!req.cliente) return res.status(401).json({ success: false });
            return res.json({ success: true, assistants: [] });
        });

        app.delete('/api/assistants/:id', (req, res) => {
            if (!req.cliente) return res.status(401).json({ success: false });
            return res.json({ success: true });
        });

        app.post('/api/billing/create-checkout', (req, res) => {
            if (!req.cliente) return res.status(401).json({ success: false });
            return res.json({ success: true });
        });

        app.get('/api/availability', (req, res) => {
            if (!req.cliente) return res.status(401).json({ success: false });
            return res.json({ success: true });
        });

        app.get('/api/session/me', (req, res) => {
            if (!req.session?.validatedApiKey) return res.status(401).json({ success: false });
            return res.json({ success: true, apiKey: req.session.validatedApiKey });
        });
    });

    test('Fluxo completo: criação do short link -> HTTP 302 sem apiKey -> /chatbot HTML limpo -> chat -> lead -> conversão -> whitelabel', async () => {
        // 1. Criar short link autenticado
        const createRes = await request(app)
            .post('/api/create-short-url')
            .set('x-test-session-key', FAKE_KEY_A)
            .set('x-test-session-tenant', 'tenant-a-uuid')
            .send({
                robotName: 'Consultora P0',
                salesUrl: 'https://loja-a.exemplo/oferta',
                instructions: 'Sempre ajudar o cliente'
            })
            .expect(200);

        expect(createRes.body.success).toBe(true);
        expect(createRes.body.shortCode).toMatch(/^[0-9a-zA-Z]{6}$/);
        expect(createRes.body.longUrl).toContain(`wlId=${createRes.body.shortCode}`);
        expect(createRes.body.longUrl).not.toContain(FAKE_KEY_A);
        expect(createRes.body.longUrl).not.toContain('apiKey');
        expect(createRes.body.calendarHash).toMatch(/^[a-f0-9]{16}$/);

        const code = createRes.body.shortCode;

        // 2. Redirecionamento público /l/:shortCode -> 302 SEM apiKey na Location
        const redirRes = await request(app)
            .get(`/l/${code}`)
            .expect(302);

        expect(redirRes.headers.location).toContain(`wlId=${code}`);
        expect(redirRes.headers.location).not.toContain('apiKey');
        expect(redirRes.headers.location).not.toContain(FAKE_KEY_A);

        // 3. Carregar página pública /chatbot via wlId -> HTML real de server.js SEM apiKey
        const pageRes = await request(app)
            .get(redirRes.headers.location)
            .expect(200);

        expect(pageRes.text).toContain(`const publicShortCode = "${code}";`);
        expect(pageRes.text).toContain('const currentApiKey = "";');
        expect(pageRes.text).toContain(`let cachedCalendarHash = "${createRes.body.calendarHash}";`);
        expect(pageRes.text).toContain('history.replaceState');
        expect(pageRes.text).not.toContain(FAKE_KEY_A);
        expect(pageRes.text).not.toContain('/api/availability?apiKey=');

        // 4. Processar mensagem usando APENAS shortCode (sem apiKey) + verificar req.tenantId em billing
        const chatRes = await request(app)
            .post('/api/process-chat-inteligente')
            .send({
                message: 'Qual o valor?',
                conversationId: 'conv-p0-001',
                shortCode: code
            })
            .expect(200);

        expect(chatRes.body.success).toBe(true);
        expect(chatRes.body.tenantId).toBe('tenant-a-uuid');
        expect(chatRes.body.calendarHash).toBe(createRes.body.calendarHash);
        expect(JSON.stringify(chatRes.body)).not.toContain(FAKE_KEY_A);
        expect(billingSeenTenantIds).toContain(FAKE_KEY_A);

        // 5. Chat universal usando shortCode
        const univRes = await request(app)
            .post('/api/chat-universal')
            .send({ message: 'Oi', wlId: code })
            .expect(200);
        expect(univRes.body.tenantId).toBe('tenant-a-uuid');

        // 6. Captura de lead com url_origem suja -> apiKey redacionada antes de salvar
        const leadRes = await request(app)
            .post('/api/capture-lead')
            .send({
                nome: 'Maria Visitante',
                email: 'maria@exemplo.com',
                shortCode: code,
                url_origem: `https://linkmagico.app.br/chatbot?name=Ana&apiKey=${FAKE_KEY_A}`
            })
            .expect(200);

        expect(leadRes.body.success).toBe(true);
        const savedLead = stores.leads.get(leadRes.body.lead.id);
        expect(savedLead.tenant_uuid).toBe('tenant-a-uuid');
        expect(savedLead.url_origem).not.toContain(FAKE_KEY_A);
        expect(savedLead.url_origem).toContain('apiKey=[REDACTED]');

        // 7. Link de conversa com lead do mesmo tenant funciona; lead do tenant B é rejeitado (403)
        await request(app)
            .post('/api/link-conversation')
            .send({
                shortCode: code,
                leadId: savedLead.id,
                conversationId: 'conv-p0-001',
                messages: [{ role: 'user', content: 'Oi' }]
            })
            .expect(200);

        await request(app)
            .post('/api/link-conversation')
            .send({
                shortCode: code,
                leadId: 'lead-b-999', // Tenant B!
                conversationId: 'conv-cross',
                messages: [{ role: 'user', content: 'Invasao' }]
            })
            .expect(403);

        // 8. Track conversion via shortCode com redação de URL
        await request(app)
            .post('/api/track-conversion')
            .send({
                shortCode: code,
                type: 'checkout_click',
                url: `https://linkmagico.app.br/chatbot?apiKey=${FAKE_KEY_A}`,
                leadId: savedLead.id
            })
            .expect(200);

        expect(stores.conversions[0].tenantUuid).toBe('tenant-a-uuid');
        expect(stores.conversions[0].url).not.toContain(FAKE_KEY_A);

        // 9. Whitelabel público via shortCode resolve tenant sem apiKey
        const wlRes = await request(app)
            .get(`/api/whitelabel-public/${code}`)
            .expect(200);

        expect(wlRes.body.config.companyName).toBe('Alpha Store');
        expect(wlRes.body.config.primaryColor).toBe('#112233');
        expect(wlRes.body.config.calendarHash).toBe(createRes.body.calendarHash);
        expect(JSON.stringify(wlRes.body)).not.toContain(FAKE_KEY_A);

        // 10. Logs capturados nunca contêm chave em texto claro
        for (const entry of capturedLogs) {
            expect(entry).not.toContain(FAKE_KEY_A);
        }
    });

    test('Compatibilidade retroativa: link curto antigo redireciona SEM apiKey e fallback /chatbot?apiKey= ou /chat.html usa pct_ opaco sem segredos', async () => {
        // Short link antigo (oldLnK tinha ?apiKey=FAKE_KEY_A na coluna original_url do DB)
        const oldRedir = await request(app)
            .get('/l/oldLnK')
            .expect(302);

        expect(oldRedir.headers.location).toContain('wlId=oldLnK');
        expect(oldRedir.headers.location).not.toContain(FAKE_KEY_A);
        expect(oldRedir.headers.location).not.toContain('apiKey');

        // Visita direta legada /chatbot?apiKey=FAKE_KEY_A não deve vazar a chave nem tenantId no HTML nem no pct_
        const legacyHtmlRes = await request(app)
            .get(`/chatbot?name=Legado&apiKey=${FAKE_KEY_A}`)
            .expect(200);

        expect(legacyHtmlRes.text).not.toContain(FAKE_KEY_A);
        expect(legacyHtmlRes.text).not.toContain('tenant-a-uuid');
        expect(legacyHtmlRes.text).toContain('const currentApiKey = "";');
        const tokenMatch = legacyHtmlRes.text.match(/const publicChatToken = "(pct_[^"]+)";/);
        expect(tokenMatch).toBeTruthy();

        const opaqueToken = tokenMatch[1];
        expect(opaqueToken).toMatch(/^pct_[A-Za-z0-9_-]{32,128}$/);
        expect(opaqueToken).not.toContain('.');
        const decodedTokenBody = Buffer.from(opaqueToken.slice(4), 'base64url').toString('utf8');
        expect(decodedTokenBody).not.toContain(FAKE_KEY_A);
        expect(decodedTokenBody).not.toContain('tenant-a-uuid');

        // Preview /chat.html com sessão autenticada (fallback sem wlId) também usa token opaco sem expor apiKey
        const previewRes = await request(app)
            .get('/chat.html?name=PreviewSessao')
            .set('x-test-session-key', FAKE_KEY_A)
            .set('x-test-session-tenant', 'tenant-a-uuid')
            .expect(200);
        expect(previewRes.text).not.toContain(FAKE_KEY_A);
        expect(previewRes.text).toMatch(/const publicChatToken = "pct_[A-Za-z0-9_-]{32,128}";/);

        // Fluxo público nas rotas de visitante com pct_ opaco funciona mantendo isolamento
        const chatViaToken = await request(app)
            .post('/api/process-chat-inteligente')
            .send({ message: 'Teste legado token', publicChatToken: opaqueToken })
            .expect(200);
        expect(chatViaToken.body.tenantId).toBe('tenant-a-uuid');

        await request(app)
            .post('/api/chat-universal')
            .send({ message: 'Universal via pct', publicChatToken: opaqueToken })
            .expect(200);

        const leadViaToken = await request(app)
            .post('/api/capture-lead')
            .send({ nome: 'Lead Token', email: 'tok@exemplo.com', publicChatToken: opaqueToken })
            .expect(200);
        expect(stores.leads.get(leadViaToken.body.lead.id).tenant_uuid).toBe('tenant-a-uuid');

        await request(app)
            .post('/api/link-conversation')
            .send({
                publicChatToken: opaqueToken,
                leadId: leadViaToken.body.lead.id,
                conversationId: 'conv-pct-1',
                messages: [{ role: 'user', content: 'Oi' }]
            })
            .expect(200);

        // Conflito cross-tenant: pct_ do Tenant A com shortCode do Tenant B -> 403
        await request(app)
            .post('/api/process-chat-inteligente')
            .send({ message: 'Cross', publicChatToken: opaqueToken, shortCode: 'bEtA02' })
            .expect(403);

        // Formato antigo (pct_<b64>.<sig>) é rejeitado (401)
        const legacyPayload = Buffer.from(JSON.stringify({ tid: 'tenant-a-uuid', k: FAKE_KEY_A, scope: 'public_chat_only', exp: Date.now() + 60000 })).toString('base64url');
        await request(app)
            .post('/api/process-chat-inteligente')
            .send({ message: 'Formato antigo', publicChatToken: `pct_${legacyPayload}.fakesig` })
            .expect(401);

        // Revogação imediata invalida o token opaco em requisições seguintes
        const revRes = await revokePublicChatToken(opaqueToken, { cacheClient: stores._cacheClient });
        expect(revRes.revoked).toBe(true);
        await request(app)
            .post('/api/process-chat-inteligente')
            .send({ message: 'Após revogação', publicChatToken: opaqueToken })
            .expect(401);

        // Falha de cache falha fechado (503) sem retornar apiKey nem token inseguro, preservando fluxo com wlId
        stores._setCacheDown(true);
        const downLegacy = await request(app).get(`/chatbot?name=Legado&apiKey=${FAKE_KEY_A}`).expect(503);
        expect(downLegacy.text).not.toContain(FAKE_KEY_A);
        expect(downLegacy.text).not.toContain('pct_');

        const downPreview = await request(app)
            .get('/chat.html?name=PreviewSessao')
            .set('x-test-session-key', FAKE_KEY_A)
            .set('x-test-session-tenant', 'tenant-a-uuid')
            .expect(503);
        expect(downPreview.text).not.toContain(FAKE_KEY_A);

        const wlFlowStillOk = await request(app).get('/chatbot?wlId=acHA1Q').expect(200);
        expect(wlFlowStillOk.text).toContain('const publicShortCode = "acHA1Q";');
        expect(wlFlowStillOk.text).not.toContain(FAKE_KEY_A);
    });

    test('Fail-closed: short link inexistente (404), tenant suspenso (403) e feature flag desabilitada (503) nunca vazam apiKey', async () => {
        await request(app).get('/l/zzzzz9').expect(404);
        const suspRes = await request(app).get('/l/sUsP03').expect(403);
        expect(suspRes.text).not.toContain(FAKE_KEY_SUSPENDED);

        process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT = 'false';
        const rollbackRedirect = await request(app).get('/l/acHA1Q').expect(503);
        expect(rollbackRedirect.text).not.toContain(FAKE_KEY_A);

        const rollbackChat = await request(app)
            .post('/api/process-chat-inteligente')
            .send({ message: 'Oi', shortCode: 'acHA1Q' })
            .expect(503);
        expect(JSON.stringify(rollbackChat.body)).not.toContain(FAKE_KEY_A);
    });

    test('Segurança negativa: shortCode / wlId / publicChatToken / widgetToken NUNCA autenticam rotas privadas ou sessão', async () => {
        const { token: publicToken } = await issuePublicChatToken(
            { tenantId: 'tenant-a-uuid', apiKey: FAKE_KEY_A },
            { cacheClient: stores._cacheClient }
        );
        expect(publicToken).toMatch(/^pct_[A-Za-z0-9_-]{32,128}$/);

        await request(app).post('/validate-api-key').send({ apiKey: 'acHA1Q', shortCode: 'acHA1Q' }).expect((r) => {
            expect([302, 401]).toContain(r.status);
        });
        await request(app).post('/validate-api-key').send({ apiKey: publicToken }).expect((r) => {
            expect([302, 401]).toContain(r.status);
        });

        const appRes = await request(app).get(`/app?wlId=acHA1Q&shortCode=acHA1Q&publicChatToken=${encodeURIComponent(publicToken)}`).expect(302);
        expect(appRes.headers.location).toBe('/');

        for (const call of [
            request(app).get('/admin/leads').set('X-API-Key', 'acHA1Q'),
            request(app).get('/admin/leads').set('X-API-Key', publicToken),
            request(app).get('/api/assistants?shortCode=acHA1Q'),
            request(app).get('/api/assistants').send({ publicChatToken: publicToken }),
            request(app).delete('/api/assistants/123').send({ shortCode: 'acHA1Q', publicChatToken: publicToken }),
            request(app).post('/api/billing/create-checkout').send({ shortCode: 'acHA1Q', publicChatToken: publicToken }),
            request(app).get('/api/availability?wlId=acHA1Q'),
            request(app).get(`/api/session/me?shortCode=acHA1Q&publicChatToken=${encodeURIComponent(publicToken)}`)
        ]) {
            const res = await call;
            expect([302, 401, 403]).toContain(res.status);
            expect(res.body?.success).not.toBe(true);
            expect(res.body?.apiKey).toBeUndefined();
        }
    });

    test('requireApiKey real propaga tenantId canônico e billingApiKey separado', async () => {
        const { requireApiKey } = loadServerHelpers(mockValidateApiKey);

        const directReq = {
            method: 'POST',
            path: '/api/test',
            headers: { 'x-api-key': FAKE_KEY_A },
            query: {},
            body: {},
            session: {}
        };
        let directNext = false;
        await requireApiKey(directReq, {}, () => { directNext = true; });
        expect(directNext).toBe(true);
        expect(directReq.tenantId).toBe('tenant-a-uuid');
        expect(directReq.billingApiKey).toBe(FAKE_KEY_A);
        expect(directReq.session.validatedApiKey).toBe(FAKE_KEY_A);

        const sessionReq = {
            method: 'GET',
            path: '/api/test',
            headers: {},
            query: {},
            body: {},
            session: { validatedApiKey: FAKE_KEY_A, tenantId: 'tenant-a-uuid' }
        };
        let sessionNext = false;
        await requireApiKey(sessionReq, {}, () => { sessionNext = true; });
        expect(sessionNext).toBe(true);
        expect(sessionReq.tenantId).toBe('tenant-a-uuid');
        expect(sessionReq.billingApiKey).toBe(FAKE_KEY_A);
    });
});

describe('Kill-Switch FEATURE_PUBLIC_ASSISTANT_CONTEXT na rota real GET /chat.html de server.js', () => {
    const originalFlag = process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT;
    const originalCacheEncKey = process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
    const TEST_CACHE_ENC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    function loadRealChatHtmlApp(overrides = {}) {
        const serverSrc = fs.readFileSync(path.join(__dirname, '../../../server.js'), 'utf8');
        const htmlHelpersSrc = sliceBetween(serverSrc, 'function escapeHtml(', '\nconst logger = winston.createLogger') + sliceBetween(serverSrc, 'function escapeForJS(', '\nfunction generateChatbotHTML(');
        const chatHtmlRouteSrc = sliceBetween(serverSrc, 'app.get("/chat.html", async (req, res) => {', '// ROTA CHATBOT COMPLETA');

        const routeApp = express();
        routeApp.use((req, _res, next) => {
            const testSessionKey = req.headers['x-test-session-key'];
            req.session = testSessionKey ? { validatedApiKey: testSessionKey } : {};
            next();
        });

        const resolveSpy = jest.fn(resolvePublicAssistantContext);
        const issueTokenSpy = jest.fn(issuePublicChatToken);
        const wlGetConfigSpy = jest.fn(async () => ({ success: true, isDefault: true, settings: null }));
        const extractPageDataSpy = jest.fn(async (targetUrl) => ({ url: targetUrl, title: 'Página Teste' }));

        const sandbox = {
            app: routeApp,
            resolvePublicAssistantContext: resolveSpy,
            issuePublicChatToken: issueTokenSpy,
            CacheManager: overrides.CacheManager,
            getCacheClient: overrides.getCacheClient,
            DatabaseHelpers: overrides.DatabaseHelpers,
            ShortUrlGenerator,
            validateApiKey: overrides.validateApiKey,
            schedulingManager: overrides.schedulingManager,
            whitelabelManager: { getConfig: wlGetConfigSpy },
            extractPageData: extractPageDataSpy,
            featureFlags,
            maskApiKey,
            logger: { info: () => {}, warn: () => {}, error: () => {} },
            gerarBotoesFixos: () => '',
            _chatFirstEnabled: true,
            process: { env: process.env },
            console,
            JSON,
            String,
            encodeURIComponent
        };

        vm.createContext(sandbox);
        vm.runInContext(`${htmlHelpersSrc}\n${chatHtmlRouteSrc}`, sandbox);

        return { routeApp, resolveSpy, issueTokenSpy, wlGetConfigSpy, extractPageDataSpy };
    }

    function createIsolatedEnv() {
        const cacheEntries = new Map();
        const fakeClient = {
            async get(k) { return cacheEntries.has(k) ? cacheEntries.get(k) : null; },
            async setEx(k, _ttl, v) { cacheEntries.set(k, v); return 'OK'; },
            async set(k, v) { cacheEntries.set(k, v); return 'OK'; },
            async del(k) { return cacheEntries.delete(k) ? 1 : 0; },
            async ttl(k) { return cacheEntries.has(k) ? 3600 : -2; }
        };
        const CacheManager = {
            get: (k) => fakeClient.get(k),
            set: (k, v, ttl) => fakeClient.setEx(k, ttl, v),
            del: (k) => fakeClient.del(k)
        };
        const shortUrls = new Map([
            ['acHA1Q', {
                short_code: 'acHA1Q',
                long_url: '/chatbot?name=Ana&wlId=acHA1Q',
                robot_name: 'Consultora Ana',
                sales_url: 'https://loja-a.exemplo',
                instructions: 'Atendimento consultivo Alpha',
                api_key: FAKE_KEY_A,
                tenant_uuid: 'tenant-a-uuid',
                status: 'active'
            }]
        ]);
        const DatabaseHelpers = {
            getShortUrl: async (code) => shortUrls.get(code) || null
        };
        const validateApiKey = async (key) => {
            if (key === FAKE_KEY_A) {
                return {
                    success: true,
                    tenant: { id: 'tenant-a-uuid', name: 'Tenant Alpha', status: 'active', plan: 'pro', apiKey: FAKE_KEY_A }
                };
            }
            return { success: false, reasonCode: 'INVALID_KEY', error: 'API Key inválida' };
        };
        const schedulingManager = {
            generatePublicHash: (key) => crypto.createHash('sha256').update(`calendar_${key}`).digest('hex').slice(0, 16)
        };

        return { CacheManager, getCacheClient: () => fakeClient, DatabaseHelpers, validateApiKey, schedulingManager };
    }

    beforeEach(() => {
        delete process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT;
        featureFlags.overrides.delete('FEATURE_PUBLIC_ASSISTANT_CONTEXT');
        process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = TEST_CACHE_ENC_KEY;
    });

    afterEach(() => {
        featureFlags.overrides.delete('FEATURE_PUBLIC_ASSISTANT_CONTEXT');
        if (originalFlag === undefined) delete process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT;
        else process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT = originalFlag;

        if (originalCacheEncKey === undefined) delete process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
        else process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = originalCacheEncKey;
    });

    test('Flag desativada via env: GET /chat.html?wlId=... e ?shortCode=... retornam 503 e NÃO chamam resolvePublicAssistantContext', async () => {
        process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT = 'false';
        const deps = createIsolatedEnv();
        const { routeApp, resolveSpy, issueTokenSpy, wlGetConfigSpy, extractPageDataSpy } = loadRealChatHtmlApp(deps);

        const resWlId = await request(routeApp).get('/chat.html?wlId=acHA1Q').expect(503);
        expect(resWlId.text).toBe('<h1>Serviço temporariamente indisponível</h1>');
        expect(resWlId.text).not.toContain(FAKE_KEY_A);

        const resShortCode = await request(routeApp).get('/chat.html?shortCode=acHA1Q').expect(503);
        expect(resShortCode.text).toBe('<h1>Serviço temporariamente indisponível</h1>');
        expect(resShortCode.text).not.toContain(FAKE_KEY_A);

        expect(resolveSpy).toHaveBeenCalledTimes(0);
        expect(issueTokenSpy).toHaveBeenCalledTimes(0);
        expect(wlGetConfigSpy).toHaveBeenCalledTimes(0);
        expect(extractPageDataSpy).toHaveBeenCalledTimes(0);
    });

    test('Flag desativada via featureFlags.disable: GET /chat.html?wlId=... retorna 503 e NÃO chama resolvePublicAssistantContext', async () => {
        featureFlags.disable('FEATURE_PUBLIC_ASSISTANT_CONTEXT');
        const deps = createIsolatedEnv();
        const { routeApp, resolveSpy, issueTokenSpy } = loadRealChatHtmlApp(deps);

        const res = await request(routeApp).get('/chat.html?wlId=acHA1Q').expect(503);
        expect(res.text).toBe('<h1>Serviço temporariamente indisponível</h1>');
        expect(resolveSpy).toHaveBeenCalledTimes(0);
        expect(issueTokenSpy).toHaveBeenCalledTimes(0);
    });

    test('Flag habilitada: GET /chat.html?wlId=... resolve contexto normalmente e gera HTML sem apiKey', async () => {
        process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT = 'true';
        const deps = createIsolatedEnv();
        const { routeApp, resolveSpy, issueTokenSpy } = loadRealChatHtmlApp(deps);

        const res = await request(routeApp).get('/chat.html?wlId=acHA1Q').expect(200);
        expect(resolveSpy).toHaveBeenCalledTimes(1);
        expect(resolveSpy).toHaveBeenCalledWith('acHA1Q', expect.any(Object));
        expect(issueTokenSpy).toHaveBeenCalledTimes(0);
        expect(res.text).toContain('const publicShortCode = "acHA1Q";');
        expect(res.text).toContain('Consultora Ana');
        expect(res.text).not.toContain(FAKE_KEY_A);
    });

    test('Sem wlId: GET /chat.html preserva comportamento existente com flag habilitada ou desativada', async () => {
        const deps = createIsolatedEnv();

        // Caso anônimo sem wlId e com flag desativada
        process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT = 'false';
        const anonHarness = loadRealChatHtmlApp(deps);
        const anonRes = await request(anonHarness.routeApp).get('/chat.html?name=Visitante').expect(200);
        expect(anonHarness.resolveSpy).toHaveBeenCalledTimes(0);
        expect(anonHarness.issueTokenSpy).toHaveBeenCalledTimes(0);
        expect(anonRes.text).toContain('const publicShortCode = "";');
        expect(anonRes.text).not.toContain(FAKE_KEY_A);

        // Caso autenticado por sessão sem wlId
        delete process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT;
        const sessionHarness = loadRealChatHtmlApp(deps);
        const sessionRes = await request(sessionHarness.routeApp)
            .get('/chat.html?name=PreviewSessao')
            .set('x-test-session-key', FAKE_KEY_A)
            .expect(200);
        expect(sessionHarness.resolveSpy).toHaveBeenCalledTimes(0);
        expect(sessionHarness.issueTokenSpy).toHaveBeenCalledTimes(1);
        expect(sessionRes.text).toMatch(/const publicChatToken = "pct_[A-Za-z0-9_-]{32,128}";/);
        expect(sessionRes.text).not.toContain(FAKE_KEY_A);
    });
});
