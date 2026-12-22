/**
 * Testes Unitários P3.2-A (Rodada Corretiva) — Autorização Canônica Multi-Tenant e Hardening Fail-Closed
 * Execução pura em memória/mocks e diretórios temporários isolados sem acessar data/linkmagico.db*.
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

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const bcrypt = require('bcryptjs');

const {
    RESOURCE_STATUS_POLICY,
    isSafeResourceIdentifier,
    assertSafeContainedPath,
    sanitizeContentDispositionSegment,
    extractAuthenticatedIdentity,
    isRecordActive,
    recordBelongsToTenant,
    createStrictDbQueryAdapter,
    resolveCanonicalChatbotOwnership,
    createCanonicalChatbotOwnershipMiddleware,
    resolveBillingApiKeyForOwner,
    validateCheckoutReturnUrl
} = require('../../lib/chatbot-ownership');

describe('P3.2-A — lib/chatbot-ownership.js, KB, Billing e CSV (Rodada Corretiva)', () => {
    const UUID_A = '11111111-1111-4111-8111-111111111111';
    const UUID_B = '22222222-2222-4222-8222-222222222222';
    const UUID_NO_V1 = '44444444-4444-4444-8444-444444444444';
    const UUID_GHOST = '99999999-9999-4999-8999-999999999999';
    const KEY_A = 'LMV7-TSTA-1111-AAAA';
    const KEY_B = 'LMV7-TSTB-2222-BBBB';
    const KEY_V2_VALID = 'lm_live_validkey_32a_0000000001';
    const KEY_V2_REVOKED = 'lm_live_revoked_32a_0000000002';
    const KEY_V2_EXPIRED = 'lm_test_expired_32a_0000000003';
    const KEY_V2_FOREIGN = 'lm_live_foreign_32a_0000000004';
    const KEY_V2_NO_TENANT = 'lm_live_notenan_32a_0000000005';
    const KEY_V2_INACTIVE_TENANT = 'lm_live_inactte_32a_0000000006';

    let HASH_V2_VALID;
    let HASH_V2_REVOKED;
    let HASH_V2_EXPIRED;
    let HASH_V2_FOREIGN;
    let HASH_V2_NO_TENANT;
    let HASH_V2_INACTIVE_TENANT;

    beforeAll(() => {
        HASH_V2_VALID = bcrypt.hashSync(KEY_V2_VALID, 4);
        HASH_V2_REVOKED = bcrypt.hashSync(KEY_V2_REVOKED, 4);
        HASH_V2_EXPIRED = bcrypt.hashSync(KEY_V2_EXPIRED, 4);
        HASH_V2_FOREIGN = bcrypt.hashSync(KEY_V2_FOREIGN, 4);
        HASH_V2_NO_TENANT = bcrypt.hashSync(KEY_V2_NO_TENANT, 4);
        HASH_V2_INACTIVE_TENANT = bcrypt.hashSync(KEY_V2_INACTIVE_TENANT, 4);
    });

    const reqTenantA = { cliente: { id: UUID_A, apiKey: KEY_A } };
    const reqTenantB = { cliente: { id: UUID_B, apiKey: KEY_B } };

    function createRichMockDb(overrides = {}) {
        const tenants = overrides.tenants || {
            [UUID_A]: { id: UUID_A, name: 'Tenant A', plan: 'business', status: 'active' },
            [UUID_B]: { id: UUID_B, name: 'Tenant B', plan: 'business', status: 'active' },
            [UUID_NO_V1]: { id: UUID_NO_V1, name: 'Tenant V2 Only', plan: 'pro', status: 'active' },
            '55555555-5555-4555-8555-555555555555': { id: '55555555-5555-4555-8555-555555555555', name: 'Inactive Tenant', plan: 'free', status: 'suspended' }
        };

        const apiKeys = overrides.apiKeys || {
            [KEY_A]: { id: 'ka', tenant_id: UUID_A, key_value: KEY_A, key_hash: crypto.createHash('sha256').update(KEY_A).digest('hex'), active: 1 },
            [KEY_B]: { id: 'kb', tenant_id: UUID_B, key_value: KEY_B, key_hash: crypto.createHash('sha256').update(KEY_B).digest('hex'), active: 1 },
            'LMV7-INACT-V1': { id: 'ki', tenant_id: UUID_A, key_value: 'LMV7-INACT-V1', key_hash: crypto.createHash('sha256').update('LMV7-INACT-V1').digest('hex'), active: 0 },
            'LMV7-SUSPTEN-V1': { id: 'ks', tenant_id: '55555555-5555-4555-8555-555555555555', key_value: 'LMV7-SUSPTEN-V1', key_hash: crypto.createHash('sha256').update('LMV7-SUSPTEN-V1').digest('hex'), active: 1 }
        };

        const apiKeysV2 = overrides.apiKeysV2 || [
            { id: 1, key_prefix: KEY_V2_VALID.substring(0, 12), key_hash: HASH_V2_VALID, tenant_id: UUID_A, status: 'active', expires_at: null, scopes: ['*'], allowed_ips: [], allowed_domains: [] },
            { id: 2, key_prefix: KEY_V2_REVOKED.substring(0, 12), key_hash: HASH_V2_REVOKED, tenant_id: UUID_A, status: 'revoked', expires_at: null, scopes: ['*'], allowed_ips: [], allowed_domains: [] },
            { id: 3, key_prefix: KEY_V2_EXPIRED.substring(0, 12), key_hash: HASH_V2_EXPIRED, tenant_id: UUID_A, status: 'active', expires_at: '2020-01-01T00:00:00.000Z', scopes: ['*'], allowed_ips: [], allowed_domains: [] },
            { id: 4, key_prefix: KEY_V2_FOREIGN.substring(0, 12), key_hash: HASH_V2_FOREIGN, tenant_id: UUID_B, status: 'active', expires_at: null, scopes: ['*'], allowed_ips: [], allowed_domains: [] },
            { id: 5, key_prefix: KEY_V2_NO_TENANT.substring(0, 12), key_hash: HASH_V2_NO_TENANT, tenant_id: UUID_GHOST, status: 'active', expires_at: null, scopes: ['*'], allowed_ips: [], allowed_domains: [] },
            { id: 6, key_prefix: KEY_V2_INACTIVE_TENANT.substring(0, 12), key_hash: HASH_V2_INACTIVE_TENANT, tenant_id: '55555555-5555-4555-8555-555555555555', status: 'active', expires_at: null, scopes: ['*'], allowed_ips: [], allowed_domains: [] }
        ];

        const shortUrls = overrides.shortUrls || {
            scA: { short_code: 'scA', tenant_uuid: UUID_A, api_key: KEY_A, status: 'active' },
            scB: { short_code: 'scB', tenant_uuid: UUID_B, api_key: KEY_B, status: 'active' },
            scLegacyA: { short_code: 'scLegacyA', tenant_uuid: null, api_key: KEY_A, status: 'active' },
            scAmb: { short_code: 'scAmb', tenant_uuid: null, api_key: '', status: 'active' },
            scInactA: { short_code: 'scInactA', tenant_uuid: UUID_A, api_key: KEY_A, status: 'inactive' }
        };

        const chatbots = overrides.chatbots || {
            cbA: { id: 'cbA', tenant_uuid: UUID_A, api_key: KEY_A, status: 'active' }
        };

        const assistants = overrides.assistants || {
            asstA: { id: 'asstA', api_key: KEY_A, status: 'active' }
        };

        return {
            async get(sql, params) {
                const target = params && params[0];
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
            async all(sql, params) {
                const target = params && params[0];
                if (sql.includes('FROM api_keys_v2 WHERE key_prefix')) {
                    return apiKeysV2.filter((r) => r.key_prefix === target);
                }
                if (sql.includes('FROM api_keys WHERE tenant_id')) {
                    return Object.values(apiKeys).filter((r) => r.tenant_id === target);
                }
                return [];
            }
        };
    }

    test('identificadores seguros e Content-Disposition', () => {
        expect(isSafeResourceIdentifier('scA_123-ok')).toBe(true);
        expect(isSafeResourceIdentifier(KEY_A)).toBe(true);
        expect(isSafeResourceIdentifier('default')).toBe(false);
        expect(isSafeResourceIdentifier('DEFAULT')).toBe(false);
        expect(isSafeResourceIdentifier('../secret')).toBe(false);
        expect(isSafeResourceIdentifier('Bot Alpha')).toBe(false);
        expect(sanitizeContentDispositionSegment('scA" ; filename="x')).toBe('scA____filename__x');
        expect(sanitizeContentDispositionSegment('')).toBe('export');
    });

    test('extractAuthenticatedIdentity lê apenas req.cliente e req.session e sinaliza inconsistência', () => {
        expect(extractAuthenticatedIdentity({
            headers: { 'x-api-key': KEY_B },
            body: { chatbotId: KEY_B },
            cliente: { id: UUID_A, apiKey: KEY_A }
        })).toEqual({
            authenticatedTenantId: UUID_A,
            authenticatedApiKey: KEY_A,
            inconsistentIdentity: false
        });
    });

    describe('Autoidentidade V1, V2, UUID e falhas de banco (Ponto 3.2)', () => {
        test('V1 válida -> 200; V1 inexistente -> 401; V1 inativa -> 401; V1 com tenant suspenso -> 403', async () => {
            const db = createRichMockDb();
            expect((await resolveCanonicalChatbotOwnership({ req: reqTenantA, candidateId: KEY_A, DatabaseHelpers: db })).status).toBe(200);
            expect((await resolveCanonicalChatbotOwnership({ req: { cliente: { id: UUID_A, apiKey: 'LMV7-GHOST-KEY' } }, candidateId: 'LMV7-GHOST-KEY', DatabaseHelpers: db })).status).toBe(401);
            expect((await resolveCanonicalChatbotOwnership({ req: { cliente: { id: UUID_A, apiKey: 'LMV7-INACT-V1' } }, candidateId: 'LMV7-INACT-V1', DatabaseHelpers: db })).status).toBe(401);
            expect((await resolveCanonicalChatbotOwnership({ req: { cliente: { id: '55555555-5555-4555-8555-555555555555', apiKey: 'LMV7-SUSPTEN-V1' } }, candidateId: 'LMV7-SUSPTEN-V1', DatabaseHelpers: db })).status).toBe(403);
        });

        test('V2 válida -> 200 (sem exigir registro em api_keys); V2 inexistente/revogada/expirada -> 401; V2 tenant inexistente/inativo -> 404/403', async () => {
            const db = createRichMockDb();
            const okV2 = await resolveCanonicalChatbotOwnership({ req: { cliente: { id: UUID_A, apiKey: KEY_V2_VALID } }, candidateId: KEY_V2_VALID, DatabaseHelpers: db });
            expect(okV2.authorized).toBe(true);
            expect(okV2.scopeType).toBe('tenant_api_key_v2');

            expect((await resolveCanonicalChatbotOwnership({ req: { cliente: { id: UUID_A, apiKey: 'lm_live_missing_000000' } }, candidateId: 'lm_live_missing_000000', DatabaseHelpers: db })).status).toBe(401);
            expect((await resolveCanonicalChatbotOwnership({ req: { cliente: { id: UUID_A, apiKey: KEY_V2_REVOKED } }, candidateId: KEY_V2_REVOKED, DatabaseHelpers: db })).status).toBe(401);
            expect((await resolveCanonicalChatbotOwnership({ req: { cliente: { id: UUID_A, apiKey: KEY_V2_EXPIRED } }, candidateId: KEY_V2_EXPIRED, DatabaseHelpers: db })).status).toBe(401);
            expect((await resolveCanonicalChatbotOwnership({ req: { cliente: { id: UUID_GHOST, apiKey: KEY_V2_NO_TENANT } }, candidateId: KEY_V2_NO_TENANT, DatabaseHelpers: db })).status).toBe(404);
            expect((await resolveCanonicalChatbotOwnership({ req: { cliente: { id: '55555555-5555-4555-8555-555555555555', apiKey: KEY_V2_INACTIVE_TENANT } }, candidateId: KEY_V2_INACTIVE_TENANT, DatabaseHelpers: db })).status).toBe(403);

            // Chave V2 de outro tenant enviada como recurso -> 403
            expect((await resolveCanonicalChatbotOwnership({ req: reqTenantA, candidateId: KEY_V2_FOREIGN, DatabaseHelpers: db })).status).toBe(403);
        });

        test('UUID próprio exige confirmação efetiva em tenants (inexistente -> 404; suspenso -> 403; apenas getShortUrl -> 503)', async () => {
            const db = createRichMockDb();
            expect((await resolveCanonicalChatbotOwnership({ req: reqTenantA, candidateId: UUID_A, DatabaseHelpers: db })).status).toBe(200);
            expect((await resolveCanonicalChatbotOwnership({ req: { cliente: { id: UUID_GHOST, apiKey: null } }, candidateId: UUID_GHOST, DatabaseHelpers: db })).status).toBe(404);
            expect((await resolveCanonicalChatbotOwnership({ req: { cliente: { id: '55555555-5555-4555-8555-555555555555', apiKey: null } }, candidateId: '55555555-5555-4555-8555-555555555555', DatabaseHelpers: db })).status).toBe(403);

            // Ausência de helper get/query mesmo quando getShortUrl existe -> 503 para autoidentidade
            const onlyShortUrlDb = { getShortUrl: async () => null };
            expect((await resolveCanonicalChatbotOwnership({ req: reqTenantA, candidateId: KEY_A, DatabaseHelpers: onlyShortUrlDb })).status).toBe(503);
            expect((await resolveCanonicalChatbotOwnership({ req: reqTenantA, candidateId: UUID_A, DatabaseHelpers: onlyShortUrlDb })).status).toBe(503);

            // Banco lançando exceção -> 503
            const failingDb = { get: async () => { throw new Error('DB down'); } };
            expect((await resolveCanonicalChatbotOwnership({ req: reqTenantA, candidateId: KEY_A, DatabaseHelpers: failingDb })).status).toBe(503);
            expect((await resolveCanonicalChatbotOwnership({ req: reqTenantA, candidateId: UUID_A, DatabaseHelpers: failingDb })).status).toBe(503);
        });
    });

    describe('Consistência dos campos de tenant e middleware fail-closed (Pontos 3.4 e 3.5)', () => {
        test('recordBelongsToTenant trata tenant_uuid vazio, divergência entre tenant_uuid e tenant_id, e legado', () => {
            expect(recordBelongsToTenant({ tenant_uuid: '', tenant_id: UUID_A, api_key: KEY_B }, { authenticatedTenantId: UUID_A, authenticatedApiKey: KEY_A })).toBe(true);
            expect(recordBelongsToTenant({ tenant_uuid: '', tenant_id: UUID_B, api_key: KEY_A }, { authenticatedTenantId: UUID_A, authenticatedApiKey: KEY_A })).toBe(false);
            expect(recordBelongsToTenant({ tenant_uuid: UUID_A, tenant_id: UUID_B, api_key: KEY_A }, { authenticatedTenantId: UUID_A, authenticatedApiKey: KEY_A })).toBe(false);
            expect(recordBelongsToTenant({ tenant_uuid: UUID_A, tenant_id: UUID_A, api_key: KEY_B }, { authenticatedTenantId: UUID_A, authenticatedApiKey: KEY_A })).toBe(true);
            expect(recordBelongsToTenant({ tenant_uuid: null, tenant_id: null, api_key: KEY_A }, { authenticatedTenantId: UUID_A, authenticatedApiKey: KEY_A })).toBe(true);
            expect(recordBelongsToTenant({ tenant_uuid: null, tenant_id: '', api_key: KEY_B }, { authenticatedTenantId: UUID_A, authenticatedApiKey: KEY_A })).toBe(false);
        });

        test('middleware captura exceção de getDatabaseHelpers() e responde HTTP 503 JSON sem chamar next()', async () => {
            const mw = createCanonicalChatbotOwnershipMiddleware({
                getDatabaseHelpers: () => { throw new Error('DB registry unavailable'); },
                paramName: 'chatbotId'
            });
            const next = jest.fn();
            const jsonMock = jest.fn();
            const res = { status: jest.fn(() => ({ json: jsonMock })) };
            await mw({ ...reqTenantA, params: { chatbotId: 'scA' } }, res, next);
            expect(next).not.toHaveBeenCalled();
            expect(res.status).toHaveBeenCalledWith(503);
            expect(jsonMock).toHaveBeenCalledWith(expect.objectContaining({ success: false }));
        });
    });

    describe('Billing (Ponto 3.3) — Nunca retornar UUID como fallback de API Key', () => {
        test('resolveBillingApiKeyForOwner retorna V1 ativa vinculada e rejeita quando inexistente ou DB falha', async () => {
            const db = createRichMockDb();

            const resV1 = await resolveBillingApiKeyForOwner({ ownerTenantId: UUID_A, ownerApiKey: null }, db);
            expect(resV1).toEqual({ ok: true, apiKey: KEY_A });

            const resV2WithV1 = await resolveBillingApiKeyForOwner({ ownerTenantId: UUID_A, ownerApiKey: KEY_V2_VALID }, db);
            expect(resV2WithV1).toEqual({ ok: true, apiKey: KEY_A });

            // Tenant sem nenhuma API Key V1 ativa -> erro 422 explícito (nunca UUID!)
            const resNoV1 = await resolveBillingApiKeyForOwner({ ownerTenantId: UUID_NO_V1, ownerApiKey: null, chatbotId: UUID_NO_V1 }, db);
            expect(resNoV1.ok).toBe(false);
            expect(resNoV1.status).toBe(422);
            expect(resNoV1.apiKey).toBeUndefined();

            // Tenant apenas com chave V1 inativa -> rejeitado (422)
            const dbOnlyInactiveKey = createRichMockDb({
                apiKeys: {
                    'LMV7-INACT-ONLY': { id: 'konly', tenant_id: UUID_NO_V1, key_value: 'LMV7-INACT-ONLY', active: 0 }
                }
            });
            const resInactiveOnly = await resolveBillingApiKeyForOwner({ ownerTenantId: UUID_NO_V1, ownerApiKey: 'LMV7-INACT-ONLY' }, dbOnlyInactiveKey);
            expect(resInactiveOnly.ok).toBe(false);
            expect(resInactiveOnly.status).toBe(422);

            // Falha no DB -> 503
            const failingDb = { get: async () => { throw new Error('DB outage'); } };
            const resFail = await resolveBillingApiKeyForOwner({ ownerTenantId: UUID_A, ownerApiKey: KEY_A }, failingDb);
            expect(resFail.ok).toBe(false);
            expect(resFail.status).toBe(503);
        });

        test('resolveBillingApiKeyForOwner nao aceita V2-only, key_value UUID, hash divergente ou credencial de outro tenant', async () => {
            const sha = (v) => crypto.createHash('sha256').update(v).digest('hex');
            const db = createRichMockDb();

            // V2-only não deve cair em fallback UUID/V2 para billing.
            const dbV2Only = createRichMockDb({
                apiKeys: {},
                apiKeysV2: [{
                    id: 9,
                    key_prefix: KEY_V2_VALID.substring(0, 12),
                    key_hash: HASH_V2_VALID,
                    tenant_id: UUID_NO_V1,
                    status: 'active',
                    expires_at: null,
                    scopes: ['*'],
                    allowed_ips: [],
                    allowed_domains: []
                }]
            });
            const resV2Only = await resolveBillingApiKeyForOwner({ ownerTenantId: UUID_NO_V1, ownerApiKey: KEY_V2_VALID }, dbV2Only);
            expect(resV2Only.ok).toBe(false);
            expect(resV2Only.status).toBe(422);
            expect(resV2Only.apiKey).toBeUndefined();

            // key_value igual ao tenant UUID não é credencial V1 válida.
            const dbUuidKeyValue = createRichMockDb({
                apiKeys: {
                    [UUID_A]: {
                        id: 'kuuid',
                        tenant_id: UUID_A,
                        key_value: UUID_A,
                        key_hash: sha(UUID_A),
                        active: 1
                    }
                }
            });
            const resUuidKey = await resolveBillingApiKeyForOwner({ ownerTenantId: UUID_A, ownerApiKey: null }, dbUuidKeyValue);
            expect(resUuidKey.ok).toBe(false);
            expect(resUuidKey.status).toBe(422);
            expect(resUuidKey.apiKey).toBeUndefined();

            // key_value com hash divergente não é credencial V1 válida.
            const dbHashMismatch = createRichMockDb({
                apiKeys: {
                    [KEY_A]: {
                        id: 'kmismatch',
                        tenant_id: UUID_A,
                        key_value: KEY_A,
                        key_hash: sha(KEY_B),
                        active: 1
                    }
                }
            });
            const resMismatch = await resolveBillingApiKeyForOwner({ ownerTenantId: UUID_A, ownerApiKey: null }, dbHashMismatch);
            expect(resMismatch.ok).toBe(false);
            expect(resMismatch.status).toBe(422);
            expect(resMismatch.apiKey).toBeUndefined();

            // Candidata V1 pertencente a outro tenant não é aceita.
            const resCrossCandidate = await resolveBillingApiKeyForOwner({ ownerTenantId: UUID_NO_V1, ownerApiKey: KEY_A }, db);
            expect(resCrossCandidate.ok).toBe(false);
            expect(resCrossCandidate.status).toBe(422);
            expect(resCrossCandidate.apiKey).toBeUndefined();
        });
    });

    describe('Checkout URL Allowlist (Ponto 3.6) — Localhost bloqueado em produção', () => {
        test('permite domínios oficiais em produção, rejeita localhost/127.0.0.1 em produção e permite em dev', () => {
            expect(validateCheckoutReturnUrl('https://linkmagico.app.br/app?ok=1', { nodeEnv: 'production' }).valid).toBe(true);
            expect(validateCheckoutReturnUrl('https://www.linkmagico.app.br/cancel', { nodeEnv: 'production' }).valid).toBe(true);

            // Produção DEVE rejeitar localhost e 127.0.0.1
            expect(validateCheckoutReturnUrl('http://localhost:3000/ok', { nodeEnv: 'production' }).valid).toBe(false);
            expect(validateCheckoutReturnUrl('http://localhost:8080/ok', { nodeEnv: 'production' }).valid).toBe(false);
            expect(validateCheckoutReturnUrl('http://127.0.0.1:3000/ok', { nodeEnv: 'production' }).valid).toBe(false);
            expect(validateCheckoutReturnUrl('http://127.0.0.1/ok', { nodeEnv: 'production' }).valid).toBe(false);
            expect(validateCheckoutReturnUrl('http://localhost:3000/ok', { nodeEnv: 'production', env: { APP_URL: 'http://localhost:3000' } }).valid).toBe(false);

            // Desenvolvimento permite portas configuradas
            expect(validateCheckoutReturnUrl('http://localhost:3000/ok', { nodeEnv: 'development' }).valid).toBe(true);
            expect(validateCheckoutReturnUrl('http://localhost:8080/ok', { nodeEnv: 'development' }).valid).toBe(true);
            expect(validateCheckoutReturnUrl('http://127.0.0.1:3000/ok', { nodeEnv: 'development' }).valid).toBe(true);

            // Esquemas perigosos, credenciais e domínios externos continuam bloqueados
            expect(validateCheckoutReturnUrl('https://evil.example.com/phish', { nodeEnv: 'development' }).valid).toBe(false);
            expect(validateCheckoutReturnUrl('javascript:alert(1)', { nodeEnv: 'development' }).valid).toBe(false);
            expect(validateCheckoutReturnUrl('https://user:pass@linkmagico.app.br/', { nodeEnv: 'production' }).valid).toBe(false);
        });
    });

    describe('Contenção de diretórios e Knowledge Base (Ponto 3.7)', () => {
        test('assertSafeContainedPath bloqueia traversal, diretórios e symlinks (via fs real e mock lstat/realpath)', () => {
            const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-p32a-kb-'));
            try {
                const subDir = path.join(tmpBase, 'subdir.json');
                fs.mkdirSync(subDir);

                expect(assertSafeContainedPath(tmpBase, 'Dr. Silva - Clinica.json')).toBe(path.join(tmpBase, 'Dr. Silva - Clinica.json'));
                expect(() => assertSafeContainedPath(tmpBase, '../outside.json')).toThrow();
                expect(() => assertSafeContainedPath(tmpBase, 'a/b.json')).toThrow();
                expect(() => assertSafeContainedPath(tmpBase, 'subdir.json')).toThrow(/diretório|regular/i);

                // Teste determinístico de detecção de symlink independentemente de privilégio SeCreateSymbolicLinkPrivilege do Windows
                const symlinkTarget = path.join(tmpBase, 'sym.json');
                const origLstat = fs.lstatSync;
                const lstatSpy = jest.spyOn(fs, 'lstatSync').mockImplementation((p, ...rest) => {
                    if (path.resolve(String(p)) === path.resolve(symlinkTarget)) {
                        return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false };
                    }
                    return origLstat.call(fs, p, ...rest);
                });
                try {
                    expect(() => assertSafeContainedPath(tmpBase, 'sym.json')).toThrow(/Symlink/);
                } finally {
                    lstatSpy.mockRestore();
                }

                // Tentar criar symlink real se o SO permitir sem privilégio elevado
                const realSym = path.join(tmpBase, 'real_sym.json');
                let createdRealSym = false;
                try {
                    fs.symlinkSync(path.join(os.tmpdir(), 'outside_target.json'), realSym);
                    createdRealSym = true;
                } catch (_) {}
                if (createdRealSym) {
                    expect(() => assertSafeContainedPath(tmpBase, 'real_sym.json')).toThrow(/Symlink/);
                }
            } finally {
                fs.rmSync(tmpBase, { recursive: true, force: true });
            }
        });

        test('KnowledgeBaseManager valida antes de mutar Map/Postgres e saveKnowledgeBase retorna false em falha', async () => {
            const { knowledgeBaseManager } = require('../../knowledge-base');
            const origDataPath = knowledgeBaseManager.dataPath;
            const origUsePostgres = knowledgeBaseManager.usePostgres;
            const tmpKbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-p32a-kbm-'));
            const pgSpy = jest.spyOn(knowledgeBaseManager, 'saveToPostgres').mockResolvedValue(true);

            try {
                knowledgeBaseManager.dataPath = tmpKbDir;
                knowledgeBaseManager.usePostgres = true;
                knowledgeBaseManager.knowledgeBases.clear();

                // Traversal em qualquer ponto de escrita deve lançar antes de popular Map ou chamar saveToPostgres
                expect(() => knowledgeBaseManager.initializeKnowledgeBase('../evil')).toThrow();
                expect(knowledgeBaseManager.knowledgeBases.has('../evil')).toBe(false);
                expect(pgSpy).not.toHaveBeenCalled();

                expect(() => knowledgeBaseManager.addFAQ('../evil', 'P', 'R')).toThrow();
                expect(() => knowledgeBaseManager.addMultipleFAQs('../evil', [{ question: 'P', answer: 'R' }])).toThrow();
                expect(() => knowledgeBaseManager.addDocument('../evil', 'T', 'C')).toThrow();
                expect(() => knowledgeBaseManager.addManualEntry('../evil', 'T', 'C')).toThrow();
                expect(() => knowledgeBaseManager.addUrlSource('../evil', 'https://a.test', {})).toThrow();
                await expect(knowledgeBaseManager.removeEntry('../evil', '1', 'faq')).rejects.toThrow();
                expect(knowledgeBaseManager.knowledgeBases.size).toBe(0);
                expect(pgSpy).not.toHaveBeenCalled();

                // saveKnowledgeBase com ID inválido retorna false sem exceção não tratada
                expect(knowledgeBaseManager.saveKnowledgeBase('../evil')).toBe(false);
                expect(pgSpy).not.toHaveBeenCalled();

                // Falha de gravação FS (diretório como alvo) retorna false sem quebrar
                const dirCollision = path.join(tmpKbDir, 'dir_collision.json');
                fs.mkdirSync(dirCollision);
                knowledgeBaseManager.knowledgeBases.set('dir_collision', { faqs: [], documents: [], manualEntries: [], sources: [], totalEntries: 0 });
                expect(knowledgeBaseManager.saveKnowledgeBase('dir_collision')).toBe(false);
            } finally {
                pgSpy.mockRestore();
                knowledgeBaseManager.knowledgeBases.clear();
                knowledgeBaseManager.dataPath = origDataPath;
                knowledgeBaseManager.usePostgres = origUsePostgres;
                fs.rmSync(tmpKbDir, { recursive: true, force: true });
            }
        });
    });

    describe('Structured Leads CSV em memória (Ponto 3.8)', () => {
        test('exportToCSV rejeita ID inválido antes de SELECT, trata vazio e retorna CSV em memória sem filepath', async () => {
            const { structuredLeadsManager } = require('../../structured-leads');
            const leadsSpy = jest.spyOn(structuredLeadsManager, 'getLeads');

            try {
                const invalidRes = await structuredLeadsManager.exportToCSV('../bad');
                expect(invalidRes.success).toBe(false);
                expect(invalidRes.invalidId).toBe(true);
                expect(leadsSpy).not.toHaveBeenCalled();

                leadsSpy.mockResolvedValueOnce({ success: true, leads: [] });
                const emptyRes = await structuredLeadsManager.exportToCSV('scA_ok');
                expect(emptyRes.success).toBe(false);
                expect(emptyRes.empty).toBe(true);

                leadsSpy.mockResolvedValueOnce({
                    success: true,
                    leads: [{
                        id: 'l1',
                        name: 'Ana "QA"',
                        email: 'ana@example.invalid',
                        phone: '11999990000',
                        lead_score: 50,
                        lead_status: 'warm',
                        total_messages: 3,
                        created_at: '2026-12-09T10:00:00.000Z'
                    }]
                });
                const okRes = await structuredLeadsManager.exportToCSV('scA_ok');
                expect(okRes.success).toBe(true);
                expect(typeof okRes.csv).toBe('string');
                expect(okRes.csv).toContain('"Ana ""QA"""');
                expect(okRes.count).toBe(1);
                expect(okRes.filepath).toBeUndefined();
                expect(okRes.filename).toMatch(/^leads_scA_ok_\d+\.csv$/);

                // Neutralização de CSV Formula Injection (Ponto 1.1 / 4.3) sem alterar dados originais no banco
                const formulaLead = {
                    id: 'l_formula',
                    name: '=CMD|"/C calc"!A0',
                    email: '+SUM(1,1)@example.invalid',
                    phone: '-2+3+cmd|calc',
                    company: '@SUM(1+1)*cmd',
                    position: '\t=1+1',
                    website: '\r=HYPERLINK("https://evil.invalid","x")',
                    interest_product: '  =1+1',
                    interest_level: '\x00\x0b+2+2',
                    budget_range: '\x1b@IMPORTXML()',
                    lead_score: 80,
                    lead_status: 'hot',
                    total_messages: 4,
                    utm_source: '\n=2+2',
                    utm_medium: '\uFEFF=1+1',
                    notes: 'Linha1\r\n=CMD|"/C calc"!A0',
                    created_at: '2026-12-09T10:00:00.000Z'
                };
                const originalNameSnapshot = formulaLead.name;
                const originalUtmMediumSnapshot = formulaLead.utm_medium;
                leadsSpy.mockResolvedValueOnce({ success: true, leads: [formulaLead] });
                const formulaCsvRes = await structuredLeadsManager.exportToCSV('scA_ok');
                expect(formulaCsvRes.success).toBe(true);
                expect(formulaLead.name).toBe(originalNameSnapshot);
                expect(formulaLead.utm_medium).toBe(originalUtmMediumSnapshot);

                const csvLines = formulaCsvRes.csv.split('\n');
                expect(csvLines.length).toBe(2); // Multiline CRLF em notes não cria nova linha no CSV
                const dataRow = csvLines[1];
                expect(dataRow).toContain('"\'=CMD|""/C calc""!A0"');
                expect(dataRow).toContain('"\'+SUM(1,1)@example.invalid"');
                expect(dataRow).toContain('"\'-2+3+cmd|calc"');
                expect(dataRow).toContain('"\'@SUM(1+1)*cmd"');
                expect(dataRow).toContain('"\'\t=1+1"');
                expect(dataRow).toContain('"\' =HYPERLINK(""https://evil.invalid"",""x"")"');
                expect(dataRow).toContain('"\'  =1+1"');
                expect(dataRow).toContain('"\'+2+2"');
                expect(dataRow).toContain('"\'@IMPORTXML()"');
                expect(dataRow).toContain('"\' =2+2"');
                expect(dataRow).toContain('"\'\uFEFF=1+1"');
                expect(dataRow).toContain('"Linha1 =CMD|""/C calc""!A0"');
            } finally {
                leadsSpy.mockRestore();
            }
        });
    });

    describe('Identidade somente por API Key, sessão sem tenantId, divergência e política explícita de status (Pontos 1.2 e 1.5)', () => {
        test('V1 e V2 válidas sem tenantId/cliente.id resolvem tenant canônico no banco; sessão com apenas validatedApiKey funciona', async () => {
            const db = createRichMockDb();

            const authPermutations = [
                { label: 'V1 cliente.apiKey sem id', req: { cliente: { apiKey: KEY_A } }, key: KEY_A },
                { label: 'V2 cliente.apiKey sem id', req: { cliente: { apiKey: KEY_V2_VALID } }, key: KEY_V2_VALID },
                { label: 'V1 session.validatedApiKey sem tenantId', req: { session: { validatedApiKey: KEY_A } }, key: KEY_A },
                { label: 'V2 session.validatedApiKey sem tenantId', req: { session: { validatedApiKey: KEY_V2_VALID } }, key: KEY_V2_VALID }
            ];

            for (const item of authPermutations) {
                const selfRes = await resolveCanonicalChatbotOwnership({ req: item.req, candidateId: item.key, DatabaseHelpers: db });
                expect(selfRes.authorized).toBe(true);
                expect(selfRes.ownerTenantId).toBe(UUID_A);

                const shortRes = await resolveCanonicalChatbotOwnership({ req: item.req, candidateId: 'scA', DatabaseHelpers: db });
                expect(shortRes.authorized).toBe(true);
                expect(shortRes.ownerTenantId).toBe(UUID_A);

                const cbRes = await resolveCanonicalChatbotOwnership({ req: item.req, candidateId: 'cbA', DatabaseHelpers: db });
                expect(cbRes.authorized).toBe(true);

                const asstRes = await resolveCanonicalChatbotOwnership({ req: item.req, candidateId: 'asstA', DatabaseHelpers: db });
                expect(asstRes.authorized).toBe(true);

                const uuidRes = await resolveCanonicalChatbotOwnership({ req: item.req, candidateId: UUID_A, DatabaseHelpers: db });
                expect(uuidRes.authorized).toBe(true);

                const crossShort = await resolveCanonicalChatbotOwnership({ req: item.req, candidateId: 'scB', DatabaseHelpers: db });
                expect(crossShort.authorized).toBe(false);
                expect(crossShort.status).toBe(403);
            }

            // Sessão somente com validatedApiKey inválida ou revogada -> 401
            expect((await resolveCanonicalChatbotOwnership({ req: { session: { validatedApiKey: 'LMV7-GHOST' } }, candidateId: 'scA', DatabaseHelpers: db })).status).toBe(401);
            expect((await resolveCanonicalChatbotOwnership({ req: { session: { validatedApiKey: KEY_V2_REVOKED } }, candidateId: 'scA', DatabaseHelpers: db })).status).toBe(401);
        });

        test('rejeita identidade divergente entre tenant e chave ou inconsistente/incompleta entre cliente e sessão', async () => {
            const db = createRichMockDb();

            // Tenant UUID_B com chave pertencente ao Tenant A
            const divKeyTenant = await resolveCanonicalChatbotOwnership({
                req: { cliente: { id: UUID_B, apiKey: KEY_A } },
                candidateId: 'scA',
                DatabaseHelpers: db
            });
            expect(divKeyTenant.authorized).toBe(false);
            expect(divKeyTenant.status).toBe(401);

            // req.cliente e req.session com valores conflitantes
            const conflictTenant = await resolveCanonicalChatbotOwnership({
                req: { cliente: { id: UUID_A, apiKey: KEY_A }, session: { tenantId: UUID_B, validatedApiKey: KEY_A } },
                candidateId: 'scA',
                DatabaseHelpers: db
            });
            expect(conflictTenant.status).toBe(401);

            const conflictKeys = await resolveCanonicalChatbotOwnership({
                req: { cliente: { id: UUID_A, apiKey: KEY_A }, session: { tenantId: UUID_A, validatedApiKey: KEY_B } },
                candidateId: 'scA',
                DatabaseHelpers: db
            });
            expect(conflictKeys.status).toBe(401);

            const splitConflict = await resolveCanonicalChatbotOwnership({
                req: { cliente: { id: UUID_A }, session: { validatedApiKey: KEY_B } },
                candidateId: 'scB',
                DatabaseHelpers: db
            });
            expect(splitConflict.status).toBe(401);

            // Identidade incompleta / malformada
            expect((await resolveCanonicalChatbotOwnership({ req: { cliente: { id: 'not-a-uuid' } }, candidateId: 'scA', DatabaseHelpers: db })).status).toBe(401);
            expect((await resolveCanonicalChatbotOwnership({ req: { session: { validatedApiKey: '   ' } }, candidateId: 'scA', DatabaseHelpers: db })).status).toBe(401);
            expect((await resolveCanonicalChatbotOwnership({ req: { cliente: {}, body: { chatbotId: KEY_A, tenantId: UUID_A } }, candidateId: KEY_A, DatabaseHelpers: db })).status).toBe(401);
        });

        test('política explícita por recurso em isRecordActive rejeita status ausente, nulo ou vazio', async () => {
            expect(Object.keys(RESOURCE_STATUS_POLICY).sort()).toEqual([
                'api_keys',
                'api_keys_v2',
                'chatbots',
                'short_urls',
                'tenant_assistants',
                'tenants'
            ]);

            expect(isRecordActive({ status: 'active' }, 'tenants')).toBe(true);
            expect(isRecordActive({ status: null }, 'tenants')).toBe(false);
            expect(isRecordActive({}, 'tenants')).toBe(false);
            expect(isRecordActive({ active: null }, 'api_keys')).toBe(false);
            expect(isRecordActive({ active: 0 }, 'api_keys')).toBe(false);
            expect(isRecordActive({ status: '' }, 'short_urls')).toBe(false);
            expect(isRecordActive({ status: undefined }, 'chatbots')).toBe(false);
            expect(isRecordActive({ status: null }, 'tenant_assistants')).toBe(false);

            const dbMissingStatus = createRichMockDb({
                shortUrls: {
                    scNull: { short_code: 'scNull', tenant_uuid: UUID_A, api_key: KEY_A, status: null }
                },
                chatbots: {
                    cbMissing: { id: 'cbMissing', tenant_uuid: UUID_A, api_key: KEY_A }
                },
                assistants: {
                    asstEmpty: { id: 'asstEmpty', api_key: KEY_A, status: '' }
                }
            });

            expect((await resolveCanonicalChatbotOwnership({ req: reqTenantA, candidateId: 'scNull', DatabaseHelpers: dbMissingStatus })).status).toBe(404);
            expect((await resolveCanonicalChatbotOwnership({ req: reqTenantA, candidateId: 'cbMissing', DatabaseHelpers: dbMissingStatus })).status).toBe(404);
            expect((await resolveCanonicalChatbotOwnership({ req: reqTenantA, candidateId: 'asstEmpty', DatabaseHelpers: dbMissingStatus })).status).toBe(404);
        });
    });

    describe('Knowledge Base — Symlink em diretórios ancestrais e comportamento Windows (Ponto 1.4)', () => {
        test('rejeita symlink em diretório base e pai (determinístico via mock + realpath), e expõe comportamento de O_NOFOLLOW', () => {
            const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-p32a-anc-'));
            const kbSub = path.join(tmpRoot, 'knowledge');
            fs.mkdirSync(kbSub);
            const origLstat = fs.lstatSync;
            try {
                // 1. Symlink no próprio diretório base (ancestral imediato)
                const spyBase = jest.spyOn(fs, 'lstatSync').mockImplementation((p, ...rest) => {
                    if (path.resolve(String(p)) === path.resolve(kbSub)) {
                        return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false };
                    }
                    return origLstat.call(fs, p, ...rest);
                });
                try {
                    expect(() => assertSafeContainedPath(kbSub, 'ok.json')).toThrow(/Symlink|symlink/i);
                } finally {
                    spyBase.mockRestore();
                }

                // 2. Escape detectado via fs.realpathSync
                const spyReal = jest.spyOn(fs, 'realpathSync').mockImplementation((p, ...rest) => {
                    if (path.resolve(String(p)) === path.resolve(kbSub)) {
                        return path.resolve(kbSub);
                    }
                    if (path.resolve(String(p)) === path.resolve(path.join(kbSub, 'ok.json'))) {
                        return path.resolve(path.join(os.tmpdir(), 'outside-target.json'));
                    }
                    return path.resolve(String(p));
                });
                try {
                    fs.writeFileSync(path.join(kbSub, 'ok.json'), '{}', 'utf8');
                    expect(() => assertSafeContainedPath(kbSub, 'ok.json')).toThrow(/escapa|fora/i);
                } finally {
                    spyReal.mockRestore();
                }

                // 3. No Windows fs.constants.O_NOFOLLOW costuma ser undefined (rely on lstat+realpath); em POSIX é inteiro positivo
                if (process.platform === 'win32') {
                    expect(fs.constants.O_NOFOLLOW === undefined || typeof fs.constants.O_NOFOLLOW === 'number').toBe(true);
                } else {
                    expect(typeof fs.constants.O_NOFOLLOW).toBe('number');
                }
            } finally {
                fs.rmSync(tmpRoot, { recursive: true, force: true });
            }
        });
    });

    describe('Contrato real database.js SQLite e PostgreSQL em bancos sintéticos isolados (Ponto 1.3)', () => {
        function loadRealDatabaseModule(sandboxDir, { usePostgres = false, pgPoolFactory = null } = {}) {
            const dbSrc = fs.readFileSync(path.join(__dirname, '../../database.js'), 'utf8');
            const origEnvUrl = process.env.DATABASE_URL;
            const origEnvPg = process.env.USE_POSTGRES;
            const origEnvDbPath = process.env.DB_PATH;
            if (usePostgres) {
                process.env.USE_POSTGRES = 'true';
                delete process.env.DATABASE_URL;
            } else {
                delete process.env.DATABASE_URL;
                delete process.env.USE_POSTGRES;
            }

            process.env.DB_PATH = path.join(sandboxDir, 'data', 'linkmagico.db');
            const mod = { exports: {} };
            const projectRoot = path.resolve(__dirname, '..', '..');
            const customRequire = (reqPath) => {
                if (reqPath === 'better-sqlite3') return require('better-sqlite3');
                if (reqPath === './lib/encryption') return { encryptionManager: { enabled: false } };
                if (reqPath === 'pg') {
                    return { Pool: pgPoolFactory };
                }
                if (reqPath.startsWith('.')) {
                    return require(path.resolve(projectRoot, reqPath));
                }
                return require(reqPath);
            };
            try {
                const wrapper = new Function(
                    'exports',
                    'require',
                    'module',
                    '__filename',
                    '__dirname',
                    dbSrc
                );
                wrapper(mod.exports, customRequire, mod, path.join(sandboxDir, 'database.js'), sandboxDir);
                return mod.exports;
            } finally {
                if (origEnvUrl === undefined) delete process.env.DATABASE_URL;
                else process.env.DATABASE_URL = origEnvUrl;
                if (origEnvPg === undefined) delete process.env.USE_POSTGRES;
                else process.env.USE_POSTGRES = origEnvPg;
                if (origEnvDbPath === undefined) delete process.env.DB_PATH;
                else process.env.DB_PATH = origEnvDbPath;
            }
        }

        test('SQLite real (database.js em os.tmpdir): placeholders ? e $1, múltiplas chaves V1, ausência vs erro SQL -> 503', async () => {
            const tmpDbSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-p32a-sqlite-'));
            let realMod;
            try {
                realMod = loadRealDatabaseModule(tmpDbSandbox, { usePostgres: false });
                expect(path.resolve(realMod.db.sqlite.name).startsWith(path.resolve(tmpDbSandbox))).toBe(true);
                expect(typeof realMod.DatabaseHelpers.get).toBe('function');
                expect(typeof realMod.DatabaseHelpers.all).toBe('function');
                expect(typeof realMod.DatabaseHelpers.run).toBe('function');
                expect(realMod.DatabaseHelpers.query).toBeUndefined();

                await realMod.initializeDatabase();
                realMod.db.sqlite.exec(`
                    CREATE TABLE IF NOT EXISTS api_keys_v2 (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        key_hash TEXT NOT NULL,
                        key_prefix TEXT NOT NULL,
                        tenant_id TEXT NOT NULL,
                        name TEXT,
                        scopes TEXT DEFAULT '["*"]',
                        allowed_ips TEXT DEFAULT '[]',
                        allowed_domains TEXT DEFAULT '[]',
                        status TEXT DEFAULT 'active',
                        expires_at TEXT,
                        last_used_at TEXT,
                        usage_count INTEGER DEFAULT 0
                    );
                `);

                await realMod.DatabaseHelpers.run(
                    'INSERT INTO tenants (id, name, email, plan, status) VALUES (?, ?, ?, ?, ?)',
                    [UUID_A, 'Real SQLite A', 'a@test.invalid', 'business', 'active']
                );
                await realMod.DatabaseHelpers.run(
                    'INSERT INTO tenants (id, name, email, plan, status) VALUES (?, ?, ?, ?, ?)',
                    [UUID_NO_V1, 'Real SQLite NoV1', 'nov1@test.invalid', 'pro', 'active']
                );
                // Múltiplas V1 para o mesmo tenant: primeira revogada, segunda ativa
                await realMod.DatabaseHelpers.run(
                    'INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active) VALUES (?, ?, ?, ?, ?)',
                    ['k_rev', UUID_A, 'LMV7-REV-0001', 'hrev', 0]
                );
                await realMod.DatabaseHelpers.run(
                    'INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active) VALUES (?, ?, ?, ?, ?)',
                    ['k_act', UUID_A, KEY_A, crypto.createHash('sha256').update(KEY_A).digest('hex'), 1]
                );
                await realMod.DatabaseHelpers.run(
                    'INSERT INTO api_keys_v2 (key_hash, key_prefix, tenant_id, status) VALUES (?, ?, ?, ?)',
                    [HASH_V2_VALID, KEY_V2_VALID.substring(0, 12), UUID_A, 'active']
                );
                await realMod.DatabaseHelpers.run(
                    'INSERT INTO short_urls (short_code, api_key, tenant_uuid, long_url, robot_name, status) VALUES (?, ?, ?, ?, ?, ?)',
                    ['scRealA', KEY_A, UUID_A, 'https://example.invalid/a', 'Bot Real', 'active']
                );

                // 1) Autoidentidade V1 e V2 usando DatabaseHelpers real (sem id em session)
                const ownV1 = await resolveCanonicalChatbotOwnership({
                    req: { session: { validatedApiKey: KEY_A } },
                    candidateId: 'scRealA',
                    DatabaseHelpers: realMod.DatabaseHelpers
                });
                expect(ownV1.authorized).toBe(true);
                expect(ownV1.ownerTenantId).toBe(UUID_A);

                const ownV2 = await resolveCanonicalChatbotOwnership({
                    req: { session: { validatedApiKey: KEY_V2_VALID } },
                    candidateId: UUID_A,
                    DatabaseHelpers: realMod.DatabaseHelpers
                });
                expect(ownV2.authorized).toBe(true);

                // 2) resolveBillingApiKeyForOwner escolhe a V1 ativa quando há múltipla revogada + ativa
                const billingPicked = await resolveBillingApiKeyForOwner({ ownerTenantId: UUID_A, ownerApiKey: null }, realMod.DatabaseHelpers);
                expect(billingPicked).toEqual({ ok: true, apiKey: KEY_A });

                // 3) Tenant sem chaves V1 retorna 422 (não confunde consulta vazia com 503)
                const noV1 = await resolveBillingApiKeyForOwner({ ownerTenantId: UUID_NO_V1, ownerApiKey: null }, realMod.DatabaseHelpers);
                expect(noV1.ok).toBe(false);
                expect(noV1.status).toBe(422);

                // 4) Falha real do SQLite (.all engole, probe via .get lança -> 503 fail-closed!)
                realMod.db.sqlite.close();
                const closedOwn = await resolveCanonicalChatbotOwnership({
                    req: { session: { validatedApiKey: KEY_V2_VALID } },
                    candidateId: 'scRealA',
                    DatabaseHelpers: realMod.DatabaseHelpers
                });
                expect(closedOwn.authorized).toBe(false);
                expect(closedOwn.status).toBe(503);

                const closedBilling = await resolveBillingApiKeyForOwner({ ownerTenantId: UUID_A, ownerApiKey: null }, realMod.DatabaseHelpers);
                expect(closedBilling.ok).toBe(false);
                expect(closedBilling.status).toBe(503);
            } finally {
                try {
                    if (realMod && realMod.db && realMod.db.sqlite && realMod.db.sqlite.open) {
                        realMod.db.sqlite.close();
                    }
                } catch (_) {}
                fs.rmSync(tmpDbSandbox, { recursive: true, force: true });
            }
        });

        test('PostgreSQL adapter real (database.js USE_POSTGRES=true): valida placeholders $1, múltiplos rows, vazio vs ECONNREFUSED -> 503', async () => {
            const tmpPgSandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-p32a-pg-'));
            const capturedQueries = [];
            let simulatePgFailure = false;

            const fakeData = {
                tenants: [{ id: UUID_A, name: 'PG Tenant A', plan: 'business', status: 'active' }],
                api_keys: [
                    { id: 'pg_rev', tenant_id: UUID_A, key_value: 'LMV7-PG-REV', key_hash: 'pgrev', active: false },
                    { id: 'pg_act', tenant_id: UUID_A, key_value: KEY_A, key_hash: crypto.createHash('sha256').update(KEY_A).digest('hex'), active: true }
                ],
                api_keys_v2: [
                    { id: 10, key_prefix: KEY_V2_VALID.substring(0, 12), key_hash: HASH_V2_VALID, tenant_id: UUID_A, status: 'active', expires_at: null, scopes: ['*'], allowed_ips: [], allowed_domains: [] }
                ],
                short_urls: [
                    { short_code: 'scPgA', tenant_uuid: UUID_A, api_key: KEY_A, status: 'active' }
                ]
            };

            class FakePgPool {
                on() {}
                async query(text, params = []) {
                    capturedQueries.push({ text, params });
                    if (text.includes('?')) {
                        throw new Error(`PostgreSQL placeholder error: un-converted '?' in query: ${text}`);
                    }
                    if (simulatePgFailure) {
                        throw new Error('ECONNREFUSED 127.0.0.1:5432');
                    }
                    const p0 = params[0];
                    if (text.includes('FROM api_keys_v2 WHERE key_prefix = $1')) {
                        return { rows: fakeData.api_keys_v2.filter((r) => r.key_prefix === p0) };
                    }
                    if (text.includes('FROM api_keys WHERE key_value = $1')) {
                        return { rows: fakeData.api_keys.filter((r) => r.key_value === p0) };
                    }
                    if (text.includes('FROM api_keys WHERE key_hash = $1')) {
                        return { rows: fakeData.api_keys.filter((r) => r.key_hash === p0) };
                    }
                    if (text.includes('FROM api_keys WHERE tenant_id = $1')) {
                        return { rows: fakeData.api_keys.filter((r) => r.tenant_id === p0) };
                    }
                    if (text.includes('FROM tenants WHERE id = $1')) {
                        return { rows: fakeData.tenants.filter((r) => r.id === p0) };
                    }
                    if (text.includes('FROM short_urls WHERE short_code = $1')) {
                        return { rows: fakeData.short_urls.filter((r) => r.short_code === p0) };
                    }
                    return { rows: [] };
                }
            }

            try {
                const pgMod = loadRealDatabaseModule(tmpPgSandbox, { usePostgres: true, pgPoolFactory: FakePgPool });
                expect(pgMod.USE_POSTGRES).toBe(true);

                // DatabaseHelpers em PG traduz ? para $1 e preserva $1 existentes
                const ownershipPg = await resolveCanonicalChatbotOwnership({
                    req: { session: { validatedApiKey: KEY_V2_VALID } },
                    candidateId: 'scPgA',
                    DatabaseHelpers: pgMod.DatabaseHelpers
                });
                expect(ownershipPg.authorized).toBe(true);
                expect(ownershipPg.ownerTenantId).toBe(UUID_A);
                expect(capturedQueries.every((q) => !q.text.includes('?'))).toBe(true);

                // createStrictDbQueryAdapter diretamente sobre db.query (pool.query) também traduz ? -> $1
                const directAdapter = createStrictDbQueryAdapter(pgMod.db);
                const directShort = await directAdapter.query('SELECT * FROM short_urls WHERE short_code = ? LIMIT 1', ['scPgA']);
                expect(directShort.rows.length).toBe(1);

                // Múltiplas chaves V1 em PG booleano (false primeiro, true segundo)
                const pgBilling = await resolveBillingApiKeyForOwner({ ownerTenantId: UUID_A, ownerApiKey: null }, pgMod.DatabaseHelpers);
                expect(pgBilling).toEqual({ ok: true, apiKey: KEY_A });

                // Consulta vazia legítima -> 404 (sem simular falha)
                const missingRes = await resolveCanonicalChatbotOwnership({
                    req: { session: { validatedApiKey: KEY_A } },
                    candidateId: 'nonexistent_pg',
                    DatabaseHelpers: pgMod.DatabaseHelpers
                });
                expect(missingRes.status).toBe(404);

                // Falha de conexão PostgreSQL -> HTTP 503 fail-closed!
                simulatePgFailure = true;
                const failOwnership = await resolveCanonicalChatbotOwnership({
                    req: { session: { validatedApiKey: KEY_V2_VALID } },
                    candidateId: 'scPgA',
                    DatabaseHelpers: pgMod.DatabaseHelpers
                });
                expect(failOwnership.authorized).toBe(false);
                expect(failOwnership.status).toBe(503);

                const failBilling = await resolveBillingApiKeyForOwner({ ownerTenantId: UUID_A, ownerApiKey: null }, pgMod.DatabaseHelpers);
                expect(failBilling.ok).toBe(false);
                expect(failBilling.status).toBe(503);
            } finally {
                fs.rmSync(tmpPgSandbox, { recursive: true, force: true });
            }
        });
    });

    describe('Integração HTTP/Express routes.js — Subscription e Knowledge Base (Ponto 4.5)', () => {
        const origAdminSecret = process.env.ADMIN_SECRET_KEY;
        const ADMIN_SECRET = 'p32a-route-admin-secret-999';

        afterAll(() => {
            if (origAdminSecret === undefined) delete process.env.ADMIN_SECRET_KEY;
            else process.env.ADMIN_SECRET_KEY = origAdminSecret;
        });

        function buildRoutesIntegrationApp({ richDbOverride = null, stripeEnabled = true, forceDbError = false } = {}) {
            const dbMock = richDbOverride || createRichMockDb({
                apiKeys: {
                    [KEY_A]: { id: 'ka1', tenant_id: UUID_A, key_value: KEY_A, key_hash: crypto.createHash('sha256').update(KEY_A).digest('hex'), active: 1 },
                    'LMV7-A-REVOKED': { id: 'ka0', tenant_id: UUID_A, key_value: 'LMV7-A-REVOKED', key_hash: 'hrev', active: 0 },
                    [KEY_B]: { id: 'kb1', tenant_id: UUID_B, key_value: KEY_B, key_hash: crypto.createHash('sha256').update(KEY_B).digest('hex'), active: 1 }
                },
                tenants: {
                    [UUID_A]: { id: UUID_A, name: 'Tenant A', plan: 'business', status: 'active' },
                    [UUID_B]: { id: UUID_B, name: 'Tenant B', plan: 'business', status: 'active' },
                    [UUID_NO_V1]: { id: UUID_NO_V1, name: 'Tenant V2 Only', plan: 'pro', status: 'active' },
                    '66666666-6666-4666-8666-666666666666': { id: '66666666-6666-4666-8666-666666666666', name: 'Null Status', plan: 'free', status: null }
                },
                apiKeysV2: [
                    { id: 1, key_prefix: KEY_V2_VALID.substring(0, 12), key_hash: HASH_V2_VALID, tenant_id: UUID_A, status: 'active', expires_at: null, scopes: ['*'], allowed_ips: [], allowed_domains: [] },
                    { id: 2, key_prefix: 'lm_live_v2on', key_hash: bcrypt.hashSync('lm_live_v2only_32a_0000000001', 4), tenant_id: UUID_NO_V1, status: 'active', expires_at: null, scopes: ['*'], allowed_ips: [], allowed_domains: [] }
                ]
            });

            const databaseMod = require('../../database');
            databaseMod.DatabaseHelpers.get = jest.fn(async (sql, params) => {
                if (forceDbError) throw new Error('Simulated integration DB failure');
                return dbMock.get(sql, params);
            });
            databaseMod.DatabaseHelpers.all = jest.fn(async (sql, params) => {
                if (forceDbError) return [];
                return dbMock.all(sql, params);
            });
            // Mock para resolver identidade KB nas rotas de conhecimento (FASE A2.4)
            databaseMod.DatabaseHelpers.getShortUrl = jest.fn(async (shortCode) => {
                if (shortCode === 'scA') {
                    return { short_code: 'scA', api_key: KEY_A, tenant_uuid: UUID_A, status: 'active', robot_name: 'Bot A' };
                }
                return null;
            });
            databaseMod.DatabaseHelpers._resolveAssistantIdByApiKey = jest.fn(async (apiKey) => {
                if (apiKey === KEY_A) return 'asstA';
                if (apiKey === KEY_B) return 'asstB';
                return null;
            });
            databaseMod.DatabaseHelpers._getAssistantRecordById = jest.fn(async (assistantId) => {
                if (assistantId === 'asstA') return { id: 'asstA', api_key: KEY_A, tenant_uuid: UUID_A, name: 'Assistente A', status: 'active' };
                if (assistantId === 'asstB') return { id: 'asstB', api_key: KEY_B, tenant_uuid: UUID_B, name: 'Assistente B', status: 'active' };
                return null;
            });
            databaseMod.DatabaseHelpers.getAssistantIdentity = jest.fn(async (apiKey, chatbotId) => {
                if (chatbotId === 'scA' && [KEY_A, KEY_B, KEY_V2_VALID].includes(apiKey)) return { tenantUuid: UUID_A, assistantId: 'asstA' };
                if (chatbotId === 'scB' && [KEY_A, KEY_B, KEY_V2_VALID].includes(apiKey)) return { tenantUuid: UUID_B, assistantId: 'asstB' };
                return null;
            });

            const origSetInterval = global.setInterval;
            let routesMod;
            let billingMod;
            let kbMod;
            global.setInterval = (...args) => {
                const handle = origSetInterval(...args);
                if (handle && typeof handle.unref === 'function') handle.unref();
                return handle;
            };
            try {
                routesMod = require('../../routes');
                billingMod = require('../../billing');
                kbMod = require('../../knowledge-base');
            } finally {
                global.setInterval = origSetInterval;
            }

            const billingCalls = { getSub: [], upgrade: [], checkout: [] };
            billingMod.billingManager.getSubscription = jest.fn(async (key) => {
                billingCalls.getSub.push(key);
                return { userId: key, planId: 'business', status: 'active' };
            });
            billingMod.billingManager.getUsage = jest.fn(() => ({ messages: 0, extractions: 0 }));
            billingMod.billingManager.getRemainingLimits = jest.fn(async () => ({ messages: { remaining: 100 } }));
            billingMod.billingManager.upgradePlan = jest.fn(async (key, planId) => {
                billingCalls.upgrade.push({ key, planId });
                return { userId: key, planId, status: 'active' };
            });
            billingMod.billingManager.stripeEnabled = stripeEnabled;
            billingMod.billingManager.createCheckoutSession = jest.fn(async (key, planId, sUrl, cUrl) => {
                billingCalls.checkout.push({ key, planId, sUrl, cUrl });
                return { id: 'cs_int_1', url: 'https://checkout.stripe.com/test' };
            });

            const kbCalls = [];
            kbMod.knowledgeBaseManager.addFAQ = jest.fn((cid, q, a) => {
                kbCalls.push({ op: 'addFAQ', cid, q, a });
                return { id: 'faq_1', question: q, answer: a };
            });
            kbMod.knowledgeBaseManager.addMultipleFAQs = jest.fn((cid, faqs) => {
                kbCalls.push({ op: 'bulk', cid, count: faqs.length });
                return faqs;
            });
            kbMod.knowledgeBaseManager.addDocument = jest.fn((cid, t, c) => {
                kbCalls.push({ op: 'doc', cid, t });
                return { id: 'doc_1', title: t };
            });
            kbMod.knowledgeBaseManager.removeEntry = jest.fn((cid, eid, etype) => {
                kbCalls.push({ op: 'del', cid, eid, etype });
                return true;
            });

            // Autenticação realista compatível com global requireApiKey do server.js
            const app = express();
            app.use(express.json());
            app.use(async (req, res, next) => {
                if (req.headers['x-test-bypass-auth'] === '1') {
                    return next();
                }
                const normPath = req.path.replace(/\/+$/, '').toLowerCase();
                if (req.method === 'POST' && /^\/api\/subscription\/[^/]+\/upgrade$/.test(normPath)) {
                    return next();
                }
                if (req.headers['x-test-session-only-key']) {
                    req.session = { validatedApiKey: req.headers['x-test-session-only-key'] };
                    return next();
                }
                const headerKey = req.headers['x-api-key'];
                if (!headerKey) {
                    req.session = {};
                    return res.status(302).redirect('/');
                }
                if (headerKey === KEY_A || headerKey === KEY_V2_VALID) {
                    req.session = { tenantId: UUID_A, validatedApiKey: headerKey };
                    req.cliente = { id: UUID_A, apiKey: headerKey, plan: 'business', status: 'active' };
                    return next();
                }
                if (headerKey === KEY_B) {
                    req.session = { tenantId: UUID_B, validatedApiKey: headerKey };
                    req.cliente = { id: UUID_B, apiKey: headerKey, plan: 'business', status: 'active' };
                    return next();
                }
                if (headerKey === 'lm_live_v2only_32a_0000000001') {
                    req.session = { tenantId: UUID_NO_V1, validatedApiKey: headerKey };
                    req.cliente = { id: UUID_NO_V1, apiKey: headerKey, plan: 'pro', status: 'active' };
                    return next();
                }
                return res.status(401).json({ success: false, error: 'Invalid API Key' });
            });

            routesMod.setupRoutes(app);
            return { app, billingCalls, kbCalls };
        }

        test('GET /api/subscription/:userId e POST /checkout validam posse, V1 billing, allowlist e bloqueiam efeitos em rejeição', async () => {
            const origEnv = process.env.NODE_ENV;
            process.env.NODE_ENV = 'production';
            try {
                const { app, billingCalls } = buildRoutesIntegrationApp({ stripeEnabled: true });

                // Próprio UUID -> 200 passando KEY_A (nunca UUID) para billingManager
                const okGet = await request(app).get(`/api/subscription/${UUID_A}`).set('x-api-key', KEY_A);
                expect(okGet.status).toBe(200);
                expect(billingCalls.getSub).toEqual([KEY_A]);

                // Sessão apenas com validatedApiKey (sem tenantId) -> 200
                const okSess = await request(app).get(`/api/subscription/${KEY_A}`).set('x-test-session-only-key', KEY_A);
                expect(okSess.status).toBe(200);

                // Acesso cruzado -> 403 sem tocar billingManager
                const crossGet = await request(app).get(`/api/subscription/${UUID_A}`).set('x-api-key', KEY_B);
                expect(crossGet.status).toBe(403);
                expect(billingCalls.getSub.length).toBe(2);

                // Tenant V2-only sem V1 ativa -> 422 documentado sem fallback para UUID
                const v2OnlyGet = await request(app).get(`/api/subscription/${UUID_NO_V1}`).set('x-api-key', 'lm_live_v2only_32a_0000000001');
                expect(v2OnlyGet.status).toBe(422);
                expect(billingCalls.getSub.length).toBe(2);

                // Checkout cruzado -> 403 e zero sessões Stripe
                const crossChk = await request(app)
                    .post(`/api/subscription/${UUID_A}/checkout`)
                    .set('x-api-key', KEY_B)
                    .send({ planId: 'pro', successUrl: 'https://linkmagico.app.br/ok', cancelUrl: 'https://linkmagico.app.br/cancel' });
                expect(crossChk.status).toBe(403);
                expect(billingCalls.checkout.length).toBe(0);

                // Checkout localhost em produção -> 400 e zero sessões Stripe
                const localChk = await request(app)
                    .post(`/api/subscription/${UUID_A}/checkout`)
                    .set('x-api-key', KEY_A)
                    .send({ planId: 'pro', successUrl: 'http://localhost:3000/ok', cancelUrl: 'https://linkmagico.app.br/cancel' });
                expect(localChk.status).toBe(400);
                expect(billingCalls.checkout.length).toBe(0);

                // Checkout free -> 400 e zero sessões Stripe
                const freeChk = await request(app)
                    .post(`/api/subscription/${UUID_A}/checkout`)
                    .set('x-api-key', KEY_A)
                    .send({ planId: 'free', successUrl: 'https://linkmagico.app.br/ok', cancelUrl: 'https://linkmagico.app.br/cancel' });
                expect(freeChk.status).toBe(400);
                expect(billingCalls.checkout.length).toBe(0);

                // Checkout válido -> 200 criando sessão com active V1 key
                const okChk = await request(app)
                    .post(`/api/subscription/${UUID_A}/checkout`)
                    .set('x-api-key', KEY_A)
                    .send({ planId: 'pro', successUrl: 'https://linkmagico.app.br/ok', cancelUrl: 'https://www.linkmagico.app.br/cancel' });
                expect(okChk.status).toBe(200);
                expect(billingCalls.checkout).toEqual([{
                    key: KEY_A,
                    planId: 'pro',
                    sUrl: 'https://linkmagico.app.br/ok',
                    cUrl: 'https://www.linkmagico.app.br/cancel'
                }]);
            } finally {
                if (origEnv === undefined) {
                    delete process.env.NODE_ENV;
                } else {
                    process.env.NODE_ENV = origEnv;
                }
            }
        });

        test('POST /api/subscription/:userId/upgrade exige ADMIN_SECRET_KEY, rejeita status nulo em tenants e resolve V1 ativa', async () => {
            process.env.ADMIN_SECRET_KEY = ADMIN_SECRET;
            const { app, billingCalls } = buildRoutesIntegrationApp();

            // Tenant comum sem x-admin-key -> 401 mesmo com bypass global em requireApiKey
            const noAdmin = await request(app)
                .post(`/api/subscription/${UUID_A}/upgrade`)
                .set('x-api-key', KEY_A)
                .send({ planId: 'business' });
            expect(noAdmin.status).toBe(401);

            const badAdmin = await request(app)
                .post(`/api/subscription/${UUID_A}/upgrade`)
                .set('x-admin-key', 'wrong-secret')
                .send({ planId: 'business' });
            expect(badAdmin.status).toBe(401);

            const badPlan = await request(app)
                .post(`/api/subscription/${UUID_A}/upgrade`)
                .set('x-admin-key', ADMIN_SECRET)
                .send({ planId: 'unlimited_hack' });
            expect(badPlan.status).toBe(400);

            const ghostTarget = await request(app)
                .post(`/api/subscription/${UUID_GHOST}/upgrade`)
                .set('x-admin-key', ADMIN_SECRET)
                .send({ planId: 'business' });
            expect(ghostTarget.status).toBe(404);

            // Tenant com status NULL no banco -> rejeitado 403 fail-closed
            const nullStatusTarget = await request(app)
                .post('/api/subscription/66666666-6666-4666-8666-666666666666/upgrade')
                .set('x-admin-key', ADMIN_SECRET)
                .send({ planId: 'business' });
            expect(nullStatusTarget.status).toBe(403);

            // V2-only sem V1 -> 422
            const v2NoV1 = await request(app)
                .post(`/api/subscription/${UUID_NO_V1}/upgrade`)
                .set('x-admin-key', ADMIN_SECRET)
                .send({ planId: 'business' });
            expect(v2NoV1.status).toBe(422);
            expect(billingCalls.upgrade.length).toBe(0);

            // Admin válido -> 200 usando apenas V1 ativa (ignorando revogada)
            const okUpgrade = await request(app)
                .post(`/api/subscription/${UUID_A}/upgrade`)
                .set('x-admin-key', ADMIN_SECRET)
                .send({ planId: 'enterprise' });
            expect(okUpgrade.status).toBe(200);
            expect(billingCalls.upgrade).toEqual([{ key: KEY_A, planId: 'enterprise' }]);

            // Sem ADMIN_SECRET_KEY -> 503
            delete process.env.ADMIN_SECRET_KEY;
            const noSecret = await request(app)
                .post(`/api/subscription/${UUID_A}/upgrade`)
                .set('x-admin-key', ADMIN_SECRET)
                .send({ planId: 'business' });
            expect(noSecret.status).toBe(503);
        });

        test('Rotas de escrita/deleção Knowledge Base bloqueiam spoofing, cross-tenant, sem auth, default e falhas DB antes do manager', async () => {
            const { app, kbCalls } = buildRoutesIntegrationApp();

            // 1. Chamada direta sem auth (bypass simulado do requireApiKey) -> 401 JSON em todos endpoints
            for (const reqCall of [
                request(app).post('/api/knowledge/scA/faq').set('x-test-bypass-auth', '1').send({ question: 'P', answer: 'R', apiKey: KEY_A, tenantId: UUID_A }),
                request(app).post('/api/knowledge/scA/faqs/bulk').set('x-test-bypass-auth', '1').send({ faqs: [{ question: 'P', answer: 'R' }] }),
                request(app).post('/api/knowledge/scA/document').set('x-test-bypass-auth', '1').send({ title: 'T', content: 'C' }),
                request(app).delete('/api/knowledge/scA/faq/1').set('x-test-bypass-auth', '1')
            ]) {
                const res = await reqCall;
                expect(res.status).toBe(401);
            }
            expect(kbCalls.length).toBe(0);

            // 2. Cross-tenant (Tenant B tentando alterar recurso ou chave de A mesmo com spoofing no body) -> 403
            for (const reqCall of [
                request(app).post('/api/knowledge/scA/faq').set('x-api-key', KEY_B).send({ question: 'P', answer: 'R', apiKey: KEY_A }),
                request(app).post(`/api/knowledge/${encodeURIComponent(KEY_A)}/faqs/bulk`).set('x-api-key', KEY_B).send({ faqs: [{ question: 'P', answer: 'R' }] }),
                request(app).post('/api/knowledge/scA/document').set('x-api-key', KEY_B).send({ title: 'T', content: 'C' }),
                request(app).delete('/api/knowledge/scA/faq/1').set('x-api-key', KEY_B)
            ]) {
                const res = await reqCall;
                expect(res.status).toBe(403);
            }
            expect(kbCalls.length).toBe(0);

            // 3. Traversal e 'default' -> 400
            expect((await request(app).post('/api/knowledge/default/faq').set('x-api-key', KEY_A).send({ question: 'P', answer: 'R' })).status).toBe(400);
            expect((await request(app).post('/api/knowledge/..%2Fx/document').set('x-api-key', KEY_A).send({ title: 'T', content: 'C' })).status).toBe(400);
            expect(kbCalls.length).toBe(0);

            // 4. Fluxos positivos legítimos via header V1, V2 e sessão-only -> 200
            expect((await request(app).post('/api/knowledge/scA/faq').set('x-api-key', KEY_A).send({ question: 'P1', answer: 'R1' })).status).toBe(200);
            expect((await request(app).post('/api/knowledge/scA/faqs/bulk').set('x-test-session-only-key', KEY_V2_VALID).send({ faqs: [{ question: 'P2', answer: 'R2' }] })).status).toBe(200);
            expect((await request(app).post('/api/knowledge/scA/document').set('x-api-key', KEY_A).send({ title: 'Doc', content: 'Conteudo' })).status).toBe(200);
            expect((await request(app).delete('/api/knowledge/scA/faq/faq_1').set('x-api-key', KEY_A)).status).toBe(200);
            expect(kbCalls.length).toBe(4);

            // 5. Falha DB -> 503 fail-closed sem mutar KnowledgeBaseManager
            const { app: downApp, kbCalls: downKbCalls } = buildRoutesIntegrationApp({ forceDbError: true });
            const dbErrRes = await request(downApp).post('/api/knowledge/scA/faq').set('x-api-key', KEY_A).send({ question: 'P', answer: 'R' });
            expect(dbErrRes.status).toBe(503);
            expect(downKbCalls.length).toBe(0);
        });

        test('Cadeia real requireApiKey (extraído de server.js) + routes.js valida req.cliente/req.session em KB e protege bypass de /upgrade', async () => {
            process.env.ADMIN_SECRET_KEY = ADMIN_SECRET;
            const serverSrc = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
            const startIdx = serverSrc.indexOf('async function requireApiKey(');
            const endIdx = serverSrc.indexOf('\n// ===== WIDGET TOKEN MIDDLEWARE', startIdx);
            expect(startIdx).toBeGreaterThan(-1);
            expect(endIdx).toBeGreaterThan(startIdx);

            const dbMock = createRichMockDb({
                apiKeys: {
                    [KEY_A]: { id: 'ka1', tenant_id: UUID_A, key_value: KEY_A, key_hash: crypto.createHash('sha256').update(KEY_A).digest('hex'), active: 1 },
                    [KEY_B]: { id: 'kb1', tenant_id: UUID_B, key_value: KEY_B, key_hash: crypto.createHash('sha256').update(KEY_B).digest('hex'), active: 1 }
                }
            });
            const databaseMod = require('../../database');
            databaseMod.DatabaseHelpers.get = jest.fn(async (sql, params) => dbMock.get(sql, params));
            databaseMod.DatabaseHelpers.all = jest.fn(async (sql, params) => dbMock.all(sql, params));

            const { verifyCredentialAndTenantInDb } = require('../../api-key-manager');
            const strictAdapter = createStrictDbQueryAdapter(dbMock);
            const validateFromDb = async (key) => {
                const res = await verifyCredentialAndTenantInDb(strictAdapter, key, { updateLastUsed: false });
                return res.valid
                    ? { success: true, tenant: { id: res.tenantId, name: res.tenantName, plan: res.tenantPlan, status: res.tenantStatus, apiKey: key, keyId: res.keyId } }
                    : { success: false, reasonCode: res.reasonCode, error: res.reason };
            };
            const sandbox = {
                validateApiKey: validateFromDb,
                getApiKeyManager: () => ({
                    validateKey: async (key) => verifyCredentialAndTenantInDb(strictAdapter, key, { updateLastUsed: false })
                }),
                logger: { info: () => {}, warn: () => {}, error: () => {} },
                console
            };
            vm.createContext(sandbox);
            vm.runInContext(serverSrc.slice(startIdx, endIdx), sandbox);

            const origSetInterval = global.setInterval;
            let routesMod;
            let kbMod;
            let billingMod;
            global.setInterval = (...args) => {
                const handle = origSetInterval(...args);
                if (handle && typeof handle.unref === 'function') handle.unref();
                return handle;
            };
            try {
                routesMod = require('../../routes');
                kbMod = require('../../knowledge-base');
                billingMod = require('../../billing');
            } finally {
                global.setInterval = origSetInterval;
            }

            kbMod.knowledgeBaseManager.addFAQ = jest.fn((cid, q, a) => ({ id: 'real_faq', question: q, answer: a }));
            billingMod.billingManager.upgradePlan = jest.fn(async (k, p) => ({ userId: k, planId: p, status: 'active' }));

            const app = express();
            app.use(express.json());
            app.use((req, _res, next) => {
                const sessKey = req.headers['x-test-sess-key'];
                req.session = sessKey ? { validatedApiKey: sessKey } : {};
                next();
            });
            app.use(sandbox.requireApiKey);
            routesMod.setupRoutes(app);

            // Header válido preenche req.cliente + req.session e libera FAQ própria -> 200
            const okHeaderRes = await request(app)
                .post('/api/knowledge/scA/faq')
                .set('x-api-key', KEY_A)
                .send({ question: 'P Real', answer: 'R Real' });
            expect(okHeaderRes.status).toBe(200);

            // Sessão só com validatedApiKey (sem tenantId anterior): requireApiKey real revalida no banco e popula -> 200
            const okSessionRes = await request(app)
                .post('/api/knowledge/scA/faq')
                .set('x-test-sess-key', KEY_A)
                .send({ question: 'P Sess', answer: 'R Sess' });
            expect(okSessionRes.status).toBe(200);

            // Spoofing no body tentando atacar scA enquanto header x-api-key é KEY_B -> 403 e manager NÃO chamado
            const callsBeforeAttack = kbMod.knowledgeBaseManager.addFAQ.mock.calls.length;
            const spoofRes = await request(app)
                .post('/api/knowledge/scA/faq')
                .set('x-api-key', KEY_B)
                .send({ question: 'Evil', answer: 'Evil', apiKey: KEY_A, tenantId: UUID_A });
            expect(spoofRes.status).toBe(403);
            expect(kbMod.knowledgeBaseManager.addFAQ.mock.calls.length).toBe(callsBeforeAttack);

            // Bypass em requireApiKey para POST /api/subscription/:userId/upgrade cai direto no adminAuth -> 401 sem x-admin-key
            const bypassUpgNoAdmin = await request(app)
                .post(`/api/subscription/${UUID_A}/upgrade`)
                .send({ planId: 'enterprise' });
            expect(bypassUpgNoAdmin.status).toBe(401);
            expect(billingMod.billingManager.upgradePlan).not.toHaveBeenCalled();

            // Com x-admin-key válido -> 200 resolvendo KEY_A (V1)
            const bypassUpgAdmin = await request(app)
                .post(`/api/subscription/${UUID_A}/upgrade`)
                .set('x-admin-key', ADMIN_SECRET)
                .send({ planId: 'enterprise' });
            expect(bypassUpgAdmin.status).toBe(200);
            expect(billingMod.billingManager.upgradePlan).toHaveBeenCalledWith(KEY_A, 'enterprise');
        });
    });
});
