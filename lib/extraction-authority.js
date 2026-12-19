/**
 * 📄 V18.7 — EXTRACTION AUTHORITY (AUTORIDADE ÚNICA DE EXTRAÇÃO / pageData)
 *
 * Autoridade única e soberana para construção, consolidação e validação de
 * pageData (dados extraídos da página do cliente). Consolida a extração em um
 * único módulo, eliminando sobreposições entre Crawler, Deep Context, V11,
 * V18 Extraction Guard e Fallback.
 *
 * CONTRATO 006 (Extração):
 * - Responsabilidade: Construir pageData (título, texto limpo, links, checkout,
 *   WhatsApp, contatos, preço, FAQ, meta).
 * - Autoridade: Extraction Authority (este módulo)
 * - Consumidores: V17, Knowledge, CRM
 * - Validadores: Extraction Guard (V18), V21
 * - Proibições:
 *   • NÃO decide checkout/CTA/link (responsabilidades das respectivas autoridades).
 *   • NÃO sobrescreve dados existentes (apenas enriquece/consolida).
 *   • NÃO cria dependências circulares com V13/V15/V16/V17.
 *
 * HIERARQUIA DE CONSOLIDAÇÃO (quando múltiplas fontes disponíveis):
 *   1. V18 Extraction Guard — qualidade + fallback controlado
 *   2. V11.2 Content Extractor — extração base de HTML
 *   3. Domain Crawler — links e meta da página
 *   4. Dados brutos do widget/frontend — fonte primária
 *
 * CAMPOS DO pageData (fonte única de verdade):
 *   - url, title, description, cleanText, textLength
 *   - checkoutLink, checkoutSource, checkoutUrl
 *   - whatsappLink, whatsapp
 *   - contatos (telefone, email, whatsapp, whatsappLinks)
 *   - price_detected, price
 *   - faq, faqCount
 *   - linksExtraidos, linksDiscovered
 *   - method, source, confidence
 *   - _extractionGuard (metadados de qualidade)
 *
 * STATUS DE EXTRAÇÃO:
 *   - ok: confiança alta, dados completos
 *   - partial: confiança média, dados incompletos
 *   - partial_critical: tem texto mas sem checkout (links podem existir)
 *   - failed: confiança baixa, extração falhou
 *
 * REGRAS:
 * - 100% aditivo — não altera nenhum módulo existente
 * - Protegido por FEATURE_EXTRACTION_AUTHORITY
 * - try/catch total — fallback conservador (retorna pageData inalterado)
 * - Não sobrescreve campos existentes do pageData (apenas preenche lacunas)
 * - Isolamento por tenant (apiKey/url)
 * - V18.5 fallback só ativa com FEATURE_V18_FALLBACK
 *
 * @version 18.7.0
 * @author Link Mágico Team
 */

'use strict';

// ════════════════════════════════════════════════════════════════════
// PADRÕES DE DETECÇÃO (checkout, WhatsApp, redes sociais)
// ════════════════════════════════════════════════════════════════════

const CHECKOUT_PATTERNS = [
    /pay\.hotmart\.com/i,
    /pay\.kiwify\.com\.br/i,
    /checkout\.eduzz\.com/i,
    /ev\.braip\.com/i,
    /paypal\.com\/checkout/i,
    /mercadopago\.com\.br\/checkout/i,
    /checkout\//i,
    /pagamento/i,
    /finalizar.*compra/i
];

const WHATSAPP_PATTERNS = [
    /wa\.me/i,
    /whatsapp\.com/i,
    /wapp/i
];

const SOCIAL_PATTERNS = [
    /instagram\.com/i,
    /facebook\.com/i,
    /tiktok\.com/i,
    /youtube\.com/i,
    /linkedin\.com/i,
    /twitter\.com/i
];

/**
 * Classifica links brutos em categorias (checkout, whatsapp, social, other).
 * @param {string[]} links
 * @returns {{ checkout: string[], whatsapp: string[], social: string[], other: string[] }}
 */
function _classifyLinks(links = []) {
    const result = { checkout: [], whatsapp: [], social: [], other: [] };
    for (const link of links) {
        if (!link || typeof link !== 'string') continue;
        if (CHECKOUT_PATTERNS.some(p => p.test(link))) {
            result.checkout.push(link);
        } else if (WHATSAPP_PATTERNS.some(p => p.test(link))) {
            result.whatsapp.push(link);
        } else if (SOCIAL_PATTERNS.some(p => p.test(link))) {
            result.social.push(link);
        } else {
            result.other.push(link);
        }
    }
    return result;
}

/**
 * Extrai links de checkout do pageData (de qualquer campo).
 * @param {Object} pageData
 * @returns {string[]}
 */
function _extractCheckoutLinks(pageData = {}) {
    const links = [];
    const fields = [
        pageData.checkoutLink,
        pageData.checkoutUrl,
        pageData.checkout_url,
        pageData.baseCheckout
    ];
    for (const f of fields) {
        if (f && typeof f === 'string' && !links.includes(f)) links.push(f);
    }
    if (Array.isArray(pageData.linksExtraidos)) {
        for (const l of pageData.linksExtraidos) {
            if (CHECKOUT_PATTERNS.some(p => p.test(l)) && !links.includes(l)) links.push(l);
        }
    }
    return links;
}

/**
 * Extrai links de WhatsApp do pageData (de qualquer campo).
 * @param {Object} pageData
 * @returns {string[]}
 */
function _extractWhatsappLinks(pageData = {}) {
    const links = [];
    const fields = [
        pageData.whatsappLink,
        pageData.whatsapp,
        pageData.contatos?.whatsapp,
        pageData.contatos?.whatsappLinks?.[0]
    ];
    for (const f of fields) {
        if (f && typeof f === 'string' && !links.includes(f)) links.push(f);
    }
    if (Array.isArray(pageData.contatos?.whatsappLinks)) {
        for (const l of pageData.contatos.whatsappLinks) {
            if (WHATSAPP_PATTERNS.some(p => p.test(l)) && !links.includes(l)) links.push(l);
        }
    }
    return links;
}

/**
 * Avalia a qualidade da extração e retorna status + confidence (V18.1).
 * @param {Object} pageData
 * @returns {{ status: string, confidence: number, signals: Object }}
 */
function _evaluateExtractionStatus(pageData) {
    if (!pageData) return { status: 'failed', confidence: 0, signals: {} };

    const signals = {
        hasTitle: !!(pageData.title && pageData.title.length > 5),
        hasDescription: !!(pageData.description && pageData.description.length > 20),
        hasCleanText: !!(pageData.cleanText && pageData.cleanText.length > 100),
        hasCheckout: !!pageData.checkoutLink,
        hasWhatsApp: !!(pageData.whatsappLink || pageData.contatos?.whatsappLinks?.length > 0 || pageData.contatos?.whatsapp?.length > 0),
        hasPrice: !!(pageData.price_detected && pageData.price_detected.length > 0),
        hasFaq: !!(pageData.faq && pageData.faq.length > 0),
        hasContatos: !!(pageData.contatos && (
            (pageData.contatos.telefone && pageData.contatos.telefone.length > 0) ||
            (pageData.contatos.email && pageData.contatos.email.length > 0) ||
            (pageData.contatos.whatsapp && pageData.contatos.whatsapp.length > 0) ||
            (pageData.contatos.whatsappLinks && pageData.contatos.whatsappLinks.length > 0)
        )),
        textLength: (pageData.cleanText || '').length,
        method: pageData.method || 'unknown',
        checkoutSource: pageData.checkoutSource || null
    };

    let confidence = 0;
    if (signals.textLength > 2000) confidence += 40;
    else if (signals.textLength > 500) confidence += 30;
    else if (signals.textLength > 100) confidence += 15;

    if (signals.hasTitle) confidence += 8;
    if (signals.hasDescription) confidence += 7;
    if (signals.hasCheckout) confidence += 20;
    if (signals.hasWhatsApp) confidence += 10;
    if (signals.hasPrice) confidence += 5;
    if (signals.hasFaq) confidence += 5;
    if (signals.hasContatos) confidence += 5;

    // Penalizar quando checkout veio de auto-checkout (não da extração real)
    if (signals.hasCheckout && signals.checkoutSource && signals.checkoutSource !== 'heuristic-v93') {
        confidence -= 15;
        signals._autoCheckoutPenalty = true;
    }

    confidence = Math.max(0, Math.min(100, confidence));

    let status = 'ok';
    if (confidence < 20) status = 'failed';
    else if (confidence < 50) status = 'partial';
    if (status === 'ok' && !signals.hasCheckout && signals.textLength > 100) {
        status = 'partial_critical';
    }

    return { status, confidence, signals };
}

/**
 * Cria validatedData com flag isReliable (V18.2).
 * @param {Object} pageData
 * @param {Object} extractionMeta
 * @returns {Object}
 */
function _buildValidatedData(pageData, extractionMeta) {
    return {
        checkout: pageData?.checkoutLink || null,
        checkoutSource: pageData?.checkoutSource || null,
        whatsapp: pageData?.whatsappLink || null,
        contatos: pageData?.contatos || {},
        source: 'extracted',
        isReliable: extractionMeta.status === 'ok',
        extractionStatus: extractionMeta.status,
        confidence: extractionMeta.confidence
    };
}

/**
 * Resultado vazio/padrão (sem extração).
 * @param {string} reason
 * @returns {Object}
 */
function _emptyResult(reason, source) {
    return {
        pageData: {},
        validatedData: {
            checkout: null,
            checkoutSource: null,
            whatsapp: null,
            contatos: {},
            source: source || 'none',
            isReliable: false,
            extractionStatus: 'failed',
            confidence: 0
        },
        extractionMeta: {
            status: 'failed',
            confidence: 0,
            signals: {}
        },
        classifiedLinks: { checkout: [], whatsapp: [], social: [], other: [] },
        source: source || 'none',
        reason: reason || 'none',
        confidence: 0,
        trace: []
    };
}

/**
 * Resolve e consolida pageData usando a autoridade única de extração.
 *
 * @param {Object} params
 * @param {Object} [params.pageData] - Dados brutos extraídos (frontend/V11/crawler)
 * @param {string} [params.url] - URL da página (para cache de falha)
 * @param {string} [params.apiKey] - API key do tenant (isolamento)
 * @param {string} [params.method] - Método de extração usado
 * @param {boolean} [params.enableFallback] - Ativa V18.5 fallback inteligente
 * @param {Object} [params.featureFlags] - Instância de feature flags
 * @param {Object} [params.modules] - Módulos existentes para consulta (v18Guard, contentExtractor, crawler)
 * @returns {{
 *   pageData: Object,
 *   validatedData: Object,
 *   extractionMeta: Object,
 *   classifiedLinks: Object,
 *   source: string,
 *   reason: string,
 *   confidence: number,
 *   trace: string[]
 * }}
 */
function resolveExtraction(params = {}) {
    params = params || {};
    const {
        pageData = {},
        url,
        apiKey,
        method,
        enableFallback = false,
        featureFlags,
        modules = {}
    } = params;

    const trace = [];
    const result = _emptyResult('none', 'none');

    try {
        // ═══ GUARD 1: Feature flag desabilitada → bypass ═══
        const flagEnabled = featureFlags && featureFlags.isEnabled && typeof featureFlags.isEnabled === 'function'
            ? featureFlags.isEnabled('FEATURE_EXTRACTION_AUTHORITY')
            : true;
        if (!flagEnabled) {
            return {
                ...result,
                pageData: pageData || {},
                reason: 'feature_disabled',
                source: 'none',
                pageData: pageData || {}
            };
        }

        // ═══ GUARD 2: Sem pageData e sem URL → nada para extrair ═══
        if (!pageData || Object.keys(pageData).length === 0) {
            if (!url) {
                return { ...result, reason: 'no_input', source: 'none' };
            }
            // Só URL, sem dados — extração falhou por falta de conteúdo
            return {
                ...result,
                pageData: { url },
                reason: 'no_content',
                source: 'none'
            };
        }

        trace.push(`received_pageData: keys=${Object.keys(pageData).join(',')}`);

        // ═══ PASSO 1: Consultar V18 Extraction Guard (prioridade máxima) ═══
        let extractionMeta = null;
        let validatedData = null;
        let classifiedLinks = null;

        if (modules.v18Guard && typeof modules.v18Guard.guardPageData === 'function') {
            try {
                const guarded = modules.v18Guard.guardPageData(
                    { ...pageData },
                    { enableFallback, context: { apiKey, url, method } }
                );
                if (guarded && guarded._extractionGuard) {
                    const g = guarded._extractionGuard;
                    extractionMeta = {
                        status: g.status,
                        confidence: g.confidence,
                        signals: g.signals
                    };
                    validatedData = g.validatedData;
                    classifiedLinks = g.discoveredLinks || { checkout: [], whatsapp: [], social: [], other: [] };
                    trace.push(`v18_guard: status=${g.status} conf=${g.confidence} reliable=${g.isReliable}`);
                }
            } catch (_) {
                // Silencioso — V18 indisponível, continuar com dados brutos
            }
        }

        // ═══ PASSO 2: Se V18 não disponível, avaliar com lógica local (V18.1) ═══
        if (!extractionMeta) {
            extractionMeta = _evaluateExtractionStatus(pageData);
            validatedData = _buildValidatedData(pageData, extractionMeta);
            classifiedLinks = _classifyLinks(
                pageData.linksExtraidos || pageData.linksDiscovered || []
            );
            trace.push(`local_eval: status=${extractionMeta.status} conf=${extractionMeta.confidence}`);
        }

        // ═══ PASSO 3: Consolidar pageData — preencher lacunas sem sobrescrever ═══
        const consolidated = { ...pageData };

        // Garantir campos básicos
        if (!consolidated.url && url) consolidated.url = url;
        if (!consolidated.method && method) consolidated.method = method;
        if (!consolidated.source) consolidated.source = 'extraction-authority';

        // Preencher checkoutLink se ausente mas temos links classificados
        if (!consolidated.checkoutLink && classifiedLinks.checkout.length > 0) {
            consolidated.checkoutLink = classifiedLinks.checkout[0];
            consolidated.checkoutSource = consolidated.checkoutSource || 'extraction-authority';
            trace.push(`consolidation: checkout_link_from_classification=${consolidated.checkoutLink.substring(0, 60)}`);
        }

        // Preencher whatsappLink se ausente mas temos links classificados
        if (!consolidated.whatsappLink && classifiedLinks.whatsapp.length > 0) {
            consolidated.whatsappLink = classifiedLinks.whatsapp[0];
            trace.push(`consolidation: whatsapp_link_from_classification=${consolidated.whatsappLink.substring(0, 60)}`);
        }

        // ═══ PASSO 4: Aplicar V18.5 fallback se habilitado ═══
        let fallbackApplied = false;
        if (enableFallback && modules.v18Guard && typeof modules.v18Guard.applyIntelligentFallback === 'function') {
            try {
                const fb = modules.v18Guard.applyIntelligentFallback(
                    consolidated,
                    validatedData,
                    classifiedLinks,
                    extractionMeta
                );
                if (fb && fb.fallbackData) {
                    if (fb.fallbackData.checkout && !consolidated.checkoutLink) {
                        consolidated.checkoutLink = fb.fallbackData.checkout;
                        consolidated.checkoutSource = 'v18-fallback';
                        fallbackApplied = true;
                        trace.push('fallback: checkout_applied');
                    }
                    if (fb.fallbackData.whatsapp && !consolidated.whatsappLink) {
                        consolidated.whatsappLink = fb.fallbackData.whatsapp;
                        fallbackApplied = true;
                        trace.push('fallback: whatsapp_applied');
                    }
                }
            } catch (_) {
                // Silencioso
            }
        }

        // ═══ PASSO 5: Montar resultado final ═══
        result.pageData = consolidated;
        result.validatedData = validatedData || _buildValidatedData(consolidated, extractionMeta);
        result.extractionMeta = extractionMeta;
        result.classifiedLinks = classifiedLinks || { checkout: [], whatsapp: [], social: [], other: [] };
        result.source = modules.v18Guard ? 'v18_guard' : 'local_authority';
        result.reason = extractionMeta.status;
        result.confidence = extractionMeta.confidence;
        result.trace = trace;

        trace.push(`final: status=${extractionMeta.status} conf=${extractionMeta.confidence} checkout=${!!consolidated.checkoutLink} whatsapp=${!!consolidated.whatsappLink} fallback=${fallbackApplied}`);

        return result;

    } catch (err) {
        // try/catch total — nunca quebrar o fluxo do caller
        return {
            pageData: pageData || {},
            validatedData: {
                checkout: null,
                checkoutSource: null,
                whatsapp: null,
                contatos: {},
                source: 'none',
                isReliable: false,
                extractionStatus: 'failed',
                confidence: 0
            },
            extractionMeta: { status: 'failed', confidence: 0, signals: {} },
            classifiedLinks: { checkout: [], whatsapp: [], social: [], other: [] },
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
    resolveExtraction,
    _classifyLinks,
    _extractCheckoutLinks,
    _extractWhatsappLinks,
    _evaluateExtractionStatus,
    _buildValidatedData,
    _emptyResult,
    CHECKOUT_PATTERNS,
    WHATSAPP_PATTERNS,
    SOCIAL_PATTERNS
};
