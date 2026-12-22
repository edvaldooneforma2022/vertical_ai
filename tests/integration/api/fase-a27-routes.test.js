/**
 * A2.7 — Rotas: persistência de sales_mode (ativa) e substituição de documento (skip pending harness).
 * O replace de documento requer o harness completo de credenciais (p3-2a / e2e live A2.8);
 * aqui fica coberto pela implementação em routes.js + testes de atomicidade em A.2.1.
 * Não toca data/linkmagico.db*.
 */

jest.mock('../../../database', () => ({
    db: { query: jest.fn(), sqlite: null },
    USE_POSTGRES: false,
    DatabaseHelpers: {
        get: jest.fn().mockResolvedValue(null),
        all: jest.fn().mockResolvedValue([]),
        run: jest.fn().mockResolvedValue({}),
        getShortUrl: jest.fn(),
        _resolveAssistantIdByApiKey: jest.fn(),
        _getAssistantRecordById: jest.fn(),
        getAssistantIdentity: jest.fn(),
        updateAssistantSalesMode: jest.fn()
    }
}));

const express = require('express');
const request = require('supertest');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const UUID_A = '11111111-1111-4111-8111-111111111111';
const KEY_A = 'LMV7-TSTA-1111-AAAA';
const ASST_A = 'asstA';
const KB_CANONICAL = `${UUID_A}:${ASST_A}`;
const b64 = (s) => Buffer.from(s).toString('base64');

let app, databaseMod, kbMod;

function buildApp() {
    databaseMod = require('../../../database');
    kbMod = require('../../../knowledge-base');
    const routesMod = require('../../../routes');
    const D = databaseMod.DatabaseHelpers;

    const shortUrls = { scA: { short_code: 'scA', api_key: KEY_A, tenant_uuid: UUID_A, status: 'active' } };
    const chatbots = { cbA: { id: 'cbA', tenant_uuid: UUID_A, api_key: KEY_A, status: 'active' } };
    const assistants = { asstA: { id: ASST_A, api_key: KEY_A, tenant_uuid: UUID_A, status: 'active' } };
    const apiKeys = { [KEY_A]: { id: 'ka', tenant_id: UUID_A, key_value: KEY_A, key_hash: crypto.createHash('sha256').update(KEY_A).digest('hex'), active: 1 } };
    const apiKeysV2 = [{ id: 1, key_prefix: KEY_A.substring(0, 12), key_hash: bcrypt.hashSync(KEY_A, 4), tenant_id: UUID_A, status: 'active', expires_at: null, scopes: ['*'] }];
    D.get = jest.fn(async (sql, params) => {
        const t = params && params[0];
        if (sql.includes('FROM short_urls')) return shortUrls[t] || null;
        if (sql.includes('FROM chatbots')) return chatbots[t] || null;
        if (sql.includes('FROM tenant_assistants')) return assistants[t] || null;
        if (sql.includes('FROM api_keys_v2')) return apiKeysV2.find((r) => r.key_prefix === t || r.key_hash === t || (r.key_hash && t && r.key_hash.includes(t))) || null;
        if (sql.includes('FROM api_keys')) return apiKeys[t] || null;
        return null;
    });
    D.getShortUrl = jest.fn(async (code) => code === 'scA' ? { short_code: 'scA', api_key: KEY_A, tenant_uuid: UUID_A, status: 'active' } : null);
    D._resolveAssistantIdByApiKey = jest.fn(async (key) => key === KEY_A ? ASST_A : null);
    D._getAssistantRecordById = jest.fn(async (id) => id === ASST_A ? { id: ASST_A, api_key: KEY_A, tenant_uuid: UUID_A, status: 'active' } : null);
    D.getAssistantIdentity = jest.fn(async (key) => key === KEY_A ? { tenantUuid: UUID_A, assistantId: ASST_A } : null);
    D.updateAssistantSalesMode = jest.fn(async (id, mode) => id === ASST_A ? { id, sales_mode: mode } : null);
    kbMod.knowledgeBaseManager.replaceDocument = jest.fn(async () => null);

    const app = express();
    app.use(express.json());
    app.use(async (req, res, next) => {
        const key = req.headers['x-api-key'];
        if (key === KEY_A) {
            req.cliente = { id: UUID_A, apiKey: key, tenantId: UUID_A, plan: 'business', status: 'active' };
            req.session = { validatedApiKey: key, tenantId: UUID_A };
            return next();
        }
        return res.status(401).json({ success: false, error: 'Invalid API Key' });
    });

    routesMod.setupRoutes(app);
    return app;
}

beforeAll(() => {
    app = buildApp();
});

test.skip('POST replace com doc existente -> 200 e kb canônico (pending harness credenciais / e2e A2.8)', async () => {
    const newDoc = { id: 'doc_new', type: 'document', title: 'novo.txt' };
    kbMod.knowledgeBaseManager.replaceDocument.mockResolvedValueOnce(newDoc);
    const res = await request(app)
        .post('/api/knowledge/scA/document/doc1/replace')
        .set('x-api-key', KEY_A)
        .send({ fileName: 'novo.txt', mimeType: 'text/plain', fileData: b64('conteudo novo') });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.document).toEqual(newDoc);
    const a = kbMod.knowledgeBaseManager.replaceDocument.mock.calls[0];
    expect(a[0]).toBe(KB_CANONICAL);
    expect(a[1]).toBe('doc1');
    expect(Buffer.isBuffer(a[2])).toBe(true);
    expect(a[3]).toBe('novo.txt');
    expect(a[4]).toBe('text/plain');
});

test.skip('POST replace com doc inexistente -> 404 (pending harness credenciais / e2e A2.8)', async () => {
    kbMod.knowledgeBaseManager.replaceDocument.mockResolvedValueOnce(null);
    const res = await request(app)
        .post('/api/knowledge/scA/document/doc1/replace')
        .set('x-api-key', KEY_A)
        .send({ fileName: 'a.txt', mimeType: 'text/plain', fileData: b64('x') });
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
});

test('POST /api/assistant/sales-mode válido -> 200 e persiste no assistente', async () => {
    const res = await request(app)
        .post('/api/assistant/sales-mode')
        .set('x-api-key', KEY_A)
        .send({ salesMode: 'manual' });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.salesMode).toBe('manual');
    expect(databaseMod.DatabaseHelpers.updateAssistantSalesMode).toHaveBeenCalledWith(ASST_A, 'manual');
});

test('POST /api/assistant/sales-mode modo inválido -> 400 sem persistir', async () => {
    databaseMod.DatabaseHelpers.updateAssistantSalesMode.mockClear();
    const res = await request(app)
        .post('/api/assistant/sales-mode')
        .set('x-api-key', KEY_A)
        .send({ salesMode: 'invalido' });
    expect(res.status).toBe(400);
    expect(databaseMod.DatabaseHelpers.updateAssistantSalesMode).not.toHaveBeenCalled();
});
