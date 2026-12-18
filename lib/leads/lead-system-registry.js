/**
 * 🔑 Registro de instâncias de LeadCaptureSystem por tenant + apiKey
 *
 * Centraliza a identidade canônica do tenant e o cache por par [tenantId, apiKey],
 * evitando que a mesma credencial seja reutilizada silenciosamente em outro tenant.
 * Este módulo não inicia o servidor nem executa side-effects de startup.
 */

const { LeadCaptureSystem } = require('./lead-capture');

// Em produção (PostgreSQL) injete o DatabaseHelpers; em testes/SQLite isolado
// o chamador pode injetar dependências próprias, evitando abrir o banco real.
const PG_RUNTIME = !!(process.env.DATABASE_URL && process.env.USE_POSTGRES !== 'false');
let DatabaseHelpers = null;
if (PG_RUNTIME) {
    try {
        ({ DatabaseHelpers } = require('../../database'));
    } catch (error) {
        console.warn('⚠️ [LeadSystemCache] DatabaseHelpers indisponível:', error.message);
    }
}

const _leadSystemCache = new Map();

/**
 * Obtém (ou cria) a instância de captura de leads de um tenant.
 *
 * @param {string} apiKey - Chave de API do tenant
 * @param {string} tenantId - UUID canônico do tenant (tenants.id)
 * @returns {LeadCaptureSystem}
 */
function getLeadSystem(apiKey, tenantId) {
    if (!apiKey || typeof apiKey !== 'string' || apiKey.trim().length === 0) {
        throw new Error('getLeadSystem: apiKey é obrigatório e deve ser uma string não vazia');
    }
    if (!tenantId || typeof tenantId !== 'string' || tenantId.trim().length === 0) {
        throw new Error('getLeadSystem: tenantId é obrigatório e deve ser uma string não vazia');
    }

    const cacheKey = JSON.stringify([tenantId, apiKey]);

    if (_leadSystemCache.has(cacheKey)) {
        const sys = _leadSystemCache.get(cacheKey);
        if (!sys || !sys.tenantUuid) {
            throw new Error('getLeadSystem: instância em cache sem tenantUuid válido');
        }
        if (String(sys.tenantUuid) !== String(tenantId)) {
            throw new Error('getLeadSystem: identidade de tenant divergente no cache');
        }
        return sys;
    }

    const system = new LeadCaptureSystem(apiKey, {
        tenantUuid: tenantId,
        DatabaseHelpers
    });
    _leadSystemCache.set(cacheKey, system);
    return system;
}

/**
 * Recarrega os agendamentos de todos os singletons ativos do tenant informado.
 * Apenas atualiza instâncias que comprovadamente pertencem ao tenant.
 *
 * @param {string} tenantUuid - UUID canônico do tenant
 * @returns {Promise<number>} Quantidade de instâncias atualizadas
 */
async function reloadTenantAppointmentsCache(tenantUuid) {
    if (!tenantUuid || typeof tenantUuid !== 'string' || tenantUuid.trim().length === 0) {
        return 0;
    }
    let updated = 0;
    for (const [cacheKey, system] of _leadSystemCache.entries()) {
        try {
            if (!system || !system.tenantUuid) continue;
            if (String(system.tenantUuid) !== String(tenantUuid)) continue;
            await system.reloadAppointmentsByTenant(tenantUuid);
            updated++;
        } catch (error) {
            console.error('❌ [LeadSystemCache] Falha ao recarregar agendamentos:', error.message);
        }
    }
    return updated;
}

module.exports = {
    getLeadSystem,
    reloadTenantAppointmentsCache,
    _leadSystemCache
};