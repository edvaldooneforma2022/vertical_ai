/**
 * 🛣️ NOVAS ROTAS DE API - Link Mágico
 * Rotas para as novas funcionalidades implementadas
 */

const express = require('express');
const { DatabaseHelpers, USE_POSTGRES } = require('./database');
const {
    CacheManager,
    isRedisConnected,
    OPERATIONAL_CACHE_PREFIXES,
    validateOperationalCachePattern
} = require('./cache');
const { adminAuth } = require('./admin-routes');
const { redactSensitiveErrorMessage } = require('./lib/cache-credential-crypto');
const { webhookManager, WebhookEvents } = require('./webhooks');
const { billingManager, PLANS } = require('./billing');
const { analyticsManager } = require('./analytics');
const { llmOptimizer } = require('./llm-optimizer');
const { knowledgeBaseManager } = require('./knowledge-base');

// [FASE 1 — PLANO TÉCNICO 13/11/2026] Import de getLeadSystem REMOVIDO.
// O módulo lib/leads/lead-capture.js cria instâncias SEM singleton e SEM PostgreSQL.
// Leads agora são consultados via DatabaseHelpers (fonte canônica, PostgreSQL).

// ===== Feature Flags (Meus Assistentes) =====
let featureFlags = null;
try {
    const ffModule = require('./lib/feature-flags');
    featureFlags = ffModule.featureFlags;
} catch (e) {
    // Feature flags não disponível — rotas protegidas retornarão 403
}
const crypto = require('crypto');

/**
 * Configurar todas as novas rotas
 */
function setupRoutes(app) {

    // ===== ROTAS DE ANALYTICS =====

    // ===== ANALYTICS PROFISSIONAL PER-TENANT =====

    /**
     * GET /api/analytics/tenant
     * Retorna métricas de analytics do tenant para a aba "Analytics Profissional".
     * Requer autenticação via requireApiKey middleware.
     * UUID canônico obrigatório — sem fallback por credencial legada.
     *
     * Query params:
     *   days (opcional) — Período em dias: 7, 30 ou 90. Padrão: 30.
     *
     * Retorna:
     *   period.days         → Período selecionado
     *   period.from         → Data inicial (inclusiva, horário Brasília)
     *   period.to           → Data final (inclusiva, horário Brasília)
     *   metrics.totalMessages   → Total de mensagens trocadas no período
     *   metrics.activeLeads     → Leads distintos com ≥1 mensagem no período
     *   metrics.leadsCaptured   → Leads capturados (created_at) no período
     *   metrics.successRate     → % de leads capturados no período com email ou telefone válido
     */
    app.get('/api/analytics/tenant', async (req, res) => {
        const startMs = Date.now();
        try {
            // --- Identidade: UUID canônico (API Key é credencial, não identidade) ---
            const tenantUuid = req.cliente?.id || req.session?.tenantId || null;

            if (!tenantUuid) {
                return res.status(401).json({
                    success: false,
                    error: 'Identificação do tenant não disponível. Autentique-se novamente.'
                });
            }

            // --- Validar parâmetro de período ---
            const VALID_DAYS = [7, 30, 90];
            const daysParam = req.query.days !== undefined ? parseInt(req.query.days, 10) : 30;

            if (Number.isNaN(daysParam) || !VALID_DAYS.includes(daysParam)) {
                return res.status(400).json({
                    success: false,
                    error: 'Período inválido. Valores aceitos: 7, 30, 90.'
                });
            }

            // --- Calcular limites do período em horário de Brasília (UTC-3) ---
            // "Hoje" em Brasília: subtrair 3 horas do UTC atual
            const nowBrasilia = new Date(Date.now() - 3 * 60 * 60 * 1000);
            const toStr = nowBrasilia.toISOString().split('T')[0];

            // "from" inclusivo: hoje - (days - 1)
            const fromDate = new Date(nowBrasilia);
            fromDate.setDate(fromDate.getDate() - (daysParam - 1));
            const fromStr = fromDate.toISOString().split('T')[0];

            // Buckets diários ordenados para série temporal (fallback seguro: sempre daysParam entradas)
            const dailyBuckets = new Map();
            const DAY_MS = 24 * 60 * 60 * 1000;
            for (let i = 0; i < daysParam; i++) {
                const dayDate = new Date(fromDate.getTime() + i * DAY_MS);
                const dayKey = dayDate.toISOString().split('T')[0];
                dailyBuckets.set(dayKey, {
                    messages: 0,
                    userMessages: 0,
                    botMessages: 0,
                    leadsCaptured: 0,
                    activeLeadIds: new Set()
                });
            }

            // --- Buscar leads do tenant (exclusivamente por UUID) ---
            let leads;
            if (typeof DatabaseHelpers.getLeadsByTenant === 'function') {
                leads = await DatabaseHelpers.getLeadsByTenant(tenantUuid);
            } else {
                console.error('❌ [analytics/tenant] DatabaseHelpers.getLeadsByTenant não disponível');
                return res.status(503).json({
                    success: false,
                    error: 'Serviço de dados temporariamente indisponível.'
                });
            }

            // --- Single-pass: calcular todas as métricas e série diária em uma única iteração ---
            let totalMessages = 0;
            const activeLeadIds = new Set();
            let leadsCaptured = 0;
            let leadsWithContact = 0;

            for (const lead of leads) {
                // 1. Verificar se o lead foi capturado no período (para leadsCaptured e successRate)
                let leadCapturedInPeriod = false;
                const createdTs = lead.created_at;
                if (createdTs) {
                    const createdDate = new Date(createdTs);
                    if (!Number.isNaN(createdDate.getTime())) {
                        const createdBrasilia = new Date(createdDate.getTime() - 3 * 60 * 60 * 1000);
                        const createdStr = createdBrasilia.toISOString().split('T')[0];
                        if (createdStr >= fromStr && createdStr <= toStr) {
                            leadCapturedInPeriod = true;
                            leadsCaptured++;
                            const createdBucket = dailyBuckets.get(createdStr);
                            if (createdBucket) {
                                createdBucket.leadsCaptured++;
                            }

                            // Verificar contato válido (somente para leads capturados no período)
                            const email = lead.email;
                            const telefone = lead.telefone || lead.phone;
                            const hasValidEmail = email && email.trim() !== '' && email !== 'Não informado';
                            const hasValidPhone = telefone && telefone.trim() !== '' && telefone !== 'Não informado';
                            if (hasValidEmail || hasValidPhone) {
                                leadsWithContact++;
                            }
                        }
                    }
                }

                // 2. Iterar mensagens para totalMessages, activeLeads e série diária
                const convs = lead.conversations;
                if (!Array.isArray(convs)) continue;

                for (const entry of convs) {
                    if (!entry || !entry.timestamp) continue;

                    const entryDate = new Date(entry.timestamp);
                    if (Number.isNaN(entryDate.getTime())) continue;

                    const entryBrasilia = new Date(entryDate.getTime() - 3 * 60 * 60 * 1000);
                    const entryStr = entryBrasilia.toISOString().split('T')[0];

                    if (entryStr >= fromStr && entryStr <= toStr) {
                        totalMessages++;
                        activeLeadIds.add(lead.id);
                        const msgBucket = dailyBuckets.get(entryStr);
                        if (msgBucket) {
                            msgBucket.messages++;
                            if (entry.isUser) {
                                msgBucket.userMessages++;
                            } else {
                                msgBucket.botMessages++;
                            }
                            msgBucket.activeLeadIds.add(lead.id);
                        }
                    }
                }
            }

            const activeLeads = activeLeadIds.size;
            const successRate = leadsCaptured > 0
                ? Math.round((leadsWithContact / leadsCaptured) * 100)
                : 0;

            const dailySeries = Array.from(dailyBuckets.entries()).map(([date, bucket]) => ({
                date,
                messages: bucket.messages,
                userMessages: bucket.userMessages,
                botMessages: bucket.botMessages,
                activeLeads: bucket.activeLeadIds.size,
                leadsCaptured: bucket.leadsCaptured
            }));

            const durationMs = Date.now() - startMs;
            console.log(`📊 [analytics/tenant] ${tenantUuid.substring(0, 8)}...: ${totalMessages} msgs, ${activeLeads} ativos, ${leadsCaptured} capturados, ${successRate}% sucesso — ${durationMs}ms (${leads.length} leads)`);

            res.json({
                success: true,
                period: {
                    days: daysParam,
                    from: fromStr,
                    to: toStr
                },
                metrics: {
                    totalMessages,
                    activeLeads,
                    leadsCaptured,
                    successRate
                },
                series: {
                    daily: dailySeries
                }
            });

        } catch (error) {
            console.error('❌ [analytics/tenant] Erro fatal:', error);
            res.status(500).json({
                success: false,
                error: 'Erro interno ao processar analytics.'
            });
        }
    });

    /**
     * GET /api/analytics/:chatbotId
     * Obter analytics de um chatbot
     */
    app.get('/api/analytics/:chatbotId', async (req, res) => {
        try {
            const { chatbotId } = req.params;
            const { days = 30 } = req.query;

            const summary = await analyticsManager.getSummary(chatbotId, parseInt(days));

            res.json({
                success: true,
                chatbotId,
                period: `${days} dias`,
                analytics: summary
            });
        } catch (error) {
            console.error('❌ Erro ao obter analytics:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao obter analytics'
            });
        }
    });

    /**
     * GET /api/analytics/:chatbotId/export
     * Exportar analytics para CSV
     */
    app.get('/api/analytics/:chatbotId/export', async (req, res) => {
        try {
            const { chatbotId } = req.params;
            const { startDate, endDate } = req.query;

            if (!startDate || !endDate) {
                return res.status(400).json({
                    success: false,
                    error: 'startDate e endDate são obrigatórios'
                });
            }

            const csv = await analyticsManager.exportToCSV(chatbotId, startDate, endDate);

            if (!csv) {
                return res.status(404).json({
                    success: false,
                    error: 'Nenhum dado encontrado para o período'
                });
            }

            res.setHeader('Content-Type', 'text/csv');
            res.setHeader('Content-Disposition', `attachment; filename=analytics-${chatbotId}.csv`);
            res.send(csv);
        } catch (error) {
            console.error('❌ Erro ao exportar analytics:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao exportar analytics'
            });
        }
    });

    // ===== ROTA: Estatísticas do Tenant para Dashboard =====
    // [FASE 1 — PLANO TÉCNICO 13/11/2026] Corrigido para usar:
    //   1. UUID canônico do tenant (req.cliente.id) — OBRIGATÓRIO
    //   2. DatabaseHelpers (PostgreSQL) em vez de lib/leads/lead-capture.js (JSON-only)
    //   3. Autenticação via requireApiKey middleware (sessão ou header X-API-Key)
    //   Sem UUID canônico, a rota rejeita a requisição.
    // [FASE 3 — 14/11/2026] Expandido para incluir conversationsToday e messagesToday.
    //   Warnings sanitizados (sem detalhes internos). Fonte única dos 3 cards principais.

    /**
     * GET /api/tenant-stats
     * Retorna estatísticas do tenant para o dashboard.
     * Requer autenticação via requireApiKey middleware (sessão ou header X-API-Key).
     * UUID canônico obrigatório — sem fallback por credencial legada.
     *
     * Retorna:
     *   stats.activeAssistants   → Card "Assistentes Ativos" (valor principal)
     *   stats.createdToday       → Card "Assistentes Ativos" (sub-indicador)
     *   stats.conversationsToday → Card "Leads Ativos Hoje" (valor principal — leads distintos com interação hoje)
     *   stats.messagesToday      → Card "Leads Ativos Hoje" (sub-indicador "Mensagens hoje")
     *   stats.totalLeads         → Card "Leads Capturados" (valor principal)
     *   stats.leadsToday         → Card "Leads Capturados" (sub-indicador)
     *   warnings[]               → Mensagens seguras sobre erros parciais (sem detalhes internos)
     */
    app.get('/api/tenant-stats', async (req, res) => {
        try {
            // [FASE 1] Resolver identidade exclusivamente pelo UUID canônico
            // O requireApiKey middleware já validou e definiu req.cliente e req.session
            const tenantUuid = req.cliente?.id || req.session?.tenantId || null;

            // Sem UUID canônico — rejeitar
            if (!tenantUuid) {
                return res.status(401).json({
                    success: false,
                    error: 'Identificação do tenant não disponível. Autentique-se novamente.'
                });
            }

            // apiKey da sessão validada — apenas para consulta de assistentes (short_urls)
            // que são indexados por api_key no banco, não por tenant UUID
            const apiKey = req.session?.validatedApiKey || null;

            let activeAssistants = 0;
            let createdToday = 0;
            let totalLeads = 0;
            let leadsToday = 0;
            let conversationsToday = 0;
            let messagesToday = 0;
            const warnings = [];

            // [FASE 3] Data de "hoje" em horário de Brasília (UTC-3)
            // Render roda em UTC; timestamps do banco estão em UTC.
            // Para o tenant brasileiro, "hoje" é UTC-3.
            const nowBrasilia = new Date(Date.now() - 3 * 60 * 60 * 1000);
            const todayStr = nowBrasilia.toISOString().split('T')[0];

            // --- Assistentes (short_urls indexados por api_key) ---
            try {
                if (apiKey) {
                    const shortUrls = await DatabaseHelpers.getShortUrlsByApiKey(apiKey);
                    // Filtrar apenas assistentes ativos (excluir soft-deleted)
                    const activeUrls = shortUrls.filter(s => s.status === 'active' || !s.status);
                    activeAssistants = activeUrls.length;

                    // Contar criados hoje (horário Brasília)
                    createdToday = activeUrls.filter(s => {
                        if (!s.created_at) return false;
                        const createdBrasilia = new Date(new Date(s.created_at).getTime() - 3 * 60 * 60 * 1000);
                        return createdBrasilia.toISOString().startsWith(todayStr);
                    }).length;
                }
            } catch (err) {
                console.warn('⚠️ [tenant-stats] Erro ao buscar assistentes:', err.message);
                warnings.push('Não foi possível carregar dados de assistentes. Tente novamente.');
            }

            // --- Leads e Conversas (PostgreSQL via DatabaseHelpers — exclusivamente por UUID) ---
            try {
                let leads;
                if (typeof DatabaseHelpers.getLeadsByTenant === 'function') {
                    leads = await DatabaseHelpers.getLeadsByTenant(tenantUuid);
                } else {
                    // getLeadsByTenant não disponível — erro explícito, não fallback por apiKey
                    console.error('❌ [tenant-stats] DatabaseHelpers.getLeadsByTenant não disponível');
                    leads = [];
                    warnings.push('Serviço de leads temporariamente indisponível.');
                }
                totalLeads = leads.length;

                // Contar leads de hoje (horário Brasília)
                leadsToday = leads.filter(l => {
                    const ts = l.created_at || l.timestamp || l.lastInteraction;
                    if (!ts) return false;
                    const tsBrasilia = new Date(new Date(ts).getTime() - 3 * 60 * 60 * 1000);
                    return tsBrasilia.toISOString().startsWith(todayStr);
                }).length;

                // [FASE 3] Contar leads ativos e mensagens de hoje
                // Formato em tenant_leads.conversations (JSONB):
                //   Array flat de objetos { timestamp, message, isUser }
                //   Cada entrada é uma mensagem individual, não uma conversa agrupada.
                //   "Leads Ativos Hoje" (conversationsToday) = leads distintos que tiveram ≥1 mensagem hoje.
                //   "Mensagens Hoje" (messagesToday) = total de mensagens trocadas hoje.
                const leadsWithConversationsToday = new Set();
                leads.forEach(lead => {
                    const convs = lead.conversations;
                    if (!Array.isArray(convs)) return;
                    convs.forEach(entry => {
                        if (!entry.timestamp) return;
                        try {
                            const entryBrasilia = new Date(new Date(entry.timestamp).getTime() - 3 * 60 * 60 * 1000);
                            if (entryBrasilia.toISOString().startsWith(todayStr)) {
                                messagesToday++;
                                leadsWithConversationsToday.add(lead.id);
                            }
                        } catch (_) {
                            // timestamp mal-formado — ignorar entrada
                        }
                    });
                });
                conversationsToday = leadsWithConversationsToday.size;

            } catch (err) {
                console.warn('⚠️ [tenant-stats] Erro ao buscar leads:', err.message);
                warnings.push('Não foi possível carregar dados de leads. Tente novamente.');
            }

            console.log(`📊 [tenant-stats] ${tenantUuid.substring(0, 8)}...: ${activeAssistants} assistants, ${totalLeads} leads, ${conversationsToday} convs today, ${messagesToday} msgs today`);

            const response = {
                success: true,
                stats: {
                    activeAssistants,
                    createdToday,
                    totalLeads,
                    leadsToday,
                    conversationsToday,
                    messagesToday
                }
            };

            // Incluir warnings apenas se existirem (não expõe detalhes internos)
            if (warnings.length > 0) {
                response.warnings = warnings;
            }

            res.json(response);

        } catch (error) {
            console.error('❌ [tenant-stats] Erro fatal:', error);
            res.status(500).json({
                success: false,
                error: 'Erro interno ao buscar estatísticas'
            });
        }
    });

    // ===== ROTAS DE WEBHOOKS =====

    /**
     * POST /api/webhooks/:chatbotId
     * Registrar novo webhook
     */
    app.post('/api/webhooks/:chatbotId', async (req, res) => {
        try {
            const { chatbotId } = req.params;
            const { eventType, url, secret, headers } = req.body;

            if (!eventType || !url) {
                return res.status(400).json({
                    success: false,
                    error: 'eventType e url são obrigatórios'
                });
            }

            const webhook = webhookManager.registerWebhook(chatbotId, eventType, url, {
                secret,
                headers
            });

            res.json({
                success: true,
                webhook
            });
        } catch (error) {
            console.error('❌ Erro ao registrar webhook:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao registrar webhook'
            });
        }
    });

    /**
     * GET /api/webhooks/:chatbotId
     * Listar webhooks de um chatbot
     */
    app.get('/api/webhooks/:chatbotId', (req, res) => {
        try {
            const { chatbotId } = req.params;
            const webhooks = webhookManager.listWebhooks(chatbotId);

            res.json({
                success: true,
                webhooks
            });
        } catch (error) {
            console.error('❌ Erro ao listar webhooks:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao listar webhooks'
            });
        }
    });

    /**
     * DELETE /api/webhooks/:chatbotId/:webhookId
     * Remover webhook
     */
    app.delete('/api/webhooks/:chatbotId/:webhookId', (req, res) => {
        try {
            const { chatbotId, webhookId } = req.params;
            const removed = webhookManager.removeWebhook(chatbotId, webhookId);

            if (removed) {
                res.json({
                    success: true,
                    message: 'Webhook removido com sucesso'
                });
            } else {
                res.status(404).json({
                    success: false,
                    error: 'Webhook não encontrado'
                });
            }
        } catch (error) {
            console.error('❌ Erro ao remover webhook:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao remover webhook'
            });
        }
    });

    /**
     * POST /api/webhooks/:chatbotId/:webhookId/test
     * Testar webhook
     */
    app.post('/api/webhooks/:chatbotId/:webhookId/test', async (req, res) => {
        try {
            const { chatbotId, webhookId } = req.params;
            const webhooks = webhookManager.listWebhooks(chatbotId);
            const webhook = webhooks.find(w => w.id === webhookId);

            if (!webhook) {
                return res.status(404).json({
                    success: false,
                    error: 'Webhook não encontrado'
                });
            }

            const result = await webhookManager.testWebhook(webhook);

            res.json({
                success: result.success,
                result
            });
        } catch (error) {
            console.error('❌ Erro ao testar webhook:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao testar webhook'
            });
        }
    });

    // ===== ROTAS DE BILLING =====

    /**
     * GET /api/plans
     * Listar todos os planos disponíveis
     */
    app.get('/api/plans', (req, res) => {
        try {
            const plans = billingManager.listPlans();

            res.json({
                success: true,
                plans
            });
        } catch (error) {
            console.error('❌ Erro ao listar planos:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao listar planos'
            });
        }
    });

    /**
     * GET /api/subscription/:userId
     * Obter assinatura de um usuário
     */
    app.get('/api/subscription/:userId', async (req, res) => {
        try {
            const { userId } = req.params;
            const subscription = await billingManager.getSubscription(userId);
            const usage = billingManager.getUsage(userId);
            const limits = await billingManager.getRemainingLimits(userId);

            res.json({
                success: true,
                subscription,
                usage,
                limits
            });
        } catch (error) {
            console.error('❌ Erro ao obter assinatura:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao obter assinatura'
            });
        }
    });

    /**
     * POST /api/subscription/:userId/upgrade
     * Fazer upgrade de plano
     */
    app.post('/api/subscription/:userId/upgrade', async (req, res) => {
        try {
            const { userId } = req.params;
            const { planId } = req.body;

            if (!planId) {
                return res.status(400).json({
                    success: false,
                    error: 'planId é obrigatório'
                });
            }

            const subscription = await billingManager.upgradePlan(userId, planId);

            res.json({
                success: true,
                subscription
            });
        } catch (error) {
            console.error('❌ Erro ao fazer upgrade:', error);
            res.status(500).json({
                success: false,
                error: error.message
            });
        }
    });

    /**
     * POST /api/subscription/:userId/checkout
     * Criar sessão de checkout
     */
    app.post('/api/subscription/:userId/checkout', async (req, res) => {
        try {
            const { userId } = req.params;
            const { planId, successUrl, cancelUrl } = req.body;

            if (!planId || !successUrl || !cancelUrl) {
                return res.status(400).json({
                    success: false,
                    error: 'planId, successUrl e cancelUrl são obrigatórios'
                });
            }

            const session = await billingManager.createCheckoutSession(
                userId,
                planId,
                successUrl,
                cancelUrl
            );

            res.json({
                success: true,
                sessionId: session.id,
                url: session.url
            });
        } catch (error) {
            console.error('❌ Erro ao criar checkout:', error);
            res.status(500).json({
                success: false,
                error: error.message
            });
        }
    });

    /**
     * POST /api/webhooks/stripe
     * Webhook do Stripe
     */
    app.post('/api/webhooks/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
        try {
            const sig = req.headers['stripe-signature'];
            const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

            if (!webhookSecret) {
                console.error('❌ STRIPE_WEBHOOK_SECRET não configurado');
                return res.status(500).send('Webhook secret not configured');
            }

            const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
            const event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);

            await billingManager.handleStripeWebhook(event);

            res.json({ received: true });
        } catch (error) {
            console.error('❌ Erro no webhook Stripe:', error);
            res.status(400).send(`Webhook Error: ${error.message}`);
        }
    });

    /**
     * GET /api/billing/limits
     * Obter limites de billing do tenant autenticado
     * SAFE PATCH - QA FIX: BUG-003
     */
    app.get('/api/billing/limits', async (req, res) => {
        try {
            // Obter API Key da sessão para identificar o tenant
            const apiKey = req.session?.validatedApiKey || req.headers['x-api-key'];

            if (!apiKey) {
                return res.status(401).json({
                    success: false,
                    error: 'Não autenticado'
                });
            }

            // Usar API Key como userId para o billingManager
            const userId = apiKey;

            const subscription = await billingManager.getSubscription(userId);
            const usage = billingManager.getUsage(userId);
            const limits = await billingManager.getRemainingLimits(userId);

            res.json({
                success: true,
                planName: subscription.plan?.name || 'Gratuito',
                planId: subscription.planId || 'free',
                limits: {
                    messages: {
                        limit: limits.messages?.limit ?? 100,
                        used: limits.messages?.used ?? 0,
                        remaining: limits.messages?.remaining ?? 100
                    },
                    extractions: {
                        limit: limits.extractions?.limit ?? 10,
                        used: limits.extractions?.used ?? 0,
                        remaining: limits.extractions?.remaining ?? 10
                    },
                    chatbots: {
                        limit: subscription.plan?.features?.maxChatbots ?? 1
                    }
                },
                usage: usage
            });
        } catch (error) {
            console.error('❌ Erro ao obter limites de billing:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao obter limites'
            });
        }
    });

    // ===== ROTAS DE KNOWLEDGE BASE =====

    /**
     * POST /api/knowledge/:chatbotId/faq
     * Adicionar FAQ
     */
    app.post('/api/knowledge/:chatbotId/faq', (req, res) => {
        try {
            const { chatbotId } = req.params;
            const { question, answer, category } = req.body;

            if (!question || !answer) {
                return res.status(400).json({
                    success: false,
                    error: 'question e answer são obrigatórios'
                });
            }

            const faq = knowledgeBaseManager.addFAQ(chatbotId, question, answer, category);

            res.json({
                success: true,
                faq
            });
        } catch (error) {
            console.error('❌ Erro ao adicionar FAQ:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao adicionar FAQ'
            });
        }
    });

    /**
     * POST /api/knowledge/:chatbotId/faqs/bulk
     * Adicionar múltiplas FAQs
     */
    app.post('/api/knowledge/:chatbotId/faqs/bulk', (req, res) => {
        try {
            const { chatbotId } = req.params;
            const { faqs } = req.body;

            if (!Array.isArray(faqs)) {
                return res.status(400).json({
                    success: false,
                    error: 'faqs deve ser um array'
                });
            }

            const addedFaqs = knowledgeBaseManager.addMultipleFAQs(chatbotId, faqs);

            res.json({
                success: true,
                count: addedFaqs.length,
                faqs: addedFaqs
            });
        } catch (error) {
            console.error('❌ Erro ao adicionar FAQs:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao adicionar FAQs'
            });
        }
    });

    /**
     * POST /api/knowledge/:chatbotId/document
     * Adicionar documento
     */
    app.post('/api/knowledge/:chatbotId/document', (req, res) => {
        try {
            const { chatbotId } = req.params;
            const { title, content, metadata } = req.body;

            if (!title || !content) {
                return res.status(400).json({
                    success: false,
                    error: 'title e content são obrigatórios'
                });
            }

            const document = knowledgeBaseManager.addDocument(chatbotId, title, content, metadata);

            res.json({
                success: true,
                document
            });
        } catch (error) {
            console.error('❌ Erro ao adicionar documento:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao adicionar documento'
            });
        }
    });

    /**
     * GET /api/knowledge/:chatbotId
     * Obter base de conhecimento completa
     */
    app.get('/api/knowledge/:chatbotId', async (req, res) => {
        try {
            const { chatbotId } = req.params;

            // SAFE PATCH - BUG-FAQ-003: Tentar PostgreSQL primeiro (persistente)
            let kb = knowledgeBaseManager.getKnowledgeBase(chatbotId);

            // Se não está em cache, tentar carregar do PostgreSQL diretamente
            if (!kb && knowledgeBaseManager.usePostgres) {
                kb = await knowledgeBaseManager.loadFromPostgres(chatbotId);
            }

            // Se ainda não existe, auto-inicializar com FAQs de exemplo
            if (!kb) {
                kb = knowledgeBaseManager.initializeKnowledgeBase(chatbotId);
                console.log(`📚 [Knowledge] KB auto-inicializada para: ${chatbotId.substring(0, 8)}...`);
            }

            res.json({
                success: true,
                knowledgeBase: kb
            });
        } catch (error) {
            console.error('❌ Erro ao obter base de conhecimento:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao obter base de conhecimento'
            });
        }
    });

    /**
     * GET /api/knowledge/:chatbotId/stats
     * Obter estatísticas da base de conhecimento
     */
    app.get('/api/knowledge/:chatbotId/stats', (req, res) => {
        try {
            const { chatbotId } = req.params;
            const stats = knowledgeBaseManager.getStats(chatbotId);

            res.json({
                success: true,
                stats
            });
        } catch (error) {
            console.error('❌ Erro ao obter estatísticas:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao obter estatísticas'
            });
        }
    });

    /**
     * DELETE /api/knowledge/:chatbotId/:entryType/:entryId
     * Remover entrada da base de conhecimento
     */
    app.delete('/api/knowledge/:chatbotId/:entryType/:entryId', (req, res) => {
        try {
            const { chatbotId, entryType, entryId } = req.params;
            const removed = knowledgeBaseManager.removeEntry(chatbotId, entryId, entryType);

            if (removed) {
                res.json({
                    success: true,
                    message: 'Entrada removida com sucesso'
                });
            } else {
                res.status(404).json({
                    success: false,
                    error: 'Entrada não encontrada'
                });
            }
        } catch (error) {
            console.error('❌ Erro ao remover entrada:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao remover entrada'
            });
        }
    });

    // ===== ROTAS DE OTIMIZAÇÃO LLM =====

    /**
     * GET /api/llm/stats/:chatbotId
     * Obter estatísticas de uso de LLM
     */
    app.get('/api/llm/stats/:chatbotId', (req, res) => {
        try {
            const { chatbotId } = req.params;
            const { days = 30 } = req.query;

            const stats = llmOptimizer.getUsageStats(chatbotId, parseInt(days));
            const savings = llmOptimizer.getSavingsSummary(chatbotId);
            const cacheStats = llmOptimizer.getCacheStats();

            res.json({
                success: true,
                usage: stats,
                savings,
                cache: cacheStats
            });
        } catch (error) {
            console.error('❌ Erro ao obter estatísticas LLM:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao obter estatísticas'
            });
        }
    });

    // ===== ROTAS DE CACHE =====

    /**
     * GET /api/cache/stats
     * Obter estatísticas globais do cache (restrito a administrador via ADMIN_SECRET_KEY)
     */
    app.get('/api/cache/stats', adminAuth, async (req, res) => {
        try {
            const stats = await CacheManager.getCacheStats();

            return res.json({
                success: true,
                stats
            });
        } catch (error) {
            const statusCode = error?.status === 503 ? 503 : 500;
            console.error('❌ Erro ao obter estatísticas do cache:', error);
            return res.status(statusCode).json({
                success: false,
                error: statusCode === 503
                    ? 'Armazenamento de cache indisponível'
                    : 'Erro ao obter estatísticas',
                code: error?.code || (statusCode === 503 ? 'CACHE_UNAVAILABLE' : 'CACHE_INTERNAL_ERROR')
            });
        }
    });

    /**
     * POST /api/cache/clear
     * Limpar cache operacional (restrito a administrador via ADMIN_SECRET_KEY, sem FLUSHALL)
     */
    app.post('/api/cache/clear', adminAuth, async (req, res) => {
        try {
            const { pattern } = req.body || {};

            if (pattern !== undefined && pattern !== null && pattern !== '') {
                const check = validateOperationalCachePattern(pattern);
                if (!check.valid) {
                    return res.status(400).json({
                        success: false,
                        error: check.error,
                        code: 'INVALID_CACHE_PATTERN',
                        allowedNamespaces: OPERATIONAL_CACHE_PREFIXES
                    });
                }

                const cleared = await CacheManager.clearCacheByPattern(check.pattern);
                return res.json({
                    success: true,
                    message: 'Cache operacional limpo com sucesso',
                    pattern: check.pattern,
                    cleared
                });
            }

            const result = await CacheManager.clearOperationalCache();
            return res.json({
                success: true,
                message: 'Cache operacional limpo com sucesso',
                namespaces: result.namespaces,
                cleared: result.cleared
            });
        } catch (error) {
            if (error?.code === 'INVALID_CACHE_PATTERN') {
                return res.status(400).json({
                    success: false,
                    error: error.message,
                    code: 'INVALID_CACHE_PATTERN',
                    allowedNamespaces: OPERATIONAL_CACHE_PREFIXES
                });
            }
            const statusCode = error?.status === 503 ? 503 : 500;
            const clearedCount = Number.isFinite(error?.clearedCount) ? error.clearedCount : 0;
            const partialCleared = Boolean(error?.partialCleared || clearedCount > 0);
            const safeDetails = redactSensitiveErrorMessage(error?.message, 'Erro desconhecido ao limpar cache');
            console.error('❌ Erro ao limpar cache:', safeDetails);
            return res.status(statusCode).json({
                success: false,
                error: statusCode === 503 ? 'Armazenamento de cache indisponível' : 'Erro ao limpar cache',
                code: error?.code || (statusCode === 503 ? 'CACHE_UNAVAILABLE' : 'CACHE_INTERNAL_ERROR'),
                details: safeDetails,
                partialCleared,
                cleared: clearedCount,
                ...(error?.failedNamespace ? { failedNamespace: error.failedNamespace } : {})
            });
        }
    });

    // ===== ROTA DE STATUS DO SISTEMA =====

    /**
     * GET /api/system/status
     * Obter status de todos os sistemas
     */
    app.get('/api/system/status', async (req, res) => {
        try {
            const status = {
                server: 'online',
                timestamp: new Date().toISOString(),
                database: {
                    type: USE_POSTGRES ? 'PostgreSQL' : 'SQLite',
                    connected: true
                },
                cache: {
                    type: isRedisConnected() ? 'Redis' : 'In-Memory',
                    connected: true,
                    stats: await CacheManager.getCacheStats()
                },
                webhooks: webhookManager.getStats(),
                features: {
                    billing: !!process.env.STRIPE_SECRET_KEY,
                    webhooks: true,
                    analytics: true,
                    llmOptimization: true,
                    knowledgeBase: true
                }
            };

            res.json({
                success: true,
                status
            });
        } catch (error) {
            console.error('❌ Erro ao obter status:', error);
            res.status(500).json({
                success: false,
                error: 'Erro ao obter status'
            });
        }
    });

    // ===== ROTAS DE ASSISTENTES (Meus Assistentes) =====

    /**
     * GET /api/assistants
     * Listar assistentes do tenant (lê de short_urls)
     */
    app.get('/api/assistants', async (req, res) => {
        try {
            const apiKey = req.session?.validatedApiKey || req.query.apiKey;
            if (!apiKey) {
                return res.status(401).json({ success: false, error: 'API Key não fornecida' });
            }

            // Feature flag check (fallback seguro: permite acesso se flag indisponível)
            try {
                if (featureFlags && typeof featureFlags.isEnabled === 'function' && featureFlags.isEnabled('FEATURE_MEUS_ASSISTENTES') === false) {
                    return res.status(403).json({ success: false, error: 'Funcionalidade desabilitada' });
                }
            } catch (ffErr) {
                console.warn('🤖 [Assistentes] Feature flag check falhou, permitindo acesso (fallback):', ffErr.message);
            }

            const shortUrls = await DatabaseHelpers.getShortUrlsByApiKey(apiKey);

            // Filter active only and map to frontend format
            const assistants = shortUrls
                .filter(s => s.status === 'active' || !s.status)
                .map(s => ({
                    id: s.id,
                    shortCode: s.short_code,
                    name: s.robot_name || s.short_code,
                    shortUrl: `${req.protocol}://${req.get('host')}/s/${s.short_code}`,
                    salesUrl: s.sales_url || '',
                    instructions: s.instructions || '',
                    accessCount: s.access_count || 0,
                    createdAt: s.created_at,
                    status: s.status || 'active'
                }));

            // SAFE PATCH - BUG-LEADS-002: Incluir contagem de leads do tenant (mesma fonte que /admin/leads)
            let totalLeads = 0;
            try {
                if (getLeadSystem) {
                    const leadSystem = getLeadSystem(apiKey);
                    const leads = leadSystem.getLeads();
                    totalLeads = leads ? leads.length : 0;
                } else {
                    // Fallback: DatabaseHelpers
                    const leads = await DatabaseHelpers.getLeads(apiKey);
                    totalLeads = leads ? leads.length : 0;
                }
            } catch (leadsErr) {
                console.warn('⚠️ Erro ao buscar leads para assistentes:', leadsErr.message);
            }

            res.json({ success: true, assistants, total: assistants.length, totalLeads });
        } catch (error) {
            console.error('❌ Erro ao listar assistentes:', error);
            res.status(500).json({ success: false, error: 'Erro ao carregar assistentes' });
        }
    });

    /**
     * DELETE /api/assistants/:id
     * Remover assistente (soft-delete no short_urls)
     */
    app.delete('/api/assistants/:id', async (req, res) => {
        try {
            const apiKey = req.session?.validatedApiKey || req.query.apiKey;
            if (!apiKey) {
                return res.status(401).json({ success: false, error: 'API Key não fornecida' });
            }

            try {
                if (featureFlags && typeof featureFlags.isEnabled === 'function' && featureFlags.isEnabled('FEATURE_MEUS_ASSISTENTES') === false) {
                    return res.status(403).json({ success: false, error: 'Funcionalidade desabilitada' });
                }
            } catch (ffErr) {
                console.warn('🤖 [Assistentes] Feature flag check falhou, permitindo acesso (fallback):', ffErr.message);
            }

            const { id } = req.params;
            const removed = await DatabaseHelpers.deleteShortUrl(apiKey, id);

            if (!removed) {
                return res.status(404).json({ success: false, error: 'Assistente não encontrado' });
            }

            // Invalidar cache Redis do short_url removido
            if (removed.short_code) {
                try {
                    const { getCacheClient } = require('./cache');
                    const cacheClient = typeof getCacheClient === 'function' ? getCacheClient() : null;
                    if (cacheClient && typeof cacheClient.del === 'function') {
                        await cacheClient.del(`short_url:${removed.short_code}`);
                    }
                } catch (cacheDelErr) {
                    console.warn('⚠️ Falha ao invalidar cache de short_url removido:', cacheDelErr.message);
                }
            }

            // ===== 🧹 LIMPEZA COMPLETA DE DADOS ASSOCIADOS =====
            // Cada bloco em try/catch isolado — se um falhar, os demais continuam
            const cleanup = { leads: 0, whitelabel: false, appointments: 0, structuredLeads: 0, knowledgeBase: 0, crm: 0 };
            const robotName = removed.robot_name;
            const shortCode = removed.short_code;

            // 1. 🎯 Limpar Leads (JSON + PostgreSQL)
            try {
                if (getLeadSystem && robotName) {
                    const leadSystem = getLeadSystem(apiKey);
                    if (leadSystem && typeof leadSystem.deleteLeadsByRobotName === 'function') {
                        cleanup.leads = leadSystem.deleteLeadsByRobotName(robotName);
                    }
                }
            } catch (err) {
                console.warn('⚠️ Limpeza de leads falhou (não crítico):', err.message);
            }

            // 2. 🎨 Limpar Whitelabel
            try {
                const { whitelabelManager } = require('./whitelabel');
                if (whitelabelManager && typeof whitelabelManager.removeSettings === 'function') {
                    await whitelabelManager.removeSettings(apiKey);
                    cleanup.whitelabel = true;
                }
            } catch (err) {
                console.warn('⚠️ Limpeza de whitelabel falhou (não crítico):', err.message);
            }

            // 3. 📅 Limpar Agendamentos (PostgreSQL)
            try {
                const delApptQuery = USE_POSTGRES
                    ? `DELETE FROM tenant_appointments WHERE api_key = $1`
                    : `DELETE FROM tenant_appointments WHERE api_key = ?`;
                const apptResult = await DatabaseHelpers.run(delApptQuery, [apiKey]);
                cleanup.appointments = apptResult?.changes || 0;
            } catch (err) {
                console.warn('⚠️ Limpeza de agendamentos falhou (não crítico):', err.message);
            }

            // 4. 📋 Limpar Leads Estruturados (structured_leads)
            try {
                const { structuredLeadsManager } = require('./structured-leads');
                if (structuredLeadsManager && typeof structuredLeadsManager.removeSettings === 'function') {
                    await structuredLeadsManager.removeSettings(apiKey);
                }
                // Fallback direto no banco
                const delStructQuery = USE_POSTGRES
                    ? `DELETE FROM structured_leads WHERE chatbot_id = $1`
                    : `DELETE FROM structured_leads WHERE chatbot_id = ?`;
                const structResult = await DatabaseHelpers.run(delStructQuery, [apiKey]);
                cleanup.structuredLeads = structResult?.changes || 0;
            } catch (err) {
                // Tabela pode não existir — ignorar silenciosamente
                console.warn('⚠️ Limpeza de leads estruturados falhou (não crítico):', err.message);
            }

            // 5. 📚 Limpar Knowledge Base
            try {
                const { knowledgeBaseManager } = require('./knowledge-base');
                if (knowledgeBaseManager && typeof knowledgeBaseManager.deleteByAssistant === 'function') {
                    await knowledgeBaseManager.deleteByAssistant(apiKey);
                }
                // Fallback direto no banco
                const delKbQuery = USE_POSTGRES
                    ? `DELETE FROM knowledge_base WHERE chatbot_id = $1`
                    : `DELETE FROM knowledge_base WHERE chatbot_id = ?`;
                const kbResult = await DatabaseHelpers.run(delKbQuery, [apiKey]);
                cleanup.knowledgeBase = kbResult?.changes || 0;
            } catch (err) {
                console.warn('⚠️ Limpeza de Knowledge Base falhou (não crítico):', err.message);
            }

            // 6. 📊 Limpar CRM/Pipeline (leads CRM, atividades, deals, follow-up)
            try {
                // Buscar tenant_id via api_key
                const tenantQuery = USE_POSTGRES
                    ? `SELECT t.id FROM tenants t JOIN api_keys ak ON ak.tenant_id = t.id WHERE ak.key_hash = $1 LIMIT 1`
                    : `SELECT tenant_uuid as id FROM tenant_leads WHERE api_key = ? LIMIT 1`;
                const crypto = require('crypto');
                const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex');
                const tenantResult = await DatabaseHelpers.get(
                    USE_POSTGRES ? tenantQuery : tenantQuery.replace('$1', '?'),
                    USE_POSTGRES ? [keyHash] : [apiKey]
                );
                const tenantId = tenantResult?.id;

                if (tenantId) {
                    // Deletar follow-up jobs e logs primeiro (dependências)
                    try {
                        const delJobsQuery = USE_POSTGRES
                            ? `DELETE FROM followup_jobs WHERE tenant_id = $1`
                            : `DELETE FROM followup_jobs WHERE tenant_id = ?`;
                        await DatabaseHelpers.run(delJobsQuery, [tenantId]);
                    } catch (e) { /* tabela pode não existir */ }

                    try {
                        const delRulesQuery = USE_POSTGRES
                            ? `DELETE FROM followup_rules WHERE tenant_id = $1`
                            : `DELETE FROM followup_rules WHERE tenant_id = ?`;
                        await DatabaseHelpers.run(delRulesQuery, [tenantId]);
                    } catch (e) { /* tabela pode não existir */ }

                    // Deletar atividades CRM
                    try {
                        const delActQuery = USE_POSTGRES
                            ? `DELETE FROM crm_activities WHERE tenant_id = $1`
                            : `DELETE FROM crm_activities WHERE tenant_id = ?`;
                        await DatabaseHelpers.run(delActQuery, [tenantId]);
                    } catch (e) { /* tabela pode não existir */ }

                    // Deletar deals CRM
                    try {
                        const delDealsQuery = USE_POSTGRES
                            ? `DELETE FROM crm_deals WHERE tenant_id = $1`
                            : `DELETE FROM crm_deals WHERE tenant_id = ?`;
                        await DatabaseHelpers.run(delDealsQuery, [tenantId]);
                    } catch (e) { /* tabela pode não existir */ }

                    // Deletar leads CRM
                    try {
                        const delCrmLeadsQuery = USE_POSTGRES
                            ? `DELETE FROM crm_leads WHERE tenant_id = $1`
                            : `DELETE FROM crm_leads WHERE tenant_id = ?`;
                        const crmResult = await DatabaseHelpers.run(delCrmLeadsQuery, [tenantId]);
                        cleanup.crm = crmResult?.changes || 0;
                    } catch (e) { /* tabela pode não existir */ }

                    // Deletar stages e pipelines CRM
                    try {
                        const delStagesQuery = USE_POSTGRES
                            ? `DELETE FROM crm_stages WHERE pipeline_id IN (SELECT id FROM crm_pipelines WHERE tenant_id = $1)`
                            : `DELETE FROM crm_stages WHERE pipeline_id IN (SELECT id FROM crm_pipelines WHERE tenant_id = ?)`;
                        await DatabaseHelpers.run(delStagesQuery, [tenantId]);
                        const delPipelineQuery = USE_POSTGRES
                            ? `DELETE FROM crm_pipelines WHERE tenant_id = $1`
                            : `DELETE FROM crm_pipelines WHERE tenant_id = ?`;
                        await DatabaseHelpers.run(delPipelineQuery, [tenantId]);
                    } catch (e) { /* tabela pode não existir */ }

                    // Deletar automações e webhooks CRM
                    try {
                        await DatabaseHelpers.run(
                            USE_POSTGRES ? `DELETE FROM crm_automation_rules WHERE tenant_id = $1` : `DELETE FROM crm_automation_rules WHERE tenant_id = ?`,
                            [tenantId]
                        );
                        await DatabaseHelpers.run(
                            USE_POSTGRES ? `DELETE FROM crm_webhooks WHERE tenant_id = $1` : `DELETE FROM crm_webhooks WHERE tenant_id = ?`,
                            [tenantId]
                        );
                    } catch (e) { /* tabelas podem não existir */ }
                }
            } catch (err) {
                console.warn('⚠️ Limpeza de CRM/Pipeline falhou (não crítico):', err.message);
            }

            // 7. 🗄️ Limpar tenant_leads restantes no PostgreSQL (que não tenham robotName)
            try {
                if (USE_POSTGRES) {
                    const delAllLeadsQuery = `DELETE FROM tenant_leads WHERE api_key = $1`;
                    await DatabaseHelpers.run(delAllLeadsQuery, [apiKey]);
                }
            } catch (err) {
                console.warn('⚠️ Limpeza final de tenant_leads falhou (não crítico):', err.message);
            }

            console.log(`🗑️ EXCLUSÃO COMPLETA do assistente: ${robotName || shortCode} (tenant ${apiKey.substring(0, 8)}...)`, cleanup);
            res.json({
                success: true,
                message: 'Assistente e todos os dados associados removidos permanentemente',
                removedId: id,
                cleanup
            });
        } catch (error) {
            console.error('❌ Erro ao remover assistente:', error);
            res.status(500).json({ success: false, error: 'Erro ao remover assistente' });
        }
    });

    console.log('✅ Novas rotas de API configuradas');
}

module.exports = { setupRoutes };
