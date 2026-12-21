'use strict';

const assert = require('assert');
const { validateShortId, buildAssistantConfig, getAssistantConfig } = require('../lib/assistant-config-handler');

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

console.log('\n🧪 ASSISTANT CONFIG HANDLER — testes\n');

test('shortId válido é aceito', () => {
    assert.strictEqual(validateShortId('abc123'), true);
    assert.strictEqual(validateShortId('pct_a1b2-c3'), true);
    assert.strictEqual(validateShortId('A-b_C'), true);
});

test('shortId inválido é rejeitado', () => {
    assert.strictEqual(validateShortId(''), false);
    assert.strictEqual(validateShortId('ab'), false);
    assert.strictEqual(validateShortId(null), false);
    assert.strictEqual(validateShortId('a b'), false);
    assert.strictEqual(validateShortId('a;rm -rf'), false);
    assert.strictEqual(validateShortId('a'.repeat(65)), false);
});

test('buildAssistantConfig mapeia campos do contexto', () => {
    const cfg = buildAssistantConfig({ robotName: 'Meu Bot', salesUrl: 'https://loja.com', instructions: 'oi', shortCode: 'abc123', calendarHash: 'hash123', _internalApiKey: 'sk_xyz' }, '#3b82f6');
    assert.strictEqual(cfg.robotName, 'Meu Bot');
    assert.strictEqual(cfg.salesUrl, 'https://loja.com');
    assert.strictEqual(cfg.instructions, 'oi');
    assert.strictEqual(cfg.shortCode, 'abc123');
    assert.strictEqual(cfg.calendarHash, 'hash123');
    // NUNCA expor a apiKey interna, mesmo que presente no contexto
    assert.strictEqual(cfg.apiKey, null);
    assert.strictEqual(cfg.primaryColor, '#3b82f6');
});

test('buildAssistantConfig não expõe apiKey interna (segurança)', () => {
    const cfg = buildAssistantConfig({ robotName: 'Bot', _internalApiKey: 'sk_secret_12345' }, null);
    assert.strictEqual(cfg.apiKey, null);
    assert.strictEqual(JSON.stringify(cfg).includes('sk_secret_12345'), false);
    assert.strictEqual(JSON.stringify(cfg).includes('_internalApiKey'), false);
});

test('buildAssistantConfig aplica defaults', () => {
    const cfg = buildAssistantConfig({}, null);
    assert.strictEqual(cfg.robotName, 'Assistente IA');
    assert.strictEqual(cfg.salesUrl, '');
    assert.strictEqual(cfg.instructions, '');
    assert.strictEqual(cfg.shortCode, null);
    assert.strictEqual(cfg.calendarHash, null);
    assert.strictEqual(cfg.apiKey, null);
    assert.strictEqual(cfg.primaryColor, null);
});

test('shortId inválido retorna 400 sem consultar infra', async () => {
    const r = await getAssistantConfig('ab', {});
    assert.strictEqual(r.status, 400);
    assert.strictEqual(r.body.success, false);
    assert.strictEqual(r.body.code, 'INVALID_SHORT_ID');
});

test('infra indisponível retorna 503', async () => {
    const r = await getAssistantConfig('abc123', {});
    assert.strictEqual(r.status, 503);
    assert.strictEqual(r.body.success, false);
});

console.log('\n' + '─'.repeat(50));
console.log(`🏁 RESULTADO: ${passed} passaram, ${failed} falharam`);
if (failed === 0) {
    console.log('🚀 TODOS OS TESTES ASSISTANT CONFIG HANDLER PASSARAM!');
} else {
    console.error('💥 HÁ TESTES FALHANDO!');
}
process.exit(failed === 0 ? 0 : 1);