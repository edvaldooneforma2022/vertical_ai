'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isV2ApiKey, verifyCredentialAndTenantInDb } = require('../api-key-manager');

const SAFE_RESOURCE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DEFAULT_ALLOWED_CHECKOUT_ORIGINS = [
    'https://linkmagico.app.br',
    'https://www.linkmagico.app.br',
    'https://site.linkmagico.app.br',
    'https://demo.linkmagico.app.br'
];

const DEV_ALLOWED_CHECKOUT_ORIGINS = [
    'http://localhost:3000',
    'http://localhost:8080',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:8080',
    'http://localhost',
    'http://127.0.0.1'
];

function isLocalhostHostname(hostname) {
    if (typeof hostname !== 'string') return false;
    const norm = hostname.toLowerCase();
    return norm === 'localhost' || norm === '127.0.0.1' || norm === '[::1]' || norm === '::1';
}

function normalizeNonEmptyId(value) {
    if (value === undefined || value === null) return null;
    const trimmed = String(value).trim();
    return trimmed.length > 0 ? trimmed : null;
}

/**
 * Validate external resource identifiers against traversal, header injection,
 * control characters, and shared literals like "default".
 */
function isSafeResourceIdentifier(value) {
    if (typeof value !== 'string') return false;
    if (!value || value !== value.trim()) return false;
    if (!SAFE_RESOURCE_ID_RE.test(value)) return false;
    if (value.toLowerCase() === 'default') return false;
    return true;
}

/**
 * Resolve a target filename inside baseDir and enforce lexical, realpath,
 * and symlink containment guarantees across Windows and POSIX.
 */
function assertSafeContainedPath(baseDir, filename, { verifyExistingParent = false } = {}) {
    if (
        typeof filename !== 'string' ||
        !filename ||
        filename.includes('\0') ||
        /[\x00-\x1f\x7f]/.test(filename) ||
        filename.includes('..') ||
        filename.includes('/') ||
        filename.includes('\\')
    ) {
        throw new Error('Caminho inválido fora do diretório permitido');
    }

    const resolvedBase = path.resolve(baseDir);
    const resolvedTarget = path.resolve(resolvedBase, filename);
    const basePrefix = resolvedBase.endsWith(path.sep) ? resolvedBase : resolvedBase + path.sep;
    if (!resolvedTarget.startsWith(basePrefix)) {
        throw new Error('Caminho inválido fora do diretório permitido');
    }

    let baseExists = false;
    try {
        const baseLstat = fs.lstatSync(resolvedBase);
        baseExists = true;
        if (baseLstat.isSymbolicLink() || !baseLstat.isDirectory()) {
            throw new Error('Diretório base inválido ou symlink não permitido');
        }
    } catch (err) {
        if (err && err.code !== 'ENOENT') {
            throw err;
        }
        if (verifyExistingParent) {
            throw new Error('Diretório base inexistente para contenção de caminho');
        }
    }

    if (baseExists) {
        const realBase = fs.realpathSync(resolvedBase);
        const realBasePrefix = realBase.endsWith(path.sep) ? realBase : realBase + path.sep;

        const parentDir = path.dirname(resolvedTarget);
        const parentLstat = fs.lstatSync(parentDir);
        if (parentLstat.isSymbolicLink() || !parentLstat.isDirectory()) {
            throw new Error('Diretório pai inválido ou symlink não permitido');
        }
        const realParent = fs.realpathSync(parentDir);
        if (realParent !== realBase && !realParent.startsWith(realBasePrefix)) {
            throw new Error('Caminho inválido fora do diretório real permitido');
        }

        try {
            const targetLstat = fs.lstatSync(resolvedTarget);
            if (targetLstat.isSymbolicLink()) {
                throw new Error('Symlink não permitido no caminho de arquivo');
            }
            if (targetLstat.isDirectory() || !targetLstat.isFile()) {
                throw new Error('Alvo inválido: esperado arquivo regular');
            }
            const realTarget = fs.realpathSync(resolvedTarget);
            if (!realTarget.startsWith(realBasePrefix)) {
                throw new Error('Destino real do arquivo escapa do diretório permitido');
            }
        } catch (err) {
            if (err && err.code !== 'ENOENT') {
                throw err;
            }
        }
    }

    return resolvedTarget;
}

/**
 * Produce a safe identifier segment for Content-Disposition filenames.
 */
function sanitizeContentDispositionSegment(value, fallback = 'export') {
    if (typeof value !== 'string' || !value.trim()) return fallback;
    const sanitized = value.trim().replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
    return sanitized || fallback;
}

/**
 * Canonical active-status policies per database table (all schemas define defaults,
 * missing/null status must fail closed rather than silently authorizing).
 */
const RESOURCE_STATUS_POLICY = Object.freeze({
    tenants: Object.freeze({ mode: 'status', activeValue: 'active', allowMissing: false }),
    api_keys: Object.freeze({ mode: 'boolean_active', allowMissing: false }),
    api_keys_v2: Object.freeze({ mode: 'status', activeValue: 'active', allowMissing: false }),
    short_urls: Object.freeze({ mode: 'status', activeValue: 'active', allowMissing: false }),
    chatbots: Object.freeze({ mode: 'status', activeValue: 'active', allowMissing: false }),
    tenant_assistants: Object.freeze({ mode: 'status', activeValue: 'active', allowMissing: false })
});

/**
 * Extract authenticated tenant identity exclusively from server-verified request state.
 * Flags conflicting credentials/UUIDs between req.cliente and req.session.
 */
function extractAuthenticatedIdentity(req) {
    const clienteApiKey = (typeof req?.cliente?.apiKey === 'string' && req.cliente.apiKey.trim())
        ? req.cliente.apiKey.trim()
        : null;
    const sessionApiKey = (typeof req?.session?.validatedApiKey === 'string' && req.session.validatedApiKey.trim())
        ? req.session.validatedApiKey.trim()
        : null;

    const clienteTenantId = (req?.cliente?.id !== undefined && req?.cliente?.id !== null && String(req.cliente.id).trim())
        ? String(req.cliente.id).trim()
        : null;
    const sessionTenantId = (req?.session?.tenantId !== undefined && req?.session?.tenantId !== null && String(req.session.tenantId).trim())
        ? String(req.session.tenantId).trim()
        : null;

    const inconsistentIdentity = Boolean(
        (clienteApiKey && sessionApiKey && clienteApiKey !== sessionApiKey) ||
        (clienteTenantId && sessionTenantId && clienteTenantId !== sessionTenantId)
    );

    const authenticatedApiKey = clienteApiKey || sessionApiKey || null;
    const authenticatedTenantId = clienteTenantId || sessionTenantId || null;

    return {
        authenticatedTenantId,
        authenticatedApiKey,
        inconsistentIdentity
    };
}

function isRecordActive(record, policyOrOptions = {}) {
    if (!record) return false;

    let policy;
    if (typeof policyOrOptions === 'string') {
        policy = RESOURCE_STATUS_POLICY[policyOrOptions];
        if (!policy) return false;
    } else if (policyOrOptions && policyOrOptions.booleanActiveField) {
        policy = RESOURCE_STATUS_POLICY.api_keys;
    } else if (policyOrOptions && policyOrOptions.resourceType) {
        policy = RESOURCE_STATUS_POLICY[policyOrOptions.resourceType];
        if (!policy) return false;
    } else {
        policy = { mode: 'status', activeValue: 'active', allowMissing: false };
    }

    if (policy.mode === 'boolean_active') {
        if (record.active === undefined || record.active === null) {
            return Boolean(policy.allowMissing);
        }
        return record.active === true || record.active === 1;
    }

    const rawStatus = record.status;
    if (rawStatus === undefined || rawStatus === null || String(rawStatus).trim() === '') {
        return Boolean(policy.allowMissing);
    }
    return String(rawStatus).trim().toLowerCase() === (policy.activeValue || 'active');
}

function recordBelongsToTenant(record, identity) {
    if (!record || !identity) return false;
    const { authenticatedTenantId, authenticatedApiKey } = identity;

    const recordTenantUuid = normalizeNonEmptyId(record.tenant_uuid);
    const recordTenantId = normalizeNonEmptyId(record.tenant_id);

    // If both tenant_uuid and tenant_id are populated and disagree, fail closed immediately.
    if (recordTenantUuid && recordTenantId && recordTenantUuid !== recordTenantId) {
        return false;
    }

    const canonicalRecordTenantId = recordTenantUuid || recordTenantId;
    if (canonicalRecordTenantId) {
        if (!authenticatedTenantId) return false;
        return canonicalRecordTenantId === authenticatedTenantId;
    }

    const recordApiKeyRaw = typeof record.api_key === 'string' && record.api_key.length > 0
        ? record.api_key
        : (typeof record.key_value === 'string' && record.key_value.length > 0 ? record.key_value : null);

    return Boolean(authenticatedApiKey && recordApiKeyRaw && recordApiKeyRaw === authenticatedApiKey);
}

function normalizeSqlForDirectQuery(sql) {
    const cleanSql = String(sql || '').trim().replace(/;+\s*$/, '');
    if (/\$\d+/.test(cleanSql) || !cleanSql.includes('?')) {
        return cleanSql;
    }
    let idx = 1;
    return cleanSql.replace(/\?/g, () => `$${idx++}`);
}

async function doesRecordBelongToVerifiedCaller(record, effectiveIdentity, dbAdapter) {
    if (!record || !effectiveIdentity) return false;
    if (recordBelongsToTenant(record, effectiveIdentity)) {
        return true;
    }

    const recordTenantUuid = normalizeNonEmptyId(record.tenant_uuid);
    const recordTenantId = normalizeNonEmptyId(record.tenant_id);
    // If record declares any canonical tenant_uuid/tenant_id and disagreed, fail closed (no key fallback).
    if (recordTenantUuid || recordTenantId) {
        return false;
    }

    const recordApiKeyRaw = typeof record.api_key === 'string' && record.api_key.length > 0
        ? record.api_key
        : (typeof record.key_value === 'string' && record.key_value.length > 0 ? record.key_value : null);

    if (!recordApiKeyRaw || !effectiveIdentity.authenticatedTenantId || !dbAdapter) {
        return false;
    }

    const recordKeyCred = await verifyCredentialAndTenantInDb(dbAdapter, recordApiKeyRaw, { updateLastUsed: false });
    return Boolean(
        recordKeyCred &&
        recordKeyCred.valid &&
        normalizeNonEmptyId(recordKeyCred.tenantId) === effectiveIdentity.authenticatedTenantId
    );
}

/**
 * Wrap DatabaseHelpers / MockDB in a strict fail-closed query interface.
 * Compatible with DatabaseHelpers (.get/.all), db (.query), and pg Pool (.query).
 * Throws on DB errors instead of swallowing failures.
 */
function createStrictDbQueryAdapter(DatabaseHelpers) {
    const hasQuery = Boolean(DatabaseHelpers && typeof DatabaseHelpers.query === 'function');
    const hasGet = Boolean(DatabaseHelpers && typeof DatabaseHelpers.get === 'function');
    const hasAll = Boolean(DatabaseHelpers && typeof DatabaseHelpers.all === 'function');

    if (!hasQuery && !hasGet) {
        return null;
    }

    return {
        async query(sql, params = []) {
            const cleanSql = String(sql || '').trim().replace(/;+\s*$/, '');
            if (hasQuery) {
                const pgSql = normalizeSqlForDirectQuery(cleanSql);
                const res = await DatabaseHelpers.query(pgSql, params);
                return { rows: Array.isArray(res) ? res : (res && Array.isArray(res.rows) ? res.rows : []) };
            }

            if (hasAll && !/\bLIMIT\b/i.test(cleanSql)) {
                const rows = await DatabaseHelpers.all(cleanSql, params);
                if (Array.isArray(rows) && rows.length > 0) {
                    return { rows };
                }
                // DatabaseHelpers.all() catches errors and returns []; probe via .get() to surface DB errors fail-closed.
                const probeSql = `${cleanSql} LIMIT 1`;
                const probeRow = await DatabaseHelpers.get(probeSql, params);
                return { rows: Array.isArray(probeRow) ? probeRow : (probeRow ? [probeRow] : []) };
            }

            const row = await DatabaseHelpers.get(cleanSql, params);
            return { rows: Array.isArray(row) ? row : (row ? [row] : []) };
        }
    };
}

function mapCredentialFailure(credRes, isSelfIdentity) {
    const code = credRes && credRes.reasonCode;
    if (code === 'TENANT_SUSPENDED') {
        return {
            authorized: false,
            status: 403,
            error: 'Tenant suspenso ou inativo'
        };
    }
    if (code === 'KEY_REVOKED' || code === 'KEY_EXPIRED') {
        return {
            authorized: false,
            status: 401,
            error: 'Credencial inativa, revogada ou expirada'
        };
    }
    if (code === 'TENANT_NOT_FOUND') {
        return {
            authorized: false,
            status: 404,
            error: 'Tenant não encontrado ou inativo'
        };
    }
    if (isSelfIdentity && code === 'KEY_NOT_FOUND') {
        return {
            authorized: false,
            status: 401,
            error: 'Credencial não encontrada ou não autorizada'
        };
    }
    return {
        authorized: false,
        status: 404,
        error: 'Recurso não encontrado ou acesso não autorizado'
    };
}

/**
 * Resolve and authorize candidateId against canonical tenant ownership in DB.
 * Does not classify unknown keys as foreign solely by prefix; verifies V1 (api_keys),
 * V2 (api_keys_v2), tenants, and resource tables strictly in the database.
 */
async function resolveCanonicalChatbotOwnership({
    req,
    candidateId,
    DatabaseHelpers,
    allowResourceIds = true
} = {}) {
    const identity = extractAuthenticatedIdentity(req);
    const { authenticatedTenantId, authenticatedApiKey, inconsistentIdentity } = identity;

    if (!authenticatedApiKey && !authenticatedTenantId) {
        return {
            authorized: false,
            status: 401,
            error: 'Autenticação obrigatória para acessar este recurso'
        };
    }

    if (inconsistentIdentity) {
        return {
            authorized: false,
            status: 401,
            error: 'Identidade autenticada inconsistente'
        };
    }

    if (!isSafeResourceIdentifier(candidateId)) {
        return {
            authorized: false,
            status: 400,
            error: 'Identificador de recurso inválido'
        };
    }

    const dbAdapter = createStrictDbQueryAdapter(DatabaseHelpers);
    const hasGetShortUrl = Boolean(DatabaseHelpers && typeof DatabaseHelpers.getShortUrl === 'function');
    const hasGetAssistantById = Boolean(DatabaseHelpers && typeof DatabaseHelpers.getAssistantById === 'function');

    const isSelfCandidate =
        Boolean(authenticatedApiKey && candidateId === authenticatedApiKey) ||
        Boolean(authenticatedTenantId && candidateId === authenticatedTenantId);

    // Proving self-identity or non-self credential ownership always requires direct DB verification.
    if (isSelfCandidate && !dbAdapter) {
        return {
            authorized: false,
            status: 503,
            error: 'Serviço de validação de identidade indisponível'
        };
    }

    if (!dbAdapter && (!allowResourceIds || !hasGetShortUrl)) {
        return {
            authorized: false,
            status: 503,
            error: 'Serviço de validação de propriedade indisponível'
        };
    }

    try {
        // 0) Canonical caller verification in DB (never trust req identity fields alone,
        // and resolve canonical tenant UUID when session/cliente holds only validatedApiKey/apiKey)
        let effectiveIdentity = {
            authenticatedTenantId,
            authenticatedApiKey
        };
        let verifiedCallerCred = null;
        let verifiedCallerTenant = null;

        if (dbAdapter) {
            if (authenticatedApiKey) {
                verifiedCallerCred = await verifyCredentialAndTenantInDb(dbAdapter, authenticatedApiKey, { updateLastUsed: false });
                if (!verifiedCallerCred.valid) {
                    return mapCredentialFailure(verifiedCallerCred, true);
                }

                const dbCallerTenantId = normalizeNonEmptyId(verifiedCallerCred.tenantId);
                if (!dbCallerTenantId) {
                    return {
                        authorized: false,
                        status: 401,
                        error: 'Credencial sem vínculo válido com tenant'
                    };
                }

                if (authenticatedTenantId && authenticatedTenantId !== dbCallerTenantId) {
                    return {
                        authorized: false,
                        status: 401,
                        error: 'Identidade autenticada inconsistente entre tenant e credencial'
                    };
                }

                effectiveIdentity = {
                    authenticatedTenantId: dbCallerTenantId,
                    authenticatedApiKey
                };
            } else if (authenticatedTenantId) {
                if (!UUID_RE.test(authenticatedTenantId)) {
                    return {
                        authorized: false,
                        status: 401,
                        error: 'Identidade de tenant inválida ou incompleta'
                    };
                }
                const callerTenantRes = await dbAdapter.query(
                    'SELECT id, status FROM tenants WHERE id = ? LIMIT 1',
                    [authenticatedTenantId]
                );
                verifiedCallerTenant = callerTenantRes.rows[0] || null;
                if (!verifiedCallerTenant) {
                    return {
                        authorized: false,
                        status: candidateId === authenticatedTenantId ? 404 : 401,
                        error: 'Tenant não encontrado ou inativo'
                    };
                }
                if (!isRecordActive(verifiedCallerTenant, 'tenants')) {
                    return {
                        authorized: false,
                        status: 403,
                        error: 'Tenant suspenso ou inativo'
                    };
                }
                effectiveIdentity = {
                    authenticatedTenantId: String(verifiedCallerTenant.id).trim(),
                    authenticatedApiKey: null
                };
            }
        } else if (authenticatedTenantId && !UUID_RE.test(authenticatedTenantId)) {
            return {
                authorized: false,
                status: 401,
                error: 'Identidade de tenant inválida ou incompleta'
            };
        }

        const effectiveTenantId = effectiveIdentity.authenticatedTenantId;

        // 0b) Self-identity resolution (API Key or verified Tenant UUID)
        if (authenticatedApiKey && candidateId === authenticatedApiKey && verifiedCallerCred) {
            return {
                authorized: true,
                status: 200,
                scopeType: verifiedCallerCred.isV2 ? 'tenant_api_key_v2' : 'tenant_api_key',
                chatbotId: candidateId,
                ownerTenantId: effectiveTenantId,
                ownerApiKey: null,
                isV2Key: Boolean(verifiedCallerCred.isV2),
                record: verifiedCallerCred
            };
        }

        if (effectiveTenantId && candidateId === effectiveTenantId) {
            if (!UUID_RE.test(candidateId)) {
                return {
                    authorized: false,
                    status: 404,
                    error: 'Tenant não encontrado ou inativo'
                };
            }
            let selfTenantRecord = verifiedCallerTenant;
            if (!selfTenantRecord) {
                const tenantRowRes = await dbAdapter.query(
                    'SELECT id, status FROM tenants WHERE id = ? LIMIT 1',
                    [candidateId]
                );
                selfTenantRecord = tenantRowRes.rows[0] || null;
            }
            if (!selfTenantRecord) {
                return {
                    authorized: false,
                    status: 404,
                    error: 'Tenant não encontrado ou inativo'
                };
            }
            if (!isRecordActive(selfTenantRecord, 'tenants')) {
                return {
                    authorized: false,
                    status: 403,
                    error: 'Tenant suspenso ou inativo'
                };
            }
            return {
                authorized: true,
                status: 200,
                scopeType: 'tenant_uuid',
                chatbotId: candidateId,
                ownerTenantId: String(selfTenantRecord.id).trim(),
                ownerApiKey: effectiveIdentity.authenticatedApiKey,
                record: selfTenantRecord
            };
        }

        // 1) Resource lookups (short_urls -> chatbots -> tenant_assistants)
        if (allowResourceIds) {
            let shortRecord = null;
            if (dbAdapter) {
                const shortRes = await dbAdapter.query(
                    'SELECT * FROM short_urls WHERE short_code = ? LIMIT 1',
                    [candidateId]
                );
                shortRecord = shortRes.rows[0] || null;
            } else if (hasGetShortUrl) {
                shortRecord = await DatabaseHelpers.getShortUrl(candidateId);
            }

            if (shortRecord) {
                if (!(await doesRecordBelongToVerifiedCaller(shortRecord, effectiveIdentity, dbAdapter))) {
                    return {
                        authorized: false,
                        status: 403,
                        error: 'Acesso negado a recurso de outro tenant'
                    };
                }
                if (!isRecordActive(shortRecord, 'short_urls')) {
                    return {
                        authorized: false,
                        status: 404,
                        error: 'Recurso não encontrado ou inativo'
                    };
                }
                const shortUuid = normalizeNonEmptyId(shortRecord.tenant_uuid) || normalizeNonEmptyId(shortRecord.tenant_id);
                return {
                    authorized: true,
                    status: 200,
                    scopeType: 'short_url',
                    chatbotId: candidateId,
                    ownerTenantId: shortUuid || effectiveTenantId,
                    ownerApiKey: shortRecord.api_key || effectiveIdentity.authenticatedApiKey,
                    record: shortRecord
                };
            }

            if (dbAdapter) {
                const cbRes = await dbAdapter.query(
                    'SELECT * FROM chatbots WHERE id = ? LIMIT 1',
                    [candidateId]
                );
                const chatbotRecord = cbRes.rows[0] || null;
                if (chatbotRecord) {
                    if (!(await doesRecordBelongToVerifiedCaller(chatbotRecord, effectiveIdentity, dbAdapter))) {
                        return {
                            authorized: false,
                            status: 403,
                            error: 'Acesso negado a recurso de outro tenant'
                        };
                    }
                    if (!isRecordActive(chatbotRecord, 'chatbots')) {
                        return {
                            authorized: false,
                            status: 404,
                            error: 'Recurso não encontrado ou inativo'
                        };
                    }
                    const cbUuid = normalizeNonEmptyId(chatbotRecord.tenant_uuid) || normalizeNonEmptyId(chatbotRecord.tenant_id);
                    return {
                        authorized: true,
                        status: 200,
                        scopeType: 'chatbot',
                        chatbotId: candidateId,
                        ownerTenantId: cbUuid || effectiveTenantId,
                        ownerApiKey: chatbotRecord.api_key || effectiveIdentity.authenticatedApiKey,
                        record: chatbotRecord
                    };
                }

                const asstRes = await dbAdapter.query(
                    'SELECT * FROM tenant_assistants WHERE id = ? LIMIT 1',
                    [candidateId]
                );
                const assistantRecord = asstRes.rows[0] || null;
                if (assistantRecord) {
                    if (!(await doesRecordBelongToVerifiedCaller(assistantRecord, effectiveIdentity, dbAdapter))) {
                        return {
                            authorized: false,
                            status: 403,
                            error: 'Acesso negado a recurso de outro tenant'
                        };
                    }
                    if (!isRecordActive(assistantRecord, 'tenant_assistants')) {
                        return {
                            authorized: false,
                            status: 404,
                            error: 'Recurso não encontrado ou inativo'
                        };
                    }
                    const asstUuid = normalizeNonEmptyId(assistantRecord.tenant_uuid) || normalizeNonEmptyId(assistantRecord.tenant_id);
                    return {
                        authorized: true,
                        status: 200,
                        scopeType: 'tenant_assistant',
                        chatbotId: candidateId,
                        ownerTenantId: asstUuid || effectiveTenantId,
                        ownerApiKey: assistantRecord.api_key || effectiveIdentity.authenticatedApiKey,
                        record: assistantRecord
                    };
                }
            } else if (hasGetAssistantById && effectiveIdentity.authenticatedApiKey) {
                const assistantRecord = await DatabaseHelpers.getAssistantById(effectiveIdentity.authenticatedApiKey, candidateId);
                if (assistantRecord) {
                    if (!isRecordActive(assistantRecord, 'tenant_assistants')) {
                        return {
                            authorized: false,
                            status: 404,
                            error: 'Recurso não encontrado ou inativo'
                        };
                    }
                    return {
                        authorized: true,
                        status: 200,
                        scopeType: 'tenant_assistant',
                        chatbotId: candidateId,
                        ownerTenantId: effectiveTenantId,
                        ownerApiKey: effectiveIdentity.authenticatedApiKey,
                        record: assistantRecord
                    };
                }
            }
        }

        // 2) Tenant credential (V1 or V2) / UUID lookups in DB (no prefix-only 403 classification)
        if (dbAdapter) {
            const credCheck = await verifyCredentialAndTenantInDb(dbAdapter, candidateId, { updateLastUsed: false });
            if (credCheck.reasonCode !== 'KEY_NOT_FOUND') {
                if (!credCheck.tenantId || !recordBelongsToTenant({ tenant_id: credCheck.tenantId }, effectiveIdentity)) {
                    return {
                        authorized: false,
                        status: 403,
                        error: 'Acesso negado a recurso de outro tenant'
                    };
                }
                if (!credCheck.valid) {
                    return mapCredentialFailure(credCheck, false);
                }
                return {
                    authorized: true,
                    status: 200,
                    scopeType: credCheck.isV2 ? 'tenant_api_key_v2' : 'tenant_api_key',
                    chatbotId: candidateId,
                    ownerTenantId: String(credCheck.tenantId).trim(),
                    ownerApiKey: null,
                    isV2Key: Boolean(credCheck.isV2),
                    record: credCheck
                };
            }

            if (UUID_RE.test(candidateId)) {
                const tenantRowRes = await dbAdapter.query(
                    'SELECT id, status FROM tenants WHERE id = ? LIMIT 1',
                    [candidateId]
                );
                const tenantRecord = tenantRowRes.rows[0] || null;
                if (tenantRecord) {
                    const recordTenantId = String(tenantRecord.id || '').trim();
                    if (!effectiveTenantId || recordTenantId !== effectiveTenantId) {
                        return {
                            authorized: false,
                            status: 403,
                            error: 'Acesso negado a recurso de outro tenant'
                        };
                    }
                    if (!isRecordActive(tenantRecord, 'tenants')) {
                        return {
                            authorized: false,
                            status: 403,
                            error: 'Tenant suspenso ou inativo'
                        };
                    }
                    return {
                        authorized: true,
                        status: 200,
                        scopeType: 'tenant_uuid',
                        chatbotId: candidateId,
                        ownerTenantId: recordTenantId,
                        ownerApiKey: effectiveIdentity.authenticatedApiKey,
                        record: tenantRecord
                    };
                }
            }
        }

        return {
            authorized: false,
            status: 404,
            error: 'Recurso não encontrado ou acesso não autorizado'
        };
    } catch (dbErr) {
        console.error('❌ [CANONICAL-OWNERSHIP] Erro ao consultar propriedade no banco:', dbErr?.message || dbErr);
        return {
            authorized: false,
            status: 503,
            error: 'Erro ao validar propriedade do recurso. Tente novamente.'
        };
    }
}

/**
 * Express middleware enforcing canonical tenant ownership before route execution.
 * Protects dependency resolution and handler execution against unexpected exceptions.
 */
function createCanonicalChatbotOwnershipMiddleware({
    getDatabaseHelpers,
    paramName = 'chatbotId',
    fromBody = false,
    allowResourceIds = true
} = {}) {
    return async (req, res, next) => {
        try {
            const dbHelpers = typeof getDatabaseHelpers === 'function' ? getDatabaseHelpers() : getDatabaseHelpers;
            const candidateId = fromBody ? req.body?.[paramName] : req.params?.[paramName];
            const result = await resolveCanonicalChatbotOwnership({
                req,
                candidateId,
                DatabaseHelpers: dbHelpers,
                allowResourceIds
            });

            if (!result || !result.authorized) {
                return res.status(result?.status || 503).json({
                    success: false,
                    error: result?.error || 'Falha na validação de propriedade do recurso'
                });
            }

            req.authorizedChatbotScope = result;
            return next();
        } catch (err) {
            console.error('❌ [CANONICAL-OWNERSHIP-MW] Erro inesperado ao validar propriedade:', err?.message || err);
            return res.status(503).json({
                success: false,
                error: 'Serviço de validação de propriedade indisponível'
            });
        }
    };
}

/**
 * Resolve uma V1 API Key ativa, legítima e vinculada ao tenant canônico para BillingManager.
 * A credencial é aceita apenas se:
 * - não for UUID nem prefixo V2;
 * - estiver ativa;
 * - pertencer ao tenant informado;
 * - tiver key_hash = SHA-256(key_value) (prova que o valor é a credencial real, não UUID/fallback).
 * Nunca retorna UUID do tenant como se fosse API Key.
 */
function sha256Hex(value) {
    return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function isSha256Hex(value) {
    return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
}

function safeHexEquals(left, right) {
    if (!isSha256Hex(left) || !isSha256Hex(right)) return false;
    const a = Buffer.from(left.toLowerCase(), 'hex');
    const b = Buffer.from(right.toLowerCase(), 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function isValidV1BillingKeyRow(row, ownerTenantId) {
    if (!row || !row.key_value) return false;
    const key = String(row.key_value);
    if (UUID_RE.test(key) || isV2ApiKey(key)) return false;
    if (!isSha256Hex(row.key_hash)) return false;
    if (!safeHexEquals(sha256Hex(key), row.key_hash)) return false;
    if (!isRecordActive(row, { booleanActiveField: true })) return false;
    return normalizeNonEmptyId(row.tenant_id) === ownerTenantId;
}

async function resolveBillingApiKeyForOwner(scope, DatabaseHelpers) {
    const ownerTenantId = normalizeNonEmptyId(scope?.ownerTenantId);
    const dbAdapter = createStrictDbQueryAdapter(DatabaseHelpers);

    if (!dbAdapter) {
        return {
            ok: false,
            status: 503,
            error: 'Serviço de banco de dados indisponível para resolver credencial de faturamento'
        };
    }

    if (!ownerTenantId || !UUID_RE.test(ownerTenantId)) {
        return {
            ok: false,
            status: 422,
            error: 'Tenant canônico inválido para resolução de credencial de faturamento'
        };
    }

    try {
        // 1) Candidato V1 fornecido no escopo: validar por hash e tenant, nunca por plaintext.
        const candidateV1 = normalizeNonEmptyId(scope?.ownerApiKey);
        if (candidateV1 && !UUID_RE.test(candidateV1) && !isV2ApiKey(candidateV1)) {
            const candidateHash = sha256Hex(candidateV1);
            const checkRes = await dbAdapter.query(
                'SELECT id, tenant_id, key_value, key_hash, active FROM api_keys WHERE tenant_id = ? AND key_hash = ? LIMIT 1',
                [ownerTenantId, candidateHash]
            );
            const row = checkRes.rows[0] || null;
            if (
                row &&
                isValidV1BillingKeyRow(row, ownerTenantId) &&
                normalizeNonEmptyId(row.key_value) === candidateV1
            ) {
                return { ok: true, apiKey: row.key_value };
            }
        }

        // 2) Buscar V1 ativa cujo hash corresponde ao valor armazenado.
        const tenantKeysRes = await dbAdapter.query(
            'SELECT id, tenant_id, key_value, key_hash, active FROM api_keys WHERE tenant_id = ?',
            [ownerTenantId]
        );
        const rows = Array.isArray(tenantKeysRes.rows) ? tenantKeysRes.rows : [];
        const activeRow = rows.find((r) => isValidV1BillingKeyRow(r, ownerTenantId));

        if (activeRow) {
            return { ok: true, apiKey: activeRow.key_value };
        }

        return {
            ok: false,
            status: 422,
            error: 'Nenhuma API Key V1 ativa e válida vinculada ao tenant para faturamento'
        };
    } catch (err) {
        console.error('❌ [BILLING-OWNER] Erro ao resolver api_key ativa do tenant:', err?.message || err);
        return {
            ok: false,
            status: 503,
            error: 'Erro ao consultar credencial de faturamento no banco de dados'
        };
    }
}

/**
 * Validate Stripe checkout redirect URLs against explicit allowlisted product origins.
 * Localhost and 127.0.0.1 are permitted strictly outside production.
 */
function validateCheckoutReturnUrl(rawUrl, { nodeEnv = process.env.NODE_ENV, env = process.env } = {}) {
    if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 2048) {
        return { valid: false, error: 'URL de retorno inválida' };
    }

    let parsed;
    try {
        parsed = new URL(rawUrl.trim());
    } catch (_) {
        return { valid: false, error: 'URL de retorno malformada' };
    }

    if (parsed.username || parsed.password || !parsed.hostname) {
        return { valid: false, error: 'URL de retorno não permitida' };
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { valid: false, error: 'Esquema de URL não permitido para checkout' };
    }

    const isProd = nodeEnv === 'production';
    if (isProd && isLocalhostHostname(parsed.hostname)) {
        return { valid: false, error: 'Origem localhost/127.0.0.1 não permitida em produção' };
    }

    const allowedOrigins = new Set(DEFAULT_ALLOWED_CHECKOUT_ORIGINS);
    if (!isProd) {
        for (const devOrigin of DEV_ALLOWED_CHECKOUT_ORIGINS) {
            allowedOrigins.add(devOrigin);
        }
    }
    for (const key of ['APP_URL', 'RENDER_EXTERNAL_URL', 'PLATFORM_URL', 'FRONTEND_URL']) {
        const val = env && env[key];
        if (typeof val === 'string' && val.trim()) {
            try {
                const envParsed = new URL(val.trim());
                if ((envParsed.protocol === 'https:' || envParsed.protocol === 'http:') &&
                    !(isProd && isLocalhostHostname(envParsed.hostname))) {
                    allowedOrigins.add(envParsed.origin);
                }
            } catch (_) {}
        }
    }

    if (allowedOrigins.has(parsed.origin)) {
        return { valid: true, url: parsed.toString() };
    }

    return { valid: false, error: 'Origem de URL de retorno não autorizada para checkout' };
}

module.exports = {
    SAFE_RESOURCE_ID_RE,
    UUID_RE,
    RESOURCE_STATUS_POLICY,
    DEFAULT_ALLOWED_CHECKOUT_ORIGINS,
    DEV_ALLOWED_CHECKOUT_ORIGINS,
    isSafeResourceIdentifier,
    assertSafeContainedPath,
    sanitizeContentDispositionSegment,
    extractAuthenticatedIdentity,
    isRecordActive,
    recordBelongsToTenant,
    createStrictDbQueryAdapter,
    mapCredentialFailure,
    resolveCanonicalChatbotOwnership,
    createCanonicalChatbotOwnershipMiddleware,
    resolveBillingApiKeyForOwner,
    validateCheckoutReturnUrl
};
