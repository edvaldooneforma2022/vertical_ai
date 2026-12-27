/**
 * 🏢 CRM MANAGER - Link Mágico V7.0
 * Gerenciamento de Pipeline, Estágios, Leads CRM e Atividades
 * 100% desacoplado do core de chat/IA
 */

const crypto = require('crypto');
const { db, USE_POSTGRES } = require('../../database');
const { validatePublicHttpUrlSyntax, resolveAndVerifyPublicUrl } = require('../utils/ssrf-guard');

const DEFAULT_STAGES = [
    { name: 'Novo Lead', color: '#6366f1', order_index: 0 },
    { name: 'Engajado', color: '#3b82f6', order_index: 1 },
    { name: 'Em Negociação', color: '#f59e0b', order_index: 2 },
    { name: 'Proposta', color: '#8b5cf6', order_index: 3 },
    { name: 'Fechado', color: '#10b981', order_index: 4 },
    { name: 'Perdido', color: '#ef4444', order_index: 5 }
];

function generateId() {
    return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
}

function placeholder(n) {
    return USE_POSTGRES ? `$${n}` : '?';
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(val) {
    return typeof val === 'string' && UUID_REGEX.test(val.trim());
}

function safeParseJson(val, fallback) {
    if (val === null || val === undefined) return fallback;
    if (typeof val !== 'string') return val;
    try {
        return JSON.parse(val);
    } catch (_) {
        return fallback;
    }
}

function tenantWhereClause(alias = '', paramIdx = 1) {
    const p = placeholder(paramIdx);
    const cast = USE_POSTGRES ? '::text' : '';
    return `(${alias}tenant_id = ${p} OR ${alias}tenant_uuid${cast} = ${p})`;
}

class CRMManager {
    constructor() {
        this.pipelineCache = new Map();
        this.analyticsCache = new Map();
    }

    /**
     * Resolver UUID do tenant a partir de apiKey ou UUID.
     * Se já for UUID, retorna direto. Se for apiKey string, busca em api_keys.
     * @private
     */
    async _resolveTenantUUID(apiKeyOrUUID) {
        if (!apiKeyOrUUID) return null;
        const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(apiKeyOrUUID));
        if (isUUID) return apiKeyOrUUID;

        // É uma apiKey string — buscar UUID correspondente
        try {
            const keyHash = require('crypto').createHash('sha256').update(String(apiKeyOrUUID)).digest('hex');
            const q = USE_POSTGRES
                ? `SELECT tenant_id FROM api_keys WHERE key_hash = $1 AND active = true LIMIT 1`
                : `SELECT tenant_id FROM api_keys WHERE key_hash = ? AND active = 1 LIMIT 1`;
            const result = await db.query(q, [keyHash]);
            const row = (result.rows || result)[0];
            if (row?.tenant_id) return row.tenant_id;
        } catch (e) {
            // Silencioso — fallback para apiKey original
        }
        return apiKeyOrUUID; // fallback: usar como está (compatibilidade)
    }

    /**
     * Garantir que o pipeline padrão existe para o tenant.
     * Criado automaticamente na primeira interação.
     */
    async ensureDefaultPipeline(tenantId) {
        try {
            const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId);
            const checkQuery = `SELECT id FROM crm_pipelines WHERE (tenant_id = ${placeholder(1)} OR tenant_uuid ${USE_POSTGRES ? '::text' : ''} = ${placeholder(1)}) AND is_default = ${USE_POSTGRES ? 'true' : '1'} LIMIT 1`;
            const existing = await db.query(checkQuery, [tenantId]);
            const rows = existing.rows || existing;

            if (rows && rows.length > 0) {
                const pipelineId = rows[0].id;
                this.pipelineCache.set(tenantId, pipelineId);
                return pipelineId;
            }

            // Criar pipeline padrão
            const pipelineId = generateId();
            const insertPipeline = `INSERT INTO crm_pipelines (id, tenant_id, tenant_uuid, name, is_default) VALUES (${placeholder(1)}, ${placeholder(2)}, ${placeholder(3)}, ${placeholder(4)}, ${USE_POSTGRES ? 'true' : '1'})`;
            await db.query(insertPipeline, [
                pipelineId,
                tenantId,
                isUUID ? tenantId : null,
                'Pipeline Principal'
            ]);
            this.pipelineCache.set(tenantId, pipelineId);

            // Criar estágios padrão
            for (const stage of DEFAULT_STAGES) {
                const stageId = generateId();
                const insertStage = `INSERT INTO crm_stages (id, pipeline_id, name, color, order_index) VALUES (${placeholder(1)}, ${placeholder(2)}, ${placeholder(3)}, ${placeholder(4)}, ${placeholder(5)})`;
                await db.query(insertStage, [stageId, pipelineId, stage.name, stage.color, stage.order_index]);
            }

            console.log(`🏢 [CRM] Pipeline padrão criado para tenant ${tenantId.substring(0, 8)}...`);
            return pipelineId;
        } catch (error) {
            console.error('❌ [CRM] Erro ao criar pipeline padrão:', error.message);
            throw error;
        }
    }

    /**
     * Obter pipeline com estágios do tenant
     */
    async getPipeline(tenantId) {
        try {
            const pipelineId = await this.ensureDefaultPipeline(tenantId);

            const stagesQuery = `SELECT * FROM crm_stages WHERE pipeline_id = ${placeholder(1)} ORDER BY order_index ASC`;
            const stagesResult = await db.query(stagesQuery, [pipelineId]);
            const stages = stagesResult.rows || stagesResult;

            const pipelineQuery = `SELECT * FROM crm_pipelines WHERE id = ${placeholder(1)}`;
            const pipelineResult = await db.query(pipelineQuery, [pipelineId]);
            const pipeline = (pipelineResult.rows || pipelineResult)[0];

            return {
                ...pipeline,
                stages
            };
        } catch (error) {
            console.error('❌ [CRM] Erro ao obter pipeline:', error.message);
            throw error;
        }
    }

    /**
     * Calcular score do lead baseado nos dados disponíveis (0-100).
     * Quanto mais dados completos, maior o score.
     */
    calculateLeadScore(leadData) {
        let score = 0;

        // Nome informado (não genérico)
        const name = leadData.nome || leadData.name || '';
        if (name && name !== 'Não informado' && name.trim().length > 0) {
            score += 10;
        }

        // Email presente
        if (leadData.email && leadData.email.includes('@')) {
            score += 10;
        }

        // Telefone informado (sinal de alto interesse)
        const phone = leadData.telefone || leadData.phone || '';
        if (phone && phone !== 'Não informado' && phone.trim().length > 0) {
            score += 15;
        }

        // Veio do widget (tem url_origem)
        if (leadData.url_origem && leadData.url_origem.trim().length > 0) {
            score += 10;
        }

        // Empresa informada (sinal B2B)
        if (leadData.company && leadData.company.trim().length > 0) {
            score += 10;
        }

        // Já tem conversationId (engajou no chat)
        if (leadData.conversationId) {
            score += 5;
        }

        return Math.min(score, 100);
    }

    /**
     * Determinar temperatura do lead baseado no score.
     * >= 35 → hot, >= 20 → warm, < 20 → cold
     */
    determineTemperature(score) {
        if (score >= 35) return 'hot';
        if (score >= 20) return 'warm';
        return 'cold';
    }

    /**
     * Sincronizar lead do sistema de captura para o CRM.
     * Chamado via hook após criação de lead em /api/capture-lead.
     */
    async syncLeadToCRM(tenantId, leadData) {
        try {
            // ✅ Resolver UUID automaticamente — aceita apiKey string ou UUID
            tenantId = await this._resolveTenantUUID(tenantId) || tenantId;

            // Verificar se já existe no CRM
            const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId);
            const checkQuery = `SELECT id FROM crm_leads WHERE (tenant_id = ${placeholder(1)} OR tenant_uuid ${USE_POSTGRES ? '::text' : ''} = ${placeholder(1)}) AND email = ${placeholder(2)} LIMIT 1`;
            const existing = await db.query(checkQuery, [tenantId, leadData.email]);
            const rows = existing.rows || existing;

            if (rows && rows.length > 0) {
                // Atualizar last_contact_at
                const updateQuery = `UPDATE crm_leads SET last_contact_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ${placeholder(1)} AND (tenant_id = ${placeholder(2)} OR tenant_uuid ${USE_POSTGRES ? '::text' : ''} = ${placeholder(2)})`;
                await db.query(updateQuery, [rows[0].id, tenantId]);
                return rows[0].id;
            }

            // Garantir pipeline e pegar estágio "Novo Lead"
            const pipelineId = await this.ensureDefaultPipeline(tenantId);
            const stageQuery = `SELECT id FROM crm_stages WHERE pipeline_id = ${placeholder(1)} AND order_index = 0 LIMIT 1`;
            const stageResult = await db.query(stageQuery, [pipelineId]);
            const stageRows = stageResult.rows || stageResult;
            const firstStageId = stageRows.length > 0 ? stageRows[0].id : null;

            const insertQuery = `INSERT INTO crm_leads (id, tenant_id, tenant_uuid, original_lead_id, name, email, phone, source, stage_id, estimated_value, temperature, score, last_contact_at)
                VALUES (${placeholder(1)}, ${placeholder(2)}, ${placeholder(3)}, ${placeholder(4)}, ${placeholder(5)}, ${placeholder(6)}, ${placeholder(7)}, ${placeholder(8)}, ${placeholder(9)}, ${placeholder(10)}, ${placeholder(11)}, ${placeholder(12)}, CURRENT_TIMESTAMP)`;

            // Calcular score e temperatura automaticamente (com fallback seguro)
            let score = 0;
            let temperature = 'cold';
            try {
                score = this.calculateLeadScore(leadData);
                temperature = this.determineTemperature(score);
            } catch (scoreErr) {
                console.warn('⚠️ [CRM] Erro no scoring (usando cold/0 como fallback):', scoreErr.message);
            }

            const estimatedValue = parseFloat(leadData.estimated_value || leadData.estimatedValue || 0) || 0;

            // ✅ Declarar IDs antes de usar no INSERT
            const leadId = generateId();
            const originalLeadId = leadData.id || leadData.leadId || leadData.original_lead_id || null;

            await db.query(insertQuery, [
                leadId,
                tenantId,
                isUUID ? tenantId : null,
                originalLeadId,
                leadData.nome || leadData.name || 'Não informado',
                leadData.email,
                leadData.telefone || leadData.phone || '',
                leadData.url_origem ? 'widget' : 'manual',
                firstStageId,
                estimatedValue,
                temperature,
                score
            ]);

            // Registrar atividade
            await this.addActivity(tenantId, leadId, 'created', 'Lead sincronizado do widget de chat');

            // Verificar regras de follow-up para trigger 'new_lead'
            await this._checkFollowUpTriggers(tenantId, leadId, 'new_lead', null);

            // Executar regras de automação para trigger 'new_lead'
            await this._executeAutomationRules(tenantId, leadId, 'new_lead', null);

            console.log(`🏢 [CRM] Lead sincronizado: ${leadData.email} → estágio "Novo Lead" | temp: ${temperature} (score: ${score}) | valor: R$ ${estimatedValue}`);
            return leadId;
        } catch (error) {
            console.error('❌ [CRM] Erro ao sincronizar lead:', error.message);
            throw error;
        }
    }

    /**
     * Obter leads agrupados por estágio (para Kanban)
     */
    async getLeadsByStage(tenantId, pipelineId) {
        try {
            if (!pipelineId) {
                pipelineId = await this.ensureDefaultPipeline(tenantId);
            }

            const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId);
            const query = `
                SELECT cl.*, cs.name as stage_name, cs.color as stage_color, cs.order_index
                FROM crm_leads cl
                LEFT JOIN crm_stages cs ON cl.stage_id = cs.id
                WHERE (cl.tenant_id = ${placeholder(1)} OR cl.tenant_uuid ${USE_POSTGRES ? '::text' : ''} = ${placeholder(1)})
                  AND (cs.pipeline_id = ${placeholder(2)} OR cl.stage_id IS NULL)
                ORDER BY cs.order_index ASC, cl.updated_at DESC
            `;
            const result = await db.query(query, [tenantId, pipelineId]);
            const leads = result.rows || result;

            // Agrupar por estágio
            const stagesQuery = `SELECT * FROM crm_stages WHERE pipeline_id = ${placeholder(1)} ORDER BY order_index ASC`;
            const stagesResult = await db.query(stagesQuery, [pipelineId]);
            const stages = stagesResult.rows || stagesResult;

            const grouped = {};
            for (const stage of stages) {
                grouped[stage.id] = {
                    id: stage.id,
                    name: stage.name,
                    color: stage.color,
                    order_index: stage.order_index,
                    leads: []
                };
            }

            for (const lead of leads) {
                const sid = lead.stage_id;
                if (sid && grouped[sid]) {
                    grouped[sid].leads.push(lead);
                }
            }

            return Object.values(grouped).sort((a, b) => a.order_index - b.order_index);
        } catch (error) {
            console.error('❌ [CRM] Erro ao obter leads por estágio:', error.message);
            throw error;
        }
    }

    /**
     * Mover lead para outro estágio
     */
    async moveLeadToStage(tenantId, leadId, newStageId) {
        try {
            // Obter estágio atual (escopado ao tenant) — lead precisa pertencer ao tenant
            const currentQuery = `SELECT stage_id FROM crm_leads WHERE id = ${placeholder(1)} AND ${tenantWhereClause('', 2)}`;
            const currentResult = await db.query(currentQuery, [leadId, tenantId]);
            const currentRows = currentResult.rows || currentResult;
            if (currentRows.length === 0) {
                const err = new Error('Lead não encontrado');
                err.statusCode = 404;
                throw err;
            }
            const oldStageId = currentRows[0].stage_id;

            // Validar que o novo estágio pertence ao pipeline do tenant
            const pipelineId = await this.ensureDefaultPipeline(tenantId);
            const stageCheckQuery = `SELECT id FROM crm_stages WHERE id = ${placeholder(1)} AND pipeline_id = ${placeholder(2)} LIMIT 1`;
            const stageCheck = await db.query(stageCheckQuery, [newStageId, pipelineId]);
            const stageRows = stageCheck.rows || stageCheck;
            if (stageRows.length === 0) {
                const err = new Error('Estágio inválido ou não pertence ao tenant');
                err.statusCode = 400;
                throw err;
            }

            // Atualizar estágio (escopado ao tenant) — verificar rowCount
            const updateQuery = `UPDATE crm_leads SET stage_id = ${placeholder(1)}, updated_at = CURRENT_TIMESTAMP WHERE id = ${placeholder(2)} AND ${tenantWhereClause('', 3)}`;
            const updateResult = await db.query(updateQuery, [newStageId, leadId, tenantId]);
            const updated = updateResult.rowCount !== undefined ? updateResult.rowCount : (updateResult.length || 0);
            if (updated === 0) {
                const err = new Error('Lead não encontrado');
                err.statusCode = 404;
                throw err;
            }

            // Obter nomes dos estágios para log
            let oldName = 'N/A', newName = 'N/A';
            if (oldStageId) {
                const oldQ = await db.query(`SELECT name FROM crm_stages WHERE id = ${placeholder(1)}`, [oldStageId]);
                oldName = ((oldQ.rows || oldQ)[0] || {}).name || 'N/A';
            }
            const newQ = await db.query(`SELECT name FROM crm_stages WHERE id = ${placeholder(1)}`, [newStageId]);
            newName = ((newQ.rows || newQ)[0] || {}).name || 'N/A';

            // Registrar atividade
            await this.addActivity(tenantId, leadId, 'stage_change', `Movido de "${oldName}" para "${newName}"`, oldName, newName);

            // Verificar regras de follow-up para trigger 'stage_change'
            await this._checkFollowUpTriggers(tenantId, leadId, 'stage_change', newStageId);

            // Disparar webhooks externos para o evento 'stage_change'
            await this._dispatchWebhooks(tenantId, 'stage_change', {
                lead_id: leadId,
                old_stage: oldName,
                new_stage: newName,
                old_stage_id: oldStageId,
                new_stage_id: newStageId
            });

            // Executar regras de automação para trigger 'stage_change'
            await this._executeAutomationRules(tenantId, leadId, 'stage_change', newStageId);

            console.log(`🏢 [CRM] Lead ${leadId.substring(0, 8)}... movido: ${oldName} → ${newName}`);
            return { success: true, oldStage: oldName, newStage: newName };
        } catch (error) {
            console.error('❌ [CRM] Erro ao mover lead:', error.message);
            throw error;
        }
    }

    /**
     * Atualizar temperatura do lead
     */
    async updateLeadTemperature(tenantId, leadId, temperature) {
        const validTemps = ['cold', 'warm', 'hot'];
        if (!validTemps.includes(temperature)) {
            throw new Error(`Temperatura inválida: ${temperature}. Usar: ${validTemps.join(', ')}`);
        }

        const query = `UPDATE crm_leads SET temperature = ${placeholder(1)}, updated_at = CURRENT_TIMESTAMP WHERE id = ${placeholder(2)} AND ${tenantWhereClause('', 3)}`;
        await db.query(query, [temperature, leadId, tenantId]);

        await this.addActivity(tenantId, leadId, 'temperature_change', `Temperatura atualizada para ${temperature}`, null, temperature);
        return { success: true };
    }

    /**
     * Obter lead CRM por ID
     */
    async getLeadById(tenantId, leadId) {
        const query = `
            SELECT cl.*, cs.name as stage_name, cs.color as stage_color
            FROM crm_leads cl
            LEFT JOIN crm_stages cs ON cl.stage_id = cs.id
            WHERE cl.id = ${placeholder(1)} AND ${tenantWhereClause('cl.', 2)}
        `;
        const result = await db.query(query, [leadId, tenantId]);
        const rows = result.rows || result;
        return rows.length > 0 ? rows[0] : null;
    }

    /**
     * Listar todos os leads CRM do tenant
     */
    async getLeads(tenantId, filters = {}) {
        let query = `
            SELECT cl.*, cs.name as stage_name, cs.color as stage_color
            FROM crm_leads cl
            LEFT JOIN crm_stages cs ON cl.stage_id = cs.id
            WHERE ${tenantWhereClause('cl.', 1)}
        `;
        const params = [tenantId];
        let paramIndex = 2;

        if (filters.temperature) {
            query += ` AND cl.temperature = ${placeholder(paramIndex++)}`;
            params.push(filters.temperature);
        }
        if (filters.stage_id) {
            query += ` AND cl.stage_id = ${placeholder(paramIndex++)}`;
            params.push(filters.stage_id);
        }

        query += ' ORDER BY cl.updated_at DESC';

        if (filters.limit) {
            query += ` LIMIT ${placeholder(paramIndex++)}`;
            params.push(filters.limit);
        }

        const result = await db.query(query, params);
        let rows = result.rows || result;

        if (filters.search && typeof filters.search === 'string' && filters.search.trim()) {
            const term = filters.search.trim().toLowerCase();
            rows = rows.filter(r =>
                String(r.name || '').toLowerCase().includes(term) ||
                String(r.email || '').toLowerCase().includes(term) ||
                String(r.phone || '').toLowerCase().includes(term)
            );
        }

        return rows;
    }

    /**
     * Registrar atividade
     */
    async addActivity(tenantId, leadId, type, description, oldValue = null, newValue = null) {
        try {
            const id = generateId();
            const tenantUuidVal = isUuid(tenantId) ? tenantId.trim().toLowerCase() : null;
            const query = `INSERT INTO crm_activities (id, tenant_id, tenant_uuid, lead_id, type, description, old_value, new_value)
                VALUES (${placeholder(1)}, ${placeholder(2)}, ${placeholder(3)}, ${placeholder(4)}, ${placeholder(5)}, ${placeholder(6)}, ${placeholder(7)}, ${placeholder(8)})`;
            await db.query(query, [id, tenantId, tenantUuidVal, leadId, type, description, oldValue, newValue]);
            return id;
        } catch (error) {
            console.error('❌ [CRM] Erro ao registrar atividade:', error.message);
            // Não relançar — atividade é secundária
        }
    }

    /**
     * Obter atividades de um lead
     */
    async getActivities(tenantId, leadId, limit = 50) {
        const query = `SELECT * FROM crm_activities WHERE lead_id = ${placeholder(1)} AND ${tenantWhereClause('', 2)} ORDER BY created_at DESC LIMIT ${placeholder(3)}`;
        const result = await db.query(query, [leadId, tenantId, limit]);
        return result.rows || result;
    }

    /**
     * Verificar regras de follow-up para triggers
     * @private
     */
    async _checkFollowUpTriggers(tenantId, leadId, triggerType, stageId) {
        try {
            const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId);
            let query = `SELECT * FROM followup_rules WHERE (tenant_id = ${placeholder(1)} OR tenant_uuid ${USE_POSTGRES ? '::text' : ''} = ${placeholder(1)}) AND trigger_type = ${placeholder(2)} AND active = ${USE_POSTGRES ? 'true' : '1'}`;
            const params = [tenantId, triggerType];

            if (stageId && triggerType === 'stage_change') {
                query += ` AND (trigger_stage_id = ${placeholder(3)} OR trigger_stage_id IS NULL)`;
                params.push(stageId);
            }

            const result = await db.query(query, params);
            const rules = result.rows || result;

            for (const rule of rules) {
                const jobId = generateId();
                const scheduledFor = new Date(Date.now() + rule.delay_minutes * 60 * 1000).toISOString();

                const insertJob = `INSERT INTO followup_jobs (id, tenant_id, tenant_uuid, lead_id, rule_id, scheduled_for, status)
                    VALUES (${placeholder(1)}, ${placeholder(2)}, ${placeholder(3)}, ${placeholder(4)}, ${placeholder(5)}, ${placeholder(6)}, 'pending')`;
                await db.query(insertJob, [
                    jobId,
                    tenantId,
                    isUUID ? tenantId : null,
                    leadId,
                    rule.id,
                    scheduledFor
                ]);

                console.log(`📋 [CRM] Follow-up job criado: ${rule.name} → agendado para ${scheduledFor}`);
            }
        } catch (error) {
            console.error('⚠️ [CRM] Erro ao verificar triggers de follow-up:', error.message);
            // Não relançar — é secundário
        }
    }

    /**
     * Analytics CRM: conversão por estágio, tempo médio, receita por canal, taxa de resposta
     */
    async getAnalytics(tenantId) {
        try {
            const cached = this.analyticsCache.get(tenantId);
            if (cached && cached.expiresAt > Date.now()) {
                return cached.data;
            }

            const pipelineId = await this.ensureDefaultPipeline(tenantId);

            // Contagem por estágio
            const stageCountsQuery = `
                SELECT cs.name, cs.color, cs.order_index, COUNT(cl.id) as lead_count
                FROM crm_stages cs
                LEFT JOIN crm_leads cl ON cl.stage_id = cs.id AND cl.tenant_id = ${placeholder(1)}
                WHERE cs.pipeline_id = ${placeholder(2)}
                GROUP BY cs.id, cs.name, cs.color, cs.order_index
                ORDER BY cs.order_index ASC
            `;
            const stageCounts = await db.query(stageCountsQuery, [tenantId, pipelineId]);

            // Contagem por temperatura
            const tempQuery = `
                SELECT temperature, COUNT(*) as count
                FROM crm_leads WHERE tenant_id = ${placeholder(1)}
                GROUP BY temperature
            `;
            const tempCounts = await db.query(tempQuery, [tenantId]);

            // Total de leads CRM
            const totalQuery = `SELECT COUNT(*) as total FROM crm_leads WHERE tenant_id = ${placeholder(1)}`;
            const totalResult = await db.query(totalQuery, [tenantId]);

            // Receita estimada dos deals abertos
            const revenueQuery = `
                SELECT
                    COUNT(*) as total_deals,
                    COALESCE(SUM(value), 0) as total_value,
                    COALESCE(SUM(value * probability / 100.0), 0) as weighted_value
                FROM crm_deals
                WHERE tenant_id = ${placeholder(1)} AND status = 'open'
            `;
            const revenueResult = await db.query(revenueQuery, [tenantId]);

            // Follow-up stats
            const followupQuery = `
                SELECT status, COUNT(*) as count
                FROM followup_jobs WHERE tenant_id = ${placeholder(1)}
                GROUP BY status
            `;
            const followupStats = await db.query(followupQuery, [tenantId]);

            // ===== MÉTRICAS AVANÇADAS =====

            // 1. Conversão por estágio: percentual de leads em cada estágio
            const totalLeadsVal = parseInt(((totalResult.rows || totalResult)[0] || {}).total) || 0;
            const byStageRaw = (stageCounts.rows || stageCounts).map(r => ({
                name: r.name,
                color: r.color,
                count: parseInt(r.lead_count) || 0
            }));
            const conversionByStage = byStageRaw.map(s => ({
                ...s,
                conversionRate: totalLeadsVal > 0 ? Math.round((s.count / totalLeadsVal) * 100) : 0
            }));

            // 2. Tempo médio até fechamento (deals won)
            let avgTimeToClose = 0;
            try {
                const timeQuery = USE_POSTGRES
                    ? `SELECT AVG(EXTRACT(EPOCH FROM (d.updated_at - d.created_at)) / 86400.0) as avg_days
                       FROM crm_deals d WHERE d.tenant_id = ${placeholder(1)} AND d.status = 'won'`
                    : `SELECT AVG(JULIANDAY(d.updated_at) - JULIANDAY(d.created_at)) as avg_days
                       FROM crm_deals d WHERE d.tenant_id = ${placeholder(1)} AND d.status = 'won'`;
                const timeResult = await db.query(timeQuery, [tenantId]);
                avgTimeToClose = parseFloat(((timeResult.rows || timeResult)[0] || {}).avg_days) || 0;
            } catch (e) { /* ignore */ }

            // 3. Receita por canal (source)
            let revenueByChannel = [];
            try {
                const channelQuery = `
                    SELECT cl.source, COUNT(d.id) as deal_count,
                        COALESCE(SUM(d.value), 0) as total_value
                    FROM crm_deals d
                    JOIN crm_leads cl ON d.lead_id = cl.id
                    WHERE d.tenant_id = ${placeholder(1)}
                    GROUP BY cl.source
                    ORDER BY total_value DESC
                `;
                const channelResult = await db.query(channelQuery, [tenantId]);
                revenueByChannel = (channelResult.rows || channelResult).map(r => ({
                    source: r.source || 'desconhecido',
                    dealCount: parseInt(r.deal_count) || 0,
                    totalValue: parseFloat(r.total_value) || 0
                }));
            } catch (e) { /* ignore */ }

            // 4. Taxa de resposta de follow-up
            let followupResponseRate = 0;
            let avgAttemptsUntilResponse = 0;
            try {
                const responseQuery = `
                    SELECT
                        COUNT(*) as total_sent,
                        SUM(CASE WHEN response_detected = ${USE_POSTGRES ? 'true' : '1'} THEN 1 ELSE 0 END) as responded
                    FROM followup_logs
                    WHERE job_id IN (SELECT id FROM followup_jobs WHERE tenant_id = ${placeholder(1)})
                    AND delivery_status = 'sent'
                `;
                const responseResult = await db.query(responseQuery, [tenantId]);
                const respRow = (responseResult.rows || responseResult)[0] || {};
                const totalSent = parseInt(respRow.total_sent) || 0;
                const responded = parseInt(respRow.responded) || 0;
                followupResponseRate = totalSent > 0 ? Math.round((responded / totalSent) * 100) : 0;

                // 5. Média de tentativas até resposta
                const attemptsQuery = `
                    SELECT AVG(fj.attempts) as avg_attempts
                    FROM followup_jobs fj
                    WHERE fj.tenant_id = ${placeholder(1)}
                    AND fj.status IN ('sent', 'cancelled')
                `;
                const attemptsResult = await db.query(attemptsQuery, [tenantId]);
                avgAttemptsUntilResponse = parseFloat(((attemptsResult.rows || attemptsResult)[0] || {}).avg_attempts) || 0;
            } catch (e) { /* ignore */ }

            const resultObject = {
                totalLeads: totalLeadsVal,
                byStage: conversionByStage,
                byTemperature: (tempCounts.rows || tempCounts).reduce((acc, r) => {
                    acc[r.temperature] = parseInt(r.count) || 0;
                    return acc;
                }, { cold: 0, warm: 0, hot: 0 }),
                deals: {
                    totalDeals: parseInt(((revenueResult.rows || revenueResult)[0] || {}).total_deals) || 0,
                    totalValue: parseFloat(((revenueResult.rows || revenueResult)[0] || {}).total_value) || 0,
                    weightedValue: parseFloat(((revenueResult.rows || revenueResult)[0] || {}).weighted_value) || 0
                },
                followup: (followupStats.rows || followupStats).reduce((acc, r) => {
                    acc[r.status] = parseInt(r.count) || 0;
                    return acc;
                }, { pending: 0, processing: 0, sent: 0, cancelled: 0, failed: 0 }),
                // Métricas avançadas
                advancedMetrics: {
                    conversionByStage,
                    avgTimeToCloseDays: Math.round(avgTimeToClose * 10) / 10,
                    revenueByChannel,
                    followupResponseRate,
                    avgAttemptsUntilResponse: Math.round(avgAttemptsUntilResponse * 10) / 10
                }
            };

            this.analyticsCache.set(tenantId, {
                data: resultObject,
                expiresAt: Date.now() + 60000 // 60 segundos
            });

            return resultObject;
        } catch (error) {
            console.error('❌ [CRM] Erro ao obter analytics:', error.message);
            throw error;
        }
    }

    /**
     * Reclassificar leads existentes que foram salvos com score=0 e temperature='cold'.
     * Recalcula score baseado nos dados disponíveis no banco.
     * Seguro: protegido por try/catch, não afeta nenhum fluxo existente.
     */
    async reclassifyExistingLeads(tenantId) {
        try {
            const query = `SELECT id, name, email, phone, source FROM crm_leads WHERE tenant_id = ${placeholder(1)} AND score = 0 AND temperature = 'cold'`;
            const result = await db.query(query, [tenantId]);
            const leads = result.rows || result;

            if (!leads || leads.length === 0) {
                console.log('🏢 [CRM] Nenhum lead para reclassificar.');
                return { updated: 0 };
            }

            let updated = 0;
            for (const lead of leads) {
                const leadData = {
                    nome: lead.name,
                    email: lead.email,
                    telefone: lead.phone,
                    url_origem: lead.source === 'widget' ? 'widget' : ''
                };

                const score = this.calculateLeadScore(leadData);
                const temperature = this.determineTemperature(score);

                if (temperature !== 'cold' || score > 0) {
                    const updateQuery = `UPDATE crm_leads SET score = ${placeholder(1)}, temperature = ${placeholder(2)}, updated_at = CURRENT_TIMESTAMP WHERE id = ${placeholder(3)} AND tenant_id = ${placeholder(4)}`;
                    await db.query(updateQuery, [score, temperature, lead.id, tenantId]);
                    updated++;
                }
            }

            console.log(`🏢 [CRM] Reclassificados ${updated}/${leads.length} leads para tenant ${tenantId.substring(0, 8)}...`);
            return { updated, total: leads.length };
        } catch (error) {
            console.error('⚠️ [CRM] Erro ao reclassificar leads (não bloqueia):', error.message);
            return { updated: 0, error: error.message };
        }
    }

    // =============================================
    // WEBHOOK DISPATCH (stage_change → external)
    // =============================================

    /**
     * Disparar webhooks externos configurados para o evento
     * @private
     */
    async _dispatchWebhooks(tenantId, eventType, payload) {
        try {
            const query = `SELECT * FROM crm_webhooks WHERE tenant_id = ${placeholder(1)} AND event_type = ${placeholder(2)} AND active = ${USE_POSTGRES ? 'true' : '1'}`;
            const result = await db.query(query, [tenantId, eventType]);
            const webhooks = result.rows || result;

            for (const wh of webhooks) {
                try {
                    // SSRF guard: validar URL do webhook antes de disparar
                    const syntax = validatePublicHttpUrlSyntax(wh.url);
                    if (!syntax.valid) {
                        console.warn(`⚠️ [CRM] Webhook bloqueado (URL inválida): ${wh.url}`);
                        continue;
                    }
                    const verified = await resolveAndVerifyPublicUrl(syntax.normalizedUrl);
                    if (!verified.ok) {
                        console.warn(`⚠️ [CRM] Webhook bloqueado (DNS/IP privado): ${wh.url}`);
                        continue;
                    }

                    const headers = typeof wh.headers === 'string' ? JSON.parse(wh.headers || '{}') : (wh.headers || {});
                    const fetchModule = typeof fetch !== 'undefined' ? fetch : require('node-fetch');
                    await fetchModule(syntax.normalizedUrl, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', ...headers },
                        body: JSON.stringify({
                            event: eventType,
                            tenant_id: tenantId,
                            timestamp: new Date().toISOString(),
                            data: payload
                        }),
                        signal: AbortSignal.timeout(5000)
                    });
                    console.log(`🔗 [CRM] Webhook enviado: ${wh.url}`);
                } catch (whErr) {
                    console.warn(`⚠️ [CRM] Webhook falhou: ${wh.url} — ${whErr.message}`);
                }
            }
        } catch (error) {
            console.warn('⚠️ [CRM] Erro ao disparar webhooks:', error.message);
        }
    }

    // =============================================
    // WEBHOOK CRUD
    // =============================================

    async createWebhook(tenantId, data) {
        const id = generateId();
        const query = `INSERT INTO crm_webhooks (id, tenant_id, event_type, url, headers)
            VALUES (${placeholder(1)}, ${placeholder(2)}, ${placeholder(3)}, ${placeholder(4)}, ${placeholder(5)})`;
        await db.query(query, [
            id, tenantId,
            data.event_type || 'stage_change',
            data.url,
            JSON.stringify(data.headers || {})
        ]);
        return { id, ...data };
    }

    async getWebhooks(tenantId) {
        const query = `SELECT * FROM crm_webhooks WHERE tenant_id = ${placeholder(1)} ORDER BY created_at DESC`;
        const result = await db.query(query, [tenantId]);
        return result.rows || result;
    }

    async deleteWebhook(tenantId, webhookId) {
        const query = `DELETE FROM crm_webhooks WHERE id = ${placeholder(1)} AND tenant_id = ${placeholder(2)}`;
        await db.query(query, [webhookId, tenantId]);
        return { deleted: true };
    }

    // =============================================
    // AUTOMATION RULES ENGINE
    // =============================================

    /**
     * Criar regra de automação condicional
     */
    async createAutomationRule(tenantId, data) {
        const id = generateId();
        const query = `INSERT INTO crm_automation_rules (id, tenant_id, name, trigger_type, condition_field, condition_operator, condition_value, action_type, action_target, action_config)
            VALUES (${placeholder(1)}, ${placeholder(2)}, ${placeholder(3)}, ${placeholder(4)}, ${placeholder(5)}, ${placeholder(6)}, ${placeholder(7)}, ${placeholder(8)}, ${placeholder(9)}, ${placeholder(10)})`;
        await db.query(query, [
            id, tenantId,
            data.name || 'Nova Regra',
            data.trigger_type || 'stage_change',
            data.condition_field || null,
            data.condition_operator || 'equals',
            data.condition_value || null,
            data.action_type || 'move_stage',
            data.action_target || null,
            JSON.stringify(data.action_config || {})
        ]);
        console.log(`⚡ [CRM] Automação criada: ${data.name}`);
        return { id, ...data };
    }

    async getAutomationRules(tenantId) {
        const query = `SELECT * FROM crm_automation_rules WHERE tenant_id = ${placeholder(1)} ORDER BY created_at DESC`;
        const result = await db.query(query, [tenantId]);
        return result.rows || result;
    }

    async deleteAutomationRule(tenantId, ruleId) {
        const query = `DELETE FROM crm_automation_rules WHERE id = ${placeholder(1)} AND tenant_id = ${placeholder(2)}`;
        await db.query(query, [ruleId, tenantId]);
        return { deleted: true };
    }

    async toggleAutomationRule(tenantId, ruleId, active) {
        const query = `UPDATE crm_automation_rules SET active = ${placeholder(1)} WHERE id = ${placeholder(2)} AND tenant_id = ${placeholder(3)}`;
        await db.query(query, [active ? (USE_POSTGRES ? true : 1) : (USE_POSTGRES ? false : 0), ruleId, tenantId]);
        return { updated: true };
    }

    /**
     * Executar regras de automação para um trigger específico
     * @private
     */
    async _executeAutomationRules(tenantId, leadId, triggerType, stageId) {
        try {
            const query = `SELECT * FROM crm_automation_rules WHERE tenant_id = ${placeholder(1)} AND trigger_type = ${placeholder(2)} AND active = ${USE_POSTGRES ? 'true' : '1'}`;
            const result = await db.query(query, [tenantId, triggerType]);
            const rules = result.rows || result;

            if (!rules || rules.length === 0) return;

            // Obter dados do lead para avaliar condições
            const leadQuery = `SELECT * FROM crm_leads WHERE id = ${placeholder(1)} AND tenant_id = ${placeholder(2)}`;
            const leadResult = await db.query(leadQuery, [leadId, tenantId]);
            const leadRows = leadResult.rows || leadResult;
            if (!leadRows || leadRows.length === 0) return;
            const lead = leadRows[0];

            for (const rule of rules) {
                try {
                    // Avaliar condição
                    if (rule.condition_field && rule.condition_value) {
                        const fieldValue = String(lead[rule.condition_field] || '');
                        const condValue = String(rule.condition_value);
                        let matches = false;

                        switch (rule.condition_operator) {
                            case 'equals': matches = fieldValue === condValue; break;
                            case 'not_equals': matches = fieldValue !== condValue; break;
                            case 'contains': matches = fieldValue.includes(condValue); break;
                            case 'greater_than': matches = parseFloat(fieldValue) > parseFloat(condValue); break;
                            case 'less_than': matches = parseFloat(fieldValue) < parseFloat(condValue); break;
                            default: matches = fieldValue === condValue;
                        }

                        if (!matches) continue; // Condição não atendida
                    }

                    // Executar ação
                    switch (rule.action_type) {
                        case 'move_stage':
                            if (rule.action_target && rule.action_target !== lead.stage_id) {
                                await this.moveLeadToStage(tenantId, leadId, rule.action_target);
                                await this.addActivity(tenantId, leadId, 'automation', `Automação "${rule.name}": movido para novo estágio`);
                            }
                            break;
                        case 'update_temperature':
                            if (rule.action_target) {
                                await this.updateLeadTemperature(tenantId, leadId, rule.action_target);
                                await this.addActivity(tenantId, leadId, 'automation', `Automação "${rule.name}": temperatura atualizada para ${rule.action_target}`);
                            }
                            break;
                        case 'add_activity':
                            await this.addActivity(tenantId, leadId, 'reminder', rule.action_target || `Lembrete: ${rule.name}`);
                            break;
                        default:
                            console.log(`⚡ [CRM] Ação desconhecida: ${rule.action_type}`);
                    }

                    console.log(`⚡ [CRM] Automação executada: ${rule.name}`);
                } catch (ruleErr) {
                    console.warn(`⚠️ [CRM] Erro na automação "${rule.name}":`, ruleErr.message);
                }
            }
        } catch (error) {
            console.warn('⚠️ [CRM] Erro ao executar automações:', error.message);
        }
    }

    // =============================================
    // CONVERSAS, HISTÓRICO E DETALHE UNIFICADO (P1)
    // =============================================

    /**
     * Busca API Keys pertencentes exclusivamente ao tenant UUID para fallback legado seguro.
     * Nunca cruza para chaves de outros tenants.
     * @private
     */
    async _resolveTenantApiKeys(tenantUuid) {
        if (!isUuid(tenantUuid)) return [];
        try {
            const q = USE_POSTGRES
                ? `SELECT key_value FROM api_keys WHERE tenant_id::text = $1 AND active = true`
                : `SELECT key_value FROM api_keys WHERE tenant_id = ? AND active = 1`;
            const res = await db.query(q, [tenantUuid.trim().toLowerCase()]);
            const rows = res.rows || res || [];
            return rows.map(r => r.key_value).filter(Boolean);
        } catch (_) {
            return [];
        }
    }

    /**
     * Busca leads operacionais (tenant_leads) estritamente isolados pelo tenant autenticado.
     * @private
     */
    async _fetchScopedTenantLeads(tenantId) {
        const rows = [];
        const seenIds = new Set();

        const pushUnique = (list) => {
            for (const row of list || []) {
                if (!row || !row.id || seenIds.has(row.id)) continue;
                seenIds.add(row.id);
                rows.push({
                    ...row,
                    metadata: safeParseJson(row.metadata, {}),
                    conversations: Array.isArray(row.conversations)
                        ? row.conversations
                        : safeParseJson(row.conversations, [])
                });
            }
        };

        if (isUuid(tenantId)) {
            const normalizedUuid = tenantId.trim().toLowerCase();
            try {
                const qUuid = USE_POSTGRES
                    ? `SELECT * FROM tenant_leads WHERE tenant_uuid::text = $1 ORDER BY updated_at DESC, created_at DESC`
                    : `SELECT * FROM tenant_leads WHERE tenant_uuid = ? ORDER BY updated_at DESC, created_at DESC`;
                const rUuid = await db.query(qUuid, [normalizedUuid]);
                pushUnique(rUuid.rows || rUuid);
            } catch (e) {
                console.warn('⚠️ [CRM] Falha ao buscar tenant_leads por UUID:', e.message);
            }

            const tenantKeys = await this._resolveTenantApiKeys(normalizedUuid);
            for (const key of tenantKeys) {
                try {
                    const qKey = USE_POSTGRES
                        ? `SELECT * FROM tenant_leads WHERE api_key = $1 AND tenant_uuid IS NULL ORDER BY updated_at DESC, created_at DESC`
                        : `SELECT * FROM tenant_leads WHERE api_key = ? AND tenant_uuid IS NULL ORDER BY updated_at DESC, created_at DESC`;
                    const rKey = await db.query(qKey, [key]);
                    pushUnique(rKey.rows || rKey);
                } catch (_) { /* noop */ }
            }
        } else if (tenantId) {
            try {
                const qLegacy = USE_POSTGRES
                    ? `SELECT * FROM tenant_leads WHERE api_key = $1 AND tenant_uuid IS NULL ORDER BY updated_at DESC, created_at DESC`
                    : `SELECT * FROM tenant_leads WHERE api_key = ? AND tenant_uuid IS NULL ORDER BY updated_at DESC, created_at DESC`;
                const rLegacy = await db.query(qLegacy, [tenantId]);
                pushUnique(rLegacy.rows || rLegacy);
            } catch (e) {
                console.warn('⚠️ [CRM] Falha ao buscar tenant_leads legado:', e.message);
            }
        }

        return rows;
    }

    /**
     * Busca agendamentos vinculados ao lead dentro do escopo do tenant.
     * @private
     */
    async _fetchScopedAppointments(tenantId, candidateLeadIds = []) {
        const cleanIds = candidateLeadIds.filter(Boolean);
        if (cleanIds.length === 0) return [];

        const results = [];
        const seen = new Set();
        const addRows = (list) => {
            for (const apt of list || []) {
                if (!apt || !apt.id || seen.has(apt.id)) continue;
                seen.add(apt.id);
                results.push({
                    ...apt,
                    metadata: safeParseJson(apt.metadata, {})
                });
            }
        };

        try {
            if (isUuid(tenantId)) {
                const normalizedUuid = tenantId.trim().toLowerCase();
                for (const lid of cleanIds) {
                    const q = USE_POSTGRES
                        ? `SELECT * FROM tenant_appointments WHERE tenant_uuid::text = $1 AND lead_id = $2 ORDER BY created_at DESC`
                        : `SELECT * FROM tenant_appointments WHERE tenant_uuid = ? AND lead_id = ? ORDER BY created_at DESC`;
                    const res = await db.query(q, [normalizedUuid, lid]);
                    addRows(res.rows || res);
                }
                const tenantKeys = await this._resolveTenantApiKeys(normalizedUuid);
                for (const key of tenantKeys) {
                    for (const lid of cleanIds) {
                        const qLeg = USE_POSTGRES
                            ? `SELECT * FROM tenant_appointments WHERE api_key = $1 AND tenant_uuid IS NULL AND lead_id = $2 ORDER BY created_at DESC`
                            : `SELECT * FROM tenant_appointments WHERE api_key = ? AND tenant_uuid IS NULL AND lead_id = ? ORDER BY created_at DESC`;
                        const rLeg = await db.query(qLeg, [key, lid]);
                        addRows(rLeg.rows || rLeg);
                    }
                }
            } else if (tenantId) {
                for (const lid of cleanIds) {
                    const q = USE_POSTGRES
                        ? `SELECT * FROM tenant_appointments WHERE api_key = $1 AND tenant_uuid IS NULL AND lead_id = $2 ORDER BY created_at DESC`
                        : `SELECT * FROM tenant_appointments WHERE api_key = ? AND tenant_uuid IS NULL AND lead_id = ? ORDER BY created_at DESC`;
                    const res = await db.query(q, [tenantId, lid]);
                    addRows(res.rows || res);
                }
            }
        } catch (err) {
            console.warn('⚠️ [CRM] Erro ao buscar agendamentos do lead:', err.message);
        }

        return results;
    }

    /**
     * Retorna o perfil completo e unificado de um lead CRM:
     * dados do CRM + conversas IA (tenant_leads) + atividades (crm_activities)
     * + agendamentos (tenant_appointments) + deals + follow-up jobs.
     */
    async getLeadFullDetails(tenantId, crmLeadId) {
        let lead = await this.getLeadById(tenantId, crmLeadId);
        let tenantLeads = [];
        let matchedTenantLead = null;

        try {
            tenantLeads = await this._fetchScopedTenantLeads(tenantId);
        } catch (e) {
            console.warn('⚠️ [CRM] Erro ao carregar tenant_leads no detalhe:', e.message);
        }

        // Suporte a abertura via original_lead_id caso venha de Web/Conversas/Agendamentos
        if (!lead) {
            try {
                const byOrigQuery = `
                    SELECT cl.*, cs.name as stage_name, cs.color as stage_color
                    FROM crm_leads cl
                    LEFT JOIN crm_stages cs ON cl.stage_id = cs.id
                    WHERE cl.original_lead_id = ${placeholder(1)} AND ${tenantWhereClause('cl.', 2)}
                    LIMIT 1
                `;
                const origRes = await db.query(byOrigQuery, [crmLeadId, tenantId]);
                const origRows = origRes.rows || origRes || [];
                if (origRows.length > 0) {
                    lead = origRows[0];
                }
            } catch (_) { }
        }

        if (!lead) {
            matchedTenantLead = tenantLeads.find(tl => tl.id === crmLeadId) || null;
            if (!matchedTenantLead) return null;

            const fallbackAppointments = await this._fetchScopedAppointments(tenantId, [matchedTenantLead.id]);
            const conversationsFallback = Array.isArray(matchedTenantLead.conversations)
                ? matchedTenantLead.conversations
                : [];

            return {
                lead: {
                    id: matchedTenantLead.id,
                    original_lead_id: matchedTenantLead.id,
                    name: matchedTenantLead.nome || matchedTenantLead.name || 'Visitante',
                    email: matchedTenantLead.email || '',
                    phone: matchedTenantLead.telefone || matchedTenantLead.phone || '',
                    source: matchedTenantLead.source || 'widget',
                    stage_id: null,
                    stage_name: 'Não sincronizado ao Pipeline',
                    temperature: 'cold',
                    score: 0,
                    estimated_value: 0,
                    is_crm_synced: false,
                    created_at: matchedTenantLead.created_at || null
                },
                originUrl: matchedTenantLead.url_origem || '',
                originalLeadStatus: matchedTenantLead.status || 'ativo',
                conversationStatus: 'active',
                conversations: conversationsFallback,
                activities: [],
                appointments: fallbackAppointments,
                deals: [],
                followupJobs: []
            };
        }

        let activities = [];
        try {
            activities = await this.getActivities(tenantId, lead.id, 100);
        } catch (e) {
            console.warn('⚠️ [CRM] Erro ao carregar atividades no detalhe:', e.message);
        }

        // Conversas Web do lead vinculado no mesmo tenant
        if (lead.original_lead_id) {
            matchedTenantLead = tenantLeads.find(tl => tl.id === lead.original_lead_id) || null;
        }
        if (!matchedTenantLead && lead.email && lead.email !== 'Não informado' && String(lead.email).includes('@')) {
            const targetEmail = String(lead.email).trim().toLowerCase();
            matchedTenantLead = tenantLeads.find(tl => String(tl.email || '').trim().toLowerCase() === targetEmail) || null;
        }

        const conversations = Array.isArray(matchedTenantLead?.conversations)
            ? matchedTenantLead.conversations
            : [];

        const appointments = await this._fetchScopedAppointments(
            tenantId,
            [lead.original_lead_id, matchedTenantLead?.id, lead.id]
        );

        let deals = [];
        try {
            const dealsQuery = `SELECT * FROM crm_deals WHERE ${tenantWhereClause('', 1)} AND lead_id = ${placeholder(2)} ORDER BY created_at DESC`;
            const dealsRes = await db.query(dealsQuery, [tenantId, lead.id]);
            deals = dealsRes.rows || dealsRes || [];
        } catch (_) {
            deals = [];
        }

        let followupJobs = [];
        try {
            const fjQuery = `
                SELECT fj.*, fr.name as rule_name, fr.channel
                FROM followup_jobs fj
                LEFT JOIN followup_rules fr ON fj.rule_id = fr.id
                WHERE ${tenantWhereClause('fj.', 1)} AND fj.lead_id = ${placeholder(2)}
                ORDER BY fj.scheduled_for DESC
                LIMIT 50
            `;
            const fjRes = await db.query(fjQuery, [tenantId, lead.id]);
            followupJobs = fjRes.rows || fjRes || [];
        } catch (_) {
            followupJobs = [];
        }

        const stageNameLower = String(lead.stage_name || '').trim().toLowerCase();
        const conversationStatus = ['fechado', 'perdido', 'closed', 'lost'].includes(stageNameLower) ? 'closed' : 'active';

        return {
            lead: { ...lead, is_crm_synced: true },
            originUrl: matchedTenantLead?.url_origem || '',
            originalLeadStatus: matchedTenantLead?.status || 'ativo',
            conversationStatus,
            conversations,
            activities,
            appointments,
            deals,
            followupJobs
        };
    }

    /**
     * Lista conversas Web / Chat-Vendedor IA do tenant com metadados de pipeline CRM.
     * Não reativa nem toca no canal WhatsApp.
     */
    async getConversationsList(tenantId, filters = {}) {
        const tenantLeads = await this._fetchScopedTenantLeads(tenantId);

        let crmLeads = [];
        try {
            const qCrm = `
                SELECT cl.id, cl.original_lead_id, cl.name, cl.email, cl.phone, cl.source,
                       cl.stage_id, cl.temperature, cl.score, cl.last_contact_at, cl.created_at, cl.updated_at,
                       cs.name as stage_name, cs.color as stage_color
                FROM crm_leads cl
                LEFT JOIN crm_stages cs ON cl.stage_id = cs.id
                WHERE ${tenantWhereClause('cl.', 1)}
                ORDER BY cl.updated_at DESC
            `;
            const rCrm = await db.query(qCrm, [tenantId]);
            crmLeads = rCrm.rows || rCrm || [];
        } catch (e) {
            console.warn('⚠️ [CRM] Erro ao carregar crm_leads para conversas:', e.message);
        }

        const byOriginalId = new Map();
        const byEmail = new Map();
        const usedCrmIds = new Set();

        for (const cl of crmLeads) {
            if (cl.original_lead_id) {
                byOriginalId.set(cl.original_lead_id, cl);
            }
            const em = String(cl.email || '').trim().toLowerCase();
            if (em && em !== 'não informado' && em.includes('@') && !byEmail.has(em)) {
                byEmail.set(em, cl);
            }
        }

        const items = [];
        for (const tl of tenantLeads) {
            const em = String(tl.email || '').trim().toLowerCase();
            const crmLead = byOriginalId.get(tl.id) || (em ? byEmail.get(em) : null) || null;
            if (crmLead) usedCrmIds.add(crmLead.id);

            const messages = Array.isArray(tl.conversations) ? tl.conversations : [];
            const lastMsgObj = messages.length > 0 ? messages[messages.length - 1] : null;
            const stageName = crmLead?.stage_name || 'Sem estágio';
            const isClosed = ['fechado', 'perdido', 'closed', 'lost'].includes(String(stageName).toLowerCase());

            items.push({
                lead_id: tl.id,
                crm_lead_id: crmLead?.id || null,
                nome: crmLead?.name || tl.nome || tl.name || 'Visitante',
                email: crmLead?.email || tl.email || '',
                telefone: crmLead?.phone || tl.telefone || tl.phone || '',
                channel: 'web',
                source: tl.source || crmLead?.source || 'widget',
                url_origem: tl.url_origem || '',
                stage_id: crmLead?.stage_id || null,
                stage_name: stageName,
                stage_color: crmLead?.stage_color || '#64748b',
                temperature: crmLead?.temperature || 'cold',
                score: crmLead?.score || 0,
                conversation_status: isClosed ? 'closed' : 'active',
                message_count: messages.length,
                last_message: lastMsgObj?.message || tl.message || '',
                last_is_user: Boolean(lastMsgObj?.isUser),
                last_interaction: lastMsgObj?.timestamp || tl.updated_at || crmLead?.last_contact_at || tl.created_at,
                created_at: tl.created_at || crmLead?.created_at || null,
                messages
            });
        }

        // Incluir leads criados diretamente no CRM sem registro em tenant_leads
        for (const cl of crmLeads) {
            if (usedCrmIds.has(cl.id)) continue;
            const stageName = cl.stage_name || 'Novo Lead';
            const isClosed = ['fechado', 'perdido', 'closed', 'lost'].includes(String(stageName).toLowerCase());
            items.push({
                lead_id: cl.original_lead_id || cl.id,
                crm_lead_id: cl.id,
                nome: cl.name || 'Visitante',
                email: cl.email || '',
                telefone: cl.phone || '',
                channel: 'web',
                source: cl.source || 'crm',
                url_origem: '',
                stage_id: cl.stage_id || null,
                stage_name: stageName,
                stage_color: cl.stage_color || '#6366f1',
                temperature: cl.temperature || 'cold',
                score: cl.score || 0,
                conversation_status: isClosed ? 'closed' : 'active',
                message_count: 0,
                last_message: '',
                last_is_user: false,
                last_interaction: cl.last_contact_at || cl.updated_at || cl.created_at,
                created_at: cl.created_at || null,
                messages: []
            });
        }

        items.sort((a, b) => new Date(b.last_interaction || 0) - new Date(a.last_interaction || 0));

        const activeCount = items.filter(i => i.conversation_status === 'active').length;
        const closedCount = items.filter(i => i.conversation_status === 'closed').length;
        const withMessagesCount = items.filter(i => i.message_count > 0).length;

        let filtered = items;
        const statusFilter = String(filters.status || 'all').toLowerCase();
        if (statusFilter === 'active') {
            filtered = filtered.filter(i => i.conversation_status === 'active');
        } else if (statusFilter === 'closed') {
            filtered = filtered.filter(i => i.conversation_status === 'closed');
        } else if (statusFilter === 'with_messages') {
            filtered = filtered.filter(i => i.message_count > 0);
        }

        if (filters.temperature) {
            filtered = filtered.filter(i => i.temperature === filters.temperature);
        }

        if (filters.stage_id) {
            filtered = filtered.filter(i => i.stage_id === filters.stage_id);
        }

        if (filters.search && typeof filters.search === 'string' && filters.search.trim()) {
            const term = filters.search.trim().toLowerCase();
            filtered = filtered.filter(i => {
                if (String(i.nome || '').toLowerCase().includes(term)) return true;
                if (String(i.email || '').toLowerCase().includes(term)) return true;
                if (String(i.telefone || '').toLowerCase().includes(term)) return true;
                if (String(i.last_message || '').toLowerCase().includes(term)) return true;
                return i.messages.some(m => String(m.message || '').toLowerCase().includes(term));
            });
        }

        const total = filtered.length;
        const limit = Math.min(Math.max(parseInt(filters.limit, 10) || 100, 1), 200);
        const offset = Math.max(parseInt(filters.offset, 10) || 0, 0);
        const paginated = filtered.slice(offset, offset + limit);

        return {
            conversations: paginated,
            total,
            activeCount,
            closedCount,
            withMessagesCount
        };
    }

    /**
     * Timeline histórica unificada do tenant (crm_activities + followup_jobs).
     */
    async getGlobalHistory(tenantId, filters = {}) {
        const rawLimit = Math.min(Math.max(parseInt(filters.limit, 10) || 100, 1), 200);
        const timeline = [];

        try {
            const actQuery = `
                SELECT a.*, cl.name as lead_name, cl.email as lead_email,
                       cs.name as stage_name, cs.color as stage_color
                FROM crm_activities a
                LEFT JOIN crm_leads cl ON a.lead_id = cl.id
                LEFT JOIN crm_stages cs ON cl.stage_id = cs.id
                WHERE ${tenantWhereClause('a.', 1)}
                ORDER BY a.created_at DESC
                LIMIT ${placeholder(2)}
            `;
            const actRes = await db.query(actQuery, [tenantId, rawLimit]);
            const actRows = actRes.rows || actRes || [];
            for (const row of actRows) {
                timeline.push({
                    id: row.id,
                    source_type: 'activity',
                    event_type: row.type || 'activity',
                    description: row.description || '',
                    old_value: row.old_value || null,
                    new_value: row.new_value || null,
                    lead_id: row.lead_id,
                    lead_name: row.lead_name || 'Lead',
                    lead_email: row.lead_email || '',
                    stage_name: row.stage_name || '',
                    stage_color: row.stage_color || '#6366f1',
                    channel: 'crm',
                    status: 'recorded',
                    created_at: row.created_at
                });
            }
        } catch (err) {
            console.warn('⚠️ [CRM] Erro ao carregar crm_activities para histórico:', err.message);
        }

        try {
            const fuQuery = `
                SELECT fj.id, fj.lead_id, fj.status, fj.attempts, fj.scheduled_for, fj.updated_at, fj.created_at,
                       fr.name as rule_name, fr.channel,
                       cl.name as lead_name, cl.email as lead_email,
                       cs.name as stage_name, cs.color as stage_color
                FROM followup_jobs fj
                LEFT JOIN followup_rules fr ON fj.rule_id = fr.id
                LEFT JOIN crm_leads cl ON fj.lead_id = cl.id
                LEFT JOIN crm_stages cs ON cl.stage_id = cs.id
                WHERE ${tenantWhereClause('fj.', 1)}
                ORDER BY COALESCE(fj.updated_at, fj.scheduled_for, fj.created_at) DESC
                LIMIT ${placeholder(2)}
            `;
            const fuRes = await db.query(fuQuery, [tenantId, rawLimit]);
            const fuRows = fuRes.rows || fuRes || [];
            for (const job of fuRows) {
                timeline.push({
                    id: `fu_${job.id}`,
                    source_type: 'followup',
                    event_type: 'followup',
                    description: `Follow-up "${job.rule_name || 'Regra'}" (${job.channel || 'email'}) — status: ${job.status || 'pending'}`,
                    old_value: null,
                    new_value: job.status || null,
                    lead_id: job.lead_id,
                    lead_name: job.lead_name || 'Lead',
                    lead_email: job.lead_email || '',
                    stage_name: job.stage_name || '',
                    stage_color: job.stage_color || '#f59e0b',
                    channel: job.channel || 'email',
                    status: job.status || 'pending',
                    created_at: job.updated_at || job.scheduled_for || job.created_at
                });
            }
        } catch (_) {
            // Silencioso caso followup_jobs não esteja populado
        }

        timeline.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));

        let filtered = timeline;
        if (filters.leadId) {
            filtered = filtered.filter(item => item.lead_id === filters.leadId);
        }
        if (filters.type && filters.type !== 'all') {
            filtered = filtered.filter(item => item.event_type === filters.type || item.source_type === filters.type);
        }
        if (filters.search && typeof filters.search === 'string' && filters.search.trim()) {
            const term = filters.search.trim().toLowerCase();
            filtered = filtered.filter(item =>
                String(item.lead_name || '').toLowerCase().includes(term) ||
                String(item.lead_email || '').toLowerCase().includes(term) ||
                String(item.description || '').toLowerCase().includes(term)
            );
        }

        return {
            history: filtered.slice(0, rawLimit),
            total: filtered.length
        };
    }

    /**
     * Criar um novo lead no CRM do tenant.
     */
    async createLead(tenantId, leadData) {
        try {
            tenantId = await this._resolveTenantUUID(tenantId) || tenantId;

            const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId);
            const tenantUuidVal = isUUID ? tenantId : null;

            const pipelineId = await this.ensureDefaultPipeline(tenantId);
            const stageQuery = `SELECT id FROM crm_stages WHERE pipeline_id = ${placeholder(1)} AND order_index = 0 LIMIT 1`;
            const stageResult = await db.query(stageQuery, [pipelineId]);
            const stageRows = stageResult.rows || stageResult;
            const firstStageId = stageRows.length > 0 ? stageRows[0].id : null;

            const stageId = leadData.stage_id || leadData.stageId || firstStageId;
            const temperature = leadData.temperature || this.determineTemperature(this.calculateLeadScore(leadData));
            const estimatedValue = parseFloat(leadData.estimated_value || leadData.estimatedValue || 0) || 0;
            const score = this.calculateLeadScore(leadData);

            const leadId = generateId();
            const insertQuery = `INSERT INTO crm_leads (id, tenant_id, tenant_uuid, original_lead_id, name, email, phone, source, stage_id, estimated_value, temperature, score, last_contact_at)
                VALUES (${placeholder(1)}, ${placeholder(2)}, ${placeholder(3)}, ${placeholder(4)}, ${placeholder(5)}, ${placeholder(6)}, ${placeholder(7)}, ${placeholder(8)}, ${placeholder(9)}, ${placeholder(10)}, ${placeholder(11)}, ${placeholder(12)}, CURRENT_TIMESTAMP)`;

            await db.query(insertQuery, [
                leadId,
                tenantId,
                tenantUuidVal,
                leadData.original_lead_id || leadData.originalLeadId || null,
                leadData.name || leadData.nome || 'Não informado',
                leadData.email || null,
                leadData.phone || leadData.telefone || null,
                leadData.source || 'manual',
                stageId,
                estimatedValue,
                temperature,
                score
            ]);

            await this.addActivity(tenantId, leadId, 'created', 'Lead criado via dashboard');
            await this._checkFollowUpTriggers(tenantId, leadId, 'new_lead', stageId);
            await this._executeAutomationRules(tenantId, leadId, 'new_lead', stageId);

            return await this.getLeadById(tenantId, leadId);
        } catch (error) {
            console.error('❌ [CRM] Erro ao criar lead:', error.message);
            throw error;
        }
    }

    /**
     * Atualizar campos de um lead existente do tenant.
     */
    async updateLead(tenantId, leadId, data) {
        try {
            tenantId = await this._resolveTenantUUID(tenantId) || tenantId;

            // Verificar se o lead pertence ao tenant
            const existing = await this.getLeadById(tenantId, leadId);
            if (!existing) {
                const err = new Error('Lead não encontrado');
                err.statusCode = 404;
                throw err;
            }

            const fields = [];
            const params = [];
            let idx = 1;

            const fieldMap = {
                name: 'name', nome: 'name',
                email: 'email',
                phone: 'phone', telefone: 'phone',
                source: 'source',
                stage_id: 'stage_id', stageId: 'stage_id',
                estimated_value: 'estimated_value', estimatedValue: 'estimated_value',
                temperature: 'temperature',
                score: 'score'
            };

            for (const [key, dbColumn] of Object.entries(fieldMap)) {
                if (data[key] !== undefined) {
                    fields.push(`${dbColumn} = ${placeholder(idx++)}`);
                    params.push(data[key]);
                }
            }

            if (fields.length === 0) {
                return existing;
            }

            fields.push('updated_at = CURRENT_TIMESTAMP');

            const idIdx = idx;
            const tenantIdx = idx + 1;
            const whereTenant = tenantWhereClause('', tenantIdx);
            const query = `UPDATE crm_leads SET ${fields.join(', ')} WHERE id = ${placeholder(idIdx)} AND ${whereTenant}`;
            params.push(leadId, tenantId);

            await db.query(query, params);

            if (data.stage_id !== undefined || data.stageId !== undefined) {
                await this.addActivity(tenantId, leadId, 'stage_changed', 'Estágio alterado via dashboard');
                await this._checkFollowUpTriggers(tenantId, leadId, 'stage_change', data.stage_id || data.stageId);
                await this._executeAutomationRules(tenantId, leadId, 'stage_change', data.stage_id || data.stageId);
            } else if (data.temperature !== undefined) {
                await this.addActivity(tenantId, leadId, 'temperature_changed', 'Temperatura alterada via dashboard');
            }

            return await this.getLeadById(tenantId, leadId);
        } catch (error) {
            console.error('❌ [CRM] Erro ao atualizar lead:', error.message);
            throw error;
        }
    }

    /**
     * Listar agendamentos do tenant.
     */
    async getAppointments(tenantId, filters = {}) {
        try {
            tenantId = await this._resolveTenantUUID(tenantId) || tenantId;

            const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId);
            const whereClause = isUUID
                ? `tenant_uuid = ${placeholder(1)}`
                : `api_key = ${placeholder(1)}`;

            let query = `SELECT * FROM tenant_appointments WHERE ${whereClause}`;
            const params = [tenantId];
            let idx = 2;

            if (filters.status) {
                query += ` AND status = ${placeholder(idx++)}`;
                params.push(filters.status);
            }
            if (filters.lead_id) {
                query += ` AND lead_id = ${placeholder(idx++)}`;
                params.push(filters.lead_id);
            }

            query += ` ORDER BY created_at DESC`;

            if (filters.limit) {
                query += ` LIMIT ${placeholder(idx++)}`;
                params.push(filters.limit);
            }

            const result = await db.query(query, params);
            return result.rows || result;
        } catch (error) {
            console.error('❌ [CRM] Erro ao listar agendamentos:', error.message);
            throw error;
        }
    }

    /**
     * Criar um agendamento para o tenant.
     */
    async createAppointment(tenantId, appointmentData) {
        try {
            tenantId = await this._resolveTenantUUID(tenantId) || tenantId;

            const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId);
            const tenantUuidVal = isUUID ? tenantId : null;

            const id = generateId();
            const query = `INSERT INTO tenant_appointments (id, api_key, tenant_uuid, lead_id, datetime, slot_key, schedule_ref_id, status, notes, metadata)
                VALUES (${placeholder(1)}, ${placeholder(2)}, ${placeholder(3)}, ${placeholder(4)}, ${placeholder(5)}, ${placeholder(6)}, ${placeholder(7)}, ${placeholder(8)}, ${placeholder(9)}, ${placeholder(10)})`;

            await db.query(query, [
                id,
                tenantId,
                tenantUuidVal,
                appointmentData.lead_id || null,
                appointmentData.datetime || null,
                appointmentData.slot_key || null,
                appointmentData.schedule_ref_id || null,
                appointmentData.status || 'pendente',
                appointmentData.notes || null,
                typeof appointmentData.metadata === 'object' ? JSON.stringify(appointmentData.metadata || {}) : (appointmentData.metadata || '{}')
            ]);

            return { id, ...appointmentData };
        } catch (error) {
            console.error('❌ [CRM] Erro ao criar agendamento:', error.message);
            throw error;
        }
    }

    /**
     * Atualizar um agendamento do tenant.
     */
    async updateAppointment(tenantId, appointmentId, data) {
        try {
            tenantId = await this._resolveTenantUUID(tenantId) || tenantId;

            const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId);
            const whereTenant = isUUID
                ? `tenant_uuid = ${placeholder(1)}`
                : `api_key = ${placeholder(1)}`;

            const fields = [];
            const params = [tenantId];
            let idx = 2;

            const fieldMap = {
                lead_id: 'lead_id',
                datetime: 'datetime',
                slot_key: 'slot_key',
                schedule_ref_id: 'schedule_ref_id',
                status: 'status',
                notes: 'notes'
            };

            for (const [key, dbColumn] of Object.entries(fieldMap)) {
                if (data[key] !== undefined) {
                    fields.push(`${dbColumn} = ${placeholder(idx++)}`);
                    params.push(data[key]);
                }
            }

            if (typeof data.metadata === 'object') {
                fields.push(`metadata = ${placeholder(idx++)}`);
                params.push(JSON.stringify(data.metadata));
            } else if (data.metadata !== undefined) {
                fields.push(`metadata = ${placeholder(idx++)}`);
                params.push(data.metadata);
            }

            if (fields.length === 0) {
                throw new Error('Nenhum campo para atualizar');
            }

            fields.push('updated_at = CURRENT_TIMESTAMP');

            const query = `UPDATE tenant_appointments SET ${fields.join(', ')} WHERE id = ${placeholder(idx++)} AND ${whereTenant}`;
            params.push(appointmentId);

            await db.query(query, params);
            return { success: true };
        } catch (error) {
            console.error('❌ [CRM] Erro ao atualizar agendamento:', error.message);
            throw error;
        }
    }

    /**
     * Deletar um agendamento do tenant.
     */
    async deleteAppointment(tenantId, appointmentId) {
        try {
            tenantId = await this._resolveTenantUUID(tenantId) || tenantId;

            const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId);
            const whereTenant = isUUID
                ? `tenant_uuid = ${placeholder(1)}`
                : `api_key = ${placeholder(1)}`;

            const query = `DELETE FROM tenant_appointments WHERE id = ${placeholder(2)} AND ${whereTenant}`;
            const params = [tenantId, appointmentId];

            const result = await db.query(query, params);
            const rowCount = result.rowCount !== undefined ? result.rowCount : (result.length || 0);
            return { success: true, deleted: rowCount > 0 };
        } catch (error) {
            console.error('❌ [CRM] Erro ao deletar agendamento:', error.message);
            throw error;
        }
    }
}

module.exports = { CRMManager };
