/**
 * 🧪 TESTES — LINK AUTHORITY (V13.5)
 *
 * Valida a autoridade única de resolução de links (Contrato 004):
 * - Hierarquia de decisão: frontend > contexto da página > config do tenant > env > fallback por intenção > extraídos
 * - URL Guard (anti-corrupção)
 * - Feature flag FEATURE_LINK_AUTHORITY (bypass quando desabilitada)
 * - Não inventa link: retorna null quando não há base
 * - try/catch total: nunca quebra o fluxo do caller
 *
 * @version 1.0.0
 */

'use strict';

const linkAuthority = require('../lib/link-authority');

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

assert(typeof linkAuthority === 'object', 'linkAuthority é um objeto');
assert(typeof linkAuthority.resolveLink === 'function', 'resolveLink é uma função');

// ═══════════════════════════════════════════════════════════════════
// TESTE 2: GUARD — FEATURE FLAG
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 2] Guard — feature flag');
console.log('─'.repeat(50));

const r21 = linkAuthority.resolveLink({
    context: { checkoutLink: 'https://pay.hotmart.com/G103177435I' },
    featureFlags: featureFlagsDisabled
});
assert(r21.decision === 'bypass', 'Feature flag desabilitada → decision=bypass');
assert(r21.reason === 'feature_disabled', 'Feature flag desabilitada → reason=feature_disabled');
assert(r21.url === null, 'Feature flag desabilitada → url=null');

const r22 = linkAuthority.resolveLink({
    context: { checkoutLink: 'https://pay.hotmart.com/G103177435I' },
    featureFlags: noFeatureFlags
});
assert(r22.decision === 'link', 'Sem feature flags → habilitado por padrão');

// ═══════════════════════════════════════════════════════════════════
// TESTE 3: HIERARQUIA — FRONTEND (prioridade máxima)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 3] Hierarquia — frontend (auto-detetado)');
console.log('─'.repeat(50));

const r31 = linkAuthority.resolveLink({
    context: { checkoutLink: 'https://pay.kiwify.com.br/checkout-abc' },
    featureFlags: featureFlagsEnabled
});
assert(r31.decision === 'link', 'frontend checkoutLink → decision=link');
assert(r31.url === 'https://pay.kiwify.com.br/checkout-abc', 'frontend → url correta');
assert(r31.source === 'link_authority:frontend', 'frontend → source=frontend');
assert(r31.valid === true, 'frontend → valid=true');

// ═══════════════════════════════════════════════════════════════════
// TESTE 4: HIERARQUIA — CONTEXTO DA PÁGINA (checkoutUrl / checkout_url)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 4] Hierarquia — contexto da página');
console.log('─'.repeat(50));

const r41 = linkAuthority.resolveLink({
    context: { checkoutUrl: 'https://checkout.eduzz.com/12345' },
    featureFlags: featureFlagsEnabled
});
assert(r41.decision === 'link', 'checkoutUrl → decision=link');
assert(r41.url === 'https://checkout.eduzz.com/12345', 'checkoutUrl → url correta');
assert(r41.source === 'link_authority:page_context', 'checkoutUrl → source=page_context');

const r42 = linkAuthority.resolveLink({
    context: { checkout_url: 'https://ev.braip.com/ref?pv=xyz' },
    featureFlags: featureFlagsEnabled
});
assert(r42.decision === 'link', 'checkout_url → decision=link');
assert(r42.url === 'https://ev.braip.com/ref?pv=xyz', 'checkout_url → url correta');

// ═══════════════════════════════════════════════════════════════════
// TESTE 5: HIERARQUIA — CONFIGURAÇÃO DO TENANT
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 5] Hierarquia — configuração do tenant');
console.log('─'.repeat(50));

const r51 = linkAuthority.resolveLink({
    context: {},
    tenantConfig: { checkout_url: 'https://pay.hotmart.com/tenant-config' },
    featureFlags: featureFlagsEnabled
});
assert(r51.decision === 'link', 'tenantConfig.checkout_url → decision=link');
assert(r51.url === 'https://pay.hotmart.com/tenant-config', 'tenant → url correta');
assert(r51.source === 'link_authority:tenant_config', 'tenant → source=tenant_config');

const r52 = linkAuthority.resolveLink({
    context: {},
    tenantConfig: { link_checkout: 'https://pay.kiwify.com.br/link-checkout' },
    featureFlags: featureFlagsEnabled
});
assert(r52.decision === 'link', 'tenantConfig.link_checkout → decision=link');
assert(r52.url === 'https://pay.kiwify.com.br/link-checkout', 'tenant link_checkout → url correta');

// ═══════════════════════════════════════════════════════════════════
// TESTE 6: HIERARQUIA — ENV DEFAULT_CHECKOUT_URL
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 6] Hierarquia — DEFAULT_CHECKOUT_URL do ambiente');
console.log('─'.repeat(50));

const oldEnv = process.env.DEFAULT_CHECKOUT_URL;
process.env.DEFAULT_CHECKOUT_URL = 'https://paypal.com/checkout';

const r61 = linkAuthority.resolveLink({
    context: {},
    tenantConfig: {},
    featureFlags: featureFlagsEnabled
});
assert(r61.decision === 'link', 'env DEFAULT_CHECKOUT_URL → decision=link');
assert(r61.url === 'https://paypal.com/checkout', 'env → url correta');
assert(r61.source === 'link_authority:env', 'env → source=env');

process.env.DEFAULT_CHECKOUT_URL = oldEnv;

// ═══════════════════════════════════════════════════════════════════
// TESTE 7: FALLBACK POR INTENÇÃO (checkout > whatsapp)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 7] Fallback por intenção');
console.log('─'.repeat(50));

// buy com checkout (via PASSO 1 frontend — prioridade máxima)
const r71 = linkAuthority.resolveLink({
    intent: 'buy',
    context: { checkoutLink: 'https://pay.hotmart.com/G103177435I' },
    featureFlags: featureFlagsEnabled
});
assert(r71.decision === 'link', 'buy + checkout → decision=link');
assert(r71.reason === 'frontend_auto_detected', 'buy + checkout → reason=frontend_auto_detected');
assert(r71.url === 'https://pay.hotmart.com/G103177435I', 'buy + checkout → url correta');

// buy sem checkout, com whatsapp fallback
const r72 = linkAuthority.resolveLink({
    intent: 'buy',
    context: {},
    data: { whatsappLink: 'https://wa.me/5511999998888' },
    featureFlags: featureFlagsEnabled
});
assert(r72.decision === 'link', 'buy sem checkout + whatsapp → decision=link');
assert(r72.url === 'https://wa.me/5511999998888', 'buy → whatsapp fallback');
assert(r72.reason === 'whatsapp_fallback_for_buy', 'buy → reason=whatsapp_fallback_for_buy');

// support com whatsapp
const r73 = linkAuthority.resolveLink({
    intent: 'support',
    context: {},
    data: { whatsappLink: 'https://wa.me/5511999998888' },
    featureFlags: featureFlagsEnabled
});
assert(r73.decision === 'link', 'support + whatsapp → decision=link');
assert(r73.reason === 'whatsapp_for_support', 'support → reason=whatsapp_for_support');

// link_broken com whatsapp
const r74 = linkAuthority.resolveLink({
    intent: 'link_broken',
    context: {},
    data: { whatsappLink: 'https://wa.me/5511999998888' },
    featureFlags: featureFlagsEnabled
});
assert(r74.decision === 'link', 'link_broken + whatsapp → decision=link');

// price_objection (não deve gerar link — sem checkout disponível)
const r75 = linkAuthority.resolveLink({
    intent: 'price_objection',
    context: {},
    featureFlags: featureFlagsEnabled
});
assert(r75.decision === 'no_link', 'price_objection → decision=no_link');
assert(r75.url === null, 'price_objection → url=null');

// info (não deve gerar link — sem checkout disponível)
const r76 = linkAuthority.resolveLink({
    intent: 'info',
    context: {},
    featureFlags: featureFlagsEnabled
});
assert(r76.decision === 'no_link', 'info → decision=no_link');
assert(r76.url === null, 'info → url=null');

// ═══════════════════════════════════════════════════════════════════
// TESTE 8: LINKS EXTRAÍDOS (último recurso)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 8] Links extraídos (último recurso)');
console.log('─'.repeat(50));

const r81 = linkAuthority.resolveLink({
    intent: 'info',
    context: {},
    tenantConfig: {},
    data: { linksExtraidos: ['https://pay.hotmart.com/G103177435I', 'https://exemplo.com/page'] },
    featureFlags: featureFlagsEnabled
});
assert(r81.decision === 'link', 'links extraídos → decision=link');
assert(r81.url === 'https://pay.hotmart.com/G103177435I', 'links extraídos → primeiro válido');

// ═══════════════════════════════════════════════════════════════════
// TESTE 9: URL GUARD — anti-corrupção
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 9] URL Guard — anti-corrupção');
console.log('─'.repeat(50));

const r91 = linkAuthority.resolveLink({
    context: { checkoutLink: 'http://localhost:3000/checkout' },
    featureFlags: featureFlagsEnabled
});
assert(r91.decision === 'no_link', 'URL interna (localhost) → decision=no_link');
assert(r91.url === null, 'URL interna → url=null');

const r92 = linkAuthority.resolveLink({
    context: { checkoutLink: 'not-a-url' },
    featureFlags: featureFlagsEnabled
});
assert(r92.decision === 'no_link', 'URL inválida → decision=no_link');
assert(r92.url === null, 'URL inválida → url=null');

const r93 = linkAuthority.resolveLink({
    context: { checkoutLink: '' },
    featureFlags: featureFlagsEnabled
});
assert(r93.decision === 'no_link', 'URL vazia → decision=no_link');

// ═══════════════════════════════════════════════════════════════════
// TESTE 10: SEM LINK DISPONÍVEL
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 10] Sem link disponível');
console.log('─'.repeat(50));

const r101 = linkAuthority.resolveLink({
    intent: 'buy',
    context: {},
    tenantConfig: {},
    data: {},
    featureFlags: featureFlagsEnabled
});
assert(r101.decision === 'no_link', 'sem link → decision=no_link');
assert(r101.url === null, 'sem link → url=null');
assert(r101.valid === false, 'sem link → valid=false');

// ═══════════════════════════════════════════════════════════════════
// TESTE 11: TRY/CATCH TOTAL
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 11] Try/catch total');
console.log('─'.repeat(50));

const r111 = linkAuthority.resolveLink(null);
assert(r111.decision === 'no_link', 'Params null → decision=no_link');
assert(r111.url === null, 'Params null → url=null');

const r112 = linkAuthority.resolveLink(undefined);
assert(r112.decision === 'no_link', 'Params undefined → decision=no_link');
assert(r112.url === null, 'Params undefined → url=null');

// ═══════════════════════════════════════════════════════════════════
// RESULTADO FINAL
// ═══════════════════════════════════════════════════════════════════

console.log('\n' + '═'.repeat(50));
console.log(`🏁 RESULTADO: ${passed} passaram, ${failed} falharam`);
if (failed === 0) {
    console.log('🚀 TODOS OS TESTES LINK AUTHORITY PASSARAM!\n');
    process.exit(0);
} else {
    console.error(`⚠️ ${failed} teste(s) falharam!\n`);
    process.exit(1);
}
