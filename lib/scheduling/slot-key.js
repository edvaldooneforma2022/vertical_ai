/**
 * 🗝️ Chave canônica de slot (tenant + horário).
 *
 * A chave é normalizada para o formato `YYYY-MM-DD HH:mm`, independente do
 * formato de entrada (ISO com T, segundos, etc.). Ela é usada como chave de
 * unicidade no banco, impedindo duplicidade concorrente no mesmo recurso/horário.
 *
 * Não inclui duração/recurso porque o modelo de agendamento tem um único
 * recurso por tenant e granularidade de slot. Se um dia houver múltiplos
 * recursos, a coluna de recurso deve entrar neste cálculo e no índice.
 */

const SLOT_KEY_REGEX = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;

/**
 * Normaliza uma data/hora para `YYYY-MM-DD HH:mm`.
 * Aceita `YYYY-MM-DD[ T]HH:mm(:ss(.sss)?)?` e `DD/MM/YYYY HH:mm`.
 * Retorna null quando não é possível normalizar (ex.: sem data, fuso explícito,
 * formato desconhecido) — falha fechada, não infere horário.
 *
 * @param {string|number|Date} input
 * @returns {string|null}
 */
function normalizeDateTime(input) {
    if (input === null || input === undefined) return null;

    if (input instanceof Date) {
        if (Number.isNaN(input.getTime())) return null;
        const pad = (n, len = 2) => String(n).padStart(len, '0');
        return `${input.getFullYear()}-${pad(input.getMonth() + 1)}-${pad(input.getDate())} ${pad(input.getHours())}:${pad(input.getMinutes())}`;
    }

    const s = String(input).trim();
    if (!s) return null;

    // ISO / "YYYY-MM-DD[ T]HH:mm[:ss[.sss]](Z|offset)?"
    // Rejeita fuso explícito para não deslocar silenciosamente o horário local.
    let m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/);
    if (m) return `${m[1]} ${m[2]}`;

    // "DD/MM/YYYY HH:mm(:ss)?"
    m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})[ T](\d{2}:\d{2})(?::\d{2})?$/);
    if (m) return `${m[3]}-${m[2]}-${m[1]} ${m[4]}`;

    return null;
}

/**
 * Calcula a chave de slot a partir de uma data/hora.
 * @param {string|number|Date} datetime
 * @returns {string|null}
 */
function computeSlotKey(datetime) {
    return normalizeDateTime(datetime);
}

function isValidSlotKey(value) {
    return typeof value === 'string' && SLOT_KEY_REGEX.test(value);
}

module.exports = {
    normalizeDateTime,
    computeSlotKey,
    isValidSlotKey,
    SLOT_KEY_REGEX
};