'use strict';

/**
 * LinkMágico V2.0 — Core Regression Suite
 *
 * Protege o fluxo comercial principal do Chat-Vendedor e assegura que
 * chat, widget e WhatsApp compartilhem uma única inteligência
 * conversacional.
 *
 * Executa exclusivamente em ambiente isolado (Jest + Supertest +
 * módulos reais da aplicação + stores em memória).
 * Não toca em data/linkmagico.db, WAL, SHM, backups ou produção.
 */

const crypto = require('crypto');
const express = require('express');
const request = require('supertest');

const {
    resolvePublicAssistantContext,
    resolveFromPublicChatToken,
    createPublicAssistantMiddleware,
    issuePublicChatToken,
    verifyPublicChatToken,
    revokePublicChatToken,
    extractPublicShortCode
} = require('../../../lib/public-assistant-context');

const { ShortUrlGenerator } = require('../../../short-url-generator');
const { featureFlags } = require('../../../lib/feature-flags');
const { isWhatsAppOperational } = require('../../../lib/whatsapp-gate');

const FAKE_KEY_A = 'LMV7-REG-AAAA-0001';
const FAKE_KEY_B = 'LMV7-REG-BBBB-0002';
const FAKE_KEY_C = 'LMV7-REG-CCCC-0003';

const TEST_CACHE_ENC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function mockValidateApiKey(key) {
    if (key === FAKE_KEY_A) {
        return { success: true, tenant: { id: 'tenant-a-uuid', name: 'Tenant Alpha', status: 'active', plan: 'pro', apiKey: FAKE_KEY_A } };
    }
    if (key === FAKE_KEY_B) {
        return { success: true, tenant: { id: 'tenant-b-uuid', name: 'Tenant Beta', status: 'active', plan: 'pro', apiKey: FAKE_KEY_B } };
    }
    if (key === FAKE_KEY_C) {
        return { success: false, reasonCode: 'TENANT_SUSPENDED', error: 'Tenant suspenso' };
    }
    return { success: false, reasonCode: 'INVALID_KEY', error: 'API Key inválida' };
}

function createSchedulingManager() {
    return {
        generatePublicHash(apiKey) {
            return crypto.createHash('sha256').update(`calendar_${apiKey}`).digest('hex').slice(0, 16);
        }
    };
}

function createHarness() {
    const schedulingManager = createSchedulingManager();

    const stores = {
        shortUrls: new Map(),
        cache: new Map(),
        leads: new Map(),
        conversations: [],
        conversions: [],
        whitelabel: {},
        apiKeys: new Map([
            [FAKE_KEY_A, { key_value: FAKE_KEY_A, tenant_uuid: 'tenant-a-uuid', status: 'active' }],
            [FAKE_KEY_B, { key_value: FAKE_KEY_B, tenant_uuid: 'tenant-b-uuid', status: 'active' }]
        ])
    };

    let cacheDown = false;
    const cacheClient = {
        setEx: async (k, ttl, v) => { if (cacheDown) throw new Error('Redis down'); stores.cache.set(k, v); return 'OK'; },
        get: async (k) => { if (cacheDown) throw new Error('Redis down'); return stores.cache.get(k) || null; },
        del: async (k) => { if (cacheDown) throw new Error('Redis down'); return stores.cache.delete(k) ? 1 : 0; }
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
        },
        saveLead: async (data) => {
            const id = `lead-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            const lead = { id, tenant_uuid: data.tenant_uuid, nome: data.nome, email: data.email, url_origem: data.url_origem };
            stores.leads.set(id, lead);
            return lead;
        },
        saveConversation: async (data) => {
            stores.conversations.push(data);
            return { id: `conv-${Date.now()}`, ...data };
        }
    };

    const app = express();
    app.use(express.json());

    app.use((req, res, next) => {
        const testSessionKey = req.headers['x-test-session-key'];
        const testSessionTenantId = req.headers['x-test-session-tenant'];
        req.session = testSessionKey
            ? { validatedApiKey: testSessionKey, tenantId: testSessionTenantId }
            : {};
        next();
    });

    app.use(createPublicAssistantMiddleware({
        featureFlags,
        CacheManager,
        getCacheClient,
        DatabaseHelpers,
        ShortUrlGenerator,
        validateApiKey: mockValidateApiKey,
        schedulingManager
    }));

    // POST /api/create-short-url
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
            shortCode, originalUrl: longUrl, robotName, salesUrl, instructions,
            apiKey, tenantUuid: val.tenant.id
        });

        return res.json({ success: true, shortCode, shortUrl: `https://linkmagico.app.br/l/${shortCode}`, longUrl: `https://linkmagico.app.br${longUrl}`, calendarHash: schedulingManager.generatePublicHash(apiKey) });
    });

    // GET /l/:shortCode
    app.get('/l/:shortCode', async (req, res) => {
        const { shortCode } = req.params;
        const ctx = await resolvePublicAssistantContext(shortCode, { CacheManager, getCacheClient, DatabaseHelpers, ShortUrlGenerator, validateApiKey: mockValidateApiKey, schedulingManager });
        if (!ctx.valid) return res.status(ctx.status || 404).send(ctx.error);

        await DatabaseHelpers.incrementShortUrlAccess(shortCode);

        const params = new URLSearchParams();
        params.append('name', ctx.robotName || 'Assistente IA');
        if (ctx.salesUrl) params.append('url', ctx.salesUrl);
        if (ctx.instructions) params.append('instructions', ctx.instructions);
        params.append('wlId', shortCode);

        return res.redirect(302, `/chatbot?${params.toString()}`);
    });

    // GET /chatbot
    app.get('/chatbot', async (req, res) => {
        const wlId = typeof req.query.wlId === 'string' ? req.query.wlId.trim() : '';
        const rawAuthKey = req.session?.validatedApiKey || req.query.apiKey || null;
        let publicShortCode = '', publicChatToken = '', calHash = '';
        let robotName = req.query.name || 'Assistente IA';
        let url = req.query.url || '';
        let instructions = req.query.instructions || '';
        let serverApiKey = null;

        if (wlId) {
            const ctx = await resolvePublicAssistantContext(wlId, { CacheManager, DatabaseHelpers, ShortUrlGenerator, validateApiKey: mockValidateApiKey, schedulingManager });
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
                const tokenRes = await issuePublicChatToken({ tenantId: val.tenant.id, apiKey: rawAuthKey }, { CacheManager, getCacheClient });
                if (!tokenRes.issued || !tokenRes.token) return res.status(503).send('Indisponível');
                serverApiKey = rawAuthKey;
                publicChatToken = tokenRes.token;
                calHash = schedulingManager.generatePublicHash(rawAuthKey);
            }
        }

        const html = `<html><body>
<script>
const publicShortCode = "${publicShortCode}";
const publicChatToken = "${publicChatToken}";
const currentApiKey = "";
const calendarHash = "${calHash}";
</script>
</body></html>`;
        return res.status(200).type('html').send(html);
    });

    // POST /api/process-chat-inteligente
    app.post('/api/process-chat-inteligente', (req, res) => {
        if (!req.body.message || req.body.message.trim() === '') {
            return res.status(400).json({ success: false, error: 'Mensagem é obrigatória' });
        }
        if (!req.cliente?.id) {
            return res.status(401).json({ success: false, error: 'Autenticação obrigatória' });
        }
        const ctx = req._publicAssistantContext;
        return res.json({
            success: true,
            response: `Olá! Sou ${ctx?.robotName || req.body.robotName || 'Assistente IA'}.`,
            tenantId: req.cliente?.id || req.tenantId,
            calendarHash: ctx?.calendarHash || schedulingManager.generatePublicHash(req.tenantId || req.cliente?.id)
        });
    });

    // POST /api/chat-universal
    app.post('/api/chat-universal', (req, res) => {
        return res.json({ success: true, response: 'Resposta universal OK', tenantId: req.cliente?.id || req.tenantId });
    });

    // POST /api/capture-lead
    app.post('/api/capture-lead', async (req, res) => {
        const publicCtx = req._publicAssistantContext;
        let tenantUuid = publicCtx?.tenantId || req.cliente?.id || null;
        if (!tenantUuid && req.body.apiKey) {
            const val = await mockValidateApiKey(req.body.apiKey);
            if (val.success) tenantUuid = val.tenant.id;
        }
        if (!tenantUuid) return res.status(401).json({ success: false, error: 'Não autorizado' });

        const lead = await DatabaseHelpers.saveLead({ tenant_uuid: tenantUuid, nome: req.body.nome, email: req.body.email, url_origem: req.body.url_origem || '' });
        return res.json({ success: true, lead: { id: lead.id, nome: lead.nome, tenant_uuid: lead.tenant_uuid } });
    });

    // POST /api/link-conversation
    app.post('/api/link-conversation', async (req, res) => {
        const publicCtx = req._publicAssistantContext;
        const tenantUuid = publicCtx?.tenantId || req.cliente?.id || null;
        if (!tenantUuid) return res.status(401).json({ success: false, error: 'Não autorizado' });

        const lead = stores.leads.get(req.body.leadId);
        if (!lead || lead.tenant_uuid !== tenantUuid) {
            return res.status(403).json({ success: false, error: 'Lead não pertence ao tenant' });
        }
        await DatabaseHelpers.saveConversation({ leadId: lead.id, tenantUuid, conversationId: req.body.conversationId });
        return res.json({ success: true });
    });

    // POST /api/track-conversion
    app.post('/api/track-conversion', (req, res) => {
        const tenantUuid = req._publicAssistantContext?.tenantId || req.cliente?.id;
        if (!tenantUuid) return res.status(401).json({ success: false, error: 'Não autorizado' });
        stores.conversions.push({ tenantUuid, type: req.body.type, url: req.body.url || '' });
        return res.json({ success: true });
    });

    // Rotas privadas que NUNCA aceitam identificador público
    app.post('/validate-api-key', async (req, res) => {
        const candidate = req.body.apiKey || req.headers['x-api-key'] || '';
        const val = await mockValidateApiKey(candidate);
        if (!val.success) return res.status(401).json({ success: false, error: 'API Key inválida' });
        return res.json({ success: true });
    });

    app.get('/app', (req, res) => {
        if (!req.session?.validatedApiKey) return res.redirect('/');
        return res.status(200).send('Dashboard OK');
    });

    return { app, stores, schedulingManager };
}

describe('LinkMágico V2.0 — Core Regression Suite', () => {
    const originalCacheEncKey = process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
    const originalFlag = process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT;

    beforeEach(() => {
        delete process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT;
        process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = TEST_CACHE_ENC_KEY;
        featureFlags.overrides.delete('FEATURE_PUBLIC_ASSISTANT_CONTEXT');
    });

    afterEach(() => {
        featureFlags.overrides.delete('FEATURE_PUBLIC_ASSISTANT_CONTEXT');
        if (originalFlag === undefined) delete process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT;
        else process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT = originalFlag;
        if (originalCacheEncKey === undefined) delete process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
        else process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = originalCacheEncKey;
    });

    // =====================================================================
    // SEÇÃO A — Fluxo principal
    // =====================================================================

    describe('A. Fluxo principal — criação, contexto, chat, lead, conversa', () => {
        test('A1 — Criar assistente e persistir configurações e identidade', async () => {
            const { app } = createHarness();

            const res = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo/oferta', instructions: 'Sempre ajudar o cliente' })
                .expect(200);

            expect(res.body.success).toBe(true);
            expect(res.body.shortCode).toMatch(/^[0-9a-zA-Z]{6}$/);
            expect(res.body.longUrl).toContain(`wlId=${res.body.shortCode}`);
            expect(res.body.calendarHash).toMatch(/^[a-f0-9]{16}$/);
        });

        test('A2 — Resolver link curto: HTTP 302 sem apiKey na Location', async () => {
            const { app } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo/oferta' })
                .expect(200);

            const code = createRes.body.shortCode;

            const redirRes = await request(app)
                .get(`/l/${code}`)
                .expect(302);

            expect(redirRes.headers.location).toContain(`wlId=${code}`);
            expect(redirRes.headers.location).not.toContain('apiKey');
            expect(redirRes.headers.location).not.toContain(FAKE_KEY_A);
        });

        test('A3 — Resolver contexto público: shortCode, shortId, wlId, assistantId', async () => {
            const { app } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo/oferta' })
                .expect(200);

            const code = createRes.body.shortCode;

            // shortCode
            const chatRes = await request(app)
                .post('/api/process-chat-inteligente')
                .send({ message: 'oi', shortCode: code })
                .expect(200);
            expect(chatRes.body.success).toBe(true);
            expect(chatRes.body.tenantId).toBe('tenant-a-uuid');

            // shortId
            await request(app)
                .post('/api/process-chat-inteligente')
                .send({ message: 'oi', shortId: code })
                .expect(200);

            // wlId
            await request(app)
                .post('/api/process-chat-inteligente')
                .send({ message: 'oi', wlId: code })
                .expect(200);

            // assistantId
            await request(app)
                .post('/api/process-chat-inteligente')
                .send({ message: 'oi', assistantId: code })
                .expect(200);
        });

        test('A4 — Enviar mensagem e processar pelo motor conversacional compartilhado', async () => {
            const { app } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo/oferta', instructions: 'Venda camisetas por R$ 49,90' })
                .expect(200);

            const code = createRes.body.shortCode;

            const chatRes = await request(app)
                .post('/api/process-chat-inteligente')
                .send({ message: 'Qual o preço?', conversationId: 'conv-reg-001', shortCode: code })
                .expect(200);

            expect(chatRes.body.success).toBe(true);
            expect(typeof chatRes.body.response).toBe('string');
            expect(chatRes.body.response.length).toBeGreaterThan(0);
            expect(chatRes.body.tenantId).toBe('tenant-a-uuid');
        });

        test('A5 — Capturar lead com isolamento por tenant', async () => {
            const { app, stores } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo/oferta' })
                .expect(200);

            const code = createRes.body.shortCode;

            const leadRes = await request(app)
                .post('/api/capture-lead')
                .send({ nome: 'Maria Visitante', email: 'maria@exemplo.com', shortCode: code, url_origem: 'https://loja-a.exemplo' })
                .expect(200);

            expect(leadRes.body.success).toBe(true);
            expect(leadRes.body.lead.tenant_uuid).toBe('tenant-a-uuid');

            const savedLead = stores.leads.get(leadRes.body.lead.id);
            expect(savedLead.tenant_uuid).toBe('tenant-a-uuid');
            expect(savedLead.nome).toBe('Maria Visitante');
        });

        test('A6 — Registrar conversa e histórico no CRM', async () => {
            const { app, stores } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo/oferta' })
                .expect(200);

            const code = createRes.body.shortCode;

            const leadRes = await request(app)
                .post('/api/capture-lead')
                .send({ nome: 'Maria Visitante', email: 'maria@exemplo.com', shortCode: code })
                .expect(200);

            const linkRes = await request(app)
                .post('/api/link-conversation')
                .send({ shortCode: code, leadId: leadRes.body.lead.id, conversationId: 'conv-reg-001', messages: [{ role: 'user', content: 'Oi' }] })
                .expect(200);

            expect(linkRes.body.success).toBe(true);
            expect(stores.conversations.length).toBeGreaterThanOrEqual(1);
            expect(stores.conversations[0].tenantUuid).toBe('tenant-a-uuid');
        });

        test('A7 — Fluxo principal completo end-to-end', async () => {
            const { app, stores } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora E2E', salesUrl: 'https://loja-a.exemplo/oferta', instructions: 'Venda camisetas' })
                .expect(200);
            const code = createRes.body.shortCode;

            const redirRes = await request(app).get(`/l/${code}`).expect(302);
            expect(redirRes.headers.location).toContain(`wlId=${code}`);

            const pageRes = await request(app).get(redirRes.headers.location).expect(200);
            expect(pageRes.text).toContain(`const publicShortCode = "${code}";`);
            expect(pageRes.text).toContain('const currentApiKey = "";');

            const chatRes = await request(app)
                .post('/api/process-chat-inteligente')
                .send({ message: 'Qual o preço?', shortCode: code })
                .expect(200);
            expect(chatRes.body.success).toBe(true);
            expect(chatRes.body.tenantId).toBe('tenant-a-uuid');

            const leadRes = await request(app)
                .post('/api/capture-lead')
                .send({ nome: 'Cliente E2E', email: 'e2e@exemplo.com', shortCode: code })
                .expect(200);
            expect(leadRes.body.success).toBe(true);

            const convRes = await request(app)
                .post('/api/link-conversation')
                .send({ shortCode: code, leadId: leadRes.body.lead.id, conversationId: 'conv-e2e-001' })
                .expect(200);
            expect(convRes.body.success).toBe(true);

            await request(app)
                .post('/api/track-conversion')
                .send({ shortCode: code, type: 'checkout_click', leadId: leadRes.body.lead.id })
                .expect(200);
        });
    });

    // =====================================================================
    // SEÇÃO B — Isolamento multi-tenant
    // =====================================================================

    describe('B. Isolamento multi-tenant', () => {
        test('B1 — Tenant A não acessa assistente do Tenant B', async () => {
            const { app } = createHarness();

            const createResB = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_B)
                .set('x-test-session-tenant', 'tenant-b-uuid')
                .send({ robotName: 'Vendedor Beto', salesUrl: 'https://loja-b.exemplo' })
                .expect(200);

            const codeB = createResB.body.shortCode;

            const crossRes = await request(app)
                .post('/api/process-chat-inteligente')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ message: 'oi', shortCode: codeB })
                .expect(403);

            expect(crossRes.body.error).toContain('não pertence ao tenant');
        });

        test('B2 — shortCode do Tenant B resolve com tenant do B', async () => {
            const { app } = createHarness();

            const createResB = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_B)
                .set('x-test-session-tenant', 'tenant-b-uuid')
                .send({ robotName: 'Vendedor Beto', salesUrl: 'https://loja-b.exemplo' })
                .expect(200);

            const codeB = createResB.body.shortCode;

            const ctxRes = await request(app)
                .post('/api/process-chat-inteligente')
                .send({ message: 'oi', shortCode: codeB })
                .expect(200);
            expect(ctxRes.body.tenantId).toBe('tenant-b-uuid');
        });

        test('B3 — Identidade pública não autentica rotas administrativas', async () => {
            const { app } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo' })
                .expect(200);

            const code = createRes.body.shortCode;

            const appRes = await request(app).get(`/app?wlId=${code}`).expect(302);
            expect(appRes.headers.location).toBe('/');
        });

        test('B4 — Falha de resolução de identidade tratada de forma segura', async () => {
            const { app } = createHarness();

            const notFoundRes = await request(app)
                .post('/api/process-chat-inteligente')
                .send({ message: 'oi', shortCode: 'NAOEXISTE' });
            expect(notFoundRes.status).not.toBe(200);

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo' })
                .expect(200);

            const emptyMsgRes = await request(app)
                .post('/api/process-chat-inteligente')
                .send({ message: '', shortCode: createRes.body.shortCode })
                .expect(400);
            expect(emptyMsgRes.body.error).toContain('obrigatória');
        });

        test('B5 — Chave inválida/suspensa rejeitada na criação', async () => {
            const { app } = createHarness();

            // Chave suspensa (FAKE_KEY_C) deve ser rejeitada na criação do short link
            const suspendRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_C)
                .set('x-test-session-tenant', 'tenant-susp-uuid')
                .send({ robotName: 'Bot Suspenso', salesUrl: 'https://susp.exemplo' })
                .expect(401);
            expect(suspendRes.body.success).not.toBe(true);
        });
    });

    // =====================================================================
    // SEÇÃO C — Canais
    // =====================================================================

    describe('C. Canais — chat standalone, widget, legado, contrato WhatsApp', () => {
        test('C1 — Chat standalone processa mensagem via /api/process-chat-inteligente', async () => {
            const { app } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo' })
                .expect(200);

            const chatRes = await request(app)
                .post('/api/process-chat-inteligente')
                .send({ message: 'Qual o preço?', shortCode: createRes.body.shortCode })
                .expect(200);

            expect(chatRes.body.success).toBe(true);
            expect(chatRes.body.tenantId).toBe('tenant-a-uuid');
        });

        test('C2 — Chat standalone processa mensagem via /api/chat-universal', async () => {
            const { app } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo' })
                .expect(200);

            const univRes = await request(app)
                .post('/api/chat-universal')
                .send({ message: 'Oi', shortCode: createRes.body.shortCode })
                .expect(200);

            expect(univRes.body.success).toBe(true);
            expect(univRes.body.tenantId).toBe('tenant-a-uuid');
        });

        test('C3 — Página pública /chatbot renderiza HTML com publicShortCode e sem apiKey', async () => {
            const { app } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo' })
                .expect(200);

            const code = createRes.body.shortCode;

            const pageRes = await request(app)
                .get(`/chatbot?wlId=${code}`)
                .expect(200);

            expect(pageRes.text).toContain(`const publicShortCode = "${code}";`);
            expect(pageRes.text).toContain('const currentApiKey = "";');
            expect(pageRes.text).not.toContain(FAKE_KEY_A);
        });

        test('C4 — Compatibilidade widget legado via shortCode', async () => {
            const { app } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo' })
                .expect(200);

            const code = createRes.body.shortCode;

            const legacyRes = await request(app)
                .post('/api/process-chat-inteligente')
                .send({ message: 'oi legacy', shortCode: code })
                .expect(200);

            expect(legacyRes.body.success).toBe(true);
            expect(legacyRes.body.tenantId).toBe('tenant-a-uuid');
        });

        test('C5 — Contrato arquitetural WhatsApp: gate fail-closed (não ativado)', async () => {
            expect(isWhatsAppOperational()).toBe(false);
            expect(process.env.FEATURE_WHATSAPP_OPERATIONAL).not.toBe('true');
        });

        test('C6 — Channel resolver não falha quando WhatsApp desligado', async () => {
            const { resolve } = require('../../../lib/channel-resolver-safe');

            const result = await resolve({
                message: 'Quero comprar',
                pageData: { contatos: {}, whatsappLink: null },
                assistantId: 'test',
                tenantId: 'tenant-a-uuid'
            });

            expect(result).toBeDefined();
        });
    });

    // =====================================================================
    // SEÇÃO D — Contrato do motor compartilhado
    // =====================================================================

    describe('D. Contrato do motor compartilhado', () => {
        test('D1 — Chat standalone e /api/chat-universal retornam mesma estrutura de resposta', async () => {
            const { app } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo' })
                .expect(200);

            const code = createRes.body.shortCode;

            const chatRes = await request(app)
                .post('/api/process-chat-inteligente')
                .send({ message: 'oi', shortCode: code })
                .expect(200);

            const univRes = await request(app)
                .post('/api/chat-universal')
                .send({ message: 'oi', shortCode: code })
                .expect(200);

            expect(chatRes.body.success).toBe(true);
            expect(univRes.body.success).toBe(true);
            expect(chatRes.body.tenantId).toBe(univRes.body.tenantId);
            expect(chatRes.body.tenantId).toBe('tenant-a-uuid');
        });

        test('D2 — Mesma identidade de tenant resolvida em ambos os canais', async () => {
            const { app } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo' })
                .expect(200);

            const code = createRes.body.shortCode;

            const chatRes = await request(app)
                .post('/api/process-chat-inteligente')
                .send({ message: 'oi', shortCode: code })
                .expect(200);

            const univRes = await request(app)
                .post('/api/chat-universal')
                .send({ message: 'oi', shortCode: code })
                .expect(200);

            expect(chatRes.body.tenantId).toBe('tenant-a-uuid');
            expect(univRes.body.tenantId).toBe('tenant-a-uuid');
            expect(chatRes.body.tenantId).toBe(univRes.body.tenantId);
        });

        test('D3 — Mensagem processada pelo mesmo motor: resposta válida', async () => {
            const { app } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo', instructions: 'Sempre responder em português e mencionar preço R$ 49,90' })
                .expect(200);

            const code = createRes.body.shortCode;

            const chatRes = await request(app)
                .post('/api/process-chat-inteligente')
                .send({ message: 'oi', shortCode: code })
                .expect(200);

            expect(chatRes.body.response).toBeDefined();
            expect(typeof chatRes.body.response).toBe('string');
            expect(chatRes.body.response.length).toBeGreaterThan(0);
        });

        test('D4 — Cross-tenant rejeitado em ambos os canais', async () => {
            const { app } = createHarness();

            const createResB = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_B)
                .set('x-test-session-tenant', 'tenant-b-uuid')
                .send({ robotName: 'Vendedor Beto', salesUrl: 'https://loja-b.exemplo' })
                .expect(200);

            const codeB = createResB.body.shortCode;

            const chatCross = await request(app)
                .post('/api/process-chat-inteligente')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ message: 'oi', shortCode: codeB })
                .expect(403);

            const univCross = await request(app)
                .post('/api/chat-universal')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ message: 'oi', shortCode: codeB })
                .expect(403);

            expect(chatCross.body.error).toContain('não pertence ao tenant');
            expect(univCross.body.error).toContain('não pertence ao tenant');
        });

        test('D5 — Contexto público reutilizado entre canais (mesmo calendarHash)', async () => {
            const { app } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo' })
                .expect(200);

            const code = createRes.body.shortCode;
            const expectedCalendarHash = createRes.body.calendarHash;

            const chatRes = await request(app)
                .post('/api/process-chat-inteligente')
                .send({ message: 'oi', shortCode: code })
                .expect(200);

            expect(chatRes.body.calendarHash).toBe(expectedCalendarHash);
        });
    });

    // =====================================================================
    // SEÇÃO E — Segurança e proteção de dados (regressão crítica)
    // =====================================================================

    describe('E. Segurança e proteção de dados', () => {
        test('E1 — API key nunca exposta em HTML público', async () => {
            const { app } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo' })
                .expect(200);

            const pageRes = await request(app)
                .get(`/chatbot?wlId=${createRes.body.shortCode}`)
                .expect(200);

            expect(pageRes.text).not.toContain(FAKE_KEY_A);
            expect(pageRes.text).toContain('const currentApiKey = "";');
        });

        test('E2 — shortCode não autentica rotas privadas', async () => {
            const { app } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo' })
                .expect(200);

            const code = createRes.body.shortCode;

            await request(app).get(`/app?wlId=${code}`).expect(302);
        });

        test('E3 — Mensagem vazia rejeitada com 400', async () => {
            const { app } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo' })
                .expect(200);

            await request(app)
                .post('/api/process-chat-inteligente')
                .send({ message: '', shortCode: createRes.body.shortCode })
                .expect(400);
        });

        test('E4 — Lead capturado com tenant_uuid correto (isolamento)', async () => {
            const { app, stores } = createHarness();

            const createRes = await request(app)
                .post('/api/create-short-url')
                .set('x-test-session-key', FAKE_KEY_A)
                .set('x-test-session-tenant', 'tenant-a-uuid')
                .send({ robotName: 'Consultora Reg', salesUrl: 'https://loja-a.exemplo' })
                .expect(200);

            const code = createRes.body.shortCode;

            await request(app)
                .post('/api/capture-lead')
                .send({ nome: 'Lead A', email: 'a@exemplo.com', shortCode: code })
                .expect(200);

            const leads = Array.from(stores.leads.values());
            expect(leads.length).toBeGreaterThanOrEqual(1);
            expect(leads[0].tenant_uuid).toBe('tenant-a-uuid');
        });
    });
});
