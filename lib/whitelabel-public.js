'use strict';

/**
 * Resolução pública de configuração WhiteLabel por identificador público.
 *
 * O identificador pode ser:
 * - short_code público (resolvido no servidor para tenant canônico + credencial interna);
 * - token opaco público (pct_) já vinculado a um tenant;
 * - credencial V1/V2 real (validada por hash/bcrypt e tenant ativo);
 * - "default" para branding padrão.
 *
 * Nunca usa tenantId/tenantUuid/X-Tenant-ID do cliente como identidade e nunca
 * devolve a credencial interna. Qualquer falha de resolução é fail-closed.
 */

const DEFAULT_CONFIG = Object.freeze({
    primaryColor: '#3b82f6',
    secondaryColor: '#8b5cf6',
    companyName: null,
    logoUrl: null,
    welcomeMessage: null,
    calendarHash: null
});

function pickConfig(settings, fallback) {
    const source = settings && typeof settings === 'object' ? settings : {};
    return {
        primaryColor: source.primaryColor || fallback?.primaryColor || DEFAULT_CONFIG.primaryColor,
        secondaryColor: source.secondaryColor || fallback?.secondaryColor || DEFAULT_CONFIG.secondaryColor,
        companyName: source.companyName || fallback?.companyName || null,
        logoUrl: source.logoUrl || fallback?.logoUrl || null,
        welcomeMessage: source.welcomeMessage || fallback?.welcomeMessage || null,
        calendarHash: fallback?.calendarHash || null
    };
}

/**
 * @param {object} deps
 * @param {object} deps.whitelabelManager
 * @param {Function} deps.resolvePublicAssistantContext
 * @param {object} [deps.schedulingManager]
 * @param {object} [deps.resolveDeps] Dados injetados para resolvePublicAssistantContext.
 */
async function resolvePublicWhitelabelConfig(identifier, deps = {}) {
    const {
        whitelabelManager,
        resolvePublicAssistantContext,
        schedulingManager,
        resolveDeps = {}
    } = deps;

    if (!identifier || typeof identifier !== 'string' || !identifier.trim()) {
        return { ok: false, status: 400, error: 'Identificador público obrigatório.' };
    }

    const trimmed = identifier.trim();

    if (trimmed === 'default') {
        return { ok: true, status: 200, config: { ...DEFAULT_CONFIG } };
    }

    if (typeof resolvePublicAssistantContext !== 'function') {
        return { ok: false, status: 503, error: 'Serviço de resolução pública indisponível.' };
    }

    let publicCtx;
    try {
        publicCtx = await resolvePublicAssistantContext(trimmed, resolveDeps);
    } catch (error) {
        return { ok: false, status: 503, error: 'Serviço temporariamente indisponível.' };
    }

    if (!publicCtx || !publicCtx.valid) {
        return {
            ok: false,
            status: publicCtx?.status || 404,
            error: publicCtx?.error || 'Assistente não encontrado ou desativado.'
        };
    }

    const internalApiKey = publicCtx._internalApiKey;
    if (!internalApiKey) {
        return { ok: false, status: 503, error: 'Credencial interna indisponível.' };
    }

    let result = null;
    if (publicCtx.shortCode) {
        try {
            result = await whitelabelManager.getConfig(publicCtx.shortCode);
        } catch (_) {
            result = null;
        }
    }

    if (!result || !result.success || result.isDefault || (!result.settings && !result.primaryColor)) {
        try {
            result = await whitelabelManager.getConfig(internalApiKey);
        } catch (_) {
            result = null;
        }
    }

    let calendarHash = publicCtx.calendarHash || null;
    if (!calendarHash && schedulingManager && typeof schedulingManager.generatePublicHash === 'function') {
        try {
            calendarHash = schedulingManager.generatePublicHash(internalApiKey);
        } catch (_) {
            calendarHash = null;
        }
    }

    const settings = { ...(result || {}), ...(result?.settings || {}) };
    const fallback = { calendarHash };
    const config = pickConfig(settings, fallback);

    return { ok: true, status: 200, config };
}

function createPublicWhitelabelHandler(deps = {}) {
    return async function publicWhitelabelHandler(req, res) {
        const identifier = req?.params?.chatbotId;
        const outcome = await resolvePublicWhitelabelConfig(identifier, deps);
        if (!outcome.ok) {
            return res.status(outcome.status || 404).json({
                success: false,
                error: outcome.error || 'Assistente não encontrado ou desativado.'
            });
        }
        return res.json({ success: true, config: outcome.config });
    };
}

module.exports = {
    DEFAULT_CONFIG,
    resolvePublicWhitelabelConfig,
    createPublicWhitelabelHandler
};