/**
 * 🎯 LEAD CAPTURE AUTHORITY — Autoridade Única para Captura de Leads
 * 
 * PRINCÍPIO: Captura é um EVENTO ÚNICO e DETERMINÍSTICO.
 * A captura dispara quando há EVIDÊNCIA COMPORTAMENTAL de interesse
 * que cruza o limiar, NUNCA por atividade pura (mensagens/tempo).
 * 
 * A autoridade CONSOLIDA:
 *   - lead-capture-score.js (evaluateCapture: score de sinais por intenção)
 *   - lead-capture.js (captura em si: persistência no CRM)
 *   - FEATURE_CHAT_FIRST (widget/primeira interação)
 * 
 * CONSOME inteligência existente (não a recria):
 *   - decision-core.js (detectIntent → buy/interest/info/objection/human/post_sale)
 *   - v13-intent-classifier.js (classifyIntent → READY_TO_BUY/INTEREST/DOUBT)
 *   - CTA Engine signals (cta_candidate, checkout_candidate)
 * 
 * GUARDAS (da autoridade):
 *   - Despedida/agradecimento → NUNCA capturar
 *   - Já capturado → NUNCA capturar novamente
 *   - Já dispensado → NUNCA capturar novamente
 *   - Limiar de score não cruzado → NÃO capturar
 *   - sem sinal comercial → NÃO capturar
 * 
 * NUNCA:
 *   - Cria captura paralela
 *   - Sobrescreve estado de captura
 *   - Captura por atividade pura (N mensagens/segundos)
 * 
 * @version 1.0.0 (Fase 3.3 - Matriz de Autoridade, prioritário ★★★★☆)
 */

'use strict';

// ═══════════════════════════════════════════════════════════════════
// CONSTANTES
// ═══════════════════════════════════════════════════════════════════

// Limiar de score para captura (coerível com CAPTURE_THRESHOLD do score)
const CAPTURE_THRESHOLD = 50;

// Sinais que indicam captura imediata (bypass limiar)
const IMMEDIATE_CAPTURE_INTENTS = ['buy', 'post_sale'];
const IMMEDIATE_V13_INTENTS = ['READY_TO_BUY'];

// Sinais de despedida (NUNCA capturar)
const GOODBYE_PATTERNS = [
    /\b(tchau|bye|adeus|ate\s*(logo|mais)|falou|valeu)\b/i,
    /^(obrigad[oa]|muito obrigad[oa]|brigad[oa])/i
];

// Sinais comerciais que justificam captura
const COMMERCIAL_SIGNALS = [
    'intent_buy', 'intent_post_sale', 'intent_human',
    'v13_ready_to_buy', 'detection_purchase_intent',
    'checkout_candidate', 'cta_click',
    'question_price', 'question_plan', 'question_hiring', 'question_implementation'
];

// ═══════════════════════════════════════════════════════════════════
// IDEMPOTÊNCIA — captura por conversa (evita duplicidade)
// ═══════════════════════════════════════════════════════════════════

const _capturedConversations = new Set();
const _dismissedConversations = new Set();

function _isCaptured(conversationId) {
    return _capturedConversations.has(conversationId);
}

function _markCaptured(conversationId) {
    if (conversationId) _capturedConversations.add(conversationId);
}

function _markDismissed(conversationId) {
    if (conversationId) _dismissedConversations.add(conversationId);
}

function _isDismissed(conversationId) {
    return _dismissedConversations.has(conversationId);
}

// ═══════════════════════════════════════════════════════════════════
// MENSAGENS CONTEXTUAIS
// ═══════════════════════════════════════════════════════════════════

const CAPTURE_MESSAGES = {
    purchase: 'Posso registrar seu contato para enviar os detalhes e facilitar os próximos passos?',
    evaluation: 'Se desejar, posso guardar seu contato para continuarmos exatamente deste ponto depois.',
    consultive: 'Posso registrar seu contato e organizar essas informações para você consultar depois.',
    support: 'Para dar continuidade ao seu atendimento, posso registrar seu contato?',
    post_sale: 'Para agilizar seu suporte, posso registrar seu contato?',
    default: 'Posso guardar seu contato para continuarmos essa conversa depois?'
};

// ═══════════════════════════════════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════════════════════════════════

function _isGoodbye(message) {
    if (!message) return false;
    return GOODBYE_PATTERNS.some((p) => p.test(message));
}

function _determineCaptureContext(dcIntent, v13Result) {
    if (dcIntent === 'buy' || (v13Result && v13Result.intent === 'READY_TO_BUY')) return 'purchase';
    if (dcIntent === 'post_sale') return 'post_sale';
    if (dcIntent === 'human') return 'support';
    if (dcIntent === 'interest' || (v13Result && v13Result.intent === 'INTEREST')) return 'evaluation';
    if (dcIntent === 'info' || (v13Result && v13Result.intent === 'DOUBT')) return 'consultive';
    return 'default';
}

function _isCommercialSignal(signals) {
    if (!Array.isArray(signals)) return false;
    return signals.some((s) => COMMERCIAL_SIGNALS.includes(s));
}

// ═══════════════════════════════════════════════════════════════════
// RESULTADO PADRÃO (vazio)
// ═══════════════════════════════════════════════════════════════════

function _emptyResult(reason) {
    return {
        shouldCapture: false,
        score: 0,
        signals: [],
        newSignals: [],
        captureMessage: null,
        captureContext: 'none',
        reason: reason || 'none',
        trace: [],
        confidence: 0,
        featureFlagEnabled: false
    };
}

// ═══════════════════════════════════════════════════════════════════
// RESOLUÇÃO DA CAPTURA (autoridade única)
// ═══════════════════════════════════════════════════════════════════

/**
 * Resolve se deve capturar um lead para a conversa.
 * 
 * @param {Object} params
 * @param {string} params.conversationId - ID da conversa (chave de isolamento de tenant)
 * @param {string} [params.message] - Mensagem atual do usuário
 * @param {string} [params.dcIntent] - Intent do decision-core.js
 * @param {Object} [params.v13Result] - Resultado do v13-intent-classifier
 * @param {boolean} [params.ctaCandidate] - Candidato a CTA (via CTA Engine)
 * @param {boolean} [params.checkoutCandidate] - Candidato a checkout (via Checkout Authority)
 * @param {boolean} [params.ctaClicked] - Clicou em CTA
 * @param {Object} [params.inteligencias] - Resultado do sistemaInteligencias.capturarInteligencias()
 * @param {boolean} [params.featureFlagEnabled] - Se FEATURE_LEAD_CAPTURE_AUTHORITY está ativa
 * @returns {Object} Resultado da decisão de captura (nunca muta estado de captura)
 */
function resolveLeadCapture({
    conversationId,
    message = '',
    dcIntent = null,
    v13Result = null,
    ctaCandidate = false,
    checkoutCandidate = false,
    ctaClicked = false,
    inteligencias = null,
    featureFlagEnabled = false
}) {
    const trace = [];

    try {
        // ─── Guarda 1: sem conversationId → não há sessão, não capturar
        if (!conversationId) {
            trace.push('no_conversation_id');
            return _emptyResult('no_conversation_id');
        }

        // ─── Guarda 1b: já capturado na autoridade → NUNCA capturar novamente
        if (_isCaptured(conversationId)) {
            trace.push('authority_already_captured');
            return _emptyResult('already_captured');
        }

        // ─── Guarda 1c: já dispensado na autoridade → NUNCA capturar novamente
        if (_isDismissed(conversationId)) {
            trace.push('authority_already_dismissed');
            return _emptyResult('already_dismissed');
        }

        // ─── Guarda 2: flag desabilitada → delegar ao score existente (compatibilidade)
        if (!featureFlagEnabled) {
            const _fc = require('./lead-capture-score');
            if (typeof _fc.evaluateCapture !== 'function') {
                trace.push('score_module_unavailable');
                return _emptyResult('score_module_unavailable');
            }
            const _r = _fc.evaluateCapture({
                conversationId,
                message,
                dcIntent,
                v13Result,
                ctaCandidate,
                checkoutCandidate,
                ctaClicked,
                inteligencias
            });
            trace.push('delegated_to_score');
            if (_r && _r.shouldCapture === true) _markCaptured(conversationId);
            return {
                ..._r,
                reason: 'legacy_score',
                trace,
                featureFlagEnabled: false
            };
        }

        // ─── Guarda 3: despedida/agradecimento → NUNCA capturar
        if (_isGoodbye(message)) {
            trace.push('goodbye_block');
            return _emptyResult('goodbye_block');
        }

        // ─── Guarda 4: já capturado → NUNCA capturar novamente
        const _sc = require('./lead-capture-score');
        if (typeof _sc.getScore !== 'function') {
            trace.push('score_module_unavailable');
            return _emptyResult('score_module_unavailable');
        }

        // ─── Avaliação de captura (score de sinais existente)
        const _eval = _sc.evaluateCapture({
            conversationId,
            message,
            dcIntent,
            v13Result,
            ctaCandidate,
            checkoutCandidate,
            ctaClicked,
            inteligencias
        });

        if (!_eval || typeof _eval !== 'object') {
            trace.push('score_eval_invalid');
            return _emptyResult('score_eval_invalid');
        }

        trace.push(`score=${_eval.score}`);

        // ─── Guarda 5: já capturado/dispensado pelo score (already_handled)
        if (_eval.captureContext === 'already_handled') {
            trace.push('already_handled');
            return {
                ..._eval,
                reason: 'already_handled',
                trace,
                featureFlagEnabled: true
            };
        }

        // ─── Guarda 6: sem sinal comercial e score abaixo do limiar → NÃO capturar
        const _hasCommercial = _isCommercialSignal(_eval.signals) ||
            _hasCommercialIntent(dcIntent, v13Result);
        const _belowThreshold = _eval.score < CAPTURE_THRESHOLD;

        if (!_hasCommercial && _belowThreshold) {
            trace.push('no_commercial_signal_below_threshold');
            return {
                ..._eval,
                shouldCapture: false,
                reason: 'no_commercial_signal_below_threshold',
                trace,
                confidence: _eval.score,
                featureFlagEnabled: true
            };
        }

        // ─── Guarda 7: bypass de imediato (compra clara)
        const _immediate = _isImmediateCapture(dcIntent, v13Result) ||
            checkoutCandidate ||
            ctaClicked;

        // ─── Decisão final
        const _shouldCapture = _immediate || _eval.shouldCapture === true;

        if (!_shouldCapture) {
            trace.push('below_threshold');
            return {
                ..._eval,
                shouldCapture: false,
                reason: 'below_threshold',
                trace,
                confidence: _eval.score,
                featureFlagEnabled: true
            };
        }

        // ─── Captura elegível: monta mensagem contextual
        const _context = _determineCaptureContext(dcIntent, v13Result);
        const _captureMessage = CAPTURE_MESSAGES[_context] || CAPTURE_MESSAGES.default;

        _markCaptured(conversationId);

        trace.push(`capture_decision context=${_context}`);

        return {
            shouldCapture: true,
            score: _eval.score,
            signals: _eval.signals,
            newSignals: _eval.newSignals || [],
            captureMessage: _captureMessage,
            captureContext: _context,
            reason: _immediate ? 'immediate_capture' : 'threshold_capture',
            trace,
            confidence: _eval.score >= 80 ? 90 : (_eval.score >= 60 ? 75 : 60),
            featureFlagEnabled: true
        };
    } catch (_err) {
        // ─── Fallback total: nunca romper o fluxo, nunca criar captura paralela
        try {
            const _fc = require('./lead-capture-score');
            if (typeof _fc.evaluateCapture === 'function') {
                const _r = _fc.evaluateCapture({
                    conversationId,
                    message,
                    dcIntent,
                    v13Result,
                    ctaCandidate,
                    checkoutCandidate,
                    ctaClicked,
                    inteligencias
                });
                if (_r && _r.shouldCapture === true) {
                    _markCaptured(conversationId);
                    return {
                        ..._r,
                        reason: 'error_fallback_legacy',
                        trace: ['error_fallback_legacy'],
                        confidence: 0,
                        featureFlagEnabled: false
                    };
                }
            }
        } catch (_innerErr) {
            // silencioso
        }
        return _emptyResult('error');
    }
}

function _hasCommercialIntent(dcIntent, v13Result) {
    if (dcIntent === 'buy' || dcIntent === 'post_sale') return true;
    if (v13Result && (v13Result.intent === 'READY_TO_BUY' || v13Result.intent === 'INTEREST')) return true;
    return false;
}

function _isImmediateCapture(dcIntent, v13Result) {
    if (dcIntent && IMMEDIATE_CAPTURE_INTENTS.includes(dcIntent)) return true;
    if (v13Result && IMMEDIATE_V13_INTENTS.includes(v13Result.intent)) return true;
    return false;
}

// ═══════════════════════════════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════════════════════════════

module.exports = {
    resolveLeadCapture,
    CAPTURE_THRESHOLD,
    CAPTURE_MESSAGES,
    IMMEDIATE_CAPTURE_INTENTS,
    IMMEDIATE_V13_INTENTS,
    COMMERCIAL_SIGNALS
};