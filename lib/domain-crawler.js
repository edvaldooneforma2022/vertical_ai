/**
 * 🕸️ DOMAIN CRAWLER V11.2 — SUBLINKS INTELIGENTE
 * 
 * Navega a partir de uma URL base e coleta sublinks do mesmo domínio.
 * Retorna array de páginas com URL + HTML para extração de conteúdo.
 * 
 * REGRAS:
 * - 100% aditivo — não altera nenhum módulo existente
 * - try/catch total — fallback para array vazio
 * - Timeout por request (8s) + limite de páginas (default 5)
 * - Não sai do domínio base
 * 
 * @version 11.2.0
 * @author Link Mágico Team
 */

const cheerio = require('cheerio');
const {
  validatePublicHttpUrlSyntax,
  safeFetchPublicUrl,
  sanitizeLogUrl,
  getExtractionSecurityState
} = require('./utils/ssrf-guard');

// Cache simples por URL (TTL 10 min)
const _crawlCache = new Map();
const CACHE_TTL = 10 * 60 * 1000; // 10 minutos

// Limpeza automática do cache a cada 5 minutos
const _crawlCacheTimer = setInterval(() => {
  try {
    const now = Date.now();
    let cleaned = 0;
    for (const [key, entry] of _crawlCache.entries()) {
      if (now - entry.timestamp > CACHE_TTL) {
        _crawlCache.delete(key);
        cleaned++;
      }
    }
    if (cleaned > 0) {
      console.log(`[DOMAIN-CRAWLER] 🧹 ${cleaned} entradas de cache expiradas removidas`);
    }
  } catch (_) {}
}, 5 * 60 * 1000);
if (_crawlCacheTimer && typeof _crawlCacheTimer.unref === 'function') {
  _crawlCacheTimer.unref();
}

/**
 * Extrai a origem estrita de uma URL pública HTTP/HTTPS válida
 * @param {string} url
 * @returns {string|null}
 */
function getBaseDomain(url) {
  try {
    const syntax = validatePublicHttpUrlSyntax(url);
    if (!syntax.valid) return null;
    return syntax.parsedUrl.origin;
  } catch (_) {
    return null;
  }
}

function attachCrawlMeta(pages, meta) {
  Object.defineProperty(pages, '_crawlMeta', {
    value: meta,
    enumerable: false,
    configurable: true
  });
  return pages;
}

/**
 * Crawla um domínio a partir de uma URL base usando guarda SSRF e origem estrita.
 * Coleta até `limit` páginas da mesma origem (`URL.origin`).
 *
 * @param {string} baseUrl - URL inicial para começar o crawl
 * @param {number} [limit=5] - Máximo de páginas a coletar
 * @param {Object} [options={}] - Opções extras (ex.: injeção de transporte/DNS em testes)
 * @returns {Promise<Array<{url: string, html: string}>>} - Array de páginas coletadas
 */
async function crawlDomainWithStatus(baseUrl, limit = 5, options = {}) {
  const emptyMeta = (extra = {}) => ({
    blocked: false,
    aborted: false,
    mainBlocked: false,
    mainAborted: false,
    secondaryBlocked: false,
    secondaryAborted: false,
    partialFailure: false,
    blockedSubpages: [],
    errors: [],
    ...extra
  });

  try {
    if (!baseUrl || typeof baseUrl !== 'string') {
      console.warn('[DOMAIN-CRAWLER] ⚠️ URL inválida');
      return { pages: attachCrawlMeta([], emptyMeta({ mainBlocked: true, blocked: true })), ...emptyMeta({ mainBlocked: true, blocked: true }) };
    }

    const baseSyntax = validatePublicHttpUrlSyntax(baseUrl);
    if (!baseSyntax.valid) {
      console.warn(`[DOMAIN-CRAWLER] 🚫 URL inicial bloqueada (${baseSyntax.code || 'SSRF_BLOCKED'})`);
      const meta = emptyMeta({
        blocked: true,
        aborted: true,
        mainBlocked: true,
        mainAborted: true,
        errors: [baseSyntax.error || 'SSRF_BLOCKED']
      });
      return { pages: attachCrawlMeta([], meta), ...meta };
    }

    const safeBaseUrl = baseSyntax.normalizedUrl;
    const initialOrigin = baseSyntax.parsedUrl.origin;
    const fetchFn = options.safeFetchPublicUrl || safeFetchPublicUrl;

    // Verificar cache somente após validação e nunca usar quando bypassCache=true
    const cacheKey = `${safeBaseUrl}_${limit}`;
    if (!options.bypassCache) {
      const cached = _crawlCache.get(cacheKey);
      if (cached && (Date.now() - cached.timestamp < CACHE_TTL)) {
        console.log(`[DOMAIN-CRAWLER] 📦 Cache hit para: ${sanitizeLogUrl(safeBaseUrl)}`);
        const cloned = cached.pages.map(p => ({ ...p }));
        const meta = emptyMeta();
        return { pages: attachCrawlMeta(cloned, meta), ...meta };
      }
    }

    const visited = new Set();
    const queue = [safeBaseUrl];
    const pages = [];
    const blockedSubpages = [];
    const errors = [];
    const startTime = Date.now();
    let abortedOrBlocked = false;
    let mainBlocked = false;
    let mainAborted = false;
    let secondaryBlocked = false;
    let secondaryAborted = false;
    let partialFailure = false;

    const validateSameOriginHop = (_hopUrl, hopMeta = {}) => {
      const hopParsed = hopMeta.parsedUrl;
      if (!hopParsed || hopParsed.origin !== initialOrigin) {
        return {
          ok: false,
          blocked: true,
          code: 'SSRF_OFF_ORIGIN_REDIRECT',
          error: 'Redirecionamento para origem diferente bloqueado pelo crawler'
        };
      }
      return { ok: true };
    };

    console.log(`[DOMAIN-CRAWLER] 🕸️ Iniciando crawl: ${sanitizeLogUrl(safeBaseUrl)} (limit=${limit})`);

    let hopIndex = 0;
    while (queue.length > 0 && pages.length < limit) {
      const candidateUrl = queue.shift();
      const isInitialPage = hopIndex === 0 && candidateUrl === safeBaseUrl;
      hopIndex++;

      let parsedCandidate;
      try {
        parsedCandidate = new URL(candidateUrl);
        parsedCandidate.hash = '';
      } catch (_) {
        continue;
      }

      if (parsedCandidate.origin !== initialOrigin) {
        console.warn('[DOMAIN-CRAWLER] 🚫 Sublink fora da origem inicial ignorado antes da conexão');
        continue;
      }

      const candidateSyntax = validatePublicHttpUrlSyntax(parsedCandidate.toString());
      if (!candidateSyntax.valid) {
        abortedOrBlocked = true;
        if (isInitialPage) {
          mainBlocked = true;
          mainAborted = true;
        } else {
          partialFailure = true;
          secondaryBlocked = true;
          secondaryAborted = true;
          blockedSubpages.push({ url: sanitizeLogUrl(parsedCandidate.toString()), code: candidateSyntax.code || 'SSRF_BLOCKED' });
        }
        console.warn(`[DOMAIN-CRAWLER] 🚫 Sublink bloqueado (${candidateSyntax.code || 'SSRF_BLOCKED'})`);
        break;
      }

      const normalizedUrl = candidateSyntax.normalizedUrl;
      const dedupeKey = normalizedUrl.replace(/\/$/, '');
      if (visited.has(dedupeKey)) continue;
      visited.add(dedupeKey);

      try {
        const fetchOptions = {
          timeout: options.timeout || 8000,
          maxRedirects: Number.isInteger(options.maxRedirects) ? options.maxRedirects : 3,
          maxBytes: options.maxBytes || (2 * 1024 * 1024),
          validateHopUrl: validateSameOriginHop,
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; LinkMagicoBot/1.0)',
            'Accept': 'text/html,application/xhtml+xml',
            'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8'
          }
        };
        if (options.dnsLookup) fetchOptions.dnsLookup = options.dnsLookup;
        if (options.httpModule) fetchOptions.httpModule = options.httpModule;
        if (options.httpsModule) fetchOptions.httpsModule = options.httpsModule;

        const fetchResult = await fetchFn(normalizedUrl, fetchOptions);
        const sec = getExtractionSecurityState(fetchResult);

        if (!fetchResult || !fetchResult.ok) {
          if (fetchResult && (sec.halted || fetchResult.blocked || fetchResult.abortFallbacks)) {
            abortedOrBlocked = true;
            const errCode = fetchResult.code || 'SSRF_OR_ABORT';
            errors.push(fetchResult.error || errCode);
            if (isInitialPage && pages.length === 0) {
              mainBlocked = Boolean(fetchResult.blocked);
              mainAborted = true;
            } else {
              partialFailure = true;
              secondaryBlocked = secondaryBlocked || Boolean(fetchResult.blocked);
              secondaryAborted = true;
              blockedSubpages.push({ url: sanitizeLogUrl(normalizedUrl), code: errCode });
            }
            console.warn(`[DOMAIN-CRAWLER] 🚫 Crawl interrompido por proteção/transporte (${errCode})`);
            break;
          }
          continue;
        }

        const effectiveUrl = fetchResult.finalUrl || normalizedUrl;
        let effectiveParsed;
        try {
          effectiveParsed = new URL(effectiveUrl);
        } catch (_) {
          abortedOrBlocked = true;
          if (isInitialPage && pages.length === 0) { mainBlocked = true; mainAborted = true; }
          else { partialFailure = true; secondaryBlocked = true; secondaryAborted = true; }
          break;
        }
        if (effectiveParsed.origin !== initialOrigin) {
          abortedOrBlocked = true;
          if (isInitialPage && pages.length === 0) { mainBlocked = true; mainAborted = true; }
          else {
            partialFailure = true;
            secondaryBlocked = true;
            secondaryAborted = true;
            blockedSubpages.push({ url: sanitizeLogUrl(normalizedUrl), code: 'SSRF_OFF_ORIGIN_REDIRECT' });
          }
          console.warn('[DOMAIN-CRAWLER] 🚫 Origem final divergente detectada — crawl interrompido');
          break;
        }

        visited.add(effectiveUrl.replace(/\/$/, ''));
        const data = fetchResult.data;

        // Verificar se é HTML
        if (typeof data !== 'string') continue;

        const $ = cheerio.load(data);
        pages.push({ url: effectiveUrl, html: data });

        console.log(`[DOMAIN-CRAWLER] ✅ Página ${pages.length}/${limit}: ${sanitizeLogUrl(effectiveUrl)}`);

        // Extrair links estritamente da mesma origem
        $('a[href]').each((_, el) => {
          try {
            let rawHref = ($(el).attr('href') || '').trim();
            if (!rawHref) return;

            // Ignorar âncoras e esquemas não-HTTP
            if (
              rawHref.startsWith('#') ||
              /^mailto:/i.test(rawHref) ||
              /^tel:/i.test(rawHref) ||
              /^javascript:/i.test(rawHref)
            ) {
              return;
            }

            let resolvedParsed;
            try {
              resolvedParsed = new URL(rawHref, effectiveUrl);
              resolvedParsed.hash = '';
            } catch (_) {
              return;
            }

            // Igualdade estrita de origem (nunca startsWith/substring)
            if (resolvedParsed.origin !== initialOrigin) {
              return;
            }

            const linkSyntax = validatePublicHttpUrlSyntax(resolvedParsed.toString());
            if (!linkSyntax.valid) {
              return;
            }

            const linkDedupe = linkSyntax.normalizedUrl.replace(/\/$/, '');
            if (visited.has(linkDedupe)) {
              return;
            }

            const pathnameLower = (resolvedParsed.pathname || '').toLowerCase();
            const extMatch = pathnameLower.match(/\.([a-z0-9]+)$/);
            const ext = extMatch ? extMatch[1] : '';
            const skipExtensions = ['jpg', 'jpeg', 'png', 'gif', 'svg', 'webp', 'pdf', 'zip', 'mp4', 'mp3', 'css', 'js'];
            if (!skipExtensions.includes(ext)) {
              queue.push(linkSyntax.normalizedUrl);
            }
          } catch (_) {}
        });

      } catch (reqErr) {
        if (reqErr && (reqErr.blocked || reqErr.aborted)) {
          abortedOrBlocked = true;
          if (isInitialPage && pages.length === 0) {
            mainBlocked = Boolean(reqErr.blocked);
            mainAborted = true;
          } else {
            partialFailure = true;
            secondaryBlocked = secondaryBlocked || Boolean(reqErr.blocked);
            secondaryAborted = true;
            blockedSubpages.push({ url: sanitizeLogUrl(normalizedUrl), code: reqErr.code || 'SSRF_BLOCKED' });
          }
          console.warn(`[DOMAIN-CRAWLER] 🚫 Crawl bloqueado (${reqErr.code || 'SSRF_BLOCKED'})`);
          break;
        }
        console.log(`[DOMAIN-CRAWLER] ⚠️ Falha ao acessar subpágina: ${reqErr && reqErr.message ? reqErr.message : 'erro desconhecido'}`);
      }
    }

    const elapsed = Date.now() - startTime;
    console.log(`[DOMAIN-CRAWLER] 🏁 Crawl finalizado: ${pages.length} páginas em ${elapsed}ms`);

    // Nunca gravar respostas bloqueadas, abortadas, parciais ou vazias em cache
    if (!abortedOrBlocked && !partialFailure && pages.length > 0 && !options.noCache) {
      _crawlCache.set(cacheKey, { pages: pages.map(p => ({ ...p })), timestamp: Date.now() });
    }

    const meta = emptyMeta({
      blocked: mainBlocked || secondaryBlocked,
      aborted: mainAborted || secondaryAborted,
      mainBlocked,
      mainAborted,
      secondaryBlocked,
      secondaryAborted,
      partialFailure,
      blockedSubpages,
      errors
    });
    return { pages: attachCrawlMeta(pages, meta), ...meta };

  } catch (err) {
    console.warn('[DOMAIN-CRAWLER] ⚠️ Erro geral:', err.message);
    const meta = emptyMeta({ aborted: true, mainAborted: true, errors: [err.message] });
    return { pages: attachCrawlMeta([], meta), ...meta };
  }
}

async function crawlDomain(baseUrl, limit = 5, options = {}) {
  const res = await crawlDomainWithStatus(baseUrl, limit, options);
  return res.pages;
}

function _clearCrawlCache() {
  _crawlCache.clear();
}

module.exports = { crawlDomain, crawlDomainWithStatus, getBaseDomain, _clearCrawlCache };
