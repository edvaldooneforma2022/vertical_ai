'use strict';

/**
 * Testes Unitários e de Auditoria Estática — Correção P0
 * Remoção da exposição da API Key mestra em links curtos, redirects, HTML público, Widget e logs.
 *
 * REGRAS:
 * - Utiliza apenas credenciais FICTÍCIAS e mocks em memória.
 * - NÃO acessa banco de produção (SQLite/PostgreSQL) nem envia requisições externas.
 */

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '../..');

const {
    PUBLIC_VISITOR_API_PATHS,
    PUBLIC_CHAT_MIDDLEWARE_BYPASS_PATHS,
    redactSecretsFromUrl,
    maskApiKey,
    extractPublicShortCode,
    issuePublicChatToken,
    verifyPublicChatToken,
    revokePublicChatToken,
    resolvePublicAssistantContext,
    resolveFromPublicChatToken,
    createPublicAssistantMiddleware
} = require('../../lib/public-assistant-context');
const { resolvePublicWhitelabelConfig, createPublicWhitelabelHandler } = require('../../lib/whitelabel-public');

const cacheModule = require('../../cache');
const { ShortUrlGenerator } = require('../../short-url-generator');
const { featureFlags } = require('../../lib/feature-flags');
const { generateModernWidgetScript } = require('../../public/widget-inline-generator');

const FAKE_KEY_TENANT_A = 'LMV7-FAKE-AAAA-0001';
const FAKE_KEY_TENANT_B = 'LMV7-FAKE-BBBB-0002';
const FAKE_LIVE_KEY = 'lm_live_0123456789abcdef0123456789abcdef';
const TENANT_A_ID = '11111111-1111-4111-8111-111111111111';
const TENANT_B_ID = '22222222-2222-4222-8222-222222222222';

function createMemoryRedisMock() {
    const entries = new Map();
    const ttls = new Map();
    return {
        entries,
        ttls,
        async setEx(key, seconds, value) {
            entries.set(key, value);
            ttls.set(key, seconds);
            return 'OK';
        },
        async get(key) {
            return entries.has(key) ? entries.get(key) : null;
        },
        async del(key) {
            const existed = entries.delete(key);
            ttls.delete(key);
            return existed ? 1 : 0;
        }
    };
}

describe('P0 Segurança — Identidade Pública e Redação de Segredos', () => {
    const originalFlag = process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT;
    const originalCacheEncKey = process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
    const TEST_CACHE_ENC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

    beforeEach(() => {
        delete process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT;
        process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = TEST_CACHE_ENC_KEY;
    });

    afterEach(() => {
        if (originalFlag === undefined) delete process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT;
        else process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT = originalFlag;

        if (originalCacheEncKey === undefined) delete process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
        else process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = originalCacheEncKey;
    });

    test('redactSecretsFromUrl remove apiKey, token, webhook_secret e chaves inline mantendo parâmetros públicos', () => {
        const dirtyUrl = `https://linkmagico.app.br/chatbot?name=Ana&wlId=aB3xY9&apiKey=${FAKE_KEY_TENANT_A}&url=https://loja.exemplo`;
        const cleaned = redactSecretsFromUrl(dirtyUrl);

        expect(cleaned).not.toContain(FAKE_KEY_TENANT_A);
        expect(cleaned).toContain('name=Ana');
        expect(cleaned).toContain('wlId=aB3xY9');
        expect(cleaned).toContain('apiKey=[REDACTED]');

        const inlineCleaned = redactSecretsFromUrl(`Authorization=${FAKE_KEY_TENANT_B}&live=${FAKE_LIVE_KEY}`);
        expect(inlineCleaned).not.toContain(FAKE_KEY_TENANT_B);
        expect(inlineCleaned).not.toContain(FAKE_LIVE_KEY);
        expect(inlineCleaned).toContain('[REDACTED_KEY]');
    });

    test('maskApiKey nunca expõe chave completa em logs', () => {
        expect(maskApiKey(FAKE_KEY_TENANT_A)).toBe('LMV7-F***');
        expect(maskApiKey(FAKE_KEY_TENANT_A)).not.toContain('AAAA-0001');
        expect(maskApiKey('short')).toBe('***');
        expect(maskApiKey('')).toBe('[VAZIA]');
    });

    test('extractPublicShortCode extrai shortCode/wlId/assistantId apenas do body', () => {
        expect(extractPublicShortCode({ body: { shortCode: ' aB3xY9 ' } })).toBe('aB3xY9');
        expect(extractPublicShortCode({ body: { wlId: 'xY9zA1' } })).toBe('xY9zA1');
        expect(extractPublicShortCode({ body: { assistantId: 'mN4pQ2' } })).toBe('mN4pQ2');
        expect(extractPublicShortCode({ body: {} })).toBe('');
    });

    test('issuePublicChatToken gera token opaco aleatório sem dados sensíveis, com TTL no cache, revogação e rejeição de formato legado/adulterado', async () => {
        const cacheClient = createMemoryRedisMock();
        const issued1 = await issuePublicChatToken({ tenantId: TENANT_A_ID, apiKey: FAKE_KEY_TENANT_A, ttlMs: 60000 }, { cacheClient });
        const issued2 = await issuePublicChatToken({ tenantId: TENANT_A_ID, apiKey: FAKE_KEY_TENANT_A, ttlMs: 60000 }, { cacheClient });

        expect(issued1.issued).toBe(true);
        expect(issued2.issued).toBe(true);
        expect(issued1.token).not.toBe(issued2.token);
        expect(issued1.token).toMatch(/^pct_[A-Za-z0-9_-]{32,128}$/);
        expect(issued1.token).not.toContain('.');
        expect(issued1.token).not.toContain(FAKE_KEY_TENANT_A);
        expect(issued1.token).not.toContain(TENANT_A_ID);

        // Decodificar o corpo do token opaco NÃO pode revelar API Key, tenantId nem JSON
        const tokenBody = issued1.token.slice(4);
        const rawBytes = Buffer.from(tokenBody, 'base64url');
        expect(rawBytes.length).toBe(32);
        const decodedUtf8 = rawBytes.toString('utf8');
        expect(decodedUtf8).not.toContain('LMV7-');
        expect(decodedUtf8).not.toContain(FAKE_KEY_TENANT_A);
        expect(decodedUtf8).not.toContain(TENANT_A_ID);
        expect(decodedUtf8).not.toContain('public_chat_only');

        // Verificar TTL explícito aplicado no armazenamento
        expect(Array.from(cacheClient.ttls.values())[0]).toBe(60);

        const verified = await verifyPublicChatToken(issued1.token, { cacheClient });
        expect(verified).toBeTruthy();
        expect(verified.tid).toBe(TENANT_A_ID);
        expect(verified.k).toBe(FAKE_KEY_TENANT_A);
        expect(verified.scope).toBe('public_chat_only');

        // Token adulterado / inexistente é rejeitado
        const tampered = `${issued1.token.slice(0, -1)}${issued1.token.endsWith('A') ? 'B' : 'A'}`;
        expect(await verifyPublicChatToken(tampered, { cacheClient })).toBeNull();
        expect(await verifyPublicChatToken('pct_nao_existe_12345678901234567890123456', { cacheClient })).toBeNull();

        // Formato legado Base64url + HMAC (contendo '.') deve ser explicitamente rejeitado
        const legacyPayload = Buffer.from(JSON.stringify({ tid: TENANT_A_ID, k: FAKE_KEY_TENANT_A, scope: 'public_chat_only', exp: Date.now() + 60000 })).toString('base64url');
        expect(await verifyPublicChatToken(`pct_${legacyPayload}.fakesig`, { cacheClient })).toBeNull();

        // Revogação imediata remove o token do servidor
        const rev = await revokePublicChatToken(issued1.token, { cacheClient });
        expect(rev.revoked).toBe(true);
        expect(await verifyPublicChatToken(issued1.token, { cacheClient })).toBeNull();

        // TTL <= 0 ou expirado é rejeitado
        const badTtl = await issuePublicChatToken({ tenantId: TENANT_A_ID, apiKey: FAKE_KEY_TENANT_A, ttlMs: -1000 }, { cacheClient });
        expect(badTtl.issued).toBe(false);
        expect(badTtl.token).toBe('');
    });

    test('issue/verify/revoke funcionam com cache.js real (initializeCache + getCacheClient) incluindo expiração TTL e falha controlada quando indisponível', async () => {
        const createdTimers = [];
        const origSetInterval = global.setInterval;
        global.setInterval = (...args) => {
            const handle = origSetInterval(...args);
            createdTimers.push(handle);
            if (handle && typeof handle.unref === 'function') handle.unref();
            return handle;
        };
        try {
            await cacheModule.initializeCache();
        } finally {
            global.setInterval = origSetInterval;
        }

        const realClient = cacheModule.getCacheClient();
        expect(realClient).toBeTruthy();

        const issued = await issuePublicChatToken(
            { tenantId: TENANT_A_ID, apiKey: FAKE_KEY_TENANT_A, ttlMs: 5000 },
            { getCacheClient: cacheModule.getCacheClient }
        );
        expect(issued.issued).toBe(true);
        expect(await verifyPublicChatToken(issued.token, { getCacheClient: cacheModule.getCacheClient })).toBeTruthy();

        const crypto = require('crypto');
        const storageKey = `public_chat_token:${crypto.createHash('sha256').update(issued.token).digest('hex')}`;
        const ttl = await realClient.ttl(storageKey);
        expect(ttl).toBeGreaterThanOrEqual(1);
        expect(ttl).toBeLessThanOrEqual(5);

        // Expiração real por TTL no cache
        const shortIssued = await issuePublicChatToken(
            { tenantId: TENANT_A_ID, apiKey: FAKE_KEY_TENANT_A, ttlMs: 25 },
            { getCacheClient: cacheModule.getCacheClient }
        );
        await new Promise((r) => setTimeout(r, 45));
        expect(await verifyPublicChatToken(shortIssued.token, { getCacheClient: cacheModule.getCacheClient })).toBeNull();

        // Revogação direta remove do cache real
        const rev = await revokePublicChatToken(issued.token, { getCacheClient: cacheModule.getCacheClient });
        expect(rev.revoked).toBe(true);
        expect(await verifyPublicChatToken(issued.token, { getCacheClient: cacheModule.getCacheClient })).toBeNull();

        // Falha controlada (fail-closed) quando cache está indisponível ou lança erro
        const failingClient = {
            setEx: async () => { throw new Error('ECONNREFUSED redis'); },
            get: async () => { throw new Error('ECONNREFUSED redis'); },
            del: async () => { throw new Error('ECONNREFUSED redis'); }
        };
        const failIssue = await issuePublicChatToken({ tenantId: TENANT_A_ID, apiKey: FAKE_KEY_TENANT_A }, { cacheClient: failingClient });
        expect(failIssue.issued).toBe(false);
        expect(failIssue.token).toBe('');
        expect(failIssue.reasonCode).toBe('CACHE_UNAVAILABLE');

        const nullCacheIssue = await issuePublicChatToken({ tenantId: TENANT_A_ID, apiKey: FAKE_KEY_TENANT_A }, { getCacheClient: () => null, CacheManager: cacheModule.CacheManager });
        expect(nullCacheIssue.issued).toBe(false);
        expect(nullCacheIssue.token).toBe('');

        for (const t of createdTimers) clearInterval(t);
    });

    test('resolvePublicAssistantContext resolve link ativo e falha fechado (fail-closed) para inválido, deletado, suspenso ou mismatch', async () => {
        const schedulingManager = {
            generatePublicHash: (key) => `cal_${Buffer.from(key).toString('hex').slice(0, 12)}`
        };

        const dbStore = new Map([
            ['aB3xY9', {
                short_code: 'aB3xY9',
                api_key: FAKE_KEY_TENANT_A,
                tenant_uuid: TENANT_A_ID,
                robot_name: 'Consultora Ana',
                sales_url: 'https://loja-a.exemplo',
                instructions: 'Foco consultivo',
                status: 'active'
            }],
            ['sUsP01', {
                short_code: 'sUsP01',
                api_key: FAKE_KEY_TENANT_B,
                tenant_uuid: TENANT_B_ID,
                robot_name: 'Suspenso',
                status: 'active'
            }],
            ['iNaC01', {
                short_code: 'iNaC01',
                api_key: FAKE_KEY_TENANT_A,
                tenant_uuid: TENANT_A_ID,
                robot_name: 'Desativado',
                status: 'inactive'
            }],
            ['mIsM01', {
                short_code: 'mIsM01',
                api_key: FAKE_KEY_TENANT_A,
                tenant_uuid: TENANT_B_ID, // divergente!
                robot_name: 'Mismatch',
                status: 'active'
            }]
        ]);

        const cacheStore = new Map([
            // Simula cache stale quando o registro já foi removido do DB
            ['short_url:dEl001', JSON.stringify({
                short_code: 'dEl001',
                api_key: FAKE_KEY_TENANT_A,
                status: 'active'
            })]
        ]);

        const deps = {
            CacheManager: {
                get: async (k) => cacheStore.get(k) || null
            },
            DatabaseHelpers: {
                getShortUrl: async (code) => dbStore.get(code) || null
            },
            ShortUrlGenerator,
            schedulingManager,
            validateApiKey: async (key) => {
                if (key === FAKE_KEY_TENANT_A) {
                    return { success: true, tenant: { id: TENANT_A_ID, name: 'Empresa A', status: 'active' } };
                }
                if (key === FAKE_KEY_TENANT_B) {
                    return { success: false, reasonCode: 'TENANT_SUSPENDED' };
                }
                return { success: false, reasonCode: 'INVALID_KEY' };
            }
        };

        // 1. Link válido resolve contexto interno com calendarHash sem precisar retornar ao cliente
        const ok = await resolvePublicAssistantContext('aB3xY9', deps);
        expect(ok.valid).toBe(true);
        expect(ok.tenantId).toBe(TENANT_A_ID);
        expect(ok.robotName).toBe('Consultora Ana');
        expect(ok._internalApiKey).toBe(FAKE_KEY_TENANT_A);
        expect(ok.calendarHash).toMatch(/^cal_/);

        // 2. Código curto com formato inválido -> 404 fail-closed
        const badFormat = await resolvePublicAssistantContext('../../etc', deps);
        expect(badFormat.valid).toBe(false);
        expect(badFormat.status).toBe(404);

        // 3. Link removido do DB mas ainda em cache -> revalidação no DB bloqueia com 404
        const deletedCached = await resolvePublicAssistantContext('dEl001', deps);
        expect(deletedCached.valid).toBe(false);
        expect(deletedCached.status).toBe(404);

        // 4. Tenant suspenso -> 403 fail-closed
        const suspended = await resolvePublicAssistantContext('sUsP01', deps);
        expect(suspended.valid).toBe(false);
        expect(suspended.status).toBe(403);
        expect(suspended.reasonCode).toBe('TENANT_SUSPENDED');

        // 5. Link desativado -> 403 fail-closed
        const inactive = await resolvePublicAssistantContext('iNaC01', deps);
        expect(inactive.valid).toBe(false);
        expect(inactive.status).toBe(403);

        // 6. Divergência tenant_uuid vs apiKey -> 403 TENANT_MISMATCH
        const mismatch = await resolvePublicAssistantContext('mIsM01', deps);
        expect(mismatch.valid).toBe(false);
        expect(mismatch.status).toBe(403);
        expect(mismatch.reasonCode).toBe('TENANT_MISMATCH');
    });

    test('resolveFromPublicChatToken valida token opaco, expiração, tenant ativo e falha de cache (503)', async () => {
        const cacheClient = createMemoryRedisMock();
        const { token } = await issuePublicChatToken({ tenantId: TENANT_A_ID, apiKey: FAKE_KEY_TENANT_A, ttlMs: 60000 }, { cacheClient });
        const validateApiKey = async (key) => (
            key === FAKE_KEY_TENANT_A
                ? { success: true, tenant: { id: TENANT_A_ID, status: 'active' } }
                : { success: false, reasonCode: 'INVALID_KEY' }
        );

        const ok = await resolveFromPublicChatToken(token, { cacheClient, validateApiKey });
        expect(ok.valid).toBe(true);
        expect(ok.tenantId).toBe(TENANT_A_ID);
        expect(ok._internalApiKey).toBe(FAKE_KEY_TENANT_A);

        // Token com divergência entre tenant armazenado e tenant real -> 403
        const mismatchIssued = await issuePublicChatToken({ tenantId: TENANT_B_ID, apiKey: FAKE_KEY_TENANT_A, ttlMs: 60000 }, { cacheClient });
        const mismatch = await resolveFromPublicChatToken(mismatchIssued.token, { cacheClient, validateApiKey });
        expect(mismatch.valid).toBe(false);
        expect(mismatch.status).toBe(403);

        // Expirado -> 401
        const expiredIssued = await issuePublicChatToken({ tenantId: TENANT_A_ID, apiKey: FAKE_KEY_TENANT_A, ttlMs: 10 }, { cacheClient });
        await new Promise((r) => setTimeout(r, 25));
        const expiredRes = await resolveFromPublicChatToken(expiredIssued.token, { cacheClient, validateApiKey });
        expect(expiredRes.valid).toBe(false);
        expect(expiredRes.status).toBe(401);

        // Erro de cache -> 503 fail-closed
        const downRes = await resolveFromPublicChatToken(token, {
            getCacheClient: () => null,
            validateApiKey
        });
        expect(downRes.valid).toBe(false);
        expect(downRes.status).toBe(503);
    });

    test('resolvePublicAssistantContext aceita credencial V1 real e nao trata UUID como credencial', async () => {
        const schedulingManager = {
            generatePublicHash: (key) => `cal_${Buffer.from(key).toString('hex').slice(0, 12)}`
        };
        const deps = {
            CacheManager: { get: async () => null },
            DatabaseHelpers: { getShortUrl: async () => null },
            ShortUrlGenerator,
            schedulingManager,
            validateApiKey: async (key) => {
                if (key === FAKE_KEY_TENANT_A) {
                    return { success: true, tenant: { id: TENANT_A_ID, status: 'active' } };
                }
                return { success: false, reasonCode: 'INVALID_KEY' };
            }
        };

        const ok = await resolvePublicAssistantContext(FAKE_KEY_TENANT_A, deps);
        expect(ok.valid).toBe(true);
        expect(ok.tenantId).toBe(TENANT_A_ID);
        expect(ok._internalApiKey).toBe(FAKE_KEY_TENANT_A);
        expect(ok.shortCode).toBeNull();
        expect(ok.calendarHash).toMatch(/^cal_/);

        // UUID deve ser rejeitado como credencial, não resolve para o tenant associado.
        const uuid = await resolvePublicAssistantContext(TENANT_A_ID, deps);
        expect(uuid.valid).toBe(false);
        expect(uuid.status).toBe(404);
        expect(uuid._internalApiKey).toBeUndefined();

        // Aceita também o formato { valid, tenantId } retornado por ApiKeyManager.validateKey.
        const managerLike = await resolvePublicAssistantContext(FAKE_KEY_TENANT_A, {
            ...deps,
            validateApiKey: async (key) => key === FAKE_KEY_TENANT_A
                ? { valid: true, tenantId: TENANT_A_ID, tenantStatus: 'active' }
                : { valid: false, reasonCode: 'INVALID_KEY' }
        });
        expect(managerLike.valid).toBe(true);
        expect(managerLike.tenantId).toBe(TENANT_A_ID);
        expect(managerLike.tenant.id).toBe(TENANT_A_ID);
        expect(managerLike._internalApiKey).toBe(FAKE_KEY_TENANT_A);
    });

    test('resolvePublicWhitelabelConfig isola tenants, aceita credencial V1 e nao expoe credencial interna', async () => {
        const whitelabelManager = {
            getConfig: async (id) => {
                if (id === 'aB3xY9' || id === FAKE_KEY_TENANT_A) {
                    return { success: true, settings: { primaryColor: '#111111', secondaryColor: '#aaaaaa', companyName: 'Loja A' } };
                }
                if (id === 'bEtA02' || id === FAKE_KEY_TENANT_B) {
                    return { success: true, settings: { primaryColor: '#222222', secondaryColor: '#bbbbbb', companyName: 'Loja B' } };
                }
                return null;
            }
        };

        const schedulingManager = { generatePublicHash: () => 'cal-a' };
        const validateApiKey = async (key) => {
            if (key === FAKE_KEY_TENANT_A) return { success: true, tenant: { id: TENANT_A_ID, status: 'active' } };
            if (key === FAKE_KEY_TENANT_B) return { success: true, tenant: { id: TENANT_B_ID, status: 'active' } };
            return { success: false, reasonCode: 'INVALID_KEY' };
        };
        const getShortUrl = async (code) => {
            if (code === 'aB3xY9') {
                return { short_code: 'aB3xY9', api_key: FAKE_KEY_TENANT_A, tenant_uuid: TENANT_A_ID, status: 'active' };
            }
            if (code === 'bEtA02') {
                return { short_code: 'bEtA02', api_key: FAKE_KEY_TENANT_B, tenant_uuid: TENANT_B_ID, status: 'active' };
            }
            return null;
        };

        const deps = {
            whitelabelManager,
            schedulingManager,
            resolvePublicAssistantContext: (identifier, resolveDeps) => resolvePublicAssistantContext(identifier, {
                CacheManager: { get: async () => null },
                DatabaseHelpers: { getShortUrl },
                ShortUrlGenerator,
                validateApiKey,
                schedulingManager,
                ...resolveDeps
            })
        };

        const byShortCodeA = await resolvePublicWhitelabelConfig('aB3xY9', deps);
        expect(byShortCodeA.ok).toBe(true);
        expect(byShortCodeA.config.companyName).toBe('Loja A');
        expect(byShortCodeA.config.primaryColor).toBe('#111111');
        expect(byShortCodeA.config).not.toHaveProperty('_internalApiKey');

        const byShortCodeB = await resolvePublicWhitelabelConfig('bEtA02', deps);
        expect(byShortCodeB.ok).toBe(true);
        expect(byShortCodeB.config.companyName).toBe('Loja B');

        const byApiKeyB = await resolvePublicWhitelabelConfig(FAKE_KEY_TENANT_B, deps);
        expect(byApiKeyB.ok).toBe(true);
        expect(byApiKeyB.config.companyName).toBe('Loja B');

        const byUuid = await resolvePublicWhitelabelConfig(TENANT_A_ID, deps);
        expect(byUuid.ok).toBe(false);
        expect(byUuid.status).toBe(404);

        const handler = createPublicWhitelabelHandler(deps);
        const res = { status: jest.fn(() => res), json: jest.fn() };
        await handler({ params: { chatbotId: 'aB3xY9' } }, res);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            success: true,
            config: expect.objectContaining({ companyName: 'Loja A' })
        }));
        const body = res.json.mock.calls[0][0];
        expect(JSON.stringify(body)).not.toContain(FAKE_KEY_TENANT_A);
    });

    test('createPublicAssistantMiddleware restringe escopo às 5 rotas públicas de visitante, popula req.tenantId (billing) e nunca toca req.session', async () => {
        const mwCacheClient = createMemoryRedisMock();
        const mw = createPublicAssistantMiddleware({
            featureFlags,
            CacheManager: { get: async () => null },
            cacheClient: mwCacheClient,
            DatabaseHelpers: {
                getShortUrl: async (code) => {
                    if (code === 'aB3xY9') {
                        return {
                            short_code: 'aB3xY9',
                            api_key: FAKE_KEY_TENANT_A,
                            tenant_uuid: TENANT_A_ID,
                            robot_name: 'Consultora Ana',
                            status: 'active'
                        };
                    }
                    if (code === 'bEtA02') {
                        return {
                            short_code: 'bEtA02',
                            api_key: FAKE_KEY_TENANT_B,
                            tenant_uuid: TENANT_B_ID,
                            robot_name: 'Vendedor Beta',
                            status: 'active'
                        };
                    }
                    return null;
                }
            },
            ShortUrlGenerator,
            validateApiKey: async (key) => {
                if (key === FAKE_KEY_TENANT_A) return { success: true, tenant: { id: TENANT_A_ID, name: 'Empresa A', status: 'active' } };
                if (key === FAKE_KEY_TENANT_B) return { success: true, tenant: { id: TENANT_B_ID, name: 'Empresa B', status: 'active' } };
                return { success: false, reasonCode: 'INVALID_KEY' };
            },
            schedulingManager: { generatePublicHash: () => '0123456789abcdef' }
        });

        const makeRes = () => {
            const r = { statusCode: 200, body: null };
            r.status = (c) => { r.statusCode = c; return r; };
            r.json = (b) => { r.body = b; return r; };
            return r;
        };

        // Todas as 5 rotas públicas em POST aceitam shortCode
        for (const p of Array.from(PUBLIC_VISITOR_API_PATHS)) {
            const req = { method: 'POST', path: p, headers: {}, query: {}, body: { shortCode: 'aB3xY9' }, session: {} };
            const res = makeRes();
            let nextCalled = false;
            await mw(req, res, () => { nextCalled = true; });

            expect(nextCalled).toBe(true);
            expect(req._publicAssistantAuthorized).toBe(true);
            expect(req.cliente.id).toBe(TENANT_A_ID);
            expect(req.tenantId).toBe(TENANT_A_ID);
            expect(req.billingApiKey).toBe(FAKE_KEY_TENANT_A);
            expect(req.session.validatedApiKey).toBeUndefined();
            expect(req.session.tenantId).toBeUndefined();
            expect(req.body.apiKey).toBeUndefined();
        }

        // Credencial V1 direta resolve o tenant canônico e mantém a credencial de billing separada.
        const directKeyReq = {
            method: 'POST',
            path: '/api/chat-universal',
            headers: { 'x-api-key': FAKE_KEY_TENANT_A },
            query: {},
            body: {},
            session: {}
        };
        const directKeyRes = makeRes();
        let directKeyNext = false;
        await mw(directKeyReq, directKeyRes, () => { directKeyNext = true; });
        expect(directKeyNext).toBe(true);
        expect(directKeyReq.tenantId).toBe(TENANT_A_ID);
        expect(directKeyReq.billingApiKey).toBe(FAKE_KEY_TENANT_A);
        expect(directKeyReq.cliente.id).toBe(TENANT_A_ID);
        expect(directKeyReq.session.validatedApiKey).toBeUndefined();

        // Rotas administrativas/privadas/GET NEVER recebem autorização do middleware público, mesmo tentando spoofing
        const privilegedPaths = [
            ['POST', '/validate-api-key'],
            ['GET', '/app'],
            ['GET', '/admin/leads'],
            ['GET', '/api/assistants'],
            ['DELETE', '/api/assistants/123'],
            ['POST', '/api/billing/create-checkout'],
            ['GET', '/api/availability'],
            ['GET', '/api/process-chat-inteligente']
        ];
        for (const [method, p] of privilegedPaths) {
            const req = {
                method,
                path: p,
                headers: {},
                query: { shortCode: 'aB3xY9', wlId: 'aB3xY9' },
                body: { shortCode: 'aB3xY9', _publicAssistantAuthorized: true },
                session: {}
            };
            const res = makeRes();
            let nextCalled = false;
            await mw(req, res, () => { nextCalled = true; });
            expect(nextCalled).toBe(true);
            expect(req._publicAssistantAuthorized).toBe(false);
            expect(req.cliente).toBeUndefined();
            expect(req.session.validatedApiKey).toBeUndefined();
        }

        // Conflito cross-tenant: sessão/apiKey do Tenant B tentando usar shortCode do Tenant A -> 403
        const crossReq = {
            method: 'POST',
            path: '/api/process-chat-inteligente',
            headers: { 'x-api-key': FAKE_KEY_TENANT_B },
            query: {},
            body: { shortCode: 'aB3xY9' },
            session: {}
        };
        const crossRes = makeRes();
        let crossNext = false;
        await mw(crossReq, crossRes, () => { crossNext = true; });
        expect(crossNext).toBe(false);
        expect(crossRes.statusCode).toBe(403);

        // Conflito cross-tenant com pct_ opaco: Tenant A pct_ + x-api-key Tenant B ou shortCode Tenant B -> 403; rota privada com pct_ -> não autoriza
        const { token: pctTenantA } = await issuePublicChatToken({ tenantId: TENANT_A_ID, apiKey: FAKE_KEY_TENANT_A }, { cacheClient: mwCacheClient });
        const crossPctKeyReq = {
            method: 'POST',
            path: '/api/process-chat-inteligente',
            headers: { 'x-api-key': FAKE_KEY_TENANT_B },
            query: {},
            body: { publicChatToken: pctTenantA },
            session: {}
        };
        const crossPctKeyRes = makeRes();
        let crossPctKeyNext = false;
        await mw(crossPctKeyReq, crossPctKeyRes, () => { crossPctKeyNext = true; });
        expect(crossPctKeyNext).toBe(false);
        expect(crossPctKeyRes.statusCode).toBe(403);

        const crossPctShortReq = {
            method: 'POST',
            path: '/api/capture-lead',
            headers: {},
            query: {},
            body: { shortCode: 'bEtA02', publicChatToken: pctTenantA },
            session: {}
        };
        const crossPctShortRes = makeRes();
        let crossPctShortNext = false;
        await mw(crossPctShortReq, crossPctShortRes, () => { crossPctShortNext = true; });
        expect(crossPctShortNext).toBe(false);
        expect(crossPctShortRes.statusCode).toBe(403);

        const adminPctReq = {
            method: 'POST',
            path: '/validate-api-key',
            headers: {},
            query: {},
            body: { publicChatToken: pctTenantA },
            session: {}
        };
        const adminPctRes = makeRes();
        let adminPctNext = false;
        await mw(adminPctReq, adminPctRes, () => { adminPctNext = true; });
        expect(adminPctNext).toBe(true);
        expect(adminPctReq._publicAssistantAuthorized).toBe(false);
        expect(adminPctReq.session.validatedApiKey).toBeUndefined();

        // Rollback via Feature Flag: desabilitada -> 503 sem vazar apiKey
        featureFlags.disable('FEATURE_PUBLIC_ASSISTANT_CONTEXT');
        expect(featureFlags.isEnabled('FEATURE_PUBLIC_ASSISTANT_CONTEXT')).toBe(false);
        const flagReq = { method: 'POST', path: '/api/capture-lead', headers: {}, query: {}, body: { shortCode: 'aB3xY9' }, session: {} };
        const flagRes = makeRes();
        let flagNext = false;
        await mw(flagReq, flagRes, () => { flagNext = true; });
        expect(flagNext).toBe(false);
        expect(flagRes.statusCode).toBe(503);
        expect(JSON.stringify(flagRes.body)).not.toContain(FAKE_KEY_TENANT_A);
        featureFlags.overrides.delete('FEATURE_PUBLIC_ASSISTANT_CONTEXT');
    });
});

describe('P0 Segurança — Auditoria de Widget e Código Fonte Público', () => {
    test('generateModernWidgetScript (public/widget-inline-generator.js) gera snippet sem expor apiKey', () => {
        const snippet = generateModernWidgetScript({
            robotName: 'Consultora Ana',
            salesUrl: 'https://loja.exemplo/produto',
            instructions: 'Responder com simpatia',
            primaryColor: '#3b82f6',
            shortCode: 'aB3xY9',
            calendarHash: '0123456789abcdef',
            apiKey: FAKE_KEY_TENANT_A
        });

        expect(snippet).toContain('shortCode: "aB3xY9"');
        expect(snippet).toContain('calendarHash: "0123456789abcdef"');
        expect(snippet).not.toContain(FAKE_KEY_TENANT_A);
        expect(snippet).not.toMatch(/apiKey\s*:/);
    });

    test('Arquivos públicos HTML/JS não contêm chaves LMV7/lm_live hardcoded nem construtores ?apiKey= em links públicos', () => {
        const filesToCheck = [
            'public/widget.js',
            'public/widget-v2.js',
            'public/widget-inline-generator.js',
            'public/app_scripts.js',
            'public/chat.html',
            'public/demo-widget-v2.html',
            'public/test-widget-inline.html',
            'public/widget-inline-final.html'
        ];

        for (const rel of filesToCheck) {
            const content = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
            expect(content).not.toMatch(/LMV7-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/);
            expect(content).not.toMatch(/lm_live_[a-f0-9]{16,}/);
        }

        // index_app.html não pode gerar URLs de chatbot ou widgets com apiKey (ignora apenas placeholder de input do dono)
        const indexApp = fs.readFileSync(path.join(ROOT_DIR, 'public/index_app.html'), 'utf8');
        const indexAppWithoutPlaceholder = indexApp.replace(/Ex:\s*LMV7-XXXX-XXXX-XXXX/g, '');
        expect(indexAppWithoutPlaceholder).not.toMatch(/LMV7-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/);
        expect(indexAppWithoutPlaceholder).not.toMatch(/lm_live_[a-f0-9]{16,}/);
        expect(indexApp).not.toContain("el.href = path + '?apiKey='");
        expect(indexApp).toContain("params.set('wlId', resolvedShortCode)");
        expect(indexApp).toContain("chatbotParams.set('wlId', resolvedShortCode)");
        expect(indexApp).toContain('shortCode: "${safeShortCode}"');

        // chat.html remove apiKey da query via history.replaceState
        const chatHtml = fs.readFileSync(path.join(ROOT_DIR, 'public/chat.html'), 'utf8');
        expect(chatHtml).toContain("cleanParams.delete('apiKey')");
        expect(chatHtml).toContain('shortCode: publicWlId || undefined');

        // demo/test html não constroem popup URL com ?apiKey=
        const testInline = fs.readFileSync(path.join(ROOT_DIR, 'public/test-widget-inline.html'), 'utf8');
        const widgetFinal = fs.readFileSync(path.join(ROOT_DIR, 'public/widget-inline-final.html'), 'utf8');
        expect(testInline).not.toContain('apiKey=${encodeURIComponent');
        expect(widgetFinal).not.toContain('apiKey=${encodeURIComponent');
    });

    test('widget-token.js restringe resolveWidgetToken a PUBLIC_VISITOR_API_PATHS e nunca injeta req.body.apiKey nem req.session', () => {
        const widgetTokenSrc = fs.readFileSync(path.join(ROOT_DIR, 'widget-token.js'), 'utf8');
        expect(widgetTokenSrc).toContain('PUBLIC_VISITOR_API_PATHS.has(req.path)');
        expect(widgetTokenSrc).toContain("if (req.method !== 'POST'");
        expect(widgetTokenSrc).toContain('req._publicAssistantAuthorized = true');
        expect(widgetTokenSrc).not.toMatch(/req\.body\.apiKey\s*=/);
        expect(widgetTokenSrc).not.toMatch(/req\.session\.(?:validatedApiKey|tenantId)\s*=/);
    });

    test('server.js e public-assistant-context.js não codificam nem emitem apiKey dentro de pct_', () => {
        const ctxSrc = fs.readFileSync(path.join(ROOT_DIR, 'lib/public-assistant-context.js'), 'utf8');
        expect(ctxSrc).toContain('crypto.randomBytes(32)');
        expect(ctxSrc).not.toContain('signPublicChatToken');
        expect(ctxSrc).not.toContain('payloadB64');

        const serverSrc = fs.readFileSync(path.join(ROOT_DIR, 'server.js'), 'utf8');
        expect(serverSrc).toContain('morgan.token("url", (req) => redactSecretsFromUrl(');
        expect(serverSrc).toContain('morgan.token("referrer", (req) => redactSecretsFromUrl(');
        expect(serverSrc).toContain("'FEATURE_PUBLIC_ASSISTANT_CONTEXT'");
        expect(serverSrc).toContain('const longUrl = `/chatbot?${params.toString()}`;');
        expect(serverSrc).toContain('wlId: shortCode');
        expect(serverSrc).toContain("res.redirect(`/chatbot?${params.toString()}`)");
        expect(serverSrc).toContain('await issuePublicChatToken(');
        expect(serverSrc).not.toContain('signPublicChatToken');
        // Não deve mais existir construção direta `&apiKey=` em generateFullChatbotHTML / create-short-url
        expect(serverSrc).not.toContain('&apiKey=${encodeURIComponent(apiKey)}');
        expect(serverSrc).not.toContain('/api/availability?apiKey=');
    });
});
