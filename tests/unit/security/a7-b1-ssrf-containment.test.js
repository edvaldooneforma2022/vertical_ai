'use strict';

/**
 * Testes Unitários e de Integração Isolados — A7-B1 (Contenção SSRF)
 *
 * Cobre:
 * 1. lib/utils/ssrf-guard.js: protocolos, credenciais, localhost/local, IPv4/IPv6/mapped CIDRs,
 *    política de portas, resolução DNS (privado, misto, falha), rebinding/socket peer IP e redirects.
 * 2. extractPageData() e extractPageDataWithRetry() reais de server.js: fail-closed antes de cache,
 *    Puppeteer, SistemaExtracaoApurado, DeepContextExplorer e PuppeteerFallback.
 * 3. Entradas reais de server.js (GET /chat.html, GET /chatbot, POST /api/chat-universal,
 *    POST /api/process-chat-inteligente, POST /api/extract): bloqueio de override de URL comercial,
 *    preservação de fluxos legítimos (wlId/widget/público) e isolamento entre tenants/assistentes.
 *
 * REGRAS:
 * - Zero acesso a data/linkmagico.db* ou PostgreSQL (USE_POSTGRES=false, DATABASE_URL="").
 * - Zero chamadas reais à internet ou a IPs internos reais (apenas streams/DNS mockados em memória).
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const zlib = require('zlib');
const { EventEmitter } = require('events');
const express = require('express');
const request = require('supertest');
const cheerio = require('cheerio');

const {
    validatePublicHttpUrlSyntax,
    resolveAndVerifyPublicUrl,
    safeFetchPublicUrl,
    isPrivateOrReservedIp,
    sanitizeNetworkErrorMessage,
    resolveSafeChatUrlPolicy,
    prepareSanitizedChatPageData,
    mergeChatExtractionResult
} = require('../../../lib/utils/ssrf-guard');

const {
    issuePublicChatToken,
    resolvePublicAssistantContext,
    createPublicAssistantMiddleware
} = require('../../../lib/public-assistant-context');

const { resolvePublicAssistantMiddleware: realResolvePublicAssistantMiddleware } = require('../../../lib/assistant-config-handler');

const SERVER_PATH = path.resolve(__dirname, '../../../server.js');
const SERVER_SRC = fs.readFileSync(SERVER_PATH, 'utf8');

function sliceBetween(src, startMarker, endMarker) {
    const startIdx = src.indexOf(startMarker);
    if (startIdx === -1) {
        throw new Error(`Marcador inicial não encontrado em server.js: ${startMarker}`);
    }
    if (!endMarker) {
        return src.slice(startIdx);
    }
    const endIdx = src.indexOf(endMarker, startIdx + startMarker.length);
    if (endIdx === -1) {
        throw new Error(`Marcador final não encontrado em server.js: ${endMarker}`);
    }
    return src.slice(startIdx, endIdx);
}

/**
 * Cria transporte http/https em memória (sem socket real de rede).
 * Invoca options.lookup exatamente como Node http/https, dispara eventos
 * 'socket', 'lookup', 'connect' e entrega respostas/redirects controlados.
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
                const deliverHop = (resolvedAddress, resolvedFamily, socketOverride = {}) => {
                    const socket = new EventEmitter();
                    socket.connecting = true;
                    socket.remoteAddress = socketOverride.remoteAddress || resolvedAddress;
                    socket.destroy = () => {
                        socket.destroyed = true;
                    };

                    req.emit('socket', socket);
                    if (destroyed) return;

                    socket.emit('lookup', null, resolvedAddress, resolvedFamily || 4, reqOptions.hostname);
                    if (destroyed) return;

                    socket.connecting = false;
                    socket.remoteAddress = socketOverride.connectRemoteAddress || resolvedAddress;
                    socket.emit('connect');
                    if (destroyed) return;

                    const fullUrl = `${reqOptions.protocol}//${reqOptions.hostname}${reqOptions.port ? ':' + reqOptions.port : ''}${reqOptions.path}`;
                    observedHops.push({
                        url: fullUrl,
                        hostname: reqOptions.hostname,
                        resolvedAddress,
                        port: reqOptions.port,
                        servername: reqOptions.servername,
                        socketRemoteAddress: socket.remoteAddress
                    });

                    const spec = responder(reqOptions, { resolvedAddress, socket });
                    if (spec && spec.hang) {
                        if (spec.emitSocketTimeout) {
                            process.nextTick(() => {
                                if (!destroyed) req.emit('timeout');
                            });
                        }
                        return;
                    }
                    if (spec && spec.error) {
                        return process.nextTick(() => req.emit('error', spec.error));
                    }

                    const res = new EventEmitter();
                    res.statusCode = spec.statusCode || 200;
                    res.headers = spec.headers || {};
                    res.socket = socket;
                    res.resume = () => {};
                    res.destroy = () => { res.destroyed = true; };

                    onResponse(res);
                    if (destroyed) return;

                    process.nextTick(() => {
                        if (destroyed || res.destroyed) return;
                        if (spec.chunks) {
                            for (const c of spec.chunks) {
                                if (destroyed || res.destroyed) return;
                                res.emit('data', Buffer.from(c));
                            }
                        } else if (spec.body !== undefined) {
                            res.emit('data', Buffer.from(String(spec.body)));
                        }
                        if (!destroyed && !res.destroyed) {
                            res.emit('end');
                        }
                    });
                };

                const hopHint = responder(reqOptions, { preLookup: true }) || {};
                if (typeof lookupFn === 'function') {
                    lookupFn(reqOptions.hostname, {}, (err, address, family) => {
                        if (err) {
                            return process.nextTick(() => req.emit('error', err));
                        }
                        if (!destroyed) {
                            deliverHop(address, family, hopHint);
                        }
                    });
                } else {
                    deliverHop(hopHint.resolvedAddress || '93.184.216.34', 4, hopHint);
                }
            };

            return req;
        }
    };
}

describe('A7-B1 Parte 1 — lib/utils/ssrf-guard (Validação, DNS Pinning, Rebinding e Redirects)', () => {
    test('1. URL pública HTTPS e HTTP válida é permitida', async () => {
        const dnsLookup = jest.fn(async (host) => [{ address: '93.184.216.34', family: 4 }]);
        const transport = createMockHttpTransport(() => ({
            statusCode: 200,
            headers: { 'content-type': 'text/html' },
            body: '<html><title>Loja Oficial</title><body><p>Oferta valida</p></body></html>'
        }));

        const resHttps = await safeFetchPublicUrl('https://loja.exemplo.com/produto?ref=1', {
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });
        expect(resHttps.ok).toBe(true);
        expect(resHttps.blocked).toBe(false);
        expect(resHttps.status).toBe(200);
        expect(resHttps.finalUrl).toBe('https://loja.exemplo.com/produto?ref=1');
        expect(resHttps.pinnedAddress).toBe('93.184.216.34');

        const resHttp = await safeFetchPublicUrl('http://loja.exemplo.com/pagina', {
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });
        expect(resHttp.ok).toBe(true);
        expect(resHttp.status).toBe(200);
    });

    test('2. Protocolos não permitidos são rejeitados antes de qualquer rede', async () => {
        const dnsLookup = jest.fn();
        const disallowed = [
            'file:///etc/passwd',
            'ftp://ftp.exemplo.com/arquivo',
            'gopher://127.0.0.1:6379/_INFO',
            'javascript:alert(1)',
            'data:text/html,<script>alert(1)</script>',
            'ws://exemplo.com/socket'
        ];

        for (const badUrl of disallowed) {
            const v = validatePublicHttpUrlSyntax(badUrl);
            expect(v.valid).toBe(false);
            expect(v.blocked).toBe(true);
            const r = await safeFetchPublicUrl(badUrl, { dnsLookup });
            expect(r.ok).toBe(false);
            expect(r.blocked).toBe(true);
        }
        expect(dnsLookup).not.toHaveBeenCalled();
    });

    test('3. URLs com credenciais embutidas são rejeitadas', async () => {
        const dnsLookup = jest.fn();
        for (const credUrl of [
            'http://user:pass@exemplo.com/admin',
            'https://token@exemplo.com',
            'https://admin:@93.184.216.34/'
        ]) {
            const res = await safeFetchPublicUrl(credUrl, { dnsLookup });
            expect(res.ok).toBe(false);
            expect(res.blocked).toBe(true);
            expect(res.code).toBe('SSRF_EMBEDDED_CREDENTIALS');
        }
        expect(dnsLookup).not.toHaveBeenCalled();
    });

    test('4. localhost, subdomínios locais e hostnames single-label são rejeitados', async () => {
        const dnsLookup = jest.fn();
        for (const localUrl of [
            'http://localhost/admin',
            'https://api.localhost/status',
            'http://servico.local/health',
            'http://metadata.google.internal/computeMetadata/v1/',
            'http://redis/keys',
            'http://postgres/db',
            'http://host.docker.internal/secret',
            'http://kubernetes.default.svc/'
        ]) {
            const res = await safeFetchPublicUrl(localUrl, { dnsLookup });
            expect(res.ok).toBe(false);
            expect(res.blocked).toBe(true);
        }
        expect(dnsLookup).not.toHaveBeenCalled();
    });

    test('5. IPv4 privado, loopback, link-local, CGNAT, multicast e metadata são rejeitados', async () => {
        const blockedIps = [
            'http://127.0.0.1/',
            'http://127.255.0.1/',
            'http://10.0.0.1/',
            'http://172.16.0.1/',
            'http://172.31.255.254/',
            'http://192.168.1.10/',
            'http://169.254.169.254/latest/meta-data/',
            'http://100.64.0.1/',
            'http://0.0.0.0/',
            'http://224.0.0.1/'
        ];

        for (const ipUrl of blockedIps) {
            const res = await safeFetchPublicUrl(ipUrl);
            expect(res.ok).toBe(false);
            expect(res.blocked).toBe(true);
        }
        expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);
    });

    test('5b. Endereços IPv4 ofuscados (decimal, octal, hex, forma curta e colchetes/barras invertidas) são bloqueados', async () => {
        const obfuscatedVectors = [
            'http://2130706433/',
            'http://0x7f000001/',
            'http://0177.0.0.1/',
            'http://127.1/',
            'http://2852039166/latest/meta-data/', // 169.254.169.254 em decimal
            'http://exemplo.com\\@127.0.0.1/'
        ];

        for (const vec of obfuscatedVectors) {
            const res = await safeFetchPublicUrl(vec);
            expect(res.ok).toBe(false);
            expect(res.blocked).toBe(true);
        }
    });

    test('6. IPv6 loopback, ULA e link-local são rejeitados', async () => {
        for (const v6Url of [
            'http://[::1]/',
            'http://[fc00::1]/',
            'http://[fd00:ec2::254]/',
            'http://[fe80::1]/',
            'http://[::]/',
            'http://[ff02::1]/'
        ]) {
            const res = await safeFetchPublicUrl(v6Url);
            expect(res.ok).toBe(false);
            expect(res.blocked).toBe(true);
        }
        expect(isPrivateOrReservedIp('fe80::1%eth0')).toBe(true);
        expect(isPrivateOrReservedIp('2606:4700:4700::1111')).toBe(false);
    });

    test('7. IPv4-mapped IPv6, NAT64, 6to4 e IPv4-compatible perigosos são rejeitados', async () => {
        const mappedVectors = [
            'http://[::ffff:127.0.0.1]/',
            'http://[::ffff:7f00:1]/',
            'http://[::ffff:10.0.0.1]/',
            'http://[::ffff:169.254.169.254]/',
            'http://[::ffff:192.168.1.1]/',
            'http://[::127.0.0.1]/',
            'http://[64:ff9b::127.0.0.1]/',
            'http://[2002:7f00:0001::1]/'
        ];

        for (const vec of mappedVectors) {
            const res = await safeFetchPublicUrl(vec);
            expect(res.ok).toBe(false);
            expect(res.blocked).toBe(true);
        }
        // IPv4-mapped IPv6 público é aceito apenas para CIDR público
        expect(isPrivateOrReservedIp('::ffff:93.184.216.34')).toBe(false);
    });

    test('8. Bloqueia portas perigosas e não-padrão', async () => {
        const dnsLookup = jest.fn();
        for (const portUrl of [
            'http://exemplo.com:22/',
            'http://exemplo.com:25/',
            'http://exemplo.com:3306/',
            'http://exemplo.com:5432/',
            'http://exemplo.com:6379/',
            'http://exemplo.com:2375/',
            'http://exemplo.com:27017/',
            'http://exemplo.com:8080/',
            'https://exemplo.com:8443/',
            'http://exemplo.com:9200/'
        ]) {
            const res = await safeFetchPublicUrl(portUrl, { dnsLookup });
            expect(res.ok).toBe(false);
            expect(res.blocked).toBe(true);
        }
        expect(dnsLookup).not.toHaveBeenCalled();
    });

    test('9. Hostname resolvido via DNS mockado para IP privado é bloqueado antes do HTTP', async () => {
        const dnsLookup = jest.fn(async () => [{ address: '169.254.169.254', family: 4 }]);
        const transport = createMockHttpTransport(() => ({ statusCode: 200, body: 'secret' }));

        const res = await safeFetchPublicUrl('https://rebind-alvo.exemplo.com/latest', {
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });

        expect(res.ok).toBe(false);
        expect(res.blocked).toBe(true);
        expect(res.code).toBe('SSRF_DNS_PRIVATE_IP');
        expect(transport.observedHops).toHaveLength(0);
    });

    test('10. Hostname com múltiplos registros DNS contendo ao menos um IP privado é rejeitado (fail-closed)', async () => {
        const dnsLookup = jest.fn(async () => [
            { address: '93.184.216.34', family: 4 },
            { address: '10.0.0.12', family: 4 }
        ]);
        const transport = createMockHttpTransport(() => ({ statusCode: 200, body: 'ok' }));

        const res = await safeFetchPublicUrl('https://dual-dns.exemplo.com/', {
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });

        expect(res.ok).toBe(false);
        expect(res.blocked).toBe(true);
        expect(res.code).toBe('SSRF_DNS_PRIVATE_IP');
        expect(transport.observedHops).toHaveLength(0);
    });

    test('11. Falha de resolução DNS ou retorno vazio falha fechado', async () => {
        const failingDns = jest.fn(async () => {
            const err = new Error('getaddrinfo ENOTFOUND inexistente.exemplo');
            err.code = 'ENOTFOUND';
            throw err;
        });
        const emptyDns = jest.fn(async () => []);
        const transport = createMockHttpTransport(() => ({ statusCode: 200, body: 'ok' }));

        const r1 = await safeFetchPublicUrl('https://inexistente.exemplo/', {
            dnsLookup: failingDns,
            httpsModule: transport,
            httpModule: transport
        });
        expect(r1.ok).toBe(false);
        expect(r1.blocked).toBe(true);
        expect(r1.code).toBe('SSRF_DNS_RESOLUTION_FAILED');

        const r2 = await safeFetchPublicUrl('https://vazio.exemplo/', {
            dnsLookup: emptyDns,
            httpsModule: transport,
            httpModule: transport
        });
        expect(r2.ok).toBe(false);
        expect(r2.blocked).toBe(true);
        expect(r2.code).toBe('SSRF_DNS_EMPTY');
        expect(transport.observedHops).toHaveLength(0);
    });

    test('12. Redirect HTTP 302 de domínio público para IP privado / metadata / porta proibida é bloqueado antes do 2º hop', async () => {
        const dnsLookup = jest.fn(async (host) => {
            if (host === 'publico.exemplo.com') return [{ address: '93.184.216.34', family: 4 }];
            return [{ address: '127.0.0.1', family: 4 }];
        });

        const transport = createMockHttpTransport((reqOpts) => {
            if (reqOpts.hostname === 'publico.exemplo.com' && reqOpts.path === '/go-meta') {
                return {
                    statusCode: 302,
                    headers: { location: 'http://169.254.169.254/latest/meta-data/' }
                };
            }
            if (reqOpts.hostname === 'publico.exemplo.com' && reqOpts.path === '/go-loopback') {
                return {
                    statusCode: 301,
                    headers: { location: 'http://[::1]/internal' }
                };
            }
            return { statusCode: 200, body: 'should-never-reach' };
        });

        const metaRedirect = await safeFetchPublicUrl('https://publico.exemplo.com/go-meta', {
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });
        expect(metaRedirect.ok).toBe(false);
        expect(metaRedirect.blocked).toBe(true);
        expect(metaRedirect.redirectCount).toBe(1);
        expect(transport.observedHops).toHaveLength(1);
        expect(transport.observedHops[0].hostname).toBe('publico.exemplo.com');

        const loopbackRedirect = await safeFetchPublicUrl('https://publico.exemplo.com/go-loopback', {
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });
        expect(loopbackRedirect.ok).toBe(false);
        expect(loopbackRedirect.blocked).toBe(true);
        expect(loopbackRedirect.redirectCount).toBe(1);
        expect(transport.observedHops).toHaveLength(2);
        expect(transport.observedHops.every(h => h.hostname === 'publico.exemplo.com')).toBe(true);
    });

    test('13. Proteção contra DNS rebinding no socket (peer IP não-público aborta conexão)', async () => {
        const dnsLookup = jest.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
        const rebindTransport = createMockHttpTransport((_reqOpts, ctx) => {
            if (ctx.preLookup) {
                return { connectRemoteAddress: '127.0.0.1' };
            }
            return { statusCode: 200, body: 'internal secret' };
        });

        const res = await safeFetchPublicUrl('https://toctou.exemplo.com/', {
            dnsLookup,
            httpsModule: rebindTransport,
            httpModule: rebindTransport
        });

        expect(res.ok).toBe(false);
        expect(res.blocked).toBe(true);
        expect(res.code).toBe('SSRF_SOCKET_PRIVATE_IP');
        expect(rebindTransport.observedHops).toHaveLength(0);
    });

    test('14. Mensagens de erro de rede são sanitizadas sem vazar IPs/hostnames internos', () => {
        const msg = sanitizeNetworkErrorMessage({
            code: 'ECONNREFUSED',
            message: 'connect ECONNREFUSED 10.0.0.42:6379'
        });
        expect(msg).not.toContain('10.0.0.42');
        expect(msg).not.toContain('6379');
    });

    test('15. Transporte: excesso de redirects (ERR_TOO_MANY_REDIRECTS) interrompe com abortFallbacks=true', async () => {
        const dnsLookup = jest.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
        let step = 0;
        const transport = createMockHttpTransport(() => {
            step += 1;
            return {
                statusCode: 302,
                headers: { location: `https://loop.exemplo.com/r/${step}` }
            };
        });

        const res = await safeFetchPublicUrl('https://loop.exemplo.com/r/0', {
            maxRedirects: 3,
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });

        expect(res.ok).toBe(false);
        expect(res.blocked).toBe(false);
        expect(res.abortFallbacks).toBe(true);
        expect(res.code).toBe('ERR_TOO_MANY_REDIRECTS');
        expect(transport.observedHops).toHaveLength(4);
    });

    test('16. Transporte: redirect relativo encadeado para destino privado ou scheme-relative é validado e bloqueado antes do próximo hop', async () => {
        const dnsLookup = jest.fn(async (host) => {
            if (host === 'loja.exemplo.com') return [{ address: '93.184.216.34', family: 4 }];
            if (host === 'interno-rebind.exemplo.com') return [{ address: '10.0.0.5', family: 4 }];
            return [{ address: '127.0.0.1', family: 4 }];
        });

        const transport = createMockHttpTransport((reqOpts) => {
            if (reqOpts.path === '/start') {
                return { statusCode: 302, headers: { location: '/step-2' } };
            }
            if (reqOpts.path === '/step-2') {
                return { statusCode: 301, headers: { location: '//127.0.0.1/secret' } };
            }
            if (reqOpts.path === '/chain-dns') {
                return { statusCode: 302, headers: { location: './sub' } };
            }
            if (reqOpts.path === '/sub') {
                return { statusCode: 302, headers: { location: 'https://interno-rebind.exemplo.com/admin' } };
            }
            return { statusCode: 200, body: 'ok' };
        });

        const rRelScheme = await safeFetchPublicUrl('https://loja.exemplo.com/start', {
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });
        expect(rRelScheme.ok).toBe(false);
        expect(rRelScheme.blocked).toBe(true);
        expect(rRelScheme.redirectCount).toBe(2);
        expect(transport.observedHops.map(h => h.url)).toEqual([
            'https://loja.exemplo.com:443/start',
            'https://loja.exemplo.com:443/step-2'
        ]);

        const rChainDns = await safeFetchPublicUrl('https://loja.exemplo.com/chain-dns', {
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });
        expect(rChainDns.ok).toBe(false);
        expect(rChainDns.blocked).toBe(true);
        expect(rChainDns.code).toBe('SSRF_DNS_PRIVATE_IP');
        expect(transport.observedHops).toHaveLength(4);
        expect(transport.observedHops.every(h => h.hostname === 'loja.exemplo.com')).toBe(true);
    });

    test('17. Transporte: 302/301 sem Location válida é rejeitado como falha (nunca ok=true)', async () => {
        const dnsLookup = jest.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
        const transport = createMockHttpTransport((reqOpts) => {
            if (reqOpts.path === '/empty-loc') {
                return { statusCode: 302, headers: { location: '   ' } };
            }
            return { statusCode: 302, headers: {} };
        });

        const rNoLoc = await safeFetchPublicUrl('https://loja.exemplo.com/no-loc', {
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });
        expect(rNoLoc.ok).toBe(false);
        expect(rNoLoc.abortFallbacks).toBe(true);
        expect(rNoLoc.code).toBe('ERR_REDIRECT_WITHOUT_LOCATION');

        const rEmptyLoc = await safeFetchPublicUrl('https://loja.exemplo.com/empty-loc', {
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });
        expect(rEmptyLoc.ok).toBe(false);
        expect(rEmptyLoc.abortFallbacks).toBe(true);
        expect(rEmptyLoc.code).toBe('ERR_REDIRECT_WITHOUT_LOCATION');
    });

    test('18. Transporte: resposta acima de maxBytes (streaming, Content-Length e gzip bomb) interrompe com ERR_RESPONSE_TOO_LARGE', async () => {
        const dnsLookup = jest.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
        const transport = createMockHttpTransport((reqOpts) => {
            if (reqOpts.path === '/gzip-bomb') {
                const compressed = zlib.gzipSync(Buffer.from('X'.repeat(4000)));
                return {
                    statusCode: 200,
                    headers: { 'content-encoding': 'gzip' },
                    chunks: [compressed]
                };
            }
            if (reqOpts.path === '/content-length') {
                return {
                    statusCode: 200,
                    headers: { 'content-length': '50000' },
                    body: 'small'
                };
            }
            return {
                statusCode: 200,
                headers: {},
                chunks: ['A'.repeat(600), 'B'.repeat(600)]
            };
        });

        const rLarge = await safeFetchPublicUrl('https://loja.exemplo.com/huge', {
            maxBytes: 1000,
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });
        expect(rLarge.ok).toBe(false);
        expect(rLarge.abortFallbacks).toBe(true);
        expect(rLarge.code).toBe('ERR_RESPONSE_TOO_LARGE');

        const rContentLength = await safeFetchPublicUrl('https://loja.exemplo.com/content-length', {
            maxBytes: 1000,
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });
        expect(rContentLength.ok).toBe(false);
        expect(rContentLength.abortFallbacks).toBe(true);
        expect(rContentLength.code).toBe('ERR_RESPONSE_TOO_LARGE');

        const rGzipBomb = await safeFetchPublicUrl('https://loja.exemplo.com/gzip-bomb', {
            maxBytes: 1000,
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });
        expect(rGzipBomb.ok).toBe(false);
        expect(rGzipBomb.abortFallbacks).toBe(true);
        expect(rGzipBomb.code).toBe('ERR_RESPONSE_TOO_LARGE');
    });

    test('19. Transporte: timeout (deadline e idle socket) falha de forma controlada com ETIMEDOUT e abortFallbacks=true', async () => {
        const dnsLookup = jest.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
        const transport = createMockHttpTransport((reqOpts) => {
            if (reqOpts.path === '/idle-socket') {
                return { hang: true, emitSocketTimeout: true };
            }
            return { hang: true, emitSocketTimeout: false };
        });

        const rDeadlineTimeout = await safeFetchPublicUrl('https://lento.exemplo.com/deadline', {
            timeout: 25,
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });

        expect(rDeadlineTimeout.ok).toBe(false);
        expect(rDeadlineTimeout.blocked).toBe(false);
        expect(rDeadlineTimeout.abortFallbacks).toBe(true);
        expect(rDeadlineTimeout.code).toBe('ETIMEDOUT');

        const rSocketTimeout = await safeFetchPublicUrl('https://lento.exemplo.com/idle-socket', {
            timeout: 5000,
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });

        expect(rSocketTimeout.ok).toBe(false);
        expect(rSocketTimeout.blocked).toBe(false);
        expect(rSocketTimeout.abortFallbacks).toBe(true);
        expect(rSocketTimeout.code).toBe('ETIMEDOUT');
    });

    test('20. Transporte: HTTPS com IP literal público NÃO envia SNI servername, enquanto hostname envia SNI', async () => {
        const dnsLookup = jest.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
        const transport = createMockHttpTransport(() => ({
            statusCode: 200,
            body: '<html>ok</html>'
        }));

        const rIp4 = await safeFetchPublicUrl('https://93.184.216.34/', {
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });
        expect(rIp4.ok).toBe(true);
        expect(transport.observedHops[0].servername).toBeUndefined();

        const rIp6 = await safeFetchPublicUrl('https://[2606:4700:4700::1111]/', {
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });
        expect(rIp6.ok).toBe(true);
        expect(transport.observedHops[1].servername).toBeUndefined();

        const rHost = await safeFetchPublicUrl('https://loja.exemplo.com/', {
            dnsLookup,
            httpsModule: transport,
            httpModule: transport
        });
        expect(rHost.ok).toBe(true);
        expect(transport.observedHops[2].servername).toBe('loja.exemplo.com');
    });
});

describe('A7-B1 Parte 2 — extractPageData() e extractPageDataWithRetry() reais de server.js (Fail-Closed)', () => {
    function loadRealExtractorFromServer(overrides = {}) {
        const cacheStore = new Map();
        const activeTimers = new Set();
        const safeFetchSpy = overrides.safeFetchPublicUrl || jest.fn();
        const puppeteerGetBrowserSpy = jest.fn(async () => ({
            newPage: async () => ({ goto: jest.fn(), close: jest.fn() })
        }));
        const enhancedSpy = jest.fn(async () => ({ dynamicText: 'fallback-should-not-run' }));
        const enhancedApuradoSpy = jest.fn(async () => ({ cleanText: 'apurado-should-not-run' }));
        const deepContextSpy = jest.fn(async () => ({ pagesExplored: 1, confidenceScore: 100 }));
        const fallbackPuppeteerSpy = jest.fn(async () => ({ cleanText: 'pp-fallback-should-not-run' }));
        const loggerSpy = {
            info: jest.fn(),
            warn: jest.fn(),
            error: jest.fn()
        };

        const extractRetrySrc = sliceBetween(
            SERVER_SRC,
            'async function extractPageDataWithRetry(',
            'function buildBlockedExtractionResult('
        );
        const extractSrc = sliceBetween(
            SERVER_SRC,
            'function buildBlockedExtractionResult(',
            '// ===== LLM Integration ====='
        );

        const sandbox = {
            Date,
            Math,
            JSON,
            String,
            Number,
            Boolean,
            Array,
            Object,
            Error,
            URL,
            Set,
            Promise,
            process: { env: { FEATURE_PUPPETEER: 'true' }, nextTick: process.nextTick },
            setTimeout: (fn, ms) => {
                const t = setTimeout(fn, ms);
                activeTimers.add(t);
                return t;
            },
            clearTimeout: (t) => {
                activeTimers.delete(t);
                clearTimeout(t);
            },
            console,
            cheerio,
            validatePublicHttpUrlSyntax,
            safeFetchPublicUrl: safeFetchSpy,
            sanitizeNetworkErrorMessage,
            analytics: { failedExtractions: 0 },
            logger: loggerSpy,
            // Flags e extratores ATIVOS (não nulos) para provar que apenas o corte fail-closed os impede
            featureFlags: overrides.featureFlags || { isEnabled: () => true },
            getCacheData: (k) => cacheStore.get(k) || null,
            setCacheData: (k, v) => cacheStore.set(k, v),
            extractCleanTextFromHTML: (html) => cheerio.load(html)('body').text().trim(),
            safeTruncate: (s, n) => String(s || '').slice(0, n),
            extractBonuses: () => [],
            extractPrices: () => [],
            sistemaContatosAprimorado: { extrairContatosAprimorado: () => ({ telefone: [], whatsapp: [], email: [], site: [], endereco: [] }) },
            uniqueLines: (s) => s,
            _puppeteerExtractor: overrides._puppeteerExtractor || {
                isAvailable: () => true,
                enrichWithPuppeteerFallback: fallbackPuppeteerSpy
            },
            enhancedExtractor: overrides.enhancedExtractor || {
                extractComplete: enhancedSpy
            },
            _concurrencyLimiter: null,
            _isMemoryCritical: () => false,
            _getMemoryUsage: () => ({ rss: 64 }),
            _sistemaExtracaoApurado: { extrairDadosCompletos: enhancedApuradoSpy },
            _deepContextExplorer: { exploreDeepContext: deepContextSpy, mergeDeepContext: jest.fn() },
            enrichWithPuppeteerFallback: fallbackPuppeteerSpy,
            require: (mod) => {
                if (mod === './lib/puppeteer-client') {
                    return { isAvailable: () => true, getBrowser: puppeteerGetBrowserSpy };
                }
                return {};
            },
            __resultExports: {}
        };

        vm.createContext(sandbox);
        vm.runInContext(
            `${extractRetrySrc}\n${extractSrc}\n__resultExports.extractPageData = extractPageData;\n__resultExports.extractPageDataWithRetry = extractPageDataWithRetry;`,
            sandbox
        );

        return {
            extractPageData: sandbox.__resultExports.extractPageData,
            extractPageDataWithRetry: sandbox.__resultExports.extractPageDataWithRetry,
            cleanup: () => {
                for (const t of activeTimers) clearTimeout(t);
                activeTimers.clear();
            },
            cacheStore,
            safeFetchSpy,
            puppeteerGetBrowserSpy,
            enhancedSpy,
            enhancedApuradoSpy,
            deepContextSpy,
            fallbackPuppeteerSpy
        };
    }

    test('Bloqueio de sintaxe (IP privado, metadata, file:, credenciais) aborta com extratores ATIVOS (não-nulos) sem acionar cache ou fallback', async () => {
        const ctx = loadRealExtractorFromServer();

        for (const badTarget of [
            'http://127.0.0.1:8080/admin',
            'http://169.254.169.254/latest/meta-data/',
            'file:///etc/passwd',
            'http://user:pass@exemplo.com/',
            'http://[::ffff:10.0.0.1]/'
        ]) {
            const out = await ctx.extractPageData(badTarget);
            expect(out.blocked).toBe(true);
            expect(out.method).toBe('blocked');
            expect(out.url).toBe('');
            expect(out.contatos.site).toEqual([]);
        }

        expect(ctx.safeFetchSpy).not.toHaveBeenCalled();
        expect(ctx.puppeteerGetBrowserSpy).not.toHaveBeenCalled();
        expect(ctx.enhancedSpy).not.toHaveBeenCalled();
        expect(ctx.enhancedApuradoSpy).not.toHaveBeenCalled();
        expect(ctx.deepContextSpy).not.toHaveBeenCalled();
        expect(ctx.fallbackPuppeteerSpy).not.toHaveBeenCalled();
        expect(ctx.cacheStore.size).toBe(0);
    });

    test('Bloqueio após DNS/redirect privado aborta fail-closed mesmo com extratores secundários ATIVOS e sem cache', async () => {
        const ctx = loadRealExtractorFromServer({
            safeFetchPublicUrl: jest.fn(async () => ({
                ok: false,
                blocked: true,
                abortFallbacks: true,
                code: 'SSRF_DNS_PRIVATE_IP',
                error: 'Domínio resolve para endereço privado ou reservado'
            }))
        });

        const out = await ctx.extractPageData('https://armadilha.exemplo.com/oferta');
        expect(out.blocked).toBe(true);
        expect(out.method).toBe('blocked');
        expect(out.blockedCode).toBe('SSRF_DNS_PRIVATE_IP');
        expect(ctx.safeFetchSpy).toHaveBeenCalledTimes(1);
        expect(ctx.puppeteerGetBrowserSpy).not.toHaveBeenCalled();
        expect(ctx.enhancedSpy).not.toHaveBeenCalled();
        expect(ctx.enhancedApuradoSpy).not.toHaveBeenCalled();
        expect(ctx.deepContextSpy).not.toHaveBeenCalled();
        expect(ctx.fallbackPuppeteerSpy).not.toHaveBeenCalled();
        expect(ctx.cacheStore.size).toBe(0);
    });

    test('Anomalias de transporte (ERR_TOO_MANY_REDIRECTS, 302 sem Location, ERR_RESPONSE_TOO_LARGE, ETIMEDOUT) abortam sem fallbacks secundários e sem cache', async () => {
        for (const errSpec of [
            { code: 'ERR_TOO_MANY_REDIRECTS', error: 'Limite máximo de redirecionamentos excedido' },
            { code: 'ERR_REDIRECT_WITHOUT_LOCATION', error: 'Redirecionamento HTTP sem destino válido' },
            { code: 'ERR_RESPONSE_TOO_LARGE', error: 'Conteúdo da página excede o tamanho máximo permitido' },
            { code: 'ETIMEDOUT', error: 'Tempo limite excedido ao acessar a página informada' }
        ]) {
            const ctx = loadRealExtractorFromServer({
                safeFetchPublicUrl: jest.fn(async () => ({
                    ok: false,
                    blocked: false,
                    abortFallbacks: true,
                    code: errSpec.code,
                    error: errSpec.error
                }))
            });

            const out = await ctx.extractPageData('https://instavel.exemplo.com/oferta');
            expect(out.aborted).toBe(true);
            expect(out.errorCode).toBe(errSpec.code);
            expect(out.method).toBe('failed');
            expect(out.url).toBe('');
            expect(ctx.puppeteerGetBrowserSpy).not.toHaveBeenCalled();
            expect(ctx.enhancedSpy).not.toHaveBeenCalled();
            expect(ctx.enhancedApuradoSpy).not.toHaveBeenCalled();
            expect(ctx.deepContextSpy).not.toHaveBeenCalled();
            expect(ctx.fallbackPuppeteerSpy).not.toHaveBeenCalled();
            expect(ctx.cacheStore.size).toBe(0);
        }
    });

    test('extractPageDataWithRetry não repete tentativas quando URL é bloqueada por SSRF ou abortada por excesso de redirects', async () => {
        const safeFetchMock = jest.fn(async () => ({
            ok: false,
            blocked: true,
            code: 'SSRF_PRIVATE_OR_RESERVED_IP',
            error: 'URL bloqueada por política de segurança'
        }));
        const ctx = loadRealExtractorFromServer({ safeFetchPublicUrl: safeFetchMock });

        const out = await ctx.extractPageDataWithRetry('https://armadilha-redirect.exemplo.com/', 3);
        ctx.cleanup();
        expect(out.blocked).toBe(true);
        expect(safeFetchMock).toHaveBeenCalledTimes(1);

        const safeFetchTooMany = jest.fn(async () => ({
            ok: false,
            blocked: false,
            abortFallbacks: true,
            code: 'ERR_TOO_MANY_REDIRECTS',
            error: 'Limite máximo de redirecionamentos excedido'
        }));
        const ctx2 = loadRealExtractorFromServer({ safeFetchPublicUrl: safeFetchTooMany });
        const out2 = await ctx2.extractPageDataWithRetry('https://loop.exemplo.com/', 3);
        ctx2.cleanup();
        expect(out2.aborted).toBe(true);
        expect(safeFetchTooMany).toHaveBeenCalledTimes(1);
    });

    test('URL pública legítima extrai HTML via Cheerio normalmente e salva no cache', async () => {
        const ctx = loadRealExtractorFromServer({
            featureFlags: { isEnabled: () => false },
            _puppeteerExtractor: { isAvailable: () => false, enrichWithPuppeteerFallback: jest.fn() },
            enhancedExtractor: { extractComplete: jest.fn(async () => ({})) },
            safeFetchPublicUrl: jest.fn(async () => ({
                ok: true,
                blocked: false,
                status: 200,
                finalUrl: 'https://loja-a.exemplo/oferta',
                data: '<html><head><title>Curso Completo Pro</title><meta name="description" content="Aprenda do zero ao avancado com suporte completo e garantia total de 30 dias."></head><body><h1>Curso Completo Pro</h1><p>Conteudo completo para vendas online com suporte dedicado.</p></body></html>'
            }))
        });

        const out = await ctx.extractPageData('https://loja-a.exemplo/oferta');
        expect(out.blocked).toBeUndefined();
        expect(out.aborted).toBeUndefined();
        expect(out.method).toBe('axios-cheerio');
        expect(out.title).toContain('Curso Completo Pro');
        expect(ctx.cacheStore.has('https://loja-a.exemplo/oferta')).toBe(true);
    });
});

describe('A7-B1 Parte 3 — Entradas Públicas Reais de server.js (Contenção, ShortLink, Widget e Isolamento Multi-Tenant)', () => {
    const TENANT_A = '11111111-1111-4111-8111-111111111111';
    const TENANT_B = '22222222-2222-4222-8222-222222222222';
    const KEY_A = 'LMV7-TSTA-AAAA-0001';
    const KEY_B = 'LMV7-TSTB-BBBB-0002';
    const originalCacheKey = process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;

    beforeEach(() => {
        process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    });

    afterEach(() => {
        if (originalCacheKey === undefined) delete process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY;
        else process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = originalCacheKey;
    });

    function buildIsolatedPublicServerHarness(harnessOpts = {}) {
        const cacheEntries = new Map();
        const fakeCacheClient = {
            async get(k) { return cacheEntries.has(k) ? cacheEntries.get(k) : null; },
            async setEx(k, _ttl, v) { cacheEntries.set(k, v); return 'OK'; },
            async set(k, v) { cacheEntries.set(k, v); return 'OK'; },
            async del(k) { return cacheEntries.delete(k) ? 1 : 0; },
            async ttl(k) { return cacheEntries.has(k) ? 3600 : -2; }
        };
        const CacheManager = {
            get: (k) => fakeCacheClient.get(k),
            set: (k, v, ttl) => fakeCacheClient.setEx(k, ttl, v),
            del: (k) => fakeCacheClient.del(k)
        };

        const shortUrls = new Map([
            ['scA001', {
                short_code: 'scA001',
                robot_name: 'Consultora Alpha',
                sales_url: 'https://loja-alpha.exemplo/oferta',
                instructions: 'Atender cliente Alpha',
                api_key: KEY_A,
                tenant_uuid: TENANT_A,
                status: 'active'
            }],
            ['scDnsTrap', {
                short_code: 'scDnsTrap',
                robot_name: 'Consultora DNS Trap',
                sales_url: 'https://trap-dns.exemplo/oferta',
                instructions: 'Atendimento trap DNS',
                api_key: KEY_A,
                tenant_uuid: TENANT_A,
                status: 'active'
            }],
            ['scRedirTrap', {
                short_code: 'scRedirTrap',
                robot_name: 'Consultora Redirect Trap',
                sales_url: 'https://trap-redirect.exemplo/oferta',
                instructions: 'Atendimento trap redirect',
                api_key: KEY_A,
                tenant_uuid: TENANT_A,
                status: 'active'
            }],
            ['scANoUrl', {
                short_code: 'scANoUrl',
                robot_name: 'Consultora Sem URL',
                sales_url: '',
                instructions: 'Sem pagina externa',
                api_key: KEY_A,
                tenant_uuid: TENANT_A,
                status: 'active'
            }],
            ['scB001', {
                short_code: 'scB001',
                robot_name: 'Consultora Beta',
                sales_url: 'https://loja-beta.exemplo/oferta',
                instructions: 'Atender cliente Beta',
                api_key: KEY_B,
                tenant_uuid: TENANT_B,
                status: 'active'
            }]
        ]);

        const DatabaseHelpers = {
            getShortUrl: async (code) => shortUrls.get(code) || null,
            getEffectiveSalesMode: async () => 'auto'
        };

        const validateApiKey = async (key) => {
            if (key === KEY_A) {
                return { success: true, tenant: { id: TENANT_A, name: 'Alpha', plan: 'business', status: 'active', apiKey: KEY_A } };
            }
            if (key === KEY_B) {
                return { success: true, tenant: { id: TENANT_B, name: 'Beta', plan: 'business', status: 'active', apiKey: KEY_B } };
            }
            return { success: false, error: 'Invalid API key' };
        };

        const schedulingManager = {
            generatePublicHash: (key) => crypto.createHash('sha256').update(`sched_${key}`).digest('hex').slice(0, 16)
        };

        const extractCalls = [];
        const extractPageDataSpy = jest.fn(async (targetUrl) => {
            extractCalls.push(targetUrl);
            if (typeof harnessOpts.customExtract === 'function') {
                return harnessOpts.customExtract(targetUrl);
            }
            const syntax = validatePublicHttpUrlSyntax(targetUrl);
            if (!syntax.valid) {
                return {
                    url: '',
                    blocked: true,
                    blockedCode: syntax.code,
                    method: 'blocked',
                    error: syntax.error,
                    contatos: { site: [] }
                };
            }
            if (syntax.hostname === 'trap-dns.exemplo') {
                return {
                    title: '',
                    description: '',
                    summary: 'URL bloqueada por política de segurança',
                    cleanText: '',
                    url: '',
                    blocked: true,
                    blockedCode: 'SSRF_DNS_PRIVATE_IP',
                    method: 'blocked',
                    error: 'Domínio resolve para endereço privado ou reservado',
                    contatos: { telefone: [], whatsapp: [], email: [], site: [], endereco: [] }
                };
            }
            if (syntax.hostname === 'trap-redirect.exemplo') {
                return {
                    title: '',
                    description: '',
                    summary: 'URL bloqueada por política de segurança',
                    cleanText: '',
                    url: '',
                    blocked: true,
                    blockedCode: 'SSRF_PRIVATE_OR_RESERVED_IP',
                    method: 'blocked',
                    error: 'Endereço IP privado ou reservado não é permitido',
                    contatos: { telefone: [], whatsapp: [], email: [], site: [], endereco: [] }
                };
            }
            return {
                title: `Pagina de ${targetUrl}`,
                description: 'Descricao segura',
                cleanText: `Conteudo extraido de ${targetUrl}`,
                summary: `Resumo de ${targetUrl}`,
                url: syntax.normalizedUrl,
                method: 'axios-cheerio',
                contatos: { telefone: [], whatsapp: [], email: [], site: [syntax.normalizedUrl], endereco: [] }
            };
        });

        const extractionAuthoritySpy = jest.fn((args) => ({ pageData: args.pageData, confidence: 0.9, extractionMeta: { status: 'ok' } }));
        const v11DiscoverCheckoutSpy = jest.fn(async () => null);
        const v112CrawlDomainSpy = jest.fn(async () => []);
        const v112ClickDiscoverySpy = jest.fn(async () => null);
        const dbConfirmedCheckoutSpy = jest.fn(async () => null);
        const aiCalls = [];

        const generateAIResponseSpy = jest.fn(async (msg, pd, _hist, inst, _leadId, apiKey, robotName, tenantId) => {
            // Exercita os mesmos guards do generateAIResponse real contra crawling secundário em URLs bloqueadas
            const pdSnapshot = pd ? JSON.parse(JSON.stringify(pd)) : {};
            const canRunUrlModules = Boolean(
                pd && !pd.blocked && !pd.aborted && pd.url && validatePublicHttpUrlSyntax(String(pd.url)).valid
            );
            if (canRunUrlModules && harnessOpts.exerciseSecondarySpies) {
                await v11DiscoverCheckoutSpy(pd.url);
                await v112CrawlDomainSpy(pd.url, 5);
                await v112ClickDiscoverySpy(pd.url, {});
            }
            aiCalls.push({
                message: msg,
                pageDataUrl: pd?.url || null,
                pageDataSalesUrl: pd?.salesUrl || null,
                pageDataOriginalUrl: pd?._originalUrl || null,
                pageDataContatosSite: pd?.contatos?.site || [],
                pageDataContextUrl: pd?.context?.url || null,
                pageDataBlocked: Boolean(pd?.blocked),
                pageDataSnapshot: pdSnapshot,
                apiKey,
                robotName,
                tenantId
            });
            return `Resposta de ${robotName || 'IA'}`;
        });

        const app = express();
        app.use(express.json());

        // Emular sessão autenticada somente quando cabeçalho explícito de teste estiver presente
        app.use((req, _res, next) => {
            const sk = req.headers['x-test-session-key'];
            const st = req.headers['x-test-session-tenant'];
            if (sk) {
                req.session = { validatedApiKey: sk, user: { apiKey: sk, tenantId: st || TENANT_A } };
            }
            next();
        });

        const publicMiddleware = createPublicAssistantMiddleware({
            featureFlags: { isEnabled: () => true },
            CacheManager,
            getCacheClient: () => fakeCacheClient,
            DatabaseHelpers,
            ShortUrlGenerator: { isValidCode: (c) => /^[0-9A-Za-z]{4,16}$/.test(c) },
            validateApiKey,
            schedulingManager
        });

        app.use(async (req, res, next) => {
            if (req.path === '/chat.html' || req.path === '/chatbot') return next();
            if (req.path === '/api/process-chat-inteligente' || req.path === '/api/chat-universal') {
                if (req.headers['x-api-key']) {
                    const v = await validateApiKey(req.headers['x-api-key']);
                    if (!v.success) return res.status(401).json({ success: false, error: 'Unauthorized' });
                    req.cliente = { id: v.tenant.id, apiKey: v.tenant.apiKey };
                    return next();
                }
                if (req.path === '/api/chat-universal' && harnessOpts.useRealResolveMiddlewareOnChatUniversal) {
                    // Exercita exatamente resolvePublicAssistantMiddleware real no /api/chat-universal
                    return next();
                }
                return publicMiddleware(req, res, next);
            }
            if (req.path === '/api/extract') {
                const key = req.headers['x-api-key'];
                const v = await validateApiKey(key);
                if (!v.success) return res.status(401).json({ success: false, error: 'Unauthorized' });
                req.cliente = { id: v.tenant.id, apiKey: v.tenant.apiKey };
                return next();
            }
            return next();
        });

        const chatHtmlSrc = sliceBetween(SERVER_SRC, 'app.get("/chat.html", async (req, res) => {', '// ROTA CHATBOT COMPLETA');
        const chatbotSrc = sliceBetween(SERVER_SRC, 'app.get("/chatbot", async (req, res) => {', 'app.use("/public", express.static');
        const chatUnivSrc = sliceBetween(SERVER_SRC, 'app.post("/api/chat-universal", resolvePublicAssistantMiddleware(', 'function applyDecisionCoreSafe({');
        const chatIntSrc = sliceBetween(SERVER_SRC, 'app.post("/api/process-chat-inteligente",', 'app.post("/api/track-event"');
        const extractRouteSrc = sliceBetween(SERVER_SRC, 'app.post("/api/extract",', 'app.post("/api/assistant-diagnostic"');

        const dataCacheMap = new Map();
        const noop = () => {};
        const sandbox = {
            app,
            process,
            console,
            JSON,
            String,
            Number,
            Boolean,
            Array,
            Object,
            Error,
            Date,
            Math,
            Set,
            Map,
            URL,
            setTimeout: (fn) => 0,
            clearTimeout: noop,
            resolvePublicAssistantContext,
            resolvePublicAssistantMiddleware: harnessOpts.useRealResolveMiddlewareOnChatUniversal
                ? realResolvePublicAssistantMiddleware
                : (() => (_req, _res, next) => next()),
            issuePublicChatToken,
            CacheManager,
            getCacheClient: () => fakeCacheClient,
            DatabaseHelpers,
            ShortUrlGenerator: { isValidCode: (c) => /^[0-9A-Za-z]{4,16}$/.test(c) },
            validateApiKey,
            schedulingManager,
            whitelabelManager: { getConfig: async () => ({ success: true, isDefault: true }) },
            extractPageData: extractPageDataSpy,
            maskApiKey: (k) => (k ? `${k.slice(0, 6)}***` : ''),
            logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
            analytics: { chatRequests: 0, extractRequests: 0, errors: 0, activeChats: new Set(), responseTimes: [] },
            dataCache: dataCacheMap,
            billingMiddleware: null,
            extractionRateLimitMiddleware: (req, res, next) => (typeof next === 'function' ? next() : undefined),
            billingManager: { trackUsage: noop },
            featureFlags: { isEnabled: (name) => name === 'FEATURE_PUBLIC_ASSISTANT_CONTEXT' },
            cleanBrokenEmojis: (s) => s,
            resolveSafeChatUrlPolicy,
            prepareSanitizedChatPageData,
            mergeChatExtractionResult,
            validatePublicHttpUrlSyntax,
            sanitizeNetworkErrorMessage,
            getLeadSystem: () => ({
                findLeadByConversationId: () => null,
                updateLeadConversation: noop,
                updateLeadJourneyStage: noop
            }),
            resolveIdentityKey: (t, l, c) => `${t}:${l || c}`,
            detectBuyIntent: () => false,
            commercialEvents: null,
            _v113GetConfirmedCheckout: dbConfirmedCheckoutSpy,
            db: {},
            _waCTAEnabled: false,
            _waCTAPromoter: null,
            _v18ExtractionGuard: null,
            _v18GuardEnabled: false,
            _v18FallbackEnabled: false,
            _v18Guard: null,
            FEATURE_SMART_CTA: false,
            orchestrator: null,
            hasAnyUrl: () => false,
            _convIntentAuthority: null,
            _urlGuard: null,
            _v15EnforceContext: null,
            _v11ResolveAction: null,
            _v11BuildLinksMap: null,
            _v11ConversationState: null,
            _v12SaveFailure: noop,
            _v12SaveSuccess: noop,
            _v19Mode: false,
            _channelResolverEnabled: false,
            _channelResolver: null,
            _chatFirstEnabled: false,
            _v21IntentFixEnabled: false,
            _v21ResolvedIntent: 'info',
            _v21IntentOrigin: 'default',
            _leadCaptureResult: null,
            autoLearning: null,
            knowledgeBaseManager: null,
            superInteligencia: {
                analisarEmocao: () => ({ emocao: 'neutro', intensidade: 0.5, urgencia: false }),
                detectarAgendamento: () => null,
                selecionarPersonalidade: () => 'consultiva'
            },
            sistemaInteligencias: {
                capturarInteligencias: () => ({ sair: false, intencao_compra: false, contatoDireto: false })
            },
            journeyAnalyzer: {
                analyzeJourneyStage: () => 'descoberta'
            },
            generateAIResponse: generateAIResponseSpy,
            shouldOfferLeadForm: () => false,
            leadFormAlreadySubmitted: () => false,
            _recordV14Interaction: noop,
            updateDashboardStats: noop,
            decisionCore: { decide: () => ({ intent: 'info' }) },
            enforceDecisionAuthority: ({ response }) => ({ text: response, overridden: false }),
            _v10SalesLayer: null,
            _decideStrategy: null,
            _decideStrategyV2: null,
            _v11SaveLeadInfo: null,
            _v11GetLeadInfo: null,
            _v113SaveCheckoutLink: null,
            _autoInstructionsGenerator: null,
            _linkAuthority: null,
            _ctaAuthority: null,
            _v17Orchestrator: null,
            _v19Engine: null,
            _v17LinkResolver: null,
            _v13RuleEngine: null,
            _v13ResponseValidator: null,
            _v13ResponseBuilder: null,
            _v13MultiCheckout: null,
            _v13Humanizer: null,
            _v13IntentClassifier: null,
            _v13PromptBlindado: null,
            _v13StateManager: null,
            _v12StatePrompt: null,
            _v12SelfHealing: null,
            _v12ForceCheckout: null,
            _v12SafeCheckout: null,
            _v16DecisionEngine: null,
            _v15ContextEnforcer: null,
            _v15KnowledgeEnforcer: null,
            _v14AdaptiveLayer: null,
            _v14ContextLayer: null,
            _knowledgeAuthority: null,
            _buyerStageAuthority: null,
            _conversationalIntentAuthority: null,
            _extractionAuthority: { resolveExtraction: extractionAuthoritySpy },
            _leadCaptureAuthority: null,
            _strategyAuthority: null,
            _checkoutAuthority: null,
            _channelResolverSafe: null,
            _channelSafeRouting: null,
            require: () => ({}),
            generateFullChatbotHTML: (pageData, robotName, _inst, _unused, _wl, opts = {}) => {
                return JSON.stringify({
                    renderedRobot: robotName,
                    shortCode: opts.shortCode || '',
                    publicChatToken: opts.publicChatToken || '',
                    extractedUrl: pageData?.url || ''
                });
            }
        };

        vm.createContext(sandbox);
        vm.runInContext(
            `${chatHtmlSrc}\n${chatbotSrc}\n${chatUnivSrc}\n${chatIntSrc}\n${extractRouteSrc}`,
            sandbox
        );

        return {
            app,
            extractCalls,
            extractPageDataSpy,
            aiCalls,
            extractionAuthoritySpy,
            v11DiscoverCheckoutSpy,
            v112CrawlDomainSpy,
            v112ClickDiscoverySpy,
            dbConfirmedCheckoutSpy,
            CacheManager,
            fakeCacheClient
        };
    }

    test('Visitante anônimo em GET /chat.html?url= e GET /chatbot?url= NÃO dispara extração arbitrária', async () => {
        const h = buildIsolatedPublicServerHarness();

        await request(h.app).get('/chat.html?url=http://127.0.0.1:8080/admin').expect(200);
        await request(h.app).get('/chatbot?url=http://169.254.169.254/latest/meta-data/').expect(200);
        await request(h.app).get('/chatbot?url=https://atacante.exemplo/probe').expect(200);

        expect(h.extractPageDataSpy).not.toHaveBeenCalled();
    });

    test('Tentativa de visitante sobrescrever URL comercial via ?url= em /chat.html e /chatbot com wlId usa apenas ctx.salesUrl', async () => {
        const h = buildIsolatedPublicServerHarness();

        const resHtml = await request(h.app)
            .get('/chat.html?wlId=scA001&url=http://127.0.0.1:6379/keys')
            .expect(200);
        expect(JSON.parse(resHtml.text).extractedUrl).toBe('https://loja-alpha.exemplo/oferta');

        const resBot = await request(h.app)
            .get('/chatbot?wlId=scA001&url=http://169.254.169.254/latest/meta-data/')
            .expect(200);
        expect(JSON.parse(resBot.text).extractedUrl).toBe('https://loja-alpha.exemplo/oferta');

        expect(h.extractCalls).toEqual([
            'https://loja-alpha.exemplo/oferta',
            'https://loja-alpha.exemplo/oferta'
        ]);
    });

    test('POST /api/chat-universal e /api/process-chat-inteligente bloqueiam override por body.url e body.pageData.url', async () => {
        const h = buildIsolatedPublicServerHarness();

        await request(h.app)
            .post('/api/chat-universal')
            .send({
                shortCode: 'scA001',
                message: 'Quero saber o preco',
                url: 'http://127.0.0.1:9200/_cat',
                pageData: { url: 'http://169.254.169.254/latest/meta-data/', checkoutLink: 'https://pay.alpha.exemplo/ck' }
            })
            .expect(200);

        await request(h.app)
            .post('/api/process-chat-inteligente')
            .send({
                shortCode: 'scA001',
                message: 'Como funciona?',
                url: 'http://10.0.0.1/internal',
                pageData: {
                    cleanText: 'Texto manipulado pelo visitante',
                    url: 'http://127.0.0.1:5432/postgres'
                }
            })
            .expect(200);

        // Extração foi chamada APENAS no primeiro caso (sem cleanText), e EXCLUSIVAMENTE para salesUrl confiável
        expect(h.extractCalls).toEqual(['https://loja-alpha.exemplo/oferta']);
        expect(h.aiCalls).toHaveLength(2);
        expect(h.aiCalls[0].pageDataUrl).toBe('https://loja-alpha.exemplo/oferta');
        expect(h.aiCalls[1].pageDataUrl).toBe('https://loja-alpha.exemplo/oferta');
    });

    test('Visitante público em assistente sem salesUrl ou via publicChatToken adota fallback seguro sem buscar URL arbitrária', async () => {
        const h = buildIsolatedPublicServerHarness();

        // ShortCode sem sales_url cadastrado
        const rNoUrl = await request(h.app)
            .post('/api/process-chat-inteligente')
            .send({
                shortCode: 'scANoUrl',
                message: 'Ola!',
                url: 'https://evil-exfil.exemplo/ssrf',
                pageData: { url: 'http://127.0.0.1:8080/' }
            })
            .expect(200);
        expect(rNoUrl.body.success).toBe(true);

        // Sessão via publicChatToken (pct_) sem contexto de shortCode
        const issued = await issuePublicChatToken(
            { tenantId: TENANT_A, apiKey: KEY_A },
            { CacheManager: h.CacheManager, getCacheClient: () => h.fakeCacheClient }
        );
        expect(issued.issued).toBe(true);

        const rToken = await request(h.app)
            .post('/api/chat-universal')
            .send({
                publicChatToken: issued.token,
                message: 'Boa tarde',
                url: 'http://169.254.169.254/latest/meta-data/',
                pageData: { url: 'http://localhost:3000/' }
            })
            .expect(200);
        expect(rToken.body.success).toBe(true);

        expect(h.extractPageDataSpy).not.toHaveBeenCalled();
        expect(h.aiCalls[0].pageDataUrl).toBeNull();
        expect(h.aiCalls[1].pageDataUrl).toBeNull();
    });

    test('Isolamento multi-tenant preservado: assistente Alpha não lê nem mistura salesUrl do assistente Beta', async () => {
        const h = buildIsolatedPublicServerHarness();

        await request(h.app)
            .post('/api/chat-universal')
            .send({
                shortCode: 'scA001',
                message: 'Oferta Alpha',
                url: 'https://loja-beta.exemplo/oferta',
                pageData: { url: 'https://loja-beta.exemplo/oferta' }
            })
            .expect(200);

        await request(h.app)
            .post('/api/chat-universal')
            .send({
                shortCode: 'scB001',
                message: 'Oferta Beta',
                url: 'https://loja-alpha.exemplo/oferta'
            })
            .expect(200);

        expect(h.extractCalls).toEqual([
            'https://loja-alpha.exemplo/oferta',
            'https://loja-beta.exemplo/oferta'
        ]);
        expect(h.aiCalls[0].tenantId).toBe(TENANT_A);
        expect(h.aiCalls[0].pageDataUrl).toBe('https://loja-alpha.exemplo/oferta');
        expect(h.aiCalls[1].tenantId).toBe(TENANT_B);
        expect(h.aiCalls[1].pageDataUrl).toBe('https://loja-beta.exemplo/oferta');
    });

    test('POST /api/extract rejeita URLs SSRF com HTTP 400 e permite URL pública válida', async () => {
        const h = buildIsolatedPublicServerHarness();

        const rBlocked1 = await request(h.app)
            .post('/api/extract')
            .set('x-api-key', KEY_A)
            .send({ url: 'http://127.0.0.1:8080/internal' })
            .expect(400);
        expect(rBlocked1.body.success).toBe(false);
        expect(rBlocked1.body.blocked).toBe(true);

        const rBlocked2 = await request(h.app)
            .post('/api/extract')
            .set('x-api-key', KEY_A)
            .send({ url: 'file:///etc/passwd' })
            .expect(400);
        expect(rBlocked2.body.blocked).toBe(true);

        expect(h.extractPageDataSpy).not.toHaveBeenCalled();

        const rOk = await request(h.app)
            .post('/api/extract')
            .set('x-api-key', KEY_A)
            .send({ url: 'https://loja-alpha.exemplo/oferta' })
            .expect(200);
        expect(rOk.body.success).toBe(true);
        expect(rOk.body.data.url).toBe('https://loja-alpha.exemplo/oferta');
        expect(h.extractCalls).toEqual(['https://loja-alpha.exemplo/oferta']);
    });

    test('Preview autenticado por sessão no /chat.html pode visualizar URL pública válida, mas bloqueia URL privada', async () => {
        const h = buildIsolatedPublicServerHarness();

        await request(h.app)
            .get('/chat.html?url=http://127.0.0.1:6379/')
            .set('x-test-session-key', KEY_A)
            .expect(200);
        expect(h.extractPageDataSpy).not.toHaveBeenCalled();

        const resValid = await request(h.app)
            .get('/chat.html?url=https://loja-alpha.exemplo/preview')
            .set('x-test-session-key', KEY_A)
            .expect(200);
        expect(JSON.parse(resValid.text).extractedUrl).toBe('https://loja-alpha.exemplo/preview');
        expect(h.extractCalls).toEqual(['https://loja-alpha.exemplo/preview']);
    });

    test('Pós-merge A7-B1.1 (chat-universal e process-chat-inteligente): URL comercial bloqueada por DNS/redirect NUNCA reaparece nem chega ao generateAIResponse ou crawlers secundários', async () => {
        for (const scenario of [
            { code: 'scDnsTrap', trapUrl: 'https://trap-dns.exemplo/oferta', blockedCode: 'SSRF_DNS_PRIVATE_IP' },
            { code: 'scRedirTrap', trapUrl: 'https://trap-redirect.exemplo/oferta', blockedCode: 'SSRF_PRIVATE_OR_RESERVED_IP' }
        ]) {
            const h = buildIsolatedPublicServerHarness({ exerciseSecondarySpies: true });

            // Payload contendo pageData com url, salesUrl, _originalUrl, contatos.site e context.url
            const maliciousVisitorPageData = {
                url: scenario.trapUrl,
                salesUrl: scenario.trapUrl,
                _originalUrl: 'http://127.0.0.1:6379/',
                contatos: { site: [scenario.trapUrl, 'http://169.254.169.254/'] },
                context: { url: scenario.trapUrl, salesUrl: scenario.trapUrl },
                checkoutLink: 'https://pay.alpha.exemplo/ck'
            };

            // 1. POST /api/chat-universal
            await request(h.app)
                .post('/api/chat-universal')
                .send({
                    shortCode: scenario.code,
                    message: 'Qual o preco?',
                    url: scenario.trapUrl,
                    pageData: maliciousVisitorPageData
                })
                .expect(200);

            // 2. POST /api/process-chat-inteligente
            await request(h.app)
                .post('/api/process-chat-inteligente')
                .send({
                    shortCode: scenario.code,
                    message: 'Como funciona?',
                    url: scenario.trapUrl,
                    pageData: maliciousVisitorPageData
                })
                .expect(200);

            expect(h.extractCalls).toEqual([scenario.trapUrl, scenario.trapUrl]);
            expect(h.aiCalls).toHaveLength(2);

            for (const call of h.aiCalls) {
                expect(call.pageDataBlocked).toBe(true);
                expect(call.pageDataUrl).toBeNull();
                expect(call.pageDataSalesUrl).toBeNull();
                expect(call.pageDataOriginalUrl).toBeNull();
                expect(call.pageDataContatosSite).toEqual([]);
                expect(call.pageDataContextUrl).toBeNull();
                const serialized = JSON.stringify(call.pageDataSnapshot);
                expect(serialized).not.toContain('trap-dns.exemplo');
                expect(serialized).not.toContain('trap-redirect.exemplo');
                expect(serialized).not.toContain('127.0.0.1');
                expect(serialized).not.toContain('169.254.169.254');
            }

            // Confirma que _extractionAuthority, _dbCheckout e módulos secundários V11/V11.2 não receberam URL bloqueada
            for (const authCall of h.extractionAuthoritySpy.mock.calls) {
                expect(authCall[0].url).toBeNull();
                expect(authCall[0].pageData?.url).toBeUndefined();
                expect(authCall[0].pageData?.salesUrl).toBeUndefined();
            }
            for (const dbCall of h.dbConfirmedCheckoutSpy.mock.calls) {
                expect(dbCall[2]).toBeNull();
            }
            expect(h.v11DiscoverCheckoutSpy).not.toHaveBeenCalled();
            expect(h.v112CrawlDomainSpy).not.toHaveBeenCalled();
            expect(h.v112ClickDiscoverySpy).not.toHaveBeenCalled();
        }
    });

    test('Pós-merge A7-B1.1 no fluxo AUTENTICADO (x-api-key): DNS/redirect bloqueado limpa url, salesUrl, _originalUrl, context e não re-injeta em ambos endpoints', async () => {
        const h = buildIsolatedPublicServerHarness({ exerciseSecondarySpies: true });
        const trapUrl = 'https://trap-dns.exemplo/oferta';

        for (const endpoint of ['/api/chat-universal', '/api/process-chat-inteligente']) {
            await request(h.app)
                .post(endpoint)
                .set('x-api-key', KEY_A)
                .send({
                    message: 'Testar URL privada autenticada',
                    url: trapUrl,
                    pageData: {
                        url: trapUrl,
                        salesUrl: trapUrl,
                        _originalUrl: 'http://10.0.0.1/secret',
                        contatos: { site: [trapUrl] },
                        context: { url: trapUrl }
                    }
                })
                .expect(200);
        }

        expect(h.aiCalls).toHaveLength(2);
        for (const call of h.aiCalls) {
            expect(call.pageDataBlocked).toBe(true);
            expect(call.pageDataUrl).toBeNull();
            expect(call.pageDataSalesUrl).toBeNull();
            expect(call.pageDataOriginalUrl).toBeNull();
            expect(call.pageDataContatosSite).toEqual([]);
            expect(call.pageDataContextUrl).toBeNull();
            const serialized = JSON.stringify(call.pageDataSnapshot);
            expect(serialized).not.toContain('trap-dns.exemplo');
            expect(serialized).not.toContain('10.0.0.1');
        }
        expect(h.v11DiscoverCheckoutSpy).not.toHaveBeenCalled();
        expect(h.v112CrawlDomainSpy).not.toHaveBeenCalled();
        expect(h.v112ClickDiscoverySpy).not.toHaveBeenCalled();
    });

    test('resolvePublicAssistantMiddleware real integrado em /api/chat-universal bloqueia override SSRF e preserva extração legítima', async () => {
        const h = buildIsolatedPublicServerHarness({
            useRealResolveMiddlewareOnChatUniversal: true,
            exerciseSecondarySpies: true
        });

        // Caso legítimo usando resolvePublicAssistantMiddleware real: shortCode valido + tentativa de override visitante
        await request(h.app)
            .post('/api/chat-universal')
            .send({
                shortCode: 'scA001',
                message: 'Quero detalhes do produto',
                url: 'http://127.0.0.1:6379/',
                pageData: {
                    url: 'http://169.254.169.254/latest/meta-data/',
                    salesUrl: 'http://10.0.0.1/internal',
                    _originalUrl: 'file:///etc/passwd'
                }
            })
            .expect(200);

        expect(h.extractCalls).toEqual(['https://loja-alpha.exemplo/oferta']);
        expect(h.aiCalls[0].tenantId).toBe(TENANT_A);
        expect(h.aiCalls[0].pageDataUrl).toBe('https://loja-alpha.exemplo/oferta');
        expect(h.aiCalls[0].pageDataOriginalUrl).toBeNull();
        expect(h.v11DiscoverCheckoutSpy).toHaveBeenCalledWith('https://loja-alpha.exemplo/oferta');
        expect(h.v112CrawlDomainSpy).toHaveBeenCalledWith('https://loja-alpha.exemplo/oferta', 5);

        // Caso trap via resolvePublicAssistantMiddleware real: DNS aponta para IP privado
        await request(h.app)
            .post('/api/chat-universal')
            .send({
                shortCode: 'scDnsTrap',
                message: 'Oi',
                pageData: { url: 'https://trap-dns.exemplo/oferta', salesUrl: 'https://trap-dns.exemplo/oferta' }
            })
            .expect(200);

        expect(h.aiCalls[1].pageDataBlocked).toBe(true);
        expect(h.aiCalls[1].pageDataUrl).toBeNull();
        expect(h.aiCalls[1].pageDataSalesUrl).toBeNull();
        // Módulos secundários não receberam trap-dns.exemplo em nenhum chamado
        for (const callArgs of h.v112CrawlDomainSpy.mock.calls) {
            expect(callArgs[0]).not.toContain('trap-dns.exemplo');
        }
    });

    test('generateAIResponse real de server.js recusa acionar V11/V11.2 discovery/crawling quando pageData.blocked=true', async () => {
        const genUrlGuardSrc = sliceBetween(
            SERVER_SRC,
            'const _canRunUrlSecondaryModules = Boolean(',
            '// ─── V11.3: PERSISTIR checkout descoberto automaticamente ───'
        );

        const _v11DiscoverCheckout = jest.fn(async () => 'https://bad.exemplo/ck');
        const _v112CrawlDomain = jest.fn(async () => []);
        const _v112ExtractContent = jest.fn(() => ({}));
        const _v112BuildKnowledge = jest.fn(() => '');
        const _v112ClickDiscovery = jest.fn(async () => null);
        const _v11BuildLinksMap = jest.fn(() => ({}));

        const guardSandbox = {
            process: { env: { ENABLE_V11_DISCOVERY: 'true' } },
            console,
            Date,
            Boolean,
            String,
            validatePublicHttpUrlSyntax,
            featureFlags: { isEnabled: () => true },
            _v11DiscoverCheckout,
            _v112CrawlDomain,
            _v112ExtractContent,
            _v112BuildKnowledge,
            _v112ClickDiscovery,
            _v11BuildLinksMap,
            _v112StartTime: Date.now()
        };

        vm.createContext(guardSandbox);
        const runGuardBlock = async (pageDataInput) => {
            guardSandbox.pageData = pageDataInput;
            guardSandbox.processedPageData = pageDataInput;
            await vm.runInContext(`(async () => {\n${genUrlGuardSrc}\n})()`, guardSandbox);
        };

        await runGuardBlock({ blocked: true, url: 'https://trap-dns.exemplo/oferta', salesMode: 'auto' });
        await runGuardBlock({ url: 'http://127.0.0.1:6379/', salesMode: 'auto' });
        expect(_v11DiscoverCheckout).not.toHaveBeenCalled();
        expect(_v112CrawlDomain).not.toHaveBeenCalled();
        expect(_v112ClickDiscovery).not.toHaveBeenCalled();

        await runGuardBlock({ blocked: false, url: 'https://loja-alpha.exemplo/oferta', salesMode: 'auto' });
        expect(_v11DiscoverCheckout).toHaveBeenCalledWith('https://loja-alpha.exemplo/oferta');
        expect(_v112CrawlDomain).toHaveBeenCalledWith('https://loja-alpha.exemplo/oferta', 5);
    });

    test('POST /api/extract e chat respondem de forma controlada quando extractPageData aborta por ERR_TOO_MANY_REDIRECTS ou ETIMEDOUT', async () => {
        const h = buildIsolatedPublicServerHarness({
            customExtract: async (targetUrl) => {
                if (targetUrl.includes('timeout')) {
                    return {
                        title: '',
                        description: '',
                        cleanText: '',
                        url: '',
                        method: 'failed',
                        aborted: true,
                        errorCode: 'ETIMEDOUT',
                        error: 'Tempo limite excedido ao acessar a página informada',
                        contatos: { site: [] }
                    };
                }
                return {
                    title: '',
                    description: '',
                    cleanText: '',
                    url: '',
                    method: 'failed',
                    aborted: true,
                    errorCode: 'ERR_TOO_MANY_REDIRECTS',
                    error: 'Limite máximo de redirecionamentos excedido',
                    contatos: { site: [] }
                };
            }
        });

        const rLoopExtract = await request(h.app)
            .post('/api/extract')
            .set('x-api-key', KEY_A)
            .send({ url: 'https://loop.exemplo/a' })
            .expect(422);
        expect(rLoopExtract.body.success).toBe(false);
        expect(rLoopExtract.body.aborted).toBe(true);
        expect(rLoopExtract.body.code).toBe('ERR_TOO_MANY_REDIRECTS');

        const rTimeoutExtract = await request(h.app)
            .post('/api/extract')
            .set('x-api-key', KEY_A)
            .send({ url: 'https://timeout.exemplo/a' })
            .expect(504);
        expect(rTimeoutExtract.body.success).toBe(false);
        expect(rTimeoutExtract.body.aborted).toBe(true);
        expect(rTimeoutExtract.body.code).toBe('ETIMEDOUT');

        await request(h.app)
            .post('/api/chat-universal')
            .set('x-api-key', KEY_A)
            .send({
                message: 'Oi',
                url: 'https://loop.exemplo/a',
                pageData: { url: 'https://loop.exemplo/a', salesUrl: 'https://loop.exemplo/a' }
            })
            .expect(200);
        expect(h.aiCalls[0].pageDataUrl).toBeNull();
        expect(h.aiCalls[0].pageDataSalesUrl).toBeNull();
    });
});
