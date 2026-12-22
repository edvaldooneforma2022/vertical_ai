/**
 * A2.8 — Testes E2E (isolado): rotas HTTP reais de documentos e sales_mode.
 *
 * Estratégia:
 *  - Express real (routes.js) + KnowledgeBaseManager real (caminho de documentos em tmp).
 *  - DatabaseHelpers mockado (resolução de credenciais/posse) sem tocar bancos reais.
 *  - Supertest para requisições HTTP reais com cabeçalho x-api-key.
 *  - NUNCA toca data/linkmagico.db*, WAL, SHM ou backups.
 */

jest.mock('../../../database', () => ({
    db: { query: jest.fn(), sqlite: null },
    USE_POSTGRES: false,
    DatabaseHelpers: {
        get: jest.fn(),
        all: jest.fn().mockResolvedValue([]),
        run: jest.fn().mockResolvedValue({}),
        getShortUrl: jest.fn(),
        _resolveAssistantIdByApiKey: jest.fn(),
        _getAssistantRecordById: jest.fn(),
        getAssistantIdentity: jest.fn(),
        getAssistantById: jest.fn(),
        updateAssistantSalesMode: jest.fn()
    }
}));

jest.mock('../../../api-key-manager', () => ({
    verifyCredentialAndTenantInDb: jest.fn(async (_db, rawKey) => {
        if (rawKey === KEY_A) return { valid: true, tenantId: UUID_A, tenantStatus: 'active', tenantName: 'Tenant A', tenantPlan: 'business', keyId: 1, scopes: ['*'] };
        if (rawKey === KEY_B) return { valid: true, tenantId: UUID_B, tenantStatus: 'active', tenantName: 'Tenant B', tenantPlan: 'business', keyId: 2, scopes: ['*'] };
        return { valid: false, error: 'Credencial invalida' };
    })
}));

const express = require('express');
const request = require('supertest');
const fs = require('fs');
const os = require('os');
const path = require('path');

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const KEY_A = 'LMV7-TSTA-1111-AAAA';
const KEY_B = 'LMV7-TSTB-2222-BBBB';
const ASST_A = 'asstA';
const ASST_B = 'asstB';
const b64 = (s) => Buffer.from(s).toString('base64');

let app, databaseMod, kbMod, tmpDir;

function buildApp() {
    databaseMod = require('../../../database');
    kbMod = require('../../../knowledge-base');
    const routesMod = require('../../../routes');
    const D = databaseMod.DatabaseHelpers;

    // Resolução de canonicidade: apiKey -> (assistantId, tenantUuid, shortCode)
    const resolve = (key) => {
        if (key === KEY_A) return { assistantId: ASST_A, tenantUuid: UUID_A, shortCode: 'scA' };
        if (key === KEY_B) return { assistantId: ASST_B, tenantUuid: UUID_B, shortCode: 'scB' };
        return null;
    };

    D.get = jest.fn(async (sql, params) => {
        const s = String(sql || '');
        const t = params && params[0];
        if (s.includes('short_urls') && t === 'scA') return { id: 'suA', short_code: 'scA', api_key: KEY_A, tenant_uuid: UUID_A, status: 'active', robot_name: 'Assistente A', sales_url: '', instructions: '', sales_mode: 'auto' };
        if (s.includes('short_urls') && t === 'scB') return { id: 'suB', short_code: 'scB', api_key: KEY_B, tenant_uuid: UUID_B, status: 'active', robot_name: 'Assistente B', sales_url: '', instructions: '', sales_mode: 'auto' };
        if (s.includes('tenants') && t === UUID_A) return { id: UUID_A, status: 'active', name: 'Tenant A', plan: 'business' };
        if (s.includes('tenants') && t === UUID_B) return { id: UUID_B, status: 'active', name: 'Tenant B', plan: 'business' };
        return null;
    });
    D.getShortUrl = jest.fn(async (code) => {
        if (code === 'scA') return { short_code: 'scA', api_key: KEY_A, tenant_uuid: UUID_A, status: 'active' };
        if (code === 'scB') return { short_code: 'scB', api_key: KEY_B, tenant_uuid: UUID_B, status: 'active' };
        return null;
    });
    D._resolveAssistantIdByApiKey = jest.fn(async (key) => {
        const r = resolve(key);
        return r ? r.assistantId : null;
    });
    D._getAssistantRecordById = jest.fn(async (id) => {
        if (id === ASST_A) return { id: ASST_A, api_key: KEY_A, tenant_uuid: UUID_A, status: 'active' };
        if (id === ASST_B) return { id: ASST_B, api_key: KEY_B, tenant_uuid: UUID_B, status: 'active' };
        return null;
    });
    D.getAssistantIdentity = jest.fn(async (key) => {
        const r = resolve(key);
        return r ? { tenantUuid: r.tenantUuid, assistantId: r.assistantId } : null;
    });
    D.getAssistantById = jest.fn(async (key, code) => {
        const r = resolve(key);
        if (r && r.shortCode === code) return { id: r.assistantId, api_key: r.key, tenant_uuid: r.tenantUuid, status: 'active' };
        return null;
    });
    D.updateAssistantSalesMode = jest.fn(async (id, mode) => {
        if (id === ASST_A || id === ASST_B) return { id, sales_mode: mode };
        return null;
    });

    kbMod.knowledgeBaseManager.replaceDocument = jest.fn(async (kbKey, docId, buf, name, mime, size) => {
        const kb = kbMod.knowledgeBaseManager.knowledgeBases.get(kbKey);
        if (!kb) return null;
        const idx = kb.documents.findIndex(d => d.id === docId && d.type === 'document');
        if (idx === -1) return null;
        const existing = kb.documents[idx];
        const newDocId = crypto.randomBytes(8).toString('hex');
        const newDoc = {
            id: newDocId, type: 'document', title: name, content: '[conteudo substituido]', fileName: name,
            originalName: name, mimeType: mime, size, extracted: true, extractionWarning: null,
            metadata: { source: 'upload', replacedFrom: docId }, addedAt: new Date().toISOString(), active: true
        };
        kb.documents[idx] = newDoc;
        kb.lastUpdated = new Date().toISOString();
        return { document: newDoc, textoExtraido: '[conteudo substituido]', extraido: true, replaced: true };
    });

    const app = express();
    app.use(express.json());
    // Auth simples: x-api-key define req.cliente e req.session (sem validacao PG real).
    app.use(async (req, res, next) => {
        const key = req.headers['x-api-key'];
        if (key === KEY_A || key === KEY_B) {
            const r = resolve(key);
            req.cliente = { id: r.tenantUuid, apiKey: key, tenantId: r.tenantUuid, plan: 'business', status: 'active' };
            req.session = { validatedApiKey: key, tenantId: r.tenantUuid };
            return next();
        }
        return res.status(401).json({ success: false, error: 'Invalid API Key' });
    });

    routesMod.setupRoutes(app);
    return { app, databaseMod, kbMod };
}

const crypto = require('crypto');

beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a28-e2e-'));
    ({ app, databaseMod, kbMod } = buildApp());
    kbMod.knowledgeBaseManager.dataPath = path.join(tmpDir, 'data');
    kbMod.knowledgeBaseManager.documentsPath = path.join(tmpDir, 'documents');
    fs.mkdirSync(kbMod.knowledgeBaseManager.dataPath, { recursive: true });
    fs.mkdirSync(kbMod.knowledgeBaseManager.documentsPath, { recursive: true });
    resetKb();
});

beforeEach(() => {
    resetKb();
});

function resetKb() {
    kbMod.knowledgeBaseManager.knowledgeBases.clear();
    try {
        const files = fs.readdirSync(kbMod.knowledgeBaseManager.documentsPath);
        for (const f of files) fs.unlinkSync(path.join(kbMod.knowledgeBaseManager.documentsPath, f));
    } catch (_) {}
    try {
        const files = fs.readdirSync(kbMod.knowledgeBaseManager.dataPath);
        for (const f of files) {
            if (f.endsWith('.json')) fs.unlinkSync(path.join(kbMod.knowledgeBaseManager.dataPath, f));
        }
    } catch (_) {}
    kbMod.knowledgeBaseManager.loadKnowledgeBases();
}

afterAll(() => {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
});

describe('A2.8 E2E: rotas reais — documentos', () => {
    test('POST upload → GET list → doc aparece (tenant A)', async () => {
        const res = await request(app)
            .post('/api/knowledge/scA/document/upload')
            .set('x-api-key', KEY_A)
            .send({ fileName: 'plano.pdf', mimeType: 'application/pdf', fileData: b64('%PDF-1.4 plano de vendas') });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.document).toBeDefined();
        const docId = res.body.document.id;

        const list = await request(app).get('/api/knowledge/scA/documents').set('x-api-key', KEY_A);
        expect(list.status).toBe(200);
        expect(list.body.documents).toHaveLength(1);
        expect(list.body.documents[0].id).toBe(docId);
        expect(list.body.documents[0].title).toBe('plano.pdf');
    });

    test('POST replace → conteúdo atualizado (tenant A)', async () => {
        // Cria um documento primeiro
        const up = await request(app)
            .post('/api/knowledge/scA/document/upload')
            .set('x-api-key', KEY_A)
            .send({ fileName: 'original.txt', mimeType: 'text/plain', fileData: b64('conteudo original') });
        const docId = up.body.document.id;

        const rep = await request(app)
            .post(`/api/knowledge/scA/document/${docId}/replace`)
            .set('x-api-key', KEY_A)
            .send({ fileName: 'atualizado.txt', mimeType: 'text/plain', fileData: b64('conteudo novo') });
        expect(rep.status).toBe(200);
        expect(rep.body.success).toBe(true);
        expect(rep.body.document.replaced).toBe(true);
        const newDocId = rep.body.document.document.id;
        expect(newDocId).not.toBe(docId);

        const list = await request(app).get('/api/knowledge/scA/documents').set('x-api-key', KEY_A);
        expect(list.body.documents).toHaveLength(1);
        expect(list.body.documents[0].id).toBe(newDocId);
        expect(list.body.documents[0].title).toBe('atualizado.txt');
    });

    test('DELETE → doc removido (tenant A)', async () => {
        const up = await request(app)
            .post('/api/knowledge/scA/document/upload')
            .set('x-api-key', KEY_A)
            .send({ fileName: 'para-excluir.txt', mimeType: 'text/plain', fileData: b64('x') });
        const docId = up.body.document.id;

        const del = await request(app)
            .delete(`/api/knowledge/scA/document/${docId}`)
            .set('x-api-key', KEY_A);
        expect(del.status).toBe(200);

        const list = await request(app).get('/api/knowledge/scA/documents').set('x-api-key', KEY_A);
        expect(list.body.documents).toHaveLength(0);
    });

    test('Isolamento tenant: docs do tenant A nao aparecem para tenant B', async () => {
        await request(app)
            .post('/api/knowledge/scA/document/upload')
            .set('x-api-key', KEY_A)
            .send({ fileName: 'privado-a.txt', mimeType: 'text/plain', fileData: b64('só A') });

        const listB = await request(app).get('/api/knowledge/scB/documents').set('x-api-key', KEY_B);
        expect(listB.status).toBe(200);
        expect(listB.body.documents).toHaveLength(0);
    });

    test('Isolamento assistente: shortCode errado para a chave nao resolve', async () => {
        const res = await request(app)
            .post('/api/knowledge/scB/document/upload')
            .set('x-api-key', KEY_A) // chave A tentando escrever em scB (tenant B)
            .send({ fileName: 'cruzado.txt', mimeType: 'text/plain', fileData: b64('cruzado') });
        // chave e valida, mas nao e dona do recurso -> 403 (posse negada)
        expect(res.status).toBe(403);
        expect(res.body.success).toBe(false);
    });

    test('Upload sem campos obrigatórios → 400', async () => {
        const res = await request(app)
            .post('/api/knowledge/scA/document/upload')
            .set('x-api-key', KEY_A)
            .send({ fileName: 'só-nome.txt' });
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
    });

    test('Replace doc inexistente → 404', async () => {
        const res = await request(app)
            .post('/api/knowledge/scA/document/nao-existe/replace')
            .set('x-api-key', KEY_A)
            .send({ fileName: 'x.txt', mimeType: 'text/plain', fileData: b64('x') });
        expect(res.status).toBe(404);
        expect(res.body.success).toBe(false);
    });

    test('Sem credencial → 401', async () => {
        const res = await request(app)
            .get('/api/knowledge/scA/documents');
        expect(res.status).toBe(401);
    });
});

describe('A2.8 E2E: rotas reais — sales_mode', () => {
    test('POST /api/assistant/sales-mode válido → 200 e persiste no assistente', async () => {
        for (const mode of ['auto', 'manual', 'off']) {
            const res = await request(app)
                .post('/api/assistant/sales-mode')
                .set('x-api-key', KEY_A)
                .send({ salesMode: mode });
            expect(res.status).toBe(200);
            expect(res.body.success).toBe(true);
            expect(res.body.salesMode).toBe(mode);
            expect(res.body.assistantId).toBe(ASST_A);
            expect(databaseMod.DatabaseHelpers.updateAssistantSalesMode).toHaveBeenCalledWith(ASST_A, mode);
        }
    });

    test('POST /api/assistant/sales-mode modo invalido → 400', async () => {
        databaseMod.DatabaseHelpers.updateAssistantSalesMode.mockClear();
        const res = await request(app)
            .post('/api/assistant/sales-mode')
            .set('x-api-key', KEY_A)
            .send({ salesMode: 'qualquercoisa' });
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
        expect(databaseMod.DatabaseHelpers.updateAssistantSalesMode).not.toHaveBeenCalled();
    });

    test('POST /api/assistant/sales-mode sem credencial → 401', async () => {
        const res = await request(app)
            .post('/api/assistant/sales-mode')
            .send({ salesMode: 'auto' });
        expect(res.status).toBe(401);
    });
});

describe('A2.8 E2E: recuperacao pelo motor conversacional (kbKey canônico)', () => {
    test('Documento armazenado sob kbKey canônico eh visível via GET /knowledge/:shortCode', async () => {
        const up = await request(app)
            .post('/api/knowledge/scA/document/upload')
            .set('x-api-key', KEY_A)
            .send({ fileName: 'contexto.txt', mimeType: 'text/plain', fileData: b64('Informacao secreta do projeto X') });
        expect(up.status).toBe(200);

        const kb = await request(app).get('/api/knowledge/scA').set('x-api-key', KEY_A);
        expect(kb.status).toBe(200);
        const docs = (kb.body.knowledgeBase && kb.body.knowledgeBase.documents) || [];
        expect(docs.some(d => d.title === 'contexto.txt')).toBe(true);
    });

    test('resolveCanonicalKbKey fail-closed: shortCode invalido (nao existe) -> 4xx, sem fallback para chatbotId', async () => {
        const res = await request(app)
            .post('/api/knowledge/nao-existe/document/upload')
            .set('x-api-key', KEY_A)
            .send({ fileName: 'x.txt', mimeType: 'text/plain', fileData: b64('x') });
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.status).toBeLessThan(500);
        expect(res.body.success).toBe(false);
    });

    test('resolveCanonicalKbKey fail-closed: tenant A tenta escrever em shortCode do tenant B -> 403, sem fallback', async () => {
        const res = await request(app)
            .post('/api/knowledge/scB/document/upload')
            .set('x-api-key', KEY_A)
            .send({ fileName: 'cruzado.txt', mimeType: 'text/plain', fileData: b64('cruzado') });
        expect(res.status).toBe(403);
        expect(res.body.success).toBe(false);
    });

    test('resolveCanonicalKbKey: leitura com shortCode valido e dono correto -> 200', async () => {
        const res = await request(app)
            .get('/api/knowledge/scA/documents')
            .set('x-api-key', KEY_A);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
    });

    test('resolveCanonicalKbKey: leitura com shortCode do outro tenant -> 403 (isolamento)', async () => {
        const res = await request(app)
            .get('/api/knowledge/scB/documents')
            .set('x-api-key', KEY_A);
        expect(res.status).toBe(403);
        expect(res.body.success).toBe(false);
    });
});
