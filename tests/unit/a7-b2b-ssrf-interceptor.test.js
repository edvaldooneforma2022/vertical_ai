'use strict';

const { createSsrfInterceptionHandler } = require('../../lib/puppeteer-ssrf-interceptor');
const ssrfGuard = require('../../lib/utils/ssrf-guard');

function makeReq(url, resourceType = 'document') {
    let aborted = false;
    let continued = false;
    const req = {
        url: () => url,
        resourceType: () => resourceType,
        abort: () => { aborted = true; },
        continue: () => { continued = true; },
        _aborted: () => aborted,
        _continued: () => continued
    };
    return req;
}

// Mock resolveAndVerifyPublicUrl to simulate DNS
jest.mock('../../lib/utils/ssrf-guard', () => {
    const actual = jest.requireActual('../../lib/utils/ssrf-guard');
    return {
        ...actual,
        resolveAndVerifyPublicUrl: jest.fn(async (url) => {
            // Default: public IP
            return { ok: true, blocked: false };
        }),
        validatePublicHttpUrlSyntax: actual.validatePublicHttpUrlSyntax
    };
});

describe('A7-B2B — SSRF interceptor', () => {
    beforeEach(() => {
        ssrfGuard.resolveAndVerifyPublicUrl.mockReset();
        ssrfGuard.resolveAndVerifyPublicUrl.mockResolvedValue({ ok: true, blocked: false });
    });

    test('1. Bloqueio de 127.0.0.1', async () => {
        const handler = createSsrfInterceptionHandler();
        const req = makeReq('http://127.0.0.1:8080/secret');
        await handler(req);
        expect(req._aborted()).toBe(true);
        expect(req._continued()).toBe(false);
    });

    test('2. Bloqueio de 169.254.169.254', async () => {
        const handler = createSsrfInterceptionHandler();
        const req = makeReq('http://169.254.169.254/latest/meta-data/');
        await handler(req);
        expect(req._aborted()).toBe(true);
        expect(req._continued()).toBe(false);
    });

    test('3. Bloqueio de hostname privado (localhost)', async () => {
        const handler = createSsrfInterceptionHandler();
        const req = makeReq('http://localhost:3000/api');
        await handler(req);
        expect(req._aborted()).toBe(true);
        expect(req._continued()).toBe(false);
    });

    test('4. Bloqueio de DNS que retorna IP privado', async () => {
        ssrfGuard.resolveAndVerifyPublicUrl.mockResolvedValue({ ok: false, blocked: true, code: 'SSRF_DNS_PRIVATE_IP' });
        const handler = createSsrfInterceptionHandler();
        const req = makeReq('http://evil.com/');
        await handler(req);
        expect(req._aborted()).toBe(true);
        expect(req._continued()).toBe(false);
    });

    test('5. Bloqueio de redirects para IP privado', async () => {
        // Simular redirect: handler valida cada URL independentemente
        ssrfGuard.resolveAndVerifyPublicUrl.mockResolvedValueOnce({ ok: true, blocked: false });
        const handler = createSsrfInterceptionHandler();
        const req1 = makeReq('http://public.example.com/redirect');
        await handler(req1);
        expect(req1._continued()).toBe(true);

        // Redirect target é IP privado
        ssrfGuard.resolveAndVerifyPublicUrl.mockResolvedValueOnce({ ok: false, blocked: true });
        const req2 = makeReq('http://127.0.0.1:8080/internal');
        await handler(req2);
        expect(req2._aborted()).toBe(true);
    });

    test('6. Bloqueio de XHR e fetch para IP privado', async () => {
        const handler = createSsrfInterceptionHandler();
        const xhr = makeReq('http://127.0.0.1/api', 'xhr');
        const fetch = makeReq('http://10.0.0.1/data', 'fetch');
        await handler(xhr);
        await handler(fetch);
        expect(xhr._aborted()).toBe(true);
        expect(fetch._aborted()).toBe(true);
    });

    test('7. Bloqueio de scripts e iframes para destinos privados', async () => {
        const handler = createSsrfInterceptionHandler();
        const script = makeReq('http://192.168.1.1/script.js', 'script');
        const iframe = makeReq('http://172.16.0.1/page', 'sub_frame');
        await handler(script);
        await handler(iframe);
        expect(script._aborted()).toBe(true);
        expect(iframe._aborted()).toBe(true);
    });

    test('8. Bloqueio de WebSocket', async () => {
        const handler = createSsrfInterceptionHandler();
        const ws = makeReq('ws://127.0.0.1:9000/socket', 'websocket');
        await handler(ws);
        expect(ws._aborted()).toBe(true);
        expect(ws._continued()).toBe(false);
    });

    test('9. Falha fechada em erro de DNS', async () => {
        ssrfGuard.resolveAndVerifyPublicUrl.mockRejectedValue(new Error('DNS failure'));
        const handler = createSsrfInterceptionHandler();
        const req = makeReq('http://nonexistent.example.com/');
        await handler(req);
        expect(req._aborted()).toBe(true);
        expect(req._continued()).toBe(false);
    });

    test('10. Resolução única por request (sem duplo continue/abort)', async () => {
        const handler = createSsrfInterceptionHandler();
        const req = makeReq('http://example.com/page');
        await handler(req);
        await handler(req); // segunda chamada
        // Apenas uma resolução
        expect(ssrfGuard.resolveAndVerifyPublicUrl).toHaveBeenCalledTimes(1);
        expect(req._continued()).toBe(true);
    });

    test('11. Bloqueio de protocolo não-HTTP (file://)', async () => {
        const handler = createSsrfInterceptionHandler();
        const req = makeReq('file:///etc/passwd');
        await handler(req);
        expect(req._aborted()).toBe(true);
        expect(req._continued()).toBe(false);
    });

    test('12. Permitir URL pública válida', async () => {
        const handler = createSsrfInterceptionHandler();
        const req = makeReq('http://example.com/page');
        await handler(req);
        expect(req._continued()).toBe(true);
        expect(req._aborted()).toBe(false);
    });

    test('13. Bloqueio de recursos pesados (image/font/media/stylesheet)', async () => {
        const handler = createSsrfInterceptionHandler();
        for (const type of ['image', 'font', 'media', 'stylesheet']) {
            const req = makeReq('http://example.com/res', type);
            await handler(req);
            expect(req._aborted()).toBe(true);
        }
    });

    test('14. getHardenedLaunchArgs inclui flags de contenção', () => {
        const { getHardenedLaunchArgs } = require('../../lib/puppeteer-ssrf-interceptor');
        const args = getHardenedLaunchArgs(['--no-sandbox']);
        expect(args).toContain('--no-proxy-server');
        expect(args).toContain('--disable-dns-prefetching');
        expect(args).toContain('--disable-features=ServiceWorker');
        expect(args).toContain('--no-sandbox');
        // Sem duplicatas
        const noProxyCount = args.filter(a => a === '--no-proxy-server').length;
        expect(noProxyCount).toBe(1);
    });
});
