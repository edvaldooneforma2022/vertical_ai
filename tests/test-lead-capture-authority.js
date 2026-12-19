/**
 * 🧪 TESTES: Lead Capture Authority (Contrato 004)
 * Fase 3.3 — Matriz de Autoridade (prioritário ★★★★☆)
 * 
 * Cobre guardas, decisão de captura, idempotência, contexto,
 * isolamento de tenant e try/catch total.
 */

'use strict';

const assert = require('assert');
const {
    resolveLeadCapture,
    CAPTURE_THRESHOLD,
    CAPTURE_MESSAGES
} = require('../lib/lead-capture-authority');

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

// Única conversa por teste (isolamento de tenant/sessão)
let _convSeq = 0;
function newConv() {
    return `conv-lead-${++_convSeq}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

console.log('\n🧪 LEAD CAPTURE AUTHORITY — testes\n');

// ─── GUARDS ───
test('sem conversationId → não capturar', () => {
    const r = resolveLeadCapture({ message: 'quero comprar', dcIntent: 'buy', featureFlagEnabled: true });
    assert.strictEqual(r.shouldCapture, false);
    assert.strictEqual(r.reason, 'no_conversation_id');
});

test('flag desabilitada → delega ao score (legacy)', () => {
    const conv = newConv();
    const r = resolveLeadCapture({
        conversationId: conv,
        message: 'quero comprar',
        dcIntent: 'buy',
        featureFlagEnabled: false
    });
    assert.strictEqual(r.shouldCapture, true);
    assert.strictEqual(r.reason, 'legacy_score');
    assert.strictEqual(r.featureFlagEnabled, false);
});

test('flag desabilitada e score abaixo do limiar → não capturar', () => {
    const conv = newConv();
    const r = resolveLeadCapture({
        conversationId: conv,
        message: 'oi, tudo bem?',
        dcIntent: 'info',
        featureFlagEnabled: false
    });
    assert.strictEqual(r.shouldCapture, false);
});

test('despedida → NUNCA capturar', () => {
    const conv = newConv();
    const r = resolveLeadCapture({
        conversationId: conv,
        message: 'tchau, obrigado!',
        dcIntent: 'buy',
        featureFlagEnabled: true
    });
    assert.strictEqual(r.shouldCapture, false);
    assert.strictEqual(r.reason, 'goodbye_block');
});

test('agradecimento inicial → NUNCA capturar', () => {
    const conv = newConv();
    const r = resolveLeadCapture({
        conversationId: conv,
        message: 'muito obrigado!',
        dcIntent: 'buy',
        featureFlagEnabled: true
    });
    assert.strictEqual(r.shouldCapture, false);
    assert.strictEqual(r.reason, 'goodbye_block');
});

test('já capturado na autoridade → não capturar novamente', () => {
    const conv = newConv();
    const first = resolveLeadCapture({
        conversationId: conv,
        message: 'quero comprar',
        dcIntent: 'buy',
        featureFlagEnabled: true
    });
    assert.strictEqual(first.shouldCapture, true);
    assert.strictEqual(first.reason, 'immediate_capture');

    const second = resolveLeadCapture({
        conversationId: conv,
        message: 'qual o preço?',
        dcIntent: 'info',
        featureFlagEnabled: true
    });
    assert.strictEqual(second.shouldCapture, false);
    assert.strictEqual(second.reason, 'already_captured');
});

test('abaixo do limiar e sem sinal comercial → não capturar (atividade ≠ interesse)', () => {
    const conv = newConv();
    let r = null;
    for (let i = 0; i < 10; i++) {
        r = resolveLeadCapture({
            conversationId: conv,
            message: 'oi tudo bem?',
            dcIntent: 'info',
            featureFlagEnabled: true
        });
    }
    assert.strictEqual(r.shouldCapture, false);
    assert.strictEqual(r.reason, 'no_commercial_signal_below_threshold');
});

test('entrada inválida (nulls) não lança e não captura', () => {
    const r = resolveLeadCapture({
        conversationId: newConv(),
        message: null,
        dcIntent: null,
        v13Result: null,
        featureFlagEnabled: true
    });
    assert.strictEqual(r.shouldCapture, false);
});

// ─── CAPTURA IMEDIATA ───
test('captura imediata: dcIntent buy', () => {
    const conv = newConv();
    const r = resolveLeadCapture({
        conversationId: conv,
        message: 'quero assinar',
        dcIntent: 'buy',
        featureFlagEnabled: true
    });
    assert.strictEqual(r.shouldCapture, true);
    assert.strictEqual(r.reason, 'immediate_capture');
    assert.strictEqual(r.captureContext, 'purchase');
    assert.ok(r.captureMessage && r.captureMessage.length > 0);
});

test('captura imediata: dcIntent post_sale', () => {
    const conv = newConv();
    const r = resolveLeadCapture({
        conversationId: conv,
        message: 'preciso de suporte',
        dcIntent: 'post_sale',
        featureFlagEnabled: true
    });
    assert.strictEqual(r.shouldCapture, true);
    assert.strictEqual(r.reason, 'immediate_capture');
    assert.strictEqual(r.captureContext, 'post_sale');
});

test('captura imediata: v13 READY_TO_BUY', () => {
    const conv = newConv();
    const r = resolveLeadCapture({
        conversationId: conv,
        message: 'vou fazer isso',
        dcIntent: 'interest',
        v13Result: { intent: 'READY_TO_BUY' },
        featureFlagEnabled: true
    });
    assert.strictEqual(r.shouldCapture, true);
    assert.strictEqual(r.reason, 'immediate_capture');
    assert.strictEqual(r.captureContext, 'purchase');
});

test('captura imediata: checkoutCandidate', () => {
    const conv = newConv();
    const r = resolveLeadCapture({
        conversationId: conv,
        message: 'me mostre o checkout',
        dcIntent: 'info',
        checkoutCandidate: true,
        featureFlagEnabled: true
    });
    assert.strictEqual(r.shouldCapture, true);
    assert.strictEqual(r.reason, 'immediate_capture');
});

test('captura imediata: ctaClicked', () => {
    const conv = newConv();
    const r = resolveLeadCapture({
        conversationId: conv,
        message: 'clicou no botão',
        dcIntent: 'info',
        ctaClicked: true,
        featureFlagEnabled: true
    });
    assert.strictEqual(r.shouldCapture, true);
    assert.strictEqual(r.reason, 'immediate_capture');
});

// ─── CAPTURA POR LIMIAR ───
test('captura por limiar: INTEREST + pergunta de preço (score ≥ 50, não imediato)', () => {
    const conv = newConv();
    const r = resolveLeadCapture({
        conversationId: conv,
        message: 'quanto custa o plano?',
        dcIntent: 'info',
        v13Result: { intent: 'INTEREST' },
        featureFlagEnabled: true
    });
    assert.strictEqual(r.shouldCapture, true);
    assert.strictEqual(r.reason, 'threshold_capture');
    assert.strictEqual(r.captureContext, 'evaluation');
});

test('captura por limiar com sinal comercial de detecção', () => {
    const conv = newConv();
    const r = resolveLeadCapture({
        conversationId: conv,
        message: 'me conta mais sobre o serviço',
        dcIntent: 'info',
        v13Result: { intent: 'DOUBT' },
        inteligencias: { intencao_compra: true },
        featureFlagEnabled: true
    });
    assert.strictEqual(r.shouldCapture, true);
    assert.strictEqual(r.reason, 'threshold_capture');
});

test('captura por limiar: human → contexto support', () => {
    const conv = newConv();
    let capturedResult = null;
    for (let i = 0; i < 10; i++) {
        const r = resolveLeadCapture({
            conversationId: conv,
            message: 'quero falar com um humano',
            dcIntent: 'human',
            v13Result: { intent: 'DOUBT' },
            featureFlagEnabled: true
        });
        if (r.shouldCapture) { capturedResult = r; break; }
    }
    assert.ok(capturedResult, 'deveria capturar');
    assert.strictEqual(capturedResult.reason, 'threshold_capture');
    assert.strictEqual(capturedResult.captureContext, 'support');
});

test('captura por limiar: info puro com acúmulo → consultive', () => {
    const conv = newConv();
    let capturedResult = null;
    for (let i = 0; i < 8; i++) {
        const r = resolveLeadCapture({
            conversationId: conv,
            message: 'qual o preço do plano mensal?',
            dcIntent: 'info',
            featureFlagEnabled: true
        });
        if (r.shouldCapture) { capturedResult = r; break; }
    }
    assert.ok(capturedResult, 'deveria capturar');
    assert.strictEqual(capturedResult.reason, 'threshold_capture');
    assert.strictEqual(capturedResult.captureContext, 'consultive');
});

// ─── CONTEXTO / MENSAGENS / TRACE ───
test('contexto default quando nenhum sinal comercial claro mas captura por limiar', () => {
    const conv = newConv();
    const r = resolveLeadCapture({
        conversationId: conv,
        message: 'quero saber mais',
        dcIntent: 'interest',
        v13Result: { intent: 'INTEREST' },
        featureFlagEnabled: true
    });
    assert.ok(['evaluation', 'default', 'purchase'].includes(r.captureContext));
});

test('trace presente e confiável na decisão', () => {
    const conv = newConv();
    const r = resolveLeadCapture({
        conversationId: conv,
        message: 'quero comprar',
        dcIntent: 'buy',
        featureFlagEnabled: true
    });
    assert.ok(Array.isArray(r.trace));
    assert.ok(r.trace.length > 0);
    assert.ok(r.confidence > 0 && r.confidence <= 100);
});

test('CAPTURE_THRESHOLD coerente com o score', () => {
    assert.strictEqual(CAPTURE_THRESHOLD, 50);
});

test('CAPTURE_MESSAGES cobre contextos conhecidos', () => {
    assert.ok(CAPTURE_MESSAGES.purchase);
    assert.ok(CAPTURE_MESSAGES.evaluation);
    assert.ok(CAPTURE_MESSAGES.default);
});

// ─── ISOLAMENTO DE TENANT ───
test('captura em uma conversa não afeta outra', () => {
    const convA = newConv();
    const convB = newConv();
    const a = resolveLeadCapture({
        conversationId: convA,
        message: 'quero comprar',
        dcIntent: 'buy',
        featureFlagEnabled: true
    });
    assert.strictEqual(a.shouldCapture, true);

    const b = resolveLeadCapture({
        conversationId: convB,
        message: 'oi',
        dcIntent: 'info',
        featureFlagEnabled: true
    });
    assert.strictEqual(b.shouldCapture, false);
});

// ─── FALLBACK (try/catch) ───
test('nunca lança com entradas malformadas', () => {
    const conv = newConv();
    assert.doesNotThrow(() => {
        resolveLeadCapture({
            conversationId: conv,
            message: 'x',
            dcIntent: 'buy',
            v13Result: 'invalid',
            featureFlagEnabled: true
        });
    });
});

// ═══════════════════════════════════════════════════════════════════
// RESUMO
// ═══════════════════════════════════════════════════════════════════

console.log('\n' + '─'.repeat(50));
console.log(`🏁 RESULTADO: ${passed} passaram, ${failed} falharam`);
if (failed === 0) {
    console.log('🚀 TODOS OS TESTES LEAD CAPTURE AUTHORITY PASSARAM!');
} else {
    console.error('💥 HÁ TESTES FALHANDO!');
}
process.exit(failed === 0 ? 0 : 1);