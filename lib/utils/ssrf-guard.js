/**
 * SSRF Guard — Shared Public URL Validation, DNS Pinning & Safe HTTP(S) Fetcher
 *
 * Layer 1 (A7-B1): Protects public entrypoints and central extraction (`extractPageData`)
 * against Server-Side Request Forgery (SSRF), private/internal network probing, cloud metadata
 * access, dangerous/unnecessary ports, DNS rebinding, and unsafe HTTP redirects.
 *
 * Honest scope / remaining limitations documented for A7-B2:
 * - Node.js DNS pinning (`lookup`) + `socket.remoteAddress` verification protects the native
 *   HTTP/HTTPS fetch path (`safeFetchPublicUrl`) per hop inside the Node process.
 * - If outbound traffic passes through an external corporate/cloud HTTP proxy configured via
 *   environment variables or OS routing, Node socket peer validation reflects the proxy peer.
 * - Secondary extractors outside A7-B1 (`SistemaExtracaoApurado`, `DomainCrawler`,
 *   `DeepContextExplorer`, Puppeteer page sub-requests, OCR image fetching, Jina Reader, and
 *   Google Cache) remain scoped for A7-B2; when A7-B1 blocks a URL, `extractPageData`
 *   fails closed immediately so none of those fallback extractors execute on blocked targets.
 */

'use strict';

const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');
const zlib = require('zlib');

const MAX_URL_LENGTH = 2048;
const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_MAX_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MB

const DEFAULT_ALLOWED_PORTS = new Set([80, 443]);

// Explicitly blocked dangerous or internal-service ports (cannot be bypassed by defaults)
const BLOCKED_PORTS = new Set([
    20, 21, 22, 23, 25, 53, 67, 68, 69,
    110, 111, 123, 135, 137, 138, 139, 143, 161, 162, 389, 445, 465,
    512, 513, 514, 587, 636, 873, 993, 995, 1080,
    1433, 1434, 1521, 2049, 2181, 2375, 2376, 2377, 2483, 2484,
    3000, 3128, 3306, 3389, 4243, 4369, 4444, 5000, 5432, 5601, 5672,
    5900, 5984, 6379, 6380, 6443, 7001, 7077, 8000, 8008, 8080, 8081,
    8088, 8443, 8500, 8888, 9000, 9042, 9090, 9092, 9100, 9200, 9300,
    10000, 10250, 10255, 11211, 15672, 27017, 27018, 28017, 50000, 50070
]);

const BLOCKED_HOSTNAMES = new Set([
    'localhost',
    'localhost.localdomain',
    'ip6-localhost',
    'ip6-loopback',
    'broadcasthost',
    'metadata',
    'metadata.google.internal',
    'metadata.goog',
    'metadata.azure.com',
    'instance-data',
    '169.254.169.254',
    '100.100.100.200',
    'fd00:ec2::254',
    'kubernetes',
    'kubernetes.default',
    'kubernetes.default.svc',
    'kubernetes.default.svc.cluster.local',
    'host.docker.internal',
    'gateway.docker.internal',
    'docker.for.mac.localhost',
    'docker.for.win.localhost'
]);

const BLOCKED_HOSTNAME_SUFFIXES = [
    '.localhost',
    '.local',
    '.internal',
    '.localdomain',
    '.arpa',
    '.home.arpa',
    '.corp',
    '.lan',
    '.home',
    '.intranet',
    '.svc',
    '.cluster.local'
];

class SsrfBlockedError extends Error {
    constructor(code, message, publicMessage = 'URL bloqueada por política de segurança') {
        super(message);
        this.name = 'SsrfBlockedError';
        this.code = code || 'SSRF_BLOCKED';
        this.blocked = true;
        this.publicMessage = publicMessage;
    }
}

function normalizeHostname(rawHostname) {
    if (typeof rawHostname !== 'string') return '';
    let host = rawHostname.trim().toLowerCase();
    if (host.startsWith('[') && host.endsWith(']')) {
        host = host.slice(1, -1);
    }
    host = host.replace(/\.+$/, '');
    return host;
}

function ipv4ToInt(ip) {
    if (typeof ip !== 'string' || !net.isIPv4(ip)) return null;
    const parts = ip.split('.');
    if (parts.length !== 4) return null;
    let out = 0;
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) return null;
        const n = Number(part);
        if (!Number.isInteger(n) || n < 0 || n > 255) return null;
        out = (out * 256) + n;
    }
    return out >>> 0;
}

function intToIpv4(num) {
    const n = num >>> 0;
    return [
        (n >>> 24) & 0xff,
        (n >>> 16) & 0xff,
        (n >>> 8) & 0xff,
        n & 0xff
    ].join('.');
}

function isPrivateOrReservedIpv4Int(ipInt) {
    if (typeof ipInt !== 'number' || !Number.isInteger(ipInt) || ipInt < 0) return true;
    const n = ipInt >>> 0;
    const first = (n >>> 24) & 0xff;
    const second = (n >>> 16) & 0xff;
    const third = (n >>> 8) & 0xff;

    if (first === 0) return true;                                  // 0.0.0.0/8 (this network)
    if (first === 10) return true;                                 // 10.0.0.0/8 (RFC1918)
    if (first === 100 && second >= 64 && second <= 127) return true; // 100.64.0.0/10 (CGNAT)
    if (first === 127) return true;                                // 127.0.0.0/8 (loopback)
    if (first === 169 && second === 254) return true;              // 169.254.0.0/16 (link-local & cloud metadata)
    if (first === 172 && second >= 16 && second <= 31) return true;// 172.16.0.0/12 (RFC1918)
    if (first === 192 && second === 0 && third === 0) return true; // 192.0.0.0/24 (IETF protocol assignments)
    if (first === 192 && second === 0 && third === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
    if (first === 192 && second === 88 && third === 99) return true; // 192.88.99.0/24 (6to4 anycast)
    if (first === 192 && second === 168) return true;              // 192.168.0.0/16 (RFC1918)
    if (first === 198 && (second === 18 || second === 19)) return true; // 198.18.0.0/15 (benchmarking)
    if (first === 198 && second === 51 && third === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
    if (first === 203 && second === 0 && third === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
    if (first >= 224) return true;                                 // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast

    return false;
}

function parseIpv6Groups(rawIp) {
    if (typeof rawIp !== 'string') return null;
    const clean = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!clean || clean.includes('%')) return null;

    if (!net.isIPv6(clean)) return null;

    const doubleColonCount = clean.split('::').length - 1;
    if (doubleColonCount > 1) return null;

    let head = '';
    let tail = '';
    if (doubleColonCount === 1) {
        const parts = clean.split('::');
        head = parts[0] || '';
        tail = parts[1] || '';
    } else {
        head = clean;
    }

    const parseSide = (sideStr) => {
        if (!sideStr) return [];
        const tokens = sideStr.split(':');
        const out = [];
        for (let i = 0; i < tokens.length; i++) {
            const tok = tokens[i];
            if (!tok) return null;
            if (tok.includes('.')) {
                if (i !== tokens.length - 1) return null;
                const v4 = ipv4ToInt(tok);
                if (v4 === null) return null;
                out.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
            } else {
                if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
                out.push(parseInt(tok, 16));
            }
        }
        return out;
    };

    const headGroups = parseSide(head);
    const tailGroups = parseSide(tail);
    if (!headGroups || !tailGroups) return null;

    if (doubleColonCount === 0) {
        return headGroups.length === 8 ? headGroups : null;
    }

    const missing = 8 - (headGroups.length + tailGroups.length);
    if (missing < 1) return null;
    return [...headGroups, ...new Array(missing).fill(0), ...tailGroups];
}

function groupsToIpv4Int(hiGroup, loGroup) {
    return (((hiGroup & 0xffff) << 16) | (loGroup & 0xffff)) >>> 0;
}

function isPrivateOrReservedIp(rawIp) {
    if (typeof rawIp !== 'string' || !rawIp.trim()) return true;
    const trimmed = rawIp.trim().replace(/^\[|\]$/g, '');

    // Any zone-scoped IPv6 address (e.g. fe80::1%eth0) is local/non-public
    if (trimmed.includes('%')) return true;

    const ipType = net.isIP(trimmed);
    if (ipType === 4) {
        const v4Int = ipv4ToInt(trimmed);
        return v4Int === null ? true : isPrivateOrReservedIpv4Int(v4Int);
    }

    if (ipType === 6) {
        const g = parseIpv6Groups(trimmed);
        if (!g || g.length !== 8) return true;

        const firstSixZero = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0;

        // ::/128 (unspecified) and ::1/128 (loopback)
        if (firstSixZero && g[5] === 0 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) {
            return true;
        }

        // ::ffff:0:0/96 (IPv4-mapped IPv6)
        if (firstSixZero && g[5] === 0xffff) {
            return isPrivateOrReservedIpv4Int(groupsToIpv4Int(g[6], g[7]));
        }

        // ::/96 (IPv4-compatible deprecated IPv6)
        if (firstSixZero && g[5] === 0) {
            return isPrivateOrReservedIpv4Int(groupsToIpv4Int(g[6], g[7]));
        }

        // ::ffff:0:0:0/96 (SIIT IPv4-translated)
        if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
            return isPrivateOrReservedIpv4Int(groupsToIpv4Int(g[6], g[7]));
        }

        // 64:ff9b::/96 and 64:ff9b:1::/48 (NAT64 well-known & local-use)
        if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0) {
            return isPrivateOrReservedIpv4Int(groupsToIpv4Int(g[6], g[7]));
        }
        if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) {
            return true;
        }

        // 100::/64 (Discard-Only Prefix)
        if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) {
            return true;
        }

        // fc00::/7 (ULA private, includes fd00::/8)
        if ((g[0] & 0xfe00) === 0xfc00) {
            return true;
        }

        // fe80::/10 (Link-local) and fec0::/10 (Deprecated site-local)
        if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) {
            return true;
        }

        // ff00::/8 (Multicast)
        if ((g[0] & 0xff00) === 0xff00) {
            return true;
        }

        // Only 2000::/3 is Global Unicast IPv6; anything else is reserved/non-public
        if ((g[0] & 0xe000) !== 0x2000) {
            return true;
        }

        // Special-use / tunneling subranges within 2000::/3
        if (g[0] === 0x2001 && g[1] === 0x0000) return true; // 2001::/32 (Teredo)
        if (g[0] === 0x2001 && g[1] === 0x0002 && g[2] === 0x0000) return true; // 2001:2::/48 (benchmarking)
        if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32 (documentation)
        if (g[0] === 0x2001 && ((g[1] & 0xfff0) === 0x0010 || (g[1] & 0xfff0) === 0x0020)) return true; // ORCHID / ORCHIDv2

        // 2002::/16 (6to4 — contains embedded IPv4 in g[1] & g[2])
        if (g[0] === 0x2002) {
            return isPrivateOrReservedIpv4Int(groupsToIpv4Int(g[1], g[2]));
        }

        return false;
    }

    return true;
}

function getEffectivePort(parsedUrl) {
    if (parsedUrl.port) {
        const portNum = Number(parsedUrl.port);
        if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
            return null;
        }
        return portNum;
    }
    return parsedUrl.protocol === 'https:' ? 443 : 80;
}

function validatePortPolicy(port, options = {}) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return {
            valid: false,
            code: 'SSRF_INVALID_PORT',
            error: 'Porta da URL inválida'
        };
    }

    if (BLOCKED_PORTS.has(port)) {
        return {
            valid: false,
            code: 'SSRF_BLOCKED_PORT',
            error: 'Porta bloqueada por política de segurança'
        };
    }

    const allowedPorts = options.allowedPorts instanceof Set
        ? options.allowedPorts
        : (Array.isArray(options.allowedPorts) ? new Set(options.allowedPorts) : DEFAULT_ALLOWED_PORTS);

    if (!allowedPorts.has(port)) {
        return {
            valid: false,
            code: 'SSRF_DISALLOWED_PORT',
            error: 'Porta não permitida para extração pública'
        };
    }

    return { valid: true, port };
}

function isBlockedHostname(hostname) {
    const clean = normalizeHostname(hostname);
    if (!clean) return true;
    if (BLOCKED_HOSTNAMES.has(clean)) return true;

    for (const suffix of BLOCKED_HOSTNAME_SUFFIXES) {
        if (clean.endsWith(suffix)) return true;
    }

    // If literal IP, validate IP ranges
    if (net.isIP(clean) !== 0) {
        return isPrivateOrReservedIp(clean);
    }

    // Reject single-label hostnames without a TLD (e.g., http://redis, http://postgres, http://metadata)
    if (!clean.includes('.')) {
        return true;
    }

    return false;
}

function validatePublicHttpUrlSyntax(rawUrl, options = {}) {
    if (typeof rawUrl !== 'string') {
        return {
            valid: false,
            blocked: true,
            code: 'SSRF_INVALID_URL',
            error: 'URL deve ser uma string não vazia'
        };
    }

    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > MAX_URL_LENGTH) {
        return {
            valid: false,
            blocked: true,
            code: 'SSRF_INVALID_URL_LENGTH',
            error: 'URL ausente ou excede o tamanho máximo permitido'
        };
    }

    // Reject ASCII control characters, whitespace, or backslashes before WHATWG normalization
    if (/[\u0000-\u001F\u007F\s\\]/.test(trimmed)) {
        return {
            valid: false,
            blocked: true,
            code: 'SSRF_UNSAFE_URL_CHARS',
            error: 'URL contém caracteres inválidos'
        };
    }

    let parsedUrl;
    try {
        parsedUrl = new URL(trimmed);
    } catch {
        return {
            valid: false,
            blocked: true,
            code: 'SSRF_MALFORMED_URL',
            error: 'Formato de URL inválido'
        };
    }

    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
        return {
            valid: false,
            blocked: true,
            code: 'SSRF_DISALLOWED_PROTOCOL',
            error: 'Somente protocolos HTTP e HTTPS são permitidos'
        };
    }

    if (parsedUrl.username !== '' || parsedUrl.password !== '') {
        return {
            valid: false,
            blocked: true,
            code: 'SSRF_EMBEDDED_CREDENTIALS',
            error: 'Credenciais embutidas na URL não são permitidas'
        };
    }

    const rawHostname = parsedUrl.hostname || '';
    if (!rawHostname || rawHostname.includes('%') || rawHostname.endsWith('..')) {
        return {
            valid: false,
            blocked: true,
            code: 'SSRF_INVALID_HOSTNAME',
            error: 'Hostname da URL inválido'
        };
    }

    const hostname = normalizeHostname(rawHostname);
    if (!hostname) {
        return {
            valid: false,
            blocked: true,
            code: 'SSRF_INVALID_HOSTNAME',
            error: 'Hostname da URL inválido'
        };
    }

    const port = getEffectivePort(parsedUrl);
    const portCheck = validatePortPolicy(port, options);
    if (!portCheck.valid) {
        return {
            valid: false,
            blocked: true,
            code: portCheck.code,
            error: portCheck.error
        };
    }

    const ipType = net.isIP(hostname);
    if (ipType !== 0) {
        if (isPrivateOrReservedIp(hostname)) {
            return {
                valid: false,
                blocked: true,
                code: 'SSRF_PRIVATE_OR_RESERVED_IP',
                error: 'Endereço IP privado ou reservado não é permitido'
            };
        }
    } else if (isBlockedHostname(hostname)) {
        return {
            valid: false,
            blocked: true,
            code: 'SSRF_BLOCKED_HOSTNAME',
            error: 'Hostname interno ou local não é permitido'
        };
    }

    // Canonicalize trailing dot on non-IPv6 hostnames so origin/host comparisons never diverge
    if (ipType !== 6 && parsedUrl.hostname.endsWith('.')) {
        parsedUrl.hostname = hostname;
    }

    return {
        valid: true,
        blocked: false,
        parsedUrl,
        normalizedUrl: parsedUrl.toString(),
        protocol: parsedUrl.protocol,
        hostname,
        port,
        isIpLiteral: ipType !== 0,
        ipFamily: ipType
    };
}

function createPinnedLookup(expectedHostname, pinnedAddress, pinnedFamily, validAddresses = null) {
    const normalizedExpected = normalizeHostname(expectedHostname);
    const allowedSet = Array.isArray(validAddresses) && validAddresses.length > 0
        ? new Set(validAddresses.map(a => a.address))
        : new Set([pinnedAddress]);

    return function pinnedLookup(hostname, opts, cb) {
        let callback = cb;
        let lookupOpts = opts;
        if (typeof opts === 'function') {
            callback = opts;
            lookupOpts = {};
        }

        const normalizedReqHost = normalizeHostname(hostname);
        if (!normalizedReqHost || normalizedReqHost !== normalizedExpected) {
            return process.nextTick(() =>
                callback(new SsrfBlockedError('SSRF_PINNED_HOST_MISMATCH', 'Pinned DNS hostname mismatch'))
            );
        }

        if (!pinnedAddress || isPrivateOrReservedIp(pinnedAddress) || !allowedSet.has(pinnedAddress)) {
            return process.nextTick(() =>
                callback(new SsrfBlockedError('SSRF_PINNED_PRIVATE_IP', 'Pinned DNS address is not public'))
            );
        }

        if (lookupOpts && lookupOpts.all) {
            const results = (Array.isArray(validAddresses) && validAddresses.length > 0
                ? validAddresses
                : [{ address: pinnedAddress, family: pinnedFamily || net.isIP(pinnedAddress) }]
            ).map(item => ({
                address: item.address,
                family: item.family || net.isIP(item.address)
            }));
            return process.nextTick(() => callback(null, results));
        }

        return process.nextTick(() =>
            callback(null, pinnedAddress, pinnedFamily || net.isIP(pinnedAddress))
        );
    };
}

async function resolveAndVerifyPublicUrl(rawUrl, options = {}) {
    const syntax = validatePublicHttpUrlSyntax(rawUrl, options);
    if (!syntax.valid) {
        return {
            ok: false,
            blocked: true,
            code: syntax.code,
            error: syntax.error
        };
    }

    const { parsedUrl, hostname, port, normalizedUrl } = syntax;

    // Direct IP literal already validated against private/reserved CIDRs
    if (syntax.isIpLiteral) {
        const family = syntax.ipFamily;
        const records = [{ address: hostname, family }];
        return {
            ok: true,
            blocked: false,
            isIpLiteral: true,
            parsedUrl,
            normalizedUrl,
            hostname,
            port,
            pinnedAddress: hostname,
            pinnedFamily: family,
            allAddresses: records,
            pinnedLookup: createPinnedLookup(hostname, hostname, family, records)
        };
    }

    const dnsLookup = options.dnsLookup || ((host, opts) => dns.promises.lookup(host, opts));
    let rawRecords;
    try {
        rawRecords = await dnsLookup(hostname, { all: true, verbatim: true });
    } catch (_dnsErr) {
        return {
            ok: false,
            blocked: true,
            code: 'SSRF_DNS_RESOLUTION_FAILED',
            error: 'Não foi possível resolver o domínio informado com segurança'
        };
    }

    const list = Array.isArray(rawRecords)
        ? rawRecords
        : (rawRecords && typeof rawRecords === 'object' ? [rawRecords] : []);

    if (list.length === 0) {
        return {
            ok: false,
            blocked: true,
            code: 'SSRF_DNS_EMPTY',
            error: 'Domínio não retornou endereços públicos válidos'
        };
    }

    const normalizedRecords = [];
    for (const entry of list) {
        const addr = typeof entry === 'string'
            ? entry.trim()
            : (entry && typeof entry.address === 'string' ? entry.address.trim() : '');
        const family = net.isIP(addr);
        if (!addr || family === 0) {
            return {
                ok: false,
                blocked: true,
                code: 'SSRF_DNS_INVALID_ADDRESS',
                error: 'Resolução DNS retornou endereço inválido'
            };
        }

        // Fail-closed: if ANY resolved record is non-public, reject all
        if (isPrivateOrReservedIp(addr)) {
            return {
                ok: false,
                blocked: true,
                code: 'SSRF_DNS_PRIVATE_IP',
                error: 'Domínio resolve para endereço privado ou reservado'
            };
        }

        normalizedRecords.push({
            address: addr,
            family: (entry && entry.family) || family
        });
    }

    const primary = normalizedRecords[0];
    return {
        ok: true,
        blocked: false,
        isIpLiteral: false,
        parsedUrl,
        normalizedUrl,
        hostname,
        port,
        pinnedAddress: primary.address,
        pinnedFamily: primary.family,
        allAddresses: normalizedRecords,
        pinnedLookup: createPinnedLookup(hostname, primary.address, primary.family, normalizedRecords)
    };
}

function createAbortRequestError(signal) {
    const reason = signal && signal.reason;
    const rawCode = reason && typeof reason === 'object' && typeof reason.code === 'string' && reason.code.trim()
        ? reason.code.trim()
        : null;
    const code = (rawCode === 'ETIMEDOUT' || rawCode === 'ERR_ABORTED' || rawCode === 'ABORT_ERR')
        ? rawCode
        : 'ERR_ABORTED';
    const message = (reason instanceof Error && reason.message)
        ? reason.message
        : (code === 'ETIMEDOUT' ? 'Tempo limite excedido ao acessar a página informada' : 'Requisição cancelada');
    const err = new Error(message);
    err.name = code === 'ETIMEDOUT' ? 'TimeoutError' : 'AbortError';
    err.code = code;
    err.aborted = true;
    return err;
}

function isAbortSignalError(err, signal = null) {
    if (signal && signal.aborted) return true;
    if (!err || typeof err !== 'object') return false;
    return Boolean(
        err.aborted ||
        err.name === 'AbortError' ||
        err.code === 'ERR_ABORTED' ||
        err.code === 'ABORT_ERR'
    );
}

function sanitizeNetworkErrorMessage(err, fallbackMessage = 'Não foi possível acessar a URL informada') {
    if (!err) return fallbackMessage;
    if (err.blocked || err instanceof SsrfBlockedError) {
        return err.publicMessage || 'URL bloqueada por política de segurança';
    }
    const code = err.code || '';
    if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT' || code === 'ERR_REQUEST_TIMEOUT') {
        return 'Tempo limite excedido ao acessar a página informada';
    }
    if (code === 'ERR_ABORTED' || code === 'ABORT_ERR' || err.aborted || err.name === 'AbortError') {
        return 'Requisição HTTP cancelada';
    }
    if (code === 'ERR_RESPONSE_TOO_LARGE' || code === 'ERR_BUFFER_TOO_LARGE') {
        return 'Conteúdo da página excede o tamanho máximo permitido';
    }
    if (code === 'ERR_INVALID_RESPONSE_ENCODING' || code === 'ERR_INVALID_RESPONSE_TYPE') {
        return 'Conteúdo ou codificação da resposta inválidos';
    }
    if (code === 'ERR_TOO_MANY_REDIRECTS') {
        return 'Limite máximo de redirecionamentos excedido';
    }
    if (code === 'ERR_REDIRECT_WITHOUT_LOCATION') {
        return 'Redirecionamento HTTP sem destino válido';
    }
    if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
        return fallbackMessage;
    }
    return fallbackMessage;
}

function decodeResponseBuffer(buffer, encodingHeader, maxBytes = DEFAULT_MAX_RESPONSE_BYTES, responseType = 'text') {
    const wantBuffer = responseType === 'buffer';
    const enc = String(encodingHeader || '').toLowerCase().trim();
    const zlibOpts = { maxOutputLength: maxBytes };
    let decodedBuffer = buffer;

    if (enc === 'gzip' || enc === 'x-gzip' || enc === 'deflate' || enc === 'br') {
        try {
            if (enc === 'gzip' || enc === 'x-gzip') {
                decodedBuffer = zlib.gunzipSync(buffer, zlibOpts);
            } else if (enc === 'deflate') {
                try {
                    decodedBuffer = zlib.inflateSync(buffer, zlibOpts);
                } catch (inflateErr) {
                    if (inflateErr && inflateErr.code === 'ERR_BUFFER_TOO_LARGE') throw inflateErr;
                    decodedBuffer = zlib.inflateRawSync(buffer, zlibOpts);
                }
            } else if (enc === 'br') {
                if (typeof zlib.brotliDecompressSync !== 'function') {
                    const brErr = new Error('Brotli decompression is unavailable');
                    brErr.code = 'ERR_INVALID_RESPONSE_ENCODING';
                    throw brErr;
                }
                decodedBuffer = zlib.brotliDecompressSync(buffer, zlibOpts);
            }
        } catch (decErr) {
            if (decErr && decErr.code === 'ERR_BUFFER_TOO_LARGE') {
                const sizeErr = new Error('Decompressed response body exceeds maximum allowed size');
                sizeErr.code = 'ERR_RESPONSE_TOO_LARGE';
                throw sizeErr;
            }
            if (wantBuffer || (decErr && decErr.code === 'ERR_INVALID_RESPONSE_ENCODING')) {
                const encErr = new Error('Invalid compressed response body');
                encErr.code = 'ERR_INVALID_RESPONSE_ENCODING';
                throw encErr;
            }
            // Fallback to UTF-8 text in text mode if server sent mismatched Content-Encoding
            decodedBuffer = buffer;
        }
    } else if (wantBuffer && enc && enc !== 'identity') {
        const encErr = new Error('Unsupported Content-Encoding for binary response');
        encErr.code = 'ERR_INVALID_RESPONSE_ENCODING';
        throw encErr;
    }

    const normalizedBuffer = Buffer.isBuffer(decodedBuffer) ? decodedBuffer : Buffer.from(decodedBuffer);
    if (normalizedBuffer.length > maxBytes) {
        const sizeErr = new Error('Response body exceeds maximum allowed size');
        sizeErr.code = 'ERR_RESPONSE_TOO_LARGE';
        throw sizeErr;
    }

    return wantBuffer ? normalizedBuffer : normalizedBuffer.toString('utf8');
}

function performSingleVerifiedRequest(verifiedTarget, options = {}) {
    const { parsedUrl, hostname, port, pinnedLookup } = verifiedTarget;
    const signal = options.signal || null;
    if (signal && signal.aborted) {
        return Promise.reject(createAbortRequestError(signal));
    }

    const timeoutMs = Number.isInteger(options.timeout) && options.timeout > 0
        ? options.timeout
        : DEFAULT_TIMEOUT_MS;
    const maxBytes = Number.isInteger(options.maxBytes) && options.maxBytes > 0
        ? options.maxBytes
        : DEFAULT_MAX_RESPONSE_BYTES;
    const responseType = options.responseType === 'buffer' ? 'buffer' : 'text';

    const isHttps = parsedUrl.protocol === 'https:';
    const isIpLiteral = Boolean(verifiedTarget.isIpLiteral || net.isIP(hostname) !== 0);
    const transport = isHttps
        ? (options.httpsModule || https)
        : (options.httpModule || http);

    const requestHeaders = Object.assign({
        'User-Agent': 'Mozilla/5.0 (compatible; LinkMagico-Bot/6.0; +https://linkmagico.app.br)',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
        'Accept-Encoding': 'gzip, deflate, br'
    }, options.headers || {});

    return new Promise((resolve, reject) => {
        let settled = false;
        let deadlineTimer = null;
        let abortHandler = null;
        let activeRes = null;
        let activeSocket = null;
        const cleanup = () => {
            if (deadlineTimer) {
                clearTimeout(deadlineTimer);
                deadlineTimer = null;
            }
            if (signal && abortHandler && typeof signal.removeEventListener === 'function') {
                signal.removeEventListener('abort', abortHandler);
            }
            abortHandler = null;
        };
        const finishReject = (err) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(err);
        };
        const finishResolve = (val) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(val);
        };

        const reqOptions = {
            protocol: parsedUrl.protocol,
            hostname,
            port,
            path: `${parsedUrl.pathname || '/'}${parsedUrl.search || ''}`,
            method: options.method || 'GET',
            headers: requestHeaders,
            agent: false,
            lookup: pinnedLookup,
            autoSelectFamily: false,
            timeout: timeoutMs
        };

        if (isHttps) {
            // RFC 6066: never send SNI servername for IP literals
            if (!isIpLiteral) {
                reqOptions.servername = hostname;
            }
            reqOptions.rejectUnauthorized = options.rejectUnauthorized !== false;
        }

        const req = transport.request(reqOptions, (res) => {
            activeRes = res;
            const status = res.statusCode || 0;

            if (signal && signal.aborted) {
                try { res.destroy(); } catch (_) {}
                try { if (typeof req.destroy === 'function') req.destroy(); } catch (_) {}
                return finishReject(createAbortRequestError(signal));
            }

            // Validate peer socket address again at response stage if present
            const peerIp = res.socket && res.socket.remoteAddress;
            if (peerIp && isPrivateOrReservedIp(peerIp)) {
                res.destroy();
                req.destroy();
                return finishReject(new SsrfBlockedError(
                    'SSRF_SOCKET_PRIVATE_IP',
                    'Connected peer resolved to private or reserved IP'
                ));
            }

            if (status >= 300 && status < 400) {
                res.resume();
                const rawLoc = res.headers ? res.headers.location : undefined;
                const loc = Array.isArray(rawLoc)
                    ? (rawLoc.length === 1 ? rawLoc[0] : '')
                    : rawLoc;
                if (typeof loc !== 'string' || !loc.trim()) {
                    return finishResolve({
                        status,
                        headers: res.headers || {},
                        missingLocation: true,
                        location: null,
                        data: ''
                    });
                }
                return finishResolve({
                    status,
                    headers: res.headers,
                    missingLocation: false,
                    location: loc.trim(),
                    data: ''
                });
            }

            const declaredLengthHeader = res.headers && res.headers['content-length'];
            if (reqOptions.method !== 'HEAD' && declaredLengthHeader !== undefined) {
                const declaredBytes = Number(declaredLengthHeader);
                if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
                    const sizeErr = new Error('Declared Content-Length exceeds maximum allowed size');
                    sizeErr.code = 'ERR_RESPONSE_TOO_LARGE';
                    res.destroy();
                    req.destroy();
                    return finishReject(sizeErr);
                }
            }

            const chunks = [];
            let totalBytes = 0;

            res.on('data', (chunk) => {
                if (settled) return;
                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                totalBytes += buf.length;
                if (totalBytes > maxBytes) {
                    const sizeErr = new Error('Response body exceeds maximum allowed size');
                    sizeErr.code = 'ERR_RESPONSE_TOO_LARGE';
                    res.destroy();
                    req.destroy();
                    return finishReject(sizeErr);
                }
                chunks.push(buf);
            });

            res.on('end', () => {
                try {
                    const bodyBuffer = Buffer.concat(chunks, totalBytes);
                    const decodedData = decodeResponseBuffer(
                        bodyBuffer,
                        res.headers && res.headers['content-encoding'],
                        maxBytes,
                        responseType
                    );
                    finishResolve({
                        status,
                        headers: res.headers || {},
                        missingLocation: false,
                        location: null,
                        data: decodedData
                    });
                } catch (decErr) {
                    finishReject(decErr);
                }
            });

            res.on('error', (resErr) => {
                finishReject(resErr);
            });
        });

        deadlineTimer = setTimeout(() => {
            const timeoutErr = new Error('Request deadline timed out');
            timeoutErr.code = 'ETIMEDOUT';
            try { req.destroy(timeoutErr); } catch (_) {}
            finishReject(timeoutErr);
        }, timeoutMs);
        if (typeof deadlineTimer.unref === 'function') {
            deadlineTimer.unref();
        }

        req.on('socket', (socket) => {
            activeSocket = socket;
            const verifyConnectedPeer = () => {
                const remoteAddress = socket && socket.remoteAddress;
                if (!remoteAddress) return;
                if (isPrivateOrReservedIp(remoteAddress)) {
                    const blockErr = new SsrfBlockedError(
                        'SSRF_SOCKET_PRIVATE_IP',
                        'Socket connected to non-public peer address'
                    );
                    try { socket.destroy(); } catch (_) {}
                    try { req.destroy(blockErr); } catch (_) {}
                    finishReject(blockErr);
                }
            };

            if (socket && typeof socket.on === 'function') {
                socket.on('connect', verifyConnectedPeer);
                socket.on('lookup', (_err, address) => {
                    if (address && isPrivateOrReservedIp(address)) {
                        const blockErr = new SsrfBlockedError(
                            'SSRF_SOCKET_LOOKUP_PRIVATE_IP',
                            'Socket DNS lookup yielded non-public IP'
                        );
                        try { socket.destroy(); } catch (_) {}
                        try { req.destroy(blockErr); } catch (_) {}
                        finishReject(blockErr);
                    }
                });
            }

            if (socket && socket.remoteAddress && !socket.connecting) {
                verifyConnectedPeer();
            }
        });

        req.on('timeout', () => {
            const timeoutErr = new Error('Request timed out');
            timeoutErr.code = 'ETIMEDOUT';
            try { req.destroy(timeoutErr); } catch (_) {}
            finishReject(timeoutErr);
        });

        req.on('error', (reqErr) => {
            finishReject(reqErr);
        });

        if (signal && typeof signal.addEventListener === 'function') {
            abortHandler = () => {
                const abortErr = createAbortRequestError(signal);
                if (activeRes && typeof activeRes.destroy === 'function') {
                    try { activeRes.destroy(); } catch (_) {}
                }
                if (req) {
                    if (typeof req.destroy === 'function') {
                        try { req.destroy(abortErr); } catch (_) {}
                    } else if (typeof req.abort === 'function') {
                        try { req.abort(); } catch (_) {}
                    }
                }
                if (activeSocket && typeof activeSocket.destroy === 'function') {
                    try { activeSocket.destroy(); } catch (_) {}
                }
                finishReject(abortErr);
            };
            signal.addEventListener('abort', abortHandler, { once: true });
            if (signal.aborted) {
                abortHandler();
                return;
            }
        }

        if (!settled) {
            req.end();
        }
    });
}

async function safeFetchPublicUrl(rawUrl, options = {}) {
    if (options.responseType !== undefined && options.responseType !== 'text' && options.responseType !== 'buffer') {
        return {
            ok: false,
            blocked: false,
            abortFallbacks: true,
            code: 'ERR_INVALID_RESPONSE_TYPE',
            error: 'Tipo de resposta inválido',
            redirectCount: 0
        };
    }

    const signal = options.signal || null;
    const buildAbortedFetchResult = (hopCount, abortErr = null) => {
        const err = abortErr || createAbortRequestError(signal);
        const rawCode = (err && err.code) || 'ERR_ABORTED';
        const code = (rawCode === 'ESOCKETTIMEDOUT' || rawCode === 'ERR_REQUEST_TIMEOUT') ? 'ETIMEDOUT' : rawCode;
        return {
            ok: false,
            blocked: false,
            aborted: true,
            abortFallbacks: true,
            code,
            error: sanitizeNetworkErrorMessage(err, 'Requisição HTTP cancelada'),
            redirectCount: hopCount
        };
    };

    if (signal && signal.aborted) {
        return buildAbortedFetchResult(0);
    }

    const maxRedirects = Number.isInteger(options.maxRedirects) && options.maxRedirects >= 0
        ? options.maxRedirects
        : DEFAULT_MAX_REDIRECTS;

    let currentUrl = rawUrl;
    let initialNormalizedUrl = null;

    for (let hop = 0; hop <= maxRedirects; hop++) {
        if (signal && signal.aborted) {
            return buildAbortedFetchResult(hop);
        }
        const syntax = validatePublicHttpUrlSyntax(currentUrl, options);
        if (!syntax.valid) {
            return {
                ok: false,
                blocked: true,
                abortFallbacks: true,
                code: syntax.code,
                error: syntax.error,
                redirectCount: hop
            };
        }

        if (!initialNormalizedUrl) {
            initialNormalizedUrl = syntax.normalizedUrl;
        }

        if (typeof options.validateHopUrl === 'function') {
            let hopDecision;
            try {
                hopDecision = await options.validateHopUrl(syntax.normalizedUrl, {
                    url: syntax.normalizedUrl,
                    parsedUrl: syntax.parsedUrl,
                    hop,
                    isRedirect: hop > 0,
                    initialUrl: initialNormalizedUrl
                });
            } catch (hookErr) {
                return {
                    ok: false,
                    blocked: true,
                    abortFallbacks: true,
                    code: (hookErr && hookErr.code) || 'SSRF_HOP_REJECTED',
                    error: sanitizeNetworkErrorMessage(hookErr, 'Destino rejeitado pela política de segurança'),
                    redirectCount: hop
                };
            }

            const hopRejected = hopDecision === false || (
                hopDecision && typeof hopDecision === 'object' && (
                    hopDecision.ok === false ||
                    hopDecision.valid === false ||
                    hopDecision.allowed === false ||
                    hopDecision.blocked === true
                )
            );
            if (hopRejected) {
                const hookObj = hopDecision && typeof hopDecision === 'object' ? hopDecision : {};
                return {
                    ok: false,
                    blocked: hookObj.blocked !== undefined ? Boolean(hookObj.blocked) : true,
                    abortFallbacks: true,
                    code: hookObj.code || 'SSRF_HOP_REJECTED',
                    error: hookObj.error || 'Destino rejeitado pela política de segurança',
                    redirectCount: hop
                };
            }
        }

        if (signal && signal.aborted) {
            return buildAbortedFetchResult(hop);
        }

        const verified = await resolveAndVerifyPublicUrl(syntax.normalizedUrl, options);
        if (signal && signal.aborted) {
            return buildAbortedFetchResult(hop);
        }
        if (!verified.ok) {
            return {
                ok: false,
                blocked: true,
                abortFallbacks: true,
                code: verified.code,
                error: verified.error,
                redirectCount: hop
            };
        }

        let response;
        try {
            response = await performSingleVerifiedRequest(verified, options);
        } catch (err) {
            if (err && (err.blocked || err instanceof SsrfBlockedError)) {
                return {
                    ok: false,
                    blocked: true,
                    abortFallbacks: true,
                    code: err.code || 'SSRF_BLOCKED',
                    error: err.publicMessage || 'URL bloqueada por política de segurança',
                    redirectCount: hop
                };
            }
            if (isAbortSignalError(err, signal)) {
                return buildAbortedFetchResult(hop, err);
            }
            const errCode = (err && err.code) || 'FETCH_ERROR';
            const normalizedErrCode = (errCode === 'ESOCKETTIMEDOUT' || errCode === 'ERR_REQUEST_TIMEOUT')
                ? 'ETIMEDOUT'
                : (errCode === 'ERR_BUFFER_TOO_LARGE' ? 'ERR_RESPONSE_TOO_LARGE' : errCode);
            const shouldAbort = normalizedErrCode === 'ERR_RESPONSE_TOO_LARGE'
                || normalizedErrCode === 'ETIMEDOUT'
                || normalizedErrCode === 'ERR_INVALID_RESPONSE_ENCODING';
            return {
                ok: false,
                blocked: false,
                abortFallbacks: shouldAbort,
                code: normalizedErrCode,
                error: sanitizeNetworkErrorMessage(err),
                redirectCount: hop
            };
        }

        if (signal && signal.aborted) {
            return buildAbortedFetchResult(hop);
        }

        if (response.status >= 300 && response.status < 400) {
            if (response.missingLocation || !response.location) {
                return {
                    ok: false,
                    blocked: false,
                    abortFallbacks: true,
                    status: response.status,
                    code: 'ERR_REDIRECT_WITHOUT_LOCATION',
                    error: 'Redirecionamento HTTP sem destino válido',
                    redirectCount: hop
                };
            }

            if (hop >= maxRedirects) {
                return {
                    ok: false,
                    blocked: false,
                    abortFallbacks: true,
                    code: 'ERR_TOO_MANY_REDIRECTS',
                    error: 'Limite máximo de redirecionamentos excedido',
                    redirectCount: hop
                };
            }

            let nextUrl;
            try {
                nextUrl = new URL(response.location, verified.normalizedUrl).toString();
            } catch {
                return {
                    ok: false,
                    blocked: true,
                    abortFallbacks: true,
                    code: 'SSRF_INVALID_REDIRECT_URL',
                    error: 'URL de redirecionamento inválida',
                    redirectCount: hop
                };
            }

            currentUrl = nextUrl;
            continue;
        }

        if (response.status < 200 || response.status >= 400) {
            return {
                ok: false,
                blocked: false,
                abortFallbacks: false,
                status: response.status,
                code: `HTTP_${response.status}`,
                error: sanitizeNetworkErrorMessage({ message: `HTTP ${response.status}` }),
                redirectCount: hop
            };
        }

        return {
            ok: true,
            blocked: false,
            abortFallbacks: false,
            status: response.status,
            headers: response.headers,
            data: response.data,
            originalUrl: initialNormalizedUrl,
            finalUrl: verified.normalizedUrl,
            redirectCount: hop,
            pinnedAddress: verified.pinnedAddress,
            allAddresses: verified.allAddresses
        };
    }

    return {
        ok: false,
        blocked: false,
        abortFallbacks: true,
        code: 'ERR_TOO_MANY_REDIRECTS',
        error: 'Limite máximo de redirecionamentos excedido',
        redirectCount: maxRedirects
    };
}

function resolveSafeChatUrlPolicy({
    isPublicVisitor = false,
    trustedSalesUrl = null,
    requestedUrl = null,
    requestedPageUrl = null
} = {}, options = {}) {
    const cleanTrusted = typeof trustedSalesUrl === 'string' && trustedSalesUrl.trim()
        ? trustedSalesUrl.trim()
        : null;
    const cleanRequested = typeof requestedUrl === 'string' && requestedUrl.trim()
        ? requestedUrl.trim()
        : null;
    const cleanPageUrl = typeof requestedPageUrl === 'string' && requestedPageUrl.trim()
        ? requestedPageUrl.trim()
        : null;

    if (isPublicVisitor) {
        const attemptedOverride = Boolean(
            (cleanRequested && cleanRequested !== cleanTrusted) ||
            (cleanPageUrl && cleanPageUrl !== cleanTrusted)
        );

        if (!cleanTrusted) {
            return {
                url: null,
                trustedUrl: null,
                overrideBlocked: attemptedOverride,
                trustedUrlBlocked: false,
                code: attemptedOverride ? 'SSRF_VISITOR_URL_IGNORED' : null
            };
        }

        const trustedSyntax = validatePublicHttpUrlSyntax(cleanTrusted, options);
        if (!trustedSyntax.valid) {
            return {
                url: null,
                trustedUrl: null,
                overrideBlocked: attemptedOverride,
                trustedUrlBlocked: true,
                code: trustedSyntax.code,
                error: trustedSyntax.error
            };
        }

        return {
            url: trustedSyntax.normalizedUrl,
            trustedUrl: trustedSyntax.normalizedUrl,
            overrideBlocked: attemptedOverride,
            trustedUrlBlocked: false,
            code: null
        };
    }

    // Authenticated flow: prefer explicit request URL, then trusted assistant URL, then pageData URL
    const candidate = cleanRequested || cleanTrusted || cleanPageUrl || null;
    if (!candidate) {
        return {
            url: null,
            trustedUrl: cleanTrusted,
            overrideBlocked: false,
            syntaxBlocked: false,
            code: null
        };
    }

    const candidateSyntax = validatePublicHttpUrlSyntax(candidate, options);
    if (!candidateSyntax.valid) {
        return {
            url: null,
            trustedUrl: cleanTrusted,
            overrideBlocked: false,
            syntaxBlocked: true,
            code: candidateSyntax.code,
            error: candidateSyntax.error
        };
    }

    return {
        url: candidateSyntax.normalizedUrl,
        trustedUrl: cleanTrusted,
        overrideBlocked: false,
        syntaxBlocked: false,
        code: null
    };
}

const PAGE_DATA_URL_FIELDS = ['url', 'salesUrl', 'sales_url', '_originalUrl', 'originalUrl', 'sourceUrl'];
const PAGE_DATA_EXTRACTION_PROTECTED_KEYS = new Set([
    'url',
    'salesUrl',
    'sales_url',
    '_originalUrl',
    'originalUrl',
    'sourceUrl',
    'discoveredLinks',
    'blocked',
    'blockedCode',
    'aborted',
    'errorCode',
    'method',
    'error'
]);

function normalizeCandidateForComparison(val) {
    if (typeof val !== 'string') return '';
    const trimmed = val.trim();
    if (!trimmed) return '';
    try {
        return new URL(trimmed).toString();
    } catch {
        return trimmed;
    }
}

function buildBlockedUrlSet(candidates = []) {
    const set = new Set();
    for (const item of candidates) {
        if (typeof item !== 'string' || !item.trim()) continue;
        set.add(item.trim());
        const norm = normalizeCandidateForComparison(item);
        if (norm) set.add(norm);
    }
    return set;
}

function isUrlInBlockedSet(candidate, blockedSet) {
    if (!blockedSet || blockedSet.size === 0 || typeof candidate !== 'string') return false;
    const trimmed = candidate.trim();
    if (!trimmed) return false;
    if (blockedSet.has(trimmed)) return true;
    const norm = normalizeCandidateForComparison(trimmed);
    return Boolean(norm && blockedSet.has(norm));
}

function stripUrlFieldsFromNode(node, {
    clearAll = false,
    blockedSet = null,
    validateSyntax = false,
    depth = 0,
    seen = new WeakSet()
} = {}) {
    if (!node || typeof node !== 'object' || Array.isArray(node) || depth > 5 || seen.has(node)) {
        return node;
    }
    seen.add(node);

    for (const key of PAGE_DATA_URL_FIELDS) {
        const val = node[key];
        if (typeof val === 'string') {
            if (
                clearAll ||
                isUrlInBlockedSet(val, blockedSet) ||
                (validateSyntax && val.trim() !== '' && !validatePublicHttpUrlSyntax(val).valid)
            ) {
                delete node[key];
            }
        } else if (val !== undefined && clearAll) {
            delete node[key];
        }
    }

    if (node.contatos && typeof node.contatos === 'object' && !Array.isArray(node.contatos)) {
        if (Array.isArray(node.contatos.site)) {
            if (clearAll) {
                node.contatos.site = [];
            } else {
                node.contatos.site = node.contatos.site.filter((siteUrl) => {
                    if (typeof siteUrl !== 'string' || !siteUrl.trim()) return false;
                    if (isUrlInBlockedSet(siteUrl, blockedSet)) return false;
                    if (validateSyntax && !validatePublicHttpUrlSyntax(siteUrl).valid) return false;
                    return true;
                });
            }
        }
    }

    if (Array.isArray(node.discoveredLinks)) {
        if (clearAll) {
            delete node.discoveredLinks;
        } else {
            node.discoveredLinks = node.discoveredLinks.filter((lnk) => {
                if (typeof lnk !== 'string' || !lnk.trim()) return false;
                if (isUrlInBlockedSet(lnk, blockedSet)) return false;
                if (validateSyntax && !validatePublicHttpUrlSyntax(lnk).valid) return false;
                return true;
            });
        }
    }

    for (const nestedKey of ['context', 'pageData', 'metadata']) {
        if (node[nestedKey] && typeof node[nestedKey] === 'object') {
            stripUrlFieldsFromNode(node[nestedKey], {
                clearAll,
                blockedSet,
                validateSyntax: true,
                depth: depth + 1,
                seen
            });
        }
    }

    return node;
}

function cloneShallowStructuredPageData(rawPageData) {
    if (!rawPageData || typeof rawPageData !== 'object') return rawPageData;
    const cloned = { ...rawPageData };
    if (rawPageData.contatos && typeof rawPageData.contatos === 'object' && !Array.isArray(rawPageData.contatos)) {
        cloned.contatos = {
            ...rawPageData.contatos,
            ...(Array.isArray(rawPageData.contatos.site) ? { site: [...rawPageData.contatos.site] } : {})
        };
    }
    if (Array.isArray(rawPageData.discoveredLinks)) {
        cloned.discoveredLinks = [...rawPageData.discoveredLinks];
    }
    for (const nestedKey of ['context', 'pageData', 'metadata']) {
        if (rawPageData[nestedKey] && typeof rawPageData[nestedKey] === 'object' && !Array.isArray(rawPageData[nestedKey])) {
            cloned[nestedKey] = { ...rawPageData[nestedKey] };
        }
    }
    return cloned;
}

function prepareSanitizedChatPageData(rawPageData, urlPolicy = {}, isPublicVisitor = false) {
    if (!rawPageData || typeof rawPageData !== 'object') {
        return rawPageData;
    }

    const trustedUrl = urlPolicy && urlPolicy.trustedUrl ? urlPolicy.trustedUrl : null;
    const trustedBlocked = Boolean(urlPolicy && urlPolicy.trustedUrlBlocked);

    const processed = cloneShallowStructuredPageData(rawPageData);

    if (isPublicVisitor) {
        // Never allow visitor-supplied URL metadata (_originalUrl, salesUrl, context.url, contatos.site)
        stripUrlFieldsFromNode(rawPageData, { clearAll: true });
        stripUrlFieldsFromNode(processed, { clearAll: true });

        if (trustedBlocked) {
            processed.blocked = true;
            processed.blockedCode = urlPolicy.code || 'SSRF_BLOCKED';
            rawPageData.blocked = true;
            rawPageData.blockedCode = urlPolicy.code || 'SSRF_BLOCKED';
        } else if (trustedUrl) {
            processed.url = trustedUrl;
            processed.salesUrl = trustedUrl;
            if (processed.contatos && Array.isArray(processed.contatos.site)) {
                processed.contatos.site = [trustedUrl];
            }
            rawPageData.url = trustedUrl;
            rawPageData.salesUrl = trustedUrl;
        }
        return processed;
    }

    // Authenticated path: validate all URL-bearing fields and strip unsafe values on both copies
    stripUrlFieldsFromNode(rawPageData, { validateSyntax: true });
    stripUrlFieldsFromNode(processed, { validateSyntax: true });
    return processed;
}

function mergeChatExtractionResult({
    existingPageData = null,
    rawInputPageData = null,
    extractionResult = null,
    isPublicVisitor = false,
    urlPolicy = {},
    attemptedUrl = null
} = {}) {
    const extractionFailedOrBlocked = Boolean(
        extractionResult && (extractionResult.blocked || extractionResult.aborted)
    );

    if (extractionFailedOrBlocked) {
        const blockedCandidates = [
            attemptedUrl,
            urlPolicy && urlPolicy.trustedUrl,
            urlPolicy && urlPolicy.url,
            extractionResult && extractionResult.url,
            extractionResult && extractionResult._originalUrl,
            existingPageData && existingPageData.url,
            existingPageData && existingPageData.salesUrl,
            existingPageData && existingPageData._originalUrl,
            rawInputPageData && rawInputPageData.url,
            rawInputPageData && rawInputPageData.salesUrl,
            rawInputPageData && rawInputPageData._originalUrl
        ];
        if (existingPageData?.contatos?.site && Array.isArray(existingPageData.contatos.site)) {
            blockedCandidates.push(...existingPageData.contatos.site);
        }
        if (rawInputPageData?.contatos?.site && Array.isArray(rawInputPageData.contatos.site)) {
            blockedCandidates.push(...rawInputPageData.contatos.site);
        }

        const blockedSet = buildBlockedUrlSet(blockedCandidates);
        const merged = cloneShallowStructuredPageData(extractionResult);

        if (existingPageData && typeof existingPageData === 'object') {
            for (const [k, v] of Object.entries(existingPageData)) {
                if (PAGE_DATA_EXTRACTION_PROTECTED_KEYS.has(k)) continue;
                if (k === 'contatos' && v && typeof v === 'object' && !Array.isArray(v)) {
                    merged.contatos = {
                        ...v,
                        site: []
                    };
                    continue;
                }
                if (v !== undefined && v !== null && v !== '') {
                    merged[k] = v;
                }
            }
        }

        stripUrlFieldsFromNode(merged, { clearAll: true, blockedSet });
        if (existingPageData && typeof existingPageData === 'object') {
            stripUrlFieldsFromNode(existingPageData, { clearAll: true, blockedSet });
            existingPageData.blocked = Boolean(extractionResult.blocked);
            if (extractionResult.blockedCode) existingPageData.blockedCode = extractionResult.blockedCode;
            if (extractionResult.aborted) existingPageData.aborted = true;
        }
        if (rawInputPageData && typeof rawInputPageData === 'object') {
            stripUrlFieldsFromNode(rawInputPageData, { clearAll: true, blockedSet });
            rawInputPageData.blocked = Boolean(extractionResult.blocked);
            if (extractionResult.blockedCode) rawInputPageData.blockedCode = extractionResult.blockedCode;
            if (extractionResult.aborted) rawInputPageData.aborted = true;
        }

        merged.blocked = Boolean(extractionResult.blocked);
        if (extractionResult.blockedCode) merged.blockedCode = extractionResult.blockedCode;
        if (extractionResult.aborted) merged.aborted = true;
        if (extractionResult.errorCode) merged.errorCode = extractionResult.errorCode;

        return {
            processedPageData: merged,
            effectiveUrl: null,
            blockedOrAborted: true
        };
    }

    const merged = cloneShallowStructuredPageData(extractionResult || {});
    if (existingPageData && typeof existingPageData === 'object') {
        for (const [k, v] of Object.entries(existingPageData)) {
            if (v !== undefined && v !== null && v !== '') {
                merged[k] = v;
            }
        }
    }

    let safeExtractedUrl = null;
    if (extractionResult && typeof extractionResult.url === 'string' && extractionResult.url.trim()) {
        const extractedSyntax = validatePublicHttpUrlSyntax(extractionResult.url);
        if (extractedSyntax.valid) {
            safeExtractedUrl = extractedSyntax.normalizedUrl;
        }
    }

    if (isPublicVisitor) {
        const trustedUrl = urlPolicy && urlPolicy.trustedUrl ? urlPolicy.trustedUrl : null;
        const resolvedUrl = safeExtractedUrl || trustedUrl || null;
        stripUrlFieldsFromNode(merged, { validateSyntax: true });
        delete merged._originalUrl;
        delete merged.originalUrl;
        delete merged.sales_url;
        if (resolvedUrl) {
            merged.url = resolvedUrl;
            merged.salesUrl = trustedUrl || resolvedUrl;
        } else {
            delete merged.url;
            delete merged.salesUrl;
        }
        return {
            processedPageData: merged,
            effectiveUrl: resolvedUrl,
            blockedOrAborted: false
        };
    }

    stripUrlFieldsFromNode(merged, { validateSyntax: true });
    const authUrl = (typeof merged.url === 'string' && merged.url.trim())
        || safeExtractedUrl
        || (urlPolicy && urlPolicy.url)
        || null;
    return {
        processedPageData: merged,
        effectiveUrl: authUrl,
        blockedOrAborted: false
    };
}

/**
 * Sanitize a URL for operational logging (drops query params, credentials, and fragments).
 * @param {string} rawUrl
 * @returns {string}
 */
function sanitizeLogUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '[empty-url]';
    try {
        const parsed = new URL(rawUrl.trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return '[non-http-url]';
        }
        return `${parsed.origin}${parsed.pathname || '/'}`;
    } catch {
        return '[invalid-url]';
    }
}

/**
 * Redact embedded URLs (query strings, fragments, userinfo) and inline API keys in free-form log strings.
 * @param {string} rawText
 * @returns {string}
 */
function sanitizeLogUrlsInText(rawText) {
    if (typeof rawText !== 'string' || !rawText) return '';
    return rawText
        .replace(/https?:\/\/[^\s"'<>)\]]+/gi, (match) => sanitizeLogUrl(match))
        .replace(/\bLMV7-[A-Z0-9-]{6,}\b/gi, '[REDACTED_KEY]')
        .replace(/\blm_(?:live|test)_[A-Za-z0-9_-]{8,}\b/gi, '[REDACTED_KEY]');
}

/**
 * Strict same-origin check via parsed WHATWG URLs after SSRF syntax validation.
 * @param {string} urlA
 * @param {string} urlB
 * @returns {boolean}
 */
function isSameOrigin(urlA, urlB) {
    const a = validatePublicHttpUrlSyntax(urlA);
    const b = validatePublicHttpUrlSyntax(urlB);
    if (!a.valid || !b.valid) return false;
    return a.parsedUrl.origin === b.parsedUrl.origin;
}

/**
 * Central halt rule for extraction cascades (A7-B2A-R1 F-05/F-06).
 * Distinguishes primary target block/abort (halted=true) from partial secondary subpage failures.
 * @param {Object} outcome
 * @returns {{ halted: boolean, blocked: boolean, aborted: boolean, mainBlocked: boolean, secondaryBlocked: boolean, secondaryAborted: boolean, partialFailure: boolean, code: string|null, error: string|null }}
 */
function getExtractionSecurityState(outcome) {
    if (!outcome || typeof outcome !== 'object') {
        return {
            halted: false,
            blocked: false,
            aborted: false,
            mainBlocked: false,
            secondaryBlocked: false,
            secondaryAborted: false,
            partialFailure: false,
            code: null,
            error: null
        };
    }

    const partialFailure = Boolean(outcome.partialFailure);
    const mainBlocked = Boolean(outcome.mainBlocked || (outcome.blocked && !partialFailure));
    const secondaryBlocked = Boolean(outcome.secondaryBlocked || (outcome.blocked && partialFailure));
    const secondaryAborted = Boolean(outcome.secondaryAborted || ((outcome.aborted || outcome.abortFallbacks) && partialFailure && !outcome.mainAborted));
    const blocked = mainBlocked;
    const aborted = Boolean(outcome.mainAborted || mainBlocked || ((outcome.aborted || outcome.abortFallbacks) && !partialFailure));
    const halted = blocked || aborted;

    return {
        halted,
        blocked,
        aborted,
        mainBlocked,
        secondaryBlocked,
        secondaryAborted,
        partialFailure,
        code: (blocked ? outcome.blockedCode : null) || outcome.errorCode || outcome.code || (blocked ? 'SSRF_BLOCKED' : (aborted ? 'EXTRACTION_ABORTED' : null)),
        error: outcome.error || (Array.isArray(outcome.errors) && outcome.errors[0]) || null
    };
}

module.exports = {
    MAX_URL_LENGTH,
    DEFAULT_MAX_REDIRECTS,
    DEFAULT_TIMEOUT_MS,
    DEFAULT_MAX_RESPONSE_BYTES,
    DEFAULT_ALLOWED_PORTS,
    BLOCKED_PORTS,
    BLOCKED_HOSTNAMES,
    BLOCKED_HOSTNAME_SUFFIXES,
    PAGE_DATA_URL_FIELDS,
    SsrfBlockedError,
    normalizeHostname,
    ipv4ToInt,
    intToIpv4,
    isPrivateOrReservedIpv4Int,
    parseIpv6Groups,
    isPrivateOrReservedIp,
    validatePortPolicy,
    isBlockedHostname,
    validatePublicHttpUrlSyntax,
    createPinnedLookup,
    resolveAndVerifyPublicUrl,
    safeFetchPublicUrl,
    sanitizeNetworkErrorMessage,
    sanitizeLogUrl,
    sanitizeLogUrlsInText,
    isSameOrigin,
    getExtractionSecurityState,
    resolveSafeChatUrlPolicy,
    stripUrlFieldsFromNode,
    prepareSanitizedChatPageData,
    mergeChatExtractionResult
};
