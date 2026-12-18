/**
 * 🔒 V13.4 — CTA AUTHORITY (AUTORIDADE ÚNICA DE CTA)
 *
 * Autoridade única e soberana para decisão de CTA (Call To Action).
 * Consolida a decisão de CTA em um único módulo, eliminando
 * sobreposições entre CTA Engine, V17.2 Link Resolver, V18.2-CTA,
 * V18.3-CTA, WA-CTA Promoter e V21 CTA Priority Engine.
 *
 * CONTRATO 004 (CTA):
 * - Responsabilidade: Determinar se haverá CTA, qual CTA, momento do CTA.
 * - Autoridade: CTA Authority (este módulo)
 * - Consumidores: Widget, WhatsApp, Link Curto, CRM (via server.js)
 * - Validadores: V21
 * - Proibições:
 *   • Apenas 1 CTA final permitido por resposta.
 *   • Nenhum canal pode sobrescrever outro após decisão final.
 *   • Checkout vem da Checkout Authority (não duplica decisão).
 *
 * HIERARQUIA DE DECISÃO (NUNCA quebrada):
 *   1. checkoutLink → intent buy/price_strong/link_request
 *   2. scheduleLink → intent schedule
 *   3. whatsappLink → intent support/contact/link_broken
 *   4. null → tudo mais (info, explain, price_objection)
 *
 * REGRAS:
 * - 100% aditivo — não altera nenhum módulo existente
 * - Protegido por FEATURE_CTA_AUTHORITY
 * - try/catch total — fallback conservador (retorna sem CTA)
 * - Consome checkoutLink da Checkout Authority (autoridade única de checkout)
 * - NÃO duplica CTA se já presente na resposta (responsabilidade do caller)
 *
 * @version 13.4.0
 * @author Link Mágico Team
 */

'use strict';

const checkoutAuthority = require('./checkout-authority');

/**
 * Resolve o CTA definitivo usando a autoridade única.
 *
 * @param {Object} params
 * @param {string} params.intent - Intenção detectada (V17/V19)
 * @param {string|null} params.checkoutLink - Link de checkout (da Checkout Authority)
 * @param {string|null} params.scheduleLink - Link de agendamento
 * @param {string|null} params.whatsappLink - Link do WhatsApp
 * @param {Object|null} params.existingCta - CTA já decidido por outro módulo
 * @param {string} [params.channel='unknown'] - Canal de origem
 * @param {Object} [params.featureFlags] - Instância de feature flags
 * @returns {{
 *   cta: { text: string, url: string }|null,
 *   source: string,
 *   reason: string,
 *   valid: boolean,
 *   decision: 'cta'|'no_cta'|'bypass'|'error'
 * }}
 */
function resolveCTA(params) {
    params = params || {};
    const {
        intent = 'info',
        checkoutLink = null,
        scheduleLink = null,
        whatsappLink = null,
        existingCta = null,
        channel = 'unknown',
        featureFlags
    } = params;

    const emptyResult = {
        cta: null,
        source: 'none',
        reason: 'none',
        valid: false,
        decision: 'no_cta'
    };

    try {
        // ═══ GUARD 1: Feature flag desabilitada → bypass ═══
        const flagEnabled = featureFlags && featureFlags.isEnabled && typeof featureFlags.isEnabled === 'function'
            ? featureFlags.isEnabled('FEATURE_CTA_AUTHORITY')
            : true;
        if (!flagEnabled) {
            return { ...emptyResult, reason: 'feature_disabled', decision: 'bypass' };
        }

        // ═══ GUARD 2: Sem canal válido → bypass ═══
        if (!channel || typeof channel !== 'string') {
            return { ...emptyResult, reason: 'missing_channel', decision: 'bypass' };
        }

        // ═══ PASSO 1: Resolver via CTA Priority Engine (V21) ═══
        let ctaResult;
        try {
            const { resolveFinalCTA } = require('./channel-safe-routing');
            ctaResult = resolveFinalCTA({
                intent,
                checkoutLink,
                scheduleLink,
                whatsappLink,
                existingCta,
                channel
            });
        } catch (_) {
            // channel-safe-routing indisponível — fallback para decisão local simples
            ctaResult = null;
        }

        if (ctaResult && ctaResult.cta) {
            return {
                cta: ctaResult.cta,
                source: `cta_authority:${ctaResult.source || 'v21'}`,
                reason: ctaResult.reason || `cta_for_${intent}`,
                valid: true,
                decision: 'cta'
            };
        }

        // ═══ PASSO 2: Fallback local simples se channel-safe-routing indisponível ═══
        // Mapeamento direto de intenção para link (hierarquia fixa)
        const buyIntents = ['buy', 'price_strong', 'link_request', 'purchase'];
        const scheduleIntents = ['schedule', 'agendar'];
        const supportIntents = ['support', 'contact', 'link_broken'];

        if (buyIntents.includes(intent) && checkoutLink) {
            return {
                cta: { text: 'Finalizar compra', url: checkoutLink },
                source: 'cta_authority:local_fallback',
                reason: `checkout_priority_for_${intent}`,
                valid: true,
                decision: 'cta'
            };
        }

        if (scheduleIntents.includes(intent) && scheduleLink) {
            return {
                cta: { text: 'Agendar', url: scheduleLink },
                source: 'cta_authority:local_fallback',
                reason: `schedule_priority_for_${intent}`,
                valid: true,
                decision: 'cta'
            };
        }

        if (supportIntents.includes(intent) && whatsappLink) {
            const ctaText = intent === 'link_broken' ? 'Falar no WhatsApp' : 'Falar com a equipe';
            return {
                cta: { text: ctaText, url: whatsappLink },
                source: 'cta_authority:local_fallback',
                reason: `whatsapp_priority_for_${intent}`,
                valid: true,
                decision: 'cta'
            };
        }

        // ═══ Sem CTA para esta intenção ═══
        return {
            cta: null,
            source: 'cta_authority',
            reason: `no_cta_for_${intent}`,
            valid: false,
            decision: 'no_cta'
        };

    } catch (err) {
        // try/catch total — nunca quebrar o fluxo do caller
        return {
            cta: null,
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
    resolveCTA
};
