/**
 * 🧪 TESTES — CTA AUTHORITY (V13.4)
 *
 * Valida a autoridade única de CTA (Contrato 004):
 * - Hierarquia de decisão: checkout > schedule > whatsapp > none
 * - Consome checkoutLink da Checkout Authority
 * - Feature flag FEATURE_CTA_AUTHORITY (bypass quando desabilitada)
 * - Apenas 1 CTA final por resposta
 * - try/catch total: nunca quebra o fluxo do caller
 *
 * @version 1.0.0
 */

'use strict';

const ctaAuthority = require('../lib/cta-authority');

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

assert(typeof ctaAuthority === 'object', 'ctaAuthority é um objeto');
assert(typeof ctaAuthority.resolveCTA === 'function', 'resolveCTA é uma função');

// ═══════════════════════════════════════════════════════════════════
// TESTE 2: GUARD — FEATURE FLAG
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 2] Guard — feature flag');
console.log('─'.repeat(50));

const r21 = ctaAuthority.resolveCTA({
    intent: 'buy',
    checkoutLink: 'https://pay.hotmart.com/G103177435I',
    featureFlags: featureFlagsDisabled
});
assert(r21.decision === 'bypass', 'Feature flag desabilitada → decision=bypass');
assert(r21.reason === 'feature_disabled', 'Feature flag desabilitada → reason=feature_disabled');
assert(r21.cta === null, 'Feature flag desabilitada → cta=null');

const r22 = ctaAuthority.resolveCTA({
    intent: 'buy',
    checkoutLink: 'https://pay.hotmart.com/G103177435I',
    featureFlags: noFeatureFlags
});
assert(r22.decision === 'cta', 'Sem feature flags → habilitado por padrão');

// ═══════════════════════════════════════════════════════════════════
// TESTE 3: HIERARQUIA — CHECKOUT (prioridade máxima para compra)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 3] Hierarquia — checkout (compra)');
console.log('─'.repeat(50));

const r31 = ctaAuthority.resolveCTA({
    intent: 'buy',
    checkoutLink: 'https://pay.hotmart.com/G103177435I',
    featureFlags: featureFlagsEnabled
});
assert(r31.decision === 'cta', 'buy + checkout → decision=cta');
assert(r31.cta.url === 'https://pay.hotmart.com/G103177435I', 'buy + checkout → url correta');
assert(r31.cta.text === 'Finalizar compra', 'buy + checkout → text=Finalizar compra');
assert(r31.valid === true, 'buy + checkout → valid=true');

const r32 = ctaAuthority.resolveCTA({
    intent: 'price_strong',
    checkoutLink: 'https://pay.kiwify.com.br/checkout-abc',
    featureFlags: featureFlagsEnabled
});
assert(r32.decision === 'cta', 'price_strong + checkout → decision=cta');
assert(r32.cta.url === 'https://pay.kiwify.com.br/checkout-abc', 'price_strong → url correta');

const r33 = ctaAuthority.resolveCTA({
    intent: 'link_request',
    checkoutLink: 'https://checkout.eduzz.com/12345',
    featureFlags: featureFlagsEnabled
});
assert(r33.decision === 'cta', 'link_request + checkout → decision=cta');

// ═══════════════════════════════════════════════════════════════════
// TESTE 4: HIERARQUIA — SCHEDULE (agendamento)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 4] Hierarquia — schedule (agendamento)');
console.log('─'.repeat(50));

const r41 = ctaAuthority.resolveCTA({
    intent: 'schedule',
    scheduleLink: 'https://linkmagico.app.br/agendar/abc123',
    featureFlags: featureFlagsEnabled
});
assert(r41.decision === 'cta', 'schedule + scheduleLink → decision=cta');
assert(r41.cta.url === 'https://linkmagico.app.br/agendar/abc123', 'schedule → url correta');
assert(r41.cta.text === 'Agendar', 'schedule → text=Agendar');

// ═══════════════════════════════════════════════════════════════════
// TESTE 5: HIERARQUIA — WHATSAPP (suporte/contato)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 5] Hierarquia — whatsapp (suporte/contato)');
console.log('─'.repeat(50));

const r51 = ctaAuthority.resolveCTA({
    intent: 'support',
    whatsappLink: 'https://wa.me/5511999998888',
    featureFlags: featureFlagsEnabled
});
assert(r51.decision === 'cta', 'support + whatsapp → decision=cta');
assert(r51.cta.url === 'https://wa.me/5511999998888', 'support → url correta');
assert(r51.cta.text === 'Falar com a equipe', 'support → text=Falar com a equipe');

const r52 = ctaAuthority.resolveCTA({
    intent: 'contact',
    whatsappLink: 'https://wa.me/5511999998888',
    featureFlags: featureFlagsEnabled
});
assert(r52.decision === 'cta', 'contact + whatsapp → decision=cta');

const r53 = ctaAuthority.resolveCTA({
    intent: 'link_broken',
    whatsappLink: 'https://wa.me/5511999998888',
    featureFlags: featureFlagsEnabled
});
assert(r53.decision === 'cta', 'link_broken + whatsapp → decision=cta');
assert(r53.cta.text === 'Falar no WhatsApp', 'link_broken → text=Falar no WhatsApp');

// ═══════════════════════════════════════════════════════════════════
// TESTE 6: SEM CTA (intenções informativas)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 6] Sem CTA (intenções informativas)');
console.log('─'.repeat(50));

const infoIntents = ['info', 'explain', 'price_objection'];
infoIntents.forEach(intent => {
    const r = ctaAuthority.resolveCTA({
        intent,
        checkoutLink: 'https://pay.hotmart.com/G103177435I',
        featureFlags: featureFlagsEnabled
    });
    assert(r.decision === 'no_cta', `${intent} → decision=no_cta`);
    assert(r.cta === null, `${intent} → cta=null`);
});

// ═══════════════════════════════════════════════════════════════════
// TESTE 7: SEM LINK DISPONÍVEL
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 7] Sem link disponível');
console.log('─'.repeat(50));

const r71 = ctaAuthority.resolveCTA({
    intent: 'buy',
    featureFlags: featureFlagsEnabled
});
assert(r71.decision === 'no_cta', 'buy sem checkout → decision=no_cta');
assert(r71.cta === null, 'buy sem checkout → cta=null');

const r72 = ctaAuthority.resolveCTA({
    intent: 'schedule',
    featureFlags: featureFlagsEnabled
});
assert(r72.decision === 'no_cta', 'schedule sem scheduleLink → decision=no_cta');

const r73 = ctaAuthority.resolveCTA({
    intent: 'support',
    featureFlags: featureFlagsEnabled
});
assert(r73.decision === 'no_cta', 'support sem whatsapp → decision=no_cta');

// ═══════════════════════════════════════════════════════════════════
// TESTE 8: EXISTING CTA (V17.2 já decidiu — validação)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 8] Existing CTA (V17.2 já decidiu)');
console.log('─'.repeat(50));

const r81 = ctaAuthority.resolveCTA({
    intent: 'buy',
    checkoutLink: 'https://pay.hotmart.com/G103177435I',
    existingCta: { text: 'Comprar agora', url: 'https://pay.hotmart.com/G103177435I' },
    featureFlags: featureFlagsEnabled
});
assert(r81.decision === 'cta', 'existing CTA válido para buy → decision=cta');
assert(r81.cta.url === 'https://pay.hotmart.com/G103177435I', 'existing CTA → url mantida');

// ═══════════════════════════════════════════════════════════════════
// TESTE 9: TRY/CATCH TOTAL
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 9] Try/catch total');
console.log('─'.repeat(50));

const r91 = ctaAuthority.resolveCTA(null);
assert(r91.decision === 'no_cta', 'Params null → decision=no_cta');
assert(r91.cta === null, 'Params null → cta=null');

const r92 = ctaAuthority.resolveCTA(undefined);
assert(r92.decision === 'no_cta', 'Params undefined → decision=no_cta');
assert(r92.cta === null, 'Params undefined → cta=null');

// ═══════════════════════════════════════════════════════════════════
// RESULTADO FINAL
// ═══════════════════════════════════════════════════════════════════

console.log('\n' + '═'.repeat(50));
console.log(`🏁 RESULTADO: ${passed} passaram, ${failed} falharam`);
if (failed === 0) {
    console.log('🚀 TODOS OS TESTES CTA AUTHORITY PASSARAM!\n');
    process.exit(0);
} else {
    console.error(`⚠️ ${failed} teste(s) falharam!\n`);
    process.exit(1);
}
