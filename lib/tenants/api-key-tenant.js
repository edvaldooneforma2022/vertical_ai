/**
 * 🔑 Resolução de tenant canônico a partir de uma API key.
 *
 * A identidade do tenant é SEMPRE `tenants.id` (UUID). A apiKey é apenas uma
 * credencial e nunca é usada como identidade. A função é fail-closed:
 * - V1: hash SHA-256 em `api_keys.key_hash`, somente chaves ativas.
 * - V2: prefixo em `api_keys_v2.key_prefix` + bcrypt do key completo,
 *   somente chaves ativas e não expiradas.
 * - Se a mesma credencial validar para mais de um tenant, retorna
 *   `KEY_AMBIGUOUS` (não escolhe arbitrarymente).
 *
 * Este módulo não depende de database.js, evitando ciclo de require.
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidTenantId(val) {
    return typeof val === 'string' && UUID_REGEX.test(val.trim());
}

function sha256(value) {
    return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function rowsOf(result) {
    if (!result) return [];
    if (Array.isArray(result)) return result;
    return result.rows || [];
}

/**
 * Resolve o tenant dono de uma apiKey.
 *
 * @param {Object} db - Instância com `query(sql, params)` (PostgreSQL pool ou SQLite wrapper)
 * @param {boolean} usePostgres - Flag do banco
 * @param {string} apiKey - Credencial completa
 * @returns {Promise<{ok: boolean, tenantId?: string, version?: 'V1'|'V2', reasonCode?: string}>}
 */
async function resolveTenantIdFromApiKey(db, usePostgres, apiKey) {
    if (!apiKey || typeof apiKey !== 'string' || apiKey.trim().length === 0) {
        return { ok: false, reasonCode: 'KEY_MISSING' };
    }

    // Se receberam um UUID onde se esperava a credencial, não trate o UUID
    // como apiKey: o chamador deve informar o tenant explicitamente.
    if (isValidTenantId(apiKey)) {
        return { ok: false, reasonCode: 'API_KEY_IS_TENANT_UUID' };
    }

    const key = apiKey.trim();
    const sha = sha256(key);
    const prefix = key.substring(0, 12);

    try {
        // --- V1 (api_keys): key_hash = SHA-256(raw) ---
        const v1Sql = usePostgres
            ? `SELECT id, tenant_id FROM api_keys WHERE key_hash = $1 AND active = true AND tenant_id IS NOT NULL`
            : `SELECT id, tenant_id FROM api_keys WHERE key_hash = ? AND active = 1 AND tenant_id IS NOT NULL`;
        const v1Rows = rowsOf(await db.query(v1Sql, [sha]));
        const v1Tenants = new Set(v1Rows.map(r => String(r.tenant_id)));

        // --- V2 (api_keys_v2): prefixo + bcrypt do key completo ---
        const v2Sql = usePostgres
            ? `SELECT id, tenant_id, key_hash, expires_at FROM api_keys_v2 WHERE key_prefix = $1 AND status = 'active'`
            : `SELECT id, tenant_id, key_hash, expires_at FROM api_keys_v2 WHERE key_prefix = ? AND status = 'active'`;
        let v2Rows = [];
        try {
            v2Rows = rowsOf(await db.query(v2Sql, [prefix]));
        } catch (error) {
            const missingV2Table = !usePostgres && error && /no such table: api_keys_v2/i.test(error.message || '');
            if (!missingV2Table) throw error;
        }

        const v2Tenants = new Set();
        for (const row of v2Rows) {
            if (!row.key_hash) continue;
            if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) continue;
            const match = await bcrypt.compare(key, row.key_hash);
            if (match) v2Tenants.add(String(row.tenant_id));
        }

        const allTenants = new Set([...v1Tenants, ...v2Tenants]);

        if (allTenants.size > 1) {
            return { ok: false, reasonCode: 'KEY_AMBIGUOUS' };
        }
        if (allTenants.size === 1) {
            const version = v1Tenants.size === 1 ? 'V1' : 'V2';
            return { ok: true, tenantId: [...allTenants][0], version };
        }
        if (v1Rows.length > 0 || v2Rows.length > 0) {
            return { ok: false, reasonCode: 'KEY_INVALID' };
        }
        return { ok: false, reasonCode: 'KEY_NOT_FOUND' };
    } catch (error) {
        return { ok: false, reasonCode: 'INFRA_ERROR' };
    }
}

module.exports = {
    resolveTenantIdFromApiKey,
    isValidTenantId,
    sha256
};