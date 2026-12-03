/**
 * 🧪 Testes Unitários & Estáticos — P1 (Usabilidade CRM) + P2 (Inteligência Visual & Identidade)
 * Completamente isolado com database mockado (sem tocar data/ ou banco real).
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

jest.mock('../../../database', () => ({
    db: {
        query: jest.fn().mockResolvedValue({ rows: [] })
    },
    USE_POSTGRES: true
}));

const { CRMManager } = require('../../../lib/crm/crm-manager');
const { setupCRMRoutes } = require('../../../lib/crm/crm-routes');
const { db } = require('../../../database');

const TENANT_A_UUID = '11111111-1111-4111-8111-111111111111';
const TENANT_B_UUID = '22222222-2222-4222-8222-222222222222';

function createMockApp() {
    const routes = { get: {}, post: {}, put: {}, patch: {}, delete: {} };
    return {
        routes,
        get: (p, h) => { routes.get[p] = h; },
        post: (p, h) => { routes.post[p] = h; },
        put: (p, h) => { routes.put[p] = h; },
        patch: (p, h) => { routes.patch[p] = h; },
        delete: (p, h) => { routes.delete[p] = h; }
    };
}

function createMockRes() {
    const res = {
        statusCode: 200,
        body: null,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.body = payload;
            return this;
        }
    };
    return res;
}

describe('P1 CRMManager — Ficha 360°, Conversas Web, Histórico e Isolamento Multi-Tenant', () => {
    let crm;

    beforeEach(() => {
        crm = new CRMManager();
        jest.clearAllMocks();
    });

    describe('getLeadFullDetails', () => {
        it('retorna perfil unificado completo com conversas, atividades, agendamentos, deals e follow-ups', async () => {
            const crmLead = {
                id: 'crm-lead-1',
                original_lead_id: 'tl-1',
                name: 'Maria Silva',
                email: 'maria@empresa.com',
                phone: '11999998888',
                stage_id: 'stage-neg',
                stage_name: 'Negociação',
                temperature: 'hot',
                score: 85,
                estimated_value: 2500
            };

            const tenantLead = {
                id: 'tl-1',
                nome: 'Maria Silva',
                email: 'maria@empresa.com',
                telefone: '11999998888',
                url_origem: 'https://loja.exemplo.com/oferta',
                status: 'ativo',
                conversations: [
                    { message: 'Qual o valor do plano?', isUser: true, timestamp: '2026-12-01T10:00:00Z' },
                    { message: 'O plano custa R$ 2.500.', isUser: false, timestamp: '2026-12-01T10:00:05Z' }
                ]
            };

            db.query.mockImplementation(async (sql) => {
                if (sql.includes('FROM crm_leads cl') && sql.includes('WHERE cl.id')) {
                    return { rows: [crmLead] };
                }
                if (sql.includes('SELECT api_key FROM clientes')) {
                    return { rows: [{ api_key: 'lm_key_a' }] };
                }
                if (sql.includes('FROM tenant_leads')) {
                    return { rows: [tenantLead] };
                }
                if (sql.includes('FROM crm_activities')) {
                    return { rows: [{ id: 'act-1', lead_id: 'crm-lead-1', type: 'note', description: 'Solicitou proposta', created_at: '2026-12-01T11:00:00Z' }] };
                }
                if (sql.includes('FROM tenant_appointments')) {
                    return { rows: [{ id: 'apt-1', lead_id: 'tl-1', service_name: 'Demo Técnica', scheduled_date: '2026-12-05', scheduled_time: '14:00', status: 'confirmado' }] };
                }
                if (sql.includes('FROM crm_deals')) {
                    return { rows: [{ id: 'deal-1', lead_id: 'crm-lead-1', title: 'Plano Enterprise', value: 2500, probability: 80, status: 'open' }] };
                }
                if (sql.includes('FROM followup_jobs')) {
                    return { rows: [{ id: 'fj-1', lead_id: 'crm-lead-1', rule_name: 'Follow-up 24h', channel: 'email', status: 'pending', scheduled_for: '2026-12-02T10:00:00Z' }] };
                }
                return { rows: [] };
            });

            const details = await crm.getLeadFullDetails(TENANT_A_UUID, 'crm-lead-1');

            expect(details).not.toBeNull();
            expect(details.lead.id).toBe('crm-lead-1');
            expect(details.lead.is_crm_synced).toBe(true);
            expect(details.originUrl).toBe('https://loja.exemplo.com/oferta');
            expect(details.conversationStatus).toBe('active');
            expect(details.conversations).toHaveLength(2);
            expect(details.activities).toHaveLength(1);
            expect(details.appointments).toHaveLength(1);
            expect(details.deals).toHaveLength(1);
            expect(details.followupJobs).toHaveLength(1);
        });

        it('garante isolamento cross-tenant retornando null quando lead pertence a outro tenant', async () => {
            db.query.mockImplementation(async (sql, params) => {
                // Simula banco isolado onde apenas TENANT_A possui o registro
                if (params && params.includes(TENANT_B_UUID)) {
                    return { rows: [] };
                }
                if (sql.includes('FROM crm_leads')) {
                    return { rows: [{ id: 'crm-lead-a', name: 'Lead A' }] };
                }
                return { rows: [] };
            });

            const resultB = await crm.getLeadFullDetails(TENANT_B_UUID, 'crm-lead-a');
            expect(resultB).toBeNull();

            const firstSql = db.query.mock.calls[0][0];
            expect(firstSql).toContain('tenant_uuid::text');
        });

        it('faz fallback seguro para lead em tenant_leads quando ainda não sincronizado no crm_leads', async () => {
            db.query.mockImplementation(async (sql) => {
                if (sql.includes('FROM tenant_leads')) {
                    return {
                        rows: [{
                            id: 'tl-unsynced',
                            nome: 'Carlos Visitante',
                            email: 'carlos@teste.com',
                            url_origem: 'https://site.com/lp',
                            conversations: [{ message: 'Olá', isUser: true, timestamp: '2026-12-02T09:00:00Z' }]
                        }]
                    };
                }
                return { rows: [] };
            });

            const details = await crm.getLeadFullDetails(TENANT_A_UUID, 'tl-unsynced');
            expect(details).not.toBeNull();
            expect(details.lead.is_crm_synced).toBe(false);
            expect(details.lead.name).toBe('Carlos Visitante');
            expect(details.conversations).toHaveLength(1);
        });
    });

    describe('getConversationsList', () => {
        it('associa tenant_leads a crm_leads e filtra por status, temperatura e busca', async () => {
            db.query.mockImplementation(async (sql) => {
                if (sql.includes('FROM tenant_leads')) {
                    return {
                        rows: [
                            {
                                id: 'tl-1',
                                nome: 'Ana Quente',
                                email: 'ana@x.com',
                                url_origem: 'https://loja.com/produto-a',
                                updated_at: '2026-12-02T12:00:00Z',
                                conversations: [
                                    { message: 'Quero comprar agora', isUser: true, timestamp: '2026-12-02T12:00:00Z' }
                                ]
                            },
                            {
                                id: 'tl-2',
                                nome: 'Beto Fechado',
                                email: 'beto@x.com',
                                updated_at: '2026-12-01T10:00:00Z',
                                conversations: []
                            }
                        ]
                    };
                }
                if (sql.includes('FROM crm_leads cl')) {
                    return {
                        rows: [
                            {
                                id: 'crm-1',
                                original_lead_id: 'tl-1',
                                name: 'Ana Quente',
                                email: 'ana@x.com',
                                stage_id: 'st-neg',
                                stage_name: 'Negociação',
                                stage_color: '#7c3aed',
                                temperature: 'hot',
                                score: 90
                            },
                            {
                                id: 'crm-2',
                                original_lead_id: 'tl-2',
                                name: 'Beto Fechado',
                                email: 'beto@x.com',
                                stage_id: 'st-won',
                                stage_name: 'Fechado',
                                stage_color: '#10b981',
                                temperature: 'cold',
                                score: 10
                            }
                        ]
                    };
                }
                return { rows: [] };
            });

            const allRes = await crm.getConversationsList(TENANT_A_UUID);
            expect(allRes.total).toBe(2);
            expect(allRes.activeCount).toBe(1);
            expect(allRes.closedCount).toBe(1);
            expect(allRes.withMessagesCount).toBe(1);

            const searchRes = await crm.getConversationsList(TENANT_A_UUID, { status: 'active', search: 'comprar' });
            expect(searchRes.conversations).toHaveLength(1);
            expect(searchRes.conversations[0].crm_lead_id).toBe('crm-1');
            expect(searchRes.conversations[0].last_message).toBe('Quero comprar agora');
        });
    });

    describe('getGlobalHistory', () => {
        it('consolida atividades CRM e jobs de follow-up ordenados do mais recente para o mais antigo', async () => {
            db.query.mockImplementation(async (sql) => {
                if (sql.includes('FROM crm_activities')) {
                    return {
                        rows: [
                            {
                                id: 'act-1',
                                lead_id: 'crm-1',
                                lead_name: 'Ana',
                                lead_email: 'ana@x.com',
                                type: 'stage_change',
                                description: 'Movido para Proposta',
                                created_at: '2026-12-02T15:00:00Z'
                            }
                        ]
                    };
                }
                if (sql.includes('FROM followup_jobs')) {
                    return {
                        rows: [
                            {
                                id: 'job-9',
                                lead_id: 'crm-1',
                                lead_name: 'Ana',
                                lead_email: 'ana@x.com',
                                rule_name: 'Recuperação 24h',
                                channel: 'email',
                                status: 'sent',
                                scheduled_for: '2026-12-03T10:00:00Z',
                                updated_at: '2026-12-03T10:01:00Z'
                            }
                        ]
                    };
                }
                return { rows: [] };
            });

            const res = await crm.getGlobalHistory(TENANT_A_UUID);
            expect(res.total).toBe(2);
            expect(res.history[0].source_type).toBe('followup');
            expect(res.history[1].event_type).toBe('stage_change');

            const onlyNotes = await crm.getGlobalHistory(TENANT_A_UUID, { type: 'stage_change' });
            expect(onlyNotes.total).toBe(1);
            expect(onlyNotes.history[0].id).toBe('act-1');
        });
    });
});

describe('P1 CRM Routes — Precedência Canônica de Identidade e Novos Endpoints', () => {
    let app;

    beforeEach(() => {
        jest.clearAllMocks();
        app = createMockApp();
        setupCRMRoutes(app);
    });

    it('prioriza req.cliente.id sobre x-api-key ou ?apiKey em GET /api/crm/leads/:id/details', async () => {
        db.query.mockImplementation(async (sql, params) => {
            if (sql.includes('FROM crm_leads cl')) {
                return { rows: [{ id: 'lead-1', name: 'Tenant Canônico', stage_name: 'Novo Lead' }] };
            }
            return { rows: [] };
        });

        const req = {
            cliente: { id: TENANT_A_UUID },
            session: { tenantId: TENANT_B_UUID },
            headers: { 'x-api-key': 'spoofed-key' },
            query: { apiKey: 'spoofed-query-key' },
            params: { id: 'lead-1' }
        };
        const res = createMockRes();

        await app.routes.get['/api/crm/leads/:id/details'](req, res);

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.lead.id).toBe('lead-1');
        expect(db.query.mock.calls[0][1]).toContain(TENANT_A_UUID);
        expect(db.query.mock.calls[0][1]).not.toContain('spoofed-key');
    });

    it('retorna 401 quando tenant não está autenticado e registra /api/crm/conversations e /api/crm/history', async () => {
        const reqUnauth = { headers: {}, query: {}, params: { id: 'lead-1' } };
        const resUnauth = createMockRes();
        await app.routes.get['/api/crm/leads/:id/details'](reqUnauth, resUnauth);
        expect(resUnauth.statusCode).toBe(401);

        const reqAuth = { cliente: { id: TENANT_A_UUID }, query: {}, params: {} };
        const resConv = createMockRes();
        await app.routes.get['/api/crm/conversations'](reqAuth, resConv);
        expect(resConv.statusCode).toBe(200);
        expect(resConv.body.success).toBe(true);
        expect(Array.isArray(resConv.body.conversations)).toBe(true);

        const resHist = createMockRes();
        await app.routes.get['/api/crm/history'](reqAuth, resHist);
        expect(resHist.statusCode).toBe(200);
        expect(resHist.body.success).toBe(true);
        expect(Array.isArray(resHist.body.history)).toBe(true);
    });
});

describe('P1 & P2 Frontend — Integridade HTML, Scripts e Proteções', () => {
    function validateHtmlScripts(htmlContent, fileName) {
        const scriptMatches = [...htmlContent.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
        expect(scriptMatches.length).toBeGreaterThan(0);
        scriptMatches.forEach((m, idx) => {
            expect(() => new vm.Script(m[1], { filename: `${fileName}#script-${idx}` })).not.toThrow();
        });
    }

    it('public/crm.html contém sintaxe JS válida, UI 360°, Conversas, Histórico, Gráficos, identidade clara e WhatsApp oculto', () => {
        const crmHtml = fs.readFileSync(path.resolve(__dirname, '../../../public/crm.html'), 'utf8');
        validateHtmlScripts(crmHtml, 'crm.html');

        expect(crmHtml).toContain('/public/lm-charts.js');
        expect(crmHtml).toContain('data-tab="conversations"');
        expect(crmHtml).toContain('data-tab="history"');
        expect(crmHtml).toContain('id="leadDetailModal"');
        expect(crmHtml).toContain('id="crmStageChart"');
        expect(crmHtml).toContain('id="crmTempChart"');
        expect(crmHtml).toContain('id="crmRevenueChannelChart"');
        expect(crmHtml).toContain('id="crmFollowupChart"');

        // Identidade visual do site
        expect(crmHtml).toContain('#f5f0ff');
        expect(crmHtml).toContain('#7c3aed');

        // Segurança: nunca anexar ?apiKey= nas chamadas fetch do CRM
        expect(crmHtml).not.toMatch(/apiFetch[\s\S]*\?apiKey=/);

        // WA-SHUTDOWN preservado
        expect(crmHtml).toContain('data-wa-hidden="true"');
        expect(crmHtml).toContain("if (tabId === 'whatsapp') return;");
    });

    it('public/index_app.html contém sintaxe JS válida, gráficos Dashboard/Analytics, tema do site e WA oculto', () => {
        const indexHtml = fs.readFileSync(path.resolve(__dirname, '../../../public/index_app.html'), 'utf8');
        validateHtmlScripts(indexHtml, 'index_app.html');

        expect(indexHtml).toContain('/public/lm-charts.js');
        expect(indexHtml).toContain('id="dashboardConversionsChart"');
        expect(indexHtml).toContain('id="analyticsTimelineChart"');
        expect(indexHtml).toContain('renderDashboardConversionsChart');
        expect(indexHtml).toContain('renderAnalyticsTimelineChart');

        // Identidade visual do site
        expect(indexHtml).toContain('#f5f0ff');
        expect(indexHtml).toContain('#7c3aed');

        // WA-SHUTDOWN preservado
        expect(indexHtml).toContain('data-wa-hidden="true"');
    });

    it('public/lm-charts.js executa renderLineBarChart, renderHorizontalBarChart e renderDoughnutChart sem erros', () => {
        const code = fs.readFileSync(path.resolve(__dirname, '../../../public/lm-charts.js'), 'utf8');
        const noop = () => {};
        const mockCtx = {
            setTransform: noop,
            clearRect: noop,
            save: noop,
            restore: noop,
            beginPath: noop,
            closePath: noop,
            moveTo: noop,
            lineTo: noop,
            arc: noop,
            arcTo: noop,
            fill: noop,
            stroke: noop,
            fillText: noop,
            fillRect: noop,
            strokeRect: noop,
            setLineDash: noop,
            createLinearGradient: () => ({ addColorStop: noop }),
            measureText: (t) => ({ width: String(t || '').length * 7 }),
            fillStyle: '',
            strokeStyle: '',
            lineWidth: 1,
            lineJoin: 'round',
            font: ''
        };
        const listeners = {};
        const mockCanvas = {
            style: {},
            width: 600,
            height: 240,
            parentElement: { clientWidth: 640 },
            getAttribute: () => '240',
            getContext: () => mockCtx,
            getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 240 }),
            addEventListener: (ev, fn) => { listeners[ev] = fn; },
            removeEventListener: (ev) => { delete listeners[ev]; }
        };
        const sandbox = {
            window: { devicePixelRatio: 1, innerWidth: 1280, addEventListener: noop, removeEventListener: noop },
            document: {
                getElementById: (id) => (id === 'lmChartsFloatingTooltip' ? { style: {}, innerHTML: '' } : mockCanvas),
                createElement: () => ({ id: '', style: {}, appendChild: noop }),
                body: { appendChild: noop }
            },
            console,
            Math
        };
        sandbox.global = sandbox;
        sandbox.window.document = sandbox.document;
        vm.runInNewContext(code, sandbox, { filename: 'lm-charts.js' });

        const LMCharts = sandbox.window.LMCharts;
        expect(LMCharts).toBeDefined();
        expect(() => LMCharts.renderLineBarChart(mockCanvas, {
            labels: ['01/12', '02/12'],
            series: [
                { label: 'Msgs', type: 'bar', values: [4, 9], color: '#7c3aed' },
                { label: 'Leads', type: 'line', values: [1, 3], color: '#10b981' }
            ]
        })).not.toThrow();
        expect(() => LMCharts.renderHorizontalBarChart(mockCanvas, {
            items: [{ label: 'Novo Lead', value: 12, color: '#7c3aed' }]
        })).not.toThrow();
        expect(() => LMCharts.renderDoughnutChart(mockCanvas, {
            items: [
                { label: 'Quente', value: 5, color: '#ef4444' },
                { label: 'Frio', value: 2, color: '#3b82f6' }
            ]
        })).not.toThrow();
    });
});
