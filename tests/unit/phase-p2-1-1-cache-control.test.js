/**
 * Testes da P2.1.1 — Cache HTTP (Cache-Control: no-store) dos shells privados:
 * - /crm.html
 * - /public/crm.html
 * - /index_app.html
 * - /public/index_app.html
 * - /app
 *
 * Sem desabilitar cache global de assets públicos (maxAge: '1d').
 */

jest.mock('../../database', () => ({
    db: null,
    USE_POSTGRES: false
}));

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const express = require('express');
const session = require('express-session');
const request = require('supertest');

const moduleTimers = [];
const originalSetInterval = global.setInterval;
global.setInterval = (...args) => {
    const timer = originalSetInterval(...args);
    if (timer && typeof timer.unref === 'function') {
        timer.unref();
    }
    moduleTimers.push(timer);
    return timer;
};
const { registerLogoutRoute } = require('../../auth-login');
global.setInterval = originalSetInterval;

afterAll(() => {
    moduleTimers.forEach((timer) => clearInterval(timer));
});

const ROOT_DIR = path.resolve(__dirname, '../..');
const SERVER_PATH = path.join(ROOT_DIR, 'server.js');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

function extractServerMiddlewares(mockApiKeyManager) {
    const serverSource = fs.readFileSync(SERVER_PATH, 'utf8');

    const reqStart = serverSource.indexOf('async function requireApiKey(req, res, next) {');
    let reqEnd = serverSource.indexOf('\r\n}\r\n\r\n// ===== WIDGET TOKEN', reqStart);
    if (reqEnd === -1) reqEnd = serverSource.indexOf('\n}\n\n// ===== WIDGET TOKEN', reqStart);
    if (reqStart === -1 || reqEnd === -1) {
        throw new Error('requireApiKey not found in server.js');
    }

    const cacheStart = serverSource.indexOf('// ===== P2.1.1: No-store HTTP cache policy for private HTML shells =====');
    let cacheEnd = serverSource.indexOf('\r\napp.use(noStorePrivateShells);', cacheStart);
    if (cacheEnd === -1) cacheEnd = serverSource.indexOf('\napp.use(noStorePrivateShells);', cacheStart);
    if (cacheStart === -1 || cacheEnd === -1) {
        throw new Error('noStorePrivateShells not found in server.js');
    }

    const requireSource = `${serverSource.slice(reqStart, reqEnd + 3)}\nrequireApiKey;`;
    const cacheSource = `${serverSource.slice(cacheStart, cacheEnd)}\n({ PRIVATE_HTML_SHELL_PATHS, canonicalizePrivateShellPath, noStorePrivateShells });`;

    const sandbox = {
        console,
        logger: {
            warn: jest.fn(),
            error: jest.fn(),
            info: jest.fn()
        },
        getApiKeyManager: () => mockApiKeyManager,
        validateApiKey: async (key) => {
            const verification = await mockApiKeyManager.validateKey(key);
            if (verification && verification.valid) {
                return {
                    success: true,
                    tenant: {
                        id: verification.tenantId,
                        name: verification.tenantName,
                        plan: verification.tenantPlan,
                        status: verification.tenantStatus
                    }
                };
            }
            return { success: false, error: 'Credencial inválida.' };
        }
    };

    const requireApiKey = vm.runInNewContext(requireSource, sandbox);
    const cacheExports = vm.runInNewContext(cacheSource, {});
    return {
        requireApiKey,
        ...cacheExports
    };
}

const PRIVATE_SHELLS = [
    '/crm.html',
    '/public/crm.html',
    '/index_app.html',
    '/public/index_app.html',
    '/app'
];

describe('P2.1.1 — Cache HTTP dos Shells Privados (Cache-Control: no-store)', () => {
    let app;
    let store;
    let keyState;
    let extracted;

    beforeEach(() => {
        store = new session.MemoryStore();
        keyState = {
            lm_key_tenant_a: {
                valid: true,
                tenantId: 'tenant_a',
                tenantName: 'Tenant A',
                tenantPlan: 'pro',
                tenantStatus: 'active',
                scopes: ['*'],
                allowedIps: [],
                allowedDomains: [],
                keyId: 'key_a'
            },
            lm_key_tenant_b: {
                valid: true,
                tenantId: 'tenant_b',
                tenantName: 'Tenant B',
                tenantPlan: 'pro',
                tenantStatus: 'active',
                scopes: ['*'],
                allowedIps: [],
                allowedDomains: [],
                keyId: 'key_b'
            }
        };

        const mockApiKeyManager = {
            validateKey: jest.fn(async (key) => keyState[key] || { valid: false, reason: 'invalid_key' })
        };

        extracted = extractServerMiddlewares(mockApiKeyManager);

        app = express();
        app.use(express.json());
        app.use(session({
            secret: 'p2-1-1-test-secret',
            resave: false,
            saveUninitialized: false,
            store,
            cookie: {
                secure: false,
                maxAge: 24 * 60 * 60 * 1000,
                httpOnly: true,
                sameSite: 'lax'
            }
        }));

        app.post('/test-login', (req, res) => {
            req.session.validatedApiKey = req.body.apiKey;
            req.session.tenantId = req.body.tenantId;
            req.session.clientData = {
                id: req.body.tenantId,
                name: req.body.email || req.body.tenantId,
                plan: 'pro',
                status: 'active'
            };
            req.session.save((err) => {
                if (err) return res.status(500).json({ success: false });
                return res.json({ success: true });
            });
        });

        registerLogoutRoute(app);

        app.use(extracted.noStorePrivateShells);
        app.use(extracted.requireApiKey);

        app.get('/app', (req, res) => {
            return res.sendFile(path.join(PUBLIC_DIR, 'index_app.html'));
        });

        app.get('/ajuda', (req, res) => {
            return res.sendFile(path.join(PUBLIC_DIR, 'ajuda.html'));
        });

        app.use('/public', express.static(PUBLIC_DIR, {
            maxAge: '1d',
            etag: true,
            lastModified: true
        }));

        app.use(express.static(PUBLIC_DIR, {
            maxAge: '1d',
            etag: true,
            lastModified: true
        }));

        app.post('/api/process-chat-inteligente', (req, res) => {
            return res.json({ ok: true, tenant: req.cliente.id });
        });
    });

    test('6.0 Ordem em server.js: noStorePrivateShells antes de requireApiKey e express.static preservado', () => {
        const serverSource = fs.readFileSync(SERVER_PATH, 'utf8');
        const noStoreIdx = serverSource.indexOf('app.use(noStorePrivateShells);');
        const reqApiKeyIdx = serverSource.indexOf('app.use(requireApiKey);');
        const staticIdx = serverSource.indexOf('app.use("/public", express.static(');

        expect(noStoreIdx).toBeGreaterThan(-1);
        expect(reqApiKeyIdx).toBeGreaterThan(noStoreIdx);
        expect(staticIdx).toBeGreaterThan(reqApiKeyIdx);
        expect(serverSource).toContain('maxAge: "1d"');
    });

    test('6.1 Unidade: noStorePrivateShells define Cache-Control: no-store antes de enviar resposta HTML e preserva outras rotas', () => {
        const callOrder = [];
        const headers = {};
        const req = { path: '/crm.html' };
        const res = {
            set: jest.fn((k, v) => {
                headers[k] = v;
                callOrder.push('setHeader');
            })
        };
        const next = jest.fn(() => {
            callOrder.push('next');
        });

        extracted.noStorePrivateShells(req, res, next);

        expect(callOrder).toEqual(['setHeader', 'next']);
        expect(headers['Cache-Control']).toBe('no-store');

        // Rota pública não recebe no-store
        const pubRes = { set: jest.fn() };
        const pubNext = jest.fn();
        extracted.noStorePrivateShells({ path: '/public/widget.js' }, pubRes, pubNext);
        expect(pubRes.set).not.toHaveBeenCalled();
        expect(pubNext).toHaveBeenCalledTimes(1);
    });

    test('6.1 Integrado: todos os 5 shells privados autenticados retornam HTTP 200 com Cache-Control: no-store (sem max-age=86400)', async () => {
        const agent = request.agent(app);
        const login = await agent
            .post('/test-login')
            .send({ apiKey: 'lm_key_tenant_a', tenantId: 'tenant_a' });
        expect(login.status).toBe(200);

        for (const shellPath of PRIVATE_SHELLS) {
            const res = await agent.get(shellPath).set('Accept', 'text/html');
            expect(res.status).toBe(200);
            expect(res.headers['cache-control']).toBeDefined();
            expect(res.headers['cache-control'].toLowerCase()).toContain('no-store');
            expect(res.headers['cache-control'].toLowerCase()).not.toContain('public');
            expect(res.headers['cache-control'].toLowerCase()).not.toContain('max-age=86400');
            expect(res.headers['content-type']).toContain('text/html');
        }

        // Variações canônicas também recebem Cache-Control: no-store
        for (const variantPath of ['/CRM.HTML', '/crm.html/', '/public/%63rm.html', '/public/./index_app.html', '/app/']) {
            const res = await agent.get(variantPath).set('Accept', 'text/html');
            expect(res.headers['cache-control']).toBe('no-store');
        }
    });

    test('6.2 Sem sessão: todos os 5 shells privados redirecionam para / com Cache-Control: no-store', async () => {
        for (const shellPath of PRIVATE_SHELLS) {
            const res = await request(app)
                .get(shellPath)
                .set('Accept', 'text/html');

            expect(res.status).toBe(302);
            expect(res.headers.location).toBe('/');
            expect(res.headers['cache-control']).toBe('no-store');
        }
    });

    test('6.2 Sessão revogada: redirect /?error=key_revoked também traz Cache-Control: no-store', async () => {
        const agent = request.agent(app);
        await agent
            .post('/test-login')
            .send({ apiKey: 'lm_key_tenant_a', tenantId: 'tenant_a' });

        keyState.lm_key_tenant_a = { valid: false, reason: 'revoked' };

        const res = await agent.get('/crm.html').set('Accept', 'text/html');
        expect(res.status).toBe(302);
        expect(res.headers.location).toBe('/?error=key_revoked');
        expect(res.headers['cache-control']).toBe('no-store');
    });

    test('6.3 Recursos públicos permanecem acessíveis sem sessão e preservam cache público preexistente', async () => {
        const ajudaRes = await request(app).get('/ajuda').set('Accept', 'text/html');
        expect(ajudaRes.status).toBe(200);
        expect(String(ajudaRes.headers['cache-control'] || '').toLowerCase()).not.toContain('no-store');

        const chatRes = await request(app).get('/chat.html').set('Accept', 'text/html');
        expect(chatRes.status).toBe(200);
        expect(chatRes.headers['cache-control']).toBe('public, max-age=86400');

        const staticAssets = [
            '/public/widget.js',
            '/public/lm-charts.js',
            '/public/app_styles.css',
            '/public/curso.css',
            '/public/favicon.ico'
        ];

        for (const assetPath of staticAssets) {
            const res = await request(app).get(assetPath);
            expect(res.status).toBe(200);
            expect(res.headers['cache-control']).toBe('public, max-age=86400');
        }
    });

    test('6.4 & 6.5 Sequência login -> CRM (no-store) -> logout -> re-acesso/replay bloqueado com no-store e isolamento multi-tenant', async () => {
        const agentA = request.agent(app);
        const agentB = request.agent(app);

        const loginA = await agentA
            .post('/test-login')
            .send({ apiKey: 'lm_key_tenant_a', tenantId: 'tenant_a' });
        expect(loginA.status).toBe(200);
        const rawCookieA = loginA.headers['set-cookie'][0].split(';')[0];

        const loginB = await agentB
            .post('/test-login')
            .send({ apiKey: 'lm_key_tenant_b', tenantId: 'tenant_b' });
        expect(loginB.status).toBe(200);

        // 1 & 2. Usuário A autenticado acessa CRM com Cache-Control: no-store
        const crmAuthRes = await agentA.get('/crm.html').set('Accept', 'text/html');
        expect(crmAuthRes.status).toBe(200);
        expect(crmAuthRes.headers['cache-control']).toBe('no-store');
        expect(crmAuthRes.text).toContain('CRM Pipeline');

        // 3 & 4. Logout destrói sessão A
        const logoutRes = await agentA.post('/api/auth/logout');
        expect(logoutRes.status).toBe(200);
        expect(logoutRes.body).toEqual({
            success: true,
            message: 'Sessão encerrada com sucesso!',
            redirectUrl: '/'
        });

        // 5, 6 & 7. Nova tentativa / navegação de volta aos 5 shells redireciona para / com no-store
        for (const shellPath of PRIVATE_SHELLS) {
            const afterLogout = await agentA.get(shellPath).set('Accept', 'text/html');
            expect(afterLogout.status).toBe(302);
            expect(afterLogout.headers.location).toBe('/');
            expect(afterLogout.headers['cache-control']).toBe('no-store');

            const replayRes = await request(app)
                .get(shellPath)
                .set('Cookie', rawCookieA)
                .set('Accept', 'text/html');
            expect(replayRes.status).toBe(302);
            expect(replayRes.headers.location).toBe('/');
            expect(replayRes.headers['cache-control']).toBe('no-store');
        }

        // Tenant B permanece isolado e autenticado
        const crmBRes = await agentB.get('/crm.html').set('Accept', 'text/html');
        expect(crmBRes.status).toBe(200);
        expect(crmBRes.headers['cache-control']).toBe('no-store');
    });
});
