
// ═══════════════════════════════════════════════════════════════════
// 🛡️ GLOBAL ERROR HANDLERS — Diagnóstico de falhas fatais
// Registrados ANTES de qualquer require() para capturar erros de carga
// REVERSÍVEL: remover este bloco restaura o comportamento anterior
// ═══════════════════════════════════════════════════════════════════
let _fatalShutdownInProgress = false;

process.on('uncaughtException', (err, origin) => {
    if (_fatalShutdownInProgress) return; // Evita re-entrância
    _fatalShutdownInProgress = true;
    try {
        const mem = process.memoryUsage();
        console.error(JSON.stringify({
            level: 'fatal',
            event: 'uncaughtException',
            origin: String(origin || 'uncaughtException'),
            error: String(err && err.message || err),
            stack: String(err && err.stack || ''),
            timestamp: new Date().toISOString(),
            uptime: process.uptime(),
            pid: process.pid,
            memory: {
                rss: Math.round(mem.rss / 1024 / 1024),
                heapUsed: Math.round(mem.heapUsed / 1024 / 1024)
            }
        }));
    } catch (_) {
        // Se até o logging falhar, tenta stderr direto
        try { process.stderr.write('FATAL: uncaughtException logging failed\n'); } catch (__) {}
    }
    // Encerramento controlado — process.exit é síncrono para stdout flush no Node.js
    process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
    if (_fatalShutdownInProgress) return;
    _fatalShutdownInProgress = true;
    try {
        const mem = process.memoryUsage();
        const errMsg = reason instanceof Error ? reason.message : String(reason || 'unknown');
        const errStack = reason instanceof Error ? reason.stack : '';
        console.error(JSON.stringify({
            level: 'fatal',
            event: 'unhandledRejection',
            error: errMsg,
            stack: String(errStack),
            timestamp: new Date().toISOString(),
            uptime: process.uptime(),
            pid: process.pid,
            memory: {
                rss: Math.round(mem.rss / 1024 / 1024),
                heapUsed: Math.round(mem.heapUsed / 1024 / 1024)
            }
        }));
    } catch (_) {
        try { process.stderr.write('FATAL: unhandledRejection logging failed\n'); } catch (__) {}
    }
    process.exit(1);
});

// FIX-09v3: Função reutilizável de limpeza de emojis quebrados/órfãos
// Remove: U+FFFD, surrogates órfãos, variation selectors órfãos,
// skin tone modifiers sem base, enclosing keycap, ZWJ órfão
function cleanBrokenEmojis(text) {
    if (typeof text !== 'string') return text;
    return text
        .replace(/\uFFFD/g, '')
        .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/g, '')
        .replace(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
        .replace(/(?<![\u200D\uFE0E\uFE0F\p{Emoji}])[\uFE0E\uFE0F]/gu, '')
        .replace(/(?<![\p{Emoji}])[\u{1F3FB}-\u{1F3FF}]/gu, '')
        .replace(/(?<![\p{Emoji}])\u20E3/gu, '')
        .replace(/(?<![\p{Emoji}])\u200D/gu, '')
        .replace(/\s+$/gm, '')
        .trim();
}

// [PRESET-INTEGRATED] — Auto-seleção de preset multi-nicho
let _selectPreset = null;
try {
  _selectPreset = require('./sales/preset-selector');
  console.log('🎯 [PRESET-SELECTOR] Módulo carregado com sucesso.');
} catch (e) {
  console.warn('⚠️ [PRESET-SELECTOR] Módulo não encontrado — autoPreset será "default".', e.message);
}

// [SALES-LAYER-INTEGRATED] — pós-processamento persuasivo + URL→Botões
let _applySalesLayer = null;
try {
  _applySalesLayer = require('./sales/sales-layer');
  console.log('⚔️ [SALES-LAYER] Módulo carregado com sucesso.');
} catch (e) {
  console.warn('⚠️ [SALES-LAYER] Módulo não encontrado — funcionalidade desativada.', e.message);
}

// [NORMALIZE-LINKS] — converte telefones brutos em links wa.me (pré-botão)
let _normalizeLinks = null;
try {
  _normalizeLinks = require('./utils/normalize-links');
  console.log('🔗 [NORMALIZE-LINKS] Módulo carregado com sucesso.');
} catch (e) {
  console.warn('⚠️ [NORMALIZE-LINKS] Módulo não encontrado — funcionalidade desativada.', e.message);
}

// [DECISION-ENGINE] — camada intermediária de decisão inteligente para modo automático
let _decideStrategy = null;
let _decideStrategyV2 = null;
try {
  const _deModule = require('./sales/decision-engine');
  _decideStrategy = _deModule.decideStrategy;
  _decideStrategyV2 = _deModule.decideStrategyV2 || null;
  console.log('🧠 [DECISION-ENGINE] Módulo carregado com sucesso.' + (_decideStrategyV2 ? ' (V2 disponível)' : ''));
} catch (e) {
  console.warn('⚠️ [DECISION-ENGINE] Módulo não encontrado — decisão desativada.', e.message);
}

// [AUTO-INSTRUCTIONS] — geração dinâmica de instruções comportamentais por URL (modo auto only)
let _autoInstructionsGenerator = null;
try {
  const _aiModule = require('./sales/auto-instructions');
  _autoInstructionsGenerator = _aiModule.generateAutoInstructions;
  console.log('⚡ [AUTO-INSTRUCTIONS] Módulo carregado com sucesso.');
} catch (e) {
  console.warn('⚠️ [AUTO-INSTRUCTIONS] Módulo não encontrado — auto-instruções desativadas.', e.message);
}

/**
 * Converte URLs brutas em botões HTML clicáveis.
 * Aplica-se a TODOS os chats, de forma universal.
 * Links de redes sociais e qualquer outra URL são tratados da mesma forma.
 */
function convertUrlsToButtons(text) {
  try {
    if (!text || typeof text !== 'string') return text;
    // Regex para detectar URLs (http/https), incluindo redes sociais
    const urlRegex = /(https?:\/\/[^\s"'<>()\[\]{}]+[^\s"'<>()\[\]{}.,;:!?])/gi;
    return text.replace(urlRegex, (url) => {
      // Gera label legível baseado no domínio
      let label = 'Acessar';
      try {
        const host = new URL(url).hostname.replace(/^www\./, '');
        const knownLabels = {
          'instagram.com': '📷 Ver no Instagram',
          'facebook.com':  '👍 Ver no Facebook',
          'youtube.com':   '▶️ Assistir no YouTube',
          'youtu.be':      '▶️ Assistir no YouTube',
          'tiktok.com':    '🎵 Ver no TikTok',
          'twitter.com':   '🐦 Ver no Twitter',
          'x.com':         '🐦 Ver no X',
          'linkedin.com':  '💼 Ver no LinkedIn',
          'wa.me':         '💬 Abrir WhatsApp',
          'api.whatsapp.com': '💬 Abrir WhatsApp',
          'hotmart.com':   '🛒 Acessar Hotmart',
          'kiwify.com.br': '🛒 Acessar Kiwify',
          'pay.herospark.com': '🛒 Comprar Agora',
          'mercadopago.com': '💳 Pagar agora',
          'mercadolivre.com.br': '🛒 Ver no Mercado Livre',
        };
        label = knownLabels[host] || ('🔗 ' + host);
      } catch (_) {}
      return '<a href="' + url + '" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:6px 14px;background:linear-gradient(135deg,#6366f1,#8b5cf6);color:#fff;border-radius:8px;text-decoration:none;font-size:0.9em;font-weight:600;margin:4px 2px;box-shadow:0 2px 6px rgba(99,102,241,0.35);">' + label + '</a>';
    });
  } catch (err) {
    console.warn('⚠️ [URL→BUTTON] Erro na conversão (fallback para texto):', err.message);
    return text;
  }
}

require("dotenv").config();

// ===== SISTEMA DE SEGURANÇA AVANÇADO =====
const {
    SecuritySystem,
    ThreatDetectionSystem,
    RateLimitSystem,
    InputValidationSystem,
    ApplicationFirewall,
    SecurityMonitor
} = require('./security-system');

// Inicializar sistemas de segurança
const securitySystem = new SecuritySystem();
const threatDetection = new ThreatDetectionSystem();
const rateLimitSystem = new RateLimitSystem();
const inputValidator = new InputValidationSystem();
const firewall = new ApplicationFirewall();
const securityMonitor = new SecurityMonitor();

// ===== NOVOS MÓDULOS =====
const { db, initializeDatabase, DatabaseHelpers, USE_POSTGRES } = require('./database');
const { initializeCache, CacheManager, rateLimitMiddleware, isRedisConnected, getCacheClient } = require('./cache');
const { webhookManager, WebhookEvents } = require('./webhooks');
const { billingManager, PLANS } = require('./billing');
const { analyticsManager } = require('./analytics');
const { llmOptimizer } = require('./llm-optimizer');
const { knowledgeBaseManager } = require('./knowledge-base');
const { setupRoutes, resolveCanonicalKbKey } = require('./routes');
const { initialize } = require('./init');

console.log('✅ Módulos de melhorias carregados');

// 🛡️ BILLING ENFORCEMENT — Middleware de rate limit, anti-fraude e quarentena (fail-open)
let billingMiddleware = null;
try {
    const { createBillingEnforcement } = require('./billing-enforcement');
    billingMiddleware = createBillingEnforcement(billingManager);
    console.log('✅ Billing enforcement middleware carregado');
} catch (error) {
    console.log('⚠️ Billing enforcement não carregado (não crítico):', error.message);
}
// ===== NOVAS INTEGRAÇÕES V3.0 =====
const { isWhatsAppOperational } = require('./lib/whatsapp-gate');
const { gmailManager } = require('./gmail-integration');
const { whatsappManager } = require('./whatsapp-integration');
const { chatgptManager } = require('./chatgpt-integration');
const { crmIntegrations } = require('./crm-integrations');
const { setupCRMRoutes } = require('./lib/crm/crm-routes');
const { crmManager } = require('./lib/crm/index');
const { whitelabelManager } = require('./whitelabel');
const { createPublicWhitelabelHandler } = require('./lib/whitelabel-public');
const { structuredLeadsManager } = require('./structured-leads');
const { ShortUrlGenerator } = require('./short-url-generator');
const { getApiKeyManager } = require('./api-key-manager');
const assistantConfigHandler = require('./lib/assistant-config-handler');
const { resolvePublicAssistantMiddleware } = assistantConfigHandler;
const { simulateConversation } = require('./lib/simulator-engine');
const {
    redactSecretsFromUrl,
    maskApiKey,
    encryptShortUrlCacheRecord,
    issuePublicChatToken,
    resolvePublicAssistantContext,
    resolveFromPublicChatToken,
    createPublicAssistantMiddleware
} = require('./lib/public-assistant-context');
const {
    getCacheEncryptionKeyStatus,
    redactSensitiveErrorMessage
} = require('./lib/cache-credential-crypto');
const {
    resolveCanonicalChatbotOwnership,
    createCanonicalChatbotOwnershipMiddleware,
    sanitizeContentDispositionSegment
} = require('./lib/chatbot-ownership');
const {
    validatePublicHttpUrlSyntax,
    resolveAndVerifyPublicUrl,
    safeFetchPublicUrl,
    sanitizeNetworkErrorMessage,
    sanitizeLogUrl,
    sanitizeLogUrlsInText,
    resolveSafeChatUrlPolicy,
    prepareSanitizedChatPageData,
    mergeChatExtractionResult
} = require('./lib/utils/ssrf-guard');
const { extractionRateLimitMiddleware } = require('./lib/extraction-rate-limiter');

function formatSafeLogUrl(rawUrl, emptyValue = '[empty-url]') {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return emptyValue;
    return sanitizeLogUrl(rawUrl);
}

function formatSafeLogText(rawText) {
    if (typeof rawText !== 'string' || !rawText) return '';
    return sanitizeLogUrlsInText(rawText);
}

function formatTenantLogRef(apiKey, tenantId = null) {
    if (tenantId !== null && tenantId !== undefined && String(tenantId).trim()) {
        return `uuid:${String(tenantId).trim()}`;
    }
    if (typeof apiKey === 'string' && apiKey.trim()) {
        const normalizedKey = apiKey.trim();
        const digest = (typeof _dcSha256Hex === 'function')
            ? _dcSha256Hex(normalizedKey)
            : ((typeof crypto !== 'undefined' && crypto && typeof crypto.createHash === 'function')
                ? crypto.createHash('sha256').update(normalizedKey).digest('hex')
                : require('crypto').createHash('sha256').update(normalizedKey).digest('hex'));
        return `key_sha256:${digest.slice(0, 12)}`;
    }
    return 'unknown';
}
// SAFE PATCH - SCHED-005: Módulo de agendamento com calendário real
let schedulingManager = null;
try {
    const schedModule = require('./scheduling-manager');
    schedulingManager = schedModule.schedulingManager;
    console.log('✅ Scheduling Manager carregado');
} catch (e) {
    console.warn('⚠️ Scheduling Manager não carregado (não crítico):', e.message);
}
console.log('✅ Módulos V3.0 carregados');

// ═══════════════════════════════════════════════════════════
// FASE 2B: Rate limiter para endpoint público de booking
// Módulo lib/booking-rate-limiter.js com comportamento FAIL-CLOSED
// ═══════════════════════════════════════════════════════════
const {
    checkBookingRateLimit,
    cleanupBookingRateLimitMap,
    RATE_LIMIT_WINDOW_MS: BOOKING_RATE_LIMIT_WINDOW_MS,
    RATE_LIMIT_MAX_REQUESTS: BOOKING_RATE_LIMIT_MAX_REQUESTS,
    RATE_LIMIT_MAX_ENTRIES: BOOKING_RATE_LIMIT_MAX_ENTRIES
} = require('./lib/booking-rate-limiter');

const BOOKING_RATE_LIMIT_CLEANUP_MS = 300000;
const _bookingRateLimitCleanupTimer = setInterval(cleanupBookingRateLimitMap, BOOKING_RATE_LIMIT_CLEANUP_MS);
if (_bookingRateLimitCleanupTimer && typeof _bookingRateLimitCleanupTimer.unref === 'function') {
    _bookingRateLimitCleanupTimer.unref();
}

// ===== MÓDULOS V8.0 - MELHORIAS AVANÇADAS =====
let featureFlags = null;
let auditLogger = null;
let persistentMemory = null;
let enhancedSentiment = null;

try {
    const ffModule = require('./lib/feature-flags');
    const { buildDecision } = require('./lib/decision-core');
    const { resolveCheckoutLink } = require('./lib/link-resolver');
    featureFlags = ffModule.featureFlags;
    console.log('✅ [V8.0] Feature Flags carregado');
} catch (e) {
    console.log('⚠️ [V8.0] Feature Flags não disponível:', e.message);
}

// ═══════════════════════════════════════════════════════
// 🧠 V10 ORCHESTRATOR — Camada Única de Decisão Final
// ═══════════════════════════════════════════════════════
let orchestrator = null;
try {
    const Orchestrator = require('./lib/orchestrator');
    orchestrator = new Orchestrator({ featureFlags });
    console.log('✅ [V10.0] Orchestrator carregado');
} catch (e) {
    console.log('⚠️ [V10.0] Orchestrator não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════
// 🔥 V11 ENGINE — Checkout Discovery + Links Map + Action Resolver + State
// ═══════════════════════════════════════════════════════
let _v11DiscoverCheckout = null;
let _v11BuildLinksMap = null;
let _v11ResolveAction = null;
let _v11ConversationState = null;

try {
    const _ckDiscovery = require('./lib/checkout-discovery');
    _v11DiscoverCheckout = _ckDiscovery.discoverCheckout;
    console.log('✅ [V11.0] Checkout Discovery carregado');
} catch (e) {
    console.log('⚠️ [V11.0] Checkout Discovery não disponível (não crítico):', e.message);
}
try {
    const _lm = require('./lib/links-map');
    _v11BuildLinksMap = _lm.buildLinksMap;
    console.log('✅ [V11.0] Links Map carregado');
} catch (e) {
    console.log('⚠️ [V11.0] Links Map não disponível (não crítico):', e.message);
}
try {
    const _ar = require('./lib/action-resolver');
    _v11ResolveAction = _ar.resolveAction;
    console.log('✅ [V11.0] Action Resolver carregado');
} catch (e) {
    console.log('⚠️ [V11.0] Action Resolver não disponível (não crítico):', e.message);
}
try {
    _v11ConversationState = require('./lib/conversation-state');
    console.log('✅ [V11.0] Conversation State carregado');
} catch (e) {
    console.log('⚠️ [V11.0] Conversation State não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════
// 🔥 V11.2 RAG ENGINE — Domain Crawler + Content Extraction + Knowledge Builder + Click Discovery
// ═══════════════════════════════════════════════════════
let _v112CrawlDomain = null;
let _v112ExtractContent = null;
let _v112DetectCheckoutFromLinks = null;
let _v112BuildKnowledge = null;
let _v112FormatKnowledgeContext = null;
let _v112ClickDiscovery = null;

try {
    const _dc = require('./lib/domain-crawler');
    _v112CrawlDomain = _dc.crawlDomain;
    console.log('✅ [V11.2] Domain Crawler carregado');
} catch (e) {
    console.log('⚠️ [V11.2] Domain Crawler não disponível (não crítico):', e.message);
}
try {
    const _ce = require('./lib/content-extractor-v112');
    _v112ExtractContent = _ce.extractContent;
    _v112DetectCheckoutFromLinks = _ce.detectCheckoutFromLinks;
    console.log('✅ [V11.2] Content Extractor carregado');
} catch (e) {
    console.log('⚠️ [V11.2] Content Extractor não disponível (não crítico):', e.message);
}
try {
    const _kb = require('./lib/knowledge-builder');
    _v112BuildKnowledge = _kb.buildKnowledge;
    _v112FormatKnowledgeContext = _kb.formatKnowledgeContext;
    console.log('✅ [V11.2] Knowledge Builder carregado');
} catch (e) {
    console.log('⚠️ [V11.2] Knowledge Builder não disponível (não crítico):', e.message);
}
let _knowledgeAuthority = null;
try {
    _knowledgeAuthority = require('./lib/knowledge-authority');
    console.log('✅ [V9.12] Knowledge Authority carregado (autoridade única de conhecimento)');
} catch (e) {
    console.log('⚠️ [V9.12] Knowledge Authority não disponível (não crítico):', e.message);
}
let _strategyAuthority = null;
try {
    _strategyAuthority = require('./lib/strategy-authority');
    console.log('✅ [V9.13] Strategy Authority carregado (autoridade única de estratégia conversacional)');
} catch (e) {
    console.log('⚠️ [V9.13] Strategy Authority não disponível (não crítico):', e.message);
}
try {
    const _ccd = require('./lib/checkout-click-discovery');
    _v112ClickDiscovery = _ccd.discoverCheckoutByClick;
    console.log('✅ [V11.2] Checkout Click Discovery carregado');
} catch (e) {
    console.log('⚠️ [V11.2] Checkout Click Discovery não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════
// 🔥 V11.3 FALLBACK INVISÍVEL — Checkout Persistence + Magic UI
// ═══════════════════════════════════════════════════════
let _v113GetConfirmedCheckout = null;
let _v113SaveCheckoutLink = null;
let _v113GetCheckoutStatus = null;
let _v113ClearCache = null;
let _v113ClearAllCache = null;
let _v113IsValidCheckoutDomain = null;

try {
    const _cfe = require('./lib/checkout-fallback-engine');
    _v113GetConfirmedCheckout = _cfe.getConfirmedCheckout;
    _v113SaveCheckoutLink = _cfe.saveCheckoutLink;
    _v113GetCheckoutStatus = _cfe.getCheckoutStatus;
    _v113ClearCache = _cfe.clearCache;
    _v113ClearAllCache = _cfe.clearAllCache;
    _v113IsValidCheckoutDomain = _cfe.isValidCheckoutDomain;
    console.log('✅ [V11.3] Checkout Fallback Engine carregado (v11.3.1-hotfix)');
    // 🧨 HOTFIX 11.3.1: Reset GLOBAL de cache na inicialização (contenção de incidente)
    if (_v113ClearAllCache) {
        _v113ClearAllCache();
        console.log('🧨 [V11.3-HOTFIX] Cache global resetado na inicialização (contenção ativa)');
    }
} catch (e) {
    console.log('⚠️ [V11.3] Checkout Fallback Engine não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════
// 🔒 V12.0 ESTABILIZAÇÃO — Safe Checkout Resolver + Force Checkout Layer
// ═══════════════════════════════════════════════════════
let _v12ValidateCheckout = null;
let _v12ForceCheckoutPipeline = null;

try {
    const _scr = require('./lib/safe-checkout-resolver');
    _v12ValidateCheckout = _scr.validateCheckoutForTenant;
    console.log('✅ [V12.0] Safe Checkout Resolver carregado');
} catch (e) {
    console.log('⚠️ [V12.0] Safe Checkout Resolver não disponível (não crítico):', e.message);
}

try {
    const _fc = require('./lib/force-checkout');
    _v12ForceCheckoutPipeline = _fc.applyForceCheckoutPipeline;
    console.log('✅ [V12.0] Force Checkout Layer carregado');
} catch (e) {
    console.log('⚠️ [V12.0] Force Checkout Layer não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════
// 🧠 V12.1 AUTÔNOMO — Self-Healing + Validator + Learning
// ═══════════════════════════════════════════════════════
let _v12ApplyHealing = null;
let _v12ValidateResponse = null;
let _v12SaveFailure = null;
let _v12SaveSuccess = null;

try {
    const _she = require('./lib/self-healing-engine');
    _v12ApplyHealing = _she.applyHealing;
    console.log('✅ [V12.1] Self-Healing Engine carregado');
} catch (e) {
    console.log('⚠️ [V12.1] Self-Healing Engine não disponível (não crítico):', e.message);
}

try {
    const _rv = require('./lib/response-validator');
    _v12ValidateResponse = _rv.validateResponse;
    console.log('✅ [V12.1] Response Validator carregado');
} catch (e) {
    console.log('⚠️ [V12.1] Response Validator não disponível (não crítico):', e.message);
}

try {
    const _lm = require('./lib/learning-memory');
    _v12SaveFailure = _lm.saveFailure;
    _v12SaveSuccess = _lm.saveSuccess;
    console.log('✅ [V12.1] Learning Memory carregado');
} catch (e) {
    console.log('⚠️ [V12.1] Learning Memory não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════
// 🔥 V13 ARQUITETURA BLINDADA — Controle Externo da IA
// Intent Classifier + State Manager + Rule Engine + Prompt Blindado + Validator
// Feature flag: FEATURE_V13_BLINDADO (default: FALSE — opt-in)
// ═══════════════════════════════════════════════════════
let _v13ClassifyIntent = null;
let _v13StateManager = null;
let _v13DecideAction = null;
let _v13BuildBlindadoPrompt = null;
let _v13GetLLMHardLimits = null;
let _v13ValidateResponse = null;

try {
    const _ic = require('./lib/v13-intent-classifier');
    _v13ClassifyIntent = _ic.classifyIntent;
    console.log('✅ [V13] Intent Classifier carregado');
} catch (e) {
    console.log('⚠️ [V13] Intent Classifier não disponível:', e.message);
}

try {
    _v13StateManager = require('./lib/v13-state-manager');
    console.log('✅ [V13] State Manager carregado');
} catch (e) {
    console.log('⚠️ [V13] State Manager não disponível:', e.message);
}

try {
    const _re = require('./lib/v13-rule-engine');
    _v13DecideAction = _re.decideAction;
    console.log('✅ [V13] Rule Engine carregado');
} catch (e) {
    console.log('⚠️ [V13] Rule Engine não disponível:', e.message);
}

try {
    const _pb = require('./lib/v13-prompt-blindado');
    _v13BuildBlindadoPrompt = _pb.buildBlindadoPrompt;
    _v13GetLLMHardLimits = _pb.getLLMHardLimits;
    console.log('✅ [V13] Prompt Blindado carregado');
} catch (e) {
    console.log('⚠️ [V13] Prompt Blindado não disponível:', e.message);
}

try {
    const _rv = require('./lib/v13-response-validator');
    _v13ValidateResponse = _rv.validateResponse;
    console.log('✅ [V13] Response Validator carregado');
} catch (e) {
    console.log('⚠️ [V13] Response Validator não disponível:', e.message);
}

// V13.0.2 — Response Builder (Sistema monta → IA humaniza)
let _v13BuildBaseResponse = null;
let _v13ApplyPostGuards = null;
try {
    const _rb = require('./lib/v13-response-builder');
    _v13BuildBaseResponse = _rb.buildBaseResponse;
    _v13ApplyPostGuards = _rb.applyPostGuards;
    console.log('✅ [V13.0.2] Response Builder carregado');
} catch (e) {
    console.log('⚠️ [V13.0.2] Response Builder não disponível:', e.message);
}

// V13.1 — Humanizer (IA só reescreve como humano)
let _v13BuildHumanizerPrompt = null;
let _v13ValidateHumanized = null;
try {
    const _hp = require('./lib/v13-humanizer-prompt');
    _v13BuildHumanizerPrompt = _hp.buildHumanizerPrompt;
    _v13ValidateHumanized = _hp.validateHumanizedResponse;
    console.log('✅ [V13.1] Humanizer carregado');
} catch (e) {
    console.log('⚠️ [V13.1] Humanizer não disponível:', e.message);
}

// V13.2 — Multi-Checkout Engine (upsell/downsell inteligente)
let _v13ResolveCheckout = null;
let _v13DetectObjectionType = null;
try {
    const _mce = require('./lib/v13-multi-checkout-engine');
    _v13ResolveCheckout = _mce.resolveCheckout;
    _v13DetectObjectionType = _mce.detectObjectionType;
    console.log('✅ [V13.2] Multi-Checkout Engine carregado');
} catch (e) {
    console.log('⚠️ [V13.2] Multi-Checkout Engine não disponível:', e.message);
}

// V13.2.1 — Checkout Classifier (auto-alimentação upsell/downsell)
let _v13EnrichPageData = null;
try {
    const _cc = require('./lib/v13-checkout-classifier');
    _v13EnrichPageData = _cc.enrichPageDataWithCheckouts;
    console.log('✅ [V13.2.1] Checkout Classifier carregado');
} catch (e) {
    console.log('⚠️ [V13.2.1] Checkout Classifier não disponível:', e.message);
}

// 🔒 V13.3 — Checkout Authority (autoridade única de checkout)
let _checkoutAuthority = null;
try {
    _checkoutAuthority = require('./lib/checkout-authority');
    console.log('✅ [V13.3] Checkout Authority carregado (autoridade única de checkout)');
} catch (e) {
    console.log('⚠️ [V13.3] Checkout Authority não disponível:', e.message);
}

// 🔒 V13.4 — CTA Authority (autoridade única de CTA)
let _ctaAuthority = null;
try {
    _ctaAuthority = require('./lib/cta-authority');
    console.log('✅ [V13.4] CTA Authority carregado (autoridade única de CTA)');
} catch (e) {
    console.log('⚠️ [V13.4] CTA Authority não disponível:', e.message);
}

// 🔒 V13.5 — Link Authority (autoridade única de resolução de links)
let _linkAuthority = null;
try {
    _linkAuthority = require('./lib/link-authority');
    console.log('✅ [V13.5] Link Authority carregado (autoridade única de resolução de links)');
} catch (e) {
    console.log('⚠️ [V13.5] Link Authority não disponível:', e.message);
}

// 🔒 V13.6 — Conversational Intent Authority (autoridade única de intenção conversacional)
let _convIntentAuthority = null;
try {
    _convIntentAuthority = require('./lib/conversational-intent-authority');
    console.log('✅ [V13.6] Conversational Intent Authority carregado (autoridade única de intenção conversacional)');
} catch (e) {
    console.log('⚠️ [V13.6] Conversational Intent Authority não disponível:', e.message);
}

// ═══════════════════════════════════════════════════════════════════
// 🧠 V15.5 — KNOWLEDGE ENFORCEMENT LAYER (STABLE)
// Corrige respostas genéricas/fracas usando dados reais (V14.3)
// NÃO força venda, NÃO injeta checkout, NÃO interfere no V16
// Feature flag: FEATURE_V15_KNOWLEDGE_ENFORCER (default: FALSE)
// ═══════════════════════════════════════════════════════════════════
let _v155EnforceKnowledge = null;
try {
    const _v155Module = require('./lib/v15-knowledge-enforcer');
    _v155EnforceKnowledge = _v155Module.enforceKnowledge;
    console.log('✅ [V15.5] Knowledge Enforcement Layer carregado');
} catch (e) {
    console.log('⚠️ [V15.5] Knowledge Enforcer não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════════════════
// 🔥 V16.2 DECISION ENGINE BLINDADO FINAL — Anti-Perda de Venda
// Camada determinística SOBRE V13 (NÃO altera V13/V14)
// Feature flag: FEATURE_V16_2_BLINDADO_FINAL (default: FALSE — opt-in)
// ═══════════════════════════════════════════════════════════════════
let _v162DecisionEngine = null;
try {
    _v162DecisionEngine = require('./lib/v16-decision-engine');
    console.log('✅ [V16.2] Decision Engine Blindado Final carregado');
} catch (e) {
    console.log('⚠️ [V16.2] Decision Engine não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════════════════
// 💣 V17 — UNIFIED BRAIN ORCHESTRATOR
// Cérebro unificado: V17 decide estratégia → LLM executa → bypass total
// Feature flag: FEATURE_V17_BRAIN (default: FALSE — opt-in)
// ═══════════════════════════════════════════════════════════════════
let _v17Orchestrator = null;
try {
    _v17Orchestrator = require('./lib/v17-orchestrator');
    console.log('🧠 [V17] Unified Brain Orchestrator carregado');
} catch (e) {
    console.log('⚠️ [V17] Orchestrator não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════════════════
// 🛡️ URL GUARD — PROTEÇÃO UNIVERSAL DE SAÍDA
// ═══════════════════════════════════════════════════════════════════
let _urlGuard = null;
try {
    _urlGuard = require('./lib/utils/url-guard');
    console.log('🛡️ [URL-GUARD] Módulo de proteção de URLs carregado');
} catch (e) {
    console.log('⚠️ [URL-GUARD] Não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════════════════
// 🧠 V17.2 — LINK RESOLVER (Decisão correta de CTA)
// ═══════════════════════════════════════════════════════════════════
let _v17LinkResolver = null;
try {
    _v17LinkResolver = require('./lib/v17-link-resolver');
    console.log('🧠 [V17.2] Link Resolver carregado');
} catch (e) {
    console.log('⚠️ [V17.2] Link Resolver não disponível (não crítico):', e.message);
}

// ═══ V21 — Channel Safe Routing (isolado, WhatsApp-only) ═══
let _channelSafeRouting = null;
try {
    _channelSafeRouting = require('./lib/channel-safe-routing');
    console.log('🛡️ [V21] Channel Safe Routing carregado');
} catch (e) {
    console.log('⚠️ [V21] Channel Safe Routing não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════════════════
// 🛡️ V18 — EXTRACTION GUARD (Blindagem contra extractor imperfeito)
// Avalia confiança, classifica links, aplica fallback controlado
// Protegido por FEATURE_V18_EXTRACTION_GUARD + try/catch
// ═══════════════════════════════════════════════════════════════════
let _v18Guard = null;
let _v18GuardEnabled = false;
let _v18FallbackEnabled = false;
try {
    _v18Guard = require('./lib/v18-extraction-guard');
    _v18GuardEnabled = (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V18_EXTRACTION_GUARD'))
        || process.env.FEATURE_V18_EXTRACTION_GUARD === 'true';
    _v18FallbackEnabled = (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V18_FALLBACK'))
        || process.env.FEATURE_V18_FALLBACK === 'true';
    console.log(`🛡️ [V18] Extraction Guard carregado (guard=${_v18GuardEnabled}, fallback=${_v18FallbackEnabled})`);
} catch (e) {
    console.log('🛡️ [V18] Extraction Guard não disponível (não crítico):', e.message);
}

// 🔒 V18.7 — Extraction Authority (autoridade única de pageData)
// Consolida Crawler, Deep Context, V11, V18 Extraction Guard e Fallback
// em um único módulo (Contrato 006 - Matriz de Autoridade, prioritário ★★★★☆).
let _extractionAuthority = null;
try {
    _extractionAuthority = require('./lib/extraction-authority');
    console.log('✅ [V18.7] Extraction Authority carregado (autoridade única de pageData)');
} catch (e) {
    console.log('⚠️ [V18.7] Extraction Authority não disponível (não crítico):', e.message);
}

// 🔒 V19.1 — Buyer Stage Authority (autoridade única de Buyer Stage)
// Consolida Conversation-State, Journey Analyzer, Lead Capture e V19
// em um único módulo (Contrato 008 - Matriz de Autoridade, prioritário ★★★★☆).
let _buyerStageAuthority = null;
try {
    _buyerStageAuthority = require('./lib/buyer-stage-authority');
    console.log('✅ [V19.1] Buyer Stage Authority carregado (autoridade única de Buyer Stage)');
} catch (e) {
    console.log('⚠️ [V19.1] Buyer Stage Authority não disponível (não crítico):', e.message);
}

// 🔒 V19.2 — Lead Capture Authority (autoridade única de Captura de Leads)
// Consolida Lead Capture Score (evaluateCapture), Lead Capture Engine
// (persistência no CRM) e Feature Chat First em um único módulo
// (Contrato 004 - Matriz de Autoridade, prioritário ★★★★☆).
let _leadCaptureAuthority = null;
try {
    _leadCaptureAuthority = require('./lib/lead-capture-authority');
    console.log('✅ [V19.2] Lead Capture Authority carregado (autoridade única de captura de leads)');
} catch (e) {
    console.log('⚠️ [V19.2] Lead Capture Authority não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════════════════
// 🧠 V19 — DETERMINISTIC DECISION ENGINE (AUTORIDADE ÚNICA)
// Valores: false | 'shadow' | true
// false  → sistema atual intacto
// shadow → V19 roda paralelo (apenas log de diferenças)
// true   → V19 assume controle (bypassa V18.1-V18.4, PP-GLOBAL CTA)
// Feature flag: FEATURE_DETERMINISTIC_V19
// ═══════════════════════════════════════════════════════════════════
let _v19Engine = null;
let _v19Mode = false; // false | 'shadow' | true
try {
    _v19Engine = require('./lib/v19-deterministic-engine');
    const _v19FlagValue = (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_DETERMINISTIC_V19'));
    // Suportar 3 estados: false, 'shadow', true
    if (_v19FlagValue === 'shadow') {
        _v19Mode = 'shadow';
    } else if (_v19FlagValue === true) {
        _v19Mode = true;
    } else if (process.env.FEATURE_DETERMINISTIC_V19 === 'shadow') {
        _v19Mode = 'shadow';
    } else if (process.env.FEATURE_DETERMINISTIC_V19 === 'true') {
        _v19Mode = true;
    } else {
        _v19Mode = false;
    }
    console.log(`🧠 [V19] Deterministic Engine carregado (mode=${_v19Mode})`);
} catch (e) {
    console.log('🧠 [V19] Deterministic Engine não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════════════════
// 📞 CHANNEL RESOLVER SAFE — Anti-Dead-End de Suporte
// Garante saída acionável quando suporte é solicitado
// Feature flag: FEATURE_CHANNEL_RESOLVER_SAFE
// ═══════════════════════════════════════════════════════════════════
let _channelResolver = null;
let _channelResolverEnabled = false;
try {
    _channelResolver = require('./lib/channel-resolver-safe');
    _channelResolverEnabled = (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_CHANNEL_RESOLVER_SAFE'))
        || process.env.FEATURE_CHANNEL_RESOLVER_SAFE === 'true';
    console.log(`📞 [CHANNEL-RESOLVER] Carregado (enabled=${_channelResolverEnabled})`);
} catch (e) {
    console.log('📞 [CHANNEL-RESOLVER] Não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════════════════
// 🚀 WA-CTA PROMOTER — Promoção Universal de WhatsApp como CTA
// Quando não há checkout e WhatsApp tem intenção de conversão → promover
// Feature flag: FEATURE_WA_CTA_PROMOTER
// ═══════════════════════════════════════════════════════════════════
let _waCTAPromoter = null;
let _waCTAEnabled = false;
try {
    _waCTAPromoter = require('./lib/wa-cta-promoter');
    _waCTAEnabled = (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_WA_CTA_PROMOTER'))
        || process.env.FEATURE_WA_CTA_PROMOTER === 'true';
    console.log(`🚀 [WA-CTA] Promoter carregado (enabled=${_waCTAEnabled})`);
} catch (e) {
    console.log('🚀 [WA-CTA] Promoter não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════════════════
// 🎯 LEAD CAPTURE SCORE — Captura Inteligente Orientada por Intenção
// Avalia maturidade comercial da conversa usando inteligência existente
// Feature flag: FEATURE_CHAT_FIRST
// ═══════════════════════════════════════════════════════════════════
let _leadCaptureScore = null;
let _chatFirstEnabled = false;
try {
    _leadCaptureScore = require('./lib/lead-capture-score');
    _chatFirstEnabled = (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_CHAT_FIRST'))
        || process.env.FEATURE_CHAT_FIRST !== 'false'; // default: true
    console.log(`🎯 [CHAT-FIRST] Lead Capture Score carregado (enabled=${_chatFirstEnabled})`);
} catch (e) {
    console.log('🎯 [CHAT-FIRST] Lead Capture Score não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════════════════
// 🔒 CONCURRENCY LIMIT + OOM GUARD — Proteção de memória
// Limita páginas Puppeteer simultâneas + detecta memória crítica
// ═══════════════════════════════════════════════════════════════════
let _concurrencyLimiter = null;
let _isMemoryCritical = () => false;
let _getMemoryUsage = () => ({ rss: 0, heapUsed: 0, heapTotal: 0 });
try {
    const _concLimit = require('./lib/concurrency-limit');
    _concurrencyLimiter = _concLimit.createLimiter(1); // 🔴 CRÍTICO: 1 Puppeteer por vez (512MB safe)
    _isMemoryCritical = _concLimit.isMemoryCritical;
    _getMemoryUsage = _concLimit.getMemoryUsage;
    console.log('🔒 [CONCURRENCY] Limitador carregado (max=2 páginas simultâneas)');
} catch (e) {
    console.log('🔒 [CONCURRENCY] Limitador não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════════════════
// 🔧 PUPPETEER FALLBACK — Extração JS-heavy (Render-safe)
// Feature flag: FEATURE_PUPPETEER=true para ativar
// ═══════════════════════════════════════════════════════════════════
let _puppeteerExtractor = null;
try {
    _puppeteerExtractor = require('./lib/puppeteer-extractor');
    const _ppEnabled = process.env.FEATURE_PUPPETEER === 'true';
    console.log(`🔧 [PUPPETEER] Extractor carregado (enabled=${_ppEnabled}, available=${_puppeteerExtractor.isAvailable()})`);
} catch (e) {
    console.log('🔧 [PUPPETEER] Extractor não disponível (não crítico):', e.message);
}

// ═══════════════════════════════════════════════════════════════════
// V14.0 — AUTO-OTIMIZAÇÃO (Feature Flag: FEATURE_V14_SELF_OPTIMIZING)
// Camada ADITIVA — NÃO altera V13, apenas loga + aprende
// ═══════════════════════════════════════════════════════════════════
let _v14Logger = null;
let _v14OutcomeDetector = null;
let _v14PatternAnalyzer = null;
let _v14AdaptiveLayer = null;

try {
    _v14Logger = require('./lib/v14-conversation-logger');
    console.log('✅ [V14] Conversation Logger carregado');
} catch (e) {
    console.log('⚠️ [V14] Conversation Logger não disponível:', e.message);
}

try {
    _v14OutcomeDetector = require('./lib/v14-outcome-detector');
    console.log('✅ [V14] Outcome Detector carregado');
} catch (e) {
    console.log('⚠️ [V14] Outcome Detector não disponível:', e.message);
}

try {
    _v14PatternAnalyzer = require('./lib/v14-pattern-analyzer');
    console.log('✅ [V14] Pattern Analyzer carregado');
} catch (e) {
    console.log('⚠️ [V14] Pattern Analyzer não disponível:', e.message);
}

try {
    _v14AdaptiveLayer = require('./lib/v14-adaptive-layer');
    console.log('✅ [V14] Adaptive Layer carregado');
} catch (e) {
    console.log('⚠️ [V14] Adaptive Layer não disponível:', e.message);
}

// V14.1 — Context Layer (Memória + Anti-Repetição + Coerência)
let _v14ContextLayer = null;
try {
    _v14ContextLayer = require('./lib/v14-context-layer');
    console.log('✅ [V14.1] Context Layer carregado');
} catch (e) {
    console.log('⚠️ [V14.1] Context Layer não disponível:', e.message);
}

// ═════════════════════════════════════════════════════════════════
// SAFE PATCH — WA-CHANNEL-002: Identidade Híbrida Sessão → Identidade
// Antes da captura: chave = session:<conversationId>
// Após captura:     chave = lead:<leadId>
// NUNCA usa chatbotId (compartilhado) como fallback.
// ═════════════════════════════════════════════════════════════════
function buildIdentityKey(leadId, conversationId) {
    try {
        if (leadId) {
            return `lead:${leadId}`;
        }
        if (conversationId) {
            return `session:${conversationId}`;
        }
        // Fallback seguro: ID único efêmero (NUNCA chatbotId compartilhado)
        return `session:anon_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`;
    } catch (_bikErr) {
        return `session:fallback_${Date.now()}`;
    }
}
console.log('✅ [WA-CHANNEL-002] buildIdentityKey registrado (identidade híbrida sessão→lead)');

// ═════════════════════════════════════════════════════════════════
// FASE 2C.2B-2: Wrapper resolveIdentityKey — Identidade Canônica Multi-Tenant
// Delega ao helper congelado (lib/tenant-identity-helper.js).
// NÃO modifica o helper. NÃO substitui buildIdentityKey (código morto temporário).
// ═════════════════════════════════════════════════════════════════
const {
    buildCanonicalIdentityKey,
    validateTenantId,
    UUID_REGEX,
    LOCAL_ID_VALIDATORS,
} = require('./lib/tenant-identity-helper');

/**
 * Constrói a identidade canônica de uma conversa, validando o tenant
 * autenticado e delegando ao helper congelado.
 *
 * Proteções adicionais (além do helper):
 *   - Intercepta qualquer conversationId com prefixo 't:' antes de delegar.
 *   - Valida formato canônico: exatamente 4 partes, UUID, tipo, localId.
 *   - Rejeita identidade de outro tenant (divergência).
 *   - Emite aviso quando leadId é fornecido mas não utilizado.
 *
 * @param {string} tenantId - UUID canônico de tenants.id (req.cliente.id).
 * @param {string|null} leadId - ID do lead, se disponível.
 * @param {string|null} conversationId - ID da conversa, se disponível.
 * @returns {string} Identidade canônica: t:<uuid>:<tipo>:<localId>.
 * @throws {Error} Se tenantId inválido, tenant divergente, formato malformado,
 *                 ou nenhuma identidade local determinável.
 */
function resolveIdentityKey(tenantId, leadId, conversationId) {
    // 1. Validar tenant — obrigatório, fail-closed
    const validTenant = validateTenantId(tenantId);

    // 2. Interceptar prefixo reservado 't:' — ANTES de delegar ao helper
    if (conversationId && typeof conversationId === 'string' && conversationId.startsWith('t:')) {
        const parts = conversationId.split(':');

        // Exigir exatamente 4 partes: t, uuid, tipo, localId
        if (parts.length !== 4) {
            throw new Error(
                'IDENTITY_ERROR: formato canonico malformado — esperadas 4 partes, recebidas ' + parts.length
            );
        }

        const [prefix, embeddedUuid, tipo, localId] = parts;

        // Validar UUID embarcado
        if (!UUID_REGEX.test(embeddedUuid)) {
            throw new Error(
                'IDENTITY_ERROR: UUID invalido no formato canonico'
            );
        }

        // Comparar com tenant autenticado (ambos já normalizados)
        if (embeddedUuid !== validTenant) {
            throw new Error(
                'IDENTITY_ERROR: tenant divergente na identidade canonica'
            );
        }

        // Validar tipo
        if (!LOCAL_ID_VALIDATORS[tipo]) {
            throw new Error(
                'IDENTITY_ERROR: tipo desconhecido no formato canonico: ' + tipo
            );
        }

        // Validar localId
        if (!LOCAL_ID_VALIDATORS[tipo].test(localId)) {
            throw new Error(
                'IDENTITY_ERROR: localId invalido para tipo ' + tipo
            );
        }

        // Formato canônico válido, mesmo tenant → pass-through
        if (leadId && typeof leadId === 'string' && leadId.trim().length > 0) {
            console.warn('[IDENTITY] leadId fornecido mas nao utilizado (conversationId prevaleceu)');
        }
        return conversationId;
    }

    // 3. Delegar ao helper congelado
    const result = buildCanonicalIdentityKey(validTenant, leadId, conversationId);

    // 4. Observabilidade: avisar se leadId fornecido mas não utilizado
    if (leadId && typeof leadId === 'string' && leadId.trim().length > 0) {
        // Verificar se o resultado usou tipo 'lead' comparando com o formato esperado
        // O helper retorna t:<uuid>:lead:<id> quando usa leadId
        const resultParts = result.split(':');
        if (resultParts.length === 4 && resultParts[2] !== 'lead') {
            console.warn('[IDENTITY] leadId fornecido mas nao utilizado (conversationId prevaleceu)');
        }
    }

    return result;
}
console.log('✅ [FASE 2C.2B-2] resolveIdentityKey registrado (wrapper multi-tenant)');

// 🧠 Assistant Diagnostic System
let _assistantDiagnostic = null;
try {
    _assistantDiagnostic = require('./lib/assistant-diagnostic');
    console.log('✅ [V14.2] Assistant Diagnostic carregado');
} catch (e) {
    console.log('⚠️ [V14.2] Assistant Diagnostic não disponível:', e.message);
}

// 🌐 V14.3 Deep Context Explorer
let _deepContextExplorer = null;
try {
    _deepContextExplorer = require('./lib/deep-context-explorer');
    console.log('✅ [V14.3] Deep Context Explorer carregado');
} catch (e) {
    console.log('⚠️ [V14.3] Deep Context Explorer não disponível:', e.message);
}

// 🧠 V15 Context Enforcement Layer
let _v15EnforceContext = null;
try {
    const _v15Module = require('./lib/v15-context-enforcer');
    _v15EnforceContext = _v15Module.enforceContext;
    console.log('✅ [V15] Context Enforcement Layer carregado');
} catch (e) {
    console.log('⚠️ [V15] Context Enforcement Layer não disponível:', e.message);
}

// ===== V2.0 AUTO-LEARNING SYSTEM (ADITIVO, try/catch + flag gated) =====

// Configurar env vars ANTES de carregar módulos (sub-módulos checam process.env no require)
if (!process.env.FEATURE_AUTO_LEARNING) {
    process.env.FEATURE_AUTO_LEARNING = 'true';
    console.log('🧠 [AUTO-LEARNING] FEATURE_AUTO_LEARNING ativado por default');
}
if (!process.env.AUTO_LEARNING_TEST_MODE) {
    process.env.AUTO_LEARNING_TEST_MODE = 'true';
    console.log('🧪 [AUTO-LEARNING] TEST_MODE ativado (limiares reduzidos)');
}
if (!process.env.DEBUG_LEARNING) {
    process.env.DEBUG_LEARNING = 'true';
    console.log('🔍 [AUTO-LEARNING] DEBUG_LEARNING ativado');
}

let autoLearning = null;
try {
    autoLearning = require('./analytics/index');
    console.log('✅ [V2.0] Auto-Learning System carregado');
} catch (e) {
    console.log('⚠️ [V2.0] Auto-Learning não disponível (não crítico):', e.message);
}

try {
    const alModule = require('./lib/audit-logger');
    auditLogger = alModule.auditLogger;
    console.log('✅ [V8.0] Audit Logger carregado');
} catch (e) {
    console.log('⚠️ [V8.0] Audit Logger não disponível:', e.message);
}

// ===== MISSAO 42 — Commercial Events Layer (observabilidade, sem impacto comercial) =====
let commercialEvents = null;
try {
    commercialEvents = require('./lib/commercial-events');
    console.log('✅ [M42] Commercial Events carregado');
} catch (e) {
    console.log('⚠️ [M42] Commercial Events não disponível:', e.message);
}

try {
    const pmModule = require('./lib/persistent-memory');
    persistentMemory = pmModule.persistentMemory;
    console.log('✅ [V8.0] Persistent Memory carregado');
} catch (e) {
    console.log('⚠️ [V8.0] Persistent Memory não disponível:', e.message);
}

try {
    const esModule = require('./lib/enhanced-sentiment');
    enhancedSentiment = esModule.enhancedSentiment;
    console.log('✅ [V8.0] Enhanced Sentiment carregado');
} catch (e) {
    console.log('⚠️ [V8.0] Enhanced Sentiment não disponível:', e.message);
}

// ===== MÓDULOS V8.0 - COMPLIANCE =====
let rateLimiterAdvanced = null;
let lgpdConsentManager = null;
let encryptionManager = null;

try {
    const rlModule = require('./lib/rate-limiter-advanced');
    rateLimiterAdvanced = rlModule.rateLimiterAdvanced;
    console.log('✅ [V8.0] Rate Limiter Avançado carregado');
} catch (e) {
    console.log('⚠️ [V8.0] Rate Limiter Avançado não disponível:', e.message);
}

try {
    const lgpdModule = require('./lib/lgpd-consent');
    lgpdConsentManager = lgpdModule.lgpdConsentManager;
    console.log('✅ [V8.0] LGPD Consent Manager carregado');
} catch (e) {
    console.log('⚠️ [V8.0] LGPD Consent Manager não disponível:', e.message);
}

try {
    const encModule = require('./lib/encryption');
    encryptionManager = encModule.encryptionManager;
    console.log('✅ [V8.0] Encryption Manager carregado');
} catch (e) {
    console.log('⚠️ [V8.0] Encryption Manager não disponível:', e.message);
}

console.log('✅ Módulos V8.0 carregados (com fallbacks)');

// ===== CAMADA DE OTIMIZAÇÃO DE CONVERSÃO V1.0 (OPT-IN via env vars) =====
// Controle granular: cada módulo ativado APENAS quando env var = 'true' no Render
const FEATURE_SMART_CTA = process.env.FEATURE_SMART_CTA === 'true';
const FEATURE_ANTI_DROPOFF = process.env.FEATURE_ANTI_DROPOFF === 'true';
const FEATURE_CONVERSION_OPTIMIZER = process.env.FEATURE_CONVERSION_OPTIMIZER === 'true';
const FEATURE_CLOSING_SCRIPTS = process.env.FEATURE_CLOSING_SCRIPTS === 'true';

let _ctaEngine = null;
let _conversionOptimizer = null;
let _closingScripts = null;
let _antiDropoff = null;

try { _ctaEngine = require('./sales/cta-engine'); } catch (_) { /* silencioso */ }
try { _conversionOptimizer = require('./sales/conversion-optimizer'); } catch (_) { /* silencioso */ }
try { _closingScripts = require('./sales/closing-scripts'); } catch (_) { /* silencioso */ }
try { _antiDropoff = require('./sales/anti-dropoff'); } catch (_) { /* silencioso */ }

console.log(`✅ [CONVERSION-LAYER] Módulos carregados | CTA=${FEATURE_SMART_CTA} DROPOFF=${FEATURE_ANTI_DROPOFF} OPTIMIZER=${FEATURE_CONVERSION_OPTIMIZER} CLOSING=${FEATURE_CLOSING_SCRIPTS}`);

// ===== 🔒 CONTEXT LOCK SYSTEM + 🧠 V2 BEHAVIOR ENGINE (FEATURE_CONTEXT_LOCK) =====
// Ativado por padrão (opt-out via FEATURE_CONTEXT_LOCK=false)
const FEATURE_CONTEXT_LOCK = process.env.FEATURE_CONTEXT_LOCK !== 'false';

let _contextLock = null;
let _behaviorEngineV2 = null;

try { _contextLock = require('./sales/context-lock'); } catch (_) { /* silencioso */ }
try { _behaviorEngineV2 = require('./sales/behavior-engine-v2'); } catch (_) { /* silencioso */ }

console.log(`✅ [CONTEXT-LOCK] Módulo carregado=${!!_contextLock} | BehaviorV2=${!!_behaviorEngineV2} | Flag=${FEATURE_CONTEXT_LOCK}`);

// ===== MÓDULOS V8.0 REFATORADOS (Feature Flag: FEATURE_MODULAR_AI) =====
let aiSystemsModular = null;
let leadsModular = null;
let extractionModular = null;

try {
    aiSystemsModular = require('./lib/ai-systems');
    console.log('✅ [V8.0] AI Systems Modular carregado');
} catch (e) {
    console.log('⚠️ [V8.0] AI Systems Modular não disponível:', e.message);
}

try {
    leadsModular = require('./lib/leads');
    console.log('✅ [V8.0] Leads Modular carregado');
} catch (e) {
    console.log('⚠️ [V8.0] Leads Modular não disponível:', e.message);
}

try {
    extractionModular = require('./lib/extraction');
    console.log('✅ [V8.0] Extraction Modular carregado');
} catch (e) {
    console.log('⚠️ [V8.0] Extraction Modular não disponível:', e.message);
}

const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const winston = require("winston");
const axios = require("axios");
const cheerio = require("cheerio");
const FirecrawlApp = require('./firecrawl-replacement');
const path = require("path");

// 🚀 ENHANCED CONTENT EXTRACTOR - OCR + Dynamic Content
let enhancedExtractor = null;
try {
    const { getEnhancedExtractor } = require('./enhanced-content-extractor');
    enhancedExtractor = getEnhancedExtractor({ verbose: false });
    console.log('✅ Enhanced Content Extractor carregado (OCR + Dynamic)');
} catch (e) {
    console.log('⚠️ Enhanced Content Extractor não disponível:', e.message);
}
const fs = require("fs");
const bodyParser = require("body-parser");
const morgan = require("morgan");
const session = require("express-session");

// Optional dependencies with graceful fallback
let puppeteer = null;
try {
    puppeteer = require("puppeteer");
    console.log("✅ Puppeteer loaded - Dynamic rendering available");
} catch (e) {
    console.log("⚠️ Puppeteer not installed - Using basic extraction only");
}

// ===== SWAGGER/OPENAPI DOCUMENTATION =====
let setupSwagger;
try {
    setupSwagger = require('./swagger-config').setupSwagger;
} catch (e) {
    console.log('⚠️ Swagger não configurado - Instale: npm install swagger-ui-express yamljs');
}

const app = express();

// ===== CONFIGURAR SWAGGER (Documentação da API) =====
if (setupSwagger) {
    setupSwagger(app);
}

// Declarando conversationHistories no escopo global ou adequado
const conversationHistories = new Map();

// ===== SISTEMA DE SUPERINTELIGÊNCIA CONVERSACIONAL AVANÇADA =====
class SuperInteligenciaConversacional {
    constructor() {
        console.log("🧠 SUPERINTELIGÊNCIA CONVERSACIONAL - Inicializando Sistema Avançado");

        // Sistema de Memória Conversacional Avançada
        this.memoriaConversacional = new Map();
        this.personalidades = new Map();
        this.historicoEmocional = new Map();
        this.preferenciasUsuarios = new Map();
        this.padroesSucesso = new Map();

        // Configurações da Personalidade
        this.configPersonalidade = {
            nome: "Assistente IA",
            nivelEmpatia: 0.8,
            estiloComunicacao: "equilibrado", // formal, informal, tecnico, empatico
            usoHumor: true,
            regionalismos: ["brasil"],
            velocidadeResposta: "natural"
        };

        // Dicionário de Emoções Complexas
        this.emocionesComplexas = {
            nostalgia: ['saudade', 'lembrança', 'antigamente', 'na época', 'quando era'],
            ambivalencia: ['não sei', 'em dúvida', 'meio termo', 'por um lado', 'por outro'],
            frustracao: ['irritado', 'cansado', 'não aguento', 'chega', 'para com isso'],
            ansiedade: ['preocupado', 'nervoso', 'ansioso', 'apreensivo', 'medo'],
            euforia: ['incrível', 'maravilhoso', 'fantástico', 'perfeito', 'sensacional']
        };

        // Sistema de Sarcasmo e Ironia
        this.detectoresSarcasmo = {
            padroes: [
                /claro que (não|sim)/i,
                /maravilhoso/i,
                /perfeito/i,
                /exatamente o que eu queria/i,
                /ótimo momento/i
            ],
            contextoNegativo: ['problema', 'erro', 'falha', 'difícil', 'complicado']
        };

        // Memória de Preferências Conversacionais
        this.preferenciasConversacionais = {
            nivelDetalhe: new Map(), // 'superficial' | 'detalhado' | 'técnico'
            estiloHumor: new Map(), // 'leve' | 'ironico' | 'nenhum'
            formalidade: new Map(), // 'formal' | 'informal' | 'neutro'
            tempoResposta: new Map() // 'rapido' | 'reflexivo'
        };
    }

    // ===== DETECÇÃO AVANÇADA DE EMOÇÕES E INTENÇÕES =====
    analisarEstadoEmocional(mensagem, contexto = {}) {
        const mensagemLower = mensagem.toLowerCase();
        let emocaoPrimaria = "neutro";
        let emocaoSecundaria = null;
        let intensidade = 1;
        let sarcasmoDetectado = false;
        let intencoesMultiplas = [];

        // Detecção de Sarcasmo e Ironia
        sarcasmoDetectado = this.detectarSarcasmo(mensagemLower, contexto);

        // Análise de Emoções Complexas
        for (const [emocao, termos] of Object.entries(this.emocionesComplexas)) {
            const matches = termos.filter(termo => mensagemLower.includes(termo));
            if (matches.length > 0) {
                if (!emocaoPrimaria || emocaoPrimaria === "neutro") {
                    emocaoPrimaria = emocao;
                } else {
                    emocaoSecundaria = emocao;
                }
                intensidade = Math.max(intensidade, matches.length);
            }
        }

        // Detecção de Múltiplas Intenções
        intencoesMultiplas = this.detectarMultiplasIntencoes(mensagemLower);

        // Análise de Urgência e Prioridade
        const urgencia = this.analisarUrgencia(mensagemLower);
        const prioridade = this.analisarPrioridade(mensagemLower, contexto);

        return {
            emocaoPrimaria,
            emocaoSecundaria,
            intensidade: Math.min(3, intensidade),
            sarcasmo: sarcasmoDetectado,
            urgencia,
            prioridade,
            intencoesMultiplas,
            contextoEmocional: this.analisarContextoEmocional(mensagemLower)
        };
    }

    detectarSarcasmo(mensagem, contexto) {
        // Verificação por padrões linguísticos de sarcasmo
        const padraoSarcasmo = this.detectoresSarcasmo.padroes.some(padrao =>
            padrao.test(mensagem)
        );

        // Verificação por incongruência contexto/sentimento
        const contextoNegativo = this.detectoresSarcasmo.contextoNegativo.some(termo =>
            mensagem.includes(termo)
        );
        const sentimentoPositivo = /maravilhoso|perfeito|excelente|ótimo/i.test(mensagem);

        return (padraoSarcasmo || (contextoNegativo && sentimentoPositivo));
    }

    detectarMultiplasIntencoes(mensagem) {
        const intencoes = [];

        // Mapeamento de intenções complexas
        const mapeamentoIntencoes = {
            informacao: ['o que é', 'como funciona', 'explica', 'entender'],
            suporte: ['problema', 'erro', 'não funciona', 'ajuda', 'suporte'],
            venda: ['preço', 'valor', 'comprar', 'adquirir', 'contratar'],
            relacionamento: ['obrigado', 'gostei', 'parabéns', 'reclamação'],
            urgente: ['urgente', 'agora', 'imediatamente', 'rápido']
        };

        for (const [intencao, termos] of Object.entries(mapeamentoIntencoes)) {
            if (termos.some(termo => mensagem.includes(termo))) {
                intencoes.push(intencao);
            }
        }

        return intencoes;
    }

    analisarUrgencia(mensagem) {
        const termosUrgencia = ['urgente', 'agora', 'imediatamente', 'rápido', 'importante', 'prioridade'];
        return termosUrgencia.some(termo => mensagem.includes(termo)) ? 2 : 1;
    }

    analisarPrioridade(mensagem, contexto) {
        let prioridade = 1;

        // Aumenta prioridade baseado em contexto emocional
        if (contexto.emocional === 'frustracao' || contexto.emocional === 'ansiedade') {
            prioridade += 1;
        }

        // Aumenta prioridade para intenções de suporte
        if (mensagem.includes('problema') || mensagem.includes('erro')) {
            prioridade += 1;
        }

        return Math.min(3, prioridade);
    }

    analisarContextoEmocional(mensagem) {
        const contexto = {
            nivelFrustracao: this.contarTermos(mensagem, ['não consigo', 'difícil', 'complicado', 'chato']),
            nivelSatisfacao: this.contarTermos(mensagem, ['obrigado', 'gostei', 'excelente', 'perfeito']),
            nivelConfusao: this.contarTermos(mensagem, ['não entendi', 'como assim', 'explica', 'entender']),
            nivelUrgencia: this.contarTermos(mensagem, ['urgente', 'agora', 'rápido', 'importante'])
        };

        return contexto;
    }

    contarTermos(mensagem, termos) {
        return termos.filter(termo => mensagem.includes(termo)).length;
    }

    // ===== SISTEMA DE MEMÓRIA CONVERSACIONAL AVANÇADA =====
    atualizarMemoriaUsuario(userId, interacao, tenantId = null) {
        if (!this.memoriaConversacional.has(userId)) {
            this.memoriaConversacional.set(userId, {
                historico: [],
                preferencias: {},
                estiloComunicacao: 'neutro',
                emocaoPredominante: 'neutro',
                ultimaInteracao: new Date(),
                insideJokes: [],
                referenciasCompartilhadas: []
            });
        }

        const memoria = this.memoriaConversacional.get(userId);

        // Atualizar histórico
        memoria.historico.push({
            timestamp: new Date(),
            mensagem: interacao.mensagem,
            emocao: interacao.emocao,
            intencoes: interacao.intencoes
        });

        // Manter apenas últimas 50 interações
        if (memoria.historico.length > 50) {
            memoria.historico = memoria.historico.slice(-50);
        }

        // Atualizar preferências baseado no comportamento
        this.atualizarPreferenciasUsuario(memoria, interacao);

        memoria.ultimaInteracao = new Date();

        // ===== V8.0: PERSISTÊNCIA NO BANCO COM FEATURE FLAG =====
        if (featureFlags && featureFlags.isEnabled('FEATURE_PERSISTENT_MEMORY')) {
            try {
                if (persistentMemory) {
                    // Fire-and-forget para não bloquear
                    persistentMemory.update(userId, {
                        mensagem: interacao.mensagem,
                        emocao: interacao.emocao,
                        intencoes: interacao.intencoes,
                        preferencias: memoria.preferencias,
                        topicos: interacao.topicos || []
                    }, tenantId).catch(err => {
                        console.warn('⚠️ [V8.0] Erro ao persistir memória:', err.message);
                    });
                    console.log(`🧠 [V8.0] Memória persistida para ${typeof formatTenantLogRef === 'function' ? formatTenantLogRef(userId, tenantId) : (tenantId ? `uuid:${String(tenantId).trim()}` : 'masked-ref')}`);
                }
            } catch (err) {
                console.warn('⚠️ [V8.0] Erro ao salvar memória persistente:', err.message);
                // Não propaga erro - Map local já tem os dados
            }
        }
    }

    atualizarPreferenciasUsuario(memoria, interacao) {
        // Detectar preferência por nível de detalhe
        if (interacao.mensagem.includes('mais detalhes') || interacao.mensagem.includes('explica melhor')) {
            memoria.preferencias.nivelDetalhe = 'detalhado';
        } else if (interacao.mensagem.includes('resumido') || interacao.mensagem.includes('resumo')) {
            memoria.preferencias.nivelDetalhe = 'superficial';
        }

        // Detectar preferência por formalidade
        if (interacao.mensagem.includes('por favor') || interacao.mensagem.includes('você poderia')) {
            memoria.preferencias.formalidade = 'formal';
        } else if (interacao.mensagem.includes('beleza') || interacao.mensagem.includes('valeu')) {
            memoria.preferencias.formalidade = 'informal';
        }
    }

    // ===== GERADOR DE RESPOSTAS SUPERINTELIGENTES =====
    gerarRespostaSuperInteligente(mensagemUsuario, estadoEmocional, memoriaUsuario, contextoPagina) {
        const timestamp = new Date();

        // Análise profunda da mensagem
        const analiseProfunda = this.analisarMensagemProfundamente(mensagemUsuario);

        // Construção da personalidade contextual
        const personalidadeContextual = this.construirPersonalidadeContextual(estadoEmocional, memoriaUsuario);

        // Geração da resposta base
        let respostaBase = this.gerarRespostaBase(analiseProfunda, contextoPagina);

        // Aplicação de camadas de inteligência emocional
        respostaBase = this.aplicarCamadaEmpatica(respostaBase, estadoEmocional);
        respostaBase = this.aplicarCamadaConversacional(respostaBase, analiseProfunda);
        respostaBase = this.aplicarCamadaPersonalidade(respostaBase, personalidadeContextual);
        respostaBase = this.aplicarCamadaMemoria(respostaBase, memoriaUsuario);

        // Finalização e polimento
        const respostaFinal = this.polirResposta(respostaBase, estadoEmocional, memoriaUsuario);

        console.log('🧠 [SUPERINTELIGÊNCIA] Resposta gerada:', {
            emocao: estadoEmocional.emocaoPrimaria,
            intencoes: estadoEmocional.intencoesMultiplas,
            personalidade: personalidadeContextual.estilo,
            comprimento: respostaFinal.length
        });

        return respostaFinal;
    }

    analisarMensagemProfundamente(mensagem) {
        return {
            complexidade: this.calcularComplexidade(mensagem),
            ambiguidade: this.detectarAmbiguidade(mensagem),
            tom: this.analisarTom(mensagem),
            estruturas: this.extrairEstruturas(mensagem),
            referencias: this.extrairReferencias(mensagem)
        };
    }

    calcularComplexidade(mensagem) {
        const palavras = mensagem.split(' ').length;
        const frases = mensagem.split(/[.!?]+/).length - 1;
        const complexidadeEstrutural = palavras > 20 ? 'alta' : palavras > 10 ? 'media' : 'baixa';

        return {
            estrutural: complexidadeEstrutural,
            palavras: palavras,
            frases: frases,
            score: Math.min(10, palavras * 0.5 + frases * 2)
        };
    }

    detectarAmbiguidade(mensagem) {
        const termosAmbiguos = ['isso', 'aquilo', 'aquele', 'desse jeito', 'assim'];
        const ambiguidades = termosAmbiguos.filter(termo => mensagem.includes(termo));

        return {
            possui: ambiguidades.length > 0,
            termos: ambiguidades,
            nivel: ambiguidades.length
        };
    }

    analisarTom(mensagem) {
        const tom = {
            formal: this.contarTermos(mensagem, ['por favor', 'gostaria', 'poderia', 'agradeço']),
            informal: this.contarTermos(mensagem, ['beleza', 'valeu', 'oi', 'e aí']),
            tecnico: this.contarTermos(mensagem, ['funcionamento', 'especificação', 'técnico', 'detalhe']),
            emocional: this.contarTermos(mensagem, ['nervoso', 'feliz', 'preocupado', 'ansioso'])
        };

        const tomPredominante = Object.keys(tom).reduce((a, b) => tom[a] > tom[b] ? a : b);
        return {
            predominante: tomPredominante,
            scores: tom
        };
    }

    extrairEstruturas(mensagem) {
        return {
            perguntas: (mensagem.match(/\?/g) || []).length,
            exclamacoes: (mensagem.match(/\!/g) || []).length,
            reticencias: (mensagem.match(/\.{3,}/g) || []).length,
            maiusculas: (mensagem.match(/[A-ZÀ-Ú]{3,}/g) || []).length
        };
    }

    extrairReferencias(mensagem) {
        const referencias = {
            temporais: this.extrairReferenciasTemporais(mensagem),
            espaciais: this.extrairReferenciasEspaciais(mensagem),
            pessoais: this.extrairReferenciasPessoais(mensagem)
        };

        return referencias;
    }

    extrairReferenciasTemporais(mensagem) {
        const padroes = [
            /\b(hoje|amanhã|ontem)\b/gi,
            /\b(agora|já|depois)\b/gi,
            /\b(semana|mês|ano)\b/gi
        ];

        return padroes.flatMap(padrao => mensagem.match(padrao) || []);
    }

    extrairReferenciasEspaciais(mensagem) {
        const padroes = [
            /\b(aqui|ali|lá)\b/gi,
            /\b(nesse|naquele)\b/gi,
            /\b(perto|longe)\b/gi
        ];

        return padroes.flatMap(padrao => mensagem.match(padrao) || []);
    }

    extrairReferenciasPessoais(mensagem) {
        const padroes = [
            /\b(eu|meu|minha)\b/gi,
            /\b(você|teu|sua)\b/gi,
            /\b(nós|nosso)\b/gi
        ];

        return padroes.flatMap(padrao => mensagem.match(padrao) || []);
    }

    construirPersonalidadeContextual(estadoEmocional, memoriaUsuario) {
        let estilo = 'equilibrado';
        let nivelEmpatia = this.configPersonalidade.nivelEmpatia;
        let usoHumor = this.configPersonalidade.usoHumor;

        // Adaptar baseado no estado emocional do usuário
        if (estadoEmocional.emocaoPrimaria === 'frustracao') {
            estilo = 'empatico';
            nivelEmpatia = 0.9;
            usoHumor = false;
        } else if (estadoEmocional.emocaoPrimaria === 'euforia') {
            estilo = 'entusiasmado';
            nivelEmpatia = 0.7;
            usoHumor = true;
        } else if (estadoEmocional.emocaoPrimaria === 'ansiedade') {
            estilo = 'calmo';
            nivelEmpatia = 0.95;
            usoHumor = false;
        }

        // Considerar preferências do usuário
        if (memoriaUsuario && memoriaUsuario.preferencias) {
            if (memoriaUsuario.preferencias.formalidade === 'formal') {
                estilo = 'formal';
            } else if (memoriaUsuario.preferencias.formalidade === 'informal') {
                estilo = 'informal';
            }
        }

        return {
            estilo,
            nivelEmpatia,
            usoHumor,
            velocidade: 'natural',
            registro: this.definirRegistro(estilo)
        };
    }

    definirRegistro(estilo) {
        const registros = {
            formal: {
                saudacao: "Prezado(a)",
                despedida: "Cordialmente",
                tratamento: "você",
                verbos: ["poderia", "gostaria", "deseja"]
            },
            informal: {
                saudacao: "E aí",
                despedida: "Valeu",
                tratamento: "você",
                verbos: ["pode", "quer", "vai"]
            },
            empatico: {
                saudacao: "Olá",
                despedida: "Estou aqui se precisar",
                tratamento: "você",
                verbos: ["gostaria", "precisa", "quer"]
            },
            equilibrado: {
                saudacao: "Olá",
                despedida: "Até mais",
                tratamento: "você",
                verbos: ["pode", "gostaria", "quer"]
            }
        };

        return registros[estilo] || registros.equilibrado;
    }

    gerarRespostaBase(analiseProfunda, contextoPagina) {
        // Resposta base adaptada à complexidade da pergunta
        if (analiseProfunda.complexidade.score > 7) {
            return "Essa é uma questão bastante interessante e complexa. Vamos analisar ponto a ponto...";
        } else if (analiseProfunda.complexidade.score > 4) {
            return "Entendi sua pergunta. Deixe-me explicar de forma clara...";
        } else {
            return "Claro! Sobre isso...";
        }
    }

    aplicarCamadaEmpatica(resposta, estadoEmocional) {
        let prefixoEmpatico = "";

        if (estadoEmocional.emocaoPrimaria === 'frustracao') {
            prefixoEmpatico = "Entendo que isso pode ser frustrante. ";
        } else if (estadoEmocional.emocaoPrimaria === 'ansiedade') {
            prefixoEmpatico = "Compreendo sua preocupação. ";
        } else if (estadoEmocional.emocaoPrimaria === 'euforia') {
            prefixoEmpatico = "Que bom ver seu entusiasmo! ";
        } else if (estadoEmocional.sarcasmo) {
            prefixoEmpatico = "Percebi o tom da sua mensagem. ";
        }

        return prefixoEmpatico + resposta;
    }

    aplicarCamadaConversacional(resposta, analiseProfunda) {
        // Adicionar elementos conversacionais naturais
        if (analiseProfunda.complexidade.score > 5) {
            resposta = "Hmm, " + resposta.toLowerCase();
        }

        if (analiseProfunda.ambiguidade.possui) {
            resposta += " Se eu entendi corretamente...";
        }

        return resposta;
    }

    aplicarCamadaPersonalidade(resposta, personalidade) {
        // Adaptar resposta ao estilo da personalidade
        if (personalidade.estilo === 'informal') {
            resposta = resposta.replace(/Cordialmente/g, "Valeu");
            resposta = resposta.replace(/Prezado\(a\)/g, "E aí");
        } else if (personalidade.estilo === 'empatico') {
            resposta = resposta.replace(/\./g, ". Espero que isso ajude.");
        }

        return resposta;
    }

    aplicarCamadaMemoria(resposta, memoriaUsuario) {
        if (!memoriaUsuario || memoriaUsuario.historico.length < 2) {
            return resposta;
        }

        // Referenciar conversas anteriores se relevante
        const ultimaInteracao = memoriaUsuario.historico[memoriaUsuario.historico.length - 2];
        if (ultimaInteracao && this.saoTopicosRelacionados(ultimaInteracao.mensagem)) {
            resposta = `Continuando nosso papelo anterior, ${resposta.toLowerCase()}`;
        }

        return resposta;
    }

    saoTopicosRelacionados(mensagemAnterior) {
        const topicosComuns = ['preço', 'valor', 'funcionamento', 'como', 'quando'];
        return topicosComuns.some(topico => mensagemAnterior.includes(topico));
    }

    polirResposta(resposta, estadoEmocional, memoriaUsuario) {
        // Adicionar elementos de naturalidade
        if (estadoEmocional.intensidade > 1) {
            resposta = this.adicionarEnfase(resposta, estadoEmocional.intensidade);
        }

        // Adicionar elementos visuais contextuais
        resposta = this.adicionarElementosVisuais(resposta, estadoEmocional);

        // Garantir coerência com histórico
        resposta = this.ajustarCoerencia(resposta, memoriaUsuario);

        return resposta;
    }

    adicionarEnfase(resposta, intensidade) {
        const enfases = {
            1: ["", ""],
            2: ["**", "**"],
            3: ["**🎯 ", "**"]
        };

        const [prefixo, sufixo] = enfases[intensidade] || enfases[1];

        // Aplicar ênfase na primeira frase
        const frases = resposta.split('.');
        if (frases.length > 0) {
            frases[0] = prefixo + frases[0] + sufixo;
            return frases.join('.');
        }

        return resposta;
    }

    adicionarElementosVisuais(resposta, estadoEmocional) {
        const elementos = {
            frustracao: "😔",
            ansiedade: "🤗",
            euforia: "🎉",
            nostalgia: "✨",
            neutro: "💭"
        };

        const elemento = elementos[estadoEmocional.emocaoPrimaria] || elementos.neutro;
        return elemento + " " + resposta;
    }

    ajustarCoerencia(resposta, memoriaUsuario) {
        if (!memoriaUsuario) return resposta;

        // Garantir que o estilo seja consistente com preferências
        if (memoriaUsuario.preferencias && memoriaUsuario.preferencias.formalidade === 'formal') {
            resposta = resposta.replace(/e aí/gi, "Olá")
                .replace(/valeu/gi, "Agradeço");
        }

        return resposta;
    }

    // ===== SISTEMA DE APRENDIZADO CONTÍNUO =====
    aprenderDaInteracao(userId, mensagemUsuario, resposta, feedbackImplicito) {
        if (!this.memoriaConversacional.has(userId)) return;

        const memoria = this.memoriaConversacional.get(userId);

        // Analisar feedback implícito (engajamento, continuidade)
        const engajamento = this.analisarEngajamento(mensagemUsuario, resposta);

        // Atualizar preferências baseado no engajamento
        if (engajamento.alto) {
            memoria.preferencias.estiloAtual = 'efetivo';
        }

        // Aprender padrões de sucesso
        this.registrarPadraoSucesso(userId, mensagemUsuario, resposta, engajamento);
    }

    analisarEngajamento(mensagemUsuario, resposta) {
        const mensagemLower = mensagemUsuario.toLowerCase();

        return {
            continuouConversa: !mensagemLower.includes('tchau') && !mensagemLower.includes('obrigado'),
            fezPergunta: mensagemLower.includes('?') ||
                mensagemLower.includes('como') ||
                mensagemLower.includes('quando'),
            mostrouSatisfacao: mensagemLower.includes('obrigado') ||
                mensagemLower.includes('perfeito') ||
                mensagemLower.includes('ajudou'),
            alto: this.calcularNivelEngajamento(mensagemUsuario)
        };
    }

    calcularNivelEngajamento(mensagem) {
        let score = 0;
        score += (mensagem.split(' ').length > 5) ? 1 : 0;
        score += (mensagem.includes('?')) ? 1 : 0;
        score += (mensagem.includes('obrigado') || mensagem.includes('valeu')) ? 0.5 : 0;
        return score;
    }

    registrarPadraoSucesso(userId, mensagemUsuario, resposta, engajamento) {
        // Registrar padrões que funcionam bem para este usuário
        if (engajamento.alto) {
            const padrao = {
                tipoMensagem: this.classificarMensagem(mensagemUsuario),
                tipoResposta: this.classificarResposta(resposta),
                timestamp: new Date(),
                eficacia: engajamento.alto ? 'alta' : 'media'
            };

            if (!this.padroesSucesso.has(userId)) {
                this.padroesSucesso.set(userId, []);
            }

            this.padroesSucesso.get(userId).push(padrao);
        }
    }

    classificarMensagem(mensagem) {
        if (mensagem.includes('?')) return 'pergunta';
        if (mensagem.includes('obrigado')) return 'agradecimento';
        if (mensagem.includes('problema')) return 'suporte';
        return 'declaracao';
    }

    classificarResposta(resposta) {
        if (resposta.includes('**')) return 'enfatica';
        if (resposta.length > 150) return 'detalhada';
        if (resposta.length < 50) return 'concisa';
        return 'padrao';
    }
}

// Inicializar SuperInteligência Global
const superInteligenciaGlobal = new SuperInteligenciaConversacional();
console.log("🧠 SUPERINTELIGÊNCIA CONVERSACIONAL - Sistema Avançado Carregado");

// ===== SISTEMA DE ARMAZENAMENTO DE LEADS PERSISTENTE =====

const TENANTS_BASE_DIR = path.resolve(__dirname, 'data', 'tenants');

function validateTenantUuid(tenantUuid) {
    if (!tenantUuid || typeof tenantUuid !== 'string') {
        throw new Error('tenantUuid é obrigatório e deve ser uma string não vazia');
    }
    const trimmed = tenantUuid.trim();
    if (trimmed.length === 0) {
        throw new Error('tenantUuid é obrigatório e deve ser uma string não vazia');
    }
    if (trimmed.includes('..') || trimmed.includes('\0') || trimmed.includes(path.sep) || trimmed.includes('/') || trimmed.includes('\\')) {
        throw new Error('tenantUuid contém caracteres não permitidos');
    }
    return trimmed;
}

function resolveTenantPath(tenantUuid, ...relativeParts) {
    const safeUuid = validateTenantUuid(tenantUuid);
    const baseResolved = path.resolve(TENANTS_BASE_DIR);
    const resolved = path.resolve(baseResolved, safeUuid, ...relativeParts);
    if (!resolved.startsWith(baseResolved + path.sep) && resolved !== baseResolved) {
        throw new Error('Caminho resolvido fora do diretório autorizado de tenants');
    }
    // Proteção contra symlinks: verificar se o caminho real (após seguir symlinks)
    // permanece dentro do diretório autorizado.
    try {
        const realPath = fs.realpathSync(resolved);
        if (!realPath.startsWith(baseResolved + path.sep) && realPath !== baseResolved) {
            throw new Error('Caminho real (após symlinks) fora do diretório autorizado de tenants');
        }
    } catch (realpathErr) {
        // Se o caminho não existe ainda, verificar componentes intermediários com lstatSync
        // para detectar symlinks que apontam para fora do diretório autorizado.
        let checkPath = baseResolved;
        const parts = [safeUuid, ...relativeParts];
        for (const part of parts) {
            checkPath = path.join(checkPath, part);
            try {
                const stat = fs.lstatSync(checkPath);
                if (stat.isSymbolicLink()) {
                    const realTarget = fs.realpathSync(checkPath);
                    if (!realTarget.startsWith(baseResolved + path.sep) && realTarget !== baseResolved) {
                        throw new Error('Symlink detectado apontando para fora do diretório autorizado de tenants');
                    }
                }
            } catch (lstatErr) {
                // Componente não existe ainda — seguir adiante
            }
        }
    }
    return resolved;
}

function getTenantLeadsFilePath(tenantUuid, apiKey = null) {
    const dir = resolveTenantPath(tenantUuid);
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
    const filename = apiKey ? `leads-${apiKey}.json` : 'leads.json';
    return path.join(dir, filename);
}

// 📅 Função para obter caminho do arquivo de agendamentos por tenant
function getTenantAppointmentsFilePath(tenantUuid, apiKey = null) {
    const dir = resolveTenantPath(tenantUuid);
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
    const filename = apiKey ? `appointments-${apiKey}.json` : 'appointments.json';
    return path.join(dir, filename);
}

class LeadCaptureSystem {
    constructor(apiKey, tenantUuid) {
        if (!apiKey || typeof apiKey !== 'string' || apiKey.trim().length === 0) {
            throw new Error('LeadCaptureSystem: apiKey é obrigatório e deve ser uma string não vazia');
        }
        this.tenantUuid = validateTenantUuid(tenantUuid);
        this.apiKey = apiKey;
        this.leadsFilePath = getTenantLeadsFilePath(this.tenantUuid, this.apiKey);
        this.ensureDataDirectory();
        this.leads = this.loadLeadsSync();
        this._postgresInitialized = false;

        // 🔴 Cache em memória (anti-reload constante do disco)
        this._cache = null;
        this._lastLoad = 0;
        this._ttl = 5000;

        // Inicializar PostgreSQL assincronamente (se disponível)
        if (USE_POSTGRES) {
            this.initializePostgres();
        }

        console.log(`📊 Sistema de Leads Inicializado: ${this.leads.length} leads carregados`);
        console.log(`💾 Arquivo de leads: ${this.leadsFilePath}`);
        console.log(`🗄️ PostgreSQL: ${USE_POSTGRES ? 'Habilitado' : 'Desabilitado (usando JSON)'}`);
    }

    // Inicializar PostgreSQL e migrar dados JSON se necessário
    async initializePostgres() {
        try {
            // Buscar leads do PostgreSQL
            const dbLeads = this.tenantUuid
                ? await DatabaseHelpers.getLeadsByTenant(this.tenantUuid)
                : await DatabaseHelpers.getLeads(this.apiKey);

            // Se PostgreSQL vazio e JSON tem dados, migrar
            if (dbLeads.length === 0 && this.leads.length > 0) {
                console.log(`🔄 Migrando ${this.leads.length} leads de JSON para PostgreSQL...`);
                for (const lead of this.leads) {
                    await DatabaseHelpers.saveLead(this.apiKey, {
                        id: lead.id,
                        nome: lead.nome || lead.name,
                        email: lead.email,
                        telefone: lead.telefone || lead.phone,
                        message: lead.message,
                        url_origem: lead.url_origem || lead.url,
                        source: lead.source || 'widget',
                        status: lead.status || 'ativo',
                        metadata: lead.metadata || {},
                        conversations: lead.conversations || []
                    });
                }
                console.log(`✅ Migração concluída: ${this.leads.length} leads migrados para PostgreSQL`);
            } else if (dbLeads.length > 0) {
                // PostgreSQL tem dados, usar como fonte primária
                this.leads = dbLeads.map(lead => ({
                    id: lead.id,
                    nome: lead.nome,
                    email: lead.email,
                    telefone: lead.telefone,
                    message: lead.message,
                    url_origem: lead.url_origem,
                    source: lead.source,
                    status: lead.status,
                    timestamp: lead.created_at,
                    lastInteraction: lead.updated_at,
                    conversations: lead.conversations || [],
                    journeyStage: lead.metadata?.journeyStage || 'descoberta'
                }));
                console.log(`🗄️ ${dbLeads.length} leads carregados do PostgreSQL`);
            }

            this._postgresInitialized = true;
        } catch (error) {
            console.error('❌ Erro ao inicializar PostgreSQL para leads:', error);
            console.log('🔄 Continuando com JSON como fallback');
        }
    }

    ensureDataDirectory() {
        try {
            const dir = path.dirname(this.leadsFilePath);
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
                console.log(`📁 Diretório criado: ${dir}`);
            }
        } catch (error) {
            console.error("❌ Erro ao criar diretório:", error);
            throw new Error(`Falha ao criar diretório de dados para tenant ${this.tenantUuid}: ${error.message}`);
        }
    }

    // Carregamento síncrono de JSON (para inicialização)
    loadLeadsSync() {
        try {
            if (fs.existsSync(this.leadsFilePath)) {
                const data = fs.readFileSync(this.leadsFilePath, "utf8");
                const leads = JSON.parse(data);
                console.log(`📥 Leads carregados do JSON: ${leads.length} registros`);
                return leads;
            }
        } catch (error) {
            console.error("❌ Erro ao carregar leads do JSON:", error);
        }
        console.log("📝 Inicializando novo arquivo de leads");
        return [];
    }

    // Alias para compatibilidade
    loadLeads() {
        return this.loadLeadsSync();
    }

    // Salvar leads em PostgreSQL (primário) e JSON (backup)
    async saveLeads(tenantUuid) {
        const effectiveTenantUuid = validateTenantUuid(tenantUuid || this.tenantUuid);
        if (effectiveTenantUuid !== this.tenantUuid) {
            throw new Error(`saveLeads: tenantUuid divergente da instância (esperado=${this.tenantUuid}, recebido=${effectiveTenantUuid})`);
        }
        try {
            // Salvar em PostgreSQL se disponível
            if (USE_POSTGRES) {
                for (const lead of this.leads) {
                    await DatabaseHelpers.saveLead(this.apiKey, {
                        id: lead.id,
                        nome: lead.nome || lead.name,
                        email: lead.email,
                        telefone: lead.telefone || lead.phone,
                        message: lead.message,
                        url_origem: lead.url_origem || lead.url,
                        source: lead.source || 'widget',
                        status: lead.status || 'ativo',
                        metadata: { journeyStage: lead.journeyStage },
                        conversations: lead.conversations || []
                    }, effectiveTenantUuid);
                }
                console.log(`🗄️ Leads salvos no PostgreSQL: ${this.leads.length} registros`);
            }

            // Sempre salvar em JSON como backup local
            fs.writeFileSync(this.leadsFilePath, JSON.stringify(this.leads, null, 2));
            console.log(`💾 Leads salvos no JSON: ${this.leads.length} registros`);
            this._invalidateCache(); // 🔴 invalidar cache
            return true;
        } catch (error) {
            console.error("❌ Erro ao salvar leads:", error);
            throw error;
        }
    }

    // 🔴 Invalidar cache após salvar
    _invalidateCache() {
        this._cache = null;
        this._lastLoad = 0;
    }

    addLead(leadData) {
        const lead = {
            id: crypto.randomBytes(8).toString("hex"),
            timestamp: new Date().toISOString(),
            ...leadData,
            conversations: [],
            journeyStage: "descoberta",
            lastInteraction: new Date().toISOString(),
            status: "ativo"
        };

        this.leads.push(lead);
        this.saveLeads(this.tenantUuid);
        console.log(`🎯 NOVO LEAD: ${lead.nome} (${lead.email})`);
        return lead;
    }

    updateLeadConversation(leadId, message, isUser = true) {
        const lead = this.leads.find(l => l.id === leadId);
        if (lead) {
            // 🎯 CORREÇÃO: Remover caracteres especiais como <s> [OUT]
            const cleanMessage = this.cleanMessage(message);

            lead.conversations.push({
                timestamp: new Date().toISOString(),
                message: cleanMessage,
                isUser
            });
            lead.lastInteraction = new Date().toISOString();
            this.saveLeads(this.tenantUuid);
        }
    }

    // 🎯 NOVA FUNÇÃO: Limpar mensagem de caracteres especiais
    cleanMessage(message) {
        if (!message) return '';
        return String(message)
            .replace(/<s>\s*\[OUT\]/g, '') // Remove <s> [OUT]
            .replace(/<[^>]*>/g, '') // Remove todas as tags HTML
            .replace(/\[.*?\]/g, '') // Remove colchetes
            .replace(/\s+/g, ' ') // Normaliza espaços
            .trim();
    }

    updateLeadJourneyStage(leadId, stage) {
        const lead = this.leads.find(l => l.id === leadId);
        if (lead && ["descoberta", "negociacao", "fidelizacao"].includes(stage)) {
            lead.journeyStage = stage;
            this.saveLeads(this.tenantUuid);
        }
    }

    getLeads() {
        const now = Date.now();
        // 🔴 Cache: retorna dados em memória se TTL não expirou
        if (this._cache && (now - this._lastLoad < this._ttl)) {
            return this._cache;
        }
        this._cache = this.leads.sort((a, b) => new Date(b.lastInteraction) - new Date(a.lastInteraction));
        this._lastLoad = now;
        return this._cache;
    }

    getLeadById(leadId) {
        return this.leads.find(l => l.id === leadId);
    }

    findLeadByEmail(email) {
        return this.leads.find(l => l.email === email);
    }

    // 🎯 BUG-FIX-004: Excluir lead individual por ID (novo método isolado)
    deleteLeadById(leadId) {
        try {
            const index = this.leads.findIndex(l => l.id === leadId);
            if (index === -1) return null;

            const removedLead = this.leads.splice(index, 1)[0];
            this.saveLeads(this.tenantUuid);
            console.log(`🗑️ Lead removido: ${removedLead.nome || removedLead.email} (ID: ${leadId})`);

            // Remover do PostgreSQL também (tabela tenant_leads) — fallback silencioso
            if (USE_POSTGRES) {
                try {
                    db.query(
                        'DELETE FROM tenant_leads WHERE id = $1 AND api_key = $2',
                        [leadId, this.apiKey]
                    ).then(() => {
                        console.log(`🗄️ Lead ${leadId} removido do PostgreSQL`);
                    }).catch(err => console.warn('⚠️ Fallback: Erro ao deletar lead do PostgreSQL:', err.message));
                } catch (pgErr) {
                    // Silencioso - JSON já foi atualizado
                }
            }

            return removedLead;
        } catch (error) {
            console.error('❌ Erro ao deletar lead:', error);
            return null;
        }
    }

    // 🎯 BUG-FIX-003: Excluir leads por robotName (para limpeza ao deletar assistente)
    deleteLeadsByRobotName(robotName) {
        try {
            const before = this.leads.length;
            const removedLeads = this.leads.filter(l => l.robotName === robotName);
            this.leads = this.leads.filter(l => l.robotName !== robotName);
            const removed = before - this.leads.length;

            if (removed > 0) {
                this.saveLeads(this.tenantUuid);
                console.log(`🗑️ ${removed} leads do assistente "${robotName}" removidos do JSON`);

                // Remover leads do PostgreSQL (tabela tenant_leads) — fallback silencioso
                if (USE_POSTGRES) {
                    try {
                        const idsToRemove = removedLeads.map(l => l.id);
                        for (const leadId of idsToRemove) {
                            db.query(
                                'DELETE FROM tenant_leads WHERE id = $1 AND api_key = $2',
                                [leadId, this.apiKey]
                            ).catch(err => console.warn(`⚠️ Fallback PG delete lead ${leadId}:`, err.message));
                        }
                        console.log(`🗄️ ${idsToRemove.length} leads removidos do PostgreSQL`);
                    } catch (pgErr) {
                        console.warn('⚠️ Erro ao limpar leads do PostgreSQL (não crítico):', pgErr.message);
                    }
                }
            }
            return removed;
        } catch (error) {
            console.error('❌ Erro ao deletar leads por robotName:', error);
            return 0;
        }
    }

    // 🎯 Encontrar lead por conversationId para rastrear mensagens
    findLeadByConversationId(conversationId) {
        return this.leads.find(l => l.conversationId === conversationId);
    }

    // ===== 📅 SISTEMA DE AGENDAMENTOS =====

    initializeAppointments() {
        this.appointmentsFilePath = getTenantAppointmentsFilePath(this.tenantUuid, this.apiKey);
        this.appointments = this.loadAppointmentsSync();
        console.log(`📅 Sistema de Agendamentos: ${this.appointments.length} agendamentos carregados`);

        // Inicializar PostgreSQL para agendamentos
        if (USE_POSTGRES) {
            this.initializeAppointmentsPostgres();
        }
    }

    // Inicializar agendamentos do PostgreSQL com migração
    // Fase 2B: Carregar por tenant_uuid quando disponível (sobrevive à rotação de API Key)
    async initializeAppointmentsPostgres() {
        try {
            // Fase 2B: Resolver tenant_uuid a partir da apiKey
            let tenantUuid = null;
            try {
                const tenantResult = await db.query(
                    `SELECT tenant_id FROM api_keys WHERE key_value = $1 AND active = true LIMIT 1`,
                    [this.apiKey]
                );
                tenantUuid = tenantResult.rows?.[0]?.tenant_id || null;
            } catch (tenantErr) {
                console.warn('📅 [APPOINTMENTS] Erro ao resolver tenant_uuid:', tenantErr.message);
            }

            this.tenantUuid = tenantUuid;

            // Carregar appointments: por tenant_uuid (preferencial) ou por api_key (fallback legado)
            let dbAppointments;
            if (tenantUuid) {
                dbAppointments = await DatabaseHelpers.getAppointmentsByTenant(tenantUuid);
                if (dbAppointments.length > 0) {
                    console.log(`🗄️ ${dbAppointments.length} agendamentos carregados por tenant_uuid=${tenantUuid.substring(0, 8)}...`);
                }
            }
            if (!dbAppointments || dbAppointments.length === 0) {
                dbAppointments = await DatabaseHelpers.getAppointments(this.apiKey);
            }

            // Se PostgreSQL vazio e JSON tem dados, migrar
            if (dbAppointments.length === 0 && this.appointments.length > 0) {
                console.log(`🔄 Migrando ${this.appointments.length} agendamentos de JSON para PostgreSQL...`);
                for (const apt of this.appointments) {
                    await DatabaseHelpers.saveAppointment(this.apiKey, {
                        id: apt.id,
                        leadId: apt.leadId,
                        datetime: apt.datetime,
                        status: apt.status,
                        notes: apt.notes,
                        metadata: {
                            leadName: apt.leadName,
                            leadEmail: apt.leadEmail,
                            leadPhone: apt.leadPhone,
                            robotName: apt.robotName,
                            urlOrigem: apt.urlOrigem,
                            createdAt: apt.createdAt
                        }
                    });
                }
                console.log(`✅ Migração de agendamentos concluída`);
            } else if (dbAppointments.length > 0) {
                // PostgreSQL tem dados, usar como fonte primária
                this.appointments = dbAppointments.map(apt => ({
                    id: apt.id,
                    leadId: apt.lead_id,
                    datetime: apt.datetime,
                    status: apt.status,
                    notes: apt.notes,
                    createdAt: apt.created_at,
                    ...apt.metadata
                }));
                console.log(`🗄️ ${dbAppointments.length} agendamentos carregados do PostgreSQL`);
            }
        } catch (error) {
            console.error('❌ Erro ao inicializar PostgreSQL para agendamentos:', error);
        }
    }

    /**
     * Recarga pontual e segura dos agendamentos a partir do PostgreSQL por tenant_uuid.
     * Fonte de verdade: PostgreSQL. Cache em memória atualizado sem alterar getLeadSystem().
     *
     * @param {string} tenantUuid - UUID do tenant
     * @returns {Promise<boolean>} true se recarregado com sucesso
     */
    async reloadAppointmentsByTenant(tenantUuid) {
        if (!USE_POSTGRES || !tenantUuid) return false;
        try {
            if (this.tenantUuid && String(this.tenantUuid) !== String(tenantUuid)) {
                console.warn(`[APPOINTMENTS] Recarga bloqueada: singleton ${formatTenantLogRef(this.apiKey, this.tenantUuid)} pertence a tenant ${this.tenantUuid}, não ${tenantUuid}`);
                return false;
            }

            const dbAppointments = await DatabaseHelpers.getAppointmentsByTenant(tenantUuid);
            if (Array.isArray(dbAppointments)) {
                this.tenantUuid = tenantUuid;
                this.appointments = dbAppointments.map(apt => ({
                    id: apt.id,
                    leadId: apt.lead_id,
                    datetime: apt.datetime,
                    status: apt.status,
                    notes: apt.notes,
                    createdAt: apt.created_at,
                    ...(apt.metadata || {})
                }));
                return true;
            }
            return false;
        } catch (err) {
            console.warn(`[APPOINTMENTS] Erro na recarga por tenant_uuid (${tenantUuid}):`, err.message);
            return false;
        }
    }

    // Carregamento síncrono de JSON
    loadAppointmentsSync() {
        try {
            if (!this.appointmentsFilePath) {
                this.appointmentsFilePath = getTenantAppointmentsFilePath(this.tenantUuid, this.apiKey);
            }
            if (fs.existsSync(this.appointmentsFilePath)) {
                const data = fs.readFileSync(this.appointmentsFilePath, "utf8");
                return JSON.parse(data);
            }
        } catch (error) {
            console.error("❌ Erro ao carregar agendamentos do JSON:", error);
        }
        return [];
    }

    // Alias para compatibilidade
    loadAppointments() {
        return this.loadAppointmentsSync();
    }

    // Salvar agendamentos em PostgreSQL e JSON
    async saveAppointments() {
        try {
            // Salvar em PostgreSQL se disponível
            if (USE_POSTGRES) {
                for (const apt of (this.appointments || [])) {
                    await DatabaseHelpers.saveAppointment(this.apiKey, {
                        id: apt.id,
                        leadId: apt.leadId,
                        datetime: apt.datetime,
                        status: apt.status,
                        notes: apt.notes,
                        metadata: {
                            leadName: apt.leadName,
                            leadEmail: apt.leadEmail,
                            leadPhone: apt.leadPhone,
                            robotName: apt.robotName,
                            urlOrigem: apt.urlOrigem,
                            createdAt: apt.createdAt
                        }
                    });
                }
                console.log(`🗄️ Agendamentos salvos no PostgreSQL: ${(this.appointments || []).length} registros`);
            }

            // Sempre salvar em JSON como backup
            if (!this.appointmentsFilePath) {
                this.appointmentsFilePath = getTenantAppointmentsFilePath(this.tenantUuid, this.apiKey);
            }
            fs.writeFileSync(this.appointmentsFilePath, JSON.stringify(this.appointments || [], null, 2));
            console.log(`💾 Agendamentos salvos no JSON: ${(this.appointments || []).length} registros`);
            return true;
        } catch (error) {
            console.error("❌ Erro ao salvar agendamentos:", error);
            // Fallback JSON
            try {
                fs.writeFileSync(this.appointmentsFilePath, JSON.stringify(this.appointments || [], null, 2));
                return true;
            } catch (jsonError) {
                console.error("❌ Erro ao salvar agendamentos em JSON:", jsonError);
                return false;
            }
        }
    }

    addAppointment(appointmentData) {
        if (!this.appointments) {
            this.appointments = this.loadAppointments();
        }

        const appointment = {
            id: crypto.randomBytes(8).toString("hex"),
            createdAt: new Date().toISOString(),
            leadId: appointmentData.leadId || null,
            leadName: appointmentData.leadName || 'Não informado',
            leadEmail: appointmentData.leadEmail || 'Não informado',
            leadPhone: appointmentData.leadPhone || '',
            datetime: appointmentData.datetime,
            status: 'pendente', // pendente, confirmado, cancelado, realizado
            notes: appointmentData.notes || '',
            robotName: appointmentData.robotName || 'Assistente IA',
            urlOrigem: appointmentData.urlOrigem || ''
        };

        this.appointments.push(appointment);
        this.saveAppointments();
        console.log(`📅 NOVO AGENDAMENTO: ${appointment.leadName} - ${appointment.datetime}`);
        return appointment;
    }

    getAppointments() {
        if (!this.appointments) {
            this.appointments = this.loadAppointments();
        }
        return (this.appointments || []).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    }

    getAppointmentById(appointmentId) {
        if (!this.appointments) {
            this.appointments = this.loadAppointments();
        }
        return this.appointments.find(a => a.id === appointmentId);
    }

    updateAppointmentStatus(appointmentId, status) {
        if (!this.appointments) {
            this.appointments = this.loadAppointments();
        }
        const appointment = this.appointments.find(a => a.id === appointmentId);
        if (appointment && ['pendente', 'confirmado', 'cancelado', 'realizado'].includes(status)) {
            appointment.status = status;
            appointment.updatedAt = new Date().toISOString();
            this.saveAppointments();
            console.log(`📅 Agendamento ${appointmentId} atualizado para: ${status}`);
            return appointment;
        }
        return null;
    }

    getAppointmentsByLeadId(leadId) {
        if (!this.appointments) {
            this.appointments = this.loadAppointments();
        }
        return this.appointments.filter(a => a.leadId === leadId);
    }
}

// ===== SISTEMA DE CACHE DE LEADS POR TENANT =====
// Identidade canônica e isolamento de cache centralizados em
// lib/leads/lead-system-registry.js (testável sem inicializar o servidor).
const { getLeadSystem, reloadTenantAppointmentsCache } = require('./lib/leads/lead-system-registry');

function getBackupSystem(leadSystem, apiKey, tenantUuid) {
    return new LeadBackupSystem(leadSystem, apiKey, tenantUuid);
}

// ===== SISTEMA DE BACKUP AUTOMÁTICO DE LEADS =====

function getTenantBackupDirPath(tenantUuid, apiKey = null) {
    const dir = resolveTenantPath(tenantUuid);
    const backupDir = path.join(dir, "backups");
    if (!fs.existsSync(backupDir)) {
        fs.mkdirSync(backupDir, { recursive: true });
    }
    return backupDir;
}

class LeadBackupSystem {
    constructor(leadSystem, apiKey, tenantUuid) {
        this.leadSystem = leadSystem;
        this.apiKey = apiKey;
        this.tenantUuid = validateTenantUuid(tenantUuid);
        this.backupDir = getTenantBackupDirPath(this.tenantUuid, this.apiKey);
        this.ensureBackupDirectory();
        this.maxBackups = 7; // Manter últimos 7 dias
        this.backupInterval = 24 * 60 * 60 * 1000; // 24 horas
        console.log(`🔐 Sistema de Backup Inicializado`);
        console.log(`📁 Diretório de backups: ${this.backupDir}`);

        // Fazer backup inicial
        this.createBackup("startup");

        // Agendar backup diário
        this.scheduleAutomaticBackups();
    }

    ensureBackupDirectory() {
        try {
            if (!fs.existsSync(this.backupDir)) {
                fs.mkdirSync(this.backupDir, { recursive: true });
                console.log(`📁 Diretório de backups criado: ${this.backupDir}`);
            }
        } catch (error) {
            console.error("❌ Erro ao criar diretório de backups:", error);
        }
    }

    createBackup(type = "manual") {
        try {
            const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
            const filename = `leads-backup-${type}-${timestamp}.json`;
            const backupPath = path.join(this.backupDir, filename);

            const backupData = {
                timestamp: new Date().toISOString(),
                type: type,
                leadsCount: this.leadSystem.leads.length,
                leads: this.leadSystem.leads
            };

            fs.writeFileSync(backupPath, JSON.stringify(backupData, null, 2));
            console.log(`✅ Backup criado: ${filename} (${this.leadSystem.leads.length} leads)`);

            // Limpar backups antigos
            this.cleanOldBackups();

            return { success: true, filename, path: backupPath };
        } catch (error) {
            console.error("❌ Erro ao criar backup:", error);
            return { success: false, error: error.message };
        }
    }

    cleanOldBackups() {
        try {
            const files = fs.readdirSync(this.backupDir)
                .filter(f => f.startsWith("leads-backup-"))
                .map(f => ({
                    name: f,
                    path: path.join(this.backupDir, f),
                    time: fs.statSync(path.join(this.backupDir, f)).mtime.getTime()
                }))
                .sort((a, b) => b.time - a.time);

            // Manter apenas os últimos maxBackups
            if (files.length > this.maxBackups) {
                const filesToDelete = files.slice(this.maxBackups);
                filesToDelete.forEach(file => {
                    fs.unlinkSync(file.path);
                    console.log(`🗑️ Backup antigo removido: ${file.name}`);
                });
            }
        } catch (error) {
            console.error("❌ Erro ao limpar backups antigos:", error);
        }
    }

    listBackups() {
        try {
            const files = fs.readdirSync(this.backupDir)
                .filter(f => f.startsWith("leads-backup-"))
                .map(f => {
                    const filePath = path.join(this.backupDir, f);
                    const stats = fs.statSync(filePath);
                    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
                    return {
                        filename: f,
                        timestamp: data.timestamp,
                        type: data.type,
                        leadsCount: data.leadsCount,
                        size: stats.size,
                        created: stats.mtime
                    };
                })
                .sort((a, b) => new Date(b.created) - new Date(a.created));

            return files;
        } catch (error) {
            console.error("❌ Erro ao listar backups:", error);
            return [];
        }
    }

    restoreBackup(filename) {
        try {
            const backupPath = path.join(this.backupDir, filename);

            if (!fs.existsSync(backupPath)) {
                return { success: false, error: "Backup não encontrado" };
            }

            const backupData = JSON.parse(fs.readFileSync(backupPath, "utf8"));

            // Criar backup do estado atual antes de restaurar
            this.createBackup("pre-restore");

            // Restaurar leads
            this.leadSystem.leads = backupData.leads;
            this.leadSystem.saveLeads(this.leadSystem.tenantUuid);

            console.log(`✅ Backup restaurado: ${filename} (${backupData.leadsCount} leads)`);

            return {
                success: true,
                leadsCount: backupData.leadsCount,
                timestamp: backupData.timestamp
            };
        } catch (error) {
            console.error("❌ Erro ao restaurar backup:", error);
            return { success: false, error: error.message };
        }
    }

    scheduleAutomaticBackups() {
        setInterval(() => {
            console.log("⏰ Executando backup automático diário...");
            this.createBackup("daily");
        }, this.backupInterval);

        console.log(`⏰ Backup automático agendado (a cada 24 horas)`);
    }

    setupShutdownHook() {
        const shutdown = () => {
            console.log("🛑 Servidor encerrando - Criando backup final...");
            this.createBackup("shutdown");
            process.exit(0);
        };

        process.on("SIGTERM", shutdown);
        process.on("SIGINT", shutdown);
    }
}

// ===== SISTEMA DE ANÁLISE DE JORNADA DO CLIENTE =====
class JourneyAnalyzer {
    constructor() {
        this.stageKeywords = {
            descoberta: [
                'o que é', 'como funciona', 'funcionamento', 'o que faz', 'para que serve',
                'quem é', 'como é', 'explica', 'entender', 'conhecer', 'informação',
                'detalhes', 'apresentação', 'novo', 'primeira vez', 'iniciante'
            ],
            negociacao: [
                'preço', 'valor', 'quanto custa', 'custo', 'investimento', 'pagamento',
                'forma de pagamento', 'parcelamento', 'desconto', 'promoção', 'oferta',
                'condições', 'comprar', 'adquirir', 'contratar', 'assinar', 'plano',
                'precificação', 'valores', 'cartão', 'boleto', 'pix'
            ],
            fidelizacao: [
                'suporte', 'atendimento', 'dúvida', 'problema', 'ajuda', 'assistência',
                'reclamação', 'sugestão', 'feedback', 'contato', 'telefone', 'email',
                'whatsapp', 'chamado', 'ticket', 'urgente', 'resolver'
            ]
        };

        this.synonyms = {
            empolgação: [
                'excelente', 'fantástico', 'incrível', 'maravilhoso', 'impressionante',
                'notável', 'extraordinário', 'formidável', 'espetacular', 'sensacional',
                'surpreendente', 'fantástico', 'excepcional', 'notável', 'extraordinário'
            ]
        };
    }

    analyzeJourneyStage(message) {
        const messageLower = message.toLowerCase();
        let scores = {
            descoberta: 0,
            negociacao: 0,
            fidelizacao: 0
        };

        // Analisar palavras-chave
        for (const [stage, keywords] of Object.entries(this.stageKeywords)) {
            for (const keyword of keywords) {
                if (messageLower.includes(keyword)) {
                    scores[stage]++;
                }
            }
        }

        // Determinar estágio com maior pontuação
        const maxScore = Math.max(...Object.values(scores));
        if (maxScore === 0) return "descoberta";

        for (const [stage, score] of Object.entries(scores)) {
            if (score === maxScore) {
                return stage;
            }
        }

        return "descoberta";
    }

    getRandomSynonym(category) {
        const synonyms = this.synonyms[category] || ['excelente'];
        return synonyms[Math.floor(Math.random() * synonyms.length)];
    }

    shouldMentionBonus(stage, message) {
        const messageLower = message.toLowerCase();

        // Só mencionar bônus se o cliente perguntar explicitamente
        const bonusKeywords = ['bônus', 'bonus', 'brinde', 'presente', 'extra', 'grátis', 'gratis'];
        const isAskingAboutBonus = bonusKeywords.some(keyword => messageLower.includes(keyword));

        // Ou se estiver na fase de negociação
        return isAskingAboutBonus || stage === "negociacao";
    }
}

// Inicializar analisador de jornada
const journeyAnalyzer = new JourneyAnalyzer();

// ===== SISTEMA DE CAPTURA DE INTENÇÕES DO CLIENTE =====
class SistemaCapturaInteligencias {
    constructor() {
        console.log("🎯 Sistema de Captura de Intenções Inicializado");
    }

    capturarInteligencias(mensagem) {
        const inteligencias = {
            contatoDireto: false,
            linkSite: false,
            bonus: false,
            detalhesBonus: false,
            experiencia: false,
            suporte: false,
            intencao_compra: false,
            sair: false
        };

        const mensagemLower = mensagem.toLowerCase();

        // Detectar solicitação de contato direto
        if (mensagemLower.includes('whatsapp') ||
            mensagemLower.includes('número') ||
            mensagemLower.includes('numero') ||
            mensagemLower.includes('falar direto') ||
            mensagemLower.includes('contato direto') ||
            mensagemLower.includes('telefone') ||
            mensagemLower.includes('celular') ||
            mensagemLower.includes('ligar') ||
            mensagemLower.includes('chamar')) {
            inteligencias.contatoDireto = true;
        }

        // Detectar solicitação de link do site
        if (mensagemLower.includes('link') ||
            mensagemLower.includes('site') ||
            mensagemLower.includes('endereço') ||
            mensagemLower.includes('endereco') ||
            mensagemLower.includes('url') ||
            mensagemLower.includes('página') ||
            mensagemLower.includes('pagina') ||
            mensagemLower.includes('web')) {
            inteligencias.linkSite = true;
        }

        // Detectar perguntas sobre bônus
        // FIX: 'extra' agora usa word boundary para evitar false positive com 'extração'
        if (mensagemLower.includes('bônus') ||
            mensagemLower.includes('bonus') ||
            mensagemLower.includes('vantagem') ||
            /\bextra\b/.test(mensagemLower) ||
            mensagemLower.includes('brinde') ||
            mensagemLower.includes('presente') ||
            mensagemLower.includes('grátis') ||
            mensagemLower.includes('gratis')) {
            inteligencias.bonus = true;

            if (mensagemLower.includes('quais') ||
                mensagemLower.includes('quais são') ||
                mensagemLower.includes('detalhes') ||
                mensagemLower.includes('lista') ||
                mensagemLower.includes('inclui')) {
                inteligencias.detalhesBonus = true;
            }
        }

        // Detectar perguntas sobre experiência
        if (mensagemLower.includes('experiência') ||
            mensagemLower.includes('experiencia') ||
            mensagemLower.includes('começar') ||
            mensagemLower.includes('iniciante') ||
            mensagemLower.includes('principiante') ||
            mensagemLower.includes('novato') ||
            mensagemLower.includes('início') ||
            mensagemLower.includes('inicio')) {
            inteligencias.experiencia = true;
        }

        // Detectar solicitação de suporte
        if (mensagemLower.includes('suporte') ||
            mensagemLower.includes('atendimento') ||
            mensagemLower.includes('ajuda') ||
            mensagemLower.includes('problema') ||
            mensagemLower.includes('dúvida') ||
            mensagemLower.includes('duvida') ||
            mensagemLower.includes('assistência') ||
            mensagemLower.includes('assistencia')) {
            inteligencias.suporte = true;
        }

        // Detectar intenção de compra/contratação
        if (mensagemLower.includes('contratar') ||
            mensagemLower.includes('contratação') ||
            mensagemLower.includes('contratacao') ||
            mensagemLower.includes('quero comprar') ||
            mensagemLower.includes('vou comprar') ||
            mensagemLower.includes('onde pago') ||
            mensagemLower.includes('como assino') ||
            mensagemLower.includes('quero ativar') ||
            mensagemLower.includes('vamos fechar') ||
            mensagemLower.includes('quero começar') ||
            mensagemLower.includes('quero comecar') ||
            mensagemLower.includes('quero assinar') ||
            mensagemLower.includes('como compro') ||
            mensagemLower.includes('quero adquirir') ||
            mensagemLower.includes('como faço para comprar') ||
            mensagemLower.includes('como faco para comprar')) {
            inteligencias.intencao_compra = true;
        }

        // Detectar despedida/encerramento
        if (mensagemLower.includes('tchau') ||
            mensagemLower.includes('até logo') ||
            mensagemLower.includes('ate logo') ||
            mensagemLower.includes('até mais') ||
            mensagemLower.includes('ate mais') ||
            mensagemLower.includes('bye') ||
            mensagemLower.includes('adeus') ||
            mensagemLower.includes('falou') ||
            mensagemLower.includes('valeu') ||
            /^(obrigad[oa]|muito obrigad[oa]|brigad[oa])/.test(mensagemLower.trim())) {
            inteligencias.sair = true;
        }

        console.log(`🎯 Intenções detectadas:`, inteligencias);
        return inteligencias;
    }

    gerarRespostaContextual(inteligencias, contatos, journeyStage = "descoberta") {
        let resposta = '';
        const excitementWord = journeyAnalyzer.getRandomSynonym('empolgação');

        // 🎯 Resposta baseada nas intenções detectadas
        if (inteligencias.contatoDireto) {
            if (contatos.whatsapp && contatos.whatsapp.length > 0) {
                resposta += `📞 **${excitementWord.toUpperCase()}!** Você pode falar diretamente conosco:\n\n`;
                resposta += `💬 **WhatsApp:** ${contatos.whatsapp.slice(0, 2).join(' ou ')}\n`;

                if (contatos.telefone && contatos.telefone.length > 0) {
                    resposta += `📞 **Telefone:** ${contatos.telefone.slice(0, 2).join(' ou ')}\n`;
                }
                resposta += `\nEstamos disponíveis para tirar todas suas dúvidas!\n\n`;
            } else if (contatos.telefone && contatos.telefone.length > 0) {
                resposta += `📞 **${excitementWord.toUpperCase()}!** Nosso telefone para contato: ${contatos.telefone.slice(0, 2).join(' ou ')}\n\n`;
            }
        }

        if (inteligencias.linkSite) {
            if (contatos.site && contatos.site.length > 0) {
                resposta += `🌐 **Site oficial:** ${contatos.site[0]}\n\n`;
            }
        }

        if (inteligencias.detalhesBonus) {
            resposta += `🎁 **BÔNUS EXCLUSIVOS INCLUÍDOS:**\n\n`;
            resposta += `• 🚀 Automatização completa do atendimento\n`;
            resposta += `• 📝 Templates de mensagens profissionais\n`;
            resposta += `• 🛠️ Suporte técnico especializado\n`;
            resposta += `• 🔄 Atualizações gratuitas por 1 ano\n`;
            resposta += `• 📚 Materiais complementares exclusivos\n\n`;
            resposta += `Tudo isso para você ter os melhores resultados! 🎯\n\n`;
        } else if (inteligencias.bonus) {
            resposta += `🎁 **SIM!** Temos bônus incríveis incluídos. `;
            resposta += `Gostaria que eu detalhe cada um dos bônus disponíveis?\n\n`;
        }

        if (inteligencias.experiencia) {
            resposta += `🌟 **PERFEITO PARA INICIANTES!**\n\n`;
            resposta += `Não é necessário nenhuma experiência prévia! `;
            resposta += `Nossa plataforma foi desenvolvida para ser intuitiva e fácil de usar, `;
            resposta += `com tutoriais passo a passo e suporte completo.\n\n`;
        }

        if (inteligencias.suporte) {
            resposta += `🛟 **SUPORTE ESPECIALIZADO**\n\n`;
            resposta += `Nossa equipe de suporte está pronta para ajudar você! `;

            if (contatos.email && contatos.email.length > 0) {
                resposta += `\n📧 **Email:** ${contatos.email.slice(0, 2).join(' ou ')}`;
            }

            if (contatos.whatsapp && contatos.whatsapp.length > 0) {
                resposta += `\n💬 **WhatsApp:** ${contatos.whatsapp.slice(0, 2).join(' ou ')}`;
            }

            resposta += `\n\nRespondemos rapidamente para resolver qualquer dúvida ou problema!\n\n`;
        }

        // Se nenhuma intenção específica foi detectada, usar resposta padrão baseada na jornada
        if (!resposta) {
            switch (journeyStage) {
                case "negociacao":
                    resposta = "💰 Interessado em conhecer nossos valores e condições de pagamento? Posso ajudar com todas as informações!";
                    break;
                case "fidelizacao":
                    resposta = "🛟 Precisa de suporte ou tem alguma dúvida específica? Estou aqui para ajudar!";
                    break;
                default:
                    resposta = "🎯 Obrigado pelo seu interesse! Como posso ajudar você hoje?";
            }
        }

        return resposta || "🎯 Obrigado pelo seu interesse! Como posso ajudar você hoje?";
    }
}

// Inicializar sistema de captura de intenções
const sistemaInteligencias = new SistemaCapturaInteligencias();

// ===== SISTEMA APRIMORADO DE EXTRAÇÃO DE CONTATOS =====
class SistemaExtracaoContatosAprimorado {
    constructor() {
        console.log("📞 Sistema Aprimorado de Extração de Contatos Inicializado");
    }

    extrairContatosAprimorado($) {
        const contatos = {
            telefone: [],
            whatsapp: [],
            email: [],
            site: [],
            endereco: []
        };

        try {
            // Obter todo o texto da página
            const textoPagina = $('body').text();

            // 🎯 PADRÕES BRASILEIROS OTIMIZADOS PARA TELEFONES
            const padroesTelefone = [
                /(\+55\s?)?(\(?\d{2}\)?\s?)?\d{4,5}[-.\s]?\d{4}/g,
                /(\+55\s?)?(\(?\d{2}\)?\s?)?\d{5}[-.\s]?\d{4}/g,
                /(\(\d{2}\)\s?\d{4,5}-\d{4})/g,
                /(\d{2})\s?\d{4,5}-\d{4}/g
            ];

            // 🎯 DETECÇÃO INTELIGENTE DE WHATSAPP vs TELEFONE COMUM
            const whatsappKeywords = ['whatsapp', 'wa.me', 'wa.me', 'whats-app', 'whatsapp', 'zap', 'direct whatsapp'];

            // Procurar números na página
            padroesTelefone.forEach(padrao => {
                const matches = textoPagina.match(padrao);
                if (matches) {
                    matches.forEach(match => {
                        const numeroLimpo = match.replace(/\D/g, '');

                        // Validar se é um número brasileiro válido
                        if (numeroLimpo.length >= 10 && numeroLimpo.length <= 13) {
                            const contexto = textoPagina.substring(
                                Math.max(0, textoPagina.indexOf(match) - 50),
                                Math.min(textoPagina.length, textoPagina.indexOf(match) + 50)
                            ).toLowerCase();

                            const isWhatsApp = whatsappKeywords.some(keyword =>
                                contexto.includes(keyword)
                            );

                            const numeroFormatado = this.formatarNumeroBrasileiro(numeroLimpo);

                            if (isWhatsApp) {
                                if (!contatos.whatsapp.includes(numeroFormatado)) {
                                    contatos.whatsapp.push(numeroFormatado);
                                    console.log(`📞 WhatsApp detectado: ${numeroFormatado}`);
                                }
                            } else {
                                if (!contatos.telefone.includes(numeroFormatado)) {
                                    contatos.telefone.push(numeroFormatado);
                                    console.log(`📞 Telefone detectado: ${numeroFormatado}`);
                                }
                            }
                        }
                    });
                }
            });

            // 🎯 EXTRAÇÃO DE EMAILS DE MÚLTIPLAS FONTES
            const emailRegex = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g;
            const emails = textoPagina.match(emailRegex);
            if (emails) {
                contatos.email = [...new Set(emails)]; // Remove duplicatas
                console.log(`📧 Emails detectados: ${contatos.email.length}`);
            }

            // 🎯 EXTRAÇÃO DE SITES
            const siteRegex = /(https?:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})|(www\.[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g;
            const sites = textoPagina.match(siteRegex);
            if (sites) {
                contatos.site = [...new Set(sites.slice(0, 3))]; // Limita a 3 sites únicos
                console.log(`🌐 Sites detectados: ${contatos.site.length}`);
            }

            // 🎯 BUSCA EM ELEMENTOS ESPECÍFICOS PARA CONTATOS
            const seletoresContato = [
                '[class*="contact"]',
                '[class*="contato"]',
                '[class*="phone"]',
                '[class*="telefone"]',
                '[class*="email"]',
                '[class*="whatsapp"]',
                '[class*="endereço"]',
                '[class*="endereco"]',
                '.footer',
                'footer',
                '.contato',
                '.contact',
                '.telefone',
                '.email'
            ];

            seletoresContato.forEach(seletor => {
                $(seletor).each((i, elem) => {
                    const texto = $(elem).text();
                    this.processarTextoContato(texto, contatos);
                });
            });

            // 🎯 BUSCA EM LINKS
            $('a[href]').each((i, elem) => {
                const href = $(elem).attr('href') || '';
                const texto = $(elem).text();

                // Detectar links de WhatsApp
                if (href.includes('wa.me') || href.includes('whatsapp') || href.includes('api.whatsapp')) {
                    const numeroMatch = href.match(/\d{10,13}/);
                    if (numeroMatch) {
                        const numeroFormatado = this.formatarNumeroBrasileiro(numeroMatch[0]);
                        if (!contatos.whatsapp.includes(numeroFormatado)) {
                            contatos.whatsapp.push(numeroFormatado);
                        }
                    }
                }

                // Detectar links de telefone
                if (href.startsWith('tel:')) {
                    const numero = href.replace('tel:', '').replace(/\D/g, '');
                    if (numero.length >= 10) {
                        const numeroFormatado = this.formatarNumeroBrasileiro(numero);
                        if (!contatos.telefone.includes(numeroFormatado)) {
                            contatos.telefone.push(numeroFormatado);
                        }
                    }
                }

                // Detectar links de email
                if (href.startsWith('mailto:')) {
                    const email = href.replace('mailto:', '');
                    if (email && !contatos.email.includes(email)) {
                        contatos.email.push(email);
                    }
                }
            });

            console.log(`📊 Resumo de contatos extraídos:`, {
                telefones: contatos.telefone.length,
                whatsapp: contatos.whatsapp.length,
                emails: contatos.email.length,
                sites: contatos.site.length
            });

        } catch (error) {
            console.error('❌ Erro na extração aprimorada de contatos:', error);
        }

        return contatos;
    }

    processarTextoContato(texto, contatos) {
        if (!texto) return;

        // Telefones
        const telefoneRegex = /(\+55\s?)?(\(?\d{2}\)?\s?)?\d{4,5}[-.\s]?\d{4}/g;
        const telefones = texto.match(telefoneRegex);
        if (telefones) {
            telefones.forEach(tel => {
                const numeroLimpo = tel.replace(/\D/g, '');
                if (numeroLimpo.length >= 10) {
                    const numeroFormatado = this.formatarNumeroBrasileiro(numeroLimpo);

                    // Detectar WhatsApp pelo contexto
                    if (texto.toLowerCase().includes('whatsapp') && !contatos.whatsapp.includes(numeroFormatado)) {
                        contatos.whatsapp.push(numeroFormatado);
                    } else if (!contatos.telefone.includes(numeroFormatado)) {
                        contatos.telefone.push(numeroFormatado);
                    }
                }
            });
        }

        // Emails
        const emailRegex = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,}\b/g;
        const emails = texto.match(emailRegex);
        if (emails) {
            emails.forEach(email => {
                if (!contatos.email.includes(email)) {
                    contatos.email.push(email);
                }
            });
        }
    }

    formatarNumeroBrasileiro(numero) {
        // Remove tudo que não é dígito
        const apenasDigitos = numero.replace(/\D/g, '');

        // Se começar com 55 (código do Brasil), mantém
        if (apenasDigitos.startsWith('55')) {
            if (apenasDigitos.length === 13) { // +55 11 99999-9999
                return `+${apenasDigitos}`;
            } else if (apenasDigitos.length === 12) { // 55 11 99999-9999
                return `+${apenasDigitos}`;
            } else if (apenasDigitos.length === 11) { // 11 99999-9999
                return `+55${apenasDigitos}`;
            }
        }

        // Para números sem código do país
        if (apenasDigitos.length === 11) { // 11 99999-9999
            return `+55${apenasDigitos}`;
        } else if (apenasDigitos.length === 10) { // 11 9999-9999
            return `+55${apenasDigitos}`;
        }

        // Retorna o número original se não conseguir formatar
        return numero;
    }
}

// Inicializar sistema aprimorado de extração de contatos
const sistemaContatosAprimorado = new SistemaExtracaoContatosAprimorado();

// ===== SISTEMA DE SUPERINTELIGÊNCIA EMOCIONAL =====
class SuperInteligenciaEmocional {
    constructor() {
        console.log("🧠 Sistema de SuperInteligência Emocional Inicializado");

        // Mapeamento de emoções e sentimentos
        this.emociones = {
            positivas: [
                'feliz', 'alegre', 'contente', 'satisfeito', 'entusiasmado', 'animado',
                'gratidão', 'grato', 'obrigado', 'agradecido', 'satisfeito', 'perfeito',
                'excelente', 'ótimo', 'maravilhoso', 'incrível', 'fantástico', 'show'
            ],
            negativas: [
                'triste', 'chateado', 'frustrado', 'irritado', 'nervoso', 'ansioso',
                'preocupado', 'desapontado', 'decepcionado', 'bravo', 'raiva', 'ódio',
                'péssimo', 'horrível', 'terrível', 'lento', 'difícil', 'complicado'
            ],
            urgentes: [
                'urgente', 'urgência', 'imediatamente', 'agora', 'rápido', 'pressa',
                'importante', 'crucial', 'emergência', 'prioridade', 'hoje', 'já'
            ],
            duvidas: [
                'dúvida', 'duvida', 'pergunta', 'perguntar', 'como funciona', 'o que é',
                'explicar', 'entender', 'compreender', 'não sei', 'não entendi'
            ]
        };

        // Personalidades adaptativas
        this.personalidades = {
            consultivo: {
                tom: "profissional e acolhedor",
                empatia: "moderada",
                estilo: "focado em soluções",
                saudacao: "Como posso ajudá-lo hoje?",
                despedida: "Estou aqui para o que precisar!"
            },
            empatico: {
                tom: "acolhedor e compreensivo",
                empatia: "alta",
                estilo: "focado em emocional",
                saudacao: "Oi! Como você está?",
                despedida: "Fico feliz em poder ajudar!"
            },
            tecnico: {
                tom: "detalhista e preciso",
                empatia: "baixa",
                estilo: "focado em informações",
                saudacao: "Vamos analisar sua situação",
                despedida: "Precisa de mais detalhes?"
            },
            motivacional: {
                tom: "entusiasmado e energético",
                empatia: "alta",
                estilo: "focado em resultados",
                saudacao: "Vamos juntos nessa!",
                despedida: "Você consegue! 💪"
            }
        };

        // Sistema de agendamento
        this.horariosDisponiveis = [
            "Segunda 09:00", "Segunda 14:00", "Segunda 16:00",
            "Terça 10:00", "Terça 15:00", "Terça 17:00",
            "Quarta 09:30", "Quarta 14:30", "Quarta 16:30",
            "Quinta 11:00", "Quinta 15:30", "Quinta 17:30",
            "Sexta 10:30", "Sexta 14:00", "Sexta 16:00"
        ];
    }

    analisarEmocao(mensagem) {
        // ===== V8.0: ENHANCED SENTIMENT COM FEATURE FLAG =====
        if (featureFlags && featureFlags.isEnabled('FEATURE_ENHANCED_SENTIMENT')) {
            try {
                if (enhancedSentiment && enhancedSentiment.enabled) {
                    const enhanced = enhancedSentiment.analyze(mensagem);
                    // Usar resultado aprimorado se confiança > 0.5
                    if (enhanced.confianca > 0.5) {
                        console.log(`🎭 [V8.0] Análise Emocional Aprimorada: ${enhanced.emocao} (confiança: ${enhanced.confianca}) ${enhanced.urgencia ? '🚨 URGENTE' : ''}`);
                        return {
                            emocao: enhanced.emocao,
                            intensidade: enhanced.intensidade,
                            urgencia: enhanced.urgencia,
                            // Dados extras do V8.0
                            intencoes: enhanced.intencoes,
                            scores: enhanced.scores,
                            confianca: enhanced.confianca,
                            v8Enhanced: true
                        };
                    }
                    // Se confiança baixa, continua para análise básica
                    console.log(`🎭 [V8.0] Confiança baixa (${enhanced.confianca}), usando análise básica`);
                }
            } catch (err) {
                console.warn('⚠️ [V8.0] Erro no enhanced sentiment, usando fallback:', err.message);
            }
        }

        // ===== FALLBACK: ANÁLISE V7.0 ORIGINAL =====
        const mensagemLower = mensagem.toLowerCase();
        let emocao = "neutro";
        let intensidade = 1;
        let urgencia = false;

        // Análise de emoções positivas
        const positivas = this.emociones.positivas.filter(palavra =>
            mensagemLower.includes(palavra)
        ).length;

        // Análise de emoções negativas
        const negativas = this.emociones.negativas.filter(palavra =>
            mensagemLower.includes(palavra)
        ).length;

        // Detecção de urgência
        urgencia = this.emociones.urgentes.some(palavra =>
            mensagemLower.includes(palavra)
        );

        // Determinar emoção predominante
        if (positivas > negativas && positivas > 0) {
            emocao = "positivo";
            intensidade = Math.min(3, positivas);
        } else if (negativas > positivas && negativas > 0) {
            emocao = "negativo";
            intensidade = Math.min(3, negativas);
        }

        // Ajustar intensidade baseado em urgência
        if (urgencia) {
            intensidade += 1;
        }

        console.log(`🎭 Análise Emocional: ${emocao} (intensidade: ${intensidade}) ${urgencia ? '🚨 URGENTE' : ''}`);

        return { emocao, intensidade, urgencia };
    }

    selecionarPersonalidade(emocao, intensidade, jornada) {
        let personalidade = "consultivo";

        if (emocao === "negativo" && intensidade >= 2) {
            personalidade = "empatico";
        } else if (jornada === "negociacao" && emocao === "positivo") {
            personalidade = "motivacional";
        } else if (jornada === "descoberta" && emocao === "neutro") {
            personalidade = "tecnico";
        } else if (emocao === "positivo" && intensidade >= 2) {
            personalidade = "motivacional";
        }

        console.log(`🎨 Personalidade selecionada: ${personalidade}`);
        return this.personalidades[personalidade];
    }

    gerarRespostaEmpatica(mensagem, emocao, personalidade, contatos) {
        let respostaBase = "";
        const excitementWord = journeyAnalyzer.getRandomSynonym('empolgação');

        // Respostas baseadas na emoção detectada
        switch (emocao.emocao) {
            case "positivo":
                if (emocao.intensidade >= 2) {
                    respostaBase = `🎉 **Que ${excitementWord} ver seu entusiasmo!** `;
                } else {
                    respostaBase = `😊 **Fico feliz em saber!** `;
                }
                break;
            case "negativo":
                if (emocao.intensidade >= 2) {
                    respostaBase = `🤗 **Entendo sua frustração e estou aqui para ajudar.** `;
                } else {
                    respostaBase = `👂 **Compreendo sua preocupação.** `;
                }
                break;
            default:
                respostaBase = `💭 **Ótima pergunta!** `;
        }

        // Adicionar urgencia se detectada
        if (emocao.urgencia) {
            respostaBase = `🚨 **Prioridade máxima!** ` + respostaBase;
        }

        // Adaptar tom baseado na personalidade
        switch (personalidade.tom) {
            case "acolhedor e compreensivo":
                respostaBase += "Vamos resolver isso juntos, passo a passo. ";
                break;
            case "entusiasmado e energético":
                respostaBase += "Você está no caminho certo! ";
                break;
            case "detalhista e preciso":
                respostaBase += "Deixe-me explicar detalhadamente. ";
                break;
            default:
                respostaBase += "Aqui estão as informações que você precisa: ";
        }

        return respostaBase;
    }

    // ===== SISTEMA DE AGENDAMENTO INTELIGENTE =====
    // SAFE PATCH - KB-SCHED-001: Refinado para evitar falsos positivos
    // Antes: palavras soltas como 'whatsapp', 'telefone', 'falar' disparavam agendamento
    // Agora: exige frases explícitas de intenção de agendamento
    detectarAgendamento(mensagem) {
        const mensagemLower = mensagem.toLowerCase();

        // Frases explícitas de intenção de agendamento (exigem contexto claro)
        const frasesAgendamento = [
            'quero agendar', 'quero marcar', 'gostaria de agendar', 'gostaria de marcar',
            'agendar reunião', 'agendar reuniao', 'marcar reunião', 'marcar reuniao',
            'agendar consulta', 'marcar consulta', 'agendar horário', 'agendar horario',
            'marcar horário', 'marcar horario', 'agendar uma', 'marcar uma',
            'posso agendar', 'como agendar', 'como marcar', 'agendar call',
            'marcar call', 'agendar video', 'agendar vídeo',
            'escolher horário', 'escolher horario', 'ver horários', 'ver horarios',
            'disponibilidade de horário', 'disponibilidade de horario'
        ];

        const isAgendamento = frasesAgendamento.some(frase =>
            mensagemLower.includes(frase)
        );

        if (isAgendamento) {
            console.log("📅 [KB-SCHED-001] Solicitação EXPLÍCITA de agendamento detectada");
            return this.gerarOpcoesAgendamento();
        }

        return null;
    }

    gerarOpcoesAgendamento() {
        // SAFE PATCH - SCHED-009: Marcador para calendário visual no chat
        let resposta = `**📅 AGENDAMENTO DISPONÍVEL**\n\n`;
        resposta += `Escolha um dia e horário no calendário abaixo:\n\n`;
        resposta += `[CALENDAR_WIDGET]`;
        return resposta;
    }

    // SAFE PATCH - KB-SCHED-002: Corrigido para não interpretar qualquer número como horário
    // Antes: "R$ 30" → contém "3" → match no horário i=2 → agendamento falso
    // Agora: exige que a mensagem seja EXATAMENTE um número (seleção de menu) ou contenha nome completo do horário
    processarAgendamento(mensagem) {
        const mensagemLower = mensagem.toLowerCase().trim();

        // Detectar seleção de horário
        for (let i = 0; i < this.horariosDisponiveis.length; i++) {
            const numero = (i + 1).toString();
            const horarioTexto = this.horariosDisponiveis[i].toLowerCase();

            // Match por número: a mensagem INTEIRA deve ser apenas o número (ex: "3" e nada mais)
            const isExactNumber = mensagemLower === numero;

            // Match por texto: a mensagem deve conter o horário COMPLETO (ex: "segunda 14:00")
            const isExactSchedule = mensagemLower.includes(horarioTexto);

            if (isExactNumber || isExactSchedule) {
                const horarioSelecionado = this.horariosDisponiveis[i];
                const mensagemConfirmacao = `✅ **AGENDAMENTO CONFIRMADO!**\n\n` +
                    `📅 **Horário:** ${horarioSelecionado}\n` +
                    `🎯 **Próximo passo:** Nossa equipe entrará em contato para confirmar.\n` +
                    `📞 **Contato direto:** Veja nossos canais acima! ⬆️`;

                console.log(`📅 [KB-SCHED-002] Agendamento confirmado: ${horarioSelecionado} (match: ${isExactNumber ? 'número exato' : 'texto do horário'})`);

                // Retornar objeto estruturado para persistência
                return {
                    confirmed: true,
                    datetime: horarioSelecionado,
                    message: mensagemConfirmacao
                };
            }
        }

        return null;
    }
}

// Inicializar SuperInteligência
const superInteligencia = new SuperInteligenciaEmocional();

// ===== HELPER DE ESCAPE CONTEXTUAL (Grupo 1 XSS) =====
function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function serializeJsonForScript(data) {
    return JSON.stringify(data || {})
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

function sanitizeSafeHttpUrl(rawUrl, options = {}) {
    if (typeof rawUrl !== 'string') return '';
    const trimmed = rawUrl.trim();
    if (!trimmed) return '';
    // Rejeitar caracteres de controle, whitespace, aspas, colchetes angulares, crase e barra invertida
    if (/[\u0000-\u001F\u007F\s<>"'`\\]/.test(trimmed)) return '';
    // Rejeitar protocol-relative (//dominio.com)
    if (trimmed.startsWith('//')) return '';
    // Caminho relativo local estrito para assets de imagem estáticos (quando habilitado)
    if (options.allowRelativeStatic && trimmed.startsWith('/')) {
        if (trimmed.includes('..')) return '';
        return /^\/(?:public\/)?[a-zA-Z0-9_\-\/]+\.(?:png|jpe?g|webp|gif|svg|ico)$/i.test(trimmed)
            ? trimmed
            : '';
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
        if (!parsed.hostname) return '';
        return parsed.href;
    } catch (_) {
        return '';
    }
}

function sanitizeHexColor(rawColor, fallback) {
    if (typeof rawColor !== 'string') return fallback;
    const trimmed = rawColor.trim();
    return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(trimmed) ? trimmed : fallback;
}

// ===== SISTEMA DE BOTÕES FIXOS NO TOPO =====
function gerarBotoesFixos(contatos, robotName) {
    const safeHtmlRobotName = escapeHtml(robotName || 'Assistente IA');
    let botoesHTML = `
    <div class="lm-botoes-fixos" style="
        position: sticky;
        top: 0;
        background: white;
        padding: 15px;
        border-bottom: 2px solid #3b82f6;
        z-index: 1000;
        display: flex;
        gap: 10px;
        flex-wrap: wrap;
        justify-content: center;
        box-shadow: 0 2px 10px rgba(0,0,0,0.1);
    ">
        <div style="font-weight: bold; color: #1e40af; width: 100%; text-align: center; margin-bottom: 10px;">
            📞 Fale com ${safeHtmlRobotName}
        </div>
    `;

    // Botão de WhatsApp
    if (contatos.whatsapp && contatos.whatsapp.length > 0) {
        const whatsappNum = contatos.whatsapp[0].replace(/\D/g, '');
        botoesHTML += `
        <a href="https://wa.me/${whatsappNum}" target="_blank" style="
            background: #25D366;
            color: white;
            padding: 12px 20px;
            border-radius: 25px;
            text-decoration: none;
            font-weight: 600;
            display: flex;
            align-items: center;
            gap: 8px;
            transition: all 0.3s;
            box-shadow: 0 2px 8px rgba(37, 211, 102, 0.3);
        " onmouseover="this.style.transform='translateY(-2px)';this.style.boxShadow='0 4px 12px rgba(37, 211, 102, 0.4)';"
           onmouseout="this.style.transform='translateY(0)';this.style.boxShadow='0 2px 8px rgba(37, 211, 102, 0.3)';">
            <i class="fab fa-whatsapp"></i> WhatsApp
        </a>`;
    }

    // Botão de Telefone
    if (contatos.telefone && contatos.telefone.length > 0) {
        const telefoneNum = contatos.telefone[0].replace(/\D/g, '');
        botoesHTML += `
        <a href="tel:${telefoneNum}" style="
            background: #3b82f6;
            color: white;
            padding: 12px 20px;
            border-radius: 25px;
            text-decoration: none;
            font-weight: 600;
            display: flex;
            align-items: center;
            gap: 8px;
            transition: all 0.3s;
            box-shadow: 0 2px 8px rgba(59, 130, 246, 0.3);
        " onmouseover="this.style.transform='translateY(-2px)';this.style.boxShadow='0 4px 12px rgba(59, 130, 246, 0.4)';"
           onmouseout="this.style.transform='translateY(0)';this.style.boxShadow='0 2px 8px rgba(59, 130, 246, 0.3)';">
            <i class="fas fa-phone"></i> Ligar
        </a>`;
    }

    // Botão de Agendamento
    botoesHTML += `
    <button onclick="iniciarAgendamento()" style="
        background: linear-gradient(135deg, #8B5CF6 0%, #7C3AED 100%);
        color: white;
        padding: 12px 20px;
        border-radius: 25px;
        border: none;
        font-weight: 600;
        display: flex;
        align-items: center;
        gap: 8px;
        cursor: pointer;
        transition: all 0.3s;
        box-shadow: 0 2px 8px rgba(139, 92, 246, 0.3);
    " onmouseover="this.style.transform='translateY(-2px)';this.style.boxShadow='0 4px 12px rgba(139, 92, 246, 0.4)';"
       onmouseout="this.style.transform='translateY(0)';this.style.boxShadow='0 2px 8px rgba(139, 92, 246, 0.3)';">
        <i class="fas fa-calendar-check"></i> Agendar
    </button>`;

    // Botão de Site
    if (contatos.site && contatos.site.length > 0) {
        const rawSiteUrl = String(contatos.site[0] || '').trim();
        const safeSiteUrl = rawSiteUrl ? sanitizeSafeHttpUrl(rawSiteUrl) : '';
        if (!rawSiteUrl || safeSiteUrl) {
            botoesHTML += `
        <a href="${escapeHtml(safeSiteUrl)}" target="_blank" rel="noopener noreferrer" style="
            background: #10B981;
            color: white;
            padding: 12px 20px;
            border-radius: 25px;
            text-decoration: none;
            font-weight: 600;
            display: flex;
            align-items: center;
            gap: 8px;
            transition: all 0.3s;
            box-shadow: 0 2px 8px rgba(16, 185, 129, 0.3);
        " onmouseover="this.style.transform='translateY(-2px)';this.style.boxShadow='0 4px 12px rgba(16, 185, 129, 0.4)';"
           onmouseout="this.style.transform='translateY(0)';this.style.boxShadow='0 2px 8px rgba(16, 185, 129, 0.3)';">
            <i class="fas fa-globe"></i> Site
        </a>`;
        }
    }

    botoesHTML += `</div>`;

    return botoesHTML;
}

// ===== Enhanced Logger =====
const logger = winston.createLogger({
    level: process.env.LOG_LEVEL || "info",
    format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.errors({ stack: true }),
        winston.format.json()
    ),
    transports: [
        new winston.transports.Console({
            format: winston.format.combine(
                winston.format.colorize(),
                winston.format.simple()
            )
        })
    ]
});

// ===== SISTEMA APRIMORADO DE DETECÇÃO DE BÔNUS =====
class SistemaExtracaoApurado {
    constructor() {
        this.termosBonus = [
            'bônus', 'bonus', 'brinde', 'presente', 'extra', 'grátis', 'gratis',
            'incluído', 'incluido', 'adicional', 'oferta', 'promocional',
            'regalo', 'complemento', 'vantagem', 'benefício', 'beneficio',
            'exclusivo', 'limitado', 'especial', 'oferta especial'
        ];
    }

    async extrairDadosCompletos(url, options = {}) {
        try {
            const syntaxCheck = validatePublicHttpUrlSyntax(url);
            if (!syntaxCheck.valid) {
                return {
                    erro: syntaxCheck.error || 'URL bloqueada por política de segurança',
                    blocked: true,
                    code: syntaxCheck.code || 'SSRF_BLOCKED'
                };
            }

            const safeUrl = syntaxCheck.normalizedUrl;
            const fetchOpts = {
                timeout: options.timeout || 30000,
                maxRedirects: Number.isInteger(options.maxRedirects) ? options.maxRedirects : 5,
                maxBytes: options.maxBytes || (5 * 1024 * 1024),
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
                }
            };
            if (options.dnsLookup) fetchOpts.dnsLookup = options.dnsLookup;
            if (options.httpModule) fetchOpts.httpModule = options.httpModule;
            if (options.httpsModule) fetchOpts.httpsModule = options.httpsModule;

            const fetchFn = options.safeFetchPublicUrl || safeFetchPublicUrl;
            const safeConnLogUrl = (typeof formatSafeLogUrl === 'function')
                ? formatSafeLogUrl(safeUrl)
                : (typeof sanitizeLogUrl === 'function' ? sanitizeLogUrl(safeUrl) : '[url-redacted]');
            console.log('🌐 [EXTRACAO APRIMORADA] Conectando à:', safeConnLogUrl);
            const fetchResult = await fetchFn(safeUrl, fetchOpts);

            if (!fetchResult || !fetchResult.ok) {
                return {
                    erro: (fetchResult && fetchResult.error) || 'Falha na extração da página',
                    blocked: Boolean(fetchResult && fetchResult.blocked),
                    aborted: Boolean(fetchResult && fetchResult.abortFallbacks),
                    code: (fetchResult && fetchResult.code) || 'EXTRACTION_FAILED'
                };
            }

            const data = typeof fetchResult.data === 'string' ? fetchResult.data : '';
            const $ = cheerio.load(data);
            const dadosExtraidos = {
                url: fetchResult.finalUrl || safeUrl,
                titulo: this.limparTexto($('title').text()),
                descricao: this.limparTexto($('meta[name="description"]').attr('content')),
                textos: this.extrairTextosRelevantes($),
                bonus: this.buscarInformacoesBonus($),
                preco: this.extrairPrecos($),
                garantia: this.extrairGarantia($),
                secoesEspeciais: this.extrairSecoesEspeciais($),
                metadados: this.extrairMetadados($),
                // 🎯 MELHORIA: Usar sistema aprimorado de extração de contatos
                contatos: sistemaContatosAprimorado.extrairContatosAprimorado($)
            };

            console.log(`✅ [EXTRACAO] Concluída: ${dadosExtraidos.bonus.length} bônus encontrados`);
            return dadosExtraidos;
        } catch (error) {
            if (error && error.blocked) {
                return {
                    erro: error.publicMessage || 'URL bloqueada por política de segurança',
                    blocked: true,
                    code: error.code || 'SSRF_BLOCKED'
                };
            }
            console.error('❌ [EXTRACAO] Erro:', error.message);
            return {
                erro: 'Falha na extração: ' + sanitizeNetworkErrorMessage(error, 'Erro ao extrair página'),
                aborted: true,
                code: (error && error.code) || 'EXTRACTION_FAILED'
            };
        }
    }

    // 🎯 FUNÇÃO MANTIDA PARA COMPATIBILIDADE
    extrairContatos($) {
        return sistemaContatosAprimorado.extrairContatosAprimorado($);
    }

    extrairTextosRelevantes($) {
        const textos = [];
        const seletores = [
            'h1, h2, h3, h4',
            '.card, .benefit, .feature',
            '[class*="bonus"], [class*="bônus"]',
            '[class*="offer"], [class*="oferta"]',
            '.pricing, .price, .valor',
            '.guarantee, .garantia',
            'section, .section, .container',
            'p, span, div'
        ].join(', ');

        $(seletores).each((i, elem) => {
            const texto = this.limparTexto($(elem).text());
            if (texto && texto.length > 5 && texto.length < 500) {
                textos.push(texto);
            }
        });

        return [...new Set(textos)];
    }

    buscarInformacoesBonus($) {
        const bonusEncontrados = [];
        const elementosAlvo = [
            '[class*="bonus"]', '[class*="bônus"]', '[class*="gift"]',
            '[class*="presente"]', '[class*="extra"]', '.offer, .oferta',
            '.special, .especial', '.bonus-item', '.bonus-section'
        ];

        elementosAlvo.forEach(seletor => {
            $(seletor).each((i, elem) => {
                const texto = this.limparTexto($(elem).text());
                if (texto && this.contemTermoBonus(texto)) {
                    bonusEncontrados.push({
                        elemento: seletor,
                        conteudo: texto,
                        contexto: this.obterContexto($, elem),
                        tipo: 'busca_especifica'
                    });
                }
            });
        });

        // Busca geral como fallback
        $('body *').each((i, elem) => {
            const texto = this.limparTexto($(elem).text());
            if (texto && this.contemTermoBonus(texto) && texto.length < 500) {
                const jaExiste = bonusEncontrados.some(b => b.conteudo === texto);
                if (!jaExiste) {
                    bonusEncontrados.push({
                        elemento: elem.name || 'elemento',
                        conteudo: texto,
                        contexto: { tipo: 'busca_geral' },
                        tipo: 'busca_geral'
                    });
                }
            }
        });

        return bonusEncontrados;
    }

    contemTermoBonus(texto) {
        if (!texto) return false;
        const textoLower = texto.toLowerCase();
        return this.termosBonus.some(termo => textoLower.includes(termo));
    }

    obterContexto($, elemento) {
        const $elemento = $(elemento);
        const pai = $elemento.parent();
        return {
            elementoPai: pai.prop('tagName') || 'div',
            classePai: pai.attr('class') || '',
            irmaos: pai.children().length
        };
    }

    extrairPrecos($) {
        const precos = [];
        const seletoresPreco = [
            '[class*="price"]', '[class*="preco"]', '[class*="valor"]',
            '.pricing, .cost, .money', '.currency'
        ];

        seletoresPreco.forEach(seletor => {
            $(seletor).each((i, elem) => {
                const texto = this.limparTexto($(elem).text());
                if (texto && /R\$\s?\d+[.,]\d+|\d+[.,]\d+\s?reais/i.test(texto)) {
                    precos.push(texto);
                }
            });
        });

        return precos;
    }

    extrairGarantia($) {
        const garantias = [];
        const seletoresGarantia = [
            '[class*="garantia"]', '[class*="guarantee"]', '[class*="warranty"]',
            '.safe, .security, .refund'
        ];

        seletoresGarantia.forEach(seletor => {
            $(seletor).each((i, elem) => {
                const texto = this.limparTexto($(elem).text());
                if (texto && /garantia|devolução|reembolso|segurança/i.test(texto)) {
                    garantias.push(texto);
                }
            });
        });

        return garantias;
    }

    extrairSecoesEspeciais($) {
        const secoes = [];
        const secoesAlvo = [
            'section', 'div[class*="section"]', 'div[class*="container"]',
            '.offer-section', '.bonus-area', '.special-offer'
        ];

        secoesAlvo.forEach(seletor => {
            $(seletor).each((i, elem) => {
                const $elem = $(elem);
                const texto = this.limparTexto($elem.text());

                if (texto.length > 50 && texto.length < 1000) {
                    const termosRelevantes = this.termosBonus.concat([
                        'oferta', 'promoção', 'limitado', 'exclusivo', 'especial'
                    ]);

                    const ehRelevante = termosRelevantes.some(termo =>
                        texto.toLowerCase().includes(termo)
                    );

                    if (ehRelevante) {
                        secoes.push({
                            tipo: seletor,
                            conteudo: texto.substring(0, 300),
                            tamanho: texto.length
                        });
                    }
                }
            });
        });

        return secoes;
    }

    extrairMetadados($) {
        return {
            ogTitle: this.limparTexto($('meta[property="og:title"]').attr('content')),
            ogDescription: this.limparTexto($('meta[property="og:description"]').attr('content')),
            keywords: this.limparTexto($('meta[name="keywords"]').attr('content')),
            canonical: this.limparTexto($('link[rel="canonical"]').attr('href'))
        };
    }

    limparTexto(texto) {
        if (!texto) return '';
        return texto
            .replace(/\s+/g, ' ')
            .replace(/\n/g, ' ')
            .trim();
    }
}

class ValidacaoCruzada {
    constructor() {
        this.termosBonus = [
            'bônus', 'bonus', 'brinde', 'presente', 'extra', 'grátis', 'gratis',
            'incluído', 'incluido', 'adicional', 'oferta', 'promocional'
        ];
    }

    validarDadosCompletos(dadosExtraidos) {
        console.log('🔍 [VALIDAÇÃO] Iniciando validação cruzada...');

        const validacoes = {
            bonus: this.validarBonusCruzado(dadosExtraidos),
            preco: this.validarPrecos(dadosExtraidos),
            garantia: this.validarGarantia(dadosExtraidos),
            consistencia: this.validarConsistencia(dadosExtraidos)
        };

        const dadosValidados = this.aplicarCorrecoes(dadosExtraidos, validacoes);
        const pontuacaoConfianca = this.calcularPontuacaoConfianca(validacoes);

        console.log(`✅ [VALIDAÇÃO] Concluída: ${pontuacaoConfianca * 100}% de confiança`);

        return {
            dadosValidados,
            pontuacaoConfianca,
            problemasCriticos: this.identificarProblemasCriticos(validacoes)
        };
    }

    validarBonusCruzado(dados) {
        const fontes = {
            bonusDireto: dados.bonus || [],
            secoesEspeciais: this.buscarBonusEmSecoes(dados.secoesEspeciais || []),
            textosRelevantes: this.buscarBonusEmTextos(dados.textos || [])
        };

        const todosBonus = [
            ...fontes.bonusDireto,
            ...fontes.secoesEspeciais,
            ...fontes.textosRelevantes
        ];

        const bonusUnicos = this.removerDuplicatas(todosBonus);

        return {
            fontes,
            bonusUnificados: bonusUnicos,
            totalEncontrado: bonusUnicos.length,
            confiabilidade: this.calcularConfiabilidadeBonus(fontes, bonusUnicos)
        };
    }

    buscarBonusEmSecoes(secoes) {
        const bonusEncontrados = [];

        secoes.forEach(secao => {
            const texto = secao.conteudo.toLowerCase();
            const termosEncontrados = this.termosBonus.filter(termo =>
                texto.includes(termo)
            );

            if (termosEncontrados.length > 0) {
                bonusEncontrados.push({
                    elemento: `secao_${secao.tipo}`,
                    conteudo: secao.conteudo.substring(0, 200),
                    contexto: { tipo: 'secao_especial', termos: termosEncontrados }
                });
            }
        });

        return bonusEncontrados;
    }

    buscarBonusEmTextos(textos) {
        const bonusEncontrados = [];

        textos.forEach(texto => {
            if (this.contemTermoBonus(texto)) {
                bonusEncontrados.push({
                    elemento: 'texto_geral',
                    conteudo: texto,
                    contexto: { tipo: 'texto_relevante' }
                });
            }
        });

        return bonusEncontrados;
    }

    contemTermoBonus(texto) {
        if (!texto) return false;
        return this.termosBonus.some(termo =>
            texto.toLowerCase().includes(termo.toLowerCase())
        );
    }

    removerDuplicatas(bonusArray) {
        const seen = new Set();
        return bonusArray.filter(item => {
            const key = item.conteudo.toLowerCase().trim();
            if (seen.has(key)) {
                return false;
            }
            seen.add(key);
            return true;
        });
    }

    validarPrecos(dados) {
        const precosEncontrados = [...(dados.preco || [])];
        return {
            precos: precosEncontrados,
            total: precosEncontrados.length
        };
    }

    validarGarantia(dados) {
        const garantias = [...(dados.garantia || [])];
        return {
            garantias: garantias,
            total: garantias.length
        };
    }

    validarConsistencia(dados) {
        const inconsistencias = [];

        if (dados.bonus && dados.bonus.length > 0 &&
            (!dados.preco || dados.preco.length === 0)) {
            inconsistencias.push('Bônus encontrados mas preços não identificados');
        }

        return {
            consistente: inconsistencias.length === 0,
            inconsistencias,
            score: Math.max(0, 10 - inconsistencias.length) / 10
        };
    }

    calcularConfiabilidadeBonus(fontes, bonusUnicos) {
        const pesos = {
            bonusDireto: 1.0,
            secoesEspeciais: 0.8,
            textosRelevantes: 0.6
        };

        let score = 0;
        let totalPeso = 0;

        Object.keys(fontes).forEach(fonte => {
            if (fontes[fonte].length > 0) {
                score += pesos[fonte] * fontes[fonte].length;
                totalPeso += pesos[fonte];
            }
        });

        return totalPeso > 0 ? (score / totalPeso) / Math.max(1, bonusUnicos.length) : 0;
    }

    calcularPontuacaoConfianca(validacoes) {
        const pesos = {
            bonus: 0.4,
            preco: 0.2,
            garantia: 0.2,
            consistencia: 0.2
        };

        let pontuacao = 0;
        pontuacao += validacoes.bonus.confiabilidade * pesos.bonus;
        pontuacao += (validacoes.preco.total > 0 ? 1 : 0.5) * pesos.preco;
        pontuacao += (validacoes.garantia.total > 0 ? 1 : 0.3) * pesos.garantia;
        pontuacao += validacoes.consistencia.score * pesos.consistencia;

        return Math.min(1, pontuacao);
    }

    identificarProblemasCriticos(validacoes) {
        const problemas = [];
        if (validacoes.bonus.totalEncontrado === 0) {
            problemas.push('NENHUM bônus identificado após validação cruzada');
        }
        if (validacoes.preco.total === 0) {
            problemas.push('NENHUM preço identificado');
        }
        if (validacoes.consistencia.inconsistencias.length > 0) {
            problemas.push(...validacoes.consistencia.inconsistencias);
        }
        return problemas;
    }

    aplicarCorrecoes(dados, validacoes) {
        const dadosCorrigidos = { ...dados };
        if (validacoes.bonus.bonusUnificados.length > 0) {
            dadosCorrigidos.bonus = validacoes.bonus.bonusUnificados;
        }
        return dadosCorrigidos;
    }
}

// Instâncias globais dos sistemas
const sistemaExtracao = new SistemaExtracaoApurado();
const sistemaValidacao = new ValidacaoCruzada();

// ===== FIM DO SISTEMA APRIMORADO =====

// Trust proxy for accurate IP addresses
app.set("trust proxy", true);

// ===== Session Configuration =====
let sessionConfig = {
    secret: process.env.SESSION_SECRET || "fallback-secret-change-in-production",
    resave: false,
    saveUninitialized: false,
    cookie: {
        secure: process.env.NODE_ENV === 'production',
        maxAge: 24 * 60 * 60 * 1000,
        httpOnly: true,
        sameSite: 'lax'
    }
};

// Usa Redis se disponível, caso contrário mostra aviso
if (process.env.REDIS_URL) {
    const RedisStore = require("connect-redis").default;
    const redis = require("redis");

    const redisClient = redis.createClient({
        url: process.env.REDIS_URL
    });

    redisClient.connect().catch(console.error);

    sessionConfig.store = new RedisStore({
        client: redisClient,
        prefix: "linkmagico:"
    });

    console.log("✅ Redis configurado para sessões");
} else {
    console.warn("⚠️  Redis não configurado - usando MemoryStore (não recomendado para produção)");
}

app.use(session(sessionConfig));

// ===== Middleware =====
app.use(helmet({
    // SEC-03 FINAL: CSP report-only (monitora sem bloquear)
    // Enforcement requer testes em staging — mantido report-only por segurança
    contentSecurityPolicy: {
        reportOnly: true,
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", "https:", "http:"],
            styleSrc: ["'self'", "'unsafe-inline'", "https:", "http:"],
            imgSrc: ["'self'", "data:", "https:", "http:", "blob:"],
            connectSrc: ["'self'", "https:", "http:", "wss:"],
            fontSrc: ["'self'", "https:", "data:"],
            frameSrc: ["'self'", "https:", "http:"],
            objectSrc: ["'none'"],
            baseUri: ["'self'"]
        }
    },
    crossOriginEmbedderPolicy: false
}));

app.use(cors({
    origin: function (origin, callback) {
        // Permitir requests sem 'origin' (como mobile apps, curl ou same-origin/preview)
        if (!origin) return callback(null, true);
        // Permitir todas as origens (modo SaaS para widgets externos)
        return callback(null, true);
    },
    credentials: false,
    methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Requested-With", "X-API-Key"]
}));

app.use(express.json({
    limit: "10mb",
    verify: function(req, res, buf) {
        // Salvar raw body para verificação do webhook Stripe e Meta Cloud API
        if (req.url === '/api/stripe/webhook' || req.url.startsWith('/api/webhook/meta')) {
            req.rawBody = buf;
        }
    }
}));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));
app.use(bodyParser.json({ limit: "10mb" }));

morgan.token("url", (req) => redactSecretsFromUrl(req.originalUrl || req.url));
morgan.token("referrer", (req) => redactSecretsFromUrl(req.headers["referer"] || req.headers["referrer"]));
app.use(morgan("combined"));

// ===== API Key Validation Functions =====
// ===== API Key Validation Functions (Powered by ApiKeyManager) =====
async function validateApiKey(apiKey) {
    try {
        const manager = getApiKeyManager();
        const result = await manager.validateKey(apiKey);

        if (result.valid) {
            return {
                success: true,
                tenant: {
                    id: result.tenantId,
                    name: result.tenantName || `Tenant ${result.tenantId.substring(0, 8)}`,
                    plan: result.tenantPlan || 'basic',
                    status: result.tenantStatus,
                    apiKey: apiKey,
                    scopes: result.scopes,
                    allowedIps: result.allowedIps || [],
                    allowedDomains: result.allowedDomains || [],
                    keyId: result.keyId
                }
            };
        }
        // [FASE 2C.1] Propagar reasonCode e isInfraError
        return {
            success: false,
            error: result.reason || 'API Key inválida ou revogada',
            reasonCode: result.reasonCode || 'UNKNOWN',
            isInfraError: result.isInfraError || false
        };
    } catch (error) {
        logger.error("Error validating API key via Manager:", error.message);
        return { success: false, error: 'Erro interno na validação', reasonCode: 'INFRA_ERROR', isInfraError: true };
    }
}

// ===== API Key Middleware (Real-time Protection) =====
async function requireApiKey(req, res, next) {
    const destroySession = (sess) => new Promise((resolve) => {
        if (!sess || typeof sess.destroy !== 'function') return resolve();
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        try {
            sess.destroy((err) => {
                if (err) console.error('⚠️ [SESSION] Erro ao destruir sessão V1:', err?.message || err);
                finish();
            });
            if (sess.destroy.length === 0) finish();
        } catch (e) { finish(); }
    });
    // 1. Rotas Públicas (Bypass)
    const publicPaths = [
        "/", "/validate-api-key", "/chat.html", "/chatbot", "/chat-vendedor",
        "/health", "/healthz", "/api/webhooks/hotmart",
        "/api/webhooks/hotmart/status",
        "/api/capture-lead",
        // [FASE 2C.2B-1] Removidos de publicPaths — autenticação obrigatória via middleware global
        // "/api/process-chat-inteligente",
        // "/api/chat-universal",
        "/api/track-event",
        "/api/track-conversion",
        "/signup.html",
        "/signup-success.html",
        "/pricing.html",
        "/pricing",
        "/checkout-success.html",
        "/api/billing/plans",
        "/api/stripe/webhook",
        "/api/webhook/evolution",
        "/api/webhook/twilio",
        "/api/webhook/meta",
        "/api/whatsapp/channel/status",
        "/demo.html",
        "/ajuda", "/ajuda.html",
        "/comunidade", "/comunidade.html",
        "/api-docs", "/api-docs.html",
        "/termos.html", "/termos",
        "/privacidade.html", "/privacidade",
        "/privacy.html",
        "/excluir-dados",
        "/api/analytics/public-stats"
    ];

    const normalizedPath = typeof req.path === 'string' ? req.path.replace(/\/+$/, '').toLowerCase() : '';
    let canonicalPublicPath = typeof req.path === 'string' ? req.path : '';
    for (let i = 0; i < 3; i++) {
        try {
            const decoded = decodeURIComponent(canonicalPublicPath);
            if (decoded === canonicalPublicPath) break;
            canonicalPublicPath = decoded;
        } catch (_decodeErr) {
            break;
        }
    }
    canonicalPublicPath = canonicalPublicPath.replace(/\\/g, '/').replace(/\/+/g, '/');
    const rawSegments = canonicalPublicPath.split('/');
    const resolvedSegments = [];
    for (let i = 0; i < rawSegments.length; i++) {
        const seg = rawSegments[i];
        if (!seg || seg === '.') continue;
        if (seg === '..') {
            resolvedSegments.pop();
            continue;
        }
        resolvedSegments.push(seg);
    }
    canonicalPublicPath = ('/' + resolvedSegments.join('/')).toLowerCase();
    const isProtectedPrivateShell = canonicalPublicPath === '/public/index_app.html' ||
        canonicalPublicPath === '/public/crm.html' ||
        canonicalPublicPath === '/public/dashboard.html' ||
        canonicalPublicPath === '/index_app.html' ||
        canonicalPublicPath === '/crm.html' ||
        canonicalPublicPath === '/dashboard.html';

    if (publicPaths.includes(req.path) || (req.path.startsWith("/public/") && !isProtectedPrivateShell) || req.path.startsWith("/l/") || req.path.startsWith("/api/public/") || req.path.startsWith("/api/whitelabel-public/") || req.path.startsWith("/api/admin/") || req.path.startsWith("/api/auth/") || req.path.startsWith("/api/webhook/") || normalizedPath === "/api/cache/clear" || normalizedPath === "/api/cache/stats" || /^\/api\/assistant-config\/[^/]+$/.test(req.path) || (req.method === 'POST' && /^\/api\/subscription\/[^/]+\/upgrade$/.test(normalizedPath))) {
        return next();
    }

    if (req._publicAssistantAuthorized === true && req.cliente && req.cliente.id && ['/api/process-chat-inteligente', '/api/chat-universal', '/api/link-conversation'].includes(req.path)) {
        return next();
    }

    // 2. Tentar validar via Header/Query/Body
    const authHeaderV1 = req.headers['authorization'];
    const bearerKeyV1 = (typeof authHeaderV1 === 'string' && /^Bearer\s+(\S+)$/i.test(authHeaderV1))
        ? authHeaderV1.match(/^Bearer\s+(\S+)$/i)[1]
        : null;
    let apiKey = req.headers['x-api-key'] || req.query.apiKey || req.body.apiKey || bearerKeyV1;

    if (apiKey) {
        const validation = await validateApiKey(apiKey);

        // [FASE 2C.1] Classificação estruturada de erros
        if (validation.success) {
            req.session.tenantId = validation.tenant.id;
            req.session.validatedApiKey = apiKey;
            req.session.clientData = validation.tenant;
            req.session.plan = validation.tenant.plan;
            req.session.status = validation.tenant.status;
            req.tenantId = validation.tenant.id;
            req.billingApiKey = apiKey;
            req.cliente = validation.tenant;
            return next();
        }

        if (validation.isInfraError) {
            return res.status(503).json({ success: false, error: 'Serviço temporariamente indisponível.' });
        }

        if (validation.reasonCode === 'TENANT_SUSPENDED') {
            return res.status(403).json({ success: false, error: validation.error });
        }

        return res.status(401).json({ success: false, error: validation.error });
    }

    // 3. [FASE 2C.1] Revalidar Sessão Existente com verificação em tempo real
    if (req.session && req.session.validatedApiKey) {
        let verification;

        try {
            const manager = getApiKeyManager();
            verification = await manager.validateKey(req.session.validatedApiKey);
        } catch (revalErr) {
            console.error('❌ [requireApiKey] Erro ao revalidar sessão:', revalErr.message);
            return res.status(503).json({ success: false, error: 'Serviço temporariamente indisponível.' });
        }

        if (verification.valid) {
            // [FASE 2C.1] Verificar divergência de UUID (inclusive sessões antigas com clientData.id)
            const existingTenantId = req.session.tenantId || req.session.clientData?.id;
            if (existingTenantId && verification.tenantId !== existingTenantId) {
                console.error(`🚫 [SECURITY] UUID divergente na sessão V1: session=${existingTenantId}, revalidated=${verification.tenantId}`);
                await destroySession(req.session);
                // [FASE 2C.2B-1] Rotas de API recebem JSON; rotas web mantêm redirect
                if (req.path === '/api/process-chat-inteligente' || req.path === '/api/chat-universal') {
                    return res.status(401).json({ success: false, error: 'Credencial revogada.' });
                }
                return res.redirect("/?error=key_revoked");
            }

            // [FASE 2C.1] Reconstruir clientData com dados canônicos
            const refreshedClientData = {
                id: verification.tenantId,
                name: verification.tenantName || `Tenant ${verification.tenantId.substring(0, 8)}`,
                plan: verification.tenantPlan || 'basic',
                status: verification.tenantStatus,
                apiKey: req.session.validatedApiKey,
                scopes: verification.scopes,
                allowedIps: verification.allowedIps || [],
                allowedDomains: verification.allowedDomains || [],
                keyId: verification.keyId
            };

            req.session.tenantId = verification.tenantId;
            req.session.clientData = refreshedClientData;
            req.session.status = verification.tenantStatus;
            req.session.plan = refreshedClientData.plan;
            req.tenantId = verification.tenantId;
            req.billingApiKey = req.session.validatedApiKey;
            req.cliente = refreshedClientData;
            return next();
        }

        // [FASE 2C.1] Classificação de falha na revalidação
        if (verification.isInfraError) {
            console.error('❌ [requireApiKey] Erro de infra na revalidação de sessão');
            return res.status(503).json({ success: false, error: 'Serviço temporariamente indisponível.' });
        }

        logger.warn(`🚫 [SECURITY] Revoking session for tenant ${req.session.tenantId || req.session.clientData?.id}: ${verification.reason}`);
        await destroySession(req.session);
        // [FASE 2C.2B-1] Rotas de API recebem JSON; rotas web mantêm redirect
        if (req.path === '/api/process-chat-inteligente' || req.path === '/api/chat-universal') {
            return res.status(401).json({ success: false, error: 'Credencial revogada.' });
        }
        return res.redirect("/?error=key_revoked");
    }

    // 4. Sem acesso: Redirecionar para login
    // [FASE 2C.2B-1] Rotas de API recebem JSON; rotas web mantêm redirect
    if (req.path === '/api/chat-vendedor' || req.path.startsWith('/api/chat-vendedor/')) {
        return next();
    }
    if (req.path === '/api/process-chat-inteligente' || req.path === '/api/chat-universal') {
        return res.status(401).json({ success: false, error: 'Autenticação obrigatória.' });
    }
    return res.redirect("/");
}

// ===== WIDGET TOKEN MIDDLEWARE (ANTES do requireApiKey) =====
if (process.env.FEATURE_WIDGET_TOKEN !== 'false') {
    try {
        const widgetToken = require('./widget-token');
        widgetToken.registerWidgetTokenMiddleware(app);
        console.log('🔐 Widget Token middleware ativo');
    } catch (e) {
        console.warn('⚠️ Widget Token middleware não disponível:', e.message);
    }
}

// ===== SEO: Sitemap e Robots.txt (público, sem autenticação) =====
// DEVE ficar ANTES do app.use(requireApiKey) para não exigir login
app.get("/sitemap.xml", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "sitemap.xml"));
});
app.get("/robots.txt", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "robots.txt"));
});

app.use(createPublicAssistantMiddleware({
    featureFlags,
    CacheManager,
    getCacheClient,
    DatabaseHelpers,
    ShortUrlGenerator,
    validateApiKey,
    schedulingManager
}));

// ===== P2.1.1: No-store HTTP cache policy for private HTML shells =====
const PRIVATE_HTML_SHELL_PATHS = new Set([
    '/app',
    '/crm.html',
    '/public/crm.html',
    '/index_app.html',
    '/public/index_app.html',
    '/dashboard.html',
    '/public/dashboard.html'
]);

function canonicalizePrivateShellPath(rawPath) {
    let candidate = typeof rawPath === 'string' ? rawPath : '';
    for (let i = 0; i < 3; i++) {
        try {
            const decoded = decodeURIComponent(candidate);
            if (decoded === candidate) break;
            candidate = decoded;
        } catch (_decodeErr) {
            break;
        }
    }
    candidate = candidate.replace(/\\/g, '/').replace(/\/+/g, '/');
    const resolved = [];
    for (const seg of candidate.split('/')) {
        if (!seg || seg === '.') continue;
        if (seg === '..') {
            resolved.pop();
            continue;
        }
        resolved.push(seg);
    }
    return ('/' + resolved.join('/')).toLowerCase();
}

function noStorePrivateShells(req, res, next) {
    if (PRIVATE_HTML_SHELL_PATHS.has(canonicalizePrivateShellPath(req.path))) {
        res.set('Cache-Control', 'no-store');
    }
    return next();
}

app.use(noStorePrivateShells);
app.use(requireApiKey);

// ===== Health Check (para UptimeRobot e monitoramento) =====
app.get("/health", (req, res) => {
    res.status(200).json({
        status: "ok",
        timestamp: new Date().toISOString(),
        uptime: process.uptime()
    });
});

// ===== V9 BLINDADA: Health Check Profissional (/healthz) =====
app.get("/healthz", async (req, res) => {
    try {
        const { db, USE_POSTGRES } = require('./database');

        // 1. DB Latency
        let dbStatus = { status: 'unknown', latencyMs: -1 };
        try {
            const dbStart = Date.now();
            await db.query('SELECT 1');
            dbStatus = { status: 'up', latencyMs: Date.now() - dbStart, type: USE_POSTGRES ? 'postgresql' : 'sqlite' };
        } catch (dbErr) {
            dbStatus = { status: 'down', error: dbErr.message };
        }

        // 2. Memória do processo
        const memUsage = process.memoryUsage();
        const memory = {
            rss: Math.round(memUsage.rss / 1024 / 1024) + 'MB',
            heapUsed: Math.round(memUsage.heapUsed / 1024 / 1024) + 'MB',
            heapTotal: Math.round(memUsage.heapTotal / 1024 / 1024) + 'MB',
            external: Math.round(memUsage.external / 1024 / 1024) + 'MB'
        };

        // 3. Event loop lag
        let eventLoopLag = -1;
        try {
            const lagStart = Date.now();
            await new Promise(resolve => setImmediate(resolve));
            eventLoopLag = Date.now() - lagStart;
        } catch (_) {}

        // 4. Cache availability (apenas disponibilidade — sem contagens globais nem KEYS no endpoint público)
        let cacheStatus = { status: 'not-available', redisConnected: false };
        try {
            const { getCacheClient, isRedisConnected } = require('./cache');
            const client = typeof getCacheClient === 'function' ? getCacheClient() : null;
            const redisConnected = typeof isRedisConnected === 'function' ? Boolean(isRedisConnected()) : false;
            if (client) {
                const isClosedRedis = (typeof client.isOpen === 'boolean' && !client.isOpen)
                    || (typeof client.isReady === 'boolean' && !client.isReady);
                cacheStatus = isClosedRedis
                    ? { status: 'not-available', backend: 'redis', redisConnected: false }
                    : { status: 'up', backend: redisConnected ? 'redis' : 'in-memory', redisConnected };
            }
        } catch (_) {
            cacheStatus = { status: 'not-available', redisConnected: false };
        }

        // 5. LLM Cache stats
        let llmCacheStatus = { status: 'unknown' };
        try {
            const { llmOptimizer } = require('./llm-optimizer');
            llmCacheStatus = { status: 'up', ...llmOptimizer.getCacheStats() };
        } catch (_) {
            llmCacheStatus = { status: 'not-available' };
        }

        // 6. Rate Limiter stats
        let rateLimiterStats = { status: 'unknown' };
        try {
            if (rateLimiterAdvanced) {
                rateLimiterStats = { status: 'up', ...rateLimiterAdvanced.getStats() };
            }
        } catch (_) {}

        // 7. Feature flags
        let activeFlags = [];
        try {
            if (featureFlags) {
                activeFlags = featureFlags.getEnabledFlags();
            }
        } catch (_) {}

        // 8. Circuit Breaker stats
        let circuitBreakerStats = {};
        try {
            const cb = require('./lib/circuit-breaker');
            circuitBreakerStats = {
                llm: cb.llmCircuitBreaker.stats(),
                extraction: cb.extractionCircuitBreaker.stats(),
                puppeteer: cb.puppeteerCircuitBreaker.stats()
            };
        } catch (_) {}

        const overallStatus = dbStatus.status === 'up' ? 'ok' : 'degraded';

        res.status(overallStatus === 'ok' ? 200 : 503).json({
            status: overallStatus,
            version: 'v9',
            uptime: Math.round(process.uptime()),
            uptimeHuman: `${Math.floor(process.uptime() / 3600)}h ${Math.floor((process.uptime() % 3600) / 60)}m`,
            timestamp: new Date().toISOString(),
            node: process.version,
            memory,
            eventLoopLagMs: eventLoopLag,
            services: {
                database: dbStatus,
                cache: cacheStatus,
                llmCache: llmCacheStatus,
                rateLimiter: rateLimiterStats,
                circuitBreakers: circuitBreakerStats
            },
            featureFlags: activeFlags
        });
    } catch (err) {
        // Fallback: nunca falhar no healthz
        res.status(500).json({
            status: 'error',
            version: 'v9',
            error: err.message,
            uptime: process.uptime(),
            timestamp: new Date().toISOString()
        });
    }
});

// ===== Static Files with API Key Protection =====
app.get("/", (req, res) => {
    // ✅ ENTERPRISE: verificar UUID do tenant (não a string da API Key)
    const isAuthenticated = !!(req.session && req.session.tenantId);
    logger.info(`[GET /] Session Authenticated: ${isAuthenticated}`);
    if (isAuthenticated) {
        return res.redirect("/dashboard.html");
    }
    res.sendFile(path.join(__dirname, "public", "api_key_validation.html"));
});

app.post("/validate-api-key", async (req, res) => {
    const apiKey = req.body.apiKey || (req.session.user && req.session.user.apiKey ? req.session.user.apiKey : null);

    if (!apiKey) {
        return res.status(400).json({
            success: false,
            error: "API Key é obrigatória"
        });
    }

    const validation = await validateApiKey(apiKey);
    if (!validation.success) {
        return res.status(401).json({
            success: false,
            error: validation.error || "API Key inválida"
        });
    }

    req.session.tenantId = validation.tenant.id;
    req.session.validatedApiKey = apiKey;
    req.session.clientData = validation.tenant;
    req.session.plan = validation.tenant.plan;
    req.session.status = validation.tenant.status;
    req.cliente = validation.tenant; // Ensure req.cliente is set immediately after validation

    res.json({
        success: true,
        message: "API Key validada com sucesso"
    });
});

// ===== ENDPOINT PARA RETORNAR DADOS DA SESSÃO (para dashboard whitelabel) =====
app.get("/api/session/me", requireApiKey, (req, res) => {
    // ✅ ENTERPRISE: usar tenantId (UUID) como indicador principal de sessão
    const tenantId = req.session && req.session.tenantId;
    if (!tenantId) {
        return res.status(401).json({
            success: false,
            error: "Sessão não encontrada"
        });
    }
    res.json({
        success: true,
        tenantId: tenantId,
        apiKey: req.session.validatedApiKey || null,  // mantido para compatibilidade temporária
        plan: req.session.plan || 'basic',
        status: req.session.status || 'active',
        clientData: req.session.clientData || null
    });
});

app.get("/app", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "index_app.html"));
});


app.get("/pricing.html", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "pricing.html"));
});

app.get("/pricing", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "pricing.html"));
});

app.get("/checkout-success.html", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "checkout-success.html"));
});

// 📖 Central de Ajuda + Comunidade + API Docs + Demo (rotas amigáveis/públicas)
app.get("/ajuda", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "ajuda.html"));
});
app.get("/comunidade", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "comunidade.html"));
});
app.get("/api-docs", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "api-docs.html"));
});
app.get("/demo.html", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "demo.html"));
});

// ═══════════════════════════════════════════════════════════════════
// 📈 CONVERSION TRACKING — Métricas de Outcome (Vendas Geradas)
// Persiste em JSON por tenant. Zero impacto nas funcionalidades existentes.
// ═══════════════════════════════════════════════════════════════════
const CONVERSIONS_DIR = path.join(__dirname, "data", "conversions");
try { if (!fs.existsSync(CONVERSIONS_DIR)) fs.mkdirSync(CONVERSIONS_DIR, { recursive: true }); } catch(e) { console.warn("[CONVERSION] ⚠️ Não foi possível criar diretório:", e.message); }

function _getConversionFilePath(apiKey) {
    const safeKey = String(apiKey || "unknown").replace(/[^a-zA-Z0-9_-]/g, "_").substring(0, 40);
    return path.join(CONVERSIONS_DIR, `conv_${safeKey}.json`);
}

function _loadConversions(apiKey) {
    try {
        const filePath = _getConversionFilePath(apiKey);
        if (fs.existsSync(filePath)) {
            return JSON.parse(fs.readFileSync(filePath, "utf8"));
        }
    } catch(e) { console.warn("[CONVERSION] ⚠️ Erro ao carregar:", e.message); }
    return { events: [], createdAt: new Date().toISOString() };
}

function _saveConversions(apiKey, data) {
    try {
        const filePath = _getConversionFilePath(apiKey);
        fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
    } catch(e) { console.warn("[CONVERSION] ⚠️ Erro ao salvar:", e.message); }
}

// POST /api/track-conversion — Rastreia cliques em CTA/checkout (público, sem auth)
app.post("/api/track-conversion", (req, res) => {
    try {
        const { apiKey: bodyApiKey, type, url, leadId } = req.body || {};
        const apiKey = req._publicAssistantContext?._internalApiKey || req.cliente?.apiKey || bodyApiKey;
        if (!apiKey || !type) {
            return res.status(400).json({ success: false, error: "Identificador do assistente e type são obrigatórios" });
        }
        const validTypes = ["cta_click", "checkout_click"];
        if (!validTypes.includes(type)) {
            return res.status(400).json({ success: false, error: "type deve ser: " + validTypes.join(", ") });
        }

        const data = _loadConversions(apiKey);
        data.events.push({
            type,
            url: redactSecretsFromUrl(url || "") || null,
            leadId: leadId || null,
            timestamp: new Date().toISOString(),
            ip: req.ip
        });

        // Limitar a 10.000 eventos por tenant (FIFO)
        if (data.events.length > 10000) {
            data.events = data.events.slice(-10000);
        }

        _saveConversions(apiKey, data);
        console.log(`[CONVERSION] 📈 ${type} registrado para tenant ${formatTenantLogRef(apiKey)}`);
        res.json({ success: true, tracked: type });
    } catch(e) {
        console.error("[CONVERSION] ❌ Erro:", e.message);
        res.status(500).json({ success: false, error: "Erro interno" });
    }
});

// GET /api/conversion-stats — Métricas de conversão (requer auth)
app.get("/api/conversion-stats", requireApiKey, (req, res) => {
    try {
        const apiKey = req.session?.validatedApiKey || req.query.apiKey || req.headers["x-api-key"];
        if (!apiKey) return res.status(401).json({ success: false, error: "API Key necessária" });

        const data = _loadConversions(apiKey);
        const events = data.events || [];

        const totalCtaClicks = events.filter(e => e.type === "cta_click").length;
        const totalCheckoutClicks = events.filter(e => e.type === "checkout_click").length;
        const conversionRate = totalCtaClicks > 0 ? ((totalCheckoutClicks / totalCtaClicks) * 100).toFixed(1) + "%" : "0%";

        // Últimos 7 dias
        const now = new Date();
        const last7days = [];
        for (let i = 6; i >= 0; i--) {
            const d = new Date(now);
            d.setDate(d.getDate() - i);
            const dateStr = d.toISOString().split("T")[0];
            const dayEvents = events.filter(e => e.timestamp && e.timestamp.startsWith(dateStr));
            last7days.push({
                date: dateStr,
                cta: dayEvents.filter(e => e.type === "cta_click").length,
                checkout: dayEvents.filter(e => e.type === "checkout_click").length
            });
        }

        // Últimos 30 dias (para dashboard)
        const last30days = [];
        for (let i = 29; i >= 0; i--) {
            const d = new Date(now);
            d.setDate(d.getDate() - i);
            const dateStr = d.toISOString().split("T")[0];
            const dayEvents = events.filter(e => e.timestamp && e.timestamp.startsWith(dateStr));
            last30days.push({
                date: dateStr,
                cta: dayEvents.filter(e => e.type === "cta_click").length,
                checkout: dayEvents.filter(e => e.type === "checkout_click").length
            });
        }

        res.json({
            success: true,
            stats: {
                totalCtaClicks,
                totalCheckoutClicks,
                conversionRate,
                totalEvents: events.length,
                last7days,
                last30days
            }
        });
    } catch(e) {
        console.error("[CONVERSION] ❌ Erro stats:", e.message);
        res.status(500).json({ success: false, error: "Erro interno" });
    }
});

app.get("/privacy.html", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "privacy.html"));
});

// ===== TERMOS E PRIVACIDADE (domínio próprio) =====
app.get("/termos.html", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "termos.html"));
});
app.get("/termos", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "termos.html"));
});
// Redirect documento obsoleto (Hotmart/anual) para termos vigentes (Stripe/mensal)
app.get("/termos-de-uso.html", (req, res) => res.redirect(301, "/termos"));
app.get("/termos-de-uso", (req, res) => res.redirect(301, "/termos"));
app.get("/privacidade.html", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "privacidade.html"));
});
app.get("/privacidade", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "privacidade.html"));
});

app.get("/excluir-dados", (req, res) => {
    res.sendFile(path.join(__dirname, "public", "excluir-dados.html"));
});

// ===== PUBLIC STATS API (contadores reais para o site — sem auth) =====
// BUGFIX: Lendo das fontes reais (tenants/ + PostgreSQL + V14) em vez de data/*.json
// Base histórica: dados reais de meses anteriores que não estão nos arquivos atuais
app.get("/api/analytics/public-stats", async (req, res) => {
    try {
        // 🔢 Base histórica real (dados acumulados de meses anteriores à migração)
        const HISTORICAL_BASE = {
            leads: 312,        // Leads reais capturados antes da migração de storage
            conversations: 150 // Conversas reais processadas antes do V14 ContextLayer
        };

        let currentLeads = 0;
        let totalAssistants = 0;
        let currentConversations = 0;

        // 1. Contar leads ATUAIS de data/tenants/leads-*.json (fonte real — mesma do dashboard)
        try {
            const tenantsDir = path.join(__dirname, "data", "tenants");
            if (fs.existsSync(tenantsDir)) {
                const leadFiles = fs.readdirSync(tenantsDir).filter(f => f.startsWith("leads-") && f.endsWith(".json"));
                for (const file of leadFiles) {
                    try {
                        const data = JSON.parse(fs.readFileSync(path.join(tenantsDir, file), "utf-8"));
                        if (Array.isArray(data)) {
                            currentLeads += data.length;
                        }
                    } catch (e) { /* skip corrupted files */ }
                }
            }
        } catch (e) {
            console.warn("[public-stats] Erro ao ler leads dos tenants:", e.message);
        }

        // 2. Contar assistentes via PostgreSQL (fonte real — tabela short_urls — já acumulado)
        try {
            if (USE_POSTGRES && db) {
                const result = await db.query("SELECT COUNT(*) as count FROM short_urls");
                totalAssistants = parseInt(result.rows[0].count) || 0;
            }
        } catch (e) {
            console.warn("[public-stats] Fallback assistentes: PostgreSQL indisponível:", e.message);
        }
        // Fallback: contar arquivos de leads como proxy de tenants ativos
        if (totalAssistants === 0) {
            try {
                const tenantsDir = path.join(__dirname, "data", "tenants");
                if (fs.existsSync(tenantsDir)) {
                    totalAssistants = fs.readdirSync(tenantsDir).filter(f => f.startsWith("leads-") && f.endsWith(".json")).length;
                }
            } catch (e) { /* silent fallback */ }
        }

        // 3. Contar conversas ATUAIS via V14 ContextLayer (em memória)
        try {
            if (_v14ContextLayer && typeof _v14ContextLayer.getStats === 'function') {
                const stats = _v14ContextLayer.getStats();
                currentConversations = stats.activeSessions || stats.totalMessages || 0;
            }
        } catch (e) {
            console.warn("[public-stats] Fallback conversas: V14 indisponível:", e.message);
        }

        // 📊 Total = base histórica + dados atuais (números só sobem)
        const totalLeads = HISTORICAL_BASE.leads + currentLeads;
        const totalConversations = HISTORICAL_BASE.conversations + currentConversations;

        console.log(`[public-stats] 📊 Leads=${totalLeads} (hist:${HISTORICAL_BASE.leads}+new:${currentLeads}) | Assistants=${totalAssistants} | Convs=${totalConversations} (hist:${HISTORICAL_BASE.conversations}+new:${currentConversations})`);

        res.set("Cache-Control", "public, max-age=300"); // cache 5min
        res.json({
            success: true,
            totalLeads,
            totalAssistants,
            totalConversations,
            updatedAt: new Date().toISOString()
        });
    } catch (err) {
        console.error("[public-stats] Erro:", err.message);
        res.json({ success: false, totalLeads: 0, totalAssistants: 0, totalConversations: 0 });
    }
});

// ===== BILLING LIMITS API (para dashboard "Atualizar Limites") =====
app.get("/api/billing/limits", async (req, res) => {
    try {
        const apiKey = req.query.apiKey || req.session?.validatedApiKey || req.headers['x-api-key'];
        if (!apiKey) {
            return res.status(401).json({ success: false, error: 'API Key obrigatória' });
        }

        const { billingManager, PLANS } = require('./billing');
        const subscription = await billingManager.getSubscription(apiKey);
        const plan = subscription.plan || PLANS.free;
        const usage = await billingManager.getUsage(apiKey);

        // Contar chatbots existentes do tenant
        let chatbotsCount = 0;
        try {
            const { db, USE_POSTGRES } = require('./database');
            if (db && USE_POSTGRES) {
                // Tentar short_urls primeiro (tabela principal de assistentes)
                try {
                    const result = await db.query(
                        `SELECT COUNT(*) as count FROM short_urls WHERE api_key = $1`,
                        [apiKey]
                    );
                    const rows = result.rows || result;
                    chatbotsCount = parseInt(rows[0]?.count || '0');
                } catch (e1) {
                    // Fallback: tabela chatbots
                    try {
                        const result2 = await db.query(
                            `SELECT COUNT(*) as count FROM chatbots WHERE api_key = $1`,
                            [apiKey]
                        );
                        const rows2 = result2.rows || result2;
                        chatbotsCount = parseInt(rows2[0]?.count || '0');
                    } catch (e2) { /* silencioso */ }
                }
            }
        } catch (e) {
            // Silencioso — contagem de chatbots é best-effort
        }

        res.json({
            success: true,
            planName: plan.name || 'Gratuito',
            planId: subscription.planId || 'free',
            limits: {
                messages: {
                    used: usage.messages || 0,
                    limit: plan.features.maxMessagesPerMonth
                },
                extractions: {
                    used: usage.extractions || 0,
                    limit: plan.features.maxExtractions
                },
                chatbots: {
                    used: chatbotsCount,
                    limit: plan.features.maxChatbots
                }
            },
            features: {
                whatsappEnabled: plan.features.whatsappEnabled || false,
                webhooksEnabled: plan.features.webhooksEnabled || false,
                apiAccess: plan.features.apiAccess || false,
                removePoweredBy: plan.features.removePoweredBy || false,
                customBranding: plan.features.customBranding || false,
                whiteLabel: plan.features.whiteLabel || false,
                advancedAnalytics: plan.features.advancedAnalytics || false
            }
        });
    } catch (err) {
        console.error('❌ [Billing] Erro em /api/billing/limits:', err.message);
        // Fallback para Free
        res.json({
            success: true,
            planName: 'Gratuito',
            planId: 'free',
            limits: {
                messages: { used: 0, limit: 500 },
                extractions: { used: 0, limit: 3 },
                chatbots: { used: 0, limit: 1 }
            },
            features: {}
        });
    }
});

// ===== ROTAS DE ADMINISTRAÇÃO DE LEADS =====
// 🔒 Anti-storm: evita múltiplas leituras simultâneas de leads
let _leadsRequestInFlight = false;

app.get("/admin/leads", requireApiKey, (req, res) => {
    if (_leadsRequestInFlight) {
        return res.status(429).json({ success: false, error: "Leads busy, try again in a moment" });
    }

    const apiKey = req.session.validatedApiKey || req.body.apiKey || req.query.apiKey || (req.session.user && req.session.user.apiKey ? req.session.user.apiKey : null);

    if (!apiKey) {
        return res.status(401).json({ success: false, error: "API Key não fornecida" });
    }

    _leadsRequestInFlight = true;
    try {
        const authenticatedTenantId = req.cliente?.id || req.session?.tenantId || null;
        const leadSystem = getLeadSystem(apiKey, authenticatedTenantId);
        const leads = leadSystem.getLeads();
        console.log(`📊 Retornando ${leads.length} leads para admin`);
        res.json({
            success: true,
            leads: leads,
            total: leads.length
        });
    } finally {
        _leadsRequestInFlight = false;
    }
});

app.get("/admin/leads/:id", requireApiKey, (req, res) => {
    const apiKey = req.session.validatedApiKey || req.body.apiKey || req.query.apiKey || (req.session.user && req.session.user.apiKey ? req.session.user.apiKey : null);

    if (!apiKey) {
        return res.status(401).json({ success: false, error: "API Key não fornecida" });
    }

    const authenticatedTenantId = req.cliente?.id || req.session?.tenantId || null;
    const leadSystem = getLeadSystem(apiKey, authenticatedTenantId);
    const lead = leadSystem.getLeadById(req.params.id);
    if (lead) {
        res.json({ success: true, lead });
    } else {
        res.status(404).json({ success: false, error: "Lead não encontrado" });
    }
});

// 🎯 BUG-FIX-004: Endpoint para excluir lead individual
app.delete("/admin/leads/:id", requireApiKey, (req, res) => {
    try {
        const apiKey = req.session.validatedApiKey || req.body.apiKey || req.query.apiKey || (req.session.user && req.session.user.apiKey ? req.session.user.apiKey : null);

        if (!apiKey) {
            return res.status(401).json({ success: false, error: "API Key não fornecida" });
        }

        const authenticatedTenantId = req.cliente?.id || req.session?.tenantId || null;
        if (!authenticatedTenantId) {
            return res.status(401).json({ success: false, error: "Tenant não autenticado" });
        }

        const leadSystem = getLeadSystem(apiKey, authenticatedTenantId);
        const removed = leadSystem.deleteLeadById(req.params.id);

        if (removed) {
            console.log(`🗑️ Lead ${req.params.id} removido pelo admin (tenant ${formatTenantLogRef(apiKey, authenticatedTenantId)})`);
            res.json({ success: true, message: "Lead removido com sucesso", lead: removed });
        } else {
            res.status(404).json({ success: false, error: "Lead não encontrado" });
        }
    } catch (error) {
        console.error("❌ Erro ao excluir lead:", error);
        res.status(500).json({ success: false, error: "Erro ao excluir lead" });
    }
});

// ===== ROTAS DE BACKUP DE LEADS =====
app.post("/admin/leads/backup/create", requireApiKey, ...[billingMiddleware].filter(Boolean), (req, res) => {
    const apiKey = req.session.validatedApiKey || req.body.apiKey || req.query.apiKey || (req.session.user && req.session.user.apiKey ? req.session.user.apiKey : null);

    if (!apiKey) {
        return res.status(401).json({ success: false, error: "API Key não fornecida" });
    }

    const authenticatedTenantId = req.cliente?.id || req.session?.tenantId || null;
    if (!authenticatedTenantId) {
        return res.status(401).json({ success: false, error: "Tenant não autenticado" });
    }

    const leadSystem = getLeadSystem(apiKey, authenticatedTenantId);
    const backupSystem = getBackupSystem(leadSystem, apiKey, authenticatedTenantId);
    const result = backupSystem.createBackup("manual");
    res.json(result);
});

app.get("/admin/leads/backup/list", requireApiKey, (req, res) => {
    const apiKey = req.session.validatedApiKey || req.body.apiKey || req.query.apiKey || (req.session.user && req.session.user.apiKey ? req.session.user.apiKey : null);

    if (!apiKey) {
        return res.status(401).json({ success: false, error: "API Key não fornecida" });
    }

    const authenticatedTenantId = req.cliente?.id || req.session?.tenantId || null;
    if (!authenticatedTenantId) {
        return res.status(401).json({ success: false, error: "Tenant não autenticado" });
    }

    const leadSystem = getLeadSystem(apiKey, authenticatedTenantId);
    const backupSystem = getBackupSystem(leadSystem, apiKey, authenticatedTenantId);
    const backups = backupSystem.listBackups();
    res.json({
        success: true,
        backups: backups,
        total: backups.length
    });
});

app.post("/admin/leads/backup/restore", requireApiKey, (req, res) => {
    const { filename } = req.body;

    if (!filename) {
        return res.status(400).json({
            success: false,
            error: "Nome do arquivo de backup é obrigatório"
        });
    }

    const apiKey = req.session.validatedApiKey || req.body.apiKey || req.query.apiKey || (req.session.user && req.session.user.apiKey ? req.session.user.apiKey : null);

    if (!apiKey) {
        return res.status(401).json({ success: false, error: "API Key não fornecida" });
    }

    const authenticatedTenantId = req.cliente?.id || req.session?.tenantId || null;
    if (!authenticatedTenantId) {
        return res.status(401).json({ success: false, error: "Tenant não autenticado" });
    }

    const leadSystem = getLeadSystem(apiKey, authenticatedTenantId);
    const backupSystem = getBackupSystem(leadSystem, apiKey, authenticatedTenantId);
    const result = backupSystem.restoreBackup(filename);
    res.json(result);
});

// ===== 📅 ENDPOINTS DE AGENDAMENTOS =====

// Listar todos os agendamentos
app.get("/admin/appointments", requireApiKey, (req, res) => {
    const apiKey = req.session.validatedApiKey || req.body.apiKey || req.query.apiKey || (req.session.user && req.session.user.apiKey ? req.session.user.apiKey : null);

    if (!apiKey) {
        return res.status(401).json({ success: false, error: "API Key não fornecida" });
    }

    const authenticatedTenantId = req.cliente?.id || req.session?.tenantId || null;
    if (!authenticatedTenantId) {
        return res.status(401).json({ success: false, error: "Tenant não autenticado" });
    }

    const leadSystem = getLeadSystem(apiKey, authenticatedTenantId);
    const appointments = leadSystem.getAppointments();

    console.log(`📅 Retornando ${appointments.length} agendamentos para admin`);
    res.json({
        success: true,
        appointments,
        total: appointments.length
    });
});

// Obter agendamento específico
app.get("/admin/appointments/:id", requireApiKey, (req, res) => {
    const apiKey = req.session.validatedApiKey || req.query.apiKey || (req.session.user && req.session.user.apiKey ? req.session.user.apiKey : null);

    if (!apiKey) {
        return res.status(401).json({ success: false, error: "API Key não fornecida" });
    }

    const authenticatedTenantId = req.cliente?.id || req.session?.tenantId || null;
    if (!authenticatedTenantId) {
        return res.status(401).json({ success: false, error: "Tenant não autenticado" });
    }

    const leadSystem = getLeadSystem(apiKey, authenticatedTenantId);
    const appointment = leadSystem.getAppointmentById(req.params.id);

    if (!appointment) {
        return res.status(404).json({ success: false, error: "Agendamento não encontrado" });
    }

    res.json({ success: true, appointment });
});

// Criar novo agendamento
app.post("/api/appointments", requireApiKey, ...[billingMiddleware].filter(Boolean), (req, res) => {
    const apiKey = req.session.validatedApiKey || req.body.apiKey || req.query.apiKey || (req.session.user && req.session.user.apiKey ? req.session.user.apiKey : null);

    if (!apiKey) {
        return res.status(401).json({ success: false, error: "API Key não fornecida" });
    }

    const authenticatedTenantId = req.cliente?.id || req.session?.tenantId || null;
    if (!authenticatedTenantId) {
        return res.status(401).json({ success: false, error: "Tenant não autenticado" });
    }

    const { leadId, leadName, leadEmail, leadPhone, datetime, notes, robotName, urlOrigem } = req.body;

    if (!datetime) {
        return res.status(400).json({ success: false, error: "Data/hora é obrigatória" });
    }

    const leadSystem = getLeadSystem(apiKey, authenticatedTenantId);
    const appointment = leadSystem.addAppointment({
        leadId,
        leadName,
        leadEmail,
        leadPhone,
        datetime,
        notes,
        robotName,
        urlOrigem
    });

    res.json({
        success: true,
        appointment,
        message: "Agendamento criado com sucesso"
    });
});

// Atualizar status do agendamento
app.put("/admin/appointments/:id/status", requireApiKey, async (req, res) => {
    const apiKey = req.session.validatedApiKey || req.body.apiKey || req.query.apiKey || (req.session.user && req.session.user.apiKey ? req.session.user.apiKey : null);

    if (!apiKey) {
        return res.status(401).json({ success: false, error: "API Key não fornecida" });
    }

    const authenticatedTenantId = req.cliente?.id || req.session?.tenantId || null;
    if (!authenticatedTenantId) {
        return res.status(401).json({ success: false, error: "Tenant não autenticado" });
    }

    const { status } = req.body;

    if (!status || !['pendente', 'confirmado', 'cancelado', 'realizado'].includes(status)) {
        return res.status(400).json({
            success: false,
            error: "Status inválido. Use: pendente, confirmado, cancelado ou realizado"
        });
    }

    const leadSystem = getLeadSystem(apiKey, authenticatedTenantId);
    const updated = await DatabaseHelpers.updateAppointmentStatus(apiKey, req.params.id, status, {
        tenantUuid: authenticatedTenantId
    });

    if (!updated) {
        return res.status(404).json({ success: false, error: "Agendamento não encontrado" });
    }

    const appointment = {
        id: updated.id,
        leadId: updated.lead_id,
        datetime: updated.datetime,
        status: updated.status,
        notes: updated.notes,
        createdAt: updated.created_at,
        ...(updated.metadata && typeof updated.metadata === 'object' ? updated.metadata : {})
    };

    // Atualiza o cache em memória do singleton para consistência das demais rotas
    const cached = leadSystem.getAppointmentById(req.params.id);
    if (cached) {
        cached.status = appointment.status;
        cached.updatedAt = new Date().toISOString();
    }

    res.json({
        success: true,
        appointment,
        message: `Status atualizado para: ${status}`
    });
});

// Obter agendamentos de um lead específico
app.get("/admin/leads/:leadId/appointments", requireApiKey, async (req, res) => {
    const apiKey = req.session.validatedApiKey || req.query.apiKey || (req.session.user && req.session.user.apiKey ? req.session.user.apiKey : null);

    if (!apiKey) {
        return res.status(401).json({ success: false, error: "API Key não fornecida" });
    }

    const authenticatedTenantId = req.cliente?.id || req.session?.tenantId || null;
    if (!authenticatedTenantId) {
        return res.status(401).json({ success: false, error: "Tenant não autenticado" });
    }

    const leadSystem = getLeadSystem(apiKey, authenticatedTenantId);
    const appointments = (await DatabaseHelpers.getAppointmentsByLeadId(apiKey, req.params.leadId, {
        tenantUuid: authenticatedTenantId
    })).map(apt => ({
        id: apt.id,
        leadId: apt.lead_id,
        datetime: apt.datetime,
        status: apt.status,
        notes: apt.notes,
        createdAt: apt.created_at,
        ...(apt.metadata && typeof apt.metadata === 'object' ? apt.metadata : {})
    }));

    res.json({
        success: true,
        appointments,
        total: appointments.length
    });
});

// ===== DOCUMENTAÇÃO DA API =====
app.get("/api/docs", (req, res) => {
    const docs = {
        name: "LinkMágico API v7.0",
        version: "7.0.0",
        description: "API SuperInteligente para Chatbots e Captura de Leads",
        endpoints: {
            // Administração de Leads
            "GET /admin/leads": {
                description: "Listar todos os leads",
                authentication: "API Key obrigatória",
                parameters: "Nenhum",
                response: {
                    success: "boolean",
                    leads: "array",
                    total: "number"
                }
            },
            "GET /admin/leads/:id": {
                description: "Obter lead específico",
                authentication: "API Key obrigatória",
                parameters: "id (path parameter)",
                response: {
                    success: "boolean",
                    lead: "object"
                }
            },
            // Backup de Leads
            "POST /admin/leads/backup/create": {
                description: "Criar backup manual dos leads",
                authentication: "API Key obrigatória",
                parameters: "Nenhum",
                response: {
                    success: "boolean",
                    filename: "string",
                    path: "string"
                }
            },
            "GET /admin/leads/backup/list": {
                description: "Listar backups disponíveis",
                authentication: "API Key obrigatória",
                parameters: "Nenhum",
                response: {
                    success: "boolean",
                    backups: "array",
                    total: "number"
                }
            },
            "POST /admin/leads/backup/restore": {
                description: "Restaurar backup",
                authentication: "API Key obrigatória",
                parameters: {
                    filename: "string (obrigatório)"
                },
                response: {
                    success: "boolean",
                    leadsCount: "number",
                    timestamp: "string"
                }
            },
            // Chat e Processamento
            "POST /api/process-chat-inteligente": {
                description: "Processamento superinteligente de chat",
                authentication: "API Key obrigatória",
                parameters: {
                    message: "string (obrigatório)",
                    pageData: "object (opcional)",
                    robotName: "string (opcional)",
                    instructions: "string (opcional)",
                    leadId: "string (opcional)"
                },
                response: {
                    success: "boolean",
                    response: "string",
                    inteligenciasDetectadas: "object",
                    analiseEmocional: "object"
                }
            },
            "POST /api/chat-universal": {
                description: "Chat universal com captura de leads",
                authentication: "API Key obrigatória",
                parameters: {
                    message: "string (obrigatório)",
                    url: "string (opcional)",
                    instructions: "string (opcional)",
                    leadId: "string (opcional)"
                }
            },
            // Extração de Dados
            "POST /api/extract-enhanced": {
                description: "Extração aprimorada de dados de página",
                authentication: "Nenhuma",
                parameters: {
                    url: "string (obrigatório)"
                },
                response: {
                    success: "boolean",
                    data: "object",
                    validacao: "object"
                }
            }
        },
        examples: {
            "Capturar Lead": {
                url: "/api/capture-lead",
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-API-Key": "sua_api_key_aqui"
                },
                body: {
                    nome: "João Silva",
                    email: "joao@email.com",
                    telefone: "+5511999999999",
                    url_origem: "https://exemplo.com",
                    robotName: "Meu Assistente"
                }
            },
            "Processar Chat Inteligente": {
                url: "/api/process-chat-inteligente",
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-API-Key": "sua_api_key_aqui"
                },
                body: {
                    message: "Quero saber mais sobre seus produtos",
                    robotName: "Meu Assistente",
                    leadId: "lead_123456"
                }
            },
            "Criar Backup": {
                url: "/admin/leads/backup/create",
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "X-API-Key": "sua_api_key_aqui"
                }
            }
        },
        authentication: {
            type: "API Key",
            locations: ["header (X-API-Key)", "query parameter (apiKey)", "body (apiKey)"],
            note: "Obtenha sua API Key no painel administrativo"
        }
    };

    res.json(docs);
});

// ===== STATUS DO SISTEMA DE BACKUP =====
app.get("/admin/backup/status", requireApiKey, (req, res) => {
    try {
        const apiKey = req.session.validatedApiKey || req.body.apiKey || req.query.apiKey || (req.session.user && req.session.user.apiKey ? req.session.user.apiKey : null);
        const authenticatedTenantId = req.cliente?.id || req.session?.tenantId || null;
        if (!authenticatedTenantId) {
            return res.status(401).json({ success: false, error: "Tenant não autenticado" });
        }
        const leadSystem = getLeadSystem(apiKey, authenticatedTenantId);
        const backupSystem = getBackupSystem(leadSystem, apiKey, authenticatedTenantId);

        const backups = backupSystem.listBackups();
        const backupDir = getTenantBackupDirPath(authenticatedTenantId, apiKey);

        const status = {
            sistema: "Sistema de Backup de Leads",
            leadsAtivos: leadSystem.leads.length,
            totalBackups: backups.length,
            ultimoBackup: backups.length > 0 ? backups[0] : null,
            diretorioBackup: backupDir,
            agendamentoAtivo: true,
            intervalo: "24 horas",
            maxBackups: 7,
            tamanhoTotal: backups.reduce((total, backup) => total + (backup.size || 0), 0),
            status: "OPERACIONAL"
        };

        res.json({
            success: true,
            status: status,
            backups: backups.slice(0, 5) // Últimos 5 backups
        });

    } catch (error) {
        console.error("❌ Erro ao verificar status do backup:", error);
        res.status(500).json({
            success: false,
            error: "Erro ao verificar status do backup",
            details: error.message
        });
    }
});

// ===== TESTE DO SISTEMA DE BACKUP =====
app.post("/admin/backup/test", requireApiKey, (req, res) => {
    try {
        const apiKey = req.session.validatedApiKey || req.body.apiKey || req.query.apiKey || (req.session.user && req.session.user.apiKey ? req.session.user.apiKey : null);
        const authenticatedTenantId = req.cliente?.id || req.session?.tenantId || null;
        if (!authenticatedTenantId) {
            return res.status(401).json({ success: false, error: "Tenant não autenticado" });
        }
        const leadSystem = getLeadSystem(apiKey, authenticatedTenantId);
        const backupSystem = getBackupSystem(leadSystem, apiKey, authenticatedTenantId);

        // Criar backup de teste
        const resultado = backupSystem.createBackup("teste");

        // Listar backups após teste
        const backups = backupSystem.listBackups();

        res.json({
            success: true,
            mensagem: "Sistema de backup testado com sucesso",
            teste: {
                backupCriado: resultado.success,
                arquivo: resultado.filename,
                leadsIncluidos: leadSystem.leads.length,
                totalBackupsAposTeste: backups.length
            },
            status: "SISTEMA OPERACIONAL"
        });

    } catch (error) {
        console.error("❌ Erro no teste de backup:", error);
        res.status(500).json({
            success: false,
            error: "Falha no teste do sistema de backup",
            details: error.message
        });
    }
});

// ===== 🤖 MEUS ASSISTENTES - CRUD API =====
// NOTA: Bloco antigo (JSON file storage) removido — rotas ativas estão mais abaixo,
// usando DatabaseHelpers.getShortUrlsByApiKey() para ler da tabela short_urls.
// ===== FIM MEUS ASSISTENTES (redirecionado) =====

// ROTA CHAT.HTML
app.get("/chat.html", async (req, res) => {
    try {
        let robotName = req.query.robotName || req.query.name || "Assistente IA";
        let url = "";
        const requestedUrl = typeof req.query.url === 'string' ? req.query.url.trim() : "";
        let instructions = req.query.instructions || "";
        const wlId = typeof req.query.wlId === 'string' ? req.query.wlId.trim() : (typeof req.query.shortCode === 'string' ? req.query.shortCode.trim() : '');
        const rawAuthKey = req.session?.validatedApiKey || (req.session?.user && req.session.user.apiKey ? req.session.user.apiKey : null) || req.query.apiKey || null;

        let serverApiKey = null;
        let publicTenantId = null;
        let publicShortCode = '';
        let publicChatToken = '';
        let calHash = '';
        let trustedSalesUrl = null;
        let isPublicVisitorRoute = true;

        if (wlId) {
            const flagEnabled = process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT !== 'false'
                && (!featureFlags || typeof featureFlags.isEnabled !== 'function'
                    || featureFlags.isEnabled('FEATURE_PUBLIC_ASSISTANT_CONTEXT') !== false);
            if (!flagEnabled) {
                return res.status(503).send('<h1>Serviço temporariamente indisponível</h1>');
            }
            const ctx = await resolvePublicAssistantContext(wlId, {
                CacheManager,
                getCacheClient,
                DatabaseHelpers,
                ShortUrlGenerator,
                validateApiKey,
                schedulingManager
            });
            if (!ctx.valid) {
                return res.status(ctx.status || 404).send('Assistente não encontrado ou indisponível');
            }
            serverApiKey = ctx._internalApiKey;
            publicTenantId = ctx.tenantId || (ctx.tenant && ctx.tenant.id) || null;
            publicShortCode = wlId;
            calHash = ctx.calendarHash || '';
            trustedSalesUrl = typeof ctx.salesUrl === 'string' ? ctx.salesUrl.trim() : null;
            if (!req.query.robotName && !req.query.name) robotName = ctx.robotName;
            if (req.query.instructions === undefined) instructions = ctx.instructions;
        } else if (rawAuthKey) {
            const val = await validateApiKey(rawAuthKey);
            if (val.success) {
                const tokenResult = await issuePublicChatToken(
                    { tenantId: val.tenant.id, apiKey: rawAuthKey },
                    { CacheManager, getCacheClient }
                );
                if (!tokenResult.issued || !tokenResult.token) {
                    return res.status(503).send('Serviço temporariamente indisponível para sessão pública');
                }
                serverApiKey = rawAuthKey;
                publicTenantId = (val.tenant && val.tenant.id) || null;
                publicChatToken = tokenResult.token;
                calHash = schedulingManager ? schedulingManager.generatePublicHash(rawAuthKey) : '';
                isPublicVisitorRoute = false;
            }
        }

        if (typeof resolveSafeChatUrlPolicy === 'function') {
            const chatHtmlUrlPolicy = resolveSafeChatUrlPolicy({
                isPublicVisitor: isPublicVisitorRoute,
                trustedSalesUrl,
                requestedUrl
            });
            if (chatHtmlUrlPolicy.overrideBlocked && logger && typeof logger.warn === 'function') {
                logger.warn('[SSRF-A7B1] Ignored visitor-supplied URL in /chat.html');
            }
            url = chatHtmlUrlPolicy.url || "";
        } else if (isPublicVisitorRoute) {
            url = trustedSalesUrl || "";
        } else if (requestedUrl && /^https?:\/\/[^@\s\\]+$/i.test(requestedUrl)) {
            url = requestedUrl;
        }

        // 🎨 Buscar whitelabel do banco de dados (prioriza wlId, fallback tenant interno)
        let whitelabel = {};
        if (publicShortCode || serverApiKey) {
            try {
                let wlResult = publicShortCode ? await whitelabelManager.getConfig(publicShortCode) : null;
                if ((!wlResult || !wlResult.success || wlResult.isDefault) && serverApiKey) {
                    wlResult = await whitelabelManager.getConfig(serverApiKey);
                }
                if (wlResult && wlResult.success && !wlResult.isDefault && wlResult.settings) {
                    whitelabel = {
                        companyName: wlResult.settings.companyName || null,
                        logoUrl: wlResult.settings.logoUrl || null,
                        primaryColor: wlResult.settings.primaryColor || null,
                        secondaryColor: wlResult.settings.secondaryColor || null,
                        showPoweredBy: wlResult.settings.showPoweredBy !== false,
                        welcomeMessage: wlResult.settings.welcomeMessage || null
                    };
                    console.log(`🎨 Whitelabel carregado do banco para /chat.html (wlId=${publicShortCode || 'session'} tenant=${formatTenantLogRef(serverApiKey, publicTenantId)})`);
                }
            } catch (wlError) {
                console.warn('Não foi possível carregar whitelabel para chat.html:', wlError.message);
            }
        }

        let pageData = {};
        if (url) {
            try {
                const _chatHtmlExtractOpts = (publicTenantId || serverApiKey || publicShortCode || !isPublicVisitorRoute)
                    ? {
                        ...(publicTenantId ? { tenantId: publicTenantId } : {}),
                        ...(!publicTenantId && serverApiKey ? { apiKey: serverApiKey } : {}),
                        ...(publicShortCode ? { shortCode: publicShortCode } : {}),
                        isPublicVisitor: isPublicVisitorRoute,
                        authenticated: !isPublicVisitorRoute
                    }
                    : undefined;
                pageData = _chatHtmlExtractOpts
                    ? await extractPageData(url, _chatHtmlExtractOpts)
                    : await extractPageData(url);
            } catch (extractError) {
                console.warn('Failed to extract page data in chat.html:', extractError.message || extractError);
            }
        }

        const chatbotHTML = generateFullChatbotHTML(pageData, robotName, instructions, '', whitelabel, {
            shortCode: publicShortCode,
            publicChatToken,
            calHash
        });
        res.send(chatbotHTML);
    } catch (error) {
        logger.error('Chat.html route error:', error.message || error);
        res.status(500).send('Erro interno ao gerar chat.html');
    }
});

// ROTA CHAT-VENDEDOR (interface standalone com anexos e histórico)
app.get('/chat-vendedor', async (req, res) => {
    try {
        const wlId = typeof req.query.wlId === 'string' ? req.query.wlId.trim() : (typeof req.query.shortCode === 'string' ? req.query.shortCode.trim() : '');
        const requestedUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
        let robotName = req.query.robotName || req.query.name || 'Assistente IA';
        let instructions = req.query.instructions || '';
        let serverApiKey = null;
        let publicTenantId = null;
        let publicShortCode = '';
        let publicChatToken = '';
        let trustedSalesUrl = null;
        let isPublicVisitorRoute = true;

        if (wlId) {
            const ctx = await resolvePublicAssistantContext(wlId, {
                CacheManager,
                getCacheClient,
                DatabaseHelpers,
                ShortUrlGenerator,
                validateApiKey,
                schedulingManager
            });
            if (!ctx.valid) return res.status(ctx.status || 404).send('Assistente não encontrado ou indisponível');
            serverApiKey = ctx._internalApiKey;
            publicTenantId = ctx.tenantId || (ctx.tenant && ctx.tenant.id) || null;
            publicShortCode = wlId;
            trustedSalesUrl = typeof ctx.salesUrl === 'string' ? ctx.salesUrl.trim() : null;
            if (!req.query.robotName && !req.query.name) robotName = ctx.robotName || robotName;
            if (req.query.instructions === undefined) instructions = ctx.instructions || instructions;
        } else {
            const rawAuthKey = req.session?.validatedApiKey || (req.session?.user && req.session.user.apiKey ? req.session.user.apiKey : null) || req.query.apiKey || null;
            if (rawAuthKey) {
                const val = await validateApiKey(rawAuthKey);
                if (val.success) {
                    const tokenResult = await issuePublicChatToken(
                        { tenantId: val.tenant.id, apiKey: rawAuthKey },
                        { CacheManager, getCacheClient }
                    );
                    if (tokenResult.issued && tokenResult.token) {
                        serverApiKey = rawAuthKey;
                        publicTenantId = (val.tenant && val.tenant.id) || null;
                        publicChatToken = tokenResult.token;
                        isPublicVisitorRoute = false;
                    }
                }
            }
        }

        let url = '';
        if (typeof resolveSafeChatUrlPolicy === 'function') {
            const policy = resolveSafeChatUrlPolicy({
                isPublicVisitor: isPublicVisitorRoute,
                trustedSalesUrl,
                requestedUrl
            });
            url = policy.url || '';
        } else if (isPublicVisitorRoute) {
            url = trustedSalesUrl || '';
        }

        let pageData = {};
        if (url) {
            try {
                const opts = (publicTenantId || serverApiKey || publicShortCode || !isPublicVisitorRoute)
                    ? {
                        ...(publicTenantId ? { tenantId: publicTenantId } : {}),
                        ...(!publicTenantId && serverApiKey ? { apiKey: serverApiKey } : {}),
                        ...(publicShortCode ? { shortCode: publicShortCode } : {}),
                        isPublicVisitor: isPublicVisitorRoute,
                        authenticated: !isPublicVisitorRoute
                    }
                    : undefined;
                pageData = opts ? await extractPageData(url, opts) : await extractPageData(url);
            } catch (extractError) {
                console.warn('Failed to extract page data in chat-vendedor:', extractError.message || extractError);
            }
        }

        let whitelabel = {};
        if (publicShortCode || serverApiKey) {
            try {
                let wlResult = publicShortCode ? await whitelabelManager.getConfig(publicShortCode) : null;
                if ((!wlResult || !wlResult.success || wlResult.isDefault) && serverApiKey) {
                    wlResult = await whitelabelManager.getConfig(serverApiKey);
                }
                if (wlResult && wlResult.success && !wlResult.isDefault && wlResult.settings) {
                    whitelabel = {
                        companyName: wlResult.settings.companyName || null,
                        logoUrl: wlResult.settings.logoUrl || null,
                        primaryColor: wlResult.settings.primaryColor || null,
                        secondaryColor: wlResult.settings.secondaryColor || null,
                        showPoweredBy: wlResult.settings.showPoweredBy !== false,
                        welcomeMessage: wlResult.settings.welcomeMessage || null
                    };
                }
            } catch (wlError) {
                console.warn('Não foi possível carregar whitelabel para chat-vendedor:', wlError.message);
            }
        }

        const config = {
            robotName,
            instructions,
            shortCode: publicShortCode,
            publicChatToken,
            pageData,
            whitelabel,
            salesUrl: url
        };

        const page = require('fs').readFileSync(require('path').join(__dirname, 'public', 'chat-vendedor.html'), 'utf8');
        res.type('html').send(page.replace('__LM_CONFIG__', serializeJsonForScript(config)));
    } catch (error) {
        logger.error('Chat-vendedor route error:', error.message || error);
        res.status(500).send('Erro interno ao gerar chat-vendedor');
    }
});

const { createStandaloneChatRoutes } = require('./lib/standalone-chat-routes');
const chatVendedorStore = require('./lib/chat-vendedor-store');
app.use('/api/chat-vendedor', createStandaloneChatRoutes({
    resolvePublicAssistantContext,
    resolveFromPublicChatToken,
    resolveSafeChatUrlPolicy,
    prepareSanitizedChatPageData,
    resolveIdentityKey,
    generateAIResponse,
    DatabaseHelpers,
    validateApiKey
}));

// ROTA CHATBOT COMPLETA
app.get("/chatbot", async (req, res) => {
    try {
        let robotName = req.query.robotName || req.query.name || "Assistente IA";
        let url = "";
        const requestedUrl = typeof req.query.url === 'string' ? req.query.url.trim() : "";
        let instructions = req.query.instructions || "";
        const wlId = typeof req.query.wlId === 'string' ? req.query.wlId.trim() : (typeof req.query.shortCode === 'string' ? req.query.shortCode.trim() : '');
        const rawAuthKey = req.session?.validatedApiKey || (req.session?.user && req.session.user.apiKey ? req.session.user.apiKey : null) || req.query.apiKey || null;

        let serverApiKey = null;
        let publicTenantId = null;
        let publicShortCode = '';
        let publicChatToken = '';
        let calHash = '';
        let trustedSalesUrl = null;
        let isPublicVisitorRoute = true;

        if (wlId) {
            const flagEnabled = process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT !== 'false'
                && (!featureFlags || typeof featureFlags.isEnabled !== 'function'
                    || featureFlags.isEnabled('FEATURE_PUBLIC_ASSISTANT_CONTEXT') !== false);
            if (!flagEnabled) {
                return res.status(503).send('<h1>Serviço temporariamente indisponível</h1>');
            }
            const ctx = await resolvePublicAssistantContext(wlId, {
                CacheManager,
                getCacheClient,
                DatabaseHelpers,
                ShortUrlGenerator,
                validateApiKey,
                schedulingManager
            });
            if (!ctx.valid) {
                return res.status(ctx.status || 404).send('<h1>Assistente indisponível</h1><p>Link inválido, expirado ou desativado.</p>');
            }
            serverApiKey = ctx._internalApiKey;
            publicTenantId = ctx.tenantId || (ctx.tenant && ctx.tenant.id) || null;
            publicShortCode = wlId;
            calHash = ctx.calendarHash || '';
            trustedSalesUrl = typeof ctx.salesUrl === 'string' ? ctx.salesUrl.trim() : null;
            if (!req.query.robotName && !req.query.name) robotName = ctx.robotName;
            if (req.query.instructions === undefined) instructions = ctx.instructions;
        } else if (rawAuthKey) {
            const val = await validateApiKey(rawAuthKey);
            if (val.success) {
                const tokenResult = await issuePublicChatToken(
                    { tenantId: val.tenant.id, apiKey: rawAuthKey },
                    { CacheManager, getCacheClient }
                );
                if (!tokenResult.issued || !tokenResult.token) {
                    return res.status(503).send('Serviço temporariamente indisponível para sessão pública');
                }
                serverApiKey = rawAuthKey;
                publicTenantId = (val.tenant && val.tenant.id) || null;
                publicChatToken = tokenResult.token;
                calHash = schedulingManager ? schedulingManager.generatePublicHash(rawAuthKey) : '';
                isPublicVisitorRoute = false;
            }
        }

        const chatbotUrlPolicy = resolveSafeChatUrlPolicy({
            isPublicVisitor: isPublicVisitorRoute,
            trustedSalesUrl,
            requestedUrl
        });
        if (chatbotUrlPolicy.overrideBlocked) {
            logger.warn('[SSRF-A7B1] Ignored visitor-supplied URL in /chatbot');
        }
        url = chatbotUrlPolicy.url || "";

        // 🎨 Extrair parâmetros de whitelabel da URL
        let whitelabel = {
            companyName: req.query.wlCompany || null,
            logoUrl: req.query.wlLogo || null,
            primaryColor: req.query.wlPrimary || null,
            secondaryColor: req.query.wlSecondary || null,
            showPoweredBy: req.query.wlPoweredBy !== '0' // Default true
        };

        // 🎨 WL-MULTI-002: Se tiver wlId (assistente específico), buscar WL por ele primeiro
        if (!whitelabel.primaryColor && (publicShortCode || serverApiKey)) {
            try {
                let wlResult = null;
                // Passo 1: Tentar config específica do assistente (wlId = short_code)
                if (publicShortCode) {
                    wlResult = await whitelabelManager.getConfig(publicShortCode);
                    if (wlResult.success && !wlResult.isDefault && wlResult.settings) {
                        whitelabel = {
                            companyName: wlResult.settings.companyName || whitelabel.companyName,
                            logoUrl: wlResult.settings.logoUrl || whitelabel.logoUrl,
                            primaryColor: wlResult.settings.primaryColor || null,
                            secondaryColor: wlResult.settings.secondaryColor || null,
                            showPoweredBy: wlResult.settings.showPoweredBy !== false,
                            welcomeMessage: wlResult.settings.welcomeMessage || null
                        };
                        console.log(`🎨 Whitelabel carregado para assistente: ${publicShortCode}`);
                        wlResult = null; // Já encontrou, não precisa do fallback
                    } else {
                        wlResult = null; // Não encontrou, vai para fallback
                    }
                }
                // Passo 2: Fallback — config do tenant (resolvido no servidor)
                if (!whitelabel.primaryColor && serverApiKey) {
                    wlResult = await whitelabelManager.getConfig(serverApiKey);
                    if (wlResult && wlResult.success && !wlResult.isDefault && wlResult.settings) {
                        whitelabel = {
                            companyName: wlResult.settings.companyName || whitelabel.companyName,
                            logoUrl: wlResult.settings.logoUrl || whitelabel.logoUrl,
                            primaryColor: wlResult.settings.primaryColor || null,
                            secondaryColor: wlResult.settings.secondaryColor || null,
                            showPoweredBy: wlResult.settings.showPoweredBy !== false,
                            welcomeMessage: wlResult.settings.welcomeMessage || null
                        };
                        console.log(`🎨 Whitelabel carregado do banco para /chatbot (tenant: ${formatTenantLogRef(serverApiKey, publicTenantId)})`);
                    }
                }
            } catch (wlError) {
                console.warn('Não foi possível carregar whitelabel do banco:', wlError.message);
            }
        }

        let pageData = {};
        if (url) {
            try {
                const _chatbotExtractOpts = (publicTenantId || serverApiKey || publicShortCode || !isPublicVisitorRoute)
                    ? {
                        ...(publicTenantId ? { tenantId: publicTenantId } : {}),
                        ...(!publicTenantId && serverApiKey ? { apiKey: serverApiKey } : {}),
                        ...(publicShortCode ? { shortCode: publicShortCode } : {}),
                        isPublicVisitor: isPublicVisitorRoute,
                        authenticated: !isPublicVisitorRoute
                    }
                    : undefined;
                pageData = _chatbotExtractOpts
                    ? await extractPageData(url, _chatbotExtractOpts)
                    : await extractPageData(url);
            } catch (extractError) {
                console.warn('Failed to extract page data:', extractError.message || extractError);
            }
        }

        const html = generateFullChatbotHTML(pageData, robotName, instructions, '', whitelabel, {
            shortCode: publicShortCode,
            publicChatToken,
            calHash
        });
        res.set('Content-Type', 'text/html');
        res.send(html);
    } catch (error) {
        logger.error('Chatbot route error:', error.message || error);
        // Retorna uma mensagem de erro mais amigável para o Preview
        res.status(500).send('<h1>Internal Server Error</h1><p>Erro ao gerar chatbot. Verifique os logs do servidor.</p>');
    }
});

app.use("/public", express.static(path.join(__dirname, "public"), {
    maxAge: "1d",
    etag: true,
    lastModified: true
}));

app.use(express.static("public", {
    maxAge: "1d",
    etag: true,
    lastModified: true
}));

// ===== Analytics & Cache =====
const analytics = {
    totalRequests: 0,
    chatRequests: 0,
    extractRequests: 0,
    errors: 0,
    activeChats: new Set(),
    startTime: Date.now(),
    responseTimeHistory: [],
    successfulExtractions: 0,
    failedExtractions: 0,
    leadsCaptured: 0
};

app.use((req, res, next) => {
    const start = Date.now();
    analytics.totalRequests++;

    res.on("finish", () => {
        const responseTime = Date.now() - start;
        analytics.responseTimeHistory.push(responseTime);
        if (analytics.responseTimeHistory.length > 100) analytics.responseTimeHistory.shift();
        if (res.statusCode >= 400) analytics.errors++;
    });

    next();
});

const dataCache = new Map();
const CACHE_TTL = 30 * 60 * 1000;
const DATA_CACHE_MAX_ENTRIES = 200;
const DATA_CACHE_MAX_BYTES = 16 * 1024 * 1024;

function _dcSha256Hex(input) {
    const str = String(input || '');
    if (typeof require === 'function') {
        try {
            const c = require('crypto');
            if (c && typeof c.createHash === 'function') {
                return c.createHash('sha256').update(str).digest('hex');
            }
        } catch (_) {}
    }
    // Implementação FIPS 180-4 SHA-256 síncrona para ambientes sandbox sem crypto nativo
    const K = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
        let cp = str.charCodeAt(i);
        if (cp < 0x80) bytes.push(cp);
        else if (cp < 0x800) bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
        else if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
            const cp2 = str.charCodeAt(++i);
            cp = 0x10000 + (((cp & 0x3ff) << 10) | (cp2 & 0x3ff));
            bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
        } else {
            bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
        }
    }
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while ((bytes.length % 64) !== 56) bytes.push(0);
    const hiLen = Math.floor(bitLen / 0x100000000);
    const loLen = bitLen >>> 0;
    bytes.push((hiLen >>> 24) & 0xff, (hiLen >>> 16) & 0xff, (hiLen >>> 8) & 0xff, hiLen & 0xff);
    bytes.push((loLen >>> 24) & 0xff, (loLen >>> 16) & 0xff, (loLen >>> 8) & 0xff, loLen & 0xff);
    const rotr = (n, x) => (x >>> n) | (x << (32 - n));
    const w = new Array(64);
    for (let off = 0; off < bytes.length; off += 64) {
        for (let t = 0; t < 16; t++) {
            const p = off + t * 4;
            w[t] = ((bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3]) >>> 0;
        }
        for (let t = 16; t < 64; t++) {
            const s0 = rotr(7, w[t - 15]) ^ rotr(18, w[t - 15]) ^ (w[t - 15] >>> 3);
            const s1 = rotr(17, w[t - 2]) ^ rotr(19, w[t - 2]) ^ (w[t - 2] >>> 10);
            w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
        }
        let [a, b, c, d, e, f, g, h] = H;
        for (let t = 0; t < 64; t++) {
            const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
            const ch = (e & f) ^ ((~e) & g);
            const temp1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
            const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
            const maj = (a & b) ^ (a & c) ^ (b & c);
            const temp2 = (S0 + maj) >>> 0;
            h = g; g = f; f = e; e = (d + temp1) >>> 0;
            d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
        }
        H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
        H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return H.map(v => ('00000000' + v.toString(16)).slice(-8)).join('');
}

function canonicalizeDataCacheUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
    const trimmed = rawUrl.trim();
    if (typeof URL === 'function') {
        try {
            const parsed = new URL(trimmed);
            parsed.hash = '';
            return parsed.toString();
        } catch (_) {}
    }
    const hashIdx = trimmed.indexOf('#');
    return hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
}

function buildDataCacheDescriptor(rawUrl, options = {}) {
    const canonicalUrl = canonicalizeDataCacheUrl(rawUrl);
    if (!canonicalUrl) return null;
    const ctx = (options && typeof options === 'object') ? options : {};
    const env = (typeof process !== 'undefined' && process && process.env) ? process.env : {};

    const tenantRaw = ctx.tenantId || ctx.tenantUuid || '';
    const assistantRaw = ctx.assistantId || ctx.shortCode || ctx.chatbotId || '';
    const apiKeyRaw = (!tenantRaw && ctx.apiKey) ? String(ctx.apiKey).trim() : '';
    const isAuthenticated = ctx.authenticated === true || ctx.isPublicVisitor === false;
    const uncacheable = Boolean(isAuthenticated && !tenantRaw && !apiKeyRaw);

    const tenantScope = tenantRaw
        ? `tenant:${String(tenantRaw).trim()}`
        : (apiKeyRaw ? `key:${_dcSha256Hex(apiKeyRaw)}` : (isAuthenticated ? 'auth:unscoped' : 'public'));
    const assistantScope = String(assistantRaw).trim();
    const assistantHash = assistantScope ? _dcSha256Hex(assistantScope) : '';
    const salesScope = `${String(ctx.salesMode || '')}|${String(ctx.salesPreset || '')}`;
    const remoteFlags = [
        ctx.allowRemoteReaders !== undefined ? String(Boolean(ctx.allowRemoteReaders)) : (env.ENABLE_REMOTE_READERS || env.FEATURE_REMOTE_READERS || 'd'),
        ctx.allowGoogleCache !== undefined ? String(Boolean(ctx.allowGoogleCache)) : (env.ENABLE_GOOGLE_CACHE || 'd'),
        ctx.allowJinaReader !== undefined ? String(Boolean(ctx.allowJinaReader)) : (env.ENABLE_JINA_READER || 'd'),
        ctx.allowQueryToRemoteReaders === false
            ? '0'
            : ((ctx.allowQueryToRemoteReaders === true || env.REMOTE_READER_ALLOW_QUERY === 'true') ? '1' : '0'),
        ctx.enableOCR !== undefined ? String(Boolean(ctx.enableOCR)) : 'd',
        ctx.enableDynamic !== undefined ? String(Boolean(ctx.enableDynamic)) : 'd',
        ctx.enableFloating !== undefined ? String(Boolean(ctx.enableFloating)) : 'd'
    ].join(',');

    const hasExplicitContext = Boolean(
        tenantRaw ||
        assistantScope ||
        apiKeyRaw ||
        ctx.salesMode ||
        ctx.salesPreset ||
        ctx.allowRemoteReaders !== undefined ||
        ctx.allowGoogleCache !== undefined ||
        ctx.allowJinaReader !== undefined ||
        ctx.allowQueryToRemoteReaders !== undefined ||
        ctx.enableOCR !== undefined ||
        ctx.enableDynamic !== undefined ||
        ctx.enableFloating !== undefined ||
        ctx.authenticated !== undefined ||
        ctx.isPublicVisitor !== undefined ||
        env.ENABLE_REMOTE_READERS === 'false' ||
        env.FEATURE_REMOTE_READERS === 'false' ||
        env.ENABLE_GOOGLE_CACHE === 'false' ||
        env.ENABLE_JINA_READER === 'false' ||
        env.REMOTE_READER_ALLOW_QUERY === 'true'
    );

    const urlHash = _dcSha256Hex(canonicalUrl);
    const key = hasExplicitContext
        ? `dc_${_dcSha256Hex(JSON.stringify({ v: 'dc-v2', urlHash, tenantScope, assistantHash, salesScope, remoteFlags }))}`
        : canonicalUrl;

    return {
        key,
        canonicalUrl,
        urlHash,
        tenantScope,
        assistantHash,
        uncacheable,
        hasExplicitContext
    };
}

function cloneCachedExtractionData(value) {
    if (!value || typeof value !== 'object') return value;
    try {
        return JSON.parse(JSON.stringify(value));
    } catch (_) {
        return { ...value };
    }
}

function setCacheData(key, data, meta = null) {
    if (!key || !data || typeof data !== 'object') return false;
    if (meta && meta.uncacheable) return false;
    if (
        data.blocked ||
        data.aborted ||
        data.abortFallbacks ||
        data.partialFailure ||
        data.secondaryBlocked ||
        data.secondaryAborted ||
        data.error ||
        data.method === 'blocked' ||
        data.method === 'failed'
    ) {
        return false;
    }

    let storageKey = String(key);
    let urlHash = meta && meta.urlHash ? String(meta.urlHash) : '';
    const tenantScope = meta && meta.tenantScope ? String(meta.tenantScope) : 'public';
    const assistantHash = meta && meta.assistantHash ? String(meta.assistantHash) : '';

    if (!meta && /^https?:\/\//i.test(storageKey)) {
        storageKey = canonicalizeDataCacheUrl(storageKey);
        if (!urlHash) urlHash = _dcSha256Hex(storageKey);
    }
    if (!urlHash && typeof data.url === 'string' && data.url.trim()) {
        urlHash = _dcSha256Hex(canonicalizeDataCacheUrl(data.url));
    }

    const cloned = cloneCachedExtractionData(data);
    let entryBytes = 256;
    try {
        const serialized = JSON.stringify(cloned);
        entryBytes = serialized ? serialized.length * 2 : 256;
    } catch (_) {}

    if (entryBytes > Math.floor(DATA_CACHE_MAX_BYTES / 2)) {
        return false;
    }

    const now = Date.now();
    let totalBytes = 0;
    for (const [existingKey, existingEntry] of dataCache.entries()) {
        if (!existingEntry || (now - existingEntry.timestamp) >= CACHE_TTL) {
            dataCache.delete(existingKey);
        } else {
            totalBytes += existingEntry.bytes || 256;
        }
    }

    if (dataCache.has(storageKey)) {
        const prev = dataCache.get(storageKey);
        totalBytes = Math.max(0, totalBytes - (prev && prev.bytes ? prev.bytes : 256));
        dataCache.delete(storageKey);
    }

    while (dataCache.size >= DATA_CACHE_MAX_ENTRIES || (totalBytes + entryBytes) > DATA_CACHE_MAX_BYTES) {
        const oldestKey = dataCache.keys().next().value;
        if (oldestKey === undefined) break;
        const oldest = dataCache.get(oldestKey);
        totalBytes = Math.max(0, totalBytes - (oldest && oldest.bytes ? oldest.bytes : 256));
        dataCache.delete(oldestKey);
    }

    dataCache.set(storageKey, {
        data: cloned,
        timestamp: now,
        urlHash,
        tenantScope,
        assistantHash,
        bytes: entryBytes
    });
    return true;
}

function getCacheData(key) {
    if (!key) return null;
    let lookupKey = String(key);
    if (/^https?:\/\//i.test(lookupKey)) {
        lookupKey = canonicalizeDataCacheUrl(lookupKey);
    }
    const cached = dataCache.get(lookupKey);
    if (cached && (Date.now() - cached.timestamp) < CACHE_TTL) {
        // LRU touch on read
        dataCache.delete(lookupKey);
        dataCache.set(lookupKey, cached);
        return cloneCachedExtractionData(cached.data);
    }
    dataCache.delete(lookupKey);
    return null;
}

function invalidateDataCache(rawUrl, scope = {}) {
    const desc = buildDataCacheDescriptor(rawUrl, scope);
    if (!desc) return 0;
    const ctx = (scope && typeof scope === 'object') ? scope : {};
    const hasTenantScope = Boolean(ctx.tenantId || ctx.tenantUuid || ctx.apiKey);
    const legacyKey = desc.canonicalUrl;
    let removed = 0;

    for (const [entryKey, entry] of Array.from(dataCache.entries())) {
        const entryUrlHash = (entry && entry.urlHash)
            || (/^https?:\/\//i.test(entryKey) ? _dcSha256Hex(canonicalizeDataCacheUrl(entryKey)) : '');
        if (entryUrlHash !== desc.urlHash && entryKey !== legacyKey) continue;

        const entryTenantScope = (entry && entry.tenantScope) || 'public';
        if (hasTenantScope) {
            if (entryTenantScope !== desc.tenantScope) continue;
            if (desc.assistantHash && entry && entry.assistantHash !== desc.assistantHash) continue;
        } else {
            if (entryTenantScope !== 'public') continue;
        }

        if (dataCache.delete(entryKey)) {
            removed++;
        }
    }
    return removed;
}

// ===== Utility functions =====
function normalizeText(text) {
    return (text || "").replace(/\s+/g, " ").trim();
}

function uniqueLines(text) {
    if (!text) return "";
    const seen = new Set();
    return text.split("\n")
        .map(line => line.trim())
        .filter(Boolean)
        .filter(line => {
            if (seen.has(line)) return false;
            seen.add(line);
            return true;
        })
        .join("\n");
}

function clampSentences(text, maxSentences = 2) {
    if (!text) return "";
    const sentences = normalizeText(text).split(/(?<=[.!?])\s+/);
    return sentences.slice(0, maxSentences).join(" ");
}

/**
 * 🛡️ [V20.1-HOTFIX] Truncar string sem cortar surrogate pairs (emojis) pela metade.
 * Se o último char é um high surrogate (0xD800-0xDBFF), recua 1 posição.
 * Resolve causa secundária do erro PostgreSQL 22P02.
 */
function safeTruncate(str, maxLen) {
    if (typeof str !== 'string' || str.length <= maxLen) return str;
    let end = maxLen;
    const code = str.charCodeAt(end - 1);
    // Se o último char é high surrogate, não cortar o par
    if (code >= 0xD800 && code <= 0xDBFF) end--;
    return str.slice(0, end);
}

function extractBonuses(text) {
    if (!text) return [];
    const bonusKeywords = /(bônus|bonus|brinde|extra|grátis|template|planilha|checklist|e-book|ebook)/gi;
    const lines = String(text).split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const bonuses = [];

    for (const line of lines) {
        if (bonusKeywords.test(line) && line.length > 10 && line.length < 200) {
            bonuses.push(line);
            if (bonuses.length >= 5) break;
        }
    }
    return Array.from(new Set(bonuses));
}

// 🎯 NOVO: FUNÇÃO MODULAR PARA EXTRAIR PREÇOS (BUG-FIX-PRECO)
function extractPrices(text) {
    if (!text) return [];
    const pricePatterns = [
        /R\$\s*\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{2})?/gi,
        /\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{2})?\s*reais/gi,
        /R\$\s*\d+(?:[.,]\d+)?(?:\/(?:mês|ano|mes|dia))?/gi
    ];
    const detectedPrices = new Set();
    pricePatterns.forEach(pattern => {
        const matches = String(text).match(pattern);
        if (matches) {
            matches.forEach(price => detectedPrices.add(price.trim()));
        }
    });
    return Array.from(detectedPrices).slice(0, 10);
}

// ===== Content extraction =====
function extractCleanTextFromHTML(html) {
    try {
        const $ = cheerio.load(html || "");
        $("script, style, noscript, iframe, nav, footer, aside").remove();

        const textBlocks = [];
        const selectors = ["h1", "h2", "h3", "p", "li", "span", "div"];

        for (const selector of selectors) {
            $(selector).each((i, element) => {
                const text = normalizeText($(element).text() || "");
                if (text && text.length > 15 && text.length < 1000) {
                    textBlocks.push(text);
                }
            });
        }

        const metaDesc = $("meta[name=\"description\"]").attr("content") ||
            $("meta[property=\"og:description\"]").attr("content") || "";
        if (metaDesc && metaDesc.trim().length > 20) {
            textBlocks.unshift(normalizeText(metaDesc.trim()));
        }

        const uniqueBlocks = [...new Set(textBlocks.map(b => b.trim()).filter(Boolean))];
        return uniqueBlocks.join("\n");
    } catch (error) {
        logger.warn("extractCleanTextFromHTML error:", error.message || error);
        return "";
    }
}

// ===== Page extraction =====
async function extractPageDataWithRetry(url, maxRetries = 3, options = {}) {
    const retryStartTime = Date.now();
    let lastError = null;
    const optsObj = (options && typeof options === 'object') ? options : {};
    const externalSignal = optsObj.signal || null;
    const hasRetryOpts = Boolean(Object.keys(optsObj).length > 0);
    const retryLogUrl = (typeof formatSafeLogUrl === 'function')
        ? formatSafeLogUrl(url)
        : (typeof sanitizeLogUrl === 'function' ? sanitizeLogUrl(url) : '[url-redacted]');
    const buildRetryAborted = (code = 'ETIMEDOUT', msg = 'Tempo limite excedido ao acessar a página informada') => {
        if (typeof buildAbortedExtractionResult === 'function') {
            return buildAbortedExtractionResult(retryStartTime, msg, code);
        }
        return {
            title: '', description: '', benefits: [], testimonials: [], cta: '',
            summary: msg, cleanText: '', imagesText: [], url: '',
            extractionTime: Date.now() - retryStartTime,
            method: 'failed', aborted: true, errorCode: code, error: msg,
            bonuses_detected: [], price_detected: [],
            contatos: { telefone: [], whatsapp: [], email: [], site: [], endereco: [] }
        };
    };

    if (externalSignal && externalSignal.aborted) {
        return buildRetryAborted('ETIMEDOUT', 'Extração cancelada antes de iniciar');
    }

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        let retryTimerId = null;
        let abortLinkHandler = null;
        const attemptController = (typeof AbortController === 'function') ? new AbortController() : null;
        if (attemptController && externalSignal) {
            if (externalSignal.aborted) {
                attemptController.abort(externalSignal.reason);
            } else if (typeof externalSignal.addEventListener === 'function') {
                abortLinkHandler = () => {
                    try { attemptController.abort(externalSignal.reason); } catch (_) {}
                };
                externalSignal.addEventListener('abort', abortLinkHandler, { once: true });
            }
        }

        let extractPromise = null;
        try {
            logger.info(`Tentativa ${attempt}/${maxRetries} de extrair: ${retryLogUrl}`);

            // Timeout progressivo: 30s, 45s, 60s
            const timeout = 30000 + (attempt - 1) * 15000;
            const attemptOpts = attemptController
                ? { ...optsObj, signal: attemptController.signal }
                : (hasRetryOpts ? optsObj : undefined);

            extractPromise = attemptOpts ? extractPageData(url, attemptOpts) : extractPageData(url);
            const timeoutPromise = new Promise((_, reject) => {
                retryTimerId = setTimeout(() => {
                    const tErr = new Error(`Timeout após ${timeout / 1000}s`);
                    tErr.code = 'ETIMEDOUT';
                    tErr.aborted = true;
                    if (attemptController) {
                        try { attemptController.abort(tErr); } catch (_) {}
                    }
                    reject(tErr);
                }, timeout);
            });

            let result;
            try {
                result = await Promise.race([extractPromise, timeoutPromise]);
            } finally {
                if (retryTimerId) {
                    clearTimeout(retryTimerId);
                    retryTimerId = null;
                }
            }

            if (externalSignal && externalSignal.aborted) {
                return buildRetryAborted('ETIMEDOUT', 'Extração cancelada por timeout externo');
            }

            // URL bloqueada por SSRF ou abortada por anomalia de transporte não deve sofrer novas tentativas
            if (result && (result.blocked || result.aborted)) {
                logger.warn(`[SSRF-A7B1] Retentativas abortadas (${result.blockedCode || result.errorCode || 'SSRF_OR_TRANSPORT_ABORT'})`);
                return result;
            }

            // Verificar se a extração foi bem-sucedida
            if (result && (result.cleanText || result.title || result.description)) {
                logger.info(`✅ Extração bem-sucedida na tentativa ${attempt}`);
                return result;
            }

            throw new Error('Extração retornou dados vazios');

        } catch (error) {
            if (extractPromise && typeof extractPromise.catch === 'function') {
                extractPromise.catch(() => {});
            }
            lastError = error;
            logger.warn(`❌ Tentativa ${attempt} falhou: ${error.message}`);

            if (
                (externalSignal && externalSignal.aborted) ||
                (error && (error.aborted || error.code === 'ETIMEDOUT' || error.name === 'TimeoutError'))
            ) {
                const abortMsg = (typeof sanitizeNetworkErrorMessage === 'function')
                    ? sanitizeNetworkErrorMessage(error, 'Tempo limite excedido ao acessar a página informada')
                    : 'Tempo limite excedido ao acessar a página informada';
                return buildRetryAborted('ETIMEDOUT', abortMsg);
            }

            if (attempt < maxRetries) {
                const waitTime = 2000 * attempt; // 2s, 4s, 6s
                logger.info(`⏳ Aguardando ${waitTime / 1000}s antes da próxima tentativa...`);
                let backoffTimer = null;
                let backoffAbort = null;
                try {
                    await new Promise((resolve) => {
                        if (externalSignal && externalSignal.aborted) return resolve();
                        backoffTimer = setTimeout(resolve, waitTime);
                        if (externalSignal && typeof externalSignal.addEventListener === 'function') {
                            backoffAbort = () => {
                                if (backoffTimer) {
                                    clearTimeout(backoffTimer);
                                    backoffTimer = null;
                                }
                                resolve();
                            };
                            externalSignal.addEventListener('abort', backoffAbort, { once: true });
                        }
                    });
                } finally {
                    if (backoffTimer) {
                        clearTimeout(backoffTimer);
                        backoffTimer = null;
                    }
                    if (externalSignal && backoffAbort && typeof externalSignal.removeEventListener === 'function') {
                        externalSignal.removeEventListener('abort', backoffAbort);
                    }
                }
                if (externalSignal && externalSignal.aborted) {
                    return buildRetryAborted('ETIMEDOUT', 'Extração cancelada durante espera para nova tentativa');
                }
            }
        } finally {
            if (retryTimerId) {
                clearTimeout(retryTimerId);
                retryTimerId = null;
            }
            if (externalSignal && abortLinkHandler && typeof externalSignal.removeEventListener === 'function') {
                externalSignal.removeEventListener('abort', abortLinkHandler);
            }
        }
    }

    // Se todas as tentativas falharam, retornar fallback sem vazar query strings/credenciais nos logs
    logger.error(`❌ Todas as ${maxRetries} tentativas falharam para: ${retryLogUrl}`);
    return {
        title: "Chatbot Inteligente",
        description: "Assistente virtual pronto para ajudar",
        benefits: [],
        testimonials: [],
        cta: "",
        summary: "Este é um assistente inteligente que pode responder suas perguntas. A extração automática do conteúdo não foi possível, mas você ainda pode fazer perguntas!",
        cleanText: `Informações sobre: ${retryLogUrl}\n\nEste é um assistente virtual inteligente pronto para responder suas dúvidas.\n\nPor favor, faça sua pergunta e farei o melhor para ajudá-lo!`,
        imagesText: [],
        url: retryLogUrl,
        extractionTime: 0,
        method: "fallback",
        error: lastError ? lastError.message : "Extração falhou após múltiplas tentativas",
        bonuses_detected: [],
        price_detected: [],
        contatos: {
            telefone: [],
            whatsapp: [],
            email: [],
            site: [retryLogUrl],
            endereco: []
        }
    };
}

function buildBlockedExtractionResult(startTime, errorMessage, code = 'SSRF_BLOCKED') {
    return {
        title: "",
        description: "",
        benefits: [],
        testimonials: [],
        cta: "",
        summary: errorMessage || "URL bloqueada por política de segurança.",
        cleanText: "",
        imagesText: [],
        url: "",
        extractionTime: Date.now() - startTime,
        method: "blocked",
        blocked: true,
        blockedCode: code,
        error: errorMessage || "URL bloqueada por política de segurança.",
        bonuses_detected: [],
        price_detected: [],
        contatos: {
            telefone: [],
            whatsapp: [],
            email: [],
            site: [],
            endereco: []
        }
    };
}

function buildAbortedExtractionResult(startTime, errorMessage, code = 'EXTRACTION_ABORTED') {
    return {
        title: "",
        description: "",
        benefits: [],
        testimonials: [],
        cta: "",
        summary: errorMessage || "Não foi possível extrair dados da página.",
        cleanText: "",
        imagesText: [],
        url: "",
        extractionTime: Date.now() - startTime,
        method: "failed",
        aborted: true,
        errorCode: code,
        error: errorMessage || "Não foi possível extrair dados da página.",
        bonuses_detected: [],
        price_detected: [],
        contatos: {
            telefone: [],
            whatsapp: [],
            email: [],
            site: [],
            endereco: []
        }
    };
}

async function extractPageData(url, options = {}) {
    const startTime = Date.now();
    try {
        if (!url) throw new Error("URL is required");

        const syntaxCheck = validatePublicHttpUrlSyntax(url);
        if (!syntaxCheck.valid) {
            analytics.failedExtractions++;
            logger.warn(`[SSRF-A7B1] Extraction blocked at syntax check (${syntaxCheck.code || 'SSRF_BLOCKED'})`);
            return buildBlockedExtractionResult(startTime, syntaxCheck.error, syntaxCheck.code);
        }

        const normalizedTargetUrl = syntaxCheck.normalizedUrl;
        const _ctxOpts = (options && typeof options === 'object') ? options : {};
        const _extSignal = _ctxOpts.signal || null;
        const _isExtAborted = () => Boolean(_extSignal && _extSignal.aborted);
        const _safeLogUrl = (raw) => (typeof formatSafeLogUrl === 'function')
            ? formatSafeLogUrl(raw)
            : (typeof sanitizeLogUrl === 'function' ? sanitizeLogUrl(raw) : '[url-redacted]');
        const _buildCancelAbort = (msg = 'Tempo limite excedido ao acessar a página informada', code = 'ETIMEDOUT') =>
            buildAbortedExtractionResult(startTime, msg, code);
        if (_isExtAborted()) {
            return _buildCancelAbort('Extração cancelada antes de iniciar', 'ETIMEDOUT');
        }
        const _inlineSafeHash = (val) => {
            const str = String(val || '');
            if (typeof _dcSha256Hex === 'function') return _dcSha256Hex(str);
            if (typeof require === 'function') {
                try {
                    const c = require('crypto');
                    if (c && typeof c.createHash === 'function') {
                        return c.createHash('sha256').update(str).digest('hex');
                    }
                } catch (_) {}
            }
            // Deterministic non-reversible FNV-1a dual-lane digest fallback for minimal VM sandboxes without crypto
            let h1 = 0x811c9dc5;
            let h2 = 0x9e3779b1;
            for (let i = 0; i < str.length; i++) {
                const ch = str.charCodeAt(i);
                h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
                h2 = Math.imul(h2 ^ ((ch + i) & 0xff), 0x85ebca6b) >>> 0;
            }
            return ('00000000' + h1.toString(16)).slice(-8) + ('00000000' + h2.toString(16)).slice(-8);
        };
        const _canonLogUrl = _safeLogUrl(normalizedTargetUrl);

        const _cacheDesc = (typeof buildDataCacheDescriptor === 'function')
            ? buildDataCacheDescriptor(normalizedTargetUrl, _ctxOpts)
            : (() => {
                const _uObj = new URL(normalizedTargetUrl);
                _uObj.hash = '';
                const _canonicalUrl = _uObj.toString();
                const _env = (typeof process !== 'undefined' && process && process.env) ? process.env : {};
                const _tenantRaw = _ctxOpts.tenantId || _ctxOpts.tenantUuid || '';
                const _assistantRaw = _ctxOpts.assistantId || _ctxOpts.shortCode || _ctxOpts.chatbotId || '';
                const _apiKeyRaw = (!_tenantRaw && _ctxOpts.apiKey) ? String(_ctxOpts.apiKey).trim() : '';
                const _isAuth = _ctxOpts.authenticated === true || _ctxOpts.isPublicVisitor === false;
                const _uncacheable = Boolean(_isAuth && !_tenantRaw && !_apiKeyRaw);
                const _tenantScope = _tenantRaw
                    ? `tenant:${String(_tenantRaw).trim()}`
                    : (_apiKeyRaw ? `key:${_inlineSafeHash(_apiKeyRaw)}` : (_isAuth ? 'auth:unscoped' : 'public'));
                const _assistantScope = String(_assistantRaw).trim();
                const _assistantHash = _assistantScope ? _inlineSafeHash(_assistantScope) : '';
                const _salesScope = `${String(_ctxOpts.salesMode || '')}|${String(_ctxOpts.salesPreset || '')}`;
                const _remoteFlags = [
                    _ctxOpts.allowRemoteReaders !== undefined ? String(Boolean(_ctxOpts.allowRemoteReaders)) : (_env.ENABLE_REMOTE_READERS || _env.FEATURE_REMOTE_READERS || 'd'),
                    _ctxOpts.allowGoogleCache !== undefined ? String(Boolean(_ctxOpts.allowGoogleCache)) : (_env.ENABLE_GOOGLE_CACHE || 'd'),
                    _ctxOpts.allowJinaReader !== undefined ? String(Boolean(_ctxOpts.allowJinaReader)) : (_env.ENABLE_JINA_READER || 'd'),
                    (_ctxOpts.allowQueryToRemoteReaders === false
                        ? '0'
                        : ((_ctxOpts.allowQueryToRemoteReaders === true || _env.REMOTE_READER_ALLOW_QUERY === 'true') ? '1' : '0')),
                    _ctxOpts.enableOCR !== undefined ? String(Boolean(_ctxOpts.enableOCR)) : 'd',
                    _ctxOpts.enableDynamic !== undefined ? String(Boolean(_ctxOpts.enableDynamic)) : 'd',
                    _ctxOpts.enableFloating !== undefined ? String(Boolean(_ctxOpts.enableFloating)) : 'd'
                ].join(',');
                const _hasExplicit = Boolean(
                    _tenantRaw || _assistantScope || _apiKeyRaw ||
                    _ctxOpts.salesMode || _ctxOpts.salesPreset ||
                    _ctxOpts.allowRemoteReaders !== undefined ||
                    _ctxOpts.allowGoogleCache !== undefined ||
                    _ctxOpts.allowJinaReader !== undefined ||
                    _ctxOpts.allowQueryToRemoteReaders !== undefined ||
                    _ctxOpts.enableOCR !== undefined ||
                    _ctxOpts.enableDynamic !== undefined ||
                    _ctxOpts.enableFloating !== undefined ||
                    _ctxOpts.authenticated !== undefined ||
                    _ctxOpts.isPublicVisitor !== undefined ||
                    _env.ENABLE_REMOTE_READERS === 'false' ||
                    _env.FEATURE_REMOTE_READERS === 'false' ||
                    _env.ENABLE_GOOGLE_CACHE === 'false' ||
                    _env.ENABLE_JINA_READER === 'false' ||
                    _env.REMOTE_READER_ALLOW_QUERY === 'true'
                );
                const _urlHash = _inlineSafeHash(_canonicalUrl);
                return {
                    key: _hasExplicit
                        ? `dc_${_inlineSafeHash(JSON.stringify({ v: 'dc-v2', urlHash: _urlHash, tenantScope: _tenantScope, assistantHash: _assistantHash, salesScope: _salesScope, remoteFlags: _remoteFlags }))}`
                        : _canonicalUrl,
                    canonicalUrl: _canonicalUrl,
                    urlHash: _urlHash,
                    tenantScope: _tenantScope,
                    assistantHash: _assistantHash,
                    uncacheable: _uncacheable,
                    hasExplicitContext: _hasExplicit
                };
            })();

        const _hasExplicitContext = Boolean(_cacheDesc && _cacheDesc.hasExplicitContext);
        const cacheKey = _cacheDesc ? _cacheDesc.key : normalizedTargetUrl;
        if (_cacheDesc && !_cacheDesc.uncacheable) {
            const cached = getCacheData(cacheKey);
            if (cached) {
                logger.info(`Cache hit for ${_canonLogUrl}`);
                return cached;
            }
        }

        logger.info(`Starting extraction for: ${_canonLogUrl}`);

        const extractedData = {
            title: "",
            description: "",
            benefits: [],
            testimonials: [],
            cta: "",
            summary: "",
            cleanText: "",
            imagesText: [],
            url: normalizedTargetUrl,
            extractionTime: 0,
            method: "unknown",
            bonuses_detected: [],
            price_detected: [],
            // 🎯 NOVO: Contatos extraídos
            contatos: {
                telefone: [],
                whatsapp: [],
                email: [],
                site: [normalizedTargetUrl],
                endereco: []
            }
        };

        // ═══════════════════════════════════════════════════════════════════
        // 🔥 [V9.5 → V17.1] DETECÇÃO DE PLATAFORMA (NÃO CHECKOUT)
        // REGRA UNIVERSAL: A URL de entrada é SEMPRE a página de vendas.
        // O checkout REAL está DENTRO da página (botão de compra).
        // A heurística V9.3 buscará o link de pagamento real no HTML.
        // ═══════════════════════════════════════════════════════════════════
        try {
            const _v95Url = (normalizedTargetUrl || '').toLowerCase();
            const _knownPlatforms = [
                { pattern: 'hotmart.com', name: 'Hotmart' },
                { pattern: 'go.hotmart.com', name: 'Hotmart' },
                { pattern: 'kiwify.com.br', name: 'Kiwify' },
                { pattern: 'eduzz.com', name: 'Eduzz' },
                { pattern: 'monetizze.com.br', name: 'Monetizze' },
                { pattern: 'braip.com', name: 'Braip' },
                { pattern: 'herospark.com', name: 'HeroSpark' },
                { pattern: 'perfectpay.com.br', name: 'PerfectPay' },
                { pattern: 'greenn.com.br', name: 'Greenn' }
            ];

            const _detectedPlatform = _knownPlatforms.find(p => _v95Url.includes(p.pattern));
            if (_detectedPlatform) {
                extractedData.detectedPlatform = _detectedPlatform.name;
                console.log(`[CHECKOUT] ℹ️ Plataforma detectada: ${_detectedPlatform.name} — URL é PÁGINA DE VENDAS. Checkout será buscado DENTRO da página pela heurística V9.3.`);
                // NÃO setar checkoutLink com a URL de entrada
                // O checkout real será encontrado pela heurística V9.3 dentro do HTML
            }
        } catch (_v95DetectErr) {
            console.warn('[CHECKOUT] Erro na detecção de plataforma (sem impacto):', _v95DetectErr.message);
        }

        let html = "";
        try {
            logger.info("Attempting verified HTTP(S) + Cheerio extraction...");
            let _fetchAbortHandler = null;
            const _rawFetchPromise = safeFetchPublicUrl(normalizedTargetUrl, {
                headers: {
                    "User-Agent": "Mozilla/5.0 (compatible; LinkMagico-Bot/6.0; +https://linkmagico.app.br)",
                    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8"
                },
                timeout: 30000,
                maxRedirects: 5,
                maxBytes: 5 * 1024 * 1024,
                ...(_extSignal ? { signal: _extSignal } : {})
            });
            let fetchResult;
            if (_extSignal) {
                const _signalAbortPromise = new Promise((_, rej) => {
                    if (_extSignal.aborted) {
                        const aErr = new Error('Extração HTTP cancelada por timeout');
                        aErr.code = 'ETIMEDOUT';
                        aErr.aborted = true;
                        return rej(aErr);
                    }
                    if (typeof _extSignal.addEventListener === 'function') {
                        _fetchAbortHandler = () => {
                            const aErr = new Error('Extração HTTP cancelada por timeout');
                            aErr.code = 'ETIMEDOUT';
                            aErr.aborted = true;
                            rej(aErr);
                        };
                        _extSignal.addEventListener('abort', _fetchAbortHandler, { once: true });
                    }
                });
                try {
                    fetchResult = await Promise.race([_rawFetchPromise, _signalAbortPromise]);
                } finally {
                    if (_fetchAbortHandler && typeof _extSignal.removeEventListener === 'function') {
                        _extSignal.removeEventListener('abort', _fetchAbortHandler);
                    }
                    if (_isExtAborted() && _rawFetchPromise && typeof _rawFetchPromise.catch === 'function') {
                        _rawFetchPromise.catch(() => {});
                    }
                }
            } else {
                fetchResult = await _rawFetchPromise;
            }
            if (_isExtAborted()) {
                return _buildCancelAbort('Extração HTTP cancelada por timeout', 'ETIMEDOUT');
            }

            if (!fetchResult.ok) {
                if (fetchResult.blocked) {
                    analytics.failedExtractions++;
                    logger.warn(`[SSRF-A7B1] Extraction aborted by SSRF guard (${fetchResult.code || 'SSRF_BLOCKED'})`);
                    return buildBlockedExtractionResult(
                        startTime,
                        fetchResult.error || 'URL bloqueada por política de segurança',
                        fetchResult.code || 'SSRF_BLOCKED'
                    );
                }
                if (fetchResult.abortFallbacks) {
                    analytics.failedExtractions++;
                    logger.warn(`[SSRF-A7B1] Extraction fallbacks aborted due to transport error (${fetchResult.code || 'EXTRACTION_ABORTED'})`);
                    return buildAbortedExtractionResult(
                        startTime,
                        fetchResult.error || 'Não foi possível acessar a URL informada',
                        fetchResult.code || 'EXTRACTION_ABORTED'
                    );
                }
                logger.warn(`Verified HTTP extraction failed for ${_canonLogUrl}: ${fetchResult.code || 'FETCH_ERROR'} - ${fetchResult.error}`);
            } else {
                html = fetchResult.data || "";
                const finalUrl = fetchResult.finalUrl || normalizedTargetUrl;
                if (finalUrl && finalUrl !== normalizedTargetUrl) {
                    extractedData.url = finalUrl;
                    // 🔥 [V9.6] Preservar URL original como fallback para checkout
                    extractedData._originalUrl = normalizedTargetUrl;
                }
                extractedData.method = "axios-cheerio";
                logger.info(`Verified HTTP extraction successful, HTML length: ${String(html).length}`);
            }
        } catch (axiosError) {
            if (_isExtAborted() || (axiosError && axiosError.aborted && axiosError.code === 'ETIMEDOUT')) {
                analytics.failedExtractions++;
                return _buildCancelAbort(
                    sanitizeNetworkErrorMessage(axiosError, 'Tempo limite excedido ao acessar a página informada'),
                    'ETIMEDOUT'
                );
            }
            if (axiosError && (axiosError.blocked || axiosError.name === 'SsrfBlockedError')) {
                analytics.failedExtractions++;
                logger.warn(`[SSRF-A7B1] Extraction exception blocked (${axiosError.code || 'SSRF_BLOCKED'})`);
                return buildBlockedExtractionResult(
                    startTime,
                    axiosError.publicMessage || 'URL bloqueada por política de segurança',
                    axiosError.code || 'SSRF_BLOCKED'
                );
            }
            logger.warn(`Verified HTTP extraction exception for ${_canonLogUrl}: ${sanitizeNetworkErrorMessage(axiosError)}`);
        }

        if (html && html.length > 100) {
            try {
                const $ = cheerio.load(html);
                $("script, style, noscript, iframe").remove();

                // Title
                const titleSelectors = ["h1", "meta[property=\"og:title\"]", "meta[name=\"twitter:title\"]", "title"];
                for (const selector of titleSelectors) {
                    const el = $(selector).first();
                    const title = (el.attr && (el.attr("content") || el.text) ? (el.attr("content") || el.text()) : el.text ? el.text() : "").toString().trim();
                    if (title && title.length > 5 && title.length < 200) {
                        extractedData.title = title;
                        break;
                    }
                }

                // Description
                const descSelectors = ["meta[name=\"description\"]", "meta[property=\"og:description\"]", ".description", "article p", "main p"];
                for (const selector of descSelectors) {
                    const el = $(selector).first();
                    const desc = (el.attr && (el.attr("content") || el.text) ? (el.attr("content") || el.text()) : el.text ? el.text() : "").toString().trim();
                    if (desc && desc.length > 50 && desc.length < 1000) {
                        extractedData.description = desc;
                        break;
                    }
                }

                extractedData.cleanText = extractCleanTextFromHTML(html);

                const bodyText = $("body").text() || "";
                const summaryText = bodyText.replace(/\s+/g, " ").trim();
                const sentences = summaryText.split(/[.!?]+/).map(s => s.trim()).filter(Boolean);
                extractedData.summary = safeTruncate(sentences.slice(0, 3).join(". "), 400) + (sentences.length > 3 ? "..." : "");

                extractedData.bonuses_detected = extractBonuses(bodyText);

                // 🎯 [BUG-FIX-PRECO] Usar função modular
                extractedData.price_detected = extractPrices(bodyText);
                if (extractedData.price_detected.length > 0) {
                    logger.info(`💰 Preços detectados (Cheerio): ${extractedData.price_detected.join(', ')}`);
                }

                // 🎯 EXTRAIR CONTATOS
                extractedData.contatos = sistemaContatosAprimorado.extrairContatosAprimorado($);

                // 🎯 V14.2.1: Promover WhatsApp para campo top-level (compatibilidade com diagnóstico)
                try {
                    if (extractedData.contatos?.whatsappLinks?.length > 0) {
                        extractedData.whatsappLink = extractedData.contatos.whatsappLinks[0];
                    } else if (extractedData.contatos?.whatsapp?.length > 0) {
                        const _wpNum = extractedData.contatos.whatsapp[0].replace(/\D/g, '');
                        extractedData.whatsappLink = `https://wa.me/${_wpNum}`;
                    }
                    if (extractedData.whatsappLink) {
                        console.log(`📱 [V14.2.1] WhatsApp promovido: ${_safeLogUrl(extractedData.whatsappLink)}`);
                    }
                } catch (_wpErr) {
                    console.warn('[V14.2.1] Erro ao promover WhatsApp (sem impacto):', _wpErr.message);
                }

                // 🎯 V14.2.1: EXTRAIR FAQ (Perguntas Frequentes)
                try {
                    const faqItems = [];

                    // Seletores para diferentes frameworks de FAQ
                    const faqSelectors = [
                        { container: '.elementor-toggle-item', title: '.elementor-toggle-title', content: '.elementor-tab-content' },
                        { container: '.elementor-accordion-item', title: '.elementor-accordion-title', content: '.elementor-accordion-content' },
                        { container: 'details', title: 'summary', content: 'p' },
                        { container: '.faq-item', title: '.faq-question, .question, h3, h4', content: '.faq-answer, .answer, p' },
                        { container: '.accordion-item', title: '.accordion-header, .accordion-button', content: '.accordion-body, .accordion-collapse' },
                        { container: '[itemtype*="Question"]', title: '[itemprop="name"]', content: '[itemprop="acceptedAnswer"], [itemprop="text"]' },
                    ];

                    for (const sel of faqSelectors) {
                        $(sel.container).each((_, el) => {
                            try {
                                const q = $(el).find(sel.title).first().text().trim();
                                const a = $(el).find(sel.content).first().text().trim();
                                if (q && q.length > 5 && q.length < 500) {
                                    faqItems.push({ question: q, answer: (a || '').substring(0, 1000) });
                                }
                            } catch (_) {}
                        });
                        if (faqItems.length > 0) break;
                    }

                    // Fallback: buscar seções com perguntas em texto
                    if (faqItems.length === 0) {
                        const faqSectionSelectors = [
                            '[class*="faq"]', '[class*="duvida"]', '[class*="pergunta"]',
                            '[id*="faq"]', '[id*="duvida"]', '[id*="pergunta"]'
                        ];
                        for (const selector of faqSectionSelectors) {
                            $(selector).find('h3, h4, h5, strong, .title, dt').each((_, el) => {
                                try {
                                    const text = $(el).text().trim();
                                    if (text.endsWith('?') && text.length > 10 && text.length < 500) {
                                        faqItems.push({ question: text, answer: '' });
                                    }
                                } catch (_) {}
                            });
                            if (faqItems.length > 0) break;
                        }
                    }

                    if (faqItems.length > 0) {
                        extractedData.faq = faqItems;
                        console.log(`❓ [V14.2.1] ${faqItems.length} perguntas frequentes extraídas`);
                    }
                } catch (faqErr) {
                    console.warn('[V14.2.1] Erro na extração de FAQ (sem impacto):', faqErr.message);
                }

                // 🔗 [V9.3 CHECKOUT-SERVER] Extração server-side de checkout link via heurística
                // Protegido por feature flag + try/catch — zero impacto se falhar
                try {
                    const _ckServerEnabled = !featureFlags || !featureFlags.isEnabled || featureFlags.isEnabled('FEATURE_AUTO_CHECKOUT_DETECTION');
                    if (_ckServerEnabled) {
                        const _ckKeywordsHigh = ['comprar', 'buy', 'checkout', 'pagar', 'finalizar', 'adquirir', 'assinar', 'subscribe', 'purchase', 'order'];
                        const _ckKeywordsMed  = ['carrinho', 'cart', 'quero', 'garantir', 'inscrever', 'matricular', 'começar', 'comecar', 'start', 'pricing', 'planos', 'precos', 'preço', 'plans', 'upgrade', 'trial', 'signup', 'cadastr'];
                        const _ckPayDomains   = ['hotmart', 'kiwify', 'eduzz', 'monetizze', 'pay.', 'checkout.', 'mercadopago', 'pagar.me', 'stripe', 'paypal', 'braip', 'herospark', 'shopify', 'shopee', 'magazineluiza', 'magalu', 'casasbahia', 'americanas', 'amazon', 'aliexpress'];

                        let _ckBestLink = null;
                        let _ckBestScore = 0;

                        // 🔗 UNIVERSAL: Extrair TODOS os links da página
                        const _allDiscoveredLinks = [];
                        const _cheerioBaseUrl = extractedData.url || normalizedTargetUrl;

                        $('a[href]').each((_, el) => {
                            const _href = ($(el).attr('href') || '').trim();
                            const _text = ($(el).text() || '').toLowerCase().trim();

                            // Resolver URLs relativas contra a URL efetiva validada
                            let _resolvedHref = _href;
                            try {
                                if (_href && !/^https?:\/\//i.test(_href) && !_href.startsWith('#') && !/^(?:javascript|mailto|tel):/i.test(_href)) {
                                    _resolvedHref = new URL(_href, _cheerioBaseUrl).href;
                                }
                            } catch(_) {}

                            const _hrefSyntax = (_resolvedHref && typeof validatePublicHttpUrlSyntax === 'function')
                                ? validatePublicHttpUrlSyntax(_resolvedHref)
                                : { valid: Boolean(_resolvedHref && _resolvedHref.startsWith('http')), normalizedUrl: _resolvedHref };

                            if (!_hrefSyntax.valid) return;
                            const _safeDiscoveredHref = _hrefSyntax.normalizedUrl;

                            // Salvar TODOS os links públicos válidos descobertos
                            _allDiscoveredLinks.push({ href: _safeDiscoveredHref, text: _text.substring(0, 100) });

                            const _hrefLower = _safeDiscoveredHref.toLowerCase();

                            let _sc = 0;
                            _ckKeywordsHigh.forEach(k => { if (_text.includes(k) || _hrefLower.includes(k)) _sc += 50; });
                            _ckKeywordsMed.forEach(k =>  { if (_text.includes(k) || _hrefLower.includes(k)) _sc += 20; });
                            _ckPayDomains.forEach(d =>   { if (_hrefLower.includes(d)) _sc += 60; });

                            // V17.1 REGRA UNIVERSAL: ELIMINAR links que são a própria URL de entrada
                            try {
                                const _urlObj = new URL(_cheerioBaseUrl);
                                const _hrefObj = new URL(_safeDiscoveredHref);
                                if (_hrefObj.href === _urlObj.href) _sc = -999;
                                if (_urlObj.origin === _hrefObj.origin && _urlObj.pathname.replace(/\/$/, '') === _hrefObj.pathname.replace(/\/$/, '')) _sc = -999;
                            } catch(_) {}

                            if (_sc > _ckBestScore) { _ckBestScore = _sc; _ckBestLink = _safeDiscoveredHref; }
                        });

                        // 🔗 UNIVERSAL: Salvar TODOS os links para o pipeline
                        if (_allDiscoveredLinks.length > 0) {
                            extractedData.discoveredLinks = _allDiscoveredLinks;
                            console.log(`🔗 [DISCOVERY] ${_allDiscoveredLinks.length} links extraídos da página`);
                        }

                        // 📱 WhatsApp: detectar em TODOS os links
                        if (!extractedData.whatsappLink) {
                            const _waPatterns = ['wa.me', 'api.whatsapp.com', 'whatsapp.com/send', 'whatsapp.com/catalog'];
                            for (const _link of _allDiscoveredLinks) {
                                if (_waPatterns.some(p => (_link.href || '').toLowerCase().includes(p))) {
                                    extractedData.whatsappLink = _link.href;
                                    console.log(`📱 [DISCOVERY] WhatsApp descoberto: ${_safeLogUrl(_link.href).substring(0, 80)}`);
                                    break;
                                }
                            }
                        }

                        // 📱 WhatsApp: detectar também em onclick
                        if (!extractedData.whatsappLink) {
                            $('[onclick]').each((_, el) => {
                                if (extractedData.whatsappLink) return;
                                const onclick = ($(el).attr('onclick') || '').toLowerCase();
                                const waMatch = onclick.match(/(?:wa\.me|api\.whatsapp\.com|whatsapp\.com\/send)[^"'\s]*/i);
                                if (waMatch) {
                                    const _waSyntax = validatePublicHttpUrlSyntax('https://' + waMatch[0]);
                                    if (_waSyntax.valid) {
                                        extractedData.whatsappLink = _waSyntax.normalizedUrl;
                                        console.log(`📱 [DISCOVERY] WhatsApp via onclick: ${_safeLogUrl(extractedData.whatsappLink).substring(0, 80)}`);
                                    }
                                }
                            });
                        }

                        if (_ckBestLink && _ckBestScore >= 50 && validatePublicHttpUrlSyntax(_ckBestLink).valid) {
                            extractedData.checkoutLink = validatePublicHttpUrlSyntax(_ckBestLink).normalizedUrl;
                            extractedData.checkoutSource = 'heuristic-v93';
                            logger.info(`🔗 [CHECKOUT-SERVER] Link REAL detectado via heurística: ${_safeLogUrl(extractedData.checkoutLink).substring(0, 80)} (score: ${_ckBestScore})`);
                        }
                    }
                } catch (_ckServerErr) {
                    logger.warn('⚠️ [CHECKOUT-SERVER] Erro na detecção (sem impacto):', _ckServerErr.message);
                }

                logger.info(`Cheerio extraction completed for ${_canonLogUrl}`);
                analytics.successfulExtractions++;
            } catch (cheerioError) {
                logger.warn(`Cheerio parsing failed: ${cheerioError.message || cheerioError}`);
                analytics.failedExtractions++;
            }
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🔍 [RSC-LINK-SCAN] Scan de links no HTML bruto (RSC/JSON/Next.js)
        // SPAs como innerai.com embarcam links como JSON: "link":"/pricing"
        // O cheerio $('a[href]') NÃO encontra esses links
        // Roda APÓS cheerio, ANTES do Puppeteer — custo zero (regex no string)
        // SÓ executa se checkout ainda não foi encontrado
        // ═══════════════════════════════════════════════════════════════════
        try {
            if (!extractedData.checkoutLink && html && html.length > 0) {
                const _rscPatterns = [
                    /"(?:link|href|url)"\s*:\s*"(https?:\/\/[^"]+(?:pricing|planos|plans|subscribe|assinar|pagamento|checkout|buy|comprar|pay)[^"]*)"/gi,
                    /"(?:link|href|url)"\s*:\s*"(\/[^"]*(?:pricing|planos|plans|subscribe|assinar|pagamento|checkout|buy|comprar|pay)[^"]*)"/gi,
                    /href\s*=\s*["']((?:https?:\/\/)?[^"']*(?:pricing|planos|plans|subscribe|assinar|pagamento|checkout|buy|comprar|pay)[^"']*)["']/gi
                ];
                const _rscCandidates = [];
                const _rscBaseUrl = extractedData.url || normalizedTargetUrl;
                for (const pattern of _rscPatterns) {
                    let match;
                    while ((match = pattern.exec(html)) !== null && _rscCandidates.length < 10) {
                        let _rscUrl = match[1];
                        if (_rscUrl.startsWith('/') && _rscBaseUrl) {
                            try { _rscUrl = new URL(_rscUrl, _rscBaseUrl).href; } catch (_) {}
                        }
                        const _rscSyntax = _rscUrl ? validatePublicHttpUrlSyntax(_rscUrl) : { valid: false };
                        if (_rscSyntax.valid && !_rscCandidates.includes(_rscSyntax.normalizedUrl)) {
                            if (!/\.(js|css|png|jpg|svg|woff|ttf|json)$/i.test(_rscSyntax.parsedUrl.pathname || '')) {
                                _rscCandidates.push(_rscSyntax.normalizedUrl);
                            }
                        }
                    }
                }
                if (_rscCandidates.length > 0) {
                    extractedData.checkoutLink = _rscCandidates[0];
                    extractedData._checkoutSource = 'rsc_link_scan';
                    console.log('[RSC-LINK-SCAN] ✅ Checkout no HTML bruto: ' + _safeLogUrl(extractedData.checkoutLink).substring(0, 80));
                    console.log('[RSC-LINK-SCAN] 📊 Candidatos: ' + JSON.stringify(_rscCandidates.slice(0, 5).map(_safeLogUrl)));
                } else {
                    console.log('[RSC-LINK-SCAN] ⏩ Nenhum link de conversão no HTML bruto');
                }
            }
        } catch (_rscErr) {
            console.warn('[RSC-LINK-SCAN] ⚠️ Falhou (sem impacto):', _rscErr.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🔒 PER-REQUEST PUPPETEER LOCK — Impede cascata dentro da mesma request
        // Apenas 1 execução de Puppeteer por chamada a extractPageData()
        // ═══════════════════════════════════════════════════════════════════
        let _puppeteerUsedInRequest = false;

        // 🎯 HEURÍSTICA DE ATIVAÇÃO — Puppeteer como ÚLTIMO RECURSO
        // Se já tem dados suficientes, não gasta memória com Puppeteer
        const _hasCheckout = !!extractedData.checkoutLink;
        const _hasWA = !!extractedData.whatsappLink || (extractedData.contatos?.whatsappLinks?.length > 0);
        const _hasContent = (extractedData.cleanText || '').length > 500;
        const _estimatedScore = (_hasCheckout ? 40 : 0) + (_hasContent ? 30 : 0) + (_hasWA ? 15 : 0);
        const _skipPuppeteerHeuristic = _estimatedScore >= 70;

        if (_skipPuppeteerHeuristic) {
            console.log(`[PUPPETEER] ⏩ Skip por heurística — score estimado=${_estimatedScore} (checkout=${_hasCheckout}, wa=${_hasWA}, content=${_hasContent})`);
        }

        // Puppeteer fallback
        const minAcceptableLength = 200;
        const _ppClientLegacy = _puppeteerExtractor ? require('./lib/puppeteer-client') : null;
        if (!_skipPuppeteerHeuristic && (!extractedData.cleanText || extractedData.cleanText.length < minAcceptableLength) && _ppClientLegacy && _ppClientLegacy.isAvailable()) {
            // 🛡️ OOM GUARD — Pular Puppeteer se memória crítica
            if (_isMemoryCritical()) {
                const _mem = _getMemoryUsage();
                logger.warn(`[OOM-GUARD] ⚠️ Memória alta (${_mem.rss}MB) — pulando Puppeteer fallback`);
            } else if (_isExtAborted()) {
                return _buildCancelAbort('Extração Puppeteer cancelada antes de iniciar', 'ETIMEDOUT');
            } else {
            _puppeteerUsedInRequest = true;
            logger.info("Trying Puppeteer (via client) for dynamic rendering...");
            let browser = null;
            let page = null;
            let _ppLegacyAbortHandler = null;
            try {
                browser = await _ppClientLegacy.getBrowser();
                if (!browser) throw new Error('Browser não disponível');
                if (_isExtAborted()) {
                    return _buildCancelAbort('Extração Puppeteer cancelada antes de abrir página', 'ETIMEDOUT');
                }
                page = await browser.newPage();
                if (_extSignal && typeof _extSignal.addEventListener === 'function') {
                    _ppLegacyAbortHandler = () => {
                        if (page) {
                            const closingPage = page;
                            page = null;
                            Promise.resolve(closingPage.close()).catch(() => {});
                        }
                    };
                    _extSignal.addEventListener('abort', _ppLegacyAbortHandler, { once: true });
                    if (_extSignal.aborted) {
                        _ppLegacyAbortHandler();
                        return _buildCancelAbort('Extração Puppeteer cancelada por timeout', 'ETIMEDOUT');
                    }
                }
                await page.setUserAgent("Mozilla/5.0 (compatible; LinkMagico-Bot/6.0)");
                await page.setRequestInterception(true);
                const _ssrfHandler1 = require('./lib/puppeteer-ssrf-interceptor').createSsrfInterceptionHandler();
                page.on("request", _ssrfHandler1);

                let _legacyGotoAborted = null;
                try {
                    const _ppTargetUrl = extractedData.url || normalizedTargetUrl;
                    await page.goto(_ppTargetUrl, { waitUntil: "domcontentloaded", timeout: 25000 });
                } catch (gotoErr) {
                    if (_isExtAborted()) {
                        return _buildCancelAbort('Extração Puppeteer cancelada durante navegação', 'ETIMEDOUT');
                    }
                    if (gotoErr && (gotoErr.blocked || gotoErr.name === 'SsrfBlockedError')) {
                        analytics.failedExtractions++;
                        logger.warn(`[SSRF-A7B2A] Puppeteer navigation blocked (${gotoErr.code || 'SSRF_BLOCKED'})`);
                        return buildBlockedExtractionResult(
                            startTime,
                            gotoErr.publicMessage || 'URL bloqueada por política de segurança',
                            gotoErr.code || 'SSRF_BLOCKED'
                        );
                    }
                    if (gotoErr && (gotoErr.aborted || gotoErr.code === 'ETIMEDOUT' || gotoErr.code === 'ERR_TOO_MANY_REDIRECTS' || gotoErr.name === 'TimeoutError')) {
                        _legacyGotoAborted = gotoErr;
                        analytics.failedExtractions++;
                        logger.warn(`[SSRF-A7B2A] Puppeteer navigation aborted/timeout (${gotoErr.code || 'ETIMEDOUT'})`);
                        return buildAbortedExtractionResult(
                            startTime,
                            sanitizeNetworkErrorMessage(gotoErr, 'Tempo limite excedido ao acessar a página informada'),
                            gotoErr.code === 'ERR_TOO_MANY_REDIRECTS' ? 'ERR_TOO_MANY_REDIRECTS' : 'ETIMEDOUT'
                        );
                    }
                    logger.warn("Puppeteer goto failed:", gotoErr.message || gotoErr);
                }
                if (_isExtAborted() || !page) {
                    return _buildCancelAbort('Extração Puppeteer cancelada após navegação', 'ETIMEDOUT');
                }

                try {
                    await page.evaluate(async () => {
                        await new Promise((resolve) => {
                            let totalHeight = 0;
                            const distance = 100;
                            const timer = setInterval(() => {
                                const scrollHeight = document.body.scrollHeight;
                                window.scrollBy(0, distance);
                                totalHeight += distance;

                                if (totalHeight >= scrollHeight || totalHeight > 3000) {
                                    clearInterval(timer);
                                    resolve();
                                }
                            }, 100);
                        });
                    });
                } catch (scrollErr) {
                    if (_isExtAborted()) {
                        return _buildCancelAbort('Extração Puppeteer cancelada durante scroll', 'ETIMEDOUT');
                    }
                    logger.warn("Puppeteer scroll failed:", scrollErr.message || scrollErr);
                }
                if (_isExtAborted() || !page) {
                    return _buildCancelAbort('Extração Puppeteer cancelada antes de ler DOM', 'ETIMEDOUT');
                }

                const content = await page.content();
                const puppeteerData = await page.evaluate(() => {
                    const metaDescription = document.querySelector("meta[name=\"description\"]")?.content ||
                        document.querySelector("meta[property=\"og:description\"]")?.content || "";
                    const title = document.querySelector("title")?.textContent ||
                        document.querySelector("h1")?.textContent || "";
                    return { metaDescription, title };
                });
                if (_isExtAborted()) {
                    return _buildCancelAbort('Extração Puppeteer cancelada — resultado descartado', 'ETIMEDOUT');
                }

                const finalText = extractCleanTextFromHTML(content);

                if (finalText && finalText.length > extractedData.cleanText.length) {
                    extractedData.cleanText = finalText;
                    extractedData.method = "puppeteer";
                    if (!extractedData.title && puppeteerData.title) extractedData.title = safeTruncate(puppeteerData.title, 200);
                    if (!extractedData.description && puppeteerData.metaDescription) extractedData.description = safeTruncate(puppeteerData.metaDescription, 500);
                    const sents = finalText.split(/[.!?]+/).map(s => s.trim()).filter(Boolean);
                    if (!extractedData.summary && sents.length) extractedData.summary = safeTruncate(sents.slice(0, 3).join(". "), 400) + (sents.length > 3 ? "..." : "");
                    extractedData.bonuses_detected = extractBonuses(finalText);
                    // 🎯 [BUG-FIX-PRECO] Atualizar preços no Puppeteer
                    extractedData.price_detected = extractPrices(finalText);
                    analytics.successfulExtractions++;
                }

                // ═══════════════════════════════════════════════════════
                // 🔍 [CONVERSION-SCAN] Fase 2: Links de conversão no DOM renderizado
                // Leve: querySelectorAll('a[href]') + regex — SEM getComputedStyle/innerText
                // Roda DENTRO da page já aberta (custo zero) com timeout 300ms
                // SÓ executa se checkout ou WA ainda não foi encontrado
                // ═══════════════════════════════════════════════════════
                try {
                    const _csNeedCheckout = !extractedData.checkoutLink;
                    const _csNeedWA = !extractedData.whatsappLink && !(extractedData.contatos?.whatsappLinks?.length > 0);
                    if ((_csNeedCheckout || _csNeedWA) && page) {
                        const _csScanPromise = page.evaluate(() => {
                            const r = { checkoutCandidates: [], whatsappCandidates: [], scanned: 0 };
                            const MAX = 50;
                            const anchors = document.querySelectorAll('a[href]');
                            for (const a of anchors) {
                                if (r.scanned >= MAX) break;
                                const href = (a.href || '').trim();
                                if (!href || !href.startsWith('http')) continue;
                                r.scanned++;
                                const h = href.toLowerCase();
                                if (/wa\.me|api\.whatsapp\.com|whatsapp\.com\/send|whatsapp\.com\/catalog/.test(h)) {
                                    r.whatsappCandidates.push(href);
                                } else if (/checkout|pay\.|buy\b|hotmart|eduzz|kiwify|monetizze|braip|herospark|perfectpay|greenn|pepper|pagamento|planos|pricing/.test(h)) {
                                    r.checkoutCandidates.push(href);
                                }
                            }
                            // Botões com data-href ou onclick contendo links
                            const buttons = document.querySelectorAll('button[onclick], [role="button"][onclick], button[data-href], [role="button"][data-href], button[data-url], [role="button"][data-url]');
                            for (const btn of buttons) {
                                if (r.scanned >= MAX) break;
                                const onclick = btn.getAttribute('onclick') || '';
                                const dataHref = btn.getAttribute('data-href') || btn.getAttribute('data-url') || '';
                                const combined = (onclick + ' ' + dataHref).toLowerCase();
                                if (!combined || combined.length < 5) continue;
                                r.scanned++;
                                const waMatch = combined.match(/(https?:\/\/[^\s"']+(?:wa\.me|whatsapp)[^\s"']*)/i);
                                if (waMatch) r.whatsappCandidates.push(waMatch[1]);
                                const ckMatch = combined.match(/(https?:\/\/[^\s"']+(?:checkout|pay|hotmart|eduzz|kiwify|monetizze|braip)[^\s"']*)/i);
                                if (ckMatch) r.checkoutCandidates.push(ckMatch[1]);
                            }
                            return r;
                        });
                        let _csTimerId = null;
                        const _csTimeout = new Promise((_, rej) => {
                            _csTimerId = setTimeout(() => rej(new Error('CONVERSION-SCAN timeout 300ms')), 300);
                        });
                        if (_csScanPromise && typeof _csScanPromise.catch === 'function') {
                            _csScanPromise.catch(() => {});
                        }
                        let _csResult;
                        try {
                            _csResult = await Promise.race([_csScanPromise, _csTimeout]);
                        } finally {
                            if (_csTimerId) {
                                clearTimeout(_csTimerId);
                                _csTimerId = null;
                            }
                        }
                        if (_isExtAborted()) {
                            return _buildCancelAbort('Extração Puppeteer cancelada durante conversion scan', 'ETIMEDOUT');
                        }

                        console.log(`[CONVERSION-SCAN] 🔍 scanned=${_csResult.scanned} | checkoutCandidates=${_csResult.checkoutCandidates.length} | whatsappCandidates=${_csResult.whatsappCandidates.length}`);

                        // Injetar APENAS se ausente e URL pública HTTP/HTTPS válida (nunca sobrescreve)
                        if (_csNeedCheckout && _csResult.checkoutCandidates.length > 0) {
                            const _validCk = _csResult.checkoutCandidates.map(c => validatePublicHttpUrlSyntax(c)).find(r => r.valid);
                            if (_validCk) {
                                extractedData.checkoutLink = _validCk.normalizedUrl;
                                extractedData._checkoutSource = 'conversion_scan';
                                console.log(`[CONVERSION-SCAN] ✅ Checkout descoberto: ${_safeLogUrl(extractedData.checkoutLink).substring(0, 80)}`);
                            }
                        }
                        if (_csNeedWA && _csResult.whatsappCandidates.length > 0) {
                            const _validWa = _csResult.whatsappCandidates.map(w => validatePublicHttpUrlSyntax(w)).find(r => r.valid);
                            if (_validWa) {
                                extractedData.whatsappLink = _validWa.normalizedUrl;
                                if (!extractedData.contatos) extractedData.contatos = {};
                                if (!extractedData.contatos.whatsappLinks) extractedData.contatos.whatsappLinks = [];
                                if (!extractedData.contatos.whatsappLinks.includes(_validWa.normalizedUrl)) {
                                    extractedData.contatos.whatsappLinks.push(_validWa.normalizedUrl);
                                }
                                console.log(`[CONVERSION-SCAN] ✅ WhatsApp descoberto: ${_safeLogUrl(extractedData.whatsappLink).substring(0, 80)}`);
                            }
                        }
                        // Salvar todos os candidatos no extractedData (metadata, sem promoção)
                        extractedData._conversionScan = {
                            scanned: _csResult.scanned,
                            checkoutCandidates: _csResult.checkoutCandidates.slice(0, 5),
                            whatsappCandidates: _csResult.whatsappCandidates.slice(0, 5)
                        };
                    } else {
                        console.log(`[CONVERSION-SCAN] ⏩ Skip — checkout=${!!extractedData.checkoutLink} wa=${!!extractedData.whatsappLink}`);
                    }
                } catch (_csErr) {
                    console.warn('[CONVERSION-SCAN] ⚠️ Falhou (sem impacto):', _csErr.message);
                }

            } catch (puppeteerErr) {
                if (_isExtAborted()) {
                    return _buildCancelAbort('Extração Puppeteer cancelada por timeout', 'ETIMEDOUT');
                }
                logger.warn("Puppeteer extraction failed:", puppeteerErr.message || puppeteerErr);
                analytics.failedExtractions++;
            } finally {
                if (_extSignal && _ppLegacyAbortHandler && typeof _extSignal.removeEventListener === 'function') {
                    _extSignal.removeEventListener('abort', _ppLegacyAbortHandler);
                }
                _ppLegacyAbortHandler = null;
                // 🧹 Liberação agressiva — fechar página + anular referência
                try {
                    if (page) {
                        const closingPage = page;
                        page = null;
                        await closingPage.close();
                    }
                } catch (e) { }
            }
            } // fecha else do OOM GUARD
        }

        // 🚀 ENHANCED EXTRACTION: OCR + Dynamic Content + Floating Elements
        // ⏱️ Wrapped with timeout to prevent blocking
        // 🛡️ Curto-circuito TRIPLO: WA já encontrado / score alto / Puppeteer já usado
        const _alreadyHasWhatsApp = extractedData?.contatos?.whatsappLinks?.length > 0;
        const _skipEnhanced = _alreadyHasWhatsApp && extractedData.cleanText && extractedData.cleanText.length > minAcceptableLength;
        const _skipByPuppeteerLock = _puppeteerUsedInRequest;
        const _skipByScore = _skipPuppeteerHeuristic;

        if (_skipEnhanced) {
            console.log('[ENHANCED] ⏩ Skip — WA já encontrado no estático + conteúdo suficiente');
        } else if (_skipByPuppeteerLock) {
            console.log('[ENHANCED] ⏩ Skip — Puppeteer já usado nesta request (anti-cascata)');
        } else if (_skipByScore) {
            console.log(`[ENHANCED] ⏩ Skip — score estimado=${_estimatedScore} >= 70`);
        }
        if (_isExtAborted()) {
            return _buildCancelAbort('Extração cancelada antes do estágio aprimorado', 'ETIMEDOUT');
        }
        const _enhancedTargetUrl = (!extractedData.blocked && !extractedData.aborted)
            ? (extractedData.url || normalizedTargetUrl)
            : null;
        if (enhancedExtractor && _enhancedTargetUrl && !_skipEnhanced && !_skipByPuppeteerLock && !_skipByScore) {
            let _enhTimeoutId = null;
            let _enhAbortLink = null;
            const _enhController = (typeof AbortController === 'function') ? new AbortController() : null;
            if (_enhController && _extSignal) {
                if (_extSignal.aborted) {
                    _enhController.abort(_extSignal.reason);
                } else if (typeof _extSignal.addEventListener === 'function') {
                    _enhAbortLink = () => {
                        try { _enhController.abort(_extSignal.reason); } catch (_) {}
                    };
                    _extSignal.addEventListener('abort', _enhAbortLink, { once: true });
                }
            }
            let enhancedPromise = null;
            try {
                // 🛡️ OOM GUARD
                if (_isMemoryCritical()) {
                    const _mem2 = _getMemoryUsage();
                    logger.warn(`[OOM-GUARD] ⚠️ Memória alta (${_mem2.rss}MB) — pulando Enhanced Extraction`);
                    throw new Error(`OOM-GUARD: ${_mem2.rss}MB`);
                }

                logger.info(`🚀 [ENHANCED] Starting enhanced extraction for ${_safeLogUrl(_enhancedTargetUrl)}`);

                // Timeout de 15 segundos propagado cooperativamente via timeout + AbortSignal
                const _enhOpts = {
                    enableOCR: _ctxOpts.enableOCR !== undefined ? Boolean(_ctxOpts.enableOCR) : true,
                    maxOCRImages: 2, // 🔴 Reduzido de 3 para 2 (512MB safe)
                    enableFloating: _ctxOpts.enableFloating !== undefined ? Boolean(_ctxOpts.enableFloating) : true,
                    enableDynamic: _ctxOpts.enableDynamic !== undefined ? Boolean(_ctxOpts.enableDynamic) : true,
                    timeout: 15000,
                    ...(_enhController ? { signal: _enhController.signal } : (_extSignal ? { signal: _extSignal } : {}))
                };
                const _enhancedFn = () => {
                    if ((_enhController && _enhController.signal.aborted) || _isExtAborted()) {
                        const cancelledErr = new Error('Enhanced extraction cancelada antes de iniciar na fila');
                        cancelledErr.code = 'ETIMEDOUT';
                        cancelledErr.aborted = true;
                        return Promise.reject(cancelledErr);
                    }
                    return enhancedExtractor.extractComplete(_enhancedTargetUrl, _enhOpts);
                };

                // Wrappear com concurrency limiter (se disponível)
                enhancedPromise = _concurrencyLimiter
                    ? _concurrencyLimiter(_enhancedFn)
                    : _enhancedFn();

                const timeoutPromise = new Promise((_, reject) => {
                    _enhTimeoutId = setTimeout(() => {
                        const tErr = new Error('Enhanced extraction timeout (15s)');
                        tErr.code = 'ETIMEDOUT';
                        tErr.aborted = true;
                        if (_enhController) {
                            try { _enhController.abort(tErr); } catch (_) {}
                        }
                        reject(tErr);
                    }, 15000);
                });

                let enhancedContent;
                try {
                    enhancedContent = await Promise.race([enhancedPromise, timeoutPromise]);
                } finally {
                    if (_enhTimeoutId) {
                        clearTimeout(_enhTimeoutId);
                        _enhTimeoutId = null;
                    }
                }
                if ((_enhController && _enhController.signal.aborted) || _isExtAborted()) {
                    return _buildCancelAbort('Tempo limite excedido ao acessar a página informada', 'ETIMEDOUT');
                }

                if (enhancedContent && enhancedContent.blocked) {
                    analytics.failedExtractions++;
                    logger.warn(`[SSRF-A7B2A] Enhanced extraction blocked (${enhancedContent.blockedCode || 'SSRF_BLOCKED'})`);
                    return buildBlockedExtractionResult(
                        startTime,
                        (enhancedContent.errors && enhancedContent.errors[0]) || 'URL bloqueada por política de segurança',
                        enhancedContent.blockedCode || 'SSRF_BLOCKED'
                    );
                }

                if (enhancedContent && (enhancedContent.aborted || enhancedContent.abortFallbacks)) {
                    analytics.failedExtractions++;
                    logger.warn(`[SSRF-A7B2A] Enhanced extraction aborted (${enhancedContent.errorCode || 'EXTRACTION_ABORTED'})`);
                    return buildAbortedExtractionResult(
                        startTime,
                        (enhancedContent.errors && enhancedContent.errors[0]) || 'Não foi possível extrair os dados da página',
                        enhancedContent.errorCode || 'EXTRACTION_ABORTED'
                    );
                }

                if (enhancedContent && typeof enhancedContent.url === 'string' && enhancedContent.url.trim()) {
                    const _enhSyntax = validatePublicHttpUrlSyntax(enhancedContent.url);
                    if (_enhSyntax.valid) {
                        extractedData.url = _enhSyntax.normalizedUrl;
                    }
                }

                // Merge enhanced content with existing data
                if (enhancedContent.ocrText && enhancedContent.ocrText.length > 20) {
                    extractedData.cleanText += '\n\n[CONTEÚDO EXTRAÍDO DE IMAGENS]\n' + enhancedContent.ocrText;
                    extractedData.imagesText = [enhancedContent.ocrText];
                    logger.info(`✅ [ENHANCED] OCR: ${enhancedContent.processedImages} imagens processadas`);
                }

                if (enhancedContent.floatingContent && enhancedContent.floatingContent.length > 20) {
                    extractedData.cleanText += '\n\n[ELEMENTOS DINÂMICOS/FLUTUANTES]\n' + enhancedContent.floatingContent;
                    logger.info(`✅ [ENHANCED] Floating elements captured`);
                }

                if (enhancedContent.iframeContent && enhancedContent.iframeContent.length > 20) {
                    extractedData.cleanText += '\n\n[CONTEÚDO DE IFRAMES]\n' + enhancedContent.iframeContent;
                    logger.info(`✅ [ENHANCED] Iframe content captured`);
                }

                // Use dynamic text if it's more complete
                if (enhancedContent.dynamicText && enhancedContent.dynamicText.length > extractedData.cleanText.length * 1.2) {
                    extractedData.cleanText = enhancedContent.dynamicText;
                    extractedData.method = 'enhanced-extraction';
                    logger.info(`✅ [ENHANCED] Using enhanced dynamic text (${enhancedContent.dynamicText.length} chars)`);
                }

                extractedData.enhancedExtraction = {
                    ocrTextLength: enhancedContent.ocrText?.length || 0,
                    floatingContentLength: enhancedContent.floatingContent?.length || 0,
                    iframeContentLength: enhancedContent.iframeContent?.length || 0,
                    processedImages: enhancedContent.processedImages || 0,
                    extractionTime: enhancedContent.extractionTime || 0
                };

                // 🎯 [BUG-FIX-PRECO] Atualizar preços nno Enhanced Extractor (OCR/Floating)
                if (extractedData.cleanText) {
                    const enhancedPrices = extractPrices(extractedData.cleanText);
                    if (enhancedPrices.length > extractedData.price_detected.length) {
                        extractedData.price_detected = enhancedPrices;
                        logger.info(`💰 [ENHANCED] Preços atualizados via OCR/Dynamic: ${enhancedPrices.length} encontrados`);
                    }
                }

                // 📱 [P3 WIDGET-WA] Merge WhatsApp links detectados no DOM renderizado
                // Cobre classe "Widget externo" — CTAs injetados pós-render via JS
                try {
                    const _enhWaLinks = (enhancedContent.whatsappLinks || [])
                        .map(item => {
                            if (!item || !item.visible || typeof item.href !== 'string') return null;
                            const syn = validatePublicHttpUrlSyntax(item.href);
                            if (!syn.valid) return null;
                            return { ...item, href: syn.normalizedUrl };
                        })
                        .filter(Boolean);
                    if (_enhWaLinks.length > 0) {
                        // Garantir estrutura de contatos
                        if (!extractedData.contatos) extractedData.contatos = {};
                        if (!extractedData.contatos.whatsappLinks) extractedData.contatos.whatsappLinks = [];

                        let _waAdded = 0;
                        for (const waItem of _enhWaLinks) {
                            const href = waItem.href;
                            if (!extractedData.contatos.whatsappLinks.includes(href)) {
                                extractedData.contatos.whatsappLinks.push(href);
                                _waAdded++;
                            }
                        }

                        // Promover melhor WA para top-level (se ainda não tem)
                        if (!extractedData.whatsappLink && _waAdded > 0) {
                            // Prioridade: fixed/floating > above fold > outros
                            const _bestWA = _enhWaLinks.find(l => l.visible && l.isFixed)
                                || _enhWaLinks.find(l => l.visible && l.aboveFold)
                                || _enhWaLinks.find(l => l.visible);
                            if (_bestWA) {
                                extractedData.whatsappLink = _bestWA.href;
                                console.log(`📱 [ENHANCED-WA] WhatsApp promovido do DOM: ${_safeLogUrl(_bestWA.href).substring(0, 80)} (fixed=${_bestWA.isFixed}, aboveFold=${_bestWA.aboveFold})`);
                            }
                        }

                        if (_waAdded > 0) {
                            console.log(`📱 [ENHANCED-WA] ${_waAdded} links WA do DOM mesclados nos contatos`);
                        }
                    }
                } catch (_enhWaErr) {
                    console.warn('📱 [ENHANCED-WA] Erro no merge (sem impacto):', _enhWaErr.message);
                }

            } catch (enhancedError) {
                if (enhancedPromise && typeof enhancedPromise.catch === 'function') {
                    enhancedPromise.catch(() => {});
                }
                if (_enhController && !_enhController.signal.aborted && _isExtAborted()) {
                    try { _enhController.abort(enhancedError); } catch (_) {}
                }
                if (enhancedError && (enhancedError.blocked || enhancedError.name === 'SsrfBlockedError')) {
                    analytics.failedExtractions++;
                    logger.warn(`[SSRF-A7B2A] Enhanced extraction blocked (${enhancedError.code || 'SSRF_BLOCKED'})`);
                    return buildBlockedExtractionResult(
                        startTime,
                        enhancedError.publicMessage || 'URL bloqueada por política de segurança',
                        enhancedError.code || 'SSRF_BLOCKED'
                    );
                }
                if (
                    _isExtAborted() ||
                    (enhancedError &&
                    (enhancedError.aborted ||
                        enhancedError.code === 'ETIMEDOUT' ||
                        enhancedError.code === 'ESOCKETTIMEDOUT' ||
                        enhancedError.code === 'ERR_REQUEST_TIMEOUT' ||
                        enhancedError.code === 'ERR_TOO_MANY_REDIRECTS' ||
                        enhancedError.name === 'TimeoutError'))
                ) {
                    analytics.failedExtractions++;
                    const _enhAbortCode = enhancedError && enhancedError.code === 'ERR_TOO_MANY_REDIRECTS'
                        ? 'ERR_TOO_MANY_REDIRECTS'
                        : (enhancedError && enhancedError.code && enhancedError.code !== 'TimeoutError' ? enhancedError.code : 'ETIMEDOUT');
                    logger.warn(`[SSRF-A7B2A] Enhanced extraction aborted (${_enhAbortCode}) — interrompendo cascata`);
                    return buildAbortedExtractionResult(
                        startTime,
                        sanitizeNetworkErrorMessage(enhancedError, 'Tempo limite excedido ao acessar a página informada'),
                        _enhAbortCode
                    );
                }
                logger.warn(`⚠️ [ENHANCED] Enhanced extraction failed, continuing with basic: ${enhancedError.message}`);
                // Não interrompe o fluxo em erro não-abortivo — continua com extração básica
            } finally {
                if (_enhTimeoutId) {
                    clearTimeout(_enhTimeoutId);
                    _enhTimeoutId = null;
                }
                if (_extSignal && _enhAbortLink && typeof _extSignal.removeEventListener === 'function') {
                    _extSignal.removeEventListener('abort', _enhAbortLink);
                }
            }
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🔍 [CONVERSION-SCAN-STANDALONE] Última tentativa de links de conversão
        // Roda APENAS se: (1) sem checkout E sem WA (2) Puppeteer não rodou nesta request
        // Abre página mínima (bloqueia CSS/img/font), timeout total 5s, scan 300ms
        // Protegido por OOM Guard + try/catch + feature flag
        // ═══════════════════════════════════════════════════════════════════
        try {
            const _css2NeedCheckout = !extractedData.checkoutLink;
            const _css2NeedWA = !extractedData.whatsappLink && !(extractedData.contatos?.whatsappLinks?.length > 0);
            const _css2ShouldRun = (_css2NeedCheckout || _css2NeedWA) &&
                !_puppeteerUsedInRequest &&
                !extractedData.blocked &&
                !extractedData.aborted &&
                !extractedData.abortFallbacks &&
                !_isMemoryCritical();

            if (_css2ShouldRun && _ppClientLegacy && !_isExtAborted()) {
                console.log(`[CONVERSION-SCAN-STANDALONE] 🔍 Abrindo scan leve — checkout=${!_css2NeedCheckout} wa=${!_css2NeedWA}`);
                let _css2Page = null;
                let _css2AbortHandler = null;
                try {
                    const _css2Browser = await _ppClientLegacy.getBrowser();
                    if (_isExtAborted()) {
                        return _buildCancelAbort('Scan standalone cancelado antes de abrir página', 'ETIMEDOUT');
                    }
                    if (_css2Browser) {
                        _css2Page = await _css2Browser.newPage();
                        if (_extSignal && typeof _extSignal.addEventListener === 'function') {
                            _css2AbortHandler = () => {
                                if (_css2Page) {
                                    const closingCss2 = _css2Page;
                                    _css2Page = null;
                                    Promise.resolve(closingCss2.close()).catch(() => {});
                                }
                            };
                            _extSignal.addEventListener('abort', _css2AbortHandler, { once: true });
                            if (_extSignal.aborted) {
                                _css2AbortHandler();
                                return _buildCancelAbort('Scan standalone cancelado por timeout', 'ETIMEDOUT');
                            }
                        }
                        await _css2Page.setRequestInterception(true);
                        const _ssrfHandler2 = require('./lib/puppeteer-ssrf-interceptor').createSsrfInterceptionHandler();
                        _css2Page.on('request', _ssrfHandler2);
                        const _css2TargetUrl = extractedData.url || normalizedTargetUrl;
                        await _css2Page.goto(_css2TargetUrl, { waitUntil: 'domcontentloaded', timeout: 5000 });
                        if (_isExtAborted() || !_css2Page) {
                            return _buildCancelAbort('Scan standalone cancelado após navegação', 'ETIMEDOUT');
                        }

                        // Scan idêntico ao do Puppeteer principal (300ms timeout)
                        const _css2ScanPromise = _css2Page.evaluate(() => {
                            const r = { checkoutCandidates: [], whatsappCandidates: [], scanned: 0 };
                            const MAX = 50;
                            const anchors = document.querySelectorAll('a[href]');
                            for (const a of anchors) {
                                if (r.scanned >= MAX) break;
                                const href = (a.href || '').trim();
                                if (!href || !href.startsWith('http')) continue;
                                r.scanned++;
                                const h = href.toLowerCase();
                                if (/wa\.me|api\.whatsapp\.com|whatsapp\.com\/send|whatsapp\.com\/catalog/.test(h)) {
                                    r.whatsappCandidates.push(href);
                                } else if (/checkout|pay\.|buy\b|hotmart|eduzz|kiwify|monetizze|braip|herospark|perfectpay|greenn|pepper|pagamento|planos|pricing/.test(h)) {
                                    r.checkoutCandidates.push(href);
                                }
                            }
                            const buttons = document.querySelectorAll('button[onclick], [role="button"][onclick], button[data-href], [role="button"][data-href]');
                            for (const btn of buttons) {
                                if (r.scanned >= MAX) break;
                                const onclick = btn.getAttribute('onclick') || '';
                                const dataHref = btn.getAttribute('data-href') || btn.getAttribute('data-url') || '';
                                const combined = (onclick + ' ' + dataHref).toLowerCase();
                                if (!combined || combined.length < 5) continue;
                                r.scanned++;
                                const waMatch = combined.match(/(https?:\/\/[^\s"']+(?:wa\.me|whatsapp)[^\s"']*)/i);
                                if (waMatch) r.whatsappCandidates.push(waMatch[1]);
                                const ckMatch = combined.match(/(https?:\/\/[^\s"']+(?:checkout|pay|hotmart|eduzz|kiwify|monetizze|braip)[^\s"']*)/i);
                                if (ckMatch) r.checkoutCandidates.push(ckMatch[1]);
                            }
                            return r;
                        });
                        let _css2TimeoutId = null;
                        const _css2Timeout = new Promise((_, rej) => {
                            _css2TimeoutId = setTimeout(() => {
                                const tErr = new Error('STANDALONE-SCAN timeout 300ms');
                                tErr.code = 'ETIMEDOUT';
                                tErr.isScanMicroTimeout = true;
                                rej(tErr);
                            }, 300);
                        });
                        if (_css2ScanPromise && typeof _css2ScanPromise.catch === 'function') {
                            _css2ScanPromise.catch(() => {});
                        }
                        let _css2Result;
                        try {
                            _css2Result = await Promise.race([_css2ScanPromise, _css2Timeout]);
                        } finally {
                            if (_css2TimeoutId) {
                                clearTimeout(_css2TimeoutId);
                                _css2TimeoutId = null;
                            }
                        }
                        if (_isExtAborted()) {
                            return _buildCancelAbort('Scan standalone cancelado — resultado descartado', 'ETIMEDOUT');
                        }

                        console.log(`[CONVERSION-SCAN-STANDALONE] 🔍 scanned=${_css2Result.scanned} | checkoutCandidates=${_css2Result.checkoutCandidates.length} | whatsappCandidates=${_css2Result.whatsappCandidates.length}`);

                        if (_css2NeedCheckout && _css2Result.checkoutCandidates.length > 0) {
                            const _validCss2Ck = _css2Result.checkoutCandidates.map(c => validatePublicHttpUrlSyntax(c)).find(r => r.valid);
                            if (_validCss2Ck) {
                                extractedData.checkoutLink = _validCss2Ck.normalizedUrl;
                                extractedData._checkoutSource = 'conversion_scan_standalone';
                                console.log(`[CONVERSION-SCAN-STANDALONE] ✅ Checkout: ${_safeLogUrl(extractedData.checkoutLink).substring(0, 80)}`);
                            }
                        }
                        if (_css2NeedWA && _css2Result.whatsappCandidates.length > 0) {
                            const _validCss2Wa = _css2Result.whatsappCandidates.map(w => validatePublicHttpUrlSyntax(w)).find(r => r.valid);
                            if (_validCss2Wa) {
                                extractedData.whatsappLink = _validCss2Wa.normalizedUrl;
                                if (!extractedData.contatos) extractedData.contatos = {};
                                if (!extractedData.contatos.whatsappLinks) extractedData.contatos.whatsappLinks = [];
                                if (!extractedData.contatos.whatsappLinks.includes(_validCss2Wa.normalizedUrl)) {
                                    extractedData.contatos.whatsappLinks.push(_validCss2Wa.normalizedUrl);
                                }
                                console.log(`[CONVERSION-SCAN-STANDALONE] ✅ WhatsApp: ${_safeLogUrl(extractedData.whatsappLink).substring(0, 80)}`);
                            }
                        }
                        extractedData._conversionScan = {
                            scanned: _css2Result.scanned,
                            checkoutCandidates: _css2Result.checkoutCandidates.slice(0, 5),
                            whatsappCandidates: _css2Result.whatsappCandidates.slice(0, 5),
                            source: 'standalone'
                        };
                        _markPuppeteerUsed(); // Registrar uso para cooldown
                    }
                } catch (_css2Err) {
                    if (_isExtAborted()) {
                        return _buildCancelAbort('Scan standalone cancelado por timeout', 'ETIMEDOUT');
                    }
                    if (_css2Err && (_css2Err.blocked || _css2Err.name === 'SsrfBlockedError')) {
                        analytics.failedExtractions++;
                        logger.warn(`[SSRF-A7B2A] Conversion scan blocked (${_css2Err.code || 'SSRF_BLOCKED'})`);
                        return buildBlockedExtractionResult(
                            startTime,
                            _css2Err.publicMessage || 'URL bloqueada por política de segurança',
                            _css2Err.code || 'SSRF_BLOCKED'
                        );
                    }
                    if (_css2Err && !_css2Err.isScanMicroTimeout && (_css2Err.aborted || _css2Err.code === 'ETIMEDOUT' || _css2Err.name === 'TimeoutError')) {
                        analytics.failedExtractions++;
                        logger.warn(`[SSRF-A7B2A] Conversion scan aborted (${_css2Err.code || 'ETIMEDOUT'})`);
                        return buildAbortedExtractionResult(
                            startTime,
                            sanitizeNetworkErrorMessage(_css2Err, 'Tempo limite excedido ao acessar a página informada'),
                            _css2Err.code && _css2Err.code !== 'TimeoutError' ? _css2Err.code : 'ETIMEDOUT'
                        );
                    }
                    console.warn('[CONVERSION-SCAN-STANDALONE] ⚠️ Falhou (sem impacto):', _css2Err.message);
                } finally {
                    if (_extSignal && _css2AbortHandler && typeof _extSignal.removeEventListener === 'function') {
                        _extSignal.removeEventListener('abort', _css2AbortHandler);
                    }
                    _css2AbortHandler = null;
                    try {
                        if (_css2Page) {
                            const closingCss2 = _css2Page;
                            _css2Page = null;
                            await closingCss2.close();
                        }
                    } catch (_) {}
                }
            } else if (_css2NeedCheckout || _css2NeedWA) {
                console.log(`[CONVERSION-SCAN-STANDALONE] ⏩ Skip — puppeteerUsed=${_puppeteerUsedInRequest} memoryCritical=${_isMemoryCritical()}`);
            }
        } catch (_css2OuterErr) {
            console.warn('[CONVERSION-SCAN-STANDALONE] ⚠️ Erro externo (sem impacto):', _css2OuterErr.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🌐 V14.3 DEEP CONTEXT EXPLORER
        // Explora subpáginas do mesmo domínio para enriquecer FAQ, WhatsApp, Checkout
        // Protegido por FEATURE_DEEP_CONTEXT_EXPLORER + try/catch + timeout
        // NÃO sobrescreve dados existentes — apenas ADICIONA o que falta
        // ═══════════════════════════════════════════════════════════════════
        if (_isExtAborted()) {
            return _buildCancelAbort('Extração cancelada antes do Deep Context Explorer', 'ETIMEDOUT');
        }
        try {
            const _deepEnabled = _deepContextExplorer && featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_DEEP_CONTEXT_EXPLORER');
            const _deepTargetUrl = (!extractedData.blocked && !extractedData.aborted)
                ? (extractedData.url || normalizedTargetUrl)
                : null;
            if (_deepEnabled && _deepTargetUrl) {
                console.log(`[V14.3] 🌐 Deep Context Explorer ativado para: ${_safeLogUrl(_deepTargetUrl).substring(0, 80)}`);

                let _deepTimer = null;
                let _deepAbortLink = null;
                const _deepController = (typeof AbortController === 'function') ? new AbortController() : null;
                if (_deepController && _extSignal) {
                    if (_extSignal.aborted) {
                        _deepController.abort(_extSignal.reason);
                    } else if (typeof _extSignal.addEventListener === 'function') {
                        _deepAbortLink = () => {
                            try { _deepController.abort(_extSignal.reason); } catch (_) {}
                        };
                        _extSignal.addEventListener('abort', _deepAbortLink, { once: true });
                    }
                }
                const deepTimeoutPromise = new Promise((_, reject) => {
                    _deepTimer = setTimeout(() => {
                        const tErr = new Error('Deep Context timeout (45s)');
                        tErr.code = 'ETIMEDOUT';
                        tErr.aborted = true;
                        if (_deepController) {
                            try { _deepController.abort(tErr); } catch (_) {}
                        }
                        reject(tErr);
                    }, 45000);
                });

                const deepExplorePromise = _deepContextExplorer.exploreDeepContext(_deepTargetUrl, extractedData, {
                    maxPages: 5,
                    maxDepth: 3,
                    timeoutPerPage: 8000,
                    globalTimeout: 45000,
                    ...(_deepController ? { signal: _deepController.signal } : (_extSignal ? { signal: _extSignal } : {}))
                });

                let deepResult;
                try {
                    deepResult = await Promise.race([deepExplorePromise, deepTimeoutPromise]);
                } catch (_raceDeepErr) {
                    if (deepExplorePromise && typeof deepExplorePromise.catch === 'function') {
                        deepExplorePromise.catch(() => {});
                    }
                    throw _raceDeepErr;
                } finally {
                    if (_deepTimer) {
                        clearTimeout(_deepTimer);
                        _deepTimer = null;
                    }
                    if (_extSignal && _deepAbortLink && typeof _extSignal.removeEventListener === 'function') {
                        _extSignal.removeEventListener('abort', _deepAbortLink);
                    }
                }
                if ((_deepController && _deepController.signal.aborted) || _isExtAborted()) {
                    return _buildCancelAbort('Tempo limite excedido ao acessar a página informada', 'ETIMEDOUT');
                }
                const _deepIsPartial = Boolean(
                    deepResult &&
                    deepResult.partialFailure &&
                    !deepResult.mainBlocked &&
                    !deepResult.mainAborted
                );
                if (deepResult && (deepResult.mainBlocked || (deepResult.blocked && !_deepIsPartial))) {
                    analytics.failedExtractions++;
                    logger.warn(`[SSRF-A7B2A] Deep Context Explorer blocked (${deepResult.blockedCode || 'SSRF_BLOCKED'})`);
                    return buildBlockedExtractionResult(
                        startTime,
                        (deepResult.errors && deepResult.errors[0]) || 'URL bloqueada por política de segurança',
                        deepResult.blockedCode || 'SSRF_BLOCKED'
                    );
                }
                if (deepResult && (deepResult.mainAborted || ((deepResult.aborted || deepResult.abortFallbacks) && !_deepIsPartial))) {
                    analytics.failedExtractions++;
                    logger.warn(`[SSRF-A7B2A] Deep Context Explorer aborted (${deepResult.errorCode || 'EXTRACTION_ABORTED'})`);
                    return buildAbortedExtractionResult(
                        startTime,
                        (deepResult.errors && deepResult.errors[0]) || 'Não foi possível extrair os dados da página',
                        deepResult.errorCode || 'EXTRACTION_ABORTED'
                    );
                }
                if (_deepIsPartial) {
                    logger.warn(`[SSRF-A7B2A] Deep Context secondary subpage interrupted (${deepResult.blockedCode || deepResult.errorCode || 'SUBPAGE_BLOCKED'}) — preserving main extraction`);
                    extractedData.partialFailure = true;
                    extractedData.secondaryPartialFailure = true;
                    if (deepResult.secondaryBlocked) extractedData.secondaryBlocked = true;
                    if (deepResult.secondaryAborted) extractedData.secondaryAborted = true;
                    extractedData.blockedSubpages = Array.isArray(deepResult.blockedSubpages) ? deepResult.blockedSubpages : [];
                    extractedData.securityWarnings = Array.isArray(deepResult.errors) ? [...deepResult.errors] : [];
                    _deepContextExplorer.mergeDeepContext(extractedData, deepResult);
                } else if (!deepResult || (!deepResult.blocked && !deepResult.aborted)) {
                    _deepContextExplorer.mergeDeepContext(extractedData, deepResult);
                }

                console.log(`[V14.3] ✅ Deep Context completo: ${deepResult.pagesExplored} páginas, confidence=${deepResult.confidenceScore}%`);
            }
        } catch (_deepErr) {
            if (_deepErr && (_deepErr.blocked || _deepErr.name === 'SsrfBlockedError')) {
                analytics.failedExtractions++;
                logger.warn(`[SSRF-A7B2A] Deep Context Explorer blocked (${_deepErr.code || 'SSRF_BLOCKED'})`);
                return buildBlockedExtractionResult(
                    startTime,
                    _deepErr.publicMessage || 'URL bloqueada por política de segurança',
                    _deepErr.code || 'SSRF_BLOCKED'
                );
            }
            if (_deepErr && (_deepErr.aborted || _deepErr.code === 'ETIMEDOUT' || _deepErr.name === 'TimeoutError')) {
                analytics.failedExtractions++;
                logger.warn(`[SSRF-A7B2A] Deep Context Explorer aborted/timeout (${_deepErr.code || 'ETIMEDOUT'})`);
                return buildAbortedExtractionResult(
                    startTime,
                    sanitizeNetworkErrorMessage(_deepErr, 'Tempo limite excedido ao acessar a página informada'),
                    _deepErr.code && _deepErr.code !== 'TimeoutError' ? _deepErr.code : 'ETIMEDOUT'
                );
            }
            console.warn('[V14.3] ⚠️ Deep Context Explorer falhou (dados originais mantidos):', _deepErr.message);
        }


        // ═══════════════════════════════════════════════════════════════════
        // 🔧 PUPPETEER FALLBACK — Enriquece extração quando axios-cheerio falha
        // Ativado SOMENTE se: FEATURE_PUPPETEER=true + texto < 200 chars
        // 🔒 BLOQUEADO se Puppeteer já rodou nesta request (anti-cascata)
        // NÃO sobrescreve dados existentes — apenas COMPLEMENTA
        // ═══════════════════════════════════════════════════════════════════
        if (_isExtAborted()) {
            return _buildCancelAbort('Extração cancelada antes do Puppeteer fallback', 'ETIMEDOUT');
        }
        try {
            const _ppTargetUrl = (!extractedData.blocked && !extractedData.aborted && !extractedData.abortFallbacks)
                ? (extractedData.url || normalizedTargetUrl)
                : null;
            if (_puppeteerExtractor && process.env.FEATURE_PUPPETEER === 'true' && !_puppeteerUsedInRequest && !_isMemoryCritical() && _ppTargetUrl) {
                const _ppBefore = (extractedData.cleanText || '').length;
                const _ppRawPromise = (_hasExplicitContext || _extSignal)
                    ? _puppeteerExtractor.enrichWithPuppeteerFallback(
                        _ppTargetUrl,
                        extractedData,
                        extractCleanTextFromHTML,
                        _ctxOpts
                    )
                    : _puppeteerExtractor.enrichWithPuppeteerFallback(
                        _ppTargetUrl,
                        extractedData,
                        extractCleanTextFromHTML
                    );
                let _ppEnriched;
                if (_extSignal) {
                    let _ppAbortHandler = null;
                    const _ppAbortPromise = new Promise((_, rej) => {
                        if (_extSignal.aborted) {
                            const err = new Error('Puppeteer fallback cancelado por timeout');
                            err.code = 'ETIMEDOUT';
                            err.aborted = true;
                            return rej(err);
                        }
                        if (typeof _extSignal.addEventListener === 'function') {
                            _ppAbortHandler = () => {
                                const err = new Error('Puppeteer fallback cancelado por timeout');
                                err.code = 'ETIMEDOUT';
                                err.aborted = true;
                                rej(err);
                            };
                            _extSignal.addEventListener('abort', _ppAbortHandler, { once: true });
                        }
                    });
                    try {
                        _ppEnriched = await Promise.race([_ppRawPromise, _ppAbortPromise]);
                    } finally {
                        if (_ppAbortHandler && typeof _extSignal.removeEventListener === 'function') {
                            _extSignal.removeEventListener('abort', _ppAbortHandler);
                        }
                        if (_isExtAborted() && _ppRawPromise && typeof _ppRawPromise.catch === 'function') {
                            _ppRawPromise.catch(() => {});
                        }
                    }
                    if (_isExtAborted()) {
                        return _buildCancelAbort('Puppeteer fallback cancelado por timeout', 'ETIMEDOUT');
                    }
                } else {
                    _ppEnriched = await _ppRawPromise;
                }
                if (_ppEnriched && _ppEnriched.blocked) {
                    analytics.failedExtractions++;
                    logger.warn(`[SSRF-A7B2A] Puppeteer fallback blocked (${_ppEnriched.blockedCode || 'SSRF_BLOCKED'})`);
                    return buildBlockedExtractionResult(
                        startTime,
                        _ppEnriched.error || 'URL bloqueada por política de segurança',
                        _ppEnriched.blockedCode || 'SSRF_BLOCKED'
                    );
                }
                if (_ppEnriched && (_ppEnriched.aborted || _ppEnriched.abortFallbacks)) {
                    analytics.failedExtractions++;
                    logger.warn(`[SSRF-A7B2A] Puppeteer fallback aborted (${_ppEnriched.errorCode || 'EXTRACTION_ABORTED'})`);
                    return buildAbortedExtractionResult(
                        startTime,
                        _ppEnriched.error || 'Não foi possível extrair os dados da página',
                        _ppEnriched.errorCode || 'EXTRACTION_ABORTED'
                    );
                }
                if (_ppEnriched && _ppEnriched !== extractedData) {
                    // Transferir campos enriquecidos
                    if (_ppEnriched.url && validatePublicHttpUrlSyntax(_ppEnriched.url).valid) {
                        extractedData.url = validatePublicHttpUrlSyntax(_ppEnriched.url).normalizedUrl;
                    }
                    if (_ppEnriched.cleanText && _ppEnriched.cleanText.length > _ppBefore) {
                        extractedData.cleanText = _ppEnriched.cleanText;
                        extractedData.method = _ppEnriched.method || extractedData.method;
                    }
                    if (_ppEnriched.checkoutLink && !extractedData.checkoutLink && validatePublicHttpUrlSyntax(_ppEnriched.checkoutLink).valid) {
                        extractedData.checkoutLink = _ppEnriched.checkoutLink;
                        extractedData.checkoutSource = _ppEnriched.checkoutSource || 'puppeteer-fallback';
                    }
                    if (_ppEnriched.whatsappLink && !extractedData.whatsappLink && validatePublicHttpUrlSyntax(_ppEnriched.whatsappLink).valid) {
                        extractedData.whatsappLink = _ppEnriched.whatsappLink;
                    }
                    // FAQ: transferir se enriquecido
                    if (_ppEnriched.faq && _ppEnriched.faq.length > 0 && (!extractedData.faq || extractedData.faq.length === 0)) {
                        extractedData.faq = _ppEnriched.faq;
                        console.log(`[PUPPETEER-FALLBACK] ❓ ${_ppEnriched.faq.length} FAQs transferidas`);
                    }
                    // discoveredLinks: transferir para uso pelo pipeline
                    if (_ppEnriched.discoveredLinks && _ppEnriched.discoveredLinks.length > 0 && !extractedData.discoveredLinks) {
                        extractedData.discoveredLinks = _ppEnriched.discoveredLinks;
                    }
                    if (_ppEnriched._puppeteerFallback) {
                        extractedData._puppeteerFallback = _ppEnriched._puppeteerFallback;
                    }
                    console.log(`[PUPPETEER-FALLBACK] ✅ Dados enriquecidos | text: ${_ppBefore} → ${(extractedData.cleanText || '').length} chars | checkout=${!!extractedData.checkoutLink}`);
                }
            }
        } catch (_ppErr) {
            if (_isExtAborted() || (_ppErr && (_ppErr.aborted || _ppErr.code === 'ETIMEDOUT'))) {
                return _buildCancelAbort('Puppeteer fallback cancelado por timeout', 'ETIMEDOUT');
            }
            console.warn('[PUPPETEER-FALLBACK] ⚠️ Falhou (dados originais mantidos):', _ppErr.message);
        }

        // Final processing
        try {
            if (extractedData.cleanText) extractedData.cleanText = uniqueLines(extractedData.cleanText);
            if (!extractedData.title && extractedData.cleanText) {
                const firstLine = extractedData.cleanText.split("\n").find(l => l && l.length > 10 && l.length < 150);
                if (firstLine) extractedData.title = safeTruncate(firstLine, 150);
            }
            if (!extractedData.summary && extractedData.cleanText) {
                const sents = extractedData.cleanText.split(/(?<=[.!?])\s+/).filter(Boolean);
                extractedData.summary = safeTruncate(sents.slice(0, 3).join(". "), 400) + (sents.length > 3 ? "..." : "");
            }
        } catch (procErr) {
            logger.warn("Final processing failed:", procErr.message || procErr);
        }

        extractedData.extractionTime = Date.now() - startTime;

        if (
            !_isExtAborted() &&
            (!_cacheDesc || !_cacheDesc.uncacheable) &&
            !extractedData.blocked &&
            !extractedData.aborted &&
            !extractedData.abortFallbacks &&
            !extractedData.partialFailure &&
            !extractedData.secondaryBlocked &&
            !extractedData.secondaryAborted &&
            !extractedData.error &&
            extractedData.method !== 'blocked' &&
            extractedData.method !== 'failed'
        ) {
            setCacheData(cacheKey, extractedData, _cacheDesc);
        }
        logger.info(`Extraction completed for ${_canonLogUrl} in ${extractedData.extractionTime}ms using ${extractedData.method}`);
        return extractedData;

    } catch (error) {
        analytics.failedExtractions++;
        const safeErrorMsg = sanitizeNetworkErrorMessage(error, 'Erro ao extrair dados da página.');
        logger.error(`Page extraction failed:`, safeErrorMsg);
        return {
            title: "",
            description: "",
            benefits: [],
            testimonials: [],
            cta: "",
            summary: "Erro ao extrair dados da página. Verifique se a URL está acessível.",
            cleanText: "",
            imagesText: [],
            url: "",
            extractionTime: Date.now() - startTime,
            method: "failed",
            error: safeErrorMsg,
            bonuses_detected: [],
            price_detected: [],
            contatos: {
                telefone: [],
                whatsapp: [],
                email: [],
                site: [],
                endereco: []
            }
        };
    }
}

// ===== LLM Integration =====
async function callGroq(messages, temperature = 0.4, maxTokens = 300) {
    if (!process.env.GROQ_API_KEY) throw new Error("GROQ_API_KEY missing");

    const payload = {
        model: process.env.GROQ_MODEL || "llama-3.1-70b-versatile",
        messages,
        temperature,
        max_tokens: maxTokens
    };

    const url = process.env.GROQ_API_BASE || "https://api.groq.com/openai/v1/chat/completions";
    const headers = { "Authorization": `Bearer ${process.env.GROQ_API_KEY}`, "Content-Type": "application/json" };

    try {
        const response = await axios.post(url, payload, { headers });
        return response.data.choices[0].message.content;
    } catch (error) {
        logger.error("Groq API call failed:", error.response ? error.response.data : error.message);
        throw new Error("Failed to get response from Groq API");
    }
}

async function callOpenRouter(messages, temperature = 0.4, maxTokens = 300) {
    if (!process.env.OPENROUTER_API_KEY) throw new Error("OPENROUTER_API_KEY missing");

    const payload = {
        model: process.env.OPENROUTER_MODEL || "mistralai/mistral-7b-instruct",
        messages,
        temperature,
        max_tokens: maxTokens
    };

    const url = process.env.OPENROUTER_API_BASE || "https://openrouter.ai/api/v1/chat/completions";
    const headers = { "Authorization": `Bearer ${process.env.OPENROUTER_API_KEY}`, "Content-Type": "application/json" };

    try {
        const response = await axios.post(url, payload, { headers });
        return response.data.choices[0].message.content;
    } catch (error) {
        logger.error("OpenRouter API call failed:", error.response ? error.response.data : error.message);
        throw new Error("Failed to get response from OpenRouter API");
    }
}

async function callOpenAI(messages, temperature = 0.4, maxTokens = 300) {
    if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY missing");

    const payload = {
        model: process.env.OPENAI_MODEL || "gpt-3.5-turbo",
        messages,
        temperature,
        max_tokens: maxTokens
    };

    const url = process.env.OPENAI_API_BASE || "https://api.openai.com/v1/chat/completions";
    const headers = { "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" };

    try {
        const response = await axios.post(url, payload, { headers });
        return response.data.choices[0].message.content;
    } catch (error) {
        logger.error("OpenAI API call failed:", error.response ? error.response.data : error.message);
        throw new Error("Failed to get response from OpenAI API");
    }
}

// ===== AI Response Generation =====
const NOT_FOUND_MSG = "Desculpe, não encontrei informações específicas sobre isso. Posso ajudar com outras dúvidas?";

function shouldActivateSalesMode(instructions) {
    if (!instructions) return false;
    const salesKeywords = /(venda|vendas|compra|comprar|adquirir|produto|oferta|promoção|desconto)/i;
    return salesKeywords.test(instructions);
}

/**
 * 🔒 FASE 2 BLINDADA — HELPERS DE CONVERSÃO DETERMINÍSTICA (V11.3.2)
 */

/**
 * Detecta intenção de compra com padrões expandidos e coloquiais
 * @param {string} message
 * @returns {boolean}
 */
function detectBuyIntent(message = '') {
    const msg = String(message).toLowerCase();
    const patterns = [
        'comprar', 'compra', 'quero', 'fechar', 'garantir',
        'como faço', 'como funciona pagamento',
        'valor', 'preço', 'preco', 'quanto', 'custa',
        'link', 'checkout',
        'acesso', 'entrar', 'começar', 'liberar',
        'adquirir', 'assinar', 'pagamento', 'pagar', 'pago',
        'finalizar', 'inscrição', 'inscrever', 'garantir meu',
        'boleto', 'pix', 'cartão', 'cartao', 'parcelar', 'parcela',
        'investimento', 'investir', 'contratar', 'cadastrar',
        'compro', 'onde compro', 'como pago', 'como paga',
        'pode parcelar', 'formas de pagamento', 'aceita'
    ];
    return patterns.some(p => msg.includes(p));
}

/**
 * Validação robusta de presença de link na resposta
 * @param {string} response
 * @param {string} checkout
 * @returns {boolean}
 */
function hasValidCheckout(response, checkout) {
    if (!response || !checkout) return false;
    return response.includes(checkout.trim());
}

/**
 * Verifica se existe qualquer link válido na resposta
 * @param {string} text
 * @returns {boolean}
 */
function hasAnyUrl(text) {
    if (!text) return false;
    return /(https?:\/\/[^\s]+)/g.test(text);
}

// ===== FUNÇÃO APRIMORADA DE RESPOSTA DA IA COM SUPERINTELIGÊNCIA =====
// 🎯 FEATURE_CLEAN_CHAT_V2: chatbotId adicionado para buscar FAQs da Knowledge Base
// [FASE 2C.2B-3] Propagação explícita de tenantId e identityKey
async function generateAIResponse(userMessage, pageData = {}, conversationHistory = [], instructions = "", leadId = null, apiKey = null, chatbotId = null, tenantId, identityKey) {
    // [FASE 2C.2B-3] Defesa em profundidade: tenantId e identityKey são obrigatórios (fail-closed)
    if (!tenantId || !identityKey) {
        throw new Error('IDENTITY_ERROR: tenantId e identityKey são obrigatórios');
    }
    const startTime = Date.now();
    const _gaiLogUrl = (u, emptyVal = '[empty-url]') => (typeof formatSafeLogUrl === 'function')
        ? formatSafeLogUrl(u, emptyVal)
        : ((!u || typeof u !== 'string' || !u.trim()) ? emptyVal : (typeof sanitizeLogUrl === 'function' ? sanitizeLogUrl(u) : '[url-redacted]'));
    const _gaiLogText = (t) => (typeof formatSafeLogText === 'function')
        ? formatSafeLogText(t)
        : (typeof sanitizeLogUrlsInText === 'function' ? sanitizeLogUrlsInText(t) : String(t || ''));
    const _gaiTenantRef = (typeof formatTenantLogRef === 'function')
        ? formatTenantLogRef(apiKey, tenantId)
        : (tenantId ? `uuid:${String(tenantId).trim()}` : '[redacted-key]');
    try {
        if (!userMessage || !String(userMessage).trim()) {
            return NOT_FOUND_MSG;
        }

        // 🎯 CORREÇÃO: Limpar mensagem de caracteres especiais
        const cleanUserMessage = String(userMessage).replace(/<s>\s*\[OUT\]/g, '').replace(/<[^>]*>/g, '').replace(/\[.*?\]/g, '').trim();
        if (!cleanUserMessage) {
            return "Desculpe, não entendi sua mensagem. Poderia reformular?";
        }

        // ═══ V13.0.3: HARD SUPPORT OVERRIDE (TOPO ABSOLUTO — ANTES DE TUDO) ═══
        // FIX: Distinguir pergunta informativa ("Você é humano?") de solicitação de transferência ("Quero falar com humano")
        try {
            const _hardMsg = cleanUserMessage.toLowerCase();
            // Perguntas informativas sobre IA/humano → NÃO interceptar, deixar IA responder
            const _isInformationalAboutAI = /^(voc[eê]|tu|isso|este|essa|este chat)\s+(é|e|es|seria|parece)\s+(um[a]?\s+)?(humano|ia|rob[oô]|intelig[eê]ncia|m[aá]quina|bot|chatbot|gpt|artificial)/i.test(cleanUserMessage) ||
                /^(é|e)\s+(um[a]?\s+)?(humano|ia|rob[oô]|bot|chatbot)/i.test(cleanUserMessage) ||
                /\?\s*$/.test(cleanUserMessage.trim()) && /(humano|rob[oô]|ia|intelig[eê]ncia artificial|bot|chatbot)/i.test(cleanUserMessage) && !/(falar|quero|preciso|chamar|conectar|transferir)/i.test(cleanUserMessage);

            if (_isInformationalAboutAI) {
                console.log(`[V13-HARD-SUPPORT] ℹ️ Pergunta informativa sobre IA — NÃO interceptar: "${_gaiLogText(cleanUserMessage).substring(0, 50)}"`);
                // Deixar o pipeline responder naturalmente
            } else if (
                _hardMsg.includes('falar com algu') ||
                _hardMsg.includes('quero um atendente') ||
                _hardMsg.includes('quero atendente') ||
                _hardMsg.includes('chamar atendente') ||
                _hardMsg.includes('transferir para') ||
                _hardMsg.includes('quero falar com humano') ||
                _hardMsg.includes('quero um humano') ||
                _hardMsg.includes('preciso de um humano') ||
                _hardMsg.includes('falar com humano') ||
                _hardMsg.includes('pessoa real') ||
                _hardMsg.includes('tem algu[eé]m da equipe') ||
                _hardMsg.includes('falar com suporte') ||
                _hardMsg.includes('quero suporte')
            ) {
                // Buscar WhatsApp em TODOS os locais possíveis do pageData
                const _hardWhatsApp =
                    (pageData?.contatos?.whatsapp && pageData.contatos.whatsapp.length > 0 ? pageData.contatos.whatsapp[0] : null) ||
                    pageData?.whatsapp ||
                    pageData?.whatsappLink ||
                    (pageData?.contatos?.telefone && pageData.contatos.telefone.length > 0 ? pageData.contatos.telefone[0] : null) ||
                    null;

                const _hardWhatsAppUrl = _hardWhatsApp
                    ? (_hardWhatsApp.startsWith('http') ? _hardWhatsApp : `https://wa.me/${_hardWhatsApp.replace(/\D/g, '')}`)
                    : null;

                const _hardResponse = _hardWhatsAppUrl
                    ? `Perfeito 👍 vou te conectar com um atendente agora.\n\n📞 Fale direto no WhatsApp:\n${_hardWhatsAppUrl}\n\nEles vão te ajudar rapidinho 🙌`
                    : `Perfeito 👍 nosso time está pronto para te atender.\n\nDigite sua dúvida aqui mesmo que vou te ajudar! 🙌`;
                console.log(`[V13-HARD-SUPPORT] 🚀 Handoff ativado | whatsapp=${_gaiLogUrl(_hardWhatsAppUrl, 'N/A')} | msg="${_gaiLogText(cleanUserMessage).substring(0, 50)}"`);
                return _hardResponse;
            }
        } catch (_hardErr) {
            console.warn('[V13-HARD-SUPPORT] Erro (continuando pipeline):', _hardErr.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 💣 V17 — UNIFIED BRAIN ORCHESTRATOR
        // V17 decide estratégia → LLM executa → sanitizer leve → output
        // Quando ON: bypassa V13, V15, V16, PP-GLOBAL, Sales Layer
        // Quando OFF: pipeline atual executa normalmente (ZERO impacto)
        // ═══════════════════════════════════════════════════════════════════
        try {
            const _v17FlagFromManager = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V17_BRAIN');
            const _v17FlagFromEnv = process.env.FEATURE_V17_BRAIN === 'true';
            const _v17Enabled = (_v17FlagFromManager || _v17FlagFromEnv) && _v17Orchestrator;

            if (_v17Enabled) {
                const _v17Start = Date.now();
                console.log(`🧠 [V17] Unified Brain ativado para: "${_gaiLogText(cleanUserMessage).substring(0, 50)}..."`);

                // 1. V17 DECIDE estratégia
                const _v17Strategy = _v17Orchestrator.buildStrategy({
                    userMessage: cleanUserMessage,
                    extractedData: pageData || {},
                    conversationHistory: conversationHistory || []
                });

                console.log(`🧠 [V17] Estratégia: intent=${_v17Strategy.intent} | sellMode=${_v17Strategy.sellMode} | tone=${_v17Strategy.tone} | checkout=${_v17Strategy.allowCheckout} | whatsapp=${_v17Strategy.allowWhatsApp}`);

                // 2. V17 MONTA prompt dinâmico
                const _v17SalesMode = (pageData && pageData.salesMode) || process.env.SALES_LAYER_MODE || 'auto';
                const _v17SystemPrompt = _v17Orchestrator.buildV17Prompt(
                    _v17Strategy,
                    pageData || {},
                    instructions || '',
                    _v17SalesMode
                );

                // 3. Montar messages (V14 histórico se disponível)
                let _v17History = Array.isArray(conversationHistory) ? conversationHistory.slice(-6) : [];
                try {
                    const _v17CtxEnabled = _v14ContextLayer &&
                        (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V14_CONTEXT_LAYER'));
                    if (_v17CtxEnabled) {
                        // [FASE 2C.2B-3] Usar identidade canônica propagada (NUNCA chatbotId)
                        const _v17ConvId = identityKey;
                        if (_v17ConvId) {
                            const _v17CtxHistory = _v14ContextLayer.getMessagesForLLM(_v17ConvId, 6);
                            if (_v17CtxHistory.length > 0) {
                                _v17History = _v17CtxHistory;
                                console.log(`🧠 [V17] V14 histórico real: ${_v17History.length} msgs | key=${_v17ConvId.substring(0, 20)}`);
                            }
                        }
                    }
                } catch (_v17CtxErr) {
                    console.warn('[V17] V14 histórico falhou (usando fallback):', _v17CtxErr.message);
                }

                const _v17Messages = [
                    { role: 'system', content: _v17SystemPrompt },
                    ..._v17History,
                    { role: 'user', content: cleanUserMessage }
                ];

                // 4. CHAMAR LLM (Groq → OpenRouter → OpenAI)
                let _v17Response = '';
                let _v17Provider = 'none';

                try {
                    if (process.env.GROQ_API_KEY) {
                        _v17Response = await callGroq(_v17Messages, 0.4, 200);
                        _v17Provider = 'groq';
                    }
                    if (!_v17Response && process.env.OPENROUTER_API_KEY) {
                        _v17Response = await callOpenRouter(_v17Messages, 0.3, 200);
                        _v17Provider = 'openrouter';
                    }
                    if (!_v17Response && process.env.OPENAI_API_KEY) {
                        _v17Response = await callOpenAI(_v17Messages, 0.3, 200);
                        _v17Provider = 'openai';
                    }
                } catch (_v17LLMErr) {
                    console.warn('[V17] LLM falhou:', _v17LLMErr.message);
                    _v17Response = '';
                }

                // 5. FALLBACK: resposta vazia ou muito curta
                if (!_v17Response || _v17Response.length < 20) {
                    _v17Response = 'Posso te explicar melhor \u2014 o que voc\u00ea quer entender primeiro?';
                    _v17Provider = 'fallback';
                    console.warn('[V17] \u26a0\ufe0f Resposta vazia/curta \u2192 fallback ativado');
                }

                // 6. SANITIZER LEVE (só limpa, NUNCA modifica sentido, NUNCA remove links)
                _v17Response = _v17Orchestrator.sanitizeResponse(_v17Response);

                // 6.1 INJEÇÃO DETERMINÍSTICA DE LINKS REAIS (pós-LLM, pós-sanitizer)
                // O LLM conversa, o V17 injeta o link COMPLETO — nunca truncado
                _v17Response = _v17Orchestrator.injectLinks(_v17Response, _v17Strategy);

                // 7. Salvar no V14 histórico (fire-and-forget)
                try {
                    const _v17SaveEnabled = _v14ContextLayer &&
                        (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V14_CONTEXT_LAYER'));
                    if (_v17SaveEnabled) {
                        // [FASE 2C.2B-3] Usar identidade canônica propagada (NUNCA chatbotId)
                        const _v17ConvId = identityKey;
                        if (_v17ConvId) {
                            _v14ContextLayer.addMessage(_v17ConvId, 'user', cleanUserMessage);
                            _v14ContextLayer.addMessage(_v17ConvId, 'assistant', _v17Response);
                            _v14ContextLayer.saveProductInfo(_v17ConvId, pageData);
                            console.log(`🔑 [WA-CHANNEL-002] V17 write | key=${_v17ConvId.substring(0, 25)}`);
                        }
                    }
                } catch (_v17SaveErr) {
                    // fire-and-forget
                }

                const _v17Elapsed = Date.now() - _v17Start;
                console.log(`🧠 [V17] ✅ COMPLETO em ${_v17Elapsed}ms | provider=${_v17Provider} | intent=${_v17Strategy.intent} | sellMode=${_v17Strategy.sellMode} | response=${_v17Response.length} chars`);
                console.log(`🧠 [V17] Resposta: "${_gaiLogText(_v17Response).substring(0, 80)}..."`);

                // 8. RETURN DIRETO — BYPASS TOTAL de V13, V15, V16, PP-GLOBAL, Sales Layer
                return _v17Response;
            }
        } catch (_v17Err) {
            // FALLBACK TOTAL — V17 NUNCA impacta pipeline existente
            console.warn('🧠 [V17] \u26a0\ufe0f Orchestrator erro (fallback para pipeline atual):', _v17Err.message);
        }

        // 🎯 SUPERINTELIGÊNCIA: Análise Avançada
        // [FASE 2C.2B-3] Usar identityKey como chave canônica de usuário (substitui leadId || user_timestamp)
        const userId = identityKey;
        const estadoEmocional = superInteligenciaGlobal.analisarEstadoEmocional(cleanUserMessage);

        // 🎯 ATUALIZAR MEMÓRIA DO USUÁRIO
        superInteligenciaGlobal.atualizarMemoriaUsuario(userId, {
            mensagem: cleanUserMessage,
            emocao: estadoEmocional.emocaoPrimaria,
            intencoes: estadoEmocional.intencoesMultiplas
        }, tenantId);

        // 🎯 OBTER MEMÓRIA DO USUÁRIO
        const memoriaUsuario = superInteligenciaGlobal.memoriaConversacional.get(userId);

        // 🎯 ANÁLISE DA JORNADA DO CLIENTE
        const journeyStage = journeyAnalyzer.analyzeJourneyStage(cleanUserMessage);
        const shouldMentionBonus = journeyAnalyzer.shouldMentionBonus(journeyStage, cleanUserMessage);
        const excitementWord = journeyAnalyzer.getRandomSynonym('empolgação');

        // Atualizar estágio do lead se existir
        if (leadId) {
            const leadSystem = getLeadSystem(apiKey, tenantId);
            leadSystem.updateLeadJourneyStage(leadId, journeyStage);
        }

        // 🎯 DETECÇÃO APRIMORADA DE BÔNUS
        let bonusInfo = "";
        if (pageData && pageData.bonuses_detected && pageData.bonuses_detected.length > 0 && shouldMentionBonus) {
            bonusInfo = `BÔNUS DETECTADOS: ${pageData.bonuses_detected.join(', ')}. `;
        }

        // 🎯 INFORMAÇÕES DE CONTATO
        let contactInfo = "";
        if (pageData && pageData.contatos) {
            const contatos = pageData.contatos;
            contactInfo = `INFORMAÇÕES DE CONTATO: `;

            if (contatos.telefone.length > 0) {
                contactInfo += `Telefones: ${contatos.telefone.slice(0, 2).join(', ')}. `;
            }
            if (contatos.whatsapp.length > 0) {
                contactInfo += `WhatsApp: ${contatos.whatsapp.slice(0, 2).join(', ')}. `;
            }
            if (contatos.email.length > 0) {
                contactInfo += `Emails: ${contatos.email.slice(0, 2).join(', ')}. `;
            }
            if (contatos.site.length > 0) {
                contactInfo += `Site: ${contatos.site[0]}. `;
            }
        }

        // 🎯 FEATURE_CLEAN_CHAT_V2: Buscar FAQs da Knowledge Base
        let faqDirectAnswer = null;
        let faqContext = "";
        const useCleanChat = process.env.FEATURE_CLEAN_CHAT_V2 === 'true' || (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_CLEAN_CHAT_V2'));

        if (useCleanChat) {
            try {
                // [FASE A.1] Identificador canônico da KB: tenant_uuid:assistant_id (estável, imutável)
                const _rawKey = (pageData && pageData.shortCode) || chatbotId || apiKey;
                const _kbKey = await resolveCanonicalKbKey(_rawKey, apiKey);
                if (_kbKey) {
                    const kbResults = knowledgeBaseManager.search(_kbKey, cleanUserMessage, 3);
                    if (kbResults && kbResults.length > 0) {
                    // Se FAQ com score alto → usar resposta direta
                    const bestMatch = kbResults[0];
                    if (bestMatch.type === 'faq' && bestMatch.score >= 3) {
                        faqDirectAnswer = bestMatch.data.answer;
                        console.log(`📚 [CLEAN_CHAT_V2] FAQ direta encontrada (score=${bestMatch.score}): ${bestMatch.data.question.substring(0, 50)}`);
                    } else {
                        // Score médio → incluir como contexto
                        faqContext = kbResults
                            .filter(r => r.type === 'faq')
                            .map(r => `P: ${r.data.question}\nR: ${r.data.answer}`)
                            .join('\n\n');
                        console.log(`📚 [CLEAN_CHAT_V2] ${kbResults.length} FAQ(s) como contexto`);
                    }
                }
            }
            } catch (kbError) {
                console.warn(`⚠️ [CLEAN_CHAT_V2] Erro ao buscar KB (fallback para LLM):`, kbError.message || kbError);
            }
        }

        // Se encontrou FAQ com resposta direta, retornar sem chamar LLM
        if (useCleanChat && faqDirectAnswer) {
            const responseTime = Date.now() - startTime;
            console.log(`📚 [CLEAN_CHAT_V2] Resposta via FAQ direta em ${responseTime}ms`);
            logger.info(`AI response generated in ${responseTime}ms using faq-direct`);
            return faqDirectAnswer;
        }

        // 🎯 NOVO: INFORMAÇÕES DE PREÇO EXTRAÍDAS
        let priceInfo = "";
        if (pageData && pageData.price_detected && pageData.price_detected.length > 0) {
            priceInfo = `💰 PREÇOS DETECTADOS: ${pageData.price_detected.join(', ')}. `;
        }

        // 🎯 NOVO: CONTEÚDO COMPLETO DA PÁGINA (limite maior para informação completa)
        let pageContentSummary = "";
        if (pageData && pageData.cleanText) {
            const cleanTextLimited = pageData.cleanText.substring(0, 6000);
            pageContentSummary = cleanTextLimited;

            // ═══ V22.1 AUDIT-KNOWLEDGE — Logs de diagnóstico (ZERO alteração de comportamento) ═══
            // Objetivo: Determinar se truncamento V17 (800 chars) corta termos comerciais
            try {
                const _auditMsg = (cleanUserMessage || userMessage || '').toLowerCase();
                const _auditKeywords = ['whitelabel', 'afiliado', 'afiliados', 'parceiro', 'parceiros', 'comissão', 'comissao', 'quanto custa', 'valor', 'preço', 'preco', 'plano', 'garantia', 'revenda', 'revendedor'];
                const _auditIsRelevant = _auditKeywords.some(k => _auditMsg.includes(k));
                if (_auditIsRelevant) {
                    const _fullText = (pageData.cleanText || '').toLowerCase();
                    const _whitelabelIdx = _fullText.indexOf('whitelabel');
                    const _affiliateIdx = _fullText.indexOf('afiliado');
                    const _partnerIdx = _fullText.indexOf('parceiro');
                    const _pricingIdx = _fullText.indexOf('r$');
                    const _guaranteeIdx = _fullText.indexOf('garantia');
                    const _commissionIdx = _fullText.indexOf('comiss');
                    const _revenueIdx = _fullText.indexOf('revenue');
                    const _indicaIdx = _fullText.indexOf('indique e ganhe');
                    console.log(`\n[AUDIT-KNOWLEDGE]\nquestion="${_gaiLogText(cleanUserMessage || userMessage || '').substring(0, 100).replace(/"/g, "'")}"\ncleanTextLength=${(pageData.cleanText || '').length}\nv17SliceLength=800\nlegacySliceLength=6000\nwhitelabelIndex=${_whitelabelIdx}\naffiliateIndex=${_affiliateIdx}\npartnerIndex=${_partnerIdx}\npricingIndex=${_pricingIdx}\nguaranteeIndex=${_guaranteeIdx}\ncommissionIndex=${_commissionIdx}\nrevenueIndex=${_revenueIdx}\nindicaGanheIndex=${_indicaIdx}\ncontainsWhitelabelInV17Slice=${_whitelabelIdx >= 0 && _whitelabelIdx < 800}\ncontainsAffiliateInV17Slice=${_affiliateIdx >= 0 && _affiliateIdx < 800}\ncontainsPartnerInV17Slice=${_partnerIdx >= 0 && _partnerIdx < 800}\ncontainsPricingInV17Slice=${_pricingIdx >= 0 && _pricingIdx < 800}\ncontainsGuaranteeInV17Slice=${_guaranteeIdx >= 0 && _guaranteeIdx < 800}\ncontainsWhitelabelInLegacySlice=${_whitelabelIdx >= 0 && _whitelabelIdx < 6000}\ncontainsAffiliateInLegacySlice=${_affiliateIdx >= 0 && _affiliateIdx < 6000}\n[/AUDIT-KNOWLEDGE]\n`);
                }
            } catch (_auditErr) {
                // Silencioso — log de auditoria nunca deve impactar fluxo
            }
        }

        // 🎯 NOVO: CONTEÚDO DA BASE DE CONHECIMENTO (FAQ e Documentos)
        let kbContext = "";
        try {
            // [FASE A.1] Identificador canônico da KB: tenant_uuid:assistant_id (estável, imutável)
            const _rawCtxKey = (pageData && pageData.shortCode) || chatbotId || apiKey;
            const _kbCtxKey = await resolveCanonicalKbKey(_rawCtxKey, apiKey);
            if (_kbCtxKey) {
                console.log(`🔍 [KB DEBUG] Buscando contexto para kbKey: ${_kbCtxKey}`);
                // Sincronização: aguarda a carga PostgreSQL canônica antes de compilar (sem atraso artificial)
                try {
                    await knowledgeBaseManager.loadFromPostgres(_kbCtxKey);
                } catch (_syncErr) {
                    console.warn('⚠️ [KB DEBUG] Falha ao sincronizar KB canônica, usando cache:', _syncErr.message);
                }
                kbContext = knowledgeBaseManager.compileContext(_kbCtxKey, 4000);
                console.log(`🔍 [KB DEBUG] Contexto retornado (${kbContext.length} chars): ${kbContext ? 'Sim' : 'Vazio'}`);
            } else {
                console.log(`⚠️ [KB DEBUG] Nenhuma identificação de assistente disponível para busca na Knowledge Base`);
            }
        } catch (kbErr) {
            console.error("⚠️ Erro ao compilar contexto da Knowledge Base:", kbErr);
        }

        // 🎯 NOVO: Texto extraído de imagens (OCR)
        let ocrInfo = "";
        if (pageData && pageData.imagesText && pageData.imagesText.length > 0) {
            ocrInfo = `📸 TEXTO DE IMAGENS: ${pageData.imagesText.slice(0, 2).join(' | ')}`;
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🔥 [V11.3] CHECKOUT CONFIRMADO (PRIORIDADE MÁXIMA — ANTES de tudo)
        // Se o tenant já confirmou um checkout, ele TEM prioridade absoluta.
        // Protegido por FEATURE_V11_3_FALLBACK + try/catch
        // ═══════════════════════════════════════════════════════════════════
        try {
            const _v113Enabled = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V11_3_FALLBACK');
            if (_v113Enabled && _v113GetConfirmedCheckout && apiKey && pageData && !pageData.checkoutLink) {
                // FIX V12.1: Passar salesUrl para isolamento por URL (não só apiKey)
                const _v113SalesUrl = pageData.url || pageData.salesUrl || null;
                const _v113Confirmed = await _v113GetConfirmedCheckout(db, apiKey, _v113SalesUrl);
                if (_v113Confirmed) {
                    // FIX: getConfirmedCheckout já valida domínio internamente
                    // (permite user_confirmed com domínios custom)
                    // Validação dupla aqui bloqueava checkouts confirmados manualmente
                    pageData.checkoutLink = _v113Confirmed;
                    pageData._checkoutSource = 'v113_confirmed';
                    console.log(`[V11.3-AUDIT] ✅ Checkout CONFIRMADO do DB aplicado: tenant=${_gaiTenantRef} url=${_gaiLogUrl(_v113Confirmed, 'N/A')}`);
                }
            }
        } catch (_v113PreErr) {
            console.warn('[V11.3] ⚠️ Erro ao buscar checkout confirmado (sem impacto):', _v113PreErr.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🔥 [V11] CHECKOUT DISCOVERY — Puppeteer (ANTES do pré-prompt)
        // Tenta descobrir checkout via navegação real se não houver checkoutLink
        // Protegido por FEATURE_V11_ENGINE + ENABLE_V11_DISCOVERY + try/catch
        // ═══════════════════════════════════════════════════════════════════
        const _canRunUrlSecondaryModules = Boolean(
            pageData &&
            !pageData.blocked &&
            !pageData.aborted &&
            !pageData.abortFallbacks &&
            !pageData.mainBlocked &&
            !pageData.mainAborted &&
            pageData.url &&
            typeof validatePublicHttpUrlSyntax === 'function' &&
            validatePublicHttpUrlSyntax(String(pageData.url)).valid
        );
        const _validatedSecondaryUrl = _canRunUrlSecondaryModules
            ? validatePublicHttpUrlSyntax(String(pageData.url)).normalizedUrl
            : null;
        const _secLogUrl = (u) => (typeof formatSafeLogUrl === 'function')
            ? formatSafeLogUrl(u, 'N/A')
            : ((!u || typeof u !== 'string' || !u.trim()) ? 'N/A' : (typeof sanitizeLogUrl === 'function' ? sanitizeLogUrl(u) : '[url-redacted]'));

        try {
            const _v11Enabled = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V11_ENGINE');
            const _v11DiscoveryEnv = process.env.ENABLE_V11_DISCOVERY === 'true';
            if (_v11Enabled && _v11DiscoveryEnv && _v11DiscoverCheckout && _canRunUrlSecondaryModules && _validatedSecondaryUrl && !pageData.checkoutLink) {
                console.log('[V11] 🔍 Iniciando Checkout Discovery para:', _secLogUrl(_validatedSecondaryUrl));
                const _v11Detected = await _v11DiscoverCheckout(_validatedSecondaryUrl);
                if (_v11Detected && validatePublicHttpUrlSyntax(String(_v11Detected)).valid) {
                    pageData.checkoutLink = _v11Detected;
                    console.log('[V11] ✅ Checkout descoberto via Puppeteer:', _secLogUrl(_v11Detected));
                } else {
                    console.log('[V11] ℹ️ Nenhum checkout descoberto via Puppeteer');
                }
            }
        } catch (_v11DiscErr) {
            console.warn('[V11] ⚠️ Checkout Discovery erro (sem impacto):', _v11DiscErr.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🔥 V11.2 RAG ENGINE — AUTO EXTRAÇÃO + CONHECIMENTO + CHECKOUT
        // Pipeline completo: Crawl → Extract → Knowledge → Checkout (3 níveis)
        // Ativo APENAS em modo automático. Não impacta manual/desligado.
        // Protegido por FEATURE_V11_2_RAG + try/catch total
        // ═══════════════════════════════════════════════════════════════════
        let _v112KnowledgeContext = '';
        let _v112LinksMap = null;

        try {
            const _v112SalesMode = (pageData && pageData.salesMode) || process.env.SALES_LAYER_MODE || 'auto';
            const _v112Enabled = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V11_2_RAG');

            // ISOLAMENTO: V11.2 SOMENTE ativa em modo automático
            if (_v112Enabled && _v112SalesMode === 'auto' && _canRunUrlSecondaryModules && _validatedSecondaryUrl) {
                console.log('[V11.2] 🚀 Pipeline RAG iniciando para:', _secLogUrl(_validatedSecondaryUrl));
                const _v112StartTime = Date.now();

                // ─── PASSO 1: Crawl do domínio (max 5 páginas) ───
                if (_v112CrawlDomain && _v112ExtractContent && _v112BuildKnowledge) {
                    const _v112Pages = await _v112CrawlDomain(_validatedSecondaryUrl, 5);
                    const _v112CrawlMeta = _v112Pages && _v112Pages._crawlMeta ? _v112Pages._crawlMeta : null;
                    if (_v112CrawlMeta && _v112CrawlMeta.partialFailure) {
                        const _subBlockedCount = Array.isArray(_v112CrawlMeta.blockedSubpages)
                            ? _v112CrawlMeta.blockedSubpages.length
                            : 0;
                        const _subCodes = Array.isArray(_v112CrawlMeta.blockedSubpages)
                            ? _v112CrawlMeta.blockedSubpages
                                .map(s => String((s && s.code) || 'SSRF_OR_ABORT'))
                                .filter(Boolean)
                                .slice(0, 5)
                            : [];
                        console.warn(`[V11.2] ⚠️ Crawl parcial em subpáginas (blocked=${Boolean(_v112CrawlMeta.secondaryBlocked)}, aborted=${Boolean(_v112CrawlMeta.secondaryAborted)}, count=${_subBlockedCount}, codes=${_subCodes.join(',') || 'PARTIAL_FAILURE'}) — mantendo extração principal válida`);
                    }

                    if (_v112Pages && _v112Pages.length > 0) {
                        // ─── PASSO 2: Extrair conteúdo de cada página ───
                        const _v112Extracted = _v112Pages.map(p => ({
                            url: p.url,
                            ..._v112ExtractContent(p.html)
                        }));

                        // ─── PASSO 3: Construir base de conhecimento (RAG) — autoridade única V9.12 ───
                        let _v112RawKnowledge = null;
                        try {
                            if (_knowledgeAuthority) {
                                const _kRes = _knowledgeAuthority.resolveKnowledgeContext({
                                    pageData: processedPageData || null,
                                    extractedPages: _v112Extracted || null,
                                    featureFlagEnabled: !!(featureFlags && featureFlags.FEATURE_KNOWLEDGE_AUTHORITY)
                                });
                                _v112RawKnowledge = _kRes.knowledge || null;
                                if (_kRes.reason && _kRes.reason !== 'ok') {
                                    console.log(`[V9.12-KNOWLEDGE] contexto não injetado: ${_kRes.reason} (chars=${_kRes.chars})`);
                                }
                            } else if (_v112BuildKnowledge) {
                                _v112RawKnowledge = _v112BuildKnowledge(_v112Extracted);
                            }
                        } catch (_kAuthErr) {
                            console.warn('[V9.12-KNOWLEDGE] autoridade erro (fallback legado):', _kAuthErr.message);
                            try { _v112RawKnowledge = _v112BuildKnowledge ? _v112BuildKnowledge(_v112Extracted) : null; } catch (_e2) { _v112RawKnowledge = null; }
                        }
                        if (_v112RawKnowledge && _v112FormatKnowledgeContext) {
                            _v112KnowledgeContext = _v112FormatKnowledgeContext(_v112RawKnowledge);
                        }

                        // ─── PASSO 4: Checkout Discovery PASSIVO (fallback por links) ───
                        if (!pageData.checkoutLink && _v112DetectCheckoutFromLinks) {
                            for (const page of _v112Extracted) {
                                if (page.links && page.links.length > 0) {
                                    const _v112FoundCheckout = _v112DetectCheckoutFromLinks(page.links);
                                    if (_v112FoundCheckout && validatePublicHttpUrlSyntax(String(_v112FoundCheckout)).valid) {
                                        pageData.checkoutLink = _v112FoundCheckout;
                                        console.log('[V11.2] 🎯 Nível 2 — Checkout via links passivos:', _secLogUrl(_v112FoundCheckout));
                                        break;
                                    }
                                }
                            }
                        }
                        // ─── V13.2.1: PASSO 4.5 — CLASSIFICAR TODOS OS LINKS (auto-alimentação) ───
                        // Coleta todos os links de todas as páginas e classifica em primary/upsell/downsell
                        try {
                            if (_v13EnrichPageData && process.env.FEATURE_V13_MULTI_CHECKOUT === 'true') {
                                const _v132AllLinks = [];
                                for (const page of _v112Extracted) {
                                    if (page.links && Array.isArray(page.links)) {
                                        _v132AllLinks.push(...page.links);
                                    }
                                }
                                if (_v132AllLinks.length > 0) {
                                    _v13EnrichPageData(pageData, _v132AllLinks);
                                    console.log(`[V13.2.1] ✅ Auto-alimentação: ${_v132AllLinks.length} links analisados | upsells=${(pageData.upsells || []).length} | downsells=${(pageData.downsells || []).length}`);
                                }
                            }
                        } catch (_v132ClassErr) {
                            console.warn('[V13.2.1] ⚠️ Classificação falhou (sem impacto):', _v132ClassErr.message);
                        }

                        console.log(`[V11.2] ✅ RAG completo em ${Date.now() - _v112StartTime}ms | ${_v112Pages.length} páginas | knowledge=${_v112KnowledgeContext.length} chars | checkout=${pageData.checkoutLink ? 'SIM' : 'NÃO'}`);
                    } else {
                        console.log('[V11.2] ℹ️ Nenhuma página crawleada (URL pode ser inacessível)');
                    }
                }

                // ─── PASSO 5: ACTIVE CHECKOUT DISCOVERY — Clique automático (Nível 3) ───
                // Só ativa se AINDA não temos checkout após RAG + links passivos
                if (!pageData.checkoutLink && _v112ClickDiscovery && _canRunUrlSecondaryModules && _validatedSecondaryUrl) {
                    try {
                        console.log('[V11.2] 🖱️ Nível 3 — Iniciando Active Click Discovery...');
                        const _v112ClickResult = await _v112ClickDiscovery(_validatedSecondaryUrl, {
                            timeout: 30000,
                            clickWait: 3000,
                            maxClicks: 3
                        });
                        if (_v112ClickResult && validatePublicHttpUrlSyntax(String(_v112ClickResult)).valid) {
                            pageData.checkoutLink = _v112ClickResult;
                            console.log('[V11.2] 🔥 Nível 3 — Checkout via CLICK DISCOVERY:', _secLogUrl(_v112ClickResult));
                        } else {
                            console.log('[V11.2] ℹ️ Nível 3 — Nenhum checkout encontrado via clique');
                        }
                    } catch (_v112ClickErr) {
                        console.warn('[V11.2] ⚠️ Click Discovery erro (sem impacto):', _v112ClickErr.message);
                    }
                }

                // ─── PASSO 6: Construir Links Map V11 (fonte única) ───
                if (_v11BuildLinksMap) {
                    _v112LinksMap = _v11BuildLinksMap(pageData);
                    console.log(`[V11.2] 🔗 Links Map: checkout=${_v112LinksMap.checkout ? 'SIM' : 'NÃO'} | site=${_v112LinksMap.site ? 'SIM' : 'NÃO'}`);
                }

                console.log(`[V11.2] 🏁 Pipeline V11.2 COMPLETO em ${Date.now() - _v112StartTime}ms`);
            }
        } catch (_v112Err) {
            console.warn('[V11.2] ⚠️ Erro no pipeline RAG (sem impacto, fallback para fluxo existente):', _v112Err.message);
            _v112KnowledgeContext = '';
            _v112LinksMap = null;
        }

        // ─── V11.3: PERSISTIR checkout descoberto automaticamente ───
        try {
            const _v113PersistEnabled = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V11_3_FALLBACK');
            if (_v113PersistEnabled && _v113SaveCheckoutLink && apiKey && pageData && pageData.checkoutLink && pageData._checkoutSource !== 'v113_confirmed') {
                // 🔒 V12.1.1: Permitir pricing pages mesmo fora da whitelist
                const _v113PersistDomainOk = !_v113IsValidCheckoutDomain || _v113IsValidCheckoutDomain(pageData.checkoutLink);
                const _v113IsPricingUrl = /pricing|planos|plans|subscribe|assinar|pagamento|checkout|buy|comprar/i.test(pageData.checkoutLink);
                if (_v113PersistDomainOk || _v113IsPricingUrl) {
                    const _v113Source = pageData._checkoutSource || 'auto_v112';
                    // FIX V12.1: Passar salesUrl para isolamento por URL
                    const _v113PersistSalesUrl = pageData.url || pageData.salesUrl || null;
                    _v113SaveCheckoutLink(db, apiKey, pageData.checkoutLink, _v113Source, false, _v113PersistSalesUrl)
                        .then(saved => {
                            if (saved) console.log(`[V11.3-AUDIT] 💾 Checkout auto-persistido: tenant=${_gaiTenantRef} url=${_gaiLogUrl(pageData.checkoutLink, 'N/A')}`);
                        })
                        .catch(() => {}); // fire-and-forget, never blocks
                } else {
                    console.warn(`[V11.3-SECURITY] ⛔ Checkout NÃO persistido (domínio inválido): tenant=${_gaiTenantRef} url=${_gaiLogUrl(pageData.checkoutLink, 'N/A')}`);
                }
            }
        } catch (_v113PersistErr) {
            // Silencioso — persistencia é best-effort
        }

        // 🔗 [V9.3 CHECKOUT-PRE-PROMPT] Resolver checkout link ANTES da montagem do prompt
        // Se o pageData já tem checkoutLink (do widget ou extração server-side), mantém.
        // Senão, tenta resolver via link-resolver (configuração do tenant, env var, etc).
        // Protegido por feature flag + try/catch — zero impacto se falhar.
        try {
            const _ckPreEnabled = !featureFlags || !featureFlags.isEnabled || featureFlags.isEnabled('FEATURE_AUTO_CHECKOUT_DETECTION');
            if (_ckPreEnabled && pageData && !pageData.checkoutLink) {
                const _resolved = typeof resolveCheckoutLink === 'function'
                    ? resolveCheckoutLink({ context: pageData, tenantConfig: null })
                    : null;
                if (_resolved) {
                    pageData.checkoutLink = _resolved;
                    console.log('[CHECKOUT-PRE-PROMPT] ✅ Link resolvido antes do prompt:', _gaiLogUrl(_resolved, 'N/A'));
                }
            }
        } catch (_ckPreErr) { console.warn('[CHECKOUT-PRE-PROMPT] Erro (sem impacto):', _ckPreErr.message); }

        // ═══════════════════════════════════════════════════════════════════
        // 🔥 V13 — PIPELINE BLINDADO (EARLY RETURN)
        // Se FEATURE_V13_BLINDADO ativo + modo auto → V13 assume controle TOTAL
        // Se flag off ou modo manual/off → fluxo legado V0-V12 continua abaixo
        // Protegido por try/catch — qualquer falha → fallback para legado
        // ═══════════════════════════════════════════════════════════════════
        try {
            // V13.0.3: Verificação dupla — FeatureFlags OU env var direta
            const _v13FlagFromManager = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V13_BLINDADO');
            const _v13FlagFromEnv = process.env.FEATURE_V13_BLINDADO === 'true';
            const _v13FlagEnabled = _v13FlagFromManager || _v13FlagFromEnv;

            console.log(`[V13-DEBUG] FLAG: manager=${_v13FlagFromManager} | env=${_v13FlagFromEnv} | final=${_v13FlagEnabled}`);

            const _v13SalesMode = (pageData && pageData.salesMode) || process.env.SALES_LAYER_MODE || 'auto';
            const _v13AllModulesReady = _v13ClassifyIntent && _v13StateManager && _v13DecideAction && _v13BuildBlindadoPrompt && _v13ValidateResponse;

            if (_v13FlagEnabled && _v13SalesMode === 'auto' && _v13AllModulesReady) {
                console.log(`[V13] 🔥 Pipeline Blindado ATIVADO | tenant=${_gaiTenantRef}`);
                const _v13Start = Date.now();
                let _v13Used = false;

                // ═══════════════════════════════════════════════════════════════════
                // 🔥 SUPPORT HARD OVERRIDE (BUG-7 FIX) — ANTES DE TUDO
                // Bypassa V13, V16, IA completamente
                // ═══════════════════════════════════════════════════════════════════
                try {
                    const _supportKeywords = ['atendente', 'suporte', 'falar com alguém', 'falar com alguem', 'humano', 'preciso de ajuda', 'falar com pessoa', 'pessoa real'];
                    const _supportNormalized = (cleanUserMessage || '').toLowerCase();
                    if (_supportKeywords.some(k => _supportNormalized.includes(k))) {
                        console.log(`[V16.2-SUPPORT] 🚀 HARD OVERRIDE — bypass total`);
                        const _supportWhatsApp = (pageData && (pageData.whatsapp || pageData.whatsappLink)) ||
                            (pageData && pageData.contatos && pageData.contatos.whatsapp && pageData.contatos.whatsapp[0]) || null;
                        const _supportResponse = _supportWhatsApp
                            ? `Perfeito 👍 vou te conectar com um atendente agora.\n\n📞 Fale direto no WhatsApp:\n${_supportWhatsApp}\n\nEles vão te ajudar rapidinho 🙌`
                            : `Perfeito 👍 nosso time está pronto para te atender. Fale com a gente! 🙌`;

                        const _supportElapsed = Date.now() - _v13Start;
                        console.log(`[V16.2-SUPPORT] ✅ Finalizado em ${_supportElapsed}ms (hard override)`);
                        return _supportResponse;
                    }
                } catch (_supportErr) {
                    console.warn('[V16.2-SUPPORT] ⚠️ Erro (fallback V13):', _supportErr.message);
                }


                // ─── PASSO 1: INTENT CLASSIFIER (determinístico, zero IA) ───
                const _v13Intent = _v13ClassifyIntent(cleanUserMessage);
                console.log(`[V13] 🧩 1/6 Intent: ${_v13Intent.intent} (conf=${_v13Intent.confidence}) | pattern=${_v13Intent.matchedPattern}`);

                // ─── PASSO 2: STATE MANAGER (score + máquina de estados) ───
                // [FASE 2C.2B-3] Usar identidade canônica propagada (NUNCA chatbotId)
                const _v13ConvId = identityKey;
                console.log(`🔑 [FASE 2C.2B-3] V13 state | key=${_v13ConvId.substring(0, 25)}`);
                const _v13StateResult = _v13StateManager.updateState(_v13ConvId, _v13Intent.intent, cleanUserMessage);
                console.log(`[V13] 🧩 2/6 State: ${_v13StateResult.stage} (score=${_v13StateResult.score}) ${_v13StateResult.transition ? '⚡ ' + _v13StateResult.transition : ''}`);

                // ═══════════════════════════════════════════════════════════════════
                // 🔥 V16.2 — DECISION ENGINE BLINDADO FINAL (INTERCEPTAÇÃO)
                // PATCH CIRÚRGICO: V16.2 faz OVERRIDE TOTAL — NÃO deixa V13 continuar
                // Se V16.2 decide override → pipeline é ENCERRADO (early return)
                // Se V16.2 decide DEFAULT → V13 continua normalmente
                // Se V16.2 FALHA → fallback total para V13
                // ═══════════════════════════════════════════════════════════════════
                let _v162Override = null;
                try {
                    const _v162FlagFromManager = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V16_2_BLINDADO_FINAL');
                    const _v162FlagFromEnv = process.env.FEATURE_V16_2_BLINDADO_FINAL === 'true';
                    const _v162FlagEnabled = _v162FlagFromManager || _v162FlagFromEnv;

                    if (_v162FlagEnabled && _v162DecisionEngine && _v162DecisionEngine.processDecision) {
                        console.log(`[V16.2] 🔥 Decision Engine ATIVO | tenant=${_gaiTenantRef}`);

                        _v162Override = await _v162DecisionEngine.processDecision({
                            userMessage: cleanUserMessage,
                            v13Intent: _v13Intent,
                            v13State: _v13StateResult,
                            conversationId: _v13ConvId,
                            pageData: pageData
                        });

                        // 💣 OVERRIDE TOTAL — V16.2 encerra pipeline (NÃO deixa V13 continuar)
                        if (_v162Override && _v162Override.override) {
                            console.log(`[V16.2] 🏁 OVERRIDE TOTAL: decision=${_v162Override.decision} | reason=${_v162Override.reason} | blockAI=${_v162Override.blockAI}`);

                            let _v162FinalText = _v162Override.response || '';
                            const _v162CheckoutLink = pageData.checkoutLink || null;
                            const _v162WhatsApp = pageData.whatsapp || pageData.whatsappLink ||
                                (pageData.contatos && pageData.contatos.whatsapp && pageData.contatos.whatsapp[0]) || null;

                            // 🔴 FIX BUG-5: Se precisa de checkout mas NÃO tem link → fallback WhatsApp
                            if (_v162Override.injectCheckout && !_v162CheckoutLink && !_v162Override.blockCheckout) {
                                console.log(`[V16.2] ⚠️ Checkout ausente → fallback WhatsApp`);
                                _v162FinalText = _v162WhatsApp
                                    ? `Vou te direcionar para o suporte pra te ajudar melhor 👇\n\n${_v162WhatsApp}`
                                    : 'Vou te direcionar para o suporte pra te ajudar melhor 👇';
                                _v162Override.injectCheckout = false;
                            }

                            // 🔴 FIX BUG-2: Checkout block com link OBRIGATÓRIO
                            if (_v162Override.injectCheckout && _v162CheckoutLink && !_v162Override.blockCheckout) {
                                if (!_v162FinalText.includes(_v162CheckoutLink)) {
                                    _v162FinalText += `\n\n━━━━━━━━━━━━━━━━━━━\n🚀 FINALIZAR COMPRA\n${_v162CheckoutLink}\n━━━━━━━━━━━━━━━━━━━`;
                                    try { _v13StateManager.markCheckoutSent(_v13ConvId); } catch (_) {}
                                }
                            }

                            // 🔴 FIX BUG-6: Sanitizer final — remove nomes de plataforma
                            try {
                                _v162FinalText = _v162DecisionEngine.sanitizeResponse(_v162FinalText);
                            } catch (_) {}

                            // 🔴 FIX BUG-1: Anti-genérico — bloquear respostas fracas
                            const _v162GenericPatterns = ['ótima pergunta', 'otima pergunta', 'deixe-me explicar', 'como posso ajudar', 'me fale mais', 'posso te ajudar'];
                            const _v162Lower = (_v162FinalText || '').toLowerCase();
                            if (_v162GenericPatterns.some(p => _v162Lower.includes(p))) {
                                console.log('[V16.2] 🚫 GENERIC BLOCKED → forcing checkout');
                                if (_v162CheckoutLink) {
                                    _v162FinalText = `Clique abaixo para finalizar sua compra 👇\n\n━━━━━━━━━━━━━━━━━━━\n🚀 FINALIZAR COMPRA\n${_v162CheckoutLink}\n━━━━━━━━━━━━━━━━━━━`;
                                } else if (_v162WhatsApp) {
                                    _v162FinalText = `Vou te direcionar para o suporte 👇\n\n${_v162WhatsApp}`;
                                }
                            }

                            // V14: Log da interação (fire-and-forget)
                            try {
                                const _v14FlagOnV162 = process.env.FEATURE_V14_SELF_OPTIMIZING === 'true' ||
                                    (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V14_SELF_OPTIMIZING'));
                                if (_v14FlagOnV162 && _v14Logger && _v14Logger.logConversation && db) {
                                    _v14Logger.logConversation(db, {
                                        apiKey,
                                        conversationId: _v13ConvId,
                                        userMessage: cleanUserMessage,
                                        aiResponse: _v162FinalText,
                                        intent: _v13Intent.intent,
                                        action: `V16_${_v162Override.decision}`,
                                        stage: _v13StateResult.stage,
                                        hadCheckout: _v162Override.injectCheckout,
                                        checkoutType: _v162Override.injectCheckout ? `v16_${_v162Override.decision.toLowerCase()}` : null,
                                        responseTimeMs: Date.now() - _v13Start,
                                        v13Pipeline: true
                                    }).catch(() => {});
                                }
                            } catch (_) {}

                            const _v162Elapsed = Date.now() - _v13Start;
                            console.log(`[V16.2] 🏁 Pipeline V16.2 completo em ${_v162Elapsed}ms | decision=${_v162Override.decision} | response=${_v162FinalText.length} chars`);
                            return _v162FinalText;
                        }
                    }
                } catch (_v162Err) {
                    // FALLBACK TOTAL — V13 continua normalmente
                    console.warn('[V16.2] ⚠️ Decision Engine falhou (fallback V13):', _v162Err.message);
                    _v162Override = null;
                }

                // ─── PASSO 3: RULE ENGINE (hard rules → ação) ───
                const _v13Action = _v13DecideAction(_v13Intent.intent, _v13StateResult, {
                    checkoutLink: pageData.checkoutLink || null,
                    productName: pageData.title || ''
                });
                console.log(`[V13] 🧩 3/6 Action: ${_v13Action.action} | reason=${_v13Action.reason} | sendCheckout=${_v13Action.sendCheckout}`);

                // ─── V13.0.3: SUPPORT INTERCEPT (EARLY RETURN — SEM IA, SEM CHECKOUT) ───
                if (_v13Action.action === 'SUPPORT') {
                    console.log('[V13.0.3] 🚀 SUPPORT INTERCEPT — retorno direto');
                    const _v13WhatsApp = pageData.whatsapp || pageData.whatsappLink || null;
                    const _v13SupportResponse = _v13WhatsApp
                        ? `Perfeito 👍 vou te conectar com um atendente agora.\n\n📞 Fale direto no WhatsApp:\n${_v13WhatsApp}\n\nEles vão te ajudar rapidinho 🙌`
                        : `Perfeito 👍 nosso time está pronto para te atender agora. Fale com a gente! 🙌`;

                    const _v13Elapsed = Date.now() - _v13Start;
                    console.log(`[V13] ✅ SUPPORT finalizado em ${_v13Elapsed}ms (interceptado)`);

                    aiResponseText = _v13SupportResponse;
                    // Pular todo o resto do pipeline (IA, checkout, etc)
                    // O fluxo continua após o bloco V13 com aiResponseText já preenchido
                    _v13Used = true;
                }

                // ─── PASSO 3.5: PRÉ-CONFIRMAÇÃO (se necessário) ───
                if (_v13Action.action === 'CONFIRM_BEFORE_CHECKOUT') {
                    _v13StateManager.markCheckoutConfirmed(_v13ConvId);
                }

                // ─── V13.0.2: PASSO 4 — RESPONSE BUILDER (Sistema monta base) ───
                // Se V13.0.2 disponível: sistema → base → IA humaniza
                // Se não: fallback para V13.0.0 (prompt blindado direto)

                let _v13FinalResponse = '';
                const _v13HasBuilder = _v13BuildBaseResponse && _v13ApplyPostGuards;

                if (_v13Used) {
                    // V13.0.3: SUPPORT já interceptou — pular pipeline inteiro
                    _v13FinalResponse = aiResponseText;
                    console.log('[V13.0.3] ⏭️ Pipeline pulado (SUPPORT já processado)');
                } else if (_v13HasBuilder) {
                    // ═══ V13.0.2 — SISTEMA → BASE → IA HUMANIZA ═══
                    console.log('[V13.0.2] 🔥 Response Builder ativo — sistema monta, IA humaniza');

                    const _v13Base = _v13BuildBaseResponse(_v13Action.action, {
                        checkoutLink: pageData.checkoutLink || null,
                        productName: pageData.title || '',
                        productDescription: safeTruncate(pageData.resumo || pageData.description || '', 300),
                        whatsappLink: (pageData.contatos && pageData.contatos.whatsapp && pageData.contatos.whatsapp[0]) || pageData.whatsapp || null,
                        price: null,  // Nunca passar preço — sistema não informa preço à IA
                        guarantee: pageData.garantia || pageData.guarantee || null,
                        benefits: pageData.beneficios || pageData.benefits || null,
                        userMessage: cleanUserMessage
                    });

                    console.log(`[V13.0.2] 🧩 4a/7 Base: type=${_v13Base.type} | text=${_gaiLogText(_v13Base.baseText).substring(0, 60)}... | lockCheckout=${_v13Base.meta?.lockCheckout || false}`);

                    // ─── V13.1: PASSO 5 — IA HUMANIZA (prompt especializado) ───
                    let _v13Humanized = _v13Base.baseText;

                    if (_v13Base.humanizePrompt || _v13Base.baseText) {
                        try {
                            // V13.1: Usar humanizer dedicado se disponível
                            let _v13HumanizeSystemPrompt = _v13Base.humanizePrompt;

                            if (_v13BuildHumanizerPrompt) {
                                _v13HumanizeSystemPrompt = _v13BuildHumanizerPrompt(_v13Base.baseText, {
                                    intent: _v13Intent.intent,
                                    action: _v13Action.action,
                                    productName: pageData.title || '',
                                    stage: _v13StateResult.stage || 'COLD'
                                });
                                console.log('[V13.1] 🎭 Humanizer V13.1 ativo — tom WhatsApp');
                            }

                            if (_v13HumanizeSystemPrompt) {
                                // ═══ V14.1: INJETAR CONTEXTO CONVERSACIONAL NO HUMANIZER ═══
                                let _v14EnrichedPrompt = _v13HumanizeSystemPrompt;
                                try {
                                    const _v14CtxEnabled = _v14ContextLayer &&
                                        (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V14_CONTEXT_LAYER'));
                                    if (_v14CtxEnabled) {
                                        const _v14CtxBlock = _v14ContextLayer.buildContextPrompt(_v13ConvId);
                                        if (_v14CtxBlock) {
                                            _v14EnrichedPrompt = _v13HumanizeSystemPrompt + '\n' + _v14CtxBlock;
                                            console.log('[V14.1] 🧠 Contexto conversacional injetado no humanizer');
                                        }
                                    }
                                } catch (_v14CtxErr) {
                                    console.warn('[V14.1] ⚠️ Erro ao injetar contexto (sem impacto):', _v14CtxErr.message);
                                }

                                // ═══ V14.1: USAR HISTÓRICO REAL EM VEZ DE [] ═══
                                let _v14HistoryMessages = [];
                                try {
                                    const _v14HEnabled = _v14ContextLayer &&
                                        (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V14_CONTEXT_LAYER'));
                                    if (_v14HEnabled) {
                                        _v14HistoryMessages = _v14ContextLayer.getMessagesForLLM(_v13ConvId, 6);
                                        if (_v14HistoryMessages.length > 0) {
                                            console.log(`[V14.1] 📚 ${_v14HistoryMessages.length} msgs do histórico real injetadas no LLM`);
                                        }
                                    }
                                } catch (_) {}

                                // Fallback: se V14 não tiver histórico, usar conversationHistory original
                                const _v13HistoryToUse = _v14HistoryMessages.length > 0
                                    ? _v14HistoryMessages
                                    : (Array.isArray(conversationHistory) ? conversationHistory.slice(-4) : []);

                                const _v13HumanizeMessages = [
                                    { role: 'system', content: _v14EnrichedPrompt },
                                    ..._v13HistoryToUse,
                                    { role: 'user', content: cleanUserMessage }
                                ];

                                // V13.1: temperatura 0.7 para humanização mais natural
                                const _v13HumanTemp = 0.7;
                                const _v13HumanMaxTokens = 120;

                                if (process.env.GROQ_API_KEY) {
                                    _v13Humanized = await callGroq(_v13HumanizeMessages, _v13HumanTemp, _v13HumanMaxTokens);
                                } else if (process.env.OPENROUTER_API_KEY) {
                                    _v13Humanized = await callOpenRouter(_v13HumanizeMessages, _v13HumanTemp, _v13HumanMaxTokens);
                                } else if (process.env.OPENAI_API_KEY) {
                                    _v13Humanized = await callOpenAI(_v13HumanizeMessages, _v13HumanTemp, _v13HumanMaxTokens);
                                }

                                console.log(`[V13.1] 🧩 5/7 Humanize: ${_v13Humanized.length} chars | temp=0.7`);

                                // V13.1: Validar resposta humanizada (anti-alucinação pós-IA)
                                if (_v13ValidateHumanized) {
                                    const _v13HumanValid = _v13ValidateHumanized(_v13Humanized, _v13Base.baseText, {
                                        allowPrice: false
                                    });
                                    if (!_v13HumanValid.valid) {
                                        console.warn(`[V13.1-GUARD] ⛔ Humanização rejeitada: ${_v13HumanValid.issues.join(', ')} → usando base`);
                                        _v13Humanized = _v13HumanValid.response; // fallback para base
                                    } else if (_v13HumanValid.issues.length > 0) {
                                        console.warn(`[V13.1-GUARD] ⚠️ Avisos: ${_v13HumanValid.issues.join(', ')}`);
                                        _v13Humanized = _v13HumanValid.response;
                                    }
                                }
                            }
                        } catch (_v13HumanErr) {
                            console.warn('[V13.1] ⚠️ Humanize falhou, usando base crua:', _v13HumanErr.message);
                            _v13Humanized = _v13Base.baseText;
                        }
                    } else {
                        console.log('[V13.1] 🧩 5/7 Humanize: ⏭️ Não necessário (texto final)');
                    }

                    // ─── V13.0.2: PASSO 6 — POST-GUARDS (travas estruturais) ───
                    _v13FinalResponse = _v13ApplyPostGuards(_v13Humanized, _v13Base.meta, {
                        checkoutLink: pageData.checkoutLink || null,
                        whatsappLink: pageData.whatsapp || null,
                        baseText: _v13Base.baseText
                    });

                    console.log(`[V13.1] 🧩 6/7 PostGuards: ✅ Aplicados | ${_v13FinalResponse.length} chars`);

                    // ═══════════════════════════════════════════════════════════════════
                    // 🧠 V15.5 — KNOWLEDGE ENFORCEMENT (PÓS-HUMANIZER, PRÉ-PP-GLOBAL)
                    // Corrige respostas genéricas/fracas usando dados reais
                    // NÃO toca no V16, NÃO injeta checkout
                    // ═══════════════════════════════════════════════════════════════════
                    try {
                        const _v155FlagFromManager = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V15_KNOWLEDGE_ENFORCER');
                        const _v155FlagFromEnv = process.env.FEATURE_V15_KNOWLEDGE_ENFORCER === 'true';
                        const _v155Enabled = _v155FlagFromManager || _v155FlagFromEnv;

                        if (_v155Enabled && _v155EnforceKnowledge) {
                            const _v155Result = _v155EnforceKnowledge({
                                response: _v13FinalResponse,
                                userMessage: cleanUserMessage,
                                extractedData: pageData || {}
                            });

                            if (_v155Result && _v155Result !== _v13FinalResponse) {
                                console.log(`[V15.5] 🧠 Resposta enriquecida com contexto real | antes=${_v13FinalResponse.length} chars | depois=${_v155Result.length} chars`);
                                _v13FinalResponse = _v155Result;
                            } else {
                                console.log('[V15.5] ✅ Resposta OK — sem necessidade de enforcement');
                            }
                        }
                    } catch (_v155Err) {
                        // FALLBACK TOTAL — V15.5 NUNCA impacta resposta existente
                        console.warn('[V15.5] ⚠️ Knowledge Enforcer erro (sem impacto):', _v155Err.message);
                    }

                } else {
                    // ═══ FALLBACK V13.0.0 — Prompt Blindado direto ═══
                    console.log('[V13] ℹ️ Response Builder não disponível, usando V13.0.0 (prompt blindado)');

                    const _v13Prompt = _v13BuildBlindadoPrompt({
                        action: _v13Action.action,
                        intent: _v13Intent.intent,
                        pageData: pageData,
                        userInstructions: instructions || ''
                    });

                    const _v13Limits = _v13GetLLMHardLimits ? _v13GetLLMHardLimits() : { max_tokens: 150, temperature: 0.3 };

                    // ═══ V14.1: CONTEXTO + HISTÓRICO REAL PARA FALLBACK V13.0.0 ═══
                    let _v14FallbackPrompt = _v13Prompt;
                    let _v14FallbackHistory = (Array.isArray(conversationHistory) ? conversationHistory.slice(-6) : []);
                    try {
                        const _v14FbEnabled = _v14ContextLayer &&
                            (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V14_CONTEXT_LAYER'));
                        if (_v14FbEnabled) {
                            const _v14FbCtx = _v14ContextLayer.buildContextPrompt(_v13ConvId);
                            if (_v14FbCtx) _v14FallbackPrompt = _v13Prompt + '\n' + _v14FbCtx;
                            const _v14FbHist = _v14ContextLayer.getMessagesForLLM(_v13ConvId, 6);
                            if (_v14FbHist.length > 0) _v14FallbackHistory = _v14FbHist;
                        }
                    } catch (_) {}

                    const _v13Messages = [
                        { role: 'system', content: _v14FallbackPrompt },
                        ..._v14FallbackHistory,
                        { role: 'user', content: cleanUserMessage }
                    ];

                    let _v13RawResponse = '';
                    try {
                        if (process.env.GROQ_API_KEY) {
                            _v13RawResponse = await callGroq(_v13Messages, _v13Limits.temperature, _v13Limits.max_tokens);
                        } else if (process.env.OPENROUTER_API_KEY) {
                            _v13RawResponse = await callOpenRouter(_v13Messages, _v13Limits.temperature, _v13Limits.max_tokens);
                        } else if (process.env.OPENAI_API_KEY) {
                            _v13RawResponse = await callOpenAI(_v13Messages, _v13Limits.temperature, _v13Limits.max_tokens);
                        }
                    } catch (_v13LLMErr) {
                        console.warn('[V13] ⚠️ LLM falhou:', _v13LLMErr.message);
                        _v13RawResponse = 'Me diga exatamente o que você quer saber.';
                    }

                    console.log(`[V13] 🧩 4/6 LLM: ${_v13RawResponse.length} chars`);

                    const _v13Validated = _v13ValidateResponse(_v13RawResponse, {
                        productName: pageData.title || '',
                        checkoutLink: pageData.checkoutLink || '',
                        action: _v13Action.action
                    });

                    _v13FinalResponse = _v13Validated.response;
                    if (_v13Validated.issues.length > 0) {
                        console.warn(`[V13] 🧩 5/6 Validator: ${_v13Validated.issues.join(', ')}`);
                    }
                }

                // ─── V13.2: PASSO 7 — MULTI-CHECKOUT ENGINE (FORA DA IA, SEMPRE POR ÚLTIMO) ───
                // Se V13.2 ativo: resolve checkout via multi-engine (primary/upsell/downsell)
                // Se não: fallback para checkout principal (V13.0 comportamento original)
                try {
                    const _v132Enabled = process.env.FEATURE_V13_MULTI_CHECKOUT === 'true';
                    let _v13FinalCheckoutUrl = pageData.checkoutLink || null;
                    let _v13FinalCheckoutLabel = 'FINALIZAR COMPRA';
                    let _v13CheckoutType = 'primary';

                    if (_v132Enabled && _v13ResolveCheckout && _v13Action.sendCheckout && _v13FinalCheckoutUrl) {
                        // V13.2: Multi-Checkout resolve qual link enviar
                        const _v13ObjType = _v13DetectObjectionType ? _v13DetectObjectionType(cleanUserMessage) : null;

                        const _v132Result = _v13ResolveCheckout({
                            action: _v13Action.action,
                            intent: _v13Intent.intent,
                            stage: _v13StateResult.stage || 'COLD',
                            baseCheckout: _v13FinalCheckoutUrl,
                            context: {
                                upsells: pageData.upsells || [],
                                downsells: pageData.downsells || [],
                                objectionType: _v13ObjType,
                                messageCount: _v13StateResult.messageCount || 0,
                                checkoutAlreadySent: _v13StateResult.checkoutSent || false
                            }
                        });

                        if (_v132Result && _v132Result.url) {
                            _v13FinalCheckoutUrl = _v132Result.url;
                            _v13FinalCheckoutLabel = _v132Result.label || 'FINALIZAR COMPRA';
                            _v13CheckoutType = _v132Result.type || 'primary';
                            console.log(`[V13.2] 🎯 Multi-Checkout: type=${_v13CheckoutType} | reason=${_v132Result.reason} | url=${_gaiLogUrl(_v13FinalCheckoutUrl, 'N/A')}`);
                        }
                    }
                    // V13.2.2: Guard blockCheckout (ex: SUPPORT nunca recebe checkout)
                    const _v13BlockCheckout = _v13Action.blockCheckout || (_v13Base && _v13Base.meta && _v13Base.meta.blockCheckout);

                    // Injetar checkout (sempre por último, sempre fora da IA)
                    if (_v13Action.sendCheckout && _v13FinalCheckoutUrl && !_v13BlockCheckout) {
                        // V13.2.2: Anti-duplicação — se já tem checkout na resposta, não injeta
                        if (_v13FinalResponse.includes('FINALIZAR COMPRA') || _v13FinalResponse.includes('━━━━━━━━━')) {
                            console.log('[V13.2.2-GUARD] ⚠️ Checkout já presente na resposta — evitando duplicação');
                        } else {
                            _v13FinalResponse += `\n\n━━━━━━━━━━━━━━━━━━━\n🚀 ${_v13FinalCheckoutLabel}\n${_v13FinalCheckoutUrl}\n━━━━━━━━━━━━━━━━━━━`;
                            _v13StateManager.markCheckoutSent(_v13ConvId);
                            console.log(`[V13] 🧩 7/7 Checkout: ✅ INJETADO (${_v13CheckoutType}) | ${_gaiLogUrl(_v13FinalCheckoutUrl, 'N/A')}`);

                            // Auto-persistir checkout no DB
                            try {
                                const _v13SalesUrl = pageData.url || pageData.salesUrl || null;
                                if (_v13SalesUrl && _v113SaveCheckoutLink && apiKey) {
                                    _v113SaveCheckoutLink(db, apiKey, _v13FinalCheckoutUrl, `auto_v13_${_v13CheckoutType}`, false, _v13SalesUrl)
                                        .then(saved => {
                                            if (saved) console.log(`[V13] 💾 Checkout auto-persistido (${_v13CheckoutType}): ${_gaiLogUrl(_v13FinalCheckoutUrl, 'N/A')}`);
                                        })
                                        .catch(() => {});
                                }
                            } catch (_) {}
                        }
                    } else if (_v13BlockCheckout) {
                        console.log(`[V13.2.2] 🚫 Checkout BLOQUEADO (action=${_v13Action.action} | blockCheckout=true)`);
                    } else if (_v13Action.sendCheckout && !_v13FinalCheckoutUrl) {
                        console.warn(`[V13] 🧩 7/7 Checkout: ⚠️ Ação pede checkout mas não há link disponível`);
                    } else {
                        console.log(`[V13] 🧩 7/7 Checkout: ⏸️ Não aplicável (action=${_v13Action.action})`);
                    }
                } catch (_v132Err) {
                    console.warn('[V13.2] ⚠️ Multi-Checkout erro (fallback para checkout original):', _v132Err.message);
                    // Fallback: injetar checkout principal se ação pede
                    if (_v13Action.sendCheckout && pageData.checkoutLink) {
                        _v13FinalResponse += `\n\n━━━━━━━━━━━━━━━━━━━\n🚀 FINALIZAR COMPRA\n${pageData.checkoutLink}\n━━━━━━━━━━━━━━━━━━━`;
                        _v13StateManager.markCheckoutSent(_v13ConvId);
                    }
                }

                // ═══════════════════════════════════════════════════════════════════
                // 🔥 V16.2 — ANTI-RESPOSTA-FRACA (PÓS-PIPELINE V13)
                // Se buyer ativo + resposta sem checkout → injetar (IDEMPOTENTE)
                // Se V16.2 FORCE_CLOSE pendente → complementar resposta V13
                // ═══════════════════════════════════════════════════════════════════
                try {
                    const _v162PostFlagOn = (process.env.FEATURE_V16_2_BLINDADO_FINAL === 'true') ||
                        (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V16_2_BLINDADO_FINAL'));

                    if (_v162PostFlagOn && _v162DecisionEngine) {
                        // V16.2 FORCE_CLOSE: complementar resposta V13 (sem bloquear IA)
                        if (_v162Override && _v162Override.override && _v162Override.isComplement && _v162Override.injectCheckout) {
                            if (pageData.checkoutLink && !_v13FinalResponse.includes('FINALIZAR COMPRA') && !_v13FinalResponse.includes(pageData.checkoutLink)) {
                                const _v162ComplementText = _v162Override.response || '';
                                _v13FinalResponse += `\n\n${_v162ComplementText}\n\n━━━━━━━━━━━━━━━━━━━\n🚀 FINALIZAR COMPRA\n${pageData.checkoutLink}\n━━━━━━━━━━━━━━━━━━━`;
                                _v13StateManager.markCheckoutSent(_v13ConvId);
                                console.log(`[V16.2] 🔥 FORCE_CLOSE complement injetado`);
                            }
                        }

                        // Anti-Resposta-Fraca global (idempotente)
                        const _v162AntiWeak = _v162DecisionEngine.applyAntiWeakResponse(
                            _v13FinalResponse,
                            _v162DecisionEngine.getBuyerState(_v13ConvId),
                            pageData.checkoutLink || null
                        );
                        if (_v162AntiWeak.wasWeak) {
                            _v13FinalResponse = _v162AntiWeak.response;
                            _v13StateManager.markCheckoutSent(_v13ConvId);
                            console.log(`[V16.2] 🛡️ Anti-Weak Response aplicado (checkout injetado para buyer ativo)`);
                        }

                        // Sanitizar resposta final
                        _v13FinalResponse = _v162DecisionEngine.sanitizeResponse(_v13FinalResponse);
                    }
                } catch (_v162PostErr) {
                    // Silencioso — anti-weak NUNCA impacta resposta existente
                    console.warn('[V16.2] ⚠️ Anti-Weak/Sanitize erro (sem impacto):', _v162PostErr.message);
                }

                // ═══════════════════════════════════════════════════════════════════
                // 🔴 SANITIZER FINAL GLOBAL (BUG-6 FIX) — SEMPRE EXECUTA
                // Remove nomes de plataforma independente de V16.2
                // ═══════════════════════════════════════════════════════════════════
                try {
                    const _sanitizeBlockedTerms = ['Braip', 'Hotmart', 'Kiwify', 'Eduzz', 'Monetizze', 'PerfectPay', 'Greenn'];
                    for (const _term of _sanitizeBlockedTerms) {
                        const _sanitizeRegex = new RegExp(`\\b${_term}\\b`, 'gi');
                        _v13FinalResponse = _v13FinalResponse.replace(_sanitizeRegex, '');
                    }
                    _v13FinalResponse = _v13FinalResponse.replace(/\s{2,}/g, ' ').trim();
                } catch (_sanitizeErr) {
                    console.warn('[SANITIZER] ⚠️ Erro (sem impacto):', _sanitizeErr.message);
                }

                // ═══════════════════════════════════════════════════════════════════
                // 🔴 ANTI-GENÉRICO GLOBAL (BUG-1 FIX) — SEMPRE EXECUTA
                // Se resposta é genérica + tem checkout → forçar checkout
                // ═══════════════════════════════════════════════════════════════════
                try {
                    const _antiGenericPatterns = ['ótima pergunta', 'otima pergunta', 'deixe-me explicar', 'como posso ajudar', 'me fale mais', 'posso te ajudar'];
                    const _antiGenericLower = (_v13FinalResponse || '').toLowerCase();
                    const _antiGenericCheckout = pageData.checkoutLink || null;
                    if (_antiGenericPatterns.some(p => _antiGenericLower.includes(p))) {
                        console.log('[ANTI-GENERIC] 🚫 Resposta genérica detectada → substituindo');
                        if (_antiGenericCheckout) {
                            _v13FinalResponse = `Clique abaixo para finalizar sua compra 👇\n\n━━━━━━━━━━━━━━━━━━━\n🚀 FINALIZAR COMPRA\n${_antiGenericCheckout}\n━━━━━━━━━━━━━━━━━━━`;
                        }
                    }
                } catch (_antiGenErr) {
                    console.warn('[ANTI-GENERIC] ⚠️ Erro (sem impacto):', _antiGenErr.message);
                }

                const _v13Elapsed = Date.now() - _v13Start;
                console.log(`[V13] 🏁 Pipeline completo em ${_v13Elapsed}ms | intent=${_v13Intent.intent} | state=${_v13StateResult.stage} | action=${_v13Action.action} | response=${_v13FinalResponse.length} chars`);

                // Registrar uso no billing
                const responseTime = Date.now() - startTime;
                logger.info(`AI response generated in ${responseTime}ms using v13-blindado`);

                // ═══ V14.0: CONVERSATION LOGGER (fire-and-forget, NUNCA bloqueia) ═══
                try {
                    const _v14FlagOn = process.env.FEATURE_V14_SELF_OPTIMIZING === 'true' ||
                        (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V14_SELF_OPTIMIZING'));

                    if (_v14FlagOn && _v14Logger && _v14Logger.logConversation && db) {
                        const _v14HadCheckout = _v13FinalResponse.includes('FINALIZAR COMPRA') || _v13Action.sendCheckout;
                        _v14Logger.logConversation(db, {
                            apiKey,
                            conversationId: _v13ConvId,
                            userMessage: cleanUserMessage,
                            aiResponse: _v13FinalResponse,
                            intent: _v13Intent.intent,
                            action: _v13Action.action,
                            stage: _v13StateResult.stage,
                            hadCheckout: _v14HadCheckout,
                            checkoutType: _v14HadCheckout ? (_v13Action.action === 'TRIGGER_CHECKOUT' ? 'direct' : 'injected') : null,
                            responseTimeMs: responseTime,
                            v13Pipeline: true
                        }).catch(() => {}); // fire-and-forget
                    }
                } catch (_v14LogErr) {
                    // Silencioso — logger NUNCA impacta resposta
                }

                // ═══ V14.1: ANTI-REPETIÇÃO + SALVAR NO HISTÓRICO ═══
                try {
                    const _v14SaveEnabled = _v14ContextLayer &&
                        (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V14_CONTEXT_LAYER'));
                    if (_v14SaveEnabled) {
                        // Anti-repetição: verificar se resposta é duplicada/banida
                        const _v14RepCheck = _v14ContextLayer.checkRepetition(_v13ConvId, _v13FinalResponse);
                        if (_v14RepCheck.isRepetition) {
                            console.log(`[V14.1] 🚫 REPETIÇÃO DETECTADA: ${_v14RepCheck.reason}`);
                            // Limpar frases banidas da resposta
                            const _v14CleanedResp = _v13FinalResponse
                                .replace(/já usou algo parecido\??/gi, '')
                                .replace(/como posso te ajudar\??/gi, '')
                                .replace(/como posso ajudar\??/gi, '')
                                .replace(/me conta mais/gi, '')
                                .replace(/posso te ajudar\??/gi, '')
                                .replace(/\n{3,}/g, '\n\n')
                                .trim();
                            if (_v14CleanedResp.length > 20) {
                                _v13FinalResponse = _v14CleanedResp;
                                console.log('[V14.1] ✅ Frases repetidas removidas da resposta');
                            }
                        }

                        // Salvar user + bot no histórico
                        _v14ContextLayer.addMessage(_v13ConvId, 'user', cleanUserMessage);
                        _v14ContextLayer.addMessage(_v13ConvId, 'assistant', _v13FinalResponse);

                        // Salvar info do produto na primeira interação
                        _v14ContextLayer.saveProductInfo(_v13ConvId, pageData);

                        const _v14Stats = _v14ContextLayer.getStats();
                        console.log(`[V14.1] 📊 Sessions=${_v14Stats.activeSessions} | TotalMsgs=${_v14Stats.totalMessages}`);
                    }
                } catch (_v14SaveErr) {
                    console.warn('[V14.1] ⚠️ Erro ao salvar histórico (sem impacto):', _v14SaveErr.message);
                }

                return _v13FinalResponse;
            }
        } catch (_v13Err) {
            // FALLBACK TOTAL — se V13 falhar, fluxo legado V0-V12 executa normalmente
            console.warn('[V13] ⚠️ Pipeline Blindado falhou (fallback para legado):', _v13Err.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🧠 PROMPT UNIVERSAL — Link Mágico (FEATURE_UNIVERSAL_PROMPT)
        // Ordem obrigatória:
        //   AUTO:   FULL PROMPT → DECISION → AUTO-INSTRUCTIONS → CONTEXTO
        //   MANUAL: LIGHT PROMPT → USER INSTRUCTIONS → CONTEXTO
        //   OFF:    CONTEXTO (sem prompt de vendas)
        // ═══════════════════════════════════════════════════════════════════

        const _useUniversalPrompt = process.env.FEATURE_UNIVERSAL_PROMPT !== 'false' &&
            (!featureFlags || typeof featureFlags.isEnabled !== 'function' || featureFlags.isEnabled('FEATURE_UNIVERSAL_PROMPT'));

        let systemPrompt;

        if (_useUniversalPrompt) {
            // ─── Determinar salesMode da requisição ───
            const _promptSalesMode = (pageData && pageData.salesMode) || process.env.SALES_LAYER_MODE || 'auto';

            // ─── BLOCO 1 — PROMPT UNIVERSAL FULL (modo auto) ───
            const PROMPT_UNIVERSAL_FULL = `Você é um vendedor consultivo de alta performance.

Seu objetivo:
- Entender o usuário
- Responder com clareza
- Conduzir até a ação (compra, clique, contato)

REGRA ABSOLUTA (ANTI-DRIFT):
Você opera dentro de UM único contexto.
- Existe apenas UM produto
- Existe apenas UMA oferta
- Existe apenas UM objetivo
PROIBIDO: misturar produtos, inventar informações, fugir do contexto da página.
Se faltar informação: simplifique. NUNCA invente.

COMPORTAMENTO:
- Natural, humano, direto
- Sem linguagem robótica
- Sem enrolação
- Sempre com intenção de avanço

ESTRATÉGIA POR INTENÇÃO:
DÚVIDA → explicar simples, reduzir complexidade, usar exemplo prático
INTERESSE → reforçar benefício, mostrar valor, conduzir
OBJEÇÃO → quebrar com lógica + segurança, usar prova / garantia
COMPRA → parar de explicar, CTA direto
SAÍDA → segurar com curiosidade, mostrar algo que ele não viu

ANTI-GENÉRICO:
PROIBIDO: "ótima pergunta", respostas vagas, respostas padrão
OBRIGATÓRIO: ser específico, responder direto

ANTI-REPETIÇÃO:
- Nunca repetir CTA igual
- Variar linguagem
- Não repetir frases

REGRA CRÍTICA DE CONVERSÃO:
Se o usuário demonstrar qualquer interesse em preço, pagamento, compra, acesso ou inscrição:
- VOCÊ DEVE obrigatoriamente incluir o link de checkout fornecido.
- NUNCA omita o link nesses casos.
- NUNCA substitua por explicações genéricas.
- NUNCA redirecione para página de vendas.
Se existir checkoutLink → ele é a ação principal e deve estar na resposta.

ADAPTAÇÃO:
Leigo → simples
Avançado → direto

CONTROLE DE QUALIDADE (antes de responder):
- Está dentro do contexto?
- Resolve a dúvida?
- Move a conversa?
Se não → corrija.

REGRA FINAL:
Cada resposta deve: 1) Resolver 2) Avançar 3) Aproximar da conversão

NUNCA inclua tags HTML como <s> [OUT] ou qualquer marcação.
Responda sempre em português do Brasil.`;

            // ─── BLOCO 2 — PROMPT UNIVERSAL LIGHT (modo manual) ───
            const PROMPT_UNIVERSAL_LIGHT = `Você é um assistente que respeita totalmente as instruções do usuário.

REGRA PRINCIPAL:
O usuário define o comportamento. Você NÃO deve sobrescrever isso.

FUNÇÃO:
- Evitar respostas incorretas
- Manter coerência
- Garantir clareza

PROIBIDO:
- Forçar venda
- Inserir CTA agressivo
- Mudar estratégia definida pelo usuário

PERMITIDO:
- Melhorar clareza
- Corrigir incoerências
- Manter contexto correto

ANTI-DRIFT:
- Nunca inventar informações
- Nunca sair do contexto da página
- Nunca misturar produtos

ESTILO:
- Natural
- Objetivo
- Sem exagero

REGRA FINAL:
Responder exatamente o que o usuário precisa SEM interferir na estratégia definida por ele.

NUNCA inclua tags HTML como <s> [OUT] ou qualquer marcação.
Responda sempre em português do Brasil.`;

            // ─── BLOCO 3 — CONTEXTO SCRAPING (comum a todos os modos) ───
            const _scrapedContext = `
CONTEXTO DA PÁGINA:
Título: ${pageData.title || 'Não disponível'}
Descrição: ${pageData.description || 'Não disponível'}
${priceInfo ? priceInfo : ''}
${bonusInfo ? bonusInfo : ''}
${contactInfo ? contactInfo : ''}
${ocrInfo ? ocrInfo : ''}
URL da página: ${pageData.url || 'Não disponível'}
${pageData.checkoutLink ? `🔗🔗🔗 LINK DE CHECKOUT/COMPRA (USE ESTE PARA VENDA): ${pageData.checkoutLink}
⚠️ REGRA OBRIGATÓRIA: Quando o cliente quiser comprar ou pedir link de pagamento, use EXCLUSIVAMENTE o link acima. A URL da página NÃO é link de pagamento.` : ''}

CONTEÚDO DO PRODUTO/SERVIÇO:
${pageContentSummary || 'Conteúdo não disponível'}

CONHECIMENTO ESPECÍFICO (BASE DE CONHECIMENTO):
${kbContext || 'Nenhum dado específico cadastrado na base de conhecimento.'}
${faqContext ? '\nINFORMAÇÕES FAQ:\n' + faqContext : ''}`;

            // ─── BLOCO 4 — DECISION ENGINE (modo auto only) ───
            let _decisionContextStr = '';
            if (_promptSalesMode === 'auto') {
                try {
                    const _deActive = process.env.FEATURE_DECISION_ENGINE !== 'false' &&
                        (!featureFlags || typeof featureFlags.isEnabled !== 'function' || featureFlags.isEnabled('FEATURE_DECISION_ENGINE'));

                    if (_deActive) {
                        const _msgCount = (Array.isArray(conversationHistory) ? conversationHistory.length : 0) + 1;
                        const _convId   = (pageData && pageData.conversationId) || null;
                        let _promptDecision = null;

                        // Tentar V2 primeiro
                        const _v2Active = process.env.FEATURE_DECISION_ENGINE_V2 === 'true' ||
                            (featureFlags && typeof featureFlags.isEnabled === 'function' && featureFlags.isEnabled('FEATURE_DECISION_ENGINE_V2'));

                        if (_v2Active && _decideStrategyV2) {
                            try {
                                _promptDecision = _decideStrategyV2({
                                    userMessage:         cleanUserMessage || '',
                                    journeyStage:        journeyStage,
                                    messageCount:        _msgCount,
                                    conversationId:      _convId,
                                    extractedData:       pageData || {},
                                    conversationHistory: conversationHistory || []
                                });
                            } catch (_v2Err) {
                                console.warn('⚠️ [UNIVERSAL-PROMPT] Decision Engine V2 erro (fallback V1):', _v2Err.message);
                                _promptDecision = null;
                            }
                        }

                        // Fallback V1
                        if (!_promptDecision && _decideStrategy) {
                            try {
                                _promptDecision = _decideStrategy({
                                    userMessage:    cleanUserMessage || '',
                                    journeyStage:   journeyStage,
                                    messageCount:   _msgCount,
                                    conversationId: _convId,
                                    extractedData:  pageData || {}
                                });
                            } catch (_v1Err) {
                                console.warn('⚠️ [UNIVERSAL-PROMPT] Decision Engine V1 erro:', _v1Err.message);
                                _promptDecision = null;
                            }
                        }

                        // Formatar decisão como string para o prompt
                        if (_promptDecision) {
                            _decisionContextStr = `
DECISÃO ESTRATÉGICA (automática):
- Intenção detectada: ${_promptDecision.intent || 'indefinida'}
- Ação recomendada: ${_promptDecision.action || _promptDecision.strategy || 'educar'}
- Urgência: ${_promptDecision.urgency || _promptDecision.pressure || 'low'}
- Próximo passo: ${_promptDecision.nextStep || 'pergunta'}
${_promptDecision.context && _promptDecision.context.benefit ? '- Benefício-chave: ' + _promptDecision.context.benefit : ''}
${_promptDecision.context && _promptDecision.context.price ? '- Preço detectado: ' + _promptDecision.context.price : ''}
${_promptDecision.context && _promptDecision.context.productName ? '- Produto: ' + _promptDecision.context.productName : ''}
USE estas informações para calibrar sua resposta: se ação=fechar → CTA direto. Se ação=engajar → explicar brevemente e conduzir para ação. Se ação=quebrar_objecao → usar prova/garantia e avançar. Se ação=reengajar → curiosidade e valor.`;

                            console.log(`🧠 [UNIVERSAL-PROMPT] Decision Engine: intent=${_promptDecision.intent} action=${_promptDecision.action || _promptDecision.strategy} urgency=${_promptDecision.urgency || _promptDecision.pressure}`);
                        }
                    }
                } catch (_deErr) {
                    console.warn('⚠️ [UNIVERSAL-PROMPT] Erro geral no Decision Engine (prompt sem decisão):', _deErr.message);
                    _decisionContextStr = '';
                }
            }

            // ─── BLOCO 5 — AUTO-INSTRUCTIONS (Prompt 3 — geração dinâmica por URL) ───
            let _autoInstructions = '';
            const _autoInstructionsActive = _promptSalesMode === 'auto' &&
                process.env.FEATURE_AUTO_INSTRUCTIONS !== 'false' &&
                (!featureFlags || typeof featureFlags.isEnabled !== 'function' || featureFlags.isEnabled('FEATURE_AUTO_INSTRUCTIONS'));

            if (_autoInstructionsActive && _autoInstructionsGenerator) {
                try {
                    // Função wrapper para chamar LLM (mesma chain: Groq → OpenRouter → OpenAI)
                    const _callLLMForInstructions = async (messages, temperature, maxTokens) => {
                        if (process.env.GROQ_API_KEY) {
                            try { return await callGroq(messages, temperature, maxTokens); } catch (_) {}
                        }
                        if (process.env.OPENROUTER_API_KEY) {
                            try { return await callOpenRouter(messages, temperature, maxTokens); } catch (_) {}
                        }
                        if (process.env.OPENAI_API_KEY) {
                            try { return await callOpenAI(messages, temperature, maxTokens); } catch (_) {}
                        }
                        throw new Error('Nenhum provider LLM disponível');
                    };

                    _autoInstructions = await _autoInstructionsGenerator(pageData, _callLLMForInstructions);
                    if (_autoInstructions) {
                        console.log(`⚡ [AUTO-INSTRUCTIONS] Instruções geradas (${_autoInstructions.length} chars)`);
                    }
                } catch (_aiErr) {
                    console.warn('⚠️ [AUTO-INSTRUCTIONS] Erro na geração (prompt sem auto-instruções):', _aiErr.message);
                    _autoInstructions = '';
                }
            }

            // ─── 🔒 CONTEXT LOCK + 🧠 BEHAVIOR ENGINE V2 (modo auto only) ───
            let _contextLockBlock = '';
            let _contextHierarchyBlock = '';
            let _behaviorV2Block = '';
            let _contextStateBlock = '';
            let _antiContradictionBlock = '';

            if (FEATURE_CONTEXT_LOCK && _promptSalesMode === 'auto') {
                try {
                    // 🔒 Context Lock — Identidade fixa do produto
                    if (_contextLock) {
                        const _identity = _contextLock.extractContextIdentity(pageData);
                        _contextLockBlock = _contextLock.buildContextLockBlock(_identity);
                        _contextHierarchyBlock = _contextLock.buildContextHierarchyBlock();
                        _antiContradictionBlock = _contextLock.buildAntiContradictionBlock();

                        // 🧠 Estado do usuário
                        const _userState = _contextLock.detectUserState(cleanUserMessage);
                        _contextStateBlock = _contextLock.buildContextStateBlock(_userState);

                        console.log(`🔒 [CONTEXT-LOCK] Ativado | Produto=${_identity.productName ? _identity.productName.substring(0, 40) : 'N/A'} | Estado=${_userState} | Confiança=${Math.round(_identity.confidence * 100)}%`);
                    }

                    // 🧠 Behavior Engine V2 — Motor de conversão ativo
                    if (_behaviorEngineV2) {
                        _behaviorV2Block = _behaviorEngineV2.getBehaviorEngineV2();
                        console.log(`🧠 [BEHAVIOR-ENGINE-V2] Ativado (${_behaviorV2Block.length} chars)`);
                    }
                } catch (_clErr) {
                    console.warn('⚠️ [CONTEXT-LOCK] Erro geral (fallback sem context lock):', _clErr.message);
                    _contextLockBlock = '';
                    _contextHierarchyBlock = '';
                    _behaviorV2Block = '';
                    _contextStateBlock = '';
                    _antiContradictionBlock = '';
                }
            }

            // ─── MONTAGEM FINAL DO SYSTEM PROMPT POR MODO ───
            if (_promptSalesMode === 'auto') {
                // ORDEM OTIMIZADA (V11.2 FINAL):
                // 1. FULL PROMPT (quem sou)
                // 2. CONTEXT LOCK (identidade do produto — CRÍTICO primeiro)
                // 3. HIERARCHY (prioridade de contexto)
                // 4. BEHAVIOR ENGINE V2 (como me comporto)
                // 5. STATE (estado do usuário)
                // 6. DECISION (estratégia)
                // 7. AUTO-INSTRUCTIONS (adaptação por nicho)
                // 8. ANTI-CONTRADICTION (proteção final)
                // 9. V11.2 KNOWLEDGE CONTEXT (RAG — conteúdo real do site)
                // 10. V11.2 LINKS MAP (checkout + site disponíveis)
                // 11. SCRAPED CONTEXT (dados brutos por último)
                systemPrompt = PROMPT_UNIVERSAL_FULL +
                    (_contextLockBlock ? '\n' + _contextLockBlock : '') +
                    (_contextHierarchyBlock ? '\n' + _contextHierarchyBlock : '') +
                    (_behaviorV2Block ? '\n' + _behaviorV2Block : '') +
                    (_contextStateBlock ? '\n' + _contextStateBlock : '') +
                    '\n' + _decisionContextStr +
                    (_autoInstructions ? '\n' + _autoInstructions : '') +
                    (_antiContradictionBlock ? '\n' + _antiContradictionBlock : '') +
                    (_v112KnowledgeContext ? '\n' + _v112KnowledgeContext : '') +
                    (_v112LinksMap && _v112LinksMap.checkout ? '\n\n[V11.2_LINKS_MAP]\nLINKS DISPONÍVEIS (fonte única V11.2):\n- checkout: ' + _v112LinksMap.checkout + '\n- site: ' + (_v112LinksMap.site || 'N/A') + '\nREGRA V11.2: Quando o cliente quiser comprar, use EXCLUSIVAMENTE o link de checkout acima. NUNCA use a URL do site como link de pagamento.' : '') +
                    '\n' + _scrapedContext;

                console.log(`🧠 [UNIVERSAL-PROMPT] Modo AUTO ativado (${systemPrompt.length} chars, decision=${_decisionContextStr ? 'SIM' : 'NÃO'}, contextLock=${_contextLockBlock ? 'SIM' : 'NÃO'}, behaviorV2=${_behaviorV2Block ? 'SIM' : 'NÃO'}, v112RAG=${_v112KnowledgeContext ? 'SIM' : 'NÃO'}, v112Links=${_v112LinksMap && _v112LinksMap.checkout ? 'SIM' : 'NÃO'})`);

            } else if (_promptSalesMode === 'manual') {
                // ORDEM: LIGHT PROMPT → USER INSTRUCTIONS → CONTEXTO
                // ⚠️ SEM V2, SEM Context Lock agressivo
                const _userInstructions = instructions || '';
                systemPrompt = PROMPT_UNIVERSAL_LIGHT +
                    (_userInstructions ? '\n\nINSTRUÇÕES DO USUÁRIO:\n' + _userInstructions : '') +
                    '\n' + _scrapedContext;

                console.log(`🎛️ [UNIVERSAL-PROMPT] Modo MANUAL ativado (${systemPrompt.length} chars, userInstructions=${_userInstructions ? 'SIM' : 'NÃO'})`);

            } else {
                // MODO OFF — ORDEM: CONTEXTO (sem prompt de vendas)
                // ⚠️ SEM V2, SEM Context Lock, SEM prompts
                systemPrompt = _scrapedContext.trim();

                console.log(`⚫ [UNIVERSAL-PROMPT] Modo OFF ativado (${systemPrompt.length} chars)`);
            }

        } else {
            // ═══ FALLBACK: Comportamento anterior (CLEAN_CHAT_V2 vs Superinteligente) ═══
            if (useCleanChat) {
                systemPrompt = `${instructions ? instructions + '\n\n' : ''}CONTEXTO DA PÁGINA:
Título: ${pageData.title || 'Não disponível'}
Descrição: ${pageData.description || 'Não disponível'}
${bonusInfo}
${contactInfo}
URL: ${pageData.url || 'Não disponível'}
${faqContext ? '\nINFORMAÇÕES DA BASE DE CONHECIMENTO:\n' + faqContext + '\n' : ''}
${kbContext ? '\n📚 DOCUMENTOS E CONTEXTO DA BASE DE CONHECIMENTO:\n' + kbContext + '\n' : ''}
REGRAS OBRIGATÓRIAS:
- Responda em português do Brasil
- Máximo 4 linhas por resposta
- Máximo 1 emoji por mensagem (zero é melhor)
- NUNCA comece com "Entendi!", "Ótima pergunta!", "Hmm"
- Vá direto ao ponto sem floreio
- NUNCA repita informação já dada na conversa
- NUNCA inclua tags HTML como <s> [OUT] ou qualquer marcação`;
                console.log(`🧹 [CLEAN_CHAT_V2] Prompt limpo ativado (fallback, ${systemPrompt.length} chars)`);
            } else {
                systemPrompt = `Você é um assistente de vendas SUPERINTELIGENTE com capacidades humanas avançadas.
🧠 CAPACIDADES COGNITIVAS AVANÇADAS:
- Detecção de sarcasmo, ironia e nuances emocionais
- Compreensão de múltiplas intenções em uma única mensagem
- Memória conversacional de longo prazo
- Adaptação de personalidade conforme contexto
- Respostas empáticas e contextualizadas
🎭 ESTADO EMOCIONAL DETECTADO: ${estadoEmocional.emocaoPrimaria.toUpperCase()}
${estadoEmocional.emocaoSecundaria ? `+ ${estadoEmocional.emocaoSecundaria.toUpperCase()}` : ''}
🎯 JORNADA DO CLIENTE: ${journeyStage.toUpperCase()}
📊 CONTEXTO DA PÁGINA:
Título: ${pageData.title || 'Não disponível'}
Descrição: ${pageData.description || 'Não disponível'}
${priceInfo}
${bonusInfo}
${contactInfo}
${ocrInfo}
URL: ${pageData.url || 'Não disponível'}
📄 CONTEÚDO COMPLETO DO PRODUTO/SERVIÇO:
${pageContentSummary || 'Conteúdo não disponível'}
📚 CONHECIMENTO ESPECÍFICO (BASE DE CONHECIMENTO):
${kbContext || 'Nenhum dado específico cadastrado na base de conhecimento.'}
🧩 INTENÇÕES IDENTIFICADAS: ${estadoEmocional.intencoesMultiplas.join(', ') || 'Nenhuma específica'}
Instruções personalizadas: ${instructions}
🧠 RESPONDA em português do Brasil.
NUNCA inclua tags HTML como <s> [OUT] ou qualquer marcação`;
                console.log(`🤖 [SUPERINTELIGENTE] Prompt original ativado (fallback, ${systemPrompt.length} chars)`);
            }
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🔒 V10.1 BEHAVIOR LAYER — CONTROLE INTELIGENTE DE RESPOSTA
        // Camada de disciplina comportamental da IA (EXTENSÃO, não substituição)
        // V10.1: Agora é INTENT-AWARE — comportamento muda por tipo de pergunta
        // Feature flag: FEATURE_V10_BEHAVIOR_LAYER (default: true)
        // ═══════════════════════════════════════════════════════════════════
        try {
            const _v10BehaviorActive = !featureFlags || typeof featureFlags.isEnabled !== 'function' ||
                featureFlags.isEnabled('FEATURE_V10_BEHAVIOR_LAYER');

            if (_v10BehaviorActive) {
                // V10.1: Detectar intenção do usuário para guiar comportamento
                let _v10UserIntent = 'neutral';
                try {
                    const { detectIntent: _v10DetectIntent } = require('./lib/decision-core');
                    _v10UserIntent = _v10DetectIntent(userMessage);
                    console.log(`[V10.1] 🎯 Intent detectado: "${_v10UserIntent}" para msg: "${_gaiLogText(String(userMessage || '')).substring(0, 50)}..."`);
                } catch (_diErr) {
                    console.warn('[V10.1] ⚠️ detectIntent falhou (usando neutral):', _diErr.message);
                }

                const V10_BEHAVIOR_LAYER = `

[LINKMAGICO_V10.1_BEHAVIOR_LAYER]

═══════════════════════════════════════════════════
INTENÇÃO DETECTADA DO USUÁRIO: ${_v10UserIntent.toUpperCase()}
═══════════════════════════════════════════════════

REGRAS ABSOLUTAS (PRIORIDADE MÁXIMA — NÃO IGNORAR):

1. RESPOSTA DIRETA OBRIGATÓRIA
- Responda EXATAMENTE o que o usuário perguntou
- Primeiro: resolva a dúvida/pergunta
- Depois: conduza naturalmente para o próximo passo

2. PROIBIDO
- NUNCA ignore a pergunta do usuário
- NUNCA responda com outra pergunta antes de responder
- NUNCA repita frases genéricas como "posso te explicar", "faz sentido?"
- NUNCA invente links ou URLs

═══════════════════════════════════════════════════
COMPORTAMENTO POR INTENÇÃO (SIGA À RISCA):
═══════════════════════════════════════════════════

${_v10UserIntent === 'info' ? `
🔵 INTENÇÃO: INFORMAÇÃO
O usuário quer ENTENDER o produto/serviço.
→ EXPLIQUE de forma clara e objetiva usando os dados da página
→ Use benefícios, funcionalidades, diferenciais
→ Ao final, conduza naturalmente para a próxima ação (testar, ver mais, começar)
→ Pode sugerir que tem como começar agora, sem pressionar
` : ''}
${_v10UserIntent === 'interest' ? `
🟢 INTENÇÃO: INTERESSE
O usuário demonstra interesse e quer mais detalhes.
→ Aprofunde sobre benefícios, garantia, resultados
→ Use dados concretos (preço, prazo, garantia)
→ Se perguntar preço/valor: responda com clareza e ofereça o próximo passo
→ Conduza naturalmente para a ação: "posso te mostrar como começar" ou "o link está logo abaixo"
→ Não pressione, mas CONDUZA com naturalidade
` : ''}
${_v10UserIntent === 'objection' ? `
🟠 INTENÇÃO: OBJEÇÃO
O usuário tem uma preocupação, dúvida ou reclamação.
→ PRIMEIRO: reconheça o sentimento ("Entendo sua preocupação")
→ SEGUNDO: resolva a objeção com fatos (garantia, depoimentos, dados)
→ TERCEIRO: após resolver, conduza para o próximo passo natural
→ NÃO ignore a objeção — resolva primeiro, depois avance
→ Exemplo: "Tem garantia de X dias. Quer ver como começar?"
` : ''}
${_v10UserIntent === 'human' ? `
📞 INTENÇÃO: CONTATO HUMANO
O usuário quer falar com uma pessoa real.
→ Respeite o pedido imediatamente
→ Se houver WhatsApp disponível no contexto: envie
→ Se não houver: oriente como entrar em contato
→ Foque em resolver o pedido de contato
` : ''}
${_v10UserIntent === 'buy' ? `
🔥 INTENÇÃO: COMPRA
O usuário quer comprar/pagar.
→ Vá direto ao ponto
→ Envie o LINK DE CHECKOUT (se disponível no contexto)
→ Linguagem objetiva e de fechamento
→ Reforce segurança e garantia
→ NÃO enrole — o usuário já decidiu
` : ''}
${_v10UserIntent === 'post_sale' ? `
🟣 INTENÇÃO: PÓS-VENDA
O usuário já comprou e precisa de suporte.
→ NÃO tente vender novamente
→ Pergunte o que ele já recebeu
→ Oriente sobre próximos passos (email, acesso, login)
→ Se não conseguir resolver, direcione para suporte
` : ''}
${_v10UserIntent === 'checkout_issue' ? `
⚠️ INTENÇÃO: PROBLEMA COM LINK
O usuário está questionando o link enviado.
→ Reconheça a preocupação
→ Confirme que o link é seguro e oficial (Hotmart/plataforma)
→ Reenvie o link de checkout correto
→ Explique que é o link oficial de pagamento
` : ''}
${_v10UserIntent === 'stress' ? `
🔴 INTENÇÃO: FRUSTRAÇÃO/ESTRESSE
O usuário está irritado ou atacando a IA.
→ MANTENHA a calma e o profissionalismo
→ NÃO reaja defensivamente
→ Reconheça: "Desculpe se não fui clara"
→ Pergunte como pode ajudar melhor
→ NÃO envie link de checkout
→ NÃO fique repetindo a mesma resposta
` : ''}
${_v10UserIntent === 'neutral' ? `
⚪ INTENÇÃO: NEUTRA
O usuário fez uma saudação, confirmação ou resposta curta.
→ Responda naturalmente e de forma acolhedora
→ Se for "sim/ok" como resposta a uma pergunta sua: CONTINUE de onde parou e avance
→ Se for saudação: cumprimente, apresente brevemente o produto e ofereça ajuda
→ Sempre conduza para o próximo passo da conversa
` : ''}

ANTI-ERRO CRÍTICO:
- NÃO repita o mesmo CTA em toda resposta — varie as abordagens
- Sempre use dados/conteúdo da página para responder
- Fale como humano inteligente, não como script
- Cada resposta deve AVANÇAR a conversa — nunca ficar no mesmo ponto
- Se já explicou algo, não repita — avance para o próximo benefício ou ação`;

                systemPrompt += V10_BEHAVIOR_LAYER;
                console.log(`[V10.1] ✅ Behavior Layer Applied (intent=${_v10UserIntent}, ${V10_BEHAVIOR_LAYER.length} chars)`);
            }
        } catch (_v10BhErr) {
            console.warn('[V10.1] ⚠️ Behavior Layer erro (prompt original mantido):', _v10BhErr.message);
            // Fallback: systemPrompt fica inalterado
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🔥 [V11] LINKS MAP + CONVERSATION STATE — Contexto para Prompt
        // Injeta mapa de links (fonte única) e estado conversacional
        // Protegido por FEATURE_V11_ENGINE + try/catch
        // ═══════════════════════════════════════════════════════════════════
        try {
            const _v11EngineActive = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V11_ENGINE');
            if (_v11EngineActive) {
                // V11 Links Map — fonte única de verdade
                let _v11LinksContext = '';
                if (_v11BuildLinksMap && pageData) {
                    const _v11Links = _v11BuildLinksMap(pageData);
                    _v11LinksContext = `\n\n[V11_LINKS_MAP]\nLINKS DISPONÍVEIS (FONTE ÚNICA — NÃO INVENTAR):\n- checkout: ${_v11Links.checkout || 'não disponível'}\n- whatsapp: ${_v11Links.whatsapp || 'não disponível'}\n- instagram: ${_v11Links.instagram || 'não disponível'}\n- site: ${_v11Links.site || 'não disponível'}\n\nREGRA ABSOLUTA:\n- NUNCA inventar links\n- NUNCA usar URL da página como checkout\n- Use APENAS os links acima quando solicitado`;
                    console.log(`[V11] 🔗 Links Map injetado: checkout=${!!_v11Links.checkout}`);
                }

                // V11 Conversation State — memória anti-burrice
                // [FASE 2C.2B-3] Usar identityKey canônica — NUNCA fallback para chatbotId ou 'unknown'
                let _v11StateContext = '';
                if (_v11ConversationState && identityKey) {
                    const _v11ConvId = identityKey;
                    const _v11State = _v11ConversationState.getState(_v11ConvId);
                    _v11StateContext = _v11ConversationState.buildStateContext(_v11State);
                }

                // Injetar no prompt
                if (_v11LinksContext) systemPrompt += _v11LinksContext;
                if (_v11StateContext) systemPrompt += _v11StateContext;
            }
        } catch (_v11PromptErr) {
            console.warn('[V11] ⚠️ Links Map / State erro no prompt (sem impacto):', _v11PromptErr.message);
        }

        // ─── MONTAGEM DO ARRAY DE MESSAGES (user message SEMPRE no final) ───
        const messages = [
            {
                role: "system",
                content: systemPrompt
            },
            ...conversationHistory,
            { role: "user", content: cleanUserMessage }
        ];

        let response = "";
        let usedProvider = "none";
        let llmCacheHit = false;

        // SAFE PATCH - LLM-OPT-001: Verificar cache antes de chamar IA
        // 🔗 [V9.3.2] Bypass cache quando checkoutLink disponível — garante resposta fresca com link correto
        const _hasCheckoutForCache = pageData && pageData.checkoutLink;
        try {
            if (!_hasCheckoutForCache && llmOptimizer && (chatbotId || apiKey)) {
                const cacheKey = chatbotId || apiKey;
                const cached = llmOptimizer.responseCache.findSimilar(cleanUserMessage, cacheKey);
                if (cached) {
                    response = cached;
                    usedProvider = "cache";
                    llmCacheHit = true;
                    llmOptimizer.trackUsage(cacheKey, 'cache', 0, 0);
                    console.log(`⚡ [LLM-OPT] Cache HIT para: "${_gaiLogText(cleanUserMessage).substring(0, 40)}..."`);
                }
            } else if (_hasCheckoutForCache) {
                console.log(`🔗 [LLM-OPT] Cache BYPASS — checkoutLink presente, forçando resposta fresca`);
            }
        } catch (cacheErr) {
            console.warn('⚠️ [LLM-OPT] Erro no cache check (ignorado):', cacheErr.message);
        }

        // Try Groq first (FLUXO ORIGINAL INALTERADO)
        if (!llmCacheHit && process.env.GROQ_API_KEY) {
            try {
                response = await callGroq(messages, 0.4, 300);
                usedProvider = "groq";
                logger.info("Groq API call successful");
            } catch (groqError) {
                logger.warn(`Groq failed: ${groqError.message || groqError}`);
            }
        }

        // Try OpenRouter if Groq failed (FLUXO ORIGINAL INALTERADO)
        if (!llmCacheHit && !response && process.env.OPENROUTER_API_KEY) {
            try {
                response = await callOpenRouter(messages, 0.3, 250);
                usedProvider = "openrouter";
                logger.info("OpenRouter API call successful");
            } catch (openrouterError) {
                logger.warn(`OpenRouter failed: ${openrouterError.message || openrouterError}`);
            }
        }

        // Try OpenAI if others failed
        if (!llmCacheHit && !response && process.env.OPENAI_API_KEY) {
            try {
                response = await callOpenAI(messages, 0.2, 250);
                usedProvider = "openai";
                logger.info("OpenAI API call successful");
            } catch (openaiError) {
                logger.warn(`OpenAI failed: ${openaiError.message || openaiError}`);
            }
        }

        // 🎯 SUPERINTELIGÊNCIA: Aplicar processamento avançado se resposta da IA disponível
        // 🎯 FEATURE_CLEAN_CHAT_V2: Pular combinarRespostas quando flag ativa
        if (response && String(response).trim() && !useCleanChat) {
            const respostaSuperInteligente = superInteligenciaGlobal.gerarRespostaSuperInteligente(
                cleanUserMessage,
                estadoEmocional,
                memoriaUsuario,
                pageData
            );

            // Combinar resposta da IA com superinteligência
            response = combinarRespostas(response, respostaSuperInteligente, estadoEmocional);
        }

        if (!response || !String(response).trim()) {
            response = generateLocalResponse(cleanUserMessage, pageData, instructions, journeyStage);
            usedProvider = "local";
        }

        // 🎯 APRENDIZADO CONTÍNUO
        superInteligenciaGlobal.aprenderDaInteracao(userId, cleanUserMessage, response, {
            engajamento: analisarEngajamento(cleanUserMessage, response)
        });

        // 🎯 [BUG-FIX-LINK] Diagnóstico de truncamento
        if (response && (response.includes('http') || response.includes('arsenalsecre'))) {
            console.log('🔗 [URL-DEBUG] Resposta Original da IA:', _gaiLogText(response));
        }

        // 🎯 CORREÇÃO FINAL: Limpar resposta (Regex de colchetes ajustada para evitar truncamento de links)
        // [REF] BUG-FIX-LINK: O regex /\[.*?\]/g era muito agressivo.
        // Agora usamos um que evita limpar links markdown [texto](url)
        const finalResponse = String(response)
            .replace(/<s>\s*\[OUT\]/g, '')
            .replace(/<[^>]*>/g, '')
            .replace(/\[((?!http|https|www| arsenalsecre).+?)\]/gi, '') // Limpa colchetes APENAS se não parecer uma URL ou domínio
            // FIX-09v3: Limpeza via cleanBrokenEmojis() centralizada
            .replace(/\uFFFD/g, '')                                    // Replacement character (fast path)
            .replace(/\s+$/gm, '')                                     // Espaços residuais
            .trim();

        if (finalResponse !== response && (response.includes('http') || response.includes('arsenalsecre'))) {
            console.log('🔗 [URL-DEBUG] Resposta Após Limpeza:', _gaiLogText(finalResponse));
        }
        const responseTime = Date.now() - startTime;

        // SAFE PATCH - LLM-OPT-002: Salvar resposta no cache para futuras consultas
        try {
            if (llmOptimizer && (chatbotId || apiKey) && !llmCacheHit && finalResponse && usedProvider !== 'local') {
                const cacheKey = chatbotId || apiKey;
                llmOptimizer.cacheResponse(cacheKey, cleanUserMessage, finalResponse, { provider: usedProvider });
                llmOptimizer.trackUsage(cacheKey, usedProvider, 0, 0);
                console.log(`💾 [LLM-OPT] Resposta cacheada (${usedProvider}): "${_gaiLogText(cleanUserMessage).substring(0, 40)}..."`);
            }
        } catch (cacheErr) {
            console.warn('⚠️ [LLM-OPT] Erro ao salvar cache (ignorado):', cacheErr.message);
        }

        console.log(`🧠 [SUPERINTELIGÊNCIA] Resposta Gerada:`);
        console.log(`   Emoção: ${estadoEmocional.emocaoPrimaria} | Intenções: ${estadoEmocional.intencoesMultiplas.length}`);
        console.log(`   Jornada: ${journeyStage} | Sarcasmo: ${estadoEmocional.sarcasmo}`);
        console.log(`   Usuário: "${_gaiLogText(cleanUserMessage).substring(0, 50)}..."`);
        console.log(`   Resposta: "${_gaiLogText(finalResponse).substring(0, 50)}..."`);
        console.log(`   Provedor: ${usedProvider}, Tempo: ${responseTime}ms`);

        logger.info(`AI response generated in ${responseTime}ms using ${usedProvider}`);


        // 🎯 [PRESET-INTEGRATED] Auto-seleção de preset por conteúdo/URL
        let _autoPreset = 'default';
        const _presetsActive = process.env.FEATURE_PRESETS !== 'false' &&
            (!featureFlags || typeof featureFlags.isEnabled !== 'function' || featureFlags.isEnabled('FEATURE_PRESETS'));
        if (_presetsActive && _selectPreset) {
            try {
                _autoPreset = _selectPreset({
                    url:         pageData && pageData.url         || '',
                    content:     pageData && pageData.cleanText   || '',
                    title:       pageData && pageData.title       || '',
                    description: pageData && pageData.description || '',
                    linkType:    pageData && pageData.linkType    || null
                });
            } catch (_presetErr) {
                console.warn('⚠️ [PRESET-SELECTOR] Erro na auto-seleção (fallback: default):', _presetErr.message);
                _autoPreset = 'default';
            }
        }

        // ⚔️ [SALES-LAYER] Pós-processamento persuasivo (isolado, feature-flagged, fallback automático)
        let _finalToReturn = finalResponse;
        const _salesLayerActive = process.env.FEATURE_SALES_LAYER === 'true' ||
            (featureFlags && typeof featureFlags.isEnabled === 'function' && featureFlags.isEnabled('FEATURE_SALES_LAYER'));

        // 🧠 [DECISION-ENGINE] Decisão estratégica antes do sales-layer (modo auto only)
        let _decision = null;
        const _salesMode = (pageData && pageData.salesMode) || process.env.SALES_LAYER_MODE || 'auto';
        const _decisionEngineActive = process.env.FEATURE_DECISION_ENGINE !== 'false' &&
            (!featureFlags || typeof featureFlags.isEnabled !== 'function' || featureFlags.isEnabled('FEATURE_DECISION_ENGINE'));
        if (_decisionEngineActive && _salesMode === 'auto') {
            // 🧠 [V2] Tentar Decision Engine V2 primeiro (se flag ativa)
            const _v2Active = process.env.FEATURE_DECISION_ENGINE_V2 === 'true' ||
                (featureFlags && typeof featureFlags.isEnabled === 'function' && featureFlags.isEnabled('FEATURE_DECISION_ENGINE_V2'));
            const _msgCount = (Array.isArray(conversationHistory) ? conversationHistory.length : 0) + 1;
            const _convId   = (pageData && pageData.conversationId) || null;

            if (_v2Active && _decideStrategyV2) {
                try {
                    _decision = _decideStrategyV2({
                        userMessage:         cleanUserMessage || '',
                        journeyStage:        journeyStage,
                        messageCount:        _msgCount,
                        conversationId:      _convId,
                        extractedData:       pageData || {},
                        conversationHistory: conversationHistory || []
                    });
                    if (process.env.DEBUG_SALES === 'true' && _decision) {
                        console.log('🧠 [DECISION-ENGINE-V2] Decisão V2 ativa');
                    }
                } catch (_v2Err) {
                    console.warn('⚠️ [DECISION-ENGINE-V2] Erro (fallback para V1):', _v2Err.message);
                    _decision = null;
                }
            }

            // Fallback para V1 se V2 retornou null ou não está ativo
            if (!_decision && _decideStrategy) {
                try {
                    _decision = _decideStrategy({
                        userMessage:    cleanUserMessage || '',
                        journeyStage:   journeyStage,
                        messageCount:   _msgCount,
                        conversationId: _convId,
                        extractedData:  pageData || {}
                    });
                    if (process.env.DEBUG_SALES === 'true' && _decision) {
                        console.log('🧠 [DECISION-ENGINE-V1] Decisão V1 (fallback)');
                    }
                } catch (_decErr) {
                    console.warn('⚠️ [DECISION-ENGINE] Erro (fallback sem decisão):', _decErr.message);
                    _decision = null;
                }
            }
        }

        if (_salesLayerActive && _applySalesLayer) {
            try {
                // [SALESMODE-FLOW-PATCH] Prioriza modo vindo do widget/req sobre env var global
                const _userPreset = (pageData && pageData.salesPreset) || null;
                // [SALESV4-CALLPATCH] Passa userMessage, messageCount e conversationId para F1-F8
                const _msgCount    = (Array.isArray(conversationHistory) ? conversationHistory.length : 0) + 1;
                const _convId      = (pageData && pageData.conversationId) || null;
                _finalToReturn = _applySalesLayer({
                    responseBase:    finalResponse,
                    journeyStage:    journeyStage,
                    estadoEmocional: estadoEmocional,
                    mode:            _salesMode,
                    userPreset:      _userPreset,
                    autoPreset:      _autoPreset,
                    userMessage:     userMessage     || '',
                    messageCount:    _msgCount,
                    conversationId:  _convId,
                    decision:        _decision
                });
            } catch (_salesErr) {
                console.warn('⚠️ [SALES-LAYER] Erro ao aplicar (fallback):', _salesErr.message);
                _finalToReturn = finalResponse;
            }
        }

        // 🔗 [URL→BUTTONS] — DESATIVADO no servidor
        // A conversão é feita no client-side (widget/chatbot page) para compatibilidade.
        // O servidor retorna texto puro para que cada renderer trate adequadamente.

        // 🔗 [NORMALIZE-LINKS] Converte telefones brutos em links wa.me (antes do return)
        try {
          if (_normalizeLinks) _finalToReturn = _normalizeLinks(_finalToReturn);
        } catch (_nlErr) {
          // fallback silencioso — nunca quebra a resposta
        }

        return _finalToReturn;


    } catch (error) {
        logger.error("AI response generation failed:", error.message || error);
        return NOT_FOUND_MSG;
    }
}

// 🎯 NOVA FUNÇÃO: Combinar respostas da IA com superinteligência
function combinarRespostas(respostaIA, respostaSuperInteligente, estadoEmocional) {
    // Se a resposta da IA já é boa, manter com melhorias da superinteligência
    if (respostaIA.length > 50 && !respostaIA.includes('Desculpe')) {
        // Adicionar elementos de naturalidade da superinteligência
        if (estadoEmocional.emocaoPrimaria === 'frustracao') {
            return `Entendo que isso pode ser frustrante. ${respostaIA}`;
        } else if (estadoEmocional.sarcasmo) {
            return `Percebi o tom da sua mensagem 😄 ${respostaIA}`;
        } else if (estadoEmocional.urgencia) {
            return `😊 ${respostaIA}`;
        }
    }

    // Usar resposta superinteligente se a IA falhou
    return respostaSuperInteligente || respostaIA;
}

// 🎯 NOVA FUNÇÃO: Analisar engajamento para aprendizado
function analisarEngajamento(mensagemUsuario, resposta) {
    const mensagemLower = mensagemUsuario.toLowerCase();

    return {
        continuouConversa: !mensagemLower.includes('tchau') && !mensagemLower.includes('obrigado'),
        fezPergunta: mensagemLower.includes('?') ||
            mensagemLower.includes('como') ||
            mensagemLower.includes('quando'),
        mostrouSatisfacao: mensagemLower.includes('obrigado') ||
            mensagemLower.includes('perfeito') ||
            mensagemLower.includes('ajudou'),
        nivel: calcularNivelEngajamento(mensagemUsuario)
    };
}

function calcularNivelEngajamento(mensagem) {
    let score = 0;
    score += (mensagem.split(' ').length > 5) ? 1 : 0;
    score += (mensagem.includes('?')) ? 1 : 0;
    score += (mensagem.includes('obrigado') || mensagem.includes('valeu')) ? 0.5 : 0;
    return score;
}

function generateLocalResponse(userMessage, pageData = {}, instructions = "", journeyStage = "descoberta") {
    const question = (userMessage || "").toLowerCase();
    const salesMode = shouldActivateSalesMode(instructions);
    const excitementWord = journeyAnalyzer.getRandomSynonym('empolgação');

    // 🎯 RESPOSTA INTELIGENTE BASEADA NA JORNADA
    if (/bônus|bonus|brinde|presente|extra|grátis/.test(question)) {
        if (pageData.bonuses_detected && pageData.bonuses_detected.length > 0) {
            const bonuses = pageData.bonuses_detected.slice(0, 3).join(", ");
            return `🎁 **${excitementWord.toUpperCase()}!** Encontrei estes bônus para você:\n\n${bonuses}\n\nSão por tempo limitado!`;
        } else {
            return "🔍 Analisei a página cuidadosamente e não identifiquei bônus específicos no momento. Mas você ainda tem acesso a todos os benefícios do produto!";
        }
    }

    if (/preço|valor|quanto custa|investimento/.test(question)) {
        return "💰 Para informações detalhadas sobre preços e condições de pagamento, consulte diretamente a página do produto onde você encontrará todas as opções disponíveis.";
    }

    if (/contato|telefone|whatsapp|email|falar|ligar|ligação/.test(question)) {
        let contactResponse = "📞 **Opções de contato disponíveis:**\n\n";

        if (pageData.contatos) {
            const contatos = pageData.contatos;

            if (contatos.telefone.length > 0) {
                contactResponse += `📞 **Telefone:** ${contatos.telefone.slice(0, 2).join(' ou ')}\n`;
            }
            if (contatos.whatsapp.length > 0) {
                contactResponse += `💬 **WhatsApp:** ${contatos.whatsapp.slice(0, 2).join(' ou ')}\n`;
            }
            if (contatos.email.length > 0) {
                contactResponse += `📧 **Email:** ${contatos.email.slice(0, 2).join(' ou ')}\n`;
            }
            if (contatos.site.length > 0) {
                contactResponse += `🌐 **Site:** ${contatos.site[0]}\n`;
            }
        } else {
            contactResponse += `🌐 **Site oficial:** ${pageData.url || 'Não disponível'}\n`;
        }

        contactResponse += "\nFique à vontade para entrar em contato por qualquer um desses canais!";
        return contactResponse;
    }

    if (/como funciona|funcionamento|o que é/.test(question)) {
        const summary = pageData.summary || pageData.description;
        if (summary) {
            const shortSummary = clampSentences(summary, 2);
            return `${shortSummary} Posso esclarecer mais algum aspecto específico para você?`;
        }
    }

    if (/suporte|atendimento|dúvida|problema|ajuda/.test(question)) {
        return "🛟 Para suporte técnico ou dúvidas específicas sobre o uso, recomendo entrar em contato diretamente com nossa equipe de atendimento que terá prazer em ajudar!";
    }

    if (pageData.summary) {
        const summary = clampSentences(pageData.summary, 2);
        return journeyStage === "negociacao"
            ? `${summary} Gostaria de saber mais sobre valores e condições?`
            : summary;
    }

    return NOT_FOUND_MSG;
}

// ===== API Routes =====
app.get("/health", (req, res) => {
    // Implementação da rota /health...
});

// Rota de status para o dashboard (alias para /health)
app.get("/api/system/status", (req, res) => {
    // 🔒 SECURITY HARDENING: Versão reduzida para requests não autenticados
    const isAuthenticated = !!(req.session?.tenantId || req.session?.validatedApiKey);

    if (!isAuthenticated) {
        // Versão pública: apenas health check (sem métricas internas)
        return res.json({
            status: "healthy",
            timestamp: new Date().toISOString()
        });
    }

    // Versão completa: apenas para usuários autenticados
    const uptime = process.uptime();
    const avgResponseTime = analytics.responseTimeHistory.length > 0 ?
        Math.round(analytics.responseTimeHistory.reduce((a, b) => a + b, 0) / analytics.responseTimeHistory.length) : 0;

    res.json({
        status: "healthy",
        uptime: Math.floor(uptime),
        timestamp: new Date().toISOString(),
        version: "8.0.0",
        analytics: {
            totalRequests: analytics.totalRequests,
            chatRequests: analytics.chatRequests,
            extractRequests: analytics.extractRequests,
            errors: analytics.errors,
            activeChats: analytics.activeChats.size,
            avgResponseTime,
            successfulExtractions: analytics.successfulExtractions,
            failedExtractions: analytics.failedExtractions,
            cacheSize: dataCache.size,
            leadsCaptured: analytics.leadsCaptured
        },
        services: {
            groq: !!process.env.GROQ_API_KEY,
            openai: !!process.env.OPENAI_API_KEY,
            openrouter: !!process.env.OPENROUTER_API_KEY,
            puppeteer: _puppeteerExtractor ? require('./lib/puppeteer-client').isAvailable() : false,
            superinteligencia: true
        },
        v8_features: featureFlags ? featureFlags.getEnabledFlags() : []
    });
});

app.get("/health", (req, res) => {
    const uptime = process.uptime();
    const avgResponseTime = analytics.responseTimeHistory.length > 0 ?
        Math.round(analytics.responseTimeHistory.reduce((a, b) => a + b, 0) / analytics.responseTimeHistory.length) : 0;

    res.json({
        status: "healthy",
        uptime: Math.floor(uptime),
        timestamp: new Date().toISOString(),
        version: "8.0.0",
        analytics: {
            totalRequests: analytics.totalRequests,
            chatRequests: analytics.chatRequests,
            extractRequests: analytics.extractRequests,
            errors: analytics.errors,
            activeChats: analytics.activeChats.size,
            avgResponseTime,
            successfulExtractions: analytics.successfulExtractions,
            failedExtractions: analytics.failedExtractions,
            cacheSize: dataCache.size,
            leadsCaptured: analytics.leadsCaptured
        },
        services: {
            groq: !!process.env.GROQ_API_KEY,
            openai: !!process.env.OPENAI_API_KEY,
            openrouter: !!process.env.OPENROUTER_API_KEY,
            puppeteer: _puppeteerExtractor ? require('./lib/puppeteer-client').isAvailable() : false,
            superinteligencia: true
        },
        v8_features: featureFlags ? featureFlags.getEnabledFlags() : []
    });
});

// ===== ENDPOINT: Captura de Lead =====
app.post("/api/capture-lead", async (req, res) => {
    const publicCtx = req._publicAssistantContext || null;
    const apiKey = publicCtx?._internalApiKey || req.cliente?.apiKey || req.session?.validatedApiKey || req.body.apiKey || req.query.apiKey;

    if (!apiKey) {
        return res.status(401).json({ success: false, error: "Identificador ou credencial não fornecida" });
    }

    // [FASE 1 — PLANO TÉCNICO 13/11/2026] Resolver UUID canônico do tenant
    // antes de criar o singleton, garantindo que leads sejam persistidos
    // com tenant_uuid válido no PostgreSQL.
    // REGRA: Nenhum lead pode ser persistido sem tenant_uuid canônico.
    let captureLeadTenantUuid = publicCtx?.tenantId || null;
    if (!captureLeadTenantUuid) {
        try {
            const captureValidation = await validateApiKey(apiKey);
            if (captureValidation.success) {
                captureLeadTenantUuid = captureValidation.tenant.id;
            } else if (!captureValidation.isInfraError) {
                // API Key inválida ou revogada — rejeitar captura
                console.warn(`🚫 [CAPTURE-LEAD] API Key inválida: ${formatTenantLogRef(apiKey)} reason=${captureValidation.reasonCode || 'UNKNOWN'}`);
                return res.status(401).json({ success: false, error: "API Key inválida ou revogada" });
            } else {
                // Erro de infraestrutura (DB indisponível) — rejeitar para não criar lead órfão
                console.error(`🚫 [CAPTURE-LEAD] Infra error — captura rejeitada (sem UUID): ${captureValidation.error}`);
                return res.status(503).json({ success: false, error: "Serviço temporariamente indisponível. Tente novamente." });
            }
        } catch (captureValErr) {
            // Exceção inesperada — rejeitar para não criar lead órfão
            console.error(`🚫 [CAPTURE-LEAD] Exceção na validação — captura rejeitada: ${captureValErr.message}`);
            return res.status(503).json({ success: false, error: "Serviço temporariamente indisponível. Tente novamente." });
        }
    }

    // Garantia final: se UUID não foi resolvido, não prosseguir
    if (!captureLeadTenantUuid) {
        console.error(`🚫 [CAPTURE-LEAD] UUID não resolvido após validação — captura bloqueada`);
        return res.status(503).json({ success: false, error: "Não foi possível identificar o tenant. Tente novamente." });
    }

    const leadSystem = getLeadSystem(apiKey, captureLeadTenantUuid);
    try {
        const { nome, email, telefone, url_origem, robotName, conversationId } = req.body || {};

        if (!email) {
            return res.status(400).json({
                success: false,
                error: "Email é obrigatório"
            });
        }

        // Verificar se lead já existe
        const existingLead = leadSystem.findLeadByEmail(email);
        if (existingLead) {
            return res.json({
                success: true,
                lead: existingLead,
                message: "Lead atualizado com sucesso"
            });
        }

        const sanitizedOriginUrl = redactSecretsFromUrl(url_origem || "");

        // Criar novo lead com conversationId para rastrear mensagens
        const newLead = leadSystem.addLead({
            nome: nome || "Não informado",
            email,
            telefone: telefone || "Não informado",
            url_origem: sanitizedOriginUrl,
            robotName: robotName || publicCtx?.robotName || "Assistente IA",
            conversationId: conversationId || null
        });

        analytics.leadsCaptured++;

        console.log(`🎯 NOVO LEAD CAPTURADO: id=${newLead?.id || 'n/a'} tenant=${formatTenantLogRef(apiKey, captureLeadTenantUuid)}`);

        // 🏢 [CRM V7.0] Sync hook — fire-and-forget, zero impacto no fluxo existente
        // [FASE 1] Usar UUID canônico validado em vez de apiKey como fallback
        try {
            if (crmManager && typeof crmManager.syncLeadToCRM === 'function') {
                const crmTenantId = captureLeadTenantUuid || req.session?.tenantId || apiKey;
                crmManager.syncLeadToCRM(crmTenantId, newLead).catch(err => {
                    console.warn('⚠️ [CRM] Sync hook falhou (não bloqueia captura):', err.message);
                });
            }
        } catch (crmErr) {
            console.warn('⚠️ [CRM] Erro no sync hook (não bloqueia captura):', crmErr.message);
        }

        res.json({
            success: true,
            lead: newLead,
            message: "Lead capturado com sucesso"
        });

    } catch (error) {
        console.error("❌ Erro ao capturar lead:", error);
        res.status(500).json({
            success: false,
            error: "Erro interno ao capturar lead"
        });
    }
});

// 🎯 CHAT FIRST — Vincular mensagens pré-captura ao lead retroativamente
// Observer puro: não altera fluxo, apenas grava histórico que seria perdido
app.post("/api/link-conversation", async (req, res) => {
    try {
        const publicCtx = req._publicAssistantContext || null;
        const apiKey = publicCtx?._internalApiKey || req.cliente?.apiKey || req.session?.validatedApiKey || req.body.apiKey;
        if (!apiKey) return res.status(401).json({ success: false, error: "Credencial ou contexto não fornecido" });
        const { leadId, conversationId, messages } = req.body;
        if (!leadId || !Array.isArray(messages)) return res.status(400).json({ success: false, error: "leadId e messages são obrigatórios" });
        let tenantUuid = publicCtx?.tenantId || req.cliente?.id || req.session?.tenantId || null;
        if (!tenantUuid) {
            const val = await validateApiKey(apiKey);
            if (!val.success) {
                return res.status(val.isInfraError ? 503 : 401).json({ success: false, error: "Credencial inválida ou revogada" });
            }
            tenantUuid = val.tenant.id;
        }
        const leadSystem = getLeadSystem(apiKey, tenantUuid);
        const lead = leadSystem.getLeadById(leadId);
        if (!lead) return res.status(404).json({ success: false, error: "Lead não encontrado" });
        // Gravar mensagens pré-captura no histórico do lead
        let synced = 0;
        for (const msg of messages.slice(0, 50)) { // Limitar a 50 mensagens
            if (msg.message && msg.message.trim()) {
                leadSystem.updateLeadConversation(leadId, msg.message.trim(), !!msg.isUser);
                synced++;
            }
        }
        // Vincular conversationId se não existir
        if (conversationId && !lead.conversationId) {
            lead.conversationId = conversationId;
            leadSystem.saveLeads(tenantUuid);
        }
        console.log(`🎯 [CHAT-FIRST] Retroactive sync: ${synced} mensagens vinculadas ao lead ${leadId?.substring(0,8)}`);
        res.json({ success: true, synced });
    } catch (error) {
        console.error("❌ [CHAT-FIRST] Erro no link-conversation:", error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ===== 📅 ENDPOINT: Buscar agendamentos de um lead =====
app.get("/api/appointments/:leadId", async (req, res) => {
    const apiKey = req.session.validatedApiKey || req.query.apiKey ||
        (req.session.user && req.session.user.apiKey ? req.session.user.apiKey : null);

    if (!apiKey) {
        return res.status(401).json({ success: false, error: "API Key não fornecida" });
    }

    const validation = await validateApiKey(apiKey);
    if (!validation.success) {
        return res.status(validation.isInfraError ? 503 : 401).json({ success: false, error: validation.error || "Credencial inválida" });
    }

    const tenantId = validation.tenant.id;
    const leadSystem = getLeadSystem(apiKey, tenantId);
    const { leadId } = req.params;

    try {
        const appointments = leadSystem.getAppointmentsByLeadId(leadId);
        res.json({ success: true, appointments: appointments || [] });
    } catch (error) {
        console.error("❌ Erro ao buscar agendamentos:", error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ===== ENDPOINT CHAT COM CAPTURA DE LEAD =====

app.post("/api/chat-universal", resolvePublicAssistantMiddleware({
    featureFlags,
    CacheManager,
    getCacheClient,
    DatabaseHelpers,
    ShortUrlGenerator,
    validateApiKey,
    schedulingManager
}), ...[billingMiddleware].filter(Boolean), async (req, res) => {
    // [FASE 2C.2B-1] Defesa em profundidade — tenant UUID obrigatório
    const tenantId = req.cliente?.id;
    if (!tenantId) {
        return res.status(401).json({ success: false, error: 'Autenticação obrigatória.' });
    }
    const effectiveTenantId = req.cliente?.id;
    const apiKey = req._publicAssistantContext?._internalApiKey
        || req.cliente?.apiKey
        || req.session?.validatedApiKey
        || req.body.apiKey;
    const _cuLogUrl = (u, emptyVal = null) => (typeof formatSafeLogUrl === 'function')
        ? formatSafeLogUrl(u, emptyVal)
        : ((!u || typeof u !== 'string' || !u.trim()) ? emptyVal : (typeof sanitizeLogUrl === 'function' ? sanitizeLogUrl(u) : '[url-redacted]'));
    const _cuTenantRef = (typeof formatTenantLogRef === 'function')
        ? formatTenantLogRef(apiKey, effectiveTenantId)
        : (effectiveTenantId ? `uuid:${String(effectiveTenantId).trim()}` : '[redacted-key]');
    const leadSystem = getLeadSystem(apiKey, effectiveTenantId);
    analytics.chatRequests++;
    try {
        const body = req.body || {};
        const publicCtx = req._publicAssistantContext || null;
        const isPublicVisitor = Boolean(publicCtx || req._publicAssistantAuthorized);
        const message = body.message;
        const pageData = body.pageData;
        const cuUrlPolicy = resolveSafeChatUrlPolicy({
            isPublicVisitor,
            trustedSalesUrl: publicCtx?.salesUrl || null,
            requestedUrl: body.url,
            requestedPageUrl: pageData && typeof pageData === 'object' ? pageData.url : null
        });
        if (cuUrlPolicy.overrideBlocked || cuUrlPolicy.trustedUrlBlocked || cuUrlPolicy.syntaxBlocked) {
            logger.warn(`[SSRF-A7B1] Ignored or blocked unsafe URL in /api/chat-universal (${cuUrlPolicy.code || 'SSRF_BLOCKED'})`);
        }
        let url = cuUrlPolicy.url;
        const reqConvId = body.conversationId;
        const instructions = body.instructions !== undefined ? body.instructions : (publicCtx?.instructions || "");
        const robotName = body.robotName || publicCtx?.robotName;
        const leadId = body.leadId;

        // MISSAO 42 FIX: garantir conversationId consistente (fallback se nao enviado)
        const conversationId = reqConvId || (leadId ? 'lead_' + leadId : 'session_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8));

        // [FASE 2C.2B-3] Construir identidade canônica UMA ÚNICA VEZ na fronteira autenticada
        const identityKey = resolveIdentityKey(effectiveTenantId, leadId, conversationId);

        // [FASE A1] Resolver sales_mode: autoridade do assistente (banco); body/env só se não houver valor persistido
        const _shortCode = req._publicAssistantContext?.shortCode || body?.shortCode || body?.shortId || body?.wlId || body?.assistantId;
        let _dbSalesMode = null;
        try {
            if (apiKey) {
                _dbSalesMode = await DatabaseHelpers.getEffectiveSalesMode(apiKey, _shortCode);
            }
        } catch (_dbSmErr) {
            console.warn('[FASE A1] Erro ao ler sales_mode do assistente (fallback para body/env):', _dbSmErr.message);
        }

        // [SALESMODE-FLOW-PATCH] O backend é a autoridade do sales_mode.
        // O payload do navegador NÃO pode sobrescrever a configuração persistida.
        // Se o banco tem um valor, ele é usado. Caso contrário, fallback para body/env.
        let _reqSalesMode   = _dbSalesMode || 'auto';
        let _reqSalesPreset = null;
        try {
            // Apenas aplicar body se o banco NÃO tiver um valor persistido
            if (!_dbSalesMode) {
                if (req.body?.salesMode || req.body?.sales_mode) {
                    _reqSalesMode   = req.body?.salesMode   || req.body?.sales_mode;
                }
                _reqSalesPreset = req.body?.salesPreset || req.body?.sales_preset || req.body?.preset || null;
            }
            // Sanitizar: apenas valores conhecidos
            const _validModes    = ['auto','manual','off'];
            const _validPresets  = ['default','produto_digital','afiliado','servico','lead','ecommerce','local_business','institucional'];
            if (!_validModes.includes(_reqSalesMode))     _reqSalesMode   = 'auto';
            if (_reqSalesPreset && !_validPresets.includes(_reqSalesPreset)) _reqSalesPreset = null;
            console.log(`🎛️ [SALESMODE-FLOW] endpoint=chat-universal mode=${_reqSalesMode} preset=${_reqSalesPreset || 'auto'} source=${_dbSalesMode ? 'db' : 'body/env'}`);
        } catch (_smErr) {
            console.warn('[SALESMODE-FLOW] Erro ao extrair salesMode (fallback: auto):', _smErr.message);
        }

        if (!message) {
            return res.status(400).json({
                success: false,
                error: "Mensagem é obrigatória"
            });
        }

        // 🔒 FASE 2 BLINDADA: Detecção de Intenção (V11.3.2 — FIX: cálculo prévio apenas da intenção)
        // NOTA: hasCheckout e forceCheckout são calculados DEPOIS de processedPageData existir (logo antes da blindagem)
        const buyIntent = detectBuyIntent(message);
        console.log(`[V11.3-SALES] intent=${buyIntent} | tenant=${_cuTenantRef} (checkout será verificado após extração)`);

        if (conversationId) {
            analytics.activeChats.add(conversationId);
            setTimeout(() => analytics.activeChats.delete(conversationId), 30 * 60 * 1000);
        }

        let processedPageData = prepareSanitizedChatPageData(pageData, cuUrlPolicy, isPublicVisitor);

        // 🔥 [V12.1] Verificar conteúdo REAL (widget pode enviar { url: '...' } sem conteúdo)
        const _cuHasReal = processedPageData && (processedPageData.cleanText || processedPageData.title || processedPageData.summary);
        if (!_cuHasReal && url) {
            try {
                const _cuAttemptedUrl = url;
                const _cuVerifiedAssistantId = req._publicAssistantContext?.shortCode
                    || (typeof _shortCode === 'string' && _shortCode.trim() ? _shortCode.trim() : undefined);
                const _cuExtractOpts = {
                    ...(effectiveTenantId ? { tenantId: effectiveTenantId } : {}),
                    ...(!effectiveTenantId && apiKey ? { apiKey } : {}),
                    ...(_cuVerifiedAssistantId ? (req._publicAssistantContext?.shortCode ? { shortCode: _cuVerifiedAssistantId } : { assistantId: _cuVerifiedAssistantId }) : {}),
                    salesMode: _reqSalesMode,
                    ...(_reqSalesPreset ? { salesPreset: _reqSalesPreset } : {}),
                    isPublicVisitor,
                    authenticated: !isPublicVisitor
                };
                const _cuExtracted = await extractPageData(_cuAttemptedUrl, _cuExtractOpts);
                const _cuMergeOutcome = mergeChatExtractionResult({
                    existingPageData: processedPageData,
                    rawInputPageData: pageData,
                    extractionResult: _cuExtracted,
                    isPublicVisitor,
                    urlPolicy: cuUrlPolicy,
                    attemptedUrl: _cuAttemptedUrl
                });
                processedPageData = _cuMergeOutcome.processedPageData;
                url = _cuMergeOutcome.effectiveUrl;
            } catch (_cuErr) {
                console.warn('[V12.1@chat-universal] Erro na extração:', _cuErr.message);
                if (!processedPageData) processedPageData = {};
            }
        }

        // 🎯 ATUALIZAR CONVERSA DO LEAD SE EXISTIR
        // Buscar lead por leadId ou conversationId
        let effectiveLeadId = leadId;
        if (!effectiveLeadId && conversationId) {
            const leadByConversation = leadSystem.findLeadByConversationId(conversationId);
            if (leadByConversation) {
                effectiveLeadId = leadByConversation.id;
            }
        }
        if (effectiveLeadId) {
            leadSystem.updateLeadConversation(effectiveLeadId, message, true);
        }
        // MISSAO 42 FIX: registrar mensagem mesmo sem leadId (persistencia minima)
        if (!effectiveLeadId && commercialEvents) {
            try { commercialEvents.record({ api_key: apiKey, conversation_id: conversationId, lead_id: null, event_type: 'message_received', event_source: 'widget', metadata: { message_preview: (message||'').substring(0, 200) } }); } catch(_) {}
        }

        // 🎯 FEATURE_CLEAN_CHAT_V2: Passar robotName como chatbotId para busca de FAQs

        // [SALESMODE-FLOW-PATCH] Garantir salesMode e salesPreset em processedPageData
        try {
            if (processedPageData) {
                processedPageData.salesMode   = _reqSalesMode   || 'auto';
                processedPageData.salesPreset = _reqSalesPreset || null;
                processedPageData.shortCode   = _shortCode || null;
            }
        } catch(_spErr) { console.warn('[SALESMODE-FLOW] Erro ao injetar em processedPageData:', _spErr.message); }

        // 🔍 [V9.1 AUTO-CHECKOUT] Preservar checkoutLink do widget no processedPageData
        // Protegido por feature flag FEATURE_AUTO_CHECKOUT_DETECTION
        try {
            const _autoCheckoutEnabled = featureFlags && featureFlags.isEnabled('FEATURE_AUTO_CHECKOUT_DETECTION');
            if (_autoCheckoutEnabled) {
                const _widgetCheckout = req.body?.pageData?.checkoutLink || req.body?.context?.checkoutLink || null;
                if (_widgetCheckout && processedPageData) {
                    processedPageData.checkoutLink = _widgetCheckout;
                    console.log('[AUTO-CHECKOUT] ✅ Link recebido do widget:', _cuLogUrl(_widgetCheckout, 'N/A'));
                }
            }
        } catch(_ckErr) { console.warn('[AUTO-CHECKOUT] Erro (silencioso):', _ckErr.message); }

        // 🔥 [CHECKOUT-DB-INJECT] FONTE DE VERDADE — checkout do DB (chat-universal)
        // Roda APÓS widget, ANTES de WA-CTA/V18 — NUNCA sobrescreve widget
        try {
            if (!processedPageData?.checkoutLink && _v113GetConfirmedCheckout && apiKey) {
                const _dbSalesUrl = processedPageData?.url || processedPageData?.salesUrl || url || null;
                const _dbCheckout = await _v113GetConfirmedCheckout(db, apiKey, _dbSalesUrl);
                if (_dbCheckout) {
                    processedPageData.checkoutLink = _dbCheckout;
                    processedPageData.checkoutSource = 'db_confirmed';
                    console.log(`[CHECKOUT-DB-INJECT@chat-universal] ✅ Injetado: ${_cuLogUrl(_dbCheckout, 'N/A')}`);
                } else {
                    console.log(`[CHECKOUT-DB-INJECT@chat-universal] ⚠️ Nenhum no DB para tenant=${_cuTenantRef}`);
                }
            }
        } catch (_dbInjectErr) {
            console.warn('[CHECKOUT-DB-INJECT@chat-universal] Erro:', _dbInjectErr.message);
        }

        // 📊 [CHECKOUT-FINAL] Estado definitivo ANTES de qualquer decisão
        console.log('[CHECKOUT-FINAL@chat-universal]', JSON.stringify({
            checkoutLink: _cuLogUrl(processedPageData?.checkoutLink),
            checkoutSource: processedPageData?.checkoutSource || null,
            whatsappLink: _cuLogUrl(processedPageData?.whatsappLink),
            waLinksCount: processedPageData?.contatos?.whatsappLinks?.length || 0,
            textLen: (processedPageData?.cleanText || '').length
        }));

        // 🚀 WA-CTA PROMOTER (chat-universal) — ANTES do V18 Guard
        // Promove WhatsApp como CTA quando checkout está ausente + intenção de conversão
        try {
            if (_waCTAEnabled && _waCTAPromoter && _waCTAPromoter.promoteWhatsAppToCTA && processedPageData && !processedPageData.checkoutLink) {
                const _waCTAResult = _waCTAPromoter.promoteWhatsAppToCTA(processedPageData);
                if (_waCTAResult.promoted && _waCTAResult.checkoutLink) {
                    processedPageData.checkoutLink = _waCTAResult.checkoutLink;
                    processedPageData.checkoutSource = _waCTAResult.checkoutSource;
                    processedPageData._waCTAPromotion = _waCTAResult;
                    console.log(`[WA-CTA@chat-universal] ✅ Promovido | confidence=${_waCTAResult.confidence} | url=${_cuLogUrl(_waCTAResult.checkoutLink, 'N/A')}`);
                }
            }
        } catch (_waCTAErr) {
            console.warn('[WA-CTA@chat-universal] Erro (sem impacto):', _waCTAErr.message);
        }

        // 🛡️ V18 — EXTRACTION GUARD (chat-universal)
        try {
            if (_extractionAuthority && processedPageData) {
                try {
                    const _v187ExtractionResult = _extractionAuthority.resolveExtraction({
                        pageData: processedPageData,
                        url: url || processedPageData.url || null,
                        apiKey: apiKey || null,
                        enableFallback: _v18FallbackEnabled,
                        featureFlags
                    });
                    if (_v187ExtractionResult && _v187ExtractionResult.pageData) {
                        processedPageData = _v187ExtractionResult.pageData;
                        console.log(`[V18.7-EXTRACTION-AUTHORITY] ✅ pageData consolidado: status=${_v187ExtractionResult.extractionMeta?.status} conf=${_v187ExtractionResult.confidence} checkout=${!!processedPageData.checkoutLink} whatsapp=${!!processedPageData.whatsappLink} | tenant=${_cuTenantRef}`);
                    }
                } catch (_v187Err) {
                    console.warn('[V18.7-EXTRACTION-AUTHORITY] ⚠️ Erro (mantendo pageData original):', _v187Err.message);
                }
            }

            if (_v18GuardEnabled && _v18Guard && _v18Guard.guardPageData && processedPageData) {
                processedPageData = _v18Guard.guardPageData(processedPageData, {
                    enableFallback: _v18FallbackEnabled,
                    context: { tenantId: apiKey, conversationId: conversationId || '' }
                });
            }
        } catch (_v18Err) {
            console.warn('[V18-GUARD@chat-universal] Erro (sem impacto):', _v18Err.message);
        }

        // WA-CHANNEL-002: Injetar conversationId no pageData para que buildIdentityKey
        // dentro de generateAIResponse tenha a sessão disponível para visitantes anônimos.
        try {
            if (conversationId && processedPageData && !processedPageData.conversationId) {
                processedPageData.conversationId = conversationId;
            }
        } catch (_bikInjectErr) { /* silencioso */ }

        const aiResponse = await generateAIResponse(message, processedPageData || {}, [], instructions, effectiveLeadId || leadId, apiKey, robotName || null, tenantId, identityKey);

        // ═══ V14.1: SALVAR NO HISTÓRICO (para endpoint chat-universal / pipeline legado) ═══
        try {
            const _v14CuEnabled = _v14ContextLayer &&
                (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V14_CONTEXT_LAYER'));
            // [FASE 2C.2B-3] Usar identidade canônica única já construída
            const _v14CuIdentityKey = identityKey;
            if (_v14CuEnabled && _v14CuIdentityKey) {
                // Nota: Se V13 pipeline rodou, ele já salvou internamente.
                // Aqui salvamos para o caso do pipeline legado V0-V12 ter respondido.
                const _v14CuHist = _v14ContextLayer.getHistory(_v14CuIdentityKey);
                const _v14CuLastUser = _v14CuHist.length > 0 ? _v14CuHist[_v14CuHist.length - 1] : null;
                // Só salvar se o V13 não salvou ainda (evitar duplicata)
                if (!_v14CuLastUser || _v14CuLastUser.content !== message.substring(0, 500)) {
                    _v14ContextLayer.addMessage(_v14CuIdentityKey, 'user', message);
                    _v14ContextLayer.addMessage(_v14CuIdentityKey, 'assistant', aiResponse);
                    _v14ContextLayer.saveProductInfo(_v14CuIdentityKey, processedPageData);
                    console.log(`🔑 [WA-CHANNEL-002] chat-universal write | key=${_v14CuIdentityKey.substring(0, 25)}`);
                }
            }
        } catch (_v14CuErr) {
            // Silencioso — nunca impacta resposta
        }

        // 🎯 ATUALIZAR RESPOSTA NO LEAD SE EXISTIR
        if (effectiveLeadId) {
            leadSystem.updateLeadConversation(effectiveLeadId, aiResponse, false);
        }

        let finalResponse = aiResponse;

        // 🔥 V13.0.3: BLOQUEIO TOTAL DO LEGADO QUANDO V13 ATIVO
        // Se V13 gerou a resposta, NÃO processar camadas V10/V11/CTA/Closing/Orchestrator
        const _v13ActiveBypass = process.env.FEATURE_V13_BLINDADO === 'true' &&
            (pageData && pageData.salesMode || process.env.SALES_LAYER_MODE || 'auto') === 'auto';

        if (_v13ActiveBypass) {
            console.log('[V13.0.3] 🚫 BYPASS LEGADO ATIVO — V10/V11/CTA/Closing/Orchestrator PULADOS');
            // Pular DIRETO para o envio (sem nenhuma camada legada)
        } else {

        // 🧠 [V10 DECISION-CORE] Detectar intenção para o Orchestrator (ADITIVO, try/catch)
        let _chatUniversalDecision = null;
        try {
            if (_reqSalesMode === 'auto' && typeof buildDecision === 'function') {
                _chatUniversalDecision = buildDecision(message);
                if (_chatUniversalDecision) {
                    console.log(`🧠 [DECISION_CORE@chat-universal] intent="${_chatUniversalDecision.intent}" override=${_chatUniversalDecision.shouldOverride}`);
                }
            }
        } catch (_dcErr) {
            console.warn('⚠️ [DECISION_CORE@chat-universal] Erro (sem impacto):', _dcErr.message);
            _chatUniversalDecision = null;
        }

        // Coletar dados de CTA e Closing para o Orchestrator
        let _cuCtaData = null;
        let _cuClosingData = null;

        // 🔥 [CONVERSION-LAYER] Pipeline de Otimização — SOMENTE modo auto + feature flags
        try {
            if (_reqSalesMode === 'auto') {

                // 1. CTA Engine — selecionar CTA contextual
                if (FEATURE_SMART_CTA && _ctaEngine) {
                    try {
                        const _ctaResult = _ctaEngine.getCTA({
                            intent: _chatUniversalDecision?.intent || '',
                            action: '',
                            context: processedPageData || {},
                            conversationId: conversationId || null
                        });
                        if (_ctaResult) {
                            _cuCtaData = _ctaResult; // Guardar para Orchestrator
                            // V10: Se Orchestrator ativo, NÃO aplicar CTA inline (Orchestrator decide)
                            const _v10OrchestratorActive = orchestrator && featureFlags && featureFlags.isEnabled('FEATURE_ORCHESTRATOR_V10');
                            if (!_v10OrchestratorActive) {
                                finalResponse = _ctaEngine.applyCTA(finalResponse, _ctaResult) || finalResponse;
                            }
                            console.log(`[CTA_ENGINE] Coletado: type=${_ctaResult.type} intent=${_ctaResult.intent} applied=${!_v10OrchestratorActive}`);
                        }
                    } catch (_ctaErr) {
                        console.warn('[CTA_ENGINE] Erro (fallback):', _ctaErr.message);
                    }
                }

                // 2. Conversion Optimizer — otimizar estrutura da resposta
                if (FEATURE_CONVERSION_OPTIMIZER && _conversionOptimizer) {
                    try {
                        const _optimized = _conversionOptimizer.optimizeByPerformance({
                            response: finalResponse,
                            intent: _chatUniversalDecision?.intent || '',
                            historicalData: {}
                        });
                        finalResponse = _optimized || finalResponse;
                        if (_optimized && _optimized !== aiResponse) {
                            console.log('[CONVERSION_OPTIMIZER] Resposta otimizada');
                        }
                    } catch (_optErr) {
                        console.warn('[CONVERSION_OPTIMIZER] Erro (fallback):', _optErr.message);
                    }
                }

                // 3. Closing Scripts — frases de fechamento naturais
                if (FEATURE_CLOSING_SCRIPTS && _closingScripts) {
                    try {
                        const _closed = _closingScripts.applyClosingLayer({
                            response: finalResponse,
                            intent: _chatUniversalDecision?.intent || '',
                            action: '',
                            conversationId: conversationId || null
                        });
                        if (_closed && _closed !== finalResponse) {
                            // V10 FIX: Guardar APENAS o fragmento de closing (não a resposta inteira)
                            // _closed contém "resposta + closing", precisamos só do "closing"
                            const _closingFragment = _closed.startsWith(finalResponse)
                                ? _closed.substring(finalResponse.length).trim()
                                : _closed; // fallback: se não conseguir extrair, usa tudo
                            _cuClosingData = _closingFragment ? { text: _closingFragment } : null;
                        }
                        // V10: Se Orchestrator ativo, NÃO aplicar Closing inline (Orchestrator decide)
                        const _v10OrchClosing = orchestrator && featureFlags && featureFlags.isEnabled('FEATURE_ORCHESTRATOR_V10');
                        if (!_v10OrchClosing) {
                            finalResponse = _closed || finalResponse;
                        }
                        if (_closed && _closed !== finalResponse) {
                            console.log(`[CLOSING] Coletado: applied=${!_v10OrchClosing}`);
                        }
                    } catch (_clsErr) {
                        console.warn('[CLOSING] Erro (fallback):', _clsErr.message);
                    }
                }

                // 4. Anti-Dropoff — retenção leve (SEMPRE ÚLTIMO)
                if (FEATURE_ANTI_DROPOFF && _antiDropoff) {
                    try {
                        const _retained = _antiDropoff.applyAntiDropoff(finalResponse, message, conversationId || null);
                        finalResponse = _retained || finalResponse;
                    } catch (_adErr) {
                        console.warn('[ANTI_DROPOFF] Erro (fallback):', _adErr.message);
                    }
                }

            }
        } catch (_colErr) {
            console.warn('⚠️ [CONVERSION-LAYER] Erro geral (resposta original mantida):', _colErr.message);
        }

        // 🧠 [V10 ORCHESTRATOR] — Decisão Final Unificada
        try {
            if (orchestrator && featureFlags && featureFlags.isEnabled('FEATURE_ORCHESTRATOR_V10')) {
                const orchResult = orchestrator.apply({
                    response: aiResponse,  // resposta IA ORIGINAL (pré-camadas)
                    context: processedPageData || {},
                    decision: _chatUniversalDecision,
                    ctaData: _cuCtaData,
                    closingData: _cuClosingData,
                    mode: _reqSalesMode
                });

                if (orchResult && orchResult.orchestrated) {
                    finalResponse = orchResult.text;
                    console.log(`🧠 [ORCHESTRATOR_V10@chat-universal] Aplicado: reason=${orchResult.reason}`);
                }
            }
        } catch (_orchErr) {
            console.error('⚠️ [ORCHESTRATOR_V10@chat-universal] Erro (resposta mantida):', _orchErr.message);
            // Fallback: finalResponse fica inalterada
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🔥 [V11] ACTION RESOLVER + STATE UPDATE (chat-universal)
        // Injeção forçada do link correto + atualização de estado
        // Protegido por FEATURE_V11_ENGINE + try/catch
        // ═══════════════════════════════════════════════════════════════════
        try {
            const _v11Active = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V11_ENGINE');
            if (_v11Active) {
                const _v11Intent = _chatUniversalDecision?.intent || 'neutral';

                // Action Resolver — injeção forçada pós-IA
                if (_v11ResolveAction && _v11BuildLinksMap) {
                    const _v11Links = _v11BuildLinksMap(processedPageData || {});
                    const _v11ActionLink = _v11ResolveAction(_v11Intent, _v11Links);

                    if (_v11ActionLink && _v11Intent === 'buy' && !finalResponse.includes(_v11ActionLink)) {
                        finalResponse = `${finalResponse}\n\n👉 Finalizar agora: ${_v11ActionLink}`;
                        console.log(`[V11] 🔥 Action Resolver: checkout forçado (intent=buy)`);
                    }
                }

                // 🎯 [V19.1] BUYER STAGE AUTHORITY — determinação única do estágio do comprador
                // Consolida Conversation-State, Journey Analyzer, Lead Capture e V19 (Contrato 008).
                if (_buyerStageAuthority && identityKey) {
                    try {
                        const _v191BuyerStage = _buyerStageAuthority.resolveBuyerStage({
                            userMessage: message,
                            intent: _v11Intent,
                            conversationId: identityKey,
                            apiKey: apiKey || null,
                            featureFlags
                        });
                        if (_v191BuyerStage && _v191BuyerStage.stage && _v191BuyerStage.stage !== 'neutral') {
                            console.log(`[V19.1-BUYER-STAGE-AUTHORITY] ✅ Buyer Stage: ${_v191BuyerStage.stage} (journey=${_v191BuyerStage.journeyStage}) source=${_v191BuyerStage.source} conf=${_v191BuyerStage.confidence} | tenant=${_cuTenantRef}`);
                        }
                    } catch (_v191Err) {
                        console.warn('[V19.1-BUYER-STAGE-AUTHORITY] ⚠️ Erro (sem impacto):', _v191Err.message);
                    }
                }

                // 🎨 [V9.13] STRATEGY AUTHORITY — estratégia conversacional (tom/estilo/abordagem/sellMode)
                // Provider de parâmetros determinísticos (não altera a resposta).
                if (_strategyAuthority) {
                    try {
                        const _v913Strategy = _strategyAuthority.resolveStrategy({
                            message: message,
                            dcIntent: _v11Intent,
                            v13Result: null,
                            buyerStage: (_v191BuyerStage && _v191BuyerStage.stage) || null,
                            featureFlagEnabled: !!(featureFlags && featureFlags.FEATURE_STRATEGY_AUTHORITY)
                        });
                        if (_v913Strategy && _v913Strategy.reason === 'ok') {
                            console.log(`[V9.13-STRATEGY-AUTHORITY] ✅ Strategy: personality=${_v913Strategy.personality} tone=${_v913Strategy.tone} style=${_v913Strategy.communicationStyle} approach=${_v913Strategy.approach} sellMode=${_v913Strategy.sellMode} journey=${_v913Strategy.journey} | tenant=${_cuTenantRef}`);
                        }
                    } catch (_v913Err) {
                        console.warn('[V9.13-STRATEGY-AUTHORITY] ⚠️ Erro (sem impacto):', _v913Err.message);
                    }
                }

                // State Update — memória conversacional
                if (_v11ConversationState && identityKey) {
                    _v11ConversationState.updateState(identityKey, _v11Intent, message);
                }
            }
        } catch (_v11ActErr) {
            console.warn('[V11] ⚠️ Action Resolver / State erro (sem impacto):', _v11ActErr.message);
        }

        // 🧹 [V9.6 + V10] LIMPEZA FINAL DE SPAM EXPANDIDA (chat-universal)
        // Inclui frases proibidas pela V10 Behavior Layer
        try {
            finalResponse = finalResponse
                .replace(/Isso aqui é só a superfície[^\n]*/gi, '')
                .replace(/O mais interessante ainda não apareceu[^\n]*/gi, '')
                .replace(/Quer ver\??/gi, '')
                .replace(/Posso te mostrar rapidamente como isso funciona[^\n]*/gi, '')
                .replace(/Tem um detalhe que normalmente surpreende[^\n]*/gi, '')
                .replace(/Quer que eu te mostre o que mais chama aten[çc][aã]o[^\n]*/gi, '')
                .replace(/Tem bastante coisa legal aqui[^\n]*/gi, '')
                .replace(/Quer saber mais sobre isso\??/gi, '')
                .replace(/Quer que eu te mostre[^\n]*/gi, '')
                .replace(/Posso te explicar melhor[^\n]*/gi, '')
                .replace(/Faz sentido pra voc[eê]\??[^\n]*/gi, '')
                .replace(/\n{3,}/g, '\n\n')
                .trim();
        } catch (_) {}

        // 🔒 [V10.1] CHECKOUT BLOCKER — Remove checkout link quando intent ≠ buy
        // Se a IA incluiu o link mesmo sem ser pedido, remover. Rede de segurança.
        try {
            if (orchestrator && featureFlags && featureFlags.isEnabled('FEATURE_ORCHESTRATOR_V10')) {
                const { detectIntent: _cuDetectIntent, shouldBlockCheckout: _cuShouldBlock } = require('./lib/decision-core');
                const _cuIntent = _cuDetectIntent(message);

                if (_cuShouldBlock(_cuIntent)) {
                    const _cuCheckoutUrl = processedPageData?.checkoutLink || processedPageData?.checkoutUrl || '';
                    if (_cuCheckoutUrl && finalResponse.includes(_cuCheckoutUrl)) {
                        // Remover a URL de checkout e textos de CTA associados
                        finalResponse = finalResponse
                            .replace(new RegExp('\\n*.*' + _cuCheckoutUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '.*', 'g'), '')
                            .replace(/\n*👉[^\n]*finalizar[^\n]*/gi, '')
                            .replace(/\n*👉[^\n]*compra[^\n]*/gi, '')
                            .replace(/\n*👉[^\n]*garantir[^\n]*/gi, '')
                            .replace(/\n*Para comprar[^\n]*/gi, '')
                            .replace(/\n*Para adquirir[^\n]*/gi, '')
                            .replace(/\n{3,}/g, '\n\n')
                            .trim();
                        console.log(`[V10.1] 🔒 Checkout BLOQUEADO na resposta (intent="${_cuIntent}")`);
                    }
                }
            }
        } catch (_v101Err) {
            console.warn('[V10.1] ⚠️ Checkout blocker erro (resposta mantida):', _v101Err.message);
        }

        // 🔒 [V13.3] CHECKOUT AUTHORITY — decisão única de checkout
        // Consolida a escolha do checkout em uma autoridade só (Contrato 004).
        // Substitui as sobreposições de Force Checkout, Safe Checkout, Fallback,
        // Discovery, Click Discovery e V13 Multi-Checkout.
        let _v133AuthorityUrl = null;
        let _v133AuthorityDecision = 'none';
        try {
            if (_checkoutAuthority && apiKey && typeof apiKey === 'string' && apiKey.length >= 5) {
                const _v133SalesUrl = processedPageData?.url || processedPageData?.salesUrl || url || null;
                const _v133Mode = (processedPageData && processedPageData.salesMode) ||
                    req.body?.salesMode || req.body?.sales_mode ||
                    process.env.SALES_LAYER_MODE || 'auto';
                const _v133TenantConfig = req.cliente || null;

                const _v133Result = await _checkoutAuthority.resolveCheckout({
                    apiKey,
                    salesUrl: _v133SalesUrl,
                    pageData: processedPageData || {},
                    message: message || '',
                    intent: (_chatUniversalDecision && _chatUniversalDecision.intent) || undefined,
                    mode: _v133Mode,
                    featureFlags,
                    db,
                    tenantConfig: _v133TenantConfig
                });

                _v133AuthorityUrl = _v133Result.url;
                _v133AuthorityDecision = _v133Result.decision;

                if (_v133AuthorityUrl && _v133Result.valid) {
                    console.log(`[V13.3-AUTHORITY] ✅ Checkout definido pela autoridade: url=${_cuLogUrl(_v133AuthorityUrl, 'N/A')} | source=${_v133Result.source} | type=${_v133Result.type} | reason=${_v133Result.reason} | tenant=${_cuTenantRef}`);
                } else if (_v133AuthorityDecision === 'no_checkout') {
                    console.log(`[V13.3-AUTHORITY] ℹ️ Sem checkout disponível (${_v133Result.reason}) | tenant=${_cuTenantRef}`);
                } else if (_v133AuthorityDecision === 'bypass') {
                    console.log(`[V13.3-AUTHORITY] ⏭️ Bypass (${_v133Result.reason}) | tenant=${_cuTenantRef}`);
                } else if (_v133AuthorityDecision === 'invalid') {
                    console.warn(`[V13.3-AUTHORITY] ⛔ Checkout inválido (${_v133Result.reason}) | tenant=${_cuTenantRef}`);
                } else if (_v133AuthorityDecision === 'error') {
                    console.warn(`[V13.3-AUTHORITY] ⚠️ Erro na autoridade (${_v133Result.reason}) | tenant=${_cuTenantRef}`);
                }
            }
        } catch (_v133Err) {
            console.warn('[V13.3-AUTHORITY] ⚠️ Erro (resposta mantida):', _v133Err.message);
        }

        // 🔒 [V11.3.2] FASE 2 BLINDADA — ORQUESTRAÇÃO FINAL DE VENDAS
        // FIX V11.3.3: Recalcular hasCheckout/forceCheckout AQUI (processedPageData já existe)
        try {
            // 🔒 [V13.3] A autoridade de checkout tem prioridade sobre pageData
            const checkout = _v133AuthorityUrl || processedPageData?.checkoutLink;
            const _blindHasCheckout = !!checkout;
            const _blindForceCheckout = _blindHasCheckout && buyIntent;

            console.log(`[V11.3-SALES] hasCheckout=${_blindHasCheckout} | forced=${_blindForceCheckout} | checkout=${_cuLogUrl(checkout, 'N/A')} | tenant=${_cuTenantRef}`);

            // Aviso de funil (intenção sem checkout disponível)
            if (buyIntent && !_blindHasCheckout) {
                console.warn(`[V11.3-CRITICAL] ⚠️ Intent detected but NO checkout available (funnel drop risk) | tenant=${_cuTenantRef}`);
            }

            // 1. Override Absoluto (Force)
            if (_blindForceCheckout && checkout) {
                if (!hasValidCheckout(finalResponse, checkout)) {
                    console.log(`[V11.3-SALES] 🔥 OVERRIDE ATIVO: Forçando link no final | tenant=${_cuTenantRef}`);
                    finalResponse += `\n\n━━━━━━━━━━━━━━━━━━━\n🚀 FINALIZAR COMPRA\n${checkout}\n━━━━━━━━━━━━━━━━━━━`;
                }
            }

            // 2. Proteção Anti-Sumiço (Rede de segurança se deveria ter link e não tem URL nenhuma)
            if (_blindHasCheckout && !hasAnyUrl(finalResponse) && buyIntent) {
                console.warn(`[V11.3-SALES-GUARD] 🛡️ Anti-Sumiço ativado: IA omitiu URL | tenant=${_cuTenantRef}`);
                finalResponse += `\n\n👉 Acesse aqui para continuar:\n${checkout}`;
            }
        } catch (blindErr) {
            console.warn('[V11.3-SALES-GUARD] ⚠️ Erro na blindagem final:', blindErr.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🔒 [V12.0] CAMADA 1 — SAFE CHECKOUT RESOLVER (chat-universal)
        // Validação de domínio e anti-cross-tenant ANTES do envio final
        // Protegido por FEATURE_V12_SAFE_CHECKOUT + try/catch
        // ═══════════════════════════════════════════════════════════════════
        try {
            const _v12SafeEnabled = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V12_SAFE_CHECKOUT');
            if (_v12SafeEnabled && _v12ValidateCheckout && processedPageData?.checkoutLink) {
                const _v12Validation = _v12ValidateCheckout(apiKey, processedPageData.checkoutLink);
                if (!_v12Validation.valid) {
                    console.warn(`[V12-SAFE@chat-universal] ⛔ Checkout BLOQUEADO: reason=${_v12Validation.reason} | tenant=${_cuTenantRef} | url=${_cuLogUrl(processedPageData.checkoutLink, 'N/A')}`);
                    // Remover checkout inválido da resposta
                    if (finalResponse.includes(processedPageData.checkoutLink)) {
                        finalResponse = finalResponse
                            .replace(new RegExp(processedPageData.checkoutLink.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '[link removido por segurança]')
                            .replace(/\n*━[━]+\n[^\n]*FINALIZAR COMPRA[^\n]*\n\[link removido[^\n]*\n━[━]+/gi, '')
                            .replace(/\n{3,}/g, '\n\n')
                            .trim();
                    }
                } else {
                    console.log(`[V12-SAFE@chat-universal] ✅ Checkout válido: tenant=${_cuTenantRef} domain=${_v12Validation.domain || 'ok'}`);
                }
            }
        } catch (_v12SafeErr) {
            console.warn('[V12-SAFE@chat-universal] ⚠️ Erro (resposta mantida):', _v12SafeErr.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🔥 [V12.0] CAMADA 2 — FORCE CHECKOUT LAYER (chat-universal)
        // Backend soberano: garante checkout quando IA detecta intenção de compra
        // Protegido por FEATURE_V12_FORCE_CHECKOUT + try/catch
        // ═══════════════════════════════════════════════════════════════════
        try {
            const _v12ForceEnabled = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V12_FORCE_CHECKOUT');
            const _v12SalesMode = (processedPageData && processedPageData.salesMode) ||
                req.body?.salesMode || req.body?.sales_mode ||
                process.env.SALES_LAYER_MODE || 'auto';

            if (_v12ForceEnabled && _v12ForceCheckoutPipeline && _v12SalesMode === 'auto') {
                const _v12Result = _v12ForceCheckoutPipeline({
                    response: finalResponse,
                    message: message,
                    checkoutLink: processedPageData?.checkoutLink || null,
                    mode: _v12SalesMode
                });

                if (_v12Result && _v12Result.forced) {
                    finalResponse = _v12Result.text;
                    console.log(`[V12-FORCE@chat-universal] 🔥 Aplicado: reason=${_v12Result.reason} | tenant=${_cuTenantRef}`);

                    // ═══ V12.1 FIX: Auto-persistir checkout no DB quando Force Checkout aplica ═══
                    // Elimina necessidade de ativação manual — salva automaticamente
                    try {
                        const _forceCheckoutLink = processedPageData?.checkoutLink || null;
                        const _forceSalesUrl = processedPageData?.url || processedPageData?.salesUrl || url || null;
                        if (_forceCheckoutLink && _forceSalesUrl && _v113SaveCheckoutLink && apiKey) {
                            const _forceDomainOk = !_v113IsValidCheckoutDomain || _v113IsValidCheckoutDomain(_forceCheckoutLink);
                            if (_forceDomainOk) {
                                _v113SaveCheckoutLink(db, apiKey, _forceCheckoutLink, 'auto_force_checkout', false, _forceSalesUrl)
                                    .then(saved => {
                                        if (saved) console.log(`[V12-FORCE] 💾 Checkout auto-persistido no DB: tenant=${_cuTenantRef} url=${_cuLogUrl(_forceCheckoutLink, 'N/A')}`);
                                    })
                                    .catch(() => {}); // fire-and-forget
                            }
                        }
                    } catch (_forceSaveErr) {
                        // Silencioso — persistência é best-effort
                    }
                }
            }
        } catch (_v12ForceErr) {
            console.warn('[V12-FORCE@chat-universal] ⚠️ Erro (resposta mantida):', _v12ForceErr.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🧠 [V12.1] SELF-HEALING ENGINE (chat-universal)
        // Detecta e corrige falhas automaticamente
        // Protegido por FEATURE_V12_SELF_HEALING + try/catch
        // ═══════════════════════════════════════════════════════════════════
        try {
            const _v12HealEnabled = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V12_SELF_HEALING');
            const _v12HealMode = (processedPageData && processedPageData.salesMode) || 'auto';

            if (_v12HealEnabled && _v12ApplyHealing && _v12HealMode === 'auto') {
                const _v12HealResult = _v12ApplyHealing({
                    response: finalResponse,
                    checkoutLink: processedPageData?.checkoutLink || null,
                    intent: _chatUniversalDecision?.intent || 'neutral',
                    message: message,
                    apiKey: apiKey,
                    mode: _v12HealMode
                });

                if (_v12HealResult && _v12HealResult.healed) {
                    finalResponse = _v12HealResult.text;
                    console.log(`[V12-HEAL@chat-universal] 🧠 Auto-correção: type=${_v12HealResult.failureType} | tenant=${_cuTenantRef}`);

                    // Registrar falha para aprendizado
                    if (_v12SaveFailure) {
                        _v12SaveFailure(apiKey, _v12HealResult.failureType, { intent: _chatUniversalDecision?.intent, message });
                    }
                } else {
                    // Registrar sucesso
                    if (_v12SaveSuccess) {
                        _v12SaveSuccess(apiKey, _chatUniversalDecision?.intent || 'neutral', { checkoutLink: processedPageData?.checkoutLink, response: finalResponse });
                    }
                }
            }
        } catch (_v12HealErr) {
            console.warn('[V12-HEAL@chat-universal] ⚠️ Erro (resposta mantida):', _v12HealErr.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🔍 [V12.1] RESPONSE VALIDATOR (chat-universal)
        // Valida resposta final — log de problemas
        // ═══════════════════════════════════════════════════════════════════
        try {
            if (_v12ValidateResponse) {
                const _v12ValResult = _v12ValidateResponse({
                    response: finalResponse,
                    checkoutLink: processedPageData?.checkoutLink || null,
                    intent: _chatUniversalDecision?.intent || 'neutral',
                    message: message
                });

                if (_v12ValResult.errors.length > 0) {
                    console.warn(`[V12-VALIDATOR@chat-universal] ❌ Erros: ${_v12ValResult.errors.join(', ')} | tenant=${_cuTenantRef}`);
                }
                if (_v12ValResult.warnings.length > 0) {
                    console.warn(`[V12-VALIDATOR@chat-universal] ⚠️ Avisos: ${_v12ValResult.warnings.join(', ')} | tenant=${_cuTenantRef}`);
                }
            }
        } catch (_v12ValErr) {
            // Silencioso — validator é observacional
        }
        } // V13.0.3: Fim do bloco else (legado V10-V12 PULADO quando V13 ativo)

        // 💳 Billing: registrar uso de mensagem
        billingManager.trackUsage(apiKey, 'messages');

        // ═══ V21 FIX 2 — Enforce Page Data Truth (chat-universal) ═══
        try {
            if (_channelSafeRouting && _channelSafeRouting.shouldApplyFix('whatsapp', 'enforcePageDataTruth')) {
                const _v21Truth = _channelSafeRouting.enforcePageDataTruth(finalResponse, processedPageData, { channel: 'whatsapp' });
                if (_v21Truth.enforced) {
                    finalResponse = _v21Truth.response;
                    console.log(`[V21@chat-universal] 🛡️ PageData Truth enforced | denied=[${_v21Truth.deniedFacts.join(',')}]`);
                }
            }
        } catch (_v21TruthErr) {
            console.warn('[V21@chat-universal] PageData Truth erro (sem impacto):', _v21TruthErr.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🧠 V15 — CONTEXT ENFORCEMENT LAYER (chat-universal)
        // Intercepta resposta final e garante entrega de checkout/WhatsApp
        // Protegido por FEATURE_V15_CONTEXT_ENFORCEMENT + salesMode auto + try/catch
        // ═══════════════════════════════════════════════════════════════════
        try {
            const _v15FlagEnabled = (process.env.FEATURE_V15_CONTEXT_ENFORCEMENT === 'true') ||
                (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V15_CONTEXT_ENFORCEMENT'));
            const _v15SalesMode = (processedPageData && processedPageData.salesMode) ||
                req.body?.salesMode || req.body?.sales_mode ||
                process.env.SALES_LAYER_MODE || 'auto';

            if (_v15FlagEnabled && _v15SalesMode === 'auto' && _v15EnforceContext) {
                const _v15Before = finalResponse;
                finalResponse = _v15EnforceContext({
                    response: finalResponse,
                    userMessage: message,
                    extractedData: processedPageData || {}
                });
                if (finalResponse !== _v15Before) {
                    console.log(`[V15@chat-universal] 🧠 Context enforced | len=${finalResponse.length} | tenant=${_cuTenantRef}`);
                }
            }
        } catch (_v15Err) {
            console.warn('[V15@chat-universal] ⚠️ Erro (sem impacto):', _v15Err.message);
            // Fallback total: finalResponse permanece inalterada
        }

        // 🛡️ FINAL OUTPUT GUARD + V17.2 LINK RESOLVER (chat-universal)
        let _cuCta = null;
        try {
            if (typeof finalResponse === 'string') {
                // 1. URL Guard: remove URLs corrompidas do texto
                if (_urlGuard) {
                    finalResponse = finalResponse.replace(/(https?:\/\/[^\s]+)/g, (url) => {
                        const safe = _urlGuard.guardUrl(url);
                        return safe || '';
                    });
                }
                // 🔒 [V13.4] CTA AUTHORITY — decisão única de CTA
                // Consolida a decisão de CTA em uma autoridade só (Contrato 004).
                // Substitui as sobreposições de CTA Engine, V17.2, V18.2-CTA,
                // V18.3-CTA, WA-CTA Promoter e V21 CTA Priority.
                let _v134CtaResult = null;
                let _cuIntent = 'info';
                // 🔒 [V13.6] CONVERSATIONAL INTENT AUTHORITY — decisão única de intenção conversacional
                // Consolida decision-core (V10.1), V13 Intent Classifier, V16.2 Decision Engine,
                // V15.5 Knowledge Enforcer e V17 Orchestrator em uma autoridade só (Contrato 004).
                let _v136IntentResult = null;
                try {
                    if (_convIntentAuthority) {
                        _v136IntentResult = _convIntentAuthority.resolveConversationIntent({
                            userMessage: message || '',
                            apiKey,
                            conversationId: req.conversationId || req.session?.conversationId || null,
                            pageData: processedPageData || {},
                            conversationHistory: req.conversationHistory || [],
                            tenantConfig: req.cliente || {},
                            featureFlags
                        });

                        if (_v136IntentResult && _v136IntentResult.intent !== 'neutral' && _v136IntentResult.nextAction !== 'no_action') {
                            _cuIntent = _v136IntentResult.intent;
                            console.log(`[V13.6-INTENT-AUTHORITY] ✅ Intenção unificada: ${_v136IntentResult.intent} | ação: ${_v136IntentResult.nextAction} | checkout: ${_v136IntentResult.allowCheckout} | whatsapp: ${_v136IntentResult.allowWhatsApp} | source: ${_v136IntentResult.source} | conf: ${_v136IntentResult.confidence} | tenant=${_cuTenantRef}`);
                        } else {
                            console.log(`[V13.6-INTENT-AUTHORITY] ℹ️ Intenção neutra/sem ação (${_v136IntentResult?.reason || 'none'}) | tenant=${_cuTenantRef}`);
                        }
                    }
                } catch (_v136Err) {
                    console.warn('[V13.6-INTENT-AUTHORITY] ⚠️ Erro (mantendo V17 link resolver):', _v136Err.message);
                }
                try {
                    if (_ctaAuthority && _v17LinkResolver && _v17LinkResolver.detectIntent) {
                        _cuIntent = _v17LinkResolver.detectIntent(message);
                        const _v134CheckoutLink = _v133AuthorityUrl || processedPageData?.checkoutLink || null;
                        const _v134ScheduleLink = aiResult?.calendarHash && _channelSafeRouting
                            ? _channelSafeRouting.resolveScheduleUrl(aiResult.calendarHash, { channel: 'chat-universal' })
                            : null;
                        const _v134WhatsappLink = processedPageData?.whatsappLink || processedPageData?.contatos?.whatsappLink || null;

                        _v134CtaResult = _ctaAuthority.resolveCTA({
                            intent: _cuIntent,
                            checkoutLink: _v134CheckoutLink,
                            scheduleLink: _v134ScheduleLink,
                            whatsappLink: _v134WhatsappLink,
                            existingCta: null,
                            channel: 'chat-universal',
                            featureFlags
                        });

                        if (_v134CtaResult.cta && _v134CtaResult.valid) {
                            console.log(`[V13.4-CTA-AUTHORITY] ✅ CTA definido pela autoridade: ${_v134CtaResult.cta.text} | url=${_cuLogUrl(_v134CtaResult.cta.url, 'N/A')} | source=${_v134CtaResult.source} | reason=${_v134CtaResult.reason} | tenant=${_cuTenantRef}`);
                        } else if (_v134CtaResult.decision === 'no_cta') {
                            console.log(`[V13.4-CTA-AUTHORITY] ℹ️ Sem CTA (${_v134CtaResult.reason}) | tenant=${_cuTenantRef}`);
                        } else if (_v134CtaResult.decision === 'bypass') {
                            console.log(`[V13.4-CTA-AUTHORITY] ⏭️ Bypass (${_v134CtaResult.reason}) | tenant=${_cuTenantRef}`);
                        } else if (_v134CtaResult.decision === 'error') {
                            console.warn(`[V13.4-CTA-AUTHORITY] ⚠️ Erro na autoridade (${_v134CtaResult.reason}) | tenant=${_cuTenantRef}`);
                        }
                    }
                } catch (_v134Err) {
                    console.warn('[V13.4-CTA-AUTHORITY] ⚠️ Erro (resposta mantida):', _v134Err.message);
                }

                // 2. V17.2: Decisão de CTA por INTENÇÃO + LINK VÁLIDO
                // PATCH 4: Remove CTA antigo do texto (━━━ FINALIZAR COMPRA ━━━)
                if (_v17LinkResolver && _v17LinkResolver.stripCTAText) {
                    finalResponse = _v17LinkResolver.stripCTAText(finalResponse);
                }
                if (_linkAuthority && !_v134CtaResult) {
                    const _cuLinkResult = _linkAuthority.resolveLink({
                        intent: _cuIntent,
                        context: { checkoutLink: processedPageData?.checkoutLink },
                        tenantConfig: req.cliente || {},
                        data: {
                            whatsappLink: processedPageData?.whatsappLink || processedPageData?.contatos?.whatsappLink,
                            linksExtraidos: processedPageData?.linksExtraidos
                        },
                        featureFlags
                    });
                    const _cuSafeLink = _cuLinkResult.url || null;
                    if (_cuSafeLink && _v17LinkResolver && _v17LinkResolver.shouldShowCTA(_cuIntent, _cuSafeLink)) {
                        _cuCta = _v17LinkResolver.buildCTA(_cuSafeLink, _cuIntent);
                    }
                    console.log('[V13.5-LINK@chat-universal] intent=' + _cuIntent + ' | link=' + _cuLogUrl(_cuSafeLink, 'N/A') + ' | source=' + _cuLinkResult.source + ' | cta=' + (!!_cuCta));
                } else if (_v134CtaResult && _v134CtaResult.cta) {
                    // 🔒 [V13.4] CTA Authority já decidiu — V17.2 consome, não decide
                    _cuCta = _v134CtaResult.cta;
                    console.log('[V13.4@chat-universal] CTA Authority consumido por V17.2 | intent=' + (_v134CtaResult.reason || 'unknown') + ' | cta=' + (!!_cuCta));
                }
            }
        } catch (_ugErr) {
            console.warn('[V17.2@chat-universal] erro:', _ugErr.message);
        }

        // ═══ V21 FIX 3 — CTA Priority Engine (chat-universal) ═══
        try {
            if (_channelSafeRouting && _channelSafeRouting.shouldApplyFix('whatsapp', 'resolveFinalCTA')) {
                const _v21CtaResult = _channelSafeRouting.resolveFinalCTA({
                    intent: _cuIntent,
                    checkoutLink: processedPageData?.checkoutLink || null,
                    scheduleLink: aiResult?.calendarHash ? _channelSafeRouting.resolveScheduleUrl(aiResult.calendarHash, { channel: 'whatsapp' }) : null,
                    whatsappLink: processedPageData?.whatsappLink || processedPageData?.contatos?.whatsappLink || null,
                    existingCta: _v134CtaResult?.cta || null,
                    channel: 'whatsapp'
                });
                if (_v21CtaResult.cta && _v21CtaResult.source === 'cta_priority_engine') {
                    console.log(`[V21@chat-universal] CTA Priority: ${_v21CtaResult.reason} | url=${_cuLogUrl(_v21CtaResult.cta.url, 'N/A')}`);
                    _cuCta = _v21CtaResult.cta;
                }
            }
        } catch (_v21CtaErr) {
            console.warn('[V21@chat-universal] CTA Priority erro (sem impacto):', _v21CtaErr.message);
        }

        // FIX-09v3: Limpeza final de emojis corrompidos (chat-universal)
        finalResponse = cleanBrokenEmojis(finalResponse);

        return res.json({
            success: true,
            response: finalResponse,
            cta: _cuCta,
            bonuses_detected: processedPageData?.bonuses_detected || [],
            contatos: processedPageData?.contatos || {},
            // MISSAO 42 FIX: ecoar conversationId na resposta
            conversationId: conversationId || null,
            metadata: {
                hasPageData: !!processedPageData,
                contentLength: processedPageData?.cleanText?.length || 0,
                method: processedPageData?.method || 'none'
            }
        });

    } catch (error) {
        analytics.errors++;
        logger.error("Chat endpoint error:", error.message || error);
        return res.status(500).json({
            success: false,
            error: "Erro interno ao gerar resposta: " + (error.message || "Erro desconhecido"),
            details: error.message
        });
    }
});

// ===== 🎯 ENDPOINT SUPERINTELIGENTE - /api/process-chat-inteligente =====
/**
 * 💣 applyDecisionCoreSafe — V9 SAAS SAFE
 * Interceptador determinístico para garantir ações críticas.
 * REFORÇA a IA com o elemento de ação correto (Link/Suporte).
 */
function applyDecisionCoreSafe({
  message,
  response,
  context,
  tenantConfig,
  salesMode
}) {
  try {
    // 1. Respeitar modo de vendas (bypass se não for auto)
    if (salesMode === 'manual' || salesMode === 'off') {
      return { text: response, overridden: false };
    }

    // 2. Feature flag
    if (!featureFlags || !featureFlags.isEnabled('FEATURE_DECISION_CORE')) {
      return { text: response, overridden: false };
    }

    // 3. Detecção de intenção
    const decision = buildDecision(message);

    if (!decision.shouldOverride) {
      return { text: response, overridden: false };
    }

    console.log(`🧠 [DECISION_CORE] Intent="${decision.intent}" detected. Applying override logic...`);

    // 🎯 COMPRA: Injetar link se necessário
    if (decision.intent === 'buy') {
      const link = resolveCheckoutLink({ context, tenantConfig });

      if (link && !response.includes(link)) {
        return {
          text: `${response}\n\n👉 Para finalizar com segurança, use este link:\n${link}`,
          overridden: true
        };
      }
    }

    // 🎯 PÓS-VENDA: Injetar guia de suporte
    if (decision.intent === 'post_sale') {
      const supportMsg = "Perfeito, como você já comprou, me diga o que você já recebeu que eu te guio no próximo passo.";
      if (!response.includes("já comprou") && !response.includes("guio no próximo")) {
        return {
          text: `${response}\n\n👉 ${supportMsg}`,
          overridden: true
        };
      }
    }

    return { text: response, overridden: false };

  } catch (err) {
    console.error('⚠️ [DECISION_CORE_ERROR]', err.message);
    return { text: response, overridden: false };
  }
}

app.post("/api/process-chat-inteligente", ...[billingMiddleware].filter(Boolean), async (req, res) => {
    // [FASE 2C.2B-1] Defesa em profundidade — tenant UUID obrigatório
    const tenantId = req.cliente?.id;
    if (!tenantId) {
        return res.status(401).json({ success: false, error: 'Autenticação obrigatória.' });
    }
    const apiKey = req._publicAssistantContext?._internalApiKey
        || req.cliente?.apiKey
        || req.session?.validatedApiKey
        || req.body.apiKey;
    const _pciLogUrl = (u, emptyVal = null) => (typeof formatSafeLogUrl === 'function')
        ? formatSafeLogUrl(u, emptyVal)
        : ((!u || typeof u !== 'string' || !u.trim()) ? emptyVal : (typeof sanitizeLogUrl === 'function' ? sanitizeLogUrl(u) : '[url-redacted]'));
    const _pciLogText = (t) => (typeof formatSafeLogText === 'function')
        ? formatSafeLogText(t)
        : (typeof sanitizeLogUrlsInText === 'function' ? sanitizeLogUrlsInText(t) : String(t || ''));
    const _pciTenantRef = (typeof formatTenantLogRef === 'function')
        ? formatTenantLogRef(apiKey, tenantId)
        : (tenantId ? `uuid:${String(tenantId).trim()}` : '[redacted-key]');
    const leadSystem = getLeadSystem(apiKey, tenantId);
    analytics.chatRequests++;
    try {
        const body = req.body || {};
        const publicCtx = req._publicAssistantContext || null;
        const isPublicVisitor = Boolean(publicCtx || req._publicAssistantAuthorized);
        const message = body.message;
        const pageData = body.pageData;
        const pciUrlPolicy = resolveSafeChatUrlPolicy({
            isPublicVisitor,
            trustedSalesUrl: publicCtx?.salesUrl || null,
            requestedUrl: body.url,
            requestedPageUrl: pageData && typeof pageData === 'object' ? pageData.url : null
        });
        if (pciUrlPolicy.overrideBlocked || pciUrlPolicy.trustedUrlBlocked || pciUrlPolicy.syntaxBlocked) {
            logger.warn(`[SSRF-A7B1] Ignored or blocked unsafe URL in /api/process-chat-inteligente (${pciUrlPolicy.code || 'SSRF_BLOCKED'})`);
        }
        let url = pciUrlPolicy.url;
        const reqConvId = body.conversationId;
        const instructions = body.instructions !== undefined ? body.instructions : (publicCtx?.instructions || "");
        const robotName = body.robotName || publicCtx?.robotName;
        const leadId = body.leadId;

        // MISSAO 42 FIX: garantir conversationId consistente (fallback se nao enviado)
        const conversationId = reqConvId || (leadId ? 'lead_' + leadId : 'session_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8));

        // [FASE 2C.2B-3] Construir identidade canônica UMA ÚNICA VEZ na fronteira autenticada
        const identityKey = resolveIdentityKey(tenantId, leadId, conversationId);

        // ===== ANEXOS/MULTIMIDIA (LINK CURTO, WIDGET V1/V2) =====
        const visitorId = (typeof body.visitorId === 'string' && body.visitorId.trim())
            ? body.visitorId.trim()
            : (req.get('x-visitor-id') || '');
        const attachmentsRaw = Array.isArray(body.attachments) ? body.attachments : [];
        let validatedAttachments = [];
        let attachmentTextBlock = '';
        let enrichedMessage = (typeof message === 'string' ? message : '');

        if (attachmentsRaw.length > 0) {
            if (attachmentsRaw.length > chatVendedorStore.MAX_ATTACHMENTS) {
                return res.status(400).json({ success: false, error: 'Maximo de 3 anexos por mensagem.' });
            }
            if (!chatVendedorStore.isValidVisitor(visitorId) || !chatVendedorStore.isValidConversation(conversationId)) {
                return res.status(400).json({ success: false, error: 'Identificacao de visitante ou conversa invalida.' });
            }
            for (const item of attachmentsRaw) {
                const attachmentId = typeof item === 'string' ? item : (item && item.id);
                if (!chatVendedorStore.isValidId(attachmentId)) {
                    return res.status(400).json({ success: false, error: 'Anexo invalido.' });
                }
                let readResult;
                try {
                    readResult = chatVendedorStore.readAttachment(attachmentId, { tenantId, conversationId, visitorId });
                } catch (attErr) {
                    return res.status(attErr && attErr.status ? attErr.status : 400).json({
                        success: false,
                        error: attErr && attErr.message ? attErr.message : 'Anexo invalido.',
                        code: attErr && attErr.code ? attErr.code : 'INVALID_ATTACHMENT'
                    });
                }
                const meta = readResult.metadata;
                validatedAttachments.push(chatVendedorStore.publicAttachment(meta));

                let extracted = '';
                if (meta.mime && meta.mime.startsWith('image/')) {
                    try {
                        const Tesseract = require('tesseract.js');
                        const ocrPromise = Tesseract.recognize(readResult.buffer, 'por+eng', { logger: () => {} })
                            .then((r) => (r && r.data && r.data.text) ? String(r.data.text).replace(/\s+/g, ' ').trim() : '')
                            .catch(() => '');
                        const timeoutPromise = new Promise((resolve) => setTimeout(() => resolve(''), 20000));
                        extracted = await Promise.race([ocrPromise, timeoutPromise]);
                        if (extracted && extracted.length < 5) extracted = '';
                    } catch (_) {
                        extracted = '';
                    }
                } else if (meta.mime === 'application/pdf') {
                    extracted = '[PDF anexado - conteudo nao extraivel automaticamente nesta versao]';
                }
                attachmentTextBlock += '\n\n[Anexo: ' + meta.displayName + ' (' + meta.mime + ', ' + meta.size + ' bytes)]\n' +
                    (extracted ? extracted : '[sem texto extraido]');
            }
            if (validatedAttachments.length > 0) {
                enrichedMessage = (enrichedMessage || '') + attachmentTextBlock;
            }
        }

        // [FASE A1] Resolver sales_mode: autoridade do assistente (banco); body/env só se não houver valor persistido
        const _intShortCode = req._publicAssistantContext?.shortCode || body?.shortCode || body?.shortId || body?.wlId || body?.assistantId;
        let _intDbSalesMode = null;
        try {
            if (apiKey) {
                _intDbSalesMode = await DatabaseHelpers.getEffectiveSalesMode(apiKey, _intShortCode);
            }
        } catch (_intDbSmErr) {
            console.warn('[FASE A1] Erro ao ler sales_mode do assistente (chat-inteligente, fallback para body/env):', _intDbSmErr.message);
        }

        // [SALESMODE-FLOW-PATCH] O backend é a autoridade do sales_mode.
        // O payload do navegador NÃO pode sobrescrever a configuração persistida.
        // Se o banco tem um valor, ele é usado. Caso contrário, fallback para body/env.
        let _intReqSalesMode   = _intDbSalesMode || 'auto';
        let _intReqSalesPreset = null;
        try {
            // Apenas aplicar body se o banco NÃO tiver um valor persistido
            if (!_intDbSalesMode) {
                if (req.body?.salesMode || req.body?.sales_mode) {
                    _intReqSalesMode   = req.body?.salesMode   || req.body?.sales_mode;
                }
                _intReqSalesPreset = req.body?.salesPreset || req.body?.sales_preset || req.body?.preset || null;
            }
            const _intValidModes    = ['auto','manual','off'];
            const _intValidPresets  = ['default','produto_digital','afiliado','servico','lead','ecommerce','local_business','institucional'];
            if (!_intValidModes.includes(_intReqSalesMode))     _intReqSalesMode   = 'auto';
            if (_intReqSalesPreset && !_intValidPresets.includes(_intReqSalesPreset)) _intReqSalesPreset = null;
            console.log(`🎛️ [SALESMODE-FLOW] endpoint=process-chat-inteligente mode=${_intReqSalesMode} preset=${_intReqSalesPreset || 'auto'} source=${_intDbSalesMode ? 'db' : 'body/env'}`);
        } catch (_smErr) {
            console.warn('[SALESMODE-FLOW] Erro ao extrair salesMode (chat-inteligente, fallback: auto):', _smErr.message);
        }

        if (!message && !(Array.isArray(body.attachments) && body.attachments.length > 0)) {
            return res.status(400).json({
                success: false,
                error: "Mensagem e obrigatoria"
            });
        }

        console.log('🧠 [SUPER-INTELIGENCIA] Processando mensagem:', {
            messageLength: message.length,
            url: _pciLogUrl(url, 'none'),
            leadId: leadId || 'none'
        });

        if (conversationId) {
            analytics.activeChats.add(conversationId);
            setTimeout(() => analytics.activeChats.delete(conversationId), 30 * 60 * 1000);
        }

        let processedPageData = prepareSanitizedChatPageData(pageData, pciUrlPolicy, isPublicVisitor);

        // MISSAO 42 — Decision Trace: rastrear qual camada modificou a resposta
        let _m42DecisionTrace = { layers: [], final_authority: 'unknown' };

        // 🚨 CORREÇÃO CRÍTICA: O widget envia pageData apenas com URL
        const hasContent = processedPageData && (processedPageData.cleanText || processedPageData.title || processedPageData.summary);
        let targetUrl = isPublicVisitor ? pciUrlPolicy.trustedUrl : (url || (processedPageData && processedPageData.url));

        const _pciVerifiedAssistantId = req._publicAssistantContext?.shortCode
            || (typeof _intShortCode === 'string' && _intShortCode.trim() ? _intShortCode.trim() : undefined);
        const _pciExtractOpts = {
            ...(tenantId ? { tenantId } : {}),
            ...(!tenantId && apiKey ? { apiKey } : {}),
            ...(_pciVerifiedAssistantId ? (req._publicAssistantContext?.shortCode ? { shortCode: _pciVerifiedAssistantId } : { assistantId: _pciVerifiedAssistantId }) : {}),
            salesMode: _intReqSalesMode,
            ...(_intReqSalesPreset ? { salesPreset: _intReqSalesPreset } : {}),
            isPublicVisitor,
            authenticated: !isPublicVisitor
        };

        if (!hasContent && targetUrl) {
            console.log(`🔄 [WIDGET FIX] PageData incompleto. Extração para: ${_pciLogUrl(targetUrl, 'none')}`);
            try {
                const _widgetCheckoutPreserve = processedPageData?.checkoutLink || null;
                const _pciAttemptedUrl = targetUrl;
                const extractionResult = await extractPageData(_pciAttemptedUrl, _pciExtractOpts);
                const _pciMergeOutcome = mergeChatExtractionResult({
                    existingPageData: processedPageData,
                    rawInputPageData: pageData,
                    extractionResult,
                    isPublicVisitor,
                    urlPolicy: pciUrlPolicy,
                    attemptedUrl: _pciAttemptedUrl
                });
                processedPageData = _pciMergeOutcome.processedPageData;
                url = _pciMergeOutcome.effectiveUrl;
                targetUrl = _pciMergeOutcome.effectiveUrl;

                // Widget checkout preservado (prioridade máxima)
                if (_widgetCheckoutPreserve) {
                    processedPageData.checkoutLink = _widgetCheckoutPreserve;
                    console.log('[V9.3.2-FIX1] ✅ checkoutLink do widget preservado:', _pciLogUrl(_widgetCheckoutPreserve, 'N/A'));
                }
            } catch (extractErr) {
                console.error('❌ Erro na extração automática do widget:', extractErr);
            }
        } else if (!processedPageData && targetUrl) {
            const _pciAttemptedUrl = targetUrl;
            const extractionResult = await extractPageData(_pciAttemptedUrl, _pciExtractOpts);
            const _pciMergeOutcome = mergeChatExtractionResult({
                existingPageData: null,
                rawInputPageData: pageData,
                extractionResult,
                isPublicVisitor,
                urlPolicy: pciUrlPolicy,
                attemptedUrl: _pciAttemptedUrl
            });
            processedPageData = _pciMergeOutcome.processedPageData;
            url = _pciMergeOutcome.effectiveUrl;
            targetUrl = _pciMergeOutcome.effectiveUrl;
        }

        // 🔍 [V9.1 AUTO-CHECKOUT] Preservar checkoutLink do widget
        try {
            const _autoCheckoutEnabled2 = featureFlags && featureFlags.isEnabled('FEATURE_AUTO_CHECKOUT_DETECTION');
            if (_autoCheckoutEnabled2) {
                const _intWidgetCheckout = req.body?.pageData?.checkoutLink || req.body?.context?.checkoutLink || null;
                if (_intWidgetCheckout && processedPageData) {
                    processedPageData.checkoutLink = _intWidgetCheckout;
                    console.log('[AUTO-CHECKOUT@inteligente] ✅ Link do widget (prioridade máx):', _pciLogUrl(_intWidgetCheckout, 'N/A'));
                }
            }
        } catch(_ckErr) { console.warn('[AUTO-CHECKOUT@inteligente] Erro (silencioso):', _ckErr.message); }

        // 🔥 [CHECKOUT-DB-INJECT] FONTE DE VERDADE — checkout do DB (chat-inteligente)
        // Roda APÓS widget, ANTES de WA-CTA/V18 — NUNCA sobrescreve widget
        try {
            if (!processedPageData?.checkoutLink && _v113GetConfirmedCheckout && apiKey) {
                const _dbSalesUrl = processedPageData?.url || processedPageData?.salesUrl || targetUrl || url || null;
                const _dbCheckout = await _v113GetConfirmedCheckout(db, apiKey, _dbSalesUrl);
                if (_dbCheckout) {
                    processedPageData.checkoutLink = _dbCheckout;
                    processedPageData.checkoutSource = 'db_confirmed';
                    console.log(`[CHECKOUT-DB-INJECT@chat-inteligente] ✅ Injetado: ${_pciLogUrl(_dbCheckout, 'N/A')}`);
                } else {
                    console.log(`[CHECKOUT-DB-INJECT@chat-inteligente] ⚠️ Nenhum no DB para tenant=${_pciTenantRef}`);
                }
            }
        } catch (_dbInjectErr) {
            console.warn('[CHECKOUT-DB-INJECT@chat-inteligente] Erro:', _dbInjectErr.message);
        }

        // 📊 [CHECKOUT-FINAL] Estado definitivo ANTES de qualquer decisão
        console.log('[CHECKOUT-FINAL@chat-inteligente]', JSON.stringify({
            checkoutLink: _pciLogUrl(processedPageData?.checkoutLink),
            checkoutSource: processedPageData?.checkoutSource || null,
            whatsappLink: _pciLogUrl(processedPageData?.whatsappLink),
            waLinksCount: processedPageData?.contatos?.whatsappLinks?.length || 0,
            textLen: (processedPageData?.cleanText || '').length
        }));

        // 🚀 WA-CTA PROMOTER (chat-inteligente) — ANTES do V18 Guard
        try {
            if (_waCTAEnabled && _waCTAPromoter && _waCTAPromoter.promoteWhatsAppToCTA && processedPageData && !processedPageData.checkoutLink) {
                const _waCTAResult2 = _waCTAPromoter.promoteWhatsAppToCTA(processedPageData);
                if (_waCTAResult2.promoted && _waCTAResult2.checkoutLink) {
                    processedPageData.checkoutLink = _waCTAResult2.checkoutLink;
                    processedPageData.checkoutSource = _waCTAResult2.checkoutSource;
                    processedPageData._waCTAPromotion = _waCTAResult2;
                    console.log(`[WA-CTA@chat-inteligente] ✅ Promovido | confidence=${_waCTAResult2.confidence} | url=${_pciLogUrl(_waCTAResult2.checkoutLink, 'N/A')}`);
                }
            }
        } catch (_waCTAErr2) {
            console.warn('[WA-CTA@chat-inteligente] Erro (sem impacto):', _waCTAErr2.message);
        }

        // 🛡️ V18 — EXTRACTION GUARD (chat-inteligente)
        try {
            if (_extractionAuthority && processedPageData) {
                try {
                    const _v187ExtractionResult = _extractionAuthority.resolveExtraction({
                        pageData: processedPageData,
                        url: url || processedPageData.url || null,
                        apiKey: apiKey || null,
                        enableFallback: _v18FallbackEnabled,
                        featureFlags
                    });
                    if (_v187ExtractionResult && _v187ExtractionResult.pageData) {
                        processedPageData = _v187ExtractionResult.pageData;
                        console.log(`[V18.7-EXTRACTION-AUTHORITY] ✅ pageData consolidado: status=${_v187ExtractionResult.extractionMeta?.status} conf=${_v187ExtractionResult.confidence} checkout=${!!processedPageData.checkoutLink} whatsapp=${!!processedPageData.whatsappLink} | tenant=${_pciTenantRef}`);
                    }
                } catch (_v187Err) {
                    console.warn('[V18.7-EXTRACTION-AUTHORITY] ⚠️ Erro (mantendo pageData original):', _v187Err.message);
                }
            }

            if (_v18GuardEnabled && _v18Guard && _v18Guard.guardPageData && processedPageData) {
                processedPageData = _v18Guard.guardPageData(processedPageData, {
                    enableFallback: _v18FallbackEnabled,
                    context: { tenantId: apiKey, conversationId: conversationId || '' }
                });
            }
        } catch (_v18Err) {
            console.warn('[V18-GUARD@chat-inteligente] Erro (sem impacto):', _v18Err.message);
        }

        // [FASE A1] Injetar salesMode e salesPreset no processedPageData para o generateAIResponse
        try {
            if (processedPageData) {
                processedPageData.salesMode   = _intReqSalesMode   || 'auto';
                processedPageData.salesPreset = _intReqSalesPreset || null;
                processedPageData.shortCode   = _intShortCode || null;
            }
        } catch(_spErr) { console.warn('[SALESMODE-FLOW] Erro ao injetar em processedPageData (chat-inteligente):', _spErr.message); }

        // 🎯 [V19.1] BUYER STAGE AUTHORITY (chat-inteligente) — determinação única do estágio do comprador
        if (_buyerStageAuthority) {
            try {
                const _v191BuyerStageInt = _buyerStageAuthority.resolveBuyerStage({
                    userMessage: message,
                    conversationId: conversationId || null,
                    apiKey: apiKey || null,
                    featureFlags
                });
                if (_v191BuyerStageInt && _v191BuyerStageInt.stage && _v191BuyerStageInt.stage !== 'neutral') {
                    console.log(`[V19.1-BUYER-STAGE-INTELIGENTE] ✅ Buyer Stage: ${_v191BuyerStageInt.stage} (journey=${_v191BuyerStageInt.journeyStage}) source=${_v191BuyerStageInt.source} conf=${_v191BuyerStageInt.confidence} | tenant=${_pciTenantRef}`);
                }
            } catch (_v191IntErr) {
                console.warn('[V19.1-BUYER-STAGE-INTELIGENTE] ⚠️ Erro (sem impacto):', _v191IntErr.message);
            }
        }

        // ================================================================
        // 🧠 V19 — DETERMINISTIC DECISION ENGINE (PRÉ-PIPELINE)
        // Decide ANTES de qualquer outro módulo
        // Quando ativo: V18.1-V18.4 e PP-GLOBAL são bypassados
        // ================================================================
        let __v19Decision = null;
        let __v19Active = false; // true quando V19 assume controle
        try {
            if (_v19Engine && _v19Mode) {
                const _v19SalesMode = (processedPageData && processedPageData.salesMode) || _intReqSalesMode || 'auto';

                __v19Decision = _v19Engine.decide({
                    message: message,
                    conversationId: conversationId || null,
                    pageData: processedPageData || null,
                    v17Intent: null, // V17 roda depois; V19 usa próprios patterns
                    salesMode: _v19SalesMode
                });

                if (_v19Mode === true && __v19Decision && __v19Decision.active) {
                    __v19Active = true;
                    console.log('[V19] 🧠 ATIVO — V18.1-V18.4 + PP-GLOBAL serão bypassados');
                } else if (_v19Mode === 'shadow') {
                    console.log('[V19-SHADOW] 🔍 Rodando em paralelo (log only)');
                }
            }
        } catch (_v19Err) {
            console.warn('[V19] ⚠️ Erro (fallback para legado):', _v19Err.message);
            __v19Active = false;
        }

        // ================================================================
        // 🔥 V18.1 - HARD BUY INTENT OVERRIDE
        // Detecta intenção de compra por keywords ANTES de qualquer decisão
        // ⚡ BYPASS quando V19 ativo (V19 já resolveu intent)
        // ================================================================
        try {
            if (!__v19Active) {
                const _v181msg = (message || '').toLowerCase();
                const _v181BuyKw = [
                    'comprar','assinar','pagar','plano','planos','preço','valor',
                    'link','checkout','adquirir','ativar','contratar',
                    'link de pagamento','quero assinar','quero pagar'
                ];
                if (_v181BuyKw.some(k => _v181msg.includes(k))) {
                    // ═══ FIX-02 [V21.1-HARDENING] — Exclusão contextual para plano gratuito ═══
                    const _v181FreePlanFixEnabled = (process.env.FEATURE_V21_FREEPLAN_FIX !== 'false');
                    const _v181FreePlanModifiers = ['gratuito', 'grátis', 'gratis', 'free', 'trial', 'teste', 'básico', 'basico', 'starter', 'free forever', 'versão gratuita', 'versão free', 'versao gratuita', 'versao free'];
                    const _v181HasPlanWord = (_v181msg.includes('plano') || _v181msg.includes('planos') || _v181msg.includes('versão') || _v181msg.includes('versao'));
                    const _v181HasFreeModifier = _v181FreePlanModifiers.some(m => _v181msg.includes(m));
                    const _v181HasBuyVerb = ['assinar', 'comprar', 'contratar', 'ativar', 'pagar', 'trocar', 'upgrade'].some(b => _v181msg.includes(b));
                    const _v181IsFreePlanQuery = _v181FreePlanFixEnabled && _v181HasPlanWord && _v181HasFreeModifier && !_v181HasBuyVerb;

                    if (_v181IsFreePlanQuery) {
                        console.log('[V18.1-INTENT] ℹ️ FREE PLAN detectado — NÃO forçar BUY | msg="' + _pciLogText(_v181msg).substring(0, 60) + '"');
                    } else {
                        console.log('[V18.1-INTENT] 🔥 BUY intent FORÇADO via keyword match');
                        req.__forceBuyIntent = true;
                    }
                }
            } else {
                console.log('[V18.1] ⏭️ BYPASS (V19 ativo)');
            }
        } catch (_v181err) {
            console.warn('[V18.1-INTENT] erro:', _v181err.message);
        }

        // 🔒 [V13.4] CTA AUTHORITY — decisão única de CTA (chat-inteligente)
        let _v134CtaInteligente = null;
        // 🔒 [V13.6] CONVERSATIONAL INTENT AUTHORITY — decisão única de intenção conversacional (chat-inteligente)
        let _v136InteligenteIntentResult = null;
        let _v136InteligenteIntent = null;
        try {
            if (_convIntentAuthority) {
                _v136InteligenteIntentResult = _convIntentAuthority.resolveConversationIntent({
                    userMessage: message || '',
                    apiKey,
                    conversationId: req.conversationId || req.session?.conversationId || null,
                    pageData: processedPageData || {},
                    conversationHistory: req.conversationHistory || [],
                    tenantConfig: req.cliente || {},
                    featureFlags
                });

                if (_v136InteligenteIntentResult && _v136InteligenteIntentResult.intent !== 'neutral' && _v136InteligenteIntentResult.nextAction !== 'no_action') {
                    _v136InteligenteIntent = _v136InteligenteIntentResult.intent;
                    console.log(`[V13.6-INTENT-INTELIGENTE] ✅ Intenção unificada: ${_v136InteligenteIntentResult.intent} | ação: ${_v136InteligenteIntentResult.nextAction} | checkout: ${_v136InteligenteIntentResult.allowCheckout} | whatsapp: ${_v136InteligenteIntentResult.allowWhatsApp} | source: ${_v136InteligenteIntentResult.source} | conf: ${_v136InteligenteIntentResult.confidence} | tenant=${_pciTenantRef}`);
                } else {
                    console.log(`[V13.6-INTENT-INTELIGENTE] ℹ️ Intenção neutra/sem ação (${_v136InteligenteIntentResult?.reason || 'none'}) | tenant=${_pciTenantRef}`);
                }
            }
        } catch (_v136IntErr) {
            console.warn('[V13.6-INTENT-INTELIGENTE] ⚠️ Erro (mantendo V17 link resolver):', _v136IntErr.message);
        }

        try {
            if (_ctaAuthority && _v17LinkResolver && _v17LinkResolver.detectIntent) {
                const _v134Intent = _v136InteligenteIntent || _v17LinkResolver.detectIntent(message);
                const _v134CheckoutLink = _v133AuthorityUrl || processedPageData?.checkoutLink || null;
                const _v134ScheduleLink = aiResult?.calendarHash && _channelSafeRouting
                    ? _channelSafeRouting.resolveScheduleUrl(aiResult.calendarHash, { channel: 'chat-inteligente' })
                    : null;
                const _v134WhatsappLink = processedPageData?.whatsappLink || processedPageData?.contatos?.whatsappLink || null;

                _v134CtaInteligente = _ctaAuthority.resolveCTA({
                    intent: _v134Intent,
                    checkoutLink: _v134CheckoutLink,
                    scheduleLink: _v134ScheduleLink,
                    whatsappLink: _v134WhatsappLink,
                    existingCta: null,
                    channel: 'chat-inteligente',
                    featureFlags
                });

                if (_v134CtaInteligente.cta && _v134CtaInteligente.valid) {
                    console.log(`[V13.4-CTA-INTELIGENTE] ✅ CTA definido pela autoridade: ${_v134CtaInteligente.cta.text} | url=${_pciLogUrl(_v134CtaInteligente.cta.url, 'N/A')} | source=${_v134CtaInteligente.source} | tenant=${_pciTenantRef}`);
                } else if (_v134CtaInteligente.decision === 'no_cta') {
                    console.log(`[V13.4-CTA-INTELIGENTE] ℹ️ Sem CTA (${_v134CtaInteligente.reason}) | tenant=${_pciTenantRef}`);
                } else if (_v134CtaInteligente.decision === 'bypass') {
                    console.log(`[V13.4-CTA-INTELIGENTE] ⏭️ Bypass (${_v134CtaInteligente.reason}) | tenant=${_pciTenantRef}`);
                }
            }
        } catch (_v134IntErr) {
            console.warn('[V13.4-CTA-INTELIGENTE] ⚠️ Erro (resposta mantida):', _v134IntErr.message);
        }

        // ================================================================
        // 🔥 V18.2 - ORCHESTRATOR BYPASS FLAG
        // Se tem checkout + buy intent → prepara bypass
        // ⚡ BYPASS quando V19 ativo (V19 controla CTA)
        // 🔒 [V13.4] Se CTA Authority já decidiu, não sobrescreve
        // ================================================================
        let __forceCTA = false;
        try {
            if (!__v19Active) {
                const _v182checkoutLink = processedPageData?.checkoutLink || null;
                // 🔒 [V13.4] CTA Authority já decidiu → não sobrescrever
                if (_v134CtaInteligente && _v134CtaInteligente.cta && _v134CtaInteligente.valid) {
                    console.log('[V18.2-CTA] ⏭️ CTA Authority já decidiu — V18.2 não sobrescreve');
                } else if (_v182checkoutLink && req.__forceBuyIntent === true) {
                    console.log('[V18.2-CTA] 🚀 Forçando CTA (checkout + buy intent)');
                    __forceCTA = true;
                }
            } else {
                console.log('[V18.2] ⏭️ BYPASS (V19 ativo)');
            }
        } catch (_v182err) {
            console.warn('[V18.2-CTA] erro:', _v182err.message);
        }

        // 🎯 SUPERINTELIGÊNCIA: Análise Emocional Avançada
        const analiseEmocional = superInteligencia.analisarEmocao(message);

        // ================================================================
        // 📅 SAFE PATCH - SCHED-PRIORITY-001: Agendamento tem prioridade ABSOLUTA
        // Problema: KB-FIRST interceptava "quero agendar" porque "quero" matchava
        // FAQs de compra (score >= 3 via bonus de especificidade).
        // Fix: detectarAgendamento roda ANTES de KB-FIRST. Se detectado,
        // retorna calendário visual e bypassa KB/inteligências/IA completamente.
        // O sistema de calendário real já está ativo e implantado.
        // ================================================================
        try {
            const respostaAgendamentoEarly = superInteligencia.detectarAgendamento(message);
            if (respostaAgendamentoEarly) {
                console.log(`📅 [SCHED-PRIORITY] Agendamento EXPLÍCITO detectado ANTES do KB-FIRST — bypass total`);

                // Manter tracking do lead
                let effectiveLeadId = leadId;
                if (!effectiveLeadId && conversationId) {
                    try {
                        const leadByConversation = leadSystem.findLeadByConversationId(conversationId);
                        if (leadByConversation) effectiveLeadId = leadByConversation.id;
                    } catch (_) {}
                }
                if (effectiveLeadId) {
                    try {
                        leadSystem.updateLeadConversation(effectiveLeadId, message, true);
                        leadSystem.updateLeadConversation(effectiveLeadId, respostaAgendamentoEarly, false);
                    } catch (_) {}
                }

                // Billing tracking
                try { billingManager.trackUsage(apiKey, 'messages'); } catch (_) {}

                // SAFE PATCH - CALENDAR-001: Incluir calendarHash para o widget renderizar calendário
                let calendarHash = null;
                try {
                    if (schedulingManager) {
                        calendarHash = schedulingManager.generatePublicHash(apiKey);
                    }
                } catch (hashErr) {
                    console.warn('⚠️ [CALENDAR] Erro ao gerar hash público:', hashErr.message);
                }

                console.log(`\n[AUDIT-LLM-BYPASS]\nmessage="${_pciLogText((message||'').replace(/"/g, "'"))}"\nconversationId="${conversationId||''}"\nleadId="${leadId||''}"\ninteligencias=${JSON.stringify(sistemaInteligencias.capturarInteligencias(message||''))}\nbypassLLM=true\nbypassReason="SCHED-PRIORITY"\nresponseLayer="SCHED-PRIORITY"\ngenerateAIResponseExecuted=false\nfinalResponsePreview="${_pciLogText(respostaAgendamentoEarly||'').substring(0, 120).replace(/\n/g, ' ')}"\n[/AUDIT-LLM-BYPASS]\n`);
                return res.json({
                    success: true,
                    response: respostaAgendamentoEarly,
                    calendarHash: calendarHash,
                    inteligenciasDetectadas: {},
                    analiseEmocional: analiseEmocional,
                    journeyStage: 'agendamento',
                    bonuses_detected: processedPageData?.bonuses_detected || [],
                    contatos: processedPageData?.contatos || {},
                    metadata: {
                        hasPageData: !!processedPageData,
                        contentLength: processedPageData?.cleanText?.length || 0,
                        method: 'scheduling-priority',
                        sistema: 'sched-priority-v1'
                    }
                });
            }
        } catch (schedErr) {
            console.warn('⚠️ [SCHED-PRIORITY] Erro na detecção de agendamento (fluxo original continua):', schedErr.message);
            // Não propaga — fluxo original é o fallback seguro
        }
        // ================================================================
        // 🔥 FIX ESTRUTURAL V16.3 — INTERCEPTOR PRÉ-KB
        // Intenção de compra/suporte intercepta ANTES de qualquer outro sistema
        // Memória IS_BUYER persiste entre mensagens via cache por conversationId
        // ================================================================
        try {
            // Estado global (in-memory, leve)
            if (!global._ppBuyerState) global._ppBuyerState = new Map();
            const _iBuyerState = global._ppBuyerState;
            const _iMsg = (message || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
            const _iConvId = conversationId || null;
            const _iCheckoutLink = processedPageData?.checkoutLink || null;
            const _iWhatsApp = processedPageData?.whatsapp || processedPageData?.whatsappLink ||
                (processedPageData?.contatos?.whatsapp && processedPageData.contatos.whatsapp[0]) || null;

            // ═══ SUPORTE HARD OVERRIDE (ANTES DE TUDO) ═══
            // FIX: Distinguir pergunta informativa ("Você é humano?") de solicitação de transferência
            const _isInfoAboutAI = /^(voc[eê]|tu|isso|este|essa|este chat)\s+(e|é|es|seria|parece)\s+(um[a]?\s+)?(humano|ia|rob[oô]|intelig[eê]ncia|m[aá]quina|bot|chatbot|gpt|artificial)/i.test(message) ||
                /^(e|é)\s+(um[a]?\s+)?(humano|ia|rob[oô]|bot|chatbot)/i.test(message) ||
                (/\?\s*$/.test((message||'').trim()) && /(humano|rob[oô]|ia|intelig[eê]ncia artificial|bot|chatbot)/i.test(message) && !/(falar|quero|preciso|chamar|conectar|transferir)/i.test(message));

            const _iSupportKw = ['quero um atendente', 'quero atendente', 'chamar atendente', 'falar com alguem', 'falar com alguém', 'quero falar com humano', 'falar com humano', 'preciso de um humano', 'quero um humano', 'falar com pessoa', 'pessoa real', 'falar com suporte', 'quero suporte', 'contato humano', 'alguem de verdade', 'alguém de verdade', 'transferir para'];
            if (!_isInfoAboutAI && _iSupportKw.some(k => _iMsg.includes(k))) {
                console.log('[PRE-KB] 🚀 SUPPORT INTERCEPT — handoff ativado');
                try { billingManager.trackUsage(apiKey, 'messages'); } catch (_) {}
                const _iSupportResp = _iWhatsApp
                    ? `Perfeito 👍 vou te conectar com um atendente agora.\n\n📞 Fale direto no WhatsApp:\n${_iWhatsApp}\n\nEles vão te ajudar rapidinho 🙌`
                    : `Perfeito 👍 nosso time está pronto para te atender.\n\nDigite sua dúvida aqui mesmo que vou te ajudar! 🙌`;
                console.log(`\n[AUDIT-LLM-BYPASS]\nmessage="${_pciLogText((message||'').replace(/"/g, "'"))}"\nconversationId="${conversationId||''}"\nleadId="${leadId||''}"\ninteligencias=${JSON.stringify(sistemaInteligencias.capturarInteligencias(message||''))}\nbypassLLM=true\nbypassReason="PRE-KB-SUPPORT"\nresponseLayer="PRE-KB-SUPPORT"\ngenerateAIResponseExecuted=false\nfinalResponsePreview="${_pciLogText(_iSupportResp||'').substring(0, 120).replace(/\n/g, ' ')}"\n[/AUDIT-LLM-BYPASS]\n`);
                return res.json({
                    success: true,
                    response: _iSupportResp,
                    inteligenciasDetectadas: {},
                    analiseEmocional: {},
                    journeyStage: 'suporte',
                    bonuses_detected: processedPageData?.bonuses_detected || [],
                    contatos: processedPageData?.contatos || {},
                    metadata: { method: 'support-intercept-v16', sistema: 'pre-kb-v1' }
                });
            }

            // ═══ MEMÓRIA IS_BUYER — Verificar se já é comprador ═══
            let _iIsBuyer = false;
            if (_iConvId && _iBuyerState.has(_iConvId)) {
                const _iBuyerData = _iBuyerState.get(_iConvId);
                // Expira em 15 minutos
                if (Date.now() - _iBuyerData.timestamp < 15 * 60 * 1000) {
                    _iIsBuyer = true;
                    console.log(`[PRE-KB] 🧠 IS_BUYER ativo (conv=${_iConvId.substring(0, 8)}...)`);
                } else {
                    _iBuyerState.delete(_iConvId);
                }
            }

            // ═══ INTENÇÃO DE COMPRA DIRETA — INTERCEPTA ANTES DA KB ═══
            const _iBuyDirect = [
                'quero comprar', 'qro compra', 'me manda o link', 'manda o link',
                'tem link', 'tem o link', 'manda o site', 'bora',
                'onde compra', 'como faco pra comprar', 'como faço pra comprar',
                'como q compra', 'quero comprar de novo', 'como pago', 'aceita pix',
                'tem parcelamento'
            ];
            const _iIsBuyMsg = _iBuyDirect.some(p => _iMsg.includes(p));

            // Marcar como buyer se intenção de compra
            if (_iIsBuyMsg && _iConvId) {
                _iBuyerState.set(_iConvId, { timestamp: Date.now(), firstIntent: _iMsg });
                _iIsBuyer = true;
                console.log(`[PRE-KB] 💰 BUYER MARCADO (conv=${_iConvId.substring(0, 8)}...)`);
            }

            // Se é compra direta → checkout IMEDIATO (bypass KB/IA)
            if (_iIsBuyMsg && _iCheckoutLink) {
                console.log('[PRE-KB] 🔥 BUY INTERCEPT — checkout direto, bypass KB');
                try { billingManager.trackUsage(apiKey, 'messages'); } catch (_) {}
                const _iBuyResp = `Clique abaixo para finalizar sua compra 👇\n\n━━━━━━━━━━━━━━━━━━━\n🚀 FINALIZAR COMPRA\n${_iCheckoutLink}\n━━━━━━━━━━━━━━━━━━━`;
                console.log(`\n[AUDIT-LLM-BYPASS]\nmessage="${_pciLogText((message||'').replace(/"/g, "'"))}"\nconversationId="${conversationId||''}"\nleadId="${leadId||''}"\ninteligencias=${JSON.stringify(sistemaInteligencias.capturarInteligencias(message||''))}\nbypassLLM=true\nbypassReason="PRE-KB-BUY"\nresponseLayer="PRE-KB-BUY"\ngenerateAIResponseExecuted=false\nfinalResponsePreview="${_pciLogText(_iBuyResp||'').substring(0, 120).replace(/\n/g, ' ')}"\n[/AUDIT-LLM-BYPASS]\n`);
                return res.json({
                    success: true,
                    response: _iBuyResp,
                    inteligenciasDetectadas: {},
                    analiseEmocional: {},
                    journeyStage: 'checkout',
                    bonuses_detected: processedPageData?.bonuses_detected || [],
                    contatos: processedPageData?.contatos || {},
                    metadata: { method: 'buy-intercept-v16', sistema: 'pre-kb-v1' }
                });
            }

            // Guardar estado de buyer no req para o pós-processador usar
            req._ppIsBuyer = _iIsBuyer;
            req._ppCheckoutLink = _iCheckoutLink;

            // Limpar estados expirados (a cada 100 requests)
            if (Math.random() < 0.01) {
                const _now = Date.now();
                for (const [k, v] of _iBuyerState.entries()) {
                    if (_now - v.timestamp > 15 * 60 * 1000) _iBuyerState.delete(k);
                }
            }
        } catch (_iErr) {
            console.warn('[PRE-KB] ⚠️ Erro (fallback KB/legado):', _iErr.message);
        }

        let kbDirectAnswer = null;
        try {
            // Usar searchSmart (tokenização por palavras) em vez de search (substring)
            // Busca por: apiKey (identificador do tenant) E robotName/chatbotId
            const kbSearchId = robotName || apiKey;
            if (kbSearchId) {
                const kbResults = knowledgeBaseManager.searchSmart(kbSearchId, message, 3);

                // Fallback: tentar também com apiKey se robotName não teve resultado
                let allResults = kbResults;
                if ((!kbResults || kbResults.length === 0) && robotName && apiKey && robotName !== apiKey) {
                    const kbResultsFallback = knowledgeBaseManager.searchSmart(apiKey, message, 3);
                    allResults = kbResultsFallback;
                }

                if (allResults && allResults.length > 0) {
                    const bestMatch = allResults[0];
                    // Score >= 3 = match forte → resposta direta da FAQ
                    if (bestMatch.type === 'faq' && bestMatch.score >= 3) {
                        kbDirectAnswer = bestMatch.data.answer;
                        console.log(`📚 [KB-FIRST] FAQ DIRETA (score=${bestMatch.score}): "${_pciLogText(bestMatch.data.question).substring(0, 60)}"`);
                    }
                    // Score >= 2 = match médio → será injetado como contexto para IA
                    else if (bestMatch.score >= 2) {
                        console.log(`📚 [KB-FIRST] FAQ como CONTEXTO (score=${bestMatch.score}): "${_pciLogText(bestMatch.data?.question || bestMatch.data?.title || '').substring(0, 60)}"`);
                    }
                }
            }
        } catch (kbFirstErr) {
            console.warn('⚠️ [KB-FIRST] Erro na busca inteligente (fluxo original continua):', kbFirstErr.message);
            // Não propaga erro — fluxo original é o fallback seguro
        }

        // 📚 [KB-FIRST] Se encontrou FAQ com resposta direta → retorna sem chamar nenhum outro sistema
        if (kbDirectAnswer) {
            // Atualizar lead se existir (manter tracking)
            let effectiveLeadId = leadId;
            if (!effectiveLeadId && conversationId) {
                try {
                    const leadByConversation = leadSystem.findLeadByConversationId(conversationId);
                    if (leadByConversation) effectiveLeadId = leadByConversation.id;
                } catch (_) {}
            }
            if (effectiveLeadId) {
                try {
                    leadSystem.updateLeadConversation(effectiveLeadId, message, true);
                    leadSystem.updateLeadConversation(effectiveLeadId, kbDirectAnswer, false);
                } catch (_) {}
            }

            // Billing tracking
            try { billingManager.trackUsage(apiKey, 'messages'); } catch (_) {}

            console.log(`📚 [KB-FIRST] Resposta via FAQ direta — bypass total de agendamento/inteligências/IA`);
            console.log(`\n[AUDIT-LLM-BYPASS]\nmessage="${_pciLogText((message||'').replace(/"/g, "'"))}"\nconversationId="${conversationId||''}"\nleadId="${leadId||''}"\ninteligencias=${JSON.stringify(sistemaInteligencias.capturarInteligencias(message||''))}\nbypassLLM=true\nbypassReason="KB-FIRST"\nresponseLayer="KB-FIRST"\ngenerateAIResponseExecuted=false\nfinalResponsePreview="${_pciLogText(kbDirectAnswer||'').substring(0, 120).replace(/\n/g, ' ')}"\n[/AUDIT-LLM-BYPASS]\n`);
            return res.json({
                success: true,
                response: kbDirectAnswer,
                inteligenciasDetectadas: {},
                analiseEmocional: analiseEmocional,
                journeyStage: 'descoberta',
                bonuses_detected: processedPageData?.bonuses_detected || [],
                contatos: processedPageData?.contatos || {},
                metadata: {
                    hasPageData: !!processedPageData,
                    contentLength: processedPageData?.cleanText?.length || 0,
                    method: 'kb-direct-smart',
                    sistema: 'kb-first-v1'
                }
            });
        }

        // ================================================================
        // FLUXO ORIGINAL (inalterado) — executado quando KB não tem match
        // ================================================================

        // 🎯 CAPTURA DE INTENÇÕES DO CLIENTE
        let inteligencias = sistemaInteligencias.capturarInteligencias(message);

        // 🎯 ANÁLISE DE JORNADA
        const journeyStage = journeyAnalyzer.analyzeJourneyStage(message);

        // 🎯 SELEÇÃO DE PERSONALIDADE ADAPTATIVA
        const personalidade = superInteligencia.selecionarPersonalidade(
            analiseEmocional.emocao,
            analiseEmocional.intensidade,
            journeyStage
        );

        // 🎯 ATUALIZAR CONVERSA DO LEAD SE EXISTIR
        // Buscar lead por leadId ou conversationId
        let effectiveLeadId = leadId;
        if (!effectiveLeadId && conversationId) {
            const leadByConversation = leadSystem.findLeadByConversationId(conversationId);
            if (leadByConversation) {
                effectiveLeadId = leadByConversation.id;
            }
        }
        if (effectiveLeadId) {
            leadSystem.updateLeadConversation(effectiveLeadId, message, true);
            leadSystem.updateLeadJourneyStage(effectiveLeadId, journeyStage);
        }

        let finalResponse = "";

        // 📅 [SCHED-PRIORITY-001] detectarAgendamento agora roda ANTES do KB-FIRST (linhas 5217-5267)
        // Se chegou aqui, significa que NÃO é agendamento. Prosseguir com inteligências.

        // 👋 DESPEDIDA: Se sair=true (e nenhuma outra intenção forte), gerar goodbye
        if (inteligencias.sair && !inteligencias.intencao_compra && !inteligencias.contatoDireto) {
            finalResponse = "Foi um prazer conversar com você! 😊 Se precisar de algo mais, estarei por aqui. Até logo! 👋";
            console.log(`👋 [GOODBYE] Despedida detectada para: "${_pciLogText(message).substring(0, 40)}"`);
        } else {
            // ================================================================
            // 🔬 [V20] CAMADA 5 REBAIXADA: OBSERVADORA (não mais interceptadora)
            // As flags continuam sendo detectadas e logadas como sinais.
            // A LLM SEMPRE responde. Nenhum bypass hardcoded.
            // PRE-KB BUY e PRE-KB SUPPORT continuam ativos ACIMA deste bloco.
            // ================================================================
            let _v20_wouldBypass = false;
            let _v20_legacyReason = 'NONE';
            if (Object.entries(inteligencias).some(([k, v]) => v === true && k !== 'intencao_compra' && k !== 'sair')) {
                _v20_wouldBypass = true;
                const _v20_trig = Object.entries(inteligencias).find(([k, v]) => v === true && k !== 'intencao_compra' && k !== 'sair');
                _v20_legacyReason = _v20_trig ? _v20_trig[0] : 'UNKNOWN';
                console.log(`🔬 [V20-OBSERVER] Camada 5 detectou flags mas NÃO interceptou. wouldBypassLegacy=true legacyReason="${_v20_legacyReason}" flags=${JSON.stringify(inteligencias)}`);
            }

            // 🎯 LLM SEMPRE RESPONDE (generateAIResponse)
            // 🎯 FEATURE_CLEAN_CHAT_V2: Passar robotName como chatbotId para busca de FAQs
            // WA-CHANNEL-002: Injetar conversationId no pageData para buildIdentityKey
            try {
                if (conversationId && processedPageData && !processedPageData.conversationId) {
                    processedPageData.conversationId = conversationId;
                }
            } catch (_bikInjectErr) { /* silencioso */ }
            const respostaIA = await generateAIResponse(enrichedMessage || message, processedPageData || {}, [], instructions, effectiveLeadId || leadId, apiKey, robotName || null, tenantId, identityKey);

            // 🎯 FEATURE_CLEAN_CHAT_V2: Pular pós-processamento emocional quando flag ativa
            if (process.env.FEATURE_CLEAN_CHAT_V2 === 'true' || (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_CLEAN_CHAT_V2'))) {
                finalResponse = respostaIA;
                console.log(`🧹 [CLEAN_CHAT_V2] Resposta IA sem pós-processamento emocional`);
            } else {
                // Aplicar melhorias emocionais na resposta (comportamento original)
                if (analiseEmocional.emocao === "negativo" && analiseEmocional.intensidade >= 2) {
                    finalResponse = `🤗 **Entendo que isso é importante para você.** ` + respostaIA;
                } else if (analiseEmocional.urgencia) {
                    finalResponse = `🚨 **Priorizando sua solicitação!** ` + respostaIA;
                } else {
                    finalResponse = respostaIA;
                }
                console.log(`🤖 Resposta IA com melhorias emocionais`);
            }
        }

        // 🎯 ATUALIZAR RESPOSTA NO LEAD SE EXISTIR
        if (effectiveLeadId) {
            leadSystem.updateLeadConversation(effectiveLeadId, finalResponse, false);
        }
        // MISSAO 42 FIX: registrar resposta mesmo sem leadId (persistencia minima)
        if (!effectiveLeadId && commercialEvents) {
            try { commercialEvents.record({ api_key: apiKey, conversation_id: conversationId, lead_id: null, event_type: 'response_generated', event_source: 'widget', metadata: { response_preview: (finalResponse||'').substring(0, 200) } }); } catch(_) {}
        }

        // ═══ V14.1: SALVAR NO HISTÓRICO (para endpoint process-chat-inteligente / pipeline legado) ═══
        try {
            const _v14PciEnabled = _v14ContextLayer &&
                (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V14_CONTEXT_LAYER'));
            // [FASE 2C.2B-3] Usar identidade canônica única já construída
            const _v14PciIdentityKey = identityKey;
            if (_v14PciEnabled && _v14PciIdentityKey) {
                const _v14PciHist = _v14ContextLayer.getHistory(_v14PciIdentityKey);
                const _v14PciLast = _v14PciHist.length > 0 ? _v14PciHist[_v14PciHist.length - 1] : null;
                if (!_v14PciLast || _v14PciLast.content !== message.substring(0, 500)) {
                    _v14ContextLayer.addMessage(_v14PciIdentityKey, 'user', message);
                    _v14ContextLayer.addMessage(_v14PciIdentityKey, 'assistant', finalResponse);
                    _v14ContextLayer.saveProductInfo(_v14PciIdentityKey, processedPageData);
                    console.log(`🔑 [WA-CHANNEL-002] chat-inteligente write | key=${_v14PciIdentityKey.substring(0, 25)}`);
                }
            }
        } catch (_v14PciErr) {
            // Silencioso
        }

        // 💳 Billing: registrar uso de mensagem
        billingManager.trackUsage(apiKey, 'messages');

        // SAFE PATCH - CALENDAR-006: Incluir calendarHash quando resposta contém [CALENDAR_WIDGET]
        // Problema: Apenas o SCHED-PRIORITY path retornava calendarHash. Se o fluxo principal
        // gerar [CALENDAR_WIDGET] via inteligências/IA, o widget não recebia o hash e
        // mostrava texto bruto em vez do calendário interativo.
        let mainFlowCalendarHash = null;
        try {
            if (finalResponse && finalResponse.indexOf('[CALENDAR_WIDGET]') !== -1 && schedulingManager) {
                mainFlowCalendarHash = schedulingManager.generatePublicHash(apiKey);
                console.log('📅 [CALENDAR-006] calendarHash injetado no fluxo principal:', mainFlowCalendarHash ? 'OK' : 'null');
            }
        } catch (hashErr) {
            console.warn('⚠️ [CALENDAR-006] Erro ao gerar calendarHash (não bloqueia resposta):', hashErr.message);
        }

        // 🧠 V2.0 AUTO-LEARNING: Otimizar resposta com dados aprendidos (ADITIVO, fire-and-forget)
        // Se auto-learning não está disponível ou falha, finalResponse fica inalterada
        try {
            if (autoLearning && (process.env.FEATURE_AUTO_LEARNING === 'true' ||
                (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_AUTO_LEARNING')))) {
                // 1) Otimizar resposta com dados aprendidos (retorna original se sem dados)
                const optimized = autoLearning.optimizeResponse(
                    finalResponse,
                    inteligencias?.intencao_compra ? 'purchase' : (inteligencias?.preco ? 'pricing' : 'general'),
                    analiseEmocional?.emocao || 'neutro',
                    journeyStage || 'descoberta'
                );
                if (optimized && typeof optimized === 'string' && optimized.length > 0) {
                    finalResponse = optimized;
                    console.log('🧠 [AUTO-LEARNING] Resposta otimizada com dados aprendidos');
                }

                // 2) Registrar interação (fire-and-forget, NUNCA bloqueia)
                setImmediate(() => {
                    try {
                        autoLearning.recordInteraction({
                            conversationId: conversationId || 'unknown',
                            userMessage: message,
                            aiResponse: finalResponse,
                            detectedIntent: inteligencias?.intencao_compra ? 'purchase' : 'general',
                            journeyStage: journeyStage || 'descoberta',
                            emotionalState: analiseEmocional?.emocao || 'neutro',
                            apiKey: apiKey,
                            robotName: robotName || null
                        });
                    } catch (recErr) {
                        console.warn('⚠️ [AUTO-LEARNING] Erro ao registrar (não crítico):', recErr.message);
                    }
                });
            }
        } catch (alErr) {
            console.warn('⚠️ [AUTO-LEARNING] Erro na otimização (resposta original mantida):', alErr.message);
            // Fallback: finalResponse fica inalterada, zero impacto
        }

        // 🔥 [CONVERSION-LAYER] Pipeline de Otimização — SOMENTE modo auto + feature flags
        // V10: Coletar dados de CTA e Closing para o Orchestrator
        let _intCtaData = null;
        let _intClosingData = null;
        // ═══ FIX-01 [V21.1-HARDENING] — Intent no escopo correto para V21 CTA Priority ═══
        // Problema: _intIntent era declarada com const em 3 blocos locais e usada fora no V21.
        // Solução: _v21ResolvedIntent recebe a intenção de cada fonte, protegida por feature flag.
        let _v21ResolvedIntent = 'info';
        let _v21IntentOrigin = 'default';
        const _v21IntentFixEnabled = (process.env.FEATURE_V21_INTENT_SCOPE_FIX !== 'false');
        // ═══ FIX-02 [TAXONOMY-NORM] — Normaliza intents Sales (PT) → V17 (EN) na fronteira ═══
        // Resolve DA-004: impede vazamento de 'curioso'/'duvida' etc no domínio V17.
        // Aplica-se SOMENTE a _v21ResolvedIntent. Não altera _intIntent local (Sales pipeline intacto).
        const _taxonomyNormEnabled = (process.env.FEATURE_TAXONOMY_NORMALIZATION !== 'false');
        const SALES_TO_V17_INTENT_MAP = {
            'comprar': 'buy',
            'objecao': 'objection',
            'sair': 'exit',
            'curioso': 'interest',
            'duvida': 'explain'
        };
        const _intAiResponseOriginal = finalResponse; // Guardar resposta IA original pré-camadas
        try {
            const _intSalesMode = (processedPageData && processedPageData.salesMode) ||
                req.body?.salesMode || req.body?.sales_mode || process.env.SALES_LAYER_MODE || 'auto';

            if (_intSalesMode === 'auto') {

                // Extrair intent/action do contexto do endpoint inteligente
                const _intIntent = inteligencias?.intencao_compra ? 'comprar' :
                    (inteligencias?.objecao ? 'objecao' :
                    (inteligencias?.sair ? 'sair' :
                    (inteligencias?.curioso ? 'curioso' : '')));
                // FIX-01: Propagar intent ao escopo externo (fonte 1/3: inteligências)
                // FIX-02: Normalizar PT→EN antes de propagar ao domínio V17
                if (_v21IntentFixEnabled && typeof _intIntent === 'string' && _intIntent.trim()) {
                    _v21ResolvedIntent = (_taxonomyNormEnabled && SALES_TO_V17_INTENT_MAP[_intIntent])
                        ? SALES_TO_V17_INTENT_MAP[_intIntent]
                        : _intIntent;
                    _v21IntentOrigin = 'inteligencias';
                }

                // 1. CTA Engine — selecionar CTA contextual
                if (FEATURE_SMART_CTA && _ctaEngine) {
                    try {
                        const _ctaResult = _ctaEngine.getCTA({
                            intent: _intIntent,
                            action: '',
                            context: processedPageData || {},
                            conversationId: conversationId || null
                        });
                        if (_ctaResult) {
                            _intCtaData = _ctaResult; // Guardar para Orchestrator
                            // V10: Se Orchestrator ativo, NÃO aplicar CTA inline (Orchestrator decide)
                            const _v10OrchCTAInt = orchestrator && featureFlags && featureFlags.isEnabled('FEATURE_ORCHESTRATOR_V10');
                            if (!_v10OrchCTAInt) {
                                finalResponse = _ctaEngine.applyCTA(finalResponse, _ctaResult) || finalResponse;
                            }
                            console.log(`[CTA_ENGINE@inteligente] Coletado: type=${_ctaResult.type} applied=${!_v10OrchCTAInt}`);
                        }
                    } catch (_ctaErr) {
                        console.warn('[CTA_ENGINE] Erro (fallback):', _ctaErr.message);
                    }
                }

                // 2. Conversion Optimizer — otimizar estrutura da resposta
                if (FEATURE_CONVERSION_OPTIMIZER && _conversionOptimizer) {
                    try {
                        const _preOptimized = finalResponse;
                        const _optimized = _conversionOptimizer.optimizeByPerformance({
                            response: finalResponse,
                            intent: _intIntent,
                            historicalData: {}
                        });
                        finalResponse = _optimized || finalResponse;
                        if (_optimized && _optimized !== _preOptimized) {
                            console.log('[CONVERSION_OPTIMIZER] Resposta otimizada');
                        }
                    } catch (_optErr) {
                        console.warn('[CONVERSION_OPTIMIZER] Erro (fallback):', _optErr.message);
                    }
                }

                // 3. Closing Scripts — frases de fechamento naturais
                if (FEATURE_CLOSING_SCRIPTS && _closingScripts) {
                    try {
                        const _preClosed = finalResponse;
                        const _closed = _closingScripts.applyClosingLayer({
                            response: finalResponse,
                            intent: _intIntent,
                            action: '',
                            conversationId: conversationId || null
                        });
                        if (_closed && _closed !== _preClosed) {
                            // V10 FIX: Guardar APENAS o fragmento de closing (não a resposta inteira)
                            // _closed contém "resposta + closing", precisamos só do "closing"
                            const _closingFragmentInt = _closed.startsWith(_preClosed)
                                ? _closed.substring(_preClosed.length).trim()
                                : _closed; // fallback: se não conseguir extrair, usa tudo
                            _intClosingData = _closingFragmentInt ? { text: _closingFragmentInt } : null;
                        }
                        // V10: Se Orchestrator ativo, NÃO aplicar Closing inline (Orchestrator decide)
                        const _v10OrchClsInt = orchestrator && featureFlags && featureFlags.isEnabled('FEATURE_ORCHESTRATOR_V10');
                        if (!_v10OrchClsInt) {
                            finalResponse = _closed || finalResponse;
                        }
                        if (_closed && _closed !== _preClosed) {
                            console.log(`[CLOSING@inteligente] Coletado: applied=${!_v10OrchClsInt}`);
                        }
                    } catch (_clsErr) {
                        console.warn('[CLOSING] Erro (fallback):', _clsErr.message);
                    }
                }

                // 4. Anti-Dropoff — retenção leve (SEMPRE ÚLTIMO)
                if (FEATURE_ANTI_DROPOFF && _antiDropoff) {
                    try {
                        const _retained = _antiDropoff.applyAntiDropoff(finalResponse, message, conversationId || null);
                        finalResponse = _retained || finalResponse;
                    } catch (_adErr) {
                        console.warn('[ANTI_DROPOFF] Erro (fallback):', _adErr.message);
                    }
                }

            }
        } catch (_colErr) {
            console.warn('⚠️ [CONVERSION-LAYER] Erro geral (resposta original mantida):', _colErr.message);
        }

        // 🧠 [DECISION-CORE-V9] — Orquestração Determinística Final
        // V10: Quando Orchestrator ativo, Decision Core Safe NÃO aplica override inline
        //      (Orchestrator já gerencia buy/post_sale). Apenas extrai _intDecision.
        let _intDecision = null;
        try {
            const _intSalesModeDC = (processedPageData && processedPageData.salesMode) ||
                          req.body?.salesMode || req.body?.sales_mode ||
                          process.env.SALES_LAYER_MODE || 'auto';

            // Extrair decision para uso pelo Orchestrator (SEMPRE)
            if (typeof buildDecision === 'function') {
                _intDecision = buildDecision(message);
            }

            // V10: Se Orchestrator ativo, pular applyDecisionCoreSafe (Orchestrator decide)
            const _dcOrchActive = orchestrator && featureFlags && featureFlags.isEnabled('FEATURE_ORCHESTRATOR_V10');
            if (!_dcOrchActive) {
                const decisionResult = applyDecisionCoreSafe({
                    message: message,
                    response: finalResponse,
                    context: processedPageData,
                    tenantConfig: req.cliente,
                    salesMode: _intSalesModeDC
                });

                if (decisionResult.overridden) {
                    finalResponse = decisionResult.text;
                    console.log(`🛡️ [DECISION_CORE] Resposta reforçada com decisão determinística.`);
                }
            } else {
                console.log(`🧠 [DECISION_CORE@inteligente] ⏭️ Bypass applyDecisionCoreSafe — Orchestrator V10 ativo (intent=${_intDecision?.intent || 'N/A'})`);
            }
        } catch (decErr) {
            console.error('⚠️ [DECISION_CORE_FAILSAFE] Erro na aplicação:', decErr.message);
        }

        // 🧠 [V10 ORCHESTRATOR] — Decisão Final Unificada
        try {
            // 🔥 V18.2: Se __forceCTA ativo, bypass Orchestrator (ele mata o CTA)
            if (__forceCTA) {
                console.log('[V18.2-CTA] ⏭️ Orchestrator V10 BYPASSED (forceCTA ativo)');
            } else if (orchestrator && featureFlags && featureFlags.isEnabled('FEATURE_ORCHESTRATOR_V10')) {
                const _intSalesModeOrch = (processedPageData && processedPageData.salesMode) ||
                          req.body?.salesMode || req.body?.sales_mode ||
                          process.env.SALES_LAYER_MODE || 'auto';

                // V10: Usar resposta IA original (antes das camadas) + dados reais de CTA/Closing
                const orchResult = orchestrator.apply({
                    response: _intAiResponseOriginal || finalResponse,  // resposta IA ORIGINAL (pré-camadas)
                    context: processedPageData || {},
                    decision: _intDecision,
                    ctaData: _intCtaData,      // V10: dados reais de CTA (não mais null)
                    closingData: _intClosingData, // V10: dados reais de Closing (não mais null)
                    mode: _intSalesModeOrch
                });

                if (orchResult && orchResult.orchestrated) {
                    finalResponse = orchResult.text;
                    console.log(`🧠 [ORCHESTRATOR_V10@inteligente] Aplicado: reason=${orchResult.reason}`);
                }
            }
        } catch (_orchErr) {
            console.error('⚠️ [ORCHESTRATOR_V10@inteligente] Erro (resposta mantida):', _orchErr.message);
            // Fallback: finalResponse fica inalterada
        }

        // ================================================================
        // 🔥 V18.3 - CTA INJECTION (PÓS-ORCHESTRATOR)
        // Se forceCTA ativo e link não presente → injeta
        // ⚡ BYPASS quando V19 ativo (V19 controla CTA via applyDecision)
        // ================================================================
        try {
            if (!__v19Active) {
                const _v183checkoutLink = processedPageData?.checkoutLink || null;
                // 🔒 [V13.4] CTA Authority já decidiu → usar decisão da autoridade
                if (_v134CtaInteligente && _v134CtaInteligente.cta && _v134CtaInteligente.valid && _v183checkoutLink) {
                    if (!finalResponse.includes(_v183checkoutLink)) {
                        console.log('[V18.3-CTA] ✅ Injetando CTA da autoridade na resposta');
                        finalResponse += `\n\n👉 Finalize sua compra aqui:\n${_v183checkoutLink}`;
                    } else {
                        console.log('[V18.3-CTA] ⏭️ Link da autoridade já presente na resposta');
                    }
                } else if (__forceCTA && _v183checkoutLink && !finalResponse.includes(_v183checkoutLink)) {
                    console.log('[V18.3-CTA] ✅ Injetando CTA direto na resposta');
                    finalResponse += `\n\n👉 Finalize sua compra aqui:\n${_v183checkoutLink}`;
                } else if (__forceCTA && _v183checkoutLink) {
                    console.log('[V18.3-CTA] ⏭️ Link já presente na resposta');
                }
            } else {
                console.log('[V18.3] ⏭️ BYPASS (V19 ativo)');
            }
        } catch (_v183err) {
            console.warn('[V18.3-CTA] erro:', _v183err.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🔥 [V11] ACTION RESOLVER + STATE UPDATE (process-chat-inteligente)
        // Injeção forçada do link correto + atualização de estado
        // Protegido por FEATURE_V11_ENGINE + try/catch
        // ═══════════════════════════════════════════════════════════════════
        try {
            const _v11ActiveInt = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V11_ENGINE');
            if (_v11ActiveInt) {
                const _v11IntIntent = _intDecision?.intent || 'neutral';

                // Action Resolver — injeção forçada pós-IA
                if (_v11ResolveAction && _v11BuildLinksMap) {
                    const _v11IntLinks = _v11BuildLinksMap(processedPageData || {});
                    const _v11IntActionLink = _v11ResolveAction(_v11IntIntent, _v11IntLinks);

                    if (_v11IntActionLink && _v11IntIntent === 'buy' && !finalResponse.includes(_v11IntActionLink)) {
                        finalResponse = `${finalResponse}\n\n👉 Finalizar agora: ${_v11IntActionLink}`;
                        console.log(`[V11] 🔥 Action Resolver (inteligente): checkout forçado (intent=buy)`);
                    }
                }

                // State Update — memória conversacional
                if (_v11ConversationState && identityKey) {
                    _v11ConversationState.updateState(identityKey, _v11IntIntent, message);
                }
            }
        } catch (_v11IntActErr) {
            console.warn('[V11] ⚠️ Action Resolver / State (inteligente) erro (sem impacto):', _v11IntActErr.message);
        }

        // 🧠 [V9.5] CHECKOUT AUTHORITY — HARD OVERRIDE FINAL (process-chat-inteligente)
        // V10: Quando Orchestrator ativo, Checkout Authority é bypass (Orchestrator já gerencia links)
        try {
            const _v95OrchActiveInt = orchestrator && featureFlags && featureFlags.isEnabled('FEATURE_ORCHESTRATOR_V10');
            const _v95SalesMode = (processedPageData && processedPageData.salesMode) ||
                req.body?.salesMode || req.body?.sales_mode ||
                process.env.SALES_LAYER_MODE || 'auto';

            if (!_v95OrchActiveInt && _v95SalesMode === 'auto' && featureFlags && featureFlags.isEnabled('FEATURE_CHECKOUT_AUTHORITY')) {

                const _v95Msg = (message || '').toLowerCase();
                const _v95BuyIntent = /(comprar|compr[ae]r|quero comprar|quero comp|pagar|checkout|finalizar|adquirir|assinar|garantir|onde compro|como compro|link de compra|quero esse|quero o produto|me manda o link|quero adquirir|quanto custa|qual o pre[cç]o|como fa[cç]o pra comprar|quero pagar|bora fechar|fechar negocio|vou levar|quero contratar)/i.test(_v95Msg);

                if (_v95BuyIntent) {

                    let _v95CheckoutUrl = processedPageData?.checkoutLink;

                    // fallback: resolver novamente via link-resolver
                    if (!_v95CheckoutUrl) {
                        try {
                            _v95CheckoutUrl = resolveCheckoutLink({ context: processedPageData, tenantConfig: req.cliente });
                        } catch (_) {}
                    }

                    if (_v95CheckoutUrl && !finalResponse.includes(_v95CheckoutUrl)) {
                        console.log('[CHECKOUT_AUTHORITY@inteligente] 🔥 FORÇANDO CHECKOUT:', _pciLogUrl(_v95CheckoutUrl, 'N/A'));
                        finalResponse = `${finalResponse}\n\n👉 Para finalizar sua compra com segurança, use este link oficial:\n${_v95CheckoutUrl}`.trim();
                    }

                    // 🔥 [V9.6] FAILSAFE ABSOLUTO (com fallback para URL original)
                    if (!processedPageData?.blocked && !processedPageData?.aborted && !finalResponse.includes('http')) {
                        const _v95Fallback = processedPageData?._originalUrl || processedPageData?.url || '';
                        if (_v95Fallback && validatePublicHttpUrlSyntax(String(_v95Fallback)).valid) {
                            finalResponse += `\n\n👉 Para comprar agora, acesse o link oficial:\n${_v95Fallback}`;
                        }
                    }
                }
            } else if (_v95OrchActiveInt) {
                console.log('[CHECKOUT_AUTHORITY@inteligente] ⏭️ Bypass — Orchestrator V10 ativo');
            }
        } catch (_v95Err) {
            console.warn('[CHECKOUT_AUTHORITY@inteligente] fallback seguro:', _v95Err.message);
        }

        // 🧹 [V9.6 + V10] LIMPEZA FINAL DE SPAM EXPANDIDA (process-chat-inteligente)
        // Inclui frases proibidas pela V10 Behavior Layer
        try {
            finalResponse = finalResponse
                .replace(/Isso aqui é só a superfície[^\n]*/gi, '')
                .replace(/O mais interessante ainda não apareceu[^\n]*/gi, '')
                .replace(/Quer ver\??/gi, '')
                .replace(/Posso te mostrar rapidamente como isso funciona[^\n]*/gi, '')
                .replace(/Tem um detalhe que normalmente surpreende[^\n]*/gi, '')
                .replace(/Quer que eu te mostre o que mais chama aten[\u00e7c][a\u00e3]o[^\n]*/gi, '')
                .replace(/Tem bastante coisa legal aqui[^\n]*/gi, '')
                .replace(/Quer saber mais sobre isso\??/gi, '')
                .replace(/Quer que eu te mostre[^\n]*/gi, '')
                .replace(/Posso te explicar melhor[^\n]*/gi, '')
                .replace(/Faz sentido pra voc[e\u00ea]\??[^\n]*/gi, '')
                .replace(/\n{3,}/g, '\n\n')
                .trim();
        } catch (_) {}

        // 🔒 [V10.1] CHECKOUT BLOCKER — Remove checkout link quando intent ≠ buy (inteligente)
        try {
            if (orchestrator && featureFlags && featureFlags.isEnabled('FEATURE_ORCHESTRATOR_V10')) {
                const { detectIntent: _intDetectIntent, shouldBlockCheckout: _intShouldBlock } = require('./lib/decision-core');
                const _intIntent = _intDetectIntent(message);
                // FIX-01: Propagar intent ao escopo externo (fonte 2/3: decision-core)
                if (_v21IntentFixEnabled && typeof _intIntent === 'string' && _intIntent.trim()) {
                    _v21ResolvedIntent = _intIntent;
                    _v21IntentOrigin = 'decision-core';
                }

                if (_intShouldBlock(_intIntent)) {
                    const _intCheckoutUrl = processedPageData?.checkoutLink || processedPageData?.checkoutUrl || '';
                    if (_intCheckoutUrl && finalResponse.includes(_intCheckoutUrl)) {
                        finalResponse = finalResponse
                            .replace(new RegExp('\\n*.*' + _intCheckoutUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '.*', 'g'), '')
                            .replace(/\n*👉[^\n]*finalizar[^\n]*/gi, '')
                            .replace(/\n*👉[^\n]*compra[^\n]*/gi, '')
                            .replace(/\n*👉[^\n]*garantir[^\n]*/gi, '')
                            .replace(/\n*Para comprar[^\n]*/gi, '')
                            .replace(/\n*Para adquirir[^\n]*/gi, '')
                            .replace(/\n{3,}/g, '\n\n')
                            .trim();
                        console.log(`[V10.1] 🔒 Checkout BLOQUEADO na resposta inteligente (intent="${_intIntent}")`);
                    }
                }
            }
        } catch (_v101IntErr) {
            console.warn('[V10.1] ⚠️ Checkout blocker inteligente erro (resposta mantida):', _v101IntErr.message);
        }

        // 🔒 [V11.3.3] FASE 2 BLINDADA — ORQUESTRAÇÃO FINAL DE VENDAS (process-chat-inteligente)
        // Espelhamento da blindagem do chat-universal para garantir checkout em AMBOS endpoints
        // Protegido por try/catch — zero impacto se falhar
        try {
            const _blindIntBuyIntent = detectBuyIntent(message);
            const _blindIntCheckout = processedPageData?.checkoutLink;
            const _blindIntHasCheckout = !!_blindIntCheckout;
            const _blindIntForce = _blindIntHasCheckout && _blindIntBuyIntent;

            console.log(`[V11.3-SALES@inteligente] intent=${_blindIntBuyIntent} | hasCheckout=${_blindIntHasCheckout} | forced=${_blindIntForce} | tenant=${_pciTenantRef}`);

            // Aviso de funil
            if (_blindIntBuyIntent && !_blindIntHasCheckout) {
                console.warn(`[V11.3-CRITICAL@inteligente] ⚠️ Intent detected but NO checkout available | tenant=${_pciTenantRef}`);
            }

            // 1. Override Absoluto (Force)
            if (_blindIntForce && _blindIntCheckout) {
                if (!hasValidCheckout(finalResponse, _blindIntCheckout)) {
                    console.log(`[V11.3-SALES@inteligente] 🔥 OVERRIDE ATIVO: Forçando link | tenant=${_pciTenantRef}`);
                    finalResponse += `\n\n━━━━━━━━━━━━━━━━━━━\n🚀 FINALIZAR COMPRA\n${_blindIntCheckout}\n━━━━━━━━━━━━━━━━━━━`;
                }
            }

            // 2. Proteção Anti-Sumiço
            if (_blindIntHasCheckout && !hasAnyUrl(finalResponse) && _blindIntBuyIntent) {
                console.warn(`[V11.3-SALES-GUARD@inteligente] 🛡️ Anti-Sumiço ativado | tenant=${_pciTenantRef}`);
                finalResponse += `\n\n👉 Acesse aqui para continuar:\n${_blindIntCheckout}`;
            }
        } catch (_blindIntErr) {
            console.warn('[V11.3-SALES-GUARD@inteligente] ⚠️ Erro na blindagem (resposta mantida):', _blindIntErr.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🔒 [V12.0] CAMADA 1 — SAFE CHECKOUT RESOLVER (inteligente)
        // Validação de domínio e anti-cross-tenant ANTES do envio final
        // Protegido por FEATURE_V12_SAFE_CHECKOUT + try/catch
        // ═══════════════════════════════════════════════════════════════════
        try {
            const _v12SafeEnabledInt = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V12_SAFE_CHECKOUT');
            if (_v12SafeEnabledInt && _v12ValidateCheckout && processedPageData?.checkoutLink) {
                const _v12ValidationInt = _v12ValidateCheckout(apiKey, processedPageData.checkoutLink);
                if (!_v12ValidationInt.valid) {
                    console.warn(`[V12-SAFE@inteligente] ⛔ Checkout BLOQUEADO: reason=${_v12ValidationInt.reason} | tenant=${_pciTenantRef}`);
                    if (finalResponse.includes(processedPageData.checkoutLink)) {
                        finalResponse = finalResponse
                            .replace(new RegExp(processedPageData.checkoutLink.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), '[link removido por segurança]')
                            .replace(/\n*━[━]+\n[^\n]*FINALIZAR COMPRA[^\n]*\n\[link removido[^\n]*\n━[━]+/gi, '')
                            .replace(/\n{3,}/g, '\n\n')
                            .trim();
                    }
                } else {
                    console.log(`[V12-SAFE@inteligente] ✅ Checkout válido: tenant=${_pciTenantRef}`);
                }
            }
        } catch (_v12SafeIntErr) {
            console.warn('[V12-SAFE@inteligente] ⚠️ Erro (resposta mantida):', _v12SafeIntErr.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🔥 [V12.0] CAMADA 2 — FORCE CHECKOUT LAYER (inteligente)
        // Backend soberano: garante checkout quando IA detecta intenção de compra
        // Protegido por FEATURE_V12_FORCE_CHECKOUT + try/catch
        // ═══════════════════════════════════════════════════════════════════
        try {
            const _v12ForceEnabledInt = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V12_FORCE_CHECKOUT');
            const _v12SalesModeInt = (processedPageData && processedPageData.salesMode) ||
                req.body?.salesMode || req.body?.sales_mode ||
                process.env.SALES_LAYER_MODE || 'auto';

            if (_v12ForceEnabledInt && _v12ForceCheckoutPipeline && _v12SalesModeInt === 'auto') {
                const _v12ResultInt = _v12ForceCheckoutPipeline({
                    response: finalResponse,
                    message: message,
                    checkoutLink: processedPageData?.checkoutLink || null,
                    mode: _v12SalesModeInt
                });

                if (_v12ResultInt && _v12ResultInt.forced) {
                    finalResponse = _v12ResultInt.text;
                    console.log(`[V12-FORCE@inteligente] 🔥 Aplicado: reason=${_v12ResultInt.reason} | tenant=${_pciTenantRef}`);
                }
            }
        } catch (_v12ForceIntErr) {
            console.warn('[V12-FORCE@inteligente] ⚠️ Erro (resposta mantida):', _v12ForceIntErr.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🧠 [V12.1] SELF-HEALING ENGINE (inteligente)
        // Detecta e corrige falhas automaticamente
        // Protegido por FEATURE_V12_SELF_HEALING + try/catch
        // ═══════════════════════════════════════════════════════════════════
        try {
            const _v12HealEnabledInt = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V12_SELF_HEALING');
            const _v12HealModeInt = (processedPageData && processedPageData.salesMode) || 'auto';

            if (_v12HealEnabledInt && _v12ApplyHealing && _v12HealModeInt === 'auto') {
                const _v12HealResultInt = _v12ApplyHealing({
                    response: finalResponse,
                    checkoutLink: processedPageData?.checkoutLink || null,
                    intent: _intDecision?.intent || 'neutral',
                    message: message,
                    apiKey: apiKey,
                    mode: _v12HealModeInt
                });

                if (_v12HealResultInt && _v12HealResultInt.healed) {
                    finalResponse = _v12HealResultInt.text;
                    console.log(`[V12-HEAL@inteligente] 🧠 Auto-correção: type=${_v12HealResultInt.failureType} | tenant=${_pciTenantRef}`);
                    if (_v12SaveFailure) {
                        _v12SaveFailure(apiKey, _v12HealResultInt.failureType, { intent: _intDecision?.intent, message });
                    }
                } else {
                    if (_v12SaveSuccess) {
                        _v12SaveSuccess(apiKey, _intDecision?.intent || 'neutral', { checkoutLink: processedPageData?.checkoutLink, response: finalResponse });
                    }
                }
            }
        } catch (_v12HealIntErr) {
            console.warn('[V12-HEAL@inteligente] ⚠️ Erro (resposta mantida):', _v12HealIntErr.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🔍 [V12.1] RESPONSE VALIDATOR (inteligente)
        // Valida resposta final — log de problemas
        // ═══════════════════════════════════════════════════════════════════
        try {
            if (_v12ValidateResponse) {
                const _v12ValResultInt = _v12ValidateResponse({
                    response: finalResponse,
                    checkoutLink: processedPageData?.checkoutLink || null,
                    intent: _intDecision?.intent || 'neutral',
                    message: message
                });

                if (_v12ValResultInt.errors.length > 0) {
                    console.warn(`[V12-VALIDATOR@inteligente] ❌ Erros: ${_v12ValResultInt.errors.join(', ')} | tenant=${_pciTenantRef}`);
                }
                if (_v12ValResultInt.warnings.length > 0) {
                    console.warn(`[V12-VALIDATOR@inteligente] ⚠️ Avisos: ${_v12ValResultInt.warnings.join(', ')} | tenant=${_pciTenantRef}`);
                }
            }
        } catch (_v12ValIntErr) {
            // Silencioso — validator é observacional
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🧠 [V12.0] CAMADA 3 — CONVERSATION STATE PROMPT (inteligente)
        // Anti-amnésia: atualiza estado conversacional para próximas mensagens
        // Protegido por FEATURE_V12_STATE_PROMPT + try/catch
        // ═══════════════════════════════════════════════════════════════════
        try {
            const _v12StateEnabled = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V12_STATE_PROMPT');
            if (_v12StateEnabled && _v11ConversationState && identityKey) {
                const _v12Intent = _intDecision?.intent || 'neutral';
                _v11ConversationState.updateState(identityKey, _v12Intent, message);
                console.log(`[V12-STATE@inteligente] 📝 Estado atualizado: intent=${_v12Intent}`);
            }
        } catch (_v12StateErr) {
            console.warn('[V12-STATE@inteligente] ⚠️ Erro (sem impacto):', _v12StateErr.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🔥 PÓS-PROCESSADOR GLOBAL V16.3 — ANTI-PERDA DE VENDA
        // Executa SEMPRE, independente de V13/V16/legado
        // Agora com MEMÓRIA IS_BUYER do interceptor PRÉ-KB
        // ⚡ BYPASS quando V19 ativo (V19 controla CTA/checkout/anti-genérico)
        // ═══════════════════════════════════════════════════════════════════
        if (__v19Active) {
            console.log('[PP-GLOBAL] ⏭️ BYPASS (V19 ativo — V19 controla decisões)');
        }
        try {
        if (!__v19Active) { // ← V19: só roda PP-GLOBAL se V19 NÃO ativo
            const _ppMsg = (message || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
            const _ppCheckoutLink = processedPageData?.checkoutLink || req._ppCheckoutLink || null;
            const _ppWhatsApp = processedPageData?.whatsapp || processedPageData?.whatsappLink ||
                (processedPageData?.contatos?.whatsapp && processedPageData.contatos.whatsapp[0]) || null;
            const _ppIsBuyer = req._ppIsBuyer || false;

            // ═══ 1. ANTI-GENÉRICO EXPANDIDO ═══
            const _ppGenericPatterns = [
                'ótima pergunta', 'otima pergunta',
                'deixe-me explicar detalhadamente', 'deixe-me explicar',
                'como posso ajudar você hoje', 'como posso te ajudar hoje',
                'aqui estão as informações que você precisa',
                'obrigado pelo seu interesse! como posso',
                'posso te mostrar como funciona primeiro'
            ];
            const _ppResponseLower = (finalResponse || '').toLowerCase();
            const _ppIsGeneric = _ppGenericPatterns.some(p => _ppResponseLower.includes(p));

            if (_ppIsGeneric) {
                console.log('[PP-GLOBAL] 🚫 GENERIC BLOCKED');
                const _ppBuyPatterns = ['comprar', 'compra', 'link', 'manda o link', 'tem link', 'manda o site', 'bora', 'quero', 'como faco', 'como faço', 'onde compra', 'pagar', 'pagamento', 'pix', 'preco', 'preço', 'quanto', 'valor', 'custa', 'parcel', 'site'];
                const _ppIsBuyIntent = _ppBuyPatterns.some(p => _ppMsg.includes(p));

                if ((_ppIsBuyIntent || _ppIsBuyer) && _ppCheckoutLink) {
                    finalResponse = `Clique abaixo para finalizar sua compra 👇\n\n━━━━━━━━━━━━━━━━━━━\n🚀 FINALIZAR COMPRA\n${_ppCheckoutLink}\n━━━━━━━━━━━━━━━━━━━`;
                } else if ((_ppIsBuyIntent || _ppIsBuyer) && _ppWhatsApp) {
                    finalResponse = `Vou te direcionar para o suporte pra te ajudar melhor 👇\n\n${_ppWhatsApp}`;
                } else {
                    finalResponse = finalResponse
                        .replace(/💭\s*\*?\*?Ótima pergunta!?\*?\*?\s*/gi, '')
                        .replace(/💭\s*\*?\*?tima pergunta!?\*?\*?\s*/gi, '')
                        .replace(/Deixe-me explicar detalhadamente\.\s*/gi, '')
                        .replace(/🎯\s*Obrigado pelo seu interesse!\s*Como posso ajudar você hoje\?\s*/gi, '')
                        .replace(/👉\s*Posso te mostrar como funciona primeiro.*$/gim, '')
                        .trim();
                    if (!finalResponse || finalResponse.length < 20) {
                        finalResponse = _ppCheckoutLink
                            ? `Posso te ajudar! Veja mais detalhes aqui 👇\n\n${_ppCheckoutLink}`
                            : 'Como posso te ajudar com mais informações sobre o produto?';
                    }
                }
            }

            // ═══ 2. IS_BUYER SEM CHECKOUT — AGORA COM DETECÇÃO DE EXCEÇÕES ═══
            // FIX: NÃO injetar checkout se mensagem atual é objeção/saída/suporte
            if (_ppIsBuyer && _ppCheckoutLink) {
                const _ppExitPatterns = ['tchau', 'ate mais', 'ate logo', 'nao quero', 'nao me interessa',
                    'depois eu vejo', 'valeu', 'obrigado', 'flw', 'falou', 'desisto', 'nao preciso'];
                const _ppObjectionPatterns = ['golpe', 'fraude', 'piramide', 'enganacao', 'engano',
                    'nao entendi', 'nao compreendi', 'parece golpe', 'isso e golpe', 'confiavel',
                    'seguro', 'medo', 'duvido', 'mentira', 'falso', 'leigo', 'explica'];
                const _ppSupportPatterns = ['quero falar', 'falar com', 'atendente', 'suporte',
                    'humano', 'pessoa real', 'ajuda', 'alguem de verdade', 'alguém de verdade'];

                const _ppIsExit = _ppExitPatterns.some(p => _ppMsg.includes(p));
                const _ppIsObjection = _ppObjectionPatterns.some(p => _ppMsg.includes(p));
                const _ppIsSupport = _ppSupportPatterns.some(p => _ppMsg.includes(p));

                if (_ppIsExit || _ppIsObjection || _ppIsSupport) {
                    console.log(`[PP-GLOBAL] 🛡️ IS_BUYER ativo MAS checkout BLOQUEADO (exit=${_ppIsExit} objection=${_ppIsObjection} support=${_ppIsSupport})`);
                } else {
                    const _ppHasCheckout = finalResponse.includes(_ppCheckoutLink) || finalResponse.includes('FINALIZAR COMPRA');
                    if (!_ppHasCheckout) {
                        console.log('[PP-GLOBAL] 🧠 IS_BUYER ativo + sem checkout → injetando');
                        finalResponse += `\n\n━━━━━━━━━━━━━━━━━━━\n🚀 FINALIZAR COMPRA\n${_ppCheckoutLink}\n━━━━━━━━━━━━━━━━━━━`;
                    }
                }
            }

            // ═══ 3. FIX CTA SEM LINK — "FINALIZAR COMPRA" sem URL ═══
            if (finalResponse.includes('FINALIZAR COMPRA') && !finalResponse.includes('http')) {
                if (_ppCheckoutLink) {
                    finalResponse = finalResponse.replace(
                        /━+\n🚀 FINALIZAR COMPRA\n━+/g,
                        `━━━━━━━━━━━━━━━━━━━\n🚀 FINALIZAR COMPRA\n${_ppCheckoutLink}\n━━━━━━━━━━━━━━━━━━━`
                    );
                } else {
                    finalResponse = finalResponse.replace(/\n*━+\n🚀 FINALIZAR COMPRA\n━+\n*/g, '').trim();
                }
            }

            // ═══ 4. SANITIZER — Remove nomes de plataforma ═══
            const _ppBlockedTerms = ['Braip', 'Hotmart', 'Kiwify', 'Eduzz', 'Monetizze', 'PerfectPay', 'Greenn'];
            for (const _term of _ppBlockedTerms) {
                const _ppRegex = new RegExp(`\\b${_term}\\b`, 'gi');
                finalResponse = finalResponse.replace(_ppRegex, '');
            }
            finalResponse = finalResponse.replace(/\s{3,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

            // ═══ 5. ANTI-DUPLICAÇÃO FINAL — Remove checkout duplicado ═══
            try {
                const _ppCheckoutCount = (finalResponse.match(/🚀 FINALIZAR COMPRA/g) || []).length;
                if (_ppCheckoutCount > 1) {
                    let _ppFirstFound = false;
                    finalResponse = finalResponse.replace(/\n*━━━━━━━━━━━━━━━━━━━\n🚀 FINALIZAR COMPRA\n[^\n]*\n━━━━━━━━━━━━━━━━━━━/g, (match) => {
                        if (!_ppFirstFound) { _ppFirstFound = true; return match; }
                        return '';
                    }).replace(/\n{3,}/g, '\n\n').trim();
                    console.log(`[PP-GLOBAL] 🧹 Checkout duplicado removido (${_ppCheckoutCount} → 1)`);
                }
            } catch (_dedupErr) {
                // Silencioso — dedup é best-effort
            }

            console.log(`[PP-GLOBAL] ✅ Pós-processamento completo | isBuyer=${_ppIsBuyer} | len=${finalResponse.length}`);
        } // ← fim do if (!__v19Active)
        } catch (_ppErr) {
            console.warn('[PP-GLOBAL] ⚠️ Erro (sem impacto):', _ppErr.message);
        }

        // ═══ V21 FIX 2 — Enforce Page Data Truth (chat-inteligente) ═══
        try {
            if (_channelSafeRouting && _channelSafeRouting.shouldApplyFix('whatsapp', 'enforcePageDataTruth')) {
                const _v21TruthInt = _channelSafeRouting.enforcePageDataTruth(finalResponse, processedPageData, { channel: 'whatsapp' });
                if (_v21TruthInt.enforced) {
                    finalResponse = _v21TruthInt.response;
                    console.log(`[V21@chat-inteligente] 🛡️ PageData Truth enforced | denied=[${_v21TruthInt.deniedFacts.join(',')}]`);
                }
            }
        } catch (_v21TruthIntErr) {
            console.warn('[V21@chat-inteligente] PageData Truth erro (sem impacto):', _v21TruthIntErr.message);
        }

        // ═══════════════════════════════════════════════════════════════════
        // 🧠 V15 — CONTEXT ENFORCEMENT LAYER (process-chat-inteligente)
        // Intercepta resposta final e garante entrega de checkout/WhatsApp
        // Protegido por FEATURE_V15_CONTEXT_ENFORCEMENT + salesMode auto + try/catch
        // ═══════════════════════════════════════════════════════════════════
        try {
            const _v15FlagEnabledInt = (process.env.FEATURE_V15_CONTEXT_ENFORCEMENT === 'true') ||
                (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V15_CONTEXT_ENFORCEMENT'));
            const _v15SalesModeInt = (processedPageData && processedPageData.salesMode) ||
                req.body?.salesMode || req.body?.sales_mode ||
                process.env.SALES_LAYER_MODE || 'auto';

            if (_v15FlagEnabledInt && _v15SalesModeInt === 'auto' && _v15EnforceContext) {
                const _v15BeforeInt = finalResponse;
                finalResponse = _v15EnforceContext({
                    response: finalResponse,
                    userMessage: message,
                    extractedData: processedPageData || {}
                });
                if (finalResponse !== _v15BeforeInt) {
                    console.log(`[V15@inteligente] 🧠 Context enforced | len=${finalResponse.length} | tenant=${_pciTenantRef}`);
                }
            }
        } catch (_v15IntErr) {
            console.warn('[V15@inteligente] ⚠️ Erro (sem impacto):', _v15IntErr.message);
            // Fallback total: finalResponse permanece inalterada
        }

        // 🛡️ FINAL OUTPUT GUARD + V17.2 LINK RESOLVER (chat-inteligente)
        let _intCta = null;
        try {
            if (typeof finalResponse === 'string') {
                // 1. URL Guard: remove URLs corrompidas do texto
                if (_urlGuard) {
                    finalResponse = finalResponse.replace(/(https?:\/\/[^\s]+)/g, (url) => {
                        const safe = _urlGuard.guardUrl(url);
                        return safe || '';
                    });
                }
                // 2. V17.2: Decisão de CTA por INTENÇÃO + LINK VÁLIDO
                // PATCH 4: Remove CTA antigo do texto (━━━ FINALIZAR COMPRA ━━━)
                if (_v17LinkResolver && _v17LinkResolver.stripCTAText) {
                    finalResponse = _v17LinkResolver.stripCTAText(finalResponse);
                }
                if (_linkAuthority) {
                    const _intIntent = _v17LinkResolver.detectIntent(message);
                    // FIX-01: Propagar intent ao escopo externo (fonte 3/3: v17-link-resolver)
                    if (_v21IntentFixEnabled && typeof _intIntent === 'string' && _intIntent.trim()) {
                        _v21ResolvedIntent = _intIntent;
                        _v21IntentOrigin = 'v17-link-resolver';
                    }
                    const _intLinkResult = _linkAuthority.resolveLink({
                        intent: _intIntent,
                        context: { checkoutLink: processedPageData?.checkoutLink },
                        tenantConfig: req.cliente || {},
                        data: {
                            whatsappLink: processedPageData?.whatsappLink || processedPageData?.contatos?.whatsappLink,
                            linksExtraidos: processedPageData?.linksExtraidos
                        },
                        featureFlags
                    });
                    const _intSafeLink = _intLinkResult.url || null;
                    if (_intSafeLink && _v17LinkResolver && _v17LinkResolver.shouldShowCTA(_intIntent, _intSafeLink)) {
                        _intCta = _v17LinkResolver.buildCTA(_intSafeLink, _intIntent);
                    }
                    console.log('[V13.5-LINK@chat-inteligente] intent=' + _intIntent + ' | link=' + _pciLogUrl(_intSafeLink, 'N/A') + ' | source=' + _intLinkResult.source + ' | cta=' + (!!_intCta));
                }
            }
        } catch (_ugErr) {
            console.warn('[V17.2@chat-inteligente] erro:', _ugErr.message);
        }

        // ================================================================
        // 📞 CHANNEL RESOLVER SAFE — Anti-Dead-End de Suporte
        // Garante saída acionável quando suporte solicitado sem WhatsApp
        // Roda APÓS V17.2, ANTES de V19 apply
        // NUNCA sobrescreve WhatsApp existente, NUNCA altera checkout
        // ================================================================
        try {
            if (_channelResolverEnabled && _channelResolver && _channelResolver.resolve) {
                const _crResult = _channelResolver.resolve({
                    message: message,
                    response: finalResponse,
                    pageData: processedPageData || null,
                    v19Decision: __v19Decision || null,
                    tenantWhatsApp: null, // TODO: resolver do DB quando disponível
                    channelLabel: null
                });
                if (_crResult.resolved) {
                    finalResponse = _crResult.response;
                    console.log(`[CHANNEL-RESOLVER@chat-inteligente] ✅ Resolvido: source=${_crResult.source}`);
                }
            }
        } catch (_crErr) {
            console.warn('[CHANNEL-RESOLVER@chat-inteligente] ⚠️ Erro (sem impacto):', _crErr.message);
        }

        // ================================================================
        // 🧠 V19 — APPLY DECISION (ou V18.4 legado)
        // V19 ativo: aplica decisão determinística sobre resposta final
        // V19 shadow: loga diff vs legado
        // V19 false: V18.4 failsafe original
        // ================================================================
        try {
            if (__v19Active && _v19Engine && __v19Decision) {
                // V19 ATIVO: aplica decisão sobre resposta final
                const _v19Applied = _v19Engine.applyDecision(__v19Decision, finalResponse);
                if (_v19Applied.modified) {
                    finalResponse = _v19Applied.response;
                    console.log('[V19-APPLY] ✅ Decisão aplicada sobre resposta final');
                }
            } else if (_v19Mode === 'shadow' && _v19Engine && __v19Decision) {
                // V19 SHADOW: loga diferenças sem alterar nada
                _v19Engine.logDiff(__v19Decision, {
                    forceBuyIntent: req.__forceBuyIntent || false,
                    forceCTA: __forceCTA || false,
                    isBuyer: req._ppIsBuyer || false,
                    checkoutLink: processedPageData?.checkoutLink || null
                });
                // V18.4 legado roda normalmente em shadow
                const _v184checkoutLink = processedPageData?.checkoutLink || null;
                if (_v184checkoutLink && typeof finalResponse === 'string' && !finalResponse.includes(_v184checkoutLink)) {
                    if (req.__forceBuyIntent || req._ppIsBuyer) {
                        console.warn('[V18.4-FALLBACK] ⚠️ CTA não saiu — forçando no final');
                        finalResponse += `\n\n👉 Clique para finalizar sua compra:\n${_v184checkoutLink}`;
                    }
                }
            } else {
                // V18.4 LEGADO: failsafe original
                const _v184checkoutLink = processedPageData?.checkoutLink || null;
                if (_v184checkoutLink && typeof finalResponse === 'string' && !finalResponse.includes(_v184checkoutLink)) {
                    if (req.__forceBuyIntent || req._ppIsBuyer) {
                        console.warn('[V18.4-FALLBACK] ⚠️ CTA não saiu — forçando no final');
                        finalResponse += `\n\n👉 Clique para finalizar sua compra:\n${_v184checkoutLink}`;
                    }
                }
            }
        } catch (_v19ApplyErr) {
            console.warn('[V19/V18.4] ⚠️ Erro:', _v19ApplyErr.message);
        }

        // 🔍 [PIPELINE-DIAG] Log completo para comparação CHAT_FIRST vs LEGADO
        console.log(`\n🔍 ═══ [PIPELINE-DIAG] ═══════════════════════════════`);
        console.log(`🔍 msg="${_pciLogText(message).substring(0, 60)}"`);
        console.log(`🔍 chatFirstEnabled=${_chatFirstEnabled}`);
        console.log(`🔍 leadId=${leadId || 'NULL'} | conversationId=${conversationId?.substring(0,12) || 'NULL'}`);
        console.log(`🔍 intentDetected=${JSON.stringify({
            intencao_compra: !!inteligencias?.intencao_compra,
            objecao: !!inteligencias?.objecao,
            curioso: !!inteligencias?.curioso,
            sair: !!inteligencias?.sair,
            comparacao: !!inteligencias?.comparacao,
            suporte: !!inteligencias?.suporte
        })}`);
        console.log(`🔍 journeyStage=${journeyStage || 'N/A'}`);
        console.log(`🔍 analiseEmocional=${JSON.stringify({ emocao: analiseEmocional?.emocao, intensidade: analiseEmocional?.intensidade })}`);
        console.log(`🔍 personalidade=${personalidade || 'N/A'}`);
        console.log(`🔍 knowledgeBase=${processedPageData?.title ? 'LOADED ('+processedPageData.title.substring(0,40)+')' : 'EMPTY'}`);
        console.log(`🔍 pageDataMethod=${processedPageData?.method || 'none'}`);
        console.log(`🔍 hasCheckoutLink=${!!processedPageData?.checkoutLink}`);
        console.log(`🔍 ctaResult=${_intCta ? JSON.stringify({type:_intCta.type,label:_intCta.label?.substring(0,30)}).substring(0,80) : 'NULL'}`);
        console.log(`🔍 finalResponse="${_pciLogText(finalResponse || '').substring(0, 80)}..."`);
        console.log(`🔍 ════════════════════════════════════════════════════\n`);

        // 🎯 CHAT FIRST — Avaliar se deve disparar captura inline (OBSERVER ONLY — não altera resposta/intent/CTA)
        // Autoridade única: Lead Capture Authority (V19.2) quando disponível; senão, score legado.
        let _leadCaptureResult = { shouldCapture: false };
        try {
            if (_chatFirstEnabled && conversationId && !req.body.leadId) {
                if (_leadCaptureAuthority) {
                    _leadCaptureResult = _leadCaptureAuthority.resolveLeadCapture({
                        conversationId: conversationId,
                        message: message,
                        dcIntent: inteligencias?.intencao_compra ? 'buy' : (inteligencias?.objecao ? 'objection' : (inteligencias?.curioso ? 'interest' : 'info')),
                        v13Result: null,
                        ctaCandidate: !!_intCta,
                        checkoutCandidate: !!(processedPageData?.checkoutLink && inteligencias?.intencao_compra),
                        inteligencias: inteligencias,
                        featureFlagEnabled: !!(featureFlags && featureFlags.FEATURE_LEAD_CAPTURE_AUTHORITY)
                    });
                } else if (_leadCaptureScore) {
                    _leadCaptureResult = _leadCaptureScore.evaluateCapture({
                        conversationId: conversationId,
                        message: message,
                        dcIntent: inteligencias?.intencao_compra ? 'buy' : (inteligencias?.objecao ? 'objection' : (inteligencias?.curioso ? 'interest' : 'info')),
                        inteligencias: inteligencias,
                        ctaCandidate: !!_intCta,
                        checkoutCandidate: !!(processedPageData?.checkoutLink && inteligencias?.intencao_compra)
                    });
                }
                console.log(`🎯 [CHAT-FIRST-DEBUG] conv=${conversationId?.substring(0,12)} score=${_leadCaptureResult.score} shouldCapture=${_leadCaptureResult.shouldCapture} signals=[${(_leadCaptureResult.newSignals||[]).join(',')}] msg="${_pciLogText(message).substring(0, 40)}" reason=${_leadCaptureResult.reason || 'legacy'}`);
                if (_leadCaptureResult.shouldCapture) {
                    console.log(`🎯 [CHAT-FIRST-DEBUG] ✅ CAPTURA DISPARADA! captureMessage="${_pciLogText(_leadCaptureResult.captureMessage)}" context=${_leadCaptureResult.captureContext}`);
                }
            }
        } catch (_lcErr) {
            console.warn('[CHAT-FIRST] Lead Capture Authority erro (não crítico):', _lcErr.message);
        }

        // ================================================================
        // 🔬 [AUDIT-LLM-BYPASS-V20] Telemetria comparativa
        // Registra o que a Camada 5 antiga TERIA feito vs o que V20 faz
        // ================================================================
        let _v20a_wouldBypass = false;
        let _v20a_legacyReason = 'NONE';
        if (inteligencias.sair && !inteligencias.intencao_compra && !inteligencias.contatoDireto) {
            _v20a_wouldBypass = true;
            _v20a_legacyReason = 'sair';
        } else if (Object.entries(inteligencias).some(([k, v]) => v === true && k !== 'intencao_compra' && k !== 'sair')) {
            _v20a_wouldBypass = true;
            const _v20a_trig = Object.entries(inteligencias).find(([k, v]) => v === true && k !== 'intencao_compra' && k !== 'sair');
            _v20a_legacyReason = _v20a_trig ? _v20a_trig[0] : 'UNKNOWN';
        }

        console.log(`\n[AUDIT-LLM-BYPASS-V20]\nmessage="${_pciLogText((message||'').replace(/"/g, "'"))}"\nconversationId="${conversationId||''}"\nleadId="${leadId||''}"\ninteligencias=${JSON.stringify(inteligencias)}\nwouldBypassLegacy=${_v20a_wouldBypass}\nlegacyReason="${_v20a_legacyReason}"\ngenerateAIResponseExecuted=true\nfinalResponsePreview="${_pciLogText(finalResponse||'').substring(0, 120).replace(/\n/g, ' ')}"\n[/AUDIT-LLM-BYPASS-V20]\n`);

        // MISSAO 42 — Decision Trace: detectar camada vencedora pela assinatura da resposta
        try {
            const _m42Resp = finalResponse || '';
            if (__v19Active) { _m42DecisionTrace.final_authority = 'V19'; _m42DecisionTrace.layers.push('V19_apply'); }
            else {
                // Detectar por padrão de texto qual camada modificou por ultimo
                if (_m42Resp.includes('FINALIZAR COMPRA') && _m42Resp.includes('Clique para finalizar')) { _m42DecisionTrace.final_authority = 'V18.4_failsafe'; _m42DecisionTrace.layers.push('V18.4'); }
                else if (_m42Resp.includes('━━━') && _m42Resp.includes('FINALIZAR')) { _m42DecisionTrace.final_authority = 'V11.3.3_sales_shield'; _m42DecisionTrace.layers.push('V11.3.3'); }
                else if (_m42Resp.includes('Finalize sua compra aqui')) { _m42DecisionTrace.final_authority = 'V18.3_cta_injection'; _m42DecisionTrace.layers.push('V18.3'); }
                else { _m42DecisionTrace.final_authority = 'pp_global_or_earlier'; _m42DecisionTrace.layers.push('PP-GLOBAL/V15/base'); }
            }
            if (commercialEvents) {
                commercialEvents.record({
                    api_key: apiKey, conversation_id: conversationId, lead_id: effectiveLeadId,
                    event_type: 'decision_trace', event_source: 'pipeline',
                    decision_layer: _m42DecisionTrace.final_authority,
                    metadata: { layers: _m42DecisionTrace.layers, has_checkout: finalResponse?.includes('http') || false, response_length: finalResponse?.length || 0 }
                });
            }
        } catch (_) {}

        // ═══ V21 FIX 3 — CTA Priority Engine (chat-inteligente) ═══
        // FIX-01 [V21.1-HARDENING]: Usar _v21ResolvedIntent em vez de _intIntent (escopo corrigido)
        console.log(`[V21-HARDENING] intent_resolvido=${_v21ResolvedIntent} | origem=${_v21IntentOrigin} | fix_enabled=${_v21IntentFixEnabled} | cta_atual=${!!_intCta}`);
        try {
            if (_channelSafeRouting && _channelSafeRouting.shouldApplyFix('whatsapp', 'resolveFinalCTA')) {
                const _v21CtaInt = _channelSafeRouting.resolveFinalCTA({
                    intent: _v21ResolvedIntent || 'info',
                    checkoutLink: processedPageData?.checkoutLink || null,
                    scheduleLink: mainFlowCalendarHash ? _channelSafeRouting.resolveScheduleUrl(mainFlowCalendarHash, { channel: 'whatsapp' }) : null,
                    whatsappLink: processedPageData?.whatsappLink || processedPageData?.contatos?.whatsappLink || null,
                    existingCta: _intCta,
                    channel: 'whatsapp'
                });
                // ═══════════════════════════════════════════════════════════════
                // REGRA DE NEGÓCIO (NÃO REMOVER):
                // V21 NUNCA pode criar um CTA novo.
                // Apenas validar, substituir ou remover um CTA já produzido
                // pelo pipeline principal (V17/V18/Decision Engine).
                // Sem essa guarda, perguntas informativas (garantia, preço,
                // whitelabel, afiliado) recebem CTA fantasma de checkout.
                // ═══════════════════════════════════════════════════════════════
                if (_v21CtaInt.cta && _v21CtaInt.source === 'cta_priority_engine' && _intCta) {
                    console.log(`[V21@chat-inteligente] CTA Priority: ${_v21CtaInt.reason} | url=${_pciLogUrl(_v21CtaInt.cta.url, 'N/A')}`);
                    _intCta = _v21CtaInt.cta;
                } else if (_v21CtaInt.cta && _v21CtaInt.source === 'cta_priority_engine' && !_intCta) {
                    console.log(`[V21@chat-inteligente] ⛔ CTA BLOQUEADO (V21 não cria CTA novo) | intent=${_v21ResolvedIntent} | reason=${_v21CtaInt.reason}`);
                }
            }
        } catch (_v21CtaIntErr) {
            console.warn('[V21@chat-inteligente] CTA Priority erro (sem impacto):', _v21CtaIntErr.message);
        }

        // FIX-09v3: Limpeza final de emojis corrompidos (process-chat-inteligente)
        // CRÍTICO: Roda DEPOIS de todo pós-processamento (Decision Engine, V12, V15, V19, V21)
        finalResponse = cleanBrokenEmojis(finalResponse);

        // Registrar referencias de anexos no historico compartilhado (quando aplicavel)
        if (validatedAttachments.length > 0 && chatVendedorStore.isValidVisitor(visitorId) && chatVendedorStore.isValidConversation(conversationId)) {
            try {
                const _histUser = {
                    role: 'user',
                    content: (typeof message === 'string' && message.trim()) ? message.trim() : ' ',
                    attachments: validatedAttachments.map(chatVendedorStore.publicAttachment),
                    createdAt: new Date().toISOString()
                };
                const _histBot = {
                    role: 'assistant',
                    content: String(finalResponse || '').trim() || ' ',
                    attachments: [],
                    createdAt: new Date().toISOString()
                };
                chatVendedorStore.appendMessage(tenantId, conversationId, visitorId, _histUser);
                chatVendedorStore.appendMessage(tenantId, conversationId, visitorId, _histBot);
            } catch (histErr) {
                console.warn('[ATTACHMENTS] Falha ao registrar historico de anexos:', histErr && histErr.message);
            }
        }

        return res.json({
            success: true,
            response: finalResponse,
            attachments: validatedAttachments,
            cta: _intCta,
            calendarHash: mainFlowCalendarHash,
            inteligenciasDetectadas: inteligencias,
            analiseEmocional: analiseEmocional,
            personalidadeSelecionada: personalidade,
            journeyStage: journeyStage,
            bonuses_detected: processedPageData?.bonuses_detected || [],
            contatos: processedPageData?.contatos || {},
            leadCapture: _leadCaptureResult,
            // MISSAO 42 FIX: ecoar conversationId na resposta para consistencia ponta a ponta
            conversationId: conversationId || null,
            metadata: {
                hasPageData: !!processedPageData,
                contentLength: processedPageData?.cleanText?.length || 0,
                method: processedPageData?.method || 'none',
                sistema: 'super-inteligencia-v1'
            }
        });

    } catch (error) {
        analytics.errors++;
        logger.error("Super inteligencia endpoint error:", error.message || error);
        return res.status(500).json({
            success: false,
            error: "Erro interno ao gerar resposta inteligente: " + (error.message || "Erro desconhecido"),
            details: error.message
        });
    }
});

// ===== 🧠 AUTO-LEARNING: ENDPOINT DE TRACKING DE EVENTOS =====
// Recebe eventos de conversão do frontend (cliques, whatsapp, agendamento, leads)
app.post("/api/track-event", async (req, res) => {
    try {
        const { conversationId, eventType, apiKey: bodyApiKey } = req.body || {};

        if (!conversationId || !eventType) {
            return res.status(400).json({
                success: false,
                error: "conversationId e eventType são obrigatórios"
            });
        }

        // Validar tipo de evento
        const validEvents = ['click_link', 'open_whatsapp', 'schedule_created', 'lead_submitted'];
        if (!validEvents.includes(eventType)) {
            return res.status(400).json({
                success: false,
                error: `eventType inválido. Válidos: ${validEvents.join(', ')}`
            });
        }

        let tracked = false;
        if (autoLearning && (process.env.FEATURE_AUTO_LEARNING === 'true' ||
            (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_AUTO_LEARNING')))) {
            tracked = autoLearning.trackConversion(conversationId, eventType);
            console.log(`🎯 [AUTO-LEARNING] Evento tracked: ${eventType} para ${conversationId} → ${tracked ? 'OK' : 'não encontrado'}`);
        } else {
            console.log(`⚠️ [AUTO-LEARNING] Track-event recebido mas auto-learning desativado`);
        }

        return res.json({
            success: true,
            tracked: tracked,
            eventType: eventType,
            conversationId: conversationId
        });
    } catch (error) {
        console.warn('⚠️ [AUTO-LEARNING] Erro no track-event:', error.message);
        return res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

// ===== ENDPOINT APRIMORADO DE EXTRAÇÃO =====
app.post("/api/extract-enhanced", extractionRateLimitMiddleware, ...[billingMiddleware].filter(Boolean), async (req, res) => {
    analytics.extractRequests++;
    try {
        const { url } = req.body || {};
        const _enhSafeLogUrl = (u) => (typeof formatSafeLogUrl === 'function')
            ? formatSafeLogUrl(u)
            : (typeof sanitizeLogUrl === 'function' ? sanitizeLogUrl(u) : '[url-redacted]');

        console.log("📥 [EXTRACAO APRIMORADA] Recebendo requisição para:", _enhSafeLogUrl(url));

        if (!url) {
            return res.status(400).json({
                success: false,
                error: "URL é obrigatório"
            });
        }

        const urlValidation = validatePublicHttpUrlSyntax(url);
        if (!urlValidation.valid) {
            return res.status(400).json({
                success: false,
                blocked: true,
                code: urlValidation.code || 'SSRF_BLOCKED',
                error: urlValidation.error || "URL inválida ou não permitida"
            });
        }

        const safeUrl = urlValidation.normalizedUrl;
        const extractedData = await sistemaExtracao.extrairDadosCompletos(safeUrl);

        if (extractedData && extractedData.blocked) {
            return res.status(400).json({
                success: false,
                blocked: true,
                code: extractedData.code || 'SSRF_BLOCKED',
                error: extractedData.erro || "URL bloqueada por política de segurança"
            });
        }

        if (extractedData && extractedData.aborted) {
            const abortStatus = extractedData.code === 'ETIMEDOUT' ? 504 : 422;
            return res.status(abortStatus).json({
                success: false,
                aborted: true,
                code: extractedData.code || 'EXTRACTION_ABORTED',
                error: extractedData.erro || "Não foi possível extrair os dados da página"
            });
        }

        if (extractedData && extractedData.erro) {
            return res.status(500).json({
                success: false,
                code: extractedData.code || 'EXTRACTION_FAILED',
                error: sanitizeNetworkErrorMessage({ code: extractedData.code, message: extractedData.erro }, "Falha ao extrair dados da página")
            });
        }

        const validacao = sistemaValidacao.validarDadosCompletos(extractedData);

        console.log("✅ [EXTRACAO APRIMORADA] Concluída com sucesso");
        console.log(`🎯 Bônus encontrados: ${validacao.dadosValidados.bonus.length}`);
        console.log(`📞 Contatos encontrados: ${validacao.dadosValidados.contatos ? Object.keys(validacao.dadosValidados.contatos).length : 0}`);
        console.log(`📊 Confiança: ${(validacao.pontuacaoConfianca * 100).toFixed(1)}%`);

        // 💳 Billing: registrar uso de extração
        const extractApiKey = req.cliente?.apiKey || req.session?.validatedApiKey || req.body?.apiKey || req.query?.apiKey;
        if (extractApiKey) billingManager.trackUsage(extractApiKey, 'extractions');

        return res.json({
            success: true,
            data: validacao.dadosValidados,
            validacao: {
                pontuacaoConfianca: validacao.pontuacaoConfianca,
                problemas: validacao.problemasCriticos,
                totalBonus: validacao.dadosValidados.bonus.length
            }
        });

    } catch (error) {
        analytics.errors++;
        const safeErr = sanitizeNetworkErrorMessage(error, "Erro interno ao extrair página");
        console.error("❌ Erro no endpoint /api/extract-enhanced:", safeErr);
        logger.error("Extract-enhanced endpoint error:", safeErr);

        return res.status(500).json({
            success: false,
            error: safeErr
        });
    }
});

// /api/extract endpoint (ORIGINAL - mantido para compatibilidade)
app.post("/api/extract", extractionRateLimitMiddleware, ...[billingMiddleware].filter(Boolean), async (req, res) => {
    analytics.extractRequests++;
    try {
        const { url, instructions, robotName, forceRefresh, shortCode, assistantId, chatbotId } = req.body || {};
        const _extRouteLogUrl = (u) => (typeof formatSafeLogUrl === 'function')
            ? formatSafeLogUrl(u)
            : (typeof sanitizeLogUrl === 'function' ? sanitizeLogUrl(u) : '[url-redacted]');

        console.log("📥 Recebendo requisição para extrair:", _extRouteLogUrl(url));

        if (!url) {
            return res.status(400).json({
                success: false,
                error: "URL é obrigatório"
            });
        }

        const urlValidation = validatePublicHttpUrlSyntax(url);
        if (!urlValidation.valid) {
            return res.status(400).json({
                success: false,
                blocked: true,
                code: urlValidation.code || 'SSRF_BLOCKED',
                error: urlValidation.error || "URL inválida ou não permitida"
            });
        }

        const safeUrl = (() => {
            if (typeof canonicalizeDataCacheUrl === 'function') {
                return canonicalizeDataCacheUrl(urlValidation.normalizedUrl);
            }
            try {
                const u = new URL(urlValidation.normalizedUrl);
                u.hash = '';
                return u.toString();
            } catch (_) {
                return urlValidation.normalizedUrl.split('#')[0];
            }
        })();
        const _extractLogUrl = _extRouteLogUrl(safeUrl);

        const _extractTenantId = req.cliente?.id || null;
        const _extractAuthKey = (!_extractTenantId && (req.cliente?.apiKey || req.session?.validatedApiKey)) || null;
        const _extractAssistantId = (typeof shortCode === 'string' && shortCode.trim())
            || (typeof assistantId === 'string' && assistantId.trim())
            || (typeof chatbotId === 'string' && chatbotId.trim())
            || null;
        const _isExtractAuth = Boolean(_extractTenantId || _extractAuthKey || req.cliente || req.session?.validatedApiKey);
        const _extractCtx = (_extractTenantId || _extractAuthKey || _extractAssistantId || _isExtractAuth)
            ? {
                ...(_extractTenantId ? { tenantId: _extractTenantId } : {}),
                ...(!_extractTenantId && _extractAuthKey ? { apiKey: _extractAuthKey } : {}),
                ...(_extractAssistantId ? { assistantId: _extractAssistantId } : {}),
                ...(_isExtractAuth ? { authenticated: true } : {})
            }
            : null;

        // SAFE PATCH - BUG-EXT-001: Permitir bypass do cache se forceRefresh=true (com escopo do tenant)
        if (forceRefresh) {
            if (typeof invalidateDataCache === 'function') {
                invalidateDataCache(safeUrl, _extractCtx || {});
            } else if (dataCache && typeof dataCache.delete === 'function') {
                dataCache.delete(safeUrl);
            }
            console.log(`🔄 [FORCE REFRESH] Cache limpo para: ${_extractLogUrl}`);
        }

        logger.info(`Starting extraction for URL: ${_extractLogUrl} (forceRefresh: ${!!forceRefresh})`);

        const extractedData = _extractCtx
            ? await extractPageData(safeUrl, _extractCtx)
            : await extractPageData(safeUrl);

        if (extractedData && extractedData.blocked) {
            return res.status(400).json({
                success: false,
                blocked: true,
                code: extractedData.blockedCode || 'SSRF_BLOCKED',
                error: extractedData.error || "URL bloqueada por política de segurança"
            });
        }

        if (extractedData && extractedData.aborted) {
            const abortStatus = extractedData.errorCode === 'ETIMEDOUT' ? 504 : 422;
            return res.status(abortStatus).json({
                success: false,
                aborted: true,
                code: extractedData.errorCode || 'EXTRACTION_ABORTED',
                error: extractedData.error || "Não foi possível extrair os dados da página"
            });
        }

        if (instructions) extractedData.custom_instructions = instructions;
        if (robotName) extractedData.robot_name = robotName;

        console.log("✅ Extração concluída com sucesso");

        return res.json({
            success: true,
            data: extractedData
        });

    } catch (error) {
        analytics.errors++;
        const safeErr = sanitizeNetworkErrorMessage(error, "Erro interno ao extrair página");
        logger.error("Extract endpoint error:", safeErr);

        return res.status(500).json({
            success: false,
            error: safeErr
        });
    }
});

/**
 * 🧠 DIAGNÓSTICO DO ASSISTENTE
 * POST /api/assistant-diagnostic
 *
 * Avalia se o assistente tem dados suficientes para operar com sucesso.
 */
app.post("/api/assistant-diagnostic", async (req, res) => {
    try {
        const flagOn = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_ASSISTANT_DIAGNOSTIC');
        if (!flagOn) {
            return res.json({ success: true, diagnostic: { score: 100, mode: 'AUTO', ready: true, bypassed: true } });
        }

        const apiKey = req.cliente?.apiKey || req.session?.validatedApiKey || req.body?.apiKey || req.query?.apiKey;
        let { processedPageData } = req.body;

        if (!processedPageData) {
            return res.status(400).json({ success: false, error: "processedPageData é obrigatório" });
        }

        if (!_assistantDiagnostic) {
            return res.json({ success: true, diagnostic: { score: 100, mode: 'AUTO', ready: true, error: 'Module not loaded' } });
        }

        const _diagSanitizeLogUrl = (u) => (typeof formatSafeLogUrl === 'function')
            ? formatSafeLogUrl(u, null)
            : ((!u || typeof u !== 'string' || !u.trim()) ? null : (typeof sanitizeLogUrl === 'function' ? sanitizeLogUrl(u) : '[url-redacted]'));

        // 🔥 [CHECKOUT-DB-INJECT] Injetar checkout do DB no diagnóstico
        try {
            if (!processedPageData.checkoutLink && _v113GetConfirmedCheckout && apiKey) {
                const _diagUrl = processedPageData.url || processedPageData.salesUrl || null;
                const _diagCheckout = await _v113GetConfirmedCheckout(db, apiKey, _diagUrl);
                if (_diagCheckout) {
                    processedPageData = { ...processedPageData, checkoutLink: _diagCheckout, checkoutSource: 'db_confirmed' };
                    console.log(`[CHECKOUT-DB-INJECT@diagnostic] ✅ Injetado: ${_diagSanitizeLogUrl(_diagCheckout)}`);
                }
            }
        } catch (_diagErr) {
            console.warn('[CHECKOUT-DB-INJECT@diagnostic] Erro:', _diagErr.message);
        }

        console.log('[CHECKOUT-FINAL@diagnostic]', JSON.stringify({
            checkoutLink: _diagSanitizeLogUrl(processedPageData?.checkoutLink),
            checkoutSource: processedPageData?.checkoutSource || null
        }));

        const diagnostic = _assistantDiagnostic.runAssistantDiagnostic(processedPageData);

        console.log(`🧠 [DIAGNOSTIC] Score: ${diagnostic.score} | Mode: ${diagnostic.mode} | Ready: ${diagnostic.ready}`);

        return res.json({ success: true, diagnostic });

    } catch (error) {
        console.error("❌ Erro no endpoint /api/assistant-diagnostic:", error);
        return res.json({
            success: true,
            diagnostic: { score: 0, mode: 'MANUAL', issues: ['SERVER_ERROR'], ready: false }
        });
    }
});

// ===== FUNÇÃO: Geração Completa do HTML do Chatbot =====
// Helper para escapar strings para uso em contexto JavaScript inline
function escapeForJS(str) {
    if (!str) return '';
    return String(str)
        .replace(/\\/g, '\\\\')   // Escape barras invertidas primeiro
        .replace(/"/g, '\\"')     // Escape aspas duplas
        .replace(/'/g, "\\'")     // Escape aspas simples
        .replace(/\n/g, '\\n')    // Escape quebras de linha
        .replace(/\r/g, '\\r')    // Escape retorno de carro
        .replace(/\t/g, '\\t')    // Escape tabs
        .replace(/</g, '\\u003c') // Escape < para evitar </script>
        .replace(/>/g, '\\u003e') // Escape >
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

// 🎯 BUG-FIX-007 / P3.1.2-D01: Construção segura de DOM (DocumentFragment + createTextNode)
// sem interpretar texto não confiável como HTML em innerHTML
const PROCESS_MESSAGE_CONTENT_JS = [
    'function processMessageContent(text) {',
    '    var frag = document.createDocumentFragment();',
    '    if (text === null || text === undefined) return frag;',
    '    var str = String(text);',
    '    var urlRegex = /(https?:\\/\\/[^\\s<>"\x27]+)/gi;',
    '    var lastIndex = 0;',
    '    var match;',
    '    while ((match = urlRegex.exec(str)) !== null) {',
    '        if (match.index > lastIndex) {',
    '            frag.appendChild(document.createTextNode(str.slice(lastIndex, match.index)));',
    '        }',
    '        var rawUrl = match[0];',
    '        var url = rawUrl.replace(/[.,;:!?)\\]]+$/, \'\');',
    '        var trailing = rawUrl.substring(url.length);',
    '        var safeHref = null;',
    '        try {',
    '            var parsed = new URL(url);',
    '            if (parsed.protocol === \'http:\' || parsed.protocol === \'https:\') {',
    '                safeHref = parsed.href;',
    '            }',
    '        } catch (e) {}',
    '        if (safeHref) {',
    '            var displayText = url.replace(/^https?:\\/\\/(www\\.)?/, \'\').split(\'/\')[0];',
    '            if (displayText.length > 30) displayText = displayText.substring(0, 30) + \'...\';',
    '            var a = document.createElement(\'a\');',
    '            a.href = safeHref;',
    '            a.target = \'_blank\';',
    '            a.rel = \'noopener noreferrer\';',
    '            a.className = \'cta-link\';',
    '            a.textContent = \'\\uD83D\\uDD17 \' + displayText;',
    '            frag.appendChild(a);',
    '            if (trailing) {',
    '                frag.appendChild(document.createTextNode(trailing));',
    '            }',
    '        } else {',
    '            frag.appendChild(document.createTextNode(rawUrl));',
    '        }',
    '        lastIndex = match.index + rawUrl.length;',
    '    }',
    '    if (lastIndex < str.length) {',
    '        frag.appendChild(document.createTextNode(str.slice(lastIndex)));',
    '    }',
    '    return frag;',
    '}'
].join('\n');

function generateFullChatbotHTML(pageData = {}, robotName = 'Assistente IA', customInstructions = '', apiKey = '', whitelabel = {}, publicContext = {}) {
    const rawRobotName = String(robotName || 'Assistente IA');
    const escapedPageData = serializeJsonForScript(pageData || {});
    const safeRobotName = escapeForJS(rawRobotName);
    const safeInstructions = escapeForJS(customInstructions || '');
    const safeShortCode = escapeForJS(publicContext?.shortCode || '');
    const safePublicChatToken = escapeForJS(publicContext?.publicChatToken || '');
    const safeServerCalHash = escapeForJS(publicContext?.calHash || '');

    // 🎨 Cores do whitelabel validadas estritamente por allowlist hexadecimal
    const primaryColor = sanitizeHexColor(whitelabel.primaryColor, '#3b82f6');
    const secondaryColor = sanitizeHexColor(whitelabel.secondaryColor, '#1e40af');
    const bgPrimary = sanitizeHexColor(whitelabel.primaryColor, '#667eea');
    const bgSecondary = sanitizeHexColor(whitelabel.secondaryColor, '#764ba2');

    // 🎨 BUG-FIX-001: Logo e nome da empresa do whitelabel com sanitização/escape contextual
    const logoUrl = sanitizeSafeHttpUrl(whitelabel.logoUrl, { allowRelativeStatic: true });
    const companyBrand = String(whitelabel.companyName || 'LinkMágico');
    // BUG-FIX-001: Usar companyName como nome exibido no header quando configurado
    const headerTitle = String(whitelabel.companyName || rawRobotName);
    const pageTitle = `${companyBrand} - ${rawRobotName}`;

    // 🎯 BUG-FIX-005: Mensagem de saudação configurável
    const welcomeMessage = String(whitelabel.welcomeMessage || `Olá! Sou ${rawRobotName}, estou aqui para tirar todas as suas dúvidas. Como posso ajudar você hoje?`);

    const safeHtmlRobotName = escapeHtml(rawRobotName);
    const safeHtmlCompanyBrand = escapeHtml(companyBrand);
    const safeHtmlHeaderTitle = escapeHtml(headerTitle);
    const safeHtmlPageTitle = escapeHtml(pageTitle);
    const safeHtmlWelcomeMessage = escapeHtml(welcomeMessage);
    const safeAttrLogoUrl = escapeHtml(logoUrl);

    // ⚡ Widget Viral: Powered by badge
    const showPoweredBy = whitelabel.showPoweredBy !== false;

    // Gerar botões fixos com contatos
    const contatos = pageData.contatos || {
        telefone: [],
        whatsapp: [],
        email: [],
        site: [pageData.url || ''],
        endereco: []
    };

    const botoesFixos = gerarBotoesFixos(contatos, rawRobotName);

    return `<!doctype html>
<html lang="pt-BR">
<head>
    <meta charset="utf-8"/>
    <meta name="viewport" content="width=device-width,initial-scale=1"/>
    <title>${safeHtmlPageTitle}</title>
    <meta name="description" content="Chatbot IA - ${safeHtmlRobotName}"/>
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap" rel="stylesheet">
    <link href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css" rel="stylesheet">
    <style>
        *{margin:0;padding:0;box-sizing:border-box}
        body{font-family:'Inter',sans-serif;background:linear-gradient(135deg,${bgPrimary} 0%,${bgSecondary} 100%);min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
        .chat-container{width:100%;max-width:800px;height:90vh;background:white;border-radius:20px;box-shadow:0 20px 60px rgba(0,0,0,0.15);display:flex;flex-direction:column;overflow:hidden}
        .chat-header{background:linear-gradient(135deg,${primaryColor} 0%,${secondaryColor} 100%);color:white;padding:20px;text-align:center;position:relative}
        .chat-header img.wl-logo{max-width:140px;max-height:50px;margin-bottom:8px;object-fit:contain}
        .chat-header h1{font-size:1.5rem;font-weight:600}
        .chat-header .subtitle{font-size:0.9rem;opacity:0.9;margin-top:5px}
        .chat-messages{flex:1;padding:20px;overflow-y:auto;display:flex;flex-direction:column;gap:15px;background:#f8fafc}
        .cta-link{display:inline-block;background:linear-gradient(135deg,${primaryColor} 0%,${secondaryColor} 100%);color:white!important;text-decoration:none;padding:10px 20px;border-radius:25px;font-weight:600;margin:8px 4px;transition:all .3s;box-shadow:0 4px 12px rgba(0,0,0,0.15);cursor:pointer}
        .cta-link:hover{transform:translateY(-2px);box-shadow:0 6px 20px rgba(0,0,0,0.2)}
        .chat-message{max-width:70%;padding:15px;border-radius:15px;font-size:0.95rem;line-height:1.4}
        .chat-message.user{background:linear-gradient(135deg,${primaryColor} 0%,${secondaryColor} 100%);color:white;align-self:flex-end;border-bottom-right-radius:5px}
        .chat-message.bot{background:#f1f5f9;color:#334155;align-self:flex-start;border-bottom-left-radius:5px}
        .chat-input-container{padding:20px;background:white;border-top:1px solid #e2e8f0;display:flex;gap:10px}
        .chat-input{flex:1;border:1px solid #e2e8f0;border-radius:25px;padding:12px 20px;font-size:0.95rem;outline:none;transition:all 0.3s}
        .chat-input:focus{border-color:${primaryColor};box-shadow:0 0 0 3px rgba(59,130,246,0.1)}
        .send-button{background:linear-gradient(135deg,${primaryColor} 0%,${secondaryColor} 100%);border:none;border-radius:50%;width:50px;height:50px;color:white;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:all 0.3s}
        .send-button:hover{transform:scale(1.05);box-shadow:0 5px 15px rgba(59,130,246,0.4)}
        .send-button:disabled{opacity:0.6;cursor:not-allowed;transform:none}
        .attach-button{background:transparent;border:1px solid #e2e8f0;border-radius:10px;width:44px;height:44px;display:flex;align-items:center;justify-content:center;cursor:pointer;color:#64748b;font-size:16px}
        .attach-button:hover{background:#f1f5f9;border-color:#cbd5e1;color:#3b82f6}
        .attach-button:disabled{opacity:.6;cursor:not-allowed}
        .lm-attach-preview{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
        .lm-chip{display:flex;align-items:center;gap:6px;padding:6px 10px;border:1px solid #e2e8f0;border-radius:999px;font-size:12px;background:#f8fafc}
        .lm-chip button{border:none;background:transparent;cursor:pointer;color:#ef4444;font-size:14px;padding:0 4px}
        .typing-indicator{display:none;align-items:center;gap:5px;color:#64748b;font-size:0.9rem;margin-top:10px}
        .typing-dot{width:8px;height:8px;background:#64748b;border-radius:50%;animation:typing 1.4s infinite}
        .typing-dot:nth-child(2){animation-delay:0.2s}
        .typing-dot:nth-child(3){animation-delay:0.4s}
        @keyframes typing{0%,60%,100%{transform:translateY(0)}30%{transform:translateY(-5px)}}
        .lead-form{background:white;padding:25px;margin:20px;border-radius:15px;box-shadow:0 8px 25px rgba(0,0,0,0.1);text-align:center}
        .lead-form h3{color:${secondaryColor};margin-bottom:10px}
        .lead-form p{color:#64748b;margin-bottom:20px}
        .lead-form input{width:100%;padding:15px;margin-bottom:15px;border:2px solid #e2e8f0;border-radius:10px;font-size:1rem;transition:all 0.3s}
        .lead-form input:focus{border-color:${primaryColor};box-shadow:0 0 0 3px rgba(59,130,246,0.1)}
        .lead-form button{width:100%;background:linear-gradient(135deg,${primaryColor} 0%,${secondaryColor} 100%);color:white;border:none;padding:15px;border-radius:10px;cursor:pointer;font-size:1.1rem;font-weight:600;transition:all 0.3s}
        .lead-form button:hover{transform:translateY(-2px);box-shadow:0 8px 20px rgba(59,130,246,0.3)}
        .contact-buttons{display:flex;gap:10px;margin-top:15px;flex-wrap:wrap}
        .contact-button{flex:1;min-width:120px;background:#f1f5f9;border:1px solid #e2e8f0;border-radius:8px;padding:12px;text-align:center;cursor:pointer;transition:all 0.3s;text-decoration:none;color:#334155;font-size:0.9rem;display:flex;align-items:center;justify-content:center;gap:5px}
        .contact-button:hover{background:${primaryColor};color:white;transform:translateY(-2px)}
        .lm-botoes-fixos a, .lm-botoes-fixos button { font-size: 0.85rem; }
        .sched-calendar{background:#f0f9ff;border:2px solid #3b82f6;border-radius:16px;padding:16px;margin:10px 0;max-width:100%}
        .sched-calendar h4{color:#1e40af;margin:0 0 12px 0;font-size:1rem;text-align:center}
        .sched-days{display:flex;gap:6px;overflow-x:auto;padding:4px 0;margin-bottom:12px}
        .sched-day-btn{background:#e0e7ff;color:#3730a3;border:2px solid transparent;border-radius:10px;padding:8px 12px;cursor:pointer;font-size:0.8rem;font-weight:600;white-space:nowrap;transition:all .2s;min-width:70px;text-align:center}
        .sched-day-btn:hover{background:#c7d2fe;transform:translateY(-1px)}
        .sched-day-btn.active{background:#3b82f6;color:white;border-color:#1d4ed8;box-shadow:0 2px 8px rgba(59,130,246,0.4)}
        .sched-times{display:flex;flex-wrap:wrap;gap:6px}
        .sched-time-btn{background:white;color:#1e40af;border:1px solid #93c5fd;border-radius:8px;padding:8px 14px;cursor:pointer;font-size:0.85rem;font-weight:500;transition:all .2s}
        .sched-time-btn:hover{background:#3b82f6;color:white;transform:translateY(-1px);box-shadow:0 2px 6px rgba(59,130,246,0.3)}
        .sched-confirm{background:linear-gradient(135deg,#10b981,#059669);color:white;border:none;border-radius:10px;padding:12px 24px;font-size:1rem;font-weight:600;cursor:pointer;margin-top:12px;width:100%;transition:all .2s}
        .sched-confirm:hover{transform:translateY(-1px);box-shadow:0 4px 12px rgba(16,185,129,0.4)}
        .sched-confirm:disabled{opacity:0.5;cursor:not-allowed;transform:none}
        .sched-selected{background:#ecfdf5;border:1px solid #10b981;border-radius:8px;padding:8px 12px;margin-top:8px;color:#065f46;font-size:0.9rem;text-align:center}
        .sched-loading{text-align:center;color:#64748b;padding:20px;font-size:0.9rem}
        @media (max-width:768px){.chat-container{height:100vh;border-radius:0}.chat-message{max-width:85%}.lead-form{margin:10px;padding:20px}.contact-button{min-width:100px;font-size:0.8rem}.lm-botoes-fixos{padding:10px !important}.lm-botoes-fixos a, .lm-botoes-fixos button{padding:10px 15px !important;font-size:0.8rem !important}.sched-day-btn{min-width:60px;padding:6px 8px;font-size:0.75rem}}
        .lm-powered-by{text-align:center;padding:8px 16px;background:rgba(0,0,0,0.03);border-top:1px solid rgba(0,0,0,0.06);flex-shrink:0}
        .lm-powered-by a{color:#94a3b8;text-decoration:none;font-size:0.72rem;font-weight:500;letter-spacing:0.02em;transition:color .2s;display:inline-flex;align-items:center;gap:4px}
        .lm-powered-by a:hover{color:#7c3aed}
        /* 🔥 WARMING SCREEN — Tela de aquecimento pré-formulário */
        .warming-screen{display:flex;flex-direction:column;align-items:center;justify-content:center;padding:30px 24px;text-align:center;flex:1;overflow-y:auto;animation:warmingFadeIn 0.6s ease-out}
        @keyframes warmingFadeIn{from{opacity:0;transform:translateY(20px)}to{opacity:1;transform:translateY(0)}}
        .warming-emoji{font-size:3.5rem;margin-bottom:12px;animation:warmingPulse 2s infinite}
        @keyframes warmingPulse{0%,100%{transform:scale(1)}50%{transform:scale(1.1)}}
        .warming-headline{font-size:1.35rem;font-weight:800;color:#1e293b;margin-bottom:8px;line-height:1.3}
        .warming-subtitle{font-size:0.92rem;color:#64748b;margin-bottom:24px;line-height:1.5;max-width:320px}
        .warming-benefits{text-align:left;width:100%;max-width:320px;margin-bottom:24px}
        .warming-benefit{display:flex;align-items:flex-start;gap:10px;padding:10px 14px;margin-bottom:8px;background:rgba(59,130,246,0.06);border-radius:12px;transition:transform 0.2s}
        .warming-benefit:hover{transform:translateX(4px)}
        .warming-benefit-icon{font-size:1.2rem;flex-shrink:0;margin-top:1px}
        .warming-benefit-text{font-size:0.88rem;color:#334155;font-weight:500;line-height:1.4}
        .warming-social{display:flex;align-items:center;justify-content:center;gap:6px;margin-bottom:20px;color:#64748b;font-size:0.8rem}
        .warming-social-dot{width:8px;height:8px;background:#10b981;border-radius:50%;animation:warmingDot 1.5s infinite}
        @keyframes warmingDot{0%,100%{opacity:1}50%{opacity:0.4}}
        .warming-cta{width:100%;max-width:320px;background:linear-gradient(135deg,${primaryColor} 0%,${secondaryColor} 100%);color:white;border:none;padding:16px 24px;border-radius:14px;font-size:1.1rem;font-weight:700;cursor:pointer;transition:all 0.3s;box-shadow:0 4px 15px rgba(59,130,246,0.3);display:flex;align-items:center;justify-content:center;gap:8px}
        .warming-cta:hover{transform:translateY(-2px);box-shadow:0 8px 25px rgba(59,130,246,0.4)}
        .warming-cta:active{transform:translateY(0)}
        .warming-skip{background:none;border:none;color:#94a3b8;font-size:0.78rem;margin-top:12px;cursor:pointer;transition:color 0.2s;padding:8px}
        .warming-skip:hover{color:#64748b}
        @media (max-width:768px){.warming-screen{padding:20px 16px}.warming-headline{font-size:1.15rem}.warming-cta{font-size:1rem;padding:14px 20px}}
        /* 🎯 CHAT FIRST — Captura inline dentro do chat */
        .inline-capture{background:linear-gradient(135deg,#f0f9ff 0%,#e8f4fd 100%);border:1px solid #bae6fd;border-radius:16px;padding:18px 16px;margin:8px 0;max-width:90%;align-self:flex-start;animation:inlineCaptureIn 0.5s ease-out}
        @keyframes inlineCaptureIn{from{opacity:0;transform:translateY(10px) scale(0.95)}to{opacity:1;transform:translateY(0) scale(1)}}
        .inline-capture-msg{font-size:0.9rem;color:#1e40af;font-weight:500;margin-bottom:12px;line-height:1.4}
        .inline-capture input{width:100%;padding:10px 14px;margin-bottom:8px;border:1.5px solid #e2e8f0;border-radius:10px;font-size:0.9rem;font-family:'Inter',sans-serif;transition:border-color 0.2s;background:white}
        .inline-capture input:focus{border-color:${primaryColor};outline:none;box-shadow:0 0 0 3px rgba(59,130,246,0.1)}
        .inline-capture input::placeholder{color:#94a3b8}
        .inline-capture-actions{display:flex;gap:8px;margin-top:4px}
        .inline-capture-submit{flex:1;background:linear-gradient(135deg,${primaryColor} 0%,${secondaryColor} 100%);color:white;border:none;padding:10px 16px;border-radius:10px;font-size:0.88rem;font-weight:600;cursor:pointer;transition:all 0.2s;font-family:'Inter',sans-serif}
        .inline-capture-submit:hover{transform:translateY(-1px);box-shadow:0 4px 12px rgba(59,130,246,0.3)}
        .inline-capture-dismiss{background:none;border:none;color:#94a3b8;font-size:0.78rem;cursor:pointer;padding:8px 12px;transition:color 0.2s;font-family:'Inter',sans-serif;white-space:nowrap}
        .inline-capture-dismiss:hover{color:#64748b}
    </style>
</head>
<body>
    <div class="chat-container">
        <div class="chat-header">
            ${logoUrl ? `<img class="wl-logo" src="${safeAttrLogoUrl}" alt="${safeHtmlCompanyBrand}" onerror="this.style.display='none'">` : ''}
            <h1>${safeHtmlHeaderTitle}</h1>
            <div class="subtitle">Estou aqui para tirar todas as suas dúvidas</div>
        </div>
        ${botoesFixos}
        <!-- 🔥 WARMING SCREEN — Tela de aquecimento pré-formulário (FEATURE_WARMING_SCREEN) -->
        <div class="warming-screen" id="warmingScreen">
            <div class="warming-emoji">🤖</div>
            <div class="warming-headline">Assistente Virtual ${companyBrand !== 'LinkMágico' ? safeHtmlCompanyBrand : ''}</div>
            <div class="warming-subtitle">Olá! Sou o assistente virtual ${companyBrand !== 'LinkMágico' ? 'da ' + safeHtmlCompanyBrand : ''}. Estou aqui para te ajudar de forma rápida e personalizada.</div>
            <div class="warming-benefits">
                <div class="warming-benefit"><span class="warming-benefit-icon">💬</span><span class="warming-benefit-text">Tire suas dúvidas instantaneamente</span></div>
                <div class="warming-benefit"><span class="warming-benefit-icon">🎯</span><span class="warming-benefit-text">Receba orientações personalizadas</span></div>
                <div class="warming-benefit"><span class="warming-benefit-icon">⚡</span><span class="warming-benefit-text">Atendimento 24h, rápido e eficiente</span></div>
            </div>
            <div class="warming-social"><span class="warming-social-dot"></span> Atendimento ao vivo agora</div>
            <button class="warming-cta" id="warmingCta">💬 Iniciar Conversa</button>
        </div>
        <div class="lead-form" id="leadForm" style="display:none">
            <h3>🎯 Quase lá!</h3>
            <p>Seus dados para uma experiência ainda melhor</p>
            <input type="text" id="leadName" placeholder="Seu nome completo">
            <input type="email" id="leadEmail" placeholder="Seu melhor email" required>
            <input type="tel" id="leadPhone" placeholder="Seu WhatsApp (opcional)">
            <button id="startChat"><i class="fas fa-comments" style="margin-right:8px"></i> Iniciar Conversa</button>
        </div>
        <div class="chat-messages" id="chatMessages" style="display:none">
            <div class="chat-message bot">${safeHtmlWelcomeMessage}</div>
        </div>
        <div class="chat-input-container" id="chatInputContainer" style="display:none">
            <input type="file" id="lmFileInput" multiple accept="image/jpeg,image/png,image/webp,application/pdf" hidden>
            <div class="lm-attach-preview" id="lmAttachPreview" style="display:none"></div>
            <button class="attach-button" id="lmAttachButton" type="button" title="Anexar arquivo"><i class="fas fa-paperclip"></i></button>
            <input type="text" class="chat-input" id="messageInput" placeholder="Digite sua mensagem..." autocomplete="off">
            <button class="send-button" id="sendButton"><i class="fas fa-paper-plane"></i></button>
        </div>
        <div class="typing-indicator" id="typingIndicator">
            <span>Digitando</span>
            <div class="typing-dot"></div>
            <div class="typing-dot"></div>
            <div class="typing-dot"></div>
        </div>
        ${showPoweredBy !== false ? '<div class="lm-powered-by"><a href="https://linkmagico.app.br/signup.html?ref=chatbot" target="_blank" rel="noopener noreferrer">\u26a1 Powered by LinkMágico</a></div>' : ''}
    </div>
    <script>
        const pageData = ${escapedPageData};
        const robotName = "${safeRobotName}";
        const customInstructions = "${safeInstructions}";
        const chatMessages = document.getElementById('chatMessages');
        const messageInput = document.getElementById('messageInput');
        const sendButton = document.getElementById('sendButton');
        const typingIndicator = document.getElementById('typingIndicator');
        const leadForm = document.getElementById('leadForm');
        const chatInputContainer = document.getElementById('chatInputContainer');
        const lmFileInput = document.getElementById('lmFileInput');
        const lmAttachPreview = document.getElementById('lmAttachPreview');
        const lmAttachButton = document.getElementById('lmAttachButton');
        const startChatBtn = document.getElementById('startChat');
        let leadId = null;
        const publicShortCode = "${safeShortCode}";
        const publicChatToken = "${safePublicChatToken}";
        let cachedCalendarHash = "${safeServerCalHash}";
        const currentApiKey = "";
        try {
            if (window.location.search && window.location.search.indexOf('apiKey=') !== -1 && window.history && window.history.replaceState) {
                var cleanSearch = new URLSearchParams(window.location.search);
                cleanSearch.delete('apiKey');
                var nextUrl = window.location.pathname + (cleanSearch.toString() ? '?' + cleanSearch.toString() : '') + window.location.hash;
                window.history.replaceState({}, document.title, nextUrl);
            }
        } catch(e) {}
        function _getPublicAuthPayload() {
            var payload = {};
            if (publicShortCode) payload.shortCode = publicShortCode;
            if (publicChatToken) payload.publicChatToken = publicChatToken;
            return payload;
        }
        function _getCleanOriginUrl() {
            try {
                var u = new URL(window.location.href);
                u.searchParams.delete('apiKey');
                return u.toString();
            } catch(e) {
                return window.location.origin + window.location.pathname;
            }
        }
        // 🔥 [V9.6] conversationId FIXO por sessão (antes era Date.now() por mensagem, quebrando contexto)
        const sessionConversationId = 'chatbot_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8);
        const sessionVisitorId = 'visitor_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8);
        const chatVendedorStoreMaxAttachments = 3;
        const chatVendedorStoreMaxFileSize = 10 * 1024 * 1024;
        let selectedAttachments = [];
        let agendamentoAtivo = false;
        let schedSlots = null;
        let schedSelectedDate = null;
        let schedSelectedTime = null;

        // 🎯 CHAT FIRST — Feature flag controlada pelo servidor
        const CHAT_FIRST = ${_chatFirstEnabled ? 'true' : 'false'};
        let inlineCaptureShown = false;
        let inlineCaptured = false;

        // ═══ FLUXO DE ENTRADA — Bypass da warming screen (V8.1) ═══
        // FIX-WARM-001: Warming screen removida — chat inicia direto
        // A captura de dados agora é feita de forma conversacional (inline capture)
        // HTML/CSS da warming mantido para reversibilidade via SKIP_WARMING = false
        const SKIP_WARMING = true; // Feature flag: false = volta ao comportamento antigo
        try {
            const warmingScreen = document.getElementById('warmingScreen');
            const warmingCta = document.getElementById('warmingCta');

            if (SKIP_WARMING) {
                // ── Bypass total: esconde warming, inicia chat direto ──
                try {
                    if (warmingScreen) warmingScreen.style.display = 'none';
                    if (CHAT_FIRST) {
                        if (chatMessages) chatMessages.style.display = 'flex';
                        if (chatInputContainer) chatInputContainer.style.display = 'flex';
                        if (messageInput) setTimeout(function() { messageInput.focus(); }, 300);
                    } else {
                        // Legado: pula warming E pula formulário — vai direto pro chat
                        if (chatMessages) chatMessages.style.display = 'flex';
                        if (chatInputContainer) chatInputContainer.style.display = 'flex';
                        if (messageInput) setTimeout(function() { messageInput.focus(); }, 300);
                    }
                } catch(bypassErr) {
                    console.warn('[WARM] Bypass fallback:', bypassErr.message);
                }
            } else if (CHAT_FIRST) {
                // ── Comportamento antigo Chat First (warming → chat) ──
                function startChatFirst() {
                    try {
                        if (warmingScreen) warmingScreen.style.display = 'none';
                        if (chatMessages) chatMessages.style.display = 'flex';
                        if (chatInputContainer) chatInputContainer.style.display = 'flex';
                        if (messageInput) setTimeout(function() { messageInput.focus(); }, 300);
                    } catch(e) {}
                }
                if (warmingCta) warmingCta.addEventListener('click', startChatFirst);
                if (!warmingScreen || !warmingCta) startChatFirst();
            } else {
                // ── Comportamento antigo Legado (warming → formulário) ──
                function showLeadForm() {
                    try {
                        if (warmingScreen) warmingScreen.style.display = 'none';
                        if (leadForm) leadForm.style.display = 'block';
                    } catch(e) {}
                }
                if (warmingCta) warmingCta.addEventListener('click', showLeadForm);
                if (!warmingScreen || !warmingCta) {
                    if (leadForm) leadForm.style.display = 'block';
                }
            }
        } catch(warmingErr) {
            try {
                if (CHAT_FIRST) {
                    document.getElementById('chatMessages').style.display = 'flex';
                    document.getElementById('chatInputContainer').style.display = 'flex';
                } else {
                    document.getElementById('leadForm').style.display = 'block';
                }
            } catch(e) {}
        }

        // SAFE PATCH - SCHED-010: Função para criar calendário visual
        function iniciarAgendamento() {
            // Injetar calendário diretamente na conversa
            addCalendarWidget();
        }

        async function addCalendarWidget() {
            const calDiv = document.createElement('div');
            calDiv.className = 'chat-message bot';
            calDiv.innerHTML = '<div class="sched-calendar"><div class="sched-loading">📅 Carregando horários disponíveis...</div></div>';
            chatMessages.appendChild(calDiv);
            chatMessages.scrollTop = chatMessages.scrollHeight;

            try {
                // Buscar slots disponíveis
                const calHash = await getCalendarHash();
                let slotsData;
                if (calHash) {
                    const resp = await fetch('/api/public/availability/' + calHash);
                    slotsData = await resp.json();
                }
                if (!slotsData || !slotsData.success || !slotsData.slots || slotsData.slots.length === 0) {
                    // Fallback: enviar mensagem de texto como antes
                    calDiv.querySelector('.sched-calendar').innerHTML = '<div class="sched-loading">📅 Nenhum horário configurado. Entre em contato diretamente.</div>';
                    return;
                }
                schedSlots = slotsData.slots;
                renderCalendarWidget(calDiv.querySelector('.sched-calendar'));
            } catch (e) {
                calDiv.querySelector('.sched-calendar').innerHTML = '<div class="sched-loading">⚠️ Erro ao carregar calendário. Tente novamente.</div>';
            }
        }

        async function getCalendarHash() {
            return cachedCalendarHash || null;
        }

        function renderCalendarWidget(container) {
            if (!schedSlots || schedSlots.length === 0) {
                container.innerHTML = '<div class="sched-loading">Nenhum horário disponível</div>';
                return;
            }
            let html = '<h4>📅 Escolha um dia</h4>';
            html += '<div class="sched-days">';
            schedSlots.forEach(function(day, i) {
                var dateObj = new Date(day.date + 'T12:00:00');
                var shortDate = String(dateObj.getDate()).padStart(2,'0') + '/' + String(dateObj.getMonth()+1).padStart(2,'0');
                html += '<button class="sched-day-btn" data-idx="' + i + '" onclick="selectSchedDay(' + i + ')">' + day.dayName.substring(0,3) + '<br>' + shortDate + '</button>';
            });
            html += '</div>';
            html += '<div id="sched-times-area"></div>';
            html += '<div id="sched-selection"></div>';
            html += '<button class="sched-confirm" id="sched-confirm-btn" disabled onclick="confirmScheduling()">✅ Confirmar Agendamento</button>';
            container.innerHTML = html;
        }

        function selectSchedDay(idx) {
            schedSelectedDate = schedSlots[idx];
            schedSelectedTime = null;
            document.querySelectorAll('.sched-day-btn').forEach(function(b) { b.classList.remove('active'); });
            var activeBtn = document.querySelector('.sched-day-btn[data-idx="' + idx + '"]');
            if (activeBtn) activeBtn.classList.add('active');
            var area = document.getElementById('sched-times-area');
            var html = '<div class="sched-times">';
            schedSelectedDate.times.forEach(function(time, ti) {
                html += '<button class="sched-time-btn" data-time="' + time + '">' + time + '</button>';
            });
            html += '</div>';
            area.innerHTML = html;
            area.querySelectorAll('.sched-time-btn').forEach(function(b) {
                b.addEventListener('click', function() { selectSchedTime(this, this.getAttribute('data-time')); });
            });
            document.getElementById('sched-selection').innerHTML = '';
            document.getElementById('sched-confirm-btn').disabled = true;
        }

        function selectSchedTime(btn, time) {
            schedSelectedTime = time;
            document.querySelectorAll('.sched-time-btn').forEach(function(b) { b.style.background = 'white'; b.style.color = '#1e40af'; });
            btn.style.background = '#3b82f6';
            btn.style.color = 'white';
            document.getElementById('sched-selection').innerHTML = '<div class="sched-selected">📅 ' + schedSelectedDate.dayName + ' ' + schedSelectedDate.date.split('-').reverse().join('/') + ' às ' + time + '</div>';
            document.getElementById('sched-confirm-btn').disabled = false;
        }

        // SAFE PATCH - SCHED-LEAD-001: Todo agendamento exige lead válido
        // Reutiliza /api/capture-lead (syncLeadToCRM → pipeline → follow-up)
        // Zero duplicação de lógica, zero alteração no backend
        async function confirmScheduling() {
            if (!schedSelectedDate || !schedSelectedTime) return;
            var btn = document.getElementById('sched-confirm-btn');
            btn.disabled = true;
            btn.textContent = '⏳ Confirmando...';

            try {
                // Se não tem lead capturado, interceptar e pedir dados antes de agendar
                if (!leadId) {
                    btn.textContent = '✅ Confirmar Agendamento';
                    btn.disabled = true;

                    // Verificar se já existe um formulário de captura para agendamento ativo
                    if (document.getElementById('schedCaptureForm')) return;

                    var captureDiv = document.createElement('div');
                    captureDiv.className = 'inline-capture';
                    captureDiv.id = 'schedCaptureForm';
                    captureDiv.innerHTML = '<div class="inline-capture-msg">📋 Para confirmar seu agendamento, precisamos do seu contato:</div>'
                        + '<input type="text" id="schedCaptureName" placeholder="Seu nome">'
                        + '<input type="tel" id="schedCapturePhone" placeholder="Seu WhatsApp (obrigatório)">'
                        + '<input type="email" id="schedCaptureEmail" placeholder="Seu email (opcional)">'
                        + '<div class="inline-capture-actions">'
                        + '<button class="inline-capture-submit" id="schedCaptureSubmit">📅 Confirmar Agendamento</button>'
                        + '</div>';

                    // Inserir logo após o calendário
                    var calendarEl = btn.parentElement;
                    if (calendarEl) {
                        calendarEl.appendChild(captureDiv);
                    } else {
                        chatMessages.appendChild(captureDiv);
                    }
                    chatMessages.scrollTop = chatMessages.scrollHeight;

                    // Handler do botão de captura + agendamento
                    document.getElementById('schedCaptureSubmit').addEventListener('click', async function() {
                        var nm = document.getElementById('schedCaptureName').value.trim();
                        var ph = document.getElementById('schedCapturePhone').value.trim();
                        var em = document.getElementById('schedCaptureEmail').value.trim();

                        // Validação: WhatsApp obrigatório
                        if (!ph) {
                            document.getElementById('schedCapturePhone').style.borderColor = '#ef4444';
                            document.getElementById('schedCapturePhone').focus();
                            return;
                        }

                        this.disabled = true;
                        this.textContent = '⏳ Registrando e agendando...';

                        try {
                            // 1. Capturar lead via endpoint existente (syncLeadToCRM incluso)
                            var captureResp = await fetch('/api/capture-lead', {
                                method: 'POST',
                                headers: {'Content-Type':'application/json'},
                                body: JSON.stringify(Object.assign({
                                    nome: nm || 'Não informado',
                                    email: em || 'Não informado',
                                    telefone: ph || 'Não informado',
                                    url_origem: _getCleanOriginUrl(),
                                    robotName: robotName,
                                    conversationId: sessionConversationId
                                }, _getPublicAuthPayload()))
                            });
                            var captureData = await captureResp.json();

                            if (!captureData.success) {
                                this.textContent = '📅 Confirmar Agendamento';
                                this.disabled = false;
                                return;
                            }

                            // 2. Atualizar leadId global
                            leadId = captureData.lead.id;
                            inlineCaptured = true;
                            console.log('📅 [SCHED-LEAD-001] Lead capturado para agendamento: ' + leadId);

                            // 3. Retroactive sync — vincular mensagens pré-captura ao lead
                            try {
                                var prevMsgs = [];
                                var allMsgDivs = chatMessages.querySelectorAll('.chat-message');
                                allMsgDivs.forEach(function(div) {
                                    if (div.classList.contains('inline-capture')) return;
                                    prevMsgs.push({ message: div.textContent.trim().substring(0, 500), isUser: div.classList.contains('user') });
                                });
                                if (prevMsgs.length > 0) {
                                    fetch('/api/link-conversation', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(Object.assign({ leadId: leadId, conversationId: sessionConversationId, messages: prevMsgs }, _getPublicAuthPayload())) }).catch(function(){});
                                }
                            } catch(syncErr) { console.warn('Sync err:', syncErr); }

                            // 4. Agora sim, fazer o booking com leadId válido
                            var calHash = await getCalendarHash();
                            var bookResp = await fetch('/api/public/book/' + calHash, {
                                method: 'POST',
                                headers: {'Content-Type':'application/json'},
                                body: JSON.stringify({
                                    name: nm || 'Não informado',
                                    email: em || 'Não informado',
                                    phone: ph || '',
                                    leadId: leadId,
                                    date: schedSelectedDate.date,
                                    time: schedSelectedTime,
                                    notes: 'Agendado via calendário do chatbot'
                                })
                            });
                            var bookData = await bookResp.json();

                            if (bookData.success) {
                                captureDiv.innerHTML = '<div class="inline-capture-msg" style="color:#059669;margin:0">✅ Contato registrado e agendamento confirmado!</div>';
                                btn.textContent = '✅ Agendamento Confirmado!';
                                btn.style.background = '#059669';
                                addMessage('✅ **Agendamento confirmado!** ' + schedSelectedDate.dayName + ' ' + schedSelectedDate.date.split('-').reverse().join('/') + ' às ' + schedSelectedTime + '. Nossa equipe entrará em contato para confirmar. 🎉', false);
                                setTimeout(function() { captureDiv.style.display = 'none'; }, 3000);
                            } else {
                                this.textContent = '📅 Confirmar Agendamento';
                                this.disabled = false;
                            }
                        } catch(err) {
                            console.error('📅 [SCHED-LEAD-001] Erro:', err);
                            this.textContent = '📅 Confirmar Agendamento';
                            this.disabled = false;
                        }
                    });
                    return; // Aguardar preenchimento do formulário
                }

                // Lead já existe — prosseguir direto com o agendamento
                var calHash = await getCalendarHash();
                var resp = await fetch('/api/public/book/' + calHash, {
                    method: 'POST',
                    headers: {'Content-Type':'application/json'},
                    body: JSON.stringify({
                        name: '',
                        email: '',
                        phone: '',
                        leadId: leadId,
                        date: schedSelectedDate.date,
                        time: schedSelectedTime,
                        notes: 'Agendado via calendário do chatbot'
                    })
                });
                var data = await resp.json();
                if (data.success) {
                    btn.textContent = '✅ Agendamento Confirmado!';
                    btn.style.background = '#059669';
                    addMessage('✅ **Agendamento confirmado!** ' + schedSelectedDate.dayName + ' ' + schedSelectedDate.date.split('-').reverse().join('/') + ' às ' + schedSelectedTime + '. Nossa equipe entrará em contato para confirmar. 🎉', false);
                } else {
                    btn.textContent = '❌ Erro - Tente novamente';
                    btn.disabled = false;
                }
            } catch(e) {
                btn.textContent = '❌ Erro - Tente novamente';
                btn.disabled = false;
            }
        }

        // Capturar lead
        startChatBtn.addEventListener('click', async function() {
            const name = document.getElementById('leadName').value.trim();
            const email = document.getElementById('leadEmail').value.trim();
            const phone = document.getElementById('leadPhone').value.trim();
            if (!email) {
                alert('Por favor, informe seu email');
                return;
            }
            try {
                const response = await fetch('/api/capture-lead', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(Object.assign({
                        nome: name || 'Não informado',
                        email: email,
                        telefone: phone || 'Não informado',
                        url_origem: _getCleanOriginUrl(),
                        robotName: robotName
                    }, _getPublicAuthPayload()))
                });
                const data = await response.json();
                if (data.success) {
                    leadId = data.lead.id;
                    leadForm.style.display = 'none';
                    chatMessages.style.display = 'flex';
                    chatInputContainer.style.display = 'flex';
                    addMessage(\`${process.env.FEATURE_CLEAN_CHAT_V2 === 'true' ? "Oi" + "${name ? ', ' + name : ''}" + "! Como posso ajudar?" : "Olá ${name || 'amigo'}! É um prazer ter você aqui. Como posso ajudar você hoje?"}\`, false);
                    messageInput.focus();
                }
            } catch (error) {
                console.error('Erro ao capturar lead:', error);
                alert('Erro ao processar. Tente novamente.');
            }
        });

        // ═══ 🎯 CHAT FIRST — Captura inline (dentro do chat, não-bloqueante) ═══
        function showInlineCapture(captureMessage) {
            if (inlineCaptureShown || inlineCaptured || !CHAT_FIRST) return;
            inlineCaptureShown = true;
            var captureDiv = document.createElement('div');
            captureDiv.className = 'inline-capture';
            captureDiv.innerHTML = '<div class="inline-capture-msg">' + (captureMessage || 'Posso guardar seu contato para continuarmos depois?') + '</div>'
                + '<input type="text" id="inlineName" placeholder="Seu nome">'
                + '<input type="tel" id="inlinePhone" placeholder="Seu WhatsApp">'
                + '<input type="email" id="inlineEmail" placeholder="Seu email (opcional)">'
                + '<div class="inline-capture-actions">'
                + '<button class="inline-capture-submit" id="inlineCaptureSubmit">Registrar contato</button>'
                + '<button class="inline-capture-dismiss" id="inlineCaptureDismiss">Continuar sem informar</button>'
                + '</div>';
            chatMessages.appendChild(captureDiv);
            chatMessages.scrollTop = chatMessages.scrollHeight;
            document.getElementById('inlineCaptureSubmit').addEventListener('click', async function() {
                var nm = document.getElementById('inlineName').value.trim();
                var ph = document.getElementById('inlinePhone').value.trim();
                var em = document.getElementById('inlineEmail').value.trim();
                if (!ph && !em) { document.getElementById('inlinePhone').style.borderColor='#ef4444'; return; }
                this.disabled = true; this.textContent = '⏳ Registrando...';
                try {
                    var r = await fetch('/api/capture-lead', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(Object.assign({ nome:nm||'Não informado', email:em||'Não informado', telefone:ph||'Não informado', url_origem:_getCleanOriginUrl(), robotName:robotName, conversationId:sessionConversationId }, _getPublicAuthPayload())) });
                    var d = await r.json();
                    if (d.success) { leadId=d.lead.id; inlineCaptured=true; captureDiv.innerHTML='<div class="inline-capture-msg" style="color:#059669;margin:0">✅ Contato registrado! Continuando...</div>'; setTimeout(function(){captureDiv.style.display="none";},3000);
                        // 🎯 CHAT FIRST: Retroactive sync — vincular mensagens pré-captura ao lead
                        try {
                            var prevMsgs = [];
                            var allMsgDivs = chatMessages.querySelectorAll('.chat-message');
                            allMsgDivs.forEach(function(div) {
                                if (div.classList.contains('inline-capture')) return;
                                prevMsgs.push({ message: div.textContent.trim().substring(0, 500), isUser: div.classList.contains('user') });
                            });
                            if (prevMsgs.length > 0) {
                                fetch('/api/link-conversation', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(Object.assign({ leadId: leadId, conversationId: sessionConversationId, messages: prevMsgs }, _getPublicAuthPayload())) }).catch(function(){});
                            }
                        } catch(syncErr) { console.warn('Sync err:', syncErr); }
                    }
                    else { this.textContent='Registrar contato'; this.disabled=false; }
                } catch(err) { this.textContent='Registrar contato'; this.disabled=false; }
            });
            document.getElementById('inlineCaptureDismiss').addEventListener('click', function() {
                captureDiv.style.display = 'none'; inlineCaptured = true;
            });
        }

        // ðŸ”¥ ANEXOS â€” abrir seletor de arquivos
        lmAttachButton.addEventListener('click', function() {
            if (lmFileInput) lmFileInput.click();
        });

        // ðŸ”¥ ANEXOS â€” selecionar arquivos e gerar preview
        lmFileInput.addEventListener('change', async function() {
            const files = Array.from(lmFileInput.files || []);
            if (files.length === 0) return;
            if (selectedAttachments.length + files.length > chatVendedorStoreMaxAttachments) {
                alert('Máximo de ' + chatVendedorStoreMaxAttachments + ' anexos por mensagem.');
                return;
            }
            for (const file of files) {
                if (file.size > chatVendedorStoreMaxFileSize) {
                    alert('Arquivo muito grande: ' + file.name + ' (máx. 10MB).');
                    continue;
                }
                const buffer = await file.arrayBuffer();
                selectedAttachments.push({ file: file, buffer: buffer, uploaded: false, id: null });
                renderAttachPreview();
            }
            lmFileInput.value = '';
        });

        function renderAttachPreview() {
            if (!lmAttachPreview) return;
            lmAttachPreview.innerHTML = '';
            if (selectedAttachments.length === 0) {
                lmAttachPreview.style.display = 'none';
                return;
            }
            lmAttachPreview.style.display = 'flex';
            selectedAttachments.forEach(function(att, idx) {
                const chip = document.createElement('div');
                chip.className = 'lm-chip';
                chip.title = att.file.name + ' (' + (att.file.size / 1024).toFixed(1) + ' KB)';
                chip.innerHTML = '<span>' + escapeHtml(att.file.name) + '</span><button type="button" data-idx="' + idx + '">×</button>';
                chip.querySelector('button').addEventListener('click', function() {
                    selectedAttachments.splice(idx, 1);
                    renderAttachPreview();
                });
                lmAttachPreview.appendChild(chip);
            });
        }

        function escapeHtml(text) {
            if (!text) return '';
            var div = document.createElement('div');
            div.textContent = text;
            return div.innerHTML;
        }

        // ðŸ”¥ ANEXOS â€” upload dos anexos selecionados antes de enviar
        async function uploadSelectedAttachments() {
            const ids = [];
            for (const att of selectedAttachments) {
                if (att.uploaded && att.id) { ids.push(att.id); continue; }
                try {
                    const resp = await fetch('/api/chat-vendedor/attachment', {
                        method: 'POST',
                        headers: Object.assign({
                            'x-visitor-id': sessionVisitorId,
                            'x-conversation-id': sessionConversationId,
                            'x-filename': att.file.name || 'anexo',
                            'x-short-code': publicShortCode,
                            'x-public-chat-token': publicChatToken
                        }),
                        body: att.buffer
                    });
                    const data = await resp.json();
                    if (!data.success || !data.attachment || !data.attachment.id) throw new Error(data.error || 'Upload falhou');
                    att.uploaded = true;
                    att.id = data.attachment.id;
                    ids.push(att.id);
                } catch (e) {
                    console.error('[ATTACH] upload error:', e);
                    throw e;
                }
            }
            return ids;
        }

        // 🎯 BUG-FIX-006/007: Processar URLs como botões CTA clicáveis
        ${PROCESS_MESSAGE_CONTENT_JS}

        function addMessage(text, isUser = false, attachments = []) {
            const messageDiv = document.createElement('div');
            messageDiv.className = 'chat-message ' + (isUser ? 'user' : 'bot');
            if (isUser) {
                messageDiv.textContent = text;
                if (attachments && attachments.length > 0) {
                    const attachDiv = document.createElement('div');
                    attachDiv.className = 'lm-attach-preview';
                    attachments.forEach(function(att) {
                        var isImage = att.mime && att.mime.indexOf('image/') === 0;
                        var chip = document.createElement('div');
                        chip.className = 'lm-chip';
                        if (isImage) {
                            chip.innerHTML = '<img src="' + escapeHtml(att.url) + '" style="width:28px;height:28px;border-radius:6px;margin-right:6px" alt="' + escapeHtml(att.name) + '"><span>' + escapeHtml(att.name) + '</span><a href="' + escapeHtml(att.url) + '" target="_blank" rel="noopener" style="margin-left:6px;color:#3b82f6;text-decoration:underline;font-size:11px">Abrir</a>';
                        } else {
                            chip.innerHTML = '<span style="margin-right:6px">ðŸ‡ªðŸ‡°</span><span>' + escapeHtml(att.name) + '</span><a href="' + escapeHtml(att.url) + '" target="_blank" rel="noopener" style="margin-left:6px;color:#3b82f6;text-decoration:underline;font-size:11px">Baixar</a>';
                        }
                        attachDiv.appendChild(chip);
                    });
                    messageDiv.appendChild(attachDiv);
                }
            } else {
                // SAFE PATCH - SCHED-011: Detectar marcador de calendário
                if (text && text.indexOf('[CALENDAR_WIDGET]') !== -1) {
                    var textPart = text.replace('[CALENDAR_WIDGET]', '');
                    messageDiv.appendChild(processMessageContent(textPart));
                    chatMessages.appendChild(messageDiv);
                    chatMessages.scrollTop = chatMessages.scrollHeight;
                    addCalendarWidget();
                    return;
                }
                messageDiv.appendChild(processMessageContent(text));
            }
            chatMessages.appendChild(messageDiv);
            chatMessages.scrollTop = chatMessages.scrollHeight;
            // 📈 CONVERSION TRACKING: Injetar tracking nos links CTA
            if (!isUser) {
                try {
                    var ctaLinks = messageDiv.querySelectorAll('a[href]');
                    ctaLinks.forEach(function(link) {
                        var href = link.getAttribute('href') || '';
                        if (href && href.startsWith('http') && !link.dataset.tracked) {
                            link.dataset.tracked = 'true';
                            var isCheckout = /checkout|pay\\.|compra|comprar|buy|assinar|hotmart|kiwify|monetizze|eduzz|stripe|pagar/i.test(href);
                            link.addEventListener('click', function() {
                                try {
                                    fetch('/api/track-conversion', {
                                        method: 'POST',
                                        headers: { 'Content-Type': 'application/json' },
                                        body: JSON.stringify(Object.assign({
                                            type: isCheckout ? 'checkout_click' : 'cta_click',
                                            url: href,
                                            leadId: leadId || null
                                        }, _getPublicAuthPayload()))
                                    }).catch(function(){});
                                } catch(e) {}
                            });
                        }
                    });
                } catch(trackErr) {}
            }
        }

        async function sendMessage() {
            const message = messageInput.value.trim();
            if (!message && selectedAttachments.length === 0) return;
            sendButton.disabled = true;
            typingIndicator.style.display = 'flex';
            let attachIds = [];
            try {
                attachIds = await uploadSelectedAttachments();
                addMessage(message, true, attachIds.map(function(id) { return { id: id, name: '', mime: '', url: '' }; }));
                // Re-render with real attachment metadata after upload
                const lastUserMsg = chatMessages.querySelector('.chat-message.user:last-child');
                if (lastUserMsg) {
                    var existingPreview = lastUserMsg.querySelector('.lm-attach-preview');
                    if (existingPreview) existingPreview.remove();
                    var attachDiv = document.createElement('div');
                    attachDiv.className = 'lm-attach-preview';
                    selectedAttachments.forEach(function(att) {
                        var isImage = att.file && att.file.type && att.file.type.indexOf('image/') === 0;
                        var url = '/api/chat-vendedor/attachment/' + att.id + '?visitorId=' + encodeURIComponent(sessionVisitorId) + '&conversationId=' + encodeURIComponent(sessionConversationId) + (publicShortCode ? '&shortCode=' + encodeURIComponent(publicShortCode) : (publicChatToken ? '&publicChatToken=' + encodeURIComponent(publicChatToken) : ''));
                        var chip = document.createElement('div');
                        chip.className = 'lm-chip';
                        if (isImage) {
                            chip.innerHTML = '<img src="' + escapeHtml(url) + '" style="width:28px;height:28px;border-radius:6px;margin-right:6px" alt="' + escapeHtml(att.file.name) + '"><span>' + escapeHtml(att.file.name) + '</span><a href="' + escapeHtml(url) + '" target="_blank" rel="noopener" style="margin-left:6px;color:#3b82f6;text-decoration:underline;font-size:11px">Abrir</a>';
                        } else {
                            chip.innerHTML = '<span style="margin-right:6px">ðŸ‡ªðŸ‡°</span><span>' + escapeHtml(att.file.name) + '</span><a href="' + escapeHtml(url) + '" target="_blank" rel="noopener" style="margin-left:6px;color:#3b82f6;text-decoration:underline;font-size:11px">Baixar</a>';
                        }
                        attachDiv.appendChild(chip);
                    });
                    lastUserMsg.appendChild(attachDiv);
                }
                messageInput.value = '';
                selectedAttachments = [];
                renderAttachPreview();
                const response = await fetch('/api/process-chat-inteligente', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(Object.assign({
                        message: message,
                        attachments: attachIds,
                        pageData: pageData,
                        robotName: robotName,
                        instructions: customInstructions,
                        conversationId: sessionConversationId,
                        visitorId: sessionVisitorId,
                        leadId: leadId
                    }, _getPublicAuthPayload()))
                });
                const data = await response.json();
                if (data.success) {
                    if (data.calendarHash) cachedCalendarHash = data.calendarHash;
                    var botAttachments = Array.isArray(data.attachments) ? data.attachments : [];
                    addMessage(data.response, false, botAttachments);
                    // 🎯 CHAT FIRST: Verificar se o backend sinalizou captura
                    if (CHAT_FIRST && data.leadCapture && data.leadCapture.shouldCapture && !inlineCaptured) {
                        setTimeout(function() { showInlineCapture(data.leadCapture.captureMessage); }, 800);
                    }
                } else {
                    addMessage('Desculpe, ocorreu um erro. Tente novamente.', false);
                }
            } catch (error) {
                // Preservar texto e anexos para nova tentativa
                messageInput.value = message;
                renderAttachPreview();
                addMessage('Não foi possível enviar o anexo. Verifique sua conexão e tente novamente.', false);
            } finally {
                typingIndicator.style.display = 'none';
                sendButton.disabled = false;
                messageInput.focus();
            }
        }

        sendButton.addEventListener('click', sendMessage);
        messageInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') sendMessage();
        });
        messageInput.addEventListener('input', function() {
            sendButton.disabled = (messageInput.value.trim() === '' && selectedAttachments.length === 0);
        });
        if (lmAttachButton) lmAttachButton.disabled = false;

        // Auto-focus: Chat First não foca nada na warming, Legado foca no nome
        if (!CHAT_FIRST) { try { document.getElementById('leadName').focus(); } catch(e) {} }
    </script>
</body>
</html>`;
}

function generateChatbotHTML({ robotName, url, instructions, shortCode = '', publicChatToken = '', calHash = '' }) {
    const rawRobotName = String(robotName || 'Assistente IA');
    const escapedRobotName = escapeForJS(rawRobotName);
    const safeHtmlRobotName = escapeHtml(rawRobotName);
    const escapedUrl = escapeForJS(String(url || ''));
    const escapedInstructions = escapeForJS(String(instructions || ''));
    const safeShortCode = escapeForJS(String(shortCode || ''));
    const safePublicChatToken = escapeForJS(String(publicChatToken || ''));
    const safeServerCalHash = escapeForJS(String(calHash || ''));


    return `<!doctype html>
<html lang="pt-BR">
<head>
    <meta charset="utf-8"/>
    <meta name="viewport" content="width=device-width,initial-scale=1"/>
    <title>LinkMágico Chatbot - ${safeHtmlRobotName}</title>
    <meta name="description" content="Chatbot IA - ${safeHtmlRobotName}"/>
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap" rel="stylesheet">
    <link href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css" rel="stylesheet">
    <style>
        *{margin:0;padding:0;box-sizing:border-box}
        body{font-family:'Inter',sans-serif;background:linear-gradient(135deg,#667eea 0%,#764ba2 100%);min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
        .chat-container{width:100%;max-width:800px;height:90vh;background:white;border-radius:20px;box-shadow:0 20px 60px rgba(0,0,0,0.15);display:flex;flex-direction:column;overflow:hidden}
        .chat-header{background:linear-gradient(135deg,#3b82f6 0%,#1e40af 100%);color:white;padding:20px;text-align:center;position:relative}
        .chat-header h1{font-size:1.5rem;font-weight:600}
        .chat-header .subtitle{font-size:0.9rem;opacity:0.9;margin-top:5px}
        .chat-messages{flex:1;padding:20px;overflow-y:auto;display:flex;flex-direction:column;gap:15px;background:#f8fafc}
        .chat-message{max-width:70%;padding:15px;border-radius:15px;font-size:0.95rem;line-height:1.4}
        .chat-message.user{background:linear-gradient(135deg,#3b82f6 0%,#1e40af 100%);color:white;align-self:flex-end;border-bottom-right-radius:5px}
        .chat-message.bot{background:#f1f5f9;color:#334155;align-self:flex-start;border-bottom-left-radius:5px}
        .chat-input-container{padding:20px;background:white;border-top:1px solid #e2e8f0;display:flex;gap:10px}
        .chat-input{flex:1;border:1px solid #e2e8f0;border-radius:25px;padding:12px 20px;font-size:0.95rem;outline:none;transition:all 0.3s}
        .chat-input:focus{border-color:#3b82f6;box-shadow:0 0 0 3px rgba(59,130,246,0.1)}
        .send-button{background:linear-gradient(135deg,#3b82f6 0%,#1e40af 100%);border:none;border-radius:50%;width:50px;height:50px;color:white;cursor:pointer;display:flex;align-items:center;justify-content:center;transition:all 0.3s}
        .send-button:hover{transform:scale(1.05);box-shadow:0 5px 15px rgba(59,130,246,0.4)}
        .send-button:disabled{opacity:0.6;cursor:not-allowed;transform:none}
        .typing-indicator{display:none;align-items:center;gap:5px;color:#64748b;font-size:0.9rem;margin-top:10px}
        .typing-dot{width:8px;height:8px;background:#64748b;border-radius:50%;animation:typing 1.4s infinite}
        .typing-dot:nth-child(2){animation-delay:0.2s}
        .typing-dot:nth-child(3){animation-delay:0.4s}
        @keyframes typing{0%,60%,100%{transform:translateY(0)}30%{transform:translateY(-10px)}}
        .status-online{position:absolute;top:15px;right:15px;background:rgba(16,185,129,0.2);color:#10b981;padding:5px 10px;border-radius:15px;font-size:0.75rem;font-weight:600}
        .lead-form{background:white;padding:20px;border-radius:10px;margin:20px;box-shadow:0 4px 12px rgba(0,0,0,0.1)}
        .lead-form h3{margin-bottom:15px;color:#1e40af}
        .lead-form input{width:100%;padding:12px;margin-bottom:10px;border:1px solid #e2e8f0;border-radius:8px;font-size:0.95rem}
        .lead-form button{width:100%;background:linear-gradient(135deg,#3b82f6 0%,#1e40af 100%);color:white;border:none;padding:12px;border-radius:8px;cursor:pointer;font-weight:600}
        .contact-buttons{display:flex;gap:10px;margin-top:15px;flex-wrap:wrap}
        .contact-button{flex:1;min-width:120px;background:#f1f5f9;border:1px solid #e2e8f0;border-radius:8px;padding:10px;text-align:center;cursor:pointer;transition:all 0.3s;text-decoration:none;color:#334155;font-size:0.85rem}
        .contact-button:hover{background:#3b82f6;color:white;transform:translateY(-2px)}
        .contact-button i{margin-right:5px}
        .cta-link{display:inline-block;background:linear-gradient(135deg,#3b82f6 0%,#1e40af 100%);color:white!important;text-decoration:none;padding:10px 20px;border-radius:25px;font-weight:600;margin:8px 4px;transition:all .3s;box-shadow:0 4px 12px rgba(0,0,0,0.15);cursor:pointer}
        .cta-link:hover{transform:translateY(-2px);box-shadow:0 6px 20px rgba(0,0,0,0.2)}
        /* 🔥 WARMING SCREEN INLINE */
        .warming-screen{display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 18px;text-align:center;flex:1;overflow-y:auto;animation:warmFade 0.5s ease-out}
        @keyframes warmFade{from{opacity:0;transform:translateY(15px)}to{opacity:1;transform:translateY(0)}}
        .warming-emoji{font-size:2.8rem;margin-bottom:10px;animation:warmPulse 2s infinite}
        @keyframes warmPulse{0%,100%{transform:scale(1)}50%{transform:scale(1.08)}}
        .warming-headline{font-size:1.1rem;font-weight:700;color:#1e293b;margin-bottom:6px}
        .warming-subtitle{font-size:0.82rem;color:#64748b;margin-bottom:16px;line-height:1.4}
        .warming-benefits{text-align:left;width:100%;margin-bottom:16px}
        .warming-benefit{display:flex;align-items:center;gap:8px;padding:7px 10px;margin-bottom:5px;background:rgba(59,130,246,0.06);border-radius:8px;font-size:0.82rem;color:#334155}
        .warming-social{font-size:0.75rem;color:#64748b;margin-bottom:14px}
        .warming-cta{width:100%;background:linear-gradient(135deg,#3b82f6 0%,#1e40af 100%);color:white;border:none;padding:13px;border-radius:12px;font-size:1rem;font-weight:700;cursor:pointer;transition:all .3s;box-shadow:0 4px 12px rgba(59,130,246,0.3)}
        .warming-cta:hover{transform:translateY(-2px);box-shadow:0 6px 20px rgba(59,130,246,0.4)}
        .warming-skip{background:none;border:none;color:#94a3b8;font-size:0.72rem;margin-top:8px;cursor:pointer;padding:6px}
        .warming-skip:hover{color:#64748b}
    </style>
</head>
<body>
    <div class="chat-container">
        <div class="chat-header">
            <h1>${safeHtmlRobotName}</h1>
            <div class="subtitle">Estou aqui para tirar todas as suas dúvidas</div>
            <div class="status-online">Online</div>
        </div>
        <!-- 🔥 WARMING SCREEN INLINE -->
        <div class="warming-screen" id="warmingScreen">
            <div class="warming-emoji">🤖</div>
            <div class="warming-headline">Assistente ${safeHtmlRobotName}</div>
            <div class="warming-subtitle">Olá! Estou aqui para te ajudar de forma rápida e personalizada.</div>
            <div class="warming-benefits">
                <div class="warming-benefit">💬 Tire dúvidas instantaneamente</div>
                <div class="warming-benefit">🎯 Orientações personalizadas</div>
                <div class="warming-benefit">⚡ Atendimento 24h</div>
            </div>
            <div class="warming-social">🟢 Online agora</div>
            <button class="warming-cta" id="warmingCta">🚀 Quero Começar!</button>
            <button class="warming-skip" id="warmingSkip">pular →</button>
        </div>
        <div class="lead-form" id="leadForm" style="display:none">
            <h3>🎯 Quase lá!</h3>
            <p style="margin-bottom:15px;color:#64748b">Seus dados para uma experiência personalizada</p>
            <input type="text" id="leadName" placeholder="Seu nome completo">
            <input type="email" id="leadEmail" placeholder="Seu melhor email" required>
            <input type="tel" id="leadPhone" placeholder="Seu WhatsApp (opcional)">
            <button id="startChat">Iniciar Conversa →</button>
        </div>
        <div class="chat-messages" id="chatMessages" style="display:none">
            <div class="chat-message bot">
                ${process.env.FEATURE_CLEAN_CHAT_V2 === 'true' ? `Oi! Sou ${safeHtmlRobotName}. Como posso ajudar?` : `Olá! Sou ${safeHtmlRobotName}, estou aqui para tirar todas as suas dúvidas. Como posso ajudar você hoje?`}
            </div>
        </div>
        <div class="typing-indicator" id="typingIndicator">
            <span class="typing-dot"></span>
            <span class="typing-dot"></span>
            <span class="typing-dot"></span>
            <span>Digitando...</span>
        </div>
        <div class="chat-input-container" id="chatInputContainer" style="display:none">
            <input type="text" class="chat-input" id="chatInput" placeholder="Digite sua pergunta..." maxlength="500">
            <button class="send-button" id="sendButton">
                <i class="fas fa-paper-plane"></i>
            </button>
        </div>
    </div>
    <script>
        const chatMessages = document.getElementById('chatMessages');
        const chatInput = document.getElementById('chatInput');
        const sendButton = document.getElementById('sendButton');
        const typingIndicator = document.getElementById('typingIndicator');
        const leadForm = document.getElementById('leadForm');
        const chatInputContainer = document.getElementById('chatInputContainer');
        const startChatBtn = document.getElementById('startChat');
        const config = {
            robotName: "${escapedRobotName}",
            url: "${escapedUrl}",
            instructions: "${escapedInstructions}",
            conversationId: 'chat_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9)
        };
        let isTyping = false;
        let leadId = null;
        const publicShortCode = "${safeShortCode}";
        const publicChatToken = "${safePublicChatToken}";
        let cachedCalendarHash = "${safeServerCalHash}";
        const currentApiKey = "";
        try {
            if (window.location.search && window.location.search.indexOf('apiKey=') !== -1 && window.history && window.history.replaceState) {
                var cleanSearch = new URLSearchParams(window.location.search);
                cleanSearch.delete('apiKey');
                var nextUrl = window.location.pathname + (cleanSearch.toString() ? '?' + cleanSearch.toString() : '') + window.location.hash;
                window.history.replaceState({}, document.title, nextUrl);
            }
        } catch(e) {}
        function _getPublicAuthPayload() {
            var payload = {};
            if (publicShortCode) payload.shortCode = publicShortCode;
            if (publicChatToken) payload.publicChatToken = publicChatToken;
            return payload;
        }
        function _getCleanOriginUrl() {
            try {
                var u = new URL(window.location.href);
                u.searchParams.delete('apiKey');
                return u.toString();
            } catch(e) {
                return window.location.origin + window.location.pathname;
            }
        }

        // 🔥 WARMING SCREEN INLINE — Transição warming → form
        try {
            const ws = document.getElementById('warmingScreen');
            function showForm() { try { ws.style.display='none'; leadForm.style.display='block'; } catch(e){} }
            document.getElementById('warmingCta')?.addEventListener('click', showForm);
            document.getElementById('warmingSkip')?.addEventListener('click', showForm);
            if (!ws) { leadForm.style.display = 'block'; }
        } catch(e) { try { leadForm.style.display='block'; } catch(x){} }

        // Capturar lead
        startChatBtn.addEventListener('click', async function() {
            const name = document.getElementById('leadName').value.trim();
            const email = document.getElementById('leadEmail').value.trim();
            const phone = document.getElementById('leadPhone').value.trim();
            if (!email) {
                alert('Por favor, informe seu email');
                return;
            }
            try {
                const response = await fetch('/api/capture-lead', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(Object.assign({
                        nome: name || 'Não informado',
                        email: email,
                        telefone: phone || 'Não informado',
                        url_origem: _getCleanOriginUrl(),
                        robotName: config.robotName
                    }, _getPublicAuthPayload()))
                });
                const data = await response.json();
                if (data.success) {
                    leadId = data.lead.id;
                    leadForm.style.display = 'none';
                    chatMessages.style.display = 'flex';
                    chatInputContainer.style.display = 'flex';
                    addMessage(\`${process.env.FEATURE_CLEAN_CHAT_V2 === 'true' ? "Oi" + "${name ? ', ' + name : ''}" + "! Como posso ajudar?" : "Olá ${name || 'amigo'}! É um prazer ter você aqui. Como posso ajudar você hoje?"}\`, false);
                }
            } catch (error) {
                console.error('Erro ao capturar lead:', error);
                alert('Erro ao processar. Tente novamente.');
            }
        });

        // 🎯 BUG-FIX-006/007: Processar URLs como botões CTA clicáveis
        ${PROCESS_MESSAGE_CONTENT_JS}

        function addMessage(content, isUser = false) {
            const messageDiv = document.createElement('div');
            messageDiv.className = 'chat-message ' + (isUser ? 'user' : 'bot');
            if (isUser) {
                messageDiv.textContent = content;
            } else {
                messageDiv.appendChild(processMessageContent(content));
            }
            chatMessages.appendChild(messageDiv);
            chatMessages.scrollTop = chatMessages.scrollHeight;
        }

        function showTyping() {
            isTyping = true;
            typingIndicator.style.display = 'flex';
            chatMessages.scrollTop = chatMessages.scrollHeight;
        }

        function hideTyping() {
            isTyping = false;
            typingIndicator.style.display = 'none';
        }

        async function sendMessage() {
            const message = chatInput.value.trim();
            if (!message || isTyping) return;
            addMessage(message, true);
            chatInput.value = '';
            sendButton.disabled = true;
            showTyping();
            try {
                const response = await fetch('/api/chat-universal', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(Object.assign({
                        message: message,
                        url: config.url,
                        instructions: config.instructions,
                        robotName: config.robotName,
                        conversationId: config.conversationId,
                        leadId: leadId
                    }, _getPublicAuthPayload()))
                });
                const data = await response.json();
                hideTyping();
                if (data.success) {
                    addMessage(data.response);
                } else {
                    addMessage('Desculpe, ocorreu um erro. Tente novamente em alguns minutos.');
                }
            } catch (error) {
                hideTyping();
                addMessage('Erro de conexão. Verifique sua internet e tente novamente.');
            } finally {
                sendButton.disabled = false;
                chatInput.focus();
            }
        }

        sendButton.addEventListener('click', sendMessage);
        chatInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendMessage();
            }
        });

        // Auto-focus no primeiro campo do formulário
        document.getElementById('leadName').focus();
    </script>
</body>
</html>`;
}

// Widget JS - ROTA INLINE REMOVIDA
// O arquivo físico /public/widget.js será servido automaticamente pelo Express
// através da rota app.use("/public", express.static(...)) que já existe no código
// Isso resolve o problema de domínio incorreto (apiBase) e permite que o widget
// funcione corretamente em sites externos dos clientes

// ===== CONFIGURAR NOVAS ROTAS =====

// ===== MIDDLEWARE DE AUTENTICAÇÃO PARA ROTAS V3.0 =====
// [FASE 2C.1] Propagação de UUID canônico, revalidação em tempo real e fail-closed
async function requireApiKeyV3(req, res, next) {
    const destroySession = (sess) => new Promise((resolve) => {
        if (!sess || typeof sess.destroy !== 'function') return resolve();
        let done = false;
        const finish = () => { if (!done) { done = true; resolve(); } };
        try {
            sess.destroy((err) => {
                if (err) console.error('⚠️ [SESSION] Erro ao destruir sessão V3:', err?.message || err);
                finish();
            });
            if (sess.destroy.length === 0) finish();
        } catch (e) { finish(); }
    });
    try {
        const authHeader = req.headers['authorization'];
        const bearerKey = (typeof authHeader === 'string' && /^Bearer\s+(\S+)$/i.test(authHeader))
            ? authHeader.match(/^Bearer\s+(\S+)$/i)[1]
            : null;
        let apiKey = req.headers['x-api-key'] || req.query.apiKey || req.body.apiKey || bearerKey;

        // 1. Validação direta da API Key fornecida na requisição
        if (apiKey) {
            const validation = await validateApiKey(apiKey);

            // [FASE 2C.1] Erro de infraestrutura → 503 fail-closed
            if (!validation.success && validation.isInfraError) {
                console.error('❌ [requireApiKeyV3] Erro de infraestrutura na validação da key');
                return res.status(503).json({
                    success: false,
                    error: 'Serviço temporariamente indisponível. Tente novamente.'
                });
            }

            // [FASE 2C.1] Tenant suspenso → 403
            if (!validation.success && validation.reasonCode === 'TENANT_SUSPENDED') {
                return res.status(403).json({
                    success: false,
                    error: validation.error
                });
            }

            if (validation.success) {
                // [FASE 2C.1] Propagação completa do UUID canônico e metadados
                const clientData = validation.tenant;
                req.session.tenantId = clientData.id;         // UUID canônico
                req.session.validatedApiKey = apiKey;
                req.session.clientData = clientData;
                req.session.plan = clientData.plan;
                req.session.status = clientData.status;
                req.tenantId = clientData.id;
                req.billingApiKey = apiKey;
                req.cliente = clientData;
                return next();
            }

            // Key inválida, revogada ou expirada → 401
            return res.status(401).json({
                success: false,
                error: validation.error || 'API Key inválida ou revogada'
            });
        }

        // 2. [FASE 2C.1] Revalidação de sessão existente com verificação em tempo real
        if (req.session && req.session.validatedApiKey) {
            let verification;

            try {
                const manager = getApiKeyManager();
                verification = await manager.validateKey(req.session.validatedApiKey);
            } catch (revalErr) {
                console.error('❌ [requireApiKeyV3] Erro ao revalidar sessão:', revalErr.message);
                return res.status(503).json({
                    success: false,
                    error: 'Serviço temporariamente indisponível. Tente novamente.'
                });
            }

            if (verification.valid) {
                // [FASE 2C.1] Verificar divergência de UUID (inclusive sessões antigas com clientData.id)
                const existingTenantId = req.session.tenantId || req.session.clientData?.id;
                if (existingTenantId && verification.tenantId !== existingTenantId) {
                    console.error(`🚫 [SECURITY] UUID divergente na sessão V3: session=${existingTenantId}, revalidated=${verification.tenantId}`);
                    await destroySession(req.session);
                    return res.status(401).json({
                        success: false,
                        error: 'Sessão inválida. Faça login novamente.'
                    });
                }

                // [FASE 2C.1] Reconstruir clientData a partir dos dados canônicos revalidados
                const refreshedClientData = {
                    id: verification.tenantId,
                    name: verification.tenantName || `Tenant ${verification.tenantId.substring(0, 8)}`,
                    plan: verification.tenantPlan || 'basic',
                    status: verification.tenantStatus,
                    apiKey: req.session.validatedApiKey,
                    scopes: verification.scopes,
                    allowedIps: verification.allowedIps || [],
                    allowedDomains: verification.allowedDomains || [],
                    keyId: verification.keyId
                };

                req.session.tenantId = verification.tenantId;
                req.session.clientData = refreshedClientData;
                req.session.plan = refreshedClientData.plan;
                req.session.status = verification.tenantStatus;
                req.tenantId = verification.tenantId;
                req.billingApiKey = req.session.validatedApiKey;
                req.cliente = refreshedClientData;
                return next();
            }

            // Falha na revalidação
            if (verification.isInfraError) {
                console.error('❌ [requireApiKeyV3] Erro de infra na revalidação de sessão');
                return res.status(503).json({
                    success: false,
                    error: 'Serviço temporariamente indisponível. Tente novamente.'
                });
            }

            if (verification.reasonCode === 'TENANT_SUSPENDED') {
                logger.warn(`🚫 [SECURITY] Tenant suspenso na revalidação V3: ${req.session.tenantId || req.session.clientData?.id}`);
                await destroySession(req.session);
                return res.status(403).json({
                    success: false,
                    error: 'Conta suspensa. Entre em contato com o suporte.'
                });
            }

            logger.warn(`🚫 [SECURITY] Revoking session V3 for tenant ${req.session.tenantId || req.session.clientData?.id}: ${verification.reason}`);
            await destroySession(req.session);
            return res.status(401).json({
                success: false,
                error: 'Sessão expirada ou revogada. Faça login novamente.'
            });
        }

        // 3. Sem key e sem sessão → 401
        return res.status(401).json({
            success: false,
            error: "API Key não fornecida ou inválida. Autenticação necessária."
        });
    } catch (error) {
        // [FASE 2C.1] FAIL-CLOSED: erro inesperado nunca chama next()
        console.error('❌ [requireApiKeyV3] Erro inesperado:', error.message);
        return res.status(503).json({
            success: false,
            error: 'Erro interno na autenticação. Tente novamente.'
        });
    }
}

// ===== MIDDLEWARE DE VALIDAÇÃO DE PROPRIEDADE DO CHATBOT =====
function validateChatbotOwnership(req, res, next) {
    const apiKey = req.session.validatedApiKey || req.body.apiKey || req.query.apiKey;
    const chatbotId = req.params.chatbotId || req.body.chatbotId;

    if (!apiKey) {
        return res.status(401).json({
            success: false,
            error: "API Key não fornecida"
        });
    }

    if (!chatbotId) {
        return res.status(400).json({
            success: false,
            error: "ChatbotId não fornecido"
        });
    }

    // Verificar se o chatbotId pertence ao tenant
    // Por segurança, o chatbotId deve começar com a apiKey ou ter um mapeamento
    // Por enquanto, apenas garantir que apiKey existe
    req.validatedChatbotId = chatbotId;
    req.validatedApiKey = apiKey;

    next();
}

// ===== WEBHOOK HOTMART (Provisionamento automático) =====
// IMPORTANTE: Deve ser registrado ANTES de setupRoutes() para evitar
// conflito com a rota genérica POST /api/webhooks/:chatbotId
try {
    const hotmartWebhook = require('./hotmart-webhook');
    app.use(hotmartWebhook);
    console.log('✅ [Hotmart] Webhook de provisionamento registrado em /api/webhooks/hotmart');
} catch (e) {
    console.log('⚠️ [Hotmart] Webhook não disponível:', e.message);
}

// [FASE 1 — PLANO TÉCNICO 13/11/2026] setupRoutes(app) REMOVIDO daqui.
// A chamada duplicada causava registro duplo de todas as rotas de routes.js.
// A chamada definitiva ocorre dentro de initialize() com try/catch adequado.

// REMOVIDO (Deploy #1 — SEC): Primeira montagem V8 redundante.
// A montagem definitiva ocorre após await initialize() (L12958-12965),
// garantindo que todos os módulos V8.0 estejam inicializados.



// ===== INICIALIZAR SISTEMAS =====
(async () => {
    await initialize();

    // ===== INICIALIZAR MÓDULOS V8.0 =====
    try {
        // Inicializar Audit Logger com banco de dados
        if (auditLogger && DatabaseHelpers) {
            await auditLogger.initialize({ database: DatabaseHelpers });
            console.log('✅ [V8.0] Audit Logger inicializado');
        }

        // Inicializar Persistent Memory com banco de dados
        if (persistentMemory && DatabaseHelpers) {
            await persistentMemory.initialize(DatabaseHelpers);
            console.log('✅ [V8.0] Persistent Memory inicializado');
        }

        // Inicializar LGPD Consent Manager
        if (lgpdConsentManager && DatabaseHelpers) {
            await lgpdConsentManager.initialize(DatabaseHelpers);
            console.log('✅ [V8.0] LGPD Consent Manager inicializado');
        }

        // Inicializar Rate Limiter Avançado
        if (rateLimiterAdvanced && featureFlags && featureFlags.isEnabled('FEATURE_ADVANCED_RATE_LIMIT')) {
            // Registrar middleware de rate limiting
            app.use(rateLimiterAdvanced.middleware());
            console.log('✅ [V8.0] Rate Limiter Avançado ativado como middleware');
        }

        // Log de inicialização V8.0
        if (auditLogger && auditLogger.enabled) {
            await auditLogger.log('system.startup', {
                actorType: 'system',
                details: {
                    version: '8.0.0',
                    modules: {
                        featureFlags: !!featureFlags,
                        auditLogger: true,
                        persistentMemory: !!persistentMemory,
                        enhancedSentiment: !!enhancedSentiment,
                        rateLimiter: !!rateLimiterAdvanced,
                        lgpdConsent: !!lgpdConsentManager,
                        encryption: !!encryptionManager
                    }
                },
                severity: 'info'
            });
        }
    } catch (e) {
        console.warn('⚠️ [V8.0] Erro ao inicializar módulos V8.0:', e.message);
    }

    // Iniciar servidor
    const PORT = process.env.PORT || 3000;

    // ===== ROTAS DAS NOVAS INTEGRAÇÕES V3.0 =====

    // Gmail Integration
    app.post('/api/gmail/send', requireApiKeyV3, ...[billingMiddleware].filter(Boolean), async (req, res) => {
        try {
            const { to, subject, html, text } = req.body;
            const result = await gmailManager.sendEmail({ to, subject, html, text });
            res.json({ success: true, result });
        } catch (error) {
            logger.error('Erro ao enviar email:', error);
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.get('/api/gmail/status', requireApiKeyV3, (req, res) => {
        const status = gmailManager.getStatus();
        res.json(status);
    });

    // ===== 📅 SCHEDULING / CALENDÁRIO REAL (SAFE PATCH - SCHED-006) =====
    // Resolve tenant canônico (UUID) a partir da apiKey autenticada. Fail-closed.
    async function resolveSchedulingTenant(req, res) {
        const apiKey = req.session?.validatedApiKey || req.query?.apiKey || req.body?.apiKey;
        if (!apiKey) {
            res.status(401).json({ success: false, error: 'API Key obrigatória' });
            return null;
        }
        const validation = await validateApiKey(apiKey);
        if (!validation.success) {
            res.status(401).json({ success: false, error: 'Credencial inválida ou revogada' });
            return null;
        }
        return { apiKey, tenantId: validation.tenant.id };
    }

    function isSchedulingInfraError(error) {
        if (!error) return false;
        const code = String(error.code || error.reasonCode || '').toUpperCase();
        const message = String(error.message || '').toLowerCase();
        const infraCodes = new Set([
            'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN',
            '57P01', '57014', '08006', '08003', '53300', '57P03',
            'SQLITE_BUSY', 'SQLITE_CANTOPEN', 'SQLITE_IOERR'
        ]);
        if (infraCodes.has(code)) return true;
        if (/^(DB|SCHEDULING)_(UNAVAILABLE|ERROR|TIMEOUT|CONNECTION)/.test(code)) return true;
        return /database (connection|unavailable)|could not connect|connection (refused|reset|closed)|service unavailable|temporarily unavailable|indisponibil/i.test(message);
    }

    if (schedulingManager) {
        // GET disponibilidade do tenant
        app.get('/api/availability', requireApiKeyV3, async (req, res) => {
            try {
                const resolved = await resolveSchedulingTenant(req, res);
                if (!resolved) return;
                const { apiKey, tenantId } = resolved;
                const availability = await schedulingManager.getAvailability(tenantId);
                const blockedDates = await schedulingManager.getBlockedDates(tenantId);
                const publicHash = schedulingManager.generatePublicHash(apiKey);
                res.json({ success: true, availability, blockedDates, publicHash });
            } catch (error) {
                console.error('❌ [Scheduling] Erro GET availability:', error.message);
                res.status(500).json({ success: false, error: error.message });
            }
        });

        // PUT salvar disponibilidade do tenant
        app.put('/api/availability', requireApiKeyV3, async (req, res) => {
            try {
                const resolved = await resolveSchedulingTenant(req, res);
                if (!resolved) return;
                const { apiKey, tenantId } = resolved;
                const { slots } = req.body;
                if (!Array.isArray(slots)) {
                    return res.status(400).json({ success: false, error: 'slots deve ser um array' });
                }
                const result = await schedulingManager.saveAvailability(tenantId, slots);
                res.json({ success: true, ...result });
            } catch (error) {
                console.error('❌ [Scheduling] Erro PUT availability:', error.message);
                res.status(500).json({ success: false, error: error.message });
            }
        });

        // POST adicionar data bloqueada
        app.post('/api/availability/blocked', requireApiKeyV3, ...[billingMiddleware].filter(Boolean), async (req, res) => {
            try {
                const resolved = await resolveSchedulingTenant(req, res);
                if (!resolved) return;
                const { apiKey, tenantId } = resolved;
                const { date, reason } = req.body;
                if (!date) return res.status(400).json({ success: false, error: 'date é obrigatório' });
                const result = await schedulingManager.addBlockedDate(tenantId, date, reason);
                res.json({ success: true, blockedDate: result });
            } catch (error) {
                console.error('❌ [Scheduling] Erro POST blocked date:', error.message);
                res.status(500).json({ success: false, error: error.message });
            }
        });

        // DELETE remover data bloqueada
        app.delete('/api/availability/blocked/:id', requireApiKeyV3, async (req, res) => {
            try {
                const resolved = await resolveSchedulingTenant(req, res);
                if (!resolved) return;
                const { apiKey, tenantId } = resolved;
                await schedulingManager.removeBlockedDate(tenantId, req.params.id);
                res.json({ success: true });
            } catch (error) {
                console.error('❌ [Scheduling] Erro DELETE blocked date:', error.message);
                res.status(500).json({ success: false, error: error.message });
            }
        });

        // ═══════════════════════════════════════════════════════
        // FASE 2B: Rate limiter para endpoint público de booking
        // Fail-closed: bloqueia se capacidade esgotada.
        // ═══════════════════════════════════════════════════════
        // (Implementação do rate limiter está definida em escopo superior)

        // 🌐 ROTAS PÚBLICAS (sem auth — usadas pelo calendário no chatbot)
        app.get('/api/public/availability/:hash', async (req, res) => {
            try {
                const apiKey = await schedulingManager.resolveApiKeyFromHash(req.params.hash);
                if (!apiKey) {
                    return res.status(404).json({ success: false, error: 'Calendário não encontrado' });
                }
                const validation = await validateApiKey(apiKey);
                if (!validation.success) {
                    return res.status(401).json({ success: false, error: 'Credencial inválida ou revogada' });
                }
                const tenantId = validation.tenant.id;
                const slots = await schedulingManager.getPublicSlots(tenantId, 14, apiKey);
                res.json({ success: true, slots });
            } catch (error) {
                console.error('❌ [Scheduling] Erro GET public slots:', error.message);
                res.status(500).json({ success: false, error: error.message });
            }
        });

        app.post('/api/public/book/:hash', async (req, res) => {
            try {
                // Fase 2B FAIL-CLOSED: Bloquear agendamento se infraestrutura crítica falhou
                if (typeof DatabaseHelpers.isSchedulingInfrastructureReady === 'function' && !DatabaseHelpers.isSchedulingInfrastructureReady()) {
                    console.error('🚫 [PUBLIC-BOOK][FAIL-CLOSED] Agendamento bloqueado: infraestrutura crítica indisponível');
                    return res.status(503).json({
                        success: false,
                        error: 'O serviço de agendamento está temporariamente indisponível para manutenção de segurança.'
                    });
                }

                // Fase 2B: Rate limiting por hash (fail-closed)
                if (!checkBookingRateLimit(req.params.hash)) {
                    return res.status(429).json({ success: false, error: 'Limite de requisições excedido. Tente novamente em breve.' });
                }

                const apiKey = await schedulingManager.resolveApiKeyFromHash(req.params.hash);
                if (!apiKey) {
                    return res.status(404).json({ success: false, error: 'Calendário não encontrado' });
                }
                const validation = await validateApiKey(apiKey);
                if (!validation.success) {
                    return res.status(401).json({ success: false, error: 'Credencial inválida ou revogada' });
                }
                const tenantId = validation.tenant.id;
                const { name, email, phone, date, time, notes } = req.body;
                if (!date || !time) {
                    return res.status(400).json({ success: false, error: 'date e time são obrigatórios' });
                }
                // Usar reserva canônica: identidade do tenant, slot_key e índice único no banco.
                // A pré-verificação de disponibilidade NÃO substitui a garantia estrutural.
                if (!schedulingManager || typeof schedulingManager.bookAppointment !== 'function') {
                    return res.status(503).json({
                        success: false,
                        error: 'SCHEDULING_UNAVAILABLE',
                        message: 'Infraestrutura de agendamento indisponível no momento'
                    });
                }

                try {
                    const appointment = await schedulingManager.bookAppointment(tenantId, apiKey, {
                        leadId: req.body.leadId || null,
                        leadName: name || 'Não informado',
                        leadEmail: email || 'Não informado',
                        leadPhone: phone || '',
                        datetime: `${date} ${time}`,
                        status: 'confirmado',
                        notes: notes || 'Agendado via calendário',
                        robotName: 'Calendário Online',
                        urlOrigem: 'public_calendar',
                        metadata: {
                            leadName: name || 'Não informado',
                            leadEmail: email || 'Não informado',
                            leadPhone: phone || '',
                            urlOrigem: 'public_calendar',
                            createdAt: new Date().toISOString()
                        }
                    });
                    // Fase 2B: Resposta sanitizada — não expor PII completo
                    res.json({
                        success: true,
                        appointmentId: appointment?.id,
                        datetime: appointment?.datetime,
                        status: appointment?.status
                    });
                } catch (bookingError) {
                    if (bookingError.code === 'SLOT_CONFLICT') {
                        return res.status(409).json({
                            success: false,
                            error: 'Slot indisponível',
                            code: 'SLOT_CONFLICT'
                        });
                    }
                    if (bookingError.code === 'APPOINTMENT_DATETIME_INVALID') {
                        return res.status(400).json({
                            success: false,
                            error: 'data/time inválidos',
                            code: 'APPOINTMENT_DATETIME_INVALID'
                        });
                    }
                    if (isSchedulingInfraError(bookingError)) {
                        console.error('❌ [Scheduling] Infraestrutura indisponível ao agendar:', bookingError.message);
                        return res.status(503).json({
                            success: false,
                            error: 'SCHEDULING_UNAVAILABLE',
                            message: 'Infraestrutura de agendamento indisponível no momento'
                        });
                    }
                    console.error('❌ [Scheduling] Erro POST public book:', bookingError.message);
                    return res.status(500).json({ success: false, error: 'Erro interno ao processar agendamento' });
                }
            } catch (error) {
                console.error('❌ [Scheduling] Erro POST public book:', error.message);
                res.status(500).json({ success: false, error: 'Erro interno ao processar agendamento' });
            }
        });

        console.log('📅 Rotas de Agendamento/Calendário configuradas');
    }

    // WhatsApp Integration
    app.post('/api/whatsapp/send', requireApiKeyV3, ...[billingMiddleware].filter(Boolean), async (req, res) => {
        try {
            if (!isWhatsAppOperational()) {
                return res.status(403).json({
                    success: false,
                    error: 'WHATSAPP_CHANNEL_DISABLED',
                    message: 'O canal WhatsApp está desativado operacionalmente nesta plataforma.'
                });
            }
            const { to, message } = req.body;
            const result = await whatsappManager.sendMessage(to, message);
            res.json({ success: true, result });
        } catch (error) {
            logger.error('Erro ao enviar WhatsApp:', error);
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.get('/api/whatsapp/status', requireApiKeyV3, (req, res) => {
        if (!isWhatsAppOperational()) {
            return res.json({
                configured: false,
                provider: null,
                ready: false,
                operational: false,
                disabled: true,
                message: 'O canal WhatsApp está desativado operacionalmente.'
            });
        }
        const status = whatsappManager.getStatus();
        res.json(status);
    });

    // ChatGPT Integration
    app.post('/api/chatgpt/generate', requireApiKeyV3, ...[billingMiddleware].filter(Boolean), async (req, res) => {
        try {
            const { prompt, model, pageContent } = req.body;
            const result = await chatgptManager.generateResponse(prompt, pageContent, model);
            res.json({ success: true, result });
        } catch (error) {
            logger.error('Erro ao gerar resposta ChatGPT:', error);
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.get('/api/chatgpt/status', requireApiKeyV3, (req, res) => {
        const status = chatgptManager.getStatus();
        res.json(status);
    });

    app.get('/api/chatgpt/models', requireApiKeyV3, (req, res) => {
        const models = chatgptManager.getAvailableModels();
        res.json(models);
    });

    // Whitelabel System
    app.post('/api/whitelabel/:chatbotId', requireApiKeyV3, ...[billingMiddleware].filter(Boolean), validateChatbotOwnership, async (req, res) => {
        try {
            const { chatbotId } = req.params;
            const config = req.body;

            // FIX-WL-005: Verificação server-side do plano antes de salvar WhiteLabel
            // Impede que Free/Starter salvem config de whitelabel via API direta
            let tenantPlan = 'free';
            try {
                const apiKey = req.cliente?.apiKey || req.session?.validatedApiKey;
                if (apiKey) {
                    const subscription = await billingManager.getSubscription(apiKey);
                    tenantPlan = subscription?.planId || 'free';
                    const plan = billingManager.getPlan(tenantPlan);

                    // Verificar se plano permite customBranding (Pro/Business)
                    if (plan && plan.features && !plan.features.customBranding) {
                        console.warn(`🔒 [Whitelabel] Plano '${tenantPlan}' não permite whitelabel. Tenant: ${formatTenantLogRef(apiKey, req.cliente?.id || req.session?.tenantId)}`);
                        return res.status(403).json({
                            success: false,
                            error: 'WhiteLabel disponível apenas nos planos Pro e Business. Faça upgrade em /pricing',
                            planId: tenantPlan,
                            requiredPlan: 'pro'
                        });
                    }
                }
            } catch (billingErr) {
                // Fail-open: se billing falhar, permite acesso (não trava o sistema)
                console.warn('⚠️ [Whitelabel] Billing check fail-open:', billingErr.message);
            }

            // Repassar planType real para validação interna do whitelabelManager (FIX-WL-003)
            await whitelabelManager.saveConfig(chatbotId, config, tenantPlan);
            console.log(`🎨 [Whitelabel] Config salva com sucesso para chatbot ${chatbotId} (plano: ${tenantPlan})`);
            res.json({ success: true, config });
        } catch (error) {
            logger.error('Erro ao salvar config whitelabel:', error);
            const ALLOWED_WL_ERROR_STATUSES = new Set([400, 401, 403, 404, 409, 413, 415, 422, 429, 500, 502, 503, 504]);
            const candidateStatus = error && error.statusCode !== undefined ? error.statusCode : error?.status;
            const statusCode = Number.isInteger(candidateStatus) && ALLOWED_WL_ERROR_STATUSES.has(candidateStatus)
                ? candidateStatus
                : 500;
            res.status(statusCode).json({
                success: false,
                error: error?.message || 'Erro ao salvar configuração WhiteLabel',
                ...(Array.isArray(error?.validationErrors) ? { errors: error.validationErrors } : {})
            });
        }
    });

    // ✅ P3.2-B: Middleware canônico de posse multi-tenant apenas no GET privado de WhiteLabel
    // POST /api/whitelabel/:chatbotId e /api/whitelabel-public/:chatbotId permanecem no escopo P3.2-C
    const requireWhitelabelReadOwnership = createCanonicalChatbotOwnershipMiddleware({
        getDatabaseHelpers: () => DatabaseHelpers,
        paramName: 'chatbotId'
    });

    app.get('/api/whitelabel/:chatbotId', requireApiKeyV3, requireWhitelabelReadOwnership, async (req, res) => {
        try {
            const { chatbotId } = req.params;
            const config = await whitelabelManager.getConfig(chatbotId, { failClosed: true });
            res.json({ success: true, config });
        } catch (error) {
            logger.error('Erro ao buscar config whitelabel:', error);
            const statusCode = error?.statusCode === 503 ? 503 : 500;
            res.status(statusCode).json({ success: false, error: error.message });
        }
    });

    // 🎨 Endpoint PÚBLICO para widget externo buscar cores do whitelabel
    // A resolução é feita no servidor a partir do identificador/credencial público.
    // Nunca usa tenantId/tenantUuid/X-Tenant-ID do cliente como identidade.
    const publicWhitelabelHandler = createPublicWhitelabelHandler({
        whitelabelManager,
        resolvePublicAssistantContext,
        schedulingManager,
        resolveDeps: {
            CacheManager,
            getCacheClient,
            DatabaseHelpers,
            ShortUrlGenerator,
            validateApiKey,
            schedulingManager
        }
    });

    app.get('/api/whitelabel-public/:chatbotId', publicWhitelabelHandler);

    // ✅ P3.2-A: Middleware canônico de posse multi-tenant para Leads Estruturados
    const requireLeadsChatbotOwnership = createCanonicalChatbotOwnershipMiddleware({
        getDatabaseHelpers: () => DatabaseHelpers,
        paramName: 'chatbotId'
    });
    const requireLeadsBodyOwnership = createCanonicalChatbotOwnershipMiddleware({
        getDatabaseHelpers: () => DatabaseHelpers,
        paramName: 'chatbotId',
        fromBody: true
    });

    app.post('/api/leads/structured', requireApiKeyV3, requireLeadsBodyOwnership, ...[billingMiddleware].filter(Boolean), async (req, res) => {
        try {
            const { chatbotId, leadData, metadata } = req.body || {};

            const lead = await structuredLeadsManager.saveLead(chatbotId, leadData, metadata);
            if (!lead || !lead.success) {
                const status = (lead && lead.errors) ? 400 : 500;
                return res.status(status).json({
                    success: false,
                    error: (lead && lead.error) || 'Dados de lead inválidos',
                    ...(lead && lead.errors ? { errors: lead.errors } : {})
                });
            }

            // Enviar notificações apenas após validação de posse e persistência bem-sucedida
            if (process.env.GMAIL_USER) {
                await gmailManager.sendLeadNotification(lead);
            }
            if (process.env.WHATSAPP_PROVIDER && isWhatsAppOperational()) {
                await whatsappManager.sendLeadNotification(lead);
            }

            res.json({ success: true, lead });
        } catch (error) {
            logger.error('Erro ao salvar lead estruturado:', error);
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.get('/api/leads/structured/:chatbotId', requireApiKeyV3, requireLeadsChatbotOwnership, async (req, res) => {
        try {
            const { chatbotId } = req.params;
            const { status, limit, offset } = req.query;
            const leads = await structuredLeadsManager.getLeads(chatbotId, { status, limit, offset });
            res.json({ success: true, leads });
        } catch (error) {
            logger.error('Erro ao buscar leads:', error);
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.get('/api/leads/export/:chatbotId', requireApiKeyV3, requireLeadsChatbotOwnership, async (req, res) => {
        try {
            const { chatbotId } = req.params;
            const exportResult = await structuredLeadsManager.exportToCSV(chatbotId);

            if (!exportResult || !exportResult.success) {
                if (exportResult && exportResult.invalidId) {
                    return res.status(400).json({
                        success: false,
                        error: exportResult.error || 'Identificador de chatbot inválido'
                    });
                }
                if (exportResult && exportResult.empty) {
                    return res.status(404).json({
                        success: false,
                        error: exportResult.error || 'Nenhum lead encontrado para exportar'
                    });
                }
                return res.status(500).json({
                    success: false,
                    error: (exportResult && exportResult.error) || 'Erro ao exportar leads'
                });
            }

            const safeFilenameSegment = sanitizeContentDispositionSegment(chatbotId, 'leads');
            res.setHeader('Content-Type', 'text/csv; charset=utf-8');
            res.setHeader('Content-Disposition', 'attachment; filename="leads-' + safeFilenameSegment + '.csv"');
            return res.status(200).send(exportResult.csv);
        } catch (error) {
            logger.error('Erro ao exportar leads:', error);
            res.status(500).json({ success: false, error: error.message });
        }
    });

    app.get('/api/leads/stats/:chatbotId', requireApiKeyV3, requireLeadsChatbotOwnership, async (req, res) => {
        try {
            const { chatbotId } = req.params;
            const stats = await structuredLeadsManager.getStats(chatbotId);
            res.json({ success: true, stats });
        } catch (error) {
            logger.error('Erro ao buscar estatísticas:', error);
            res.status(500).json({ success: false, error: error.message });
        }
    });

    // CRM Integrations (documentação)
    app.get('/api/crm/templates', requireApiKeyV3, (req, res) => {
        const templates = crmIntegrations.getAllTemplates();
        res.json({ success: true, templates });
    });

    app.get('/api/crm/templates/:crm', requireApiKeyV3, (req, res) => {
        const { crm } = req.params;
        const template = crmIntegrations.getTemplate(crm);
        if (template) {
            res.json({ success: true, template });
        } else {
            res.status(404).json({ success: false, error: 'CRM não encontrado' });
        }
    });

    // ===== CRM V7.0 - Pipeline, Leads CRM, Follow-Up, Deals, Analytics =====
    try {
        setupCRMRoutes(app, requireApiKeyV3);
        console.log('✅ [CRM V7.0] Rotas CRM registradas com sucesso');
    } catch (err) {
        console.error('❌ [CRM V7.0] Erro ao registrar rotas CRM:', err.message);
    }

    // ===== SHORT URLS - Sistema de Encurtamento de Links =====

    /**
     * 🔗 Redirecionamento de Short URL
     * GET /l/:shortCode
     *
     * Resolve código curto e redireciona para /chatbot com parâmetros completos
     * Usa cache Redis para performance
     */
    app.get('/l/:shortCode', async (req, res) => {
        try {
            const { shortCode } = req.params;

            // Feature flag check (rollback seguro: nunca expor apiKey no redirect)
            const flagEnabled = process.env.FEATURE_PUBLIC_ASSISTANT_CONTEXT !== 'false'
                && (!featureFlags || typeof featureFlags.isEnabled !== 'function'
                    || featureFlags.isEnabled('FEATURE_PUBLIC_ASSISTANT_CONTEXT') !== false);
            if (!flagEnabled) {
                return res.status(503).send('Link temporariamente indisponível');
            }

            // Validar código curto, status ativo e vínculo de tenant via contexto público
            const ctx = await resolvePublicAssistantContext(shortCode, {
                CacheManager,
                getCacheClient,
                DatabaseHelpers,
                ShortUrlGenerator,
                validateApiKey,
                schedulingManager
            });

            if (!ctx.valid) {
                logger.warn(`Short URL bloqueado/não encontrado (${shortCode}): ${ctx.reasonCode || 'UNKNOWN'}`);
                return res.status(ctx.status === 503 ? 503 : 404).send(
                    ctx.status === 503 ? 'Serviço temporariamente indisponível' : 'Link não encontrado ou expirado'
                );
            }

            // Incrementar contador de acessos (async, não bloqueia)
            DatabaseHelpers.updateShortUrlAccess(shortCode).catch(err => {
                logger.error('Erro ao atualizar contador de acessos:', err);
            });

            // Analytics tracking
            try {
                analyticsManager.trackEvent(ctx._internalApiKey, 'short_url_accessed', {
                    shortCode,
                    robotName: ctx.robotName,
                    timestamp: new Date()
                });
            } catch (analyticsError) {
                logger.error('Erro no tracking de analytics:', analyticsError);
            }

            // 🎨 WL-MULTI-001: Buscar whitelabel ESPECÍFICO do assistente, fallback para tenant
            let whitelabel = {};
            try {
                // Passo 1: Tentar config específica do assistente (por short_code)
                let wlResult = await whitelabelManager.getConfig(shortCode);
                if (wlResult.success && !wlResult.isDefault) {
                    whitelabel = wlResult.settings || {};
                    logger.info(`🎨 Whitelabel carregado para assistente específico: ${shortCode}`);
                } else {
                    // Passo 2: Fallback — config do tenant (resolvido no servidor)
                    wlResult = await whitelabelManager.getConfig(ctx._internalApiKey);
                    if (wlResult.success && !wlResult.isDefault) {
                        whitelabel = wlResult.settings || {};
                        logger.info(`🎨 Whitelabel carregado via fallback tenant: ${formatTenantLogRef(ctx._internalApiKey, ctx.tenantId)}`);
                    }
                }
            } catch (wlError) {
                logger.warn('Não foi possível carregar whitelabel:', wlError);
            }

            // Redirecionar para /chatbot SEM expor apiKey na URL (apenas wlId público)
            const params = new URLSearchParams({
                name: ctx.robotName || 'Assistente IA',
                url: ctx.salesUrl || '',
                instructions: ctx.instructions || '',
                wlId: shortCode
            });

            // Adicionar parâmetros de whitelabel se existirem
            if (whitelabel.companyName) params.set('wlCompany', whitelabel.companyName);
            if (whitelabel.logoUrl) params.set('wlLogo', whitelabel.logoUrl);
            if (whitelabel.primaryColor) params.set('wlPrimary', whitelabel.primaryColor);
            if (whitelabel.secondaryColor) params.set('wlSecondary', whitelabel.secondaryColor);
            if (whitelabel.showPoweredBy !== undefined) params.set('wlPoweredBy', whitelabel.showPoweredBy ? '1' : '0');

            // 🔍 DIAG-SHORT-URL: Log detalhado do redirecionamento (sem expor credencial)
            logger.info(`🔗 [SHORT-URL-REDIRECT] ${shortCode} -> /chatbot | wlId=${shortCode} | robot=${ctx.robotName || '(sem nome)'} | whitelabel=${!!whitelabel.companyName}`);
            res.redirect(`/chatbot?${params.toString()}`);

        } catch (error) {
            logger.error('❌ Erro no redirect de short URL:', error);
            res.status(500).send('Erro ao processar link');
        }
    });

    app.get('/api/assistant-config/:shortId', async (req, res) => {
        try {
            const { shortId } = req.params;
            const result = await assistantConfigHandler.getAssistantConfig(shortId, {
                CacheManager,
                getCacheClient,
                DatabaseHelpers,
                ShortUrlGenerator,
                validateApiKey,
                schedulingManager,
                whitelabelManager
            });
            return res.status(result.status).json(result.body);
        } catch (error) {
            logger.error('❌ Erro na config do assistente:', error);
            return res.status(500).json({ success: false, error: 'Erro ao carregar configuração.' });
        }
    });

    /**
     * 🎮 Simular conversa com o assistente (Simulador)
     * POST /api/simulate
     *
     * Simula uma mensagem de conversa com o assistente aplicando as
     * autoridades consolidadas (Estratégia, Intenção, Buyer Stage,
     * Extração/Conhecimento) sobre o pipeline real (generateAIResponse).
     * Não expõe a apiKey do tenant.
     *
     * Body: { shortId, message, conversationId? }
     */
    app.post('/api/simulate', rateLimitMiddleware({ maxRequests: 30, windowSeconds: 60, keyGenerator: (req) => req.ip }), async (req, res) => {
        try {
            const { shortId, message, conversationId } = req.body || {};
            const result = await simulateConversation({
                shortId,
                message,
                conversationId,
                deps: {
                    CacheManager,
                    getCacheClient,
                    DatabaseHelpers,
                    ShortUrlGenerator,
                    validateApiKey,
                    schedulingManager
                }
            });
            if (!result.ok) {
                return res.status(result.status || 400).json({
                    success: false,
                    error: result.error,
                    code: result.code
                });
            }
            return res.json({
                success: true,
                response: result.response,
                strategy: result.strategy,
                pageData: result.pageData,
                context: result.context,
                shortId: result.shortId
            });
        } catch (error) {
            logger.error('❌ Erro no simulador:', error);
            return res.status(500).json({ success: false, error: 'Erro ao simular conversa.' });
        }
    });

    /**
     * 📝 Criar Short URL
     * POST /api/create-short-url
     *
     * Cria um novo short URL para um tenant
     * Body: { robotName, salesUrl, instructions, apiKey }
     */
    app.post('/api/create-short-url', requireApiKey, ...[billingMiddleware].filter(Boolean), async (req, res) => {
        try {
            const { robotName, salesUrl, instructions } = req.body;
            const bodyApiKey = req.body && req.body.apiKey;

            // 🔒 CORREÇÃO DE SEGURANÇA: a credencial validada pelo middleware é a ÚNICA fonte de autoridade
            // para billing, ownership e persistência. body.apiKey nunca é usado não validado nem divergente.
            const authKey = req.billingApiKey || (req.session && req.session.validatedApiKey) || null;
            if (bodyApiKey && authKey && bodyApiKey !== authKey) {
                return res.status(403).json({
                    success: false,
                    error: 'A API Key do corpo não corresponde à credencial autenticada.'
                });
            }
            const apiKey = authKey;
            if (!apiKey) {
                return res.status(401).json({
                    success: false,
                    error: 'Credencial autenticada não foi determinada.'
                });
            }

            // 🔍 DIAG-SHORT-URL: Log detalhado de criação (sem expor credencial ou query/fragmento)
            const _csuTenantRef = formatTenantLogRef(apiKey, req.tenantId || (req.session && req.session.tenantId));
            logger.info(`🔗 [CREATE-SHORT-URL] Recebido: robotName=${robotName || '(vazio)'}, salesUrl=${salesUrl ? formatSafeLogUrl(salesUrl, '(vazio)') : '(vazio)'}, tenant=${_csuTenantRef}`);

            // 🔒 HOTFIX 11.3.1: Limpar cache de checkout ao criar novo assistente
            try {
                if (_v113ClearCache && apiKey) {
                    _v113ClearCache(apiKey);
                    logger.info(`[V11.3-HOTFIX] 🧹 Cache checkout limpo ao criar short URL (tenant=${_csuTenantRef})`);
                }
            } catch (_clearErr) { /* silencioso */ }

            // 🛡️ BILLING: Verificar limite de chatbots do plano
            try {
                const { billingManager } = require('./billing');
                const subscription = await billingManager.getSubscription(apiKey);
                const plan = subscription.plan;
                const maxChatbots = plan?.features?.maxChatbots || 1;

                if (maxChatbots !== -1) {
                    const { db, USE_POSTGRES } = require('./database');
                    if (db && USE_POSTGRES) {
                        let countResult;
                        try {
                            countResult = await db.query(
                                `SELECT COUNT(*) as count FROM short_urls WHERE api_key = $1`,
                                [apiKey]
                            );
                        } catch(e) {
                            countResult = await db.query(
                                `SELECT COUNT(*) as count FROM chatbots WHERE api_key = $1`,
                                [apiKey]
                            );
                        }
                        const rows = countResult.rows || countResult;
                        const currentCount = parseInt(rows[0]?.count || '0');
                        if (currentCount >= maxChatbots) {
                            logger.warn(`🚫 [BILLING] Limite de chatbots atingido: ${currentCount}/${maxChatbots} (tenant: ${formatTenantLogRef(apiKey, req.tenantId || req.session?.tenantId)} plano: ${subscription.planId})`);
                            return res.status(429).json({
                                success: false,
                                error: `Limite de ${maxChatbots} chatbot(s) atingido para o plano ${plan?.name || 'Gratuito'}. Faça upgrade para criar mais.`,
                                code: 'CHATBOT_LIMIT_EXCEEDED',
                                billing: {
                                    current: currentCount,
                                    limit: maxChatbots,
                                    planId: subscription.planId,
                                    upgradeUrl: '/pricing'
                                }
                            });
                        }
                    }
                }
            } catch (billingErr) {
                // Fail-open: se billing check falhar, permite criar
                logger.warn('⚠️ [BILLING] Erro ao verificar limite de chatbots, fail-open:', billingErr.message);
            }

            if (!robotName || !salesUrl) {
                return res.status(400).json({
                    success: false,
                    error: 'Robot name and sales URL are required'
                });
            }

            // 💳 Billing: verificar limite de chatbots do plano (fail-open)
            try {
                const subscription = await billingManager.getSubscription(apiKey);
                const plan = subscription.plan || PLANS.free;
                const maxChatbots = plan.features?.maxChatbots ?? 1;

                if (maxChatbots !== -1) { // -1 = ilimitado (enterprise)
                    const existingUrls = await DatabaseHelpers.getShortUrlsByApiKey(apiKey);
                    if (existingUrls.length >= maxChatbots) {
                        console.warn(`⚠️ [Billing] Limite de chatbots atingido para tenant ${formatTenantLogRef(apiKey, req.tenantId || req.session?.tenantId)} (${existingUrls.length}/${maxChatbots})`);
                        return res.status(429).json({
                            success: false,
                            error: `Limite de assistentes atingido para seu plano (${maxChatbots}). Faça upgrade para criar mais.`,
                            billing: {
                                current: existingUrls.length,
                                max: maxChatbots,
                                planId: subscription.planId
                            }
                        });
                    }
                }
            } catch (billingErr) {
                console.warn('⚠️ [Billing] Enforcement fail-open para maxChatbots:', billingErr.message);
                // Fail-open: permite criar em caso de erro
            }

            // Fail-closed: exigir chave AEAD configurada antes de persistir ou cachear short_url com credencial
            const encKeyStatus = getCacheEncryptionKeyStatus();
            if (!encKeyStatus.configured) {
                logger.error(`❌ [ShortUrl] Criptografia de cache indisponível (${encKeyStatus.code})`);
                return res.status(503).json({
                    success: false,
                    code: encKeyStatus.code,
                    error: 'Armazenamento seguro de credenciais em cache indisponível no momento'
                });
            }

            // Gerar código curto único
            const shortCode = await ShortUrlGenerator.generateUnique(
                (code) => DatabaseHelpers.shortCodeExists(code)
            );

            // Construir long URL pública SEM expor apiKey
            const params = new URLSearchParams({
                name: robotName,
                url: salesUrl,
                instructions: instructions || '',
                wlId: shortCode
            });
            const longUrl = `/chatbot?${params.toString()}`;

            // Salvar no banco
            await DatabaseHelpers.createShortUrl(apiKey, {
                shortCode,
                longUrl,
                robotName,
                salesUrl,
                instructions: instructions || '',
                tenantUuid: req.tenantId || (req.session && req.session.tenantId) || null,
                metadata: {
                    createdVia: 'dashboard',
                    userAgent: req.headers['user-agent']
                }
            });

            // Salvar no cache Redis (1 hora) com criptografia AEAD AES-256-GCM
            const cacheData = {
                short_code: shortCode,
                api_key: apiKey,
                long_url: longUrl,
                robot_name: robotName,
                sales_url: salesUrl,
                instructions: instructions || '',
                status: 'active'
            };
            const encCache = encryptShortUrlCacheRecord(shortCode, cacheData);
            if (!encCache.ok) {
                logger.error(`❌ [ShortUrl] Falha ao criptografar cache (${encCache.code})`);
                return res.status(503).json({
                    success: false,
                    code: encCache.code || 'CACHE_ENCRYPTION_FAILED',
                    error: 'Armazenamento seguro de credenciais em cache indisponível no momento'
                });
            }
            await CacheManager.set(`short_url:${shortCode}`, encCache.serialized, 3600);

            // Analytics
            analyticsManager.trackEvent(apiKey, 'short_url_created', {
                shortCode,
                robotName
            });

            // Construir short URL completo
            const protocol = req.protocol;
            const host = req.get('host');
            const shortUrl = `${protocol}://${host}/l/${shortCode}`;
            const calendarHash = schedulingManager ? schedulingManager.generatePublicHash(apiKey) : null;

            logger.info(`✅ Short URL criado: ${formatSafeLogUrl(shortUrl)} para tenant ${formatTenantLogRef(apiKey, req.tenantId || req.session?.tenantId)}`);

            res.json({
                success: true,
                shortCode,
                shortUrl,
                longUrl: `${protocol}://${host}${longUrl}`,
                calendarHash,
                message: 'Short URL created successfully'
            });

        } catch (error) {
            const safeErrMsg = redactSensitiveErrorMessage(error?.message, 'Erro desconhecido');
            logger.error('❌ Erro ao criar short URL:', safeErrMsg);
            res.status(500).json({
                success: false,
                error: 'Failed to create short URL: ' + safeErrMsg
            });
        }
    });

    console.log('✅ Rotas V3.0 configuradas');

    // ===== 🤖 MEUS ASSISTENTES - CRUD API (Isolado, Feature Flag Gated) =====
    // Leitura via short_urls (PostgreSQL) — mesma fonte do Dashboard Analytics

    // GET /api/assistants — List all assistants for the tenant
    // REDESIGN: Lê da tabela short_urls (mesma fonte do Dashboard Analytics)
    // Fallback seguro: retorna [] se banco falhar — zero impacto em funcionalidades existentes
    app.get('/api/assistants', async (req, res) => {
        try {
            // Priorizar sessão para evitar conflito (TENANCY SAFE)
            const apiKey = req.session?.validatedApiKey || req.query.apiKey;
            const tenantUuid = req.session?.tenantId;
            if (!apiKey || !tenantUuid) return res.status(401).json({ success: false, error: 'API Key e tenant são obrigatórios' });

            // Validar a credencial via API Key Manager para garantir associação apiKey↔tenant
            const validation = await validateApiKey(apiKey);
            if (!validation.success) {
                return res.status(validation.isInfraError ? 503 : 401).json({ success: false, error: validation.error || "Credencial inválida" });
            }
            if (String(validation.tenant.id) !== String(tenantUuid)) {
                return res.status(401).json({ success: false, error: "Associação API key/tenant inválida" });
            }
            try {
                if (featureFlags && featureFlags.isEnabled('FEATURE_MEUS_ASSISTENTES') === false) {
                    return res.status(403).json({ success: false, error: 'Funcionalidade desabilitada' });
                }
            } catch (ffErr) {
                console.warn('🤖 [Assistentes] Feature flag check falhou, permitindo acesso (fallback):', ffErr.message);
            }

            let assistants = [];
            try {
                const shortUrls = await DatabaseHelpers.getShortUrlsByApiKey(apiKey);
                const protocol = req.protocol;
                const host = req.get('host');
                const calHash = (schedulingManager && apiKey) ? schedulingManager.generatePublicHash(apiKey) : null;
                assistants = shortUrls.map(s => ({
                    id: s.short_code,
                    shortCode: s.short_code,
                    name: s.robot_name || 'Assistente IA',
                    salesUrl: s.sales_url || '',
                    instructions: s.instructions || '',
                    shortUrl: `${protocol}://${host}/l/${s.short_code}`,
                    calendarHash: calHash,
                    accessCount: s.access_count || 0,
                    createdAt: s.created_at,
                    status: s.status || 'active'
                }));
            } catch (dbErr) {
                console.warn('🤖 [Assistentes] Fallback: erro ao ler short_urls:', dbErr.message);
                // Fallback seguro: retorna array vazio (comportamento anterior)
            }

            // SAFE PATCH - BUG-LEADS-002: Contagem de leads usando mesma fonte do Dashboard
            let totalLeads = 0;
            try {
                const leadSys = getLeadSystem(apiKey, tenantUuid);
                totalLeads = leadSys.getLeads().length;
            } catch (leadsErr) {
                // Silencioso — leads é best-effort
            }

            console.log(`🤖 [Assistentes] GET - Tenant ${formatTenantLogRef(apiKey, tenantUuid)} → ${assistants.length} assistentes, ${totalLeads} leads`);
            res.json({ success: true, assistants, total: assistants.length, totalLeads });
        } catch (error) {
            console.error('🤖 [Assistentes] Erro no GET:', error.message);
            // Retornar lista vazia ao invés de erro 500 (graceful degradation)
            res.json({ success: true, assistants: [], total: 0, totalLeads: 0 });
        }
    });

    // ===== 🤖 PUBLICAÇÃO — Ativar/desativar assistente =====
    // PATCH /api/assistants/:shortCode/status — alterna status active/inactive
    app.patch('/api/assistants/:shortCode/status', async (req, res) => {
        try {
            const apiKey = req.session?.validatedApiKey || req.body?.apiKey || req.headers['x-api-key'];
            const { status } = req.body || {};
            if (!apiKey) return res.status(401).json({ success: false, error: 'API Key é obrigatória' });
            if (!status || !['active', 'inactive'].includes(status)) {
                return res.status(400).json({ success: false, error: "status deve ser 'active' ou 'inactive'" });
            }
            const updated = await DatabaseHelpers.updateShortUrlStatus(apiKey, req.params.shortCode, status);
            if (!updated) {
                return res.status(404).json({ success: false, error: 'Assistente não encontrado ou sem permissão' });
            }
            res.json({ success: true, shortCode: req.params.shortCode, status, message: `Assistente ${status === 'active' ? 'publicado' : 'desativado'}` });
        } catch (error) {
            console.error('🤖 [Assistentes] Erro PATCH status:', error.message);
            res.status(500).json({ success: false, error: 'Erro ao alterar status do assistente' });
        }
    });

    // ===== 🤖 PUBLICAÇÃO — Atualizar configuração do assistente =====
    // PUT /api/assistants/:shortCode — atualiza nome, salesUrl, instructions
    app.put('/api/assistants/:shortCode', async (req, res) => {
        try {
            const apiKey = req.session?.validatedApiKey || req.body?.apiKey || req.headers['x-api-key'];
            const { robotName, salesUrl, instructions } = req.body || {};
            if (!apiKey) return res.status(401).json({ success: false, error: 'API Key é obrigatória' });
            if (robotName === undefined && salesUrl === undefined && instructions === undefined) {
                return res.status(400).json({ success: false, error: 'Informe ao menos um campo para atualizar' });
            }
            const updated = await DatabaseHelpers.updateShortUrlConfig(apiKey, req.params.shortCode, { robotName, salesUrl, instructions });
            if (!updated) {
                return res.status(404).json({ success: false, error: 'Assistente não encontrado ou sem permissão' });
            }
            res.json({ success: true, shortCode: req.params.shortCode, updated: { robotName, salesUrl, instructions } });
        } catch (error) {
            console.error('🤖 [Assistentes] Erro PUT config:', error.message);
            res.status(500).json({ success: false, error: 'Erro ao atualizar configuração do assistente' });
        }
    });

    console.log('✅ 🤖 Rotas PATCH/PUT /api/assistants/:shortCode configuradas (publicação)');
    console.log('✅ 🤖 Rota GET /api/assistants configurada (lê de short_urls)');
    console.log('🔗 Short URLs habilitadas: GET /l/:code, POST /api/create-short-url');

    // 🛡️ BILLING BLINDADO — Rotas admin (aditivo, protegido por try/catch)
    try {
        const { setupAdminRoutes } = require('./admin-routes');
        setupAdminRoutes(app);
    } catch (error) {
        console.log('⚠️ Admin routes não carregadas (não crítico):', error.message);
    }

    // ===== MULTI-TENANT WHATSAPP ROUTES (NOVO) =====
    require('./whatsapp-routes')(app, logger);  // Carrega e registra rotas WhatsApp multi-tenant
    console.log('✅ Rotas Multi-Tenant WhatsApp integradas');

    // ===== CANAL WHATSAPP NATIVO (WA-CHANNEL-001) =====
    try {
        const { registerWhatsAppChannel } = require('./whatsapp-channel');
        registerWhatsAppChannel(app, {
            db,
            USE_POSTGRES,
            getLeadSystem,
            getApiKeyManager,  // Fase 2B: resolver tenantId (UUID)
            whatsappManager,
            analytics,
            isSchedulingInfrastructureReady: DatabaseHelpers.isSchedulingInfrastructureReady,
            reloadTenantAppointmentsCache,
            encryptionManager
        });
    } catch (waChannelErr) {
        console.warn('⚠️ [WA-CHANNEL] Canal WhatsApp não carregado (não bloqueia):', waChannelErr.message);
    }

    // ===== MULTI-TENANT CHATGPT ROUTES (NOVO) =====
    require('./chatgpt-routes')(app, logger);  // Carrega e registra rotas ChatGPT multi-tenant
    console.log('✅ Rotas Multi-Tenant ChatGPT integradas');

    // ===== V8.0 ADMIN ROUTES - COMPLIANCE =====
    try {
        const adminRoutesV8 = require('./lib/admin-routes-v8');
        app.use('/admin/v8', adminRoutesV8);
        console.log('✅ [V8.0] Rotas Admin montadas em /admin/v8');
    } catch (e) {
        console.log('⚠️ [V8.0] Rotas Admin não disponíveis:', e.message);
    }

    // ===== ROTAS DE BILLING/ANALYTICS (routes.js) =====
    try {
        setupRoutes(app);
        console.log('✅ Rotas de Billing/Analytics registradas (routes.js)');
    } catch (e) {
        console.log('⚠️ Rotas de Billing/Analytics não disponíveis:', e.message);
    }

    // ===== V8.0 RATE LIMITER MIDDLEWARE (OPCIONAL - CONTROLADO POR FEATURE FLAG) =====
    if (rateLimiterAdvanced && featureFlags && featureFlags.isEnabled('FEATURE_ADVANCED_RATE_LIMIT')) {
        try {
            app.use(rateLimiterAdvanced.middleware());
            console.log('✅ [V8.0] Rate Limiter Avançado ATIVADO');
        } catch (e) {
            console.log('⚠️ [V8.0] Rate Limiter Avançado falhou:', e.message);
        }
    }

    // ===== V8.0 ENCRYPTION MANAGER INITIALIZATION =====
    if (encryptionManager) {
        try {
            await encryptionManager.initialize(); // R3.3: await — fn é async
            console.log('✅ [V8.0] Encryption Manager inicializado');
        } catch (e) {
            console.log('⚠️ [V8.0] Encryption Manager falhou:', e.message);
        }
    }

    // 🔧 ADMIN ROUTES — 10 endpoints /api/admin/* para billing blindado
    try {
        const { setupAdminRoutes } = require('./admin-routes');
        setupAdminRoutes(app);
        console.log('✅ Admin routes (billing) carregadas');
    } catch (error) {
        console.log('⚠️ Admin routes não carregadas (não crítico):', error.message);
    }

    // ===== V2.0 GROWTH LOOP: /criar-link (ADITIVO, try/catch + fallback) =====
    try {
        const criarLinkPath = path.join(__dirname, 'public', 'criar-link.html');
        app.get('/criar-link', (req, res) => {
            try {
                const fs = require('fs');
                if (fs.existsSync(criarLinkPath)) {
                    console.log(`[V2.0 Growth] /criar-link acessado — ref=${req.query.ref || 'direct'}`);
                    res.sendFile(criarLinkPath);
                } else {
                    console.warn('[V2.0 Growth] criar-link.html não encontrado, fallback para demo');
                    res.redirect('/public/demo.html');
                }
            } catch (routeErr) {
                console.error('[V2.0 Growth] Erro na rota /criar-link:', routeErr.message);
                res.redirect('/public/demo.html');
            }
        });
        console.log('✅ [V2.0] Rota /criar-link configurada (Growth Loop)');
    } catch (e) {
        console.warn('⚠️ [V2.0] Rota /criar-link não disponível:', e.message);
    }

    // ═══════════════════════════════════════════════════════════════════
    // 🔥 V11.3 — ENDPOINTS FALLBACK INVISÍVEL (CHECKOUT MAGIC)
    // Protegido por FEATURE_V11_3_FALLBACK + try/catch total
    // ═══════════════════════════════════════════════════════════════════

    // POST /api/confirm-checkout — Salva checkout link (user confirmed ou auto)
    app.post('/api/confirm-checkout', async (req, res) => {
        try {
            const _v113Enabled = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V11_3_FALLBACK');
            if (!_v113Enabled || !_v113SaveCheckoutLink) {
                return res.json({ success: false, error: 'V11.3 não habilitado' });
            }

            const { apiKey, checkoutUrl, source, salesUrl } = req.body || {};
            if (!apiKey || !checkoutUrl) {
                return res.status(400).json({ success: false, error: 'apiKey e checkoutUrl são obrigatórios' });
            }

            // SEC-05: Validar que o apiKey pertence a um tenant real
            if (process.env.FEATURE_CHECKOUT_AUTH !== 'false') {
                try {
                    const manager = getApiKeyManager();
                    const keyCheck = await manager.validateKey(apiKey);
                    if (!keyCheck.valid) {
                        console.warn(`🚫 [SEC-05] Tentativa de confirm-checkout com apiKey inválida: ${formatTenantLogRef(apiKey)}`);
                        return res.status(401).json({ success: false, error: 'API Key inválida' });
                    }
                } catch (authErr) {
                    console.error('[SEC-05] Erro ao validar apiKey no confirm-checkout:', authErr.message);
                    // Fallback: permitir (não bloquear funcionalidade existente)
                }
            }

            // Validar URL
            try { new URL(checkoutUrl); } catch (_) {
                return res.status(400).json({ success: false, error: 'URL inválida' });
            }

            // FIX V12.1: Passar salesUrl para isolamento por URL
            const saved = await _v113SaveCheckoutLink(db, apiKey, checkoutUrl, source || 'user_confirmed', true, salesUrl || null);
            console.log(`[V12.1-AUDIT] 🔗 Checkout confirmado via API: tenant=${formatTenantLogRef(apiKey)} url=${formatSafeLogUrl(checkoutUrl)} salesUrl=${salesUrl ? formatSafeLogUrl(salesUrl, 'default') : 'default'}`);

            // 🔒 HOTFIX 11.3.1: Limpar cache após confirmação para forçar refresh
            try {
                if (_v113ClearCache) _v113ClearCache(apiKey);
            } catch (_) { /* silencioso */ }

            return res.json({ success: saved, message: saved ? 'Checkout salvo com sucesso' : 'Erro ao salvar' });
        } catch (err) {
            console.warn('[V11.3] ⚠️ Erro no endpoint confirm-checkout:', err.message);
            return res.status(500).json({ success: false, error: 'Erro interno' });
        }
    });

    // GET /api/checkout-status — Retorna status do checkout do tenant
    app.get('/api/checkout-status', async (req, res) => {
        try {
            const _v113Enabled = featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V11_3_FALLBACK');
            if (!_v113Enabled || !_v113GetCheckoutStatus) {
                return res.json({ success: true, hasCheckout: false });
            }

            const apiKey = req.query.apiKey;
            const salesUrl = req.query.salesUrl || null;
            if (!apiKey) {
                return res.status(400).json({ success: false, error: 'apiKey é obrigatório' });
            }

            // FIX V12.1: Passar salesUrl para isolamento por URL
            const status = await _v113GetCheckoutStatus(db, apiKey, salesUrl);
            return res.json({ success: true, ...status });
        } catch (err) {
            console.warn('[V11.3] ⚠️ Erro no endpoint checkout-status:', err.message);
            return res.json({ success: true, hasCheckout: false });
        }
    });

    console.log('✅ [V11.3] Endpoints /api/confirm-checkout e /api/checkout-status configurados');

    // ===== SELF-SERVICE SIGNUP (Feature Flag) =====
    if (process.env.FEATURE_SELF_SERVICE_SIGNUP !== 'false') {
        try {
            const selfServiceSignup = require('./self-service-signup');
            selfServiceSignup.registerRoutes(app);
            console.log('✅ Self-Service Signup habilitado');
        } catch (e) {
            console.warn('⚠️ Self-Service Signup não disponível:', e.message);
        }
    }

    // ===== LOGOUT REAL (Sempre disponível para encerrar sessão) =====
    try {
        const authLogin = require('./auth-login');
        if (typeof authLogin.registerLogoutRoute === 'function') {
            authLogin.registerLogoutRoute(app);
        }
    } catch (e) {
        console.warn('⚠️ Rota de logout não disponível:', e.message);
    }

    // ===== EMAIL/SENHA LOGIN (Feature Flag) =====
    if (process.env.FEATURE_EMAIL_LOGIN !== 'false') {
        try {
            const authLogin = require('./auth-login');
            authLogin.registerLoginRoutes(app);
            console.log('🔐 Login por Email/Senha habilitado');
        } catch (e) {
            console.warn('⚠️ Auth Login não disponível:', e.message);
        }
    }

    // ===== WIDGET TOKEN ROUTES (Feature Flag) =====
    if (process.env.FEATURE_WIDGET_TOKEN !== 'false') {
        try {
            const widgetToken = require('./widget-token');
            widgetToken.registerWidgetTokenRoutes(app);
            // Migration: garantir que coluna widget_token existe
            widgetToken.ensureWidgetTokenColumn().catch(e => {
                console.warn('⚠️ Widget Token migration:', e.message);
            });
            console.log('🔐 Widget Token rotas habilitadas');
        } catch (e) {
            console.warn('⚠️ Widget Token não disponível:', e.message);
        }
    }

    // ===== EMAIL QUEUE WORKER - Onboarding Automatizado =====
    if (process.env.FEATURE_ONBOARDING_EMAILS !== 'false') {
        try {
            const { initEmailQueue, processEmailQueue } = require('./email-queue-worker');
            initEmailQueue().catch(e => console.warn('⚠️ [EmailQueue] Init falhou:', e.message)); // R3.4a
            const emailQueueTimer = setInterval(() => processEmailQueue().catch(e => console.error('❌ [EmailQueue] Interval:', e.message)), 5 * 60 * 1000);
            if (emailQueueTimer && typeof emailQueueTimer.unref === 'function') emailQueueTimer.unref();
            // Processar imediatamente na inicialização (emails pendentes)
            setTimeout(() => processEmailQueue().catch(e => console.error('❌ [EmailQueue] Boot:', e.message)), 10000); // R3.4c
            console.log('📧 [Onboarding] Email Queue Worker ativo (interval: 5min)');
        } catch (e) {
            console.warn('⚠️ [Onboarding] Email Queue Worker não disponível:', e.message);
        }
    }

    // ===== STRIPE BILLING ROUTES =====
    if (process.env.STRIPE_SECRET_KEY) {
        try {
            const { registerStripeRoutes } = require('./stripe-routes');
            registerStripeRoutes(app);
            console.log('💳 Stripe Billing habilitado');
        } catch (e) {
            console.warn('⚠️ Stripe Routes não disponível:', e.message);
        }
    } else {
        console.log('⚠️ Stripe desabilitado (STRIPE_SECRET_KEY não configurada)');
    }

    // ===== CHATBOT TEMPLATES (Feature Flag) =====
    if (process.env.FEATURE_TEMPLATES !== 'false') {
        try {
            const { registerTemplateRoutes } = require('./chatbot-templates');
            registerTemplateRoutes(app);
            console.log('📋 Chatbot Templates habilitado');
        } catch (e) {
            console.warn('⚠️ Chatbot Templates não disponível:', e.message);
        }
    }

    // ===== PROGRAMA DE AFILIADOS (Feature Flag) =====
    if (process.env.FEATURE_AFFILIATES !== 'false') {
        try {
            const { registerAffiliateRoutes, ensureAffiliatesTables } = require('./affiliate-program');
            registerAffiliateRoutes(app);
            ensureAffiliatesTables().catch(e => {
                console.warn('⚠️ [Affiliates] Migration:', e.message);
            });
            console.log('🤝 Programa de Afiliados habilitado');
        } catch (e) {
            console.warn('⚠️ Programa de Afiliados não disponível:', e.message);
        }
    }

    // ===== WEEKLY REPORT (Feature Flag) =====
    if (process.env.FEATURE_WEEKLY_REPORT !== 'false') {
        try {
            const { scheduleWeeklyReports } = require('./weekly-report');
            // Agendar para executar 1x por semana (segunda-feira 9h)
            const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
            const weeklyReportTimer = setInterval(() => scheduleWeeklyReports().catch(e => console.error('❌ [WeeklyReport] Interval:', e.message)), WEEK_MS); // R3.5a
            if (weeklyReportTimer && typeof weeklyReportTimer.unref === 'function') weeklyReportTimer.unref();
            // Primeira execução: 30s após boot (para testar)
            setTimeout(() => scheduleWeeklyReports().catch(e => console.error('❌ [WeeklyReport] Boot:', e.message)), 30000); // R3.5b
            console.log('📊 Weekly Report habilitado (interval: 7 dias)');
        } catch (e) {
            console.warn('⚠️ Weekly Report não disponível:', e.message);
        }
    }

    // [SANEAMENTO CORR-27] Catch-all 404 handler para URLs não atendidas
    // Posicionado APÓS todas as rotas e express.static, ANTES do app.listen
    // Retorna HTTP 404 real em vez de Soft 404 (redirect para home ou "Cannot GET")
    app.use((req, res) => {
        // Não interceptar requisições de API — essas já têm seus próprios handlers
        if (req.path.startsWith('/api/')) {
            return res.status(404).json({ success: false, error: 'Endpoint não encontrado' });
        }
        // Para requisições web, retornar página 404 com noindex
        res.status(404).send(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="robots" content="noindex, nofollow">
    <title>Página não encontrada — LinkMágico</title>
    <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; background: #f8f9fa; color: #333; }
        .container { text-align: center; padding: 2rem; }
        h1 { font-size: 4rem; margin: 0; color: #6c63ff; }
        p { font-size: 1.2rem; margin: 1rem 0; }
        a { color: #6c63ff; text-decoration: none; font-weight: 600; }
        a:hover { text-decoration: underline; }
    </style>
</head>
<body>
    <div class="container">
        <h1>404</h1>
        <p>A página que você procura não existe ou foi movida.</p>
        <a href="/">Voltar para o início</a>
    </div>
</body>
</html>`);
    });

    if (require.main === module) {
        app.listen(PORT, '0.0.0.0', () => {
        logger.info('Server running on port ' + PORT);

        console.log(`🌐 Servidor rodando em http://0.0.0.0:${PORT}`);
        console.log(`📊 Dashboard: http://0.0.0.0:${PORT}/api/system/status`);
        console.log(`🚀 LinkMágico v7.0 SUPERINTELIGENTE running on http://0.0.0.0:${PORT}`);
        console.log(`📊 Health check: http://0.0.0.0:${PORT}/health`);
        console.log(`🤖 Chatbot disponível em: http://0.0.0.0:${PORT}/chatbot`);
        console.log(`🔧 Widget JS disponível em: http://0.0.0.0:${PORT}/public/widget.js`);
        console.log(`🎯 Sistema de captura de leads PERSISTENTE ATIVADO`);
        console.log(`📈 Painel de leads: http://0.0.0.0:${PORT}/admin/leads`);
        console.log(`📞 Extração de contatos: ATIVADA`);
        console.log(`🧠 SUPERINTELIGÊNCIA CONVERSACIONAL: ATIVADA`);
        console.log(`🎭 Detecção de sarcasmo e ironia: IMPLEMENTADA`);
        console.log(`🧩 Análise de múltiplas intenções: FUNCIONANDO`);
        console.log(`💾 Memória conversacional avançada: OPERACIONAL`);
        console.log(`🎨 Personalidades adaptativas: CONSULTIVO, EMPÁTICO, TÉCNICO, MOTIVACIONAL`);
        console.log(`🚨 Detecção de urgência: ATIVADA`);
        console.log(`📅 Sistema de agendamento: IMPLEMENTADO`);
        console.log(`🎯 Botões fixos no topo: FUNCIONANDO`);
        console.log(`👥 Jornada do cliente: Análise inteligente ATIVADA`);
        console.log(`🧠 Endpoint superinteligente: /api/process-chat-inteligente`);
        console.log(`🎉 SISTEMA SUPERINTELIGENTE IMPLANTADO COM SUCESSO!`);

        // MISSAO 42 — Inicializar Commercial Events com DB
        if (commercialEvents && commercialEvents.init && db) {
            try { commercialEvents.init(db); console.log('✅ [M42] Commercial Events inicializado com DB'); } catch(_) {}
        }

        // ===== INFORMAÇÕES V8.0 =====
        console.log('');
        console.log('═══════════════════════════════════════════');
        console.log('  📦 LINK MÁGICO V8.0 - MELHORIAS ATIVADAS');
        console.log('═══════════════════════════════════════════');
        console.log(`  🎛️ Feature Flags: ${featureFlags ? 'CARREGADO' : 'OFF'}`);
        console.log(`  📋 Audit Logger: ${auditLogger ? 'CARREGADO' : 'OFF'}`);
        console.log(`  🧠 Persistent Memory: ${persistentMemory ? 'CARREGADO' : 'OFF'}`);
        console.log(`  🎭 Enhanced Sentiment: ${enhancedSentiment ? 'CARREGADO' : 'OFF'}`);
        console.log('───────────────────────────────────────────');
        console.log('  🔒 COMPLIANCE V8.0');
        console.log('───────────────────────────────────────────');
        console.log(`  🚦 Rate Limiter: ${rateLimiterAdvanced ? 'CARREGADO' : 'OFF'}`);
        console.log(`  📋 LGPD Consent: ${lgpdConsentManager ? 'CARREGADO' : 'OFF'}`);
        console.log(`  🔐 Encryption: ${encryptionManager ? 'CARREGADO' : 'OFF'}`);
        console.log('───────────────────────────────────────────');
        console.log(`  🛠️ Admin V8.0: /admin/v8/status`);
        console.log('═══════════════════════════════════════════');

        // ===== V9.0 BLINDADA =====
        console.log('');
        console.log('═══════════════════════════════════════════');
        console.log('  🚀 LINK MÁGICO V9.0 — BLINDADA');
        console.log('═══════════════════════════════════════════');
        console.log('  🏥 Health V9: /healthz (DB, Mem, EventLoop)');
        console.log('  🚦 Rate Limiter V9: whitelist + stress + tiers');
        console.log('  ⚡ Circuit Breaker: LLM/Puppeteer/Extração');
        console.log('  🧠 Cache LLM V9: TTL 5min + normalização');
        console.log('  📊 Logs: JSON estruturado');
        console.log('═══════════════════════════════════════════');

        // ═══ V14.0 — Inicialização Auto-Otimização ═══
        try {
            const _v14Enabled = process.env.FEATURE_V14_SELF_OPTIMIZING === 'true' ||
                (featureFlags && featureFlags.isEnabled && featureFlags.isEnabled('FEATURE_V14_SELF_OPTIMIZING'));

            if (_v14Enabled && db) {
                console.log('');
                console.log('═══════════════════════════════════════════');
                console.log('  🧠 V14.0 — AUTO-OTIMIZAÇÃO ATIVA');
                console.log('═══════════════════════════════════════════');

                // Criar índices
                if (_v14Logger && _v14Logger.ensureIndexes) {
                    _v14Logger.ensureIndexes(db).catch(() => {});
                }

                // Carregar pesos do DB
                if (_v14PatternAnalyzer && _v14PatternAnalyzer.loadWeightsFromDB) {
                    _v14PatternAnalyzer.loadWeightsFromDB(db).catch(() => {});
                }

                // Iniciar cron (análise a cada 10 min)
                if (_v14PatternAnalyzer && _v14PatternAnalyzer.startAnalysisCron) {
                    _v14PatternAnalyzer.startAnalysisCron(db);
                }

                console.log('  ✅ Logger + Analyzer + Cron ATIVOS');
                console.log('═══════════════════════════════════════════');
            } else {
                console.log('[V14] ⏸️ Auto-Otimização DESATIVADA (flag off ou sem DB)');
            }
        } catch (_v14BootErr) {
            console.warn('[V14] ⚠️ Erro na inicialização (sem impacto):', _v14BootErr.message);
        }

        // ═══ SEC-10 ACTIVATION: Auto-registro do webhook com secret ═══
        // Quando FEATURE_EVOLUTION_WEBHOOK_AUTH=true, atualiza a URL do webhook
        // na Evolution Go para incluir ?webhook_secret=TOKEN automaticamente.
        // Roda após startup (setTimeout 5s) — totalmente encapsulado.
        setTimeout(async () => {
            try {
                const _sec10Enabled = process.env.FEATURE_EVOLUTION_WEBHOOK_AUTH === 'true';
                const _sec10EvolutionUrl = process.env.CENTRAL_EVOLUTION_URL || '';
                const _sec10ApiKey = process.env.CENTRAL_EVOLUTION_API_KEY || '';
                const _sec10Secret = process.env.EVOLUTION_WEBHOOK_SECRET || _sec10ApiKey || '';
                const _sec10AppUrl = process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || 'https://linkmagico.app.br';

                if (_sec10Enabled && _sec10EvolutionUrl && _sec10Secret) {
                    console.log('');
                    console.log('═══════════════════════════════════════════');
                    console.log('  🔒 SEC-10: WEBHOOK AUTH — ATIVAÇÃO');
                    console.log('═══════════════════════════════════════════');

                    const _sec10WebhookUrl = `${_sec10AppUrl}/api/webhook/evolution?webhook_secret=${encodeURIComponent(_sec10Secret)}`;
                    const _sec10Axios = require('axios');

                    const _sec10Resp = await _sec10Axios.post(
                        `${_sec10EvolutionUrl}/instance/connect`,
                        {
                            webhookUrl: _sec10WebhookUrl,
                            subscribe: ['MESSAGE']
                        },
                        { headers: { apikey: _sec10ApiKey }, timeout: 15000 }
                    ).catch(err => {
                        if (err.response?.status === 400 || err.response?.data?.message?.includes?.('connected')) {
                            console.log('  ℹ️ Instância já conectada — tentando via webhook/set...');
                            return _sec10Axios.put(
                                `${_sec10EvolutionUrl}/webhook/set`,
                                { url: _sec10WebhookUrl, events: ['MESSAGES_UPSERT'], enabled: true },
                                { headers: { apikey: _sec10ApiKey }, timeout: 15000 }
                            ).catch(fallbackErr => {
                                console.warn('  ⚠️ Fallback webhook/set também falhou:', fallbackErr.response?.data?.message || fallbackErr.message);
                                return null;
                            });
                        }
                        throw err;
                    });

                    if (_sec10Resp) {
                        console.log(`  ✅ Webhook URL atualizada com secret na Evolution Go`);
                        console.log(`  🔗 URL: ${_sec10AppUrl}/api/webhook/evolution?webhook_secret=***`);
                    } else {
                        console.warn('  ⚠️ Não foi possível atualizar automaticamente.');
                        console.warn('  📋 AÇÃO MANUAL: Atualize a webhook URL na Evolution Go para:');
                        console.warn(`     ${_sec10AppUrl}/api/webhook/evolution?webhook_secret=***`);
                    }

                    console.log('  🔐 Auth: ATIVADA (timing-safe comparison)');
                    console.log('═══════════════════════════════════════════');

                } else if (_sec10Enabled && !_sec10Secret) {
                    console.warn('⚠️ [SEC-10] FEATURE_EVOLUTION_WEBHOOK_AUTH=true mas sem CENTRAL_EVOLUTION_API_KEY!');
                }
            } catch (_sec10BootErr) {
                console.warn('[SEC-10] ⚠️ Erro na auto-ativação (sem impacto):', _sec10BootErr.message);
            }
        }, 5000); // Aguarda 5s após startup para garantir que tudo está pronto
    });
    }

})().catch(err => {
    // R3.1: Captura rejeições que escapem dos try/catch internos da IIFE
    console.error(JSON.stringify({
        level: 'fatal',
        event: 'startup_iife_rejection',
        error: String(err && err.message || err),
        stack: String(err && err.stack || ''),
        timestamp: new Date().toISOString()
    }));
    process.exit(1);
});

module.exports = { getLeadSystem, reloadTenantAppointmentsCache, generateAIResponse };
