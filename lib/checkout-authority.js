/**
 * 🔒 V13.3 — CHECKOUT AUTHORITY (AUTORIDADE ÚNICA DE CHECKOUT)
 *
 * Autoridade única e soberana para seleção do checkout definitivo.
 * Consolida a decisão de checkout em um único módulo, eliminando
 * sobreposições entre Force Checkout, Safe Checkout, Fallback,
 * Discovery, Click Discovery e V13 Multi-Checkout.
 *
 * CONTRATO 004 (Checkout):
 * - Responsabilidade: Selecionar o checkout definitivo.
 * - Autoridade: Checkout Authority (este módulo)
 * - Consumidores: Widget, WhatsApp, CRM (via server.js)
 * - Validadores: Safe Checkout (dentro deste módulo), V21
 * - Proibições:
 *   • Fallbacks nunca substituem checkout válido.
 *   • Force Checkout nunca altera decisão comercial.
 *   • Checkout Fallback nunca cria comportamento diferente.
 *
 * HIERARQUIA DE DECISÃO (NUNCA quebrada):
 *   1. Checkout confirmado no DB (tenant escolheu manualmente) — prioridade máxima
 *   2. checkoutLink do pageData (auto-detetado V11.2 / widget)
 *   3. Link Resolver (configuração do tenant / env)
 *   4. V13 Multi-Checkout (upsell/downsell sobre o checkout base)
 *
 * REGRAS:
 * - 100% aditivo — não altera nenhum módulo existente
 * - Protegido por FEATURE_CHECKOUT_AUTHORITY
 * - try/catch total — fallback conservador (retorna sem checkout)
 * - NÃO duplica link se já presente (responsabilidade do caller)
 * - NÃO atua em modo manual/off
 * - NÃO inventa checkout: se não há base, retorna no_checkout
 * - Safe Checkout atua como VALIDADOR (não altera regra de negócio)
 *
 * @version 13.3.0
 * @author Link Mágico Team
 */

'use strict';

const crypto = require('crypto');

// ═══════════════════════════════════════════════════════════════════
// WHITELIST UNIFICADA DE DOMÍNIOS DE CHECKOUT
// ═══════════════════════════════════════════════════════════════════

const CHECKOUT_DOMAINS = [
    'hotmart.com', 'pay.hotmart.com', 'go.hotmart.com',
    'kiwify.com.br', 'pay.kiwify.com.br',
    'eduzz.com', 'checkout.eduzz.com', 'sun.eduzz.com',
    'monetizze.com.br',
    'braip.com', 'ev.braip.com',
    'herospark.com', 'pay.herospark.com',
    'lastlink.com',
    'pagar.me', 'checkout.stripe.com',
    'mpago.la', 'mercadopago.com', 'mercadopago.com.br',
    'pagseguro.uol.com.br',
    'paypal.com',
    'perfectpay.com.br',
    'greenn.com.br',
    'pepper.com.br',
    'iugu', 'asaas', 'yampi', 'cartpanda', 'buypage', 'ticto'
];

// ════════════════════════════════════════════════════════════════════
// PADRÕES DE INTENÇÃO DE COMPRA (UNIFICADOS)
// ═══════════════════════════════════════════════════════════════════

const BUY_INTENT_PATTERNS = [
    'comprar', 'compra', 'quero comprar', 'quero comp',
    'pagar', 'checkout', 'finalizar', 'adquirir', 'assinar',
    'garantir', 'onde compro', 'como compro', 'link de compra',
    'quero esse', 'quero o produto', 'me manda o link',
    'quanto custa', 'qual o preço', 'qual o preco',
    'como faço para comprar', 'quero pagar', 'bora fechar',
    'fechar negocio', 'vou levar', 'quero contratar',
    'link de pagamento', 'pagina de pagamento', 'quero adquirir',
    'quero o link', 'manda o link', 'link do checkout'
];

// Padrões de pós-venda (NÃO forçar checkout — prioridade sobre intenção de compra)
const POST_SALE_PATTERNS = [
    'já comprei', 'ja comprei', 'já adquiri', 'já paguei',
    'não recebi', 'nao recebi', 'meu acesso', 'meu login',
    'já sou aluno', 'ja sou aluno', 'já tenho', 'ja tenho',
    'suporte', 'problema com', 'não funciona', 'reembolso',
    'cancelar', 'cancelamento', 'estorno'
];

/**
 * Detecta se a mensagem é de pós-venda (prioridade máxima — nunca forçar checkout)
 * @param {string} message
 * @returns {boolean}
 */
function _isPostSale(message) {
    if (!message || typeof message !== 'string') return false;
    const msg = message.toLowerCase().trim();
    return POST_SALE_PATTERNS.some(t => msg.includes(t));
}

/**
 * Detecta intenção de compra na mensagem.
 * Retorna false para pós-venda (mesmo que contenha palavras de compra).
 * @param {string} message
 * @returns {boolean}
 */
function _hasBuyIntent(message) {
    if (!message || typeof message !== 'string') return false;
    if (_isPostSale(message)) return false;
    const msg = message.toLowerCase().trim();
    return BUY_INTENT_PATTERNS.some(t => msg.includes(t));
}

/**
 * Valida se URL é de domínio de checkout conhecido e não é interna.
 * @param {string} url
 * @returns {boolean}
 */
function _isValidCheckoutUrl(url) {
    if (!url || typeof url !== 'string') return false;
    if (!url.startsWith('http')) return false;
    try {
        const hostname = new URL(url).hostname.toLowerCase();
        if (hostname === 'localhost' || hostname.startsWith('127.') || hostname.startsWith('192.168.') || hostname.startsWith('10.')) return false;
        return CHECKOUT_DOMAINS.some(d => hostname === d || hostname.endsWith('.' + d));
    } catch (_) {
        return false;
    }
}

/**
 * Gera hash da URL de vendas para chave de isolamento por URL.
 * @param {string} salesUrl
 * @returns {string}
 */
function _hashSalesUrl(salesUrl) {
    if (!salesUrl) return 'default';
    try {
        const parsed = new URL(salesUrl);
        const normalized = (parsed.hostname.replace(/^www\./, '') + parsed.pathname.replace(/\/$/, '')).toLowerCase();
        return crypto.createHash('md5').update(normalized).digest('hex').substring(0, 16);
    } catch (_) {
        return crypto.createHash('md5').update(salesUrl || '').digest('hex').substring(0, 16);
    }
}

// ═══════════════════════════════════════════════════════════════════
// RESULT PADRÃO (sem checkout)
// ═══════════════════════════════════════════════════════════════════

function _emptyResult(reason, decision) {
    return {
        url: null,
        type: null,
        reason: reason || 'none',
        source: 'none',
        valid: false,
        decision: decision || 'no_checkout'
    };
}

/**
 * Resolve o checkout definitivo usando a autoridade única.
 *
 * @param {Object} params
 * @param {string} params.apiKey - API key do tenant
 * @param {string} params.salesUrl - URL de vendas (isolamento por URL)
 * @param {Object} params.pageData - Dados da página (checkoutLink, upsells, downsells, salesMode)
 * @param {string} params.message - Mensagem do usuário (detecção de intenção)
 * @param {string} params.intent - Intenção já classificada (opcional)
 * @param {string} params.mode - Modo: 'auto' | 'manual' | 'off'
 * @param {Object} params.featureFlags - Instância de feature flags
 * @param {Object} params.db - Instância do banco de dados
 * @param {Object} params.tenantConfig - Configuração do tenant
 * @returns {Promise<{
 *   url: string|null,
 *   type: 'primary'|'upsell'|'downsell'|null,
 *   reason: string,
 *   source: string,
 *   valid: boolean,
 *   decision: 'checkout'|'no_checkout'|'bypass'|'invalid'|'error'
 * }>}
 */
async function resolveCheckout(params) {
    params = params || {};
    const {
        apiKey,
        salesUrl,
        pageData = {},
        message = '',
        intent,
        mode = 'auto',
        featureFlags,
        db,
        tenantConfig
    } = params;

    const result = _emptyResult('none', 'no_checkout');

    try {
        // ═══ GUARD 1: Modo não automático → bypass total ═══
        if (mode !== 'auto') {
            return _emptyResult('mode_bypass', 'bypass');
        }

        // ═══ GUARD 2: Feature flag desabilitada → bypass ═══
        const flagEnabled = featureFlags && featureFlags.isEnabled && typeof featureFlags.isEnabled === 'function'
            ? featureFlags.isEnabled('FEATURE_CHECKOUT_AUTHORITY')
            : true;
        if (!flagEnabled) {
            return _emptyResult('feature_disabled', 'bypass');
        }

        // ═══ GUARD 3: Sem apiKey válida → não pode decidir ═══
        if (!apiKey || typeof apiKey !== 'string' || apiKey.length < 5) {
            return _emptyResult('missing_apikey', 'bypass');
        }

        // ═══ PASSO 1: Checkout confirmado no DB (prioridade máxima) ═══
        let checkoutUrl = null;
        let checkoutSource = 'none';

        if (db) {
            try {
                const _cfe = require('./checkout-fallback-engine');
                const dbCheckout = await _cfe.getConfirmedCheckout(db, apiKey, salesUrl);
                if (dbCheckout) {
                    checkoutUrl = dbCheckout;
                    checkoutSource = 'db_confirmed';
                }
            } catch (_) {
                // Silencioso — DB indisponível, tentar próxima fonte
            }
        }

        // ═══ PASSO 2: checkoutLink do pageData (auto-detetado V11.2 / widget) ═══
        if (!checkoutUrl && pageData && pageData.checkoutLink) {
            checkoutUrl = pageData.checkoutLink;
            checkoutSource = 'pageData';
        }

        // ═══ PASSO 3: Link Resolver (config tenant / env) ═══
        if (!checkoutUrl) {
            try {
                const { resolveCheckoutLink } = require('./link-resolver');
                const resolved = resolveCheckoutLink({
                    context: pageData || {},
                    tenantConfig: tenantConfig || {}
                });
                if (resolved) {
                    checkoutUrl = resolved;
                    checkoutSource = 'link_resolver';
                }
            } catch (_) {
                // Silencioso
            }
        }

        // ═══ Se não há checkout base, não inventar (Contrato 004: Fallback não cria checkout) ═══
        if (!checkoutUrl) {
            return _emptyResult('no_checkout_available', 'no_checkout');
        }

        // ═══ PASSO 4: Validar com Safe Checkout (validador — não altera regra de negócio) ═══
        let isValid = _isValidCheckoutUrl(checkoutUrl);
        let validationReason = 'domain_check';

        try {
            const _scr = require('./safe-checkout-resolver');
            const validation = _scr.validateCheckoutForTenant(apiKey, checkoutUrl);
            isValid = validation.valid;
            validationReason = validation.reason;
            if (validation.sanitizedUrl) {
                checkoutUrl = validation.sanitizedUrl;
            }
        } catch (_) {
            // Safe checkout indisponível — usar validação local integrada
        }

        if (!isValid) {
            return {
                url: null,
                type: null,
                reason: `invalid_domain:${validationReason}`,
                source: checkoutSource,
                valid: false,
                decision: 'invalid'
            };
        }

        result.url = checkoutUrl;
        result.valid = true;
        result.source = checkoutSource;

        // ═══ PASSO 5: Aplicar V13 Multi-Checkout (upsell/downsell sobre o base) ═══
        const buyIntent = intent !== undefined ? intent === 'buy' || intent === 'READY_TO_BUY' : _hasBuyIntent(message);
        const salesMode = (pageData && pageData.salesMode) || mode;

        if (buyIntent && salesMode === 'auto') {
            try {
                const _mce = require('./v13-multi-checkout-engine');
                const multiResult = _mce.resolveCheckout({
                    action: 'TRIGGER_CHECKOUT',
                    intent: 'READY_TO_BUY',
                    stage: 'HOT',
                    baseCheckout: checkoutUrl,
                    context: {
                        upsells: Array.isArray(pageData.upsells) ? pageData.upsells : [],
                        downsells: Array.isArray(pageData.downsells) ? pageData.downsells : [],
                        checkoutAlreadySent: false,
                        messageCount: 0
                    }
                });

                if (multiResult && multiResult.url) {
                    result.url = multiResult.url;
                    result.type = multiResult.type || 'primary';
                    result.reason = `v13_${multiResult.reason || 'multi_checkout'}`;
                } else {
                    result.reason = `direct_buy:${checkoutSource}`;
                }
            } catch (_) {
                result.reason = `direct_buy:${checkoutSource}`;
            }
        } else {
            result.reason = `resolved:${checkoutSource}`;
            result.type = 'primary';
        }

        result.decision = 'checkout';
        return result;

    } catch (err) {
        // try/catch total — nunca quebrar o fluxo do caller
        return {
            url: null,
            type: null,
            reason: `error:${err.message}`,
            source: 'none',
            valid: false,
            decision: 'error'
        };
    }
}

// ═══════════════════════════════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════════════════════════════

module.exports = {
    resolveCheckout,
    _isValidCheckoutUrl,
    _hasBuyIntent,
    _isPostSale,
    CHECKOUT_DOMAINS
};
