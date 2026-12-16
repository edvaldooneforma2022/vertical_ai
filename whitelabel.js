// ===== WHITELABEL MODULE =====
// Módulo para personalização de marca nos planos pagos

const { db, DatabaseHelpers } = require('./database');

class WhitelabelManager {
    constructor() {
        this._initialized = false;
        this.defaultBranding = {
            companyName: 'Link Mágico',
            logo: null,
            primaryColor: '#3b82f6',
            secondaryColor: '#8b5cf6',
            poweredByText: 'Powered by Link Mágico',
            showPoweredBy: true,
            customDomain: null,
            favicon: null
        };
    }

    // Garantir que a tabela foi inicializada (lazy initialization)
    async ensureInitialized({ failClosed = false } = {}) {
        if (!this._initialized) {
            const initialized = await this.initialize();
            if (!initialized) {
                if (failClosed) {
                    const dbErr = new Error('Serviço de banco de dados indisponível ao inicializar WhiteLabel');
                    dbErr.statusCode = 503;
                    throw dbErr;
                }
                return false;
            }
            this._initialized = true;
        }
        return true;
    }


    // Inicializar tabela de whitelabel
    async initialize() {
        try {
            const query = `
                CREATE TABLE IF NOT EXISTS whitelabel_settings (
                    id TEXT PRIMARY KEY,
                    chatbot_id TEXT NOT NULL,
                    plan_type TEXT NOT NULL,
                    company_name TEXT,
                    logo_url TEXT,
                    primary_color TEXT DEFAULT '#3b82f6',
                    secondary_color TEXT DEFAULT '#8b5cf6',
                    powered_by_text TEXT,
                    show_powered_by BOOLEAN DEFAULT true,
                    custom_domain TEXT,
                    favicon_url TEXT,
                    custom_css TEXT,
                    welcome_message TEXT,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                )
            `;

            await DatabaseHelpers.run(query);

            // BUG-FIX-005: Adicionar coluna welcome_message se não existir (migração idempotente)
            try {
                await DatabaseHelpers.run(`ALTER TABLE whitelabel_settings ADD COLUMN IF NOT EXISTS welcome_message TEXT`);
            } catch (alterErr) {
                // Coluna já existe ou DB não suporta IF NOT EXISTS — ignorar silenciosamente
            }

            console.log('✅ Tabela whitelabel_settings criada/verificada');
            return true;
        } catch (error) {
            console.error('❌ Erro ao criar tabela whitelabel:', error);
            return false;
        }
    }

    // Verificar se plano permite whitelabel
    canUseWhitelabel(planType) {
        // FIX-WL-001: Nomes corretos (billing.js usa 'pro'/'business') + aliases antigos para backward compat
        const allowedPlans = ['pro', 'business', 'professional', 'empresarial'];
        return allowedPlans.includes((planType || '').toLowerCase());
    }

    // Salvar configurações de whitelabel
    async saveSettings(chatbotId, settings, planType) {
        if (!this.canUseWhitelabel(planType)) {
            return {
                success: false,
                error: 'Whitelabel disponível apenas nos planos Profissional e Empresarial'
            };
        }

        if (!chatbotId || typeof chatbotId !== 'string' || !chatbotId.trim() || chatbotId.length > 128) {
            return {
                success: false,
                error: 'Identificador do chatbot inválido',
                errors: ['Identificador do chatbot inválido'],
                validationError: true
            };
        }

        const raw = (settings && typeof settings === 'object' && !Array.isArray(settings)) ? settings : {};
        const normalizeOptText = (val) => (typeof val === 'string' && val.trim() ? val.trim() : (val === null || val === undefined || val === '' ? null : val));
        const normalizeOptRawStr = (val) => (typeof val === 'string' ? (val.trim() ? val : null) : (val === null || val === undefined ? null : val));

        const normalizedSettings = {
            ...raw,
            companyName: normalizeOptRawStr(raw.companyName),
            logoUrl: normalizeOptText(raw.logoUrl),
            primaryColor: normalizeOptText(raw.primaryColor) || '#3b82f6',
            secondaryColor: normalizeOptText(raw.secondaryColor) || '#8b5cf6',
            poweredByText: normalizeOptRawStr(raw.poweredByText),
            customDomain: normalizeOptText(raw.customDomain),
            faviconUrl: normalizeOptText(raw.faviconUrl),
            customCss: normalizeOptRawStr(raw.customCss),
            welcomeMessage: normalizeOptRawStr(raw.welcomeMessage)
        };

        const validation = this.validateSettings(normalizedSettings);
        if (!validation.valid) {
            console.warn(`🚫 [Whitelabel] Configurações inválidas rejeitadas para ${chatbotId}:`, validation.errors);
            return {
                success: false,
                error: validation.errors.join('; '),
                errors: validation.errors,
                validationError: true
            };
        }

        // Garantir que a tabela existe
        await this.ensureInitialized();

        try {
            // ID determinístico baseado apenas no chatbotId para permitir UPDATE
            const id = `wl_${chatbotId}`;

            // Detectar se estamos usando PostgreSQL
            const USE_POSTGRES = process.env.DATABASE_URL || process.env.USE_POSTGRES === 'true';

            let query;
            if (USE_POSTGRES) {
                // PostgreSQL: usar ON CONFLICT para upsert
                query = `
                    INSERT INTO whitelabel_settings (
                        id, chatbot_id, plan_type, company_name, logo_url,
                        primary_color, secondary_color, powered_by_text,
                        show_powered_by, custom_domain, favicon_url, custom_css,
                        welcome_message, updated_at
                    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, CURRENT_TIMESTAMP)
                    ON CONFLICT (id) DO UPDATE SET
                        plan_type = $3,
                        company_name = $4,
                        logo_url = $5,
                        primary_color = $6,
                        secondary_color = $7,
                        powered_by_text = $8,
                        show_powered_by = $9,
                        custom_domain = $10,
                        favicon_url = $11,
                        custom_css = $12,
                        welcome_message = $13,
                        updated_at = CURRENT_TIMESTAMP
                `;
            } else {
                // SQLite: INSERT OR REPLACE funciona quando ID é fixo
                query = `
                    INSERT OR REPLACE INTO whitelabel_settings (
                        id, chatbot_id, plan_type, company_name, logo_url,
                        primary_color, secondary_color, powered_by_text,
                        show_powered_by, custom_domain, favicon_url, custom_css,
                        welcome_message, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                `;
            }

            const showPoweredByBool = raw.showPoweredBy !== false && raw.showPoweredBy !== 0 && raw.showPoweredBy !== 'false';

            await DatabaseHelpers.run(query, [
                id,
                chatbotId,
                planType,
                normalizedSettings.companyName || null,
                normalizedSettings.logoUrl || null,
                normalizedSettings.primaryColor || '#3b82f6',
                normalizedSettings.secondaryColor || '#8b5cf6',
                normalizedSettings.poweredByText || null,
                USE_POSTGRES ? showPoweredByBool : (showPoweredByBool ? 1 : 0),
                normalizedSettings.customDomain || null,
                normalizedSettings.faviconUrl || null,
                normalizedSettings.customCss || null,
                normalizedSettings.welcomeMessage || null
            ]);

            console.log(`✅ Whitelabel configurado para chatbot ${chatbotId}`);

            return {
                success: true,
                id: id,
                message: 'Configurações de whitelabel salvas com sucesso'
            };
        } catch (error) {
            console.error('❌ Erro ao salvar whitelabel:', error);
            return {
                success: false,
                error: error.message
            };
        }
    }

    // Obter configurações de whitelabel
    async getSettings(chatbotId, { failClosed = false } = {}) {
        try {
            // Garantir que a tabela existe dentro do fluxo protegido para falha controlada (fail-closed)
            await this.ensureInitialized({ failClosed });

            // Detectar se estamos usando PostgreSQL (mesmo padrão do saveSettings)
            const USE_POSTGRES = process.env.DATABASE_URL || process.env.USE_POSTGRES === 'true';

            // PostgreSQL usa $1, SQLite usa ?
            const query = USE_POSTGRES
                ? `SELECT * FROM whitelabel_settings WHERE chatbot_id = $1 ORDER BY created_at DESC LIMIT 1`
                : `SELECT * FROM whitelabel_settings WHERE chatbot_id = ? ORDER BY created_at DESC LIMIT 1`;

            const settings = await DatabaseHelpers.get(query, [chatbotId]);

            if (!settings) {
                console.log(`🎨 Whitelabel: nenhuma configuração encontrada para chatbot ${chatbotId}, usando padrão`);
                return {
                    success: true,
                    settings: this.defaultBranding,
                    isDefault: true
                };
            }

            console.log(`🎨 Whitelabel carregado com sucesso para chatbot ${chatbotId}:`, {
                companyName: settings.company_name,
                primaryColor: settings.primary_color,
                secondaryColor: settings.secondary_color
            });

            return {
                success: true,
                settings: {
                    companyName: settings.company_name,
                    logoUrl: settings.logo_url,
                    primaryColor: settings.primary_color,
                    secondaryColor: settings.secondary_color,
                    poweredByText: settings.powered_by_text,
                    // Compatibilidade: SQLite retorna 0/1, PostgreSQL retorna true/false
                    showPoweredBy: settings.show_powered_by === 1 || settings.show_powered_by === true,
                    customDomain: settings.custom_domain,
                    faviconUrl: settings.favicon_url,
                    customCss: settings.custom_css,
                    welcomeMessage: settings.welcome_message || null
                },
                isDefault: false
            };
        } catch (error) {
            console.error('❌ Erro ao buscar whitelabel:', error);
            if (failClosed) {
                if (error && error.statusCode === 503) {
                    throw error;
                }
                const dbErr = new Error('Serviço de banco de dados indisponível ao consultar WhiteLabel');
                dbErr.statusCode = 503;
                dbErr.cause = error;
                throw dbErr;
            }
            return {
                success: true,
                settings: this.defaultBranding,
                isDefault: true
            };
        }
    }

    // Gerar CSS customizado baseado nas configurações
    generateCustomCSS(settings = {}) {
        const safePrimaryColor = this.isValidColor(settings.primaryColor) ? settings.primaryColor.trim() : '#3b82f6';
        const safeSecondaryColor = this.isValidColor(settings.secondaryColor) ? settings.secondaryColor.trim() : '#8b5cf6';
        const safeCustomCss = this.isValidCustomCss(settings.customCss) ? settings.customCss : '';

        const css = `
            /* Whitelabel Custom CSS */
            :root {
                --primary-color: ${safePrimaryColor};
                --secondary-color: ${safeSecondaryColor};
            }

            .chatbot-container {
                --chatbot-primary: var(--primary-color);
                --chatbot-secondary: var(--secondary-color);
            }

            .chatbot-header {
                background: linear-gradient(135deg, var(--primary-color) 0%, var(--secondary-color) 100%);
            }

            .chatbot-button {
                background: var(--primary-color);
            }

            .chatbot-button:hover {
                background: var(--secondary-color);
            }

            .message-user {
                background: var(--primary-color);
            }

            .message-bot {
                background: #f3f4f6;
            }

            ${safeCustomCss}
        `;

        return css;
    }

    // Gerar HTML do widget com whitelabel aplicado
    generateWidgetHTML(chatbotId, settings = {}) {
        const showPoweredBy = settings.showPoweredBy !== false;
        const poweredByText = this.escapeHtml(settings.poweredByText || 'Powered by Link Mágico');
        const companyName = this.escapeHtml(settings.companyName || 'Assistente Virtual');
        const safeChatbotId = this.escapeHtml(chatbotId || '');
        const safeLogoUrl = this.isValidLogoUrl(settings.logoUrl) ? this.escapeHtml(String(settings.logoUrl).trim()) : '';

        const poweredByHTML = showPoweredBy ? `
            <div class="chatbot-powered-by" style="text-align: center; font-size: 11px; color: #9ca3af; margin-top: 10px;">
                ${poweredByText}
            </div>
        ` : '';

        const logoHTML = safeLogoUrl ? `
            <img src="${safeLogoUrl}" alt="${companyName}" class="chatbot-logo" style="height: 30px; margin-right: 10px;">
        ` : '';

        return `
            <div id="linkmagico-chatbot-${safeChatbotId}" class="chatbot-container">
                <div class="chatbot-header">
                    ${logoHTML}
                    <span class="chatbot-title">${companyName}</span>
                </div>
                <div class="chatbot-messages" id="chatbot-messages-${safeChatbotId}"></div>
                <div class="chatbot-input-container">
                    <input type="text" class="chatbot-input" placeholder="Digite sua mensagem..." />
                    <button class="chatbot-send-button">Enviar</button>
                </div>
                ${poweredByHTML}
            </div>
        `;
    }

    // Remover configurações de whitelabel
    async removeSettings(chatbotId) {
        try {
            // FIX-WL-002: Suporte PostgreSQL (mesmo padrão de saveSettings/getSettings)
            const USE_POSTGRES = process.env.DATABASE_URL || process.env.USE_POSTGRES === 'true';
            const query = USE_POSTGRES
                ? `DELETE FROM whitelabel_settings WHERE chatbot_id = $1`
                : `DELETE FROM whitelabel_settings WHERE chatbot_id = ?`;
            await DatabaseHelpers.run(query, [chatbotId]);

            console.log(`✅ Whitelabel removido para chatbot ${chatbotId}`);
            return {
                success: true,
                message: 'Configurações de whitelabel removidas'
            };
        } catch (error) {
            console.error('❌ Erro ao remover whitelabel:', error);
            return {
                success: false,
                error: error.message
            };
        }
    }

    // Listar todos os whitelabels
    async listAll() {
        try {
            const query = `
                SELECT chatbot_id, company_name, plan_type, show_powered_by, created_at
                FROM whitelabel_settings
                ORDER BY created_at DESC
            `;

            const settings = await DatabaseHelpers.all(query);

            return {
                success: true,
                count: settings.length,
                settings: settings
            };
        } catch (error) {
            console.error('❌ Erro ao listar whitelabels:', error);
            return {
                success: false,
                error: error.message,
                settings: []
            };
        }
    }

    // Escape HTML contextual para renderização segura
    escapeHtml(str) {
        if (str === null || str === undefined) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // Validar URL segura de ativo visual (HTTP/HTTPS ou asset local estático sem traversal)
    _isValidAssetUrl(url, allowIco = false) {
        if (typeof url !== 'string') return false;
        const trimmed = url.trim();
        if (!trimmed || trimmed.length > 2048) return false;
        if (/[\u0000-\u001F\u007F\s<>"'`\\]/.test(trimmed)) return false;
        if (trimmed.startsWith('//')) return false;

        const extRegex = allowIco
            ? /\.(?:png|jpe?g|svg|webp|gif|ico)$/i
            : /\.(?:png|jpe?g|svg|webp|gif)$/i;

        if (trimmed.startsWith('/')) {
            if (trimmed.includes('..')) return false;
            return /^\/(?:public\/)?[a-zA-Z0-9_\-\/]+\.(?:png|jpe?g|svg|webp|gif|ico)$/i.test(trimmed) && extRegex.test(trimmed);
        }

        try {
            const parsed = new URL(trimmed);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
            if (parsed.username || parsed.password || !parsed.hostname) return false;
            return extRegex.test(parsed.pathname || '');
        } catch (_) {
            return false;
        }
    }

    // Validar URL de logo
    isValidLogoUrl(url) {
        return this._isValidAssetUrl(url, false);
    }

    // Validar URL de favicon
    isValidFaviconUrl(url) {
        return this._isValidAssetUrl(url, true);
    }

    // Validar cor hexadecimal (#RGB ou #RRGGBB)
    isValidColor(color) {
        if (typeof color !== 'string') return false;
        return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(color.trim());
    }

    // Validar domínio personalizado
    isValidCustomDomain(domain) {
        if (typeof domain !== 'string') return false;
        const trimmed = domain.trim().toLowerCase();
        if (!trimmed || trimmed.length > 253) return false;
        if (trimmed === 'localhost' || trimmed.endsWith('.localhost') || trimmed.endsWith('.local') || trimmed.endsWith('.internal')) {
            return false;
        }
        return /^(?:[a-z0-9](?:[a-z0-9\-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(trimmed);
    }

    // Validar CSS customizado contra escape de tag e diretivas perigosas
    isValidCustomCss(css) {
        if (typeof css !== 'string') return false;
        if (css.length > 10000) return false;
        if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(css)) return false;
        if (/[<>]/.test(css)) return false;
        if (/@import|expression\s*\(|javascript\s*:|vbscript\s*:|-moz-binding|behavior\s*:|data\s*:\s*(?:text\/|application\/|image\/svg)/i.test(css)) {
            return false;
        }
        return true;
    }

    // Validar configurações antes de salvar
    validateSettings(settings) {
        const errors = [];
        if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
            return { valid: false, errors: ['Configurações inválidas'] };
        }

        if (settings.logoUrl !== null && settings.logoUrl !== undefined && settings.logoUrl !== '') {
            if (!this.isValidLogoUrl(settings.logoUrl)) {
                errors.push('URL do logo inválida. Use URL HTTP/HTTPS válida para PNG, JPG, SVG, GIF ou WebP');
            }
        }

        if (settings.faviconUrl !== null && settings.faviconUrl !== undefined && settings.faviconUrl !== '') {
            if (!this.isValidFaviconUrl(settings.faviconUrl)) {
                errors.push('URL do favicon inválida. Use URL HTTP/HTTPS válida para PNG, JPG, SVG, WebP ou ICO');
            }
        }

        if (settings.primaryColor !== null && settings.primaryColor !== undefined && settings.primaryColor !== '') {
            if (!this.isValidColor(settings.primaryColor)) {
                errors.push('Cor primária inválida. Use formato hexadecimal (#RGB ou #RRGGBB)');
            }
        }

        if (settings.secondaryColor !== null && settings.secondaryColor !== undefined && settings.secondaryColor !== '') {
            if (!this.isValidColor(settings.secondaryColor)) {
                errors.push('Cor secundária inválida. Use formato hexadecimal (#RGB ou #RRGGBB)');
            }
        }

        if (settings.customDomain !== null && settings.customDomain !== undefined && settings.customDomain !== '') {
            if (!this.isValidCustomDomain(settings.customDomain)) {
                errors.push('Domínio personalizado inválido');
            }
        }

        if (settings.customCss !== null && settings.customCss !== undefined && settings.customCss !== '') {
            if (!this.isValidCustomCss(settings.customCss)) {
                errors.push('CSS customizado contém construções não permitidas');
            }
        }

        if (settings.companyName !== null && settings.companyName !== undefined && settings.companyName !== '') {
            if (typeof settings.companyName !== 'string' || /[\u0000-\u001F\u007F]/.test(settings.companyName)) {
                errors.push('Nome da empresa inválido');
            } else if (settings.companyName.length > 50) {
                errors.push('Nome da empresa muito longo (máximo 50 caracteres)');
            }
        }

        if (settings.poweredByText !== null && settings.poweredByText !== undefined && settings.poweredByText !== '') {
            if (typeof settings.poweredByText !== 'string' || /[\u0000-\u001F\u007F]/.test(settings.poweredByText) || settings.poweredByText.length > 100) {
                errors.push('Texto de atribuição inválido (máximo 100 caracteres)');
            }
        }

        if (settings.welcomeMessage !== null && settings.welcomeMessage !== undefined && settings.welcomeMessage !== '') {
            if (typeof settings.welcomeMessage !== 'string' || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(settings.welcomeMessage) || settings.welcomeMessage.length > 1000) {
                errors.push('Mensagem de boas-vindas inválida (máximo 1000 caracteres)');
            }
        }

        return {
            valid: errors.length === 0,
            errors: errors
        };
    }

    // Obter estatísticas de uso de whitelabel
    async getStats() {
        try {
            const query = `
                SELECT 
                    COUNT(*) as total,
                    SUM(CASE WHEN show_powered_by = 0 THEN 1 ELSE 0 END) as without_powered_by,
                    COUNT(DISTINCT plan_type) as unique_plans
                FROM whitelabel_settings
            `;

            const stats = await DatabaseHelpers.get(query);

            return {
                success: true,
                stats: {
                    total: stats.total || 0,
                    withoutPoweredBy: stats.without_powered_by || 0,
                    uniquePlans: stats.unique_plans || 0
                }
            };
        } catch (error) {
            console.error('❌ Erro ao obter estatísticas:', error);
            return {
                success: false,
                error: error.message
            };
        }
    }

    // Alias methods for backward compatibility with server.js
    // server.js chama saveConfig/getConfig mas os métodos reais são saveSettings/getSettings
    async saveConfig(chatbotId, config, planType) {
        // FIX-WL-003: Repassar planType real quando disponível; fallback 'pro' para manter compat
        const result = await this.saveSettings(chatbotId, config, planType || 'pro');
        if (!result || !result.success) {
            const err = new Error(result?.error || 'Configuração de WhiteLabel inválida');
            err.statusCode = 400;
            if (result?.errors) err.validationErrors = result.errors;
            throw err;
        }
        return result;
    }

    async getConfig(chatbotId, options = {}) {
        return await this.getSettings(chatbotId, options);
    }
}

// Singleton instance
const whitelabelManager = new WhitelabelManager();

// NOTA: Inicialização lazy - será chamada automaticamente na primeira operação
// Isso evita timeout de conexão durante o startup do servidor

module.exports = {
    whitelabelManager,
    WhitelabelManager
};

