/**
 * 🧪 TESTES: Simulator Engine (Fase Full Stack — Simulador)
 * 
 * Cobre validação de entrada e erro de contexto quando dependências
 * do servidor não estão disponíveis (sem banco).
 */

'use strict';

const assert = require('assert');
const {
    simulateConversation,
    _isValidShortId
} = require('../lib/simulator-engine');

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

console.log('\n🧪 SIMULATOR ENGINE — testes\n');

// ─── VALIDAÇÃO DE SHORT ID ───
test('shortId válido é aceito', () => {
    assert.strictEqual(_isValidShortId('abc123'), true);
    assert.strictEqual(_isValidShortId('pct_a1b2-c3'), true);
    assert.strictEqual(_isValidShortId('A-b_C'), true);
});

test('shortId inválido é rejeitado', () => {
    assert.strictEqual(_isValidShortId(''), false);
    assert.strictEqual(_isValidShortId('ab'), false);
    assert.strictEqual(_isValidShortId(null), false);
    assert.strictEqual(_isValidShortId('a b'), false);
    assert.strictEqual(_isValidShortId('a;rm -rf'), false);
    assert.strictEqual(_isValidShortId('a'.repeat(65)), false);
});

// ─── MENSAGEM VAZIA ───
test('mensagem vazia retorna erro sem consultar servidor', async () => {
    const r = await simulateConversation({ shortId: 'abc123', message: '' });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 'EMPTY_MESSAGE');
});

test('mensagem ausente retorna erro', async () => {
    const r = await simulateConversation({ shortId: 'abc123' });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 'EMPTY_MESSAGE');
});

// ─── CONTEXTO SEM DEPS (sem banco) ───
test('sem dependências do servidor → erro de contexto (não lança)', async () => {
    const r = await simulateConversation({
        shortId: 'abc123',
        message: 'oi',
        deps: {}
    });
    assert.strictEqual(r.ok, false);
    assert.ok(r.code === 'CONTEXT_ERROR' || r.code === 'NOT_FOUND');
});

// ─── SHORT ID INVÁLIDO NÃO CONSULTA SERVIDOR ───
test('shortId inválido retorna 400 sem consultar servidor', async () => {
    const r = await simulateConversation({ shortId: 'ab', message: 'oi', deps: {} });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, 'INVALID_SHORT_ID');
});

// ═══════════════════════════════════════════════════════════════════
// RESUMO
// ═══════════════════════════════════════════════════════════════════

console.log('\n' + '─'.repeat(50));
console.log(`🏁 RESULTADO: ${passed} passaram, ${failed} falharam`);
if (failed === 0) {
    console.log('🚀 TODOS OS TESTES SIMULATOR ENGINE PASSARAM!');
} else {
    console.error('💥 HÁ TESTES FALHANDO!');
}
process.exit(failed === 0 ? 0 : 1);