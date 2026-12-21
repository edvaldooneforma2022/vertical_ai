'use strict';

const { resolvePublicAssistantContext } = require('./public-assistant-context');

function validateShortId(shortId) {
    if (typeof shortId !== 'string' || shortId.length < 3 || shortId.length > 64) return false;
    return /^[A-Za-z0-9_-]+$/.test(shortId);
}

function buildAssistantConfig(ctx, primaryColor) {
    return {
        robotName: ctx.robotName || 'Assistente IA',
        salesUrl: ctx.salesUrl || '',
        instructions: ctx.instructions || '',
        // Identificadores públicos usados pelo widget (não são credenciais).
        shortCode: ctx.shortCode || null,
        calendarHash: ctx.calendarHash || null,
        // NUNCA expor a apiKey interna do tenant em um endpoint público.
        // A extração de página não depende da apiKey (veja /api/extract).
        apiKey: null,
        primaryColor: primaryColor || null
    };
}

/**
 * Middleware que resolve o contexto público do assistente via shortId,
 * definindo req.cliente e req._publicAssistantContext para que o handler
 * de chat funcione sem expor a apiKey do tenant ao frontend.
 */
function resolvePublicAssistantMiddleware(deps = {}) {
    return async (req, res, next) => {
        if (req.cliente?.id) return next();
        const rawShortCode = req.body?.shortCode || req.body?.shortId || req.body?.wlId || req.body?.assistantId || '';
        if (!rawShortCode) return next();
        try {
            const ctx = await resolvePublicAssistantContext(rawShortCode, {
                CacheManager: deps.CacheManager,
                getCacheClient: deps.getCacheClient,
                DatabaseHelpers: deps.DatabaseHelpers,
                ShortUrlGenerator: deps.ShortUrlGenerator,
                validateApiKey: deps.validateApiKey,
                schedulingManager: deps.schedulingManager
            });
            if (ctx.valid) {
                req.cliente = { id: ctx.tenantId, apiKey: ctx._internalApiKey };
                req._publicAssistantContext = ctx;
            }
        } catch (_e) {
            // silencioso; próximo middleware/handler tratará a falta de autenticação
        }
        next();
    };
}

async function getAssistantConfig(shortId, deps = {}) {
    if (!validateShortId(shortId)) {
        return { status: 400, body: { success: false, error: 'shortId inválido', code: 'INVALID_SHORT_ID' } };
    }

    const ctx = await resolvePublicAssistantContext(shortId, {
        CacheManager: deps.CacheManager,
        getCacheClient: deps.getCacheClient,
        DatabaseHelpers: deps.DatabaseHelpers,
        ShortUrlGenerator: deps.ShortUrlGenerator,
        validateApiKey: deps.validateApiKey,
        schedulingManager: deps.schedulingManager
    });

    if (!ctx.valid) {
        const status = ctx.status === 503 ? 503 : (ctx.status === 403 ? 403 : 404);
        return {
            status,
            body: { success: false, error: ctx.error || 'Assistente não encontrado.', code: ctx.reasonCode }
        };
    }

    let primaryColor = null;
    if (deps.whitelabelManager && typeof deps.whitelabelManager.getConfig === 'function') {
        try {
            const wl = await deps.whitelabelManager.getConfig(shortId);
            if (wl && wl.success && wl.settings && wl.settings.primaryColor) {
                primaryColor = wl.settings.primaryColor;
            }
        } catch (_err) {
            // silencioso
        }
    }

    return {
        status: 200,
        body: { success: true, config: buildAssistantConfig(ctx, primaryColor) }
    };
}

module.exports = {
    validateShortId,
    buildAssistantConfig,
    getAssistantConfig,
    resolvePublicAssistantMiddleware
};
