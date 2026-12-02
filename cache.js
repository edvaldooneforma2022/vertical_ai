/**
 * 🚀 SISTEMA DE CACHE INTELIGENTE - Link Mágico
 * Suporta Redis (produção) e In-Memory (desenvolvimento)
 * 
 * Funcionalidades:
 * - Cache de dados extraídos (24h)
 * - Cache de respostas comuns (1h)
 * - Rate limiting por API Key
 * - Queue para processamento assíncrono
 */

const USE_REDIS = process.env.REDIS_URL || process.env.USE_REDIS === 'true';

// Namespaces operacionais autorizados para limpeza via /api/cache/clear
// Nunca inclui sessões (linkmagico:*, session:*), tokens públicos (public_chat_token:*) nem rate limits (ratelimit:*)
const OPERATIONAL_CACHE_PREFIXES = Object.freeze([
    'extraction:',
    'response:',
    'short_url:'
]);

const PROTECTED_CACHE_PREFIXES = Object.freeze([
    'public_chat_token:',
    'linkmagico:',
    'session:',
    'ratelimit:'
]);

const CACHE_DELETE_BATCH_SIZE = 100;

function _matchGlob(pattern, value) {
    const p = String(pattern);
    const s = String(value);
    let pi = 0;
    let si = 0;
    let starIdx = -1;
    let matchIdx = 0;

    while (si < s.length) {
        if (pi < p.length && p[pi] === '*') {
            while (pi < p.length && p[pi] === '*') {
                pi++;
            }
            if (pi === p.length) {
                return true;
            }
            starIdx = pi - 1;
            matchIdx = si;
        } else if (pi < p.length && p[pi] === s[si]) {
            pi++;
            si++;
        } else if (starIdx !== -1) {
            pi = starIdx + 1;
            matchIdx++;
            si = matchIdx;
        } else {
            return false;
        }
    }

    while (pi < p.length && p[pi] === '*') {
        pi++;
    }

    return pi === p.length;
}

function isOperationalCacheKey(key) {
    if (!key || typeof key !== 'string') return false;
    return OPERATIONAL_CACHE_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function _isCacheUnavailableError(error) {
    if (!error) return false;
    if (error.status === 503) return true;

    const code = String(error.code || '').toUpperCase();
    if ([
        'CACHE_UNAVAILABLE',
        'CACHE_CLIENT_MISSING',
        'REDIS_CLIENT_CLOSED',
        'REDIS_DISCONNECTED',
        'ECONNREFUSED',
        'ECONNRESET',
        'ETIMEDOUT',
        'EPIPE',
        'ENOTFOUND',
        'EHOSTUNREACH'
    ].includes(code)) {
        return true;
    }

    const name = String(error.name || '');
    if ([
        'ClientClosedError',
        'ClientOfflineError',
        'DisconnectsClientError',
        'ConnectionTimeoutError',
        'SocketClosedUnexpectedlyError',
        'RootNodesUnavailableError',
        'ReconnectStrategyError'
    ].includes(name)) {
        return true;
    }

    const msg = String(error.message || '').toLowerCase();
    return msg.includes('client is closed')
        || msg.includes('client is offline')
        || msg.includes('socket closed')
        || msg.includes('connection timeout')
        || msg.includes('connection lost');
}

function _classifyCacheFailure(error, defaultMessage) {
    if (!error) {
        const err = new Error(defaultMessage || 'Erro interno no cache');
        err.status = 500;
        err.code = 'CACHE_INTERNAL_ERROR';
        return err;
    }

    if (error.status === 400 || error.code === 'INVALID_CACHE_PATTERN') {
        return error;
    }

    const unavailable = _isCacheUnavailableError(error);
    let code = error.code;
    if (!code) {
        const name = String(error.name || '');
        if (name === 'ClientClosedError') code = 'REDIS_CLIENT_CLOSED';
        else if (name === 'ClientOfflineError' || name === 'DisconnectsClientError') code = 'REDIS_DISCONNECTED';
        else if (unavailable) code = 'CACHE_UNAVAILABLE';
        else code = 'CACHE_INTERNAL_ERROR';
    }

    const wrapped = error instanceof Error
        ? error
        : new Error(String(error.message || defaultMessage || 'Erro no cache'));
    wrapped.status = unavailable ? 503 : 500;
    wrapped.code = code;
    return wrapped;
}

function _ensureCacheClientReady(client) {
    if (!client) {
        const err = new Error('Cliente de cache não inicializado');
        err.status = 503;
        err.code = 'CACHE_CLIENT_MISSING';
        throw err;
    }
    if (typeof client.isOpen === 'boolean' && !client.isOpen) {
        const err = new Error('Cliente Redis fechado');
        err.status = 503;
        err.code = 'REDIS_CLIENT_CLOSED';
        throw err;
    }
    if (typeof client.isReady === 'boolean' && !client.isReady) {
        const err = new Error('Cliente Redis desconectado');
        err.status = 503;
        err.code = 'REDIS_DISCONNECTED';
        throw err;
    }
}

function validateOperationalCachePattern(pattern) {
    if (typeof pattern !== 'string') {
        return { valid: false, pattern: '', error: 'Pattern deve ser uma string válida.' };
    }

    const trimmed = pattern.trim();
    if (!trimmed || trimmed.length > 256) {
        return { valid: false, pattern: '', error: 'Pattern inválido ou acima do limite permitido.' };
    }

    if (/[\s\x00-\x1f\x7f\\]/.test(trimmed)) {
        return { valid: false, pattern: '', error: 'Pattern contém caracteres inválidos.' };
    }

    if (PROTECTED_CACHE_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) {
        return { valid: false, pattern: '', error: 'Namespace protegido não pode ser invalidado por esta operação.' };
    }

    if (!OPERATIONAL_CACHE_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) {
        return {
            valid: false,
            pattern: '',
            error: `Pattern deve iniciar com um namespace operacional autorizado (${OPERATIONAL_CACHE_PREFIXES.join(', ')}).`
        };
    }

    return { valid: true, pattern: trimmed, error: null };
}

async function _findKeysByPattern(client, pattern) {
    _ensureCacheClientReady(client);

    try {
        if (typeof client.scanIterator === 'function') {
            const matched = [];
            for await (const key of client.scanIterator({ MATCH: pattern, COUNT: 100 })) {
                matched.push(key);
            }
            return matched;
        }
        if (typeof client.keys === 'function') {
            return await client.keys(pattern);
        }
        const unsupportedErr = new Error('Cliente de cache não suporta enumeração segura de chaves');
        unsupportedErr.status = 500;
        unsupportedErr.code = 'CACHE_INTERNAL_ERROR';
        throw unsupportedErr;
    } catch (rawErr) {
        throw _classifyCacheFailure(rawErr, 'Falha ao enumerar chaves do cache');
    }
}

async function _deleteKeysInBatches(client, keys, batchSize = CACHE_DELETE_BATCH_SIZE) {
    if (!Array.isArray(keys) || keys.length === 0) {
        return 0;
    }

    let clearedCount = 0;
    const step = Math.max(1, Number.isInteger(batchSize) ? batchSize : CACHE_DELETE_BATCH_SIZE);

    for (let i = 0; i < keys.length; i += step) {
        const batch = keys.slice(i, i + step);
        if (batch.length === 0) continue;

        try {
            if (typeof client.unlink === 'function') {
                const removed = await client.unlink(batch.length === 1 ? batch[0] : batch);
                clearedCount += typeof removed === 'number' ? removed : batch.length;
            } else if (typeof client.del === 'function') {
                for (const key of batch) {
                    const removed = await client.del(key);
                    clearedCount += typeof removed === 'number' ? removed : 1;
                }
            } else {
                const unsupportedErr = new Error('Cliente de cache não suporta remoção de chaves');
                unsupportedErr.status = 500;
                unsupportedErr.code = 'CACHE_INTERNAL_ERROR';
                throw unsupportedErr;
            }
        } catch (rawErr) {
            const err = _classifyCacheFailure(rawErr, 'Falha ao remover lote de chaves do cache');
            err.partialCleared = clearedCount > 0;
            err.clearedCount = clearedCount;
            throw err;
        }
    }

    return clearedCount;
}

let cacheClient;
let isRedisConnected = false;

/**
 * 🔌 Inicializar cliente de cache
 */
async function initializeCache() {
    if (USE_REDIS) {
        try {
            const redis = require('redis');

            cacheClient = redis.createClient({
                url: process.env.REDIS_URL,
                socket: {
                    reconnectStrategy: (retries) => {
                        if (retries > 10) {
                            console.error('❌ Redis: Máximo de tentativas atingido');
                            return new Error('Redis connection failed');
                        }
                        return Math.min(retries * 100, 3000);
                    }
                }
            });

            cacheClient.on('error', (err) => {
                console.error('❌ Redis Error:', err);
                isRedisConnected = false;
            });

            cacheClient.on('connect', () => {
                console.log('🔄 Redis conectando...');
            });

            cacheClient.on('ready', () => {
                console.log('✅ Redis conectado e pronto!');
                isRedisConnected = true;
            });

            cacheClient.on('end', () => {
                console.warn('⚠️ Redis desconectado');
                isRedisConnected = false;
            });

            await cacheClient.connect();

            return cacheClient;
        } catch (error) {
            console.error('❌ Erro ao conectar Redis, usando cache in-memory:', error.message);
            return initializeInMemoryCache();
        }
    } else {
        return initializeInMemoryCache();
    }
}

/**
 * 💾 Cache In-Memory (fallback)
 */
function initializeInMemoryCache() {
    console.log('✅ Cache In-Memory inicializado');

    const cache = new Map();
    const expirations = new Map();

    // Limpar cache expirado a cada minuto
    const cleanupTimer = setInterval(() => {
        const now = Date.now();
        for (const [key, expireTime] of expirations.entries()) {
            if (expireTime < now) {
                cache.delete(key);
                expirations.delete(key);
            }
        }
    }, 60000);
    if (cleanupTimer && typeof cleanupTimer.unref === 'function') {
        cleanupTimer.unref();
    }

    cacheClient = {
        async get(key) {
            const expireTime = expirations.get(key);
            if (expireTime && expireTime < Date.now()) {
                cache.delete(key);
                expirations.delete(key);
                return null;
            }
            return cache.get(key) || null;
        },

        async set(key, value, options = {}) {
            cache.set(key, value);
            if (options.EX) {
                expirations.set(key, Date.now() + options.EX * 1000);
            }
            return 'OK';
        },

        async setEx(key, seconds, value) {
            cache.set(key, value);
            expirations.set(key, Date.now() + seconds * 1000);
            return 'OK';
        },

        async del(keys) {
            const keyList = Array.isArray(keys) ? keys : [keys];
            let removed = 0;
            for (const key of keyList) {
                if (cache.delete(key)) {
                    removed++;
                }
                expirations.delete(key);
            }
            return removed;
        },

        async unlink(keys) {
            return await this.del(keys);
        },

        async exists(key) {
            return cache.has(key) ? 1 : 0;
        },

        async incr(key) {
            const current = parseInt(cache.get(key) || '0');
            const newValue = current + 1;
            cache.set(key, newValue.toString());
            return newValue;
        },

        async expire(key, seconds) {
            if (cache.has(key)) {
                expirations.set(key, Date.now() + seconds * 1000);
                return 1;
            }
            return 0;
        },

        async ttl(key) {
            const expireTime = expirations.get(key);
            if (!expireTime) return -1;
            const remaining = Math.floor((expireTime - Date.now()) / 1000);
            return remaining > 0 ? remaining : -2;
        },

        async keys(pattern) {
            return Array.from(cache.keys()).filter(key => _matchGlob(pattern, key));
        },

        async flushAll() {
            cache.clear();
            expirations.clear();
            return 'OK';
        }
    };

    isRedisConnected = false;
    return cacheClient;
}

/**
 * 🎯 Funções de Cache Inteligente
 */
const CacheManager = {
    /**
     * Generic set method (delegates to cacheClient)
     */
    async set(key, value, ttlSeconds = 3600) {
        try {
            if (cacheClient && cacheClient.setEx) {
                await cacheClient.setEx(key, ttlSeconds, value);
            }
        } catch (error) {
            console.error('❌ Erro ao salvar no cache:', error);
        }
    },

    /**
     * Generic get method (delegates to cacheClient)
     */
    async get(key) {
        try {
            if (cacheClient && cacheClient.get) {
                return await cacheClient.get(key);
            }
            return null;
        } catch (error) {
            console.error('❌ Erro ao buscar do cache:', error);
            return null;
        }
    },

    /**
     * Cache de extração de dados (24 horas)
     */
    async cacheExtraction(url, data) {
        const key = `extraction:${url}`;
        try {
            await cacheClient.setEx(key, 24 * 60 * 60, JSON.stringify(data));
            console.log('✅ Extração cacheada:', url);
        } catch (error) {
            console.error('❌ Erro ao cachear extração:', error);
        }
    },

    async getExtractionCache(url) {
        const key = `extraction:${url}`;
        try {
            const cached = await cacheClient.get(key);
            if (cached) {
                console.log('✅ Cache HIT - Extração:', url);
                return JSON.parse(cached);
            }
            console.log('❌ Cache MISS - Extração:', url);
            return null;
        } catch (error) {
            console.error('❌ Erro ao buscar cache:', error);
            return null;
        }
    },

    /**
     * Cache de respostas comuns (1 hora)
     */
    async cacheResponse(chatbotId, question, response) {
        const crypto = require('crypto');
        const questionHash = crypto.createHash('md5').update(question.toLowerCase()).digest('hex');
        const key = `response:${chatbotId}:${questionHash}`;

        try {
            await cacheClient.setEx(key, 60 * 60, JSON.stringify(response));
            console.log('✅ Resposta cacheada');
        } catch (error) {
            console.error('❌ Erro ao cachear resposta:', error);
        }
    },

    async getResponseCache(chatbotId, question) {
        const crypto = require('crypto');
        const questionHash = crypto.createHash('md5').update(question.toLowerCase()).digest('hex');
        const key = `response:${chatbotId}:${questionHash}`;

        try {
            const cached = await cacheClient.get(key);
            if (cached) {
                console.log('✅ Cache HIT - Resposta');
                return JSON.parse(cached);
            }
            return null;
        } catch (error) {
            console.error('❌ Erro ao buscar cache de resposta:', error);
            return null;
        }
    },

    /**
     * Rate Limiting por API Key
     */
    async checkRateLimit(apiKey, maxRequests = 100, windowSeconds = 60) {
        const key = `ratelimit:${apiKey}`;

        try {
            const current = await cacheClient.incr(key);

            if (current === 1) {
                await cacheClient.expire(key, windowSeconds);
            }

            if (current > maxRequests) {
                const ttl = await cacheClient.ttl(key);
                console.log(`⚠️ Rate limit excedido para ${apiKey}`);
                return {
                    allowed: false,
                    remaining: 0,
                    resetIn: ttl
                };
            }

            return {
                allowed: true,
                remaining: maxRequests - current,
                resetIn: await cacheClient.ttl(key)
            };
        } catch (error) {
            console.error('❌ Erro no rate limiting:', error);
            // Em caso de erro, permitir a requisição
            return { allowed: true, remaining: maxRequests, resetIn: windowSeconds };
        }
    },

    /**
     * Armazenar sessão de conversa
     */
    async saveConversationSession(sessionId, messages, ttl = 3600) {
        const key = `session:${sessionId}`;
        try {
            await cacheClient.setEx(key, ttl, JSON.stringify(messages));
        } catch (error) {
            console.error('❌ Erro ao salvar sessão:', error);
        }
    },

    async getConversationSession(sessionId) {
        const key = `session:${sessionId}`;
        try {
            const cached = await cacheClient.get(key);
            return cached ? JSON.parse(cached) : [];
        } catch (error) {
            console.error('❌ Erro ao buscar sessão:', error);
            return [];
        }
    },

    /**
     * Estatísticas de cache (ENUMERAÇÃO NÃO-BLOQUEANTE via SCAN/scanIterator)
     */
    async getCacheStats() {
        _ensureCacheClientReady(cacheClient);

        try {
            const extractionKeys = await _findKeysByPattern(cacheClient, 'extraction:*');
            const responseKeys = await _findKeysByPattern(cacheClient, 'response:*');
            const sessionKeys = await _findKeysByPattern(cacheClient, 'session:*');

            return {
                extractions: extractionKeys.length,
                responses: responseKeys.length,
                sessions: sessionKeys.length,
                total: extractionKeys.length + responseKeys.length + sessionKeys.length,
                redisConnected: isRedisConnected
            };
        } catch (rawErr) {
            const err = _classifyCacheFailure(rawErr, 'Falha ao obter estatísticas do cache');
            console.error('❌ Erro ao obter stats:', err);
            throw err;
        }
    },

    /**
     * Limpar apenas os namespaces operacionais autorizados (nunca usa FLUSHALL)
     * Preserva sessões (linkmagico:*, session:*), tokens públicos (public_chat_token:*) e rate limits (ratelimit:*).
     */
    async clearOperationalCache() {
        _ensureCacheClientReady(cacheClient);

        let totalCleared = 0;
        for (const prefix of OPERATIONAL_CACHE_PREFIXES) {
            try {
                totalCleared += await this.clearCacheByPattern(`${prefix}*`);
            } catch (rawErr) {
                const err = _classifyCacheFailure(rawErr, `Falha ao limpar namespace ${prefix}`);
                const combinedCleared = totalCleared + (Number.isFinite(rawErr?.clearedCount) ? rawErr.clearedCount : 0);
                err.partialCleared = combinedCleared > 0;
                err.clearedCount = combinedCleared;
                err.failedNamespace = prefix;
                throw err;
            }
        }
        console.log(`🧹 Cache operacional limpo (${totalCleared} chaves em namespaces autorizados)`);
        return {
            cleared: totalCleared,
            namespaces: [...OPERATIONAL_CACHE_PREFIXES]
        };
    },

    /**
     * Compatibilidade legada: delega para clearOperationalCache() sem jamais invocar flushAll()
     */
    async clearAllCache() {
        try {
            await this.clearOperationalCache();
            return true;
        } catch (error) {
            console.error('❌ Erro ao limpar cache operacional:', error);
            return false;
        }
    },

    /**
     * Limpar cache específico em lotes restrito estritamente a namespaces operacionais autorizados
     */
    async clearCacheByPattern(pattern) {
        const validation = validateOperationalCachePattern(pattern);
        if (!validation.valid) {
            const err = new Error(validation.error);
            err.status = 400;
            err.code = 'INVALID_CACHE_PATTERN';
            throw err;
        }

        _ensureCacheClientReady(cacheClient);

        let keys;
        try {
            keys = await _findKeysByPattern(cacheClient, validation.pattern);
        } catch (rawErr) {
            const err = _classifyCacheFailure(rawErr, `Falha ao consultar chaves (${validation.pattern})`);
            err.partialCleared = false;
            err.clearedCount = 0;
            err.failedPattern = validation.pattern;
            throw err;
        }

        const safeKeys = Array.isArray(keys) ? keys.filter(isOperationalCacheKey) : [];
        if (safeKeys.length > 0) {
            try {
                const deletedCount = await _deleteKeysInBatches(cacheClient, safeKeys, CACHE_DELETE_BATCH_SIZE);
                if (deletedCount > 0) {
                    console.log(`🧹 ${deletedCount} chaves operacionais removidas do cache (${validation.pattern})`);
                }
                return deletedCount;
            } catch (rawErr) {
                const err = _classifyCacheFailure(rawErr, `Falha parcial ao limpar cache (${validation.pattern})`);
                err.failedPattern = validation.pattern;
                throw err;
            }
        }
        return 0;
    }
};

/**
 * 📊 Middleware de Rate Limiting para Express
 */
function rateLimitMiddleware(options = {}) {
    const {
        maxRequests = 100,
        windowSeconds = 60,
        keyGenerator = (req) => req.headers['x-api-key'] || req.ip
    } = options;

    return async (req, res, next) => {
        const key = keyGenerator(req);
        const result = await CacheManager.checkRateLimit(key, maxRequests, windowSeconds);

        res.setHeader('X-RateLimit-Limit', maxRequests);
        res.setHeader('X-RateLimit-Remaining', result.remaining);
        res.setHeader('X-RateLimit-Reset', result.resetIn);

        if (!result.allowed) {
            return res.status(429).json({
                error: 'Rate limit exceeded',
                message: `Limite de ${maxRequests} requisições por ${windowSeconds}s excedido`,
                retryAfter: result.resetIn
            });
        }

        next();
    };
}

module.exports = {
    initializeCache,
    CacheManager,
    rateLimitMiddleware,
    getCacheClient: () => cacheClient,
    isRedisConnected: () => isRedisConnected,
    OPERATIONAL_CACHE_PREFIXES,
    PROTECTED_CACHE_PREFIXES,
    CACHE_DELETE_BATCH_SIZE,
    isOperationalCacheKey,
    validateOperationalCachePattern,
    _matchGlob
};
