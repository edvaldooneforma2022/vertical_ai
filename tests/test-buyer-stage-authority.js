/**
 * 🧪 TESTES — BUYER STAGE AUTHORITY (V19.1)
 *
 * Valida a autoridade única de Buyer Stage:
 * - Consolida Conversation-State (resolveStage), Journey Analyzer, Lead Capture e V19
 * - Hierarquia: V19 > Intent > Journey > Lead > Heurística local
 * - Mapeamento intent → stage unificado
 * - Monotonia e avanço de estágio
 * - Feature flag FEATURE_BUYER_STAGE_AUTHORITY (bypass quando desabilitada)
 * - Não altera intenção/CTA/checkout (apenas estágio)
 * - try/catch total: nunca quebra o fluxo do caller
 * - Isolamento entre tenants
 *
 * @version 1.0.0
 */

'use strict';

const bsa = require('../lib/buyer-stage-authority');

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

assert(typeof bsa === 'object', 'bsa é um objeto');
assert(typeof bsa.resolveBuyerStage === 'function', 'resolveBuyerStage é uma função');
assert(typeof bsa._mapIntentToStage === 'function', '_mapIntentToStage é uma função');
assert(typeof bsa._classifyStageFromMessage === 'function', '_classifyStageFromMessage é uma função');
assert(typeof bsa._isAdvanced === 'function', '_isAdvanced é uma função');
assert(typeof bsa._emptyResult === 'function', '_emptyResult é uma função');
assert(typeof bsa.INTENT_TO_STAGE === 'object', 'INTENT_TO_STAGE é um objeto');
assert(typeof bsa.JOURNEY_TO_STAGE === 'object', 'JOURNEY_TO_STAGE é um objeto');
assert(typeof bsa.STAGE_KEYWORDS === 'object', 'STAGE_KEYWORDS é um objeto');

// ═══════════════════════════════════════════════════════════════════
// TESTE 2: GUARD — FEATURE FLAG
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 2] Guard — feature flag');
console.log('─'.repeat(50));

const r21 = bsa.resolveBuyerStage({ userMessage: 'Quero comprar', featureFlags: featureFlagsDisabled });
assert(r21.reason === 'feature_disabled', 'Feature flag desabilitada → reason=feature_disabled');
assert(r21.stage === 'neutral', 'Feature flag desabilitada → stage=neutral');

const r22 = bsa.resolveBuyerStage({ userMessage: 'Quero comprar', featureFlags: noFeatureFlags });
assert(r22.reason !== 'feature_disabled', 'Sem feature flags → habilitado por padrão');

// ═══════════════════════════════════════════════════════════════════
// TESTE 3: MAPEAMENTO INTENÇÃO → ESTÁGIO
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 3] Mapeamento intenção → estágio');
console.log('─'.repeat(50));

assert(bsa._mapIntentToStage('buy') === 'decision', 'buy → decision');
assert(bsa._mapIntentToStage('interest') === 'consideration', 'interest → consideration');
assert(bsa._mapIntentToStage('objection') === 'objection', 'objection → objection');
assert(bsa._mapIntentToStage('info') === 'discovery', 'info → discovery');
assert(bsa._mapIntentToStage('post_sale') === 'post_sale', 'post_sale → post_sale');
assert(bsa._mapIntentToStage('human') === 'escalation', 'human → escalation');
assert(bsa._mapIntentToStage('stress') === 'recovery', 'stress → recovery');
assert(bsa._mapIntentToStage('checkout_issue') === 'support', 'checkout_issue → support');
assert(bsa._mapIntentToStage('support') === 'support', 'support → support');
assert(bsa._mapIntentToStage('neutral') === 'neutral', 'neutral → neutral');
assert(bsa._mapIntentToStage('desconhecido') === 'neutral', 'desconhecido → neutral');
assert(bsa._mapIntentToStage('') === 'neutral', 'vazio → neutral');
assert(bsa._mapIntentToStage(null) === 'neutral', 'null → neutral');

// ═══════════════════════════════════════════════════════════════════
// TESTE 4: CLASSIFICAÇÃO POR MENSAGEM (heurística local)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 4] Classificação por mensagem');
console.log('─'.repeat(50));

const r41 = bsa._classifyStageFromMessage('Quero comprar agora');
assert(r41.stage === 'decision', 'quero comprar → decision');

const r42 = bsa._classifyStageFromMessage('Quanto custa? Como funciona?');
assert(r42.stage === 'discovery', 'como funciona → discovery');

const r43 = bsa._classifyStageFromMessage('Falar com atendente');
assert(r43.stage === 'support', 'falar com atendente → support');

const r44 = bsa._classifyStageFromMessage('Oi, tudo bem?');
assert(r44.stage === 'neutral', 'saudação → neutral');

// ═══════════════════════════════════════════════════════════════════
// TESTE 5: RESOLUÇÃO POR INTENÇÃO (Hierarquia)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 5] Resolução por intenção');
console.log('─'.repeat(50));

const r51 = bsa.resolveBuyerStage({ intent: 'buy', featureFlags: featureFlagsEnabled });
assert(r51.stage === 'decision', 'intent buy → stage=decision');
assert(r51.source === 'intent_authority', 'intent buy → source=intent_authority');
assert(r51.journeyStage === 'compra', 'intent buy → journeyStage=compra');

const r52 = bsa.resolveBuyerStage({ intent: 'info', featureFlags: featureFlagsEnabled });
assert(r52.stage === 'discovery', 'intent info → stage=discovery');

const r53 = bsa.resolveBuyerStage({ intent: 'post_sale', featureFlags: featureFlagsEnabled });
assert(r53.stage === 'post_sale', 'intent post_sale → stage=post_sale');

const r54 = bsa.resolveBuyerStage({ featureFlags: featureFlagsEnabled });
assert(r54.stage === 'neutral', 'sem intenção → stage=neutral');
assert(r54.source === 'none', 'sem intenção → source=none');

// ═══════════════════════════════════════════════════════════════════
// TESTE 6: HIERARQUIA — V19 VS INTENÇÃO VS JOURNEY VS LEAD
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 6] Hierarquia de fonte');
console.log('─'.repeat(50));

// V19 vence (prioridade máxima)
const r61 = bsa.resolveBuyerStage({
    userMessage: 'Quero comprar',
    intent: 'info',
    featureFlags: featureFlagsEnabled,
    modules: {
        v19: {
            decide: () => ({ active: true, buyerStage: 'decision' })
        }
    }
});
assert(r61.stage === 'decision', 'V19 vence → stage=decision');
assert(r61.source === 'v19', 'V19 vence → source=v19');

// Intention vence quando V17 ausente
const r62 = bsa.resolveBuyerStage({
    userMessage: 'Quero comprar',
    intent: 'buy',
    featureFlags: featureFlagsEnabled
});
assert(r62.stage === 'decision', 'intenção vence → stage=decision');
assert(r62.source === 'intent_authority', 'intenção vence → source=intent_authority');

// Journey vence quando nenhum outro
const r63 = bsa.resolveBuyerStage({
    userMessage: 'Quanto custa?',
    featureFlags: featureFlagsEnabled,
    modules: {
        journeyAnalyzer: {
            analyzeJourneyStage: () => 'negociacao'
        }
    }
});
assert(r63.stage === 'decision', 'journey vence → stage=decision');
assert(r63.source === 'journey_analyzer', 'journey vence → source=journey_analyzer');

// Lead vence quando nenhum outro
const r64 = bsa.resolveBuyerStage({
    userMessage: 'Oi',
    featureFlags: featureFlagsEnabled,
    lead: { journeyStage: 'descoberta' }
});
assert(r64.source === 'lead_capture', 'lead vence → source=lead_capture');

// ═══════════════════════════════════════════════════════════════════
// TESTE 7: MONOTONIA (avanço de estágio)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 7] Monotonia');
console.log('─'.repeat(50));

assert(bsa._isAdvanced('discovery', 'decision') === true, 'discovery → decision é avançado');
assert(bsa._isAdvanced('decision', 'discovery') === false, 'decision → discovery NÃO é avançado');
assert(bsa._isAdvanced('neutral', 'discovery') === true, 'neutral → discovery é avançado');
assert(bsa._isAdvanced('decision', 'decision') === false, 'decision → decision NÃO é avançado');

// ═══════════════════════════════════════════════════════════════════
// TESTE 8: TRACES — RASTREABILIDADE
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 8] Trace — rastreabilidade');
console.log('─'.repeat(50));

const r81 = bsa.resolveBuyerStage({ intent: 'buy', featureFlags: featureFlagsEnabled });
assert(Array.isArray(r81.trace), 'trace é um array');
assert(r81.trace.length > 0, 'trace não está vazio');

// ═══════════════════════════════════════════════════════════════════
// TESTE 9: ISOLAMENTO ENTRE TENANTS
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 9] Isolamento entre tenants');
console.log('─'.repeat(50));

const r91 = bsa.resolveBuyerStage({ intent: 'buy', conversationId: 'conv_a', apiKey: 'tenant_a', featureFlags: featureFlagsEnabled });
assert(r91.stage === 'decision', 'tenant_a → stage=decision');

const r92 = bsa.resolveBuyerStage({ intent: 'info', conversationId: 'conv_b', apiKey: 'tenant_b', featureFlags: featureFlagsEnabled });
assert(r92.stage === 'discovery', 'tenant_b → stage=discovery');

// ═══════════════════════════════════════════════════════════════════
// TESTE 10: TRY/CATCH TOTAL
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 10] Try/catch total');
console.log('─'.repeat(50));

const r101 = bsa.resolveBuyerStage({
    userMessage: 'Quero comprar',
    intent: 'buy',
    featureFlags: featureFlagsEnabled,
    modules: {
        v19: {
            decide: () => { throw new Error('V19 falhou'); }
        }
    }
});
assert(r101.stage === 'decision', 'V19 erro → cai para intenção → stage=decision');
assert(r101.source === 'intent_authority', 'V19 erro → source=intent_authority');

// ═══════════════════════════════════════════════════════════════════
// RESULTADO FINAL
// ═══════════════════════════════════════════════════════════════════

console.log('\n' + '═'.repeat(50));
console.log(`🏁 RESULTADO: ${passed} passaram, ${failed} falharam`);
if (failed === 0) {
    console.log('🚀 TODOS OS TESTES BUYER STAGE AUTHORITY PASSARAM!\n');
    process.exit(0);
} else {
    console.error(`⚠️ ${failed} teste(s) falharam!\n`);
    process.exit(1);
}
