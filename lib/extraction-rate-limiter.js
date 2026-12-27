'use strict';

/**
 * A7-B2C-C — Rate limiter simples para endpoints de extração.
 * In-memory, por IP, janela deslizante de 60s, max 10 req/min.
 * Fail-closed: se o mapa exceder o limite de entradas, bloqueia novas requisições.
 */

const MAX_REQUESTS_PER_MINUTE = 10;
const WINDOW_MS = 60 * 1000;
const MAX_ENTRIES = 10000;

const _rateLimitMap = new Map();

function cleanupExpiredEntries(now) {
    for (const [key, entry] of _rateLimitMap) {
        if (now - entry.windowStart > WINDOW_MS) {
            _rateLimitMap.delete(key);
        }
    }
}

function checkRateLimit(ip) {
    const now = Date.now();
    cleanupExpiredEntries(now);

    if (_rateLimitMap.size >= MAX_ENTRIES) {
        // Fail-closed: capacidade máxima atingida
        return { allowed: false, retryAfter: 60, reason: 'rate_limit_capacity_exceeded' };
    }

    let entry = _rateLimitMap.get(ip);
    if (!entry || (now - entry.windowStart > WINDOW_MS)) {
        entry = { count: 0, windowStart: now };
        _rateLimitMap.set(ip, entry);
    }

    entry.count++;
    if (entry.count > MAX_REQUESTS_PER_MINUTE) {
        const retryAfter = Math.ceil((WINDOW_MS - (now - entry.windowStart)) / 1000);
        return { allowed: false, retryAfter: Math.max(1, retryAfter), reason: 'rate_limit_exceeded' };
    }

    return { allowed: true, remaining: MAX_REQUESTS_PER_MINUTE - entry.count };
}

function extractionRateLimitMiddleware(req, res, next) {
    const ip = req.ip || req.connection?.remoteAddress || req.socket?.remoteAddress || 'unknown';
    const result = checkRateLimit(ip);

    if (!result.allowed) {
        res.status(429).json({
            success: false,
            error: 'Muitas requisições. Tente novamente em alguns segundos.',
            retryAfter: result.retryAfter
        });
        return;
    }

    res.setHeader('X-RateLimit-Limit', MAX_REQUESTS_PER_MINUTE);
    res.setHeader('X-RateLimit-Remaining', result.remaining);
    next();
}

function resetRateLimitMap() {
    _rateLimitMap.clear();
}

module.exports = {
    checkRateLimit,
    extractionRateLimitMiddleware,
    resetRateLimitMap,
    _rateLimitMap
};
