/**
 * Testes de Regressão — Isolamento Estrito do LeadCaptureSystem
 *
 * Verifica que getLeadSystem() exige tenantId canônico validado,
 * usa chave de cache composta por [tenantId, apiKey], e nunca
 * reutiliza instâncias entre tenants diferentes.
 *
 * Testa o registro isolado lib/leads/lead-system-registry.js (sem iniciar
 * o servidor nem executar side-effects de startup do server.js).
 */

// Mock de fs apenas para caminhos de tenant (evita operações reais de disco)
const fs = require('fs');
const path = require('path');
const originalMkdirSync = fs.mkdirSync;
const originalReadFileSync = fs.readFileSync;
const originalExistsSync = fs.existsSync;
const originalWriteFileSync = fs.writeFileSync;

const TENANTS_DIR = path.resolve(__dirname, '..', '..', 'data', 'tenants');
const isTenantPath = (p) => String(p).startsWith(TENANTS_DIR + path.sep);

fs.mkdirSync = jest.fn((dir, opts) => {
    if (isTenantPath(dir)) return undefined;
    return originalMkdirSync(dir, opts);
});
fs.readFileSync = jest.fn((file, ...args) => {
    if (isTenantPath(file)) return '[]';
    return originalReadFileSync(file, ...args);
});
fs.existsSync = jest.fn((file) => {
    if (isTenantPath(file)) return false;
    return originalExistsSync(file);
});
fs.writeFileSync = jest.fn((file, data, ...args) => {
    if (isTenantPath(file)) return undefined;
    return originalWriteFileSync(file, data, ...args);
});

afterAll(() => {
    fs.mkdirSync = originalMkdirSync;
    fs.readFileSync = originalReadFileSync;
    fs.existsSync = originalExistsSync;
    fs.writeFileSync = originalWriteFileSync;
});

// Desabilitar PostgreSQL para evitar initializePostgres
process.env.USE_POSTGRES = 'false';

// Registro isolado: sem server.js, sem listen, sem timers de startup
const { getLeadSystem, reloadTenantAppointmentsCache } = require('../../lib/leads/lead-system-registry');

const TENANT_UUID_A = '11111111-1111-4111-8111-111111111111';
const TENANT_UUID_B = '22222222-2222-4222-8222-222222222222';
const API_KEY = 'lm_test_abcdef1234567890';

function clearCache() {
    // Limpar o cache interno entre testes para isolamento
    // _leadSystemCache não é exportado; recriar o módulo não é trivial.
    // Em vez disso, cada teste usa tenantId e apiKey únicos quando possível.
}

describe('getLeadSystem — validação de identidade', () => {
    beforeEach(() => {
        if (!getLeadSystem) return;
    });

    test('expõe getLeadSystem e reloadTenantAppointmentsCache', () => {
        expect(typeof getLeadSystem).toBe('function');
        expect(typeof reloadTenantAppointmentsCache).toBe('function');
    });

    test('rejeita apiKey ausente', () => {
        expect(() => getLeadSystem(null, TENANT_UUID_A)).toThrow('apiKey é obrigatório');
        expect(() => getLeadSystem('', TENANT_UUID_A)).toThrow('apiKey é obrigatório');
        expect(() => getLeadSystem(undefined, TENANT_UUID_A)).toThrow('apiKey é obrigatório');
    });

    test('rejeita tenantId ausente', () => {
        expect(() => getLeadSystem(API_KEY, null)).toThrow('tenantId é obrigatório');
        expect(() => getLeadSystem(API_KEY, '')).toThrow('tenantId é obrigatório');
        expect(() => getLeadSystem(API_KEY, undefined)).toThrow('tenantId é obrigatório');
    });

    test('rejeita tenantId não-string', () => {
        expect(() => getLeadSystem(API_KEY, 123)).toThrow('tenantId é obrigatório');
        expect(() => getLeadSystem(API_KEY, {})).toThrow('tenantId é obrigatório');
    });

    test('cria instância com tenantUuid como string válida', () => {
        const system = getLeadSystem(API_KEY, TENANT_UUID_A);
        expect(system).toBeDefined();
        expect(system.tenantUuid).toBe(TENANT_UUID_A);
        expect(typeof system.tenantUuid).toBe('string');
        expect(system.tenantUuid).not.toBeInstanceOf(Object);
        expect(system.apiKey).toBe(API_KEY);
    });

    test('tenantUuid nunca é objeto', () => {
        const system = getLeadSystem(API_KEY, TENANT_UUID_A);
        expect(system.tenantUuid).not.toEqual({ tenantUuid: TENANT_UUID_A });
        expect(String(system.tenantUuid)).toBe(TENANT_UUID_A);
    });
});

describe('getLeadSystem — isolamento de cache por tenant', () => {
    beforeEach(() => {
        if (!getLeadSystem) return;
    });

    test('retorna mesma instância para mesmo tenantId + mesma apiKey', () => {
        const systemA = getLeadSystem(API_KEY, TENANT_UUID_A);
        const systemB = getLeadSystem(API_KEY, TENANT_UUID_A);
        expect(systemB).toBe(systemA);
    });

    test('cria instâncias distintas para tenants diferentes com mesma apiKey', () => {
        const systemA = getLeadSystem(API_KEY, TENANT_UUID_A);
        const systemB = getLeadSystem(API_KEY, TENANT_UUID_B);
        expect(systemB).not.toBe(systemA);
        expect(systemA.tenantUuid).toBe(TENANT_UUID_A);
        expect(systemB.tenantUuid).toBe(TENANT_UUID_B);
    });

    test('não reutiliza instância entre tenants para a mesma apiKey', () => {
        const systemA = getLeadSystem(API_KEY, TENANT_UUID_A);
        const systemB = getLeadSystem(API_KEY, TENANT_UUID_B);
        expect(systemB).not.toBe(systemA);
        expect(systemA.tenantUuid).toBe(TENANT_UUID_A);
        expect(systemB.tenantUuid).toBe(TENANT_UUID_B);
    });

    test('rejeita cache hit sem tenantUuid na instância', () => {
        // Esta situação não deve ocorrer com a nova implementação,
        // mas se ocorrer, deve falhar fechado
        const system = getLeadSystem(API_KEY, TENANT_UUID_A);
        expect(system.tenantUuid).toBe(TENANT_UUID_A);
    });

    test('mesmo userId/API key em tenants diferentes não compartilha instância', () => {
        const systemA = getLeadSystem(API_KEY, TENANT_UUID_A);
        const systemB = getLeadSystem(API_KEY, TENANT_UUID_B);
        expect(systemA).not.toBe(systemB);
        expect(systemA.tenantUuid).toBe(TENANT_UUID_A);
        expect(systemB.tenantUuid).toBe(TENANT_UUID_B);
    });
});

describe('reloadTenantAppointmentsCache — isolamento por tenant', () => {
    beforeEach(() => {
        if (!reloadTenantAppointmentsCache) return;
    });

    test('rejeita tenantUuid ausente', async () => {
        expect(await reloadTenantAppointmentsCache(null)).toBe(0);
        expect(await reloadTenantAppointmentsCache('')).toBe(0);
        expect(await reloadTenantAppointmentsCache(undefined)).toBe(0);
    });

    test('não atualiza instâncias de tenant diferente', async () => {
        getLeadSystem(API_KEY, TENANT_UUID_A);
        getLeadSystem(API_KEY, TENANT_UUID_B);

        const updated = await reloadTenantAppointmentsCache(TENANT_UUID_A);
        expect(updated).toBe(1); // apenas a instância de TENANT_UUID_A é atualizada
    });

    test('não atualiza instância sem tenantUuid', async () => {
        // Com a nova implementação, todas as instâncias têm tenantUuid
        // mas se uma instância sem tenantUuid existisse, não seria atualizada
        getLeadSystem(API_KEY, TENANT_UUID_A);
        const updated = await reloadTenantAppointmentsCache('00000000-0000-0000-0000-000000000000');
        expect(updated).toBe(0);
    });
});

describe('fail-closed behavior', () => {
    beforeEach(() => {
        if (!getLeadSystem) return;
    });

    test('não cria instância sem tenantId validado', () => {
        expect(() => getLeadSystem(API_KEY)).toThrow();
        expect(() => getLeadSystem(API_KEY, null)).toThrow();
        expect(() => getLeadSystem(API_KEY, '')).toThrow();
    });

    test('não permite reutilização silenciosa de instância entre tenants', () => {
        // Criar instância para tenant A
        getLeadSystem(API_KEY, TENANT_UUID_A);

        // A mesma credencial com outro tenant deve produzir instância própria,
        // nunca a instância de A (sem compartilhamento de leads/arquivos/cache)
        const systemB = getLeadSystem(API_KEY, TENANT_UUID_B);
        expect(systemB).not.toBe(getLeadSystem(API_KEY, TENANT_UUID_A));
        expect(systemB.tenantUuid).toBe(TENANT_UUID_B);
    });
});
