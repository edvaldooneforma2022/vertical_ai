/**
 * 🧠 V13.6 — CONVERSATIONAL INTENT AUTHORITY (AUTORIDADE ÚNICA DE INTENÇÃO CONVERSACIONAL)
 *
 * Autoridade única e soberana para interpretação de intenção conversacional e
 * decisão da próxima ação no chat. Consolida a decisão de intenção em um único
 * módulo, eliminando sobreposições entre decision-core (V10.1), V13 Intent
 * Classifier, V16.2 Decision Engine, V15.5 Knowledge Enforcer e V17 Orchestrator.
 *
 * CONTRATO 004 (Intenção Conversacional):
 * - Responsabilidade: Interpretar intenção e decidir próxima ação conversacional.
 * - Autoridade: Conversational Intent Authority (este módulo)
 * - Consumidores: Widget, WhatsApp, CRM, Chat-Vendedor (via server.js)
 * - Validadores: V21
 * - Proibições:
 *   • NÃO decide checkout/CTA/link (responsabilidades das respectivas autoridades).
 *   • NÃO sobrescreve resposta final (apenas determina intenção + ação recomendada).
 *   • NÃO cria dependências circulares com V13/V15/V16/V17.
 *
 * HIERARQUIA DE DECISÃO (quando múltiplos módulos disponíveis):
 *   1. V17 Orchestrator (se ativo) — Unified Brain, prioridade máxima
 *   2. V16.2 Decision Engine (se ativo) — decisão comercial com buyer state
 *   3. V13 Intent Classifier — classificador determinístico
 *   4. V10 Decision Core — classificação base
 *   5. V15.5 Knowledge Enforcer — correção de resposta (não decide intenção)
 *
 * CATEGORIAS UNIFICADAS DE INTENÇÃO:
 *   - buy        → quer comprar/pagar (recebe checkout)
 *   - support    → quer falar com humano/WhatsApp (recebe WhatsApp)
 *   - objection  → resistência/confusão (sem checkout, sem pressão)
 *   - info       → quer informação/detalhes (sem checkout)
 *   - explain    → quer explicação/como funciona (sem checkout)
 *   - price      → pergunta sobre preço/valor (pode receber checkout)
 *   - post_sale  → já comprou, suporte pós-venda (sem checkout)
 *   - neutral    → saudação/genérico (sem checkout)
 *   - exit       → despedida/saída (sem checkout)
 *
 * PRÓXIMAS AÇÕES:
 *   - inject_checkout    → oferecer link de checkout
 *   - inject_whatsapp    → oferecer link do WhatsApp
 *   - explain            → responder com dados do produto/conhecimento
 *   - support_only       → apenas direcionar ao suporte
 *   - neutral            → resposta neutra, sem ação comercial
 *   - exit               → despedida, encerrar
 *   - no_action          → aguardar, sem ação definida
 *
 * REGRAS:
 * - 100% aditivo — não altera nenhum módulo existente
 * - Protegido por FEATURE_CONVERSATIONAL_INTENT_AUTHORITY
 * - try/catch total — fallback conservador (retorna neutral/no_action)
 * - Consome decisões dos módulos existentes (não substitui)
 * - Isolamento por tenant (apiKey/conversationId)
 * - NÃO duplica decisão se módulo já decidiu de forma consistente
 *
 * @version 13.6.0
 * @author Link Mágico Team
 */

'use strict';

// ════════════════════════════════════════════════════════════════════
// MAPEAMENTO DE INTENÇÕES DOS MÓDULOS EXISTENTES → CATEGORIAS UNIFICADAS
// ════════════════════════════════════════════════════════════════════

const INTENT_MAP = {
    // V17 categorias
    'buy': 'buy',
    'link_request': 'buy',
    'price': 'price',
    'objection': 'objection',
    'guarantee': 'objection',
    'support': 'support',
    'explain': 'explain',
    'info': 'info',
    'exit': 'exit',
    // V13 categorias
    'READY_TO_BUY': 'buy',
    'INTEREST': 'info',
    'DOUBT': 'explain',
    'OBJECTION': 'objection',
    'SUPPORT': 'support',
    'GREETING': 'neutral',
    'GENERIC': 'neutral',
    // V10 categorias
    'buy': 'buy',
    'info': 'info',
    'objection': 'objection',
    'human': 'support',
    'post_sale': 'post_sale',
    'checkout_issue': 'objection',
    'neutral': 'neutral',
    // V16 decisões
    'BUY': 'buy',
    'REBUY': 'buy',
    'PRICE': 'price',
    'FORCE_CLOSE': 'buy',
    'SUPPORT': 'support',
    'DELAY': 'neutral',
    'DEFAULT': 'neutral',
    // V15 categorias
    'unknown': 'neutral'
};

const BUY_INTENTS = ['buy', 'price'];
const SUPPORT_INTENTS = ['support'];
const NO_CHECKOUT_INTENTS = ['info', 'objection', 'explain', 'post_sale', 'neutral', 'exit'];

/**
 * Mapeia intenção de qualquer módulo para categoria unificada.
 * @param {string} intent
 * @returns {string}
 */
function _mapIntent(intent) {
    if (!intent || typeof intent !== 'string') return 'neutral';
    const key = intent.trim();
    return INTENT_MAP[key] || 'neutral';
}

/**
 * Normaliza confiança para 0-1.
 * @param {number} value
 * @returns {number}
 */
function _confidence(value) {
    const n = Number(value);
    if (Number.isNaN(n)) return 0.5;
    return Math.min(1, Math.max(0, n));
}

/**
 * Resultado vazio/padrão (sem decisão de comércio).
 * @param {string} reason
 * @returns {Object}
 */
function _emptyResult(reason, source) {
    return {
        intent: 'neutral',
        objective: null,
        sellMode: 'neutral',
        tone: 'helpful',
        allowCheckout: false,
        allowWhatsApp: false,
        nextAction: 'no_action',
        source: source || 'none',
        reason: reason || 'none',
        confidence: 0,
        trace: []
    };
}

/**
 * Resolve a intenção conversacional única usando a autoridade.
 *
 * @param {Object} params
 * @param {string} params.userMessage - Mensagem do usuário
 * @param {string} [params.apiKey] - API key do tenant (isolamento)
 * @param {string} [params.conversationId] - ID da conversa (memória/histórico)
 * @param {Object} [params.pageData] - Dados da página (checkoutLink, whatsappLink, contatos, productName, title)
 * @param {Array} [params.conversationHistory] - Histórico da conversa
 * @param {Object} [params.tenantConfig] - Configuração do tenant
 * @param {Object} [params.featureFlags] - Instância de feature flags
 * @param {Object} [params.modules] - Módulos existentes para consulta (decisionCore, v13, v16, v17, v15)
 * @returns {{
 *   intent: string,
 *   objective: string|null,
 *   sellMode: string,
 *   tone: string,
 *   allowCheckout: boolean,
 *   allowWhatsApp: boolean,
 *   nextAction: string,
 *   source: string,
 *   reason: string,
 *   confidence: number,
 *   trace: string[]
 * }}
 */
function resolveConversationIntent(params = {}) {
    params = params || {};
    const {
        userMessage = '',
        apiKey,
        conversationId,
        pageData = {},
        conversationHistory = [],
        tenantConfig = {},
        featureFlags,
        modules = {}
    } = params;

    const trace = [];
    const result = _emptyResult('none', 'none');

    try {
        // ═══ GUARD 1: Feature flag desabilitada → bypass (preserva comportamento atual) ═══
        const flagEnabled = featureFlags && featureFlags.isEnabled && typeof featureFlags.isEnabled === 'function'
            ? featureFlags.isEnabled('FEATURE_CONVERSATIONAL_INTENT_AUTHORITY')
            : true;
        if (!flagEnabled) {
            return { ...result, reason: 'feature_disabled', source: 'none', nextAction: 'no_action' };
        }

        // ═══ GUARD 2: Sem mensagem → não há intenção ═══
        if (!userMessage || typeof userMessage !== 'string' || userMessage.trim().length === 0) {
            return { ...result, reason: 'empty_message', source: 'none', nextAction: 'no_action' };
        }

        const msg = userMessage.trim();
        const normalized = msg.toLowerCase();

        trace.push(`received_message: ${msg.substring(0, 60)}`);

        // ═══ PASSO 1: Consultar autoridades existentes (sem alterá-las) ═══
        const moduleDecisions = [];

        // V17 Orchestrator (prioridade máxima quando ativo)
        if (modules.v17 && typeof modules.v17.buildStrategy === 'function') {
            try {
                const v17Strategy = modules.v17.buildStrategy({
                    userMessage,
                    extractedData: pageData,
                    conversationHistory
                });
                if (v17Strategy) {
                    moduleDecisions.push({
                        source: 'v17',
                        intent: _mapIntent(v17Strategy.intent),
                        rawIntent: v17Strategy.intent,
                        sellMode: v17Strategy.sellMode || 'neutral',
                        tone: v17Strategy.tone || 'helpful',
                        allowCheckout: !!v17Strategy.allowCheckout,
                        allowWhatsApp: !!v17Strategy.allowWhatsApp,
                        confidence: 0.9, // V17 é Unified Brain — alta confiança
                        data: v17Strategy
                    });
                    trace.push(`v17_intent: ${v17Strategy.intent} → ${moduleDecisions[moduleDecisions.length - 1].intent}`);
                }
            } catch (_) {
                // Silencioso — V17 indisponível, tentar próxima autoridade
            }
        }

        // V16.2 Decision Engine (decisão comercial com buyer state)
        if (modules.v16 && typeof modules.v16.detectDecision === 'function') {
            try {
                const v16Result = modules.v16.detectDecision(normalized, {}, {
                    intent: moduleDecisions.length > 0 ? moduleDecisions[0].rawIntent : undefined
                });
                if (v16Result && v16Result.decision && v16Result.decision !== 'DEFAULT') {
                    moduleDecisions.push({
                        source: 'v16',
                        intent: _mapIntent(v16Result.decision),
                        rawDecision: v16Result.decision,
                        reason: v16Result.reason,
                        matchedPattern: v16Result.matchedPattern,
                        confidence: 0.85,
                        data: v16Result
                    });
                    trace.push(`v16_decision: ${v16Result.decision} → ${_mapIntent(v16Result.decision)}`);
                }
            } catch (_) {
                // Silencioso
            }
        }

        // V13 Intent Classifier (classificador determinístico)
        if (modules.v13 && typeof modules.v13.classifyIntent === 'function') {
            try {
                const v13Result = modules.v13.classifyIntent(userMessage);
                if (v13Result && v13Result.intent) {
                    moduleDecisions.push({
                        source: 'v13',
                        intent: _mapIntent(v13Result.intent),
                        rawIntent: v13Result.intent,
                        confidence: _confidence(v13Result.confidence),
                        matchedPattern: v13Result.matchedPattern,
                        data: v13Result
                    });
                    trace.push(`v13_intent: ${v13Result.intent} → ${_mapIntent(v13Result.intent)} (conf=${v13Result.confidence})`);
                }
            } catch (_) {
                // Silencioso
            }
        }

        // V10 Decision Core (classificação base)
        if (modules.decisionCore && typeof modules.decisionCore.buildDecision === 'function') {
            try {
                const v10Result = modules.decisionCore.buildDecision(userMessage);
                if (v10Result && v10Result.intent) {
                    moduleDecisions.push({
                        source: 'v10',
                        intent: _mapIntent(v10Result.intent),
                        rawIntent: v10Result.intent,
                        shouldOverride: !!v10Result.shouldOverride,
                        confidence: 0.7,
                        data: v10Result
                    });
                    trace.push(`v10_intent: ${v10Result.intent} → ${_mapIntent(v10Result.intent)}`);
                }
            } catch (_) {
                // Silencioso
            }
        }

        // ═══ PASSO 2: Resolver conflitos — hierarquia de prioridade ═══
        // Prioridade: v17 > v16 > v13 > v10 (módulo mais à esquerda vence)
        let selected = null;
        if (moduleDecisions.length > 0) {
            // V17 vence se presente (Unified Brain)
            const v17Decision = moduleDecisions.find(d => d.source === 'v17');
            if (v17Decision) {
                selected = v17Decision;
                trace.push(`conflict_resolution: v17_vencedor (unified_brain)`);
            } else {
                // V16.2 vence (decisão comercial determinística)
                const v16Decision = moduleDecisions.find(d => d.source === 'v16');
                if (v16Decision) {
                    selected = v16Decision;
                    trace.push(`conflict_resolution: v16_vencedor (decisao_comercial)`);
                } else {
                    // V13 vence (classificador determinístico de maior confiança)
                    const v13Decision = moduleDecisions.find(d => d.source === 'v13');
                    if (v13Decision) {
                        selected = v13Decision;
                        trace.push(`conflict_resolution: v13_vencedor (classificador_deterministico)`);
                    } else {
                        selected = moduleDecisions[0];
                        trace.push(`conflict_resolution: primeiro_disponível (${selected.source})`);
                    }
                }
            }
        }

        // ═══ PASSO 3: Se nenhuma autoridade decidiu, usar heurística local simples ═══
        if (!selected) {
            const buyKw = ['comprar', 'pagar', 'checkout', 'link de pagamento', 'quero comprar'];
            const supportKw = ['whatsapp', 'atendente', 'suporte', 'humano', 'falar com'];
            const objectionKw = ['golpe', 'fraude', 'caro', 'nao confio', 'nao vale'];
            const priceKw = ['preco', 'valor', 'quanto custa', 'quanto e'];
            const explainKw = ['como funciona', 'como e', 'o que e', 'o que é', 'detalhes', 'informacao', 'informação'];
            const exitKw = ['tchau', 'ate mais', 'até mais', 'adeus', 'sair', 'encerrar', 'finalizar conversa'];

            if (buyKw.some(k => normalized.includes(k))) {
                selected = { source: 'local_heuristic', intent: 'buy', confidence: 0.6 };
                trace.push('local_heuristic: buy');
            } else if (supportKw.some(k => normalized.includes(k))) {
                selected = { source: 'local_heuristic', intent: 'support', confidence: 0.6 };
                trace.push('local_heuristic: support');
            } else if (objectionKw.some(k => normalized.includes(k))) {
                selected = { source: 'local_heuristic', intent: 'objection', confidence: 0.6 };
                trace.push('local_heuristic: objection');
            } else if (priceKw.some(k => normalized.includes(k))) {
                selected = { source: 'local_heuristic', intent: 'price', confidence: 0.6 };
                trace.push('local_heuristic: price');
            } else if (explainKw.some(k => normalized.includes(k))) {
                selected = { source: 'local_heuristic', intent: 'explain', confidence: 0.6 };
                trace.push('local_heuristic: explain');
            } else if (exitKw.some(k => normalized.includes(k))) {
                selected = { source: 'local_heuristic', intent: 'exit', confidence: 0.6 };
                trace.push('local_heuristic: exit');
            } else {
                selected = { source: 'local_heuristic', intent: 'neutral', confidence: 0.4 };
                trace.push('local_heuristic: neutral');
            }
        }

        // ═══ PASSO 4: Aplicar decisão selecionada ao resultado ═══
        const unifiedIntent = selected.intent || 'neutral';
        result.intent = unifiedIntent;
        result.source = selected.source || 'none';
        result.reason = selected.reason || `intent_${unifiedIntent}`;
        result.confidence = Math.min(1, Math.max(0, selected.confidence || 0.5));
        result.trace = trace;

        // Mapear intenção unificada para configuração de ação
        if (BUY_INTENTS.includes(unifiedIntent)) {
            result.objective = 'conversion';
            result.sellMode = 'direct';
            result.tone = 'direct';
            result.allowCheckout = true;
            result.allowWhatsApp = false;
            result.nextAction = 'inject_checkout';
        } else if (SUPPORT_INTENTS.includes(unifiedIntent)) {
            result.objective = 'support';
            result.sellMode = 'neutral';
            result.tone = 'helpful';
            result.allowCheckout = false;
            result.allowWhatsApp = true;
            result.nextAction = 'inject_whatsapp';
        } else if (unifiedIntent === 'price') {
            result.objective = 'pricing';
            result.sellMode = 'direct';
            result.tone = 'transparent';
            result.allowCheckout = true;
            result.allowWhatsApp = false;
            result.nextAction = 'inject_checkout';
        } else if (unifiedIntent === 'explain' || unifiedIntent === 'info') {
            result.objective = 'education';
            result.sellMode = 'educational';
            result.tone = 'helpful';
            result.allowCheckout = false;
            result.allowWhatsApp = false;
            result.nextAction = 'explain';
        } else if (unifiedIntent === 'post_sale') {
            result.objective = 'post_sale_support';
            result.sellMode = 'neutral';
            result.tone = 'helpful';
            result.allowCheckout = false;
            result.allowWhatsApp = true;
            result.nextAction = 'support_only';
        } else if (unifiedIntent === 'exit') {
            result.objective = 'closure';
            result.sellMode = 'neutral';
            result.tone = 'warm';
            result.allowCheckout = false;
            result.allowWhatsApp = false;
            result.nextAction = 'exit';
        } else {
            result.objective = null;
            result.sellMode = 'neutral';
            result.tone = 'helpful';
            result.allowCheckout = false;
            result.allowWhatsApp = false;
            result.nextAction = 'no_action';
        }

        // ═══ PASSO 5: Ajustes por contexto (pageData, tenantConfig) ═══
        // Se não tem checkout disponível, não permitir checkout (mesmo se buy)
        const hasCheckout = !!(pageData && (pageData.checkoutLink || pageData.checkoutUrl || pageData.checkout_url));
        let _checkoutFallback = false;
        if (result.allowCheckout && !hasCheckout) {
            result.allowCheckout = false;
            if (result.nextAction === 'inject_checkout') {
                result.nextAction = 'inject_whatsapp';
                result.allowWhatsApp = true;
                _checkoutFallback = true;
                trace.push('context_adjustment: checkout_indisponível → whatsapp_fallback');
            }
        }

        // Se não tem WhatsApp disponível, desabilitar WhatsApp
        const hasWhatsApp = !!(pageData && (pageData.whatsappLink || pageData.whatsapp ||
            (pageData.contatos && (pageData.contatos.whatsappLinks?.[0] || pageData.contatos.whatsapp?.[0]))));
        if (result.allowWhatsApp && !hasWhatsApp) {
            result.allowWhatsApp = false;
            if (result.nextAction === 'inject_whatsapp' && !_checkoutFallback) {
                result.nextAction = 'no_action';
            }
            trace.push('context_adjustment: whatsapp_indisponível');
        }

        trace.push(`final_intent: ${result.intent} | action: ${result.nextAction} | checkout: ${result.allowCheckout} | whatsapp: ${result.allowWhatsApp}`);

        return result;

    } catch (err) {
        // try/catch total — nunca quebrar o fluxo do caller
        return {
            intent: 'neutral',
            objective: null,
            sellMode: 'neutral',
            tone: 'helpful',
            allowCheckout: false,
            allowWhatsApp: false,
            nextAction: 'no_action',
            source: 'none',
            reason: `error:${err.message}`,
            confidence: 0,
            trace: [`error:${err.message}`]
        };
    }
}

// ═══════════════════════════════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════════════════════════════

module.exports = {
    resolveConversationIntent,
    _mapIntent,
    _emptyResult,
    BUY_INTENTS,
    SUPPORT_INTENTS,
    NO_CHECKOUT_INTENTS
};
