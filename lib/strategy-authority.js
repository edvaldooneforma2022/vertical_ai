/**
 * 🎨 STRATEGY AUTHORITY — Autoridade Única para Estratégia Conversacional
 * 
 * PRINCÍPIO: A estratégia conversacional (tom, estilo, abordagem, 
 * personalidade, sellMode) é decidida de forma DETERMINÍSTICA e
 * CONSISTENTE, consumindo a análise existente (emocional/tom) e o
 * estágio do comprador. Nunca inventa e nunca altera a resposta.
 * 
 * A autoridade CONSOLIDA:
 *   - emocional.js (análise emocional + seleção de personalidade)
 *   - super-inteligencia.js (análise de tom + personalidade contextual)
 *   - buyer-stage-authority.js (etapa do comprador → jornada)
 * 
 * CONSOME (não recria): decisão de tom/estilo existente.
 * 
 * REGRAS (determinísticas, por mensagem):
 *   - emoção negativa intensidade ≥2 → empatico / acolhedor
 *   - emoção positiva intensidade ≥2 → motivacional / resultados
 *   - negociação + positivo → motivacional
 *   - descoberta + neutro → tecnico / informacoes
 *   - humano/suporte → empatico / acolhedor
 *   - senão → consultivo / equilibrado
 * 
 * NUNCA:
 *   - Altera a resposta gerada (apenas fornece parâmetros de estratégia)
 *   - Inventa personalidade/tom sem base
 *   - Cria paralelo de análise emocional
 * 
 * @version 1.0.0 (Fase 3.5 - Matriz de Autoridade, prioritário ★★★★★)
 */

'use strict';

// ═══════════════════════════════════════════════════════════════════
// CONSTANTES
// ═══════════════════════════════════════════════════════════════════

const PERSONALITIES = ['consultivo', 'empatico', 'motivacional', 'tecnico'];

const STRATEGY_TABLE = {
    empatico:     { tone: 'acolhedor',       style: 'empatico',       approach: 'acolhedor' },
    motivacional: { tone: 'entusiasmado',    style: 'entusiasmado',   approach: 'resultados' },
    tecnico:      { tone: 'preciso',         style: 'tecnico',        approach: 'informacoes' },
    consultivo:   { tone: 'equilibrado',     style: 'equilibrado',    approach: 'equilibrado' }
};

// Mapa buyerStage → jornada para o seletor de personalidade
const JOURNEY_MAP = {
    'descoberta': 'descoberta',
    'descoberta_profunda': 'descoberta',
    'consideracao': 'consideracao',
    'avaliacao': 'consideracao',
    'negociacao': 'negociacao',
    'negociacao_final': 'negociacao',
    'fechamento': 'fechamento',
    'compra': 'fechamento',
    'pos_venda': 'pos_venda',
    'suporte': 'pos_venda'
};

// ═══════════════════════════════════════════════════════════════════
// RESULTADO PADRÃO (neutro)
// ═══════════════════════════════════════════════════════════════════

function _emptyResult(reason) {
    return {
        personality: 'consultivo',
        tone: 'equilibrado',
        communicationStyle: 'equilibrado',
        approach: 'equilibrado',
        sellMode: 'auto',
        journey: null,
        reason: reason || 'none',
        trace: [],
        confidence: 0,
        featureFlagEnabled: false
    };
}

// ═══════════════════════════════════════════════════════════════════
// ANÁLISE DE FALLBACK (determinística, sem dependências)
// ═══════════════════════════════════════════════════════════════════

function _fallbackEmotion(message) {
    const m = (message || '').toLowerCase();
    let emocao = 'neutro';
    let intensidade = 1;
    if (/\b(não|problema|erro|ruim|frustrado|reclama|demora|caro)\b/.test(m)) {
        emocao = 'negativo';
        intensidade = /muito|extremamente|urgente|crítico/.test(m) ? 3 : 2;
    } else if (/\b(obrigad|amei|excelente|ótimo|perfeito|quero|vou|interesse|adorei)\b/.test(m)) {
        emocao = 'positivo';
        intensidade = /muito|extremamente|seriado|definitivo/.test(m) ? 3 : 2;
    }
    return { emocao, intensidade, urgencia: /urgente|agora|rápido/.test(m) };
}

function _fallbackTom(message) {
    const m = (message || '').toLowerCase();
    const formal = /por favor|gostaria|poderia|agradeço|senhor/.test(m) ? 1 : 0;
    const informal = /beleza|valeu|oi|e aí|tranquilo/.test(m) ? 1 : 0;
    if (formal > informal) return 'formal';
    if (informal > formal) return 'informal';
    return 'neutro';
}

// ═══════════════════════════════════════════════════════════════════
// RESOLUÇÃO DA ESTRATÉGIA (autoridade única)
// ═══════════════════════════════════════════════════════════════════

/**
 * Resolve a estratégia conversacional para a próxima resposta.
 * 
 * @param {Object} params
 * @param {string} [params.message] - Mensagem atual do usuário
 * @param {string} [params.dcIntent] - Intent do decision-core.js
 * @param {Object} [params.v13Result] - Resultado do v13-intent-classifier
 * @param {Object} [params.inteligencias] - Resultado do sistemaInteligencias
 * @param {string} [params.buyerStage] - Etapa do comprador (Buyer Stage Authority)
 * @param {Object} [params.config] - Config (sellMode, personalidade padrão)
 * @param {boolean} [params.featureFlagEnabled] - Se FEATURE_STRATEGY_AUTHORITY ativa
 * @returns {Object} { personality, tone, communicationStyle, approach, sellMode, journey, reason, trace, confidence, featureFlagEnabled }
 */
function resolveStrategy({
    message = '',
    dcIntent = null,
    v13Result = null,
    inteligencias = null,
    buyerStage = null,
    config = null,
    featureFlagEnabled = false
} = {}) {
    const trace = [];

    try {
        // ─── Guarda 1: entrada inválida → neutro determinístico
        if (typeof message !== 'string') {
            trace.push('invalid_message');
            return _emptyResult('invalid_message');
        }

        // ─── Guarda 2: flag desabilitada → neutro determinístico (compatibilidade)
        if (!featureFlagEnabled) {
            const _fb = _resolveStrategyCore({ message, dcIntent, v13Result, inteligencias, buyerStage, config, trace, useModules: false });
            return { ..._fb, featureFlagEnabled: false };
        }

        // ─── Resolve emoção (módulo quando disponível, senão fallback)
        const _emo = _resolveEmotion(message, trace);
        // ─── Resolve jornada (buyerStage ou heurística)
        const _journey = _resolveJourney(buyerStage, dcIntent, v13Result, trace);
        // ─── Resolve tom (módulo quando disponível, senão fallback)
        const _tom = _resolveTom(message, trace);
        // ─── Resolve personalidade (seletor + regras determinísticas)
        const _personality = _resolvePersonality(_emo, _journey, dcIntent, v13Result, inteligencias, trace);

        const _strat = STRATEGY_TABLE[_personality] || STRATEGY_TABLE.consultivo;

        const _sellMode = (config && config.sellMode) ? config.sellMode : 'auto';

        trace.push(`strategy personality=${_personality} tone=${_tom} journey=${_journey || 'null'}`);

        return {
            personality: _personality,
            tone: _tom,
            communicationStyle: _strat.style,
            approach: _strat.approach,
            sellMode: _sellMode,
            journey: _journey,
            reason: 'ok',
            trace,
            confidence: _emo.intensidade >= 2 ? 85 : 70,
            featureFlagEnabled: true
        };
    } catch (_err) {
        // ─── Fallback neutro determinístico, nunca rompe o fluxo
        const _fb = _resolveStrategyCore({ message, dcIntent, v13Result, inteligencias, buyerStage, config, trace, useModules: false });
        return { ..._fb, reason: 'error_neutral', featureFlagEnabled: false };
    }
}

function _resolveEmotion(message, trace) {
    try {
        const _emo = require('./ai-systems/emocional');
        const _inst = _emo.superInteligencia;
        if (_inst && typeof _inst.analisarEmocao === 'function') {
            const _r = _inst.analisarEmocao(message);
            if (_r && _r.emocao) {
                trace.push('emotion_module');
                return { emocao: _r.emocao, intensidade: _r.intensidade || 1, urgencia: !!_r.urgencia };
            }
        }
    } catch (_e) { /* fallback */ }
    const _f = _fallbackEmotion(message);
    trace.push('emotion_fallback');
    return _f;
}

function _resolveTom(message, trace) {
    try {
        const _si = require('./ai-systems/super-inteligencia');
        const _inst = _si.superInteligenciaGlobal;
        if (_inst && typeof _inst.analisarTom === 'function') {
            const _r = _inst.analisarTom(message);
            if (_r && _r.predominante) {
                trace.push('tom_module');
                return _r.predominante;
            }
        }
    } catch (_e) { /* fallback */ }
    const _f = _fallbackTom(message);
    trace.push('tom_fallback');
    return _f;
}

function _resolveJourney(buyerStage, dcIntent, v13Result, trace) {
    if (buyerStage && JOURNEY_MAP[buyerStage]) {
        trace.push('journey_from_stage');
        return JOURNEY_MAP[buyerStage];
    }
    if (dcIntent === 'buy' || (v13Result && v13Result.intent === 'READY_TO_BUY')) {
        trace.push('journey_from_intent');
        return 'fechamento';
    }
    if (dcIntent === 'human' || dcIntent === 'post_sale') {
        trace.push('journey_from_intent');
        return 'pos_venda';
    }
    if (dcIntent === 'objection') {
        trace.push('journey_from_intent');
        return 'negociacao';
    }
    trace.push('journey_default');
    return 'descoberta';
}

function _resolvePersonality(emo, journey, dcIntent, v13Result, inteligencias, trace) {
    // Regras determinísticas (precedência)
    if (dcIntent === 'human' || dcIntent === 'post_sale' || (inteligencias && (inteligencias.suporte || inteligencias.contatoDireto))) {
        trace.push('personality_support');
        return 'empatico';
    }
    if (emo.emocao === 'negativo' && emo.intensidade >= 2) {
        trace.push('personality_empathetic');
        return 'empatico';
    }
    if ((journey === 'negociacao' && emo.emocao === 'positivo') || (emo.emocao === 'positivo' && emo.intensidade >= 2 && journey === 'fechamento')) {
        trace.push('personality_motivational');
        return 'motivacional';
    }
    if (journey === 'descoberta' && emo.emocao === 'neutro') {
        trace.push('personality_technical');
        return 'tecnico';
    }
    if (dcIntent === 'buy' || (v13Result && v13Result.intent === 'READY_TO_BUY')) {
        trace.push('personality_motivational');
        return 'motivacional';
    }
    // Tenta o seletor do módulo como refinamento
    try {
        const _emo = require('./ai-systems/emocional');
        const _inst = _emo.superInteligencia;
        if (_inst && typeof _inst.selecionarPersonalidade === 'function') {
            const _p = _inst.selecionarPersonalidade(emo.emocao, emo.intensidade, journey);
            if (_p && PERSONALITIES.includes(_p)) {
                trace.push('personality_module');
                return _p;
            }
        }
    } catch (_e) { /* fallback */ }
    trace.push('personality_default');
    return 'consultivo';
}

function _resolveStrategyCore({ message, dcIntent, v13Result, inteligencias, buyerStage, config, trace, useModules }) {
    const _emo = _fallbackEmotion(message);
    const _journey = _resolveJourney(buyerStage, dcIntent, v13Result, trace);
    const _tom = _fallbackTom(message);
    const _personality = _resolvePersonality(_emo, _journey, dcIntent, v13Result, inteligencias, trace);
    const _strat = STRATEGY_TABLE[_personality] || STRATEGY_TABLE.consultivo;
    const _sellMode = (config && config.sellMode) ? config.sellMode : 'auto';
    return {
        personality: _personality,
        tone: _tom,
        communicationStyle: _strat.style,
        approach: _strat.approach,
        sellMode: _sellMode,
        journey: _journey,
        reason: 'ok',
        confidence: _emo.intensidade >= 2 ? 85 : 70
    };
}

// ═══════════════════════════════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════════════════════════════

module.exports = {
    resolveStrategy,
    PERSONALITIES,
    STRATEGY_TABLE,
    JOURNEY_MAP
};