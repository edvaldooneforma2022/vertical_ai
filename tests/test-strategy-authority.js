/**
 * 🧪 TESTES: Strategy Authority (Contrato 004)
 * Fase 3.5 — Matriz de Autoridade (prioritário ★★★★★)
 * 
 * Cobre determinismo, regras de estratégia (emoção/etapa/intenção),
 * mapeamento de jornada, sellMode, fallback neutro e try/catch total.
 */

'use strict';

const assert = require('assert');
const {
    resolveStrategy,
    PERSONALITIES,
    STRATEGY_TABLE,
    JOURNEY_MAP
} = require('../lib/strategy-authority');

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

console.log('\n🧪 STRATEGY AUTHORITY — testes\n');

// ─── GUARDAS / FALLBACK ───
test('mensagem não-string → neutro, não lança', () => {
    const r = resolveStrategy({ message: null, featureFlagEnabled: true });
    assert.strictEqual(r.reason, 'invalid_message');
    assert.strictEqual(r.personality, 'consultivo');
    assert.strictEqual(r.tone, 'equilibrado');
});

test('flag desabilitada → determinístico e neutro por padrão', () => {
    const a = resolveStrategy({ message: 'oi', dcIntent: 'info', featureFlagEnabled: false });
    const b = resolveStrategy({ message: 'oi', dcIntent: 'info', featureFlagEnabled: false });
    assert.strictEqual(a.featureFlagEnabled, false);
    assert.strictEqual(a.personality, b.personality);
    assert.strictEqual(a.tone, b.tone);
    assert.strictEqual(a.communicationStyle, b.communicationStyle);
    assert.strictEqual(a.approach, b.approach);
});

// ─── REGRA: EMOÇÃO NEGATIVA FORTE → EMPÁTICO ───
test('reclamação forte → empatico / acolhedor', () => {
    const r = resolveStrategy({
        message: 'Estou muito frustrado, está demorando muito e não funciona!',
        dcIntent: 'objection',
        buyerStage: 'negociacao',
        featureFlagEnabled: true
    });
    assert.strictEqual(r.personality, 'empatico');
    assert.strictEqual(r.communicationStyle, 'empatico');
    assert.strictEqual(r.approach, 'acolhedor');
});

// ─── REGRA: NEGOCIAÇÃO + POSITIVO → MOTIVACIONAL ───
test('negociação com entusiasmo → motivacional / resultados', () => {
    const r = resolveStrategy({
        message: 'Adorei, esse valor é ótimo, quero fechar!',
        dcIntent: 'interest',
        buyerStage: 'negociacao',
        featureFlagEnabled: true
    });
    assert.strictEqual(r.personality, 'motivacional');
    assert.strictEqual(r.approach, 'resultados');
});

// ─── REGRA: DESCOBRIMENTO + NEUTRO → TÉCNICO ───
test('descoberta neutra → tecnico / informacoes', () => {
    const r = resolveStrategy({
        message: 'Como funciona a integração com a API?',
        dcIntent: 'info',
        buyerStage: 'descoberta',
        featureFlagEnabled: true
    });
    assert.strictEqual(r.personality, 'tecnico');
    assert.strictEqual(r.approach, 'informacoes');
});

// ─── REGRA: SUPORTE/HUMANO → EMPÁTICO ───
test('pedido de humano/suporte → empatico / acolhedor', () => {
    const r = resolveStrategy({
        message: 'Quero falar com um humano, por favor',
        dcIntent: 'human',
        featureFlagEnabled: true
    });
    assert.strictEqual(r.personality, 'empatico');
    assert.strictEqual(r.approach, 'acolhedor');
});

// ─── REGRA: COMPRA PRONTA → MOTIVACIONAL ───
test('compra pronta (buy) → motivacional / resultados', () => {
    const r = resolveStrategy({
        message: 'Quero assinar agora',
        dcIntent: 'buy',
        buyerStage: 'fechamento',
        featureFlagEnabled: true
    });
    assert.strictEqual(r.personality, 'motivacional');
    assert.strictEqual(r.approach, 'resultados');
});

test('READY_TO_BUY → motivacional', () => {
    const r = resolveStrategy({
        message: 'vou fazer isso',
        dcIntent: 'interest',
        v13Result: { intent: 'READY_TO_BUY' },
        buyerStage: 'fechamento',
        featureFlagEnabled: true
    });
    assert.strictEqual(r.personality, 'motivacional');
});

// ─── DEFAULT / NEUTRO ───
test('caso neutro de avaliação → consultivo / equilibrado', () => {
    const r = resolveStrategy({
        message: 'Oi, tudo bem?',
        dcIntent: 'info',
        buyerStage: 'avaliacao',
        featureFlagEnabled: true
    });
    assert.strictEqual(r.personality, 'consultivo');
    assert.strictEqual(r.communicationStyle, 'equilibrado');
    assert.strictEqual(r.approach, 'equilibrado');
});

// ─── JORNADA / SELL MODE ───
test('journey mapeado do buyerStage', () => {
    const r = resolveStrategy({
        message: 'quero saber mais',
        buyerStage: 'negociacao_final',
        featureFlagEnabled: true
    });
    assert.strictEqual(r.journey, 'negociacao');
});

test('sellMode de config preservado; senão auto', () => {
    const r1 = resolveStrategy({ message: 'oi', config: { sellMode: 'consultivo' }, featureFlagEnabled: true });
    assert.strictEqual(r1.sellMode, 'consultivo');
    const r2 = resolveStrategy({ message: 'oi', featureFlagEnabled: true });
    assert.strictEqual(r2.sellMode, 'auto');
});

// ─── DETERMINISMO ───
test('determinismo: mesma entrada → mesma saída', () => {
    const args = { message: 'Tenho dúvida sobre o plano', dcIntent: 'info', buyerStage: 'consideracao', featureFlagEnabled: true };
    const a = resolveStrategy(args);
    const b = resolveStrategy({ ...args });
    assert.deepStrictEqual(
        { p: a.personality, t: a.tone, s: a.communicationStyle, ap: a.approach, j: a.journey },
        { p: b.personality, t: b.tone, s: b.communicationStyle, ap: b.approach, j: b.journey }
    );
});

// ─── INVARIANTES ───
test('personality sempre válido', () => {
    const casos = [
        { message: 'oi', dcIntent: 'info', buyerStage: 'descoberta', featureFlagEnabled: true },
        { message: 'Não gostei', dcIntent: 'objection', buyerStage: 'negociacao', featureFlagEnabled: true },
        { message: 'quero comprar', dcIntent: 'buy', buyerStage: 'fechamento', featureFlagEnabled: true },
        { message: '', featureFlagEnabled: true }
    ];
    for (const c of casos) {
        const r = resolveStrategy(c);
        assert.ok(PERSONALITIES.includes(r.personality), `personality inválido: ${r.personality}`);
    }
});

test('STRATEGY_TABLE cobre todas as personalidades', () => {
    for (const p of PERSONALITIES) {
        assert.ok(STRATEGY_TABLE[p], `falta estratégia para ${p}`);
        assert.ok(STRATEGY_TABLE[p].style);
        assert.ok(STRATEGY_TABLE[p].approach);
    }
});

test('JOURNEY_MAP cobre etapas conhecidas', () => {
    assert.strictEqual(JOURNEY_MAP.negociacao, 'negociacao');
    assert.strictEqual(JOURNEY_MAP.fechamento, 'fechamento');
    assert.strictEqual(JOURNEY_MAP.pos_venda, 'pos_venda');
});

test('trace e confiança presentes', () => {
    const r = resolveStrategy({ message: 'oi', dcIntent: 'info', buyerStage: 'avaliacao', featureFlagEnabled: true });
    assert.ok(Array.isArray(r.trace));
    assert.ok(r.trace.length > 0);
    assert.ok(r.confidence > 0 && r.confidence <= 100);
});

test('nunca lança com entradas malformadas', () => {
    assert.doesNotThrow(() => {
        resolveStrategy({ message: 'x', dcIntent: 'buy', v13Result: 'invalid', inteligencias: null, buyerStage: 'lixo', featureFlagEnabled: true });
    });
});

// ═══════════════════════════════════════════════════════════════════
// RESUMO
// ═══════════════════════════════════════════════════════════════════

console.log('\n' + '─'.repeat(50));
console.log(`🏁 RESULTADO: ${passed} passaram, ${failed} falharam`);
if (failed === 0) {
    console.log('🚀 TODOS OS TESTES STRATEGY AUTHORITY PASSARAM!');
} else {
    console.error('💥 HÁ TESTES FALHANDO!');
}
process.exit(failed === 0 ? 0 : 1);