/**
 * 📅 SCHEDULING MANAGER - Link Mágico V8.0
 * Gerenciamento de disponibilidade e agendamentos com calendário real
 * 100% desacoplado do core de chat/IA — módulo aditivo
 * 
 * SAFE PATCH - SCHED-004
 */

const crypto = require('crypto');
const { db, USE_POSTGRES, DatabaseHelpers } = require('./database');
const { resolveTenantIdFromApiKey } = require('./lib/tenants/api-key-tenant');
const { computeSlotKey } = require('./lib/scheduling/slot-key');

// UUID canônico de tenant (tenants.id)
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidTenantId(val) {
    return typeof val === 'string' && UUID_REGEX.test(val.trim());
}

function generateId() {
    return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
}

function ph(n) {
    return USE_POSTGRES ? `$${n}` : '?';
}

// Dias da semana em português
const DAY_NAMES = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

class SchedulingManager {
    constructor() {
        this.cache = new Map(); // Cache de disponibilidade por tenant
    }

    /**
     * Resolver tenant_id canônico (UUID) a partir de apiKey (hash SHA-256)
     * FAIL-CLOSED: retorna null quando não há resolução válida.
     * NUNCA retorna a própria apiKey como identidade de tenant.
     * @param {string} apiKey
     * @returns {Promise<string|null>} UUID canônico ou null
     */
    async _resolveTenantId(apiKey) {
        const identity = await resolveTenantIdFromApiKey(db, USE_POSTGRES, apiKey);
        return identity.ok && isValidTenantId(identity.tenantId) ? identity.tenantId : null;
    }

    /**
     * Gerar hash público para API de calendário (não expõe apiKey real)
     */
    generatePublicHash(apiKey) {
        return crypto.createHash('sha256').update(`calendar_${apiKey}`).digest('hex').substring(0, 16);
    }

    /**
     * Resolver apiKey a partir de hash público
     * Busca em api_keys a key cujo calendar hash corresponda
     */
    async resolveApiKeyFromHash(publicHash) {
        try {
            // Buscar todas as api_keys ativas e verificar hash
            const q = USE_POSTGRES
                ? `SELECT key_value FROM api_keys WHERE active = true`
                : `SELECT key_value FROM api_keys WHERE active = 1`;
            const result = await db.query(q, []);
            const rows = result.rows || result;
            
            for (const row of rows) {
                const hash = this.generatePublicHash(row.key_value);
                if (hash === publicHash) {
                    return row.key_value;
                }
            }
            return null;
        } catch (e) {
            console.warn('⚠️ [Scheduling] Erro ao resolver hash público:', e.message);
            return null;
        }
    }

    // ============================================================
    // DISPONIBILIDADE (configuração pelo tenant)
    // ============================================================

    /**
     * Obter disponibilidade do tenant
     */
    async getAvailability(tenantId) {
        try {
            const cached = this.cache.get(`avail_${tenantId}`);
            if (cached && cached.expiresAt > Date.now()) {
                return cached.data;
            }

            const q = `SELECT * FROM tenant_availability 
                        WHERE tenant_id = ${ph(1)} AND active = ${USE_POSTGRES ? 'true' : '1'} 
                        ORDER BY day_of_week ASC, start_time ASC`;
            const result = await db.query(q, [tenantId]);
            const rows = result.rows || result;

            const availability = rows.map(r => ({
                id: r.id,
                dayOfWeek: r.day_of_week,
                dayName: DAY_NAMES[r.day_of_week] || 'N/A',
                startTime: r.start_time,
                endTime: r.end_time,
                slotDuration: r.slot_duration_minutes || 60
            }));

            this.cache.set(`avail_${tenantId}`, {
                data: availability,
                expiresAt: Date.now() + 60000 // 1 min cache
            });

            return availability;
        } catch (error) {
            console.error('❌ [Scheduling] Erro ao obter disponibilidade:', error.message);
            return [];
        }
    }

    /**
     * Salvar disponibilidade do tenant (substituição completa)
     * @param {string} tenantId
     * @param {Array} slots - [{ dayOfWeek, startTime, endTime, slotDuration }]
     */
    async saveAvailability(tenantId, slots) {
        try {
            // Deletar disponibilidade anterior
            await db.query(`DELETE FROM tenant_availability WHERE tenant_id = ${ph(1)}`, [tenantId]);

            // Inserir novos slots
            for (const slot of slots) {
                const id = generateId();
                const q = `INSERT INTO tenant_availability 
                    (id, tenant_id, day_of_week, start_time, end_time, slot_duration_minutes) 
                    VALUES (${ph(1)}, ${ph(2)}, ${ph(3)}, ${ph(4)}, ${ph(5)}, ${ph(6)})`;
                await db.query(q, [
                    id, tenantId,
                    slot.dayOfWeek,
                    slot.startTime,
                    slot.endTime,
                    slot.slotDuration || 60
                ]);
            }

            // Invalidar cache
            this.cache.delete(`avail_${tenantId}`);

            console.log(`📅 [Scheduling] Disponibilidade salva para tenant: ${slots.length} slots`);
            return { success: true, slotsCount: slots.length };
        } catch (error) {
            console.error('❌ [Scheduling] Erro ao salvar disponibilidade:', error.message);
            throw error;
        }
    }

    // ============================================================
    // DATAS BLOQUEADAS
    // ============================================================

    async getBlockedDates(tenantId) {
        try {
            const q = `SELECT * FROM tenant_blocked_dates 
                        WHERE tenant_id = ${ph(1)} 
                        ORDER BY blocked_date ASC`;
            const result = await db.query(q, [tenantId]);
            return (result.rows || result).map(r => ({
                id: r.id,
                date: r.blocked_date,
                reason: r.reason || ''
            }));
        } catch (error) {
            console.error('❌ [Scheduling] Erro ao obter datas bloqueadas:', error.message);
            return [];
        }
    }

    async addBlockedDate(tenantId, date, reason) {
        try {
            const id = generateId();
            const q = `INSERT INTO tenant_blocked_dates (id, tenant_id, blocked_date, reason) 
                        VALUES (${ph(1)}, ${ph(2)}, ${ph(3)}, ${ph(4)})`;
            await db.query(q, [id, tenantId, date, reason || '']);
            this.cache.delete(`avail_${tenantId}`);
            return { id, date, reason };
        } catch (error) {
            console.error('❌ [Scheduling] Erro ao bloquear data:', error.message);
            throw error;
        }
    }

    async removeBlockedDate(tenantId, blockedDateId) {
        try {
            await db.query(
                `DELETE FROM tenant_blocked_dates WHERE id = ${ph(1)} AND tenant_id = ${ph(2)}`,
                [blockedDateId, tenantId]
            );
            return { deleted: true };
        } catch (error) {
            console.error('❌ [Scheduling] Erro ao remover data bloqueada:', error.message);
            throw error;
        }
    }

    // ============================================================
    // CALENDÁRIO PÚBLICO (para clientes finais)
    // ============================================================

    /**
     * Resolve o tenant (UUID) de uma apiKey: V1 por sha256 (api_keys.key_hash),
     * V2 por prefixo + bcrypt do key completo (api_keys_v2). Fail-closed.
     * @private
     */
    async _resolveApiKeyTenantId(apiKey) {
        const identity = await resolveTenantIdFromApiKey(db, USE_POSTGRES, apiKey);
        return identity.ok && isValidTenantId(identity.tenantId) ? identity.tenantId : null;
    }

    /**
     * Carrega os slots ocupados do tenant a partir de `tenant_appointments`.
     * Filtro canônico por tenant_uuid. Linhas legadas com tenant_uuid NULL são
     * atribuídas à credencial verificada do MESMO tenant (api_key) — o UUID
     * nunca é usado como api_key. Usa slot_key canônico quando disponível e
     * normaliza datetime legado. Propaga erro (fail-closed).
     * @private
     */
    async _loadBookedSlots(tenantId, apiKey) {
        let q, params;
        if (apiKey) {
            q = `SELECT slot_key, datetime FROM tenant_appointments
                 WHERE (tenant_uuid = ${ph(1)} OR (tenant_uuid IS NULL AND api_key = ${ph(2)}))
                 AND status != 'cancelado'`;
            params = [tenantId, apiKey];
        } else {
            q = `SELECT slot_key, datetime FROM tenant_appointments
                 WHERE tenant_uuid = ${ph(1)} AND status != 'cancelado'`;
            params = [tenantId];
        }
        const result = await db.query(q, params); // erro propaga
        const booked = new Set();
        for (const r of (result.rows || result)) {
            const key = r.slot_key || computeSlotKey(r.datetime);
            if (key) {
                booked.add(key);
                const [date, time] = key.split(' ');
                const dow = new Date(`${date}T00:00:00`).getDay();
                booked.add(`${DAY_NAMES[dow]} ${time}`);
            } else if (r.datetime) {
                booked.add(r.datetime);
            }
        }
        return booked;
    }

    /**
     * Gerar slots disponíveis para os próximos N dias (calendário público).
     * FAIL-CLOSED: tenantId obrigatório (UUID); apiKey, quando recebida, deve
     * corresponder ao tenant; falha na verificação de agendamentos PROPAGA erro
     * (não retorna disponibilidade como se confirmada/livre).
     * @param {string} tenantId UUID canônico (tenants.id)
     * @param {number} [daysAhead=14]
     * @param {string|null} [apiKey=null] credencial opcional (deve pertencer ao tenant)
     * @throws {Error} se tenantId inválido/ausente, apiKey inconsistente, ou erro de consulta
     */
    async getPublicSlots(tenantId, daysAhead = 14, apiKey = null) {
        // Fail-closed: tenantId é obrigatório e deve ser UUID canônico
        if (!isValidTenantId(tenantId)) {
            throw new Error('SCHEDULING_ERROR: tenantId ausente ou invalido (UUID esperado)');
        }

        // Credencial, quando recebida, deve corresponder ao tenant validado
        if (apiKey !== null && apiKey !== undefined && apiKey !== '') {
            const apiTenant = await this._resolveApiKeyTenantId(apiKey);
            if (!apiTenant || String(apiTenant) !== String(tenantId)) {
                throw new Error('SCHEDULING_ERROR: apiKey nao corresponde ao tenant informado');
            }
        }

        const availability = await this.getAvailability(tenantId);
        const blockedDates = await this.getBlockedDates(tenantId);
        const blockedSet = new Set(blockedDates.map(b => {
            const d = new Date(b.date);
            return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        }));

        // Sem disponibilidade configurada, usa os defaults mas continua filtrando
        // os slots ocupados do tenant (não retorna horários já reservados como livres).
        const effectiveAvailability = (availability && availability.length > 0)
            ? availability
            : this._getDefaultAvailability();

        // Fonte correta: tenant_appointments por tenant_uuid (canônico).
        // Falha de consulta PROPAGA (não retorna slots como livres).
        const bookedSlots = await this._loadBookedSlots(tenantId, apiKey);

        const slots = [];
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        for (let i = 1; i <= daysAhead; i++) {
            const date = new Date(today);
            date.setDate(today.getDate() + i);
            const dayOfWeek = date.getDay();
            const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

            if (blockedSet.has(dateStr)) continue;

            const daySlots = effectiveAvailability.filter(a => a.dayOfWeek === dayOfWeek);
            if (daySlots.length === 0) continue;

            const dayResult = {
                date: dateStr,
                dayName: DAY_NAMES[dayOfWeek],
                dayOfWeek,
                times: []
            };

            for (const slot of daySlots) {
                const times = this._generateTimeSlots(slot.startTime, slot.endTime, slot.slotDuration);
                for (const time of times) {
                    const datetimeStr = `${DAY_NAMES[dayOfWeek]} ${time}`;
                    const fullDatetime = `${dateStr} ${time}`;
                    if (!bookedSlots.has(datetimeStr) && !bookedSlots.has(fullDatetime)) {
                        dayResult.times.push(time);
                    }
                }
            }

            if (dayResult.times.length > 0) {
                slots.push(dayResult);
            }
        }

        return slots;
    }

    /**
     * Reserva canônica: valida tenant/apiKey, calcula slotKey e insere no banco.
     * A garantia contra concorrência é o índice único (tenant_uuid, slot_key)
     * no banco — não há dependência de uma pré-verificação JS.
     * @returns {Promise<Object>} linha do agendamento criado
     * @throws {Error} com code SLOT_CONFLICT quando o slot já está ocupado
     */
    async bookAppointment(tenantId, apiKey, appointmentData) {
        if (!isValidTenantId(tenantId)) {
            throw new Error('SCHEDULING_ERROR: tenantId ausente ou invalido (UUID esperado)');
        }
        const identity = await resolveTenantIdFromApiKey(db, USE_POSTGRES, apiKey);
        if (!identity.ok || String(identity.tenantId) !== String(tenantId)) {
            throw new Error('SCHEDULING_ERROR: apiKey nao corresponde ao tenant informado');
        }

        const slotKey = computeSlotKey(appointmentData && appointmentData.datetime);
        if (!slotKey) {
            throw new Error('SCHEDULING_ERROR: datetime invalido (esperado YYYY-MM-DD HH:mm)');
        }

        try {
            return await DatabaseHelpers.createAppointment({
                apiKey,
                tenantId,
                appointmentData: {
                    ...(appointmentData || {}),
                    tenantUuid: tenantId,
                    slotKey
                }
            });
        } catch (err) {
            if (err.code === 'SLOT_CONFLICT') {
                const error = new Error('SCHEDULING_ERROR: slot ja reservado');
                error.code = 'SLOT_CONFLICT';
                throw error;
            }
            throw err;
        }
    }

    /**
     * Alias semântico para reserva canônica (mesma garantia de concorrência).
     * @private
     */
    async addAppointment(tenantId, apiKey, appointmentData) {
        return this.bookAppointment(tenantId, apiKey, appointmentData);
    }

    /**
     * Gerar time slots entre start e end com duração específica
     * @private
     */
    _generateTimeSlots(startTime, endTime, durationMinutes) {
        const times = [];
        const [startH, startM] = startTime.split(':').map(Number);
        const [endH, endM] = endTime.split(':').map(Number);
        
        let currentMinutes = startH * 60 + startM;
        const endMinutes = endH * 60 + endM;

        while (currentMinutes + durationMinutes <= endMinutes) {
            const h = Math.floor(currentMinutes / 60);
            const m = currentMinutes % 60;
            times.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
            currentMinutes += durationMinutes;
        }

        return times;
    }

    /**
     * Configuração padrão de disponibilidade (seg–sex, 09:00–18:00, 60min).
     * @private
     */
    _getDefaultAvailability() {
        return [
            { dayOfWeek: 1, startTime: '09:00', endTime: '18:00', slotDuration: 60 },
            { dayOfWeek: 2, startTime: '09:00', endTime: '18:00', slotDuration: 60 },
            { dayOfWeek: 3, startTime: '09:00', endTime: '18:00', slotDuration: 60 },
            { dayOfWeek: 4, startTime: '09:00', endTime: '18:00', slotDuration: 60 },
            { dayOfWeek: 5, startTime: '09:00', endTime: '18:00', slotDuration: 60 }
        ];
    }

    /**
     * Fallback: horários padrão se o tenant não configurou
     * Mantém compatibilidade com o sistema antigo
     * @private
     */
    _getDefaultSlots(daysAhead = 14) {
        const defaults = this._getDefaultAvailability();

        const slots = [];
        const today = new Date();
        today.setHours(0, 0, 0, 0);

        for (let i = 1; i <= daysAhead; i++) {
            const date = new Date(today);
            date.setDate(today.getDate() + i);
            const dayOfWeek = date.getDay();
            const dateStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

            const dayConfig = defaults.find(d => d.dayOfWeek === dayOfWeek);
            if (!dayConfig) continue;

            const times = this._generateTimeSlots(dayConfig.startTime, dayConfig.endTime, dayConfig.slotDuration);
            if (times.length > 0) {
                slots.push({
                    date: dateStr,
                    dayName: DAY_NAMES[dayOfWeek],
                    dayOfWeek,
                    times
                });
            }
        }

        return slots;
    }
}

// Singleton
const schedulingManager = new SchedulingManager();

module.exports = { schedulingManager, SchedulingManager };
