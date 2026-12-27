/**
 * 🔧 PUPPETEER EXTRACTOR — Extração JS-heavy com fallback progressivo
 * 
 * ESTRATÉGIA (cascata):
 *   1. axios + cheerio (rápido) — já feito pelo pipeline existente
 *   2. SE falhar → Google Cache (HTML pré-renderizado, sem deps)
 *   3. SE falhar → Jina Reader API (renderização remota)
 *   4. SE falhar → Puppeteer local (JS render com auto-scroll)
 *   5. Cache de resultado (5 min TTL)
 *   6. Concorrência limitada (max 2 simultâneos)
 *   7. Timeout agressivo (15-20s)
 * 
 * GARANTIAS:
 *   - NÃO impacta funcionalidade existente
 *   - NÃO substitui pipeline atual — COMPLEMENTA
 *   - Feature flag: FEATURE_PUPPETEER=true
 *   - try/catch total com fallback silencioso
 *   - Limitador de concorrência previne crash no Render
 */

const crypto = require('crypto');
const { getBrowser, isAvailable, setupRequestInterception } = require('./puppeteer-client');
const { createSsrfInterceptionHandler: _createSsrfHandler } = require('./puppeteer-ssrf-interceptor');
const cheerio = require('cheerio');
const {
    validatePublicHttpUrlSyntax,
    resolveAndVerifyPublicUrl,
    safeFetchPublicUrl,
    sanitizeLogUrl,
    getExtractionSecurityState,
    stripUrlFieldsFromNode
} = require('./utils/ssrf-guard');

const GOOGLE_CACHE_ORIGIN = 'https://webcache.googleusercontent.com';
const JINA_READER_ORIGIN = 'https://r.jina.ai';
const MAX_GOOGLE_CACHE_BYTES = 3 * 1024 * 1024;
const MAX_JINA_READER_BYTES = 2 * 1024 * 1024;
const EXTRACTOR_CACHE_VERSION = 'a7-b2a-r1-v1';

/**
 * Política explícita de privacidade/segurança para leitores externos (Google Cache / Jina Reader):
 * - O DNS pinning local da aplicação garante apenas a conexão TCP com o serviço terceiro;
 *   não controla a resolução DNS nem eventuais redirecionamentos executados remotamente
 *   na infraestrutura do terceiro.
 * - URLs com credenciais embutidas, privadas, locais ou inválidas são bloqueadas antes.
 * - URLs com tokens, parâmetros de sessão, credenciais em query/fragmento, P.I.I., rotas privadas
 *   ou URLs aninhadas em parâmetros nunca são encaminhadas a terceiros.
 * - Na ausência de configuração explícita (`REMOTE_READER_ALLOW_QUERY=true` /
 *   `options.allowQueryToRemoteReaders=true`), qualquer URL com query string é recusada de forma
 *   conservadora pelo fallback externo, preservando a extração local.
 */
const REMOTE_READER_POLICY_LIMITATION =
    'Local SSRF validation verifies the URL syntax and initial public DNS/hostname from this server, ' +
    'and pins TCP connections to the external reader origin, but cannot govern DNS resolution or HTTP redirects ' +
    'executed remotely inside Jina Reader or Google Cache infrastructure.';

const SENSITIVE_QUERY_PARAM_REGEX = /^(?:access_?token|refresh_?token|id_?token|auth(?:_?token)?|token|jwt|bearer|api_?key|apikey|key|secret|client_?secret|password|passwd|pwd|credential|cred|session(?:_?id)?|sess|sid|phpsessid|jsessionid|connect\.sid|code|state|nonce|sig|signature|hmac|x-amz-signature|x-amz-credential|x-amz-security-token|email|e-mail|cpf|cnpj|rg|phone|telefone|celular|whatsapp|lead_?id|user_?id|tenant_?id|tenant|account_?id|private|internal|magic|reset|redirect(?:_uri)?|callback|next|return_?url|url)$/i;
const SENSITIVE_PATH_REGEX = /(?:^|\/)(?:auth|login|signin|oauth|callback|sso|reset-?password|magic-?link|session|token|admin|private|internal|webhook|webhooks|checkout-?session|leads|crm)(?:\/|$)/i;
const EMAIL_VALUE_REGEX = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const JWT_VALUE_REGEX = /^[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}$/;

function buildExtractorSsrfOpts(options = {}) {
    const out = {};
    if (options.dnsLookup) out.dnsLookup = options.dnsLookup;
    if (options.httpModule) out.httpModule = options.httpModule;
    if (options.httpsModule) out.httpsModule = options.httpsModule;
    return out;
}

function createStrictServiceOriginHopValidator(expectedOrigin, serviceName) {
    return function validateServiceHop(_hopUrl, hopMeta = {}) {
        const parsed = hopMeta.parsedUrl;
        if (!parsed || parsed.origin !== expectedOrigin) {
            return {
                ok: false,
                blocked: true,
                code: 'SSRF_UNSAFE_SERVICE_REDIRECT',
                error: `Redirecionamento inseguro em ${serviceName}`
            };
        }
        return { ok: true };
    };
}

function filterValidPublicUrl(rawUrl, baseUrl = null) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
    let candidate = rawUrl.trim();
    if (baseUrl) {
        try {
            candidate = new URL(candidate, baseUrl).toString();
        } catch (_) {
            return null;
        }
    }
    const syntax = validatePublicHttpUrlSyntax(candidate);
    if (!syntax.valid) return null;
    return syntax.normalizedUrl;
}

function isRemoteReaderEnabled(serviceName, options = {}) {
    if (
        options.allowRemoteReaders === false ||
        process.env.ENABLE_REMOTE_READERS === 'false' ||
        process.env.FEATURE_REMOTE_READERS === 'false'
    ) {
        return { enabled: false, code: 'REMOTE_READER_DISABLED', reason: 'Leitores externos desabilitados por configuração' };
    }
    if (
        serviceName === 'google-cache' &&
        (options.allowGoogleCache === false || process.env.ENABLE_GOOGLE_CACHE === 'false')
    ) {
        return { enabled: false, code: 'GOOGLE_CACHE_DISABLED', reason: 'Google Cache desabilitado por configuração' };
    }
    if (
        serviceName === 'jina-reader' &&
        (options.allowJinaReader === false || process.env.ENABLE_JINA_READER === 'false')
    ) {
        return { enabled: false, code: 'JINA_READER_DISABLED', reason: 'Jina Reader desabilitado por configuração' };
    }
    return { enabled: true, code: null, reason: null };
}

function hasMalformedPercentEncoding(rawSegment) {
    if (typeof rawSegment !== 'string' || !rawSegment.includes('%')) return false;
    if (/%(?![0-9A-Fa-f]{2})/.test(rawSegment)) return true;
    try {
        decodeURIComponent(rawSegment);
        return false;
    } catch (_) {
        return true;
    }
}

function inspectUrlSensitivityForRemoteReader(rawUrl, options = {}) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
        return { eligible: false, ssrfBlocked: true, code: 'SSRF_INVALID_URL', reason: 'URL ausente ou inválida' };
    }

    const trimmedRaw = rawUrl.trim();
    const syntax = validatePublicHttpUrlSyntax(trimmedRaw);
    if (!syntax.valid) {
        return {
            eligible: false,
            ssrfBlocked: true,
            code: syntax.code || 'SSRF_BLOCKED',
            reason: syntax.error || 'URL bloqueada por política SSRF'
        };
    }

    let rawFragment = '';
    try {
        rawFragment = new URL(trimmedRaw).hash || '';
    } catch (_) {}

    if (rawFragment && /(?:token|auth|secret|key|session|sid|password|pwd|sig|cpf|email)/i.test(rawFragment)) {
        return {
            eligible: false,
            ssrfBlocked: false,
            code: 'REMOTE_READER_SENSITIVE_FRAGMENT',
            reason: 'URL contém fragmento potencialmente sensível e não será enviada a serviço externo'
        };
    }

    const cleanTarget = new URL(syntax.normalizedUrl);
    cleanTarget.hash = '';
    if (hasMalformedPercentEncoding(cleanTarget.pathname || '/')) {
        return {
            eligible: false,
            ssrfBlocked: false,
            code: 'REMOTE_READER_MALFORMED_ENCODING',
            reason: 'URL com percent-encoding malformado no caminho não é encaminhada a serviço externo'
        };
    }

    const pathnameDecoded = (() => {
        try {
            return decodeURIComponent(cleanTarget.pathname || '/');
        } catch (_) {
            return cleanTarget.pathname || '/';
        }
    })();

    if (EMAIL_VALUE_REGEX.test(pathnameDecoded) || SENSITIVE_PATH_REGEX.test(pathnameDecoded)) {
        return {
            eligible: false,
            ssrfBlocked: false,
            code: 'REMOTE_READER_SENSITIVE_PATH',
            reason: 'URL com rota ou identificador sensível não é encaminhada a serviço externo'
        };
    }

    if (cleanTarget.search) {
        const rawQuerySegment = cleanTarget.search.slice(1);
        const rawPairs = rawQuerySegment.split('&');
        for (const rawPair of rawPairs) {
            if (!rawPair) continue;
            const eqIdx = rawPair.indexOf('=');
            const rawKeyPart = eqIdx >= 0 ? rawPair.slice(0, eqIdx) : rawPair;
            const rawValPart = eqIdx >= 0 ? rawPair.slice(eqIdx + 1) : '';
            if (hasMalformedPercentEncoding(rawKeyPart) || hasMalformedPercentEncoding(rawValPart)) {
                return {
                    eligible: false,
                    ssrfBlocked: false,
                    code: 'REMOTE_READER_MALFORMED_ENCODING',
                    reason: 'URL com percent-encoding malformado em parâmetros não é encaminhada a serviço externo'
                };
            }
        }

        for (const [paramKey, paramVal] of cleanTarget.searchParams.entries()) {
            const k = String(paramKey || '').trim();
            const v = String(paramVal || '').trim();
            let decodedTwice = v;
            try {
                decodedTwice = decodeURIComponent(v);
            } catch (_) {
                // Parametro já validado contra encoding malformado em rawKeyPart/rawValPart;
                // falha em decodificação extra (ex: literal '%' via %25 em "100%25") mantém o valor já decodificado once
                decodedTwice = v;
            }

            if (SENSITIVE_QUERY_PARAM_REGEX.test(k)) {
                return {
                    eligible: false,
                    ssrfBlocked: false,
                    code: 'REMOTE_READER_SENSITIVE_PARAM',
                    reason: 'Parâmetro sensível bloqueado de envio a serviço externo'
                };
            }
            const hasNestedHttpUrl =
                /https?:\/\//i.test(v) ||
                /https?:\/\//i.test(decodedTwice) ||
                /%3a%2f%2f/i.test(v) ||
                /%253a%252f%252f/i.test(rawQuerySegment);
            const hasProtocolRelativeUrl =
                /^\/\//i.test(v) ||
                /^\/\//i.test(decodedTwice) ||
                /(?:^|[\s:;,=|])\/\/[A-Za-z0-9.\[\]-]/i.test(v) ||
                /(?:^|[\s:;,=|])\/\/[A-Za-z0-9.\[\]-]/i.test(decodedTwice) ||
                /%2f%2f/i.test(v) ||
                /%252f%252f/i.test(rawQuerySegment);
            if (hasNestedHttpUrl || hasProtocolRelativeUrl) {
                return {
                    eligible: false,
                    ssrfBlocked: false,
                    code: 'REMOTE_READER_NESTED_URL_PARAM',
                    reason: 'Parâmetro contendo URL externa não é encaminhado a serviço externo'
                };
            }
            if (EMAIL_VALUE_REGEX.test(v) || EMAIL_VALUE_REGEX.test(decodedTwice) || JWT_VALUE_REGEX.test(v)) {
                return {
                    eligible: false,
                    ssrfBlocked: false,
                    code: 'REMOTE_READER_SENSITIVE_VALUE',
                    reason: 'Valor potencialmente sensível bloqueado de envio a serviço externo'
                };
            }
        }

        const allowQuery = options.allowQueryToRemoteReaders === false
            ? false
            : (options.allowQueryToRemoteReaders === true || process.env.REMOTE_READER_ALLOW_QUERY === 'true');
        if (!allowQuery) {
            return {
                eligible: false,
                ssrfBlocked: false,
                code: 'REMOTE_READER_QUERY_BLOCKED_CONSERVATIVE',
                reason: 'Modo conservador: URL com query string não é encaminhada a serviço externo'
            };
        }
    }

    return {
        eligible: true,
        ssrfBlocked: false,
        code: null,
        reason: null,
        canonicalTargetUrl: cleanTarget.toString()
    };
}

function assertExpectedServiceAuthority(builtUrl, expectedOrigin) {
    const expected = new URL(expectedOrigin);
    if (
        builtUrl.protocol !== expected.protocol ||
        builtUrl.origin !== expected.origin ||
        builtUrl.hostname !== expected.hostname ||
        builtUrl.port !== expected.port ||
        builtUrl.username !== '' ||
        builtUrl.password !== '' ||
        builtUrl.hash !== ''
    ) {
        const err = new Error('Autoridade inesperada na construção da URL do serviço externo');
        err.blocked = true;
        err.code = 'SSRF_SERVICE_URL_TAMPERED';
        err.publicMessage = 'URL de serviço externo rejeitada pela política de segurança';
        throw err;
    }
    return builtUrl.toString();
}

function buildGoogleCacheUrl(canonicalTargetUrl) {
    const target = new URL(canonicalTargetUrl);
    target.hash = '';
    const cacheUrl = new URL(GOOGLE_CACHE_ORIGIN);
    cacheUrl.pathname = '/search';
    cacheUrl.search = '';
    cacheUrl.searchParams.set('q', `cache:${target.toString()}`);
    return assertExpectedServiceAuthority(cacheUrl, GOOGLE_CACHE_ORIGIN);
}

function buildJinaReaderUrl(canonicalTargetUrl) {
    const target = new URL(canonicalTargetUrl);
    target.hash = '';
    const jinaUrl = new URL(JINA_READER_ORIGIN);
    const authority = `${target.protocol}//${target.hostname}${target.port ? `:${target.port}` : ''}`;
    jinaUrl.pathname = `/${authority}${target.pathname || '/'}`;
    jinaUrl.search = target.search || '';
    jinaUrl.hash = '';
    return assertExpectedServiceAuthority(jinaUrl, JINA_READER_ORIGIN);
}

// ═══════════════════════════════════════════════════════════════════
// 🌐 WEB RENDERER FALLBACK — Extração via API/Cache (sem Chrome)
// ═══════════════════════════════════════════════════════════════════

async function _fetchGoogleCacheWithStatus(url, options = {}) {
    const ssrfOpts = buildExtractorSsrfOpts(options);
    const targetCheck = await resolveAndVerifyPublicUrl(url, ssrfOpts);
    if (!targetCheck.ok) {
        console.warn(`[WEB-RENDERER] 🚫 Google Cache abortado — destino bloqueado (${targetCheck.code || 'SSRF_BLOCKED'})`);
        return {
            data: null,
            blocked: true,
            aborted: true,
            code: targetCheck.code || 'SSRF_BLOCKED',
            error: targetCheck.error || 'URL bloqueada por política de segurança'
        };
    }

    const enabledState = isRemoteReaderEnabled('google-cache', options);
    if (!enabledState.enabled) {
        console.log(`[WEB-RENDERER] ⏩ Google Cache desabilitado (${enabledState.code})`);
        return {
            data: null,
            blocked: false,
            aborted: false,
            skipped: true,
            code: enabledState.code,
            error: enabledState.reason
        };
    }

    const privacyCheck = inspectUrlSensitivityForRemoteReader(url, options);
    if (!privacyCheck.eligible) {
        console.log(`[WEB-RENDERER] 🔒 Google Cache ignorado pela política de privacidade (${privacyCheck.code}) em ${sanitizeLogUrl(targetCheck.normalizedUrl)}`);
        return {
            data: null,
            blocked: Boolean(privacyCheck.ssrfBlocked),
            aborted: Boolean(privacyCheck.ssrfBlocked),
            skipped: !privacyCheck.ssrfBlocked,
            code: privacyCheck.code,
            error: privacyCheck.reason
        };
    }

    const safeTargetUrl = privacyCheck.canonicalTargetUrl;
    const fetchFn = options.safeFetchPublicUrl || safeFetchPublicUrl;

    try {
        const cacheUrl = buildGoogleCacheUrl(safeTargetUrl);
        console.log(`[WEB-RENDERER] 📦 Tentando Google Cache para: ${sanitizeLogUrl(safeTargetUrl)}`);

        const response = await fetchFn(cacheUrl, {
            ...ssrfOpts,
            timeout: options.timeout || 15000,
            maxRedirects: Number.isInteger(options.maxRedirects) ? options.maxRedirects : 3,
            maxBytes: options.maxBytes || MAX_GOOGLE_CACHE_BYTES,
            validateHopUrl: createStrictServiceOriginHopValidator(GOOGLE_CACHE_ORIGIN, 'Google Cache'),
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': 'text/html,application/xhtml+xml'
            }
        });

        if (!response || !response.ok) {
            const sec = getExtractionSecurityState(response);
            if (sec.halted || (response && response.code === 'ERR_RESPONSE_TOO_LARGE')) {
                return {
                    data: null,
                    blocked: Boolean(response && response.blocked),
                    aborted: true,
                    code: (response && response.code) || 'SSRF_BLOCKED',
                    error: (response && response.error) || 'Consulta Google Cache bloqueada'
                };
            }
            console.log(`[WEB-RENDERER] ⚠️ Google Cache indisponível: ${(response && (response.code || 'erro')) || 'erro'}`);
            return { data: null, blocked: false, aborted: false, code: response && response.code };
        }

        const html = (response.data || '').toString();
        if (!html || html.length < 500) {
            console.log(`[WEB-RENDERER] ⚠️ Google Cache: HTML insuficiente (${html.length})`);
            return { data: null, blocked: false, aborted: false };
        }

        // Parsear HTML com cheerio
        const $ = cheerio.load(html);
        $('script, style, noscript, iframe').remove();

        const text = $('body').text().replace(/\s+/g, ' ').trim();

        // Extrair links (filtrados pela validação SSRF)
        const links = extractAllLinks($, safeTargetUrl);

        console.log(`[WEB-RENDERER] ✅ Google Cache OK | html=${html.length} | text=${text.length} | links=${links.length}`);
        return { data: { text, html, links }, blocked: false, aborted: false, normalizedTargetUrl: safeTargetUrl };

    } catch (err) {
        if (err && (err.blocked || err.aborted)) {
            return {
                data: null,
                blocked: Boolean(err.blocked),
                aborted: true,
                code: err.code || 'SSRF_BLOCKED',
                error: err.publicMessage || 'Google Cache bloqueado'
            };
        }
        console.log(`[WEB-RENDERER] ⚠️ Google Cache falhou: ${err.message}`);
        return { data: null, blocked: false, aborted: false };
    }
}

/**
 * Tenta extrair via Google Cache (HTML pré-renderizado)
 */
async function extractWithGoogleCache(url, options = {}) {
    const res = await _fetchGoogleCacheWithStatus(url, options);
    return res.data;
}

async function _fetchJinaReaderWithStatus(url, options = {}) {
    const ssrfOpts = buildExtractorSsrfOpts(options);
    const targetCheck = await resolveAndVerifyPublicUrl(url, ssrfOpts);
    if (!targetCheck.ok) {
        console.warn(`[WEB-RENDERER] 🚫 Jina Reader abortado — destino bloqueado (${targetCheck.code || 'SSRF_BLOCKED'})`);
        return {
            data: null,
            blocked: true,
            aborted: true,
            code: targetCheck.code || 'SSRF_BLOCKED',
            error: targetCheck.error || 'URL bloqueada por política de segurança'
        };
    }

    const enabledState = isRemoteReaderEnabled('jina-reader', options);
    if (!enabledState.enabled) {
        console.log(`[WEB-RENDERER] ⏩ Jina Reader desabilitado (${enabledState.code})`);
        return {
            data: null,
            blocked: false,
            aborted: false,
            skipped: true,
            code: enabledState.code,
            error: enabledState.reason
        };
    }

    const privacyCheck = inspectUrlSensitivityForRemoteReader(url, options);
    if (!privacyCheck.eligible) {
        console.log(`[WEB-RENDERER] 🔒 Jina Reader ignorado pela política de privacidade (${privacyCheck.code}) em ${sanitizeLogUrl(targetCheck.normalizedUrl)}`);
        return {
            data: null,
            blocked: Boolean(privacyCheck.ssrfBlocked),
            aborted: Boolean(privacyCheck.ssrfBlocked),
            skipped: !privacyCheck.ssrfBlocked,
            code: privacyCheck.code,
            error: privacyCheck.reason
        };
    }

    const safeTargetUrl = privacyCheck.canonicalTargetUrl;
    const fetchFn = options.safeFetchPublicUrl || safeFetchPublicUrl;

    try {
        const jinaUrl = buildJinaReaderUrl(safeTargetUrl);
        console.log(`[WEB-RENDERER] 🌐 Tentando Jina Reader para: ${sanitizeLogUrl(safeTargetUrl)}`);

        const response = await fetchFn(jinaUrl, {
            ...ssrfOpts,
            timeout: options.timeout || 20000,
            maxRedirects: Number.isInteger(options.maxRedirects) ? options.maxRedirects : 3,
            maxBytes: options.maxBytes || MAX_JINA_READER_BYTES,
            validateHopUrl: createStrictServiceOriginHopValidator(JINA_READER_ORIGIN, 'Jina Reader'),
            headers: {
                'Accept': 'text/plain',
                'User-Agent': 'Mozilla/5.0 (compatible; LinkMagico-Bot/7.0)'
            }
        });

        if (!response || !response.ok) {
            const sec = getExtractionSecurityState(response);
            if (sec.halted || (response && response.code === 'ERR_RESPONSE_TOO_LARGE')) {
                return {
                    data: null,
                    blocked: Boolean(response && response.blocked),
                    aborted: true,
                    code: (response && response.code) || 'SSRF_BLOCKED',
                    error: (response && response.error) || 'Consulta Jina Reader bloqueada'
                };
            }
            console.log(`[WEB-RENDERER] ⚠️ Jina Reader indisponível: ${(response && (response.code || 'erro')) || 'erro'}`);
            return { data: null, blocked: false, aborted: false, code: response && response.code };
        }

        const text = (response.data || '').toString().trim();

        if (!text || text.length < 100) {
            console.log(`[WEB-RENDERER] ⚠️ Jina: texto insuficiente (${text.length})`);
            return { data: null, blocked: false, aborted: false };
        }

        // Extrair links do markdown + URLs brutas, filtrando com validação SSRF
        const links = [];
        const seen = new Set();
        const addJinaLink = (rawHref, linkText) => {
            const validHref = filterValidPublicUrl(rawHref);
            if (!validHref || seen.has(validHref)) return;
            seen.add(validHref);
            links.push({ text: (linkText || '').trim().substring(0, 100), href: validHref });
        };

        const linkRegex = /\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g;
        let match;
        while ((match = linkRegex.exec(text)) !== null) {
            addJinaLink(match[2], match[1]);
        }
        const urlRegex = /https?:\/\/[^\s"'<>()\[\]{}]+/g;
        (text.match(urlRegex) || []).forEach(u => {
            addJinaLink(u, '');
        });

        console.log(`[WEB-RENDERER] ✅ Jina OK | text=${text.length} | links=${links.length}`);
        return { data: { text, links }, blocked: false, aborted: false, normalizedTargetUrl: safeTargetUrl };

    } catch (err) {
        if (err && (err.blocked || err.aborted)) {
            return {
                data: null,
                blocked: Boolean(err.blocked),
                aborted: true,
                code: err.code || 'SSRF_BLOCKED',
                error: err.publicMessage || 'Jina Reader bloqueado'
            };
        }
        console.log(`[WEB-RENDERER] ⚠️ Jina falhou: ${err.message}`);
        return { data: null, blocked: false, aborted: false };
    }
}

/**
 * Tenta extrair via Jina Reader API (renderização remota)
 */
async function extractWithJinaReader(url, options = {}) {
    const res = await _fetchJinaReaderWithStatus(url, options);
    return res.data;
}

// ═══════════════════════════════════════════════════════════════════
// 🔗 EXTRAÇÃO AGRESSIVA DE LINKS (href + onclick + URLs em texto)
// ═══════════════════════════════════════════════════════════════════

/**
 * Extrai TODOS os links possíveis de um HTML parseado pelo cheerio
 * Inclui: <a href>, onclick="...url...", URLs em texto (somente HTTP/HTTPS públicos válidos)
 */
function extractAllLinks($, inputUrl) {
    const links = [];
    const seen = new Set();

    function addLink(href, text) {
        const validHref = filterValidPublicUrl(href, inputUrl);
        if (!validHref || seen.has(validHref)) return;
        seen.add(validHref);
        links.push({ href: validHref, text: (text || '').trim().substring(0, 100) });
    }

    // 1. <a href> tradicionais
    $('a[href]').each((_, el) => {
        const href = ($(el).attr('href') || '').trim();
        const text = $(el).text();
        addLink(href, text);
    });

    // 2. onclick handlers com URLs
    $('[onclick]').each((_, el) => {
        const onclick = $(el).attr('onclick') || '';
        const urlMatches = onclick.match(/https?:\/\/[^\s"'<>()]+/g);
        if (urlMatches) {
            urlMatches.forEach(u => addLink(u, 'onclick'));
        }
        // window.open('url') ou location.href='url'
        const openMatch = onclick.match(/(?:window\.open|location\.href|location\.assign)\s*\(\s*['"](https?:\/\/[^'"]+)['"]/);
        if (openMatch) addLink(openMatch[1], 'onclick-redirect');
    });

    // 3. data-href, data-url, data-link
    $('[data-href], [data-url], [data-link]').each((_, el) => {
        ['data-href', 'data-url', 'data-link'].forEach(attr => {
            const val = ($(el).attr(attr) || '').trim();
            if (val) addLink(val, 'data-attr');
        });
    });

    // 4. URLs brutas no body text
    const bodyText = $('body').text() || '';
    const urlsInText = bodyText.match(/https?:\/\/[^\s"'<>()\[\]{}]+/g) || [];
    urlsInText.forEach(u => addLink(u, 'text-url'));

    // 5. <button> e <input> com URLs em value/formaction
    $('button[formaction], input[formaction]').each((_, el) => {
        const action = ($(el).attr('formaction') || '').trim();
        if (action) addLink(action, 'formaction');
    });

    return links;
}

// ═══════════════════════════════════════════════════════════════════
// CACHE ISOLADO POR CONTEXTO (URL canônica + query + tenant + assistente + config)
// ═══════════════════════════════════════════════════════════════════

const _puppeteerCache = new Map();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutos

function hashForCache(val) {
    return crypto.createHash('sha256').update(String(val || '')).digest('hex');
}

function canonicalizeCacheUrl(rawUrl) {
    const validUrl = filterValidPublicUrl(rawUrl);
    if (!validUrl) return null;
    try {
        const parsed = new URL(validUrl);
        parsed.hash = '';
        return parsed.toString();
    } catch (_) {
        return null;
    }
}

function cloneCacheEntry(data) {
    if (!data || typeof data !== 'object') return data;
    try {
        return JSON.parse(JSON.stringify(data));
    } catch (_) {
        return { ...data };
    }
}

function computePageSeedFingerprint(pageData) {
    if (!pageData || typeof pageData !== 'object') return 'none';
    const seed = {
        cleanText: typeof pageData.cleanText === 'string' ? pageData.cleanText : '',
        title: typeof pageData.title === 'string' ? pageData.title : '',
        description: typeof pageData.description === 'string' ? pageData.description : '',
        checkoutLink: typeof pageData.checkoutLink === 'string' ? pageData.checkoutLink : '',
        whatsappLink: typeof pageData.whatsappLink === 'string' ? pageData.whatsappLink : '',
        customInstructions: typeof pageData.custom_instructions === 'string' ? pageData.custom_instructions : '',
        faqCount: Array.isArray(pageData.faq) ? pageData.faq.length : 0,
        discoveredCount: Array.isArray(pageData.discoveredLinks) ? pageData.discoveredLinks.length : 0
    };
    return hashForCache(JSON.stringify(seed));
}

const _internalCacheContexts = new WeakSet();

function buildCacheContext(context = {}, pageData = null, hasParseHtmlFn = undefined) {
    const ctx = (context && typeof context === 'object') ? context : {};
    const alreadyNormalized = _internalCacheContexts.has(ctx);
    const hasSpoofedInternalBrand = !alreadyNormalized && (
        Object.prototype.hasOwnProperty.call(ctx, '_ctxVersion') ||
        Object.prototype.hasOwnProperty.call(ctx, '__internalCacheContext') ||
        ctx._ctxVersion !== undefined
    );

    if (hasSpoofedInternalBrand) {
        const spoofedNormalized = {
            isAuthenticated: true,
            uncacheable: true,
            tenantScope: 'auth:unscoped',
            assistantScope: '',
            salesScope: '|',
            pageSeedHash: pageData ? computePageSeedFingerprint(pageData) : 'none',
            hasParseHtml: hasParseHtmlFn !== undefined ? Boolean(hasParseHtmlFn) : false,
            allowRemoteReaders: false,
            allowGoogleCache: false,
            allowJinaReader: false,
            allowQueryToRemoteReaders: false,
            allowLocalPuppeteer: true,
            featurePuppeteer: process.env.FEATURE_PUPPETEER === 'true'
        };
        _internalCacheContexts.add(spoofedNormalized);
        return spoofedNormalized;
    }

    if (alreadyNormalized) {
        const resolvedHasParseHtml = hasParseHtmlFn !== undefined
            ? Boolean(hasParseHtmlFn)
            : Boolean(ctx.hasParseHtml);
        const preservedPageSeedHash = pageData
            ? computePageSeedFingerprint(pageData)
            : (typeof ctx.pageSeedHash === 'string' && ctx.pageSeedHash ? ctx.pageSeedHash : 'none');

        const clonedNormalized = {
            isAuthenticated: Boolean(ctx.isAuthenticated),
            uncacheable: Boolean(ctx.uncacheable || (ctx.isAuthenticated && ctx.tenantScope === 'public') || ctx.tenantScope === 'auth:unscoped'),
            tenantScope: ctx.tenantScope || (ctx.isAuthenticated ? 'auth:unscoped' : 'public'),
            assistantScope: typeof ctx.assistantScope === 'string' ? ctx.assistantScope : '',
            salesScope: typeof ctx.salesScope === 'string' ? ctx.salesScope : '|',
            pageSeedHash: preservedPageSeedHash,
            hasParseHtml: resolvedHasParseHtml,
            allowRemoteReaders: Boolean(ctx.allowRemoteReaders),
            allowGoogleCache: Boolean(ctx.allowGoogleCache),
            allowJinaReader: Boolean(ctx.allowJinaReader),
            allowQueryToRemoteReaders: ctx.allowQueryToRemoteReaders === false
                ? false
                : Boolean(ctx.allowQueryToRemoteReaders),
            allowLocalPuppeteer: ctx.allowLocalPuppeteer !== false,
            featurePuppeteer: Boolean(ctx.featurePuppeteer)
        };
        _internalCacheContexts.add(clonedNormalized);
        return clonedNormalized;
    }

    const tenantRaw = ctx.tenantId || ctx.tenantUuid ||
        (pageData && (pageData.tenantId || pageData.tenantUuid)) || null;
    const apiKeyRaw = ctx.apiKey || (pageData && pageData.apiKey) || null;
    const isAuthenticated = Boolean(
        ctx.authenticated === true ||
        ctx.requireAuthIdentity === true ||
        ctx.isPublicVisitor === false
    );

    let tenantScope;
    let uncacheable = false;
    if (tenantRaw) {
        tenantScope = `tenant:${String(tenantRaw).trim()}`;
    } else if (apiKeyRaw) {
        tenantScope = `key:${hashForCache(String(apiKeyRaw).trim())}`;
    } else if (isAuthenticated) {
        // Ausência de identidade autenticada nunca pode converter contexto autenticado em cache público
        tenantScope = 'auth:unscoped';
        uncacheable = true;
    } else {
        tenantScope = 'public';
    }

    const assistantRaw = ctx.assistantId || ctx.shortCode || ctx.chatbotId ||
        (pageData && (pageData.assistantId || pageData.shortCode || pageData.chatbotId)) || null;
    const assistantScope = assistantRaw !== null && assistantRaw !== undefined && String(assistantRaw).trim() !== ''
        ? String(assistantRaw).trim()
        : '';

    const salesMode = String(ctx.salesMode || (pageData && pageData.salesMode) || '');
    const salesPreset = String(ctx.salesPreset || (pageData && pageData.salesPreset) || '');
    const salesScope = `${salesMode}|${salesPreset}`;

    const pageSeedHash = pageData ? computePageSeedFingerprint(pageData) : 'none';
    const resolvedHasParseHtml = hasParseHtmlFn !== undefined
        ? Boolean(hasParseHtmlFn)
        : (ctx.hasParseHtml !== undefined ? Boolean(ctx.hasParseHtml) : false);

    const allowQueryToRemoteReaders = ctx.allowQueryToRemoteReaders === false
        ? false
        : Boolean(ctx.allowQueryToRemoteReaders === true || process.env.REMOTE_READER_ALLOW_QUERY === 'true');

    const normalized = {
        isAuthenticated,
        uncacheable,
        tenantScope,
        assistantScope,
        salesScope,
        pageSeedHash,
        hasParseHtml: resolvedHasParseHtml,
        allowRemoteReaders: isRemoteReaderEnabled('all', ctx).enabled,
        allowGoogleCache: isRemoteReaderEnabled('google-cache', ctx).enabled,
        allowJinaReader: isRemoteReaderEnabled('jina-reader', ctx).enabled,
        allowQueryToRemoteReaders,
        allowLocalPuppeteer: ctx.allowLocalPuppeteer !== false,
        featurePuppeteer: process.env.FEATURE_PUPPETEER === 'true'
    };
    _internalCacheContexts.add(normalized);
    return normalized;
}

function buildCacheKey(url, context = {}) {
    const canonicalUrl = canonicalizeCacheUrl(url);
    if (!canonicalUrl) return null;
    const ctx = (context && typeof context === 'object') ? context : {};
    const normCtx = (_internalCacheContexts.has(ctx) && !ctx.pageData)
        ? ctx
        : buildCacheContext(ctx, ctx.pageData || null, ctx.hasParseHtml);
    if (normCtx.uncacheable) return null;
    return hashForCache(JSON.stringify({
        v: EXTRACTOR_CACHE_VERSION,
        url: canonicalUrl,
        tenantScope: normCtx.tenantScope,
        assistantScope: normCtx.assistantScope,
        salesScope: normCtx.salesScope,
        pageSeedHash: normCtx.pageSeedHash,
        hasParseHtml: normCtx.hasParseHtml,
        allowRemoteReaders: normCtx.allowRemoteReaders,
        allowGoogleCache: normCtx.allowGoogleCache,
        allowJinaReader: normCtx.allowJinaReader,
        allowQueryToRemoteReaders: normCtx.allowQueryToRemoteReaders,
        allowLocalPuppeteer: normCtx.allowLocalPuppeteer,
        featurePuppeteer: normCtx.featurePuppeteer
    }));
}

function isCacheableFallbackResult(data) {
    if (!data || typeof data !== 'object') return false;
    const sec = getExtractionSecurityState(data);
    if (sec.halted || sec.partialFailure || sec.secondaryBlocked || sec.secondaryAborted) return false;
    if (data.blocked || data.aborted || data.error) return false;
    if (data.method === 'blocked' || data.method === 'failed') return false;
    if (data._puppeteerFallback && !data._puppeteerFallback.used) return false;

    const hasText = typeof data.cleanText === 'string' && data.cleanText.trim().length > 0;
    const hasCheckout = typeof data.checkoutLink === 'string' && Boolean(filterValidPublicUrl(data.checkoutLink));
    const hasWa = typeof data.whatsappLink === 'string' && Boolean(filterValidPublicUrl(data.whatsappLink));
    const hasLinks = Array.isArray(data.discoveredLinks) && data.discoveredLinks.length > 0;
    const hasFaq = Array.isArray(data.faq) && data.faq.length > 0;
    return hasText || hasCheckout || hasWa || hasLinks || hasFaq;
}

function getCached(url, context = {}) {
    const key = buildCacheKey(url, context);
    if (!key) return null;
    const entry = _puppeteerCache.get(key);
    if (!entry) return null;
    if (!isCacheableFallbackResult(entry.data)) {
        _puppeteerCache.delete(key);
        return null;
    }
    const effectiveTtl = (Number.isInteger(context.ttlMs) && context.ttlMs > 0)
        ? Math.min(context.ttlMs, entry.ttlMs || CACHE_TTL)
        : (entry.ttlMs || CACHE_TTL);
    if ((Date.now() - entry.timestamp) > effectiveTtl) {
        _puppeteerCache.delete(key);
        return null;
    }
    // Atualiza ordem LRU
    _puppeteerCache.delete(key);
    _puppeteerCache.set(key, entry);
    return cloneCacheEntry(entry.data);
}

function setCache(url, data, context = {}) {
    const key = buildCacheKey(url, context);
    if (!key || !isCacheableFallbackResult(data)) return false;

    const now = Date.now();
    for (const [existingKey, existingEntry] of _puppeteerCache.entries()) {
        if ((now - existingEntry.timestamp) > (existingEntry.ttlMs || CACHE_TTL)) {
            _puppeteerCache.delete(existingKey);
        }
    }

    const ttlMs = (Number.isInteger(context.ttlMs) && context.ttlMs > 0)
        ? context.ttlMs
        : CACHE_TTL;

    if (_puppeteerCache.has(key)) {
        _puppeteerCache.delete(key);
    }
    _puppeteerCache.set(key, {
        data: cloneCacheEntry(data),
        timestamp: now,
        ttlMs
    });

    while (_puppeteerCache.size > 50) {
        const oldestKey = _puppeteerCache.keys().next().value;
        if (!oldestKey) break;
        _puppeteerCache.delete(oldestKey);
    }
    return true;
}

function invalidateCached(url, context = {}) {
    const key = buildCacheKey(url, context);
    if (!key) return false;
    return _puppeteerCache.delete(key);
}

function _clearPuppeteerCache() {
    _puppeteerCache.clear();
}

// ═══════════════════════════════════════════════════════════════════
// LIMITADOR DE CONCORRÊNCIA (CRÍTICO em produção)
// ═══════════════════════════════════════════════════════════════════

const _queue = [];
let _active = 0;
const MAX_CONCURRENT = 2;

function runWithLimit(fn) {
    return new Promise((resolve, reject) => {
        _queue.push({ fn, resolve, reject });
        _processQueue();
    });
}

async function _processQueue() {
    if (_active >= MAX_CONCURRENT || _queue.length === 0) return;
    const job = _queue.shift();
    _active++;
    try {
        const result = await job.fn();
        job.resolve(result);
    } catch (err) {
        job.reject(err);
    } finally {
        _active--;
        _processQueue();
    }
}

// ═══════════════════════════════════════════════════════════════════
// DECISÃO: QUANDO acionar fallback? (MAIS AGRESSIVO)
// ═══════════════════════════════════════════════════════════════════

/**
 * Determina se a extração precisa de fallback
 * CRITÉRIOS EXPANDIDOS: texto curto OU sem checkout OU sem whatsapp
 */
function shouldUsePuppeteer(pageData) {
    if (!pageData) return true;
    if (pageData.blocked || pageData.aborted) return false;

    const textLength = (pageData.cleanText || '').length;

    // Texto muito curto → SPA/JS-heavy
    if (textLength < 200) return true;

    // Sem checkout E sem WhatsApp → provavelmente faltou renderizar
    if (!pageData.checkoutLink && !pageData.whatsappLink) return true;

    // Texto curto + sem checkout → alto risco de SPA
    if (textLength < 500 && !pageData.checkoutLink) return true;

    // Extração falhou explicitamente
    if (pageData.method === 'fallback' || pageData.error) return true;

    // V18 Guard detectou falha
    if (pageData._extractionGuard) {
        const guard = pageData._extractionGuard;
        if (guard.status === 'failed') return true;
        if (guard.confidence < 30) return true;
    }

    return false;
}

// ═══════════════════════════════════════════════════════════════════
// EXTRAÇÃO COM PUPPETEER (AUTO-SCROLL + DELAY + EXTRAÇÃO AGRESSIVA)
// ═══════════════════════════════════════════════════════════════════

function createPuppeteerAbortError(signal, fallbackMsg = 'Extração Puppeteer cancelada por timeout') {
    const reason = signal && signal.reason;
    const msg = (reason instanceof Error && reason.message) ? reason.message : fallbackMsg;
    const err = new Error(msg);
    err.code = 'ETIMEDOUT';
    err.aborted = true;
    return err;
}

function waitWithAbortSignal(ms, signal) {
    if (signal && signal.aborted) {
        return Promise.reject(createPuppeteerAbortError(signal));
    }
    return new Promise((resolve, reject) => {
        let settled = false;
        let timerId = null;
        let abortHandler = null;
        const cleanup = () => {
            if (timerId) {
                clearTimeout(timerId);
                timerId = null;
            }
            if (signal && abortHandler && typeof signal.removeEventListener === 'function') {
                signal.removeEventListener('abort', abortHandler);
            }
            abortHandler = null;
        };
        if (signal && typeof signal.addEventListener === 'function') {
            abortHandler = () => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(createPuppeteerAbortError(signal));
            };
            signal.addEventListener('abort', abortHandler, { once: true });
        }
        timerId = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve();
        }, ms);
        if (typeof timerId.unref === 'function') timerId.unref();
    });
}

/**
 * Extrai conteúdo de página JS-heavy usando Puppeteer
 * Com auto-scroll + delay pós-load + extração de onclick/data-attrs
 */
async function extractWithPuppeteer(url, options = {}) {
    const ppSignal = options.signal || null;
    if (ppSignal && ppSignal.aborted) {
        throw createPuppeteerAbortError(ppSignal, 'Extração Puppeteer cancelada antes de iniciar');
    }

    const ssrfOpts = buildExtractorSsrfOpts(options);
    const targetCheck = await resolveAndVerifyPublicUrl(url, ssrfOpts);
    if (ppSignal && ppSignal.aborted) {
        throw createPuppeteerAbortError(ppSignal);
    }
    if (!targetCheck.ok) {
        console.warn(`[PUPPETEER-EXTRACT] 🚫 URL bloqueada antes de abrir browser (${targetCheck.code || 'SSRF_BLOCKED'})`);
        return null;
    }
    url = targetCheck.normalizedUrl;

    if (!isAvailable()) {
        console.log('[PUPPETEER-EXTRACT] ⚠️ Puppeteer não disponível');
        return null;
    }

    const browser = await getBrowser();
    if (!browser) return null;
    if (ppSignal && ppSignal.aborted) {
        throw createPuppeteerAbortError(ppSignal);
    }

    let page = null;
    let abortHandler = null;
    try {
        page = await browser.newPage();
        if (ppSignal && typeof ppSignal.addEventListener === 'function') {
            abortHandler = () => {
                if (page) {
                    const closingPage = page;
                    page = null;
                    Promise.resolve(closingPage.close()).catch(() => {});
                }
            };
            ppSignal.addEventListener('abort', abortHandler, { once: true });
            if (ppSignal.aborted) {
                abortHandler();
                throw createPuppeteerAbortError(ppSignal);
            }
        }

        // Bloquear recursos pesados (performance) + contenção SSRF (A7-B2B)
        await page.setRequestInterception(true);
        const _ssrfHandler = _createSsrfHandler();
        page.on('request', _ssrfHandler);

        await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

        // Navegação: domcontentloaded (rápido) + delay manual para JS
        // networkidle2 FALHA em SPAs pesadas (nunca para de fazer requests)
        try {
            await page.goto(url, {
                waitUntil: 'domcontentloaded',
                timeout: 25000
            });
        } catch (navErr) {
            if (ppSignal && ppSignal.aborted) {
                throw createPuppeteerAbortError(ppSignal);
            }
            // Fallback: se até domcontentloaded falhar, tenta com load
            console.log(`[PUPPETEER-EXTRACT] ⚠️ domcontentloaded timeout, tentando com load...`);
            await page.goto(url, {
                waitUntil: 'load',
                timeout: 20000
            });
        }
        if (ppSignal && ppSignal.aborted) {
            throw createPuppeteerAbortError(ppSignal);
        }

        // ⏳ Espera para o JS do SPA montar o DOM (cancelável por AbortSignal sem vazar timer)
        await waitWithAbortSignal(5000, ppSignal);

        // ⚡ AUTO-SCROLL — força lazy-loading de conteúdo
        await page.evaluate(async () => {
            await new Promise((resolve) => {
                let totalHeight = 0;
                const distance = 300;
                const timer = setInterval(() => {
                    const scrollHeight = document.body.scrollHeight;
                    window.scrollBy(0, distance);
                    totalHeight += distance;
                    if (totalHeight >= scrollHeight || totalHeight > 5000) {
                        clearInterval(timer);
                        resolve();
                    }
                }, 100);
            });
        });
        if (ppSignal && ppSignal.aborted) {
            throw createPuppeteerAbortError(ppSignal);
        }

        // ⏳ Delay pós-scroll cancelável — dá tempo pro JS carregar conteúdo lazy
        await waitWithAbortSignal(3000, ppSignal);

        // Extrair HTML completo
        const html = await page.content();
        if (ppSignal && ppSignal.aborted) {
            throw createPuppeteerAbortError(ppSignal);
        }

        // 🔗 EXTRAÇÃO AGRESSIVA DE LINKS
        const links = await page.evaluate(() => {
            const result = [];
            const seen = new Set();

            function addLink(href, text) {
                if (!href || !href.startsWith('http') || seen.has(href)) return;
                seen.add(href);
                result.push({ href, text: (text || '').trim().substring(0, 100) });
            }

            // <a href>
            document.querySelectorAll('a[href]').forEach(a => {
                addLink(a.href, a.innerText);
            });

            // onclick com URLs
            document.querySelectorAll('[onclick]').forEach(el => {
                const onclick = el.getAttribute('onclick') || '';
                const urls = onclick.match(/https?:\/\/[^\s"'<>()]+/g);
                if (urls) urls.forEach(u => addLink(u, 'onclick'));
            });

            // data-href, data-url, data-link
            document.querySelectorAll('[data-href], [data-url], [data-link]').forEach(el => {
                ['data-href', 'data-url', 'data-link'].forEach(attr => {
                    const val = el.getAttribute(attr) || '';
                    if (val.startsWith('http')) addLink(val, 'data-attr');
                });
            });

            // URLs no body text
            const bodyText = document.body?.innerText || '';
            const textUrls = bodyText.match(/https?:\/\/[^\s"'<>()\[\]{}]+/g) || [];
            textUrls.forEach(u => addLink(u, 'text-url'));

            return result;
        });

        // Extrair texto visível
        const text = await page.evaluate(() => {
            const elements = document.querySelectorAll('h1, h2, h3, h4, p, li, span, div, td, th, label, button, a');
            const texts = new Set();
            elements.forEach(el => {
                const t = (el.innerText || '').trim();
                if (t.length > 15 && t.length < 1000) {
                    texts.add(t);
                }
            });
            return Array.from(texts).join('\n');
        });

        if (ppSignal && ppSignal.aborted) {
            throw createPuppeteerAbortError(ppSignal);
        }

        console.log(`[PUPPETEER-EXTRACT] ✅ Extração OK | url=${sanitizeLogUrl(url)} | html=${html.length} | links=${links.length} | text=${text.length}`);
        console.log('[PUPPETEER] text length:', text.length);
        console.log('[PUPPETEER] links found:', links.length);
        console.log('[PUPPETEER] sample links:', JSON.stringify(links.slice(0, 5).map(l => sanitizeLogUrl(l.href))));
        if (text.length > 0) {
            console.log('[PUPPETEER] text preview:', text.substring(0, 200));
        }
        return { html, links, text };

    } catch (err) {
        if ((ppSignal && ppSignal.aborted) || (err && err.aborted)) {
            throw (err && err.aborted) ? err : createPuppeteerAbortError(ppSignal);
        }
        console.error(`[PUPPETEER-EXTRACT] ❌ Erro: ${err.message} | url=${sanitizeLogUrl(url)}`);
        return null;
    } finally {
        if (ppSignal && abortHandler && typeof ppSignal.removeEventListener === 'function') {
            ppSignal.removeEventListener('abort', abortHandler);
        }
        abortHandler = null;
        if (page) {
            const closingPage = page;
            page = null;
            try { await closingPage.close(); } catch (_) {}
        }
    }
}

// ═══════════════════════════════════════════════════════════════════
// FUNÇÃO PRINCIPAL: Extração com fallback cascata
// ═══════════════════════════════════════════════════════════════════

/**
 * Tenta enriquecer pageData usando fallbacks progressivos:
 *   1. Google Cache (rápido, sem deps)
 *   2. Jina Reader (renderização remota)
 *   3. Puppeteer local (se disponível)
 */
async function enrichWithPuppeteerFallback(url, pageData, parseHtmlFn, options = {}) {
    const buildHaltedReturn = (blocked, code, errorMessage) => {
        const out = {
            ...(pageData && typeof pageData === 'object' ? pageData : {})
        };
        stripUrlFieldsFromNode(out, { clearAll: true });
        out.url = '';
        out.blocked = Boolean(blocked);
        out.aborted = true;
        if (out.blocked) {
            out.blockedCode = code || 'SSRF_BLOCKED';
        }
        out.errorCode = code || (out.blocked ? 'SSRF_BLOCKED' : 'EXTRACTION_ABORTED');
        out.error = errorMessage || 'Fallback interrompido por política de segurança';
        return out;
    };

    try {
        // Nunca acionar fallback ou consultar cache quando já bloqueado/abortado
        const initialSec = getExtractionSecurityState(pageData);
        if (initialSec.halted || (pageData && (pageData.blocked || pageData.aborted))) {
            return pageData;
        }

        // Verificar feature flag
        if (process.env.FEATURE_PUPPETEER !== 'true') {
            return pageData;
        }

        const extSignal = options.signal || null;
        const isFallbackAborted = () => Boolean(extSignal && extSignal.aborted);

        // Verificar se precisa de fallback
        if (!shouldUsePuppeteer(pageData)) {
            return pageData;
        }
        if (isFallbackAborted()) {
            return buildHaltedReturn(false, 'ETIMEDOUT', 'Extração cancelada por timeout');
        }

        // Validar URL de destino antes de consultar cache, Google Cache, Jina Reader ou Puppeteer
        const ssrfOpts = buildExtractorSsrfOpts(options);
        const targetCheck = await resolveAndVerifyPublicUrl(url, ssrfOpts);
        if (isFallbackAborted()) {
            return buildHaltedReturn(false, 'ETIMEDOUT', 'Extração cancelada por timeout');
        }
        if (!targetCheck.ok) {
            console.warn(`[PUPPETEER-FALLBACK] 🚫 Destino bloqueado (${targetCheck.code || 'SSRF_BLOCKED'}) — fallback abortado`);
            return buildHaltedReturn(true, targetCheck.code || 'SSRF_BLOCKED', targetCheck.error || 'URL bloqueada por política de segurança');
        }

        const safeUrl = targetCheck.normalizedUrl;
        const cacheContext = buildCacheContext(options, pageData, Boolean(parseHtmlFn));

        // Verificar cache (apenas para URL + contexto validados e nunca bloqueado)
        if (!options.bypassCache) {
            const cached = getCached(safeUrl, cacheContext);
            if (cached) {
                console.log(`[PUPPETEER-FALLBACK] 📦 Cache hit para ${sanitizeLogUrl(safeUrl)}`);
                return cached;
            }
        }

        console.log(`[PUPPETEER-FALLBACK] 🔁 Acionado para ${sanitizeLogUrl(safeUrl)} | text=${(pageData.cleanText || '').length} | checkout=${!!pageData.checkoutLink} | wa=${!!pageData.whatsappLink}`);

        // ════════════════════════════════════════════════════════
        // CASCATA DE FALLBACKS
        // ════════════════════════════════════════════════════════
        let fallbackData = null;

        // PASSO 1: Google Cache (rápido, sem deps, HTML renderizado)
        const googleRes = await _fetchGoogleCacheWithStatus(safeUrl, options);
        if (isFallbackAborted()) {
            return buildHaltedReturn(false, 'ETIMEDOUT', 'Extração cancelada por timeout');
        }
        if (googleRes.blocked || googleRes.aborted) {
            console.warn(`[PUPPETEER-FALLBACK] 🚫 Google Cache abortado (${googleRes.code || 'SSRF_OR_ABORT'}) — interrompendo cascata`);
            return buildHaltedReturn(googleRes.blocked, googleRes.code, googleRes.error);
        }
        const googleData = googleRes.data;
        if (googleData && googleData.text && googleData.text.length > 200) {
            fallbackData = googleData;
            fallbackData._source = 'google-cache';
            console.log('[PUPPETEER] ✅ google-cache text length:', googleData.text.length);
            console.log('[PUPPETEER] ✅ google-cache links found:', googleData.links.length);
        }

        // PASSO 2: Jina Reader (se Google Cache não retornou dados e não bloqueou/abortou)
        if (!fallbackData) {
            if (isFallbackAborted()) {
                return buildHaltedReturn(false, 'ETIMEDOUT', 'Extração cancelada por timeout');
            }
            const jinaRes = await _fetchJinaReaderWithStatus(safeUrl, options);
            if (isFallbackAborted()) {
                return buildHaltedReturn(false, 'ETIMEDOUT', 'Extração cancelada por timeout');
            }
            if (jinaRes.blocked || jinaRes.aborted) {
                console.warn(`[PUPPETEER-FALLBACK] 🚫 Jina Reader abortado (${jinaRes.code || 'SSRF_OR_ABORT'}) — interrompendo cascata`);
                return buildHaltedReturn(jinaRes.blocked, jinaRes.code, jinaRes.error);
            }
            const jinaData = jinaRes.data;
            if (jinaData && jinaData.text && jinaData.text.length > 200) {
                fallbackData = jinaData;
                fallbackData._source = 'jina-reader';
                console.log('[PUPPETEER] ✅ jina-reader text length:', jinaData.text.length);
                console.log('[PUPPETEER] ✅ jina-reader links found:', jinaData.links.length);
            }
        }

        // PASSO 3: Puppeteer local — executa SOMENTE se não houve bloqueio
        const _imageExts = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico', '.bmp'];
        const _hasUsefulLinks = fallbackData && fallbackData.links && fallbackData.links.some(l => {
            const h = (l.href || '').toLowerCase();
            const t = (l.text || '').toLowerCase();
            if (!filterValidPublicUrl(l.href)) return false;
            // Ignorar links de imagem (alt text "Botão de WhatsApp" NÃO é um link de WhatsApp)
            if (_imageExts.some(ext => h.includes(ext))) return false;
            // Ignorar links internos do mesmo domínio que são assets
            if (h.includes('/_next/') || h.includes('/img/') || h.includes('/assets/') || h.includes('/uploads/')) return false;

            return h.includes('hotmart') || h.includes('kiwify') || h.includes('checkout') ||
                   h.includes('wa.me') || h.includes('whatsapp.com') || h.includes('/pricing') ||
                   h.includes('/planos') || h.includes('/plans') || h.includes('/subscribe') ||
                   t.includes('comprar') || t.includes('começar') || t.includes('assinar') ||
                   t.includes('plano') || t.includes('checkout');
        });
        const _needsPuppeteerLinks = !pageData.checkoutLink && !pageData.whatsappLink && !_hasUsefulLinks;
        const ppFn = options.extractWithPuppeteerFn || ((target) => extractWithPuppeteer(target, options));
        const ppAvailable = typeof options.isPuppeteerAvailable === 'function'
            ? options.isPuppeteerAvailable()
            : isAvailable();

        console.log(`[PUPPETEER-CASCADE] 🔍 Decisão Puppeteer local: hasUsefulLinks=${_hasUsefulLinks} | needsLinks=${_needsPuppeteerLinks} | available=${ppAvailable} | fallbackData=${!!fallbackData}`);

        if ((!fallbackData || _needsPuppeteerLinks) && ppAvailable) {
            if (isFallbackAborted()) {
                return buildHaltedReturn(false, 'ETIMEDOUT', 'Extração cancelada por timeout');
            }
            console.log(`[PUPPETEER] 🔄 Tentando Puppeteer local... | motivo=${!fallbackData ? 'sem-dados' : 'links-insuficientes'}`);
            try {
                const puppeteerData = await runWithLimit(() => {
                    if (isFallbackAborted()) {
                        throw createPuppeteerAbortError(extSignal, 'Extração Puppeteer cancelada na fila');
                    }
                    return ppFn(safeUrl);
                });
                if (isFallbackAborted()) {
                    return buildHaltedReturn(false, 'ETIMEDOUT', 'Extração cancelada por timeout');
                }
                if (puppeteerData && (puppeteerData.blocked || puppeteerData.aborted)) {
                    return buildHaltedReturn(puppeteerData.blocked, puppeteerData.blockedCode || puppeteerData.errorCode, puppeteerData.error);
                }
                if (puppeteerData) {
                    if (!fallbackData) {
                        fallbackData = puppeteerData;
                        fallbackData._source = 'puppeteer';
                    } else {
                        console.log(`[PUPPETEER] 🔗 Mesclando ${(puppeteerData.links || []).length} links do Puppeteer com texto do ${fallbackData._source}`);
                        fallbackData.links = [
                            ...(puppeteerData.links || []),
                            ...(fallbackData.links || [])
                        ];
                        if (puppeteerData.text && puppeteerData.text.length > (fallbackData.text || '').length) {
                            fallbackData.text = puppeteerData.text;
                        }
                        fallbackData._source = fallbackData._source + '+puppeteer';
                    }
                }
            } catch (_ppErr) {
                if (_ppErr && (_ppErr.blocked || _ppErr.aborted || _ppErr.code === 'ETIMEDOUT')) {
                    return buildHaltedReturn(_ppErr.blocked, _ppErr.code, _ppErr.publicMessage || _ppErr.message);
                }
                console.warn('[PUPPETEER] ⚠️ Puppeteer local falhou (dados anteriores mantidos):', _ppErr.message);
            }
        }

        if (!fallbackData) {
            console.log(`[PUPPETEER-FALLBACK] ⚠️ Nenhum fallback disponível — mantendo dados originais`);
            return pageData;
        }

        // ════════════════════════════════════════════════════════
        // ENRIQUECER pageData (NÃO sobrescrever dados válidos)
        // ════════════════════════════════════════════════════════
        const enriched = { ...pageData, url: filterValidPublicUrl(pageData.url) || safeUrl };
        const source = fallbackData._source || 'fallback';

        // 🔗 UNIVERSAL: Se pageData já tem discoveredLinks do Cheerio, filtrar por SSRF antes de usar
        if (pageData.discoveredLinks && pageData.discoveredLinks.length > 0) {
            enriched.discoveredLinks = pageData.discoveredLinks
                .filter(l => l && filterValidPublicUrl(l.href))
                .map(l => ({ ...l, href: filterValidPublicUrl(l.href) }));
        }

        if (!enriched.checkoutLink && enriched.discoveredLinks && enriched.discoveredLinks.length > 0) {
            try {
                const _ckPatterns = [
                    'hotmart', 'kiwify', 'eduzz', 'monetizze', 'braip', 'herospark', 'perfectpay',
                    'checkout', '/pagamento', '/pricing', '/planos', '/precos', '/nossos-planos',
                    '/plans', '/comprar', '/assinar', '/subscribe', '/signup',
                    'mercadolivre', 'shopify', 'shopee', 'magazineluiza', 'amazon',
                    '/cart', '/carrinho', '/produto/', '/product/'
                ];
                const _ckTextPatterns = [
                    'comprar', 'assinar', 'começar', 'comecar', 'plano', 'preço', 'preco',
                    'pricing', 'plans', 'buy', 'subscribe', 'checkout', 'signup',
                    'adicionar ao carrinho', 'add to cart', 'garantir', 'adquirir',
                    'quero', 'matricular', 'inscrever', 'finalizar', 'pedir', 'cadastr'
                ];
                const inputBase = safeUrl.split('?')[0].replace(/\/$/, '');

                for (const link of enriched.discoveredLinks) {
                    const href = (link.href || '').toLowerCase();
                    const text = (link.text || '').toLowerCase();
                    const linkBase = (link.href || '').split('?')[0].replace(/\/$/, '');

                    if (inputBase === linkBase) continue; // Ignorar self-links

                    const urlMatch = _ckPatterns.some(p => href.includes(p));
                    const textMatch = _ckTextPatterns.some(p => text.includes(p));

                    if (urlMatch || textMatch) {
                        enriched.checkoutLink = link.href;
                        enriched.checkoutSource = 'discoveredLinks';
                        const matchType = urlMatch ? 'url' : 'text';
                        console.log(`[ENRICHMENT] 💰 Checkout via discoveredLinks (${matchType}): ${link.href.substring(0, 80)} [texto="${text.substring(0, 40)}"]`);
                        break;
                    }
                }
            } catch (_dlErr) {
                console.warn('[ENRICHMENT] ⚠️ Erro ao processar discoveredLinks:', _dlErr.message);
            }
        }

        // 📱 WhatsApp: verificar também nos discoveredLinks já filtrados
        if (!enriched.whatsappLink && enriched.discoveredLinks && enriched.discoveredLinks.length > 0) {
            try {
                const _waPatterns = ['wa.me', 'api.whatsapp.com', 'whatsapp.com/send', 'whatsapp.com/catalog'];
                for (const link of enriched.discoveredLinks) {
                    if (_waPatterns.some(p => (link.href || '').toLowerCase().includes(p))) {
                        enriched.whatsappLink = link.href;
                        console.log(`[ENRICHMENT] 📱 WhatsApp via discoveredLinks: ${link.href.substring(0, 80)}`);
                        break;
                    }
                }
            } catch (_) {}
        }

        // Texto: usar fallback se for melhor
        if (fallbackData.text && fallbackData.text.length > (enriched.cleanText || '').length * 1.3) {
            enriched.cleanText = fallbackData.text;
            enriched.method = source;
            console.log(`[PUPPETEER-FALLBACK] 📝 Texto via ${source}: ${fallbackData.text.length} chars (era ${(pageData.cleanText || '').length})`);
        }

        // HTML: reprocessar com parseHtml se disponível
        if (parseHtmlFn && fallbackData.html && fallbackData.html.length > 1000) {
            try {
                const reparsedText = parseHtmlFn(fallbackData.html);
                if (reparsedText && reparsedText.length > (enriched.cleanText || '').length) {
                    enriched.cleanText = reparsedText;
                    enriched.method = source;
                }
            } catch (_) {}
        }

        // Links: filtrar pela política SSRF e detectar checkout/WhatsApp
        if (fallbackData.links && fallbackData.links.length > 0) {
            const safeFallbackLinks = fallbackData.links
                .filter(l => l && filterValidPublicUrl(l.href))
                .map(l => ({ ...l, href: filterValidPublicUrl(l.href) }));

            // Padrões de URL de checkout/pagamento (UNIVERSAL)
            const checkoutPatterns = [
                // Infoprodutos BR
                'hotmart', 'kiwify', 'eduzz', 'monetizze', 'braip', 'herospark', 'perfectpay',
                'pay.', 'checkout', '/pagamento',
                // SaaS pricing pages
                '/pricing', '/planos', '/precos', '/nossos-planos', '/plans',
                '/comprar', '/assinar', '/subscribe', '/signup', '/register',
                '/buy', '/purchase', '/order',
                // E-commerce BR
                'mercadolivre.com', 'mercadopago.com', 'magazineluiza.com', 'magalu.com',
                'casasbahia.com', 'americanas.com', 'shopee.com.br', 'amazon.com.br',
                'submarino.com', 'pontofrio.com', 'extra.com.br',
                // E-commerce Global
                'shopify.com', 'amazon.com', 'aliexpress.com', 'ebay.com',
                'stripe.com/pay', 'paypal.com/payflow',
                // Carrinho genérico
                '/cart', '/carrinho', '/sacola', '/bag', '/basket',
                '/add-to-cart', '/adicionar', '/pedido',
                // Produto
                '/produto/', '/product/', '/item/'
            ];
            // Padrões de texto âncora que indicam checkout
            const checkoutTextPatterns = [
                'plano', 'preço', 'preco', 'comprar', 'assinar', 'subscribe',
                'pricing', 'plans', 'buy now', 'sign up', 'cadastr',
                'começar', 'comecar', 'start', 'trial', 'upgrade',
                // E-commerce
                'adicionar ao carrinho', 'add to cart', 'compre agora', 'buy now',
                'ver produto', 'ver oferta', 'aproveitar', 'garantir',
                'pedir agora', 'fazer pedido', 'finalizar compra'
            ];
            const whatsappPatterns = ['wa.me', 'api.whatsapp.com', 'whatsapp.com/send', 'whatsapp.com/catalog'];

            for (const link of safeFallbackLinks) {
                const href = (link.href || '').toLowerCase();
                const linkText = (link.text || '').toLowerCase();

                // Checkout: detectar por URL ou por texto âncora
                if (!enriched.checkoutLink) {
                    const urlMatch = checkoutPatterns.some(p => href.includes(p));
                    const textMatch = checkoutTextPatterns.some(p => linkText.includes(p));

                    if (urlMatch || textMatch) {
                        const inputBase = safeUrl.split('?')[0].replace(/\/$/, '');
                        const linkBase = (link.href || '').split('?')[0].replace(/\/$/, '');
                        if (inputBase !== linkBase) {
                            enriched.checkoutLink = link.href;
                            enriched.checkoutSource = source;
                            const matchType = urlMatch ? 'url-pattern' : 'text-pattern';
                            console.log(`[PUPPETEER-FALLBACK] 💰 Checkout via ${source} (${matchType}): ${link.href.substring(0, 80)}`);
                        }
                    }
                }

                // WhatsApp
                if (!enriched.whatsappLink) {
                    if (whatsappPatterns.some(p => href.includes(p))) {
                        enriched.whatsappLink = link.href;
                        console.log(`[PUPPETEER-FALLBACK] 📱 WhatsApp via ${source}: ${link.href.substring(0, 80)}`);
                    }
                }
            }
        }

        // ❓ FAQ: extrair perguntas/respostas do texto enriquecido
        if ((!enriched.faq || enriched.faq.length === 0) && enriched.cleanText && enriched.cleanText.length > 500) {
            try {
                const lines = enriched.cleanText.split('\n').map(l => l.trim()).filter(l => l.length > 0);
                const faqItems = [];
                
                for (let i = 0; i < lines.length; i++) {
                    const line = lines[i];
                    // Detectar perguntas: termina com ? e tem entre 10-300 chars
                    if (line.endsWith('?') && line.length > 10 && line.length < 300) {
                        // Resposta: próximas linhas até próxima pergunta ou 500 chars
                        let answer = '';
                        for (let j = i + 1; j < lines.length && j <= i + 5; j++) {
                            if (lines[j].endsWith('?') && lines[j].length > 10) break;
                            answer += (answer ? ' ' : '') + lines[j];
                            if (answer.length > 500) break;
                        }
                        if (answer.length > 10) {
                            faqItems.push({ question: line, answer: answer.substring(0, 1000) });
                        }
                    }
                }
                
                if (faqItems.length > 0) {
                    enriched.faq = faqItems.slice(0, 20); // Máx 20 FAQs
                    console.log(`[ENRICHMENT] ❓ ${faqItems.length} FAQs extraídas do texto (${source})`);
                }
            } catch (_faqErr) {
                console.warn('[ENRICHMENT] ⚠️ Erro na extração de FAQ:', _faqErr.message);
            }
        }

        enriched._puppeteerFallback = {
            used: true,
            source,
            timestamp: Date.now(),
            originalTextLength: (pageData.cleanText || '').length,
            enrichedTextLength: (enriched.cleanText || '').length,
            linksFound: (fallbackData.links || []).length
        };

        if (isFallbackAborted()) {
            return buildHaltedReturn(false, 'ETIMEDOUT', 'Extração cancelada por timeout');
        }
        // Cachear resultado validado com isolamento por contexto (nunca parcial/bloqueado/abortado)
        if (!options.noCache) {
            setCache(safeUrl, enriched, cacheContext);
        }
        return enriched;

    } catch (err) {
        if (err && (err.blocked || err.aborted)) {
            return buildHaltedReturn(err.blocked, err.code, err.publicMessage || err.message);
        }
        console.error(`[PUPPETEER-FALLBACK] ❌ Erro fatal (pageData inalterado):`, err.message);
        return pageData;
    }
}

module.exports = {
    extractWithPuppeteer,
    extractWithGoogleCache,
    extractWithJinaReader,
    extractAllLinks,
    enrichWithPuppeteerFallback,
    shouldUsePuppeteer,
    isAvailable,
    getCached,
    setCache,
    invalidateCached,
    buildCacheContext,
    buildCacheKey,
    inspectUrlSensitivityForRemoteReader,
    buildGoogleCacheUrl,
    buildJinaReaderUrl,
    REMOTE_READER_POLICY_LIMITATION,
    _clearPuppeteerCache
};
