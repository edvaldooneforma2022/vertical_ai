'use strict';

/**
 * 🎮 SIMULATOR ENGINE — Motor de simulação de conversa com o assistente
 * 
 * Permite simular uma conversa real com o assistente (via shortId ou config
 * direta) aplicando as autoridades consolidadas (Estratégia, Intenção, Buyer
 * Stage, Extração/Conhecimento) sobre o pipeline real (generateAIResponse).
 * 
 * Usado pelo endpoint POST /api/simulate e pela interface do Simulador.
 * 
 * @version 1.0.0 (Fase Full Stack — Simulador)
 */

const { resolvePublicAssistantContext } = require('./public-assistant-context');
const { resolveStrategy } = require('./strategy-authority');
const { resolveExtraction } = require('./extraction-authority');

function _getGenerateAIResponse() {
    const server = require('../server');
    return server.generateAIResponse;
}

function _isValidShortId(shortId) {
    if (typeof shortId !== 'string' || shortId.length < 3 || shortId.length > 64) return false;
    return /^[A-Za-z0-9_-]+$/.test(shortId);
}

async function _resolvePageData(salesUrl, tenantApiKey) {
    if (!salesUrl) return null;
    try {
        const extraction = await resolveExtraction({
            featureFlagEnabled: true,
            apiKey: tenantApiKey,
            salesUrl
        });
        return extraction && extraction.validatedData ? extraction.validatedData : null;
    } catch (_err) {
        return null;
    }
}

/**
 * Simula uma mensagem de conversa com o assistente.
 * 
 * @param {Object} params
 * @param {string} params.shortId — shortId do assistente (link público)
 * @param {string} params.message — mensagem do usuário na simulação
 * @param {string} [params.conversationId] — ID da conversa de simulação
 * @param {Object} [params.deps] — dependências do servidor (CacheManager,
 *   getCacheClient, DatabaseHelpers, ShortUrlGenerator, validateApiKey,
 *   schedulingManager). Obrigatório para resolver o contexto público.
 * @returns {Object} { response, strategy, pageData, context, shortId, tenantId }
 */
async function simulateConversation({
    shortId,
    message,
    conversationId = null,
    deps = {}
} = {}) {
    const errors = [];

    if (!_isValidShortId(shortId)) {
        return { ok: false, error: 'shortId inválido', code: 'INVALID_SHORT_ID' };
    }
    if (typeof message !== 'string' || message.trim().length === 0) {
        return { ok: false, error: 'mensagem é obrigatória', code: 'EMPTY_MESSAGE' };
    }

    // ─── Resolver contexto público do assistente (sem expor apiKey) ───
    let ctx;
    try {
        ctx = await resolvePublicAssistantContext(shortId, {
            CacheManager: deps.CacheManager,
            getCacheClient: deps.getCacheClient,
            DatabaseHelpers: deps.DatabaseHelpers,
            ShortUrlGenerator: deps.ShortUrlGenerator,
            validateApiKey: deps.validateApiKey,
            schedulingManager: deps.schedulingManager
        });
    } catch (_err) {
        return { ok: false, error: 'erro ao resolver contexto do assistente', code: 'CONTEXT_ERROR' };
    }

    if (!ctx || !ctx.valid) {
        return { ok: false, error: ctx && ctx.error ? ctx.error : 'assistente não encontrado', code: ctx && ctx.reasonCode ? ctx.reasonCode : 'NOT_FOUND', status: ctx && ctx.status ? ctx.status : 404 };
    }

    const tenantId = ctx.tenantId;
    const apiKey = ctx._internalApiKey;
    const robotName = ctx.robotName || 'Assistente IA';
    const salesUrl = ctx.salesUrl || '';
    const instructions = ctx.instructions || '';

    // ─── Extrair página (conhecimento) se houver salesUrl ───
    let pageData = null;
    if (salesUrl) {
        pageData = await _resolvePageData(salesUrl, apiKey);
    }

    // ─── Resolver estratégia conversacional (autoridade) ───
    const strategy = resolveStrategy({
        message,
        dcIntent: null,
        v13Result: null,
        buyerStage: null,
        config: { sellMode: 'auto' },
        featureFlagEnabled: true
    });

    // ─── Gerar resposta via pipeline real (generateAIResponse) ───
    let aiResponse;
    try {
        const _generateAIResponse = _getGenerateAIResponse();
        aiResponse = await _generateAIResponse(
            message,
            pageData || {},
            [], // conversationHistory
            instructions,
            null, // leadId
            apiKey,
            robotName, // chatbotId
            tenantId,
            conversationId || `sim_${Date.now()}`
        );
    } catch (_err) {
        return { ok: false, error: 'erro ao gerar resposta da IA', code: 'AI_ERROR', details: _err && _err.message ? _err.message : String(_err) };
    }

    return {
        ok: true,
        response: aiResponse && typeof aiResponse === 'string' ? aiResponse : (aiResponse && aiResponse.response ? aiResponse.response : ''),
        strategy,
        pageData,
        context: {
            robotName,
            salesUrl,
            instructions,
            tenantId
        },
        shortId
    };
}

module.exports = {
    simulateConversation,
    _isValidShortId,
    _resolvePageData
};
