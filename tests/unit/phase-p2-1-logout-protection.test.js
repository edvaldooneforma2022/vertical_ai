/**
 * Testes da Tarefa P2.1:
 * - POST /api/auth/logout real (destruição de sessão e clearCookie)
 * - Proteção específica de /public/index_app.html e /public/crm.html sem bloquear /public/*
 * - Botões Sair e handlers logoutSession / logoutCrmSession em /app e /crm.html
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
const {
    handleLogout,
    registerLogoutRoute,
    registerLoginRoutes
} = require('../../auth-login');
global.setInterval = originalSetInterval;

afterAll(() => {
    moduleTimers.forEach((timer) => clearInterval(timer));
});

const ROOT_DIR = path.resolve(__dirname, '../..');
const SERVER_PATH = path.join(ROOT_DIR, 'server.js');
const INDEX_APP_PATH = path.join(ROOT_DIR, 'public/index_app.html');
const CRM_HTML_PATH = path.join(ROOT_DIR, 'public/crm.html');

function extractRequireApiKeyFromServer(mockApiKeyManager) {
    const serverSource = fs.readFileSync(SERVER_PATH, 'utf8');
    const fnStart = serverSource.indexOf('async function requireApiKey(req, res, next) {');
    if (fnStart === -1) {
        throw new Error('async function requireApiKey not found in server.js');
    }

    let fnEnd = serverSource.indexOf('\r\n}\r\n\r\n// ===== WIDGET TOKEN', fnStart);
    if (fnEnd === -1) {
        fnEnd = serverSource.indexOf('\n}\n\n// ===== WIDGET TOKEN', fnStart);
    }
    if (fnEnd === -1) {
        throw new Error('End boundary of requireApiKey not found in server.js');
    }

    const fnSource = `${serverSource.slice(fnStart, fnEnd + 3)}\nrequireApiKey;`;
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

    return vm.runInNewContext(fnSource, sandbox);
}

function createStorageMock(initial = {}) {
    const store = { ...initial };
    return {
        getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
        setItem: (k, v) => { store[k] = String(v); },
        removeItem: (k) => { delete store[k]; },
        clear: jest.fn(() => {
            Object.keys(store).forEach((k) => delete store[k]);
        }),
        _dump: () => ({ ...store })
    };
}

function extractInlineFunctionBlock(html, marker) {
    const startIdx = html.indexOf(marker);
    if (startIdx === -1) {
        throw new Error(`Marker not found in HTML: ${marker}`);
    }
    const afterStart = html.slice(startIdx);
    const scriptClose = afterStart.indexOf('</script>');
    if (scriptClose === -1) {
        throw new Error(`Closing </script> not found after: ${marker}`);
    }
    return afterStart.slice(0, scriptClose);
}

function getStoreSession(store, sid) {
    return new Promise((resolve, reject) => {
        store.get(sid, (err, sess) => {
            if (err) return reject(err);
            return resolve(sess || null);
        });
    });
}

function extractSidFromSetCookie(setCookieHeaders) {
    const cookies = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
    const sidHeader = cookies.find((c) => typeof c === 'string' && c.startsWith('connect.sid='));
    if (!sidHeader) return null;
    const rawVal = sidHeader.split(';')[0].slice('connect.sid='.length);
    const decoded = decodeURIComponent(rawVal);
    if (decoded.startsWith('s:')) {
        return decoded.slice(2).split('.')[0];
    }
    return decoded;
}

describe('P2 / Tarefa 1 — Backend POST /api/auth/logout', () => {
    test('destrói sessão ativa, limpa cookie connect.sid com opções compatíveis e retorna 200', () => {
        const destroy = jest.fn((cb) => cb(null));
        const req = {
            session: {
                cookie: {
                    path: '/',
                    httpOnly: true,
                    secure: false,
                    sameSite: 'lax'
                },
                destroy
            }
        };
        const res = {
            clearCookie: jest.fn(),
            json: jest.fn((payload) => payload),
            status: jest.fn(() => res)
        };

        handleLogout(req, res);

        expect(destroy).toHaveBeenCalledTimes(1);
        expect(res.clearCookie).toHaveBeenCalledWith('connect.sid', {
            path: '/',
            httpOnly: true,
            secure: false,
            sameSite: 'lax'
        });
        expect(res.json).toHaveBeenCalledWith({
            success: true,
            message: 'Sessão encerrada com sucesso!',
            redirectUrl: '/'
        });
    });

    test('propaga domain ao limpar cookie quando configurado na sessão', () => {
        const req = {
            session: {
                cookie: {
                    path: '/',
                    httpOnly: true,
                    secure: true,
                    sameSite: 'lax',
                    domain: '.linkmagico.app.br'
                },
                destroy: (cb) => cb(null)
            }
        };
        const res = {
            clearCookie: jest.fn(),
            json: jest.fn((payload) => payload),
            status: jest.fn(() => res)
        };

        handleLogout(req, res);

        expect(res.clearCookie).toHaveBeenCalledWith('connect.sid', {
            path: '/',
            httpOnly: true,
            secure: true,
            sameSite: 'lax',
            domain: '.linkmagico.app.br'
        });
    });

    test('responde de forma idempotente quando req.session está ausente', () => {
        const req = {};
        const res = {
            clearCookie: jest.fn(),
            json: jest.fn((payload) => payload),
            status: jest.fn(() => res)
        };

        handleLogout(req, res);

        expect(res.clearCookie).toHaveBeenCalledWith('connect.sid', expect.objectContaining({
            path: '/',
            httpOnly: true,
            sameSite: 'lax'
        }));
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            success: true,
            redirectUrl: '/'
        }));
    });

    test('retorna HTTP 500 e NÃO limpa cookie quando req.session.destroy falha', () => {
        const req = {
            session: {
                cookie: {
                    path: '/',
                    httpOnly: true,
                    secure: false,
                    sameSite: 'lax'
                },
                destroy: (cb) => cb(new Error('Redis store unavailable'))
            }
        };
        const res = {
            clearCookie: jest.fn(),
            json: jest.fn((payload) => payload),
            status: jest.fn(() => res)
        };

        const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        handleLogout(req, res);
        errSpy.mockRestore();

        expect(res.status).toHaveBeenCalledWith(500);
        expect(res.clearCookie).not.toHaveBeenCalled();
        expect(res.json).toHaveBeenCalledWith({
            success: false,
            error: 'Erro ao encerrar sessão. Tente novamente.',
            code: 'LOGOUT_DESTROY_FAILED'
        });
    });

    test('registerLogoutRoute evita registro duplicado quando combinado com registerLoginRoutes', () => {
        const mockApp = { post: jest.fn() };

        registerLogoutRoute(mockApp);
        registerLoginRoutes(mockApp);

        const logoutCalls = mockApp.post.mock.calls.filter(([route]) => route === '/api/auth/logout');
        expect(logoutCalls).toHaveLength(1);
    });

    test('server.js registra registerLogoutRoute fora do gate FEATURE_EMAIL_LOGIN', () => {
        const serverSource = fs.readFileSync(SERVER_PATH, 'utf8');
        const logoutBlockIdx = serverSource.indexOf('authLogin.registerLogoutRoute(app)');
        const featureGateIdx = serverSource.indexOf("if (process.env.FEATURE_EMAIL_LOGIN !== 'false')");
        expect(logoutBlockIdx).toBeGreaterThan(-1);
        expect(featureGateIdx).toBeGreaterThan(-1);
        expect(logoutBlockIdx).toBeLessThan(featureGateIdx);
    });
});

describe('P2 / Tarefa 1 — Integração Sessão Real + Proteção de /public/index_app.html e /public/crm.html', () => {
    let app;
    let store;

    beforeEach(() => {
        store = new session.MemoryStore();
        const mockApiKeyManager = {
            validateKey: jest.fn(async (key) => {
                if (key === 'lm_key_tenant_a') {
                    return {
                        valid: true,
                        tenantId: 'tenant_a',
                        tenantName: 'Tenant A',
                        tenantPlan: 'pro',
                        tenantStatus: 'active',
                        scopes: ['*'],
                        allowedIps: [],
                        allowedDomains: [],
                        keyId: 'key_a'
                    };
                }
                if (key === 'lm_key_tenant_b') {
                    return {
                        valid: true,
                        tenantId: 'tenant_b',
                        tenantName: 'Tenant B',
                        tenantPlan: 'pro',
                        tenantStatus: 'active',
                        scopes: ['*'],
                        allowedIps: [],
                        allowedDomains: [],
                        keyId: 'key_b'
                    };
                }
                return { valid: false, reason: 'invalid_key' };
            })
        };

        const requireApiKey = extractRequireApiKeyFromServer(mockApiKeyManager);

        app = express();
        app.use(express.json());
        app.use(session({
            secret: 'test-session-secret',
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
                name: req.body.email,
                plan: 'pro',
                status: 'active'
            };
            req.session.save((err) => {
                if (err) return res.status(500).json({ success: false });
                return res.json({ success: true });
            });
        });

        registerLogoutRoute(app);
        app.use(requireApiKey);

        app.get('/app', (req, res) => res.status(200).send('APP_OK'));
        app.get('/public/index_app.html', (req, res) => res.status(200).send('PUBLIC_INDEX_APP_OK'));
        app.get('/public/crm.html', (req, res) => res.status(200).send('PUBLIC_CRM_OK'));
        app.get('/public/widget.js', (req, res) => res.status(200).send('WIDGET_OK'));
        app.get('/public/lm-charts.js', (req, res) => res.status(200).send('CHARTS_OK'));
        app.get('/public/chat.html', (req, res) => res.status(200).send('PUBLIC_CHAT_OK'));
        app.get('/public/styles.css', (req, res) => res.status(200).send('CSS_OK'));
        app.get('/chat.html', (req, res) => res.status(200).send('CHAT_OK'));
        app.get('/ajuda', (req, res) => res.status(200).send('AJUDA_OK'));
        app.get('/l/demo', (req, res) => res.status(200).send('SHORTLINK_OK'));
        app.post('/api/process-chat-inteligente', (req, res) => res.json({ ok: true, tenant: req.cliente.id }));
    });

    test('bloqueia acesso direto não autenticado a /public/index_app.html e /public/crm.html (e variações)', async () => {
        const protectedUrls = [
            '/public/index_app.html',
            '/public/crm.html',
            '/public/CRM.HTML',
            '/public/index_app.html/',
            '/public/%63rm.html',
            '/public/%2563rm.html',
            '/public/./index_app.html',
            '/public/sub/../crm.html',
            '/public/..%2fcrm.html'
        ];

        for (const targetUrl of protectedUrls) {
            const res = await request(app)
                .get(targetUrl)
                .set('Accept', 'text/html');

            expect(res.status).toBe(302);
            expect(res.headers.location).toBe('/');
        }
    });

    test('preserva recursos públicos em /public/*, /chat.html, /ajuda e shortlinks /l/*', async () => {
        const publicUrls = [
            ['/public/widget.js', 'WIDGET_OK'],
            ['/public/lm-charts.js', 'CHARTS_OK'],
            ['/public/chat.html', 'PUBLIC_CHAT_OK'],
            ['/public/styles.css', 'CSS_OK'],
            ['/chat.html', 'CHAT_OK'],
            ['/ajuda', 'AJUDA_OK'],
            ['/l/demo', 'SHORTLINK_OK']
        ];

        for (const [targetUrl, expectedText] of publicUrls) {
            const res = await request(app).get(targetUrl);
            expect(res.status).toBe(200);
            expect(res.text).toBe(expectedText);
        }
    });

    test('permite acesso autenticado, destrói sessão no logout, impede reutilização e preserva outros tenants', async () => {
        const agentA = request.agent(app);
        const agentB = request.agent(app);

        const loginA = await agentA
            .post('/test-login')
            .send({ apiKey: 'lm_key_tenant_a', tenantId: 'tenant_a', email: 'a@test.com' });
        expect(loginA.status).toBe(200);
        const sidA = extractSidFromSetCookie(loginA.headers['set-cookie']);
        expect(sidA).toBeTruthy();
        const rawCookieHeaderA = loginA.headers['set-cookie'][0].split(';')[0];

        const loginB = await agentB
            .post('/test-login')
            .send({ apiKey: 'lm_key_tenant_b', tenantId: 'tenant_b', email: 'b@test.com' });
        expect(loginB.status).toBe(200);
        const sidB = extractSidFromSetCookie(loginB.headers['set-cookie']);
        expect(sidB).toBeTruthy();

        // Antes do logout: Agent A acessa /app, /public/index_app.html e /public/crm.html
        expect((await agentA.get('/app').set('Accept', 'text/html')).status).toBe(200);
        expect((await agentA.get('/public/index_app.html').set('Accept', 'text/html')).status).toBe(200);
        expect((await agentA.get('/public/crm.html').set('Accept', 'text/html')).status).toBe(200);
        expect(await getStoreSession(store, sidA)).not.toBeNull();
        expect(await getStoreSession(store, sidB)).not.toBeNull();

        // Logout real do Agent A
        const logoutRes = await agentA.post('/api/auth/logout');
        expect(logoutRes.status).toBe(200);
        expect(logoutRes.body).toEqual({
            success: true,
            message: 'Sessão encerrada com sucesso!',
            redirectUrl: '/'
        });
        const setCookie = (logoutRes.headers['set-cookie'] || []).join('; ');
        expect(setCookie).toContain('connect.sid=;');
        expect(setCookie).toContain('Path=/');
        expect(setCookie).toContain('HttpOnly');

        // Sessão A destruída no store; Sessão B intacta no store
        expect(await getStoreSession(store, sidA)).toBeNull();
        expect(await getStoreSession(store, sidB)).not.toBeNull();

        // Após logout: páginas privadas bloqueiam Agent A (302 -> /)
        for (const privPath of ['/app', '/public/index_app.html', '/public/crm.html']) {
            const afterLogout = await agentA.get(privPath).set('Accept', 'text/html');
            expect(afterLogout.status).toBe(302);
            expect(afterLogout.headers.location).toBe('/');

            // Tentativa de replay do cookie antigo do Agent A também falha
            const replay = await request(app)
                .get(privPath)
                .set('Cookie', rawCookieHeaderA)
                .set('Accept', 'text/html');
            expect(replay.status).toBe(302);
            expect(replay.headers.location).toBe('/');
        }

        const replayApi = await request(app)
            .post('/api/process-chat-inteligente')
            .set('Cookie', rawCookieHeaderA)
            .set('Accept', 'application/json')
            .send({});
        expect(replayApi.status).toBe(401);

        // Agent B continua autenticado sem interferência
        expect((await agentB.get('/app').set('Accept', 'text/html')).status).toBe(200);
        expect((await agentB.get('/public/crm.html').set('Accept', 'text/html')).status).toBe(200);
    });
});

describe('P2 / Tarefa 1 — Botão Sair e comportamento Frontend (/app e /crm.html)', () => {
    const indexAppHtml = fs.readFileSync(INDEX_APP_PATH, 'utf8');
    const crmHtml = fs.readFileSync(CRM_HTML_PATH, 'utf8');

    test('/app (index_app.html) e /crm.html possuem botão Sair visível e estilos responsivos', () => {
        expect(indexAppHtml).toContain('id="logoutBtn"');
        expect(indexAppHtml).toContain('onclick="logoutSession(this)"');
        expect(indexAppHtml).toContain('.logout-btn');
        expect(indexAppHtml).toContain('<span>Sair</span>');

        expect(crmHtml).toContain('id="crmLogoutBtn"');
        expect(crmHtml).toContain('onclick="logoutCrmSession(this)"');
        expect(crmHtml).toContain('.btn-logout');
        expect(crmHtml).toContain('<span>Sair</span>');
    });

    test('logoutSession (/app) remove apenas chaves de sessão após confirmação, preserva prefs e redireciona para /', async () => {
        const fnBlock = extractInlineFunctionBlock(indexAppHtml, 'let _lmLoggingOut = false;');
        const idxEnd = fnBlock.indexOf('// UX-004:');
        const scriptCode = fnBlock.slice(0, idxEnd);

        const localStorageMock = createStorageMock({
            linkmagico_api_key: 'lm_secret_1',
            lm_api_key: 'lm_secret_2',
            lgpd_consent: 'accepted',
            lm_ui_onboarding_completed: 'true'
        });
        const sessionStorageMock = createStorageMock({
            linkmagico_api_key: 'lm_sess_1',
            lm_api_key: 'lm_sess_2',
            lm_onboarding_dismissed: '1'
        });

        const btn = {
            disabled: false,
            innerHTML: '<span>Sair</span>',
            attrs: {},
            setAttribute(k, v) { this.attrs[k] = v; },
            removeAttribute(k) { delete this.attrs[k]; }
        };

        let resolveFetch;
        const fetchMock = jest.fn(() => new Promise((resolve) => {
            resolveFetch = resolve;
        }));
        const replaceMock = jest.fn();
        const showToastMock = jest.fn();

        const sandbox = {
            fetch: fetchMock,
            localStorage: localStorageMock,
            sessionStorage: sessionStorageMock,
            window: { location: { replace: replaceMock } },
            document: { getElementById: () => btn },
            showToast: showToastMock,
            alert: jest.fn()
        };

        vm.runInNewContext(scriptCode, sandbox);

        // Duplo clique simultâneo deve enviar apenas 1 requisição
        const p1 = sandbox.logoutSession(btn);
        const p2 = sandbox.logoutSession(btn);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock).toHaveBeenCalledWith('/api/auth/logout', expect.objectContaining({
            method: 'POST',
            credentials: 'include'
        }));
        expect(btn.disabled).toBe(true);
        expect(localStorageMock.getItem('linkmagico_api_key')).toBe('lm_secret_1');
        expect(replaceMock).not.toHaveBeenCalled();

        resolveFetch({
            ok: true,
            json: async () => ({ success: true, redirectUrl: '/' })
        });
        await p1;
        await p2;

        expect(localStorageMock.clear).not.toHaveBeenCalled();
        expect(sessionStorageMock.clear).not.toHaveBeenCalled();
        expect(localStorageMock.getItem('linkmagico_api_key')).toBeNull();
        expect(localStorageMock.getItem('lm_api_key')).toBeNull();
        expect(sessionStorageMock.getItem('linkmagico_api_key')).toBeNull();
        expect(sessionStorageMock.getItem('lm_api_key')).toBeNull();
        expect(localStorageMock.getItem('lgpd_consent')).toBe('accepted');
        expect(localStorageMock.getItem('lm_ui_onboarding_completed')).toBe('true');
        expect(sessionStorageMock.getItem('lm_onboarding_dismissed')).toBe('1');
        expect(replaceMock).toHaveBeenCalledWith('/');
    });

    test('logoutSession (/app) e logoutCrmSession (/crm.html) NÃO limpam storage nem redirecionam em erro de backend', async () => {
        const appBlock = extractInlineFunctionBlock(indexAppHtml, 'let _lmLoggingOut = false;');
        const appCode = appBlock.slice(0, appBlock.indexOf('// UX-004:'));

        const crmBlock = extractInlineFunctionBlock(crmHtml, 'let _lmCrmLoggingOut = false;');
        const crmCode = crmBlock.slice(0, crmBlock.indexOf('async function saveAutomationRule'));

        for (const [fnName, code, originalBtnHtml] of [
            ['logoutSession', appCode, '<span>Sair</span>'],
            ['logoutCrmSession', crmCode, '<span>Sair</span>']
        ]) {
            const localStorageMock = createStorageMock({
                linkmagico_api_key: 'lm_keep_me',
                lm_api_key: 'lm_keep_me_2'
            });
            const sessionStorageMock = createStorageMock({
                linkmagico_api_key: 'lm_keep_sess'
            });
            const btn = {
                disabled: false,
                innerHTML: originalBtnHtml,
                attrs: {},
                setAttribute(k, v) { this.attrs[k] = v; },
                removeAttribute(k) { delete this.attrs[k]; }
            };
            const replaceMock = jest.fn();
            const showToastMock = jest.fn();
            const alertMock = jest.fn();

            const sandbox = {
                fetch: jest.fn(async () => ({
                    ok: false,
                    status: 500,
                    json: async () => ({ success: false, error: 'Falha simulada no logout' })
                })),
                localStorage: localStorageMock,
                sessionStorage: sessionStorageMock,
                window: { location: { replace: replaceMock } },
                document: { getElementById: () => btn },
                showToast: fnName === 'logoutSession' ? showToastMock : undefined,
                alert: alertMock
            };

            vm.runInNewContext(code, sandbox);
            await sandbox[fnName](btn);

            expect(btn.disabled).toBe(false);
            expect(btn.innerHTML).toBe(originalBtnHtml);
            expect(localStorageMock.getItem('linkmagico_api_key')).toBe('lm_keep_me');
            expect(localStorageMock.getItem('lm_api_key')).toBe('lm_keep_me_2');
            expect(sessionStorageMock.getItem('linkmagico_api_key')).toBe('lm_keep_sess');
            expect(replaceMock).not.toHaveBeenCalled();

            if (fnName === 'logoutSession') {
                expect(showToastMock).toHaveBeenCalledWith('Falha simulada no logout', 'error');
            } else {
                expect(alertMock).toHaveBeenCalledWith('Falha simulada no logout');
            }
        }
    });
});
