/**
 * Testes de Isolamento Multi-Tenant — Etapa 2 (API Keys V1 e V2)
 *
 * Verifica:
 * - V1: rejeita correspondências ambíguas entre tenants (mesma key_value/key_hash para múltiplos tenants)
 * - V1: aceita credencial clara para um único tenant
 * - V2: aceita múltiplos matches no mesmo tenant (não é ambiguidade)
 * - V2: rejeita matches válidos em tenants diferentes (ambiguidade)
 * - createKey: rejeita duplicidade de key_hash ou key_prefix
 * - revokeKey legacy: exige tenantId, filtra por tenant_id no UPDATE
 *
 * Todos os testes usam mock de db. Nenhum banco real é acessado.
 * api-key-manager.js NÃO importa server.js.
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');

// Mock de database antes de requerer api-key-manager
const mockDb = {
    query: jest.fn()
};

jest.mock('./database', () => ({
    db: mockDb,
    USE_POSTGRES: true
}), { virtual: true });

const {
    ApiKeyManager,
    isV2ApiKey,
    verifyApiKeyCredential,
    verifyTenantStatus,
    verifyCredentialAndTenantInDb
} = require('../../api-key-manager');

const TENANT_UUID_A = '11111111-1111-4111-8111-111111111111';
const TENANT_UUID_B = '22222222-2222-4222-8222-222222222222';
const RAW_V2_KEY_A = 'lm_live_' + crypto.randomBytes(16).toString('hex');
const RAW_V2_KEY_B = 'lm_live_' + crypto.randomBytes(16).toString('hex');
const RAW_V1_KEY = 'legacy-v1-key-test';

function resetDbMock() {
    mockDb.query.mockReset();
}

async function hashKey(rawKey) {
    return bcrypt.hash(rawKey, 10);
}

describe('Etapa 2 — V1: rejeita correspondências ambíguas', () => {
    beforeEach(() => {
        resetDbMock();
    });

    test('V1: rejeita quando mesma key_value está associada a múltiplos tenants', async () => {
        const keyHash = await hashKey(RAW_V1_KEY);
        mockDb.query.mockResolvedValueOnce({
            rows: [
                { id: 1, tenant_id: TENANT_UUID_A, key_value: RAW_V1_KEY, key_hash: keyHash, active: true },
                { id: 2, tenant_id: TENANT_UUID_B, key_value: RAW_V1_KEY, key_hash: keyHash, active: true }
            ]
        });

        const result = await verifyApiKeyCredential(mockDb, RAW_V1_KEY);
        expect(result.valid).toBe(false);
        expect(result.reasonCode).toBe('KEY_AMBIGUOUS');
        expect(result.isLegacy).toBe(true);
    });

    test('V1: aceita quando mesma key_value está associada a um único tenant (múltiplas linhas mesmo tenant)', async () => {
        const keyHash = await hashKey(RAW_V1_KEY);
        mockDb.query.mockResolvedValueOnce({
            rows: [
                { id: 1, tenant_id: TENANT_UUID_A, key_value: RAW_V1_KEY, key_hash: keyHash, active: true },
                { id: 2, tenant_id: TENANT_UUID_A, key_value: RAW_V1_KEY, key_hash: keyHash, active: true }
            ]
        });

        const result = await verifyApiKeyCredential(mockDb, RAW_V1_KEY);
        expect(result.valid).toBe(true);
        expect(result.tenantId).toBe(TENANT_UUID_A);
        expect(result.isLegacy).toBe(true);
    });

    test('V1: rejeita key não encontrada', async () => {
        mockDb.query.mockResolvedValueOnce({ rows: [] });
        mockDb.query.mockResolvedValueOnce({ rows: [] });

        const result = await verifyApiKeyCredential(mockDb, RAW_V1_KEY);
        expect(result.valid).toBe(false);
        expect(result.reasonCode).toBe('KEY_NOT_FOUND');
        expect(result.isLegacy).toBe(true);
    });

    test('V1: rejeita key revogada (active=false)', async () => {
        const keyHash = await hashKey(RAW_V1_KEY);
        mockDb.query.mockResolvedValueOnce({
            rows: [
                { id: 1, tenant_id: TENANT_UUID_A, key_value: RAW_V1_KEY, key_hash: keyHash, active: false }
            ]
        });

        const result = await verifyApiKeyCredential(mockDb, RAW_V1_KEY);
        expect(result.valid).toBe(false);
        expect(result.reasonCode).toBe('KEY_REVOKED');
        expect(result.isLegacy).toBe(true);
    });
});

describe('Etapa 2 — V2: rejeita matches em múltiplos tenants', () => {
    beforeEach(() => {
        resetDbMock();
    });

    test('V2: aceita match em um único tenant', async () => {
        const keyHash = await hashKey(RAW_V2_KEY_A);
        mockDb.query.mockResolvedValueOnce({
            rows: [
                { id: 1, key_prefix: RAW_V2_KEY_A.substring(0, 12), tenant_id: TENANT_UUID_A, key_hash: keyHash, status: 'active', expires_at: null, scopes: '["*"]', allowed_ips: '[]', allowed_domains: '[]' }
            ]
        });

        const result = await verifyApiKeyCredential(mockDb, RAW_V2_KEY_A);
        expect(result.valid).toBe(true);
        expect(result.tenantId).toBe(TENANT_UUID_A);
        expect(result.isV2).toBe(true);
    });

    test('V2: rejeita quando mesma chave é válida para múltiplos tenants (ambiguidade)', async () => {
        const keyHashA = await hashKey(RAW_V2_KEY_A);
        const keyHashB = await hashKey(RAW_V2_KEY_A);
        mockDb.query.mockResolvedValueOnce({
            rows: [
                { id: 1, key_prefix: RAW_V2_KEY_A.substring(0, 12), tenant_id: TENANT_UUID_A, key_hash: keyHashA, status: 'active', expires_at: null, scopes: '["*"]', allowed_ips: '[]', allowed_domains: '[]' },
                { id: 2, key_prefix: RAW_V2_KEY_A.substring(0, 12), tenant_id: TENANT_UUID_B, key_hash: keyHashB, status: 'active', expires_at: null, scopes: '["*"]', allowed_ips: '[]', allowed_domains: '[]' }
            ]
        });

        const result = await verifyApiKeyCredential(mockDb, RAW_V2_KEY_A);
        expect(result.valid).toBe(false);
        expect(result.reasonCode).toBe('KEY_AMBIGUOUS');
        expect(result.isV2).toBe(true);
    });

    test('V2: rejeita quando nenhuma linha faz bcrypt match', async () => {
        const keyHash = await hashKey('outra-chave-diferente');
        mockDb.query.mockResolvedValueOnce({
            rows: [
                { id: 1, key_prefix: 'lm_live_xxxx', tenant_id: TENANT_UUID_A, key_hash: keyHash, status: 'active', expires_at: null, scopes: '["*"]', allowed_ips: '[]', allowed_domains: '[]' }
            ]
        });

        const result = await verifyApiKeyCredential(mockDb, RAW_V2_KEY_A);
        expect(result.valid).toBe(false);
        expect(result.reasonCode).toBe('KEY_NOT_FOUND');
        expect(result.isV2).toBe(true);
    });

    test('V2: rejeita key revogada (status != active)', async () => {
        const keyHash = await hashKey(RAW_V2_KEY_A);
        mockDb.query.mockResolvedValueOnce({
            rows: [
                { id: 1, key_prefix: RAW_V2_KEY_A.substring(0, 12), tenant_id: TENANT_UUID_A, key_hash: keyHash, status: 'revoked', expires_at: null, scopes: '["*"]', allowed_ips: '[]', allowed_domains: '[]' }
            ]
        });

        const result = await verifyApiKeyCredential(mockDb, RAW_V2_KEY_A);
        expect(result.valid).toBe(false);
        expect(result.reasonCode).toBe('KEY_REVOKED');
        expect(result.isV2).toBe(true);
    });

    test('V2: rejeita key expirada', async () => {
        const keyHash = await hashKey(RAW_V2_KEY_A);
        const expiredDate = new Date(Date.now() - 86400000).toISOString();
        mockDb.query.mockResolvedValueOnce({
            rows: [
                { id: 1, key_prefix: RAW_V2_KEY_A.substring(0, 12), tenant_id: TENANT_UUID_A, key_hash: keyHash, status: 'active', expires_at: expiredDate, scopes: '["*"]', allowed_ips: '[]', allowed_domains: '[]' }
            ]
        });

        const result = await verifyApiKeyCredential(mockDb, RAW_V2_KEY_A);
        expect(result.valid).toBe(false);
        expect(result.reasonCode).toBe('KEY_EXPIRED');
        expect(result.isV2).toBe(true);
    });
});

describe('Etapa 2 — createKey: rejeita duplicidade', () => {
    beforeEach(() => {
        resetDbMock();
    });

    test('createKey: rejeita quando key_hash já existe para outro tenant', async () => {
        const manager = new ApiKeyManager(mockDb, true);
        mockDb.query.mockResolvedValueOnce({
            rows: [{ id: 99, tenant_id: TENANT_UUID_B }]
        });

        await expect(manager.createKey(TENANT_UUID_A, 'test key')).rejects.toThrow('já existe');
    });

    test('createKey: aceita quando não há duplicidade', async () => {
        const manager = new ApiKeyManager(mockDb, true);
        mockDb.query.mockResolvedValueOnce({ rows: [] });
        mockDb.query.mockResolvedValueOnce({
            rows: [{ id: 42, key_prefix: 'lm_live_test', tenant_id: TENANT_UUID_A, name: 'test key', scopes: '["*"]', status: 'active', created_at: new Date().toISOString(), expires_at: null }]
        });

        const result = await manager.createKey(TENANT_UUID_A, 'test key');
        expect(result.keyId).toBe(42);
        expect(result.rawKey).toBeDefined();
        expect(result.prefix).toBeDefined();
    });

    test('createKey: lança erro quando manager desabilitado', async () => {
        const manager = new ApiKeyManager(null, false);
        await expect(manager.createKey(TENANT_UUID_A, 'test')).rejects.toThrow('requer PostgreSQL');
    });
});

describe('Etapa 2 — revokeKey: filtro de tenant_id para legacy', () => {
    beforeEach(() => {
        resetDbMock();
    });

    test('revokeKey legacy: exige tenantId', async () => {
        const manager = new ApiKeyManager(mockDb, true);
        await expect(manager.revokeKey('legacy_1')).rejects.toThrow('tenantId é obrigatório');
    });

    test('revokeKey legacy: filtra por tenant_id no UPDATE', async () => {
        const manager = new ApiKeyManager(mockDb, true);
        mockDb.query.mockResolvedValueOnce({ rowCount: 1 });

        await manager.revokeKey('legacy_5', TENANT_UUID_A);

        expect(mockDb.query).toHaveBeenCalledWith(
            `UPDATE api_keys SET active = false WHERE id = $1 AND tenant_id = $2`,
            ['5', TENANT_UUID_A]
        );
    });

    test('revokeKey V2: exige tenantId e filtra por tenant', async () => {
        const manager = new ApiKeyManager(mockDb, true);

        await expect(manager.revokeKey('key-v2-id-123')).rejects.toThrow('tenantId é obrigatório');

        mockDb.query.mockResolvedValueOnce({ rowCount: 1 });
        await manager.revokeKey('key-v2-id-123', TENANT_UUID_A);

        const revokeCall = mockDb.query.mock.calls.find(([sql]) => String(sql).includes('UPDATE api_keys_v2'));
        expect(revokeCall).toBeDefined();
        expect(String(revokeCall[0])).toContain('WHERE id = $1 AND tenant_id = $2');
        expect(revokeCall[1]).toEqual(['key-v2-id-123', TENANT_UUID_A]);
    });

    test('revokeKey V2: recusa chave de outro tenant', async () => {
        const manager = new ApiKeyManager(mockDb, true);
        mockDb.query
            .mockResolvedValueOnce({ rowCount: 0 })
            .mockResolvedValueOnce({ rows: [{ id: 'key-v2-id-123', tenant_id: TENANT_UUID_B, status: 'active' }] });

        await expect(manager.revokeKey('key-v2-id-123', TENANT_UUID_A))
            .rejects.toMatchObject({ code: 'API_KEY_TENANT_MISMATCH' });
    });

    test('revokeKey: lança erro quando manager desabilitado', async () => {
        const manager = new ApiKeyManager(null, false);
        await expect(manager.revokeKey('legacy_1', TENANT_UUID_A)).rejects.toThrow('Requer PostgreSQL');
    });
});

describe('Etapa 2 — isV2ApiKey', () => {
    test('identifica chaves V2 corretamente', () => {
        expect(isV2ApiKey('lm_live_abc123')).toBe(true);
        expect(isV2ApiKey('lm_test_def456')).toBe(true);
        expect(isV2ApiKey('legacy-key')).toBe(false);
        expect(isV2ApiKey('')).toBe(false);
        expect(isV2ApiKey(null)).toBe(false);
        expect(isV2ApiKey(undefined)).toBe(false);
        expect(isV2ApiKey(123)).toBe(false);
    });
});

describe('Etapa 2 — Critérios de aceitação: V1 unificado por hash', () => {
    beforeEach(() => {
        resetDbMock();
    });

    test('V1 valida por key_hash mesmo quando key_value diferem (não usa plaintext)', async () => {
        const rawKey = 'minha-chave-secreta';
        const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
        // O banco tem key_value DIFERENTE da chave fornecida, mas key_hash corresponde
        mockDb.query.mockResolvedValueOnce({
            rows: [
                { id: 1, tenant_id: TENANT_UUID_A, key_value: 'outra-coisa-qualquer', key_hash: keyHash, active: true }
            ]
        });

        const result = await verifyApiKeyCredential(mockDb, rawKey);
        expect(result.valid).toBe(true);
        expect(result.tenantId).toBe(TENANT_UUID_A);
        expect(result.isLegacy).toBe(true);
    });

    test('V1 não expõe keyValue no resultado', async () => {
        const rawKey = 'chave-sem-exposicao';
        const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
        mockDb.query.mockResolvedValueOnce({
            rows: [
                { id: 1, tenant_id: TENANT_UUID_A, key_value: rawKey, key_hash: keyHash, active: true }
            ]
        });

        const result = await verifyApiKeyCredential(mockDb, rawKey);
        expect(result.keyValue).toBeUndefined();
        expect(result.valid).toBe(true);
    });

    test('V1 e V2 convergem para o mesmo tenantId canônico', async () => {
        // V1: mesmo tenant via key_hash
        const v1Hash = crypto.createHash('sha256').update('v1-key-tenant-a').digest('hex');
        mockDb.query.mockResolvedValueOnce({
            rows: [{ id: 1, tenant_id: TENANT_UUID_A, key_value: 'v1-key-tenant-a', key_hash: v1Hash, active: true }]
        });
        const v1Result = await verifyApiKeyCredential(mockDb, 'v1-key-tenant-a');
        expect(v1Result.valid).toBe(true);
        expect(v1Result.tenantId).toBe(TENANT_UUID_A);

        // V2: mesmo tenant via key_hash + bcrypt
        const v2Hash = await bcrypt.hash('lm_live_key_tenant_a', 10);
        mockDb.query.mockResolvedValueOnce({
            rows: [
                { id: 2, key_prefix: 'lm_live_key_', tenant_id: TENANT_UUID_A, key_hash: v2Hash, status: 'active', expires_at: null, scopes: '["*"]', allowed_ips: '[]', allowed_domains: '[]' }
            ]
        });
        const v2Result = await verifyApiKeyCredential(mockDb, 'lm_live_key_tenant_a');
        expect(v2Result.valid).toBe(true);
        expect(v2Result.tenantId).toBe(TENANT_UUID_A);
        expect(v1Result.tenantId).toBe(v2Result.tenantId);
    });

    test('Dois tenants podem ter key_prefix igual com chaves distintas', async () => {
        const manager = new ApiKeyManager(mockDb, true);
        const prefix = 'lm_live_shared';

        // Primeiro createKey para tenant A
        mockDb.query.mockResolvedValueOnce({ rows: [] }); // existingCheck: sem duplicidade
        mockDb.query.mockResolvedValueOnce({
            rows: [{ id: 10, key_prefix: prefix, tenant_id: TENANT_UUID_A, name: 'key A', scopes: '["*"]', status: 'active', created_at: new Date().toISOString(), expires_at: null }]
        });
        const resultA = await manager.createKey(TENANT_UUID_A, 'key A');
        expect(resultA.keyId).toBe(10);

        // Segundo createKey para tenant B com MESMO prefixo — deve ser aceito
        // (o prefixo não é critério de unicidade global)
        mockDb.query.mockResolvedValueOnce({ rows: [] }); // existingCheck: sem duplicidade para tenant B
        mockDb.query.mockResolvedValueOnce({
            rows: [{ id: 11, key_prefix: prefix, tenant_id: TENANT_UUID_B, name: 'key B', scopes: '["*"]', status: 'active', created_at: new Date().toISOString(), expires_at: null }]
        });
        const resultB = await manager.createKey(TENANT_UUID_B, 'key B');
        expect(resultB.keyId).toBe(11);
        // O prefixo retornado é o gerado internamente (aleatório); o que importa
        // é que a criação não foi rejeitada por colisão de prefixo entre tenants.
        expect(resultB.prefix).toMatch(/^lm_live_/);
        expect(resultB.key_prefix).toBe(prefix);
    });

    test('Revogação e expiração continuam funcionando após unificação V1', async () => {
        // V1 revogada
        const revokedHash = crypto.createHash('sha256').update('revoked-key').digest('hex');
        mockDb.query.mockResolvedValueOnce({
            rows: [{ id: 1, tenant_id: TENANT_UUID_A, key_value: 'revoked-key', key_hash: revokedHash, active: false }]
        });
        const revoked = await verifyApiKeyCredential(mockDb, 'revoked-key');
        expect(revoked.valid).toBe(false);
        expect(revoked.reasonCode).toBe('KEY_REVOKED');

        // V2 expirada
        const expiredHash = await bcrypt.hash('lm_live_expired_key', 10);
        const expiredDate = new Date(Date.now() - 86400000).toISOString();
        mockDb.query.mockResolvedValueOnce({
            rows: [{ id: 2, key_prefix: 'lm_live_expir', tenant_id: TENANT_UUID_A, key_hash: expiredHash, status: 'active', expires_at: expiredDate, scopes: '["*"]', allowed_ips: '[]', allowed_domains: '[]' }]
        });
        const expired = await verifyApiKeyCredential(mockDb, 'lm_live_expired_key');
        expect(expired.valid).toBe(false);
        expect(expired.reasonCode).toBe('KEY_EXPIRED');
    });
});
