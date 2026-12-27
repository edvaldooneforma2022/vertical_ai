'use strict';

/**
 * Testes Unitários e de Integração Isolados — A7-B2A-R1
 * Validação das correções pontuais F-03, F-04, F-05, F-06, F-07 e F-08.
 *
 * REGRAS DE ISOLAMENTO:
 * - USE_POSTGRES=false, DATABASE_URL="" (zero acesso a PostgreSQL/SQLite real).
 * - Transporte HTTP/HTTPS, DNS, Puppeteer e Tesseract simulados em memória.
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
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const { EventEmitter } = require('events');
const cheerio = require('cheerio');
const puppeteerClient = require('../../../lib/puppeteer-client');

const {
    validatePublicHttpUrlSyntax,
    safeFetchPublicUrl,
    sanitizeNetworkErrorMessage,
    sanitizeLogUrl,
    sanitizeLogUrlsInText,
    isSameOrigin,
    getExtractionSecurityState
} = require('../../../lib/utils/ssrf-guard');

const {
    extractWithPuppeteer,
    extractWithGoogleCache,
    extractWithJinaReader,
    extractAllLinks,
    enrichWithPuppeteerFallback,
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
} = require('../../../lib/puppeteer-extractor');

const {
    crawlDomain,
    crawlDomainWithStatus,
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
    isSelfReferenceUrl,
    validateCheckoutUrl,
    _clearCheckoutValidationCache
} = require('../../../lib/v16-decision-engine');

const SERVER_PATH = path.resolve(__dirname, '../../../server.js');
const SERVER_SRC = fs.readFileSync(SERVER_PATH, 'utf8');

function sliceBetween(src, startMarker, endMarker) {
    const startIdx = src.indexOf(startMarker);
    if (startIdx === -1) throw new Error(`Marcador inicial não encontrado: ${startMarker}`);
    if (!endMarker) return src.slice(startIdx);
    const endIdx = src.indexOf(endMarker, startIdx + startMarker.length);
    if (endIdx === -1) throw new Error(`Marcador final não encontrado: ${endMarker}`);
    return src.slice(startIdx, endIdx);
}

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
                if (err) process.nextTick(() => req.emit('error', err));
            };

            req.end = () => {
                const lookupFn = reqOptions.lookup;

                const deliver = (resolvedAddress) => {
                    const socket = new EventEmitter();
                    socket.connecting = true;
                    socket.remoteAddress = resolvedAddress;
                    socket.destroy = () => { socket.destroyed = true; };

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
                        res.destroy = () => { res.destroyed = true; };

                        if (onResponse) onResponse(res);
                        if (destroyed) return;

                        process.nextTick(() => {
                            if (destroyed || res.destroyed) return;
                            if (Array.isArray(spec.chunks)) {
                                for (const chunk of spec.chunks) {
                                    // Simula transporte emitindo chunks no mesmo loop caso não respeite destroyed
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
                    lookupFn(reqOptions.hostname, { all: false }, (err, address) => {
                        if (err) {
                            process.nextTick(() => req.emit('error', err));
                            return;
                        }
                        deliver(address);
                    });
                } else {
                    deliver(reqOptions.hostname);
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

// Construtores de imagens raster binárias estruturalmente válidas (sintéticas, sem rede externa)
function buildPngBuffer(width = 64, height = 32) {
    const sig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    const ihdrData = Buffer.alloc(13);
    ihdrData.writeUInt32BE(width, 0);
    ihdrData.writeUInt32BE(height, 4);
    ihdrData[8] = 8; // bit depth
    ihdrData[9] = 2; // RGB
    const ihdrChunk = Buffer.concat([
        Buffer.from([0x00, 0x00, 0x00, 0x0D]),
        Buffer.from('IHDR', 'ascii'),
        ihdrData,
        Buffer.alloc(4, 0xAA) // CRC sintético
    ]);
    const iendChunk = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82]);
    return Buffer.concat([sig, ihdrChunk, iendChunk]);
}

function buildJpegBuffer(width = 64, height = 32) {
    const sof0 = Buffer.alloc(11);
    sof0[0] = 0xFF; sof0[1] = 0xC0;
    sof0.writeUInt16BE(9, 2); // segLen (>=7)
    sof0[4] = 8; // precision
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

function buildGifBuffer(width = 64, height = 32) {
    const buf = Buffer.alloc(14, 0);
    Buffer.from('GIF89a', 'ascii').copy(buf, 0);
    buf.writeUInt16LE(width, 6);
    buf.writeUInt16LE(height, 8);
    buf[13] = 0x3B;
    return buf;
}

function buildBmpBuffer(width = 32, height = 16) {
    const buf = Buffer.alloc(58, 0);
    buf[0] = 0x42; buf[1] = 0x4D; // 'BM'
    buf.writeUInt32LE(58, 2);
    buf.writeUInt32LE(54, 10);
    buf.writeUInt32LE(40, 14);
    buf.writeInt32LE(width, 18);
    buf.writeInt32LE(height, 22);
    buf.writeUInt16LE(1, 26);
    buf.writeUInt16LE(24, 28);
    return buf;
}

function buildWebpLosslessBuffer(width = 64, height = 32) {
    const buf = Buffer.alloc(28, 0);
    Buffer.from('RIFF', 'ascii').copy(buf, 0);
    buf.writeUInt32LE(20, 4);
    Buffer.from('WEBP', 'ascii').copy(buf, 8);
    Buffer.from('VP8L', 'ascii').copy(buf, 12);
    buf.writeUInt32LE(8, 16);
    buf[20] = 0x2F;
    const packed = ((width - 1) & 0x3FFF) | (((height - 1) & 0x3FFF) << 14);
    buf.writeUInt32LE(packed >>> 0, 21);
    return buf;
}

function buildTiffBuffer(width = 64, height = 32) {
    // 8 byte header + 2 byte count + 2*12 byte entries = 34 bytes
    const buf = Buffer.alloc(34, 0);
    Buffer.from([0x49, 0x49, 0x2A, 0x00]).copy(buf, 0); // Little-endian 42
    buf.writeUInt32LE(8, 4); // IFD at 8
    buf.writeUInt16LE(2, 8); // 2 entries
    // Entry 1: tag 256 (ImageWidth), type 4 (LONG)
    buf.writeUInt16LE(256, 10);
    buf.writeUInt16LE(4, 12);
    buf.writeUInt32LE(1, 14);
    buf.writeUInt32LE(width, 18);
    // Entry 2: tag 257 (ImageLength), type 4 (LONG)
    buf.writeUInt16LE(257, 22);
    buf.writeUInt16LE(4, 24);
    buf.writeUInt32LE(1, 26);
    buf.writeUInt32LE(height, 30);
    return buf;
}

function loadServerExtractPageDataHarness(overrides = {}) {
    const cacheStore = new Map();
    const setCacheData = (key, data) => {
        if (!key || !data || typeof data !== 'object') return;
        if (data.blocked || data.aborted || data.abortFallbacks || data.partialFailure || data.secondaryBlocked || data.secondaryAborted || data.error) {
            return;
        }
        cacheStore.set(key, JSON.parse(JSON.stringify(data)));
    };
    const getCacheData = (key) => {
        return cacheStore.has(key) ? JSON.parse(JSON.stringify(cacheStore.get(key))) : null;
    };

    const extractSrc = sliceBetween(
        SERVER_SRC,
        'function buildBlockedExtractionResult(',
        '// ===== LLM Integration ====='
    );

    const enhancedSpy = overrides.enhancedExtractComplete || jest.fn(async () => ({ dynamicText: '' }));
    const deepExploreSpy = overrides.exploreDeepContext || jest.fn(async () => ({
        globalContext: true, mainPageOk: true, pagesExplored: 1, confidenceScore: 50, faq: [], checkout: [], contatos: { whatsapp: [], whatsappLinks: [] }
    }));
    const deepMergeSpy = overrides.mergeDeepContext || jest.fn(mergeDeepContext);
    const ppFallbackSpy = overrides.enrichWithPuppeteerFallback || jest.fn(async (_u, pd) => pd);
    const loggerSpy = overrides.logger || { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const css2GotoSpy = jest.fn(async () => {});

    const sandbox = {
        Date, Math, JSON, String, Number, Boolean, Array, Object, Error, URL, Set, Map, Promise, AbortController,
        process: { env: { FEATURE_PUPPETEER: 'true' }, nextTick: process.nextTick },
        setTimeout,
        clearTimeout,
        console,
        cheerio,
        validatePublicHttpUrlSyntax,
        safeFetchPublicUrl: overrides.safeFetchPublicUrl || jest.fn(),
        sanitizeNetworkErrorMessage,
        analytics: { failedExtractions: 0, successfulExtractions: 0 },
        logger: loggerSpy,
        featureFlags: overrides.featureFlags || { isEnabled: () => true },
        getCacheData: overrides.getCacheData || getCacheData,
        setCacheData: overrides.setCacheData || setCacheData,
        extractCleanTextFromHTML: (html) => cheerio.load(html)('body').text().trim(),
        safeTruncate: (s, n) => String(s || '').slice(0, n),
        extractBonuses: () => [],
        extractPrices: () => [],
        sistemaContatosAprimorado: { extrairContatosAprimorado: () => ({ telefone: [], whatsapp: [], email: [], site: [], endereco: [] }) },
        uniqueLines: (s) => s,
        _puppeteerExtractor: { isAvailable: () => false, enrichWithPuppeteerFallback: ppFallbackSpy },
        enhancedExtractor: overrides.disableEnhanced ? null : { extractComplete: enhancedSpy },
        _concurrencyLimiter: null,
        _isMemoryCritical: () => false,
        _getMemoryUsage: () => ({ rss: 64 }),
        _markPuppeteerUsed: jest.fn(),
        _deepContextExplorer: overrides.disableDeep ? null : { exploreDeepContext: deepExploreSpy, mergeDeepContext: deepMergeSpy },
        require: (mod) => {
            if (mod === './lib/puppeteer-client') {
                return {
                    isAvailable: () => Boolean(overrides.enableCss2Puppeteer),
                    getBrowser: async () => ({
                        newPage: async () => ({
                            setUserAgent: async () => {},
                            setRequestInterception: async () => {},
                            on: () => {},
                            goto: css2GotoSpy,
                            evaluate: async () => ({ checkoutCandidates: [], whatsappCandidates: [], scanned: 0 }),
                            close: async () => {}
                        })
                    })
                };
            }
            if (mod === './lib/puppeteer-ssrf-interceptor') {
                return require('../../../lib/puppeteer-ssrf-interceptor');
            }
            if (mod === './lib/extraction-rate-limiter') {
                return require('../../../lib/extraction-rate-limiter');
            }
            return {};
        },
        __out: {}
    };

    vm.createContext(sandbox);
    vm.runInContext(`${extractSrc}\n__out.extractPageData = extractPageData;`, sandbox);

    return {
        extractPageData: sandbox.__out.extractPageData,
        cacheStore,
        enhancedSpy,
        deepExploreSpy,
        deepMergeSpy,
        ppFallbackSpy,
        css2GotoSpy,
        loggerSpy
    };
}

beforeEach(() => {
    _clearCrawlCache();
    _clearPuppeteerCache();
    _clearCheckoutValidationCache();
});

// ═══════════════════════════════════════════════════════════════════════════════
// 3.1 F-03 — ISOLAMENTO DE CACHE PUPPETEER E SERVER DATACACHE
// ═══════════════════════════════════════════════════════════════════════════════

describe('A7-B2A-R1 3.1 (F-03) — Isolamento completo do _puppeteerCache e proteção contra contaminação', () => {
    const origFeaturePp = process.env.FEATURE_PUPPETEER;
    const origAllowQuery = process.env.REMOTE_READER_ALLOW_QUERY;

    beforeEach(() => {
        process.env.FEATURE_PUPPETEER = 'true';
        process.env.REMOTE_READER_ALLOW_QUERY = 'true';
    });

    afterAll(() => {
        if (origFeaturePp === undefined) delete process.env.FEATURE_PUPPETEER;
        else process.env.FEATURE_PUPPETEER = origFeaturePp;
        if (origAllowQuery === undefined) delete process.env.REMOTE_READER_ALLOW_QUERY;
        else process.env.REMOTE_READER_ALLOW_QUERY = origAllowQuery;
    });

    test('1-4. Reutiliza cache para mesmo tenant/URL, mas isola por query string, tenant e assistente sem vazar chave/dados sensíveis', async () => {
        let fetchCount = 0;
        const transport = createMockHttpTransport((hop) => {
            if (hop.hostname === 'r.jina.ai') {
                fetchCount++;
                const q = hop.path.includes('prod=2') ? 'PRODUTO_DOIS' : 'PRODUTO_UM';
                return {
                    status: 200,
                    headers: { 'content-type': 'text/plain' },
                    body: `Conteúdo detalhado ${q} com garantia total e descrição completa do curso profissional. `.repeat(5)
                };
            }
            return { status: 404, body: 'Not found' };
        });

        const baseOptsA = {
            tenantId: 'tenant-uuid-alpha',
            assistantId: 'ast-alpha-1',
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        };

        // 1. Mesmo tenant + mesma URL -> hit de cache na 2ª chamada + clone seguro
        const res1 = await enrichWithPuppeteerFallback(
            'https://loja.exemplo/oferta?prod=1',
            { cleanText: '', checkoutLink: 'https://pay.alpha.exemplo/ck1' },
            null,
            baseOptsA
        );
        const hopsAfterFirst = fetchCount;
        res1.mutacaoExterna = 'NAO_DEVE_VAZAR';

        const res1Cached = await enrichWithPuppeteerFallback(
            'https://loja.exemplo/oferta?prod=1',
            { cleanText: '', checkoutLink: 'https://pay.alpha.exemplo/ck1' },
            null,
            baseOptsA
        );
        expect(fetchCount).toBe(hopsAfterFirst);
        expect(res1Cached.cleanText).toContain('PRODUTO_UM');
        expect(res1Cached.mutacaoExterna).toBeUndefined();

        // 2. Query string diferente (?prod=2) -> miss de cache, não recebe PRODUTO_UM nem ck1 incorretamente se diferir
        const res2 = await enrichWithPuppeteerFallback(
            'https://loja.exemplo/oferta?prod=2',
            { cleanText: '' },
            null,
            baseOptsA
        );
        expect(fetchCount).toBeGreaterThan(hopsAfterFirst);
        expect(res2.cleanText).toContain('PRODUTO_DOIS');
        expect(res2.checkoutLink).toBeUndefined();

        // 3. Tenants diferentes na MESMA URL -> não compartilham conteúdo dependente de tenant (ex. checkoutLink/apiKey)
        const hopsBeforeTenantB = fetchCount;
        const resB = await enrichWithPuppeteerFallback(
            'https://loja.exemplo/oferta?prod=1',
            { cleanText: '', checkoutLink: 'https://pay.beta.exemplo/ck-privado-beta' },
            null,
            {
                tenantId: 'tenant-uuid-beta',
                assistantId: 'ast-alpha-1',
                dnsLookup: makePublicDnsLookup(),
                httpsModule: transport
            }
        );
        expect(fetchCount).toBeGreaterThan(hopsBeforeTenantB);
        expect(resB.checkoutLink).toBe('https://pay.beta.exemplo/ck-privado-beta');
        expect(resB.checkoutLink).not.toBe('https://pay.alpha.exemplo/ck1');

        // 4. Assistentes diferentes no mesmo tenant e URL -> não compartilham contexto privado
        const hopsBeforeAst2 = fetchCount;
        const resAst2 = await enrichWithPuppeteerFallback(
            'https://loja.exemplo/oferta?prod=1',
            { cleanText: '', shortCode: 'scAst2' },
            null,
            {
                tenantId: 'tenant-uuid-alpha',
                assistantId: 'ast-alpha-2',
                dnsLookup: makePublicDnsLookup(),
                httpsModule: transport
            }
        );
        expect(fetchCount).toBeGreaterThan(hopsBeforeAst2);
        expect(resAst2.shortCode).toBe('scAst2');

        // Chave é hash determinístico SHA-256 (nunca expõe API key nem parâmetros em texto puro)
        const secretKey = 'LMV7-SECRET-RAW-KEY';
        const hashedKey = buildCacheKey('https://loja.exemplo/oferta?token=segredo', { apiKey: secretKey, tenantId: 't1' });
        expect(hashedKey).toMatch(/^[0-9a-f]{64}$/);
        expect(hashedKey).not.toContain(secretKey);
        expect(hashedKey).not.toContain('segredo');
    });

    test('5-8. Bloqueio, aborto e falha parcial não gravam cache; TTL e invalidação funcionam', () => {
        const ctx = { tenantId: 't-1', assistantId: 'a-1', ttlMs: 30 };

        expect(setCache('https://site.exemplo/p', { blocked: true, cleanText: 'parcial' }, ctx)).toBe(false);
        expect(getCached('https://site.exemplo/p', ctx)).toBeNull();

        expect(setCache('https://site.exemplo/p', { aborted: true, cleanText: 'parcial' }, ctx)).toBe(false);
        expect(setCache('https://site.exemplo/p', { partialFailure: true, cleanText: 'parcial' }, ctx)).toBe(false);
        expect(setCache('https://site.exemplo/p', { method: 'failed', cleanText: 'erro' }, ctx)).toBe(false);
        expect(setCache('https://site.exemplo/p', { cleanText: '   ' }, ctx)).toBe(false);
        expect(getCached('https://site.exemplo/p', ctx)).toBeNull();

        // Sucesso válido grava e invalidação/TTL removem corretamente
        expect(setCache('https://site.exemplo/p', { cleanText: 'Conteúdo completo válido', _puppeteerFallback: { used: true } }, ctx)).toBe(true);
        expect(getCached('https://site.exemplo/p', ctx)?.cleanText).toBe('Conteúdo completo válido');

        expect(invalidateCached('https://site.exemplo/p', ctx)).toBe(true);
        expect(getCached('https://site.exemplo/p', ctx)).toBeNull();

        // Expiração por TTL curto determinístico
        const realNow = Date.now;
        let fakeNow = 1000000;
        Date.now = () => fakeNow;
        try {
            expect(setCache('https://site.exemplo/ttl', { cleanText: 'Valido antes TTL' }, { tenantId: 't1', ttlMs: 50 })).toBe(true);
            expect(getCached('https://site.exemplo/ttl', { tenantId: 't1', ttlMs: 50 })?.cleanText).toBe('Valido antes TTL');
            fakeNow += 100;
            expect(getCached('https://site.exemplo/ttl', { tenantId: 't1', ttlMs: 50 })).toBeNull();
        } finally {
            Date.now = realNow;
        }
    });

    test('Server setCacheData/getCacheData real isola clones e recusa gravação de bloqueado/abortado/partialFailure', () => {
        const setFnSrc = sliceBetween(SERVER_SRC, 'const dataCache = new Map();', '// ===== Utility functions =====');
        const sandbox = { Map, Date, JSON, Object };
        vm.createContext(sandbox);
        vm.runInContext(`${setFnSrc}\nthis.__api = { dataCache, setCacheData, getCacheData };`, sandbox);
        const { dataCache, setCacheData, getCacheData } = sandbox.__api;

        setCacheData('https://b.exemplo/', { blocked: true, cleanText: 'x' });
        setCacheData('https://a.exemplo/', { aborted: true, cleanText: 'x' });
        setCacheData('https://p.exemplo/', { partialFailure: true, cleanText: 'principal' });
        expect(dataCache.size).toBe(0);

        setCacheData('https://ok.exemplo/', { cleanText: 'Público limpo', title: 'Ok' });
        const fromA = getCacheData('https://ok.exemplo/');
        fromA.custom_instructions = 'INSTRUCAO_CONFIDENCIAL_TENANT_A';
        const fromB = getCacheData('https://ok.exemplo/');
        expect(fromB.custom_instructions).toBeUndefined();
    });

    test('R2-01 (P0): enrichWithPuppeteerFallback isola Tenant A/Assistente A vs Tenant B/Assistente B com MESMA URL e MESMO pageData inicial + sem fallback auth->public + LRU', async () => {
        let fetchCount = 0;
        const transport = createMockHttpTransport((hop) => {
            if (hop.hostname === 'r.jina.ai') {
                fetchCount++;
                return {
                    status: 200,
                    headers: { 'content-type': 'text/plain' },
                    body: `Renderização remota isolada chamada número ${fetchCount} para oferta compartilhada com detalhes completos. `.repeat(4)
                };
            }
            return { status: 404, body: '' };
        });

        const sharedUrl = 'https://oferta-compartilhada.exemplo/landing';
        const identicalInitialPageData = { cleanText: '' };

        // 1. Tenant A + Assistente A1 -> miss na 1ª chamada, hit na 2ª (mesmo pageData inicial idêntico)
        const optsA1 = {
            tenantId: 'tenant-uuid-A',
            assistantId: 'ast-A1',
            salesMode: 'auto',
            salesPreset: 'ecommerce',
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        };
        const outA1 = await enrichWithPuppeteerFallback(sharedUrl, { ...identicalInitialPageData }, null, optsA1);
        expect(outA1.cleanText).toContain('número 1');
        expect(fetchCount).toBe(1);

        const outA1Cached = await enrichWithPuppeteerFallback(sharedUrl, { ...identicalInitialPageData }, null, optsA1);
        expect(outA1Cached.cleanText).toContain('número 1');
        expect(fetchCount).toBe(1);

        // 2. Tenant B + Assistente B1 com EXATAMENTE a mesma URL e o EXATO mesmo pageData { cleanText: '' } -> NÃO pode reutilizar cache de A1
        const optsB1 = {
            tenantId: 'tenant-uuid-B',
            assistantId: 'ast-B1',
            salesMode: 'auto',
            salesPreset: 'ecommerce',
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        };
        const outB1 = await enrichWithPuppeteerFallback(sharedUrl, { ...identicalInitialPageData }, null, optsB1);
        expect(outB1.cleanText).toContain('número 2');
        expect(outB1.cleanText).not.toContain('número 1');
        expect(fetchCount).toBe(2);

        // 3. Mesmo Tenant A + Assistente A2 diferente + mesmo pageData -> miss próprio
        const optsA2 = {
            tenantId: 'tenant-uuid-A',
            assistantId: 'ast-A2',
            salesMode: 'auto',
            salesPreset: 'ecommerce',
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        };
        const outA2 = await enrichWithPuppeteerFallback(sharedUrl, { ...identicalInitialPageData }, null, optsA2);
        expect(outA2.cleanText).toContain('número 3');
        expect(fetchCount).toBe(3);

        // 4. Contexto autenticado sem tenantId/apiKey NUNCA escreve ou lê cache 'public'
        await enrichWithPuppeteerFallback(sharedUrl, { ...identicalInitialPageData }, null, {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });
        expect(fetchCount).toBe(4); // populou escopo 'public'

        const outAuthUnscoped = await enrichWithPuppeteerFallback(sharedUrl, { ...identicalInitialPageData }, null, {
            authenticated: true,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });
        expect(outAuthUnscoped.cleanText).toContain('número 5'); // NÃO leu 'número 4' do cache 'public'
        expect(fetchCount).toBe(5);
        expect(buildCacheKey(sharedUrl, { authenticated: true })).toBeNull();

        // 5. LRU real com > 50 entradas: leitura de 'lru-0' impede evicção de 'lru-0', despejando 'lru-1'
        _clearPuppeteerCache();
        for (let i = 0; i < 50; i++) {
            expect(setCache(`https://lru.exemplo/${i}`, { cleanText: `Item ${i}` }, { tenantId: 't-lru' })).toBe(true);
        }
        expect(getCached('https://lru.exemplo/0', { tenantId: 't-lru' })?.cleanText).toBe('Item 0');
        expect(setCache('https://lru.exemplo/50', { cleanText: 'Item 50' }, { tenantId: 't-lru' })).toBe(true);
        expect(getCached('https://lru.exemplo/0', { tenantId: 't-lru' })?.cleanText).toBe('Item 0');
        expect(getCached('https://lru.exemplo/1', { tenantId: 't-lru' })).toBeNull();
    });

    test('R3R-01: WeakSet privado bloqueia falsificação de _ctxVersion / tenantScope e preserva normalização repetida legítima', async () => {
        const targetUrl = 'https://produto-r3r01.exemplo/oferta';
        const legitimateAuthCtx = buildCacheContext({
            tenantId: 'tenant-legitimo',
            assistantId: 'ast-legit',
            salesMode: 'auto',
            salesPreset: 'ecommerce'
        }, { cleanText: 'seed' }, true);

        expect(legitimateAuthCtx._ctxVersion).toBeUndefined();
        expect(legitimateAuthCtx.tenantScope).toBe('tenant:tenant-legitimo');
        expect(legitimateAuthCtx.assistantScope).toBe('ast-legit');

        // Normalização repetida em objeto interno preservado no WeakSet mantém todos os escopos e chave idêntica
        const renormalized = buildCacheContext(legitimateAuthCtx);
        expect(renormalized).toMatchObject({
            tenantScope: 'tenant:tenant-legitimo',
            assistantScope: 'ast-legit',
            salesScope: 'auto|ecommerce',
            pageSeedHash: legitimateAuthCtx.pageSeedHash,
            hasParseHtml: true
        });
        expect(buildCacheKey(targetUrl, legitimateAuthCtx)).toBe(buildCacheKey(targetUrl, renormalized));

        // 1) Objeto externo com _ctxVersion forjado não recebe confiança nem em campos de identidade
        const forgedBrandObj = {
            _ctxVersion: 'lm_pp_cache_ctx_v1',
            tenantScope: 'tenant:tenant-legitimo',
            assistantScope: 'ast-legit',
            tenantId: 'tenant-legitimo',
            apiKey: 'LMV7-FAKE-ADMIN',
            assistantId: 'ast-legit',
            shortCode: 'sc-legit',
            authenticated: true
        };
        const forgedBrandCtx = buildCacheContext(forgedBrandObj);
        expect(forgedBrandCtx.uncacheable).toBe(true);
        expect(forgedBrandCtx.tenantScope).toBe('auth:unscoped');
        expect(forgedBrandCtx.assistantScope).toBe('');
        expect(buildCacheKey(targetUrl, forgedBrandObj)).toBeNull();

        // 2) Objeto externo com tenantScope forjado (sem WeakSet) é renormalizado para escopo confiável (public/auth:unscoped)
        const forgedScopeOnly = buildCacheContext({
            tenantScope: 'tenant:tenant-legitimo',
            assistantScope: 'ast-legit'
        });
        expect(forgedScopeOnly.tenantScope).toBe('public');
        expect(forgedScopeOnly.assistantScope).toBe('');
        expect(buildCacheKey(targetUrl, { tenantScope: 'tenant:tenant-legitimo', assistantScope: 'ast-legit' }))
            .not.toBe(buildCacheKey(targetUrl, legitimateAuthCtx));

        const forgedScopeAuth = buildCacheContext({
            tenantScope: 'tenant:tenant-legitimo',
            authenticated: true
        });
        expect(forgedScopeAuth.tenantScope).toBe('auth:unscoped');
        expect(forgedScopeAuth.uncacheable).toBe(true);
        expect(buildCacheKey(targetUrl, { tenantScope: 'tenant:tenant-legitimo', authenticated: true })).toBeNull();

        // 3) Popula cache legítimo e prova que payload forjado não lê cache de Tenant Legítimo
        _clearPuppeteerCache();
        let remoteCalls = 0;
        const transport = createMockHttpTransport((hop) => {
            if (hop.hostname === 'r.jina.ai') {
                remoteCalls++;
                return {
                    status: 200,
                    headers: { 'content-type': 'text/plain' },
                    body: `Conteúdo remoto R3R01 chamada ${remoteCalls} para isolamento completo. `.repeat(5)
                };
            }
            return { status: 404, body: '' };
        });
        const outLegit = await enrichWithPuppeteerFallback(targetUrl, { cleanText: '' }, null, {
            tenantId: 'tenant-A',
            assistantId: 'ast-A',
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });
        expect(outLegit.cleanText).toContain('chamada 1');
        const outTenantB = await enrichWithPuppeteerFallback(targetUrl, { cleanText: '' }, null, {
            tenantId: 'tenant-B',
            assistantId: 'ast-B',
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });
        expect(outTenantB.cleanText).toContain('chamada 2');
        const outForged = await enrichWithPuppeteerFallback(targetUrl, { cleanText: '' }, null, {
            _ctxVersion: 'lm_pp_cache_ctx_v1',
            tenantScope: 'tenant:tenant-A',
            assistantScope: 'ast-A',
            tenantId: 'tenant-A',
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });
        expect(outForged.cleanText).toContain('chamada 3');
        expect(remoteCalls).toBe(3);
    });

    test('R2-02 (P1): server.js dataCache isola por identidade/opções sem expor API key, canonicaliza #fragment, aplica LRU e forceRefresh seletivo', async () => {
        const setFnSrc = sliceBetween(SERVER_SRC, 'const dataCache = new Map();', '// ===== Utility functions =====');
        const sandbox = { Map, Date, JSON, Object, String, Number, Array, Math, URL, Buffer, process: { env: {} } };
        vm.createContext(sandbox);
        vm.runInContext(
            `${setFnSrc}\nthis.__api = { dataCache, setCacheData, getCacheData, invalidateDataCache, buildDataCacheDescriptor, canonicalizeDataCacheUrl, DATA_CACHE_MAX_ENTRIES };`,
            sandbox
        );
        const {
            dataCache,
            setCacheData,
            getCacheData,
            invalidateDataCache,
            buildDataCacheDescriptor,
            canonicalizeDataCacheUrl,
            DATA_CACHE_MAX_ENTRIES
        } = sandbox.__api;

        // 1. Canonicalização remove #fragment e API key nunca aparece em texto claro (SHA-256 idêntico ao crypto nativo)
        expect(canonicalizeDataCacheUrl('https://loja.exemplo/p?v=1#topo')).toBe('https://loja.exemplo/p?v=1');
        const rawSecretKey = 'LMV7-SUPER-SECRET-TOKEN-999';
        const expectedKeyHash = crypto.createHash('sha256').update(rawSecretKey).digest('hex');
        const descKeyOnly = buildDataCacheDescriptor('https://loja.exemplo/p?v=1#topo', { apiKey: rawSecretKey });
        const descKeyOnlyFrag2 = buildDataCacheDescriptor('https://loja.exemplo/p?v=1#rodape', { apiKey: rawSecretKey });
        expect(descKeyOnly.key).toBe(descKeyOnlyFrag2.key);
        expect(descKeyOnly.key).not.toContain(rawSecretKey);
        expect(descKeyOnly.tenantScope).toBe(`key:${expectedKeyHash}`);
        expect(descKeyOnly.tenantScope).not.toContain(rawSecretKey);

        // Contextos distintos não colidem (tenant A vs B, ast 1 vs 2, reader flags distintas, key1 vs key2)
        const dTenantA1 = buildDataCacheDescriptor('https://loja.exemplo/p', { tenantId: 't-A', assistantId: 'ast-1', apiKey: rawSecretKey });
        const dTenantA2 = buildDataCacheDescriptor('https://loja.exemplo/p', { tenantId: 't-A', assistantId: 'ast-2' });
        const dTenantB1 = buildDataCacheDescriptor('https://loja.exemplo/p', { tenantId: 't-B', assistantId: 'ast-1' });
        const dTenantANoAst = buildDataCacheDescriptor('https://loja.exemplo/p', { tenantId: 't-A' });
        const dFlagsOff = buildDataCacheDescriptor('https://loja.exemplo/p', { tenantId: 't-A', allowRemoteReaders: false });
        const dUnscopedAuth = buildDataCacheDescriptor('https://loja.exemplo/p', { authenticated: true });
        expect(new Set([dTenantA1.key, dTenantA2.key, dTenantB1.key, dTenantANoAst.key, dFlagsOff.key, descKeyOnly.key]).size).toBe(6);
        expect(dTenantA1.assistantHash).toBeTruthy();
        expect(dTenantANoAst.assistantHash).toBe(''); // nunca inventa nem usa tenant como assistente
        expect(dUnscopedAuth.uncacheable).toBe(true);
        expect(setCacheData(dUnscopedAuth.key, { cleanText: 'privado' }, dUnscopedAuth)).toBe(false);

        // 2. forceRefresh / invalidateDataCache invalida entradas contextualizadas do Tenant A (#fragment ignorado) SEM afetar Tenant B
        setCacheData(dTenantA1.key, { cleanText: 'Cache A1' }, dTenantA1);
        setCacheData(dTenantA2.key, { cleanText: 'Cache A2' }, dTenantA2);
        setCacheData(dTenantB1.key, { cleanText: 'Cache B1' }, dTenantB1);
        expect(JSON.stringify(Array.from(dataCache.entries()))).not.toContain(rawSecretKey);

        const removedA = invalidateDataCache('https://loja.exemplo/p#nova-ancora', { tenantId: 't-A' });
        expect(removedA).toBe(2);
        expect(getCacheData(dTenantA1.key)).toBeNull();
        expect(getCacheData(dTenantA2.key)).toBeNull();
        expect(getCacheData(dTenantB1.key)?.cleanText).toBe('Cache B1');

        // 3. Limite de entradas e LRU real
        dataCache.clear();
        for (let i = 0; i < DATA_CACHE_MAX_ENTRIES; i++) {
            setCacheData(`https://cap.exemplo/${i}`, { cleanText: `V-${i}` });
        }
        expect(dataCache.size).toBe(DATA_CACHE_MAX_ENTRIES);
        // Touch item 0 para torná-lo mais recente que item 1
        expect(getCacheData('https://cap.exemplo/0')?.cleanText).toBe('V-0');
        setCacheData(`https://cap.exemplo/${DATA_CACHE_MAX_ENTRIES}`, { cleanText: 'Overflow' });
        expect(dataCache.size).toBe(DATA_CACHE_MAX_ENTRIES);
        expect(getCacheData('https://cap.exemplo/0')?.cleanText).toBe('V-0');
        expect(getCacheData('https://cap.exemplo/1')).toBeNull();

        // 4. Fluxo real de extractPageData + rotas (/chat.html, /chatbot, /api/chat-universal, /api/process-chat-inteligente, /api/extract) propagando identidade
        const app = express();
        app.use(express.json());
        const extractCalls = [];
        const extractSpy = jest.fn(async (targetUrl, ctx = {}) => {
            extractCalls.push({ targetUrl, ctx });
            return { url: targetUrl, title: 'OK', cleanText: 'Texto ok', contatos: { site: [targetUrl] } };
        });

        const chatHtmlSrc = sliceBetween(SERVER_SRC, 'app.get("/chat.html", async (req, res) => {', '// ROTA CHATBOT COMPLETA');
        const chatbotSrc = sliceBetween(SERVER_SRC, 'app.get("/chatbot", async (req, res) => {', 'app.use("/public", express.static');
        const chatUnivSrc = sliceBetween(SERVER_SRC, 'app.post("/api/chat-universal", resolvePublicAssistantMiddleware(', 'function applyDecisionCoreSafe({');
        const chatIntSrc = sliceBetween(SERVER_SRC, 'app.post("/api/process-chat-inteligente",', 'app.post("/api/track-event"');
        const extractRouteSrc = sliceBetween(SERVER_SRC, 'app.post("/api/extract",', 'app.post("/api/assistant-diagnostic"');

        app.use((req, _res, next) => {
            if (req.headers['x-tenant-id']) {
                req.cliente = { id: req.headers['x-tenant-id'], apiKey: req.headers['x-api-key'] || 'LMV7-ROUTE-SECRET-KEY' };
            } else if (req.path === '/api/chat-universal' || req.path === '/api/process-chat-inteligente') {
                const sc = req.body && req.body.shortCode;
                if (sc) {
                    const tid = sc === 'scB' ? 'tenant-uuid-B' : 'tenant-uuid-A';
                    req.cliente = { id: tid, apiKey: 'LMV7-INTERNAL-KEY' };
                    req._publicAssistantContext = {
                        valid: true,
                        shortCode: sc,
                        tenantId: tid,
                        salesUrl: 'https://shared-route.exemplo/oferta#topo',
                        robotName: 'Bot',
                        instructions: '',
                        _internalApiKey: 'LMV7-INTERNAL-KEY'
                    };
                }
            }
            next();
        });

        const noop = () => {};
        const routeSandbox = {
            app, process, console, JSON, String, Number, Boolean, Array, Object, Error, Date, Math, Set, Map, URL,
            setTimeout: () => 0,
            clearTimeout: noop,
            require: () => ({}),
            dataCache: new Map(),
            canonicalizeDataCacheUrl,
            invalidateDataCache,
            billingMiddleware: null,
            extractionRateLimitMiddleware: (req, res, next) => (typeof next === 'function' ? next() : undefined),
            billingManager: { trackUsage: jest.fn() },
            analytics: { chatRequests: 0, extractRequests: 0, errors: 0, activeChats: new Set(), responseTimes: [] },
            featureFlags: { isEnabled: (n) => n === 'FEATURE_PUBLIC_ASSISTANT_CONTEXT' },
            resolvePublicAssistantContext: async (code) => ({
                valid: true,
                shortCode: code,
                tenantId: code === 'scB' ? 'tenant-uuid-B' : 'tenant-uuid-A',
                robotName: 'Bot',
                salesUrl: 'https://shared-route.exemplo/oferta#topo',
                instructions: '',
                calendarHash: 'h',
                _internalApiKey: 'LMV7-INTERNAL-KEY'
            }),
            resolvePublicAssistantMiddleware: () => (_req, _res, next) => next(),
            issuePublicChatToken: async () => ({ issued: true, token: 'pct_123' }),
            CacheManager: {},
            getCacheClient: () => null,
            DatabaseHelpers: { getEffectiveSalesMode: async () => 'auto' },
            ShortUrlGenerator: {},
            validateApiKey: async () => ({ success: false }),
            schedulingManager: { generatePublicHash: () => 'h' },
            whitelabelManager: { getConfig: async () => ({ success: true, isDefault: true }) },
            resolveSafeChatUrlPolicy: ({ isPublicVisitor, trustedSalesUrl, requestedUrl }) => ({
                url: isPublicVisitor ? (trustedSalesUrl || null) : (requestedUrl || trustedSalesUrl || null),
                trustedUrl: trustedSalesUrl || null,
                overrideBlocked: false
            }),
            prepareSanitizedChatPageData: (pd, pol) => ({ ...(pd || {}), ...(pol?.trustedUrl ? { url: pol.trustedUrl, salesUrl: pol.trustedUrl } : {}) }),
            mergeChatExtractionResult: ({ extractionResult }) => ({ processedPageData: extractionResult, effectiveUrl: extractionResult?.url || null }),
            getLeadSystem: () => ({ findLeadByConversationId: () => null, updateLeadConversation: noop, updateLeadJourneyStage: noop }),
            resolveIdentityKey: (t, l, c) => `${t}:${l || c}`,
            detectBuyIntent: () => false,
            commercialEvents: null,
            _v113GetConfirmedCheckout: async () => null,
            db: {},
            _waCTAEnabled: false, _waCTAPromoter: null,
            _v18ExtractionGuard: null, _v18GuardEnabled: false, _v18FallbackEnabled: false, _v18Guard: null,
            FEATURE_SMART_CTA: false, orchestrator: null, hasAnyUrl: () => false,
            _convIntentAuthority: null, _urlGuard: null, _v15EnforceContext: null,
            _v11ResolveAction: null, _v11BuildLinksMap: null, _v11ConversationState: null,
            _v12SaveFailure: noop, _v12SaveSuccess: noop, _v19Mode: false,
            _channelResolverEnabled: false, _channelResolver: null, _chatFirstEnabled: false,
            _v21IntentFixEnabled: false, _v21ResolvedIntent: 'info', _v21IntentOrigin: 'default',
            _leadCaptureResult: null, autoLearning: null, knowledgeBaseManager: null,
            superInteligencia: { analisarEmocao: () => ({ emocao: 'neutro', intensidade: 0.5, urgencia: false }), detectarAgendamento: () => null, selecionarPersonalidade: () => 'consultiva' },
            sistemaInteligencias: { capturarInteligencias: () => ({ sair: false, intencao_compra: false, contatoDireto: false }) },
            journeyAnalyzer: { analyzeJourneyStage: () => 'descoberta' },
            generateAIResponse: async () => 'Resposta OK',
            shouldOfferLeadForm: () => false, leadFormAlreadySubmitted: () => false,
            _recordV14Interaction: noop, updateDashboardStats: noop,
            decisionCore: { decide: () => ({ intent: 'info' }) },
            enforceDecisionAuthority: ({ response }) => ({ text: response, overridden: false }),
            cleanBrokenEmojis: (s) => s,
            _v10SalesLayer: null, _decideStrategy: null, _decideStrategyV2: null,
            _v11SaveLeadInfo: null, _v11GetLeadInfo: null, _v113SaveCheckoutLink: null,
            _autoInstructionsGenerator: null, _linkAuthority: null, _ctaAuthority: null,
            _v17Orchestrator: null, _v19Engine: null, _v17LinkResolver: null,
            _v13RuleEngine: null, _v13ResponseValidator: null, _v13ResponseBuilder: null,
            _v13MultiCheckout: null, _v13Humanizer: null, _v13IntentClassifier: null,
            _v13PromptBlindado: null, _v13StateManager: null, _v12StatePrompt: null,
            _v12SelfHealing: null, _v12ForceCheckout: null, _v12SafeCheckout: null,
            _v16DecisionEngine: null, _v15ContextEnforcer: null, _v15KnowledgeEnforcer: null,
            _v14AdaptiveLayer: null, _v14ContextLayer: null, _knowledgeAuthority: null,
            _buyerStageAuthority: null, _conversationalIntentAuthority: null,
            _extractionAuthority: { resolveExtraction: (a) => ({ pageData: a.pageData, confidence: 0.9, extractionMeta: { status: 'ok' } }) },
            _leadCaptureAuthority: null, _strategyAuthority: null, _checkoutAuthority: null,
            _channelResolverSafe: null, _channelSafeRouting: null,
            validatePublicHttpUrlSyntax,
            sanitizeNetworkErrorMessage,
            maskApiKey: (k) => (k ? `${k.slice(0, 4)}***` : ''),
            logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
            extractPageData: extractSpy,
            generateFullChatbotHTML: (pd) => JSON.stringify({ url: pd?.url || '' })
        };
        vm.createContext(routeSandbox);
        vm.runInContext(`${chatHtmlSrc}\n${chatbotSrc}\n${chatUnivSrc}\n${chatIntSrc}\n${extractRouteSrc}`, routeSandbox);

        await request(app).get('/chat.html?wlId=scA').expect(200);
        await request(app).get('/chatbot?wlId=scB').expect(200);
        await request(app)
            .post('/api/chat-universal')
            .send({ shortCode: 'scA', message: 'Oi' })
            .expect(200);
        await request(app)
            .post('/api/process-chat-inteligente')
            .send({ shortCode: 'scB', message: 'Oi' })
            .expect(200);
        await request(app)
            .post('/api/extract')
            .set('x-tenant-id', 'tenant-uuid-A')
            .set('x-api-key', 'LMV7-ROUTE-SECRET-KEY')
            .send({ url: 'https://shared-route.exemplo/oferta#sec', shortCode: 'scA', forceRefresh: true })
            .expect(200);

        expect(extractCalls[0].ctx).toMatchObject({ tenantId: 'tenant-uuid-A', shortCode: 'scA' });
        expect(extractCalls[0].ctx.apiKey).toBeUndefined();
        expect(extractCalls[1].ctx).toMatchObject({ tenantId: 'tenant-uuid-B', shortCode: 'scB' });
        expect(extractCalls[2].ctx).toMatchObject({ tenantId: 'tenant-uuid-A', shortCode: 'scA', salesMode: 'auto', isPublicVisitor: true });
        expect(extractCalls[3].ctx).toMatchObject({ tenantId: 'tenant-uuid-B', shortCode: 'scB', salesMode: 'auto', isPublicVisitor: true });
        expect(extractCalls[4].targetUrl).toBe('https://shared-route.exemplo/oferta');
        expect(extractCalls[4].ctx).toMatchObject({ tenantId: 'tenant-uuid-A', assistantId: 'scA', authenticated: true });
        expect(extractCalls[4].ctx.apiKey).toBeUndefined();
    });

    test('R3R-02: server.js dataCache real aplica limites 8MiB/16MiB, contabilidade pós-expiração/substituição/remoção, clones mutáveis e isolamento completo em extractPageData + rotas', async () => {
        const cacheBlockSrc = sliceBetween(SERVER_SRC, 'const dataCache = new Map();', '// ===== Utility functions =====');
        const extractBlockSrc = sliceBetween(SERVER_SRC, 'async function extractPageDataWithRetry(', '// ===== LLM Integration =====');
        const chatHtmlSrc = sliceBetween(SERVER_SRC, 'app.get("/chat.html", async (req, res) => {', '// ROTA CHATBOT COMPLETA');
        const chatbotSrc = sliceBetween(SERVER_SRC, 'app.get("/chatbot", async (req, res) => {', 'app.use("/public", express.static');
        const chatUnivSrc = sliceBetween(SERVER_SRC, 'app.post("/api/chat-universal", resolvePublicAssistantMiddleware(', 'function applyDecisionCoreSafe({');
        const chatIntSrc = sliceBetween(SERVER_SRC, 'app.post("/api/process-chat-inteligente",', 'app.post("/api/track-event"');
        const extractRouteSrc = sliceBetween(SERVER_SRC, 'app.post("/api/extract",', 'app.post("/api/assistant-diagnostic"');

        let fakeNow = 1000000;
        const FakeDate = class extends Date {
            constructor(...args) {
                super(...(args.length === 0 ? [fakeNow] : args));
            }
            static now() { return fakeNow; }
        };

        let fetchSeq = 0;
        const realCacheApp = express();
        realCacheApp.use(express.json());
        realCacheApp.use((req, _res, next) => {
            if (req.headers['x-api-key'] === 'LMV7-KEY-A') {
                req.cliente = { id: req.headers['x-omit-tenant'] ? undefined : 'tenant-A', apiKey: 'LMV7-KEY-A' };
            } else if (req.headers['x-api-key'] === 'LMV7-KEY-B') {
                req.cliente = { id: 'tenant-B', apiKey: 'LMV7-KEY-B' };
            } else if (req.body && req.body.shortCode && (req.path === '/api/chat-universal' || req.path === '/api/process-chat-inteligente')) {
                const sc = req.body.shortCode;
                const tid = sc === 'scB' ? 'tenant-B' : 'tenant-A';
                req.cliente = { id: tid, apiKey: tid === 'tenant-B' ? 'LMV7-INTERNAL-B' : 'LMV7-INTERNAL-A' };
                req._publicAssistantContext = {
                    valid: true,
                    shortCode: sc,
                    tenantId: tid,
                    salesUrl: 'https://r3r02-route.exemplo/produto#ancora',
                    robotName: 'Bot',
                    instructions: '',
                    _internalApiKey: tid === 'tenant-B' ? 'LMV7-INTERNAL-B' : 'LMV7-INTERNAL-A'
                };
            }
            next();
        });

        const trackedTimersR3R02 = new Set();
        const noop = () => {};
        const sandbox = {
            app: realCacheApp,
            Map, Set, JSON, Object, String, Number, Boolean, Array, Math, URL, Buffer, Error, Promise, RegExp, AbortController,
            Date: FakeDate,
            process: { env: { FEATURE_PUBLIC_ASSISTANT_CONTEXT: 'true', FEATURE_PUPPETEER: 'false' }, nextTick: process.nextTick },
            setTimeout: (fn, ms, ...args) => {
                const t = setTimeout(fn, ms, ...args);
                trackedTimersR3R02.add(t);
                return t;
            },
            clearTimeout: (t) => {
                trackedTimersR3R02.delete(t);
                clearTimeout(t);
            },
            console, cheerio,
            require: () => ({}),
            validatePublicHttpUrlSyntax,
            sanitizeNetworkErrorMessage,
            sanitizeLogUrl,
            analytics: { chatRequests: 0, extractRequests: 0, errors: 0, failedExtractions: 0, successfulExtractions: 0, activeChats: new Set(), responseTimes: [] },
            logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
            featureFlags: { isEnabled: (n) => n === 'FEATURE_PUBLIC_ASSISTANT_CONTEXT' },
            extractCleanTextFromHTML: (h) => cheerio.load(h)('body').text().trim(),
            safeTruncate: (s, n) => String(s || '').slice(0, n),
            extractBonuses: () => [],
            extractPrices: () => [],
            uniqueLines: (s) => s,
            sistemaContatosAprimorado: { extrairContatosAprimorado: () => ({ telefone: [], whatsapp: [], email: [], site: [], endereco: [] }) },
            _puppeteerExtractor: null, enhancedExtractor: null, _concurrencyLimiter: null, _deepContextExplorer: null,
            _isMemoryCritical: () => false, _getMemoryUsage: () => ({ rss: 64 }), _markPuppeteerUsed: noop,
            safeFetchPublicUrl: jest.fn(async (targetUrl) => {
                fetchSeq++;
                return {
                    ok: true,
                    status: 200,
                    finalUrl: targetUrl,
                    data: `<html><head><title>Oferta ${fetchSeq}</title></head><body><h1>Oferta ${fetchSeq}</h1><p>Conteudo completo isolado numero ${fetchSeq} da pagina de vendas oficial.</p></body></html>`
                };
            }),
            billingMiddleware: null,
            extractionRateLimitMiddleware: (req, res, next) => (typeof next === 'function' ? next() : undefined),
            billingManager: { trackUsage: jest.fn() },
            resolvePublicAssistantContext: async (code) => ({
                valid: true,
                shortCode: code,
                tenantId: code === 'scB' ? 'tenant-B' : 'tenant-A',
                robotName: 'Bot',
                salesUrl: 'https://r3r02-route.exemplo/produto#ancora',
                instructions: '',
                calendarHash: 'h',
                _internalApiKey: code === 'scB' ? 'LMV7-INTERNAL-B' : 'LMV7-INTERNAL-A'
            }),
            resolvePublicAssistantMiddleware: () => (_req, _res, next) => next(),
            issuePublicChatToken: async () => ({ issued: true, token: 'pct_r3r02' }),
            CacheManager: {}, getCacheClient: () => null,
            DatabaseHelpers: { getEffectiveSalesMode: async () => 'auto' },
            ShortUrlGenerator: {},
            validateApiKey: async (k) => (k === 'LMV7-KEY-V1-A' ? { success: true, tenant: { id: 'tenant-A' } } : { success: false }),
            schedulingManager: { generatePublicHash: () => 'h' },
            whitelabelManager: { getConfig: async () => ({ success: true, isDefault: true }) },
            resolveSafeChatUrlPolicy: ({ isPublicVisitor, trustedSalesUrl, requestedUrl }) => ({
                url: isPublicVisitor ? (trustedSalesUrl || null) : (requestedUrl || trustedSalesUrl || null),
                trustedUrl: trustedSalesUrl || null,
                overrideBlocked: false
            }),
            prepareSanitizedChatPageData: (pd, pol) => ({ ...(pd || {}), ...(pol?.trustedUrl ? { url: pol.trustedUrl, salesUrl: pol.trustedUrl } : {}) }),
            mergeChatExtractionResult: ({ extractionResult }) => ({ processedPageData: extractionResult, effectiveUrl: extractionResult?.url || null }),
            getLeadSystem: () => ({ findLeadByConversationId: () => null, updateLeadConversation: noop, updateLeadJourneyStage: noop }),
            resolveIdentityKey: (t, l, c) => `${t}:${l || c}`,
            detectBuyIntent: () => false,
            commercialEvents: null, _v113GetConfirmedCheckout: async () => null, db: {},
            _waCTAEnabled: false, _waCTAPromoter: null, _v18ExtractionGuard: null, _v18GuardEnabled: false, _v18FallbackEnabled: false, _v18Guard: null,
            FEATURE_SMART_CTA: false, orchestrator: null, hasAnyUrl: () => false,
            _convIntentAuthority: null, _urlGuard: null, _v15EnforceContext: null,
            _v11ResolveAction: null, _v11BuildLinksMap: null, _v11ConversationState: null,
            _v12SaveFailure: noop, _v12SaveSuccess: noop, _v19Mode: false,
            _channelResolverEnabled: false, _channelResolver: null, _chatFirstEnabled: false,
            _v21IntentFixEnabled: false, _v21ResolvedIntent: 'info', _v21IntentOrigin: 'default',
            _leadCaptureResult: null, autoLearning: null, knowledgeBaseManager: null,
            superInteligencia: { analisarEmocao: () => ({ emocao: 'neutro', intensidade: 0.5, urgencia: false }), detectarAgendamento: () => null, selecionarPersonalidade: () => 'consultiva' },
            sistemaInteligencias: { capturarInteligencias: () => ({ sair: false, intencao_compra: false, contatoDireto: false }) },
            journeyAnalyzer: { analyzeJourneyStage: () => 'descoberta' },
            generateAIResponse: async (_m, pd) => `Resp:${pd?.title || ''}`,
            shouldOfferLeadForm: () => false, leadFormAlreadySubmitted: () => false,
            _recordV14Interaction: noop, updateDashboardStats: noop,
            decisionCore: { decide: () => ({ intent: 'info' }) },
            enforceDecisionAuthority: ({ response }) => ({ text: response, overridden: false }),
            cleanBrokenEmojis: (s) => s,
            _v10SalesLayer: null, _decideStrategy: null, _decideStrategyV2: null,
            _v11SaveLeadInfo: null, _v11GetLeadInfo: null, _v113SaveCheckoutLink: null,
            _autoInstructionsGenerator: null, _linkAuthority: null, _ctaAuthority: null,
            _v17Orchestrator: null, _v19Engine: null, _v17LinkResolver: null,
            _v13RuleEngine: null, _v13ResponseValidator: null, _v13ResponseBuilder: null,
            _v13MultiCheckout: null, _v13Humanizer: null, _v13IntentClassifier: null,
            _v13PromptBlindado: null, _v13StateManager: null, _v12StatePrompt: null,
            _v12SelfHealing: null, _v12ForceCheckout: null, _v12SafeCheckout: null,
            _v16DecisionEngine: null, _v15ContextEnforcer: null, _v15KnowledgeEnforcer: null,
            _v14AdaptiveLayer: null, _v14ContextLayer: null, _knowledgeAuthority: null,
            _buyerStageAuthority: null, _conversationalIntentAuthority: null,
            _extractionAuthority: { resolveExtraction: (a) => ({ pageData: a.pageData, confidence: 0.9, extractionMeta: { status: 'ok' } }) },
            _leadCaptureAuthority: null, _strategyAuthority: null, _checkoutAuthority: null,
            _channelResolverSafe: null, _channelSafeRouting: null,
            maskApiKey: (k) => (k ? `${k.slice(0, 4)}***` : ''),
            generateFullChatbotHTML: (pd) => JSON.stringify({ title: pd?.title || '', url: pd?.url || '' })
        };
        vm.createContext(sandbox);
        vm.runInContext(
            `${cacheBlockSrc}\n${extractBlockSrc}\n${chatHtmlSrc}\n${chatbotSrc}\n${chatUnivSrc}\n${chatIntSrc}\n${extractRouteSrc}\nthis.__exports = { dataCache, CACHE_TTL, DATA_CACHE_MAX_BYTES, DATA_CACHE_MAX_ENTRIES, setCacheData, getCacheData, invalidateDataCache, buildDataCacheDescriptor, extractPageData };`,
            sandbox
        );

        const api = sandbox.__exports;

        try {
        // 1. Limite individual > 8 MiB recusado
        const hugeStr = 'A'.repeat(4.5 * 1024 * 1024); // ~9 MiB UTF-16
        expect(api.setCacheData('https://huge.exemplo/p', { cleanText: hugeStr })).toBe(false);
        expect(api.dataCache.size).toBe(0);

        // 2. Despejo LRU ao ultrapassar 16 MiB acumulados (5 entradas * ~3.0 MiB = ~15 MiB <= 16 MiB; 6ª ultrapassa)
        const bigStr = 'B'.repeat(1.5 * 1024 * 1024); // ~3.0 MiB UTF-16
        for (let i = 0; i < 5; i++) {
            expect(api.setCacheData(`https://mem.exemplo/${i}`, { cleanText: `${i}-${bigStr}` })).toBe(true);
        }
        expect(api.dataCache.size).toBe(5);
        // Touch item 0 para preservar via LRU; adicionar item 5 (~3.0 MiB * 6 > 16 MiB) despeja item 1
        expect(api.getCacheData('https://mem.exemplo/0')?.cleanText.startsWith('0-')).toBe(true);
        expect(api.setCacheData('https://mem.exemplo/5', { cleanText: `5-${bigStr}` })).toBe(true);
        expect(api.getCacheData('https://mem.exemplo/0')?.cleanText.startsWith('0-')).toBe(true);
        expect(api.getCacheData('https://mem.exemplo/1')).toBeNull();

        // 3. Contabilidade após substituição, remoção seletiva (invalidateDataCache) e expiração TTL + clones sem mutação compartilhada
        const small = 'C'.repeat(100);
        api.dataCache.clear();
        expect(api.setCacheData('https://acc.exemplo/0', { cleanText: bigStr })).toBe(true);
        expect(api.setCacheData('https://acc.exemplo/0', { cleanText: small })).toBe(true); // substitui por menor -> libera bytes
        const remDesc = api.buildDataCacheDescriptor('https://acc.exemplo/removivel', { tenantId: 't-rem' });
        expect(api.setCacheData(remDesc.key, { cleanText: bigStr }, remDesc)).toBe(true);
        expect(api.invalidateDataCache('https://acc.exemplo/removivel', { tenantId: 't-rem' })).toBe(1);
        for (let i = 1; i <= 4; i++) {
            expect(api.setCacheData(`https://acc.exemplo/${i}`, { cleanText: `${i}-${bigStr}` })).toBe(true);
        }
        expect(api.getCacheData('https://acc.exemplo/0')?.cleanText).toBe(small);

        const cloneA = api.getCacheData('https://acc.exemplo/0');
        cloneA.cleanText = 'MUTADO';
        expect(api.getCacheData('https://acc.exemplo/0')?.cleanText).toBe(small);

        // Expiração limpa bytes acumulados
        fakeNow += api.CACHE_TTL + 10;
        const freshBig = 'D'.repeat(1.5 * 1024 * 1024);
        for (let i = 0; i < 4; i++) {
            expect(api.setCacheData(`https://post-exp.exemplo/${i}`, { cleanText: freshBig })).toBe(true);
        }
        expect(api.dataCache.size).toBe(4);

        // 4. Isolamento real em extractPageData + rotas (público legado, auth unscoped, x-api-key, wlId, multi-assistente, multi-tenant, forceRefresh)
        api.dataCache.clear();
        fetchSeq = 0;

        // Público legado sem options
        const leg1 = await api.extractPageData('https://r3r02-direct.exemplo/p#s1');
        const leg2 = await api.extractPageData('https://r3r02-direct.exemplo/p#s2');
        expect(leg1.title).toBe('Oferta 1');
        expect(leg2.title).toBe('Oferta 1'); // cache público canônico sem fragmento

        // Contexto autenticado sem identidade nunca lê nem escreve no cache público
        const authNoId = await api.extractPageData('https://r3r02-direct.exemplo/p', { authenticated: true });
        expect(authNoId.title).toBe('Oferta 2'); // não leu Oferta 1 do cache público

        // API Key V1 sem UUID isola via SHA-256 sem vazar chave em claro
        const secretV1 = 'LMV7-V1-SECRETA-CACHE-777';
        const v1Out = await api.extractPageData('https://r3r02-direct.exemplo/p', { apiKey: secretV1, authenticated: true });
        expect(v1Out.title).toBe('Oferta 3');
        expect(JSON.stringify(Array.from(api.dataCache.entries()))).not.toContain(secretV1);

        // Rotas reais ligadas ao extractPageData + dataCache reais
        const rChatHtmlA = await request(realCacheApp).get('/chat.html?wlId=scA').expect(200);
        const rChatbotB = await request(realCacheApp).get('/chatbot?wlId=scB').expect(200);
        const rChatHtmlAuthV1 = await request(realCacheApp).get('/chat.html?apiKey=LMV7-KEY-V1-A&url=https://r3r02-route.exemplo/produto').expect(200);
        const rChatUnivA1 = await request(realCacheApp).post('/api/chat-universal').set('x-api-key', 'LMV7-KEY-A').send({ url: 'https://r3r02-route.exemplo/produto', assistantId: 'ast-1', message: 'Oi' }).expect(200);
        const rChatUnivA2 = await request(realCacheApp).post('/api/chat-universal').set('x-api-key', 'LMV7-KEY-A').send({ url: 'https://r3r02-route.exemplo/produto', assistantId: 'ast-2', message: 'Oi' }).expect(200);
        const rChatIntB = await request(realCacheApp).post('/api/process-chat-inteligente').set('x-api-key', 'LMV7-KEY-B').send({ url: 'https://r3r02-route.exemplo/produto', assistantId: 'ast-1', message: 'Oi' }).expect(200);
        const rExtA = await request(realCacheApp).post('/api/extract').set('x-api-key', 'LMV7-KEY-A').send({ url: 'https://r3r02-route.exemplo/produto#v2', shortCode: 'scA' }).expect(200);
        const rExtB = await request(realCacheApp).post('/api/extract').set('x-api-key', 'LMV7-KEY-B').send({ url: 'https://r3r02-route.exemplo/produto#v3', shortCode: 'scB' }).expect(200);
        const rExtV1NoUuid = await request(realCacheApp).post('/api/extract').set('x-api-key', 'LMV7-KEY-A').set('x-omit-tenant', '1').send({ url: 'https://r3r02-route.exemplo/produto', shortCode: 'scA' }).expect(200);

        expect(JSON.parse(rChatHtmlA.text).title).toBe('Oferta 4'); // scA (tenant-A)
        expect(JSON.parse(rChatbotB.text).title).toBe('Oferta 5'); // scB (tenant-B, não colidiu)
        expect(JSON.parse(rChatHtmlAuthV1.text).title).toBe('Oferta 6'); // V1 autenticado sem shortCode
        expect(rChatUnivA1.body.response).toBe('Resp:Oferta 7'); // tenant-A + ast-1
        const rChatUnivA1Hit = await request(realCacheApp).post('/api/chat-universal').set('x-api-key', 'LMV7-KEY-A').send({ url: 'https://r3r02-route.exemplo/produto', assistantId: 'ast-1', message: 'Oi' }).expect(200);
        expect(rChatUnivA1Hit.body.response).toBe('Resp:Oferta 7'); // Cache hit no mesmo escopo
        expect(rChatUnivA2.body.response).toBe('Resp:Oferta 8'); // tenant-A + ast-2 diferente
        expect(rChatIntB.body.response).toBe('Resp:Oferta 9'); // tenant-B + ast-1 diferente
        const rChatIntBHit = await request(realCacheApp).post('/api/process-chat-inteligente').set('x-api-key', 'LMV7-KEY-B').send({ url: 'https://r3r02-route.exemplo/produto', assistantId: 'ast-1', message: 'Oi' }).expect(200);
        expect(rChatIntBHit.body.response).toBe('Resp:Oferta 9'); // Cache hit sem vazar do Tenant A
        expect(rExtA.body.data.title).toBe('Oferta 4'); // compartilha escopo canônico (tenant-A, scA) e ignora #v2 vs #ancora
        expect(rExtB.body.data.title).toBe('Oferta 5'); // compartilha escopo canônico (tenant-B, scB)
        expect(rExtV1NoUuid.body.data.title).toBe('Oferta 10'); // V1 sem UUID isolada via hash da key

        // forceRefresh seletivo do Tenant A preserva Tenant B
        const rExtARefresh = await request(realCacheApp).post('/api/extract').set('x-api-key', 'LMV7-KEY-A').send({ url: 'https://r3r02-route.exemplo/produto#v9', shortCode: 'scA', forceRefresh: true }).expect(200);
        const rExtBAgain = await request(realCacheApp).post('/api/extract').set('x-api-key', 'LMV7-KEY-B').send({ url: 'https://r3r02-route.exemplo/produto#v9', shortCode: 'scB' }).expect(200);
        expect(rExtARefresh.body.data.title).toBe('Oferta 11');
        expect(rExtBAgain.body.data.title).toBe('Oferta 5'); // Tenant B intacto no cache
        } finally {
            for (const t of trackedTimersR3R02) clearTimeout(t);
            trackedTimersR3R02.clear();
        }
    });

    test('R3R-03: Logs de extractPageDataWithRetry, extractPageData (erro + sucesso Cheerio/RSC), /api/process-chat-inteligente (WIDGET FIX) e /api/extract-enhanced sanitizam URLs', async () => {
        const sensitiveUrl = 'https://usuario:SenhaSuper@loja-r3r03.exemplo/oferta?token=TOK_SECRETO_123&session_id=SESS_999&email=vip@cliente.com&jwt=eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyIjoxfQ.sigxyz#fragSegredo=ABC';
        const safePublicUrl = 'https://loja-r3r03.exemplo/oferta?token=TOK_SECRETO_123&session_id=SESS_999&email=vip@cliente.com&jwt=eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyIjoxfQ.sigxyz#fragSegredo=ABC';
        const loggedMessages = [];
        const spyLogger = {
            info: jest.fn((...a) => loggedMessages.push(a.join(' '))),
            warn: jest.fn((...a) => loggedMessages.push(a.join(' '))),
            error: jest.fn((...a) => loggedMessages.push(a.join(' ')))
        };
        const spyConsole = {
            log: jest.fn((...a) => loggedMessages.push(a.map(v => typeof v === 'string' ? v : JSON.stringify(v)).join(' '))),
            warn: jest.fn((...a) => loggedMessages.push(a.map(v => typeof v === 'string' ? v : JSON.stringify(v)).join(' '))),
            error: jest.fn((...a) => loggedMessages.push(a.map(v => typeof v === 'string' ? v : JSON.stringify(v)).join(' ')))
        };

        const extractRetrySrc = sliceBetween(SERVER_SRC, 'async function extractPageDataWithRetry(', 'function buildBlockedExtractionResult(');
        const extractSrc = sliceBetween(SERVER_SRC, 'function buildBlockedExtractionResult(', '// ===== LLM Integration =====');
        const chatIntSrc = sliceBetween(SERVER_SRC, 'app.post("/api/process-chat-inteligente",', 'app.post("/api/track-event"');
        const extractEnhSrc = sliceBetween(SERVER_SRC, 'app.post("/api/extract-enhanced",', '// /api/extract endpoint');

        const logApp = express();
        logApp.use(express.json());
        logApp.use((req, _res, next) => {
            req.cliente = { id: 'tenant-r3r03', apiKey: 'LMV7-R3R03' };
            next();
        });

        const trackedTimersR3R03 = new Set();
        const noop = () => {};
        const sandbox = {
            app: logApp,
            Date, Math, JSON, String, Number, Boolean, Array, Object, Error, URL, Set, Map, Promise, RegExp, AbortController,
            process: { env: { FEATURE_PUPPETEER: 'false' }, nextTick: process.nextTick },
            setTimeout: (fn, ms, ...args) => {
                const t = setTimeout(fn, ms, ...args);
                trackedTimersR3R03.add(t);
                return t;
            },
            clearTimeout: (t) => {
                trackedTimersR3R03.delete(t);
                clearTimeout(t);
            },
            console: spyConsole,
            logger: spyLogger,
            cheerio,
            validatePublicHttpUrlSyntax,
            sanitizeNetworkErrorMessage,
            sanitizeLogUrl,
            safeFetchPublicUrl: jest.fn(async () => {
                if (mode === 'fail') {
                    return { ok: false, blocked: false, status: 500, code: 'HTTP_500', error: 'Erro remoto' };
                }
                return {
                    ok: true,
                    status: 200,
                    finalUrl: safePublicUrl,
                    data: `<html><head><title>Curso Log Seguro</title></head><body><h1>Curso</h1><p>Conteudo completo para teste de sanitizacao de logs sem expor query.</p><a href="https://wa.me/5511999999999?token=TOK_SECRETO_123&email=vip@cliente.com">WhatsApp</a><a href="https://pay.exemplo/checkout?session_id=SESS_999&jwt=eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyIjoxfQ.sigxyz">Comprar agora</a></body></html>`
                };
            }),
            analytics: { failedExtractions: 0, successfulExtractions: 0, extractRequests: 0, chatRequests: 0, errors: 0, activeChats: new Set() },
            featureFlags: { isEnabled: () => false },
            getCacheData: () => null,
            setCacheData: () => {},
            extractCleanTextFromHTML: (h) => cheerio.load(h)('body').text().trim(),
            safeTruncate: (s, n) => String(s || '').slice(0, n),
            extractBonuses: () => [],
            extractPrices: () => [],
            sistemaContatosAprimorado: { extrairContatosAprimorado: () => ({ telefone: [], whatsapp: [], email: [], site: [], endereco: [] }) },
            uniqueLines: (s) => s,
            _puppeteerExtractor: null,
            enhancedExtractor: { extractComplete: jest.fn(async () => ({ dynamicText: '', url: safePublicUrl })) },
            _concurrencyLimiter: null,
            _isMemoryCritical: () => false,
            _getMemoryUsage: () => ({ rss: 64 }),
            _markPuppeteerUsed: noop,
            _deepContextExplorer: { exploreDeepContext: jest.fn(async () => ({ globalContext: true, mainPageOk: true, pagesExplored: 1, confidenceScore: 50, faq: [], checkout: [], contatos: { whatsapp: [], whatsappLinks: [] } })), mergeDeepContext: noop },
            sistemaExtracao: { extrairDadosCompletos: jest.fn(async () => ({ bonus: [], contatos: {} })) },
            sistemaValidacao: { validarDadosCompletos: (d) => ({ dadosValidados: { bonus: [], contatos: d.contatos || {} }, pontuacaoConfianca: 0.9, problemasCriticos: [] }) },
            billingMiddleware: null,
            extractionRateLimitMiddleware: (req, res, next) => (typeof next === 'function' ? next() : undefined), billingManager: { trackUsage: noop },
            require: () => ({}),
            DatabaseHelpers: { getEffectiveSalesMode: async () => 'auto' },
            resolveSafeChatUrlPolicy: ({ requestedUrl }) => ({ url: requestedUrl, trustedUrl: null, overrideBlocked: false }),
            prepareSanitizedChatPageData: (pd) => ({ ...(pd || {}), url: safePublicUrl }),
            mergeChatExtractionResult: ({ extractionResult }) => ({ processedPageData: extractionResult, effectiveUrl: extractionResult?.url || safePublicUrl }),
            getLeadSystem: () => ({ findLeadByConversationId: () => null, updateLeadConversation: noop, updateLeadJourneyStage: noop }),
            resolveIdentityKey: (t, l, c) => `${t}:${l || c}`,
            detectBuyIntent: () => false,
            commercialEvents: null, _v113GetConfirmedCheckout: async () => null, db: {},
            _waCTAEnabled: false, _waCTAPromoter: null, _v18ExtractionGuard: null, _v18GuardEnabled: false, _v18FallbackEnabled: false, _v18Guard: null,
            FEATURE_SMART_CTA: false, orchestrator: null, hasAnyUrl: () => false,
            _convIntentAuthority: null, _urlGuard: null, _v15EnforceContext: null,
            _v11ResolveAction: null, _v11BuildLinksMap: null, _v11ConversationState: null,
            _v12SaveFailure: noop, _v12SaveSuccess: noop, _v19Mode: false,
            _channelResolverEnabled: false, _channelResolver: null, _chatFirstEnabled: false,
            _v21IntentFixEnabled: false, _v21ResolvedIntent: 'info', _v21IntentOrigin: 'default',
            _leadCaptureResult: null, autoLearning: null, knowledgeBaseManager: null,
            superInteligencia: { analisarEmocao: () => ({ emocao: 'neutro', intensidade: 0.5, urgencia: false }), detectarAgendamento: () => null, selecionarPersonalidade: () => 'consultiva' },
            sistemaInteligencias: { capturarInteligencias: () => ({ sair: false, intencao_compra: false, contatoDireto: false }) },
            journeyAnalyzer: { analyzeJourneyStage: () => 'descoberta' },
            generateAIResponse: async () => 'ok',
            shouldOfferLeadForm: () => false, leadFormAlreadySubmitted: () => false,
            _recordV14Interaction: noop, updateDashboardStats: noop,
            decisionCore: { decide: () => ({ intent: 'info' }) },
            enforceDecisionAuthority: ({ response }) => ({ text: response, overridden: false }),
            cleanBrokenEmojis: (s) => s,
            _v10SalesLayer: null, _decideStrategy: null, _decideStrategyV2: null,
            _v11SaveLeadInfo: null, _v11GetLeadInfo: null, _v113SaveCheckoutLink: null,
            _autoInstructionsGenerator: null, _linkAuthority: null, _ctaAuthority: null,
            _v17Orchestrator: null, _v19Engine: null, _v17LinkResolver: null,
            _v13RuleEngine: null, _v13ResponseValidator: null, _v13ResponseBuilder: null,
            _v13MultiCheckout: null, _v13Humanizer: null, _v13IntentClassifier: null,
            _v13PromptBlindado: null, _v13StateManager: null, _v12StatePrompt: null,
            _v12SelfHealing: null, _v12ForceCheckout: null, _v12SafeCheckout: null,
            _v16DecisionEngine: null, _v15ContextEnforcer: null, _v15KnowledgeEnforcer: null,
            _v14AdaptiveLayer: null, _v14ContextLayer: null, _knowledgeAuthority: null,
            _buyerStageAuthority: null, _conversationalIntentAuthority: null,
            _extractionAuthority: { resolveExtraction: (a) => ({ pageData: a.pageData, confidence: 0.9, extractionMeta: { status: 'ok' } }) },
            _leadCaptureAuthority: null, _strategyAuthority: null, _checkoutAuthority: null,
            _channelResolverSafe: null, _channelSafeRouting: null,
            maskApiKey: (k) => (k ? `${k.slice(0, 4)}***` : ''),
            __out: {}
        };
        let mode = 'fail';
        vm.createContext(sandbox);
        vm.runInContext(
            `${extractRetrySrc}\n${extractSrc}\n${chatIntSrc}\n${extractEnhSrc}\n__out.extractPageDataWithRetry = extractPageDataWithRetry; __out.extractPageData = extractPageData;`,
            sandbox
        );

        try {
            mode = 'fail';
            await sandbox.__out.extractPageDataWithRetry(sensitiveUrl, 1);
            mode = 'ok';
            await sandbox.__out.extractPageData(safePublicUrl);
            await request(logApp).post('/api/process-chat-inteligente').send({ url: safePublicUrl, message: 'Oi' }).expect(200);
            await request(logApp).post('/api/extract-enhanced').send({ url: safePublicUrl }).expect(200);

            const joined = loggedMessages.join('\n');
            expect(joined).toContain('loja-r3r03.exemplo/oferta');
            expect(joined).not.toContain('TOK_SECRETO_123');
            expect(joined).not.toContain('SESS_999');
            expect(joined).not.toContain('vip@cliente.com');
            expect(joined).not.toContain('eyJhbGciOiJIUzI1NiJ9');
            expect(joined).not.toContain('fragSegredo');
            expect(joined).not.toContain('SenhaSuper');
            expect(joined).not.toContain('?token=');
        } finally {
            for (const t of trackedTimersR3R03) clearTimeout(t);
            trackedTimersR3R03.clear();
        }
    });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 3.2 F-04 — JINA READER & GOOGLE CACHE (PRIVACIDADE, CONFIGURAÇÃO E PORTABILIDADE)
// ═══════════════════════════════════════════════════════════════════════════════

describe('A7-B2A-R1 3.2 (F-04) — Jina Reader & Google Cache (Privacidade, Config, Headers, URL Builder)', () => {
    const origRemoteAllowQuery = process.env.REMOTE_READER_ALLOW_QUERY;
    const origEnableRemote = process.env.ENABLE_REMOTE_READERS;
    const origEnableJina = process.env.ENABLE_JINA_READER;
    const origEnableGoogle = process.env.ENABLE_GOOGLE_CACHE;
    const origPuppeteer = process.env.FEATURE_PUPPETEER;

    beforeEach(() => {
        process.env.FEATURE_PUPPETEER = 'true';
        delete process.env.REMOTE_READER_ALLOW_QUERY;
        delete process.env.ENABLE_REMOTE_READERS;
        delete process.env.ENABLE_JINA_READER;
        delete process.env.ENABLE_GOOGLE_CACHE;
    });

    afterAll(() => {
        if (origRemoteAllowQuery === undefined) delete process.env.REMOTE_READER_ALLOW_QUERY;
        else process.env.REMOTE_READER_ALLOW_QUERY = origRemoteAllowQuery;
        if (origEnableRemote === undefined) delete process.env.ENABLE_REMOTE_READERS;
        else process.env.ENABLE_REMOTE_READERS = origEnableRemote;
        if (origEnableJina === undefined) delete process.env.ENABLE_JINA_READER;
        else process.env.ENABLE_JINA_READER = origEnableJina;
        if (origEnableGoogle === undefined) delete process.env.ENABLE_GOOGLE_CACHE;
        else process.env.ENABLE_GOOGLE_CACHE = origEnableGoogle;
        if (origPuppeteer === undefined) delete process.env.FEATURE_PUPPETEER;
        else process.env.FEATURE_PUPPETEER = origPuppeteer;
    });

    test('Política conservadora: URL sem query é aceita, query comum é barrada por padrão e só passa com opt-in; tokens/sessão/credenciais/privadas/malformadas sempre bloqueadas', async () => {
        const transport = createMockHttpTransport((hop) => {
            if (hop.hostname === 'webcache.googleusercontent.com') {
                return { status: 200, headers: { 'content-type': 'text/html' }, body: `<html><body><p>${'Conteúdo cache público legítimo '.repeat(20)}</p></body></html>` };
            }
            if (hop.hostname === 'r.jina.ai') {
                return { status: 200, headers: { 'content-type': 'text/plain' }, body: 'Conteúdo Jina Reader público legítimo para página sem parâmetros sensíveis. '.repeat(5) };
            }
            return { status: 404, body: '' };
        });

        // 1. URL sem query string -> permitida
        const cleanJina = await extractWithJinaReader('https://curso-limpo.exemplo/oferta', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });
        expect(cleanJina).not.toBeNull();
        expect(transport.observedHops).toHaveLength(1);

        // Ausência de headers sensíveis enviados a serviço externo
        const sentHeaders = Object.keys(transport.observedHops[0].headers).map(h => h.toLowerCase());
        expect(sentHeaders).not.toContain('cookie');
        expect(sentHeaders).not.toContain('authorization');
        expect(sentHeaders).not.toContain('x-api-key');

        // 2. URL com query string comum -> bloqueada por padrão conservador (zero HTTP)
        const hopsBeforeCommonQuery = transport.observedHops.length;
        expect(await extractWithGoogleCache('https://curso-limpo.exemplo/oferta?utm_source=meta', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        })).toBeNull();
        expect(await extractWithJinaReader('https://curso-limpo.exemplo/oferta?utm_source=meta', {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        })).toBeNull();
        expect(transport.observedHops).toHaveLength(hopsBeforeCommonQuery);

        // Com configuração explícita allowQueryToRemoteReaders=true, query comum funciona,
        // mas token/sessão/PII/URL aninhada CONTINUAM bloqueados (R2-06: inclusive não-ancorada e protocol-relative //)
        const optInCommon = await extractWithJinaReader('https://curso-limpo.exemplo/oferta?page=2', {
            allowQueryToRemoteReaders: true,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });
        expect(optInCommon).not.toBeNull();

        const hopsBeforeSensitive = transport.observedHops.length;
        const sensitiveUrls = [
            'https://curso-limpo.exemplo/oferta?token=secreto123',
            'https://curso-limpo.exemplo/oferta?access_token=abc',
            'https://curso-limpo.exemplo/oferta?session_id=sess999',
            'https://curso-limpo.exemplo/oferta?sid=abc',
            'https://curso-limpo.exemplo/oferta?email=cliente@exemplo.com',
            'https://curso-limpo.exemplo/oferta?redirect=https://evil.exemplo',
            'https://curso-limpo.exemplo/oferta?dst=go:https://privado.exemplo/x',
            'https://curso-limpo.exemplo/oferta?dst=go:http%3A%2F%2F127.0.0.1%2Fadmin',
            'https://curso-limpo.exemplo/oferta?dst=//127.0.0.1/admin',
            'https://curso-limpo.exemplo/oferta?dst=%2F%2Fhost/path',
            'https://curso-limpo.exemplo/oferta?dst=go://internal.local/secret',
            'https://curso-limpo.exemplo/reset-password/123',
            'https://curso-limpo.exemplo/oferta#access_token=leak',
            'https://user:pass@curso-limpo.exemplo/oferta',
            'http://127.0.0.1:8080/admin',
            'http://[::1]/internal',
            'not-a-valid-url'
        ];
        for (const badUrl of sensitiveUrls) {
            expect(await extractWithGoogleCache(badUrl, {
                allowQueryToRemoteReaders: true,
                dnsLookup: makePublicDnsLookup(),
                httpsModule: transport
            })).toBeNull();
            expect(await extractWithJinaReader(badUrl, {
                allowQueryToRemoteReaders: true,
                dnsLookup: makePublicDnsLookup(),
                httpsModule: transport
            })).toBeNull();
        }
        expect(transport.observedHops).toHaveLength(hopsBeforeSensitive);

        // R3R-07: Percent-encoding inválido em URL remota é rejeitado (fail-closed), mesmo com allowQueryToRemoteReaders=true
        const badRemoteUrls = [
            'https://curso-limpo.exemplo/oferta?dst=%ZZ',
            'https://curso-limpo.exemplo/oferta?dst=%2',
            'https://curso-limpo.exemplo/oferta?dst=%E0%A4%A',
            'https://curso-limpo.exemplo/oferta/%ZZ'
        ];
        const hopsBeforeMalformed = transport.observedHops.length;
        for (const malformedUrl of badRemoteUrls) {
            expect(inspectUrlSensitivityForRemoteReader(malformedUrl, { allowQueryToRemoteReaders: false })).toMatchObject({
                eligible: false,
                code: 'REMOTE_READER_MALFORMED_ENCODING'
            });
            expect(inspectUrlSensitivityForRemoteReader(malformedUrl, { allowQueryToRemoteReaders: true })).toMatchObject({
                eligible: false,
                code: 'REMOTE_READER_MALFORMED_ENCODING'
            });
            expect(await extractWithJinaReader(malformedUrl, {
                allowQueryToRemoteReaders: true,
                dnsLookup: makePublicDnsLookup(),
                httpsModule: transport
            })).toBeNull();
        }
        expect(transport.observedHops).toHaveLength(hopsBeforeMalformed);

        // R3R-07: Percent-encoding válido segue permitido sob opt-in, enquanto allowQueryToRemoteReaders=false vence env global
        process.env.REMOTE_READER_ALLOW_QUERY = 'true';
        const validEncodedOptIn = await extractWithJinaReader('https://curso-limpo.exemplo/oferta?desconto=100%25', {
            allowQueryToRemoteReaders: true,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        });
        expect(validEncodedOptIn).not.toBeNull();

        const hopsBeforeExplicitDisable = transport.observedHops.length;
        expect(inspectUrlSensitivityForRemoteReader('https://curso-limpo.exemplo/oferta?page=2', {
            allowQueryToRemoteReaders: false
        })).toMatchObject({
            eligible: false,
            code: 'REMOTE_READER_QUERY_BLOCKED_CONSERVATIVE'
        });
        expect(await extractWithGoogleCache('https://curso-limpo.exemplo/oferta?page=2', {
            allowQueryToRemoteReaders: false,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        })).toBeNull();
        expect(await extractWithJinaReader('https://curso-limpo.exemplo/oferta?page=2', {
            allowQueryToRemoteReaders: false,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport
        })).toBeNull();
        expect(transport.observedHops).toHaveLength(hopsBeforeExplicitDisable);
        expect(buildCacheKey('https://curso-limpo.exemplo/oferta?page=2', { allowQueryToRemoteReaders: false }))
            .not.toBe(buildCacheKey('https://curso-limpo.exemplo/oferta?page=2', {}));
    });

    test('Desabilitação por configuração, serviço indisponível (503) e redirect inseguro preservando extração principal sem dados sensíveis em log/cache', async () => {
        const transport = createMockHttpTransport((hop) => {
            if (hop.hostname === 'webcache.googleusercontent.com') return { status: 503, body: 'Down' };
            if (hop.hostname === 'r.jina.ai') {
                return { status: 302, headers: { location: 'https://atacante.exemplo/steal' } };
            }
            return { status: 200, body: '' };
        });

        // Desabilitado por configuração preserva pageData principal sem chamadas externas
        const origPage = { cleanText: 'Principal ok', url: 'https://site-valido.exemplo/oferta' };
        const disabledOut = await enrichWithPuppeteerFallback(
            'https://site-valido.exemplo/oferta',
            origPage,
            null,
            {
                allowRemoteReaders: false,
                isPuppeteerAvailable: () => false,
                dnsLookup: makePublicDnsLookup(),
                httpsModule: transport
            }
        );
        expect(disabledOut).toBe(origPage);
        expect(transport.observedHops).toHaveLength(0);

        // Redirect inseguro em Jina após 503 em Google Cache aborta sem cache e sem fallback
        const ppSpy = jest.fn(async () => ({ text: 'nao deve rodar', links: [] }));
        const redirOut = await enrichWithPuppeteerFallback(
            'https://site-valido.exemplo/oferta',
            { cleanText: '' },
            null,
            {
                isPuppeteerAvailable: () => true,
                extractWithPuppeteerFn: ppSpy,
                dnsLookup: makePublicDnsLookup(),
                httpsModule: transport
            }
        );
        expect(redirOut.blocked).toBe(true);
        expect(redirOut.aborted).toBe(true);
        expect(ppSpy).not.toHaveBeenCalled();
        expect(getCached('https://site-valido.exemplo/oferta')).toBeNull();

        // Limitação documentada explicitamente
        expect(REMOTE_READER_POLICY_LIMITATION).toMatch(/cannot govern DNS resolution or HTTP redirects/i);
        expect(inspectUrlSensitivityForRemoteReader('https://site.exemplo/a?token=1').eligible).toBe(false);
    });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 3.3 F-05 — INTERRUPÇÃO INTEGRAL DA CASCATA (BLOQUEIO E ABORTO)
// ═══════════════════════════════════════════════════════════════════════════════

describe('A7-B2A-R1 3.3 (F-05) — Regra central de interrupção integral da cascata com spies', () => {
    const origPp = process.env.FEATURE_PUPPETEER;
    beforeEach(() => { process.env.FEATURE_PUPPETEER = 'true'; });
    afterAll(() => {
        if (origPp === undefined) delete process.env.FEATURE_PUPPETEER;
        else process.env.FEATURE_PUPPETEER = origPp;
    });

    test('ETIMEDOUT / ERR_TOO_MANY_REDIRECTS no Google Cache ou Jina interrompe cascata ANTES de Jina, Puppeteer e cache', async () => {
        const timeoutTransport = createMockHttpTransport(() => ({ emitTimeout: true }));
        const ppSpy = jest.fn(async () => ({ text: 'NAO_DEVE_CHAMAR', links: [] }));

        const googleTimeoutOut = await enrichWithPuppeteerFallback(
            'https://spa-lento.exemplo/oferta',
            { cleanText: '', url: 'https://spa-lento.exemplo/oferta' },
            null,
            {
                dnsLookup: makePublicDnsLookup(),
                httpsModule: timeoutTransport,
                extractWithPuppeteerFn: ppSpy,
                isPuppeteerAvailable: () => true
            }
        );

        expect(googleTimeoutOut.aborted).toBe(true);
        expect(googleTimeoutOut.errorCode).toBe('ETIMEDOUT');
        expect(googleTimeoutOut.url).toBe(''); // URL limpa no retorno abortado
        // Nunca avançou para Jina Reader nem para Puppeteer
        expect(timeoutTransport.observedHops).toHaveLength(1);
        expect(timeoutTransport.observedHops[0].hostname).toBe('webcache.googleusercontent.com');
        expect(ppSpy).not.toHaveBeenCalled();
        expect(getCached('https://spa-lento.exemplo/oferta')).toBeNull();

        // Excesso de redirects vindo do Jina (Google 503) aborta antes do Puppeteer local
        const jinaLoopTransport = createMockHttpTransport((hop) => {
            if (hop.hostname === 'webcache.googleusercontent.com') return { status: 503, body: 'Down' };
            return { status: 302, headers: { location: 'https://r.jina.ai/loop' } };
        });

        const jinaLoopOut = await enrichWithPuppeteerFallback(
            'https://spa-loop.exemplo/oferta',
            { cleanText: '' },
            null,
            {
                maxRedirects: 2,
                dnsLookup: makePublicDnsLookup(),
                httpsModule: jinaLoopTransport,
                extractWithPuppeteerFn: ppSpy,
                isPuppeteerAvailable: () => true
            }
        );
        expect(jinaLoopOut.aborted).toBe(true);
        expect(jinaLoopOut.errorCode).toBe('ERR_TOO_MANY_REDIRECTS');
        expect(ppSpy).not.toHaveBeenCalled();
    });

    test('Bloqueio ou aborto no enhancedExtractor APÓS extração Cheerio parcial interrompe CSS2, DeepContext, PuppeteerFallback e cache', async () => {
        const partialHtml = `<html><head><title>Parcial</title></head><body><p>${'Texto parcial estruturado do produto sem checkout. '.repeat(5)}</p></body></html>`;

        // Controle positivo: sem bloqueio/aborto no enhancedExtractor, CSS2, DeepContext e cache executam normalmente
        const controlHarness = loadServerExtractPageDataHarness({
            enableCss2Puppeteer: true,
            safeFetchPublicUrl: jest.fn(async () => ({
                ok: true,
                status: 200,
                finalUrl: 'https://parcial-ok.exemplo/oferta',
                data: partialHtml
            })),
            enhancedExtractComplete: jest.fn(async () => ({ dynamicText: '' }))
        });
        const controlOut = await controlHarness.extractPageData('https://parcial-ok.exemplo/oferta');
        expect(controlHarness.enhancedSpy).toHaveBeenCalledTimes(1);
        expect(controlHarness.css2GotoSpy).toHaveBeenCalledTimes(1);
        expect(controlHarness.deepExploreSpy).toHaveBeenCalledTimes(1);
        expect(controlOut.blocked).not.toBe(true);

        for (const scenario of [
            { blocked: true, aborted: true, blockedCode: 'SSRF_DNS_PRIVATE_IP', errors: ['DNS privado'] },
            { blocked: false, aborted: true, errorCode: 'ETIMEDOUT', errors: ['Timeout'] }
        ]) {
            const harness = loadServerExtractPageDataHarness({
                enableCss2Puppeteer: true,
                safeFetchPublicUrl: jest.fn(async () => ({
                    ok: true,
                    status: 200,
                    finalUrl: 'https://parcial.exemplo/oferta',
                    data: partialHtml
                })),
                enhancedExtractComplete: jest.fn(async () => scenario)
            });

            const out = await harness.extractPageData('https://parcial.exemplo/oferta');
            expect(harness.enhancedSpy).toHaveBeenCalledTimes(1);
            expect(harness.css2GotoSpy).not.toHaveBeenCalled();
            expect(harness.deepExploreSpy).not.toHaveBeenCalled();
            expect(harness.ppFallbackSpy).not.toHaveBeenCalled();
            expect(harness.cacheStore.size).toBe(0);
            expect(out.url).toBe('');
            if (scenario.blocked) {
                expect(out.blocked).toBe(true);
            } else {
                expect(out.aborted).toBe(true);
                expect(out.errorCode).toBe('ETIMEDOUT');
            }
        }

        // Regra central getExtractionSecurityState
        expect(getExtractionSecurityState({ blocked: true }).halted).toBe(true);
        expect(getExtractionSecurityState({ abortFallbacks: true }).halted).toBe(true);
        expect(getExtractionSecurityState({ partialFailure: true, secondaryBlocked: true, mainBlocked: false }).halted).toBe(false);
    });

    test('R2-05 (P2) + R3R-06: Timeouts Promise.race, cancelamento cooperativo, limpeza de timers e descarte de retorno tardio', async () => {
        jest.useFakeTimers();
        try {
            const partialHtml = `<html><head><title>Parcial</title></head><body><p>${'Conteúdo parcial estruturado para timeout race. '.repeat(5)}</p></body></html>`;

            // 1. Timeout 15s no Promise.race do enhancedExtractor corta CSS2, DeepContext, PuppeteerFallback, propaga signal/timeout e descarta retorno tardio
            let capturedEnhOpts = null;
            let resolveLateEnhanced = null;
            const enhRaceHarness = loadServerExtractPageDataHarness({
                enableCss2Puppeteer: true,
                safeFetchPublicUrl: jest.fn(async () => ({
                    ok: true,
                    status: 200,
                    finalUrl: 'https://lento-enh.exemplo/oferta',
                    data: partialHtml
                })),
                enhancedExtractComplete: jest.fn((_u, opts) => {
                    capturedEnhOpts = opts;
                    return new Promise((resolve) => {
                        resolveLateEnhanced = resolve;
                    });
                })
            });
            const enhPromise = enhRaceHarness.extractPageData('https://lento-enh.exemplo/oferta');
            await jest.advanceTimersByTimeAsync(15500);
            const enhTimeoutOut = await enhPromise;

            expect(enhTimeoutOut.aborted).toBe(true);
            expect(enhTimeoutOut.errorCode).toBe('ETIMEDOUT');
            expect(enhTimeoutOut.method).toBe('failed');
            expect(enhTimeoutOut.url).toBe('');
            expect(capturedEnhOpts.timeout).toBe(15000);
            expect(capturedEnhOpts.signal).toBeDefined();
            expect(capturedEnhOpts.signal.aborted).toBe(true);
            expect(enhRaceHarness.css2GotoSpy).not.toHaveBeenCalled();
            expect(enhRaceHarness.deepExploreSpy).not.toHaveBeenCalled();
            expect(enhRaceHarness.ppFallbackSpy).not.toHaveBeenCalled();
            expect(enhRaceHarness.cacheStore.size).toBe(0);

            // Mesmo resolvendo tardiamente após o timeout, nenhum merge ou gravação tardia acontece
            resolveLateEnhanced({ dynamicText: 'Texto tardio descartado', url: 'https://lento-enh.exemplo/oferta' });
            await Promise.resolve();
            expect(enhRaceHarness.cacheStore.size).toBe(0);

            // 2. Timeout 45s no Promise.race do DeepContextExplorer propaga signal, corta PuppeteerFallback e descarta resultado tardio
            let capturedDeepOpts = null;
            let resolveLateDeep = null;
            const deepRaceHarness = loadServerExtractPageDataHarness({
                disableEnhanced: true,
                safeFetchPublicUrl: jest.fn(async () => ({
                    ok: true,
                    status: 200,
                    finalUrl: 'https://lento-deep.exemplo/oferta',
                    data: '<html><body><p>Curto</p></body></html>'
                })),
                exploreDeepContext: jest.fn((_u, _ed, opts) => {
                    capturedDeepOpts = opts;
                    return new Promise((resolve) => {
                        resolveLateDeep = resolve;
                    });
                })
            });
            const deepPromise = deepRaceHarness.extractPageData('https://lento-deep.exemplo/oferta');
            await jest.advanceTimersByTimeAsync(45500);
            const deepTimeoutOut = await deepPromise;

            expect(deepTimeoutOut.aborted).toBe(true);
            expect(deepTimeoutOut.errorCode).toBe('ETIMEDOUT');
            expect(deepTimeoutOut.url).toBe('');
            expect(capturedDeepOpts.signal).toBeDefined();
            expect(capturedDeepOpts.signal.aborted).toBe(true);
            expect(deepRaceHarness.ppFallbackSpy).not.toHaveBeenCalled();
            expect(deepRaceHarness.cacheStore.size).toBe(0);

            resolveLateDeep({ globalContext: true, mainPageOk: true, faq: [{ question: 'Q?', answer: 'A!' }] });
            await Promise.resolve();
            expect(deepRaceHarness.cacheStore.size).toBe(0);

            // 3. Cancelamento cooperativo real em EnhancedContentExtractor (descarta OCR tardio) e exploreDeepContext
            let resolveLateOcr = null;
            const pngValid = buildPngBuffer(64, 32);
            const enhOcrAbortCtrl = new AbortController();
            const realEnhanced = new EnhancedContentExtractor({
                enableDynamic: false,
                dnsLookup: makePublicDnsLookup(),
                httpsModule: createMockHttpTransport((hop) => {
                    if (hop.path === '/banner.png') {
                        return { status: 200, headers: { 'content-type': 'image/png' }, body: pngValid };
                    }
                    return {
                        status: 200,
                        headers: { 'content-type': 'text/html' },
                        body: '<html><body><p>Curto</p><img src="https://cdn.lento.exemplo/banner.png"></body></html>'
                    };
                }),
                tesseractRecognize: () => new Promise((res) => { resolveLateOcr = res; })
            });
            const realEnhPromise = realEnhanced.extractComplete('https://cdn.lento.exemplo/p', {
                timeout: 15000,
                signal: enhOcrAbortCtrl.signal
            });
            // Avança ticks até atingir tesseractRecognize travado
            for (let t = 0; t < 15 && !resolveLateOcr; t++) {
                await Promise.resolve();
                await jest.advanceTimersByTimeAsync(1);
            }
            expect(typeof resolveLateOcr).toBe('function');
            enhOcrAbortCtrl.abort();
            const abortedEnh = await realEnhPromise;
            expect(abortedEnh.aborted).toBe(true);
            expect(abortedEnh.errorCode).toBe('ETIMEDOUT');
            expect(abortedEnh.url).toBe('');
            resolveLateOcr({ data: { text: 'OCR_TARDIO_IGNORADO' } });
            await Promise.resolve();
            expect(abortedEnh.ocrText).toBe('');

            const deepAbortCtrl = new AbortController();
            const realDeepPromise = exploreDeepContext('https://lento-crawl.exemplo/inicio', { faq: [] }, {
                signal: deepAbortCtrl.signal,
                safeFetchPublicUrl: jest.fn(() => new Promise(() => {}))
            });
            await Promise.resolve();
            deepAbortCtrl.abort();
            const abortedDeep = await realDeepPromise;
            expect(abortedDeep.aborted).toBe(true);
            expect(abortedDeep.errorCode).toBe('ETIMEDOUT');

            // 4. Operação resolvida antes do timeout (CONVERSION-SCAN + extractPageDataWithRetry) limpa timers e timeout no retry retorna aborted=true
            const retryExtractSrc = sliceBetween(SERVER_SRC, 'async function extractPageDataWithRetry(', 'function buildBlockedExtractionResult(');
            const extractSrc = sliceBetween(SERVER_SRC, 'function buildBlockedExtractionResult(', '// ===== LLM Integration =====');
            const retryActiveTimers = new Set();
            const retryCache = new Map();
            let retryMode = 'fast';
            const retrySandbox = {
                Date, Math, JSON, String, Number, Boolean, Array, Object, Error, URL, Set, Map, Promise, AbortController,
                process: { env: { FEATURE_PUPPETEER: 'false' }, nextTick: process.nextTick },
                setTimeout: (fn, ms) => {
                    const id = setTimeout(fn, ms);
                    retryActiveTimers.add(id);
                    return id;
                },
                clearTimeout: (id) => {
                    retryActiveTimers.delete(id);
                    clearTimeout(id);
                },
                console, cheerio, validatePublicHttpUrlSyntax, sanitizeNetworkErrorMessage, sanitizeLogUrl,
                safeFetchPublicUrl: jest.fn(async () => {
                    if (retryMode === 'hang') return new Promise(() => {});
                    return {
                        ok: true,
                        status: 200,
                        finalUrl: 'https://rapido.exemplo/p',
                        data: '<html><head><title>Rápido</title></head><body><h1>Rápido</h1><p>Conteúdo curto acima de 100 bytes para acionar Cheerio e scan.</p></body></html>'
                    };
                }),
                analytics: { failedExtractions: 0, successfulExtractions: 0 },
                logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
                featureFlags: { isEnabled: () => false },
                getCacheData: (k) => retryCache.get(k) || null,
                setCacheData: (k, v) => retryCache.set(k, v),
                extractCleanTextFromHTML: (h) => cheerio.load(h)('body').text().trim(),
                safeTruncate: (s, n) => String(s || '').slice(0, n),
                extractBonuses: () => [], extractPrices: () => [], uniqueLines: (s) => s,
                sistemaContatosAprimorado: { extrairContatosAprimorado: () => ({ telefone: [], whatsapp: [], email: [], site: [], endereco: [] }) },
                _puppeteerExtractor: { isAvailable: () => false, enrichWithPuppeteerFallback: async (_u, pd) => pd },
                enhancedExtractor: null, _concurrencyLimiter: null, _deepContextExplorer: null,
                _isMemoryCritical: () => false, _getMemoryUsage: () => ({ rss: 64 }), _markPuppeteerUsed: () => {},
                require: (mod) => {
                    if (mod === './lib/puppeteer-client') {
                        return {
                            isAvailable: () => retryMode === 'fast',
                            getBrowser: async () => ({
                                newPage: async () => ({
                                    setUserAgent: async () => {},
                                    setRequestInterception: async () => {},
                                    on: () => {},
                                    goto: async () => {},
                                    content: async () => '<html><head><title>Rápido</title></head><body><p>Curto</p></body></html>',
                                    evaluate: async () => ({ checkoutCandidates: ['https://pay.rapido.exemplo/ck'], whatsappCandidates: [], scanned: 1 }),
                                    close: async () => {}
                                })
                            })
                        };
                    }
                    if (mod === './lib/puppeteer-ssrf-interceptor') {
                        return require('../../../lib/puppeteer-ssrf-interceptor');
                    }
                    if (mod === './lib/extraction-rate-limiter') {
                        return require('../../../lib/extraction-rate-limiter');
                    }
                    return {};
                },
                __out: {}
            };
            vm.createContext(retrySandbox);
            vm.runInContext(`${retryExtractSrc}\n${extractSrc}\n__out.extractPageDataWithRetry = extractPageDataWithRetry;`, retrySandbox);

            retryMode = 'fast';
            const fastRes = await retrySandbox.__out.extractPageDataWithRetry('https://rapido.exemplo/p', 2);
            expect(fastRes.title).toBe('Rápido');
            expect(fastRes.checkoutLink).toBe('https://pay.rapido.exemplo/ck');
            expect(retryActiveTimers.size).toBe(0); // timers de 30s (retry) e 300ms (CONVERSION-SCAN) limpos ao resolver antes do timeout

            retryMode = 'hang';
            retryCache.clear();
            const hangPromise = retrySandbox.__out.extractPageDataWithRetry('https://travado-retry.exemplo/p', 3);
            await jest.advanceTimersByTimeAsync(31000);
            const hangRes = await hangPromise;
            expect(hangRes.aborted).toBe(true);
            expect(hangRes.errorCode).toBe('ETIMEDOUT');
            expect(hangRes.url).toBe('');
            expect(hangRes.method).toBe('failed');
            expect(retryActiveTimers.size).toBe(0);
            expect(retryCache.size).toBe(0);
        } finally {
            jest.useRealTimers();
        }
    });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 3.4 F-06 — REDIRECT DE SUBPÁGINA PRESERVANDO EXTRAÇÃO PRINCIPAL
// ═══════════════════════════════════════════════════════════════════════════════

describe('A7-B2A-R1 3.4 (F-06) — Redirect/bloqueio de subpágina preserva extração principal sem contaminar', () => {
    test('Principal válida + subpágina privada / redirect externo / múltiplas subpáginas descarta bloqueada, registra ocorrência e preserva principal; principal bloqueada falha fechada', async () => {
        // 1. Várias subpáginas com uma redirecionando para terceiro/privado:
        const transportMulti = createMockHttpTransport((hop) => {
            if (hop.hostname === 'curso-bom.exemplo' && hop.path === '/') {
                return {
                    status: 200,
                    headers: { 'content-type': 'text/html' },
                    body: `<html><head><title>Curso Oficial Bom</title></head><body>
                        <h1>Curso Oficial Bom — Conteúdo Principal Completo</h1>
                        <p>${'Conteúdo principal rico do produto com muitos detalhes legítimos. '.repeat(8)}</p>
                        <a href="/sobre">Sobre</a>
                        <a href="/armadilha">FAQ Armadilha</a>
                        <a href="/contato">Contato Posterior</a>
                    </body></html>`
                };
            }
            if (hop.path === '/sobre') {
                return {
                    status: 200,
                    headers: { 'content-type': 'text/html' },
                    body: '<html><body><details><summary>Tem garantia oficial?</summary><p>Sim, 30 dias.</p></details></body></html>'
                };
            }
            if (hop.path === '/armadilha') {
                return {
                    status: 302,
                    headers: { location: 'http://169.254.169.254/latest/meta-data/' }
                };
            }
            return { status: 200, headers: { 'content-type': 'text/html' }, body: '<html><body>Contato</body></html>' };
        });

        const deepPartial = await exploreDeepContext('https://curso-bom.exemplo/', {}, {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transportMulti
        });

        expect(deepPartial.mainPageOk).toBe(true);
        expect(deepPartial.mainBlocked).toBe(false);
        expect(deepPartial.partialFailure).toBe(true);
        expect(deepPartial.secondaryBlocked).toBe(true);
        expect(deepPartial.blockedSubpages).toHaveLength(1);
        expect(deepPartial.blockedSubpages[0].url).toContain('/armadilha');
        expect(JSON.stringify(deepPartial)).not.toContain('169.254.169.254');

        // Fluxo integrado em extractPageData preserva conteúdo principal e sinaliza interrupção parcial sem gravar em cache
        const serverHarness = loadServerExtractPageDataHarness({
            disableEnhanced: true,
            safeFetchPublicUrl: async (targetUrl, opts) => safeFetchPublicUrl(targetUrl, {
                ...opts,
                dnsLookup: makePublicDnsLookup(),
                httpsModule: transportMulti
            }),
            exploreDeepContext: (u, initData, opts) => exploreDeepContext(u, initData, {
                ...opts,
                dnsLookup: makePublicDnsLookup(),
                httpsModule: transportMulti
            })
        });

        const extractedOkWithPartial = await serverHarness.extractPageData('https://curso-bom.exemplo/');
        expect(extractedOkWithPartial.blocked).toBeFalsy();
        expect(extractedOkWithPartial.cleanText).toContain('Curso Oficial Bom');
        expect(extractedOkWithPartial.partialFailure).toBe(true);
        expect(extractedOkWithPartial.secondaryPartialFailure).toBe(true);
        expect(extractedOkWithPartial.secondaryBlocked).toBe(true);
        expect(extractedOkWithPartial.blockedSubpages).toHaveLength(1);
        expect(serverHarness.loggerSpy.warn).toHaveBeenCalled();
        expect(serverHarness.cacheStore.size).toBe(0);

        // DomainCrawler com status diferencia subpágina bloqueada após página principal válida
        const crawlRes = await crawlDomainWithStatus('https://curso-bom.exemplo/', 5, {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transportMulti
        });
        expect(crawlRes.pages.length).toBeGreaterThanOrEqual(1);
        expect(crawlRes.pages[0].url).toBe('https://curso-bom.exemplo/');
        expect(crawlRes.partialFailure).toBe(true);
        expect(crawlRes.secondaryBlocked).toBe(true);
        expect(crawlRes.mainBlocked).toBe(false);

        // 2. R2-03: Quando a PRÓPRIA URL principal resolve para DNS privado ou redireciona para IP privado -> operação inteira falha fechada
        const mainTrapDns = makePublicDnsLookup({
            'trap-principal.exemplo': [{ address: '127.0.0.1', family: 4 }]
        });
        const mainTrapTransport = createMockHttpTransport((hop) => {
            if (hop.hostname === 'trap-redirect-priv.exemplo') {
                return { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } };
            }
            return { status: 200, headers: { 'content-type': 'text/html' }, body: '<html><body>Não deve chegar aqui</body></html>' };
        });
        const blockedMainHarness = loadServerExtractPageDataHarness({
            enableCss2Puppeteer: true,
            safeFetchPublicUrl: async (targetUrl, opts) => safeFetchPublicUrl(targetUrl, {
                ...opts,
                dnsLookup: mainTrapDns,
                httpsModule: mainTrapTransport
            })
        });

        const mainBlockedOut = await blockedMainHarness.extractPageData('https://trap-principal.exemplo/');
        expect(mainBlockedOut.blocked).toBe(true);
        expect(mainBlockedOut.url).toBe('');
        expect(mainBlockedOut.cleanText).toBe('');
        expect(blockedMainHarness.cacheStore.size).toBe(0);
        expect(blockedMainHarness.enhancedSpy).not.toHaveBeenCalled();
        expect(blockedMainHarness.css2GotoSpy).not.toHaveBeenCalled();
        expect(blockedMainHarness.deepExploreSpy).not.toHaveBeenCalled();
        expect(blockedMainHarness.ppFallbackSpy).not.toHaveBeenCalled();

        const mainRedirBlockedOut = await blockedMainHarness.extractPageData('https://trap-redirect-priv.exemplo/');
        expect(mainRedirBlockedOut.blocked).toBe(true);
        expect(mainRedirBlockedOut.url).toBe('');
        expect(mainRedirBlockedOut.cleanText).toBe('');
        expect(blockedMainHarness.cacheStore.size).toBe(0);

        const mainBlockedDeep = await exploreDeepContext('http://127.0.0.1:8080/admin', {}, {
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transportMulti
        });
        expect(mainBlockedDeep.mainBlocked).toBe(true);
        expect(mainBlockedDeep.blocked).toBe(true);
        expect(mainBlockedDeep.mainPageOk).toBe(false);
    });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 3.5 F-07 — VALIDAÇÃO ESTRUTURAL DE IMAGENS E STREAMS NO OCR
// ═══════════════════════════════════════════════════════════════════════════════

describe('A7-B2A-R1 3.5 (F-07) — Validação estrutural de imagens, limites de dimensão/pixels, truncamento e streams', () => {
    test('Aceita os 6 formatos raster válidos com estrutura íntegra e rejeita SVG, HTML disfarçado, truncado, vazio e pixel bomb antes do Tesseract', async () => {
        const pngOk = buildPngBuffer(64, 32);
        const jpegOk = buildJpegBuffer(64, 32);
        const gifOk = buildGifBuffer(64, 32);
        const bmpOk = buildBmpBuffer(32, 16);
        const webpOk = buildWebpLosslessBuffer(64, 32);
        const tiffOk = buildTiffBuffer(64, 32);

        expect(validateRasterImageBuffer(pngOk, 'png').valid).toBe(true);
        expect(validateRasterImageBuffer(jpegOk, 'jpeg').valid).toBe(true);
        expect(validateRasterImageBuffer(gifOk, 'gif').valid).toBe(true);
        expect(validateRasterImageBuffer(bmpOk, 'bmp').valid).toBe(true);
        expect(validateRasterImageBuffer(webpOk, 'webp').valid).toBe(true);
        expect(validateRasterImageBuffer(tiffOk, 'tiff').valid).toBe(true);

        // Truncados / malformados / sem dimensões / markup disfarçado (inclusive pós-4KB) / pixel bombs (R2-04)
        expect(validateRasterImageBuffer(Buffer.alloc(0), 'png').valid).toBe(false); // vazio
        expect(validateRasterImageBuffer(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), 'png').valid).toBe(false); // PNG 8B
        expect(validateRasterImageBuffer(pngOk.subarray(0, 20), 'png').valid).toBe(false); // PNG stub 20B rejeitado
        expect(validateRasterImageBuffer(pngOk.subarray(0, 26), 'png').valid).toBe(false); // PNG IHDR truncado
        expect(validateRasterImageBuffer(pngOk.subarray(0, pngOk.length - 4), 'png').valid).toBe(false); // PNG sem IEND completo
        expect(validateRasterImageBuffer(buildPngBuffer(0, 32), 'png').valid).toBe(false); // PNG altura/largura 0
        expect(validateRasterImageBuffer(jpegOk.subarray(0, jpegOk.length - 2), 'jpeg').valid).toBe(false); // JPEG sem EOI FF D9
        expect(validateRasterImageBuffer(Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xFF, 0xD9]), 'jpeg').reason).toBe('JPEG_MISSING_SOF'); // JPEG sem SOF
        expect(validateRasterImageBuffer(gifOk.subarray(0, 10), 'gif').valid).toBe(false); // GIF truncado
        expect(validateRasterImageBuffer(bmpOk.subarray(0, 16), 'bmp').valid).toBe(false); // BMP truncado
        expect(validateRasterImageBuffer(webpOk.subarray(0, 18), 'webp').valid).toBe(false); // WEBP truncado
        expect(validateRasterImageBuffer(tiffOk.subarray(0, 12), 'tiff').valid).toBe(false); // TIFF truncado
        expect(validateRasterImageBuffer(Buffer.from([0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00]), 'tiff').reason).toBe('TIFF_MISSING_DIMENSIONS'); // TIFF sem tags 256/257
        expect(validateRasterImageBuffer(buildPngBuffer(20000, 20000), 'png').reason).toBe('IMAGE_DIMENSIONS_EXCEEDED'); // 400MP pixel bomb
        expect(validateRasterImageBuffer(buildBmpBuffer(15000, 5000), 'bmp').reason).toBe('IMAGE_DIMENSIONS_EXCEEDED');
        expect(validateRasterImageBuffer(Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), Buffer.from('<svg><script>x()</script></svg>')]), 'png').valid).toBe(false);
        const tailPolyglot = Buffer.concat([
            pngOk.subarray(0, 33),
            Buffer.from([0x00, 0x00, 0x14, 0x00, 0x74, 0x45, 0x58, 0x74]), // chunk 5120 bytes > 4KB
            Buffer.alloc(5120 - 30, 0x41),
            Buffer.from('<script>evil()</script>'),
            Buffer.alloc(8, 0x41),
            Buffer.alloc(4, 0),
            pngOk.subarray(pngOk.length - 12)
        ]);
        expect(validateRasterImageBuffer(tailPolyglot, 'png').valid).toBe(false);

        const recognizeSpy = jest.fn(async () => ({ data: { text: 'Texto validado OCR' } }));
        const transport = createMockHttpTransport((hop) => {
            const map = {
                '/ok.png': { status: 200, headers: { 'content-type': 'image/png' }, body: pngOk },
                '/ok.jpg': { status: 200, headers: { 'content-type': 'image/jpeg' }, body: jpegOk },
                '/ok.gif': { status: 200, headers: { 'content-type': 'image/gif' }, body: gifOk },
                '/ok.bmp': { status: 200, headers: { 'content-type': 'image/bmp' }, body: bmpOk },
                '/ok.webp': { status: 200, headers: { 'content-type': 'image/webp' }, body: webpOk },
                '/ok.tiff': { status: 200, headers: { 'content-type': 'image/tiff' }, body: tiffOk },
                '/empty.png': { status: 200, headers: { 'content-type': 'image/png' }, body: Buffer.alloc(0) },
                '/trunc.jpg': { status: 200, headers: { 'content-type': 'image/jpeg' }, body: jpegOk.subarray(0, jpegOk.length - 3) },
                '/bomb.png': { status: 200, headers: { 'content-type': 'image/png' }, body: buildPngBuffer(30000, 30000) },
                '/html.png': { status: 200, headers: { 'content-type': 'image/png' }, body: Buffer.from('<!doctype html><html><script>alert(1)</script></html>') },
                '/timeout.png': { emitTimeout: true },
                '/oversized.png': { status: 200, headers: { 'content-type': 'image/png' }, body: zlib.gzipSync(Buffer.alloc(2048, 0x41)) }
            };
            return map[hop.path] || { status: 404, body: '' };
        });

        const extractor = new EnhancedContentExtractor({
            enableDynamic: false,
            maxImageBytes: 512,
            ocrTimeout: 50,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: transport,
            tesseractRecognize: recognizeSpy
        });

        for (const validPath of ['/ok.png', '/ok.jpg', '/ok.gif', '/ok.bmp', '/ok.webp', '/ok.tiff']) {
            expect(await extractor._processOCR(`https://cdn.exemplo${validPath}`)).toBe('Texto validado OCR');
        }
        expect(recognizeSpy).toHaveBeenCalledTimes(6);

        const hopsAfterValid = transport.observedHops.length;
        for (const badPath of ['/empty.png', '/trunc.jpg', '/bomb.png', '/html.png', '/timeout.png', '/oversized.png']) {
            expect(await extractor._processOCR(`https://cdn.exemplo${badPath}`)).toBe('');
        }
        // Tesseract nunca chamado para inválidos e nenhuma requisição alternativa foi disparada por erro de validação
        expect(recognizeSpy).toHaveBeenCalledTimes(6);
        expect(transport.observedHops.length - hopsAfterValid).toBe(6);

        // Chunks pós-abort no stream não ultrapassam guarda do ssrf-guard
        const multiChunkTransport = createMockHttpTransport(() => ({
            status: 200,
            headers: { 'content-type': 'image/png' },
            chunks: [Buffer.alloc(400, 1), Buffer.alloc(400, 2), Buffer.alloc(400, 3)]
        }));
        const streamRes = await safeFetchPublicUrl('https://cdn.exemplo/stream.png', {
            responseType: 'buffer',
            maxBytes: 300,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: multiChunkTransport
        });
        expect(streamRes.ok).toBe(false);
        expect(streamRes.code).toBe('ERR_RESPONSE_TOO_LARGE');
    });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 3.6 F-08 — DOMÍNIOS, ORIGEM ESTRITA E CONSTRUÇÃO DE URLs JINA/GOOGLE
// ═══════════════════════════════════════════════════════════════════════════════

describe('A7-B2A-R1 3.6 (F-08) — Domínios, IDN, trailing dot, IPv4/IPv6 e construção estruturada Jina/Google', () => {
    test('Validação estrita de domínios, lookalike, IDN/Punycode, trailing dot, IPv4/IPv6, credenciais, encoding, fragmentos e protocolos', async () => {
        // cliente.com vs lookalikes
        expect(isSameOrigin('https://cliente.com/a', 'https://cliente.com/b')).toBe(true);
        expect(isSameOrigin('https://cliente.com./a', 'https://cliente.com/b')).toBe(true); // trailing dot normalizado
        expect(isSameOrigin('https://cliente.com/a', 'https://cliente.com.atacante.tld/a')).toBe(false);
        expect(isSameOrigin('https://cliente.com/a', 'https://cliente-com.tld/a')).toBe(false);
        expect(isSameOrigin('https://cliente.com/a', 'https://sub.cliente.com/a')).toBe(false);
        expect(isSameOrigin('https://cliente.com:443/a', 'http://cliente.com:80/a')).toBe(false);

        // Trailing dot & localhost blocked; IDN Punycode normalized
        expect(validatePublicHttpUrlSyntax('https://localhost./admin').valid).toBe(false);
        expect(validatePublicHttpUrlSyntax('https://cliente.com./oferta').normalizedUrl).toBe('https://cliente.com/oferta');
        expect(validatePublicHttpUrlSyntax('https://münchen.exemplo/oferta').normalizedUrl).toBe('https://xn--mnchen-3ya.exemplo/oferta');

        // IPv4 / IPv6 / credenciais / encoding / protocolos
        expect(validatePublicHttpUrlSyntax('http://8.8.8.8/ok').valid).toBe(true);
        expect(validatePublicHttpUrlSyntax('https://[2001:4860:4860::8888]/ok').valid).toBe(true);
        expect(validatePublicHttpUrlSyntax('http://[::ffff:127.0.0.1]/').valid).toBe(false);
        expect(validatePublicHttpUrlSyntax('https://user:pass@cliente.com/').valid).toBe(false);
        expect(validatePublicHttpUrlSyntax('https://cliente.com\\@127.0.0.1/').valid).toBe(false);
        expect(validatePublicHttpUrlSyntax('javascript:alert(1)').valid).toBe(false);
        expect(validatePublicHttpUrlSyntax('ftp://cliente.com/file').valid).toBe(false);

        // isSelfReferenceUrl (v16-decision-engine.js): elimina falsos positivos por substring, mas mantém bloqueio estrito + percent-encoding R2-07
        expect(isSelfReferenceUrl('https://loja-parceira.exemplo/sobre-linkmagico')).toBe(false);
        expect(isSelfReferenceUrl('https://checkout-vertical-ai-guide.exemplo/pay')).toBe(false);
        expect(isSelfReferenceUrl('https://linkmagico.app.br/pay')).toBe(true);
        expect(isSelfReferenceUrl('https://pay.linkmagico.app.br./checkout')).toBe(true);
        expect(isSelfReferenceUrl('https://cliente.onrender.com/chatbot?wlId=123')).toBe(true);
        expect(isSelfReferenceUrl('https://cliente.onrender.com/%63hatbot?wlId=123')).toBe(true);
        expect(isSelfReferenceUrl('https://cliente.onrender.com/%2563hatbot')).toBe(true);
        expect(isSelfReferenceUrl('https://cliente.onrender.com/%63hat%2ehtml')).toBe(true);
        expect(isSelfReferenceUrl('https://cliente.onrender.com/foo/%2e%2e/chatbot')).toBe(true);
        expect(isSelfReferenceUrl('https://cliente.onrender.com/%ZZ')).toBe(true); // encoding malformado -> fail-closed
        expect(isSelfReferenceUrl('https://cliente.onrender.com/%2')).toBe(true);
        expect(isSelfReferenceUrl('https://cliente.onrender.com/checkout')).toBe(false);
        expect(isSelfReferenceUrl('https://attacker-onrender.com/chatbot')).toBe(false);
        expect(isSelfReferenceUrl('https://linkmagico.app.br.atacante.tld/pay')).toBe(false);
        expect(isSelfReferenceUrl('http://127.0.0.1/pay')).toBe(true);

        // V11.2 RAG R2-07: warning sanitizado quando _crawlMeta.partialFailure=true sem vazar segredos/tokens/IPs
        const genUrlGuardSrc = sliceBetween(
            SERVER_SRC,
            'const _canRunUrlSecondaryModules = Boolean(',
            '// ─── V11.3: PERSISTIR checkout descoberto automaticamente ───'
        );
        const ragPages = [{ url: 'https://curso.exemplo/oferta?token=SEGREDO_URL', html: '<h1>Curso</h1>' }];
        Object.defineProperty(ragPages, '_crawlMeta', {
            value: {
                partialFailure: true,
                secondaryBlocked: true,
                secondaryAborted: true,
                blockedSubpages: [{ url: 'https://curso.exemplo/sub', code: 'SSRF_PRIVATE_OR_RESERVED_IP' }],
                errors: ['http://169.254.169.254/']
            },
            enumerable: false
        });
        const ragWarnCalls = [];
        const origWarn = console.warn;
        const fakeConsole = {
            log: () => {},
            warn: (...args) => ragWarnCalls.push(args.join(' ')),
            error: () => {}
        };
        const ragSandbox = {
            process: { env: { ENABLE_V11_DISCOVERY: 'false' } },
            console: fakeConsole,
            Date, Boolean, String, Array,
            validatePublicHttpUrlSyntax,
            featureFlags: { isEnabled: () => true },
            _v11DiscoverCheckout: null,
            _v112CrawlDomain: async () => ragPages,
            _v112ExtractContent: () => ({ text: 'Conteúdo principal', links: [] }),
            _v112BuildKnowledge: () => ({ summary: 'KB parcial' }),
            _knowledgeAuthority: null,
            _v112FormatKnowledgeContext: (k) => k.summary,
            _v112DetectCheckoutFromLinks: null,
            _v13EnrichPageData: null,
            _v112ClickDiscovery: null,
            _v11BuildLinksMap: () => ({}),
            pageData: { blocked: false, url: 'https://curso.exemplo/oferta?token=SEGREDO_URL', salesMode: 'auto' },
            processedPageData: {}
        };
        vm.createContext(ragSandbox);
        await vm.runInContext(`(async () => {\n${genUrlGuardSrc}\n})()`, ragSandbox);
        expect(origWarn).toBeDefined();
        expect(ragWarnCalls.some(msg => msg.includes('[V11.2]') && msg.includes('Crawl parcial'))).toBe(true);
        expect(ragWarnCalls.join(' ')).not.toContain('SEGREDO_URL');
        expect(ragWarnCalls.join(' ')).not.toContain('169.254.169.254');

        // Construção estruturada Jina/Google impede alteração de autoridade e remove fragmentos
        const builtJina = buildJinaReaderUrl('https://cliente.com./oferta/@seguro#secao');
        const parsedJina = new URL(builtJina);
        expect(parsedJina.origin).toBe('https://r.jina.ai');
        expect(parsedJina.hostname).toBe('r.jina.ai');
        expect(parsedJina.protocol).toBe('https:');
        expect(parsedJina.port).toBe('');
        expect(parsedJina.hash).toBe('');
        expect(parsedJina.username).toBe('');

        const builtGoogle = buildGoogleCacheUrl('https://cliente.com/oferta?page=1#secao');
        const parsedGoogle = new URL(builtGoogle);
        expect(parsedGoogle.origin).toBe('https://webcache.googleusercontent.com');
        expect(parsedGoogle.searchParams.get('q')).toBe('cache:https://cliente.com/oferta?page=1');
        expect(parsedGoogle.hash).toBe('');

        // Links relativos em extractAllLinks / extractInternalLinks
        const $ = cheerio.load('<a href="/checkout">C</a><a href="https://cliente.com.atacante.tld/x">X</a><a data-href="/sub" href="#">D</a><button formaction="/pay">B</button>');
        const links = extractAllLinks($, 'https://cliente.com/inicio');
        expect(links.some(l => l.href === 'https://cliente.com/checkout')).toBe(true);
        expect(links.some(l => l.href === 'https://cliente.com/pay')).toBe(true);
        expect(extractInternalLinks($, 'https://cliente.com/', new Set()).map(l => l.url)).toEqual(['https://cliente.com/checkout']);

        // Sanitização de logs omite query/tokens/fragmento
        expect(sanitizeLogUrl('https://cliente.com/oferta?token=segredo#frag')).toBe('https://cliente.com/oferta');
    });
});

// ═══════════════════════════════════════════════════════════════════════════════
// 3.7 A7-B2A-R3.2 (AUD-01 A AUD-04) — LOGS, CANCELAMENTO HTTP E CLEANUP PUPPETEER/OCR
// ═══════════════════════════════════════════════════════════════════════════════

describe('A7-B2A-R3.2 (AUD-01 a AUD-04) — Sanitização de logs, cancelamento HTTP e cleanup Puppeteer/OCR', () => {
    const SERVER_LOG_HELPERS_SRC = sliceBetween(
        SERVER_SRC,
        'function formatSafeLogUrl(',
        '// SAFE PATCH - SCHED-005: Módulo de agendamento com calendário real'
    );

    function createLogSpyBundle() {
        const lines = [];
        const pushArgs = (args) => {
            lines.push(args.map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join(' '));
        };
        const spyConsole = {
            log: jest.fn((...a) => pushArgs(a)),
            warn: jest.fn((...a) => pushArgs(a)),
            error: jest.fn((...a) => pushArgs(a))
        };
        const spyLogger = {
            info: jest.fn((...a) => pushArgs(a)),
            warn: jest.fn((...a) => pushArgs(a)),
            error: jest.fn((...a) => pushArgs(a))
        };
        return { lines, spyConsole, spyLogger };
    }

    test('AUD-01: POST /api/extract sanitiza userinfo, query, fragmentos e tokens no log inicial, forceRefresh e logger.info', async () => {
        const validTokenUrl = 'https://loja-extract.exemplo/oferta?token=TOK_EXT_222&api_key=LMV7-SECRET-EXT-22#fragPub=1';
        const userinfoUrl = 'https://admin:SenhaSuper123@loja-extract.exemplo/oferta?token=TOK_EXT_999&api_key=LMV7-SECRET-EXT-99#fragPrivado=1';
        const privateUrl = 'http://operador:SegredoInterno@127.0.0.1/admin?token=TOK_LOCAL_123#fragLocal';
        const { lines, spyConsole, spyLogger } = createLogSpyBundle();

        const extractRouteSrc = sliceBetween(
            SERVER_SRC,
            'app.post("/api/extract",',
            'app.post("/api/assistant-diagnostic", async'
        );

        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
            req.cliente = { id: 'tenant-aud01-uuid', apiKey: 'LMV7-AUD01-SECRET-777' };
            next();
        });

        const extractPageDataSpy = jest.fn(async (targetUrl) => ({
            url: targetUrl,
            title: 'Produto Extract',
            cleanText: 'Texto extraído com sucesso'
        }));

        const sandbox = {
            app,
            crypto,
            URL, Date, JSON, String, Number, Boolean, Object, Error, Array,
            process: { env: {} },
            console: spyConsole,
            logger: spyLogger,
            analytics: { extractRequests: 0, errors: 0 },
            billingMiddleware: null,
            extractionRateLimitMiddleware: (req, res, next) => (typeof next === 'function' ? next() : undefined),
            validatePublicHttpUrlSyntax,
            sanitizeNetworkErrorMessage,
            sanitizeLogUrl,
            sanitizeLogUrlsInText,
            canonicalizeDataCacheUrl: (u) => {
                const parsed = new URL(u);
                parsed.hash = '';
                return parsed.toString();
            },
            invalidateDataCache: jest.fn(),
            dataCache: new Map(),
            extractPageData: extractPageDataSpy
        };

        vm.createContext(sandbox);
        vm.runInContext(`${SERVER_LOG_HELPERS_SRC}\n${extractRouteSrc}`, sandbox);

        const resOk = await request(app)
            .post('/api/extract')
            .send({ url: validTokenUrl, forceRefresh: true })
            .expect(200);

        expect(resOk.body.success).toBe(true);
        expect(extractPageDataSpy).toHaveBeenCalledTimes(1);

        const resUserinfo = await request(app)
            .post('/api/extract')
            .send({ url: userinfoUrl })
            .expect(400);
        expect(resUserinfo.body.blocked).toBe(true);

        const resBlocked = await request(app)
            .post('/api/extract')
            .send({ url: privateUrl })
            .expect(400);

        expect(resBlocked.body.blocked).toBe(true);

        const joined = lines.join('\n');
        expect(joined).toContain('https://loja-extract.exemplo/oferta');
        expect(joined).not.toContain('TOK_EXT_222');
        expect(joined).not.toContain('LMV7-SECRET-EXT-22');
        expect(joined).not.toContain('fragPub');
        expect(joined).not.toContain('SenhaSuper123');
        expect(joined).not.toContain('admin:');
        expect(joined).not.toContain('TOK_EXT_999');
        expect(joined).not.toContain('LMV7-SECRET-EXT-99');
        expect(joined).not.toContain('fragPrivado');
        expect(joined).not.toContain('?token=');
        expect(joined).toContain('http://127.0.0.1/admin');
        expect(joined).not.toContain('SegredoInterno');
        expect(joined).not.toContain('TOK_LOCAL_123');
        expect(joined).not.toContain('fragLocal');
        expect(joined).not.toContain('operador:');
        expect(joined).not.toContain('LMV7-AUD01');

        // Sem duplicação ad-hoc dentro do handler: delega a formatSafeLogUrl / _extRouteLogUrl
        expect(extractRouteSrc).toContain('_extRouteLogUrl(url)');
        expect(extractRouteSrc).not.toContain('console.log("📥 Recebendo requisição para extrair:", url)');
    });

    test('AUD-02: Logs conversacionais em generateAIResponse, /api/chat-universal e /api/process-chat-inteligente sanitizam URLs e nunca expõem API key nem prefixo parcial', async () => {
        const { lines, spyConsole, spyLogger } = createLogSpyBundle();

        const gaiApiKey = 'LMV7-GAI888-CONFIDENTIAL-111';
        const cuApiKey = 'LMV7-CU888-CONFIDENTIAL-222';
        const pciApiKey = 'LMV7-PCI888-CONFIDENTIAL-333';
        const inlineMsgKey = 'LMV7-INLINE-MSG-SECRET-444';

        const gaiSrc = sliceBetween(
            SERVER_SRC,
            'async function generateAIResponse(',
            '// 🎯 NOVA FUNÇÃO: Combinar respostas da IA com superinteligência'
        );
        const supMemSrc = sliceBetween(
            SERVER_SRC,
            'atualizarMemoriaUsuario(userId, interacao, tenantId = null) {',
            'atualizarPreferenciasUsuario(memoria, interacao) {'
        );

        const gaiSandbox = {
            crypto,
            URL, Date, Math, JSON, String, Number, Boolean, Array, Object, Error, RegExp, Set, Map, Promise,
            process: {
                env: {
                    FEATURE_V17_BRAIN: 'false',
                    FEATURE_V13_BLINDADO: 'false',
                    FEATURE_V15_KNOWLEDGE_ENFORCER: 'false',
                    FEATURE_V14_SELF_OPTIMIZING: 'false',
                    FEATURE_UNIVERSAL_PROMPT: 'false',
                    FEATURE_AUTO_INSTRUCTIONS: 'false',
                    FEATURE_DECISION_ENGINE: 'false',
                    FEATURE_PRESETS: 'false',
                    FEATURE_SALES_LAYER: 'false',
                    ENABLE_V11_DISCOVERY: 'false',
                    ENABLE_V11_2_RAG: 'false'
                }
            },
            console: spyConsole,
            logger: spyLogger,
            NOT_FOUND_MSG: 'Informação não encontrada',
            sanitizeLogUrl,
            sanitizeLogUrlsInText,
            validatePublicHttpUrlSyntax,
            featureFlags: { isEnabled: (f) => f === 'FEATURE_PERSISTENT_MEMORY' || f === 'FEATURE_V11_3_FALLBACK' },
            db: {},
            persistentMemory: { update: jest.fn(async () => {}) },
            knowledgeBaseManager: null,
            getLeadSystem: () => ({ updateLeadJourneyStage: jest.fn(), findLeadByConversationId: () => null, updateLeadConversation: jest.fn() }),
            _v14ContextLayer: null,
            _v13RuleEngine: null, _v13ResponseBuilder: null, _v13ResponseValidator: null,
            _v13MultiCheckout: null, _v13Humanizer: null, _v13IntentClassifier: null,
            _v13PromptBlindado: null, _v13StateManager: null, _v13EnrichPageData: null,
            _v16DecisionEngine: null, _v162DecisionEngine: null,
            _v15ContextEnforcer: null, _v15KnowledgeEnforcer: null, _v14AdaptiveLayer: null,
            _v12ForceCheckout: null, _v12SafeCheckout: null, _v12SelfHealing: null,
            _v11DiscoverCheckout: null, _v11ResolveAction: null, _v11BuildLinksMap: null,
            _v11ConversationState: null, _v11GetLeadInfo: null, _v112CrawlDomain: null,
            _v113GetConfirmedCheckout: jest.fn(async () => 'https://pay:PassDb@conf.exemplo/ck?token=DB_CK_TOK#dbfrag'),
            _v113SaveCheckoutLink: jest.fn(async () => true),
            _v135ResolveLink: null, _v132SelectCheckout: null, _v17Orchestrator: null,
            _linkAuthority: null, _ctaAuthority: null, _decisionCore: null,
            _selectPreset: null, _decideStrategy: null, _decideStrategyV2: null, _applySalesLayer: null,
            _autoInstructionsGenerator: null,
            safeTruncate: (s, n) => String(s || '').slice(0, n),
            shouldActivateSalesMode: () => true,
            callGroq: async () => '',
            callOpenRouter: async () => '',
            callOpenAI: async () => '',
            limparEValidarLinksResposta: (r) => r,
            analisarEngajamento: () => 1,
            generateLocalResponse: () => 'Confira em https://pay:PassLoc@local.exemplo/pay?token=LOC_TOK_77#locfrag',
            llmOptimizer: {
                responseCache: { findSimilar: () => null },
                cacheResponse: jest.fn()
            },
            journeyAnalyzer: {
                analyzeJourneyStage: () => 'consideracao',
                shouldMentionBonus: () => false,
                getRandomSynonym: () => 'excelente'
            },
            superInteligenciaGlobal: {
                memoriaConversacional: new Map(),
                analisarEstadoEmocional: () => ({ emocaoPrimaria: 'neutro', intencoesMultiplas: [], sarcasmo: false, urgencia: false }),
                atualizarMemoriaUsuario: null,
                atualizarPreferenciasUsuario: () => {},
                enriquecerPromptComInteligencia: () => '',
                aprenderDaInteracao: jest.fn()
            },
            require: (mod) => (mod === 'crypto' ? crypto : { detectIntent: () => 'info' }),
            __out: {}
        };
        vm.createContext(gaiSandbox);
        vm.runInContext(
            `${SERVER_LOG_HELPERS_SRC}\n` +
            `gaiHelperBind();\n` +
            `function gaiHelperBind() { superInteligenciaGlobal.atualizarMemoriaUsuario = function ${supMemSrc}; }\n` +
            `${gaiSrc}\n` +
            `__out.generateAIResponse = generateAIResponse; __out.atualizarMemoriaUsuario = superInteligenciaGlobal.atualizarMemoriaUsuario; __out.formatTenantLogRef = formatTenantLogRef;`,
            gaiSandbox
        );

        // Exercita atualizarMemoriaUsuario mesmo com userId parecido a API key (sem UUID)
        gaiSandbox.superInteligenciaGlobal.atualizarMemoriaUsuario(gaiApiKey, { mensagem: 'oi', emocao: 'neutro', intencoes: [] }, null);

        // Exercita generateAIResponse (fluxo principal + [V11.3-AUDIT] + [URL-DEBUG] + [LLM-OPT])
        await gaiSandbox.__out.generateAIResponse(
            `Quanto custa https://user:MsgPass@curso-aud02.exemplo/oferta?token=MSG_TOK_A#msgfrag chave ${inlineMsgKey}`,
            {
                url: 'https://user:PagePass@curso-aud02.exemplo/landing?session_id=PG_SESS#pgfrag',
                cleanText: 'Curso completo de programação com suporte.',
                salesMode: 'auto'
            },
            [],
            '',
            'lead-aud02',
            gaiApiKey,
            'bot-aud02',
            'tenant-gai-uuid',
            't:tenant-gai-uuid:lead:lead-aud02'
        );

        // Exercita handoff [V13-HARD-SUPPORT]
        await gaiSandbox.__out.generateAIResponse(
            'quero falar com humano https://wa.me/55119999?token=WA_MSG_TOK#wf',
            {
                url: 'https://curso-aud02.exemplo/',
                cleanText: 'Suporte humano.',
                whatsapp: 'https://wa:WaPass@wa.me/5511888888888?token=WA_HND_TOK_C#hndfrag',
                salesMode: 'auto'
            },
            [],
            '',
            null,
            gaiApiKey,
            'bot-aud02',
            'tenant-gai-uuid',
            't:tenant-gai-uuid:session:conv-aud02'
        );

        // Exercita rotas /api/chat-universal e /api/process-chat-inteligente reais
        const chatUnivSrc = sliceBetween(SERVER_SRC, 'app.post("/api/chat-universal", resolvePublicAssistantMiddleware(', 'function applyDecisionCoreSafe({');
        const chatIntSrc = sliceBetween(SERVER_SRC, 'app.post("/api/process-chat-inteligente",', 'app.post("/api/track-event"');

        const trackedTimersAud02 = new Set();
        const routeApp = express();
        routeApp.use(express.json());
        routeApp.use((req, _res, next) => {
            req.cliente = {
                id: req.path.includes('universal') ? 'tenant-cu-uuid' : 'tenant-pci-uuid',
                apiKey: req.path.includes('universal') ? cuApiKey : pciApiKey
            };
            next();
        });
        const noop = () => {};
        const routeSandbox = {
            app: routeApp,
            global: {},
            crypto,
            URL, Date, Math, JSON, String, Number, Boolean, Array, Object, Error, RegExp, Set, Map, Promise, AbortController,
            setTimeout: (fn, ms, ...args) => {
                const t = setTimeout(fn, ms, ...args);
                trackedTimersAud02.add(t);
                return t;
            },
            clearTimeout: (t) => {
                trackedTimersAud02.delete(t);
                clearTimeout(t);
            },
            process: { env: {}, nextTick: process.nextTick },
            console: spyConsole,
            logger: spyLogger,
            analytics: { chatRequests: 0, errors: 0, activeChats: new Set() },
            featureFlags: { isEnabled: () => false },
            billingMiddleware: null,
            extractionRateLimitMiddleware: (req, res, next) => (typeof next === 'function' ? next() : undefined),
            billingManager: { trackUsage: noop },
            require: () => ({}),
            validatePublicHttpUrlSyntax,
            sanitizeNetworkErrorMessage,
            sanitizeLogUrl,
            sanitizeLogUrlsInText,
            resolvePublicAssistantMiddleware: () => (req, _res, next) => {
                req.cliente = {
                    id: req.path.includes('universal') ? 'tenant-cu-uuid' : 'tenant-pci-uuid',
                    apiKey: req.path.includes('universal') ? cuApiKey : pciApiKey
                };
                next();
            },
            CacheManager: {},
            getCacheClient: () => null,
            ShortUrlGenerator: null,
            validateApiKey: null,
            schedulingManager: null,
            FEATURE_CONVERSION_OPTIMIZER: false,
            DatabaseHelpers: { getEffectiveSalesMode: async () => 'auto' },
            getCacheData: () => ({
                url: 'https://user:CachePass@loja-aud02.exemplo/prod?token=CACHE_TOK#cfrag',
                cleanText: 'Produto com checkout confirmado.',
                checkoutLink: 'https://pay:PayPass@checkout-aud02.exemplo/go?token=CK_ROUTE_TOK#rfrag',
                whatsappLink: 'https://wa.me/5511777777777?token=WA_ROUTE_TOK#wfrag',
                contatos: { whatsappLinks: [] }
            }),
            setCacheData: noop,
            extractPageData: jest.fn(async () => ({
                url: 'https://loja-aud02.exemplo/prod',
                cleanText: 'Produto extraído.',
                checkoutLink: 'https://pay:PayPass@checkout-aud02.exemplo/go?token=CK_ROUTE_TOK#rfrag',
                contatos: { whatsappLinks: [] }
            })),
            extractPageDataWithRetry: jest.fn(async () => ({
                url: 'https://loja-aud02.exemplo/prod',
                cleanText: 'Produto extraído.',
                checkoutLink: 'https://pay:PayPass@checkout-aud02.exemplo/go?token=CK_ROUTE_TOK#rfrag',
                contatos: { whatsappLinks: [] }
            })),
            resolveSafeChatUrlPolicy: ({ requestedUrl }) => ({ url: requestedUrl, trustedUrl: null, overrideBlocked: false }),
            prepareSanitizedChatPageData: (pd) => ({ ...(pd || {}) }),
            mergeChatExtractionResult: ({ extractionResult }) => ({ processedPageData: extractionResult, effectiveUrl: extractionResult?.url || '' }),
            getLeadSystem: () => ({ findLeadByConversationId: () => null, updateLeadConversation: noop, updateLeadJourneyStage: noop }),
            resolveIdentityKey: (t, l, c) => `t:${t || 'uuid-cu'}:session:${l || c || 'conv'}`,
            detectBuyIntent: () => true,
            commercialEvents: null,
            _v113GetConfirmedCheckout: async () => 'https://pay:DbCkPass@checkout-db.exemplo/pay?session_id=DB_SESS_55#dbf',
            db: {},
            _waCTAEnabled: false, _waCTAPromoter: null,
            FEATURE_CLOSING_SCRIPTS: false,
            hasValidCheckout: () => true,
            _v18ExtractionGuard: null, _v18GuardEnabled: false, _v18FallbackEnabled: false, _v18Guard: null,
            FEATURE_SMART_CTA: false, orchestrator: null, hasAnyUrl: () => true,
            _convIntentAuthority: null, _urlGuard: null, _v15EnforceContext: null,
            _v11ResolveAction: null, _v11BuildLinksMap: null, _v11ConversationState: null,
            _v12SaveFailure: noop, _v12SaveSuccess: noop, _v19Mode: false,
            _channelResolverEnabled: true,
            _channelResolver: { detectChannel: () => 'widget' },
            _chatFirstEnabled: false, _v21IntentFixEnabled: false,
            _leadCaptureResult: null, autoLearning: null, knowledgeBaseManager: null,
            superInteligencia: { analisarEmocao: () => ({ emocao: 'neutro', intensidade: 0.5, urgencia: false }), detectarAgendamento: () => null, selecionarPersonalidade: () => 'consultiva' },
            sistemaInteligencias: { capturarInteligencias: () => ({ sair: false, intencao_compra: true, contatoDireto: false }) },
            journeyAnalyzer: { analyzeJourneyStage: () => 'decisao' },
            generateAIResponse: async () => 'Finalize sua compra agora!',
            shouldOfferLeadForm: () => false, leadFormAlreadySubmitted: () => false,
            _recordV14Interaction: noop, updateDashboardStats: noop,
            decisionCore: { decide: () => ({ intent: 'buy' }) },
            enforceDecisionAuthority: ({ response }) => ({ text: response, overridden: false }),
            cleanBrokenEmojis: (s) => s,
            _v10SalesLayer: null, _decideStrategy: null, _decideStrategyV2: null,
            _v11SaveLeadInfo: null, _v11GetLeadInfo: null, _v113SaveCheckoutLink: null,
            _autoInstructionsGenerator: null,
            _linkAuthority: { resolveLink: () => ({ link: 'https://pay:AuthPass@auth-link.exemplo/pay?token=LINK_AUTH_TOK#la', source: 'checkout', reason: 'buy' }) },
            _ctaAuthority: { resolveCTA: () => ({ cta: { text: 'Comprar', url: 'https://pay:CtaPass@cta-link.exemplo/pay?token=CTA_AUTH_TOK#ca', type: 'checkout' }, source: 'cta_authority', reason: 'buy' }) },
            _v17Orchestrator: null, _v19Engine: null, _v17LinkResolver: null,
            _v13RuleEngine: null, _v13ResponseValidator: null, _v13ResponseBuilder: null,
            _v13MultiCheckout: null, _v13Humanizer: null, _v13IntentClassifier: null,
            _v13PromptBlindado: null, _v13StateManager: null, _v12StatePrompt: null,
            _v12SelfHealing: null, _v12ForceCheckout: null, _v12SafeCheckout: null,
            _v16DecisionEngine: null, _v15ContextEnforcer: null, _v15KnowledgeEnforcer: null,
            _v14AdaptiveLayer: null, _v14ContextLayer: null, _knowledgeAuthority: null,
            _buyerStageAuthority: null, _conversationalIntentAuthority: null,
            _extractionAuthority: { resolveExtraction: (a) => ({ pageData: a.pageData, confidence: 0.9, extractionMeta: { status: 'ok' } }) },
            _leadCaptureAuthority: null, _strategyAuthority: null,
            _checkoutAuthority: { resolveCheckout: () => ({ allowCheckout: true, checkoutUrl: 'https://pay:CkAuth@ck-auth.exemplo/pay?token=CK_AUTH_TOK#cka', source: 'authority', type: 'checkout', reason: 'buy' }) },
            _channelResolverSafe: null,
            _channelSafeRouting: { shouldApplyFix: () => true, enforcePageDataTruth: (pd) => pd, resolveFinalCTA: () => ({ cta: { text: 'Pagar', url: 'https://pay:V21Pass@v21.exemplo/pay?token=V21_TOK#v21' }, source: 'cta_priority_engine', reason: 'priority' }) },
            _v21ResolvedIntent: 'buy', _v21IntentOrigin: 'test',
            applyDecisionCoreSafe: ({ response }) => ({ response, overridden: false })
        };
        vm.createContext(routeSandbox);
        vm.runInContext(`${SERVER_LOG_HELPERS_SRC}\n${chatUnivSrc}\n${chatIntSrc}`, routeSandbox);

        try {
            const resCu = await request(routeApp)
                .post('/api/chat-universal')
                .send({
                    url: 'https://loja-aud02.exemplo/prod?token=CU_REQ_TOK#crf',
                    message: 'Quero comprar agora!',
                    conversationId: 'conv-cu-aud02'
                });
            if (resCu.status !== 200) {
                throw new Error(`chat-universal failed (${resCu.status}): ${JSON.stringify(resCu.body)} | logs: ${lines.slice(-5).join(' | ')}`);
            }

            // Exercita também PRE-KB-BUY [AUDIT-LLM-BYPASS] com link contendo segredo
            const resPciBuy = await request(routeApp)
                .post('/api/process-chat-inteligente')
                .send({
                    url: 'https://loja-aud02.exemplo/prod?token=PCI_REQ_TOK#prf',
                    message: 'quero comprar!',
                    conversationId: 'conv-pci-aud02'
                });
            if (resPciBuy.status !== 200) {
                throw new Error(`process-chat-inteligente buy failed (${resPciBuy.status}): ${JSON.stringify(resPciBuy.body)}`);
            }

            // Exercita fluxo pós-generateAIResponse em /api/process-chat-inteligente (V13.5-LINK, V13.4-CTA, V21, AUDIT-LLM-BYPASS-V20)
            const resPciLlm = await request(routeApp)
                .post('/api/process-chat-inteligente')
                .send({
                    url: 'https://loja-aud02.exemplo/prod?token=PCI_REQ_TOK#prf',
                    message: 'Me explique como funciona com url https://u:s@msg.exemplo/m?token=MSG_PCI_TOK#pmf',
                    conversationId: 'conv-pci-aud02-llm'
                });
            if (resPciLlm.status !== 200) {
                throw new Error(`process-chat-inteligente llm failed (${resPciLlm.status}): ${JSON.stringify(resPciLlm.body)}`);
            }
        } finally {
            for (const t of trackedTimersAud02) clearTimeout(t);
            trackedTimersAud02.clear();
        }

        const joined = lines.join('\n');

        // 1. Nenhuma credencial completa OU prefixo parcial (0,8 / 0,6 / 0,4) de API keys pode aparecer nos logs
        for (const secretKey of [gaiApiKey, cuApiKey, pciApiKey, inlineMsgKey]) {
            expect(joined).not.toContain(secretKey);
            expect(joined).not.toContain(secretKey.substring(0, 8));
            expect(joined).not.toContain(secretKey.substring(0, 6));
        }
        // Tenant ref aparece de forma segura (uuid: ou key_sha256:)
        expect(gaiSandbox.__out.formatTenantLogRef(cuApiKey, null)).toMatch(/^key_sha256:[0-9a-f]{12}$/);
        expect(joined).toContain('key_sha256:');
        expect(joined).toContain('uuid:tenant-gai-uuid');
        expect(joined).toContain('uuid:tenant-cu-uuid');
        expect(joined).toContain('uuid:tenant-pci-uuid');

        // 2. Nenhum segredo, token, senha, userinfo ou fragmento aparece nos logs
        const forbiddenSecrets = [
            'MSG_TOK_A', 'MsgPass', 'msgfrag',
            'PG_SESS', 'PagePass', 'pgfrag',
            'CK_TOK_B', 'CkPass', 'ckfrag',
            'DB_CK_TOK', 'PassDb', 'dbfrag',
            'LOC_TOK_77', 'PassLoc', 'locfrag',
            'WA_HND_TOK_C', 'WaPass', 'hndfrag',
            'WA_MSG_TOK',
            'CACHE_TOK', 'CachePass', 'cfrag',
            'CK_ROUTE_TOK', 'PayPass', 'rfrag',
            'WA_ROUTE_TOK', 'wfrag',
            'DB_SESS_55', 'DbCkPass',
            'LINK_AUTH_TOK', 'AuthPass',
            'CTA_AUTH_TOK', 'CtaPass',
            'CK_AUTH_TOK', 'CkAuth',
            'V21_TOK', 'V21Pass',
            'CU_REQ_TOK', 'PCI_REQ_TOK', 'MSG_PCI_TOK',
            '?token=', '?session_id='
        ];
        for (const forbidden of forbiddenSecrets) {
            expect(joined).not.toContain(forbidden);
        }

        // 3. Preserva utilidade operacional com origem + pathname sanitizados
        expect(joined).toContain('https://conf.exemplo/ck');
        expect(joined).toContain('https://local.exemplo/pay');
        expect(joined).toContain('https://checkout-aud02.exemplo/go');
        expect(joined).toContain('https://loja-aud02.exemplo/prod');
        expect(joined).toContain('https://msg.exemplo/m');
        expect(joined).toContain('https://wa.me/5511888888888');

        // 4. Helper sanitizeLogUrlsInText cobre URLs embutidas e chaves inline (formato padrão e genérico)
        expect(
            sanitizeLogUrlsInText('Visite https://u:s@sub.exemplo/p?token=SEC#frag com LMV7-AAAABBBBCCCC1111 e LMV7-AAAA-BBBB-1111 e lm_live_0123456789abcdef')
        ).toBe('Visite https://sub.exemplo/p com [REDACTED_KEY] e [REDACTED_KEY] e [REDACTED_KEY]');
    });

    test('AUD-03: safeFetchPublicUrl implementa cancelamento HTTP real via options.signal, destrói req/socket/res e remove listeners em todos os caminhos', async () => {
        // Caso 1: Signal já abortado antes de iniciar -> 0 conexões criadas e aborted=true (nunca ok vazio)
        const preAbortedCtrl = new AbortController();
        preAbortedCtrl.abort(new Error('ABORTED_BEFORE_START'));
        const zeroTransport = createMockHttpTransport(() => ({ status: 200, body: 'ok' }));

        const preAbortRes = await safeFetchPublicUrl('https://loja.exemplo/produto', {
            signal: preAbortedCtrl.signal,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: zeroTransport
        });
        expect(preAbortRes.ok).toBe(false);
        expect(preAbortRes.blocked).toBe(false);
        expect(preAbortRes.aborted).toBe(true);
        expect(preAbortRes.abortFallbacks).toBe(true);
        expect(preAbortRes.code).toBe('ERR_ABORTED');
        expect(zeroTransport.observedHops).toHaveLength(0);

        // Spy para auditar addEventListener / removeEventListener em signal
        function wrapSignalWithListenerSpy(realSignal) {
            let activeListeners = 0;
            let added = 0;
            let removed = 0;
            return {
                get aborted() { return realSignal.aborted; },
                get reason() { return realSignal.reason; },
                addEventListener(type, fn, opts) {
                    added++;
                    activeListeners++;
                    realSignal.addEventListener(type, fn, opts);
                },
                removeEventListener(type, fn) {
                    removed++;
                    if (activeListeners > 0) activeListeners--;
                    realSignal.removeEventListener(type, fn);
                },
                stats: () => ({ added, removed, activeListeners })
            };
        }

        // Caso 2: Abort em voo após cabeçalhos/socket ativos destrói res, req e socket e limpa listener
        const inflightCtrl = new AbortController();
        const inflightSignalSpy = wrapSignalWithListenerSpy(inflightCtrl.signal);
        const destroySpies = { reqDestroy: 0, socketDestroy: 0, resDestroy: 0 };

        const stalledHttpsModule = {
            request(_reqOptions, onResponse) {
                const req = new EventEmitter();
                const socket = new EventEmitter();
                socket.remoteAddress = '93.184.216.34';
                socket.destroy = jest.fn(() => {
                    destroySpies.socketDestroy++;
                    socket.destroyed = true;
                });
                const res = new EventEmitter();
                res.statusCode = 200;
                res.headers = { 'content-type': 'text/html' };
                res.socket = socket;
                res.resume = jest.fn();
                res.destroy = jest.fn(() => {
                    destroySpies.resDestroy++;
                    res.destroyed = true;
                });
                req.destroyed = false;
                req.destroy = jest.fn((err) => {
                    destroySpies.reqDestroy++;
                    req.destroyed = true;
                    if (err) process.nextTick(() => req.emit('error', err));
                });
                req.end = () => {
                    req.emit('socket', socket);
                    socket.emit('connect');
                    onResponse(res);
                    // Stream travado -> dispara abort durante transferência em andamento
                    process.nextTick(() => {
                        inflightCtrl.abort(new Error('ETIMEDOUT_CASCADE'));
                    });
                };
                return req;
            }
        };

        const inflightRes = await safeFetchPublicUrl('https://loja.exemplo/lenta', {
            signal: inflightSignalSpy,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: stalledHttpsModule,
            timeout: 5000
        });

        expect(inflightRes.ok).toBe(false);
        expect(inflightRes.blocked).toBe(false);
        expect(inflightRes.aborted).toBe(true);
        expect(inflightRes.abortFallbacks).toBe(true);
        expect(destroySpies.reqDestroy).toBeGreaterThanOrEqual(1);
        expect(destroySpies.socketDestroy).toBeGreaterThanOrEqual(1);
        expect(destroySpies.resDestroy).toBeGreaterThanOrEqual(1);
        expect(inflightSignalSpy.stats().removed).toBe(inflightSignalSpy.stats().added);
        expect(inflightSignalSpy.stats().activeListeners).toBe(0);

        // Caso 3: Limpeza de listeners garantida em sucesso (com redirect 302->200), erro de rede e timeout
        const okCtrl = new AbortController();
        const okSpy = wrapSignalWithListenerSpy(okCtrl.signal);
        const redirectTransport = createMockHttpTransport((hop) => {
            if (hop.path === '/start') {
                return { status: 302, headers: { location: 'https://loja.exemplo/final' } };
            }
            return { status: 200, headers: { 'content-type': 'text/html' }, body: '<html>OK</html>' };
        });
        const redirOut = await safeFetchPublicUrl('https://loja.exemplo/start', {
            signal: okSpy,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: redirectTransport
        });
        expect(redirOut.ok).toBe(true);
        expect(okSpy.stats().added).toBe(2);
        expect(okSpy.stats().removed).toBe(2);
        expect(okSpy.stats().activeListeners).toBe(0);

        const errCtrl = new AbortController();
        const errSpy = wrapSignalWithListenerSpy(errCtrl.signal);
        const errTransport = createMockHttpTransport(() => ({ error: new Error('ECONNRESET') }));
        const errOut = await safeFetchPublicUrl('https://loja.exemplo/err', {
            signal: errSpy,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: errTransport
        });
        expect(errOut.ok).toBe(false);
        expect(errOut.aborted).not.toBe(true);
        expect(errSpy.stats().removed).toBe(errSpy.stats().added);

        const toCtrl = new AbortController();
        const toSpy = wrapSignalWithListenerSpy(toCtrl.signal);
        const toTransport = createMockHttpTransport(() => ({ emitTimeout: true }));
        const toOut = await safeFetchPublicUrl('https://loja.exemplo/to', {
            signal: toSpy,
            dnsLookup: makePublicDnsLookup(),
            httpsModule: toTransport,
            timeout: 200
        });
        expect(toOut.ok).toBe(false);
        expect(toOut.code).toBe('ETIMEDOUT');
        expect(toSpy.stats().removed).toBe(toSpy.stats().added);
    });

    test('AUD-04: Cleanup de Puppeteer (extractWithPuppeteer e CONVERSION-SCAN-STANDALONE) e OCR descarta resultado tardio sem vazar handlers', async () => {
        const origFeaturePp = process.env.FEATURE_PUPPETEER;
        process.env.FEATURE_PUPPETEER = 'true';

        try {
            // 1. lib/puppeteer-extractor.js: extractWithPuppeteer pré-abortado não navega e falha como abort
            const closeSpyPre = jest.fn(async () => {});
            const gotoSpyPre = jest.fn(async () => {});
            puppeteerClient.isAvailable.mockReturnValue(true);
            puppeteerClient.getBrowser.mockResolvedValue({
                newPage: async () => ({
                    setRequestInterception: async () => {},
                    on: () => {},
                    setUserAgent: async () => {},
                    goto: gotoSpyPre,
                    evaluate: async () => '',
                    content: async () => '',
                    close: closeSpyPre
                })
            });

            const preAbortPp = new AbortController();
            preAbortPp.abort(Object.assign(new Error('ABORTED_PP'), { code: 'ETIMEDOUT', aborted: true }));
            await expect(
                extractWithPuppeteer('https://loja.exemplo/pp-pre', { signal: preAbortPp.signal })
            ).rejects.toMatchObject({ aborted: true });
            expect(gotoSpyPre).not.toHaveBeenCalled();

            // 2. lib/puppeteer-extractor.js: abort em voo durante goto fecha page imediatamente e remove listener
            const abortCtrlPp = new AbortController();
            const inflightPpSpy = (() => {
                let added = 0;
                let removed = 0;
                return {
                    get aborted() { return abortCtrlPp.signal.aborted; },
                    get reason() { return abortCtrlPp.signal.reason; },
                    addEventListener(t, f, o) { added++; abortCtrlPp.signal.addEventListener(t, f, o); },
                    removeEventListener(t, f) { removed++; abortCtrlPp.signal.removeEventListener(t, f); },
                    stats: () => ({ added, removed })
                };
            })();
            const closeSpyInflight = jest.fn(async () => {});
            let releaseGoto;
            puppeteerClient.getBrowser.mockResolvedValue({
                newPage: async () => ({
                    setRequestInterception: async () => {},
                    on: () => {},
                    setUserAgent: async () => {},
                    goto: () => new Promise((resolve) => {
                        releaseGoto = () => resolve();
                        setTimeout(() => abortCtrlPp.abort(Object.assign(new Error('ABORTED_DURING_GOTO'), { code: 'ETIMEDOUT', aborted: true })), 15);
                        setTimeout(resolve, 60);
                    }),
                    evaluate: async () => '',
                    content: async () => '<html><body>Tardio</body></html>',
                    close: closeSpyInflight
                })
            });

            await expect(
                extractWithPuppeteer('https://loja.exemplo/pp-inflight', {
                    signal: inflightPpSpy,
                    dnsLookup: makePublicDnsLookup()
                })
            ).rejects.toMatchObject({ aborted: true });
            if (releaseGoto) releaseGoto();
            expect(closeSpyInflight).toHaveBeenCalled();
            expect(inflightPpSpy.stats().removed).toBe(inflightPpSpy.stats().added);

            // 3. EnhancedContentExtractor._extractWithPuppeteer e _processOCR descartam resultado tardio sem unhandled rejection
            const enhancedCloseSpy = jest.fn(async () => {});
            const enhancedAbort = new AbortController();
            puppeteerClient.getBrowser.mockResolvedValue({
                newPage: async () => ({
                    setViewport: async () => {},
                    setUserAgent: async () => {},
                    setRequestInterception: async () => {},
                    on: () => {},
                    goto: async () => {
                        setTimeout(() => enhancedAbort.abort(new Error('ENH_TIMEOUT')), 10);
                    },
                    waitForTimeout: async () => {},
                    waitForFunction: async () => true,
                    evaluate: async () => {
                        await new Promise((r) => setTimeout(r, 40));
                        return { texts: ['Conteudo tardio'], bodyLength: 100 };
                    },
                    close: enhancedCloseSpy
                })
            });

            const slowOcrTransport = createMockHttpTransport(() => ({
                status: 200,
                headers: { 'content-type': 'image/png' },
                body: buildPngBuffer(64, 32)
            }));
            const lateOcrSpy = jest.fn(() => new Promise((resolve) => {
                setTimeout(() => resolve({ data: { text: 'TEXTO OCR TARDIO NAO USAR' } }), 80);
            }));

            const extractor = new EnhancedContentExtractor({
                enableDynamic: true,
                enableOCR: true,
                ocrTimeout: 500,
                dnsLookup: makePublicDnsLookup(),
                httpsModule: slowOcrTransport,
                tesseractRecognize: lateOcrSpy
            });

            await expect(
                extractor._extractWithPuppeteer('https://loja.exemplo/dyn', {
                    signal: enhancedAbort.signal,
                    dnsLookup: makePublicDnsLookup()
                })
            ).rejects.toMatchObject({ aborted: true, code: 'ETIMEDOUT' });
            expect(enhancedCloseSpy).toHaveBeenCalled();

            const ocrAbort = new AbortController();
            setTimeout(() => ocrAbort.abort(new Error('OCR_ABORTED')), 15);
            const ocrText = await extractor._processOCR('https://cdn.exemplo/slow.png', { signal: ocrAbort.signal });
            expect(ocrText).toBe('');
            await new Promise((r) => setTimeout(r, 95)); // garante que resolução tardia do Tesseract não gere UnhandledPromiseRejection

            // 4. server.js extractPageData / CONVERSION-SCAN-STANDALONE fecha página quando aborta durante scan leve
            const serverPpCloseSpy = jest.fn(async () => {});
            const serverScanAbort = new AbortController();
            const extractSrc = sliceBetween(SERVER_SRC, 'function buildBlockedExtractionResult(', '// ===== LLM Integration =====');
            const css2Sandbox = {
                Date, Math, JSON, String, Number, Boolean, Array, Object, Error, URL, Set, Map, Promise, AbortController,
                process: { env: { FEATURE_PUPPETEER: 'false' }, nextTick: process.nextTick },
                setTimeout, clearTimeout, console, cheerio,
                validatePublicHttpUrlSyntax, sanitizeNetworkErrorMessage, sanitizeLogUrl, sanitizeLogUrlsInText,
                safeFetchPublicUrl: jest.fn(async () => ({
                    ok: true,
                    status: 200,
                    finalUrl: 'https://loja-css2.exemplo/',
                    data: '<html><head><title>Loja</title></head><body><h1>Loja Teste</h1><p>Texto suficientemente longo para evitar puppeteer legado e testar somente o CONVERSION-SCAN-STANDALONE.</p><p>Outro paragrafo detalhado sobre o produto com informacoes legitimas para leitura.</p><p>Terceiro paragrafo completo para passar do limite minimo de caracteres limpos desta pagina.</p></body></html>'
                })),
                analytics: { failedExtractions: 0, successfulExtractions: 0 },
                logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
                featureFlags: { isEnabled: (f) => f === 'FEATURE_USE_ENHANCED_EXTRACTOR' },
                getCacheData: () => null,
                setCacheData: jest.fn(),
                extractCleanTextFromHTML: (h) => cheerio.load(h)('body').text().trim(),
                safeTruncate: (s, n) => String(s || '').slice(0, n),
                extractBonuses: () => [],
                extractPrices: () => [],
                sistemaContatosAprimorado: { extrairContatosAprimorado: () => ({ telefone: [], whatsapp: [], email: [], site: [], endereco: [] }) },
                uniqueLines: (s) => s,
                _puppeteerExtractor: { isAvailable: () => false, enrichWithPuppeteerFallback: jest.fn(async (_u, pd) => pd) },
                enhancedExtractor: null,
                _concurrencyLimiter: null,
                _isMemoryCritical: () => false,
                _getMemoryUsage: () => ({ rss: 64 }),
                _markPuppeteerUsed: jest.fn(),
                _deepContextExplorer: null,
                require: (mod) => {
                    if (mod === './lib/puppeteer-client') {
                        return {
                            isAvailable: () => true,
                            getBrowser: async () => ({
                                newPage: async () => ({
                                    setUserAgent: async () => {},
                                    setRequestInterception: async () => {},
                                    on: () => {},
                                    goto: () => new Promise((resolve) => {
                                        setTimeout(() => serverScanAbort.abort(new Error('SCAN_ABORTED')), 15);
                                        setTimeout(resolve, 60);
                                    }),
                                    evaluate: async () => ({ checkoutCandidates: [], whatsappCandidates: [], scanned: 0 }),
                                    close: serverPpCloseSpy
                                })
                            })
                        };
                    }
                    if (mod === './lib/puppeteer-ssrf-interceptor') {
                        return require('../../../lib/puppeteer-ssrf-interceptor');
                    }
                    if (mod === './lib/extraction-rate-limiter') {
                        return require('../../../lib/extraction-rate-limiter');
                    }
                    return {};
                },
                __out: {}
            };
            vm.createContext(css2Sandbox);
            vm.runInContext(`${extractSrc}\n__out.extractPageData = extractPageData;`, css2Sandbox);

            await css2Sandbox.__out.extractPageData('https://loja-css2.exemplo/', {
                signal: serverScanAbort.signal
            });
            expect(serverPpCloseSpy).toHaveBeenCalled();
            expect(css2Sandbox.setCacheData).not.toHaveBeenCalled();
        } finally {
            puppeteerClient.isAvailable.mockReturnValue(false);
            puppeteerClient.getBrowser.mockResolvedValue(null);
            if (origFeaturePp === undefined) delete process.env.FEATURE_PUPPETEER;
            else process.env.FEATURE_PUPPETEER = origFeaturePp;
        }
    });
});
