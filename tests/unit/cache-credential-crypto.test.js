'use strict';

/**
 * Testes Unitários e de Integração em Memória — Frente 2
 * Criptografia AEAD (AES-256-GCM) em repouso para:
 * - public_chat_token:<sha256>
 * - short_url:<shortCode>
 *
 * REGRAS:
 * - Usa exclusivamente credenciais FICTÍCIAS e store em memória.
 * - NÃO altera bancos/caches reais nem .env.
 */

const crypto = require('crypto');
const express = require('express');
const request = require('supertest');

const {
    ENVELOPE_MARKER,
    ENVELOPE_VERSION,
    ENVELOPE_ALGORITHM,
    parseCacheEncryptionKey,
    resolveCacheEncryptionKey,
    getCacheEncryptionKeyStatus,
    encryptCacheRecord,
    decryptCacheRecord,
    redactSensitiveErrorMessage
} = require('../../lib/cache-credential-crypto');

const {
    encryptShortUrlCacheRecord,
    decryptShortUrlCacheRecord,
    issuePublicChatToken,
    verifyPublicChatToken,
    revokePublicChatToken,
    resolvePublicAssistantContext,
    resolveFromPublicChatToken,
    createPublicAssistantMiddleware
} = require('../../lib/public-assistant-context');

const { ShortUrlGenerator } = require('../../short-url-generator');

const TEST_HEX_KEY_A = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TEST_HEX_KEY_B = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const FAKE_KEY_A = 'LMV7-FAKE-ENCR-0001';
const FAKE_KEY_B = 'LMV7-FAKE-ENCR-0002';
const TENANT_A_UUID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';

function createSharedRedisMock() {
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
        async set(key, value, opts) {
            entries.set(key, value);
            if (opts && typeof opts.EX === 'number') {
                ttls.set(key, opts.EX);
            }
            return 'OK';
        },
        async get(key) {
            return entries.has(key) ? entries.get(key) : null;
        },
        async del(key) {
            const existed = entries.delete(key);
            ttls.delete(key);
            return existed ? 1 : 0;
        },
        async ttl(key) {
            if (!entries.has(key)) return -2;
            return ttls.has(key) ? ttls.get(key) : -1;
        }
    };
}

describe('Frente 2 — Módulo AEAD cache-credential-crypto & Integração em Cache', () => {
    const origEncKey = process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
    const origAdminKey = process.env.ADMIN_SECRET_KEY;
    const origSessionSecret = process.env.SESSION_SECRET;

    beforeEach(() => {
        process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = TEST_HEX_KEY_A;
    });

    afterAll(() => {
        if (origEncKey === undefined) delete process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
        else process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = origEncKey;

        if (origAdminKey === undefined) delete process.env.ADMIN_SECRET_KEY;
        else process.env.ADMIN_SECRET_KEY = origAdminKey;

        if (origSessionSecret === undefined) delete process.env.SESSION_SECRET;
        else process.env.SESSION_SECRET = origSessionSecret;
    });

    test('1-2. Roundtrip encrypt/decrypt AES-256-GCM e IV/nonce único produzindo ciphertexts distintos para payload idêntico', () => {
        const logicalKey = 'public_chat_token:' + 'a'.repeat(64);
        const payload = { tid: TENANT_A_UUID, k: FAKE_KEY_A, scope: 'public_chat_only', exp: Date.now() + 60000 };

        const enc1 = encryptCacheRecord('public_chat_token', logicalKey, payload);
        const enc2 = encryptCacheRecord('public_chat_token', logicalKey, payload);

        expect(enc1.ok).toBe(true);
        expect(enc2.ok).toBe(true);
        expect(enc1.serialized).not.toBe(enc2.serialized);

        const parsed1 = JSON.parse(enc1.serialized);
        const parsed2 = JSON.parse(enc2.serialized);
        expect(parsed1.__lm_cache_enc__).toBe(ENVELOPE_MARKER);
        expect(parsed1.v).toBe(ENVELOPE_VERSION);
        expect(parsed1.alg).toBe(ENVELOPE_ALGORITHM);
        expect(parsed1.iv).not.toBe(parsed2.iv);
        expect(parsed1.ct).not.toBe(parsed2.ct);
        expect(Buffer.from(parsed1.iv, 'base64url').length).toBe(12);
        expect(Buffer.from(parsed1.tag, 'base64url').length).toBe(16);

        expect(enc1.serialized).not.toContain(FAKE_KEY_A);
        expect(enc1.serialized).not.toContain(TENANT_A_UUID);

        const dec1 = decryptCacheRecord('public_chat_token', logicalKey, enc1.serialized);
        expect(dec1.ok).toBe(true);
        expect(dec1.format).toBe('encrypted_v1');
        expect(dec1.needsMigration).toBe(false);
        expect(dec1.data).toEqual(payload);
    });

    test('3. Aceita chave de 32 bytes em hex64, base64 padrão e base64url', () => {
        const raw32 = crypto.randomBytes(32);
        const hex64 = raw32.toString('hex');
        const b64 = raw32.toString('base64');
        const b64url = raw32.toString('base64url');

        for (const encoded of [hex64, b64, b64url]) {
            const parsed = parseCacheEncryptionKey(encoded);
            expect(parsed.ok).toBe(true);
            expect(parsed.key.equals(raw32)).toBe(true);
        }
    });

    test('4-5. Falha fechada (fail-closed) se CACHE_CREDENTIAL_ENCRYPTION_KEY estiver ausente, vazia, inválida ou tamanho != 32 bytes sem fallback em ADMIN_SECRET_KEY/SESSION_SECRET', () => {
        process.env.ADMIN_SECRET_KEY = TEST_HEX_KEY_B;
        process.env.SESSION_SECRET = TEST_HEX_KEY_B;

        const badKeys = [
            undefined,
            '',
            '   ',
            'not-a-valid-key',
            '0123456789abcdef', // 16 hex chars (8 bytes)
            'ab'.repeat(16), // 16 bytes
            'ab'.repeat(33), // 33 bytes
            crypto.randomBytes(16).toString('base64'),
            crypto.randomBytes(31).toString('base64url'),
            'z'.repeat(64)
        ];

        for (const badKey of badKeys) {
            if (badKey === undefined) delete process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
            else process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = badKey;

            const status = getCacheEncryptionKeyStatus();
            expect(status.configured).toBe(false);
            expect(['CACHE_ENCRYPTION_KEY_MISSING', 'CACHE_ENCRYPTION_KEY_INVALID']).toContain(status.code);

            const enc = encryptCacheRecord('short_url', 'short_url:AbC123', { short_code: 'AbC123', api_key: FAKE_KEY_A });
            expect(enc.ok).toBe(false);
            expect(enc.status).toBe(503);
            expect(enc.serialized).toBeUndefined();

            const resolved = resolveCacheEncryptionKey();
            expect(resolved.ok).toBe(false);
        }
    });

    test('6-9. Rejeita ciphertext adulterado, tag adulterada, IV truncado/adulterado, versão desconhecida e algoritmo inválido', () => {
        const logicalKey = 'short_url:AbC123';
        const enc = encryptCacheRecord('short_url', logicalKey, {
            short_code: 'AbC123',
            api_key: FAKE_KEY_A,
            status: 'active'
        });
        const env = JSON.parse(enc.serialized);

        // Tampered ciphertext
        const ctBuf = Buffer.from(env.ct, 'base64url');
        ctBuf[0] ^= 0xff;
        const tamperedCt = decryptCacheRecord('short_url', logicalKey, JSON.stringify({ ...env, ct: ctBuf.toString('base64url') }));
        expect(tamperedCt.ok).toBe(false);
        expect(tamperedCt.code).toBe('CACHE_DECRYPTION_FAILED');

        // Tampered auth tag
        const tagBuf = Buffer.from(env.tag, 'base64url');
        tagBuf[tagBuf.length - 1] ^= 0xff;
        const tamperedTag = decryptCacheRecord('short_url', logicalKey, JSON.stringify({ ...env, tag: tagBuf.toString('base64url') }));
        expect(tamperedTag.ok).toBe(false);
        expect(tamperedTag.code).toBe('CACHE_DECRYPTION_FAILED');

        // Tampered / truncated IV
        const truncatedIv = decryptCacheRecord('short_url', logicalKey, JSON.stringify({ ...env, iv: env.iv.slice(0, 8) }));
        expect(truncatedIv.ok).toBe(false);
        expect(truncatedIv.code).toBe('CACHE_ENVELOPE_MALFORMED');

        // Unknown version
        const unknownVersion = decryptCacheRecord('short_url', logicalKey, JSON.stringify({ ...env, v: 99 }));
        expect(unknownVersion.ok).toBe(false);
        expect(unknownVersion.code).toBe('CACHE_ENCRYPTION_UNSUPPORTED_VERSION');

        // Unsupported alg
        const badAlg = decryptCacheRecord('short_url', logicalKey, JSON.stringify({ ...env, alg: 'aes-128-gcm' }));
        expect(badAlg.ok).toBe(false);
        expect(badAlg.code).toBe('CACHE_ENCRYPTION_UNSUPPORTED_VERSION');
    });

    test('10. Vinculação AAD impede mover registro criptografado entre chaves lógicas ou namespaces', () => {
        const srcKey = 'short_url:aB3xY9';
        const enc = encryptCacheRecord('short_url', srcKey, {
            short_code: 'aB3xY9',
            api_key: FAKE_KEY_A,
            status: 'active'
        });

        // Copy ciphertext from short_url:aB3xY9 into short_url:bEtA02
        const wrongCode = decryptCacheRecord('short_url', 'short_url:bEtA02', enc.serialized);
        expect(wrongCode.ok).toBe(false);
        expect(wrongCode.code).toBe('CACHE_DECRYPTION_FAILED');

        // Copy ciphertext across namespaces into public_chat_token:<digest>
        const wrongNs = decryptCacheRecord('public_chat_token', 'public_chat_token:' + 'f'.repeat(64), enc.serialized);
        expect(wrongNs.ok).toBe(false);
        expect(wrongNs.code).toBe('CACHE_DECRYPTION_FAILED');
    });

    test('11-12. public_chat_token:* grava envelope AEAD sem credencial em texto claro e falha fechado sem chave', async () => {
        const redis = createSharedRedisMock();
        const issued = await issuePublicChatToken(
            { tenantId: TENANT_A_UUID, apiKey: FAKE_KEY_A, ttlMs: 120000 },
            { cacheClient: redis }
        );
        expect(issued.issued).toBe(true);
        expect(issued.token).toMatch(/^pct_/);

        const digest = crypto.createHash('sha256').update(issued.token).digest('hex');
        const storageKey = `public_chat_token:${digest}`;
        const rawStored = redis.entries.get(storageKey);

        expect(typeof rawStored).toBe('string');
        expect(rawStored).not.toContain(FAKE_KEY_A);
        expect(rawStored).not.toContain(TENANT_A_UUID);
        expect(rawStored).not.toContain('public_chat_only');
        const parsedEnv = JSON.parse(rawStored);
        expect(parsedEnv.__lm_cache_enc__).toBe(1);
        expect(parsedEnv.alg).toBe('aes-256-gcm');

        // Read back with valid key succeeds
        const verified = await verifyPublicChatToken(issued.token, { cacheClient: redis });
        expect(verified).toBeTruthy();
        expect(verified.k).toBe(FAKE_KEY_A);
        expect(verified.tid).toBe(TENANT_A_UUID);

        // Read & issue WITHOUT encryption key fails closed
        delete process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
        const failIssue = await issuePublicChatToken(
            { tenantId: TENANT_A_UUID, apiKey: FAKE_KEY_A },
            { cacheClient: redis }
        );
        expect(failIssue.issued).toBe(false);
        expect(failIssue.reasonCode).toBe('CACHE_ENCRYPTION_KEY_MISSING');

        const failResolve = await resolveFromPublicChatToken(issued.token, {
            cacheClient: redis,
            validateApiKey: async () => ({ success: true, tenant: { id: TENANT_A_UUID, status: 'active' } })
        });
        expect(failResolve.valid).toBe(false);
        expect(failResolve.status).toBe(503);

        // Revocation remains functional with valid key
        process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = TEST_HEX_KEY_A;
        const revoked = await revokePublicChatToken(issued.token, { cacheClient: redis });
        expect(revoked.revoked).toBe(true);
        expect(redis.entries.has(storageKey)).toBe(false);
    });

    test('13-14. Migração controlada de legado em texto claro (public_chat_token:* e short_url:*) preserva TTL restante e rejeita expirado', async () => {
        const redis = createSharedRedisMock();

        // A) Active legacy public_chat_token with 180s TTL remaining (exp 300s away, Redis TTL 180s -> capped to 180s)
        const legacyPctToken = `pct_${crypto.randomBytes(32).toString('base64url')}`;
        const legacyPctDigest = crypto.createHash('sha256').update(legacyPctToken).digest('hex');
        const legacyPctKey = `public_chat_token:${legacyPctDigest}`;
        await redis.setEx(legacyPctKey, 180, JSON.stringify({
            tid: TENANT_A_UUID,
            k: FAKE_KEY_A,
            scope: 'public_chat_only',
            exp: Date.now() + 300000
        }));

        const verifiedPct = await verifyPublicChatToken(legacyPctToken, { cacheClient: redis });
        expect(verifiedPct).toBeTruthy();
        expect(verifiedPct.k).toBe(FAKE_KEY_A);

        const migratedPctRaw = redis.entries.get(legacyPctKey);
        expect(migratedPctRaw).not.toContain(FAKE_KEY_A);
        expect(JSON.parse(migratedPctRaw).__lm_cache_enc__).toBe(1);
        expect(redis.ttls.get(legacyPctKey)).toBe(180);

        // B) Expired legacy public_chat_token -> rejected and removed
        const expiredPctToken = `pct_${crypto.randomBytes(32).toString('base64url')}`;
        const expiredPctDigest = crypto.createHash('sha256').update(expiredPctToken).digest('hex');
        const expiredPctKey = `public_chat_token:${expiredPctDigest}`;
        await redis.setEx(expiredPctKey, 60, JSON.stringify({
            tid: TENANT_A_UUID,
            k: FAKE_KEY_A,
            scope: 'public_chat_only',
            exp: Date.now() - 5000
        }));

        const verifyExpired = await verifyPublicChatToken(expiredPctToken, { cacheClient: redis });
        expect(verifyExpired).toBeNull();
        expect(redis.entries.has(expiredPctKey)).toBe(false);

        // C) Active legacy short_url with 420s TTL remaining -> migrated encrypted keeping TTL=420 (not extended to 3600)
        const legacyShortKey = 'short_url:lEgA01';
        await redis.setEx(legacyShortKey, 420, JSON.stringify({
            short_code: 'lEgA01',
            api_key: FAKE_KEY_A,
            tenant_uuid: TENANT_A_UUID,
            robot_name: 'Legacy Bot',
            status: 'active'
        }));

        const deps = {
            CacheManager: {
                get: (k) => redis.get(k),
                set: (k, v, ttl) => redis.setEx(k, ttl, v),
                del: (k) => redis.del(k)
            },
            getCacheClient: () => redis,
            DatabaseHelpers: {
                getShortUrl: async (code) => code === 'lEgA01' ? {
                    short_code: 'lEgA01',
                    api_key: FAKE_KEY_A,
                    tenant_uuid: TENANT_A_UUID,
                    robot_name: 'Legacy Bot',
                    sales_url: 'https://loja.exemplo',
                    instructions: 'OK',
                    status: 'active'
                } : null
            },
            ShortUrlGenerator,
            validateApiKey: async (k) => k === FAKE_KEY_A
                ? { success: true, tenant: { id: TENANT_A_UUID, status: 'active' } }
                : { success: false, reasonCode: 'INVALID_KEY' }
        };

        const ctx = await resolvePublicAssistantContext('lEgA01', deps);
        expect(ctx.valid).toBe(true);
        expect(ctx._internalApiKey).toBe(FAKE_KEY_A);

        const migratedShortRaw = redis.entries.get(legacyShortKey);
        expect(migratedShortRaw).not.toContain(FAKE_KEY_A);
        expect(migratedShortRaw).not.toContain(TENANT_A_UUID);
        expect(JSON.parse(migratedShortRaw).__lm_cache_enc__).toBe(1);
        expect(redis.ttls.get(legacyShortKey)).toBe(420);
    });

    test('15-16. Multi-instância: Instância B com mesma chave lê normalmente; Instância C com chave errada falha fechado sem corromper o Redis compartilhado', async () => {
        const sharedRedis = createSharedRedisMock();

        // Instância A emite pct_ e grava short_url com KEY_A
        const issued = await issuePublicChatToken(
            { tenantId: TENANT_A_UUID, apiKey: FAKE_KEY_A },
            { cacheClient: sharedRedis, encryptionKey: TEST_HEX_KEY_A }
        );
        const encShort = encryptShortUrlCacheRecord('mUlT01', {
            short_code: 'mUlT01',
            api_key: FAKE_KEY_A,
            tenant_uuid: TENANT_A_UUID,
            status: 'active'
        }, { encryptionKey: TEST_HEX_KEY_A });
        await sharedRedis.setEx('short_url:mUlT01', 3600, encShort.serialized);

        const sharedDb = {
            getShortUrl: async (code) => code === 'mUlT01' ? {
                short_code: 'mUlT01',
                api_key: FAKE_KEY_A,
                tenant_uuid: TENANT_A_UUID,
                status: 'active'
            } : null
        };
        const validateApiKey = async (k) => k === FAKE_KEY_A
            ? { success: true, tenant: { id: TENANT_A_UUID, status: 'active' } }
            : { success: false };

        // Instância B com MESMA chave lê ambos com sucesso
        const pctB = await resolveFromPublicChatToken(issued.token, {
            cacheClient: sharedRedis,
            encryptionKey: TEST_HEX_KEY_A,
            validateApiKey
        });
        expect(pctB.valid).toBe(true);
        expect(pctB._internalApiKey).toBe(FAKE_KEY_A);

        const shortB = await resolvePublicAssistantContext('mUlT01', {
            CacheManager: { get: (k) => sharedRedis.get(k), set: (k, v, t) => sharedRedis.setEx(k, t, v) },
            cacheClient: sharedRedis,
            DatabaseHelpers: sharedDb,
            ShortUrlGenerator,
            validateApiKey,
            encryptionKey: TEST_HEX_KEY_A
        });
        expect(shortB.valid).toBe(true);

        // Instância C com CHAVE ERRADA (KEY_B) falha fechado 503 sem deletar registros da Instância A/B
        const beforeCount = sharedRedis.entries.size;
        const pctC = await resolveFromPublicChatToken(issued.token, {
            cacheClient: sharedRedis,
            encryptionKey: TEST_HEX_KEY_B,
            validateApiKey
        });
        expect(pctC.valid).toBe(false);
        expect(pctC.status).toBe(503);
        expect(pctC.reasonCode).toBe('CACHE_DECRYPTION_FAILED');

        const shortC = await resolvePublicAssistantContext('mUlT01', {
            CacheManager: { get: (k) => sharedRedis.get(k), set: (k, v, t) => sharedRedis.setEx(k, t, v), del: (k) => sharedRedis.del(k) },
            cacheClient: sharedRedis,
            DatabaseHelpers: sharedDb,
            ShortUrlGenerator,
            validateApiKey,
            encryptionKey: TEST_HEX_KEY_B
        });
        expect(shortC.valid).toBe(false);
        expect(shortC.status).toBe(503);
        expect(shortC.reasonCode).toBe('CACHE_DECRYPTION_FAILED');
        expect(sharedRedis.entries.size).toBe(beforeCount);

        // Instância B ainda lê com sucesso após rejeição da Instância C
        const stillWorks = await verifyPublicChatToken(issued.token, {
            cacheClient: sharedRedis,
            encryptionKey: TEST_HEX_KEY_A
        });
        expect(stillWorks).toBeTruthy();
        expect(stillWorks.k).toBe(FAKE_KEY_A);
    });

    test('17-20. Middleware público com registros AEAD funciona nos endpoints de visitante, isola rotas admin, e nunca vaza chaves/segredos em logs ou erros', async () => {
        const sharedRedis = createSharedRedisMock();
        const logs = [];
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation((...args) => logs.push(args.join(' ')));
        const errSpy = jest.spyOn(console, 'error').mockImplementation((...args) => logs.push(args.join(' ')));

        try {
            const { token: pctToken } = await issuePublicChatToken(
                { tenantId: TENANT_A_UUID, apiKey: FAKE_KEY_A },
                { cacheClient: sharedRedis }
            );
            const encShort = encryptShortUrlCacheRecord('wArM01', {
                short_code: 'wArM01',
                api_key: FAKE_KEY_A,
                tenant_uuid: TENANT_A_UUID,
                status: 'active'
            });
            await sharedRedis.setEx('short_url:wArM01', 3600, encShort.serialized);

            const app = express();
            app.use(express.json());
            app.use((req, _res, next) => { req.session = {}; next(); });
            app.use(createPublicAssistantMiddleware({
                CacheManager: { get: (k) => sharedRedis.get(k), set: (k, v, t) => sharedRedis.setEx(k, t, v), del: (k) => sharedRedis.del(k) },
                cacheClient: sharedRedis,
                DatabaseHelpers: {
                    getShortUrl: async (code) => code === 'wArM01' ? {
                        short_code: 'wArM01',
                        api_key: FAKE_KEY_A,
                        tenant_uuid: TENANT_A_UUID,
                        status: 'active'
                    } : null
                },
                ShortUrlGenerator,
                validateApiKey: async (k) => k === FAKE_KEY_A
                    ? { success: true, tenant: { id: TENANT_A_UUID, status: 'active' } }
                    : { success: false }
            }));

            app.post('/api/chat-universal', (req, res) => {
                if (!req._publicAssistantAuthorized) return res.status(401).json({ success: false });
                return res.json({ success: true, tenantId: req._publicAssistantContext.tenantId });
            });
            app.post('/api/cache/clear', (req, res) => {
                if (req._publicAssistantAuthorized) return res.status(500).json({ leak: true });
                return res.status(401).json({ success: false });
            });

            const resPct = await request(app).post('/api/chat-universal').send({ publicChatToken: pctToken }).expect(200);
            expect(resPct.body.tenantId).toBe(TENANT_A_UUID);

            const resShort = await request(app).post('/api/chat-universal').send({ shortCode: 'wArM01' }).expect(200);
            expect(resShort.body.tenantId).toBe(TENANT_A_UUID);

            // Token público não autoriza rota administrativa
            await request(app).post('/api/cache/clear').send({ publicChatToken: pctToken }).expect(401);

            // Provocar erro de chave errada/ausente e verificar logs/redact
            delete process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
            const errResp = await request(app).post('/api/chat-universal').send({ publicChatToken: pctToken }).expect(503);
            expect(JSON.stringify(errResp.body)).not.toContain(FAKE_KEY_A);
            expect(JSON.stringify(errResp.body)).not.toContain(TEST_HEX_KEY_A);

            const redacted = redactSensitiveErrorMessage(
                `Failed redis://user:SuperSecret123@redis.internal:6379?apiKey=${FAKE_KEY_A} token=${pctToken}`
            );
            expect(redacted).not.toContain('SuperSecret123');
            expect(redacted).not.toContain(FAKE_KEY_A);
            expect(redacted).not.toContain(pctToken);
            expect(redacted).toContain('[REDACTED]');

            const joinedLogs = logs.join('\n');
            expect(joinedLogs).not.toContain(FAKE_KEY_A);
            expect(joinedLogs).not.toContain(FAKE_KEY_B);
            expect(joinedLogs).not.toContain(TEST_HEX_KEY_A);
            expect(joinedLogs).not.toContain(TEST_HEX_KEY_B);
            expect(joinedLogs).not.toContain(pctToken);
        } finally {
            warnSpy.mockRestore();
            errSpy.mockRestore();
        }
    });

    test('21. Cache miss em short_url:* reconstrói do banco, aquece cache criptografado (nunca texto claro) e server.js exige AEAD no POST /api/create-short-url', async () => {
        const fs = require('fs');
        const path = require('path');
        const sharedRedis = createSharedRedisMock();

        const deps = {
            CacheManager: {
                get: (k) => sharedRedis.get(k),
                set: (k, v, t) => sharedRedis.setEx(k, t, v),
                del: (k) => sharedRedis.del(k)
            },
            getCacheClient: () => sharedRedis,
            DatabaseHelpers: {
                getShortUrl: async (code) => code === 'mIsS01' ? {
                    short_code: 'mIsS01',
                    api_key: FAKE_KEY_A,
                    tenant_uuid: TENANT_A_UUID,
                    robot_name: 'Miss Recovery Bot',
                    sales_url: 'https://loja.exemplo',
                    instructions: 'Ok',
                    status: 'active'
                } : null
            },
            ShortUrlGenerator,
            validateApiKey: async (k) => k === FAKE_KEY_A
                ? { success: true, tenant: { id: TENANT_A_UUID, status: 'active' } }
                : { success: false }
        };

        // 1. Sem chave configurada -> falha fechada 503 mesmo em cache miss (sem bypass via DB)
        delete process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
        const blockedMiss = await resolvePublicAssistantContext('mIsS01', deps);
        expect(blockedMiss.valid).toBe(false);
        expect(blockedMiss.status).toBe(503);
        expect(blockedMiss.reasonCode).toBe('CACHE_ENCRYPTION_KEY_MISSING');
        expect(sharedRedis.entries.size).toBe(0);

        // 2. Com chave configurada -> cache miss lê DB e reaquece short_url:mIsS01 criptografado
        process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = TEST_HEX_KEY_A;
        const okMiss = await resolvePublicAssistantContext('mIsS01', deps);
        expect(okMiss.valid).toBe(true);
        expect(okMiss._internalApiKey).toBe(FAKE_KEY_A);

        const warmed = sharedRedis.entries.get('short_url:mIsS01');
        expect(typeof warmed).toBe('string');
        expect(warmed).not.toContain(FAKE_KEY_A);
        expect(warmed).not.toContain(TENANT_A_UUID);
        expect(JSON.parse(warmed).__lm_cache_enc__).toBe(1);
        expect(sharedRedis.ttls.get('short_url:mIsS01')).toBe(3600);

        // 3. Verificação estática em server.js: POST /api/create-short-url não grava cacheData cru
        const serverSrc = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
        const createRouteStart = serverSrc.indexOf("app.post('/api/create-short-url'");
        const createRouteEnd = serverSrc.indexOf("logger.info(`✅ Short URL criado:", createRouteStart);
        const createRouteSrc = serverSrc.slice(createRouteStart, createRouteEnd);
        expect(createRouteSrc).toContain('getCacheEncryptionKeyStatus');
        expect(createRouteSrc).toContain('encryptShortUrlCacheRecord');
        expect(createRouteSrc).not.toContain('JSON.stringify(cacheData)');
    });
});
