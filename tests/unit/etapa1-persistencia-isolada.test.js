/**
 * Testes de Isolamento Multi-Tenant — Etapa 1 (Persistência Isolada por Tenant)
 *
 * Verifica que caminhos de leads, agendamentos e backups são associados a tenantUuid,
 * que tenantUuid é obrigatório, que não há fallback global, e que leitura/gravação
 * JSON nunca compartilha arquivos entre tenants.
 *
 * Todos os testes usam mocks de fs. Nenhum banco real é acessado.
 * server.js NÃO é importado (evita IIFE de inicialização).
 */

const path = require('path');
const os = require('os');

// Mock de fs ANTES de requerer os módulos
const fs = require('fs');
const originalMkdirSync = fs.mkdirSync;
const originalWriteFileSync = fs.writeFileSync;
const originalReadFileSync = fs.readFileSync;
const originalExistsSync = fs.existsSync;
const originalStatSync = fs.statSync;
const originalReaddirSync = fs.readdirSync;
const originalUnlinkSync = fs.unlinkSync;

const createdDirs = new Set();
const writtenFiles = new Map();
const existingFiles = new Set();

fs.mkdirSync = jest.fn((dir, opts) => {
    createdDirs.add(String(dir));
    return undefined;
});
fs.writeFileSync = jest.fn((file, data) => {
    writtenFiles.set(String(file), data);
    existingFiles.add(String(file));
    return undefined;
});
fs.readFileSync = jest.fn((file) => {
    const f = String(file);
    if (existingFiles.has(f) && writtenFiles.has(f)) {
        return writtenFiles.get(f);
    }
    throw new Error(`ENOENT: no such file or directory, open '${f}'`);
});
fs.existsSync = jest.fn((file) => existingFiles.has(String(file)));
fs.statSync = jest.fn((file) => {
    const f = String(file);
    if (!existingFiles.has(f)) {
        const err = new Error(`ENOENT: no such file or directory, stat '${f}'`);
        err.code = 'ENOENT';
        throw err;
    }
    return { mtime: { getTime: () => Date.now() }, isDirectory: () => false, isFile: () => true };
});
fs.readdirSync = jest.fn((dir) => {
    const d = String(dir);
    const results = [];
    for (const f of existingFiles) {
        if (f.startsWith(d + path.sep) || f.startsWith(d + '/')) {
            results.push(f.substring(d.length + (d.endsWith(path.sep) || d.endsWith('/') ? 0 : 1)));
        }
    }
    return results;
});
fs.unlinkSync = jest.fn((file) => {
    existingFiles.delete(String(file));
    writtenFiles.delete(String(file));
});

afterAll(() => {
    fs.mkdirSync = originalMkdirSync;
    fs.writeFileSync = originalWriteFileSync;
    fs.readFileSync = originalReadFileSync;
    fs.existsSync = originalExistsSync;
    fs.statSync = originalStatSync;
    fs.readdirSync = originalReaddirSync;
    fs.unlinkSync = originalUnlinkSync;
});

// Desabilitar PostgreSQL
process.env.USE_POSTGRES = 'false';

const {
    LeadCaptureSystem,
    getTenantLeadsFilePath,
    getTenantAppointmentsFilePath
} = require('../../lib/leads/lead-capture');

const {
    LeadBackupSystem,
    getBackupSystem,
    getTenantBackupDirPath
} = require('../../lib/leads/lead-backup');

const TENANT_UUID_A = '11111111-1111-4111-8111-111111111111';
const TENANT_UUID_B = '22222222-2222-4222-8222-222222222222';
const API_KEY = 'lm_test_abcdef1234567890';

function resetFsMock() {
    createdDirs.clear();
    writtenFiles.clear();
    existingFiles.clear();
}

describe('Etapa 1 — Caminhos de arquivo baseados em tenantUuid', () => {
    beforeEach(() => {
        resetFsMock();
    });

    test('getTenantLeadsFilePath retorna caminho dentro do diretório do tenantUuid', () => {
        const filePath = getTenantLeadsFilePath(TENANT_UUID_A, API_KEY);
        expect(filePath).toContain(TENANT_UUID_A);
        expect(filePath).toContain('tenants');
        expect(filePath).toMatch(/leads-/);
        expect(filePath).toMatch(/\.json$/);
    });

    test('getTenantLeadsFilePath caminhos diferentes para tenants diferentes com mesma apiKey', () => {
        const pathA = getTenantLeadsFilePath(TENANT_UUID_A, API_KEY);
        const pathB = getTenantLeadsFilePath(TENANT_UUID_B, API_KEY);
        expect(pathA).not.toBe(pathB);
        expect(pathA).toContain(TENANT_UUID_A);
        expect(pathB).toContain(TENANT_UUID_B);
    });

    test('getTenantAppointmentsFilePath retorna caminho dentro do diretório do tenantUuid', () => {
        const filePath = getTenantAppointmentsFilePath(TENANT_UUID_A, API_KEY);
        expect(filePath).toContain(TENANT_UUID_A);
        expect(filePath).toMatch(/appointments-/);
        expect(filePath).toMatch(/\.json$/);
    });

    test('getTenantAppointmentsFilePath caminhos diferentes para tenants diferentes', () => {
        const pathA = getTenantAppointmentsFilePath(TENANT_UUID_A, API_KEY);
        const pathB = getTenantAppointmentsFilePath(TENANT_UUID_B, API_KEY);
        expect(pathA).not.toBe(pathB);
    });

    test('getTenantBackupDirPath retorna caminho dentro do diretório do tenantUuid', () => {
        const dirPath = getTenantBackupDirPath(TENANT_UUID_A, API_KEY);
        expect(dirPath).toContain(TENANT_UUID_A);
        expect(dirPath).toContain('backups');
    });

    test('getTenantBackupDirPath caminhos diferentes para tenants diferentes', () => {
        const dirA = getTenantBackupDirPath(TENANT_UUID_A, API_KEY);
        const dirB = getTenantBackupDirPath(TENANT_UUID_B, API_KEY);
        expect(dirA).not.toBe(dirB);
    });
});

describe('Etapa 1 — Validação de tenantUuid', () => {
    beforeEach(() => {
        resetFsMock();
    });

    test('rejeita tenantUuid nulo', () => {
        expect(() => getTenantLeadsFilePath(null, API_KEY)).toThrow();
        expect(() => getTenantAppointmentsFilePath(null, API_KEY)).toThrow();
        expect(() => getTenantBackupDirPath(null, API_KEY)).toThrow();
    });

    test('rejeita tenantUuid vazio', () => {
        expect(() => getTenantLeadsFilePath('', API_KEY)).toThrow();
        expect(() => getTenantAppointmentsFilePath('', API_KEY)).toThrow();
        expect(() => getTenantBackupDirPath('', API_KEY)).toThrow();
    });

    test('rejeita tenantUuid com path traversal (..)', () => {
        expect(() => getTenantLeadsFilePath('../evil', API_KEY)).toThrow();
        expect(() => getTenantLeadsFilePath('foo/../../bar', API_KEY)).toThrow();
    });

    test('rejeita tenantUuid com caractere nulo', () => {
        expect(() => getTenantLeadsFilePath('tenant\0x', API_KEY)).toThrow();
    });

    test('rejeita tenantUuid com separador de diretório', () => {
        expect(() => getTenantLeadsFilePath('tenant/sub', API_KEY)).toThrow();
    });

    test('aceita tenantUuid UUID válido', () => {
        expect(() => getTenantLeadsFilePath(TENANT_UUID_A, API_KEY)).not.toThrow();
        expect(() => getTenantAppointmentsFilePath(TENANT_UUID_A, API_KEY)).not.toThrow();
        expect(() => getTenantBackupDirPath(TENANT_UUID_A, API_KEY)).not.toThrow();
    });
});

describe('Etapa 1 — LeadCaptureSystem exige tenantUuid', () => {
    beforeEach(() => {
        resetFsMock();
    });

    test('construtor rejeita sem tenantUuid', () => {
        expect(() => new LeadCaptureSystem(API_KEY, {})).toThrow('tenantUuid');
        expect(() => new LeadCaptureSystem(API_KEY, { tenantUuid: null })).toThrow();
        expect(() => new LeadCaptureSystem(API_KEY, { tenantUuid: '' })).toThrow();
    });

    test('construtor aceita tenantUuid válido', () => {
        const system = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_A });
        expect(system.tenantUuid).toBe(TENANT_UUID_A);
        expect(system.apiKey).toBe(API_KEY);
        expect(system.leadsFilePath).toContain(TENANT_UUID_A);
    });

    test('construtor rejeita apiKey ausente', () => {
        expect(() => new LeadCaptureSystem('', { tenantUuid: TENANT_UUID_A })).toThrow('apiKey');
    });

    test('dois tenants com mesma apiKey têm leadsFilePath distintos', () => {
        const systemA = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_A });
        const systemB = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_B });
        expect(systemA.leadsFilePath).not.toBe(systemB.leadsFilePath);
        expect(systemA.leadsFilePath).toContain(TENANT_UUID_A);
        expect(systemB.leadsFilePath).toContain(TENANT_UUID_B);
    });

    test('não há fallback global para leads.json', () => {
        const system = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_A });
        expect(system.leadsFilePath).not.toContain('leads.json');
        expect(system.leadsFilePath).toContain(TENANT_UUID_A);
    });
});

describe('Etapa 1 — saveLeads exige tenantUuid correspondente', () => {
    beforeEach(() => {
        resetFsMock();
    });

    test('saveLeads sem tenantUuid usa o tenantUuid da instância', async () => {
        const system = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_A });
        system.leads = [{ id: '1', nome: 'João' }];
        const result = await system.saveLeads();
        expect(result).toBe(true);
        const writtenPath = Array.from(writtenFiles.keys())[0];
        expect(writtenPath).toContain(TENANT_UUID_A);
    });

    test('saveLeads com tenantUuid divergente lança erro', async () => {
        const system = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_A });
        await expect(system.saveLeads(TENANT_UUID_B)).rejects.toThrow('divergente');
    });

    test('saveLeads com tenantUuid correto grava JSON no caminho do tenant', async () => {
        const system = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_A });
        system.leads = [{ id: '1', nome: 'João', email: 'joao@test.com' }];
        const result = await system.saveLeads(TENANT_UUID_A);
        expect(result).toBe(true);
        // Verificar que o arquivo gravado está dentro do diretório do tenant A
        const writtenPath = Array.from(writtenFiles.keys())[0];
        expect(writtenPath).toContain(TENANT_UUID_A);
        expect(writtenPath).not.toContain(TENANT_UUID_B);
    });

    test('dois tenants salvando com mesma apiKey não compartilham arquivo', async () => {
        const systemA = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_A });
        systemA.leads = [{ id: '1', nome: 'João' }];
        await systemA.saveLeads(TENANT_UUID_A);

        const systemB = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_B });
        systemB.leads = [{ id: '2', nome: 'Maria' }];
        await systemB.saveLeads(TENANT_UUID_B);

        const paths = Array.from(writtenFiles.keys());
        expect(paths.length).toBe(2);
        expect(paths.some(p => p.includes(TENANT_UUID_A))).toBe(true);
        expect(paths.some(p => p.includes(TENANT_UUID_B))).toBe(true);
        // Cada arquivo deve estar no diretório do respectivo tenant
        const pathA = paths.find(p => p.includes(TENANT_UUID_A));
        const pathB = paths.find(p => p.includes(TENANT_UUID_B));
        expect(pathA).not.toContain(TENANT_UUID_B);
        expect(pathB).not.toContain(TENANT_UUID_A);
    });
});

describe('Etapa 1 — LeadBackupSystem exige tenantUuid', () => {
    beforeEach(() => {
        resetFsMock();
    });

    test('construtor rejeita sem tenantUuid', () => {
        const mockLeadSystem = { leads: [], apiKey: API_KEY };
        expect(() => new LeadBackupSystem(mockLeadSystem, API_KEY, {})).toThrow('tenantUuid');
        expect(() => new LeadBackupSystem(mockLeadSystem, API_KEY, { tenantUuid: null })).toThrow();
    });

    test('getBackupSystem factory passa tenantUuid', () => {
        const mockLeadSystem = { leads: [], apiKey: API_KEY, tenantUuid: TENANT_UUID_A };
        const backup = getBackupSystem(mockLeadSystem, API_KEY, { tenantUuid: TENANT_UUID_A });
        expect(backup.tenantUuid).toBe(TENANT_UUID_A);
        expect(backup.backupDir).toContain(TENANT_UUID_A);
        expect(backup.backupDir).toContain('backups');
    });

    test('dois tenants com mesma apiKey têm backupDir distintos', () => {
        const mockLeadSystemA = { leads: [], apiKey: API_KEY, tenantUuid: TENANT_UUID_A };
        const mockLeadSystemB = { leads: [], apiKey: API_KEY, tenantUuid: TENANT_UUID_B };
        const backupA = getBackupSystem(mockLeadSystemA, API_KEY, { tenantUuid: TENANT_UUID_A });
        const backupB = getBackupSystem(mockLeadSystemB, API_KEY, { tenantUuid: TENANT_UUID_B });
        expect(backupA.backupDir).not.toBe(backupB.backupDir);
        expect(backupA.backupDir).toContain(TENANT_UUID_A);
        expect(backupB.backupDir).toContain(TENANT_UUID_B);
    });
});

describe('Etapa 1 — Nenhum caminho escapa do diretório autorizado', () => {
    beforeEach(() => {
        resetFsMock();
    });

    test('caminhos resolvidos ficam dentro de data/tenants/', () => {
        const leadsPath = getTenantLeadsFilePath(TENANT_UUID_A, API_KEY);
        const appointmentsPath = getTenantAppointmentsFilePath(TENANT_UUID_A, API_KEY);
        const backupPath = getTenantBackupDirPath(TENANT_UUID_A, API_KEY);

        const baseDir = path.resolve(__dirname, '..', '..', 'data', 'tenants');
        expect(leadsPath.startsWith(baseDir + path.sep) || leadsPath.startsWith(baseDir + '/')).toBe(true);
        expect(appointmentsPath.startsWith(baseDir + path.sep) || appointmentsPath.startsWith(baseDir + '/')).toBe(true);
        expect(backupPath.startsWith(baseDir + path.sep) || backupPath.startsWith(baseDir + '/')).toBe(true);
    });
});
