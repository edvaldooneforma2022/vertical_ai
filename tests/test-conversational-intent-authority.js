/**
 * 🧪 TESTES — CONVERSATIONAL INTENT AUTHORITY (V13.6)
 *
 * Valida a autoridade única de intenção conversacional (Contrato 004):
 * - Consolida decision-core (V10.1), V13 Intent Classifier, V16.2 Decision Engine,
 *   V15.5 Knowledge Enforcer e V17 Orchestrator
 * - Hierarquia de conflito: V17 > V16 > V13 > V10 > heurística local
 * - Feature flag FEATURE_CONVERSATIONAL_INTENT_AUTHORITY (bypass quando desabilitada)
 * - Não decide checkout/CTA/link (apenas intenção + ação recomendada)
 * - try/catch total: nunca quebra o fluxo do caller
 * - Isolamento entre tenants
 *
 * @version 1.0.0
 */

'use strict';

const cia = require('../lib/conversational-intent-authority');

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

assert(typeof cia === 'object', 'cia é um objeto');
assert(typeof cia.resolveConversationIntent === 'function', 'resolveConversationIntent é uma função');
assert(typeof cia._mapIntent === 'function', '_mapIntent é uma função');
assert(typeof cia._emptyResult === 'function', '_emptyResult é uma função');
assert(Array.isArray(cia.BUY_INTENTS), 'BUY_INTENTS é um array');
assert(Array.isArray(cia.SUPPORT_INTENTS), 'SUPPORT_INTENTS é um array');
assert(Array.isArray(cia.NO_CHECKOUT_INTENTS), 'NO_CHECKOUT_INTENTS é um array');

// ═══════════════════════════════════════════════════════════════════
// TESTE 2: GUARD — FEATURE FLAG
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 2] Guard — feature flag');
console.log('─'.repeat(50));

const r21 = cia.resolveConversationIntent({
    userMessage: 'Quero comprar agora',
    featureFlags: featureFlagsDisabled
});
assert(r21.decision === undefined || r21.nextAction === 'no_action' || r21.intent === 'neutral', 'Feature flag desabilitada → bypass');
assert(r21.reason === 'feature_disabled', 'Feature flag desabilitada → reason=feature_disabled');

const r22 = cia.resolveConversationIntent({
    userMessage: 'Quero comprar agora',
    featureFlags: noFeatureFlags
});
assert(r22.nextAction !== 'no_action' || r22.intent === 'buy', 'Sem feature flags → habilitado por padrão');

// ═══════════════════════════════════════════════════════════════════
// TESTE 3: GUARD — MENSAGEM VAZIA / NULA
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 3] Guard — mensagem vazia/nula');
console.log('─'.repeat(50));

const r31 = cia.resolveConversationIntent(null);
assert(r31.intent === 'neutral', 'Params null → intent=neutral');
assert(r31.nextAction === 'no_action', 'Params null → nextAction=no_action');

const r32 = cia.resolveConversationIntent(undefined);
assert(r32.intent === 'neutral', 'Params undefined → intent=neutral');

const r33 = cia.resolveConversationIntent({ userMessage: '' });
assert(r33.intent === 'neutral', 'Mensagem vazia → intent=neutral');

const r34 = cia.resolveConversationIntent({ userMessage: '   ' });
assert(r34.intent === 'neutral', 'Mensagem só espaços → intent=neutral');

// ═══════════════════════════════════════════════════════════════════
// TESTE 4: HEURÍSTICA LOCAL (sem módulos externos)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 4] Heurística local (sem módulos externos)');
console.log('─'.repeat(50));

const r41 = cia.resolveConversationIntent({
    userMessage: 'Quero comprar agora',
    featureFlags: featureFlagsEnabled
});
assert(r41.intent === 'buy', 'buy → intent=buy');
assert(r41.allowCheckout === false, 'buy sem checkout → allowCheckout=false');
assert(r41.nextAction === 'inject_whatsapp', 'buy sem checkout → nextAction=inject_whatsapp (fallback)');

const r42 = cia.resolveConversationIntent({
    userMessage: 'Falar com atendente no WhatsApp',
    featureFlags: featureFlagsEnabled
});
assert(r42.intent === 'support', 'support → intent=support');
assert(r42.allowWhatsApp === false, 'support sem whatsapp → allowWhatsApp=false');
assert(r42.nextAction === 'no_action', 'support sem whatsapp → nextAction=no_action');

const r43 = cia.resolveConversationIntent({
    userMessage: 'Isso é golpe, não confio',
    featureFlags: featureFlagsEnabled
});
assert(r43.intent === 'objection', 'objection → intent=objection');
assert(r43.allowCheckout === false, 'objection → allowCheckout=false');

const r44 = cia.resolveConversationIntent({
    userMessage: 'Quanto custa? Qual o preço?',
    featureFlags: featureFlagsEnabled
});
assert(r44.intent === 'price', 'price → intent=price');
assert(r44.allowCheckout === false, 'price sem checkout → allowCheckout=false');

const r45 = cia.resolveConversationIntent({
    userMessage: 'Como funciona o produto?',
    featureFlags: featureFlagsEnabled
});
assert(r45.intent === 'explain', 'explain → intent=explain');
assert(r45.nextAction === 'explain', 'explain → nextAction=explain');

const r46 = cia.resolveConversationIntent({
    userMessage: 'Oi, tudo bem?',
    featureFlags: featureFlagsEnabled
});
assert(r46.intent === 'neutral', 'neutral → intent=neutral');
assert(r46.nextAction === 'no_action', 'neutral → nextAction=no_action');

const r47 = cia.resolveConversationIntent({
    userMessage: 'Tchau, até mais',
    featureFlags: featureFlagsEnabled
});
assert(r47.intent === 'exit', 'exit → intent=exit');
assert(r47.nextAction === 'exit', 'exit → nextAction=exit');

// ═══════════════════════════════════════════════════════════════════
// TESTE 5: MAPEAMENTO DE INTENÇÕES DOS MÓDULOS EXISTENTES
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 5] Mapeamento de intenções dos módulos existentes');
console.log('─'.repeat(50));

// V17 categorias
assert(cia._mapIntent('buy') === 'buy', 'V17 buy → buy');
assert(cia._mapIntent('link_request') === 'buy', 'V17 link_request → buy');
assert(cia._mapIntent('price') === 'price', 'V17 price → price');
assert(cia._mapIntent('objection') === 'objection', 'V17 objection → objection');
assert(cia._mapIntent('guarantee') === 'objection', 'V17 guarantee → objection');
assert(cia._mapIntent('support') === 'support', 'V17 support → support');
assert(cia._mapIntent('explain') === 'explain', 'V17 explain → explain');
assert(cia._mapIntent('info') === 'info', 'V17 info → info');
assert(cia._mapIntent('exit') === 'exit', 'V17 exit → exit');

// V13 categorias
assert(cia._mapIntent('READY_TO_BUY') === 'buy', 'V13 READY_TO_BUY → buy');
assert(cia._mapIntent('INTEREST') === 'info', 'V13 INTEREST → info');
assert(cia._mapIntent('DOUBT') === 'explain', 'V13 DOUBT → explain');
assert(cia._mapIntent('OBJECTION') === 'objection', 'V13 OBJECTION → objection');
assert(cia._mapIntent('SUPPORT') === 'support', 'V13 SUPPORT → support');
assert(cia._mapIntent('GREETING') === 'neutral', 'V13 GREETING → neutral');
assert(cia._mapIntent('GENERIC') === 'neutral', 'V13 GENERIC → neutral');

// V10 categorias
assert(cia._mapIntent('human') === 'support', 'V10 human → support');
assert(cia._mapIntent('post_sale') === 'post_sale', 'V10 post_sale → post_sale');
assert(cia._mapIntent('checkout_issue') === 'objection', 'V10 checkout_issue → objection');

// V16 decisões
assert(cia._mapIntent('BUY') === 'buy', 'V16 BUY → buy');
assert(cia._mapIntent('REBUY') === 'buy', 'V16 REBUY → buy');
assert(cia._mapIntent('PRICE') === 'price', 'V16 PRICE → price');
assert(cia._mapIntent('FORCE_CLOSE') === 'buy', 'V16 FORCE_CLOSE → buy');
assert(cia._mapIntent('SUPPORT') === 'support', 'V16 SUPPORT → support');
assert(cia._mapIntent('DELAY') === 'neutral', 'V16 DELAY → neutral');
assert(cia._mapIntent('DEFAULT') === 'neutral', 'V16 DEFAULT → neutral');

// Desconhecido → neutral
assert(cia._mapIntent('desconhecido') === 'neutral', 'desconhecido → neutral');
assert(cia._mapIntent('') === 'neutral', 'vazio → neutral');
assert(cia._mapIntent(null) === 'neutral', 'null → neutral');

// ═══════════════════════════════════════════════════════════════════
// TESTE 6: HIERARQUIA DE CONFLITO (V17 > V16 > V13 > V10)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 6] Hierarquia de conflito');
console.log('─'.repeat(50));

// V17 vence (prioridade máxima)
const r61 = cia.resolveConversationIntent({
    userMessage: 'Quero comprar',
    featureFlags: featureFlagsEnabled,
    modules: {
        v17: {
            buildStrategy: () => ({ intent: 'buy', sellMode: 'direct', tone: 'direct', allowCheckout: true, allowWhatsApp: false })
        },
        v16: {
            detectDecision: () => ({ decision: 'SUPPORT', reason: 'support_detected', matchedPattern: 'whatsapp' })
        },
        v13: {
            classifyIntent: () => ({ intent: 'SUPPORT', confidence: 0.9, matchedPattern: 'whatsapp' })
        }
    }
});
assert(r61.intent === 'buy', 'V17 vence → intent=buy');
assert(r61.source === 'v17', 'V17 vence → source=v17');
assert(r61.allowCheckout === false, 'V17 vence sem checkout → allowCheckout=false');

// V16 vence quando V17 ausente
const r62 = cia.resolveConversationIntent({
    userMessage: 'Quero comprar',
    featureFlags: featureFlagsEnabled,
    modules: {
        v16: {
            detectDecision: () => ({ decision: 'BUY', reason: 'high_intent', matchedPattern: 'quero comprar' })
        },
        v13: {
            classifyIntent: () => ({ intent: 'DOUBT', confidence: 0.85, matchedPattern: 'como funciona' })
        }
    }
});
assert(r62.intent === 'buy', 'V16 vence → intent=buy');
assert(r62.source === 'v16', 'V16 vence → source=v16');

// V13 vence quando V17 e V16 ausentes
const r63 = cia.resolveConversationIntent({
    userMessage: 'Quero comprar',
    featureFlags: featureFlagsEnabled,
    modules: {
        v13: {
            classifyIntent: () => ({ intent: 'READY_TO_BUY', confidence: 0.95, matchedPattern: 'quero comprar' })
        }
    }
});
assert(r63.intent === 'buy', 'V13 vence → intent=buy');
assert(r63.source === 'v13', 'V13 vence → source=v13');

// V10 vence quando todos os outros ausentes
const r64 = cia.resolveConversationIntent({
    userMessage: 'Quero comprar',
    featureFlags: featureFlagsEnabled,
    modules: {
        decisionCore: {
            buildDecision: () => ({ intent: 'buy', shouldOverride: true })
        }
    }
});
assert(r64.intent === 'buy', 'V10 vence → intent=buy');
assert(r64.source === 'v10', 'V10 vence → source=v10');

// ═══════════════════════════════════════════════════════════════════
// TESTE 7: CONTEXTO — SEM CHECKOUT DISPONÍVEL
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 7] Contexto — sem checkout disponível');
console.log('─'.repeat(50));

const r71 = cia.resolveConversationIntent({
    userMessage: 'Quero comprar agora',
    featureFlags: featureFlagsEnabled,
    pageData: {} // sem checkoutLink
});
assert(r71.intent === 'buy', 'buy sem checkout → intent=buy');
assert(r71.allowCheckout === false, 'buy sem checkout → allowCheckout=false');
assert(r71.nextAction === 'inject_whatsapp', 'buy sem checkout → nextAction injetado');

// ═══════════════════════════════════════════════════════════════════
// TESTE 8: CONTEXTO — COM CHECKOUT DISPONÍVEL
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 8] Contexto — com checkout disponível');
console.log('─'.repeat(50));

const r81 = cia.resolveConversationIntent({
    userMessage: 'Quero comprar agora',
    featureFlags: featureFlagsEnabled,
    pageData: { checkoutLink: 'https://pay.hotmart.com/G103177435I' }
});
assert(r81.intent === 'buy', 'buy com checkout → intent=buy');
assert(r81.allowCheckout === true, 'buy com checkout → allowCheckout=true');
assert(r81.nextAction === 'inject_checkout', 'buy com checkout → nextAction=inject_checkout');

// ═══════════════════════════════════════════════════════════════════
// TESTE 9: TRACE — rastreabilidade para diagnóstico
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 9] Trace — rastreabilidade');
console.log('─'.repeat(50));

const r91 = cia.resolveConversationIntent({
    userMessage: 'Quero comprar',
    featureFlags: featureFlagsEnabled,
    modules: {
        v13: {
            classifyIntent: () => ({ intent: 'READY_TO_BUY', confidence: 0.95, matchedPattern: 'quero comprar' })
        }
    }
});
assert(Array.isArray(r91.trace), 'trace é um array');
assert(r91.trace.length > 0, 'trace não está vazio');
assert(r91.trace.some(t => t.includes('v13_intent')), 'trace contém v13_intent');

// ═══════════════════════════════════════════════════════════════════
// TESTE 10: ISOLAMENTO ENTRE TENANTS
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 10] Isolamento entre tenants');
console.log('─'.repeat(50));

const r101 = cia.resolveConversationIntent({
    userMessage: 'Quero comprar',
    apiKey: 'tenant_a',
    conversationId: 'conv_a',
    featureFlags: featureFlagsEnabled
});
assert(r101.intent === 'buy', 'tenant_a → intent=buy');

const r102 = cia.resolveConversationIntent({
    userMessage: 'Falar com suporte',
    apiKey: 'tenant_b',
    conversationId: 'conv_b',
    featureFlags: featureFlagsEnabled
});
assert(r102.intent === 'support', 'tenant_b → intent=support');

// apiKey e conversationId não vazam entre chamadas (autoridade é stateless)
assert(r101.intent !== r102.intent, 'tenants diferentes → intenções diferentes');

// ═══════════════════════════════════════════════════════════════════
// TESTE 11: TRY/CATCH TOTAL
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 11] Try/catch total');
console.log('─'.repeat(50));

// Módulo que lança erro
const r111 = cia.resolveConversationIntent({
    userMessage: 'Quero comprar',
    featureFlags: featureFlagsEnabled,
    modules: {
        v17: {
            buildStrategy: () => { throw new Error('V17 falhou'); }
        },
        v13: {
            classifyIntent: () => ({ intent: 'READY_TO_BUY', confidence: 0.95 })
        }
    }
});
assert(r111.intent === 'buy', 'V17 erro → cai para V13 → intent=buy');
assert(r111.source === 'v13', 'V17 erro → source=v13');

// Módulo que lança erro em todos
const r112 = cia.resolveConversationIntent({
    userMessage: 'Quero comprar',
    featureFlags: featureFlagsEnabled,
    modules: {
        v17: {
            buildStrategy: () => { throw new Error('V17 falhou'); }
        },
        v16: {
            detectDecision: () => { throw new Error('V16 falhou'); }
        },
        v13: {
            classifyIntent: () => { throw new Error('V13 falhou'); }
        },
        decisionCore: {
            buildDecision: () => { throw new Error('V10 falhou'); }
        }
    }
});
assert(r112.intent === 'buy', 'todos erro → heurística local → intent=buy');
assert(r112.source === 'local_heuristic', 'todos erro → source=local_heuristic');

// ═══════════════════════════════════════════════════════════════════
// RESULTADO FINAL
// ═══════════════════════════════════════════════════════════════════

console.log('\n' + '═'.repeat(50));
console.log(`🏁 RESULTADO: ${passed} passaram, ${failed} falharam`);
if (failed === 0) {
    console.log('🚀 TODOS OS TESTES CONVERSATIONAL INTENT AUTHORITY PASSARAM!\n');
    process.exit(0);
} else {
    console.error(`⚠️ ${failed} teste(s) falharam!\n`);
    process.exit(1);
}
