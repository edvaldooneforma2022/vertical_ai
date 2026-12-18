/**
 * Testes de Isolamento Multi-Tenant — Memória Conversacional
 *
 * Todos os testes usam mock stateful do banco de dados. Nenhum banco real é acessado.
 */

var PersistentMemoryManager = require('../../lib/persistent-memory').PersistentMemoryManager;

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const USER_SHARED = 'user_compartilhado';

function createStatefulMockDb() {
    const memoryRecords = [];
    const calls = [];

    return {
        calls,
        getCalls() { return calls; },
        clearCalls() { calls.length = 0; },
        async get(sql, params = []) {
            calls.push({ type: 'get', sql, params });
            const s = sql.toLowerCase();
            if (s.includes('from conversation_memory') && s.includes('where user_id') && s.includes('and tenant_id = ?')) {
                return memoryRecords.find(m => m.user_id === params[0] && m.tenant_id === params[1]) || null;
            }
            if (s.includes('select count(*) as total from conversation_memory where tenant_id = ?')) {
                const count = memoryRecords.filter(m => m.tenant_id === params[0]).length;
                return { total: count };
            }
            return null;
        },
        async all(sql, params = []) {
            calls.push({ type: 'all', sql, params });
            return [];
        },
        async run(sql, params = []) {
            calls.push({ type: 'run', sql, params });
            const s = sql.toLowerCase();

            if (s.includes('insert into conversation_memory')) {
                const id = params[0];
                const existingIdx = memoryRecords.findIndex(m => m.id === id);
                const record = {
                    id: params[0],
                    user_id: params[1],
                    tenant_id: params[2],
                    preferences: params[3],
                    interaction_history: params[4],
                    emotional_profile: params[5],
                    topics_discussed: params[6],
                    total_interactions: params[7],
                    avg_sentiment: params[8],
                    last_emotion: params[9],
                    session_data: params[10],
                    expires_at: params[12]
                };
                if (existingIdx >= 0) {
                    memoryRecords[existingIdx] = record;
                } else {
                    memoryRecords.push(record);
                }
                return { changes: 1 };
            }

            if (s.includes('delete from conversation_memory') && s.includes('expires_at')) {
                const before = memoryRecords.length;
                memoryRecords = memoryRecords.filter(m => !m.expires_at || m.expires_at > new Date().toISOString());
                return { changes: before - memoryRecords.length };
            }

            if (s.includes('create table if not exists conversation_memory')) {
                return { changes: 1 };
            }

            if (s.includes('create index')) {
                return { changes: 1 };
            }

            return { changes: 1 };
        },
        state() {
            return { memoryRecords };
        }
    };
}

function findRunCall(calls, sqlFragment) {
    const frag = sqlFragment.toLowerCase();
    return calls.find(c => c.type === 'run' && c.sql.toLowerCase().includes(frag));
}

function findGetCall(calls, sqlFragment) {
    const frag = sqlFragment.toLowerCase();
    return calls.find(c => c.type === 'get' && c.sql.toLowerCase().includes(frag));
}

describe('Memória Conversacional — Isolamento Multi-Tenant', () => {

    describe('save() e load() isola por tenant', () => {
        test('Tenant A salva e lê sua própria memória', async () => {
            const db = createStatefulMockDb();
            const mgr = new PersistentMemoryManager();
            mgr.enabled = true;
            mgr.db = db;
            mgr.dbInitialized = true;

            const memoria = {
                preferencias: { tema: 'escuro' },
                historicoInteracoes: [{ mensagem: 'oi', timestamp: new Date().toISOString() }],
                perfilEmocional: {},
                topicosDiscutidos: ['precos'],
                totalInteracoes: 1,
                sentimentoMedio: 0.5,
                emocaoAtual: 'feliz',
                sessao: { id: 's1' }
            };

            const saved = await mgr.save(USER_SHARED, memoria, TENANT_A);
            expect(saved).toBe(true);

            const loaded = await mgr.load(USER_SHARED, TENANT_A);
            expect(loaded).not.toBeNull();
            expect(loaded.preferencias.tema).toBe('escuro');
            expect(loaded.emocaoAtual).toBe('feliz');
        });

        test('Tenant B não lê a memória do Tenant A (mesmo user_id)', async () => {
            const db = createStatefulMockDb();
            const mgr = new PersistentMemoryManager();
            mgr.enabled = true;
            mgr.db = db;
            mgr.dbInitialized = true;

            const memoriaA = {
                preferencias: { tema: 'escuro' },
                historicoInteracoes: [],
                perfilEmocional: {},
                topicosDiscutidos: [],
                totalInteracoes: 0,
                sentimentoMedio: 0,
                emocaoAtual: 'neutro',
                sessao: {}
            };

            await mgr.save(USER_SHARED, memoriaA, TENANT_A);

            const loadedByB = await mgr.load(USER_SHARED, TENANT_B);
            expect(loadedByB).toBeNull();
        });

        test('Tenant B salva e lê sua própria memória', async () => {
            const db = createStatefulMockDb();
            const mgr = new PersistentMemoryManager();
            mgr.enabled = true;
            mgr.db = db;
            mgr.dbInitialized = true;

            const memoriaB = {
                preferencias: { tema: 'claro' },
                historicoInteracoes: [],
                perfilEmocional: {},
                topicosDiscutidos: [],
                totalInteracoes: 0,
                sentimentoMedio: 0,
                emocaoAtual: 'neutro',
                sessao: {}
            };

            const saved = await mgr.save(USER_SHARED, memoriaB, TENANT_B);
            expect(saved).toBe(true);

            const loaded = await mgr.load(USER_SHARED, TENANT_B);
            expect(loaded).not.toBeNull();
            expect(loaded.preferencias.tema).toBe('claro');
        });

        test('Mesmo user_id em tenants diferentes não provoca compartilhamento', async () => {
            const db = createStatefulMockDb();
            const mgr = new PersistentMemoryManager();
            mgr.enabled = true;
            mgr.db = db;
            mgr.dbInitialized = true;

            await mgr.save(USER_SHARED, { preferencias: { tenant: 'A' }, historicoInteracoes: [], perfilEmocional: {}, topicosDiscutidos: [], totalInteracoes: 1, sentimentoMedio: 0, emocaoAtual: 'a', sessao: {} }, TENANT_A);
            await mgr.save(USER_SHARED, { preferencias: { tenant: 'B' }, historicoInteracoes: [], perfilEmocional: {}, topicosDiscutidos: [], totalInteracoes: 1, sentimentoMedio: 0, emocaoAtual: 'b', sessao: {} }, TENANT_B);

            const loadedA = await mgr.load(USER_SHARED, TENANT_A);
            expect(loadedA.preferencias.tenant).toBe('A');

            const loadedB = await mgr.load(USER_SHARED, TENANT_B);
            expect(loadedB.preferencias.tenant).toBe('B');
        });
    });

    describe('registro legado com tenant_id IS NULL', () => {
        test('não é retornado para nenhum tenant', async () => {
            const db = createStatefulMockDb();
            const mgr = new PersistentMemoryManager();
            mgr.enabled = true;
            mgr.db = db;
            mgr.dbInitialized = true;

            // Simular registro legado inserido diretamente no banco sem tenant_id
            db.state().memoryRecords.push({
                id: 'mem_legacy_global',
                user_id: USER_SHARED,
                tenant_id: null,
                preferences: '{}',
                interaction_history: '[]',
                emotional_profile: '{}',
                topics_discussed: '[]',
                total_interactions: 0,
                avg_sentiment: 0,
                last_emotion: 'neutro',
                session_data: '{}',
                expires_at: null
            });

            const loadedA = await mgr.load(USER_SHARED, TENANT_A);
            expect(loadedA).toBeNull();

            const loadedB = await mgr.load(USER_SHARED, TENANT_B);
            expect(loadedB).toBeNull();
        });
    });

    describe('falha segura sem tenant', () => {
        test('load() sem tenantId retorna null', async () => {
            const db = createStatefulMockDb();
            const mgr = new PersistentMemoryManager();
            mgr.enabled = true;
            mgr.db = db;
            mgr.dbInitialized = true;

            // Primeiro salva com tenant válido
            await mgr.save(USER_SHARED, { preferencias: {}, historicoInteracoes: [], perfilEmocional: {}, topicosDiscutidos: [], totalInteracoes: 1, sentimentoMedio: 0, emocaoAtual: 'neutro', sessao: {} }, TENANT_A);

            // Sem tenantId deve retornar null
            const result = await mgr.load(USER_SHARED);
            expect(result).toBeNull();
        });

        test('load() com tenantId vazio retorna null', async () => {
            const db = createStatefulMockDb();
            const mgr = new PersistentMemoryManager();
            mgr.enabled = true;
            mgr.db = db;
            mgr.dbInitialized = true;

            const result = await mgr.load(USER_SHARED, '');
            expect(result).toBeNull();
        });

        test('save() sem tenantId retorna false e não grava', async () => {
            const db = createStatefulMockDb();
            const mgr = new PersistentMemoryManager();
            mgr.enabled = true;
            mgr.db = db;
            mgr.dbInitialized = true;

            const saved = await mgr.save(USER_SHARED, { preferencias: {}, historicoInteracoes: [], perfilEmocional: {}, topicosDiscutidos: [], totalInteracoes: 1, sentimentoMedio: 0, emocaoAtual: 'neutro', sessao: {} });
            expect(saved).toBe(false);

            // Verificar que nenhum registro foi inserido
            const state = db.state();
            expect(state.memoryRecords.length).toBe(0);
        });

        test('save() com tenantId vazio retorna false', async () => {
            const db = createStatefulMockDb();
            const mgr = new PersistentMemoryManager();
            mgr.enabled = true;
            mgr.db = db;
            mgr.dbInitialized = true;

            const saved = await mgr.save(USER_SHARED, { preferencias: {}, historicoInteracoes: [], perfilEmocional: {}, topicosDiscutidos: [], totalInteracoes: 1, sentimentoMedio: 0, emocaoAtual: 'neutro', sessao: {} }, '');
            expect(saved).toBe(false);
        });
    });

    describe('cache não compartilha entre tenants', () => {
        test('cache de Tenant A não é visível para Tenant B', async () => {
            const db = createStatefulMockDb();
            const mgr = new PersistentMemoryManager();
            mgr.enabled = true;
            mgr.db = db;
            mgr.dbInitialized = true;

            await mgr.save(USER_SHARED, { preferencias: { chave: 'valorA' }, historicoInteracoes: [], perfilEmocional: {}, topicosDiscutidos: [], totalInteracoes: 1, sentimentoMedio: 0, emocaoAtual: 'a', sessao: {} }, TENANT_A);

            // Forçar levia do cache para Tenant B com mesmo user_id
            const cacheKeyB = `${TENANT_B}:${USER_SHARED}`;
            expect(mgr.memoryCache.has(cacheKeyB)).toBe(false);

            const cacheKeyA = `${TENANT_A}:${USER_SHARED}`;
            expect(mgr.memoryCache.has(cacheKeyA)).toBe(true);
        });

        test('load() usa cache isolado por tenant', async () => {
            const db = createStatefulMockDb();
            const mgr = new PersistentMemoryManager();
            mgr.enabled = true;
            mgr.db = db;
            mgr.dbInitialized = true;

            await mgr.save(USER_SHARED, { preferencias: { cache: 'hit' }, historicoInteracoes: [], perfilEmocional: {}, topicosDiscutidos: [], totalInteracoes: 1, sentimentoMedio: 0, emocaoAtual: 'c', sessao: {} }, TENANT_A);

            // Primeira load busca no cache (populado pelo save)
            const loaded1 = await mgr.load(USER_SHARED, TENANT_A);
            expect(loaded1.preferencias.cache).toBe('hit');

            // Segunda load também vem do cache
            const loaded2 = await mgr.load(USER_SHARED, TENANT_A);
            expect(loaded2.preferencias.cache).toBe('hit');

            // Limpar cache para forçar consulta ao banco
            mgr.memoryCache.clear();

            // Após limpar cache, load consulta o banco (1 get call)
            const loaded3 = await mgr.load(USER_SHARED, TENANT_A);
            expect(loaded3.preferencias.cache).toBe('hit');

            // Verificar que houve exatamente uma consulta get ao banco após limpar cache
            const getCalls = db.getCalls().filter(c => c.type === 'get');
            expect(getCalls.length).toBe(1);
        });
    });

    describe('validação não expõe dados de outro tenant', () => {
        test('save() com tenantId inválido não grava nem expõe', async () => {
            const db = createStatefulMockDb();
            const mgr = new PersistentMemoryManager();
            mgr.enabled = true;
            mgr.db = db;
            mgr.dbInitialized = true;

            // Salva dados válidos para Tenant A
            await mgr.save(USER_SHARED, { preferencias: { secreto: 'A' }, historicoInteracoes: [], perfilEmocional: {}, topicosDiscutidos: [], totalInteracoes: 1, sentimentoMedio: 0, emocaoAtual: 'a', sessao: {} }, TENANT_A);

            // Tentativa de save com tenantId nulo deve falhar
            const savedNull = await mgr.save(USER_SHARED, { preferencias: { secreto: 'null' }, historicoInteracoes: [], perfilEmocional: {}, topicosDiscutidos: [], totalInteracoes: 1, sentimentoMedio: 0, emocaoAtual: 'n', sessao: {} }, null);
            expect(savedNull).toBe(false);

            const savedEmpty = await mgr.save(USER_SHARED, { preferencias: { secreto: 'vazio' }, historicoInteracoes: [], perfilEmocional: {}, topicosDiscutidos: [], totalInteracoes: 1, sentimentoMedio: 0, emocaoAtual: 'v', sessao: {} }, '');
            expect(savedEmpty).toBe(false);

            // Dados de Tenant A continuam intactos e isolados
            const loadedA = await mgr.load(USER_SHARED, TENANT_A);
            expect(loadedA.preferencias.secreto).toBe('A');

            const loadedB = await mgr.load(USER_SHARED, TENANT_B);
            expect(loadedB).toBeNull();
        });
    });

    describe('getStats() requer tenantId', () => {
        test('getStats() sem tenantId não conta todos os registros', async () => {
            const db = createStatefulMockDb();
            const mgr = new PersistentMemoryManager();
            mgr.enabled = true;
            mgr.db = db;
            mgr.dbInitialized = true;

            await mgr.save(USER_SHARED, { preferencias: {}, historicoInteracoes: [], perfilEmocional: {}, topicosDiscutidos: [], totalInteracoes: 1, sentimentoMedio: 0, emocaoAtual: 'a', sessao: {} }, TENANT_A);
            await mgr.save(USER_SHARED, { preferencias: {}, historicoInteracoes: [], perfilEmocional: {}, topicosDiscutidos: [], totalInteracoes: 1, sentimentoMedio: 0, emocaoAtual: 'b', sessao: {} }, TENANT_B);

            const statsNoTenant = await mgr.getStats();
            expect(statsNoTenant.totalMemories).toBeUndefined();

            const statsA = await mgr.getStats(TENANT_A);
            expect(statsA.totalMemories).toBe(1);

            const statsB = await mgr.getStats(TENANT_B);
            expect(statsB.totalMemories).toBe(1);
        });
    });

    describe('update() propaga tenantId para isolamento', () => {
        test('update() com tenantId válido persiste memória no tenant correto', async () => {
            const db = createStatefulMockDb();
            const mgr = new PersistentMemoryManager();
            mgr.enabled = true;
            mgr.db = db;
            mgr.dbInitialized = true;

            const interacao = {
                mensagem: 'ola',
                emocao: 'feliz',
                intencoes: ['saudacao'],
                preferencias: {},
                topicos: ['precos']
            };

            const memoria = await mgr.update(USER_SHARED, interacao, TENANT_A);
            expect(memoria).not.toBeNull();
            expect(memoria.totalInteracoes).toBe(1);

            const loaded = await mgr.load(USER_SHARED, TENANT_A);
            expect(loaded).not.toBeNull();
            expect(loaded.totalInteracoes).toBe(1);

            const loadedByB = await mgr.load(USER_SHARED, TENANT_B);
            expect(loadedByB).toBeNull();
        });

        test('update() sem tenantId não persiste e não cria registro global', async () => {
            const db = createStatefulMockDb();
            const mgr = new PersistentMemoryManager();
            mgr.enabled = true;
            mgr.db = db;
            mgr.dbInitialized = true;

            const interacao = {
                mensagem: 'ola',
                emocao: 'neutro',
                intencoes: [],
                preferencias: {},
                topicos: []
            };

            const memoria = await mgr.update(USER_SHARED, interacao);
            expect(memoria).not.toBeNull();

            const state = db.state();
            expect(state.memoryRecords.length).toBe(0);

            const loadedA = await mgr.load(USER_SHARED, TENANT_A);
            expect(loadedA).toBeNull();

            const loadedB = await mgr.load(USER_SHARED, TENANT_B);
            expect(loadedB).toBeNull();
        });

        test('update() propaga tenantId: Tenant A e Tenant B com mesmo user_id são isolados', async () => {
            const db = createStatefulMockDb();
            const mgr = new PersistentMemoryManager();
            mgr.enabled = true;
            mgr.db = db;
            mgr.dbInitialized = true;

            const interacaoA = {
                mensagem: 'ola A',
                emocao: 'feliz',
                intencoes: ['saudacao'],
                preferencias: { tema: 'escuro' },
                topicos: ['precos']
            };

            const interacaoB = {
                mensagem: 'ola B',
                emocao: 'triste',
                intencoes: ['despedida'],
                preferencias: { tema: 'claro' },
                topicos: ['suporte']
            };

            await mgr.update(USER_SHARED, interacaoA, TENANT_A);
            await mgr.update(USER_SHARED, interacaoB, TENANT_B);

            const loadedA = await mgr.load(USER_SHARED, TENANT_A);
            expect(loadedA).not.toBeNull();
            expect(loadedA.preferencias.tema).toBe('escuro');

            const loadedB = await mgr.load(USER_SHARED, TENANT_B);
            expect(loadedB).not.toBeNull();
            expect(loadedB.preferencias.tema).toBe('claro');
        });
    });
});
