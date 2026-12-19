/**
 * 🔗 V13.5 — LINK AUTHORITY (AUTORIDADE ÚNICA DE RESOLUÇÃO DE LINKS)
 *
 * Autoridade única e soberana para resolução de links finais (checkout,
 * WhatsApp, redes sociais, landing pages).
 * Consolida a decisão de link em um único módulo, eliminando
 * sobreposições entre Link Resolver, V17 Link Resolver, URL Guard
 * e Orchestrator._resolveLink.
 *
 * CONTRATO 004 (Links):
 * - Responsabilidade: Escolher links finais.
 * - Autoridade: Link Authority (este módulo)
 * - Consumidores: CTA, Checkout, Widget, WhatsApp, CRM (via server.js)
 * - Validadores: Safe Resolver (via URL Guard)
 * - Proibições:
 *   • NÃO decide CTA (responsabilidade da CTA Authority).
 *   • NÃO inventa link: se não há base, retorna null.
 *   • NÃO duplica link se já presente (responsabilidade do caller).
 *
 * HIERARQUIA DE DECISÃO (NUNCA quebrada):
 *   1. checkoutLink do contexto (frontend auto-detectado / Smart Selector)
 *   2. checkoutUrl / checkout_url do contexto da página
 *   3. Configuração do tenant (checkoutUrl / checkout_url / link_checkout)
 *   4. DEFAULT_CHECKOUT_URL do ambiente
 *   5. Fallback inteligente por intenção (checkout > whatsapp > extraídos)
 *   6. null (sem link disponível)
 *
 * REGRAS:
 * - 100% aditivo — não altera nenhum módulo existente
 * - Protegido por FEATURE_LINK_AUTHORITY
 * - try/catch total — fallback conservador (retorna null)
 * - Usa URL Guard para validar URL (anti-corrupção)
 * - NÃO resolve CTA (apenas link)
 *
 * @version 13.5.0
 * @author Link Mágico Team
 */

'use strict';

const urlGuard = require('./utils/url-guard');

// ═══════════════════════════════════════════════════════════════════
// DOMÍNIOS INTERNOS — NUNCA resolver links para estes
// ═══════════════════════════════════════════════════════════════════

const INTERNAL_DOMAINS = [
    'localhost',
    '127.',
    '192.168.',
    '10.',
    'vertical-ai',
    'onrender'
];

/**
 * Verifica se URL aponta para domínio interno (não deve ser resolvido).
 * @param {string} url
 * @returns {boolean}
 */
function _isInternalUrl(url) {
    if (!url || typeof url !== 'string') return true;
    try {
        const hostname = new URL(url).hostname.toLowerCase();
        return INTERNAL_DOMAINS.some(d => hostname === d || hostname.startsWith(d));
    } catch (_) {
        return true;
    }
}

/**
 * Valida URL com URL Guard + proteção contra domínios internos.
 * @param {string} url
 * @returns {string|null} URL válida ou null
 */
function _safeGuardUrl(url) {
    if (_isInternalUrl(url)) return null;
    return urlGuard.guardUrl(url);
}

/**
 * Resolve o link definitivo usando a autoridade única.
 *
 * @param {Object} params
 * @param {string} [params.intent] - Intenção detectada (para fallback inteligente)
 * @param {Object} [params.context] - Contexto da página (checkoutLink, checkoutUrl, checkout_url)
 * @param {Object} [params.tenantConfig] - Configuração do tenant (checkout_url, link_checkout, etc)
 * @param {Object} [params.data] - Dados extras (whatsappLink, contatos, linksExtraidos)
 * @param {Object} [params.featureFlags] - Instância de feature flags
 * @returns {{
 *   url: string|null,
 *   source: string,
 *   reason: string,
 *   valid: boolean,
 *   decision: 'link'|'no_link'|'bypass'|'error'
 * }}
 */
function resolveLink(params = {}) {
    params = params || {};
    const {
        intent,
        context = {},
        tenantConfig = {},
        data = {},
        featureFlags
    } = params;

    const emptyResult = {
        url: null,
        source: 'none',
        reason: 'none',
        valid: false,
        decision: 'no_link'
    };

    try {
        // ═══ GUARD 1: Feature flag desabilitada → bypass ═══
        const flagEnabled = featureFlags && featureFlags.isEnabled && typeof featureFlags.isEnabled === 'function'
            ? featureFlags.isEnabled('FEATURE_LINK_AUTHORITY')
            : true;
        if (!flagEnabled) {
            return { ...emptyResult, reason: 'feature_disabled', decision: 'bypass' };
        }

        // ═══ PASSO 1: checkoutLink do contexto (frontend auto-detectado) — prioridade máxima ═══
        if (context && context.checkoutLink) {
            const valid = _safeGuardUrl(context.checkoutLink);
            if (valid) {
                return {
                    url: valid,
                    source: 'link_authority:frontend',
                    reason: 'frontend_auto_detected',
                    valid: true,
                    decision: 'link'
                };
            }
        }

        // ═══ PASSO 2: checkoutUrl / checkout_url do contexto da página ═══
        if (context && (context.checkoutUrl || context.checkout_url)) {
            const link = context.checkoutUrl || context.checkout_url;
            const valid = _safeGuardUrl(link);
            if (valid) {
                return {
                    url: valid,
                    source: 'link_authority:page_context',
                    reason: 'page_context_checkout_url',
                    valid: true,
                    decision: 'link'
                };
            }
        }

        // ═══ PASSO 3: Configuração do tenant ═══
        const tenantLink =
            (tenantConfig && tenantConfig.checkoutUrl) ||
            (tenantConfig && tenantConfig.checkout_url) ||
            (tenantConfig && tenantConfig.link_checkout) ||
            null;

        if (tenantLink) {
            const valid = _safeGuardUrl(tenantLink);
            if (valid) {
                return {
                    url: valid,
                    source: 'link_authority:tenant_config',
                    reason: 'tenant_config_checkout',
                    valid: true,
                    decision: 'link'
                };
            }
        }

        // ═══ PASSO 4: DEFAULT_CHECKOUT_URL do ambiente ═══
        if (process.env.DEFAULT_CHECKOUT_URL) {
            const valid = _safeGuardUrl(process.env.DEFAULT_CHECKOUT_URL);
            if (valid) {
                return {
                    url: valid,
                    source: 'link_authority:env',
                    reason: 'default_checkout_url_env',
                    valid: true,
                    decision: 'link'
                };
            }
        }

        // ═══ PASSO 5: Fallback inteligente por intenção (checkout > whatsapp > extraídos) ═══
        // Consome checkout da Checkout Authority se disponível
        const checkoutFromContext = (context && context.checkoutLink) || null;
        const whatsappLink =
            (data && data.whatsappLink) ||
            (data && data.contatos && data.contatos.whatsappLinks && data.contatos.whatsappLinks[0]) ||
            (data && data.contatos && data.contatos.whatsapp && data.contatos.whatsapp[0]) ||
            null;

        const buyIntents = ['buy', 'link_request', 'price_strong'];
        const supportIntents = ['support', 'link_broken'];

        if (buyIntents.includes(intent)) {
            if (checkoutFromContext) {
                const valid = _safeGuardUrl(checkoutFromContext);
                if (valid) {
                    return {
                        url: valid,
                        source: 'link_authority:intent_fallback',
                        reason: `checkout_for_${intent}`,
                        valid: true,
                        decision: 'link'
                    };
                }
            }
            if (whatsappLink) {
                const valid = _safeGuardUrl(whatsappLink);
                if (valid) {
                    return {
                        url: valid,
                        source: 'link_authority:intent_fallback',
                        reason: `whatsapp_fallback_for_${intent}`,
                        valid: true,
                        decision: 'link'
                    };
                }
            }
        }

        if (supportIntents.includes(intent) && whatsappLink) {
            const valid = _safeGuardUrl(whatsappLink);
            if (valid) {
                return {
                    url: valid,
                    source: 'link_authority:intent_fallback',
                    reason: `whatsapp_for_${intent}`,
                    valid: true,
                    decision: 'link'
                };
            }
        }

        // ═══ PASSO 6: Último recurso — links extraídos (apenas se válidos) ═══
        if (data && Array.isArray(data.linksExtraidos)) {
            for (const link of data.linksExtraidos) {
                const valid = _safeGuardUrl(link);
                if (valid) {
                    return {
                        url: valid,
                        source: 'link_authority:extracted',
                        reason: 'extracted_link',
                        valid: true,
                        decision: 'link'
                    };
                }
            }
        }

        // ═══ Sem link disponível ═══
        return {
            url: null,
            source: 'link_authority',
            reason: 'no_link_available',
            valid: false,
            decision: 'no_link'
        };

    } catch (err) {
        // try/catch total — nunca quebrar o fluxo do caller
        return {
            url: null,
            source: 'none',
            reason: `error:${err.message}`,
            valid: false,
            decision: 'error'
        };
    }
}

// ═══════════════════════════════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════════════════════════════

module.exports = {
    resolveLink
};
