/**
 * 🧪 TESTES: Knowledge Authority (Contrato 004)
 * Fase 3.4 — Matriz de Autoridade (prioritário ★★★★☆)
 * 
 * Cobre: fonte (pageData/extractedPages), limite de chars, guardas
 * (vazio/ruído/erro), delegação ao builder legado, não inventar e
 * try/catch total.
 */

'use strict';

const assert = require('assert');
const {
    resolveKnowledgeContext,
    DEFAULT_MAX_CHARS,
    MIN_KNOWLEDGE_CHARS
} = require('../lib/knowledge-authority');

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

console.log('\n🧪 KNOWLEDGE AUTHORITY — testes\n');

// ─── FONTE / CASO BASE ───
test('pageData com pages → contexto construído', () => {
    const r = resolveKnowledgeContext({
        pageData: {
            pages: [
                { url: 'https://ex.com/a', title: 'Serviço A', text: 'Texto A ' + 'x'.repeat(300) },
                { url: 'https://ex.com/b', title: 'Serviço B', text: 'Texto B ' + 'y'.repeat(300) }
            ]
        },
        featureFlagEnabled: true
    });
    assert.strictEqual(r.reason, 'ok');
    assert.ok(r.knowledge.length > 0);
    assert.ok(r.context.length > 0);
    assert.strictEqual(r.pageCount, 2);
});

test('pageData único com text/title → vira uma página', () => {
    const r = resolveKnowledgeContext({
        pageData: {
            url: 'https://ex.com/home',
            title: 'Home',
            text: 'Conteúdo ' + 'z'.repeat(400)
        },
        featureFlagEnabled: true
    });
    assert.strictEqual(r.reason, 'ok');
    assert.strictEqual(r.pageCount, 1);
    assert.ok(r.knowledge.includes('Home'));
});

test('extractedPages alternativo → usado quando presente', () => {
    const r = resolveKnowledgeContext({
        pageData: { pages: [] },
        extractedPages: [
            { url: 'u1', title: 'T1', text: 'Conteúdo ' + 'a'.repeat(300) }
        ],
        featureFlagEnabled: true
    });
    assert.strictEqual(r.reason, 'ok');
    assert.strictEqual(r.pageCount, 1);
});

// ─── GUARDAS ───
test('sem páginas → não inventa (reason no_pages)', () => {
    const r = resolveKnowledgeContext({
        pageData: { title: 'X', text: '' },
        featureFlagEnabled: true
    });
    assert.strictEqual(r.shouldCapture, undefined);
    assert.strictEqual(r.reason, 'no_pages');
    assert.strictEqual(r.context, '');
});

test('pageData nulo → não inventa', () => {
    const r = resolveKnowledgeContext({ pageData: null, featureFlagEnabled: true });
    assert.strictEqual(r.reason, 'no_pages');
    assert.strictEqual(r.context, '');
});

test('maxChars inválido → vazio sem lançar', () => {
    const r = resolveKnowledgeContext({
        pageData: { pages: [{ title: 'T', text: 'x'.repeat(500) }] },
        maxChars: 0,
        featureFlagEnabled: true
    });
    assert.strictEqual(r.reason, 'invalid_max_chars');
    assert.strictEqual(r.context, '');
});

test('conhecimento abaixo do limiar de ruído → não injeta', () => {
    const r = resolveKnowledgeContext({
        pageData: { pages: [{ title: 'T', text: 'curto' }] },
        featureFlagEnabled: true
    });
    assert.strictEqual(r.reason, 'below_noise_threshold');
    assert.strictEqual(r.context, '');
    assert.ok(r.knowledge.length > 0); // knowledge existe, mas não injeta
});

test('truncamento defensivo ao maxChars', () => {
    const r = resolveKnowledgeContext({
        pageData: { pages: [{ title: 'T', text: 'x'.repeat(5000) }] },
        maxChars: 1000,
        featureFlagEnabled: true
    });
    assert.ok(r.knowledge.length <= 1000);
    assert.ok(r.chars <= 1000);
});

test('entrada malformada (nulls) não lança e não inventa', () => {
    const r = resolveKnowledgeContext({
        pageData: null,
        extractedPages: null,
        featureFlagEnabled: true
    });
    assert.strictEqual(r.context, '');
    assert.strictEqual(r.reason, 'no_pages');
});

// ─── DELEGAÇÃO LEGADO ───
test('flag desabilitada → delega ao builder (legacy_builder)', () => {
    const r = resolveKnowledgeContext({
        pageData: { pages: [{ title: 'T', text: 'Conteúdo ' + 'q'.repeat(400) }] },
        featureFlagEnabled: false
    });
    assert.strictEqual(r.reason, 'legacy_builder');
    assert.strictEqual(r.featureFlagEnabled, false);
    assert.ok(r.context.length > 0);
});

test('flag desabilitada e sem páginas → no_pages', () => {
    const r = resolveKnowledgeContext({
        pageData: null,
        featureFlagEnabled: false
    });
    assert.strictEqual(r.reason, 'no_pages');
});

// ─── INVARIANTES ───
test('nunca sobrescreve pageData (somente consome)', () => {
    const pageData = { pages: [{ title: 'T', text: 'Conteúdo ' + 'w'.repeat(400) }] };
    const snapshot = JSON.stringify(pageData);
    resolveKnowledgeContext({ pageData, featureFlagEnabled: true });
    assert.strictEqual(JSON.stringify(pageData), snapshot);
});

test('DEFAULT_MAX_CHARS coerente (20000)', () => {
    assert.strictEqual(DEFAULT_MAX_CHARS, 20000);
});

test('MIN_KNOWLEDGE_CHARS coerente (200)', () => {
    assert.strictEqual(MIN_KNOWLEDGE_CHARS, 200);
});

test('trace presente na decisão ok', () => {
    const r = resolveKnowledgeContext({
        pageData: { pages: [{ title: 'T', text: 'Conteúdo ' + 'e'.repeat(400) }] },
        featureFlagEnabled: true
    });
    assert.ok(Array.isArray(r.trace));
    assert.ok(r.trace.length > 0);
    assert.ok(r.confidence > 0 && r.confidence <= 100);
});

// ═══════════════════════════════════════════════════════════════════
// RESUMO
// ═══════════════════════════════════════════════════════════════════

console.log('\n' + '─'.repeat(50));
console.log(`🏁 RESULTADO: ${passed} passaram, ${failed} falharam`);
if (failed === 0) {
    console.log('🚀 TODOS OS TESTES KNOWLEDGE AUTHORITY PASSARAM!');
} else {
    console.error('💥 HÁ TESTES FALHANDO!');
}
process.exit(failed === 0 ? 0 : 1);