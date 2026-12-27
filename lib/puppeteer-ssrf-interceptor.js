'use strict';

/**
 * A7-B2B — Contenção de rede do Chromium/Puppeteer contra SSRF.
 *
 * Handler centralizado de interceptação de requests para uso em page.on('request').
 * Reutiliza os validadores de lib/utils/ssrf-guard.js (sem duplicar regras de IP).
 *
 * LIMITAÇÃO FUNDAMENTAL: o Chromium resolve DNS de forma independente do Node.js.
 * A validação DNS aqui é uma camada de defesa (fail-closed em IP privado), não
 * DNS pinning real no Chromium. Contenção definitiva requer isolamento de rede
 * no nível do processo/container (network namespace, proxy forçado, egress policy).
 */

const { validatePublicHttpUrlSyntax, resolveAndVerifyPublicUrl } = require('./utils/ssrf-guard');

const HEAVY_RESOURCE_TYPES = new Set(['image', 'font', 'media', 'stylesheet']);

/**
 * Cria um handler de interceptação reutilizável.
 * @param {object} options
 * @param {Set<string>|string[]} [options.blockedResourceTypes] - tipos a abortar por performance
 * @param {boolean} [options.allowWebSocket=false] - permitir WebSocket (default: bloquear)
 * @returns {function} handler async para page.on('request', handler)
 */
function createSsrfInterceptionHandler(options = {}) {
    const blockedTypes = new Set(
        Array.isArray(options.blockedResourceTypes)
            ? options.blockedResourceTypes
            : (options.blockedResourceTypes instanceof Set ? [...options.blockedResourceTypes] : [...HEAVY_RESOURCE_TYPES])
    );
    const allowWebSocket = options.allowWebSocket === true;

    // Estado por-request para evitar duplo continue/abort
    const handled = new WeakSet();

    return async function handleRequest(req) {
        // Guard contra chamadas duplicadas (concorrência ou re-entrada)
        if (handled.has(req)) return;
        handled.add(req);

        const safeAbort = () => { try { req.abort(); } catch (_) {} };
        const safeContinue = () => { try { req.continue(); } catch (_) {} };

        let url;
        try {
            url = req.url();
        } catch (_) {
            safeAbort();
            return;
        }

        const resourceType = (typeof req.resourceType === 'function') ? req.resourceType() : '';

        // 1. Bloquear WebSocket por padrão
        if (resourceType === 'websocket' && !allowWebSocket) {
            safeAbort();
            return;
        }

        // 2. Bloquear recursos pesados (performance) — antes da validação SSRF
        if (blockedTypes.has(resourceType)) {
            safeAbort();
            return;
        }

        // 3. Validar sintaxe da URL
        let parsed;
        try {
            parsed = new URL(url);
        } catch (_) {
            safeAbort();
            return;
        }

        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            safeAbort();
            return;
        }

        // 4. Validar com ssrf-guard (sintaxe + hostname + IP literal)
        let syntax;
        try {
            syntax = validatePublicHttpUrlSyntax(url);
        } catch (_) {
            safeAbort();
            return;
        }
        if (!syntax || !syntax.valid) {
            safeAbort();
            return;
        }

        // 5. Resolver DNS e verificar IP (fail-closed)
        try {
            const verified = await resolveAndVerifyPublicUrl(syntax.normalizedUrl);
            if (!verified || !verified.ok) {
                safeAbort();
                return;
            }
        } catch (_) {
            // Falha fechada: erro de DNS ou validação → abortar
            safeAbort();
            return;
        }

        // 6. Tudo válido → permitir
        safeContinue();
    };
}

/**
 * Argumentos hardened para launch do Chromium.
 * Centralizados para reuso em puppeteer-client.js e launches inline.
 */
function getHardenedLaunchArgs(baseArgs = []) {
    const hardened = [
        '--no-proxy-server',
        '--disable-dns-prefetching',
        '--disable-features=ServiceWorker'
    ];
    // Deduplicar
    const merged = [...baseArgs];
    for (const arg of hardened) {
        if (!merged.includes(arg)) merged.push(arg);
    }
    return merged;
}

module.exports = {
    createSsrfInterceptionHandler,
    getHardenedLaunchArgs,
    HEAVY_RESOURCE_TYPES
};
