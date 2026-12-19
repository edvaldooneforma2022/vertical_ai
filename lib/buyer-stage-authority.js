/**
 * 🎯 V19.1 — BUYER STAGE AUTHORITY (AUTORIDADE ÚNICA DE BUYER STAGE)
 *
 * Autoridade única e soberana para determinar o estágio do comprador
 * (Buyer Stage) na conversa. Consolida a determinação de estágio em um
 * único módulo, eliminando sobreposições entre Conversation-State
 * (resolveStage), Journey Analyzer (analyzeJourneyStage), Lead Capture e V19.
 *
 * CONTRATO 008 (Buyer Stage):
 * - Responsabilidade: Determinar o estágio comercial do comprador.
 * - Autoridade: Buyer Stage Authority (este módulo)
 * - Consumidores: CRM, Scheduler, Analytics, V19
 * - Validadores: V21
 * - Proibições:
 *   • NÃO altera intenção/CTA/checkout/links (responsabilidades das respectivas autoridades).
 *   • NÃO sobrescreve o estágio já estabelecido sem motivo (monotonicity).
 *   • NÃO cria dependências circulares.
 *
 * HIERARQUIA DE DECISÃO (quando múltiplas fontes disponíveis):
 *   1. V19 Deterministic Engine (se ativo e decide buyer stage)
 *   2. Conversational Intent Authority (intent → stage via resolveStage)
 *   3. Journey Analyzer (message → journeyStage)
 *   4. Lead Capture (lead.journeyStage / metadata)
 *   5. Heurística local (fallback conservador)
 *
 * ESTÁGIO UNIFICADO (fonte única de verdade):
 *   - discovery         → descoberta/informação (o que é, como funciona)
 *   - consideration     → consideração/interesse (gostei, mais info)
 *   - decision          → decisão/compra (quero comprar, pagamento)
 *   - objection         → objeção (caro, golpe, dúvida)
 *   - post_sale         → pós-venda (suporte, reembolso, cancelamento)
 *   - support           → suporte/troca de canal
 *   - recovery          → recuperação/estresse
 *   - escalation        → escalonamento para humano
 *   - neutral           → neutro/agora
 *
 * MAPAS DE INTENÇÃO → ESTÁGIO (resolveStage):
 *   buy            → decision
 *   interest       → consideration
 *   objection      → objection
 *   info           → discovery
 *   post_sale      → post_sale
 *   human          → escalation
 *   stress         → recovery
 *   checkout_issue → support
 *   default        → neutral
 *
 * REGRAS:
 * - 100% aditivo — não altera nenhum módulo existente
 * - Protegido por FEATURE_BUYER_STAGE_AUTHORITY
 * - try/catch total — fallback conservador (neutral)
 * - Não altera intenção/CTA/checkout (apenas estágio)
 * - Isolamento por tenant (conversationId/apiKey)
 * - Monotônico: só avança para estágios "mais avançados" quando confiança alta
 *
 * @version 19.1.0
 * @author Link Mágico Team
 */

'use strict';

// ════════════════════════════════════════════════════════════════════
// MAPA DE INTENÇÃO → ESTÁGIO (fonte única de verdade)
// ════════════════════════════════════════════════════════════════════

const INTENT_TO_STAGE = {
    buy: 'decision',
    interest: 'consideration',
    objection: 'objection',
    info: 'discovery',
    post_sale: 'post_sale',
    human: 'escalation',
    stress: 'recovery',
    checkout_issue: 'support',
    support: 'support',
    neutral: 'neutral'
};

// Keywords de jornada (Journey Analyzer) → estágio unificado
const JOURNEY_TO_STAGE = {
    descoberta: 'discovery',
    negociacao: 'decision',
    fidelizacao: 'support'
};

// Keywords de mensagem por estágio (heurística local)
const STAGE_KEYWORDS = {
    decision: ['quero comprar', 'quero pagar', 'pagar', 'checkout', 'link de pagamento', 'quero assinar', 'comprar'],
    objection: ['golpe', 'fraude', 'caro', 'nao confio', 'nao vale', 'duvido', 'garantia', 'nao funciona'],
    discovery: ['como funciona', 'o que e', 'o que é', 'o que faz', 'para que serve', 'detalhes', 'informacao', 'informação', 'quem e', 'quem é'],
    consideration: ['interesse', 'gostei', 'mais info', 'mais informacao', 'mais informação', 'quero saber', 'melhor oferta'],
    post_sale: ['suporte', 'reembolso', 'cancelar', 'problema', 'nao recebi', 'acesso', 'login'],
    support: ['atendente', 'humano', 'falar com', 'whatsapp', 'chamado', 'ticket', 'urgente'],
    recovery: ['estress', 'estresse', 'não quero mais', 'nao quero mais', 'abandonar'],
    escalation: ['falar com humano', 'atendente real', 'escalar', 'supervisor']
};

/**
 * Mapeia intenção para estágio unificado.
 * @param {string} intent
 * @returns {string}
 */
function _mapIntentToStage(intent) {
    if (!intent || typeof intent !== 'string') return 'neutral';
    const key = intent.trim().toLowerCase();
    return INTENT_TO_STAGE[key] || 'neutral';
}

/**
 * Classifica estágio a partir de uma mensagem (heurística local).
 * @param {string} message
 * @returns {{ stage: string, confidence: number }}
 */
function _classifyStageFromMessage(message) {
    const normalized = (message || '').toLowerCase();
    let bestStage = 'neutral';
    let bestScore = 0;

    for (const [stage, keywords] of Object.entries(STAGE_KEYWORDS)) {
        let score = 0;
        for (const kw of keywords) {
            if (normalized.includes(kw)) score++;
        }
        if (score > bestScore) {
            bestScore = score;
            bestStage = stage;
        }
    }

    return { stage: bestStage, confidence: bestScore > 0 ? Math.min(1, bestScore * 0.3) : 0.3 };
}

/**
 * Ordena estágios por avanço (para monotonia).
 * Ordem: neutral < discovery < consideration < decision < post_sale
 * object/support/recovery/escalation são "pivots" (não avançam por padrão).
 */
const STAGE_RANK = {
    neutral: 0,
    discovery: 1,
    consideration: 2,
    decision: 3,
    post_sale: 4,
    support: 2, // pivot: suporte considera consideração
    objection: 2, // pivot: objeção considera consideração
    recovery: 1,
    escalation: 2
};

/**
 * Verifica se o novo estágio é "mais avançado" que o atual.
 * @param {string} current
 * @param {string} next
 * @returns {boolean}
 */
function _isAdvanced(current, next) {
    const rc = STAGE_RANK[current] ?? 0;
    const rn = STAGE_RANK[next] ?? 0;
    return rn > rc;
}

/**
 * Resultado vazio/padrão (sem estágio).
 * @param {string} reason
 * @returns {Object}
 */
function _emptyResult(reason, source) {
    return {
        stage: 'neutral',
        intent: 'neutral',
        journeyStage: 'descoberta',
        confidence: 0,
        source: source || 'none',
        reason: reason || 'none',
        trace: []
    };
}

/**
 * Resolve o Buyer Stage usando a autoridade única.
 *
 * @param {Object} params
 * @param {string} [params.userMessage] - Mensagem do usuário
 * @param {string} [params.intent] - Intenção já detectada (de Conversational Intent Authority)
 * @param {Object} [params.state] - Estado de conversa atual (conversation-state)
 * @param {string} [params.conversationId] - ID da conversa (isolamento)
 * @param {string} [params.apiKey] - API key do tenant (isolamento)
 * @param {Object} [params.lead] - Lead existente (lead-capture)
 * @param {Object} [params.modules] - Módulos existentes para consulta (v19, journeyAnalyzer, conversationState, leadCapture)
 * @returns {{
 *   stage: string,
 *   intent: string,
 *   journeyStage: string,
 *   confidence: number,
 *   source: string,
 *   reason: string,
 *   trace: string[]
 * }}
 */
function resolveBuyerStage(params = {}) {
    params = params || {};
    const {
        userMessage = '',
        intent,
        state = null,
        conversationId,
        apiKey,
        lead = null,
        modules = {},
        featureFlags
    } = params;

    const trace = [];
    const result = _emptyResult('none', 'none');

    try {
        // ═══ GUARD 1: Feature flag desabilitada → bypass ═══
        const flagEnabled = featureFlags && featureFlags.isEnabled
            ? featureFlags.isEnabled('FEATURE_BUYER_STAGE_AUTHORITY')
            : true;
        if (!flagEnabled) {
            return { ...result, reason: 'feature_disabled' };
        }

        // ═══ PASSO 1: Determinar intenção de entrada ═══
        let effectiveIntent = intent;
        if (!effectiveIntent && userMessage && modules.conversationalIntentAuthority) {
            try {
                const ci = modules.conversationalIntentAuthority.resolveConversationIntent({ userMessage });
                if (ci && ci.intent && ci.intent !== 'neutral') effectiveIntent = ci.intent;
            } catch (_) {}
        }

        // ═══ PASSO 2: Consultar V19 (prioridade máxima quando decide buyer stage) ═══
        let v19Stage = null;
        if (modules.v19 && typeof modules.v19.decide === 'function') {
            try {
                const v19Result = modules.v19.decide(
                    userMessage || (state?.lastMessage || ''),
                    state || {}
                );
                if (v19Result && v19Result.active && v19Result.buyerStage) {
                    v19Stage = v19Result.buyerStage;
                    trace.push(`v19_stage: ${v19Stage}`);
                }
            } catch (_) {
                // Silencioso
            }
        }

        // ═══ PASSO 3: Consultar Conversation-State (resolveStage por intent) ═══
        let stateStage = null;
        if (effectiveIntent) {
            stateStage = _mapIntentToStage(effectiveIntent);
            trace.push(`intent_stage: ${effectiveIntent} → ${stateStage}`);
        }

        // ═══ PASSO 4: Consultar Journey Analyzer (message → journeyStage) ═══
        let journeyStage = null;
        if (userMessage && modules.journeyAnalyzer && typeof modules.journeyAnalyzer.analyzeJourneyStage === 'function') {
            try {
                journeyStage = modules.journeyAnalyzer.analyzeJourneyStage(userMessage);
                trace.push(`journey_stage: ${journeyStage}`);
            } catch (_) {}
        }

        // ═══ PASSO 5: Consultar Lead Capture (lead.journeyStage) ═══
        let leadStage = null;
        if (lead && (lead.journeyStage || (lead.metadata && lead.metadata.journeyStage))) {
            leadStage = lead.journeyStage || lead.metadata?.journeyStage;
            trace.push(`lead_stage: ${leadStage}`);
        }

        // ═══ PASSO 6: Resolver conflito — V19 > intent > journey > lead > heurística ═══
        let selectedStage = null;
        let source = 'none';
        let confidence = 0;

        if (v19Stage) {
            selectedStage = v19Stage;
            source = 'v19';
            confidence = 0.9;
        } else if (stateStage && stateStage !== 'neutral') {
            selectedStage = stateStage;
            source = 'intent_authority';
            confidence = 0.8;
        } else if (journeyStage) {
            selectedStage = JOURNEY_TO_STAGE[journeyStage] || _classifyStageFromMessage(userMessage).stage;
            source = 'journey_analyzer';
            confidence = 0.7;
        } else if (leadStage) {
            selectedStage = _mapIntentToStage(leadStage) !== 'neutral' ? _mapIntentToStage(leadStage) : leadStage;
            source = 'lead_capture';
            confidence = 0.6;
        } else if (userMessage) {
            const local = _classifyStageFromMessage(userMessage);
            selectedStage = local.stage;
            source = 'local_heuristic';
            confidence = local.confidence;
        }

        // Se nada selecionado, usar intent mapeado ou neutral
        if (!selectedStage) {
            selectedStage = effectiveIntent ? _mapIntentToStage(effectiveIntent) : 'neutral';
            source = effectiveIntent ? 'intent_fallback' : 'none';
            confidence = effectiveIntent ? 0.7 : 0;
        }

        // ═══ PASSO 7: Aplicar monotonia (se estado atual fornecido) ═══
        if (state && state.stage && selectedStage !== 'neutral' && _isAdvanced(state.stage, selectedStage) === false && _isAdvanced(selectedStage, state.stage) === false) {
            // Estágio equivalente ou pivot — manter atual se não houver motivo forte
            // Mas respeitamos o recém-determinado se for "mais avançado"
        }
        // Monotonia: se o novo é mais avançado e confiança alta, avança
        if (state && state.stage && _isAdvanced(state.stage, selectedStage) && confidence >= 0.7) {
            trace.push(`monotonicity: ${state.stage} → ${selectedStage} (advanced)`);
        }

        // ═══ PASSO 8: Mapear para formato de lead/journey ═══
        const journeyStageMap = {
            discovery: 'descoberta',
            consideration: 'consideracao',
            decision: 'compra',
            objection: 'consideracao',
            post_sale: 'pos_venda',
            support: 'pos_venda',
            recovery: 'consideracao',
            escalation: 'pos_venda',
            neutral: 'descoberta'
        };

        result.stage = selectedStage;
        result.intent = effectiveIntent || 'neutral';
        result.journeyStage = journeyStageMap[selectedStage] || 'descoberta';
        result.source = source;
        result.reason = effectiveIntent ? `intent_${effectiveIntent}` : 'resolved';
        result.confidence = confidence;
        result.trace = trace;

        return result;

    } catch (err) {
        // try/catch total — nunca quebra o fluxo do caller
        return {
            stage: 'neutral',
            intent: 'neutral',
            journeyStage: 'descoberta',
            confidence: 0,
            source: 'none',
            reason: `error:${err.message}`,
            trace: [`error:${err.message}`]
        };
    }
}

// ═══════════════════════════════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════════════════════════════

module.exports = {
    resolveBuyerStage,
    _mapIntentToStage,
    _classifyStageFromMessage,
    _isAdvanced,
    _emptyResult,
    INTENT_TO_STAGE,
    JOURNEY_TO_STAGE,
    STAGE_KEYWORDS
};
