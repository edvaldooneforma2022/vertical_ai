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
        apiKey: ctx._internalApiKey || null,
        primaryColor: primaryColor || null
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
    getAssistantConfig
};
