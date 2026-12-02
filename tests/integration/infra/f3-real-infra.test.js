'use strict';

/**
 * FRENTE 3 — VALIDAÇÃO INTEGRADA COM POSTGRESQL 16 REAL E CACHE TCP/FALLBACK
 *
 * REGRAS DE SEGURANÇA E ESCOPO:
 * - Gated por RUN_F3_REAL_INFRA=true + F3_TEST_DATABASE_URL (skip seguro em `npm test` padrão).
 * - Valida estritamente que o destino PostgreSQL é isolado (127.0.0.1, porta != 5432, db === linkmagico_f3_test).
 * - Realiza validação REAL de PostgreSQL 16 (pg.Pool, database.js, transações, constraints, rollback, queries reais).
 * - Para Redis, como não há daemon redis-server instalado neste host Windows, o cliente REAL `redis@4.7.1`
 *   conecta via socket TCP loopback a um harness RESP2 efêmero em processo (127.0.0.1:<porta_ephemeral>) para
 *   exercitar o driver real (SETEX, GET, TTL, DEL, UNLINK, SCAN, isOpen/isReady, queda de socket e captura de comandos),
 *   claramente documentado como harness wire-protocol e NÃO como servidor Redis nativo.
 */

const net = require('net');
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');

const TEST_DB_URL = process.env.F3_TEST_DATABASE_URL || '';
const RUN_F3 = process.env.RUN_F3_REAL_INFRA === 'true' && Boolean(TEST_DB_URL);

function assertIsolatedTestPostgres(connectionString) {
    const parsed = new URL(connectionString);
    const dbName = parsed.pathname.replace(/^\/+/, '');
    const port = Number(parsed.port || 5432);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
        throw new Error(`Abortado: host não permitido em Frente 3 (${parsed.hostname})`);
    }
    if (port === 5432) {
        throw new Error('Abortado: proibido usar porta padrão 5432');
    }
    if (dbName !== 'linkmagico_f3_test') {
        throw new Error(`Abortado: banco permitido apenas linkmagico_f3_test (recebido ${dbName})`);
    }
}

/**
 * Harness minimalista RESP2 TCP em processo para exercitar `redis@4.7.1` real via socket.
 * Registra cada comando wire executado (para comprovar ausência de FLUSHALL e KEYS)
 * e preserva TTLs reais em segundos para validar migração preguiçosa e expiração.
 */
function createEphemeralResp2Server() {
    const store = new Map();
    const expiresAt = new Map();
    const wireCommands = [];
    const sockets = new Set();

    function purgeIfExpired(key) {
        if (!expiresAt.has(key)) return;
        if (Date.now() >= expiresAt.get(key)) {
            store.delete(key);
            expiresAt.delete(key);
        }
    }

    function globToRegex(pattern) {
        const esc = String(pattern || '*').replace(/[.+^${}()|[\]\\]/g, '\\$&');
        return new RegExp('^' + esc.replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
    }

    function encodeResp(val) {
        if (val === null) return Buffer.from('$-1\r\n');
        if (val instanceof Error) return Buffer.from(`-ERR ${val.message}\r\n`);
        if (typeof val === 'number') return Buffer.from(`:${Math.trunc(val)}\r\n`);
        if (Array.isArray(val)) {
            const parts = [Buffer.from(`*${val.length}\r\n`)];
            for (const item of val) {
                parts.push(encodeResp(item));
            }
            return Buffer.concat(parts);
        }
        if (typeof val === 'object' && val.simple) {
            return Buffer.from(`+${val.simple}\r\n`);
        }
        const buf = Buffer.from(String(val), 'utf8');
        return Buffer.concat([Buffer.from(`$${buf.length}\r\n`), buf, Buffer.from('\r\n')]);
    }

    function parseCommands(bufferState) {
        const commands = [];
        while (bufferState.buf.length > 0) {
            const buf = bufferState.buf;
            if (buf[0] !== 42) { // '*'
                const nl = buf.indexOf('\r\n');
                if (nl === -1) break;
                const line = buf.slice(0, nl).toString('utf8').trim();
                bufferState.buf = buf.slice(nl + 2);
                if (line) commands.push(line.split(/\s+/));
                continue;
            }
            const firstNl = buf.indexOf('\r\n');
            if (firstNl === -1) break;
            const argc = parseInt(buf.slice(1, firstNl).toString('utf8'), 10);
            let offset = firstNl + 2;
            const args = [];
            let incomplete = false;
            for (let i = 0; i < argc; i++) {
                if (offset >= buf.length || buf[offset] !== 36) { // '$'
                    incomplete = true;
                    break;
                }
                const lenNl = buf.indexOf('\r\n', offset);
                if (lenNl === -1) {
                    incomplete = true;
                    break;
                }
                const len = parseInt(buf.slice(offset + 1, lenNl).toString('utf8'), 10);
                const dataStart = lenNl + 2;
                const dataEnd = dataStart + len;
                if (dataEnd + 2 > buf.length) {
                    incomplete = true;
                    break;
                }
                args.push(buf.slice(dataStart, dataEnd).toString('utf8'));
                offset = dataEnd + 2;
            }
            if (incomplete) break;
            bufferState.buf = buf.slice(offset);
            commands.push(args);
        }
        return commands;
    }

    function executeCommand(args) {
        const cmd = String(args[0] || '').toUpperCase();
        wireCommands.push({ cmd, args: args.slice(1) });

        if (cmd === 'PING') return args[1] ? args[1] : { simple: 'PONG' };
        if (cmd === 'CLIENT' || cmd === 'SELECT' || cmd === 'AUTH') return { simple: 'OK' };
        if (cmd === 'HELLO') return new Error("unknown command 'HELLO'");
        if (cmd === 'QUIT') return { simple: 'OK' };

        if (cmd === 'SETEX') {
            const key = args[1];
            const sec = parseInt(args[2], 10);
            const val = args[3];
            store.set(key, val);
            if (Number.isFinite(sec) && sec > 0) expiresAt.set(key, Date.now() + sec * 1000);
            else expiresAt.delete(key);
            return { simple: 'OK' };
        }

        if (cmd === 'SET') {
            const key = args[1];
            const val = args[2];
            store.set(key, val);
            expiresAt.delete(key);
            for (let i = 3; i < args.length; i++) {
                const flag = String(args[i]).toUpperCase();
                if (flag === 'EX' && args[i + 1]) {
                    expiresAt.set(key, Date.now() + parseInt(args[i + 1], 10) * 1000);
                    i++;
                } else if (flag === 'PX' && args[i + 1]) {
                    expiresAt.set(key, Date.now() + parseInt(args[i + 1], 10));
                    i++;
                }
            }
            return { simple: 'OK' };
        }

        if (cmd === 'GET') {
            const key = args[1];
            purgeIfExpired(key);
            return store.has(key) ? store.get(key) : null;
        }

        if (cmd === 'TTL') {
            const key = args[1];
            purgeIfExpired(key);
            if (!store.has(key)) return -2;
            if (!expiresAt.has(key)) return -1;
            return Math.max(1, Math.ceil((expiresAt.get(key) - Date.now()) / 1000));
        }

        if (cmd === 'DEL' || cmd === 'UNLINK') {
            let deleted = 0;
            for (let i = 1; i < args.length; i++) {
                if (store.delete(args[i])) deleted++;
                expiresAt.delete(args[i]);
            }
            return deleted;
        }

        if (cmd === 'SCAN') {
            const cursor = parseInt(args[1] || '0', 10);
            let pattern = '*';
            let count = 100;
            for (let i = 2; i < args.length; i++) {
                const opt = String(args[i]).toUpperCase();
                if (opt === 'MATCH' && args[i + 1]) { pattern = args[i + 1]; i++; }
                else if (opt === 'COUNT' && args[i + 1]) { count = parseInt(args[i + 1], 10) || 100; i++; }
            }
            for (const k of Array.from(store.keys())) purgeIfExpired(k);
            const re = globToRegex(pattern);
            const matched = Array.from(store.keys()).filter((k) => re.test(k)).sort();
            const start = Number.isFinite(cursor) ? cursor : 0;
            const pageSize = Math.max(1, Math.min(count, 50));
            const batch = matched.slice(start, start + pageSize);
            const nextCursor = start + batch.length < matched.length ? String(start + batch.length) : '0';
            return [nextCursor, batch];
        }

        if (cmd === 'FLUSHALL' || cmd === 'FLUSHDB' || cmd === 'KEYS') {
            return new Error(`blocked command '${cmd}'`);
        }

        return new Error(`unsupported command '${cmd}'`);
    }

    const server = net.createServer((socket) => {
        sockets.add(socket);
        const state = { buf: Buffer.alloc(0) };
        socket.on('data', (chunk) => {
            state.buf = Buffer.concat([state.buf, chunk]);
            const cmds = parseCommands(state);
            for (const args of cmds) {
                const reply = executeCommand(args);
                socket.write(encodeResp(reply));
                if (String(args[0] || '').toUpperCase() === 'QUIT') {
                    socket.end();
                }
            }
        });
        socket.on('close', () => sockets.delete(socket));
        socket.on('error', () => sockets.delete(socket));
    });

    return {
        store,
        expiresAt,
        wireCommands,
        async start() {
            await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
            const addr = server.address();
            return { host: '127.0.0.1', port: addr.port, url: `redis://127.0.0.1:${addr.port}` };
        },
        async stop() {
            for (const s of sockets) {
                try { s.destroy(); } catch (_) {}
            }
            await new Promise((resolve) => server.close(() => resolve()));
        }
    };
}

const describeF3 = RUN_F3 ? describe : describe.skip;

describeF3('Frente 3 — Validação Integrada: PostgreSQL 16 Real + Driver redis@4.7.1 + Multi-Instância A/B', () => {
    const origEnv = { ...process.env };
    const TEST_KEY_MAIN = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const TEST_KEY_WRONG = 'abcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcd';
    const ADMIN_SECRET = 'f3-admin-secret-key-987654321';
    const FAKE_KEY_A = 'LMV7-F3REAL-AAAA-0001';
    const FAKE_KEY_B = 'LMV7-F3REAL-BBBB-0002';

    let resp2Harness;
    let resp2Info;
    let dbModule;
    let redisClientA;
    let redisClientB;
    let tenantAId;
    let tenantBId;

    beforeAll(async () => {
        assertIsolatedTestPostgres(TEST_DB_URL);

        process.env.NODE_ENV = 'test';
        process.env.DATABASE_URL = TEST_DB_URL;
        process.env.USE_POSTGRES = 'true';
        process.env.CACHE_CREDENTIAL_ENCRYPTION_KEY = TEST_KEY_MAIN;
        process.env.ADMIN_SECRET_KEY = ADMIN_SECRET;
        process.env.ADMIN_API_KEY = 'different-v8-key-do-not-use-for-cache';
        process.env.SESSION_SECRET = 'f3-session-secret';

        resp2Harness = createEphemeralResp2Server();
        resp2Info = await resp2Harness.start();
        process.env.REDIS_URL = resp2Info.url;
        process.env.USE_REDIS = 'true';

        jest.resetModules();
        dbModule = require('../../../database');
        await dbModule.initializeDatabase();
        // Aquecer 2 conexoes no pg.Pool para evitar timeout Windows cold-fork durante require pesado do Jest
        await Promise.all([dbModule.db.query('SELECT 1'), dbModule.db.query('SELECT 1')]);

        const redis = require('redis');
        redisClientA = redis.createClient({ url: resp2Info.url, socket: { reconnectStrategy: false } });
        redisClientB = redis.createClient({ url: resp2Info.url, socket: { reconnectStrategy: false } });
        await redisClientA.connect();
        await redisClientB.connect();

        // Seed synthetic tenants & api_keys into real PostgreSQL 16
        const hashA = crypto.createHash('sha256').update(FAKE_KEY_A).digest('hex');
        const hashB = crypto.createHash('sha256').update(FAKE_KEY_B).digest('hex');

        const insA = await dbModule.db.query(
            `INSERT INTO tenants (name, email, plan, status) VALUES ($1, $2, 'pro', 'active') RETURNING id`,
            ['Empresa F3 Alpha', 'alpha-f3@exemplo.test']
        );
        tenantAId = insA.rows[0].id;
        await dbModule.db.query(
            `INSERT INTO api_keys (tenant_id, tenant_uuid, key_value, key_hash, active) VALUES ($1, $1, $2, $3, true)`,
            [tenantAId, FAKE_KEY_A, hashA]
        );

        const insB = await dbModule.db.query(
            `INSERT INTO tenants (name, email, plan, status) VALUES ($1, $2, 'pro', 'active') RETURNING id`,
            ['Empresa F3 Beta', 'beta-f3@exemplo.test']
        );
        tenantBId = insB.rows[0].id;
        await dbModule.db.query(
            `INSERT INTO api_keys (tenant_id, tenant_uuid, key_value, key_hash, active) VALUES ($1, $1, $2, $3, true)`,
            [tenantBId, FAKE_KEY_B, hashB]
        );
    }, 30000);

    afterAll(async () => {
        try { if (redisClientA && redisClientA.isOpen) await redisClientA.quit(); } catch (_) {}
        try { if (redisClientB && redisClientB.isOpen) await redisClientB.quit(); } catch (_) {}
        try {
            const cacheModule = require('../../../cache');
            const c = cacheModule.getCacheClient && cacheModule.getCacheClient();
            if (c && typeof c.quit === 'function' && c.isOpen) await c.quit();
        } catch (_) {}
        try { if (resp2Harness) await resp2Harness.stop(); } catch (_) {}
        try {
            if (dbModule && dbModule.db && dbModule.db.pool) {
                await dbModule.db.pool.end();
            }
        } catch (_) {}

        for (const k of Object.keys(process.env)) {
            if (!(k in origEnv)) delete process.env[k];
        }
        Object.assign(process.env, origEnv);
    }, 15000);

    function buildIsolatedAppInstance(instanceClient, opts = {}) {
        const {
            encryptShortUrlCacheRecord,
            issuePublicChatToken,
            resolvePublicAssistantContext,
            createPublicAssistantMiddleware
        } = require('../../../lib/public-assistant-context');
        const { setupAdminRoutes } = require('../../../admin-routes');
        const { ShortUrlGenerator } = require('../../../short-url-generator');
        const { featureFlags } = require('../../../lib/feature-flags');
        const { adminAuth } = require('../../../admin-routes');
        const { CacheManager, OPERATIONAL_CACHE_PREFIXES } = require('../../../cache');

        const validateApiKeyRealPg = async (rawKey) => {
            try {
                const res = await dbModule.db.query(
                    `SELECT t.id, t.name, t.plan, t.status, ak.key_value
                     FROM api_keys ak
                     JOIN tenants t ON t.id = ak.tenant_id
                     WHERE ak.key_value = $1 AND ak.active = true
                     LIMIT 1`,
                    [rawKey]
                );
                if (!res.rows || res.rows.length === 0) {
                    return { success: false, reasonCode: 'INVALID_KEY', error: 'API Key inválida' };
                }
                const row = res.rows[0];
                if (row.status !== 'active') {
                    return { success: false, reasonCode: 'TENANT_SUSPENDED', tenant: row };
                }
                return { success: true, tenant: { id: row.id, name: row.name, plan: row.plan, status: row.status, apiKey: row.key_value } };
            } catch (_err) {
                return { success: false, isInfraError: true, reasonCode: 'DB_UNAVAILABLE', error: 'Erro no banco' };
            }
        };

        const instanceCacheManager = {
            get: async (k) => (instanceClient ? instanceClient.get(k) : null),
            set: async (k, v, ttl = 3600) => (instanceClient ? instanceClient.setEx(k, ttl, v) : null),
            del: async (k) => (instanceClient ? instanceClient.del(k) : 0)
        };

        const instanceApp = express();
        instanceApp.use(express.json());
        instanceApp.use((req, _res, next) => {
            const key = req.headers['x-test-session-key'];
            const tid = req.headers['x-test-session-tenant'];
            req.session = key ? { validatedApiKey: key, tenantId: tid } : {};
            next();
        });

        const encOpt = Object.prototype.hasOwnProperty.call(opts, 'encryptionKey')
            ? { encryptionKey: opts.encryptionKey }
            : {};

        instanceApp.use(createPublicAssistantMiddleware({
            featureFlags,
            CacheManager: instanceCacheManager,
            cacheClient: instanceClient,
            getCacheClient: () => instanceClient,
            DatabaseHelpers: dbModule.DatabaseHelpers,
            ShortUrlGenerator,
            validateApiKey: validateApiKeyRealPg,
            ...encOpt
        }));

        // Subset representativo dos endpoints de aplicação real (criação, link público, chat, cache admin, admin billing)
        instanceApp.post('/api/create-short-url', async (req, res) => {
            try {
                const apiKey = req.session?.validatedApiKey || req.body?.apiKey;
                const val = await validateApiKeyRealPg(apiKey);
                if (!val.success) return res.status(401).json({ success: false, error: 'Unauthorized' });

                const { robotName, salesUrl, instructions } = req.body;
                const shortCode = await ShortUrlGenerator.generateUnique((c) => dbModule.DatabaseHelpers.shortCodeExists(c));
                const longUrl = `/chatbot?name=${encodeURIComponent(robotName || 'Bot')}&wlId=${shortCode}`;

                await dbModule.DatabaseHelpers.createShortUrl(apiKey, {
                    shortCode,
                    longUrl,
                    robotName,
                    salesUrl,
                    instructions: instructions || '',
                    metadata: { createdVia: 'f3-test' }
                });
                await dbModule.db.query(
                    `UPDATE short_urls SET tenant_uuid = $1 WHERE short_code = $2`,
                    [val.tenant.id, shortCode]
                );

                const encShort = encryptShortUrlCacheRecord(shortCode, {
                    short_code: shortCode,
                    api_key: apiKey,
                    tenant_uuid: val.tenant.id,
                    long_url: longUrl,
                    robot_name: robotName,
                    sales_url: salesUrl,
                    instructions: instructions || '',
                    status: 'active'
                }, encOpt);
                if (!encShort.ok) {
                    return res.status(503).json({ success: false, code: encShort.code });
                }
                await instanceCacheManager.set(`short_url:${shortCode}`, encShort.serialized, 3600);
                return res.json({ success: true, shortCode, longUrl });
            } catch (_e) {
                return res.status(500).json({ success: false, error: 'Erro interno' });
            }
        });

        instanceApp.get('/l/:shortCode', async (req, res) => {
            const ctx = await resolvePublicAssistantContext(req.params.shortCode, {
                CacheManager: instanceCacheManager,
                cacheClient: instanceClient,
                getCacheClient: () => instanceClient,
                DatabaseHelpers: dbModule.DatabaseHelpers,
                ShortUrlGenerator,
                validateApiKey: validateApiKeyRealPg,
                ...encOpt
            });
            if (!ctx.valid) {
                return res.status(ctx.status || 404).send(ctx.status === 503 ? 'Serviço indisponível' : 'Não encontrado');
            }
            await dbModule.DatabaseHelpers.updateShortUrlAccess(req.params.shortCode);
            return res.redirect(302, `/chatbot?wlId=${req.params.shortCode}&name=${encodeURIComponent(ctx.robotName)}`);
        });

        instanceApp.get('/chat.html', async (req, res) => {
            const apiKey = String(req.query.apiKey || '');
            const val = await validateApiKeyRealPg(apiKey);
            if (!val.success) return res.status(401).json({ success: false });
            const issued = await issuePublicChatToken(
                { tenantId: val.tenant.id, apiKey },
                { cacheClient: instanceClient, ...encOpt }
            );
            if (!issued.issued) return res.status(503).json({ success: false, code: issued.reasonCode });
            return res.json({ success: true, publicChatToken: issued.token });
        });

        instanceApp.post('/api/chat-universal', (req, res) => {
            if (!req._publicAssistantAuthorized) return res.status(401).json({ success: false });
            return res.json({
                success: true,
                tenantId: req._publicAssistantContext.tenantId,
                shortCode: req._publicAssistantContext.shortCode
            });
        });

        instanceApp.post('/api/capture-lead', (req, res) => {
            if (!req._publicAssistantAuthorized) return res.status(401).json({ success: false });
            return res.json({ success: true, tenantId: req._publicAssistantContext.tenantId });
        });

        instanceApp.post('/api/track-conversion', (req, res) => {
            if (!req._publicAssistantAuthorized) return res.status(401).json({ success: false });
            return res.json({ success: true, tenantId: req._publicAssistantContext.tenantId });
        });

        // Cache admin routes & V8 admin routes reais (admin-routes.js + routes.js + cache.js)
        const { setupRoutes } = require('../../../routes');
        setupAdminRoutes(instanceApp);
        if (opts.mountRealRoutes) {
            setupRoutes(instanceApp);
        }

        return instanceApp;
    }

    test('PostgreSQL 16 Real: schema initializeDatabase, rollback transacional real e CRUD short_urls', async () => {
        const schemaRes = await dbModule.db.query(
            `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('tenants', 'api_keys', 'short_urls')`
        );
        const tableNames = schemaRes.rows.map((r) => r.table_name).sort();
        expect(tableNames).toEqual(['api_keys', 'short_urls', 'tenants']);

        // Real PostgreSQL transaction rollback test
        const client = await dbModule.db.pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(`INSERT INTO tenants (name, email, status) VALUES ('Rollback Test', 'rb@test.local', 'active')`);
            await client.query('ROLLBACK');
        } finally {
            client.release();
        }
        const rbCheck = await dbModule.db.query(`SELECT COUNT(*)::int AS cnt FROM tenants WHERE email = 'rb@test.local'`);
        expect(rbCheck.rows[0].cnt).toBe(0);
    });

    test('Fluxo A + B + C + D: Multi-instância A/B real com PG 16 + RESP2 TCP + cache.js real e resiliência fail-closed', async () => {
        const cacheModule = require('../../../cache');
        await cacheModule.initializeCache();
        expect(cacheModule.isRedisConnected()).toBe(true);

        const appA = buildIsolatedAppInstance(redisClientA, { mountRealRoutes: true });
        const appB = buildIsolatedAppInstance(redisClientB, { mountRealRoutes: true });
        const appWrongKeyC = buildIsolatedAppInstance(redisClientB, { encryptionKey: TEST_KEY_WRONG });
        const appMissingKeyD = buildIsolatedAppInstance(redisClientB, { encryptionKey: '' });

        // 1. Fluxo A: Instância A cria short_url persistindo em PG 16 e cacheando AEAD no wire store
        const created = await request(appA)
            .post('/api/create-short-url')
            .set('x-test-session-key', FAKE_KEY_A)
            .set('x-test-session-tenant', tenantAId)
            .send({ robotName: 'Bot F3 Real', salesUrl: 'https://loja-f3.exemplo', instructions: 'Teste PG16' })
            .expect(200);
        const shortCode = created.body.shortCode;
        expect(shortCode).toBeTruthy();

        const rawShortInRedis = resp2Harness.store.get(`short_url:${shortCode}`);
        expect(rawShortInRedis).toBeTruthy();
        expect(rawShortInRedis).not.toContain(FAKE_KEY_A);
        expect(rawShortInRedis).not.toContain(tenantAId);
        expect(JSON.parse(rawShortInRedis).__lm_cache_enc__).toBe(1);

        // 2. Instância B lê link via cache compartilhado + revalida PG 16 sem expor apiKey no redirect
        const redirectRes = await request(appB).get(`/l/${shortCode}`).expect(302);
        expect(redirectRes.headers.location).toContain(`wlId=${shortCode}`);
        expect(redirectRes.headers.location).not.toContain(FAKE_KEY_A);

        const accessRow = await dbModule.db.query(`SELECT access_count FROM short_urls WHERE short_code = $1`, [shortCode]);
        expect(accessRow.rows[0].access_count).toBeGreaterThanOrEqual(1);

        // 3. Instância A emite pct_ e armazena cifrado; Instância B verifica nos endpoints de visitante
        const tokenRes = await request(appA).get('/chat.html').query({ apiKey: FAKE_KEY_A }).expect(200);
        const pctToken = tokenRes.body.publicChatToken;
        expect(pctToken).toMatch(/^pct_/);

        const pctDigest = crypto.createHash('sha256').update(pctToken).digest('hex');
        const rawPctInRedis = resp2Harness.store.get(`public_chat_token:${pctDigest}`);
        expect(rawPctInRedis).toBeTruthy();
        expect(rawPctInRedis).not.toContain(FAKE_KEY_A);
        expect(rawPctInRedis).not.toContain(tenantAId);
        expect(JSON.parse(rawPctInRedis).__lm_cache_enc__).toBe(1);

        const chatB = await request(appB).post('/api/chat-universal').send({ publicChatToken: pctToken }).expect(200);
        expect(chatB.body.tenantId).toBe(tenantAId);

        const leadB = await request(appB).post('/api/capture-lead').send({ shortCode, nome: 'Visitante F3' }).expect(200);
        expect(leadB.body.tenantId).toBe(tenantAId);

        const convB = await request(appB).post('/api/track-conversion').send({ publicChatToken: pctToken }).expect(200);
        expect(convB.body.tenantId).toBe(tenantAId);

        // Isolamento multi-tenant: sessão de B enviando shortCode de A -> 403
        await request(appB)
            .post('/api/chat-universal')
            .set('x-test-session-key', FAKE_KEY_B)
            .set('x-test-session-tenant', tenantBId)
            .send({ shortCode })
            .expect(403);

        // 4. Fluxo D antes de limpar cache: Instância C (chave incorreta) e D (chave ausente) falham 503 sem corromper B
        const failWrongShort = await request(appWrongKeyC).get(`/l/${shortCode}`).expect(503);
        expect(failWrongShort.text).not.toContain(FAKE_KEY_A);

        const failWrongPct = await request(appWrongKeyC).post('/api/chat-universal').send({ publicChatToken: pctToken }).expect(503);
        expect(JSON.stringify(failWrongPct.body)).not.toContain(FAKE_KEY_A);

        await request(appMissingKeyD).get(`/l/${shortCode}`).expect(503);
        // Instância B com chave correta continua 100% íntegra!
        await request(appB).get(`/l/${shortCode}`).expect(302);
        await request(appB).post('/api/chat-universal').send({ publicChatToken: pctToken }).expect(200);

        // 5. Fluxo B: Seed chaves protegidas + operacionais e testar limpeza administrativa com SCAN/UNLINK (zero FLUSHALL/KEYS)
        await redisClientA.setEx('linkmagico:sess:real-f3', 600, JSON.stringify({ user: 'ok' }));
        await redisClientA.setEx('ratelimit:127.0.0.1', 120, '5');
        await redisClientA.setEx('extraction:https://f3.test', 300, '{"ok":true}');
        await redisClientA.setEx('response:resp-f3', 300, '{"ok":true}');

        // pct_ e tenant key bloqueados para admin endpoints (401 sem x-admin-key válido)
        await request(appA).post('/api/cache/clear').send({ publicChatToken: pctToken }).expect(401);
        await request(appA).get('/api/cache/stats').set('x-api-key', FAKE_KEY_A).expect(401);
        await request(appA).get('/api/cache/stats').set('x-admin-key', 'wrong-admin-secret').expect(401);

        // Admin autenticado limpa cache operacional via cache.js real (initializeCache sobre driver TCP real)
        resp2Harness.wireCommands.length = 0;
        const clearRes = await request(appA)
            .post('/api/cache/clear')
            .set('x-admin-key', ADMIN_SECRET)
            .send({})
            .expect(200);
        expect(clearRes.body.success).toBe(true);
        expect(clearRes.body.cleared).toBeGreaterThanOrEqual(3); // extraction + response + short_url

        const executedCmds = resp2Harness.wireCommands.map((c) => c.cmd);
        expect(executedCmds).not.toContain('FLUSHALL');
        expect(executedCmds).not.toContain('FLUSHDB');
        expect(executedCmds).not.toContain('KEYS');
        expect(executedCmds).toContain('SCAN');
        expect(executedCmds).toContain('UNLINK');

        // Protegidas preservadas!
        expect(resp2Harness.store.get('linkmagico:sess:real-f3')).toBeTruthy();
        expect(resp2Harness.store.get('ratelimit:127.0.0.1')).toBe('5');
        expect(resp2Harness.store.get(`public_chat_token:${pctDigest}`)).toBeTruthy();
        // Operacionais removidas!
        expect(resp2Harness.store.has(`short_url:${shortCode}`)).toBe(false);
        expect(resp2Harness.store.has('extraction:https://f3.test')).toBe(false);

        // Reconstrução transparente a partir do PostgreSQL 16 + reaquecimento cifrado em cache!
        const rebuilt = await request(appB).get(`/l/${shortCode}`).expect(302);
        expect(rebuilt.headers.location).toContain(`wlId=${shortCode}`);
        const rewarmedRaw = resp2Harness.store.get(`short_url:${shortCode}`);
        expect(rewarmedRaw).toBeTruthy();
        expect(rewarmedRaw).not.toContain(FAKE_KEY_A);
        expect(JSON.parse(rewarmedRaw).__lm_cache_enc__).toBe(1);

        // 6. Fluxo C: Admin Billing endpoints preservados com ADMIN_SECRET_KEY após limpeza de cache
        const adminHealth = await request(appA)
            .get('/api/admin/health')
            .set('x-admin-key', ADMIN_SECRET)
            .expect(200);
        expect(adminHealth.body).toHaveProperty('success', true);
        const adminOverview = await request(appA)
            .get('/api/admin/billing/overview')
            .set('x-admin-key', ADMIN_SECRET)
            .expect(200);
        expect(adminOverview.body).toHaveProperty('success', true);
        await request(appA)
            .get('/api/admin/billing/overview')
            .set('x-api-key', FAKE_KEY_A)
            .expect(401);
        await request(appA)
            .get('/api/admin/health')
            .set('x-admin-key', 'wrong-v8-key')
            .expect(401);

        // 7. Revogação explícita de pct_ em A invalida imediatamente em B
        const { revokePublicChatToken } = require('../../../lib/public-assistant-context');
        const rev = await revokePublicChatToken(pctToken, { cacheClient: redisClientA });
        expect(rev.revoked).toBe(true);
        await request(appB).post('/api/chat-universal').send({ publicChatToken: pctToken }).expect(401);

        // 8. Exclusão no PostgreSQL 16 (DatabaseHelpers.deleteShortUrl) impede reuso mesmo com cache quente
        const rowBeforeDel = await dbModule.db.query(`SELECT id FROM short_urls WHERE short_code = $1`, [shortCode]);
        const removed = await dbModule.DatabaseHelpers.deleteShortUrl(FAKE_KEY_A, rowBeforeDel.rows[0].id);
        expect(removed.short_code).toBe(shortCode);
        await request(appB).get(`/l/${shortCode}`).expect(404);

        // 9. Migração preguiçosa via TCP wire preservando TTL restante para registro legado em short_url:* e public_chat_token:*
        const { verifyPublicChatToken } = require('../../../lib/public-assistant-context');
        const legacyPct = `pct_${crypto.randomBytes(32).toString('base64url')}`;
        const legacyPctDigest = crypto.createHash('sha256').update(legacyPct).digest('hex');
        const legacyPctKey = `public_chat_token:${legacyPctDigest}`;
        await redisClientA.setEx(legacyPctKey, 190, JSON.stringify({
            tid: tenantAId,
            k: FAKE_KEY_A,
            scope: 'public_chat_only',
            exp: Date.now() + 500000
        }));
        const verifiedLegacy = await verifyPublicChatToken(legacyPct, { cacheClient: redisClientB });
        expect(verifiedLegacy).toBeTruthy();
        expect(verifiedLegacy.k).toBe(FAKE_KEY_A);
        const wireMigratedRaw = await redisClientB.get(legacyPctKey);
        expect(wireMigratedRaw).not.toContain(FAKE_KEY_A);
        expect(JSON.parse(wireMigratedRaw).__lm_cache_enc__).toBe(1);
        const wireTtlAfter = await redisClientB.ttl(legacyPctKey);
        expect(wireTtlAfter).toBeGreaterThan(0);
        expect(wireTtlAfter).toBeLessThanOrEqual(190);

        // 9b. Migração preguiçosa via TCP wire para short_url:* preservando TTL restante (<= 175s, sem estender para 3600s)
        const { ShortUrlGenerator } = require('../../../short-url-generator');
        const legacyShortCode = await ShortUrlGenerator.generateUnique((c) => dbModule.DatabaseHelpers.shortCodeExists(c));
        await dbModule.DatabaseHelpers.createShortUrl(FAKE_KEY_A, {
            shortCode: legacyShortCode,
            longUrl: `/chatbot?wlId=${legacyShortCode}`,
            robotName: 'Legacy F3 Wire Bot',
            salesUrl: 'https://legacy-f3.exemplo',
            instructions: 'OK'
        });
        await dbModule.db.query(`UPDATE short_urls SET tenant_uuid = $1 WHERE short_code = $2`, [tenantAId, legacyShortCode]);
        const legacyShortKey = `short_url:${legacyShortCode}`;
        await redisClientA.setEx(legacyShortKey, 175, JSON.stringify({
            short_code: legacyShortCode,
            api_key: FAKE_KEY_A,
            tenant_uuid: tenantAId,
            robot_name: 'Legacy F3 Wire Bot',
            status: 'active'
        }));

        const migratedShortRes = await request(appB).get(`/l/${legacyShortCode}`).expect(302);
        expect(migratedShortRes.headers.location).toContain(`wlId=${legacyShortCode}`);
        const migratedShortWireRaw = await redisClientB.get(legacyShortKey);
        expect(migratedShortWireRaw).not.toContain(FAKE_KEY_A);
        expect(JSON.parse(migratedShortWireRaw).__lm_cache_enc__).toBe(1);
        const migratedShortTtl = await redisClientB.ttl(legacyShortKey);
        expect(migratedShortTtl).toBeGreaterThan(0);
        expect(migratedShortTtl).toBeLessThanOrEqual(175);

        // 10. Falha/queda do cache via rede: /api/cache/clear e /stats falham 503, enquanto leitura pública degrada para PG 16 quando chave AEAD está válida
        await redisClientA.quit();
        await redisClientB.quit();
        const realCacheInternal = cacheModule.getCacheClient();
        if (realCacheInternal && realCacheInternal.isOpen) {
            await realCacheInternal.quit();
        }
        await resp2Harness.stop();

        await request(appA)
            .post('/api/cache/clear')
            .set('x-admin-key', ADMIN_SECRET)
            .send({})
            .expect(503);

        // Criar um segundo short_url direto no PG 16 e testar resolução mesmo com cache TCP fora do ar
        const fallbackCode = await ShortUrlGenerator.generateUnique((c) => dbModule.DatabaseHelpers.shortCodeExists(c));
        await dbModule.DatabaseHelpers.createShortUrl(FAKE_KEY_A, {
            shortCode: fallbackCode,
            longUrl: `/chatbot?wlId=${fallbackCode}`,
            robotName: 'Fallback PG16 Bot',
            salesUrl: 'https://fallback-f3.exemplo',
            instructions: 'OK'
        });
        await dbModule.db.query(`UPDATE short_urls SET tenant_uuid = $1 WHERE short_code = $2`, [tenantAId, fallbackCode]);

        const rebuiltWithoutRedis = await request(appB).get(`/l/${fallbackCode}`).expect(302);
        expect(rebuiltWithoutRedis.headers.location).toContain(`wlId=${fallbackCode}`);
        expect(rebuiltWithoutRedis.headers.location).not.toContain(FAKE_KEY_A);

        // 11. Driver redis@4.7.1 contra porta fechada (ECONNREFUSED) cai no fallback in-memory de initializeCache()
        process.env.REDIS_URL = `redis://127.0.0.1:${resp2Info.port}`;
        let isolatedFallbackCache;
        jest.isolateModules(() => {
            isolatedFallbackCache = require('../../../cache');
        });
        const origQuietErr = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const fallbackClient = await isolatedFallbackCache.initializeCache();
            expect(isolatedFallbackCache.isRedisConnected()).toBe(false);
            await fallbackClient.setEx('extraction:pg16-fallback-ok', 30, 'ok');
            expect(await fallbackClient.get('extraction:pg16-fallback-ok')).toBe('ok');
        } finally {
            origQuietErr.mockRestore();
        }
    }, 25000);
});
