/**
 * 🧪 TESTES — EXTRACTION AUTHORITY (V18.7)
 *
 * Valida a autoridade única de extração / pageData:
 * - Consolida Crawler, Deep Context, V11, V18 Extraction Guard e Fallback
 * - Hierarquia: V18 > fallback > dados brutos
 * - Feature flag FEATURE_EXTRACTION_AUTHORITY (bypass quando desabilitada)
 * - Não sobrescreve campos existentes do pageData (apenas preenche lacunas)
 * - try/catch total: nunca quebra o fluxo do caller
 * - Isolamento entre tenants
 *
 * @version 1.0.0
 */

'use strict';

const ea = require('../lib/extraction-authority');

let passed = 0;
let failed = 0;

function assert(condition, testName) {
    if (condition) {
        console.log(`  ✅ ${testName}`);
        passed++;
    } else {
        console.error(`  ❌ FALHOU: ${testName}`);
        failed++;
    }
}

const featureFlagsEnabled = { isEnabled: () => true };
const featureFlagsDisabled = { isEnabled: () => false };
const noFeatureFlags = null;

// ═══════════════════════════════════════════════════════════════════
// TESTE 1: MÓDULO CARREGA CORRETAMENTE
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 1] Módulo carrega e exports');
console.log('─'.repeat(50));

assert(typeof ea === 'object', 'ea é um objeto');
assert(typeof ea.resolveExtraction === 'function', 'resolveExtraction é uma função');
assert(typeof ea._classifyLinks === 'function', '_classifyLinks é uma função');
assert(typeof ea._extractCheckoutLinks === 'function', '_extractCheckoutLinks é uma função');
assert(typeof ea._extractWhatsappLinks === 'function', '_extractWhatsappLinks é uma função');
assert(typeof ea._evaluateExtractionStatus === 'function', '_evaluateExtractionStatus é uma função');
assert(typeof ea._buildValidatedData === 'function', '_buildValidatedData é uma função');
assert(typeof ea._emptyResult === 'function', '_emptyResult é uma função');
assert(Array.isArray(ea.CHECKOUT_PATTERNS), 'CHECKOUT_PATTERNS é um array');
assert(Array.isArray(ea.WHATSAPP_PATTERNS), 'WHATSAPP_PATTERNS é um array');
assert(Array.isArray(ea.SOCIAL_PATTERNS), 'SOCIAL_PATTERNS é um array');

// ═══════════════════════════════════════════════════════════════════
// TESTE 2: GUARD — FEATURE FLAG
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 2] Guard — feature flag');
console.log('─'.repeat(50));

const pd = { url: 'https://exemplo.com', title: 'Produto', cleanText: 'Texto do produto sobre compra online' };

const r21 = ea.resolveExtraction({ pageData: pd, featureFlags: featureFlagsDisabled });
assert(r21.reason === 'feature_disabled', 'Feature flag desabilitada → reason=feature_disabled');
assert(r21.pageData === pd, 'Feature flag desabilitada → pageData inalterado');

const r22 = ea.resolveExtraction({ pageData: pd, featureFlags: noFeatureFlags });
assert(r22.reason !== 'feature_disabled', 'Sem feature flags → habilitado por padrão');

// ═══════════════════════════════════════════════════════════════════
// TESTE 3: GUARD — ENTRADA VAZIA / NULA
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 3] Guard — entrada vazia/nula');
console.log('─'.repeat(50));

const r31 = ea.resolveExtraction(null);
assert(r31.pageData !== undefined, 'Params null → pageData definido');
assert(r31.reason === 'no_input', 'Params null → reason=no_input');

const r32 = ea.resolveExtraction(undefined);
assert(r32.reason === 'no_input', 'Params undefined → reason=no_input');

const r33 = ea.resolveExtraction({ pageData: {} });
assert(r33.reason === 'no_input', 'pageData vazio → reason=no_input');

const r34 = ea.resolveExtraction({ pageData: {}, url: 'https://exemplo.com' });
assert(r34.reason === 'no_content', 'Só URL sem conteúdo → reason=no_content');

// ═══════════════════════════════════════════════════════════════════
// TESTE 4: CLASSIFICAÇÃO DE LINKS
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 4] Classificação de links');
console.log('─'.repeat(50));

const r41 = ea._classifyLinks([
    'https://pay.hotmart.com/G103177435I',
    'https://wa.me/5511999999999',
    'https://instagram.com/loja',
    'https://exemplo.com/sobre'
]);
assert(r41.checkout.length === 1, 'checkout detectado');
assert(r41.checkout[0] === 'https://pay.hotmart.com/G103177435I', 'checkout URL correta');
assert(r41.whatsapp.length === 1, 'whatsapp detectado');
assert(r41.social.length === 1, 'social detectado');
assert(r41.other.length === 1, 'outro detectado');

// ═══════════════════════════════════════════════════════════════════
// TESTE 5: AVALIAÇÃO DE STATUS DE EXTRAÇÃO (V18.1)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 5] Avaliação de status de extração');
console.log('─'.repeat(50));

const r51 = ea._evaluateExtractionStatus({
    title: 'Produto',
    description: 'Descrição do produto com mais de vinte caracteres para testar.',
    cleanText: 'Texto limpo com mais de duzentos caracteres sobre o produto de exemplo disponível no site para demonstrar a funcionalidade de extração de conteúdo inteligente e vinculação de checkout com sucesso.',
    checkoutLink: 'https://pay.hotmart.com/G103177435I'
});
assert(r51.status === 'ok', 'dados completos → status=ok');
assert(r51.confidence >= 50, 'dados completos → confiança >= 50');

const r52 = ea._evaluateExtractionStatus({
    cleanText: 'X'.repeat(2100),
    contatos: { telefone: '11999999999' },
    faq: [{ pergunta: 'Q', resposta: 'R' }]
});
assert(r52.status === 'partial_critical', 'texto sem checkout → status=partial_critical');

const r53 = ea._evaluateExtractionStatus({});
assert(r53.status === 'failed', 'vazio → status=failed');
assert(r53.confidence === 0, 'vazio → confiança=0');

const r54 = ea._evaluateExtractionStatus(null);
assert(r54.status === 'failed', 'null → status=failed');

// ═══════════════════════════════════════════════════════════════════
// TESTE 6: VALIDATED DATA (V18.2)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 6] Validated data (isReliable)');
console.log('─'.repeat(50));

const r61 = ea._buildValidatedData(
    { checkoutLink: 'https://pay.hotmart.com/x', whatsappLink: 'https://wa.me/5511999999999' },
    { status: 'ok', confidence: 85 }
);
assert(r61.isReliable === true, 'status ok → isReliable=true');
assert(r61.checkout === 'https://pay.hotmart.com/x', 'checkout extraído');
assert(r61.whatsapp === 'https://wa.me/5511999999999', 'whatsapp extraído');

const r62 = ea._buildValidatedData(
    { title: 'Apenas título' },
    { status: 'failed', confidence: 10 }
);
assert(r62.isReliable === false, 'status failed → isReliable=false');
assert(r62.checkout === null, 'sem checkout → checkout=null');

// ═══════════════════════════════════════════════════════════════════
// TESTE 7: CONSOLIDAÇÃO — PREENCHE LACUNAS SEM SOBRESCREVER
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 7] Consolidação — preenche lacunas sem sobrescrever');
console.log('─'.repeat(50));

const r71 = ea.resolveExtraction({
    pageData: {
        url: 'https://exemplo.com',
        title: 'Produto',
        cleanText: 'Texto do produto.',
        linksExtraidos: ['https://pay.hotmart.com/G103177435I', 'https://wa.me/5511999999999']
    },
    featureFlags: featureFlagsEnabled
});
assert(r71.pageData.checkoutLink === 'https://pay.hotmart.com/G103177435I', 'checkout preenchido a partir de links classificados');
assert(r71.pageData.whatsappLink === 'https://wa.me/5511999999999', 'whatsapp preenchido a partir de links classificados');
assert(r71.confidence > 0, 'confiança maior que zero');

// Não sobrescrever checkout existente
const r72 = ea.resolveExtraction({
    pageData: {
        url: 'https://exemplo.com',
        checkoutLink: 'https://pay.kiwify.com.br/existente',
        linksExtraidos: ['https://pay.hotmart.com/outro']
    },
    featureFlags: featureFlagsEnabled
});
assert(r72.pageData.checkoutLink === 'https://pay.kiwify.com.br/existente', 'checkout existente NÃO sobrescrito');

// ═══════════════════════════════════════════════════════════════════
// TESTE 8: HIERARQUIA — V18 GUARD VS DADOS BRUTOS
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 8] Hierarquia — V18 Guard vs dados brutos');
console.log('─'.repeat(50));

const r81 = ea.resolveExtraction({
    pageData: { url: 'https://exemplo.com', title: 'Produto', cleanText: 'Texto.' },
    featureFlags: featureFlagsEnabled,
    modules: {
        v18Guard: {
            guardPageData: (pd, opts) => {
                pd._extractionGuard = {
                    status: 'ok',
                    confidence: 95,
                    isReliable: true,
                    signals: { hasCheckout: true, textLength: 500 },
                    validatedData: { checkout: 'https://pay.hotmart.com/v18', isReliable: true, extractionStatus: 'ok', confidence: 95 },
                    discoveredLinks: { checkout: ['https://pay.hotmart.com/v18'], whatsapp: [], social: [], other: [] },
                    fallback: { applied: false, fallbacks: [], fallbackData: {} }
                };
                return pd;
            }
        }
    }
});
assert(r81.source === 'v18_guard', 'V18 Guard disponível → source=v18_guard');
assert(r81.confidence === 95, 'V18 Guard → confiança=95');
assert(r81.extractionMeta.status === 'ok', 'V18 Guard → status=ok');

// ═══════════════════════════════════════════════════════════════════
// TESTE 9: TRACE — RASTREABILIDADE
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 9] Trace — rastreabilidade');
console.log('─'.repeat(50));

const r91 = ea.resolveExtraction({
    pageData: { url: 'https://exemplo.com', title: 'Produto', cleanText: 'Texto.' },
    featureFlags: featureFlagsEnabled
});
assert(Array.isArray(r91.trace), 'trace é um array');
assert(r91.trace.length > 0, 'trace não está vazio');

// ═══════════════════════════════════════════════════════════════════
// TESTE 10: ISOLAMENTO ENTRE TENANTS
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 10] Isolamento entre tenants');
console.log('─'.repeat(50));

const r101 = ea.resolveExtraction({
    pageData: { url: 'https://tenant-a.com', checkoutLink: 'https://pay.hotmart.com/a' },
    apiKey: 'tenant_a',
    featureFlags: featureFlagsEnabled
});
assert(r101.pageData.checkoutLink === 'https://pay.hotmart.com/a', 'tenant_a → checkout mantido');

const r102 = ea.resolveExtraction({
    pageData: { url: 'https://tenant-b.com', checkoutLink: 'https://pay.kiwify.com.br/b' },
    apiKey: 'tenant_b',
    featureFlags: featureFlagsEnabled
});
assert(r102.pageData.checkoutLink === 'https://pay.kiwify.com.br/b', 'tenant_b → checkout mantido');

// ═══════════════════════════════════════════════════════════════════
// TESTE 11: TRY/CATCH TOTAL
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 11] Try/catch total');
console.log('─'.repeat(50));

const r111 = ea.resolveExtraction({
    pageData: { url: 'https://exemplo.com', title: 'Produto', cleanText: 'Texto com mais de cem caracteres para avaliar localmente sem problemas.' },
    featureFlags: featureFlagsEnabled,
    modules: {
        v18Guard: {
            guardPageData: () => { throw new Error('V18 falhou'); }
        }
    }
});
assert(r111.pageData !== undefined, 'V18 erro → não quebra, retorna pageData');
assert(r111.source !== 'none', 'V18 erro → cai para avaliação local (source != none)');
assert(Array.isArray(r111.trace), 'V18 erro → trace registrado');

// ═══════════════════════════════════════════════════════════════════
// RESULTADO FINAL
// ═══════════════════════════════════════════════════════════════════

console.log('\n' + '═'.repeat(50));
console.log(`🏁 RESULTADO: ${passed} passaram, ${failed} falharam`);
if (failed === 0) {
    console.log('🚀 TODOS OS TESTES EXTRACTION AUTHORITY PASSARAM!\n');
    process.exit(0);
} else {
    console.error(`⚠️ ${failed} teste(s) falharam!\n`);
    process.exit(1);
}
