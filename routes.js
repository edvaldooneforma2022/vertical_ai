/**
 * 🛣️ NOVAS ROTAS DE API - Link Mágico
 * Rotas para as novas funcionalidades implementadas
 */

const express = require('express');
const { DatabaseHelpers, USE_POSTGRES } = require('./database');
const {
    CacheManager,
    isRedisConnected,
    OPERATIONAL_CACHE_PREFIXES,
    validateOperationalCachePattern
} = require('./cache');
const { adminAuth } = require('./admin-routes');
const { redactSensitiveErrorMessage } = require('./lib/cache-credential-crypto');
const { verifyCredentialAndTenantInDb } = require('./api-key-manager');
const {
    resolveCanonicalChatbotOwnership,
    createCanonicalChatbotOwnershipMiddleware,
    resolveBillingApiKeyForOwner,
    createStrictDbQueryAdapter,
    mapCredentialFailure,
    isSafeResourceIdentifier,
    sanitizeContentDispositionSegment,
    isRecordActive,
    validateCheckoutReturnUrl,
    UUID_RE
} = require('./lib/chatbot-ownership');
const { webhookManager, WebhookEvents } = require('./webhooks');
const { billingManager, PLANS } = require('./billing');
const { analyticsManager } = require('./analytics');
const { llmOptimizer } = require('./llm-optimizer');
const { knowledgeBaseManager } = require('./knowledge-base');

// [FASE 1 — PLANO TÉCNICO 13/11/2026] Import de getLeadSystem REMOVIDO.
// O módulo lib/leads/lead-capture.js cria instâncias SEM singleton e SEM PostgreSQL.
// Leads agora são consultados via DatabaseHelpers (fonte canônica, PostgreSQL).

// ===== Feature Flags (Meus Assistentes) =====
let featureFlags = null;
try {
    const ffModule = require('./lib/feature-flags');
    featureFlags = ffModule.featureFlags;
} catch (e) {
    // Feature flags não disponível — rotas protegidas retornarão 403
}
const crypto = require('crypto');
const dns = require('dns');
const http = require('http');

/**
 * [FASE A.1 / A.2.4] Resolver identificador canônico da Knowledge Base.
 * Retorna "tenant_uuid__assistant_id" — identidade estável e imutável do assistente.
 * independente de API key, nome ou shortCode.
 * 
 * Prioridade de resolução:
 * 1. short_code → short_urls → tenant_uuid + assistant_id (via api_key)
 * 2. assistant_id (tenant_assistants.id) → tenant_uuid diretamente
 * 3. api_key → tenant_assistants → assistant_id + tenant_uuid
 * 
 * Quando a identidade não puder ser comprovada, retorna null (não há fallback
 * silencioso para o chatbotId original, pois isso fragmentaria o conhecimento
 * entre chaves diferentes para o mesmo assistente).
 */
async function resolveCanonicalKbKey(chatbotId, apiKey) {
    if (!chatbotId) return null;
    try {
        const identity = await DatabaseHelpers.getAssistantIdentity(apiKey, chatbotId);
        if (identity && identity.tenantUuid && identity.assistantId) {
            return `${identity.tenantUuid}__${identity.assistantId}`;
        }
    } catch (_) {}
    return null;
}
const https = require('https');
const net = require('net');

// ===== VALIDAÇÃO E PROTEÇÃO CONTRA SSRF EM WEBHOOKS (Grupo 3) =====
const ALLOWED_WEBHOOK_EVENTS = new Set([
    'conversation_started',
    'conversation_ended',
    'lead_captured',
    'keyword_detected',
    'message_sent',
    'message_received',
    '*'
]);

const BLOCKED_WEBHOOK_PORTS = new Set([
    21, 22, 23, 25, 53, 69, 110, 111, 135, 137, 138, 139, 143, 389,
    445, 465, 512, 513, 514, 587, 636, 873, 993, 995, 1433, 1521,
    2049, 2375, 2376, 3306, 3389, 5432, 5900, 6379, 9200, 9300,
    11211, 27017
]);

const BLOCKED_WEBHOOK_HOSTNAMES = new Set([
    'localhost',
    'localhost.localdomain',
    'metadata',
    'metadata.google.internal',
    'metadata.goog',
    'instance-data'
]);

const FORBIDDEN_WEBHOOK_HEADER_NAMES = new Set([
    'host',
    'connection',
    'content-length',
    'transfer-encoding',
    'te',
    'upgrade',
    'keep-alive',
    'proxy-authorization',
    'proxy-connection',
    'content-type',
    'x-webhook-signature',
    'x-webhook-event',
    'x-webhook-id'
]);

function ipv4ToInt(ip) {
    const parts = String(ip || '').split('.');
    if (parts.length !== 4) return null;
    let out = 0;
    for (let i = 0; i < 4; i++) {
        if (!/^\d{1,3}$/.test(parts[i])) return null;
        const octet = Number(parts[i]);
        if (octet < 0 || octet > 255) return null;
        out = ((out << 8) | octet) >>> 0;
    }
    return out;
}

function isPrivateOrReservedIpv4Int(num) {
    if (num === null || num === undefined) return true;
    const b0 = (num >>> 24) & 0xff;
    const b1 = (num >>> 16) & 0xff;
    const b2 = (num >>> 8) & 0xff;

    if (b0 === 0) return true;                                  // 0.0.0.0/8
    if (b0 === 10) return true;                                 // 10.0.0.0/8
    if (b0 === 100 && b1 >= 64 && b1 <= 127) return true;       // 100.64.0.0/10 (CGNAT / internal cloud)
    if (b0 === 127) return true;                                // 127.0.0.0/8 (loopback)
    if (b0 === 169 && b1 === 254) return true;                  // 169.254.0.0/16 (link-local & metadata)
    if (b0 === 172 && b1 >= 16 && b1 <= 31) return true;        // 172.16.0.0/12
    if (b0 === 192 && b1 === 0 && b2 === 0) return true;        // 192.0.0.0/24
    if (b0 === 192 && b1 === 0 && b2 === 2) return true;        // 192.0.2.0/24 (TEST-NET-1)
    if (b0 === 192 && b1 === 88 && b2 === 99) return true;      // 192.88.99.0/24 (6to4 relay)
    if (b0 === 192 && b1 === 168) return true;                  // 192.168.0.0/16
    if (b0 === 198 && (b1 === 18 || b1 === 19)) return true;    // 198.18.0.0/15
    if (b0 === 198 && b1 === 51 && b2 === 100) return true;     // 198.51.100.0/24 (TEST-NET-2)
    if (b0 === 203 && b1 === 0 && b2 === 113) return true;      // 203.0.113.0/24 (TEST-NET-3)
    if (b0 >= 224) return true;                                 // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
    return false;
}

function parseIpv6Groups(rawIp) {
    let ip = String(rawIp || '').trim();
    if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
    const zoneIdx = ip.indexOf('%');
    if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);
    if (!ip || ip.indexOf('::') !== ip.lastIndexOf('::')) return null;

    // Converter sufixo IPv4 embutido (ex.: ::ffff:127.0.0.1) em 2 grupos de 16 bits
    const lastColon = ip.lastIndexOf(':');
    if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
        const ipv4Int = ipv4ToInt(ip.slice(lastColon + 1));
        if (ipv4Int === null) return null;
        const hi = ((ipv4Int >>> 16) & 0xffff).toString(16);
        const lo = (ipv4Int & 0xffff).toString(16);
        ip = ip.slice(0, lastColon + 1) + `${hi}:${lo}`;
    }

    const halves = ip.split('::');
    if (halves.length === 1) {
        const parts = halves[0].split(':');
        if (parts.length !== 8 || parts.some(p => !/^[0-9a-fA-F]{1,4}$/.test(p))) return null;
        return parts.map(p => parseInt(p, 16));
    }
    const left = halves[0] ? halves[0].split(':') : [];
    const right = halves[1] ? halves[1].split(':') : [];
    if (left.some(p => !/^[0-9a-fA-F]{1,4}$/.test(p)) || right.some(p => !/^[0-9a-fA-F]{1,4}$/.test(p))) {
        return null;
    }
    const fill = 8 - (left.length + right.length);
    if (fill < 1) return null;
    return [
        ...left.map(p => parseInt(p, 16)),
        ...new Array(fill).fill(0),
        ...right.map(p => parseInt(p, 16))
    ];
}

function isPrivateOrReservedIp(rawIp) {
    if (typeof rawIp !== 'string' || !rawIp.trim()) return true;
    let ip = rawIp.trim();
    if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
    const zoneIdx = ip.indexOf('%');
    if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);

    const ipType = net.isIP(ip);
    if (ipType === 4) {
        return isPrivateOrReservedIpv4Int(ipv4ToInt(ip));
    }
    if (ipType !== 6) {
        return true;
    }

    const g = parseIpv6Groups(ip);
    if (!g) return true;

    const allZero = g.every(v => v === 0);
    if (allZero) return true;                                                       // ::/128 unspecified
    if (g.slice(0, 7).every(v => v === 0) && g[7] === 1) return true;               // ::1/128 loopback
    if ((g[0] & 0xfe00) === 0xfc00) return true;                                    // fc00::/7 ULA (fc00/fd00)
    if ((g[0] & 0xffc0) === 0xfe80) return true;                                    // fe80::/10 link-local
    if ((g[0] & 0xffc0) === 0xfec0) return true;                                    // fec0::/10 deprecated site-local
    if ((g[0] & 0xff00) === 0xff00) return true;                                    // ff00::/8 multicast
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true;     // 100::/64 discard
    if (g[0] === 0x2001 && g[1] === 0) return true;                                 // 2001::/32 Teredo
    if (g[0] === 0x2001 && g[1] === 0x0002 && g[2] === 0x0000) return true;         // 2001:2::/48 Benchmarking (RFC 5180)
    if (g[0] === 0x2001 && (g[1] & 0xfff0) === 0x0010) return true;                 // 2001:10::/28 ORCHIDv1 (RFC 4843)
    if (g[0] === 0x2001 && (g[1] & 0xfff0) === 0x0020) return true;                 // 2001:20::/28 ORCHIDv2 (RFC 7343)
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true;                            // 2001:db8::/32 documentation
    if (g[0] === 0x3fff && (g[1] & 0xf000) === 0x0000) return true;                 // 3fff::/20 documentation (RFC 9637)
    if (g[0] === 0x5f00) return true;                                               // 5f00::/16 SRv6 SIDs (RFC 9602)

    // ::ffff:0:0/96 (IPv4-mapped) e ::/96 (IPv4-compatible)
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && (g[5] === 0xffff || g[5] === 0)) {
        const embeddedIpv4 = ((g[6] << 16) | g[7]) >>> 0;
        return isPrivateOrReservedIpv4Int(embeddedIpv4);
    }
    // ::ffff:0:0:0/96 (IPv4-translated)
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xffff && g[5] === 0) {
        const embeddedIpv4 = ((g[6] << 16) | g[7]) >>> 0;
        return isPrivateOrReservedIpv4Int(embeddedIpv4);
    }
    // 2002::/16 (6to4)
    if (g[0] === 0x2002) {
        const embeddedIpv4 = ((g[1] << 16) | g[2]) >>> 0;
        return isPrivateOrReservedIpv4Int(embeddedIpv4);
    }
    // 64:ff9b::/96 e 64:ff9b:1::/48 (NAT64)
    if (g[0] === 0x0064 && g[1] === 0xff9b) return true;

    return false;
}

function validateWebhookUrlSyntax(rawUrl) {
    if (typeof rawUrl !== 'string') {
        return { valid: false, error: 'URL do webhook deve ser uma string válida' };
    }
    const trimmed = rawUrl.trim();
    if (!trimmed || trimmed.length > 2048) {
        return { valid: false, error: 'URL do webhook vazia ou muito longa (máximo 2048 caracteres)' };
    }
    if (/[\u0000-\u001F\u007F\s<>"'`\\]/.test(trimmed)) {
        return { valid: false, error: 'URL do webhook contém caracteres não permitidos' };
    }

    let parsed;
    try {
        parsed = new URL(trimmed);
    } catch (_) {
        return { valid: false, error: 'URL do webhook inválida' };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { valid: false, error: 'Protocolo não permitido. Utilize apenas HTTP ou HTTPS' };
    }
    if (parsed.username || parsed.password) {
        return { valid: false, error: 'Credenciais embutidas na URL não são permitidas' };
    }
    if (parsed.port) {
        const portNum = Number(parsed.port);
        if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535 || BLOCKED_WEBHOOK_PORTS.has(portNum)) {
            return { valid: false, error: 'Porta de destino não permitida para webhooks' };
        }
    }

    let hostname = String(parsed.hostname || '').toLowerCase();
    if (hostname.startsWith('[') && hostname.endsWith(']')) {
        hostname = hostname.slice(1, -1);
    }
    hostname = hostname.replace(/\.+$/, '');

    if (!hostname) {
        return { valid: false, error: 'Hostname de destino ausente na URL' };
    }
    if (
        BLOCKED_WEBHOOK_HOSTNAMES.has(hostname) ||
        hostname.endsWith('.localhost') ||
        hostname.endsWith('.local') ||
        hostname.endsWith('.internal') ||
        hostname.endsWith('.localdomain') ||
        hostname.endsWith('.arpa')
    ) {
        return { valid: false, error: 'Destino interno ou reservado não permitido (localhost/metadados)' };
    }

    const ipFamily = net.isIP(hostname);
    if (ipFamily !== 0) {
        if (isPrivateOrReservedIp(hostname)) {
            return { valid: false, error: 'Endereços IP privados, loopback ou reservados não são permitidos' };
        }
        return {
            valid: true,
            normalizedUrl: parsed.href,
            parsedUrl: parsed,
            hostname,
            isIpLiteral: true,
            ipFamily
        };
    }

    return {
        valid: true,
        normalizedUrl: parsed.href,
        parsedUrl: parsed,
        hostname,
        isIpLiteral: false,
        ipFamily: 0
    };
}

function defaultDnsLookupAll(hostname, options) {
    return new Promise((resolve, reject) => {
        dns.lookup(hostname, options, (err, addresses) => {
            if (err) return reject(err);
            resolve(addresses);
        });
    });
}

async function resolveAndVerifyPublicWebhookTarget(rawUrl, options = {}) {
    const syntax = validateWebhookUrlSyntax(rawUrl);
    if (!syntax.valid) {
        return { valid: false, blocked: true, error: syntax.error };
    }

    if (syntax.isIpLiteral) {
        return {
            valid: true,
            normalizedUrl: syntax.normalizedUrl,
            parsedUrl: syntax.parsedUrl,
            hostname: syntax.hostname,
            pinnedAddress: syntax.hostname,
            pinnedFamily: syntax.ipFamily,
            allAddresses: [{ address: syntax.hostname, family: syntax.ipFamily }]
        };
    }

    const dnsLookupFn = typeof options.dnsLookup === 'function' ? options.dnsLookup : defaultDnsLookupAll;
    let addresses;
    try {
        addresses = await dnsLookupFn(syntax.hostname, { all: true, verbatim: true });
    } catch (dnsErr) {
        if (options.allowUnresolvedHost === true) {
            return {
                valid: true,
                normalizedUrl: syntax.normalizedUrl,
                parsedUrl: syntax.parsedUrl,
                hostname: syntax.hostname,
                pinnedAddress: null,
                pinnedFamily: 0,
                allAddresses: [],
                dnsUnresolvedAtRegistration: true
            };
        }
        return {
            valid: false,
            blocked: true,
            error: `Falha ao resolver DNS do destino (${dnsErr && dnsErr.code ? dnsErr.code : 'DNS_ERROR'})`
        };
    }

    const list = Array.isArray(addresses) ? addresses : (addresses ? [addresses] : []);
    if (list.length === 0) {
        if (options.allowUnresolvedHost === true) {
            return {
                valid: true,
                normalizedUrl: syntax.normalizedUrl,
                parsedUrl: syntax.parsedUrl,
                hostname: syntax.hostname,
                pinnedAddress: null,
                pinnedFamily: 0,
                allAddresses: [],
                dnsUnresolvedAtRegistration: true
            };
        }
        return { valid: false, blocked: true, error: 'Resolução DNS não retornou endereços válidos' };
    }

    for (const entry of list) {
        const addr = entry && typeof entry === 'object' ? entry.address : entry;
        if (typeof addr !== 'string' || net.isIP(addr) === 0 || isPrivateOrReservedIp(addr)) {
            return {
                valid: false,
                blocked: true,
                error: 'Destino resolve para endereço IP interno, loopback ou reservado não permitido'
            };
        }
    }

    const first = list[0];
    const pinnedAddress = typeof first === 'object' ? first.address : first;
    const pinnedFamily = (typeof first === 'object' && first.family) ? first.family : (net.isIPv6(pinnedAddress) ? 6 : 4);

    return {
        valid: true,
        normalizedUrl: syntax.normalizedUrl,
        parsedUrl: syntax.parsedUrl,
        hostname: syntax.hostname,
        pinnedAddress,
        pinnedFamily,
        allAddresses: list
    };
}

function sanitizeWebhookHeaders(rawHeaders) {
    if (rawHeaders === undefined || rawHeaders === null) {
        return { valid: true, headers: {} };
    }
    if (typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) {
        return { valid: false, error: 'Cabeçalhos do webhook devem ser um objeto JSON' };
    }
    const entries = Object.entries(rawHeaders);
    if (entries.length > 20) {
        return { valid: false, error: 'Quantidade máxima de cabeçalhos customizados excedida (máximo 20)' };
    }
    const cleanHeaders = {};
    for (const [key, val] of entries) {
        if (typeof key !== 'string' || !/^[a-zA-Z0-9\-]{1,64}$/.test(key)) {
            return { valid: false, error: 'Nome de cabeçalho HTTP inválido no webhook' };
        }
        if (FORBIDDEN_WEBHOOK_HEADER_NAMES.has(key.toLowerCase())) {
            continue;
        }
        if (val === null || val === undefined || typeof val === 'object') {
            return { valid: false, error: `Valor inválido para cabeçalho ${key}` };
        }
        const strVal = String(val);
        if (/[\r\n\u0000-\u0008\u000B-\u001F\u007F]/.test(strVal) || strVal.length > 1024) {
            return { valid: false, error: `Valor de cabeçalho HTTP não permitido para ${key}` };
        }
        cleanHeaders[key] = strVal;
    }
    return { valid: true, headers: cleanHeaders };
}

function installWebhookSsrfGuard(manager) {
    if (!manager || manager._lmSsrfGuarded) return;
    manager._lmSsrfGuarded = true;

    const origRegisterWebhook = manager.registerWebhook.bind(manager);
    manager.registerWebhook = function guardedRegisterWebhook(chatbotId, eventType, url, config = {}) {
        if (!ALLOWED_WEBHOOK_EVENTS.has(eventType)) {
            throw new Error('Tipo de evento de webhook não permitido');
        }
        const urlCheck = validateWebhookUrlSyntax(url);
        if (!urlCheck.valid) {
            throw new Error(urlCheck.error);
        }
        const hdrCheck = sanitizeWebhookHeaders(config && config.headers);
        if (!hdrCheck.valid) {
            throw new Error(hdrCheck.error);
        }
        return origRegisterWebhook(chatbotId, eventType, urlCheck.normalizedUrl, {
            ...config,
            headers: hdrCheck.headers
        });
    };

    manager.sendWebhook = async function guardedSendWebhook(item) {
        const { webhook, eventType, data, attempts = 0 } = item || {};
        try {
            if (!webhook || typeof webhook.url !== 'string') {
                return { success: false, blocked: true, error: 'Configuração de webhook inválida', attempts: attempts + 1 };
            }

            const targetCheck = await resolveAndVerifyPublicWebhookTarget(webhook.url, {
                allowUnresolvedHost: false,
                dnsLookup: manager._dnsLookupFn
            });
            if (!targetCheck.valid) {
                console.warn(`🚫 [WEBHOOK-SSRF] Envio bloqueado no ponto de conexão (${webhook.id || 'sem-id'}): ${targetCheck.error}`);
                return {
                    success: false,
                    blocked: true,
                    error: targetCheck.error,
                    attempts: attempts + 1
                };
            }

            const hdrCheck = sanitizeWebhookHeaders(webhook.headers);
            const safeCustomHeaders = hdrCheck.valid ? hdrCheck.headers : {};
            const payloadObj = {
                event: eventType,
                chatbotId: webhook.chatbotId,
                timestamp: new Date().toISOString(),
                data: data
            };
            const payloadBody = JSON.stringify(payloadObj);
            const signature = manager.generateSignature(payloadObj, webhook.secret || '');

            const headers = {
                ...safeCustomHeaders,
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payloadBody, 'utf8'),
                'X-Webhook-Signature': signature,
                'X-Webhook-Event': String(eventType || ''),
                'X-Webhook-Id': String(webhook.id || '')
            };

            const parsedUrl = targetCheck.parsedUrl;
            const transport = parsedUrl.protocol === 'https:' ? https : http;
            const expectedHost = targetCheck.hostname;
            const pinnedAddress = targetCheck.pinnedAddress;
            const pinnedFamily = targetCheck.pinnedFamily;

            const pinnedLookup = (reqHost, opts, cb) => {
                if (typeof opts === 'function') {
                    cb = opts;
                    opts = {};
                }
                let normalizedReqHost = String(reqHost || '').toLowerCase();
                if (normalizedReqHost.startsWith('[') && normalizedReqHost.endsWith(']')) {
                    normalizedReqHost = normalizedReqHost.slice(1, -1);
                }
                normalizedReqHost = normalizedReqHost.replace(/\.+$/, '');
                if (normalizedReqHost !== expectedHost || !pinnedAddress || isPrivateOrReservedIp(pinnedAddress)) {
                    return cb(new Error('SSRF_PINNED_IP_REJECTED'));
                }
                if (opts && opts.all) {
                    return cb(null, [{ address: pinnedAddress, family: pinnedFamily }]);
                }
                return cb(null, pinnedAddress, pinnedFamily);
            };

            const httpResult = await new Promise((resolve, reject) => {
                const reqOpts = {
                    protocol: parsedUrl.protocol,
                    hostname: expectedHost,
                    port: parsedUrl.port ? Number(parsedUrl.port) : (parsedUrl.protocol === 'https:' ? 443 : 80),
                    path: `${parsedUrl.pathname}${parsedUrl.search}`,
                    method: 'POST',
                    headers,
                    agent: false,
                    lookup: pinnedLookup,
                    timeout: 10000
                };
                if (parsedUrl.protocol === 'https:') {
                    reqOpts.rejectUnauthorized = true;
                }

                const req = transport.request(reqOpts, (res) => {
                    const statusCode = res.statusCode || 0;
                    // Nunca seguir redirecionamentos HTTP (3xx) para prevenir bypass SSRF via Location
                    if (statusCode >= 300 && statusCode < 400) {
                        res.destroy();
                        return resolve({
                            blocked: true,
                            status: statusCode,
                            error: `Redirecionamento HTTP (${statusCode}) bloqueado para prevenção de SSRF`
                        });
                    }
                    res.resume();
                    res.on('end', () => {
                        resolve({ blocked: false, status: statusCode });
                    });
                });

                req.on('socket', (socket) => {
                    socket.on('connect', () => {
                        if (socket.remoteAddress && isPrivateOrReservedIp(socket.remoteAddress)) {
                            req.destroy(new Error('SSRF_SOCKET_PRIVATE_IP_BLOCKED'));
                        }
                    });
                });

                req.on('timeout', () => {
                    req.destroy(new Error('Webhook request timeout (10000ms)'));
                });

                req.on('error', reject);
                req.write(payloadBody);
                req.end();
            });

            if (httpResult.blocked) {
                console.warn(`🚫 [WEBHOOK-SSRF] ${httpResult.error} (${webhook.id || 'sem-id'})`);
                return {
                    success: false,
                    blocked: true,
                    status: httpResult.status,
                    statusCode: httpResult.status,
                    error: httpResult.error,
                    attempts: attempts + 1
                };
            }

            if (httpResult.status >= 200 && httpResult.status < 300) {
                const maskedUrl = `${targetCheck.parsedUrl.origin}${targetCheck.parsedUrl.pathname}${targetCheck.parsedUrl.search ? '?[REDACTED]' : ''}`;
                console.log(`✅ Webhook enviado com sucesso: ${eventType} -> ${maskedUrl}`);
                return {
                    success: true,
                    status: httpResult.status,
                    statusCode: httpResult.status,
                    attempts: attempts + 1
                };
            }

            throw new Error(`Request failed with status code ${httpResult.status}`);
        } catch (error) {
            console.error(`❌ Erro ao enviar webhook (tentativa ${attempts + 1}):`, error.message);

            if (error && (error.message === 'SSRF_PINNED_IP_REJECTED' || error.message === 'SSRF_SOCKET_PRIVATE_IP_BLOCKED')) {
                return {
                    success: false,
                    blocked: true,
                    error: 'Conexão bloqueada para prevenção de SSRF',
                    attempts: attempts + 1
                };
            }

            if (attempts < manager.retryAttempts) {
                console.log('🔄 Reagendando webhook para retry...');
                setTimeout(() => {
                    item.attempts = attempts + 1;
                    manager.queue.push(item);
                    if (!manager.processing) {
                        manager.processQueue();
                    }
                }, manager.retryDelay * (attempts + 1));
            } else {
                console.error(`❌ Webhook falhou após ${manager.retryAttempts} tentativas`);
            }

            return {
                success: false,
                error: error.message,
                attempts: attempts + 1
            };
        }
    };
}

installWebhookSsrfGuard(webhookManager);

/**
 * Configurar todas as novas rotas
 */
function setupRoutes(app) {
    installWebhookSsrfGuard(webhookManager);

    // ✅ P3.2-A: Middleware canônico de posse multi-tenant para mutações de Knowledge Base
    const requireKbWriteOwnership = createCanonicalChatbotOwnershipMiddleware({
        getDatabaseHelpers: () => DatabaseHelpers,
        paramName: 'chatbotId'
    });

    // ✅ P3.2-B: Middleware canônico compartilhado para leituras privadas parametrizadas por :chatbotId
    const requireCanonicalChatbotOwnership = requireKbWriteOwnership;

    function parseBoundedDaysParam(rawDays, defaultDays = 30) {
        if (rawDays === undefined || rawDays === null || rawDays === '') {
            return { valid: true, days: defaultDays };
        }
        const parsed = Number(rawDays);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 365) {
            return { valid: false, error: 'Parâmetro days inválido. Deve ser um inteiro entre 1 e 365.' };
        }
        return { valid: true, days: parsed };
    }

    const ALLOWED_SUBSCRIPTION_PLAN_IDS = new Set([
        'free',
        'starter',
        'pro',
        'business',
        'professional',
        'enterprise'
    ]);

    async function validateWebhookChatbotOwnership(req, res, chatbotId) {
        if (!chatbotId || typeof chatbotId !== 'string' || !chatbotId.trim() || chatbotId !== chatbotId.trim() || chatbotId.length > 128) {
            res.status(400).json({ success: false, error: 'Identificador de chatbot inválido' });
            return false;
        }

        const authenticatedApiKey = (typeof req.cliente?.apiKey === 'string' && req.cliente.apiKey.trim())
            ? req.cliente.apiKey.trim()
            : ((typeof req.session?.validatedApiKey === 'string' && req.session.validatedApiKey.trim())
                ? req.session.validatedApiKey.trim()
                : null);
        const authenticatedTenantId = (req.cliente?.id !== undefined && req.cliente?.id !== null && String(req.cliente.id).trim())
            ? String(req.cliente.id).trim()
            : ((req.session?.tenantId !== undefined && req.session?.tenantId !== null && String(req.session.tenantId).trim())
                ? String(req.session.tenantId).trim()
                : null);

        if (!authenticatedApiKey && !authenticatedTenantId) {
            res.status(401).json({ success: false, error: 'Autenticação obrigatória para gerenciar webhooks' });
            return false;
        }

        if ((authenticatedApiKey && chatbotId === authenticatedApiKey) ||
            (authenticatedTenantId && chatbotId === authenticatedTenantId)) {
            return true;
        }

        if (/^(?:LMV7-|lm_)/i.test(chatbotId)) {
            res.status(403).json({ success: false, error: 'Acesso negado a webhooks de outro tenant' });
            return false;
        }

        const hasGetShortUrl = DatabaseHelpers && typeof DatabaseHelpers.getShortUrl === 'function';
        const hasDbGet = DatabaseHelpers && typeof DatabaseHelpers.get === 'function';
        const hasGetAssistantById = DatabaseHelpers && typeof DatabaseHelpers.getAssistantById === 'function';

        if (!hasGetShortUrl && !hasDbGet) {
            console.error('❌ [WEBHOOK-OWNERSHIP] DatabaseHelpers indisponível para validar posse do chatbot');
            res.status(503).json({ success: false, error: 'Serviço de validação indisponível' });
            return false;
        }

        const recordBelongsToTenant = (record) => {
            if (!record) return false;
            const recordTenantId = (record.tenant_uuid !== undefined && record.tenant_uuid !== null && String(record.tenant_uuid).trim())
                ? String(record.tenant_uuid).trim()
                : null;
            const recordApiKey = (typeof record.api_key === 'string' && record.api_key.length > 0)
                ? record.api_key
                : null;

            // Se o registro possui tenant_uuid canônico, exigir authenticatedTenantId e validar estritamente por UUID
            if (recordTenantId) {
                if (!authenticatedTenantId) {
                    return false;
                }
                return recordTenantId === authenticatedTenantId;
            }

            // Sem tenant_uuid no registro (legado): exigir correspondência exata de API Key
            return Boolean(authenticatedApiKey && recordApiKey && recordApiKey === authenticatedApiKey);
        };

        try {
            if (hasGetShortUrl) {
                const shortRecord = await DatabaseHelpers.getShortUrl(chatbotId);
                if (shortRecord) {
                    if (!recordBelongsToTenant(shortRecord)) {
                        res.status(403).json({ success: false, error: 'Acesso negado a webhooks de outro tenant' });
                        return false;
                    }
                    if (shortRecord.status && shortRecord.status !== 'active') {
                        res.status(404).json({ success: false, error: 'Chatbot não encontrado ou inativo' });
                        return false;
                    }
                    return true;
                }
            }

            if (hasDbGet) {
                const chatbotRecord = await DatabaseHelpers.get(
                    'SELECT * FROM chatbots WHERE id = ? LIMIT 1',
                    [chatbotId]
                );
                if (chatbotRecord) {
                    if (!recordBelongsToTenant(chatbotRecord)) {
                        res.status(403).json({ success: false, error: 'Acesso negado a webhooks de outro tenant' });
                        return false;
                    }
                    if (chatbotRecord.status && chatbotRecord.status !== 'active') {
                        res.status(404).json({ success: false, error: 'Chatbot não encontrado ou inativo' });
                        return false;
                    }
                    return true;
                }

                const assistantRecord = await DatabaseHelpers.get(
                    'SELECT * FROM tenant_assistants WHERE id = ? LIMIT 1',
                    [chatbotId]
                );
                if (assistantRecord) {
                    if (!recordBelongsToTenant(assistantRecord)) {
                        res.status(403).json({ success: false, error: 'Acesso negado a webhooks de outro tenant' });
                        return false;
                    }
                    if (assistantRecord.status && assistantRecord.status !== 'active') {
                        res.status(404).json({ success: false, error: 'Chatbot não encontrado ou inativo' });
                        return false;
                    }
                    return true;
                }
            } else if (hasGetAssistantById && authenticatedApiKey) {
                const assistantRecord = await DatabaseHelpers.getAssistantById(authenticatedApiKey, chatbotId);
                if (assistantRecord && (!assistantRecord.status || assistantRecord.status === 'active')) {
                    return true;
                }
            }

            res.status(404).json({ success: false, error: 'Chatbot não encontrado ou acesso não autorizado' });
            return false;
        } catch (dbErr) {
            console.error('❌ [WEBHOOK-OWNERSHIP] Falha ao consultar propriedade do chatbot:', dbErr?.message || dbErr);
            res.status(503).json({ success: false, error: 'Erro ao validar propriedade do chatbot. Tente novamente.' });
            return false;
        }
    }

    // ===== ROTAS DE ANALYTICS =====

    // ===== ANALYTICS PROFISSIONAL PER-TENANT =====

    /**
     * GET /api/analytics/tenant
     * Retorna métricas de analytics do tenant para a aba "Analytics Profissional".
     * Requer autenticação via requireApiKey middleware.
     * UUID canônico obrigatório — sem fallback por credencial legada.
     *
     * Query params:
     *   days (opcional) — Período em dias: 7, 30 ou 90. Padrão: 30.
     *
     * Retorna:
     *   period.days         → Período selecionado
     *   period.from         → Data inicial (inclusiva, horário Brasília)
     *   period.to           → Data final (inclusiva, horário Brasília)
     *   metrics.totalMessages   → Total de mensagens trocadas no período
     *   metrics.activeLeads     → Leads distintos com ≥1 mensagem no período
     *   metrics.leadsCaptured   → Leads capturados (created_at) no período
     *   metrics.successRate     → % de leads capturados no período com email ou telefone válido
     */
    app.get('/api/analytics/tenant', async (req, res) => {
        const startMs = Date.now();
        try {
            // --- Identidade: UUID canônico (API Key é credencial, não identidade) ---
            const tenantUuid = req.cliente?.id || req.session?.tenantId || null;

            if (!tenantUuid) {
                return res.status(401).json({
                    success: false,
                    error: 'Identificação do tenant não disponível. Autentique-se novamente.'
                });
            }

            // --- Validar parâmetro de período ---
            const VALID_DAYS = [7, 30, 90];
            const daysParam = req.query.days !== undefined ? parseInt(req.query.days, 10) : 30;

            if (Number.isNaN(daysParam) || !VALID_DAYS.includes(daysParam)) {
                return res.status(400).json({
                    success: false,
                    error: 'Período inválido. Valores aceitos: 7, 30, 90.'
                });
            }

            // --- Calcular limites do período em horário de Brasília (UTC-3) ---
            // "Hoje" em Brasília: subtrair 3 horas do UTC atual
            const nowBrasilia = new Date(Date.now() - 3 * 60 * 60 * 1000);
            const toStr = nowBrasilia.toISOString().split('T')[0];

            // "from" inclusivo: hoje - (days - 1)
            const fromDate = new Date(nowBrasilia);
            fromDate.setDate(fromDate.getDate() - (daysParam - 1));
            const fromStr = fromDate.toISOString().split('T')[0];

            // Buckets diários ordenados para série temporal (fallback seguro: sempre daysParam entradas)
            const dailyBuckets = new Map();
            const DAY_MS = 24 * 60 * 60 * 1000;
            for (let i = 0; i < daysParam; i++) {
                const dayDate = new Date(fromDate.getTime() + i * DAY_MS);
                const dayKey = dayDate.toISOString().split('T')[0];
                dailyBuckets.set(dayKey, {
                    messages: 0,
                    userMessages: 0,
                    botMessages: 0,
                    leadsCaptured: 0,
                    activeLeadIds: new Set()
                });
            }

            // --- Buscar leads do tenant (exclusivamente por UUID) ---
            let leads;
            if (typeof DatabaseHelpers.getLeadsByTenant === 'function') {
                leads = await DatabaseHelpers.getLeadsByTenant(tenantUuid);
            } else {
                console.error('❌ [analytics/tenant] DatabaseHelpers.getLeadsByTenant não disponível');
                return res.status(503).json({
                    success: false,
                    error: 'Serviço de dados temporariamente indisponível.'
                });
            }

            // --- Single-pass: calcular todas as métricas e série diária em uma única iteração ---
            let totalMessages = 0;
            const activeLeadIds = new Set();
            let leadsCaptured = 0;
            let leadsWithContact = 0;

            for (const lead of leads) {
                // 1. Verificar se o lead foi capturado no período (para leadsCaptured e successRate)
                let leadCapturedInPeriod = false;
                const createdTs = lead.created_at;
                if (createdTs) {
                    const createdDate = new Date(createdTs);
                    if (!Number.isNaN(createdDate.getTime())) {
                        const createdBrasilia = new Date(createdDate.getTime() - 3 * 60 * 60 * 1000);
                        const createdStr = createdBrasilia.toISOString().split('T')[0];
                        if (createdStr >= fromStr && createdStr <= toStr) {
                            leadCapturedInPeriod = true;
                            leadsCaptured++;
                            const createdBucket = dailyBuckets.get(createdStr);
                            if (createdBucket) {
                                createdBucket.leadsCaptured++;
                            }

                            // Verificar contato válido (somente para leads capturados no período)
                            const email = lead.email;
                            const telefone = lead.telefone || lead.phone;
                            const hasValidEmail = email && email.trim() !== '' && email !== 'Não informado';
                            const hasValidPhone = telefone && telefone.trim() !== '' && telefone !== 'Não informado';
                            if (hasValidEmail || hasValidPhone) {
                                leadsWithContact++;
                            }
                        }
                    }
                }

                // 2. Iterar mensagens para totalMessages, activeLeads e série diária
                const convs = lead.conversations;
                if (!Array.isArray(convs)) continue;

                for (const entry of convs) {
                    if (!entry || !entry.timestamp) continue;

                    const entryDate = new Date(entry.timestamp);
                    if (Number.isNaN(entryDate.getTime())) continue;

                    const entryBrasilia = new Date(entryDate.getTime() - 3 * 60 * 60 * 1000);
                    const entryStr = entryBrasilia.toISOString().split('T')[0];

                    if (entryStr >= fromStr && entryStr <= toStr) {
                        totalMessages++;
                        activeLeadIds.add(lead.id);
                        const msgBucket = dailyBuckets.get(entryStr);
                        if (msgBucket) {
                            msgBucket.messages++;
                            if (entry.isUser) {
                                msgBucket.userMessages++;
                            } else {
                                msgBucket.botMessages++;
                            }
                            msgBucket.activeLeadIds.add(lead.id);
                        }
                    }
                }
            }

            const activeLeads = activeLeadIds.size;
            const successRate = leadsCaptured > 0
                ? Math.round((leadsWithContact / leadsCaptured) * 100)
                : 0;

            const dailySeries = Array.from(dailyBuckets.entries()).map(([date, bucket]) => ({
                date,
                messages: bucket.messages,
                userMessages: bucket.userMessages,
                botMessages: bucket.botMessages,
                activeLeads: bucket.activeLeadIds.size,
                leadsCaptured: bucket.leadsCaptured
            }));

            const durationMs = Date.now() - startMs;
            console.log(`📊 [analytics/tenant] ${tenantUuid.substring(0, 8)}...: ${totalMessages} msgs, ${activeLeads} ativos, ${leadsCaptured} capturados, ${successRate}% sucesso — ${durationMs}ms (${leads.length} leads)`);

            res.json({
                success: true,
                period: {
                    days: daysParam,
                    from: fromStr,
                    to: toStr
                },
                metrics: {
                    totalMessages,
                    activeLeads,
                    leadsCaptured,
                    successRate
                },
                series: {
                    daily: dailySeries
                }
            });

        } catch (error) {
            console.error('❌ [analytics/tenant] Erro fatal:', error);
            res.status(500).json({
                success: false,
                error: 'Erro interno ao processar analytics.'
            });
        }
    });

    /**
     * GET /api/analytics/:chatbotId
     * Obter analytics de um chatbot
     */
    app.get('/api/analytics/:chatbotId', requireCanonicalChatbotOwnership, async (req, res) => {
        try {
            const { chatbotId } = req.params;
            const daysCheck = parseBoundedDaysParam(req.query?.days, 30);
            if (!daysCheck.valid) {
                return res.status(400).json({
                    success: false,
                    error: daysCheck.error
                });
            }

            const summary = await analyticsManager.getSummary(chatbotId, daysCheck.days);

            res.json({
                success: true,
                chatbotId,
                period: `${daysCheck.days} dias`,
                analytics: summary
            });
        } catch (error) {
            const statusCode = error?.statusCode === 400 ? 400 : 500;
            console.error('❌ Erro ao obter analytics:', error);
            res.status(statusCode).json({
                success: false,
                error: statusCode === 400 ? error.message : 'Erro ao obter analytics'
            });
        }
    });

    /**
     * GET /api/analytics/:chatbotId/export
     * Exportar analytics para CSV
     */
    app.get('/api/analytics/:chatbotId/export', requireCanonicalChatbotOwnership, async (req, res) => {
        try {
            const { chatbotId } = req.params;
            const { startDate, endDate } = req.query;

            if (!startDate || !endDate) {
                return res.status(400).json({
                    success: false,
                    error: 'startDate e endDate são obrigatórios'
                });
            }

            const csv = await analyticsManager.exportToCSV(chatbotId, startDate, endDate);

            if (!csv) {
                return res.status(404).json({
                    success: false,
                    error: 'Nenhum dado encontrado para o período'
                });
            }

            const safeFilenameId = sanitizeContentDispositionSegment(chatbotId, 'export');
            res.setHeader('Content-Type', 'text/csv');
            res.setHeader('Content-Disposition', `attachment; filename="analytics-${safeFilenameId}.csv"`);
            res.send(csv);
        } catch (error) {
            const statusCode = error?.statusCode === 400 ? 400 : 500;
            console.error('❌ Erro ao exportar analytics:', error);
            res.status(statusCode).json({
                success: false,
                error: statusCode === 400 ? error.message : 'Erro ao exportar analytics'
            });
        }
    });

    // ===== ROTA: Estatísticas do Tenant para Dashboard =====
    // [FASE 1 — PLANO TÉCNICO 13/11/2026] Corrigido para usar:
    //   1. UUID canônico do tenant (req.cliente.id) — OBRIGATÓRIO
    //   2. DatabaseHelpers (PostgreSQL) em vez de lib/leads/lead-capture.js (JSON-only)
    //   3. Autenticação via requireApiKey middleware (sessão ou header X-API-Key)
    //   Sem UUID canônico, a rota rejeita a requisição.
    // [FASE 3 — 14/11/2026] Expandido para incluir conversationsToday e messagesToday.
    //   Warnings sanitizados (sem detalhes internos). Fonte única dos 3 cards principais.

    /**
     * GET /api/tenant-stats
     * Retorna estatísticas do tenant para o dashboard.
     * Requer autenticação via requireApiKey middleware (sessão ou header X-API-Key).
     * UUID canônico obrigatório — sem fallback por credencial legada.
     *
     * Retorna:
     *   stats.activeAssistants   → Card "Assistentes Ativos" (valor principal)
     *   stats.createdToday       → Card "Assistentes Ativos" (sub-indicador)
     *   stats.conversationsToday → Card "Leads Ativos Hoje" (valor principal — leads distintos com interação hoje)
     *   stats.messagesToday      → Card "Leads Ativos Hoje" (sub-indicador "Mensagens hoje")
     *   stats.totalLeads         → Card "Leads Capturados" (valor principal)
     *   stats.leadsToday         → Card "Leads Capturados" (sub-indicador)
     *   warnings[]               → Mensagens seguras sobre erros parciais (sem detalhes internos)
     */
    app.get('/api/tenant-stats', async (req, res) => {
        try {
            // [FASE 1] Resolver identidade exclusivamente pelo UUID canônico
            // O requireApiKey middleware já validou e definiu req.cliente e req.session
            const tenantUuid = req.cliente?.id || req.session?.tenantId || null;

            // Sem UUID canônico — rejeitar
            if (!tenantUuid) {
                return res.status(401).json({
                    success: false,
                    error: 'Identificação do tenant não disponível. Autentique-se novamente.'
                });
            }

            // apiKey da sessão validada — apenas para consulta de assistentes (short_urls)
            // que são indexados por api_key no banco, não por tenant UUID
            const apiKey = req.session?.validatedApiKey || null;

            let activeAssistants = 0;
            let createdToday = 0;
            let totalLeads = 0;
            let leadsToday = 0;
            let conversationsToday = 0;
            let messagesToday = 0;
            const warnings = [];

            // [FASE 3] Data de "hoje" em horário de Brasília (UTC-3)
            // Render roda em UTC; timestamps do banco estão em UTC.
            // Para o tenant brasileiro, "hoje" é UTC-3.
            const nowBrasilia = new Date(Date.now() - 3 * 60 * 60 * 1000);
            const todayStr = nowBrasilia.toISOString().split('T')[0];

            // --- Assistentes (short_urls indexados por api_key) ---
            try {
                if (apiKey) {
                    const shortUrls = await DatabaseHelpers.getShortUrlsByApiKey(apiKey);
                    // Filtrar apenas assistentes ativos (excluir soft-deleted)
                    const activeUrls = shortUrls.filter(s => s.status === 'active' || !s.status);
                    activeAssistants = activeUrls.length;

                    // Contar criados hoje (horário Brasília)
                    createdToday = activeUrls.filter(s => {
                        if (!s.created_at) return false;
                        const createdBrasilia = new Date(new Date(s.created_at).getTime() - 3 * 60 * 60 * 1000);
                        return createdBrasilia.toISOString().startsWith(todayStr);
                    }).length;
                }
            } catch (err) {
                console.warn('⚠️ [tenant-stats] Erro ao buscar assistentes:', err.message);
                warnings.push('Não foi possível carregar dados de assistentes. Tente novamente.');
            }

            // --- Leads e Conversas (PostgreSQL via DatabaseHelpers — exclusivamente por UUID) ---
            try {
                let leads;
                if (typeof DatabaseHelpers.getLeadsByTenant === 'function') {
                    leads = await DatabaseHelpers.getLeadsByTenant(tenantUuid);
                } else {
                    // getLeadsByTenant não disponível — erro explícito, não fallback por apiKey
                    console.error('❌ [tenant-stats] DatabaseHelpers.getLeadsByTenant não disponível');
                    leads = [];
                    warnings.push('Serviço de leads temporariamente indisponível.');
                }
                totalLeads = leads.length;

                // Contar leads de hoje (horário Brasília)
                leadsToday = leads.filter(l => {
                    const ts = l.created_at || l.timestamp || l.lastInteraction;
                    if (!ts) return false;
                    const tsBrasilia = new Date(new Date(ts).getTime() - 3 * 60 * 60 * 1000);
                    return tsBrasilia.toISOString().startsWith(todayStr);
                }).length;

                // [FASE 3] Contar leads ativos e mensagens de hoje
                // Formato em tenant_leads.conversations (JSONB):
                //   Array flat de objetos { timestamp, message, isUser }
                //   Cada entrada é uma mensagem individual, não uma conversa agrupada.
                //   "Leads Ativos Hoje" (conversationsToday) = leads distintos que tiveram ≥1 mensagem hoje.
                //   "Mensagens Hoje" (messagesToday) = total de mensagens trocadas hoje.
                const leadsWithConversationsToday = new Set();
                leads.forEach(lead => {
                    const convs = lead.conversations;
                    if (!Array.isArray(convs)) return;
                    convs.forEach(entry => {
                        if (!entry.timestamp) return;
                        try {
                            const entryBrasilia = new Date(new Date(entry.timestamp).getTime() - 3 * 60 * 60 * 1000);
                            if (entryBrasilia.toISOString().startsWith(todayStr)) {
                                messagesToday++;
                                leadsWithConversationsToday.add(lead.id);
                            }
                        } catch (_) {
                            // timestamp mal-formado — ignorar entrada
                        }
                    });
                });
                conversationsToday = leadsWithConversationsToday.size;

            } catch (err) {
                console.warn('⚠️ [tenant-stats] Erro ao buscar leads:', err.message);
                warnings.push('Não foi possível carregar dados de leads. Tente novamente.');
            }

            console.log(`📊 [tenant-stats] ${tenantUuid.substring(0, 8)}...: ${activeAssistants} assistants, ${totalLeads} leads, ${conversationsToday} convs today, ${messagesToday} msgs today`);

            const response = {
                success: true,
                stats: {
                    activeAssistants,
                    createdToday,
                    totalLeads,
                    leadsToday,
                    conversationsToday,
                    messagesToday
                }
            };

            // Incluir warnings apenas se existirem (não expõe detalhes internos)
            if (warnings.length > 0) {
                response.warnings = warnings;
            }

            res.json(response);

        } catch (error) {
            console.error('❌ [tenant-stats] Erro fatal:', error);
            res.status(500).json({
                success: false,
                error: 'Erro interno ao buscar estatísticas'
            });
        }
    });

    // ===== ROTAS DE WEBHOOKS =====

    /**
     * POST /api/webhooks/:chatbotId
     * Registrar novo webhook com validação estrita e prevenção a SSRF
     */
    app.post('/api/webhooks/:chatbotId', async (req, res) => {
        try {
            const { chatbotId } = req.params;
            if (!(await validateWebhookChatbotOwnership(req, res, chatbotId))) return;

            const { eventType, url, secret, headers } = req.body || {};

            if (!eventType || !url) {
                return res.status(400).json({
                    success: false,
                    error: 'eventType e url são obrigatórios'
                });
            }

            if (typeof eventType !== 'string' || !ALLOWED_WEBHOOK_EVENTS.has(eventType)) {
                return res.status(400).json({
                    success: false,
                    error: 'Tipo de evento inválido para webhook'
                });
            }

            const urlCheck = await resolveAndVerifyPublicWebhookTarget(url, {
                allowUnresolvedHost: true,
                dnsLookup: webhookManager._dnsLookupFn
            });
            if (!urlCheck.valid) {
                return res.status(400).json({
                    success: false,
                    error: urlCheck.error || 'URL do webhook inválida ou não permitida'
                });
            }

            if (secret !== undefined && secret !== null) {
                if (typeof secret !== 'string' || secret.length > 256 || /[\u0000-\u001F\u007F]/.test(secret)) {
                    return res.status(400).json({
                        success: false,
                        error: 'Secret do webhook inválido (máximo 256 caracteres)'
                    });
                }
            }

            const hdrCheck = sanitizeWebhookHeaders(headers);
            if (!hdrCheck.valid) {
                return res.status(400).json({
                    success: false,
                    error: hdrCheck.error
                });
            }

            const webhook = webhookManager.registerWebhook(chatbotId, eventType, urlCheck.normalizedUrl, {
                secret,
                headers: hdrCheck.headers
            });

            res.json({
                success: true,
                webhook
            });
        } catch (error) {
            console.error('❌ Erro ao registrar webhook:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao registrar webhook'
            });
        }
    });

    /**
     * GET /api/webhooks/:chatbotId
     * Listar webhooks de um chatbot
     */
    app.get('/api/webhooks/:chatbotId', async (req, res) => {
        try {
            const { chatbotId } = req.params;
            if (!(await validateWebhookChatbotOwnership(req, res, chatbotId))) return;

            const webhooks = webhookManager.listWebhooks(chatbotId);

            res.json({
                success: true,
                webhooks
            });
        } catch (error) {
            console.error('❌ Erro ao listar webhooks:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao listar webhooks'
            });
        }
    });

    /**
     * DELETE /api/webhooks/:chatbotId/:webhookId
     * Remover webhook
     */
    app.delete('/api/webhooks/:chatbotId/:webhookId', async (req, res) => {
        try {
            const { chatbotId, webhookId } = req.params;
            if (!(await validateWebhookChatbotOwnership(req, res, chatbotId))) return;

            const removed = webhookManager.removeWebhook(chatbotId, webhookId);

            if (removed) {
                res.json({
                    success: true,
                    message: 'Webhook removido com sucesso'
                });
            } else {
                res.status(404).json({
                    success: false,
                    error: 'Webhook não encontrado'
                });
            }
        } catch (error) {
            console.error('❌ Erro ao remover webhook:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao remover webhook'
            });
        }
    });

    /**
     * POST /api/webhooks/:chatbotId/:webhookId/test
     * Testar webhook com verificação SSRF no ponto de conexão
     */
    app.post('/api/webhooks/:chatbotId/:webhookId/test', async (req, res) => {
        try {
            const { chatbotId, webhookId } = req.params;
            if (!(await validateWebhookChatbotOwnership(req, res, chatbotId))) return;

            const webhooks = webhookManager.listWebhooks(chatbotId);
            const webhook = webhooks.find(w => w.id === webhookId);

            if (!webhook) {
                return res.status(404).json({
                    success: false,
                    error: 'Webhook não encontrado'
                });
            }

            const result = await webhookManager.testWebhook(webhook);
            if (result && result.blocked) {
                return res.status(400).json({
                    success: false,
                    blocked: true,
                    error: result.error,
                    result
                });
            }

            res.json({
                success: Boolean(result && result.success),
                result
            });
        } catch (error) {
            console.error('❌ Erro ao testar webhook:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao testar webhook'
            });
        }
    });

    // ===== ROTAS DE BILLING =====

    /**
     * GET /api/plans
     * Listar todos os planos disponíveis
     */
    app.get('/api/plans', (req, res) => {
        try {
            const plans = billingManager.listPlans();

            res.json({
                success: true,
                plans
            });
        } catch (error) {
            console.error('❌ Erro ao listar planos:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao listar planos'
            });
        }
    });

    /**
     * GET /api/subscription/:userId
     * Obter assinatura do usuário autenticado (propriedade canônica verificada)
     */
    app.get('/api/subscription/:userId', async (req, res) => {
        try {
            const { userId } = req.params;
            const ownership = await resolveCanonicalChatbotOwnership({
                req,
                candidateId: userId,
                DatabaseHelpers,
                allowResourceIds: false
            });
            if (!ownership.authorized) {
                return res.status(ownership.status).json({
                    success: false,
                    error: ownership.error
                });
            }

            if (!billingManager || typeof billingManager.getSubscription !== 'function') {
                return res.status(503).json({
                    success: false,
                    error: 'Serviço de billing indisponível'
                });
            }

            const billingResolution = await resolveBillingApiKeyForOwner(ownership, DatabaseHelpers);
            if (!billingResolution || !billingResolution.ok) {
                return res.status(billingResolution?.status || 422).json({
                    success: false,
                    error: billingResolution?.error || 'Credencial de faturamento indisponível'
                });
            }

            const billingKey = billingResolution.apiKey;
            const subscription = await billingManager.getSubscription(billingKey);
            const usage = await billingManager.getUsage(billingKey);
            const limits = await billingManager.getRemainingLimits(billingKey);

            res.json({
                success: true,
                subscription,
                usage,
                limits
            });
        } catch (error) {
            console.error('❌ Erro ao obter assinatura:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao obter assinatura'
            });
        }
    });

    /**
     * POST /api/subscription/:userId/upgrade
     * Fazer upgrade administrativo de plano (requer adminAuth / ADMIN_SECRET_KEY)
     */
    app.post('/api/subscription/:userId/upgrade', adminAuth, async (req, res) => {
        try {
            const { userId } = req.params;
            const { planId } = req.body || {};

            if (!isSafeResourceIdentifier(userId)) {
                return res.status(400).json({
                    success: false,
                    error: 'Identificador de usuário inválido'
                });
            }

            if (!planId || typeof planId !== 'string' || !ALLOWED_SUBSCRIPTION_PLAN_IDS.has(planId.trim())) {
                return res.status(400).json({
                    success: false,
                    error: 'planId inválido ou não suportado'
                });
            }

            if (!billingManager || typeof billingManager.upgradePlan !== 'function') {
                return res.status(503).json({
                    success: false,
                    error: 'Serviço de billing indisponível'
                });
            }

            const dbAdapter = createStrictDbQueryAdapter(DatabaseHelpers);
            if (!dbAdapter) {
                return res.status(503).json({
                    success: false,
                    error: 'Serviço de banco de dados indisponível para validar tenant alvo'
                });
            }

            let targetScope = null;
            try {
                const credRes = await verifyCredentialAndTenantInDb(dbAdapter, userId, { updateLastUsed: false });
                if (credRes.reasonCode !== 'KEY_NOT_FOUND') {
                    if (!credRes.valid) {
                        const mapped = mapCredentialFailure(credRes, false);
                        return res.status(mapped.status).json({
                            success: false,
                            error: mapped.error
                        });
                    }
                    targetScope = {
                        ownerTenantId: String(credRes.tenantId).trim(),
                        ownerApiKey: null
                    };
                } else if (UUID_RE.test(userId)) {
                    const tenantRowRes = await dbAdapter.query(
                        'SELECT id, status FROM tenants WHERE id = ? LIMIT 1',
                        [userId]
                    );
                    const tenantRecord = tenantRowRes.rows[0] || null;
                    if (tenantRecord) {
                        if (!isRecordActive(tenantRecord, 'tenants')) {
                            return res.status(403).json({
                                success: false,
                                error: 'Tenant alvo suspenso ou inativo'
                            });
                        }
                        targetScope = {
                            ownerTenantId: String(tenantRecord.id).trim(),
                            ownerApiKey: null
                        };
                    }
                }
            } catch (dbErr) {
                console.error('❌ [SUBSCRIPTION-UPGRADE] Erro ao validar tenant alvo no banco:', dbErr?.message || dbErr);
                return res.status(503).json({
                    success: false,
                    error: 'Erro ao validar tenant alvo no banco de dados'
                });
            }

            if (!targetScope) {
                return res.status(404).json({
                    success: false,
                    error: 'Tenant ou API Key alvo não encontrado'
                });
            }

            const billingResolution = await resolveBillingApiKeyForOwner(targetScope, DatabaseHelpers);
            if (!billingResolution || !billingResolution.ok) {
                return res.status(billingResolution?.status || 422).json({
                    success: false,
                    error: billingResolution?.error || 'Nenhuma API Key ativa vinculada ao tenant para upgrade'
                });
            }

            const subscription = await billingManager.upgradePlan(billingResolution.apiKey, planId.trim());

            res.json({
                success: true,
                subscription
            });
        } catch (error) {
            console.error('❌ Erro ao fazer upgrade:', error);
            res.status(500).json({
                success: false,
                error: error.message
            });
        }
    });

    /**
     * POST /api/subscription/:userId/checkout
     * Criar sessão de checkout (somente próprio tenant e origens de retorno permitidas)
     */
    app.post('/api/subscription/:userId/checkout', async (req, res) => {
        try {
            const { userId } = req.params;
            const { planId, successUrl, cancelUrl } = req.body || {};

            const ownership = await resolveCanonicalChatbotOwnership({
                req,
                candidateId: userId,
                DatabaseHelpers,
                allowResourceIds: false
            });
            if (!ownership.authorized) {
                return res.status(ownership.status).json({
                    success: false,
                    error: ownership.error
                });
            }

            if (!planId || !successUrl || !cancelUrl) {
                return res.status(400).json({
                    success: false,
                    error: 'planId, successUrl e cancelUrl são obrigatórios'
                });
            }

            if (typeof planId !== 'string' || !ALLOWED_SUBSCRIPTION_PLAN_IDS.has(planId.trim()) || planId.trim() === 'free') {
                return res.status(400).json({
                    success: false,
                    error: 'Plano inválido para checkout'
                });
            }

            const successCheck = validateCheckoutReturnUrl(successUrl);
            if (!successCheck.valid) {
                return res.status(400).json({
                    success: false,
                    error: `successUrl inválida: ${successCheck.error}`
                });
            }

            const cancelCheck = validateCheckoutReturnUrl(cancelUrl);
            if (!cancelCheck.valid) {
                return res.status(400).json({
                    success: false,
                    error: `cancelUrl inválida: ${cancelCheck.error}`
                });
            }

            if (!billingManager || typeof billingManager.createCheckoutSession !== 'function' || !billingManager.stripeEnabled) {
                return res.status(503).json({
                    success: false,
                    error: 'Serviço de checkout indisponível'
                });
            }

            const billingResolution = await resolveBillingApiKeyForOwner(ownership, DatabaseHelpers);
            if (!billingResolution || !billingResolution.ok) {
                return res.status(billingResolution?.status || 422).json({
                    success: false,
                    error: billingResolution?.error || 'Nenhuma API Key ativa vinculada ao tenant para checkout'
                });
            }

            const session = await billingManager.createCheckoutSession(
                billingResolution.apiKey,
                planId.trim(),
                successCheck.url,
                cancelCheck.url
            );

            res.json({
                success: true,
                sessionId: session.id,
                url: session.url
            });
        } catch (error) {
            console.error('❌ Erro ao criar checkout:', error);
            res.status(500).json({
                success: false,
                error: error.message
            });
        }
    });

    /**
     * POST /api/webhooks/stripe
     * Webhook do Stripe
     */
    app.post('/api/webhooks/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
        try {
            const sig = req.headers['stripe-signature'];
            const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

            if (!webhookSecret) {
                console.error('❌ STRIPE_WEBHOOK_SECRET não configurado');
                return res.status(500).send('Webhook secret not configured');
            }

            const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
            const event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);

            await billingManager.handleStripeWebhook(event);

            res.json({ received: true });
        } catch (error) {
            console.error('❌ Erro no webhook Stripe:', error);
            res.status(400).send(`Webhook Error: ${error.message}`);
        }
    });

    /**
     * GET /api/billing/limits
     * Obter limites de billing do tenant autenticado
     * SAFE PATCH - QA FIX: BUG-003
     */
    app.get('/api/billing/limits', async (req, res) => {
        try {
            // Obter API Key da sessão para identificar o tenant
            const apiKey = req.session?.validatedApiKey || req.headers['x-api-key'];

            if (!apiKey) {
                return res.status(401).json({
                    success: false,
                    error: 'Não autenticado'
                });
            }

            // Usar API Key como userId para o billingManager
            const userId = apiKey;

            const subscription = await billingManager.getSubscription(userId);
            const usage = billingManager.getUsage(userId);
            const limits = await billingManager.getRemainingLimits(userId);

            res.json({
                success: true,
                planName: subscription.plan?.name || 'Gratuito',
                planId: subscription.planId || 'free',
                limits: {
                    messages: {
                        limit: limits.messages?.limit ?? 100,
                        used: limits.messages?.used ?? 0,
                        remaining: limits.messages?.remaining ?? 100
                    },
                    extractions: {
                        limit: limits.extractions?.limit ?? 10,
                        used: limits.extractions?.used ?? 0,
                        remaining: limits.extractions?.remaining ?? 10
                    },
                    chatbots: {
                        limit: subscription.plan?.features?.maxChatbots ?? 1
                    }
                },
                usage: usage
            });
        } catch (error) {
            console.error('❌ Erro ao obter limites de billing:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao obter limites'
            });
        }
    });

    // ===== ROTAS DE KNOWLEDGE BASE =====

    /**
     * POST /api/knowledge/:chatbotId/faq
     * Adicionar FAQ
     */
    app.post('/api/knowledge/:chatbotId/faq', requireKbWriteOwnership, async (req, res) => {
        try {
            const { chatbotId } = req.params;
            const { question, answer, category } = req.body;
            const apiKey = req.cliente?.apiKey || req.session?.validatedApiKey || req.headers['x-api-key'] || req.body.apiKey;

            if (!question || !answer) {
                return res.status(400).json({
                    success: false,
                    error: 'question e answer são obrigatórios'
                });
            }

            // [FASE A2] Resolver identificador canônico da KB
            const kbKey = await resolveCanonicalKbKey(chatbotId, apiKey);
            if (!kbKey) {
                return res.status(400).json({
                    success: false,
                    error: 'Identidade do assistente não resolvida. Não é possível gravar conhecimento sem identidade canônica.'
                });
            }

            const faq = knowledgeBaseManager.addFAQ(kbKey, question, answer, category);

            res.json({
                success: true,
                faq
            });
        } catch (error) {
            console.error('❌ Erro ao adicionar FAQ:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao adicionar FAQ'
            });
        }
    });

    /**
     * PUT /api/knowledge/:chatbotId/faq/:faqId
     * Atualizar FAQ existente (pergunta, resposta, categoria, ativo)
     */
    app.put('/api/knowledge/:chatbotId/faq/:faqId', requireKbWriteOwnership, async (req, res) => {
        try {
            const { chatbotId, faqId } = req.params;
            const { question, answer, category, active } = req.body;
            const apiKey = req.cliente?.apiKey || req.session?.validatedApiKey || req.headers['x-api-key'] || req.body.apiKey;

            if (question === undefined && answer === undefined && category === undefined && active === undefined) {
                return res.status(400).json({
                    success: false,
                    error: 'Informe ao menos um campo para atualizar'
                });
            }

            const kbKey = await resolveCanonicalKbKey(chatbotId, apiKey);
            if (!kbKey) {
                return res.status(400).json({
                    success: false,
                    error: 'Identidade do assistente nao resolvida. Nao e possivel atualizar conhecimento sem identidade canonica.'
                });
            }

            const updated = await knowledgeBaseManager.updateFAQ(kbKey, faqId, { question, answer, category, active });
            if (!updated) {
                return res.status(404).json({
                    success: false,
                    error: 'FAQ nao encontrada'
                });
            }

            res.json({
                success: true,
                faq: updated
            });
        } catch (error) {
            console.error('❌ Erro ao atualizar FAQ:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao atualizar FAQ'
            });
        }
    });

    /**
     * POST /api/knowledge/:chatbotId/faqs/bulk
     * Adicionar múltiplas FAQs
     */
    app.post('/api/knowledge/:chatbotId/faqs/bulk', requireKbWriteOwnership, async (req, res) => {
        try {
            const { chatbotId } = req.params;
            const { faqs } = req.body;
            const apiKey = req.cliente?.apiKey || req.session?.validatedApiKey || req.body.apiKey;

            if (!Array.isArray(faqs)) {
                return res.status(400).json({
                    success: false,
                    error: 'faqs deve ser um array'
                });
            }

            // [FASE A2] Resolver identificador canônico da KB
            const kbKey = await resolveCanonicalKbKey(chatbotId, apiKey);
            if (!kbKey) {
                return res.status(400).json({
                    success: false,
                    error: 'Identidade do assistente não resolvida. Não é possível gravar conhecimento sem identidade canônica.'
                });
            }

            const addedFaqs = knowledgeBaseManager.addMultipleFAQs(kbKey, faqs);

            res.json({
                success: true,
                count: addedFaqs.length,
                faqs: addedFaqs
            });
        } catch (error) {
            console.error('❌ Erro ao adicionar FAQs:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao adicionar FAQs'
            });
        }
    });

    /**
     * POST /api/knowledge/:chatbotId/document
     * Adicionar documento
     */
    app.post('/api/knowledge/:chatbotId/document', requireKbWriteOwnership, async (req, res) => {
        try {
            const { chatbotId } = req.params;
            const { title, content, metadata } = req.body;
            const apiKey = req.cliente?.apiKey || req.session?.validatedApiKey || req.body.apiKey;

            if (!title || !content) {
                return res.status(400).json({
                    success: false,
                    error: 'title e content são obrigatórios'
                });
            }

            // [FASE A2] Resolver identificador canônico da KB
            const kbKey = await resolveCanonicalKbKey(chatbotId, apiKey);
            if (!kbKey) {
                return res.status(400).json({
                    success: false,
                    error: 'Identidade do assistente não resolvida. Não é possível gravar conhecimento sem identidade canônica.'
                });
            }

            const document = knowledgeBaseManager.addDocument(kbKey, title, content, metadata);

            res.json({
                success: true,
                document
            });
        } catch (error) {
            console.error('❌ Erro ao adicionar documento:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao adicionar documento'
            });
        }
    });

    /**
     * GET /api/knowledge/:chatbotId
     * Obter base de conhecimento completa
     */
    app.get('/api/knowledge/:chatbotId', requireCanonicalChatbotOwnership, async (req, res) => {
        try {
            const { chatbotId } = req.params;
            const apiKey = req.cliente?.apiKey || req.session?.validatedApiKey || req.body.apiKey;

            // [FASE A2] Resolver identificador canônico da KB
            const kbKey = await resolveCanonicalKbKey(chatbotId, apiKey);

            let kb = null;
            if (kbKey) {
                // SAFE PATCH - BUG-FAQ-003: Tentar PostgreSQL primeiro (persistente)
                kb = knowledgeBaseManager.getKnowledgeBase(kbKey);

                // Se não está em cache, tentar carregar do PostgreSQL diretamente
                if (!kb && knowledgeBaseManager.usePostgres) {
                    kb = await knowledgeBaseManager.loadFromPostgres(kbKey);
                }

                // Se ainda não existe, auto-inicializar com FAQs de exemplo
                if (!kb) {
                    kb = knowledgeBaseManager.initializeKnowledgeBase(kbKey);
                    console.log(`📚 [Knowledge] KB auto-inicializada para: ${kbKey.substring(0, 8)}...`);
                }
            }

            res.json({
                success: true,
                knowledgeBase: kb
            });
        } catch (error) {
            console.error('❌ Erro ao obter base de conhecimento:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao obter base de conhecimento'
            });
        }
    });

    /**
     * GET /api/knowledge/:chatbotId/stats
     * Obter estatísticas da base de conhecimento
     */
    app.get('/api/knowledge/:chatbotId/stats', requireCanonicalChatbotOwnership, async (req, res) => {
        try {
            const { chatbotId } = req.params;
            const apiKey = req.cliente?.apiKey || req.session?.validatedApiKey || req.body.apiKey;

            // [FASE A2] Resolver identificador canônico da KB
            const kbKey = await resolveCanonicalKbKey(chatbotId, apiKey);
            const stats = kbKey ? knowledgeBaseManager.getStats(kbKey) : {
                totalEntries: 0,
                sources: 0,
                faqs: 0,
                documents: 0,
                manualEntries: 0
            };

            res.json({
                success: true,
                stats
            });
        } catch (error) {
            console.error('❌ Erro ao obter estatísticas:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao obter estatísticas'
            });
        }
    });

    /**
     * DELETE /api/knowledge/:chatbotId/:entryType/:entryId
     * Remover entrada da base de conhecimento
     */
    app.delete('/api/knowledge/:chatbotId/:entryType/:entryId', requireKbWriteOwnership, async (req, res) => {
        try {
            const { chatbotId, entryType, entryId } = req.params;
            const apiKey = req.cliente?.apiKey || req.session?.validatedApiKey || req.body.apiKey;

            // [FASE A2] Resolver identificador canônico da KB
            const kbKey = await resolveCanonicalKbKey(chatbotId, apiKey);
            if (!kbKey) {
                return res.status(400).json({
                    success: false,
                    error: 'Identidade do assistente não resolvida. Não é possível remover conhecimento sem identidade canônica.'
                });
            }
            const removed = await knowledgeBaseManager.removeEntry(kbKey, entryId, entryType);

            if (removed) {
                res.json({
                    success: true,
                    message: 'Entrada removida com sucesso'
                });
            } else {
                res.status(404).json({
                    success: false,
                    error: 'Entrada não encontrada'
                });
            }
        } catch (error) {
            console.error('❌ Erro ao remover entrada:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao remover entrada'
            });
        }
    });

    // ===== ROTAS DE UPLOAD E GERENCIAMENTO DE DOCUMENTOS (FASE A3) =====

    /**
     * POST /api/knowledge/:chatbotId/document/upload
     * Enviar arquivo de documento (base64 em JSON) para processamento
     */
    app.post('/api/knowledge/:chatbotId/document/upload', requireKbWriteOwnership, async (req, res) => {
        try {
            const { chatbotId } = req.params;
            const { fileName, mimeType, fileData } = req.body;
            const apiKey = req.cliente?.apiKey || req.session?.validatedApiKey || req.body.apiKey;

            if (!fileName || !mimeType || !fileData) {
                return res.status(400).json({
                    success: false,
                    error: 'fileName, mimeType e fileData são obrigatórios'
                });
            }

            // [FASE A2] Resolver identificador canônico da KB
            const kbKey = await resolveCanonicalKbKey(chatbotId, apiKey);
            if (!kbKey) {
                return res.status(400).json({
                    success: false,
                    error: 'Identidade do assistente não resolvida. Não é possível fazer upload sem identidade canônica.'
                });
            }

            // Decodificar base64
            let fileBuffer;
            try {
                fileBuffer = Buffer.from(fileData, 'base64');
            } catch (decodeErr) {
                return res.status(400).json({
                    success: false,
                    error: 'fileData inválido (base64 esperado)'
                });
            }

            const result = await knowledgeBaseManager.addDocumentFromFile(
                kbKey, fileBuffer, fileName, mimeType, fileBuffer.length
            );

            res.json({
                success: true,
                document: result.document,
                textoExtraido: result.textoExtraido ? result.textoExtraido.substring(0, 500) : null,
                extraido: result.extraido,
                aviso: result.aviso,
                mensagem: result.extraido
                    ? 'Documento processado com sucesso'
                    : (result.aviso || 'Documento armazenado, mas texto não foi extraído')
            });
        } catch (error) {
            console.error('❌ Erro no upload de documento:', error);
            res.status(500).json({
                success: false,
                error: error.message || 'Erro ao processar documento'
            });
        }
    });

    /**
     * GET /api/knowledge/:chatbotId/documents
     * Listar documentos de um assistente
     */
    app.get('/api/knowledge/:chatbotId/documents', requireCanonicalChatbotOwnership, async (req, res) => {
        try {
            const { chatbotId } = req.params;
            const apiKey = req.cliente?.apiKey || req.session?.validatedApiKey || req.body.apiKey;

            // [FASE A2] Resolver identificador canônico da KB
            const kbKey = await resolveCanonicalKbKey(chatbotId, apiKey);
            const documents = kbKey ? knowledgeBaseManager.getDocumentList(kbKey) : [];

            res.json({
                success: true,
                documents
            });
        } catch (error) {
            console.error('❌ Erro ao listar documentos:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao listar documentos'
            });
        }
    });

    /**
     * DELETE /api/knowledge/:chatbotId/document/:docId
     * Excluir documento de um assistente
     */
    app.delete('/api/knowledge/:chatbotId/document/:docId', requireKbWriteOwnership, async (req, res) => {
        try {
            const { chatbotId, docId } = req.params;
            const apiKey = req.cliente?.apiKey || req.session?.validatedApiKey || req.body.apiKey;

            // [FASE A2] Resolver identificador canônico da KB
            const kbKey = await resolveCanonicalKbKey(chatbotId, apiKey);
            if (!kbKey) {
                return res.status(400).json({
                    success: false,
                    error: 'Identidade do assistente não resolvida. Não é possível excluir documento sem identidade canônica.'
                });
            }
            const removed = await knowledgeBaseManager.deleteDocument(kbKey, docId);

            if (removed) {
                res.json({
                    success: true,
                    message: 'Documento removido com sucesso'
                });
            } else {
                res.status(404).json({
                    success: false,
                    error: 'Documento não encontrado'
                });
            }
        } catch (error) {
            console.error('❌ Erro ao remover documento:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao remover documento'
            });
        }
    });

    /**
     * POST /api/knowledge/:chatbotId/document/:docId/replace
     * Substituir um documento existente de forma atômica (A2.7).
     * Body: { fileName, mimeType, fileData(base64) }
     */
    app.post('/api/knowledge/:chatbotId/document/:docId/replace', requireKbWriteOwnership, async (req, res) => {
        try {
            const { chatbotId, docId } = req.params;
            const { fileName, mimeType, fileData } = req.body;
            const apiKey = req.cliente?.apiKey || req.session?.validatedApiKey || req.body.apiKey;

            if (!fileName || !mimeType || !fileData) {
                return res.status(400).json({
                    success: false,
                    error: 'fileName, mimeType e fileData são obrigatórios'
                });
            }

            // [FASE A2] Resolver identificador canônico da KB
            const kbKey = await resolveCanonicalKbKey(chatbotId, apiKey);
            if (!kbKey) {
                return res.status(400).json({
                    success: false,
                    error: 'Identidade do assistente não resolvida. Não é possível substituir documento sem identidade canônica.'
                });
            }

            let fileBuffer;
            try {
                fileBuffer = Buffer.from(fileData, 'base64');
            } catch (decodeErr) {
                return res.status(400).json({
                    success: false,
                    error: 'fileData inválido (base64 esperado)'
                });
            }

            const result = await knowledgeBaseManager.replaceDocument(
                kbKey, docId, fileBuffer, fileName, mimeType, fileBuffer.length
            );

            if (!result) {
                return res.status(404).json({
                    success: false,
                    error: 'Documento não encontrado'
                });
            }

            res.json({
                success: true,
                document: result,
                mensagem: 'Documento substituído com sucesso'
            });
        } catch (error) {
            console.error('❌ Erro ao substituir documento:', error);
            res.status(500).json({
                success: false,
                error: error.message || 'Erro ao substituir documento'
            });
        }
    });

    /**
     * POST /api/assistant/sales-mode
     * Persistir sales_mode do assistente (A2.7).
     * Body: { salesMode, shortCode? | assistantId?, apiKey? }
     * Se shortCode/assistantId for informado, a autoria é resolvida por ele.
     * Sem identificador, exige exatamente um assistente ativo para a API key.
     */
    app.post('/api/assistant/sales-mode', async (req, res) => {
        try {
            const apiKey = req.cliente?.apiKey || req.session?.validatedApiKey || req.body?.apiKey;
            const { salesMode } = req.body || {};
            const requestedAssistant = req.body?.shortCode || req.body?.assistantId;
            const validModes = ['auto', 'manual', 'off'];

            if (!apiKey) {
                return res.status(401).json({ success: false, error: 'API key obrigatória' });
            }
            if (!validModes.includes(salesMode)) {
                return res.status(400).json({ success: false, error: 'salesMode inválido (auto|manual|off)' });
            }

            let assistantId = null;
            if (requestedAssistant) {
                const byShortCode = await DatabaseHelpers.getAssistantByShortCode(apiKey, requestedAssistant);
                if (byShortCode) {
                    assistantId = byShortCode.id;
                } else {
                    const byId = await DatabaseHelpers.getAssistantById(apiKey, requestedAssistant);
                    if (byId) assistantId = byId.id;
                }
            } else {
                assistantId = await DatabaseHelpers._resolveAssistantIdByApiKey(apiKey);
            }

            if (!assistantId) {
                return res.status(requestedAssistant ? 404 : 400).json({
                    success: false,
                    error: requestedAssistant
                        ? 'Assistente não encontrado para esta API key'
                        : 'Múltiplos assistentes ativos. Informe shortCode ou assistantId para definir o modo de vendas.'
                });
            }

            const updated = await DatabaseHelpers.updateAssistantSalesMode(assistantId, salesMode);
            if (!updated) {
                return res.status(400).json({ success: false, error: 'Falha ao persistir sales_mode' });
            }

            res.json({ success: true, salesMode: updated.sales_mode || salesMode, assistantId });
        } catch (error) {
            console.error('❌ Erro ao persistir sales_mode:', error);
            res.status(500).json({ success: false, error: 'Erro ao persistir sales_mode' });
        }
    });

    // ===== ROTAS DE OTIMIZAÇÃO LLM =====

    /**
     * GET /api/llm/stats/:chatbotId
     * Obter estatísticas de uso de LLM
     */
    app.get('/api/llm/stats/:chatbotId', requireCanonicalChatbotOwnership, (req, res) => {
        try {
            const { chatbotId } = req.params;
            const daysCheck = parseBoundedDaysParam(req.query?.days, 30);
            if (!daysCheck.valid) {
                return res.status(400).json({
                    success: false,
                    error: daysCheck.error
                });
            }

            const stats = llmOptimizer.getUsageStats(chatbotId, daysCheck.days);
            const savings = llmOptimizer.getSavingsSummary(chatbotId, daysCheck.days);
            const cacheStats = llmOptimizer.getScopedCacheStats(chatbotId);

            res.json({
                success: true,
                usage: stats,
                savings,
                cache: cacheStats
            });
        } catch (error) {
            console.error('❌ Erro ao obter estatísticas LLM:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao obter estatísticas'
            });
        }
    });

    // ===== ROTAS DE CACHE =====

    /**
     * GET /api/cache/stats
     * Obter estatísticas globais do cache (restrito a administrador via ADMIN_SECRET_KEY)
     */
    app.get('/api/cache/stats', adminAuth, async (req, res) => {
        try {
            const stats = await CacheManager.getCacheStats();

            return res.json({
                success: true,
                stats
            });
        } catch (error) {
            const statusCode = error?.status === 503 ? 503 : 500;
            console.error('❌ Erro ao obter estatísticas do cache:', error);
            return res.status(statusCode).json({
                success: false,
                error: statusCode === 503
                    ? 'Armazenamento de cache indisponível'
                    : 'Erro ao obter estatísticas',
                code: error?.code || (statusCode === 503 ? 'CACHE_UNAVAILABLE' : 'CACHE_INTERNAL_ERROR')
            });
        }
    });

    /**
     * POST /api/cache/clear
     * Limpar cache operacional (restrito a administrador via ADMIN_SECRET_KEY, sem FLUSHALL)
     */
    app.post('/api/cache/clear', adminAuth, async (req, res) => {
        try {
            const { pattern } = req.body || {};

            if (pattern !== undefined && pattern !== null && pattern !== '') {
                const check = validateOperationalCachePattern(pattern);
                if (!check.valid) {
                    return res.status(400).json({
                        success: false,
                        error: check.error,
                        code: 'INVALID_CACHE_PATTERN',
                        allowedNamespaces: OPERATIONAL_CACHE_PREFIXES
                    });
                }

                const cleared = await CacheManager.clearCacheByPattern(check.pattern);
                return res.json({
                    success: true,
                    message: 'Cache operacional limpo com sucesso',
                    pattern: check.pattern,
                    cleared
                });
            }

            const result = await CacheManager.clearOperationalCache();
            return res.json({
                success: true,
                message: 'Cache operacional limpo com sucesso',
                namespaces: result.namespaces,
                cleared: result.cleared
            });
        } catch (error) {
            if (error?.code === 'INVALID_CACHE_PATTERN') {
                return res.status(400).json({
                    success: false,
                    error: error.message,
                    code: 'INVALID_CACHE_PATTERN',
                    allowedNamespaces: OPERATIONAL_CACHE_PREFIXES
                });
            }
            const statusCode = error?.status === 503 ? 503 : 500;
            const clearedCount = Number.isFinite(error?.clearedCount) ? error.clearedCount : 0;
            const partialCleared = Boolean(error?.partialCleared || clearedCount > 0);
            const safeDetails = redactSensitiveErrorMessage(error?.message, 'Erro desconhecido ao limpar cache');
            console.error('❌ Erro ao limpar cache:', safeDetails);
            return res.status(statusCode).json({
                success: false,
                error: statusCode === 503 ? 'Armazenamento de cache indisponível' : 'Erro ao limpar cache',
                code: error?.code || (statusCode === 503 ? 'CACHE_UNAVAILABLE' : 'CACHE_INTERNAL_ERROR'),
                details: safeDetails,
                partialCleared,
                cleared: clearedCount,
                ...(error?.failedNamespace ? { failedNamespace: error.failedNamespace } : {})
            });
        }
    });

    // ===== ROTA DE STATUS DO SISTEMA =====

    /**
     * GET /api/system/status
     * Obter status de todos os sistemas
     */
    app.get('/api/system/status', async (req, res) => {
        try {
            const status = {
                server: 'online',
                timestamp: new Date().toISOString(),
                database: {
                    type: USE_POSTGRES ? 'PostgreSQL' : 'SQLite',
                    connected: true
                },
                cache: {
                    type: isRedisConnected() ? 'Redis' : 'In-Memory',
                    connected: true,
                    stats: await CacheManager.getCacheStats()
                },
                webhooks: webhookManager.getStats(),
                features: {
                    billing: !!process.env.STRIPE_SECRET_KEY,
                    webhooks: true,
                    analytics: true,
                    llmOptimization: true,
                    knowledgeBase: true
                }
            };

            res.json({
                success: true,
                status
            });
        } catch (error) {
            console.error('❌ Erro ao obter status:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao obter status'
            });
        }
    });

    // ===== ROTAS DE ASSISTENTES (Meus Assistentes) =====

    /**
     * GET /api/assistants
     * Listar assistentes do tenant (lê de short_urls)
     */
    app.get('/api/assistants', async (req, res) => {
        try {
            const apiKey = req.session?.validatedApiKey || req.query.apiKey;
            if (!apiKey) {
                return res.status(401).json({ success: false, error: 'API Key não fornecida' });
            }

            // Feature flag check (fallback seguro: permite acesso se flag indisponível)
            try {
                if (featureFlags && typeof featureFlags.isEnabled === 'function' && featureFlags.isEnabled('FEATURE_MEUS_ASSISTENTES') === false) {
                    return res.status(403).json({ success: false, error: 'Funcionalidade desabilitada' });
                }
            } catch (ffErr) {
                console.warn('🤖 [Assistentes] Feature flag check falhou, permitindo acesso (fallback):', ffErr.message);
            }

            const shortUrls = await DatabaseHelpers.getShortUrlsByApiKey(apiKey);

            // Filter active only and map to frontend format
            const assistants = shortUrls
                .filter(s => s.status === 'active' || !s.status)
                .map(s => ({
                    id: s.id,
                    shortCode: s.short_code,
                    name: s.robot_name || s.short_code,
                    shortUrl: `${req.protocol}://${req.get('host')}/s/${s.short_code}`,
                    salesUrl: s.sales_url || '',
                    instructions: s.instructions || '',
                    salesMode: s.sales_mode || 'auto',
                    accessCount: s.access_count || 0,
                    createdAt: s.created_at,
                    status: s.status || 'active'
                }));

            // SAFE PATCH - BUG-LEADS-002: Incluir contagem de leads do tenant (mesma fonte que /admin/leads)
            let totalLeads = 0;
            try {
                if (getLeadSystem) {
                    const tenantUuid = req.session?.tenantId;
                    if (!tenantUuid) {
                        return res.status(401).json({ success: false, error: "Tenant não autenticado" });
                    }
                    const validation = await validateApiKey(apiKey);
                    if (!validation.success) {
                        return res.status(validation.isInfraError ? 503 : 401).json({ success: false, error: validation.error || "Credencial inválida" });
                    }
                    if (String(validation.tenant.id) !== String(tenantUuid)) {
                        return res.status(401).json({ success: false, error: "Associação API key/tenant inválida" });
                    }
                    const leadSystem = getLeadSystem(apiKey, tenantUuid);
                    const leads = leadSystem.getLeads();
                    totalLeads = leads ? leads.length : 0;
                } else {
                    // Fallback: DatabaseHelpers
                    const leads = await DatabaseHelpers.getLeads(apiKey);
                    totalLeads = leads ? leads.length : 0;
                }
            } catch (leadsErr) {
                console.warn('⚠️ Erro ao buscar leads para assistentes:', leadsErr.message);
            }

            res.json({ success: true, assistants, total: assistants.length, totalLeads });
        } catch (error) {
            console.error('❌ Erro ao listar assistentes:', error);
            res.status(500).json({ success: false, error: 'Erro ao carregar assistentes' });
        }
    });

    /**
     * DELETE /api/assistants/:id
     * Remover assistente (soft-delete no short_urls)
     */
    app.delete('/api/assistants/:id', async (req, res) => {
        try {
            const apiKey = req.session?.validatedApiKey || req.query.apiKey;
            if (!apiKey) {
                return res.status(401).json({ success: false, error: 'API Key não fornecida' });
            }

            try {
                if (featureFlags && typeof featureFlags.isEnabled === 'function' && featureFlags.isEnabled('FEATURE_MEUS_ASSISTENTES') === false) {
                    return res.status(403).json({ success: false, error: 'Funcionalidade desabilitada' });
                }
            } catch (ffErr) {
                console.warn('🤖 [Assistentes] Feature flag check falhou, permitindo acesso (fallback):', ffErr.message);
            }

            const { id } = req.params;
            const removed = await DatabaseHelpers.deleteShortUrl(apiKey, id);

            if (!removed) {
                return res.status(404).json({ success: false, error: 'Assistente não encontrado' });
            }

            // Invalidar cache Redis do short_url removido
            if (removed.short_code) {
                try {
                    const { getCacheClient } = require('./cache');
                    const cacheClient = typeof getCacheClient === 'function' ? getCacheClient() : null;
                    if (cacheClient && typeof cacheClient.del === 'function') {
                        await cacheClient.del(`short_url:${removed.short_code}`);
                    }
                } catch (cacheDelErr) {
                    console.warn('⚠️ Falha ao invalidar cache de short_url removido:', cacheDelErr.message);
                }
            }

            // ===== 🧹 LIMPEZA COMPLETA DE DADOS ASSOCIADOS =====
            // Cada bloco em try/catch isolado — se um falhar, os demais continuam
            const cleanup = { leads: 0, whitelabel: false, appointments: 0, structuredLeads: 0, knowledgeBase: 0, crm: 0 };
            const robotName = removed.robot_name;
            const shortCode = removed.short_code;

            // 1. 🎯 Limpar Leads (JSON + PostgreSQL)
            try {
                if (getLeadSystem && robotName) {
                    const tenantUuid = req.session?.tenantId;
                    if (!tenantUuid) {
                        throw new Error('Tenant não autenticado');
                    }
                    const validation = await validateApiKey(apiKey);
                    if (!validation.success) {
                        throw new Error(validation.error || 'Credencial inválida');
                    }
                    if (String(validation.tenant.id) !== String(tenantUuid)) {
                        throw new Error('Associação API key/tenant inválida');
                    }
                    const leadSystem = getLeadSystem(apiKey, tenantUuid);
                    if (leadSystem && typeof leadSystem.deleteLeadsByRobotName === 'function') {
                        cleanup.leads = leadSystem.deleteLeadsByRobotName(robotName);
                    }
                }
            } catch (err) {
                console.warn('⚠️ Limpeza de leads falhou (não crítico):', err.message);
            }

            // 2. 🎨 Limpar Whitelabel
            try {
                const { whitelabelManager } = require('./whitelabel');
                if (whitelabelManager && typeof whitelabelManager.removeSettings === 'function') {
                    await whitelabelManager.removeSettings(apiKey);
                    cleanup.whitelabel = true;
                }
            } catch (err) {
                console.warn('⚠️ Limpeza de whitelabel falhou (não crítico):', err.message);
            }

            // 3. 📅 Limpar Agendamentos (PostgreSQL)
            try {
                const delApptQuery = USE_POSTGRES
                    ? `DELETE FROM tenant_appointments WHERE api_key = $1`
                    : `DELETE FROM tenant_appointments WHERE api_key = ?`;
                const apptResult = await DatabaseHelpers.run(delApptQuery, [apiKey]);
                cleanup.appointments = apptResult?.changes || 0;
            } catch (err) {
                console.warn('⚠️ Limpeza de agendamentos falhou (não crítico):', err.message);
            }

            // 4. 📋 Limpar Leads Estruturados (structured_leads)
            try {
                const { structuredLeadsManager } = require('./structured-leads');
                if (structuredLeadsManager && typeof structuredLeadsManager.removeSettings === 'function') {
                    await structuredLeadsManager.removeSettings(apiKey);
                }
                // Fallback direto no banco
                const delStructQuery = USE_POSTGRES
                    ? `DELETE FROM structured_leads WHERE chatbot_id = $1`
                    : `DELETE FROM structured_leads WHERE chatbot_id = ?`;
                const structResult = await DatabaseHelpers.run(delStructQuery, [apiKey]);
                cleanup.structuredLeads = structResult?.changes || 0;
            } catch (err) {
                // Tabela pode não existir — ignorar silenciosamente
                console.warn('⚠️ Limpeza de leads estruturados falhou (não crítico):', err.message);
            }

            // 5. 📚 Limpar Knowledge Base
            try {
                const { knowledgeBaseManager } = require('./knowledge-base');
                if (knowledgeBaseManager && typeof knowledgeBaseManager.deleteByAssistant === 'function') {
                    await knowledgeBaseManager.deleteByAssistant(apiKey);
                }
                // Fallback direto no banco
                const delKbQuery = USE_POSTGRES
                    ? `DELETE FROM knowledge_base WHERE chatbot_id = $1`
                    : `DELETE FROM knowledge_base WHERE chatbot_id = ?`;
                const kbResult = await DatabaseHelpers.run(delKbQuery, [apiKey]);
                cleanup.knowledgeBase = kbResult?.changes || 0;
            } catch (err) {
                console.warn('⚠️ Limpeza de Knowledge Base falhou (não crítico):', err.message);
            }

            // 6. 📊 Limpar CRM/Pipeline (leads CRM, atividades, deals, follow-up)
            try {
                // Buscar tenant_id via api_key
                const tenantQuery = USE_POSTGRES
                    ? `SELECT t.id FROM tenants t JOIN api_keys ak ON ak.tenant_id = t.id WHERE ak.key_hash = $1 LIMIT 1`
                    : `SELECT tenant_uuid as id FROM tenant_leads WHERE api_key = ? LIMIT 1`;
                const crypto = require('crypto');
                const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex');
                const tenantResult = await DatabaseHelpers.get(
                    USE_POSTGRES ? tenantQuery : tenantQuery.replace('$1', '?'),
                    USE_POSTGRES ? [keyHash] : [apiKey]
                );
                const tenantId = tenantResult?.id;

                if (tenantId) {
                    // Deletar follow-up jobs e logs primeiro (dependências)
                    try {
                        const delJobsQuery = USE_POSTGRES
                            ? `DELETE FROM followup_jobs WHERE tenant_id = $1`
                            : `DELETE FROM followup_jobs WHERE tenant_id = ?`;
                        await DatabaseHelpers.run(delJobsQuery, [tenantId]);
                    } catch (e) { /* tabela pode não existir */ }

                    try {
                        const delRulesQuery = USE_POSTGRES
                            ? `DELETE FROM followup_rules WHERE tenant_id = $1`
                            : `DELETE FROM followup_rules WHERE tenant_id = ?`;
                        await DatabaseHelpers.run(delRulesQuery, [tenantId]);
                    } catch (e) { /* tabela pode não existir */ }

                    // Deletar atividades CRM
                    try {
                        const delActQuery = USE_POSTGRES
                            ? `DELETE FROM crm_activities WHERE tenant_id = $1`
                            : `DELETE FROM crm_activities WHERE tenant_id = ?`;
                        await DatabaseHelpers.run(delActQuery, [tenantId]);
                    } catch (e) { /* tabela pode não existir */ }

                    // Deletar deals CRM
                    try {
                        const delDealsQuery = USE_POSTGRES
                            ? `DELETE FROM crm_deals WHERE tenant_id = $1`
                            : `DELETE FROM crm_deals WHERE tenant_id = ?`;
                        await DatabaseHelpers.run(delDealsQuery, [tenantId]);
                    } catch (e) { /* tabela pode não existir */ }

                    // Deletar leads CRM
                    try {
                        const delCrmLeadsQuery = USE_POSTGRES
                            ? `DELETE FROM crm_leads WHERE tenant_id = $1`
                            : `DELETE FROM crm_leads WHERE tenant_id = ?`;
                        const crmResult = await DatabaseHelpers.run(delCrmLeadsQuery, [tenantId]);
                        cleanup.crm = crmResult?.changes || 0;
                    } catch (e) { /* tabela pode não existir */ }

                    // Deletar stages e pipelines CRM
                    try {
                        const delStagesQuery = USE_POSTGRES
                            ? `DELETE FROM crm_stages WHERE pipeline_id IN (SELECT id FROM crm_pipelines WHERE tenant_id = $1)`
                            : `DELETE FROM crm_stages WHERE pipeline_id IN (SELECT id FROM crm_pipelines WHERE tenant_id = ?)`;
                        await DatabaseHelpers.run(delStagesQuery, [tenantId]);
                        const delPipelineQuery = USE_POSTGRES
                            ? `DELETE FROM crm_pipelines WHERE tenant_id = $1`
                            : `DELETE FROM crm_pipelines WHERE tenant_id = ?`;
                        await DatabaseHelpers.run(delPipelineQuery, [tenantId]);
                    } catch (e) { /* tabela pode não existir */ }

                    // Deletar automações e webhooks CRM
                    try {
                        await DatabaseHelpers.run(
                            USE_POSTGRES ? `DELETE FROM crm_automation_rules WHERE tenant_id = $1` : `DELETE FROM crm_automation_rules WHERE tenant_id = ?`,
                            [tenantId]
                        );
                        await DatabaseHelpers.run(
                            USE_POSTGRES ? `DELETE FROM crm_webhooks WHERE tenant_id = $1` : `DELETE FROM crm_webhooks WHERE tenant_id = ?`,
                            [tenantId]
                        );
                    } catch (e) { /* tabelas podem não existir */ }
                }
            } catch (err) {
                console.warn('⚠️ Limpeza de CRM/Pipeline falhou (não crítico):', err.message);
            }

            // 7. 🗄️ Limpar tenant_leads restantes no PostgreSQL (que não tenham robotName)
            try {
                if (USE_POSTGRES) {
                    const delAllLeadsQuery = `DELETE FROM tenant_leads WHERE api_key = $1`;
                    await DatabaseHelpers.run(delAllLeadsQuery, [apiKey]);
                }
            } catch (err) {
                console.warn('⚠️ Limpeza final de tenant_leads falhou (não crítico):', err.message);
            }

            console.log(`🗑️ EXCLUSÃO COMPLETA do assistente: ${robotName || shortCode} (tenant ${apiKey.substring(0, 8)}...)`, cleanup);
            res.json({
                success: true,
                message: 'Assistente e todos os dados associados removidos permanentemente',
                removedId: id,
                cleanup
            });
        } catch (error) {
            console.error('❌ Erro ao remover assistente:', error);
            res.status(500).json({ success: false, error: 'Erro ao remover assistente' });
        }
    });

    console.log('✅ Novas rotas de API configuradas');
}

module.exports = {
    setupRoutes,
    isPrivateOrReservedIp,
    validateWebhookUrlSyntax,
    resolveAndVerifyPublicWebhookTarget,
    sanitizeWebhookHeaders,
    resolveCanonicalKbKey
};
