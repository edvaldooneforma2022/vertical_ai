/**
 * Authenticated AEAD encryption at rest for sensitive credential caches.
 *
 * Namespaces protected:
 * - public_chat_token:<sha256>
 * - short_url:<shortCode>
 *
 * Uses Node.js native AES-256-GCM with unique CSPRNG 12-byte IV,
 * 16-byte authentication tag, and Additional Authenticated Data (AAD)
 * bound to namespace and logical storage key.
 *
 * Fail-closed design: if CACHE_CREDENTIAL_ENCRYPTION_KEY is missing,
 * empty, malformed, or not strictly 32 bytes, encryption and decryption
 * fail explicitly with safe redacted error codes and NEVER fall back to
 * plaintext or other application secrets (ADMIN_SECRET_KEY, SESSION_SECRET).
 */

'use strict';

const crypto = require('crypto');

const ENVELOPE_MARKER = 1;
const ENVELOPE_VERSION = 1;
const ENVELOPE_ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const KEY_LENGTH_BYTES = 32;
const AAD_PREFIX = 'linkmagico:cache:v1';

const SUPPORTED_NAMESPACES = new Set([
    'public_chat_token',
    'short_url'
]);

const ENVELOPE_INDICATOR_FIELDS = [
    '__lm_cache_enc__',
    'v',
    'alg',
    'iv',
    'tag',
    'ct'
];

function _isCanonicalBase64(str) {
    if (typeof str !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(str)) {
        return false;
    }
    const buf = Buffer.from(str, 'base64');
    if (buf.length !== KEY_LENGTH_BYTES) {
        return false;
    }
    return buf.toString('base64') === str || buf.toString('base64').replace(/=+$/, '') === str.replace(/=+$/, '');
}

function _isCanonicalBase64Url(str) {
    if (typeof str !== 'string' || !/^[A-Za-z0-9_-]+=*$/.test(str)) {
        return false;
    }
    const normalized = str.replace(/=+$/, '');
    const buf = Buffer.from(normalized, 'base64url');
    return buf.length > 0 && buf.toString('base64url') === normalized;
}

/**
 * Decodes and validates a 32-byte encryption key strictly.
 * Supported encodings: 64-char hex, 32-byte canonical base64, or 32-byte canonical base64url.
 *
 * @param {string|Buffer|undefined} rawKey
 * @returns {{ ok: boolean, key?: Buffer, code?: string, status?: number, message?: string }}
 */
function parseCacheEncryptionKey(rawKey) {
    if (Buffer.isBuffer(rawKey)) {
        if (rawKey.length !== KEY_LENGTH_BYTES) {
            return {
                ok: false,
                status: 503,
                code: 'CACHE_ENCRYPTION_KEY_INVALID',
                message: 'CACHE_CREDENTIAL_ENCRYPTION_KEY inválida: comprimento deve ser exatamente 32 bytes'
            };
        }
        return { ok: true, key: Buffer.from(rawKey) };
    }

    if (typeof rawKey !== 'string') {
        return {
            ok: false,
            status: 503,
            code: 'CACHE_ENCRYPTION_KEY_MISSING',
            message: 'CACHE_CREDENTIAL_ENCRYPTION_KEY não configurada'
        };
    }

    const trimmed = rawKey.trim();
    if (!trimmed) {
        return {
            ok: false,
            status: 503,
            code: 'CACHE_ENCRYPTION_KEY_MISSING',
            message: 'CACHE_CREDENTIAL_ENCRYPTION_KEY não configurada ou vazia'
        };
    }

    // 1. 64 hex chars (32 bytes)
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
        const key = Buffer.from(trimmed, 'hex');
        if (key.length === KEY_LENGTH_BYTES) {
            return { ok: true, key };
        }
    }

    // Reject odd-length or short/long pure hex strings explicitly rather than letting base64 decode 64-char-like strings accidentally
    if (/^[0-9a-fA-F]+$/.test(trimmed)) {
        return {
            ok: false,
            status: 503,
            code: 'CACHE_ENCRYPTION_KEY_INVALID',
            message: 'CACHE_CREDENTIAL_ENCRYPTION_KEY hexadecimal inválida: requer exatamente 64 caracteres (32 bytes)'
        };
    }

    // 2. Canonical base64 encoding 32 bytes (43 chars without '=' or 44 chars with '=')
    if (_isCanonicalBase64(trimmed)) {
        const key = Buffer.from(trimmed, 'base64');
        if (key.length === KEY_LENGTH_BYTES) {
            return { ok: true, key };
        }
    }

    // 3. Canonical base64url encoding 32 bytes (43 chars without '=')
    if (/^[A-Za-z0-9_-]{43}=?$/.test(trimmed) && _isCanonicalBase64Url(trimmed)) {
        const key = Buffer.from(trimmed.replace(/=+$/, ''), 'base64url');
        if (key.length === KEY_LENGTH_BYTES) {
            return { ok: true, key };
        }
    }

    return {
        ok: false,
        status: 503,
        code: 'CACHE_ENCRYPTION_KEY_INVALID',
        message: 'CACHE_CREDENTIAL_ENCRYPTION_KEY inválida: deve decodificar estritamente para 32 bytes (hex64, base64 ou base64url)'
    };
}

/**
 * Resolves the active cache credential encryption key.
 * Strictly reads options.encryptionKey ONLY if explicitly provided, otherwise
 * process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY. Never falls back to other secrets.
 */
function resolveCacheEncryptionKey(options = {}) {
    const hasExplicitOverride = options && Object.prototype.hasOwnProperty.call(options, 'encryptionKey');
    const rawKey = hasExplicitOverride
        ? options.encryptionKey
        : process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
    return parseCacheEncryptionKey(rawKey);
}

/**
 * Returns non-sensitive readiness info about CACHE_CREDENTIAL_ENCRYPTION_KEY.
 */
function getCacheEncryptionKeyStatus(options = {}) {
    const resolved = resolveCacheEncryptionKey(options);
    return {
        configured: resolved.ok,
        code: resolved.ok ? 'CACHE_ENCRYPTION_READY' : resolved.code,
        message: resolved.ok ? 'Chave AEAD de cache configurada' : resolved.message
    };
}

function _validateTarget(namespace, logicalKey) {
    if (!SUPPORTED_NAMESPACES.has(namespace)) {
        return {
            ok: false,
            status: 500,
            code: 'CACHE_UNSUPPORTED_NAMESPACE',
            message: 'Namespace de cache criptografado não suportado'
        };
    }
    if (typeof logicalKey !== 'string' || !logicalKey.startsWith(`${namespace}:`) || logicalKey.length <= namespace.length + 1) {
        return {
            ok: false,
            status: 500,
            code: 'CACHE_INVALID_LOGICAL_KEY',
            message: 'Chave lógica de cache inválida para vinculação AAD'
        };
    }
    return { ok: true };
}

function _buildAad(namespace, logicalKey) {
    return Buffer.from(`${AAD_PREFIX}:${namespace}:${logicalKey}`, 'utf8');
}

function _hasEnvelopeMarkers(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return false;
    }
    return ENVELOPE_INDICATOR_FIELDS.some((field) => Object.prototype.hasOwnProperty.call(parsed, field));
}

function _isValidLegacyPayload(namespace, logicalKey, parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return false;
    }
    if (namespace === 'public_chat_token') {
        return (
            typeof parsed.tid === 'string' && parsed.tid.length > 0 &&
            typeof parsed.k === 'string' && parsed.k.length > 0 &&
            parsed.scope === 'public_chat_only' &&
            typeof parsed.exp === 'number' && Number.isFinite(parsed.exp)
        );
    }
    if (namespace === 'short_url') {
        const expectedCode = logicalKey.slice('short_url:'.length);
        const codeMatches = !parsed.short_code || parsed.short_code === expectedCode;
        return (
            typeof parsed.api_key === 'string' && parsed.api_key.length > 0 &&
            codeMatches
        );
    }
    return false;
}

/**
 * Encrypts a plain object payload into a versioned AES-256-GCM JSON string envelope.
 *
 * @param {'public_chat_token'|'short_url'} namespace
 * @param {string} logicalKey Full cache key (e.g., 'public_chat_token:<sha256>' or 'short_url:<code >')
 * @param {object} payload Plain object to encrypt
 * @param {object} [options]
 * @returns {{ ok: boolean, serialized?: string, code?: string, status?: number, message?: string }}
 */
function encryptCacheRecord(namespace, logicalKey, payload, options = {}) {
    const targetCheck = _validateTarget(namespace, logicalKey);
    if (!targetCheck.ok) {
        return targetCheck;
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return {
            ok: false,
            status: 500,
            code: 'CACHE_INVALID_PAYLOAD',
            message: 'Payload inválido para criptografia em cache'
        };
    }

    const keyResult = resolveCacheEncryptionKey(options);
    if (!keyResult.ok) {
        return keyResult;
    }

    let plaintext;
    try {
        plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
    } catch (_err) {
        return {
            ok: false,
            status: 500,
            code: 'CACHE_SERIALIZATION_FAILED',
            message: 'Falha ao serializar payload para criptografia'
        };
    }

    try {
        const iv = crypto.randomBytes(IV_LENGTH_BYTES);
        const aad = _buildAad(namespace, logicalKey);
        const cipher = crypto.createCipheriv(ENVELOPE_ALGORITHM, keyResult.key, iv, {
            authTagLength: AUTH_TAG_LENGTH_BYTES
        });
        cipher.setAAD(aad);
        const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
        const tag = cipher.getAuthTag();

        const envelope = {
            __lm_cache_enc__: ENVELOPE_MARKER,
            v: ENVELOPE_VERSION,
            alg: ENVELOPE_ALGORITHM,
            iv: iv.toString('base64url'),
            tag: tag.toString('base64url'),
            ct: ct.toString('base64url')
        };

        return {
            ok: true,
            serialized: JSON.stringify(envelope)
        };
    } catch (_err) {
        return {
            ok: false,
            status: 500,
            code: 'CACHE_ENCRYPTION_FAILED',
            message: 'Falha interna ao criptografar credencial em cache'
        };
    }
}

/**
 * Decrypts or safely identifies legacy cache records.
 * Fail-closed when encryption key is missing/invalid, when AEAD tag verification fails,
 * when AAD disagrees, when envelope version/algorithm is unknown, or when JSON is corrupt.
 *
 * @param {'public_chat_token'|'short_url'} namespace
 * @param {string} logicalKey
 * @param {string} rawValue
 * @param {object} [options]
 * @returns {{
 *   ok: boolean,
 *   format?: 'encrypted_v1'|'legacy_plaintext',
 *   needsMigration?: boolean,
 *   data?: object,
 *   status?: number,
 *   code?: string,
 *   isInfraError?: boolean,
 *   shouldInvalidate?: boolean,
 *   message?: string
 * }}
 */
function decryptCacheRecord(namespace, logicalKey, rawValue, options = {}) {
    const targetCheck = _validateTarget(namespace, logicalKey);
    if (!targetCheck.ok) {
        return { ...targetCheck, isInfraError: false, shouldInvalidate: false };
    }

    // Fail closed immediately if encryption key is absent or malformed
    const keyResult = resolveCacheEncryptionKey(options);
    if (!keyResult.ok) {
        return {
            ...keyResult,
            isInfraError: true,
            shouldInvalidate: false
        };
    }

    if (typeof rawValue !== 'string' || !rawValue.trim()) {
        return {
            ok: false,
            status: 401,
            code: 'CACHE_RECORD_EMPTY',
            isInfraError: false,
            shouldInvalidate: false,
            message: 'Registro de cache vazio ou ausente'
        };
    }

    let parsed;
    try {
        parsed = JSON.parse(rawValue);
    } catch (_err) {
        return {
            ok: false,
            status: 401,
            code: 'CACHE_RECORD_CORRUPT',
            isInfraError: false,
            shouldInvalidate: true,
            message: 'Registro de cache JSON corrompido'
        };
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {
            ok: false,
            status: 401,
            code: 'CACHE_RECORD_CORRUPT',
            isInfraError: false,
            shouldInvalidate: true,
            message: 'Estrutura inválida de registro em cache'
        };
    }

    if (_hasEnvelopeMarkers(parsed)) {
        if (
            parsed.__lm_cache_enc__ !== ENVELOPE_MARKER ||
            parsed.v !== ENVELOPE_VERSION ||
            parsed.alg !== ENVELOPE_ALGORITHM
        ) {
            return {
                ok: false,
                status: 503,
                code: 'CACHE_ENCRYPTION_UNSUPPORTED_VERSION',
                isInfraError: true,
                shouldInvalidate: false,
                message: 'Versão ou algoritmo de envelope criptográfico de cache não suportado'
            };
        }

        if (
            typeof parsed.iv !== 'string' || !_isCanonicalBase64Url(parsed.iv) ||
            typeof parsed.tag !== 'string' || !_isCanonicalBase64Url(parsed.tag) ||
            typeof parsed.ct !== 'string' || !_isCanonicalBase64Url(parsed.ct)
        ) {
            return {
                ok: false,
                status: 401,
                code: 'CACHE_ENVELOPE_MALFORMED',
                isInfraError: false,
                shouldInvalidate: true,
                message: 'Envelope criptográfico de cache malformado'
            };
        }

        const iv = Buffer.from(parsed.iv.replace(/=+$/, ''), 'base64url');
        const tag = Buffer.from(parsed.tag.replace(/=+$/, ''), 'base64url');
        const ct = Buffer.from(parsed.ct.replace(/=+$/, ''), 'base64url');

        if (iv.length !== IV_LENGTH_BYTES || tag.length !== AUTH_TAG_LENGTH_BYTES || ct.length === 0) {
            return {
                ok: false,
                status: 401,
                code: 'CACHE_ENVELOPE_MALFORMED',
                isInfraError: false,
                shouldInvalidate: true,
                message: 'Parâmetros inválidos no envelope criptográfico de cache'
            };
        }

        try {
            const aad = _buildAad(namespace, logicalKey);
            const decipher = crypto.createDecipheriv(ENVELOPE_ALGORITHM, keyResult.key, iv, {
                authTagLength: AUTH_TAG_LENGTH_BYTES
            });
            decipher.setAAD(aad);
            decipher.setAuthTag(tag);
            const plaintextBuf = Buffer.concat([decipher.update(ct), decipher.final()]);
            const decryptedData = JSON.parse(plaintextBuf.toString('utf8'));
            if (!decryptedData || typeof decryptedData !== 'object' || Array.isArray(decryptedData)) {
                return {
                    ok: false,
                    status: 401,
                    code: 'CACHE_RECORD_CORRUPT',
                    isInfraError: false,
                    shouldInvalidate: true,
                    message: 'Conteúdo descriptografado inválido'
                };
            }
            return {
                ok: true,
                format: 'encrypted_v1',
                needsMigration: false,
                data: decryptedData
            };
        } catch (_err) {
            return {
                ok: false,
                status: 503,
                code: 'CACHE_DECRYPTION_FAILED',
                isInfraError: true,
                shouldInvalidate: false,
                message: 'Falha ao validar/descriptografar credencial em cache'
            };
        }
    }

    // Legacy unencrypted JSON path: validate strict schema before allowing controlled lazy migration
    if (!_isValidLegacyPayload(namespace, logicalKey, parsed)) {
        return {
            ok: false,
            status: 401,
            code: 'CACHE_RECORD_INVALID_LEGACY',
            isInfraError: false,
            shouldInvalidate: true,
            message: 'Registro legado em cache inválido ou malformado'
        };
    }

    return {
        ok: true,
        format: 'legacy_plaintext',
        needsMigration: true,
        data: parsed
    };
}

/**
 * Redacts embedded credentials, tokens, API keys, and connection-string passwords
 * before returning error messages or writing diagnostic logs.
 *
 * @param {string|unknown} rawMessage
 * @param {string} [fallback='Erro interno']
 * @returns {string}
 */
function redactSensitiveErrorMessage(rawMessage, fallback = 'Erro interno') {
    if (typeof rawMessage !== 'string' || !rawMessage.trim()) {
        return fallback;
    }

    let sanitized = rawMessage;
    // Strip credentials from URLs like redis://user:pass@host:6379 or postgres://user:pass@host/db
    sanitized = sanitized.replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^:@/\s]+):([^@/\s]+)@/g, '$1[REDACTED]@');
    // Strip query parameters containing secrets/tokens/keys
    sanitized = sanitized.replace(/([?&](?:api_key|apiKey|token|secret|password|passwd|auth|key)=)([^&\s]+)/gi, '$1[REDACTED]');
    // Strip known LinkMagico key/token prefixes and bearer secrets
    sanitized = sanitized.replace(/\bpct_[A-Za-z0-9_-]{6,}\b/g, 'pct_[REDACTED]');
    sanitized = sanitized.replace(/\bLMV\d+-[A-Za-z0-9_-]{6,}\b/g, '[REDACTED_API_KEY]');
    sanitized = sanitized.replace(/\blm_live_[A-Za-z0-9_-]{6,}\b/g, '[REDACTED_API_KEY]');
    sanitized = sanitized.replace(/\b(Bearer\s+)[A-Za-z0-9._-]{6,}/gi, '$1[REDACTED]');
    // Strip explicit key=value / password=value / secret=value fragments
    sanitized = sanitized.replace(/\b(password|passwd|secret|encryption_key|encryptionKey|admin_key|adminKey|api_key|apiKey|token)\s*[:=]\s*([^\s,;]+)/gi, '$1=[REDACTED]');

    return sanitized;
}

module.exports = {
    ENVELOPE_MARKER,
    ENVELOPE_VERSION,
    ENVELOPE_ALGORITHM,
    IV_LENGTH_BYTES,
    AUTH_TAG_LENGTH_BYTES,
    KEY_LENGTH_BYTES,
    SUPPORTED_NAMESPACES,
    parseCacheEncryptionKey,
    resolveCacheEncryptionKey,
    getCacheEncryptionKeyStatus,
    encryptCacheRecord,
    decryptCacheRecord,
    redactSensitiveErrorMessage
};
