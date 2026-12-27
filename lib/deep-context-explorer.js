/**
 * 🌐 V14.3 DEEP CONTEXT EXPLORER
 * 
 * Eleva o sistema de extração de "página" para "ecossistema completo".
 * Explora links internos do mesmo domínio (até 3 níveis, max 5-10 páginas),
 * consolida FAQ, contatos, checkout e conteúdo de múltiplas fontes.
 * 
 * REGRAS:
 * - 100% aditivo — NÃO quebra pipeline atual
 * - try/catch em TUDO — fallback para modo atual
 * - Feature flag: FEATURE_DEEP_CONTEXT_EXPLORER
 * - Performance controlada: timeout global + limite de páginas
 * - Output unificado com confidenceScore
 * 
 * @version 14.3.0
 * @author Link Mágico Team
 */

'use strict';

const cheerio = require('cheerio');
const {
    validatePublicHttpUrlSyntax,
    safeFetchPublicUrl,
    sanitizeLogUrl,
    getExtractionSecurityState
} = require('./utils/ssrf-guard');

// ===== CONFIGURAÇÃO =====
const DEFAULTS = {
    maxPages: 5,
    maxDepth: 3,
    timeoutPerPage: 8000,    // 8s por página
    globalTimeout: 45000,    // 45s total
    sameDomainOnly: true,
    userAgent: 'Mozilla/5.0 (compatible; LinkMagicoBot/14.3; Deep Context Explorer)'
};

// ===== CLASSIFICAÇÃO DE LINKS =====
const LINK_PATTERNS = {
    checkout: [
        /checkout/i, /comprar/i, /buy/i, /pagar/i, /pagamento/i,
        /hotmart\.com/i, /kiwify\.com/i, /eduzz\.com/i, /monetizze\.com/i,
        /braip\.com/i, /perfectpay\.com/i, /herospark\.com/i,
        /stripe\.com/i, /paypal\.com/i, /mercadopago/i, /pagseguro/i
    ],
    suporte: [
        /wa\.me/i, /whatsapp/i, /api\.whatsapp/i,
        /suporte/i, /support/i, /contato/i, /contact/i,
        /ajuda/i, /help/i, /atendimento/i,
        /telegram\.me/i, /t\.me/i
    ],
    conteudo: [
        /sobre/i, /about/i, /depoimento/i, /testimonial/i,
        /resultado/i, /result/i, /faq/i, /duvida/i, /perguntas/i,
        /blog/i, /artigo/i, /article/i, /como-funciona/i
    ]
};

/**
 * Classifica um link por seu provável propósito
 * @param {string} href - URL do link
 * @param {string} anchorText - Texto âncora do link
 * @returns {string} 'checkout' | 'suporte' | 'conteudo' | 'outro'
 */
function classifyLink(href, anchorText = '') {
    try {
        const combined = `${href} ${anchorText}`.toLowerCase();
        for (const [type, patterns] of Object.entries(LINK_PATTERNS)) {
            for (const pattern of patterns) {
                if (pattern.test(combined)) return type;
            }
        }
        return 'conteudo'; // Default: considerar como conteúdo
    } catch (_) {
        return 'outro';
    }
}

/**
 * Extrai FAQ de uma página usando seletores comuns
 * @param {CheerioAPI} $ - Instância do Cheerio
 * @returns {Array<{question: string, answer: string}>}
 */
function extractFAQFromPage($) {
    const faqItems = [];
    try {
        const faqSelectors = [
            { container: '.elementor-toggle-item', title: '.elementor-toggle-title', content: '.elementor-tab-content' },
            { container: '.elementor-accordion-item', title: '.elementor-accordion-title', content: '.elementor-accordion-content' },
            { container: 'details', title: 'summary', content: 'p' },
            { container: '.faq-item', title: '.faq-question, .question, h3, h4', content: '.faq-answer, .answer, p' },
            { container: '.accordion-item', title: '.accordion-header, .accordion-button', content: '.accordion-body, .accordion-collapse' },
            { container: '[itemtype*="Question"]', title: '[itemprop="name"]', content: '[itemprop="acceptedAnswer"], [itemprop="text"]' },
        ];

        for (const sel of faqSelectors) {
            $(sel.container).each((_, el) => {
                try {
                    const q = $(el).find(sel.title).first().text().trim();
                    const a = $(el).find(sel.content).first().text().trim();
                    if (q && q.length > 5 && q.length < 500) {
                        faqItems.push({ question: q, answer: (a || '').substring(0, 1000) });
                    }
                } catch (_) {}
            });
            if (faqItems.length > 0) break;
        }

        // Fallback: perguntas em texto
        if (faqItems.length === 0) {
            const faqSectionSelectors = [
                '[class*="faq"]', '[class*="duvida"]', '[class*="pergunta"]',
                '[id*="faq"]', '[id*="duvida"]', '[id*="pergunta"]'
            ];
            for (const selector of faqSectionSelectors) {
                $(selector).find('h3, h4, h5, strong, .title, dt').each((_, el) => {
                    try {
                        const text = $(el).text().trim();
                        if (text.endsWith('?') && text.length > 10 && text.length < 500) {
                            faqItems.push({ question: text, answer: '' });
                        }
                    } catch (_) {}
                });
                if (faqItems.length > 0) break;
            }
        }
    } catch (e) {
        console.warn('[DEEP-CONTEXT] ⚠️ Erro ao extrair FAQ:', e.message);
    }
    return faqItems;
}

function filterValidPublicHttpUrl(rawUrl, baseUrl = null) {
    try {
        if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
        let candidate = rawUrl.trim();
        if (baseUrl && !/^https?:\/\//i.test(candidate)) {
            candidate = new URL(candidate, baseUrl).toString();
        }
        const syntax = validatePublicHttpUrlSyntax(candidate);
        return syntax.valid ? syntax.normalizedUrl : null;
    } catch (_) {
        return null;
    }
}

/**
 * Extrai WhatsApp links de uma página
 * @param {CheerioAPI} $ - Instância do Cheerio
 * @param {string} [baseUrl=null] - URL base para validação/resolução
 * @returns {{numbers: string[], links: string[]}}
 */
function extractWhatsAppFromPage($, baseUrl = null) {
    const numbers = [];
    const links = [];
    try {
        $('a[href]').each((_, el) => {
            try {
                const rawHref = ($(el).attr('href') || '').trim();
                if (rawHref.includes('wa.me') || rawHref.includes('whatsapp') || rawHref.includes('api.whatsapp')) {
                    const validHref = filterValidPublicHttpUrl(rawHref, baseUrl);
                    if (validHref) {
                        if (!links.includes(validHref)) links.push(validHref);
                        const numMatch = validHref.match(/\d{10,13}/);
                        if (numMatch) {
                            const num = numMatch[0];
                            if (!numbers.includes(num)) numbers.push(num);
                        }
                    }
                }
            } catch (_) {}
        });

        // Buscar em onclick e data attributes
        $('[onclick*="whatsapp"], [onclick*="wa.me"], [data-url*="whatsapp"], [data-url*="wa.me"], [data-href*="whatsapp"]').each((_, el) => {
            try {
                const val = $(el).attr('onclick') || $(el).attr('data-url') || $(el).attr('data-href') || '';
                const urlMatch = val.match(/(https?:\/\/[^\s'"]+whatsapp[^\s'"]*|https?:\/\/wa\.me\/[^\s'"]+)/i);
                if (urlMatch) {
                    const validHref = filterValidPublicHttpUrl(urlMatch[1], baseUrl);
                    if (validHref && !links.includes(validHref)) {
                        links.push(validHref);
                        const numMatch = validHref.match(/\d{10,13}/);
                        if (numMatch && !numbers.includes(numMatch[0])) numbers.push(numMatch[0]);
                    }
                }
            } catch (_) {}
        });
    } catch (e) {
        console.warn('[DEEP-CONTEXT] ⚠️ Erro ao extrair WhatsApp:', e.message);
    }
    return { numbers, links };
}

/**
 * Extrai checkout links de uma página
 * @param {CheerioAPI} $ - Instância do Cheerio
 * @param {string} [baseUrl=null] - URL base para validação/resolução
 * @returns {string[]}
 */
function extractCheckoutFromPage($, baseUrl = null) {
    const checkouts = [];
    try {
        $('a[href]').each((_, el) => {
            try {
                const href = ($(el).attr('href') || '').trim();
                const validHref = filterValidPublicHttpUrl(href, baseUrl);
                if (!validHref) return;
                const text = ($(el).text() || '').toLowerCase();
                const combined = `${validHref} ${text}`.toLowerCase();

                for (const pattern of LINK_PATTERNS.checkout) {
                    if (pattern.test(combined) && !checkouts.includes(validHref)) {
                        checkouts.push(validHref);
                        break;
                    }
                }
            } catch (_) {}
        });

        // Buscar em onclick, data-url, data-href (links ocultos)
        $('[onclick*="checkout"], [onclick*="comprar"], [data-url*="checkout"], [data-url*="hotmart"], [data-url*="kiwify"]').each((_, el) => {
            try {
                const val = $(el).attr('onclick') || $(el).attr('data-url') || $(el).attr('data-href') || '';
                const urlMatch = val.match(/https?:\/\/[^\s'"]+/);
                if (urlMatch) {
                    const validHref = filterValidPublicHttpUrl(urlMatch[0], baseUrl);
                    if (validHref && !checkouts.includes(validHref)) {
                        checkouts.push(validHref);
                    }
                }
            } catch (_) {}
        });
    } catch (e) {
        console.warn('[DEEP-CONTEXT] ⚠️ Erro ao extrair checkout:', e.message);
    }
    return checkouts;
}

/**
 * Extrai links internos estritamente da mesma origem (`URL.origin`)
 * @param {CheerioAPI} $ - Instância do Cheerio
 * @param {string} baseDomain - URL/origem base (ex: https://example.com)
 * @param {Set<string>} visited - URLs já visitadas
 * @param {string} [effectivePageUrl=null] - URL efetiva da página para resolver relativos
 * @returns {Array<{url: string, text: string, type: string}>}
 */
function extractInternalLinks($, baseDomain, visited, effectivePageUrl = null) {
    const links = [];
    try {
        const baseSyntax = validatePublicHttpUrlSyntax(baseDomain);
        if (!baseSyntax.valid) return links;
        const expectedOrigin = baseSyntax.parsedUrl.origin;
        const resolutionBase = effectivePageUrl || expectedOrigin;

        $('a[href]').each((_, el) => {
            try {
                const rawHref = ($(el).attr('href') || '').trim();
                const text = ($(el).text() || '').trim();

                // Ignorar âncoras e esquemas não-HTTP
                if (
                    !rawHref ||
                    rawHref.startsWith('#') ||
                    /^mailto:/i.test(rawHref) ||
                    /^tel:/i.test(rawHref) ||
                    /^javascript:/i.test(rawHref)
                ) {
                    return;
                }

                let resolvedParsed;
                try {
                    resolvedParsed = new URL(rawHref, resolutionBase);
                    resolvedParsed.hash = '';
                } catch (_) {
                    return;
                }

                // Igualdade estrita de origem (nunca startsWith/substring)
                if (resolvedParsed.origin !== expectedOrigin) return;

                const linkSyntax = validatePublicHttpUrlSyntax(resolvedParsed.toString());
                if (!linkSyntax.valid) return;

                const dedupeKey = linkSyntax.normalizedUrl.replace(/\/$/, '');
                if (visited && (visited.has(dedupeKey) || visited.has(linkSyntax.normalizedUrl))) return;

                const pathnameLower = (resolvedParsed.pathname || '').toLowerCase();
                const extMatch = pathnameLower.match(/\.([a-z0-9]+)$/);
                const ext = extMatch ? extMatch[1] : '';
                const skipExts = ['jpg', 'jpeg', 'png', 'gif', 'svg', 'webp', 'pdf', 'zip', 'mp4', 'mp3', 'css', 'js', 'ico'];
                if (skipExts.includes(ext)) return;

                const type = classifyLink(linkSyntax.normalizedUrl, text);
                links.push({ url: linkSyntax.normalizedUrl, text: text.substring(0, 100), type });
            } catch (_) {}
        });
    } catch (e) {
        console.warn('[DEEP-CONTEXT] ⚠️ Erro ao extrair links internos:', e.message);
    }
    return links;
}

/**
 * 🌐 DEEP CONTEXT EXPLORER — Função Principal
 * 
 * Explora o ecossistema completo de um site, navegando links internos
 * e consolidando FAQ, contatos, checkout e conteúdo.
 * 
 * @param {string} baseUrl - URL inicial
 * @param {Object} initialData - Dados já extraídos pela extração principal
 * @param {Object} options - Configurações opcionais
 * @returns {Promise<Object>} Dados consolidados do ecossistema
 */
async function raceFetchWithCancel(promise, signal, timeoutMs) {
    const hasTimeout = Number.isInteger(timeoutMs) && timeoutMs > 0;
    if (!signal && !hasTimeout) {
        return promise;
    }
    const buildAbortErr = (msg = 'Tempo limite excedido no Deep Context Explorer') => {
        const err = new Error(msg);
        err.code = 'ETIMEDOUT';
        err.aborted = true;
        return err;
    };
    if (signal && signal.aborted) {
        throw buildAbortErr((signal.reason && signal.reason.message) || undefined);
    }
    return new Promise((resolve, reject) => {
        let settled = false;
        let timerId = null;
        const cleanup = () => {
            if (timerId) {
                clearTimeout(timerId);
                timerId = null;
            }
            if (signal && typeof signal.removeEventListener === 'function') {
                signal.removeEventListener('abort', onAbort);
            }
        };
        const onAbort = () => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(buildAbortErr((signal.reason && signal.reason.message) || undefined));
        };
        if (signal && typeof signal.addEventListener === 'function') {
            signal.addEventListener('abort', onAbort, { once: true });
        }
        if (hasTimeout) {
            timerId = setTimeout(() => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(buildAbortErr());
            }, timeoutMs);
            if (typeof timerId.unref === 'function') timerId.unref();
        }
        Promise.resolve(promise).then(
            (val) => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(val);
            },
            (err) => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(err);
            }
        );
    });
}

async function exploreDeepContext(baseUrl, initialData = {}, options = {}) {
    const startTime = Date.now();
    const config = { ...DEFAULTS, ...options };
    const signal = options.signal || null;
    const globalTimeoutMs = Number.isInteger(config.globalTimeout) && config.globalTimeout > 0
        ? config.globalTimeout
        : 45000;
    const deadlineAt = startTime + globalTimeoutMs;
    const isCancelled = () => Boolean((signal && signal.aborted) || Date.now() >= deadlineAt);
    const remainingMs = () => Math.max(1, deadlineAt - Date.now());
    const buildAbortedDeepReturn = (msg = 'Tempo limite excedido no Deep Context Explorer') => {
        result.globalContext = false;
        result.blocked = false;
        result.aborted = true;
        result.mainAborted = true;
        result.partialFailure = false;
        result.errorCode = 'ETIMEDOUT';
        result.pagesExplored = 0;
        result.errors.push(msg);
        result.explorationTime = Date.now() - startTime;
        return result;
    };
    
    const result = {
        globalContext: true,
        mainPageOk: false,
        mainBlocked: false,
        mainAborted: false,
        secondaryBlocked: false,
        secondaryAborted: false,
        partialFailure: false,
        blockedSubpages: [],
        sources: [],
        faq: [...(initialData.faq || [])],
        contatos: {
            whatsapp: [...(initialData.contatos?.whatsapp || [])],
            whatsappLinks: [...(initialData.contatos?.whatsappLinks || [])],
            telefone: [...(initialData.contatos?.telefone || [])],
            email: [...(initialData.contatos?.email || [])],
        },
        checkout: [],
        classifiedLinks: {
            checkout: [],
            suporte: [],
            conteudo: []
        },
        confidenceScore: 0,
        explorationTime: 0,
        pagesExplored: 0,
        errors: []
    };

    try {
        if (isCancelled()) {
            return buildAbortedDeepReturn('Deep Context Explorer cancelado antes de iniciar');
        }
        if (initialData && (initialData.blocked || initialData.aborted)) {
            result.globalContext = false;
            if (initialData.blocked) {
                result.blocked = true;
                result.mainBlocked = true;
                result.blockedCode = initialData.blockedCode || 'SSRF_BLOCKED';
            }
            if (initialData.aborted || initialData.blocked) {
                result.aborted = true;
                result.mainAborted = true;
                result.errorCode = initialData.errorCode || 'EXTRACTION_ABORTED';
            }
            return result;
        }

        // Adicionar checkout existente apenas se URL pública HTTP/HTTPS válida
        const validInitialCheckout = filterValidPublicHttpUrl(initialData.checkoutLink);
        if (validInitialCheckout) {
            result.checkout.push(validInitialCheckout);
        }

        // Validar URL inicial antes de qualquer requisição externa
        const baseSyntax = validatePublicHttpUrlSyntax(baseUrl);
        if (!baseSyntax.valid) {
            console.warn(`[DEEP-CONTEXT] 🚫 URL base bloqueada (${baseSyntax.code || 'SSRF_BLOCKED'})`);
            result.globalContext = false;
            result.blocked = true;
            result.mainBlocked = true;
            result.aborted = true;
            result.mainAborted = true;
            result.blockedCode = baseSyntax.code || 'SSRF_BLOCKED';
            result.errors.push(baseSyntax.error || 'URL base bloqueada por política de segurança');
            return result;
        }

        const safeBaseUrl = baseSyntax.normalizedUrl;
        const baseDomain = baseSyntax.parsedUrl.origin;
        const fetchFn = options.safeFetchPublicUrl || safeFetchPublicUrl;

        const validateSameOriginHop = (_hopUrl, hopMeta = {}) => {
            const hopParsed = hopMeta.parsedUrl;
            if (!hopParsed || hopParsed.origin !== baseDomain) {
                return {
                    ok: false,
                    blocked: true,
                    code: 'SSRF_OFF_ORIGIN_REDIRECT',
                    error: 'Redirecionamento para origem diferente bloqueado pelo Deep Context Explorer'
                };
            }
            return { ok: true };
        };

        const buildFetchOpts = () => {
            const perPageTimeout = Math.min(config.timeoutPerPage, remainingMs());
            const opts = {
                timeout: perPageTimeout,
                maxRedirects: 3,
                maxBytes: 2 * 1024 * 1024,
                validateHopUrl: validateSameOriginHop,
                headers: {
                    'User-Agent': config.userAgent,
                    'Accept': 'text/html',
                    'Accept-Language': 'pt-BR,pt;q=0.9'
                }
            };
            if (signal) opts.signal = signal;
            if (options.dnsLookup) opts.dnsLookup = options.dnsLookup;
            if (options.httpModule) opts.httpModule = options.httpModule;
            if (options.httpsModule) opts.httpsModule = options.httpsModule;
            return opts;
        };

        const visited = new Set([safeBaseUrl.replace(/\/$/, '')]);
        let queue = [];

        // Buscar página inicial via guarda SSRF centralizada
        let initialHtml = '';
        let effectiveBaseUrl = safeBaseUrl;
        try {
            const initialOpts = buildFetchOpts();
            const resp = await raceFetchWithCancel(
                fetchFn(safeBaseUrl, initialOpts),
                signal,
                remainingMs()
            );
            if (isCancelled()) {
                return buildAbortedDeepReturn();
            }
            const respSec = getExtractionSecurityState(resp);
            if (!resp || !resp.ok) {
                if (resp && (respSec.halted || resp.blocked || resp.abortFallbacks)) {
                    result.globalContext = false;
                    if (resp.blocked) {
                        result.blocked = true;
                        result.mainBlocked = true;
                        result.blockedCode = resp.code || 'SSRF_BLOCKED';
                    }
                    result.aborted = true;
                    result.mainAborted = true;
                    result.errorCode = resp.code || 'EXTRACTION_ABORTED';
                    result.errors.push(`Página inicial: ${resp.error || resp.code || 'bloqueada'}`);
                    return result;
                }
                result.errors.push(`Página inicial: ${resp && resp.error ? resp.error : 'falha ao acessar'}`);
            } else {
                effectiveBaseUrl = resp.finalUrl || safeBaseUrl;
                let effectiveOrigin = null;
                try {
                    effectiveOrigin = new URL(effectiveBaseUrl).origin;
                } catch (_) {}
                if (effectiveOrigin !== baseDomain) {
                    result.globalContext = false;
                    result.blocked = true;
                    result.mainBlocked = true;
                    result.blockedCode = 'SSRF_OFF_ORIGIN_REDIRECT';
                    result.aborted = true;
                    result.mainAborted = true;
                    result.errors.push('Página inicial redirecionou para origem diferente');
                    return result;
                }
                result.mainPageOk = true;
                visited.add(effectiveBaseUrl.replace(/\/$/, ''));
                initialHtml = typeof resp.data === 'string' ? resp.data : '';
            }
        } catch (e) {
            if (isCancelled() || (e && (e.code === 'ETIMEDOUT' && e.aborted))) {
                return buildAbortedDeepReturn((e && e.message) || 'Tempo limite excedido na página inicial');
            }
            if (e && (e.blocked || e.aborted)) {
                result.globalContext = false;
                result.blocked = Boolean(e.blocked);
                result.mainBlocked = Boolean(e.blocked);
                result.blockedCode = e.code || 'SSRF_BLOCKED';
                result.aborted = true;
                result.mainAborted = true;
                result.errors.push(`Página inicial: ${e.publicMessage || e.message}`);
                return result;
            }
            console.warn('[DEEP-CONTEXT] ⚠️ Erro ao acessar página inicial:', e.message);
            result.errors.push(`Página inicial: ${e.message}`);
        }

        if (initialHtml) {
            const $initial = cheerio.load(initialHtml);
            result.sources.push({ url: effectiveBaseUrl, status: 'ok' });
            result.pagesExplored = 1;

            // Extrair links internos estritamente da mesma origem
            const internalLinks = extractInternalLinks($initial, baseDomain, visited, effectiveBaseUrl);

            // Classificar e priorizar links
            for (const link of internalLinks) {
                result.classifiedLinks[link.type]?.push(link);
                if (link.type !== 'checkout') {
                    // Priorizar: conteúdo > suporte > outros
                    queue.push(link);
                }
            }

            // Priorizar links de conteúdo (FAQ, depoimentos, sobre)
            queue.sort((a, b) => {
                const priority = { conteudo: 0, suporte: 1, checkout: 2, outro: 3 };
                return (priority[a.type] || 3) - (priority[b.type] || 3);
            });

            // Limitar quantidade
            queue = queue.slice(0, config.maxPages - 1);

            // Extrair dados avançados da página inicial (onclick, data-url, scripts)
            try {
                // Buscar WhatsApp em onclick e data-attributes
                const wpInitial = extractWhatsAppFromPage($initial, effectiveBaseUrl);
                for (const n of wpInitial.numbers) {
                    if (!result.contatos.whatsapp.includes(n)) result.contatos.whatsapp.push(n);
                }
                for (const l of wpInitial.links) {
                    if (!result.contatos.whatsappLinks.includes(l)) result.contatos.whatsappLinks.push(l);
                }

                // Buscar checkouts em onclick e data-attributes
                const ckInitial = extractCheckoutFromPage($initial, effectiveBaseUrl);
                for (const c of ckInitial) {
                    if (!result.checkout.includes(c)) result.checkout.push(c);
                }

                // Buscar URLs em scripts inline (data-url, checkout patterns)
                $initial('script').each((_, el) => {
                    try {
                        const scriptContent = $initial(el).html() || '';
                        if (scriptContent.length > 10000) return; // Ignorar scripts grandes

                        // Buscar URLs de checkout em scripts (validando sintaxe SSRF)
                        const urlMatches = scriptContent.match(/https?:\/\/[^\s'"]+(?:checkout|hotmart|kiwify|eduzz|monetizze|braip)[^\s'"]*/gi);
                        if (urlMatches) {
                            for (const u of urlMatches) {
                                const clean = u.replace(/['";\)\]]+$/, '');
                                const validCheckout = filterValidPublicHttpUrl(clean);
                                if (validCheckout && !result.checkout.includes(validCheckout)) {
                                    result.checkout.push(validCheckout);
                                }
                            }
                        }

                        // Buscar WhatsApp em scripts (validando sintaxe SSRF)
                        const waMatches = scriptContent.match(/https?:\/\/(?:wa\.me|api\.whatsapp\.com)[^\s'"]*/gi);
                        if (waMatches) {
                            for (const w of waMatches) {
                                const clean = w.replace(/['";\)\]]+$/, '');
                                const validWa = filterValidPublicHttpUrl(clean);
                                if (validWa && !result.contatos.whatsappLinks.includes(validWa)) {
                                    result.contatos.whatsappLinks.push(validWa);
                                }
                            }
                        }
                    } catch (_) {}
                });
            } catch (advErr) {
                console.warn('[DEEP-CONTEXT] ⚠️ Extração avançada:', advErr.message);
            }
        }

        // ===== EXPLORAR SUBPÁGINAS =====
        console.log(`[DEEP-CONTEXT] 🌐 Explorando ${queue.length} subpáginas de ${baseDomain}`);

        for (const link of queue) {
            // Verificar timeout global ou abort cooperativo
            if (isCancelled()) {
                console.log('[DEEP-CONTEXT] ⏰ Timeout global / cancelamento atingido');
                return buildAbortedDeepReturn();
            }

            if (result.pagesExplored >= config.maxPages) {
                console.log('[DEEP-CONTEXT] 📄 Limite de páginas atingido');
                break;
            }

            const linkSyntax = validatePublicHttpUrlSyntax(link.url);
            if (!linkSyntax.valid || linkSyntax.parsedUrl.origin !== baseDomain) {
                console.warn('[DEEP-CONTEXT] 🚫 Sublink bloqueado antes da conexão por política de origem/SSRF');
                continue;
            }

            try {
                const subFetchOpts = buildFetchOpts();
                const resp = await raceFetchWithCancel(
                    fetchFn(linkSyntax.normalizedUrl, subFetchOpts),
                    signal,
                    remainingMs()
                );
                if (isCancelled()) {
                    return buildAbortedDeepReturn();
                }

                if (!resp || !resp.ok) {
                    const subSec = getExtractionSecurityState(resp);
                    if (resp && (subSec.halted || resp.blocked || resp.abortFallbacks)) {
                        const secStatus = resp.blocked ? 'blocked' : 'aborted';
                        const secCode = resp.code || (resp.blocked ? 'SSRF_BLOCKED' : 'EXTRACTION_ABORTED');
                        const secMsg = resp.error || 'Subpágina bloqueada/abortada';
                        result.sources.push({
                            url: sanitizeLogUrl(linkSyntax.normalizedUrl),
                            type: link.type,
                            status: secStatus,
                            error: secCode
                        });
                        result.blockedSubpages.push({
                            url: sanitizeLogUrl(linkSyntax.normalizedUrl),
                            status: secStatus,
                            code: secCode,
                            reason: secMsg
                        });
                        result.partialFailure = true;
                        if (resp.blocked) {
                            result.secondaryBlocked = true;
                            result.blocked = true;
                            result.blockedCode = secCode;
                        }
                        result.secondaryAborted = true;
                        result.aborted = true;
                        result.errorCode = secCode;
                        result.errors.push(secMsg);
                        console.warn(`[DEEP-CONTEXT] 🚫 Subpágina ${secStatus} (${secCode}) em ${sanitizeLogUrl(linkSyntax.normalizedUrl)} — extração secundária parcialmente interrompida`);
                        break;
                    }
                    result.sources.push({
                        url: linkSyntax.normalizedUrl,
                        type: link.type,
                        status: 'error',
                        error: (resp && resp.error) || 'Falha HTTP'
                    });
                    continue;
                }

                const subEffectiveUrl = resp.finalUrl || linkSyntax.normalizedUrl;
                let subEffectiveOrigin = null;
                try {
                    subEffectiveOrigin = new URL(subEffectiveUrl).origin;
                } catch (_) {}
                if (subEffectiveOrigin !== baseDomain) {
                    result.partialFailure = true;
                    result.secondaryBlocked = true;
                    result.secondaryAborted = true;
                    result.blocked = true;
                    result.blockedCode = 'SSRF_OFF_ORIGIN_REDIRECT';
                    result.aborted = true;
                    result.blockedSubpages.push({
                        url: sanitizeLogUrl(linkSyntax.normalizedUrl),
                        status: 'blocked',
                        code: 'SSRF_OFF_ORIGIN_REDIRECT',
                        reason: 'Redirect para origem diferente'
                    });
                    result.sources.push({
                        url: sanitizeLogUrl(linkSyntax.normalizedUrl),
                        type: link.type,
                        status: 'blocked',
                        error: 'SSRF_OFF_ORIGIN_REDIRECT'
                    });
                    result.errors.push('Subpágina redirecionou para origem diferente');
                    console.warn(`[DEEP-CONTEXT] 🚫 Subpágina off-origin descartada: ${sanitizeLogUrl(linkSyntax.normalizedUrl)}`);
                    break;
                }

                if (typeof resp.data !== 'string') continue;

                const $sub = cheerio.load(resp.data);
                visited.add(linkSyntax.normalizedUrl.replace(/\/$/, ''));
                visited.add(subEffectiveUrl.replace(/\/$/, ''));
                result.pagesExplored++;
                result.sources.push({ url: subEffectiveUrl, type: link.type, status: 'ok' });

                console.log(`[DEEP-CONTEXT] ✅ Página ${result.pagesExplored}/${config.maxPages}: ${sanitizeLogUrl(subEffectiveUrl)} [${link.type}]`);

                // Extrair FAQ desta subpágina
                const subFaq = extractFAQFromPage($sub);
                for (const item of subFaq) {
                    const exists = result.faq.some(f => f.question === item.question);
                    if (!exists) result.faq.push(item);
                }

                // Extrair WhatsApp desta subpágina
                const subWp = extractWhatsAppFromPage($sub, subEffectiveUrl);
                for (const n of subWp.numbers) {
                    if (!result.contatos.whatsapp.includes(n)) result.contatos.whatsapp.push(n);
                }
                for (const l of subWp.links) {
                    if (!result.contatos.whatsappLinks.includes(l)) result.contatos.whatsappLinks.push(l);
                }

                // Extrair checkouts desta subpágina
                const subCk = extractCheckoutFromPage($sub, subEffectiveUrl);
                for (const c of subCk) {
                    if (!result.checkout.includes(c)) result.checkout.push(c);
                }

            } catch (subErr) {
                if (isCancelled() || (subErr && subErr.aborted && subErr.code === 'ETIMEDOUT')) {
                    return buildAbortedDeepReturn((subErr && subErr.message) || 'Tempo limite excedido ao explorar subpágina');
                }
                if (subErr && subErr.blocked) {
                    result.blocked = true;
                    result.blockedCode = subErr.code || 'SSRF_BLOCKED';
                    result.aborted = true;
                    result.errors.push(subErr.publicMessage || subErr.message);
                    break;
                }
                result.sources.push({ url: linkSyntax.normalizedUrl, type: link.type, status: 'error', error: subErr.message });
                console.log(`[DEEP-CONTEXT] ⚠️ Falha: ${sanitizeLogUrl(linkSyntax.normalizedUrl)}: ${subErr.message}`);
            }
        }

        // ===== CALCULAR CONFIDENCE SCORE =====
        let confidence = 0;
        if (result.checkout.length > 0) confidence += 30;
        if (result.faq.length >= 3) confidence += 25;
        else if (result.faq.length > 0) confidence += 10;
        if (result.contatos.whatsapp.length > 0 || result.contatos.whatsappLinks.length > 0) confidence += 20;
        if (result.contatos.email.length > 0) confidence += 10;
        if (result.pagesExplored > 1) confidence += 10;
        if (result.pagesExplored >= 3) confidence += 5;
        result.confidenceScore = Math.min(100, confidence);

        result.explorationTime = Date.now() - startTime;
        console.log(`[DEEP-CONTEXT] 🏁 Exploração completa: ${result.pagesExplored} páginas, ${result.faq.length} FAQs, ${result.checkout.length} checkouts, confidence=${result.confidenceScore}% em ${result.explorationTime}ms`);

    } catch (globalErr) {
        console.error('[DEEP-CONTEXT] ❌ Erro global:', globalErr.message);
        result.errors.push(`Global: ${globalErr.message}`);
    }

    result.explorationTime = Date.now() - startTime;
    return result;
}

/**
 * Merge dos dados do Deep Context Explorer com os dados existentes
 * Nunca sobrescreve dados existentes — apenas adiciona o que falta
 * 
 * @param {Object} extractedData - Dados originais do extractPageData
 * @param {Object} deepContext - Resultado do exploreDeepContext
 * @returns {Object} extractedData atualizado (mutado in-place)
 */
function mergeDeepContext(extractedData, deepContext) {
    try {
        if (!deepContext || deepContext.mainBlocked || deepContext.mainAborted) {
            return extractedData;
        }
        if (deepContext.partialFailure) {
            extractedData.partialFailure = true;
            extractedData.secondaryPartialFailure = true;
            if (deepContext.secondaryBlocked) extractedData.secondaryBlocked = true;
            if (deepContext.secondaryAborted) extractedData.secondaryAborted = true;
            extractedData.blockedSubpages = Array.isArray(deepContext.blockedSubpages)
                ? deepContext.blockedSubpages.map(s => ({ ...s }))
                : [];
            extractedData.securityWarnings = Array.isArray(deepContext.errors)
                ? [...deepContext.errors]
                : [];
        }
        if (!deepContext.globalContext || deepContext.blocked || deepContext.aborted) {
            return extractedData;
        }

        // Merge FAQ (apenas se não existir ou tiver mais)
        if (deepContext.faq.length > (extractedData.faq?.length || 0)) {
            extractedData.faq = deepContext.faq;
            console.log(`[DEEP-CONTEXT-MERGE] ❓ FAQ atualizado: ${deepContext.faq.length} items`);
        }

        // Merge WhatsApp (adicionar novos, apenas URLs HTTP/HTTPS públicas válidas)
        if (!extractedData.contatos) extractedData.contatos = {};
        if (!extractedData.contatos.whatsapp) extractedData.contatos.whatsapp = [];
        if (!extractedData.contatos.whatsappLinks) extractedData.contatos.whatsappLinks = [];

        for (const n of (deepContext.contatos?.whatsapp || [])) {
            if (!extractedData.contatos.whatsapp.includes(n)) {
                extractedData.contatos.whatsapp.push(n);
            }
        }
        for (const l of (deepContext.contatos?.whatsappLinks || [])) {
            const validWa = filterValidPublicHttpUrl(l);
            if (validWa && !extractedData.contatos.whatsappLinks.includes(validWa)) {
                extractedData.contatos.whatsappLinks.push(validWa);
            }
        }

        // Promover WhatsApp link se não existir
        if (!extractedData.whatsappLink && extractedData.contatos.whatsappLinks.length > 0) {
            extractedData.whatsappLink = extractedData.contatos.whatsappLinks[0];
            console.log(`[DEEP-CONTEXT-MERGE] 📱 WhatsApp promovido: ${extractedData.whatsappLink}`);
        }

        // Merge Checkout (apenas se não existir e URL válida)
        if (!extractedData.checkoutLink && Array.isArray(deepContext.checkout) && deepContext.checkout.length > 0) {
            const validCk = deepContext.checkout.map(c => filterValidPublicHttpUrl(c)).find(Boolean);
            if (validCk) {
                extractedData.checkoutLink = validCk;
                console.log(`[DEEP-CONTEXT-MERGE] 🛒 Checkout adicionado: ${extractedData.checkoutLink.substring(0, 80)}`);
            }
        }

        // Adicionar metadata de exploração
        extractedData.deepContext = {
            explored: true,
            pagesExplored: deepContext.pagesExplored,
            sources: deepContext.sources,
            confidenceScore: deepContext.confidenceScore,
            classifiedLinks: deepContext.classifiedLinks,
            explorationTime: deepContext.explorationTime
        };

        console.log(`[DEEP-CONTEXT-MERGE] ✅ Merge completo | confidence=${deepContext.confidenceScore}%`);

    } catch (mergeErr) {
        console.warn('[DEEP-CONTEXT-MERGE] ⚠️ Erro no merge (dados originais mantidos):', mergeErr.message);
    }

    return extractedData;
}

module.exports = { 
    exploreDeepContext, 
    mergeDeepContext,
    classifyLink,
    extractFAQFromPage,
    extractWhatsAppFromPage,
    extractCheckoutFromPage,
    extractInternalLinks,
    DEFAULTS 
};
