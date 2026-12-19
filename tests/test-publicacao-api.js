'use strict';

/**
 * 🧪 TESTES: Publicação Full Stack (fluxo de publicação de assistentes)
 *
 * Verifica:
 * 1. DatabaseHelpers.updateShortUrlStatus / updateShortUrlConfig existem e
 *    geram SQL com filtro por api_key (isolamento multi-tenant)
 * 2. Rotas PATCH/PUT /api/assistants/:shortCode existem no server.js
 * 3. Lógica de status: só 'active'/'inactive' são aceitos
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const database = require('../database');
const DatabaseHelpers = database.DatabaseHelpers;

let passed = 0;
let failed = 0;

function test(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  ✅ ${name}`);
    } catch (err) {
        failed++;
        console.error(`  ❌ ${name}`);
        console.error(`     ${err.message}`);
    }
}

const databaseSrc = fs.readFileSync(path.join(__dirname, '..', 'database.js'), 'utf8');
const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

console.log('\n🧪 PUBLICAÇÃO — testes\n');

// ─── 1. DatabaseHelpers: funções existem ───
test('DatabaseHelpers.updateShortUrlStatus é função', () => {
    assert.strictEqual(typeof DatabaseHelpers.updateShortUrlStatus, 'function');
});

test('DatabaseHelpers.updateShortUrlConfig é função', () => {
    assert.strictEqual(typeof DatabaseHelpers.updateShortUrlConfig, 'function');
});

// ─── 2. Rotas PATCH/PUT no server.js ───
test('server.js define PATCH /api/assistants/:shortCode/status', () => {
    assert.ok(serverSrc.includes("app.patch('/api/assistants/:shortCode/status'"), 'rota PATCH não encontrada');
});

test('server.js define PUT /api/assistants/:shortCode', () => {
    assert.ok(serverSrc.includes("app.put('/api/assistants/:shortCode'"), 'rota PUT não encontrada');
});

test('PATCH/PUT exige API Key (401 sem autenticação)', () => {
    assert.ok(serverSrc.includes("return res.status(401).json({ success: false, error: 'API Key é obrigatória' });"),
        'verificação 401 de API Key não encontrada nas rotas');
});

test('PATCH só aceita active/inactive (validação de status)', () => {
    assert.ok(serverSrc.includes("['active', 'inactive'].includes(status)"), 'validação de status não encontrada');
});

test('PUT exige ao menos um campo para atualizar', () => {
    assert.ok(serverSrc.includes("Informe ao menos um campo para atualizar"), 'validação de campo obrigatório não encontrada');
});

// ─── 3. Isolamento multi-tenant no SQL (inspeção de fonte) ───
test('updateShortUrlStatus: SQL filtra por api_key e short_code', () => {
    // Localiza a função no fonte
    const fnStart = databaseSrc.indexOf('async updateShortUrlStatus(');
    const fnEnd = databaseSrc.indexOf('},', fnStart) + 2;
    const fnBody = databaseSrc.slice(fnStart, fnEnd);
    assert.ok(fnBody.includes('api_key'), 'updateShortUrlStatus deve filtrar por api_key (isolamento)');
    assert.ok(fnBody.includes('short_code'), 'updateShortUrlStatus deve filtrar por short_code');
    assert.ok(fnBody.includes("status = 'inactive' ? 'inactive' : 'active')") || fnBody.includes("status === 'inactive'"), 'updateShortUrlStatus deve validar status');
});

test('updateShortUrlStatus: retorna null sem api_key ou sem short_code', () => {
    const fnStart = databaseSrc.indexOf('async updateShortUrlStatus(');
    const fnEnd = databaseSrc.indexOf('},', fnStart) + 2;
    const fnBody = databaseSrc.slice(fnStart, fnEnd);
    assert.ok(fnBody.includes('if (!apiKey || !shortCode) return null'), 'updateShortUrlStatus deve retornar null com args ausentes');
});

test('updateShortUrlConfig: SQL filtra por api_key e short_code', () => {
    const fnStart = databaseSrc.indexOf('async updateShortUrlConfig(');
    const fnEnd = databaseSrc.indexOf('},', fnStart) + 2;
    const fnBody = databaseSrc.slice(fnStart, fnEnd);
    assert.ok(fnBody.includes('api_key'), 'updateShortUrlConfig deve filtrar por api_key (isolamento)');
    assert.ok(fnBody.includes('short_code'), 'updateShortUrlConfig deve filtrar por short_code');
});

test('updateShortUrlConfig: retorna null sem campos ou sem api_key/short_code', () => {
    const fnStart = databaseSrc.indexOf('async updateShortUrlConfig(');
    const fnEnd = databaseSrc.indexOf('},', fnStart) + 2;
    const fnBody = databaseSrc.slice(fnStart, fnEnd);
    assert.ok(fnBody.includes('if (!apiKey || !shortCode) return null'), 'updateShortUrlConfig deve retornar null com args ausentes');
    assert.ok(fnBody.includes('if (sets.length === 0) return null'), 'updateShortUrlConfig deve retornar null sem campos');
});

console.log('\n' + '─'.repeat(50));
console.log(`🏁 RESULTADO: ${passed} passaram, ${failed} falharam`);
if (failed === 0) {
    console.log('🚀 TODOS OS TESTES DE PUBLICAÇÃO PASSARAM!');
} else {
    console.error('💥 HÁ TESTES FALHANDO!');
}
process.exit(failed === 0 ? 0 : 1);
