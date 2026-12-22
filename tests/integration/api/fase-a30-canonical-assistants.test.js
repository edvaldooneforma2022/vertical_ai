const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lm-a30-canonical-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.USE_POSTGRES = 'false';

const { db, DatabaseHelpers, initializeDatabase } = require('../../../database');
const kb = require('../../../knowledge-base');
const routes = require('../../../routes');
const migration = require('../../../lib/migrations/canonical-assistants');

const KEY_A = 'LMV7-TEST-A-AAAA';
const KEY_B = 'LMV7-TEST-B-BBBB';
const U_A = '11111111-1111-4111-8111-111111111111';
const U_B = '22222222-2222-4222-8222-222222222222';

const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');

function rows(result) {
    return result && result.rows ? result.rows : [];
}

async function countAssistants(apiKey) {
    const result = await db.query(
        `SELECT COUNT(*) AS c FROM tenant_assistants WHERE api_key = $1`,
        [apiKey]
    );
    return Number(rows(result)[0].c);
}

async function assistantByShortCode(apiKey, shortCode) {
    const result = await db.query(
        `SELECT id, api_key, tenant_uuid, short_code, status, sales_mode
         FROM tenant_assistants
         WHERE api_key = $1 AND short_code = $2`,
        [apiKey, shortCode]
    );
    return rows(result)[0] || null;
}

function upload(shortCode, apiKey, fileName, content = 'conteudo de teste') {
    return require('supertest')(app)
        .post(`/api/knowledge/${encodeURIComponent(shortCode)}/document/upload`)
        .set('x-api-key', apiKey)
        .send({
            fileName,
            mimeType: 'text/plain',
            fileData: Buffer.from(content).toString('base64')
        });
}

let app;

beforeAll(async () => {
    // Schema legado: tenant_assistants sem tenant_uuid/short_code.
    db.sqlite.exec(`
        DROP TABLE IF EXISTS tenant_assistants;
        CREATE TABLE tenant_assistants (
            id TEXT PRIMARY KEY,
            api_key TEXT NOT NULL,
            name TEXT NOT NULL,
            sales_url TEXT NOT NULL,
            instructions TEXT DEFAULT '',
            sales_mode TEXT DEFAULT 'auto',
            status TEXT DEFAULT 'active',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    `);

    await initializeDatabase();

    await db.query(
        `INSERT INTO tenants (id, name, plan, status) VALUES ($1, 'Tenant A', 'business', 'active')`,
        [U_A]
    );
    await db.query(
        `INSERT INTO tenants (id, name, plan, status) VALUES ($1, 'Tenant B', 'business', 'active')`,
        [U_B]
    );
    await db.query(
        `INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active)
         VALUES ($1, $2, $3, $4, 1)`,
        ['keyA', U_A, KEY_A, sha256(KEY_A)]
    );
    await db.query(
        `INSERT INTO api_keys (id, tenant_id, key_value, key_hash, active)
         VALUES ($1, $2, $3, $4, 1)`,
        ['keyB', U_B, KEY_B, sha256(KEY_B)]
    );

    await db.query(
        `INSERT INTO short_urls
         (short_code, api_key, tenant_uuid, long_url, robot_name, sales_url, instructions, sales_mode, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active')`,
        ['scA', KEY_A, U_A, 'https://example.com/a', 'Assistente A', 'https://example.com/a', 'Instruções A', 'auto']
    );
    await db.query(
        `INSERT INTO short_urls
         (short_code, api_key, tenant_uuid, long_url, robot_name, sales_url, instructions, sales_mode, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active')`,
        ['scB', KEY_B, U_B, 'https://example.com/b', 'Assistente B', 'https://example.com/b', 'Instruções B', 'auto']
    );

    // Registro legado do tenant B, sem short_code/tenant_uuid.
    await db.query(
        `INSERT INTO tenant_assistants
         (id, api_key, name, sales_url, instructions, sales_mode, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'active')`,
        ['oldB', KEY_B, 'Assistente B legado', 'https://example.com/b', 'Instruções B', 'manual']
    );

    const migrationResult = await migration.up(db, { dryRun: false });
    expect(migrationResult.ok).toBe(true);

    kb.knowledgeBaseManager.dataPath = path.join(tmpDir, 'kb-data');
    kb.knowledgeBaseManager.documentsPath = path.join(tmpDir, 'kb-docs');
    fs.mkdirSync(kb.knowledgeBaseManager.dataPath, { recursive: true });
    fs.mkdirSync(kb.knowledgeBaseManager.documentsPath, { recursive: true });
    kb.knowledgeBaseManager.knowledgeBases.clear();
    kb.knowledgeBaseManager.loadKnowledgeBases();

    app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        const apiKey = req.header('x-api-key');
        const tenantId = apiKey === KEY_A ? U_A : apiKey === KEY_B ? U_B : null;
        if (!apiKey || !tenantId) {
            return res.status(401).json({ success: false, error: 'API key inválida' });
        }
        req.cliente = {
            id: tenantId,
            tenantId,
            apiKey,
            plan: 'business',
            status: 'active'
        };
        req.session = { validatedApiKey: apiKey, tenantId };
        next();
    });
    routes.setupRoutes(app);
});

beforeEach(() => {
    fs.rmSync(kb.knowledgeBaseManager.dataPath, { recursive: true, force: true });
    fs.rmSync(kb.knowledgeBaseManager.documentsPath, { recursive: true, force: true });
    fs.mkdirSync(kb.knowledgeBaseManager.dataPath, { recursive: true });
    fs.mkdirSync(kb.knowledgeBaseManager.documentsPath, { recursive: true });
    kb.knowledgeBaseManager.knowledgeBases.clear();
    kb.knowledgeBaseManager.loadKnowledgeBases();
});

afterAll(() => {
    try { db.sqlite.close(); } catch (_) {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('backfill idempotente cria mapeamento e preserva registro legado sem duplicação', async () => {
    const a = await assistantByShortCode(KEY_A, 'scA');
    expect(a).not.toBeNull();
    expect(a.tenant_uuid).toBe(U_A);
    expect(a.status).toBe('active');

    const b = await assistantByShortCode(KEY_B, 'scB');
    expect(b).not.toBeNull();
    expect(b.id).toBe('oldB');
    expect(b.tenant_uuid).toBe(U_B);
    expect(await countAssistants(KEY_B)).toBe(1);
});

test('upload por shortCode e isolamento entre tenants', async () => {
    const okA = await upload('scA', KEY_A, 'a.txt');
    expect(okA.status).toBe(200);

    const okB = await upload('scB', KEY_B, 'b.txt');
    expect(okB.status).toBe(200);

    const cross = await upload('scA', KEY_B, 'cross.txt');
    expect(cross.status).toBe(403);

    const docs = await require('supertest')(app)
        .get('/api/knowledge/scA/documents')
        .set('x-api-key', KEY_A);
    expect(docs.status).toBe(200);
    expect(docs.body.documents.map(d => d.title || d.originalName)).toContain('a.txt');
});

test('API key continua funcionando com um único assistente ativo', async () => {
    const res = await upload(KEY_A, KEY_A, 'legacy-key.txt');
    expect(res.status).toBe(200);
});

test('criação gera mapeamento e API key ambígua falha fechado', async () => {
    const created = await DatabaseHelpers.createShortUrl(KEY_A, {
        shortCode: 'scC',
        longUrl: 'https://example.com/c',
        robotName: 'Assistente C',
        salesUrl: 'https://example.com/c',
        instructions: 'Instruções C',
        tenantUuid: U_A
    });
    expect(created.short_code).toBe('scC');

    const c = await assistantByShortCode(KEY_A, 'scC');
    expect(c).not.toBeNull();
    expect(c.tenant_uuid).toBe(U_A);
    expect(await countAssistants(KEY_A)).toBe(2);

    const ok = await upload('scC', KEY_A, 'c.txt');
    expect(ok.status).toBe(200);

    const okDirect = await upload(c.id, KEY_A, 'direct.txt');
    expect(okDirect.status).toBe(200);

    const ambiguous = await upload(KEY_A, KEY_A, 'ambiguous.txt');
    expect(ambiguous.status).toBe(400);
});

test('sales mode aceita shortCode e falha fechado quando ambíguo', async () => {
    const setA = await require('supertest')(app)
        .post('/api/assistant/sales-mode')
        .set('x-api-key', KEY_A)
        .send({ apiKey: KEY_A, shortCode: 'scA', salesMode: 'manual' });
    expect(setA.status).toBe(200);

    const setB = await require('supertest')(app)
        .post('/api/assistant/sales-mode')
        .set('x-api-key', KEY_B)
        .send({ apiKey: KEY_B, shortCode: 'scB', salesMode: 'off' });
    expect(setB.status).toBe(200);

    const ambiguous = await require('supertest')(app)
        .post('/api/assistant/sales-mode')
        .set('x-api-key', KEY_A)
        .send({ apiKey: KEY_A, salesMode: 'auto' });
    expect(ambiguous.status).toBe(400);

    const a = await assistantByShortCode(KEY_A, 'scA');
    expect(a.sales_mode).toBe('manual');
    const b = await assistantByShortCode(KEY_B, 'scB');
    expect(b.sales_mode).toBe('off');
});

test('migration é idempotente e não perde mapeamentos', async () => {
    const before = await db.query(`SELECT COUNT(*) AS c FROM tenant_assistants`);
    const second = await migration.up(db, { dryRun: false });
    const after = await db.query(`SELECT COUNT(*) AS c FROM tenant_assistants`);

    expect(second.ok).toBe(true);
    expect(second.inserted).toBe(0);
    expect(Number(rows(after)[0].c)).toBe(Number(rows(before)[0].c));

    const unmapped = rows(await db.query(
        `SELECT s.short_code
         FROM short_urls s
         LEFT JOIN tenant_assistants ta ON ta.short_code = s.short_code
         WHERE ta.id IS NULL`
    ));
    expect(unmapped).toEqual([]);

    const duplicates = rows(await db.query(
        `SELECT short_code, COUNT(*) AS c
         FROM tenant_assistants
         WHERE short_code IS NOT NULL
         GROUP BY short_code
         HAVING COUNT(*) > 1`
    ));
    expect(duplicates).toEqual([]);
});

test('down restaura backup e up recria os mapeamentos', async () => {
    const down = await migration.down(db, { dryRun: false });
    expect(down.ok).toBe(true);
    expect(await assistantByShortCode(KEY_A, 'scA')).toBeNull();
    expect(await assistantByShortCode(KEY_B, 'scB')).toBeNull();

    const again = await migration.up(db, { dryRun: false });
    expect(again.ok).toBe(true);
    expect(await assistantByShortCode(KEY_A, 'scA')).not.toBeNull();
    expect(await assistantByShortCode(KEY_B, 'scB')).not.toBeNull();
});