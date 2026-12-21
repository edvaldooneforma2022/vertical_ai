'use strict';

/**
 * Resolucao segura de contexto publico do assistente (Correcao P0).
 *
 * Isola visitantes publicos (/l/:shortCode, /chatbot, widget) da API Key mestra
 * do tenant. O identificador publico (shortCode / token opaco server-side pct_) e
 * resolvido exclusivamente no servidor e restrito aos endpoints de visitante.
 *
 * REGRA: Tokens pct_ sao opacos (crypto.randomBytes) sem credencial ou payload
 * codificado; este modulo NUNCA concede acesso administrativo nem popula req.session.
 */

const crypto = require('crypto');
const {
    resolveCacheEncryptionKey,
    encryptCacheRecord,
    decryptCacheRecord,
    redactSensitiveErrorMessage
} = require('./cache-credential-crypto');

const PUBLIC_VISITOR_API_PATHS = new Set([
    '/api/process-chat-inteligente',
    '/api/chat-universal',
    '/api/capture-lead',
    '/api/link-conversation',
    '/api/track-conversion'
]);

const PUBLIC_CHAT_MIDDLEWARE_BYPASS_PATHS = new Set([
    '/api/process-chat-inteligente',
    '/api/chat-universal'
]);

const PUBLIC_CHAT_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const PUBLIC_CHAT_TOKEN_KEY_PREFIX = 'public_chat_token:';
const OPAQUE_PUBLIC_CHAT_TOKEN_RE = /^pct_[A-Za-z0-9_-]{32,128}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RAW_PUBLIC_CREDENTIAL_RE = /^(?:LMV7-|lm_live_|lm_test_)/i;
const DEFAULT_PUBLIC_IDENTIFIER = 'default';

function invalidPublicContext(status, reasonCode, error) {
    return { valid: false, status, reasonCode, error };
}

function _getTokenStorageKey(token) {
    const tokenDigest = crypto.createHash('sha256').update(token).digest('hex');
    return `${PUBLIC_CHAT_TOKEN_KEY_PREFIX}${tokenDigest}`;
}

function _resolveStorageAdapter(deps = {}) {
    const hasGetCacheClient = typeof deps.getCacheClient === 'function';
    let client = deps.cacheClient || null;
    if (!client && hasGetCacheClient) {
        try {
            client = deps.getCacheClient();
        } catch (_) {
            client = null;
        }
    }
    if (!client && !hasGetCacheClient && !deps.CacheManager) {
        try {
            const cacheModule = require('../cache');
            if (typeof cacheModule.getCacheClient === 'function') {
                client = cacheModule.getCacheClient();
            }
        } catch (_) {
            client = null;
        }
    }
    // Se getCacheClient foi injetado explicitamente e retornou nulo/indefinido,
    // nao delegar para CacheManager real (cujo .set/.get silencia cacheClient nulo).
    const allowCacheManagerFallback = !client && !hasGetCacheClient && !deps.cacheClient;
    return {
        client,
        cacheManager: allowCacheManagerFallback ? (deps.CacheManager || null) : null
    };
}

async function _writeTokenRecord(storageKey, serializedRecord, ttlSeconds, deps = {}) {
    const { client, cacheManager } = _resolveStorageAdapter(deps);

    if (client && typeof client.setEx === 'function') {
        const res = await client.setEx(storageKey, ttlSeconds, serializedRecord);
        return res === 'OK' || res === true;
    }
    if (client && typeof client.set === 'function') {
        const res = await client.set(storageKey, serializedRecord, { EX: ttlSeconds });
        return res === 'OK' || res === true;
    }
    if (cacheManager && typeof cacheManager.set === 'function') {
        // Real CacheManager.set retorna undefined em erro ou sucesso; apenas mocks explicitos retornam 'OK'/true
        const res = await cacheManager.set(storageKey, serializedRecord, ttlSeconds);
        return res === 'OK' || res === true;
    }
    return false;
}

async function _readTokenRecord(storageKey, deps = {}) {
    const { client, cacheManager } = _resolveStorageAdapter(deps);

    if (client && typeof client.get === 'function') {
        return { ok: true, raw: await client.get(storageKey) };
    }
    if (cacheManager && typeof cacheManager.get === 'function') {
        return { ok: true, raw: await cacheManager.get(storageKey) };
    }
    return { ok: false, raw: null };
}

async function _deleteTokenRecord(storageKey, deps = {}) {
    const { client, cacheManager } = _resolveStorageAdapter(deps);

    if (client && typeof client.del === 'function') {
        await client.del(storageKey);
        return true;
    }
    if (cacheManager && typeof cacheManager.del === 'function') {
        await cacheManager.del(storageKey);
        return true;
    }
    return false;
}

function _getEncryptionOptions(deps = {}) {
    return deps && Object.prototype.hasOwnProperty.call(deps, 'encryptionKey')
        ? { encryptionKey: deps.encryptionKey }
        : {};
}

async function _getRecordTtlSeconds(storageKey, deps = {}) {
    const { client, cacheManager } = _resolveStorageAdapter(deps);
    if (client && typeof client.ttl === 'function') {
        const ttl = await client.ttl(storageKey);
        return Number.isFinite(ttl) ? ttl : -1;
    }
    if (cacheManager && typeof cacheManager.ttl === 'function') {
        const ttl = await cacheManager.ttl(storageKey);
        return Number.isFinite(ttl) ? ttl : -1;
    }
    return null;
}

function _resolveShortUrlStorage(deps = {}) {
    const cacheManager = deps?.CacheManager || null;
    let client = deps?.cacheClient || null;
    if (!client && typeof deps?.getCacheClient === 'function') {
        try {
            client = deps.getCacheClient();
        } catch (_) {
            client = null;
        }
    }
    return { cacheManager, client };
}

async function _readShortUrlCacheRaw(cacheKey, deps = {}) {
    const { cacheManager, client } = _resolveShortUrlStorage(deps);
    if (cacheManager && typeof cacheManager.get === 'function') {
        return await cacheManager.get(cacheKey);
    }
    if (client && typeof client.get === 'function') {
        return await client.get(cacheKey);
    }
    return null;
}

async function _writeShortUrlCacheRaw(cacheKey, serialized, ttlSeconds, deps = {}) {
    const { cacheManager, client } = _resolveShortUrlStorage(deps);
    if (cacheManager && typeof cacheManager.set === 'function') {
        await cacheManager.set(cacheKey, serialized, ttlSeconds);
        return true;
    }
    if (client && typeof client.setEx === 'function') {
        await client.setEx(cacheKey, ttlSeconds, serialized);
        return true;
    }
    if (client && typeof client.set === 'function') {
        await client.set(cacheKey, serialized, { EX: ttlSeconds });
        return true;
    }
    return false;
}

async function _deleteShortUrlCacheKey(cacheKey, deps = {}) {
    const { cacheManager, client } = _resolveShortUrlStorage(deps);
    if (cacheManager && typeof cacheManager.del === 'function') {
        await cacheManager.del(cacheKey);
        return true;
    }
    if (client && typeof client.del === 'function') {
        await client.del(cacheKey);
        return true;
    }
    return false;
}

async function _getShortUrlTtlSeconds(cacheKey, deps = {}) {
    const { cacheManager, client } = _resolveShortUrlStorage(deps);
    if (client && typeof client.ttl === 'function') {
        const ttl = await client.ttl(cacheKey);
        return Number.isFinite(ttl) ? ttl : null;
    }
    if (cacheManager && typeof cacheManager.ttl === 'function') {
        const ttl = await cacheManager.ttl(cacheKey);
        return Number.isFinite(ttl) ? ttl : null;
    }
    return null;
}

function encryptShortUrlCacheRecord(shortCode, payload, deps = {}) {
    return encryptCacheRecord('short_url', `short_url:${shortCode}`, payload, _getEncryptionOptions(deps));
}

function decryptShortUrlCacheRecord(shortCode, rawValue, deps = {}) {
    return decryptCacheRecord('short_url', `short_url:${shortCode}`, rawValue, _getEncryptionOptions(deps));
}

/**
 * Redaciona credenciais conhecidas em URLs ou mensagens para uso seguro em logs/persistencia.
 */
function redactSecretsFromUrl(rawValue) {
    if (!rawValue || typeof rawValue !== 'string') return rawValue || '';
    let sanitized = rawValue;

    // Mascarar parametros de query sensiveis (ex: apiKey=..., key=..., token=..., webhook_secret=...)
    sanitized = sanitized.replace(
        /([?&](?:api_?key|key|token|widgetToken|webhook_secret|access_token)=)([^&#\s]+)/gi,
        '$1[REDACTED]'
    );

    // Mascarar eventuais chaves mestras inline fora de parametro padrao
    sanitized = sanitized.replace(/\bLMV7-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}\b/gi, '[REDACTED_KEY]');
    sanitized = sanitized.replace(/\blm_(?:live|test)_[a-f0-9]{16,}\b/gi, '[REDACTED_KEY]');

    return sanitized;
}

/**
 * Mascara apiKey para logs operacionais preservando apenas prefixo curto para diagnostico.
 */
function maskApiKey(apiKey) {
    if (!apiKey || typeof apiKey !== 'string') return '[VAZIA]';
    if (apiKey.length <= 8) return '***';
    return `${apiKey.substring(0, 6)}***`;
}

/**
 * Extrai identificador publico (shortCode) apenas de campos conhecidos do body.
 */
function extractPublicShortCode(req) {
    const raw = req?.body?.shortCode || req?.body?.shortId || req?.body?.wlId || req?.body?.assistantId || '';
    if (typeof raw !== 'string') return '';
    return raw.trim();
}

/**
 * Emite token opaco aleatorio (pct_) armazenado apenas no servidor com TTL explicito.
 * O token nao contem API Key, tenantId nem metadados codificados.
 */
async function issuePublicChatToken({ tenantId, apiKey, ttlMs = PUBLIC_CHAT_TOKEN_TTL_MS } = {}, deps = {}) {
    if (!tenantId || !apiKey) {
        return {
            issued: false,
            token: '',
            reasonCode: 'MISSING_CONTEXT',
            error: 'Contexto inválido para emissão de token público.'
        };
    }

    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
        return {
            issued: false,
            token: '',
            reasonCode: 'INVALID_TTL',
            error: 'TTL inválido para token público.'
        };
    }

    const encOpts = _getEncryptionOptions(deps);
    const keyStatus = resolveCacheEncryptionKey(encOpts);
    if (!keyStatus.ok) {
        console.error(`❌ [PublicAssistantContext] Chave AEAD de cache indisponível (${keyStatus.code}).`);
        return {
            issued: false,
            token: '',
            reasonCode: keyStatus.code || 'CACHE_ENCRYPTION_UNAVAILABLE',
            error: 'Armazenamento seguro de sessão temporariamente indisponível.'
        };
    }

    const token = `pct_${crypto.randomBytes(32).toString('base64url')}`;
    const storageKey = _getTokenStorageKey(token);
    const ttlSeconds = Math.max(1, Math.ceil(ttlMs / 1000));
    const exp = Date.now() + ttlMs;
    const record = {
        tid: tenantId,
        k: apiKey,
        scope: 'public_chat_only',
        exp,
        createdAt: Date.now()
    };

    const encrypted = encryptCacheRecord('public_chat_token', storageKey, record, encOpts);
    if (!encrypted.ok) {
        console.error(`❌ [PublicAssistantContext] Falha ao criptografar token público (${encrypted.code}).`);
        return {
            issued: false,
            token: '',
            reasonCode: encrypted.code || 'CACHE_ENCRYPTION_UNAVAILABLE',
            error: 'Armazenamento seguro de sessão temporariamente indisponível.'
        };
    }

    try {
        const persisted = await _writeTokenRecord(storageKey, encrypted.serialized, ttlSeconds, deps);
        if (!persisted) {
            console.error('❌ [PublicAssistantContext] Armazenamento de token público indisponível (fail-closed).');
            return {
                issued: false,
                token: '',
                reasonCode: 'CACHE_UNAVAILABLE',
                error: 'Armazenamento temporariamente indisponível.'
            };
        }
        return {
            issued: true,
            token,
            expiresAt: exp,
            ttlSeconds
        };
    } catch (err) {
        console.error('❌ [PublicAssistantContext] Erro ao persistir token público:', redactSensitiveErrorMessage(err.message));
        return {
            issued: false,
            token: '',
            reasonCode: 'CACHE_UNAVAILABLE',
            error: 'Armazenamento temporariamente indisponível.'
        };
    }
}

async function _verifyTokenDetailed(token, deps = {}) {
    if (!token || typeof token !== 'string' || !OPAQUE_PUBLIC_CHAT_TOKEN_RE.test(token)) {
        return { valid: false, isInfraError: false, reasonCode: 'INVALID_TOKEN_FORMAT', record: null };
    }

    const encOpts = _getEncryptionOptions(deps);
    const keyStatus = resolveCacheEncryptionKey(encOpts);
    if (!keyStatus.ok) {
        console.error(`❌ [PublicAssistantContext] Falha AEAD ao verificar token público (${keyStatus.code}).`);
        return {
            valid: false,
            isInfraError: true,
            reasonCode: keyStatus.code || 'CACHE_ENCRYPTION_UNAVAILABLE',
            record: null
        };
    }

    const storageKey = _getTokenStorageKey(token);
    let readRes;
    try {
        readRes = await _readTokenRecord(storageKey, deps);
    } catch (err) {
        console.error('❌ [PublicAssistantContext] Erro ao consultar token público no cache:', redactSensitiveErrorMessage(err.message));
        return { valid: false, isInfraError: true, reasonCode: 'CACHE_UNAVAILABLE', record: null };
    }

    if (!readRes.ok) {
        return { valid: false, isInfraError: true, reasonCode: 'CACHE_UNAVAILABLE', record: null };
    }

    if (!readRes.raw) {
        return { valid: false, isInfraError: false, reasonCode: 'TOKEN_NOT_FOUND_OR_EXPIRED', record: null };
    }

    if (typeof readRes.raw !== 'string') {
        try { await _deleteTokenRecord(storageKey, deps); } catch (_) {}
        return { valid: false, isInfraError: false, reasonCode: 'INVALID_TOKEN_RECORD', record: null };
    }

    const decrypted = decryptCacheRecord('public_chat_token', storageKey, readRes.raw, encOpts);
    if (!decrypted.ok) {
        console.warn(`⚠️ [PublicAssistantContext] Registro de token rejeitado (${decrypted.code}).`);
        if (decrypted.shouldInvalidate) {
            try { await _deleteTokenRecord(storageKey, deps); } catch (_) {}
        }
        return {
            valid: false,
            isInfraError: Boolean(decrypted.isInfraError),
            reasonCode: decrypted.code || 'INVALID_TOKEN_RECORD',
            record: null
        };
    }

    const parsed = decrypted.data;
    if (!parsed || parsed.scope !== 'public_chat_only' || !parsed.tid || !parsed.k || parsed.revoked === true) {
        try { await _deleteTokenRecord(storageKey, deps); } catch (_) {}
        return { valid: false, isInfraError: false, reasonCode: 'INVALID_TOKEN_RECORD', record: null };
    }
    if (!Number.isFinite(parsed.exp) || parsed.exp <= Date.now()) {
        try { await _deleteTokenRecord(storageKey, deps); } catch (_) {}
        return { valid: false, isInfraError: false, reasonCode: 'TOKEN_EXPIRED', record: null };
    }

    // Migracao preguicosa segura para registros legados ainda validos preservando TTL restante
    if (decrypted.needsMigration) {
        try {
            const expRemainingSec = Math.max(1, Math.ceil((parsed.exp - Date.now()) / 1000));
            const redisTtl = await _getRecordTtlSeconds(storageKey, deps);
            if (redisTtl === -2) {
                return { valid: false, isInfraError: false, reasonCode: 'TOKEN_NOT_FOUND_OR_EXPIRED', record: null };
            }
            const remainingTtl = (Number.isFinite(redisTtl) && redisTtl > 0)
                ? Math.max(1, Math.min(expRemainingSec, Math.floor(redisTtl)))
                : expRemainingSec;
            const reEncrypted = encryptCacheRecord('public_chat_token', storageKey, parsed, encOpts);
            if (reEncrypted.ok) {
                await _writeTokenRecord(storageKey, reEncrypted.serialized, remainingTtl, deps);
            }
        } catch (migErr) {
            console.warn('⚠️ [PublicAssistantContext] Falha na migração preguiçosa de token:', redactSensitiveErrorMessage(migErr.message));
        }
    }

    return { valid: true, isInfraError: false, reasonCode: 'OK', record: parsed };
}

/**
 * Valida token opaco publico consultando o armazenamento no servidor.
 */
async function verifyPublicChatToken(token, deps = {}) {
    const res = await _verifyTokenDetailed(token, deps);
    return res.valid ? res.record : null;
}

/**
 * Revoga imediatamente um token publico opaco no armazenamento do servidor.
 */
async function revokePublicChatToken(token, deps = {}) {
    if (!token || typeof token !== 'string' || !OPAQUE_PUBLIC_CHAT_TOKEN_RE.test(token)) {
        return { revoked: false, reasonCode: 'INVALID_TOKEN_FORMAT' };
    }
    const storageKey = _getTokenStorageKey(token);
    try {
        const removed = await _deleteTokenRecord(storageKey, deps);
        return removed
            ? { revoked: true }
            : { revoked: false, reasonCode: 'CACHE_UNAVAILABLE' };
    } catch (err) {
        console.error('❌ [PublicAssistantContext] Erro ao revogar token público:', err.message);
        return { revoked: false, reasonCode: 'CACHE_UNAVAILABLE' };
    }
}

/**
 * Resolve contexto público a partir de uma credencial V1/V2 real (API Key).
 * A credencial é validada no servidor; o tenant retornado é sempre o tenant
 * canônico (tenants.id UUID). A credencial nunca é usada como identidade.
 */
async function resolvePublicCredentialContext(apiKey, deps = {}) {
    const { validateApiKey, schedulingManager } = deps;

    if (typeof validateApiKey !== 'function') {
        return invalidPublicContext(503, 'INFRA_UNAVAILABLE', 'Serviço temporariamente indisponível.');
    }

    const validation = await validateApiKey(apiKey);
    const isValid = validation.valid === true || validation.success === true;
    if (!isValid) {
        return {
            valid: false,
            status: validation.isInfraError ? 503 : 401,
            reasonCode: validation.reasonCode || 'INVALID_API_KEY',
            error: validation.isInfraError
                ? 'Serviço temporariamente indisponível.'
                : 'Credencial inválida, revogada ou tenant inativo.'
        };
    }

    const tenantId = validation.tenant?.id || validation.tenantId;
    if (!tenantId || !UUID_RE.test(String(tenantId))) {
        return invalidPublicContext(503, 'TENANT_ID_INVALID', 'Tenant canônico inválido para o assistente.');
    }

    const tenant = { ...(validation.tenant || {}), id: validation.tenant?.id || tenantId };

    let calendarHash = null;
    try {
        if (schedulingManager && typeof schedulingManager.generatePublicHash === 'function') {
            calendarHash = schedulingManager.generatePublicHash(apiKey);
        }
    } catch (calErr) {
        console.warn('⚠️ [PublicAssistantContext] Erro ao gerar calendarHash para credencial:', calErr.message);
    }

    return {
        valid: true,
        shortCode: null,
        robotName: 'Assistente IA',
        salesUrl: '',
        instructions: '',
        tenantId,
        tenant,
        calendarHash,
        _internalApiKey: apiKey,
        source: 'api_key'
    };
}

/**
 * Resolve contexto publico do assistente exclusivamente no servidor a partir do shortCode,
 * de um token opaco público (pct_) ou de uma credencial V1/V2 real.
 */
async function resolvePublicAssistantContext(shortCode, deps = {}) {
    const {
        CacheManager,
        DatabaseHelpers,
        ShortUrlGenerator,
        validateApiKey,
        schedulingManager
    } = deps;

    if (typeof shortCode === 'string' && OPAQUE_PUBLIC_CHAT_TOKEN_RE.test(shortCode)) {
        return resolveFromPublicChatToken(shortCode, deps);
    }

    if (typeof shortCode === 'string' && RAW_PUBLIC_CREDENTIAL_RE.test(shortCode.trim())) {
        return resolvePublicCredentialContext(shortCode.trim(), deps);
    }

    if (!DatabaseHelpers || typeof DatabaseHelpers.getShortUrl !== 'function' || typeof validateApiKey !== 'function') {
        return {
            valid: false,
            status: 503,
            reasonCode: 'INFRA_UNAVAILABLE',
            error: 'Serviço temporariamente indisponível.'
        };
    }

    const encOpts = _getEncryptionOptions(deps);
    const hasCacheLayer = Boolean(
        (CacheManager && (typeof CacheManager.get === 'function' || typeof CacheManager.set === 'function'))
        || deps.cacheClient
        || typeof deps.getCacheClient === 'function'
    );
    if (hasCacheLayer) {
        const keyStatus = resolveCacheEncryptionKey(encOpts);
        if (!keyStatus.ok) {
            console.error(`❌ [PublicAssistantContext] Chave AEAD de cache indisponível para short_url (${keyStatus.code}).`);
            return {
                valid: false,
                status: 503,
                reasonCode: keyStatus.code || 'CACHE_ENCRYPTION_UNAVAILABLE',
                error: 'Serviço temporariamente indisponível.'
            };
        }
    }

    // 1. Buscar no cache (quando disponivel) e confirmar no banco caso ausente
    const cacheKey = `short_url:${shortCode}`;
    let shortUrl = null;
    let fromCache = false;
    let needsMigration = false;
    if (hasCacheLayer) {
        let cachedRaw = null;
        try {
            cachedRaw = await _readShortUrlCacheRaw(cacheKey, deps);
        } catch (cacheErr) {
            console.warn('⚠️ [PublicAssistantContext] Erro ao ler cache, consultando banco:', redactSensitiveErrorMessage(cacheErr.message));
            cachedRaw = null;
        }

        if (cachedRaw !== null && cachedRaw !== undefined && cachedRaw !== '') {
            if (typeof cachedRaw === 'string') {
                const decrypted = decryptShortUrlCacheRecord(shortCode, cachedRaw, deps);
                if (!decrypted.ok) {
                    console.warn(`⚠️ [PublicAssistantContext] Cache short_url rejeitado (${decrypted.code}).`);
                    if (decrypted.shouldInvalidate) {
                        try { await _deleteShortUrlCacheKey(cacheKey, deps); } catch (_) {}
                    }
                    return {
                        valid: false,
                        status: 503,
                        reasonCode: decrypted.code || 'CACHE_DECRYPTION_FAILED',
                        error: 'Serviço temporariamente indisponível.'
                    };
                }
                shortUrl = decrypted.data;
                fromCache = true;
                needsMigration = Boolean(decrypted.needsMigration);
            } else {
                // Evita aceitar objetos não serializados ou manipulados fora do envelope AEAD
                try { await _deleteShortUrlCacheKey(cacheKey, deps); } catch (_) {}
                return {
                    valid: false,
                    status: 503,
                    reasonCode: 'CACHE_RECORD_CORRUPT',
                    error: 'Serviço temporariamente indisponível.'
                };
            }
        }
    }

    // Sempre validar status ativo no banco se veio do cache sem status explicito ou em cache miss
    if (!shortUrl) {
        try {
            shortUrl = await DatabaseHelpers.getShortUrl(shortCode);
        } catch (dbErr) {
            console.error('❌ [PublicAssistantContext] Erro ao consultar short_urls:', redactSensitiveErrorMessage(dbErr.message));
            return {
                valid: false,
                status: 503,
                reasonCode: 'DB_ERROR',
                error: 'Serviço temporariamente indisponível.'
            };
        }
    } else if (fromCache && shortUrl.status && shortUrl.status !== 'active') {
        shortUrl = null;
    }

    if (!shortUrl) {
        return {
            valid: false,
            status: 404,
            reasonCode: 'SHORT_URL_NOT_FOUND',
            error: 'Assistente não encontrado ou desativado.'
        };
    }

    // Em cache hit, confirmar se o registro ainda esta ativo no banco (evita uso apos exclusao)
    let freshRow = null;
    if (fromCache) {
        try {
            freshRow = await DatabaseHelpers.getShortUrl(shortCode);
            if (!freshRow) {
                try { await _deleteShortUrlCacheKey(cacheKey, deps); } catch (_) {}
                return {
                    valid: false,
                    status: 404,
                    reasonCode: 'SHORT_URL_INACTIVE',
                    error: 'Assistente não encontrado ou desativado.'
                };
            }
            shortUrl = freshRow;
        } catch (recheckErr) {
            console.error('❌ [PublicAssistantContext] Falha ao revalidar short_url no banco:', redactSensitiveErrorMessage(recheckErr.message));
            return {
                valid: false,
                status: 503,
                reasonCode: 'DB_ERROR',
                error: 'Serviço temporariamente indisponível.'
            };
        }
    }

    if (shortUrl.status && shortUrl.status !== 'active') {
        return {
            valid: false,
            status: 403,
            reasonCode: 'SHORT_URL_INACTIVE',
            error: 'Assistente desativado.'
        };
    }

    const internalApiKey = shortUrl.api_key;
    if (!internalApiKey) {
        return {
            valid: false,
            status: 403,
            reasonCode: 'MISSING_TENANT_BINDING',
            error: 'Assistente sem vínculo válido de tenant.'
        };
    }

    // 2. Validar estado real da credencial e do tenant em tempo real
    const validation = await validateApiKey(internalApiKey);
    if (!validation.success) {
        if (validation.isInfraError) {
            return {
                valid: false,
                status: 503,
                reasonCode: 'INFRA_ERROR',
                error: 'Serviço temporariamente indisponível.'
            };
        }
        return {
            valid: false,
            status: validation.reasonCode === 'TENANT_SUSPENDED' ? 403 : 401,
            reasonCode: validation.reasonCode || 'TENANT_UNAUTHORIZED',
            error: validation.reasonCode === 'TENANT_SUSPENDED'
                ? 'Conta temporariamente suspensa.'
                : 'Assistente não autorizado.'
        };
    }

    // 3. Garantir consistencia entre tenant_uuid do short_url e tenant canônico validado
    if (shortUrl.tenant_uuid && validation.tenant?.id && shortUrl.tenant_uuid !== validation.tenant.id) {
        console.error(`🚫 [SECURITY] Divergência tenant_uuid em short_url ${shortCode}`);
        return {
            valid: false,
            status: 403,
            reasonCode: 'TENANT_MISMATCH',
            error: 'Assistente não autorizado para este tenant.'
        };
    }

    let calendarHash = null;
    try {
        if (schedulingManager && typeof schedulingManager.generatePublicHash === 'function') {
            calendarHash = schedulingManager.generatePublicHash(internalApiKey);
        }
    } catch (calErr) {
        console.warn('⚠️ [PublicAssistantContext] Erro ao gerar calendarHash:', redactSensitiveErrorMessage(calErr.message));
    }

    // Aquecimento seguro em cache miss ou migracao preguicosa de registro legado valido
    if (hasCacheLayer && (needsMigration || !fromCache)) {
        try {
            const canonicalCachePayload = {
                short_code: shortCode,
                api_key: internalApiKey,
                ...(shortUrl.tenant_uuid || validation.tenant?.id ? { tenant_uuid: shortUrl.tenant_uuid || validation.tenant.id } : {}),
                long_url: shortUrl.long_url || shortUrl.original_url || '',
                robot_name: shortUrl.robot_name || 'Assistente IA',
                sales_url: shortUrl.sales_url || '',
                instructions: shortUrl.instructions || '',
                status: 'active'
            };

            let targetTtl = 3600;
            if (needsMigration) {
                const redisTtl = await _getShortUrlTtlSeconds(cacheKey, deps);
                if (redisTtl === -2) {
                    targetTtl = 0;
                } else if (redisTtl !== null && redisTtl > 0) {
                    targetTtl = Math.max(1, Math.min(3600, Math.floor(redisTtl)));
                }
            }

            if (targetTtl > 0) {
                const encryptedCache = encryptShortUrlCacheRecord(shortCode, canonicalCachePayload, deps);
                if (encryptedCache.ok) {
                    await _writeShortUrlCacheRaw(cacheKey, encryptedCache.serialized, targetTtl, deps);
                }
            }
        } catch (cacheWriteErr) {
            console.warn('⚠️ [PublicAssistantContext] Falha ao persistir short_url criptografado em cache:', redactSensitiveErrorMessage(cacheWriteErr.message));
        }
    }

    return {
        valid: true,
        shortCode,
        robotName: shortUrl.robot_name || 'Assistente IA',
        salesUrl: shortUrl.sales_url || '',
        instructions: shortUrl.instructions || '',
        tenantId: validation.tenant.id,
        tenant: validation.tenant,
        calendarHash,
        _internalApiKey: internalApiKey
    };
}

/**
 * Resolve contexto publico via token opaco armazenado no servidor (fallback legado sem expor apiKey no HTML).
 */
async function resolveFromPublicChatToken(token, deps = {}) {
    const {
        validateApiKey,
        schedulingManager,
        CacheManager,
        cacheClient,
        getCacheClient
    } = deps || {};

    if (typeof validateApiKey !== 'function') {
        return {
            valid: false,
            status: 503,
            reasonCode: 'INFRA_UNAVAILABLE',
            error: 'Serviço temporariamente indisponível.'
        };
    }

    const tokenDeps = { CacheManager, cacheClient, getCacheClient };
    if (deps && Object.prototype.hasOwnProperty.call(deps, 'encryptionKey')) {
        tokenDeps.encryptionKey = deps.encryptionKey;
    }
    const tokenCheck = await _verifyTokenDetailed(token, tokenDeps);
    if (!tokenCheck.valid) {
        if (tokenCheck.isInfraError) {
            return {
                valid: false,
                status: 503,
                reasonCode: tokenCheck.reasonCode || 'CACHE_UNAVAILABLE',
                error: 'Serviço temporariamente indisponível.'
            };
        }
        return {
            valid: false,
            status: 401,
            reasonCode: tokenCheck.reasonCode || 'INVALID_PUBLIC_TOKEN',
            error: 'Sessão pública de chat inválida ou expirada.'
        };
    }

    const parsed = tokenCheck.record;
    const validation = await validateApiKey(parsed.k);
    if (!validation.success) {
        if (validation.isInfraError) {
            return { valid: false, status: 503, reasonCode: 'INFRA_ERROR', error: 'Serviço temporariamente indisponível.' };
        }
        if (validation.reasonCode === 'TENANT_SUSPENDED') {
            return { valid: false, status: 403, reasonCode: 'TENANT_SUSPENDED', error: 'Conta temporariamente suspensa.' };
        }
        return { valid: false, status: 401, reasonCode: validation.reasonCode || 'UNAUTHORIZED', error: 'Assistente não autorizado.' };
    }

    if (validation.tenant.id !== parsed.tid) {
        return { valid: false, status: 403, reasonCode: 'TENANT_MISMATCH', error: 'Contexto inválido para este tenant.' };
    }

    let calendarHash = null;
    try {
        if (schedulingManager && typeof schedulingManager.generatePublicHash === 'function') {
            calendarHash = schedulingManager.generatePublicHash(parsed.k);
        }
    } catch (_) {}

    return {
        valid: true,
        shortCode: null,
        tenantId: validation.tenant.id,
        tenant: validation.tenant,
        calendarHash,
        _internalApiKey: parsed.k
    };
}

/**
 * Cria middleware Express para resolver contexto publico SOMENTE nas 5 rotas de visitante.
 * Nunca toca em req.session e nunca autoriza rotas administrativas.
 */
function createPublicAssistantMiddleware(deps = {}) {
    const {
        featureFlags,
        CacheManager,
        cacheClient,
        getCacheClient,
        DatabaseHelpers,
        ShortUrlGenerator,
        validateApiKey,
        schedulingManager
    } = deps;
    const sharedEncDeps = Object.prototype.hasOwnProperty.call(deps, 'encryptionKey')
        ? { encryptionKey: deps.encryptionKey }
        : {};

    return async function publicAssistantContextMiddleware(req, res, next) {
        // Se widget-token ja resolveu contexto publico valido, preservar e seguir
        if (req._publicAssistantAuthorized === true && req._publicAssistantContext?.tenantId && PUBLIC_VISITOR_API_PATHS.has(req.path)) {
            return next();
        }

        // Garantir estado limpo em toda requisicao (impede injecao via body/headers)
        req._publicAssistantAuthorized = false;
        req._publicAssistantContext = null;

        if (req.method !== 'POST' || !PUBLIC_VISITOR_API_PATHS.has(req.path)) {
            return next();
        }

        const authHeader = req.headers?.authorization;
        const hasDirectKey = Boolean(
            req.headers?.['x-api-key']
            || req.query?.apiKey
            || req.body?.apiKey
            || (typeof authHeader === 'string' && /^Bearer\s+\S+/i.test(authHeader))
        );
        const hasSessionAuth = Boolean(req.session?.validatedApiKey && req.session?.tenantId);
        const shortCode = extractPublicShortCode(req);
        const publicChatToken = typeof req.body?.publicChatToken === 'string' ? req.body.publicChatToken.trim() : '';

        // Se ha sessao/apiKey direta, valida consistencia e popula identidade canonica.
        if (hasDirectKey || hasSessionAuth) {
            const candidateKey = req.headers?.['x-api-key']
                || req.query?.apiKey
                || req.body?.apiKey
                || (typeof authHeader === 'string' && /^Bearer\s+(\S+)$/i.test(authHeader)
                    ? authHeader.match(/^Bearer\s+(\S+)$/i)[1]
                    : null)
                || req.session?.validatedApiKey;

            const checks = [];
            if (candidateKey) checks.push(validateApiKey(candidateKey));
            if (shortCode) {
                checks.push(resolvePublicAssistantContext(shortCode, {
                    CacheManager,
                    cacheClient,
                    getCacheClient,
                    DatabaseHelpers,
                    ShortUrlGenerator,
                    validateApiKey,
                    schedulingManager,
                    ...sharedEncDeps
                }));
            }
            if (publicChatToken) {
                checks.push(resolveFromPublicChatToken(publicChatToken, {
                    CacheManager,
                    cacheClient,
                    getCacheClient,
                    validateApiKey,
                    schedulingManager,
                    ...sharedEncDeps
                }));
            }

            if (checks.length === 0) return next();

            const results = await Promise.all(checks);
            const directVal = candidateKey ? results[0] : null;
            const directValid = candidateKey
                ? Boolean(directVal && (directVal.valid === true
                    || (directVal.success === true && Boolean(directVal.tenant || directVal.tenantId))))
                : false;
            const publicResults = results.slice(candidateKey ? 1 : 0).filter((r) => r && r.valid);
            const allValid = [...(directValid ? [directVal] : []), ...publicResults];
            const tenantIds = new Set(
                allValid
                    .map((r) => r.tenantId || r.tenant?.id)
                    .filter((id) => typeof id === 'string' && id.length > 0)
            );
            if (tenantIds.size > 1) {
                return res.status(403).json({
                    success: false,
                    error: 'Assistente não pertence ao tenant autenticado.'
                });
            }

            const chosen = publicResults[0] || directVal;
            if (chosen) {
                const tenant = chosen.tenant || {
                    id: chosen.tenantId || chosen.tenant?.id,
                    apiKey: chosen._internalApiKey || candidateKey
                };
                const context = {
                    ...chosen,
                    tenantId: chosen.tenantId || tenant.id,
                    shortCode: chosen.shortCode || null,
                    _internalApiKey: chosen._internalApiKey || candidateKey,
                    source: chosen.source || (candidateKey ? 'direct_api_key' : 'session_api_key')
                };
                req.cliente = tenant;
                req.tenantId = context.tenantId;
                req.billingApiKey = context._internalApiKey;
                req._publicAssistantContext = context;
                req._publicAssistantAuthorized = true;
            }
            return next();
        }

        if (!shortCode && !publicChatToken) {
            return next();
        }

        // Feature flag check (rollback seguro: se desabilitada, bloqueia sem vazar apiKey)
        const flagEnabled = process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT !== 'false'
            && (!featureFlags || typeof featureFlags.isEnabled !== 'function'
                || featureFlags.isEnabled('FEATURE_PUBLIC_ASSISTANT_CONTEXT') !== false);

        if (!flagEnabled) {
            return res.status(503).json({
                success: false,
                error: 'Resolução pública de assistente temporariamente desabilitada.'
            });
        }

        if (shortCode && publicChatToken) {
            const [shortCtx, tokenCtx] = await Promise.all([
                resolvePublicAssistantContext(shortCode, {
                    CacheManager,
                    cacheClient,
                    getCacheClient,
                    DatabaseHelpers,
                    ShortUrlGenerator,
                    validateApiKey,
                    schedulingManager,
                    ...sharedEncDeps
                }),
                resolveFromPublicChatToken(publicChatToken, {
                    CacheManager,
                    cacheClient,
                    getCacheClient,
                    validateApiKey,
                    schedulingManager,
                    ...sharedEncDeps
                })
            ]);
            if (shortCtx.valid && tokenCtx.valid && shortCtx.tenantId !== tokenCtx.tenantId) {
                return res.status(403).json({
                    success: false,
                    error: 'Contexto público divergente entre assistente e token.'
                });
            }
        }

        const ctx = shortCode
            ? await resolvePublicAssistantContext(shortCode, {
                CacheManager,
                cacheClient,
                getCacheClient,
                DatabaseHelpers,
                ShortUrlGenerator,
                validateApiKey,
                schedulingManager,
                ...sharedEncDeps
            })
            : await resolveFromPublicChatToken(publicChatToken, {
                CacheManager,
                cacheClient,
                getCacheClient,
                validateApiKey,
                schedulingManager,
                ...sharedEncDeps
            });

        if (!ctx.valid) {
            return res.status(ctx.status || 401).json({
                success: false,
                error: ctx.error || 'Assistente não autorizado.'
            });
        }

        // Popula contexto apenas em memoria da requisicao atual (NUNCA em req.session)
        req.cliente = ctx.tenant;
        // Identidade canônica é o tenant UUID. A credencial fica em campo separado
        // para uso exclusivo de operações que exigem a API Key (billing/hash).
        req.tenantId = ctx.tenantId;
        req.billingApiKey = ctx._internalApiKey;
        req._publicAssistantContext = ctx;
        req._publicAssistantAuthorized = true;

        return next();
    };
}

module.exports = {
    PUBLIC_VISITOR_API_PATHS,
    PUBLIC_CHAT_MIDDLEWARE_BYPASS_PATHS,
    PUBLIC_CHAT_TOKEN_TTL_MS,
    redactSecretsFromUrl,
    maskApiKey,
    extractPublicShortCode,
    encryptShortUrlCacheRecord,
    decryptShortUrlCacheRecord,
    issuePublicChatToken,
    verifyPublicChatToken,
    revokePublicChatToken,
    resolvePublicAssistantContext,
    resolvePublicCredentialContext,
    resolveFromPublicChatToken,
    createPublicAssistantMiddleware
};
