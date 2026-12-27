'use strict';

/**
 * Testes Unitários e de Integração Isolados — A7-B2A
 * HTTP, Crawlers (DomainCrawler / DeepContextExplorer), OCR / EnhancedContentExtractor,
 * Jina Reader & Google Cache, /api/extract-enhanced, SistemaExtracaoApurado e validateCheckoutUrl.
 *
 * REGRAS:
 * - Zero acesso a PostgreSQL ou SQLite real (USE_POSTGRES=false, DATABASE_URL="").
 * - Zero chamadas reais à rede externa, IPs privados reais, Google Cache, Jina Reader ou Tesseract WASM externo.
 * - Transportes HTTP/HTTPS, DNS e Puppeteer/Tesseract 100% simulados em memória.
 */

process.env.USE_POSTGRES = 'false';
process.env.DATABASE_URL = '';

jest.mock('../../../lib/puppeteer-client', () => ({
    getBrowser: jest.fn(async () => null),
    closeBrowser: jest.fn(async () => {}),
    isAvailable: jest.fn(() => false),
    setupRequestInterception: jest.fn(async () => {}),
    newPage: jest.fn(async () => null),
    getCircuitStatus: jest.fn(() => ({ failures: 0, isOpen: false, pagesCreated: 0, resetAt: null }))
}));

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');
const { EventEmitter } = require('events');
const express = require('express');
const request = require('supertest');
const cheerio = require('cheerio');

const {
    validatePublicHttpUrlSyntax,
    resolveAndVerifyPublicUrl,
    safeFetchPublicUrl,
    sanitizeNetworkErrorMessage
} = require('../../../lib/utils/ssrf-guard');

const {
    crawlDomain,
    getBaseDomain,
    _clearCrawlCache
} = require('../../../lib/domain-crawler');

const {
    exploreDeepContext,
    mergeDeepContext,
    extractInternalLinks
} = require('../../../lib/deep-context-explorer');

const {
    EnhancedContentExtractor,
    detectRasterImageSignature,
    validateRasterImageBuffer
} = require('../../../enhanced-content-extractor');

const {
    extractWithGoogleCache,
    extractWithJinaReader,
    extractAllLinks,
    enrichWithPuppeteerFallback,
    shouldUsePuppeteer,
    getCached,
    _clearPuppeteerCache
} = require('../../../lib/puppeteer-extractor');

const {
    SistemaExtracaoApurado: BonusSistemaExtracaoApurado
} = require('../../../lib/extraction/bonus');

const {
    validateCheckoutUrl,
    _clearCheckoutValidationCache
} = require('../../../lib/v16-decision-engine');

const SERVER_PATH = path.resolve(__dirname, '../../../server.js');
const SERVER_SRC = fs.readFileSync(SERVER_PATH, 'utf8');

function sliceBetween(src, startMarker, endMarker) {
    const startIdx = src.indexOf(startMarker);
    if (startIdx === -1) {
        throw new Error(`Marcador inicial não encontrado: ${startMarker}`);
    }
    if (!endMarker) return src.slice(startIdx);
    const endIdx = src.indexOf(endMarker, startIdx + startMarker.length);
    if (endIdx === -1) {
        throw new Error(`Marcador final não encontrado: ${endMarker}`);
    }
    return src.slice(startIdx, endIdx);
}

/**
 * Transporte HTTP/HTTPS simulado em memória com suporte a Buffer/string/gzip/redirects/timeout.
 */
function createMockHttpTransport(responder) {
    const observedHops = [];

    return {
        observedHops,
        request(reqOptions, onResponse) {
            const req = new EventEmitter();
            let destroyed = false;
            req.destroyed = false;
            req.destroy = (err) => {
                if (destroyed) return;
                destroyed = true;
                req.destroyed = true;
                if (err) {
                    process.nextTick(() => req.emit('error', err));
                }
            };

            req.end = () => {
                const lookupFn = reqOptions.lookup;

                const deliver = (resolvedAddress, resolvedFamily, socketOverride = {}) => {
                    const socket = new EventEmitter();
                    socket.connecting = true;
                    socket.remoteAddress = socketOverride.remoteAddress || resolvedAddress;
                    socket.destroy = () => {
                        socket.destroyed = true;
                    };

                    req.emit('socket', socket);
                    if (destroyed) return;

                    socket.connecting = false;
                    socket.emit('connect');
                    if (destroyed) return;

                    const hopInfo = {
                        protocol: reqOptions.protocol,
                        hostname: reqOptions.hostname,
                        port: reqOptions.port,
                        path: reqOptions.path,
                        method: reqOptions.method || 'GET',
                        headers: reqOptions.headers || {},
                        resolvedAddress,
                        socketRemoteAddress: socket.remoteAddress
                    };
                    observedHops.push(hopInfo);

                    Promise.resolve(responder(hopInfo, { req, socket })).then((spec) => {
                        if (destroyed || !spec) return;
                        if (spec.emitTimeout) {
                            process.nextTick(() => req.emit('timeout'));
                            return;
                        }
                        if (spec.error) {
                            process.nextTick(() => req.emit('error', spec.error));
                            return;
                        }

                        const res = new EventEmitter();
                        res.statusCode = spec.status || 200;
                        res.headers = spec.headers || {};
                        res.socket = socket;
                        res.resume = () => {};
                        res.destroy = () => {
                            res.destroyed = true;
                        };

                        if (onResponse) onResponse(res);
                        if (destroyed) return;

                        process.nextTick(() => {
                            if (destroyed || res.destroyed) return;
                            if (Array.isArray(spec.chunks)) {
                                for (const chunk of spec.chunks) {
                                    if (destroyed || res.destroyed) break;
                                    res.emit('data', Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
                                }
                            } else if (spec.body !== undefined && reqOptions.method !== 'HEAD') {
                                res.emit('data', Buffer.isBuffer(spec.body) ? spec.body : Buffer.from(spec.body));
                            }
                            if (!destroyed && !res.destroyed) {
                                res.emit('end');
                            }
                        });
                    }).catch((err) => {
                        if (!destroyed) req.emit('error', err);
                    });
                };

                if (typeof lookupFn === 'function') {
                    lookupFn(reqOptions.hostname, { all: false }, (err, address, family) => {
                        if (err) {
                            process.nextTick(() => req.emit('error', err));
                            return;
                        }
                        deliver(address, family);
                    });
                } else {
                    deliver(reqOptions.hostname, 4);
                }
            };

            return req;
        }
    };
}

function makePublicDnsLookup(ipMap = {}) {
    return async (host) => {
        if (Object.prototype.hasOwnProperty.call(ipMap, host)) {
            const val = ipMap[host];
            if (val instanceof Error) throw val;
            return val;
        }
        return [{ address: '93.184.216.34', family: 4 }];
    };
}

// Buffers binários completos e estruturalmente válidos para testes OCR (R2-04)
function buildCompletePngFixture(width = 64, height = 32) {
    const sig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    const ihdrData = Buffer.alloc(13);
    ihdrData.writeUInt32BE(width, 0);
    ihdrData.writeUInt32BE(height, 4);
    ihdrData[8] = 8;
    ihdrData[9] = 2;
    const ihdr = Buffer.concat([
        Buffer.from([0x00, 0x00, 0x00, 0x0D]),
        Buffer.from('IHDR', 'ascii'),
        ihdrData,
        Buffer.from([0x00, 0x00, 0x00, 0x00])
    ]);
    const iend = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82]);
    return Buffer.concat([sig, ihdr, iend]);
}

function buildCompleteJpegFixture(width = 64, height = 32) {
    const sof0 = Buffer.alloc(11);
    sof0[0] = 0xFF; sof0[1] = 0xC0;
    sof0.writeUInt16BE(9, 2);
    sof0[4] = 8;
    sof0.writeUInt16BE(height, 5);
    sof0.writeUInt16BE(width, 7);
    sof0[9] = 3; sof0[10] = 1;
    return Buffer.concat([
        Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]),
        Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1'),
        sof0,
        Buffer.from([0xFF, 0xD9])
    ]);
}

const VALID_PNG_BYTES = buildCompletePngFixture(64, 32);
const VALID_JPEG_BYTES = buildCompleteJpegFixture(64, 32);
const VALID_SVG_BYTES = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

beforeEach(() => {
    _clearCrawlCache();
    _clearPuppeteerCache();
    _clearCheckoutValidationCache();
});

// ═══════════════════════════════════════════════════════════════════════════════
// PARTE 1: SSRF GUARD EXTENSIONS (Buffer, Compressão, validateHopUrl, DNS/Redirect)
// ═══════════════════════════════════════════════════════════════════════════════

describe('A7-B2A Parte 1 — ssrf-guard.js (responseType buffer, gzip/deflate limits & validateHopUrl)', () => {
    test('Preserva retorno textual padrão (UTF-8 descomprimido) sem quebrar contrato existente', async () => {
        const html = '<html><body><h1>Oferta Especial R$ 197</h1></body></html>';
        const gzipped = zlib.gzipSync(Buffer.from(html, 'utf8'));
        const transport = createMockHttpTransport(() => ({
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8', 'content-encoding': 'gzip' },
            body: gzipped
        }));

        const res = await safeFetchPublicUrl('https://loja-texto.exemplo/oferta', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });

        expect(res.ok).toBe(true);
        expect(typeof res.data).toBe('string');
        expect(res.data).toBe(html);
        expect(res.headers['content-type']).toContain('text/html');
    });

    test('Retorna Buffer binário íntegro quando responseType="buffer" sem conversão UTF-8 corrompida', async () => {
        const gzippedPng = zlib.gzipSync(VALID_PNG_BYTES);
        const transport = createMockHttpTransport(() => ({
            status: 200,
            headers: { 'content-type': 'image/png', 'content-encoding': 'gzip' },
            body: gzippedPng
        }));

        const res = await safeFetchPublicUrl('https://cdn.loja.exemplo/banner.png', {
            responseType: 'buffer',
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });

        expect(res.ok).toBe(true);
        expect(Buffer.isBuffer(res.data)).toBe(true);
        expect(res.data.equals(VALID_PNG_BYTES)).toBe(true);
        expect(res.headers['content-type']).toBe('image/png');
    });

    test('Aplica maxBytes a payload comprimido (gzip bomb) e fluxo streaming em modo buffer', async () => {
        // Compressão expande 2048 bytes com maxBytes = 512
        const largeRaw = Buffer.alloc(2048, 0x41);
        const gzipBomb = zlib.gzipSync(largeRaw);
        const bombTransport = createMockHttpTransport(() => ({
            status: 200,
            headers: { 'content-type': 'image/png', 'content-encoding': 'gzip' },
            body: gzipBomb
        }));

        const bombRes = await safeFetchPublicUrl('https://cdn.loja.exemplo/bomb.png', {
            responseType: 'buffer',
            maxBytes: 512,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: bombTransport
        });

        expect(bombRes.ok).toBe(false);
        expect(bombRes.abortFallbacks).toBe(true);
        expect(bombRes.code).toBe('ERR_RESPONSE_TOO_LARGE');

        // Stream bruto maior que maxBytes sem Content-Length declarado
        const oversizedTransport = createMockHttpTransport(() => ({
            status: 200,
            headers: { 'content-type': 'image/jpeg' },
            chunks: [Buffer.alloc(300, 0xFF), Buffer.alloc(300, 0xD8)]
        }));

        const streamRes = await safeFetchPublicUrl('https://cdn.loja.exemplo/huge.jpg', {
            responseType: 'buffer',
            maxBytes: 512,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: oversizedTransport
        });

        expect(streamRes.ok).toBe(false);
        expect(streamRes.abortFallbacks).toBe(true);
        expect(streamRes.code).toBe('ERR_RESPONSE_TOO_LARGE');
    });

    test('Falha fechada em gzip corrompido no modo responseType="buffer" (sem retornar lixo)', async () => {
        const corruptTransport = createMockHttpTransport(() => ({
            status: 200,
            headers: { 'content-type': 'image/png', 'content-encoding': 'gzip' },
            body: Buffer.from('not-a-valid-gzip-stream')
        }));

        const res = await safeFetchPublicUrl('https://cdn.loja.exemplo/corrupt.png', {
            responseType: 'buffer',
            dnsLookup: makePublicDnsLookup(),
            httpsModule: corruptTransport
        });

        expect(res.ok).toBe(false);
        expect(res.abortFallbacks).toBe(true);
        expect(res.code).toBe('ERR_INVALID_RESPONSE_ENCODING');
    });

    test('Hook validateHopUrl bloqueia destino inicial e redirect off-origin ANTES de conectar', async () => {
        const transport = createMockHttpTransport((hop) => {
            if (hop.hostname === 'origem-a.exemplo') {
                return {
                    status: 302,
                    headers: { location: 'https://outra-origem.exemplo/segredo' },
                    body: ''
                };
            }
            return { status: 200, body: 'OK' };
        });

        const observedHookUrls = [];
        const res = await safeFetchPublicUrl('https://origem-a.exemplo/start', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport,
            validateHopUrl: (_hopUrl, meta) => {
                observedHookUrls.push({ url: meta.url, isRedirect: meta.isRedirect });
                if (meta.parsedUrl.origin !== 'https://origem-a.exemplo') {
                    return {
                        ok: false,
                        blocked: true,
                        code: 'SSRF_OFF_ORIGIN_REDIRECT',
                        error: 'Origem externa bloqueada'
                    };
                }
                return { ok: true };
            }
        });

        expect(res.ok).toBe(false);
        expect(res.blocked).toBe(true);
        expect(res.abortFallbacks).toBe(true);
        expect(res.code).toBe('SSRF_OFF_ORIGIN_REDIRECT');
        expect(observedHookUrls).toEqual([
            { url: 'https://origem-a.exemplo/start', isRedirect: false },
            { url: 'https://outra-origem.exemplo/segredo', isRedirect: true }
        ]);
        // Nunca conectou em outra-origem.exemplo
        expect(transport.observedHops).toHaveLength(1);
        expect(transport.observedHops[0].hostname).toBe('origem-a.exemplo');

        // validateHopUrl retornando boolean false ou lançando exceção falha fechado sem conectar
        const boolTransport = createMockHttpTransport(() => ({ status: 200, body: 'NAO_DEVE_CONECTAR' }));
        const boolRes = await safeFetchPublicUrl('https://origem-a.exemplo/start', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: boolTransport,
            validateHopUrl: () => false
        });
        expect(boolRes.ok).toBe(false);
        expect(boolRes.blocked).toBe(true);
        expect(boolTransport.observedHops).toHaveLength(0);

        const throwRes = await safeFetchPublicUrl('https://origem-a.exemplo/start', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: boolTransport,
            validateHopUrl: async () => { throw new Error('política customizada recusou'); }
        });
        expect(throwRes.ok).toBe(false);
        expect(throwRes.blocked).toBe(true);
        expect(boolTransport.observedHops).toHaveLength(0);
    });

    test('Bloqueia redirect para origem privada, falha DNS e timeout com comportamento fail-closed', async () => {
        const privateRedirTransport = createMockHttpTransport(() => ({
            status: 302,
            headers: { location: 'http://169.254.169.254/latest/meta-data/' }
        }));

        const redirRes = await safeFetchPublicUrl('https://publica.exemplo/go', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: privateRedirTransport
        });
        expect(redirRes.ok).toBe(false);
        expect(redirRes.blocked).toBe(true);
        expect(redirRes.abortFallbacks).toBe(true);
        expect(privateRedirTransport.observedHops).toHaveLength(1);

        const dnsFailRes = await safeFetchPublicUrl('https://inexistente.exemplo/go', {
            dnsLookup: async () => {
                const err = new Error('ENOTFOUND');
                err.code = 'ENOTFOUND';
                throw err;
            }
        });
        expect(dnsFailRes.ok).toBe(false);
        expect(dnsFailRes.blocked).toBe(true);
        expect(dnsFailRes.code).toBe('SSRF_DNS_RESOLUTION_FAILED');

        const timeoutTransport = createMockHttpTransport(() => ({ emitTimeout: true }));
        const timeoutRes = await safeFetchPublicUrl('https://lenta.exemplo/go', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: timeoutTransport,
            timeout: 100
        });
        expect(timeoutRes.ok).toBe(false);
        expect(timeoutRes.abortFallbacks).toBe(true);
        expect(timeoutRes.code).toBe('ETIMEDOUT');
    });
});

// ═══════════════════════════════════════════════════════════════════════════════
// PARTE 2: DOMAIN CRAWLER, DEEP CONTEXT EXPLORER & PROPAGAÇÃO EM SERVER.JS
// ═══════════════════════════════════════════════════════════════════════════════

describe('A7-B2A Parte 2 — DomainCrawler, DeepContextExplorer e propagação de URL normalizada', () => {
    test('DomainCrawler: extrai página inicial + sublink mesma origem e ignora domínio parecido (startsWith bypass)', async () => {
        const transport = createMockHttpTransport((hop) => {
            if (hop.hostname === 'loja-oficial.exemplo' && hop.path === '/') {
                return {
                    status: 200,
                    headers: { 'content-type': 'text/html' },
                    body: `<html><body>
                        <h1>Página Inicial</h1>
                        <a href="/sobre">Sobre</a>
                        <a href="https://loja-oficial.exemplo.atacante.com/roubo">Falso Mesmo Dominio</a>
                        <a href="http://127.0.0.1:8080/interno">Interno</a>
                    </body></html>`
                };
            }
            if (hop.hostname === 'loja-oficial.exemplo' && hop.path === '/sobre') {
                return {
                    status: 200,
                    headers: { 'content-type': 'text/html' },
                    body: '<html><body><h2>Sobre a Empresa</h2><p>Garantia de 30 dias.</p></body></html>'
                };
            }
            return { status: 404, body: '' };
        });

        const pages = await crawlDomain('https://loja-oficial.exemplo', 5, {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });

        expect(pages).toHaveLength(2);
        expect(pages.map(p => p.url)).toEqual([
            'https://loja-oficial.exemplo/',
            'https://loja-oficial.exemplo/sobre'
        ]);
        expect(transport.observedHops.map(h => h.hostname)).toEqual([
            'loja-oficial.exemplo',
            'loja-oficial.exemplo'
        ]);
        expect(getBaseDomain('https://loja-oficial.exemplo/abc')).toBe('https://loja-oficial.exemplo');
        expect(getBaseDomain('http://127.0.0.1/abc')).toBeNull();
    });

    test('DomainCrawler: bloqueia redirect off-origin e DNS privado sem gravar resultado bloqueado em cache', async () => {
        let phase = 'blocked';
        const transport = createMockHttpTransport((hop) => {
            if (phase === 'blocked') {
                return {
                    status: 302,
                    headers: { location: 'https://terceiro-malicioso.exemplo/trap' }
                };
            }
            return {
                status: 200,
                headers: { 'content-type': 'text/html' },
                body: '<html><body><h1>Conteúdo Legítimo</h1></body></html>'
            };
        });

        const blockedPages = await crawlDomain('https://loja-redir.exemplo/', 5, {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });
        expect(blockedPages).toEqual([]);
        expect(transport.observedHops).toHaveLength(1);

        // DNS privado não pode ser gravado em cache
        const privateDnsSpy = jest.fn(async () => [{ address: '10.20.30.40', family: 4 }]);
        const privPages = await crawlDomain('https://dns-privado.exemplo/', 5, {
            dnsLookup: privateDnsSpy,
            httpsModule: transport
        });
        expect(privPages).toEqual([]);
        expect(privateDnsSpy).toHaveBeenCalledTimes(1);

        // Chamada seguinte (agora DNS público em ambiente simulado) confirma ausência de entrada bloqueada em cache
        phase = 'valid';
        const recoveredPages = await crawlDomain('https://dns-privado.exemplo/', 5, {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });
        expect(recoveredPages).toHaveLength(1);
    });

    test('DeepContextExplorer: impõe URL.origin estrita, filtra scripts/onclick maliciosos e interrompe em redirect off-origin', async () => {
        const transport = createMockHttpTransport((hop) => {
            if (hop.hostname === 'curso-pro.exemplo' && hop.path === '/') {
                return {
                    status: 200,
                    headers: { 'content-type': 'text/html' },
                    body: `<html><body>
                        <a href="/faq">FAQ</a>
                        <a href="https://curso-pro.exemplo.evil.com/phish">Lookalike</a>
                        <a href="http://127.0.0.1/checkout-interno">Checkout Local</a>
                        <script>
                            const badCk = "http://169.254.169.254/latest/checkout";
                            const goodCk = "https://pay.hotmart.com/H123456";
                        </script>
                    </body></html>`
                };
            }
            if (hop.hostname === 'curso-pro.exemplo' && hop.path === '/faq') {
                return {
                    status: 302,
                    headers: { location: 'https://externo.exemplo/out' }
                };
            }
            return { status: 404, body: '' };
        });

        const deepBlocked = await exploreDeepContext('https://curso-pro.exemplo/', {}, {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });

        // O redirect off-origin na subpágina interrompe imediatamente e marca blocked
        expect(deepBlocked.blocked).toBe(true);
        expect(deepBlocked.aborted).toBe(true);
        expect(transport.observedHops.map(h => `${h.hostname}${h.path}`)).toEqual([
            'curso-pro.exemplo/',
            'curso-pro.exemplo/faq'
        ]);
        // Links perigosos do <script> e HTML foram filtrados antes de qualquer merge
        expect(deepBlocked.checkout).toEqual(['https://pay.hotmart.com/H123456']);

        // mergeDeepContext recusa mesclar resultado bloqueado
        const baseObj = { cleanText: 'base', faq: [] };
        mergeDeepContext(baseObj, deepBlocked);
        expect(baseObj.deepContext).toBeUndefined();

        // extractInternalLinks rejeita bypass startsWith e privados
        const $ = cheerio.load('<a href="https://curso-pro.exemplo.atacante.com/x">X</a><a href="/aula-1">Aula</a>');
        const extractedLinks = extractInternalLinks($, 'https://curso-pro.exemplo/', new Set());
        expect(extractedLinks.map(l => l.url)).toEqual(['https://curso-pro.exemplo/aula-1']);
    });

    test('server.js (extractPageData + generateAIResponse) propaga URL validada/normalizada aos consumidores secundários', async () => {
        const extractSrc = sliceBetween(
            SERVER_SRC,
            'function buildBlockedExtractionResult(',
            '// ===== LLM Integration ====='
        );
        const enhancedSpy = jest.fn(async () => ({ dynamicText: '' }));
        const deepContextSpy = jest.fn(async () => ({ globalContext: true, pagesExplored: 1, confidenceScore: 80, faq: [], checkout: [], contatos: { whatsapp: [], whatsappLinks: [] } }));
        const deepMergeSpy = jest.fn();
        const fallbackPuppeteerSpy = jest.fn(async () => ({ cleanText: 'texto enriquecido valido', url: 'https://loja-final.exemplo/oferta' }));

        const sandbox = {
            Date, Math, JSON, String, Number, Boolean, Array, Object, Error, URL, Set, Promise,
            process: { env: { FEATURE_PUPPETEER: 'true' }, nextTick: process.nextTick },
            setTimeout,
            clearTimeout,
            console,
            cheerio,
            validatePublicHttpUrlSyntax,
            safeFetchPublicUrl: jest.fn(async () => ({
                ok: true,
                blocked: false,
                status: 200,
                originalUrl: 'https://loja-inicial.exemplo/go',
                finalUrl: 'https://loja-final.exemplo/oferta',
                data: '<html><head><title>Curso</title></head><body><p>Curto</p></body></html>'
            })),
            sanitizeNetworkErrorMessage,
            analytics: { failedExtractions: 0, successfulExtractions: 0 },
            logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
            featureFlags: { isEnabled: () => true },
            getCacheData: () => null,
            setCacheData: jest.fn(),
            extractCleanTextFromHTML: () => 'Curto',
            safeTruncate: (s, n) => String(s || '').slice(0, n),
            extractBonuses: () => [],
            extractPrices: () => [],
            sistemaContatosAprimorado: { extrairContatosAprimorado: () => ({ telefone: [], whatsapp: [], email: [], site: [], endereco: [] }) },
            uniqueLines: (s) => s,
            _puppeteerExtractor: { isAvailable: () => false, enrichWithPuppeteerFallback: fallbackPuppeteerSpy },
            enhancedExtractor: { extractComplete: enhancedSpy },
            _concurrencyLimiter: null,
            _isMemoryCritical: () => false,
            _getMemoryUsage: () => ({ rss: 64 }),
            _deepContextExplorer: { exploreDeepContext: deepContextSpy, mergeDeepContext: deepMergeSpy },
            require: () => ({ isAvailable: () => false }),
            __out: {}
        };

        vm.createContext(sandbox);
        vm.runInContext(`${extractSrc}\n__out.extractPageData = extractPageData;`, sandbox);

        const extracted = await sandbox.__out.extractPageData('https://loja-inicial.exemplo/go');
        expect(extracted.blocked).toBeFalsy();
        // Todos os extratores secundários receberam a URL final validada (não a URL crua antes do redirect)
        expect(enhancedSpy).toHaveBeenCalledWith('https://loja-final.exemplo/oferta', expect.any(Object));
        expect(deepContextSpy).toHaveBeenCalledWith('https://loja-final.exemplo/oferta', expect.any(Object), expect.any(Object));
        expect(fallbackPuppeteerSpy).toHaveBeenCalledWith('https://loja-final.exemplo/oferta', expect.any(Object), expect.any(Function));

        // Confirma corte quando generateAIResponse invoca _v112CrawlDomain com URL normalizada
        const genGuardSrc = sliceBetween(
            SERVER_SRC,
            'const _canRunUrlSecondaryModules = Boolean(',
            '// ─── V11.3: PERSISTIR checkout descoberto automaticamente ───'
        );
        const crawlSpy = jest.fn(async () => []);
        const gSandbox = {
            process: { env: { ENABLE_V11_DISCOVERY: 'false' } },
            console, Date, Boolean, String,
            validatePublicHttpUrlSyntax,
            featureFlags: { isEnabled: () => true },
            _v11DiscoverCheckout: null,
            _v112CrawlDomain: crawlSpy,
            _v112ExtractContent: jest.fn(),
            _v112BuildKnowledge: jest.fn(),
            _v112ClickDiscovery: null,
            _v11BuildLinksMap: jest.fn(() => ({})),
            pageData: { blocked: false, url: 'https://LOJA-FINAL.exemplo', salesMode: 'auto' },
            processedPageData: {}
        };
        vm.createContext(gSandbox);
        await vm.runInContext(`(async () => {\n${genGuardSrc}\n})()`, gSandbox);
        expect(crawlSpy).toHaveBeenCalledWith('https://loja-final.exemplo/', 5);

        // Se módulo secundário (ex.: deepContextExplorer) detectar bloqueio, extractPageData corta antes de fallback e cache
        const blockedCacheSpy = jest.fn();
        const blockedFallbackSpy = jest.fn(async () => ({ cleanText: 'nao deve rodar' }));
        const blockSandbox = {
            ...sandbox,
            getCacheData: () => null,
            setCacheData: blockedCacheSpy,
            _puppeteerExtractor: { isAvailable: () => false, enrichWithPuppeteerFallback: blockedFallbackSpy },
            enhancedExtractor: { extractComplete: jest.fn(async () => ({ dynamicText: '' })) },
            _deepContextExplorer: {
                exploreDeepContext: jest.fn(async () => ({ blocked: true, aborted: true, blockedCode: 'SSRF_OFF_ORIGIN_REDIRECT', errors: ['Redirect externo bloqueado'] })),
                mergeDeepContext: jest.fn()
            },
            __out: {}
        };
        vm.createContext(blockSandbox);
        vm.runInContext(`${extractSrc}\n__out.extractPageData = extractPageData;`, blockSandbox);
        const blockedPage = await blockSandbox.__out.extractPageData('https://loja-inicial.exemplo/go');
        expect(blockedPage.blocked).toBe(true);
        expect(blockedPage.url).toBe('');
        expect(blockedFallbackSpy).not.toHaveBeenCalled();
        expect(blockedCacheSpy).not.toHaveBeenCalled();
    });
});

// ═══════════════════════════════════════════════════════════════════════════════
// PARTE 3: ENHANCED CONTENT EXTRACTOR & OCR
// ═══════════════════════════════════════════════════════════════════════════════

describe('A7-B2A Parte 3 — EnhancedContentExtractor & OCR (MIME, magic bytes, SVG, limites e fail-closed)', () => {
    test('detectRasterImageSignature valida corretamente PNG, JPEG, GIF, WEBP, BMP, TIFF e rejeita SVG/HTML', () => {
        expect(detectRasterImageSignature(VALID_PNG_BYTES)).toBe('png');
        expect(detectRasterImageSignature(VALID_JPEG_BYTES)).toBe('jpeg');
        expect(detectRasterImageSignature(Buffer.from('GIF89a\x01\x00'))).toBe('gif');
        expect(detectRasterImageSignature(Buffer.from('RIFF\x00\x00\x00\x00WEBP'))).toBe('webp');
        expect(detectRasterImageSignature(Buffer.from('BM\x00\x00\x00\x00\x00\x00'))).toBe('bmp');
        expect(detectRasterImageSignature(Buffer.from([0x49, 0x49, 0x2A, 0x00, 0x08]))).toBe('tiff');
        expect(detectRasterImageSignature(VALID_SVG_BYTES)).toBeNull();
        expect(detectRasterImageSignature(Buffer.from('<html>not image</html>'))).toBeNull();
    });

    test('Aceita PNG e JPEG válidos via safeFetchPublicUrl binário e envia Buffer íntegro para OCR', async () => {
        const recognizeSpy = jest.fn(async (buf) => ({
            data: { text: `Texto OCR detectado (${buf.length} bytes)` }
        }));

        const transport = createMockHttpTransport((hop) => {
            if (hop.path === '/oferta.png') {
                return { status: 200, headers: { 'content-type': 'image/png' }, body: VALID_PNG_BYTES };
            }
            return { status: 200, headers: { 'content-type': 'image/jpeg; charset=binary' }, body: VALID_JPEG_BYTES };
        });

        const extractor = new EnhancedContentExtractor({
            enableDynamic: false,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport,
            tesseractRecognize: recognizeSpy
        });

        const pngText = await extractor._processOCR('https://cdn.loja.exemplo/oferta.png');
        const jpgText = await extractor._processOCR('https://cdn.loja.exemplo/foto.jpg');

        expect(pngText).toContain('Texto OCR detectado');
        expect(jpgText).toContain('Texto OCR detectado');
        expect(recognizeSpy).toHaveBeenCalledTimes(2);
        expect(recognizeSpy.mock.calls[0][0].equals(VALID_PNG_BYTES)).toBe(true);
        expect(recognizeSpy.mock.calls[1][0].equals(VALID_JPEG_BYTES)).toBe(true);
    });

    test('Rejeita SVG, MIME incompatível, magic bytes falsificados, arquivo oversized e timeout sem chamar Tesseract', async () => {
        const recognizeSpy = jest.fn(async () => ({ data: { text: 'NAO_DEVE_RODAR' } }));
        const transport = createMockHttpTransport((hop) => {
            if (hop.path === '/svg-mime') {
                return { status: 200, headers: { 'content-type': 'image/svg+xml' }, body: VALID_SVG_BYTES };
            }
            if (hop.path === '/svg-spoof') {
                // Servidor mente Content-Type: image/png mas entrega SVG
                return { status: 200, headers: { 'content-type': 'image/png' }, body: VALID_SVG_BYTES };
            }
            if (hop.path === '/mime-mismatch') {
                // Header diz JPEG mas assinatura é PNG
                return { status: 200, headers: { 'content-type': 'image/jpeg' }, body: VALID_PNG_BYTES };
            }
            if (hop.path === '/oversized') {
                return { status: 200, headers: { 'content-type': 'image/png' }, body: Buffer.concat([VALID_PNG_BYTES, Buffer.alloc(1024, 1)]) };
            }
            if (hop.path === '/timeout') {
                return { emitTimeout: true };
            }
            return { status: 200, headers: { 'content-type': 'text/html' }, body: '<html>nope</html>' };
        });

        const extractor = new EnhancedContentExtractor({
            enableDynamic: false,
            maxImageBytes: 256,
            ocrTimeout: 100,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport,
            tesseractRecognize: recognizeSpy
        });

        expect(await extractor._processOCR('https://cdn.loja.exemplo/icone.svg')).toBe('');
        expect(await extractor._processOCR('https://cdn.loja.exemplo/svg-mime')).toBe('');
        expect(await extractor._processOCR('https://cdn.loja.exemplo/svg-spoof')).toBe('');
        expect(await extractor._processOCR('https://cdn.loja.exemplo/mime-mismatch')).toBe('');
        expect(await extractor._processOCR('https://cdn.loja.exemplo/html-page')).toBe('');
        expect(await extractor._processOCR('https://cdn.loja.exemplo/oversized')).toBe('');
        expect(await extractor._processOCR('https://cdn.loja.exemplo/timeout')).toBe('');
        expect(await extractor._processOCR('http://169.254.169.254/latest/meta-data/')).toBe('');

        expect(recognizeSpy).not.toHaveBeenCalled();
    });

    test('Rejeita estruturalmente PNG sem IHDR/IEND/dimensões, JPEG sem SOF/EOI, TIFF sem tags 256/257, dimensões zero/acima do limite e truncados antes do OCR', async () => {
        const pngNoIhdr = Buffer.concat([
            Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
            Buffer.from([0x00, 0x00, 0x00, 0x04, 0x74, 0x45, 0x58, 0x74, 0x41, 0x42, 0x43, 0x44, 0x00, 0x00, 0x00, 0x00]),
            Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82]),
            Buffer.alloc(16, 0)
        ]);
        const pngNoIend = VALID_PNG_BYTES.subarray(0, VALID_PNG_BYTES.length - 4);
        const pngStub16 = VALID_PNG_BYTES.subarray(0, 16);
        const pngZeroDims = buildCompletePngFixture(0, 32);
        const pngHugeDims = buildCompletePngFixture(10000, 4000);

        const jpegNoSof = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xFF, 0xD9]);
        const jpegNoEoi = VALID_JPEG_BYTES.subarray(0, VALID_JPEG_BYTES.length - 2);
        const jpegZeroDims = buildCompleteJpegFixture(64, 0);

        const tiffNoDimTags = Buffer.from([
            0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00,
            0x01, 0x00,
            0x00, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00
        ]);
        const tiffTruncated = tiffNoDimTags.subarray(0, 12);

        expect(validateRasterImageBuffer(pngNoIhdr, 'png').valid).toBe(false);
        expect(validateRasterImageBuffer(pngNoIend, 'png').valid).toBe(false);
        expect(validateRasterImageBuffer(pngStub16, 'png').valid).toBe(false);
        expect(validateRasterImageBuffer(pngZeroDims, 'png').valid).toBe(false);
        expect(validateRasterImageBuffer(pngHugeDims, 'png').valid).toBe(false);
        expect(validateRasterImageBuffer(jpegNoSof, 'jpeg').valid).toBe(false);
        expect(validateRasterImageBuffer(jpegNoEoi, 'jpeg').valid).toBe(false);
        expect(validateRasterImageBuffer(jpegZeroDims, 'jpeg').valid).toBe(false);
        expect(validateRasterImageBuffer(tiffNoDimTags, 'tiff').valid).toBe(false);
        expect(validateRasterImageBuffer(tiffTruncated, 'tiff').valid).toBe(false);

        const recognizeSpy = jest.fn(async () => ({ data: { text: 'NAO_DEVE_EXECUTAR' } }));
        const transport = createMockHttpTransport((hop) => {
            const payloads = {
                '/png-no-ihdr': { status: 200, headers: { 'content-type': 'image/png' }, body: pngNoIhdr },
                '/png-no-iend': { status: 200, headers: { 'content-type': 'image/png' }, body: pngNoIend },
                '/png-stub': { status: 200, headers: { 'content-type': 'image/png' }, body: pngStub16 },
                '/png-zero': { status: 200, headers: { 'content-type': 'image/png' }, body: pngZeroDims },
                '/jpeg-no-sof': { status: 200, headers: { 'content-type': 'image/jpeg' }, body: jpegNoSof },
                '/jpeg-no-eoi': { status: 200, headers: { 'content-type': 'image/jpeg' }, body: jpegNoEoi },
                '/tiff-no-dims': { status: 200, headers: { 'content-type': 'image/tiff' }, body: tiffNoDimTags },
                '/tiff-trunc': { status: 200, headers: { 'content-type': 'image/tiff' }, body: tiffTruncated }
            };
            return payloads[hop.path] || { status: 404, body: '' };
        });

        const extractor = new EnhancedContentExtractor({
            enableDynamic: false,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport,
            tesseractRecognize: recognizeSpy
        });

        for (const p of ['/png-no-ihdr', '/png-no-iend', '/png-stub', '/png-zero', '/jpeg-no-sof', '/jpeg-no-eoi', '/tiff-no-dims', '/tiff-trunc']) {
            expect(await extractor._processOCR(`https://cdn.loja.exemplo${p}`)).toBe('');
        }
        expect(recognizeSpy).not.toHaveBeenCalled();
    });

    test('extractComplete aborta antes de _extractBasic e Tesseract quando URL ou redirect é bloqueado', async () => {
        const recognizeSpy = jest.fn(async () => ({ data: { text: 'NAO_DEVE_RODAR' } }));
        const transport = createMockHttpTransport((hop) => {
            if (hop.path === '/redir-priv') {
                return { status: 302, headers: { location: 'http://127.0.0.1:6379/secret.png' } };
            }
            return {
                status: 200,
                headers: { 'content-type': 'text/html' },
                body: '<html><body><p>Curto</p><img src="http://169.254.169.254/img.png"><img src="https://cdn.loja.exemplo/ok.png"></body></html>'
            };
        });

        const extractor = new EnhancedContentExtractor({
            enableDynamic: false,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport,
            tesseractRecognize: recognizeSpy
        });

        // 1) Bloqueio direto de URL privada (zero rede, zero OCR)
        const blockedRes = await extractor.extractComplete('http://127.0.0.1:8080/painel');
        expect(blockedRes.success).toBe(false);
        expect(blockedRes.blocked).toBe(true);
        expect(blockedRes.allImages).toEqual([]);
        expect(recognizeSpy).not.toHaveBeenCalled();
        expect(transport.observedHops).toHaveLength(0);

        // 2) Redirect bloqueado durante _extractBasic interrompe cascata antes do OCR
        const redirBlockedRes = await extractor.extractComplete('https://armadilha.exemplo/redir-priv');
        expect(redirBlockedRes.success).toBe(false);
        expect(redirBlockedRes.blocked).toBe(true);
        expect(redirBlockedRes.aborted).toBe(true);
        expect(recognizeSpy).not.toHaveBeenCalled();
    });
});

// ═══════════════════════════════════════════════════════════════════════════════
// PARTE 4: JINA READER & GOOGLE CACHE
// ═══════════════════════════════════════════════════════════════════════════════

describe('A7-B2A Parte 4 — lib/puppeteer-extractor.js (Google Cache, Jina Reader, cache e fallback)', () => {
    const origFeaturePuppeteer = process.env.FEATURE_PUPPETEER;

    beforeEach(() => {
        process.env.FEATURE_PUPPETEER = 'true';
    });

    afterAll(() => {
        if (origFeaturePuppeteer === undefined) {
            delete process.env.FEATURE_PUPPETEER;
        } else {
            process.env.FEATURE_PUPPETEER = origFeaturePuppeteer;
        }
    });

    test('Bloqueia URL original privada e DNS privado ANTES de consultar Google Cache, Jina Reader ou Puppeteer', async () => {
        const transport = createMockHttpTransport(() => ({ status: 200, body: 'OK' }));
        const puppeteerFallbackSpy = jest.fn(async () => ({ text: 'nao deve rodar', links: [] }));

        expect(await extractWithGoogleCache('http://127.0.0.1:8080/admin', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        })).toBeNull();

        expect(await extractWithJinaReader('http://169.254.169.254/latest/meta-data/', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        })).toBeNull();

        const blockedRes = await enrichWithPuppeteerFallback(
            'https://dns-trap.exemplo/oferta',
            { cleanText: '' },
            null,
            {
                dnsLookup: async () => [{ address: '192.168.1.10', family: 4 }],
                httpsModule: transport,
                extractWithPuppeteerFn: puppeteerFallbackSpy,
                isPuppeteerAvailable: () => true
            }
        );

        expect(blockedRes.blocked).toBe(true);
        expect(blockedRes.aborted).toBe(true);
        expect(transport.observedHops).toHaveLength(0);
        expect(puppeteerFallbackSpy).not.toHaveBeenCalled();
        expect(getCached('https://dns-trap.exemplo/oferta')).toBeNull();
    });

    test('Consulta válida de Google Cache e Jina Reader via safeFetchPublicUrl e filtra links inseguros', async () => {
        const googleHtml = `<html><body><h1>Produto Oficial Completo</h1>
            <p>${'Conteúdo detalhado do produto oficial com bônus exclusivos e garantia. '.repeat(8)}</p>
            <a href="https://pay.kiwify.com.br/abc123">Comprar Agora</a>
            <a href="http://127.0.0.1/checkout-malicioso">Checkout Falso</a>
        </body></html>`;

        const transport = createMockHttpTransport((hop) => {
            if (hop.hostname === 'webcache.googleusercontent.com') {
                return { status: 200, headers: { 'content-type': 'text/html' }, body: googleHtml };
            }
            if (hop.hostname === 'r.jina.ai') {
                return {
                    status: 200,
                    headers: { 'content-type': 'text/plain' },
                    body: `${'Texto markdown legítimo do Jina Reader com detalhes comerciais. '.repeat(5)}\n[Comprar](https://hotmart.com/p1)\n[Local](http://10.0.0.1/p2)`
                };
            }
            return { status: 404, body: '' };
        });

        const gOut = await extractWithGoogleCache('https://site-valido.exemplo/oferta', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });
        expect(gOut).not.toBeNull();
        expect(gOut.links.map(l => l.href)).toEqual(['https://pay.kiwify.com.br/abc123']);

        const jOut = await extractWithJinaReader('https://site-valido.exemplo/oferta', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });
        expect(jOut).not.toBeNull();
        expect(jOut.links.map(l => l.href)).toEqual(['https://hotmart.com/p1']);

        // extractAllLinks filtra links locais diretamente
        const $ = cheerio.load('<a href="http://localhost:3000/a">A</a><a href="https://seguro.exemplo/b">B</a>');
        expect(extractAllLinks($, 'https://seguro.exemplo').map(l => l.href)).toEqual(['https://seguro.exemplo/b']);
    });

    test('Redirect inseguro de Jina Reader/Google Cache aborta fallback sem cache e sem Puppeteer; 503 cai graciosamente', async () => {
        const puppeteerSpy = jest.fn(async () => ({ text: 'nao deve rodar apos redirect bloqueado', links: [] }));

        // Redirect inseguro em r.jina.ai (Google Cache indisponível 503)
        const redirTransport = createMockHttpTransport((hop) => {
            if (hop.hostname === 'webcache.googleusercontent.com') {
                return { status: 503, body: 'Service Unavailable' };
            }
            if (hop.hostname === 'r.jina.ai') {
                return { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } };
            }
            return { status: 404, body: '' };
        });

        const res = await enrichWithPuppeteerFallback(
            'https://site-spa.exemplo/landing',
            { cleanText: '' },
            null,
            {
                dnsLookup: makePublicDnsLookup(),
                httpsModule: redirTransport,
                extractWithPuppeteerFn: puppeteerSpy,
                isPuppeteerAvailable: () => true
            }
        );

        expect(res.blocked).toBe(true);
        expect(res.aborted).toBe(true);
        expect(puppeteerSpy).not.toHaveBeenCalled();
        expect(getCached('https://site-spa.exemplo/landing')).toBeNull();

        // Quando ambos serviços ficam indisponíveis (503) e Puppeteer desabilitado, retorna pageData intacto sem erro
        const unavailableTransport = createMockHttpTransport(() => ({ status: 503, body: 'Unavailable' }));
        const origPage = { cleanText: 'original curto' };
        const unavailRes = await enrichWithPuppeteerFallback(
            'https://site-spa2.exemplo/landing',
            origPage,
            null,
            {
                dnsLookup: makePublicDnsLookup(),
                httpsModule: unavailableTransport,
                isPuppeteerAvailable: () => false
            }
        );
        expect(unavailRes).toBe(origPage);
        expect(shouldUsePuppeteer({ blocked: true, cleanText: '' })).toBe(false);
        expect(shouldUsePuppeteer({ aborted: true, cleanText: '' })).toBe(false);
    });
});

// ═══════════════════════════════════════════════════════════════════════════════
// PARTE 5: /api/extract-enhanced, SistemaExtracaoApurado, bonus.js & validateCheckoutUrl
// ═══════════════════════════════════════════════════════════════════════════════

describe('A7-B2A Parte 5 — /api/extract-enhanced, SistemaExtracaoApurado, bonus.js e validateCheckoutUrl', () => {
    function loadServerBonusAndRouteHarness(routeOptions = {}) {
        const sistemaSrc = sliceBetween(
            SERVER_SRC,
            'class SistemaExtracaoApurado {',
            '// ===== FIM DO SISTEMA APRIMORADO ====='
        );
        const routeSrc = sliceBetween(
            SERVER_SRC,
            'app.post("/api/extract-enhanced",',
            '// /api/extract endpoint (ORIGINAL - mantido para compatibilidade)'
        );

        const app = express();
        app.use(express.json());
        const billingMiddleware = (_req, _res, next) => next();
        const extractionRateLimitMiddleware = (_req, _res, next) => next();

        const sandbox = {
            app,
            billingMiddleware,
            extractionRateLimitMiddleware,
            process,
            console,
            JSON, String, Number, Boolean, Array, Object, Error, URL, Set, Promise,
            cheerio,
            validatePublicHttpUrlSyntax,
            safeFetchPublicUrl: routeOptions.safeFetchPublicUrl || safeFetchPublicUrl,
            sanitizeNetworkErrorMessage,
            sistemaContatosAprimorado: {
                extrairContatosAprimorado: () => ({ telefone: [], whatsapp: [], email: [], site: [], endereco: [] })
            },
            analytics: { extractRequests: 0, errors: 0 },
            logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
            billingManager: { trackUsage: jest.fn() },
            __exports: {}
        };

        vm.createContext(sandbox);
        vm.runInContext(
            `${sistemaSrc}\n__exports.SistemaExtracaoApurado = SistemaExtracaoApurado;\n__exports.sistemaExtracao = sistemaExtracao;\n${routeSrc}`,
            sandbox
        );

        return { app, ...sandbox.__exports };
    }

    test('POST /api/extract-enhanced rejeita URL privada/metadata, bloqueio DNS e ETIMEDOUT de forma controlada e aceita URL pública', async () => {
        const dnsPrivateFetch = jest.fn(async (targetUrl) => {
            if (targetUrl.includes('timeout.exemplo')) {
                return { ok: false, blocked: false, abortFallbacks: true, code: 'ETIMEDOUT', error: 'Tempo limite excedido ao acessar a página informada' };
            }
            if (targetUrl.includes('dns-privado.exemplo')) {
                return { ok: false, blocked: true, abortFallbacks: true, code: 'SSRF_DNS_PRIVATE_IP', error: 'Domínio resolve para endereço privado ou reservado' };
            }
            return {
                ok: true,
                status: 200,
                finalUrl: targetUrl,
                data: '<html><head><title>Curso</title></head><body><p class="bonus">Bônus exclusivo grátis</p><p class="price">R$ 197,00</p></body></html>'
            };
        });

        const { app, sistemaExtracao } = loadServerBonusAndRouteHarness({
            safeFetchPublicUrl: dnsPrivateFetch
        });

        // URL privada barrada na rota antes de chamar sistemaExtracao
        const privResp = await request(app)
            .post('/api/extract-enhanced')
            .send({ url: 'http://127.0.0.1:8080/internal' });
        expect(privResp.status).toBe(400);
        expect(privResp.body.blocked).toBe(true);
        expect(dnsPrivateFetch).not.toHaveBeenCalled();

        // Bloqueio em runtime dentro de SistemaExtracaoApurado
        const runtimeBlocked = await request(app)
            .post('/api/extract-enhanced')
            .send({ url: 'https://dns-privado.exemplo/landing' });
        expect(runtimeBlocked.status).toBe(400);
        expect(runtimeBlocked.body.blocked).toBe(true);

        // Timeout controlado -> HTTP 504
        const timeoutResp = await request(app)
            .post('/api/extract-enhanced')
            .send({ url: 'https://timeout.exemplo/landing' });
        expect(timeoutResp.status).toBe(504);
        expect(timeoutResp.body.aborted).toBe(true);

        // URL pública legítima -> 200 com bônus detectado
        const okResp = await request(app)
            .post('/api/extract-enhanced')
            .send({ url: 'https://curso-ok.exemplo/landing' });
        expect(okResp.status).toBe(200);
        expect(okResp.body.success).toBe(true);
        expect(okResp.body.data.bonus.length).toBeGreaterThan(0);

        // Direct SistemaExtracaoApurado bloqueia sem vazar detalhes
        const directBlocked = await sistemaExtracao.extrairDadosCompletos('http://169.254.169.254/latest/meta-data/');
        expect(directBlocked.blocked).toBe(true);
        expect(directBlocked.erro).toBeTruthy();
    });

    test('lib/extraction/bonus.js usa safeFetchPublicUrl sem axios direto e bloqueia redirect inseguro', async () => {
        const bonusPath = path.resolve(__dirname, '../../../lib/extraction/bonus.js');
        const bonusSrc = fs.readFileSync(bonusPath, 'utf8');
        expect(bonusSrc).not.toMatch(/require\(['"]axios['"]\)/);

        const extractor = new BonusSistemaExtracaoApurado();
        const transport = createMockHttpTransport((hop) => {
            if (hop.hostname === 'evil-redir.exemplo') {
                return { status: 302, headers: { location: 'http://10.0.0.1/admin' } };
            }
            return {
                status: 200,
                headers: { 'content-type': 'text/html' },
                body: '<html><head><title>Curso Bônus</title></head><body><div class="bonus">Bônus especial incluído</div></body></html>'
            };
        });

        const directPriv = await extractor.extrairDadosCompletos('http://127.0.0.1/x', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });
        expect(directPriv.blocked).toBe(true);
        expect(transport.observedHops).toHaveLength(0);

        const redirPriv = await extractor.extrairDadosCompletos('https://evil-redir.exemplo/', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });
        expect(redirPriv.blocked).toBe(true);
        expect(transport.observedHops).toHaveLength(1);

        const ok = await extractor.extrairDadosCompletos('https://curso-bonus.exemplo/', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });
        expect(ok.erro).toBeUndefined();
        expect(ok.bonus.length).toBeGreaterThan(0);
    });

    test('validateCheckoutUrl (v16-decision-engine.js) falha fechado em SSRF, redirect inseguro, auto-referência e timeout', async () => {
        const v16Path = path.resolve(__dirname, '../../../lib/v16-decision-engine.js');
        const v16Src = fs.readFileSync(v16Path, 'utf8');
        expect(v16Src).not.toMatch(/require\(['"]axios['"]\)/);

        const transport = createMockHttpTransport((hop) => {
            if (hop.hostname === 'ck-ok.exemplo') {
                return { status: 200, body: '' };
            }
            if (hop.hostname === 'ck-head-blocked.exemplo') {
                // Gateway recusa HEAD com 405, mas aceita GET 200
                return hop.method === 'HEAD' ? { status: 405, body: '' } : { status: 200, body: 'OK' };
            }
            if (hop.hostname === 'ck-redir-privado.exemplo') {
                return { status: 302, headers: { location: 'http://127.0.0.1:6379/pay' } };
            }
            if (hop.hostname === 'ck-redir-self.exemplo') {
                return { status: 302, headers: { location: 'https://linkmagico.app.br/chatbot' } };
            }
            if (hop.hostname === 'ck-timeout.exemplo') {
                return { emitTimeout: true };
            }
            return { status: 500, body: '' };
        });

        // Bloqueios diretos (zero chamada HTTP)
        expect(await validateCheckoutUrl('http://127.0.0.1:3000/pay', { httpsModule: transport, dnsLookup: makePublicDnsLookup() })).toBe(false);
        expect(await validateCheckoutUrl('http://169.254.169.254/latest', { httpsModule: transport, dnsLookup: makePublicDnsLookup() })).toBe(false);
        expect(await validateCheckoutUrl('https://linkmagico.app.br/pay', { httpsModule: transport, dnsLookup: makePublicDnsLookup() })).toBe(false);
        expect(transport.observedHops).toHaveLength(0);

        // Redirect inseguro -> false (fail-closed)
        expect(await validateCheckoutUrl('https://ck-redir-privado.exemplo/pay', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        })).toBe(false);

        // Redirect para auto-referência (linkmagico) -> false (fail-closed)
        expect(await validateCheckoutUrl('https://ck-redir-self.exemplo/pay', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        })).toBe(false);

        // Timeout -> false sem tentar fallback GET desnecessário e sem fail-open
        const timeoutTransport = createMockHttpTransport(() => ({ emitTimeout: true }));
        expect(await validateCheckoutUrl('https://ck-timeout.exemplo/pay', {
            timeout: 100,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: timeoutTransport
        })).toBe(false);
        expect(timeoutTransport.observedHops).toHaveLength(1);

        // Exceção inesperada no resolver -> fail-closed (false, nunca true)
        expect(await validateCheckoutUrl('https://excecao.exemplo/pay', {
            safeFetchPublicUrl: async () => { throw new Error('unexpected failure'); }
        })).toBe(false);

        // URL pública válida (200 HEAD) e fallback HEAD 405 -> GET 200
        expect(await validateCheckoutUrl('https://ck-ok.exemplo/pay', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        })).toBe(true);
        expect(await validateCheckoutUrl('https://ck-head-blocked.exemplo/pay', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        })).toBe(true);
    });
});
