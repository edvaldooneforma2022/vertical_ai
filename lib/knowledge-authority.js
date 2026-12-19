/**
 * 🧠 KNOWLEDGE AUTHORITY — Autoridade Única para Contexto de Conhecimento
 * 
 * PRINCÍPIO: O contexto de conhecimento é construído a partir de FONTE REAL
 * (pageData extraído e validado), NUNCA inventado, e tem limite determinístico.
 * 
 * A autoridade CONSOLIDA:
 *   - knowledge-builder.js (buildKnowledge / formatKnowledgeContext)
 *   - extraction-authority.js (pageData validado — fonte primária)
 *   - Knowledge Guard (validação de consistência / limites)
 * 
 * CONSOME (não recria):
 *   - Crawler / Deep Context / V11 / V18 (via pageData)
 * 
 * GUARDAS (da autoridade):
 *   - pageData/pages vazios → contexto vazio (não inventa)
 *   - limite de caracteres (default 20000) para não estourar token
 *   - nunca altera pageData (somente consome)
 *   - fonte primária = conteúdo real; proíbe usar URL como link de compra
 * 
 * NUNCA:
 *   - Cria conhecimento paralelo / sobrescreve pageData
 *   - Inventa informação ausente
 *   - Altera decisão de resposta (apenas fornece contexto)
 * 
 * @version 1.0.0 (Fase 3.4 - Matriz de Autoridade, prioritário ★★★★☆)
 */

'use strict';

// ═══════════════════════════════════════════════════════════════════
// CONSTANTES
// ═══════════════════════════════════════════════════════════════════

const DEFAULT_MAX_CHARS = 20000;
const MIN_KNOWLEDGE_CHARS = 200; // abaixo disso, não injeta (evita ruído)

// ═══════════════════════════════════════════════════════════════════
// RESULTADO PADRÃO (vazio)
// ═══════════════════════════════════════════════════════════════════

function _emptyResult(reason) {
    return {
        context: '',
        knowledge: '',
        format: '',
        pageCount: 0,
        chars: 0,
        reason: reason || 'none',
        trace: [],
        confidence: 0,
        featureFlagEnabled: false
    };
}

// ═══════════════════════════════════════════════════════════════════
// EXTRAI PÁGINAS DE pageData (fonte primária)
// ═══════════════════════════════════════════════════════════════════

function _extractPagesFromPageData(pageData) {
    const pages = [];
    try {
        if (!pageData || typeof pageData !== 'object') return pages;

        // Formato canônico: pageData.pages = [{url, title, text}]
        if (Array.isArray(pageData.pages)) {
            for (const p of pageData.pages) {
                if (p && typeof p === 'object' && (p.text || '').trim().length > 0) pages.push(p);
            }
        }
        // Formato único: pageData com text/title (só se houver texto)
        if (pages.length === 0 && (pageData.text || '').trim().length > 0) {
            pages.push({
                url: pageData.url || pageData.salesUrl || null,
                title: pageData.title || 'Página principal',
                text: pageData.text
            });
        }
    } catch (_e) {
        // isola
    }
    return pages;
}

// ═══════════════════════════════════════════════════════════════════
// RESOLUÇÃO DO CONTEXTO DE CONHECIMENTO (autoridade única)
// ═══════════════════════════════════════════════════════════════════

/**
 * Resolve o contexto de conhecimento para injeção no prompt da IA.
 * 
 * @param {Object} params
 * @param {Object} [params.pageData] - pageData validado (Extraction Authority)
 * @param {Array} [params.extractedPages] - Páginas extraídas alternativas
 * @param {number} [params.maxChars] - Limite de caracteres (default 20000)
 * @param {string} [params.apiKey] - Tenant (isolamento/log)
 * @param {string} [params.conversationId] - Conversa (log)
 * @param {boolean} [params.featureFlagEnabled] - Se FEATURE_KNOWLEDGE_AUTHORITY ativa
 * @returns {Object} { context, knowledge, format, pageCount, chars, reason, trace, confidence, featureFlagEnabled }
 */
function resolveKnowledgeContext({
    pageData = null,
    extractedPages = null,
    maxChars = DEFAULT_MAX_CHARS,
    apiKey = null,
    conversationId = null,
    featureFlagEnabled = false
} = {}) {
    const trace = [];

    try {
        // ─── Guarda 1: limites de entrada inválidos → vazio
        if (typeof maxChars !== 'number' || !isFinite(maxChars) || maxChars <= 0) {
            trace.push('invalid_max_chars');
            return _emptyResult('invalid_max_chars');
        }

        // ─── Guarda 2: flag desabilitada → delega ao builder legado (compatibilidade)
        if (!featureFlagEnabled) {
            const _kb = require('./knowledge-builder');
            if (typeof _kb.buildKnowledge !== 'function') {
                trace.push('builder_unavailable');
                return _emptyResult('builder_unavailable');
            }
            const _pages = Array.isArray(extractedPages) && extractedPages.length > 0
                ? extractedPages.filter((p) => p && typeof p === 'object' && (p.text || '').trim().length > 0)
                : _extractPagesFromPageData(pageData);
            if (!_pages || _pages.length === 0) {
                trace.push('no_pages');
                return _emptyResult('no_pages');
            }
            const _knowledge = _kb.buildKnowledge(_pages, maxChars);
            const _format = typeof _kb.formatKnowledgeContext === 'function'
                ? _kb.formatKnowledgeContext(_knowledge)
                : _knowledge;
            trace.push('delegated_to_builder');
            return {
                context: _format || _knowledge || '',
                knowledge: _knowledge || '',
                format: _format || _knowledge || '',
                pageCount: _pages.length,
                chars: (_knowledge || '').length,
                reason: 'legacy_builder',
                trace,
                confidence: _knowledge ? 60 : 0,
                featureFlagEnabled: false
            };
        }

        // ─── Guarda 3: fonte de páginas
        let pages = null;
        if (Array.isArray(extractedPages) && extractedPages.length > 0) {
            pages = extractedPages;
            trace.push('source_extracted_pages');
        } else {
            pages = _extractPagesFromPageData(pageData);
            trace.push(`source_page_data pages=${pages.length}`);
        }

        // ─── Guarda 4: sem páginas → não inventa
        if (!pages || pages.length === 0) {
            trace.push('no_pages');
            return _emptyResult('no_pages');
        }

        // ─── Constrói conhecimento via builder existente
        const _kb = require('./knowledge-builder');
        if (typeof _kb.buildKnowledge !== 'function') {
            trace.push('builder_unavailable');
            return _emptyResult('builder_unavailable');
        }

        let _knowledge = _kb.buildKnowledge(pages, maxChars);
        if (!_knowledge || typeof _knowledge !== 'string' || _knowledge.trim().length === 0) {
            trace.push('empty_knowledge');
            return _emptyResult('empty_knowledge');
        }

        let _chars = _knowledge.length;

        // ─── Guarda 5: limite de tamanho (defensivo)
        if (_chars > maxChars) {
            _knowledge = _knowledge.substring(0, maxChars);
            _chars = _knowledge.length;
            trace.push('truncated_to_max_chars');
        }

        // ─── Guarda 6: ruído excessivo → não injeta
        if (_chars < MIN_KNOWLEDGE_CHARS) {
            trace.push('below_noise_threshold');
            return {
                ..._emptyResult('below_noise_threshold'),
                knowledge: _knowledge,
                pageCount: pages.length,
                chars: _chars,
                trace,
                featureFlagEnabled: true
            };
        }

        // ─── Formata para prompt
        const _format = typeof _kb.formatKnowledgeContext === 'function'
            ? _kb.formatKnowledgeContext(_knowledge)
            : _knowledge;

        trace.push('knowledge_built');

        return {
            context: _format || _knowledge,
            knowledge: _knowledge,
            format: _format || _knowledge,
            pageCount: pages.length,
            chars: _chars,
            reason: 'ok',
            trace,
            confidence: _chars >= 2000 ? 90 : 70,
            featureFlagEnabled: true
        };
    } catch (_err) {
        // ─── Fallback total: nunca romper o fluxo, nunca inventar
        try {
            const _kb = require('./knowledge-builder');
            if (typeof _kb.buildKnowledge === 'function') {
                const _pages = Array.isArray(extractedPages) && extractedPages.length > 0
                    ? extractedPages
                    : _extractPagesFromPageData(pageData);
                const _knowledge = _kb.buildKnowledge(_pages, maxChars);
                if (_knowledge && _knowledge.trim().length > 0) {
                    return {
                        context: _knowledge,
                        knowledge: _knowledge,
                        format: _knowledge,
                        pageCount: _pages.length,
                        chars: _knowledge.length,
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

// ═══════════════════════════════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════════════════════════════

module.exports = {
    resolveKnowledgeContext,
    DEFAULT_MAX_CHARS,
    MIN_KNOWLEDGE_CHARS
};