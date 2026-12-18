/**
 * Testes Reais de Filesystem — Etapa 1 (Persistência Isolada por Tenant)
 *
 * Testa isolamento de persistência com operações reais de disco em diretório temporário.
 * Não importa server.js. Não acessa banco de dados. Não modifica arquivos existentes.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

// Usar diretório temporário isolado para todos os testes de filesystem
const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'etapa1-fs-test-'));
const DATA_TENANTS_DIR = path.join(TEST_ROOT, 'data', 'tenants');

function makeBaseDirOverride() {
    // Retorna um baseDir tal que TENANTS_BASE_DIR(baseDir) === DATA_TENANTS_DIR
    // TENANTS_BASE_DIR = path.resolve(projectRoot, 'data', 'tenants')
    // onde projectRoot = baseDir.includes('lib') ? path.resolve(baseDir, '..', '..') : baseDir
    // Se baseDir = TEST_ROOT, projectRoot = TEST_ROOT, então TENANTS_BASE_DIR = path.join(TEST_ROOT, 'data', 'tenants')
    return TEST_ROOT;
}

const TENANT_UUID_A = '11111111-1111-4111-8111-111111111111';
const TENANT_UUID_B = '22222222-2222-4222-8222-222222222222';
const API_KEY = 'lm_test_abcdef1234567890';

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

afterAll(() => {
    // Limpar diretório temporário
    try {
        fs.rmSync(TEST_ROOT, { recursive: true, force: true });
    } catch (e) { }
});

describe('Etapa 1 — Filesystem real: isolamento entre tenants', () => {
    beforeEach(() => {
        // Garantir diretório limpo
        if (!fs.existsSync(DATA_TENANTS_DIR)) {
            fs.mkdirSync(DATA_TENANTS_DIR, { recursive: true });
        }
    });

    test('dois tenants com mesma apiKey têm arquivos de leads distintos no disco', () => {
        const baseDir = makeBaseDirOverride();

        const systemA = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_A, baseDir });
        systemA.leads = [{ id: '1', nome: 'João', email: 'joao@test.com' }];
        systemA.saveLeads(TENANT_UUID_A);

        const systemB = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_B, baseDir });
        systemB.leads = [{ id: '2', nome: 'Maria', email: 'maria@test.com' }];
        systemB.saveLeads(TENANT_UUID_B);

        const fileA = getTenantLeadsFilePath(TENANT_UUID_A, API_KEY, baseDir);
        const fileB = getTenantLeadsFilePath(TENANT_UUID_B, API_KEY, baseDir);

        expect(fileA).not.toBe(fileB);
        expect(fs.existsSync(fileA)).toBe(true);
        expect(fs.existsSync(fileB)).toBe(true);

        const dataA = JSON.parse(fs.readFileSync(fileA, 'utf8'));
        const dataB = JSON.parse(fs.readFileSync(fileB, 'utf8'));

        expect(dataA[0].nome).toBe('João');
        expect(dataB[0].nome).toBe('Maria');

        // Verificar que cada arquivo está no diretório do respectivo tenant
        expect(fileA).toContain(TENANT_UUID_A);
        expect(fileB).toContain(TENANT_UUID_B);
        expect(fileA).not.toContain(TENANT_UUID_B);
        expect(fileB).not.toContain(TENANT_UUID_A);
    });

    test('leitura de leads é isolada por tenant', () => {
        const baseDir = makeBaseDirOverride();

        const systemA = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_A, baseDir });
        systemA.leads = [{ id: '1', nome: 'João' }];
        systemA.saveLeads(TENANT_UUID_A);

        const systemB = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_B, baseDir });
        systemB.leads = [{ id: '2', nome: 'Maria' }];
        systemB.saveLeads(TENANT_UUID_B);

        // Re-criar sistemas para testar leitura do disco
        const systemA2 = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_A, baseDir });
        expect(systemA2.leads.length).toBe(1);
        expect(systemA2.leads[0].nome).toBe('João');

        const systemB2 = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_B, baseDir });
        expect(systemB2.leads.length).toBe(1);
        expect(systemB2.leads[0].nome).toBe('Maria');
    });

    test('agendamentos são isolados por tenant', () => {
        const baseDir = makeBaseDirOverride();

        const systemA = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_A, baseDir });
        systemA.initializeAppointments();
        systemA.appointments = [{ id: '1', leadName: 'João', datetime: '2026-12-01' }];
        systemA.saveAppointments();

        const systemB = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_B, baseDir });
        systemB.initializeAppointments();
        systemB.appointments = [{ id: '2', leadName: 'Maria', datetime: '2026-12-02' }];
        systemB.saveAppointments();

        const fileA = getTenantAppointmentsFilePath(TENANT_UUID_A, API_KEY, baseDir);
        const fileB = getTenantAppointmentsFilePath(TENANT_UUID_B, API_KEY, baseDir);

        expect(fileA).not.toBe(fileB);
        expect(fs.existsSync(fileA)).toBe(true);
        expect(fs.existsSync(fileB)).toBe(true);

        const dataA = JSON.parse(fs.readFileSync(fileA, 'utf8'));
        const dataB = JSON.parse(fs.readFileSync(fileB, 'utf8'));

        expect(dataA[0].leadName).toBe('João');
        expect(dataB[0].leadName).toBe('Maria');
    });

    test('backups são isolados por tenant', () => {
        const baseDir = makeBaseDirOverride();

        const systemA = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_A, baseDir });
        const backupA = getBackupSystem(systemA, API_KEY, { tenantUuid: TENANT_UUID_A, baseDir });

        const systemB = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_B, baseDir });
        const backupB = getBackupSystem(systemB, API_KEY, { tenantUuid: TENANT_UUID_B, baseDir });

        expect(backupA.backupDir).not.toBe(backupB.backupDir);
        expect(backupA.backupDir).toContain(TENANT_UUID_A);
        expect(backupB.backupDir).toContain(TENANT_UUID_B);
        expect(backupA.backupDir).toContain('backups');
        expect(backupB.backupDir).toContain('backups');

        // Verificar que os diretórios existem no disco
        expect(fs.existsSync(backupA.backupDir)).toBe(true);
        expect(fs.existsSync(backupB.backupDir)).toBe(true);
    });

    test('não há arquivo leads.json global como fallback', () => {
        const baseDir = makeBaseDirOverride();

        const system = new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_A, baseDir });
        system.leads = [{ id: '1', nome: 'Teste' }];
        system.saveLeads(TENANT_UUID_A);

        // Verificar que NÃO existe leads.json na raiz de data/
        const globalLeadsPath = path.join(TEST_ROOT, 'data', 'leads.json');
        expect(fs.existsSync(globalLeadsPath)).toBe(false);

        // Verificar que o arquivo está dentro do diretório do tenant
        expect(system.leadsFilePath).toContain(TENANT_UUID_A);
        expect(fs.existsSync(system.leadsFilePath)).toBe(true);
    });
});

describe('Etapa 1 — Filesystem real: proteção contra symlinks', () => {
    beforeEach(() => {
        if (!fs.existsSync(DATA_TENANTS_DIR)) {
            fs.mkdirSync(DATA_TENANTS_DIR, { recursive: true });
        }
    });

    test('rejeita tenantUuid com path traversal (..)', () => {
        const baseDir = makeBaseDirOverride();
        expect(() => getTenantLeadsFilePath('../evil', API_KEY, baseDir)).toThrow();
        expect(() => getTenantAppointmentsFilePath('../evil', API_KEY, baseDir)).toThrow();
        expect(() => getTenantBackupDirPath('../evil', API_KEY, baseDir)).toThrow();
    });

    test('rejeita symlink no diretório do tenant que aponta para fora', () => {
        const baseDir = makeBaseDirOverride();

        // Criar um tenant legítimo primeiro
        fs.mkdirSync(path.join(DATA_TENANTS_DIR, TENANT_UUID_A), { recursive: true });

        // Criar um symlink dentro do diretório do tenant apontando para fora
        const symlinkPath = path.join(DATA_TENANTS_DIR, TENANT_UUID_A, 'escape');
        const outsideTarget = path.join(os.tmpdir(), 'outside-target');
        fs.writeFileSync(outsideTarget, 'malicious');
        try {
            fs.symlinkSync(outsideTarget, symlinkPath);
        } catch (e) {
            // symlink pode não ser suportado em todos os ambientes Windows
            if (e.code === 'EPERM' || e.code === 'UNKNOWN') {
                console.log('Symlink não suportado neste ambiente, pulando teste');
                return;
            }
            throw e;
        }

        try {
            // Tentar resolver caminho através do symlink
            expect(() => getTenantLeadsFilePath(TENANT_UUID_A, 'escape.json', baseDir)).toThrow();
        } finally {
            try { fs.unlinkSync(symlinkPath); } catch (e) { }
            try { fs.unlinkSync(outsideTarget); } catch (e) { }
        }
    });

    test('rejeita tenantUuid que é symlink para fora do diretório autorizado', () => {
        const baseDir = makeBaseDirOverride();

        // Criar um diretório alvo fora de data/tenants
        const outsideDir = path.join(os.tmpdir(), 'etapa1-outside-tenant');
        fs.mkdirSync(outsideDir, { recursive: true });

        // Criar symlink: data/tenants/<evil-uuid> -> outsideDir
        const evilUuid = 'evil-symlink-tenant';
        const symlinkPath = path.join(DATA_TENANTS_DIR, evilUuid);
        try {
            fs.symlinkSync(outsideDir, symlinkPath);
        } catch (e) {
            if (e.code === 'EPERM' || e.code === 'UNKNOWN') {
                console.log('Symlink não suportado neste ambiente, pulando teste');
                return;
            }
            throw e;
        }

        try {
            expect(() => getTenantLeadsFilePath(evilUuid, API_KEY, baseDir)).toThrow();
        } finally {
            try { fs.unlinkSync(symlinkPath); } catch (e) { }
            try { fs.rmSync(outsideDir, { recursive: true, force: true }); } catch (e) { }
        }
    });

    test('caminho válido sem symlinks funciona normalmente', () => {
        const baseDir = makeBaseDirOverride();
        expect(() => getTenantLeadsFilePath(TENANT_UUID_A, API_KEY, baseDir)).not.toThrow();
        expect(() => getTenantAppointmentsFilePath(TENANT_UUID_A, API_KEY, baseDir)).not.toThrow();
        expect(() => getTenantBackupDirPath(TENANT_UUID_A, API_KEY, baseDir)).not.toThrow();
    });
});

describe('Etapa 1 — Filesystem real: falhas de diretório e escrita', () => {
    test('erro de diretório não resulta em fallback global', () => {
        const baseDir = makeBaseDirOverride();

        // Criar um arquivo chamado 'tenants' (não diretório) para forçar falha no mkdir
        const tenantsPath = path.join(TEST_ROOT, 'data', 'tenants');
        if (fs.existsSync(tenantsPath)) {
            fs.rmSync(tenantsPath, { recursive: true, force: true });
        }
        fs.writeFileSync(tenantsPath, 'not a directory');

        try {
            expect(() => {
                new LeadCaptureSystem(API_KEY, { tenantUuid: TENANT_UUID_A, baseDir });
            }).toThrow();
        } finally {
            // Limpar para não afetar outros testes
            try { fs.unlinkSync(tenantsPath); } catch (e) { }
            if (!fs.existsSync(DATA_TENANTS_DIR)) {
                fs.mkdirSync(DATA_TENANTS_DIR, { recursive: true });
            }
        }
    });
});
