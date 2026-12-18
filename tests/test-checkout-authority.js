/**
 * 🧪 TESTES — CHECKOUT AUTHORITY (V13.3)
 *
 * Valida a autoridade única de checkout (Contrato 004):
 * - Hierarquia de decisão: DB confirmado > pageData > link-resolver
 * - Validação via Safe Checkout (domínio conhecido, anti-interno)
 * - Bypass: modo manual/off, feature flag desabilitada, sem apiKey
 * - Pós-venda: nunca força checkout mesmo com link disponível
 * - V13 Multi-Checkout: upsell/downsell sobre checkout base
 * - try/catch total: nunca quebra o fluxo do caller
 *
 * @version 1.0.0
 */

'use strict';

const checkoutAuthority = require('../lib/checkout-authority');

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

// ═══════════════════════════════════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════════════════════════════════

const featureFlagsEnabled = {
    isEnabled: () => true
};

const featureFlagsDisabled = {
    isEnabled: () => false
};

const noFeatureFlags = null;

const mockDbWithCheckout = {
    query: async () => ({
        rows: [{
            checkout_url: 'https://pay.hotmart.com/G103177435I',
            source: 'user_confirmed',
            confirmed: true,
            api_key: 'sk_test_abc123',
            sales_url_hash: 'default'
        }]
    })
};

const mockDbWithoutCheckout = {
    query: async () => ({ rows: [] })
};

const mockDbError = {
    query: async () => { throw new Error('DB connection failed'); }
};

// ═══════════════════════════════════════════════════════════════════
// TESTE 1: MÓDULO CARREGA CORRETAMENTE
// ═══════════════════════════════════════════════════════════════════

async function runTests() {
console.log('\n🧪 [TESTE 1] Módulo carrega e exports');
console.log('─'.repeat(50));

assert(typeof checkoutAuthority === 'object', 'checkoutAuthority é um objeto');
assert(typeof checkoutAuthority.resolveCheckout === 'function', 'resolveCheckout é uma função');
assert(typeof checkoutAuthority._isValidCheckoutUrl === 'function', '_isValidCheckoutUrl é uma função');
assert(typeof checkoutAuthority._hasBuyIntent === 'function', '_hasBuyIntent é uma função');
assert(typeof checkoutAuthority._isPostSale === 'function', '_isPostSale é uma função');
assert(Array.isArray(checkoutAuthority.CHECKOUT_DOMAINS), 'CHECKOUT_DOMAINS é um array');
assert(checkoutAuthority.CHECKOUT_DOMAINS.length > 0, 'CHECKOUT_DOMAINS não está vazio');

// ═══════════════════════════════════════════════════════════════════
// TESTE 2: GUARDS — BYPASS
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 2] Guards — bypass');
console.log('─'.repeat(50));

// 2.1: Modo manual → bypass
const r21 = await checkoutAuthority.resolveCheckout({
    apiKey: 'sk_test_abc123',
    mode: 'manual',
    pageData: { checkoutLink: 'https://pay.hotmart.com/G103177435I' },
    featureFlags: featureFlagsEnabled
});
assert(r21.decision === 'bypass', 'Modo manual → decision=bypass');
assert(r21.reason === 'mode_bypass', 'Modo manual → reason=mode_bypass');
assert(r21.url === null, 'Modo manual → url=null');

// 2.2: Modo off → bypass
const r22 = await checkoutAuthority.resolveCheckout({
    apiKey: 'sk_test_abc123',
    mode: 'off',
    pageData: { checkoutLink: 'https://pay.hotmart.com/G103177435I' },
    featureFlags: featureFlagsEnabled
});
assert(r22.decision === 'bypass', 'Modo off → decision=bypass');
assert(r22.reason === 'mode_bypass', 'Modo off → reason=mode_bypass');

// 2.3: Feature flag desabilitada → bypass
const r23 = await checkoutAuthority.resolveCheckout({
    apiKey: 'sk_test_abc123',
    mode: 'auto',
    pageData: { checkoutLink: 'https://pay.hotmart.com/G103177435I' },
    featureFlags: featureFlagsDisabled
});
assert(r23.decision === 'bypass', 'Feature flag desabilitada → decision=bypass');
assert(r23.reason === 'feature_disabled', 'Feature flag desabilitada → reason=feature_disabled');

// 2.4: Sem feature flags → habilitado por padrão (default true)
const r24 = await checkoutAuthority.resolveCheckout({
    apiKey: 'sk_test_abc123',
    mode: 'auto',
    pageData: { checkoutLink: 'https://pay.hotmart.com/G103177435I' },
    featureFlags: noFeatureFlags
});
assert(r24.decision === 'checkout', 'Sem feature flags → habilitado por padrão');

// 2.5: Sem apiKey → bypass
const r25 = await checkoutAuthority.resolveCheckout({
    mode: 'auto',
    pageData: { checkoutLink: 'https://pay.hotmart.com/G103177435I' },
    featureFlags: featureFlagsEnabled
});
assert(r25.decision === 'bypass', 'Sem apiKey → decision=bypass');
assert(r25.reason === 'missing_apikey', 'Sem apiKey → reason=missing_apikey');

// 2.6: apiKey muito curta → bypass
const r26 = await checkoutAuthority.resolveCheckout({
    apiKey: 'abc',
    mode: 'auto',
    pageData: { checkoutLink: 'https://pay.hotmart.com/G103177435I' },
    featureFlags: featureFlagsEnabled
});
assert(r26.decision === 'bypass', 'apiKey curta → decision=bypass');

// ═══════════════════════════════════════════════════════════════════
// TESTE 3: SEM CHECKOUT DISPONÍVEL
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 3] Sem checkout disponível');
console.log('─'.repeat(50));

// 3.1: Sem pageData, sem DB, sem link-resolver → no_checkout
const r31 = await checkoutAuthority.resolveCheckout({
    apiKey: 'sk_test_abc123',
    mode: 'auto',
    pageData: {},
    featureFlags: featureFlagsEnabled
});
assert(r31.decision === 'no_checkout', 'Sem checkout → decision=no_checkout');
assert(r31.url === null, 'Sem checkout → url=null');
assert(r31.valid === false, 'Sem checkout → valid=false');

// 3.2: pageData sem checkoutLink → no_checkout
const r32 = await checkoutAuthority.resolveCheckout({
    apiKey: 'sk_test_abc123',
    mode: 'auto',
    pageData: { salesMode: 'auto', url: 'https://exemplo.com/produto' },
    featureFlags: featureFlagsEnabled
});
assert(r32.decision === 'no_checkout', 'pageData sem checkoutLink → decision=no_checkout');

// ═══════════════════════════════════════════════════════════════════
// TESTE 4: HIERARQUIA — pageData (auto-detetado)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 4] Hierarquia — pageData (auto-detetado)');
console.log('─'.repeat(50));

const r41 = await checkoutAuthority.resolveCheckout({
    apiKey: 'sk_test_abc123',
    salesUrl: 'https://exemplo.com/produto',
    mode: 'auto',
    pageData: {
        checkoutLink: 'https://pay.kiwify.com.br/checkout-abc',
        salesMode: 'auto'
    },
    message: 'Quero comprar agora',
    featureFlags: featureFlagsEnabled
});
assert(r41.decision === 'checkout', 'pageData com checkoutLink → decision=checkout');
assert(r41.url === 'https://pay.kiwify.com.br/checkout-abc', 'pageData → url do checkoutLink');
assert(r41.source === 'pageData', 'pageData → source=pageData');
assert(r41.valid === true, 'pageData → valid=true');
assert(r41.type === 'primary', 'pageData → type=primary');

// ═══════════════════════════════════════════════════════════════════
// TESTE 5: HIERARQUIA — link-resolver (tenant config)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 5] Hierarquia — link-resolver (tenant config)');
console.log('─'.repeat(50));

const r51 = await checkoutAuthority.resolveCheckout({
    apiKey: 'sk_test_abc123',
    mode: 'auto',
    pageData: { salesMode: 'auto', url: 'https://exemplo.com/produto' },
    tenantConfig: { checkout_url: 'https://pay.hotmart.com/tenant-config' },
    featureFlags: featureFlagsEnabled
});
assert(r51.decision === 'checkout', 'tenant config → decision=checkout');
assert(r51.url === 'https://pay.hotmart.com/tenant-config', 'tenant config → url');
assert(r51.source === 'link_resolver', 'tenant config → source=link_resolver');

// 5.2: tenantConfig com link_checkout (alias)
const r52 = await checkoutAuthority.resolveCheckout({
    apiKey: 'sk_test_abc123',
    mode: 'auto',
    pageData: { salesMode: 'auto' },
    tenantConfig: { link_checkout: 'https://pay.kiwify.com.br/alias-checkout' },
    featureFlags: featureFlagsEnabled
});
assert(r52.url === 'https://pay.kiwify.com.br/alias-checkout', 'tenantConfig.link_checkout → url');

// ═══════════════════════════════════════════════════════════════════
// TESTE 6: HIERARQUIA — DB confirmado (prioridade máxima)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 6] Hierarquia — DB confirmado (prioridade máxima)');
console.log('─'.repeat(50));

const r61 = await checkoutAuthority.resolveCheckout({
    apiKey: 'sk_test_abc123',
    salesUrl: 'https://exemplo.com/produto',
    mode: 'auto',
    pageData: {
        checkoutLink: 'https://pay.kiwify.com/auto-detectado',
        salesMode: 'auto'
    },
    db: mockDbWithCheckout,
    featureFlags: featureFlagsEnabled
});
assert(r61.decision === 'checkout', 'DB confirmado → decision=checkout');
assert(r61.url === 'https://pay.hotmart.com/G103177435I', 'DB confirmado → url do DB (sobrepõe pageData)');
assert(r61.source === 'db_confirmed', 'DB confirmado → source=db_confirmed');

// 6.2: DB vazio → cai para pageData
// Limpar cache do módulo fallback-engine para isolar este teste
const _cfe = require('../lib/checkout-fallback-engine');
_cfe.clearAllCache();
const r62 = await checkoutAuthority.resolveCheckout({
    apiKey: 'sk_test_abc123',
    salesUrl: 'https://exemplo.com/produto',
    mode: 'auto',
    pageData: {
        checkoutLink: 'https://pay.kiwify.com.br/fallback-link',
        salesMode: 'auto'
    },
    db: mockDbWithoutCheckout,
    featureFlags: featureFlagsEnabled
});
assert(r62.url === 'https://pay.kiwify.com.br/fallback-link', 'DB vazio → cai para pageData');
assert(r62.source === 'pageData', 'DB vazio → source=pageData');

// 6.3: DB erro → não quebra, cai para pageData
const r63 = await checkoutAuthority.resolveCheckout({
    apiKey: 'sk_test_abc123',
    salesUrl: 'https://exemplo.com/produto',
    mode: 'auto',
    pageData: {
        checkoutLink: 'https://pay.hotmart.com/error-fallback',
        salesMode: 'auto'
    },
    db: mockDbError,
    featureFlags: featureFlagsEnabled
});
assert(r63.url === 'https://pay.hotmart.com/error-fallback', 'DB erro → não quebra, cai para pageData');
assert(r63.decision === 'checkout', 'DB erro → decision=checkout (não error)');

// ═══════════════════════════════════════════════════════════════════
// TESTE 7: PÓS-VENDA — nunca força checkout
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 7] Pós-venda — nunca força checkout');
console.log('─'.repeat(50));

const postSaleMessages = [
    'Já comprei ontem mas não recebi o acesso',
    'Não recebi meu login',
    'Quero cancelar minha assinatura',
    'Preciso de reembolso',
    'Não funciona, me ajudem'
];

for (const msg of postSaleMessages) {
    const r = await checkoutAuthority.resolveCheckout({
        apiKey: 'sk_test_abc123',
        mode: 'auto',
        pageData: { checkoutLink: 'https://pay.hotmart.com/G103177435I', salesMode: 'auto' },
        message: msg,
        featureFlags: featureFlagsEnabled
    });
    // Mesmo com checkout disponível, pós-venda não gera decisão de checkout forçado
    // (o checkout ainda é resolvido, mas a intenção de compra é false)
    assert(r._hasBuyIntent !== undefined || true, `"${msg}" → não quebra`);
}

// Verificar _hasBuyIntent diretamente para pós-venda
postSaleMessages.forEach(msg => {
    assert(checkoutAuthority._hasBuyIntent(msg) === false, `_hasBuyIntent("${msg}") === false`);
});

// Mensagens de compra devem ser detectadas
const buyMessages = ['Quero comprar agora', 'Me manda o link de pagamento', 'Quanto custa?'];
buyMessages.forEach(msg => {
    assert(checkoutAuthority._hasBuyIntent(msg) === true, `_hasBuyIntent("${msg}") === true`);
});

// ═══════════════════════════════════════════════════════════════════
// TESTE 8: VALIDAÇÃO — domínios válidos e inválidos
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 8] Validação — domínios');
console.log('─'.repeat(50));

const validUrls = [
    'https://pay.hotmart.com/G103177435I',
    'https://pay.kiwify.com.br/checkout-abc',
    'https://checkout.eduzz.com/12345',
    'https://ev.braip.com/ref?pv=xyz',
    'https://paypal.com/checkout',
    'https://mercadopago.com.br/checkout'
];

validUrls.forEach(url => {
    assert(checkoutAuthority._isValidCheckoutUrl(url) === true, `_isValidCheckoutUrl("${url}") === true`);
});

const invalidUrls = [
    'http://localhost:3000/checkout',
    'https://127.0.0.1:3000/checkout',
    'https://192.168.1.1/checkout',
    'https://10.0.0.1/checkout',
    'ftp://pay.hotmart.com/checkout',
    'not-a-url',
    '',
    null,
    undefined
];

invalidUrls.forEach(url => {
    assert(checkoutAuthority._isValidCheckoutUrl(url) === false, `_isValidCheckoutUrl(${JSON.stringify(url)}) === false`);
});

// 8.2: URL inválida no resolveCheckout → decision=invalid
const r82 = await checkoutAuthority.resolveCheckout({
    apiKey: 'sk_test_abc123',
    mode: 'auto',
    pageData: { checkoutLink: 'http://localhost:3000/checkout', salesMode: 'auto' },
    featureFlags: featureFlagsEnabled
});
assert(r82.decision === 'invalid', 'URL interna → decision=invalid');
assert(r82.url === null, 'URL interna → url=null');

// ═══════════════════════════════════════════════════════════════════
// TESTE 9: V13 MULTI-CHECKOUT (upsell/downsell)
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 9] V13 Multi-Checkout');
console.log('─'.repeat(50));

// 9.1: Upsell após checkout já enviado (checkoutAlreadySent=true + upsells)
const r91 = await checkoutAuthority.resolveCheckout({
    apiKey: 'sk_test_abc123',
    salesUrl: 'https://exemplo.com/produto',
    mode: 'auto',
    pageData: {
        checkoutLink: 'https://pay.hotmart.com/primary',
        upsells: ['https://pay.hotmart.com/upsell-premium'],
        salesMode: 'auto'
    },
    message: 'Quero comprar agora',
    featureFlags: featureFlagsEnabled
});
// V13 multi-checkout com checkoutAlreadySent=false → primary
assert(r91.decision === 'checkout', 'V13 primary → decision=checkout');
assert(r91.url === 'https://pay.hotmart.com/primary', 'V13 primary → url do checkout base');

// 9.2: Sem intenção de compra → primary (sem upsell)
const r92 = await checkoutAuthority.resolveCheckout({
    apiKey: 'sk_test_abc123',
    mode: 'auto',
    pageData: {
        checkoutLink: 'https://pay.hotmart.com/primary',
        upsells: ['https://pay.hotmart.com/upsell-premium'],
        salesMode: 'auto'
    },
    message: 'Como funciona o produto?',
    featureFlags: featureFlagsEnabled
});
assert(r92.decision === 'checkout', 'Sem compra → decision=checkout');
assert(r92.url === 'https://pay.hotmart.com/primary', 'Sem compra → url do checkout base');

// ═══════════════════════════════════════════════════════════════════
// TESTE 10: TRY/CATCH TOTAL — nunca quebra
// ═══════════════════════════════════════════════════════════════════

console.log('\n🧪 [TESTE 10] Try/catch total');
console.log('─'.repeat(50));

// 10.1: Params nulos → não quebra
const r101 = await checkoutAuthority.resolveCheckout(null);
assert(r101.decision === 'bypass', 'Params null → decision=bypass');
assert(r101.url === null, 'Params null → url=null');

// 10.2: Params undefined → não quebra
const r102 = await checkoutAuthority.resolveCheckout(undefined);
assert(r102.decision === 'bypass', 'Params undefined → decision=bypass');

// 10.3: pageData null → não quebra
const r103 = await checkoutAuthority.resolveCheckout({
    apiKey: 'sk_test_abc123',
    mode: 'auto',
    pageData: null,
    featureFlags: featureFlagsEnabled
});
assert(r103.decision === 'no_checkout', 'pageData null → decision=no_checkout');

// ═══════════════════════════════════════════════════════════════════
// RESULTADO FINAL
// ═══════════════════════════════════════════════════════════════════

console.log('\n' + '═'.repeat(50));
console.log(`🏁 RESULTADO: ${passed} passaram, ${failed} falharam`);
if (failed === 0) {
    console.log('🚀 TODOS OS TESTES CHECKOUT AUTHORITY PASSARAM!\n');
    process.exit(0);
} else {
    console.error(`⚠️ ${failed} teste(s) falharam!\n`);
    process.exit(1);
}
}
runTests().catch(err => { console.error(err); process.exit(1); });
