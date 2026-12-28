// LinkMágico Commercial Widget v6.0
// Enterprise-grade chatbot widget with security and analytics
(function (window, document) {
    'use strict';

    // Prevent multiple initializations
    if (window.LinkMagicoWidget) {
        console.warn('LinkMagico Widget already initialized');
        return;
    }

    // Auto-detect server domain from script source
    const scripts = document.querySelectorAll('script[src*="widget.js"]');
    const currentScript = scripts[scripts.length - 1];
    const scriptSrc = currentScript ? currentScript.src : '';

    // Extract server domain from script URL
    let detectedServerDomain = '';
    if (scriptSrc) {
        try {
            const scriptUrl = new URL(scriptSrc);
            detectedServerDomain = scriptUrl.origin;
            console.log('LinkMagico Widget: Server domain detected as', detectedServerDomain);
        } catch (e) {
            console.warn('LinkMagico Widget: Could not auto-detect server domain');
        }
    }

    // Optional token from URL parameters
    const urlParams = new URLSearchParams(scriptSrc.split('?')[1] || '');
    const widgetToken = urlParams.get('token');

    // Compatibilidade: aceita ?assistant=, ?shortCode= ou ?chatbotId=.
    // Aceita o código curto direto ou a URL pública completa (/l/CODIGO).
    const assistantParam = urlParams.get('assistant') || urlParams.get('shortCode') || urlParams.get('chatbotId') || '';
    let assistantShortCode = '';
    if (assistantParam) {
      const rawAssistantParam = String(assistantParam).trim();
      const urlMatch = rawAssistantParam.match(/\/l\/([A-Za-z0-9_-]+)(?:[?#]|$)/);
      assistantShortCode = urlMatch ? urlMatch[1] : rawAssistantParam;
    }

    // Token is optional - widget can work without it for basic functionality
    if (!widgetToken) {
        console.log('LinkMagico Widget: No token provided, using configuration-based authentication');
    }

    var LinkMagicoWidget = {
        version: '6.0.0-commercial',
        initialized: false,
        isOpen: false,
        messageCount: 0,
        conversationId: null,
        token: widgetToken,
        startTime: Date.now(),

        // Lead capture state
        leadCaptured: false,
        leadId: null,

        // Attachment state
        visitorId: 'visitor_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9),
        selectedAttachments: [],

        // Security configuration
        security: {
            maxMessageLength: 500,
            rateLimitWindow: 60000, // 1 minute
            maxMessagesPerWindow: 10,
            messageHistory: []
        },

        // Default configuration
        config: {
            position: 'bottom-right',
            primaryColor: '#3b82f6',
            secondaryColor: '#1e40af',
            successColor: '#10b981',
            errorColor: '#ef4444',
            robotName: 'Assistente IA',
            salesUrl: '',
            instructions: '',
            apiBase: detectedServerDomain || window.location.origin,
            showBadge: true,
            autoOpen: false,
            openDelay: 5000,
            theme: 'light',
            language: 'pt-BR',
            welcomeMessage: 'Olá! 👋 Como posso te ajudar hoje?',
            placeholder: 'Digite sua pergunta...',
            buttonIcon: 'fas fa-comments',
            zIndex: 999999,
            maxMessages: 50,
            typingDelay: 1000,
            animationSpeed: 300,
            mobileBreakpoint: 768,
            borderRadius: '24px',
            boxShadow: '0 8px 32px rgba(0,0,0,0.12)',
            fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif',

            // Commercial features
            branding: true,
            analytics: true,
            customCSS: '',
            retryAttempts: 3,
            timeout: 15000,

            // Lead capture
            captureLeads: true,
            shortCode: '',
            wlId: '',
            calendarHash: '',
            apiKey: '',

            // Callbacks
            onOpen: null,
            onClose: null,
            onMessage: null,
            onError: null,
            onRateLimit: null,
            onLeadCaptured: null
        },

        // Initialize the widget
        init: async function (userConfig) {
            if (this.initialized) {
                console.warn('LinkMagico Widget already initialized');
                return;
            }

            try {
                // Merge configuration
                this.config = this.mergeConfig(this.config, userConfig || {});

                // 🎨 SAFE PATCH - WL-V3-001: Buscar cores do Whitelabel do servidor
                // Executa ANTES de criar o widget para que as cores sejam aplicadas nos estilos CSS
                try {
                    await this.loadWhitelabelColors();
                } catch (wlErr) {
                    console.warn('⚠️ LinkMagico Widget: Whitelabel load falhou (usando padrão):', wlErr.message);
                }

                // Validate domain (if configured on server)
                if (!this.validateDomain()) {
                    console.error('LinkMagico Widget: Domain not authorized');
                    return;
                }

                // Generate conversation ID
                this.conversationId = 'widget_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);

                // SAFE PATCH - LEAD-001: Restore lead from localStorage if available
                try {
                    if (this.config.captureLeads) {
                        var storedLeadId = this.getStoredLeadId();
                        if (storedLeadId) {
                            this.leadId = storedLeadId;
                            this.leadCaptured = true;
                            console.log('✅ LinkMagico Widget: Lead restaurado:', storedLeadId);
                        }
                    }
                } catch (e) {
                    console.warn('⚠️ LinkMagico Widget: Erro ao restaurar lead:', e.message);
                }

                // Wait for DOM to be ready
                if (document.readyState === 'loading') {
                    document.addEventListener('DOMContentLoaded', this.createWidget.bind(this));
                } else {
                    this.createWidget();
                }

                this.initialized = true;
                this.log('LinkMagico Commercial Widget v' + this.version + ' initialized');
                console.log('🎨 [WL-V3-001] Config final:', { primary: this.config.primaryColor, secondary: this.config.secondaryColor, robot: this.config.robotName, logo: this.config.logoUrl || '(sem logo)' });

                // Track initialization
                this.trackEvent('widget_initialized');

            } catch (error) {
                console.error('LinkMagico Widget initialization failed:', error);
                this.handleError('initialization_failed', error.message);
            }
        },

        // 🎨 Buscar cores do Whitelabel do servidor
        loadWhitelabelColors: async function () {
            try {
                const apiBase = this.config.apiBase;
                // WL-MULTI-003: Priorizar chatbotId (short_code) sobre apiKey para WL per-assistente
                // Fallback: apiKey (comportamento anterior) → token → 'default'
                const chatbotId = this.config.shortCode || this.config.wlId || this.config.chatbotId || this.token || this.config.apiKey || 'default';

                // Usar endpoint público (não requer autenticação)
                // SAFE PATCH - WL-V4-001: Removido Content-Type header do GET para evitar CORS preflight
                // GET com Content-Type custom dispara OPTIONS preflight que falha em domínios externos
                const response = await fetch(apiBase + '/api/whitelabel-public/' + encodeURIComponent(chatbotId), {
                    method: 'GET'
                });

                if (response.ok) {
                    const data = await response.json();
                    if (data.success && data.config) {
                        const wlConfig = data.config;

                        // Aplicar cores do whitelabel
                        if (wlConfig.primaryColor) {
                            this.config.primaryColor = wlConfig.primaryColor;
                        }
                        if (wlConfig.secondaryColor) {
                            this.config.secondaryColor = wlConfig.secondaryColor;
                        }

                        // 🎯 BUG-FIX-001: Aplicar logo e nome da empresa do whitelabel
                        if (wlConfig.companyName) {
                            this.config.robotName = wlConfig.companyName;
                        }
                        if (wlConfig.logoUrl) {
                            this.config.logoUrl = wlConfig.logoUrl;
                        }

                        // 🎯 BUG-FIX-002/005: Aplicar mensagem de saudação do whitelabel
                        if (wlConfig.welcomeMessage) {
                            this.config.welcomeMessage = wlConfig.welcomeMessage;
                        }
                        if (wlConfig.calendarHash && !this.calendarHash) {
                            this.calendarHash = wlConfig.calendarHash;
                        }

                        console.log('🎨 LinkMagico Widget: Whitelabel aplicado', {
                            primary: this.config.primaryColor,
                            secondary: this.config.secondaryColor,
                            company: this.config.robotName,
                            logo: this.config.logoUrl || '(sem logo)',
                            welcomeMessage: this.config.welcomeMessage
                        });
                    }
                }
            } catch (error) {
                // Se falhar, usa cores padrão - não interrompe o widget
                console.warn('LinkMagico Widget: Não foi possível carregar whitelabel, usando cores padrão', error.message);
            }
        },


        // Deep merge configuration objects (bloqueando poluição de protótipo)
        mergeConfig: function (defaultConfig, userConfig) {
            var merged = {};
            for (var key in defaultConfig) {
                if (Object.prototype.hasOwnProperty.call(defaultConfig, key)) {
                    merged[key] = defaultConfig[key];
                }
            }
            if (userConfig && typeof userConfig === 'object' && !Array.isArray(userConfig)) {
                for (var key in userConfig) {
                    if (
                        Object.prototype.hasOwnProperty.call(userConfig, key) &&
                        key !== '__proto__' &&
                        key !== 'constructor' &&
                        key !== 'prototype'
                    ) {
                        merged[key] = userConfig[key];
                    }
                }
            }
            return merged;
        },

        // Validate domain authorization
        validateDomain: function () {
            // Domain validation is handled server-side
            // This is just a client-side check for obvious issues
            const currentDomain = window.location.hostname;

            // Allow localhost for development
            if (currentDomain === 'localhost' || currentDomain === '127.0.0.1') {
                return true;
            }

            // Allow any domain - server will validate
            return true;
        },

        // Rate limiting check
        checkRateLimit: function () {
            const now = Date.now();
            const window = this.security.rateLimitWindow;

            // Clean old messages
            this.security.messageHistory = this.security.messageHistory.filter(time =>
                now - time < window
            );

            // Check if under limit
            if (this.security.messageHistory.length >= this.security.maxMessagesPerWindow) {
                this.handleRateLimit();
                return false;
            }

            // Add current message
            this.security.messageHistory.push(now);
            return true;
        },

        // Handle rate limiting
        handleRateLimit: function () {
            this.showError('Muitas mensagens enviadas. Aguarde um momento.');
            if (this.config.onRateLimit) {
                this.config.onRateLimit();
            }
            this.trackEvent('rate_limit_hit');
        },

        // Create the widget HTML structure
        createWidget: function () {
            try {
                // Create main container
                var container = document.createElement('div');
                container.id = 'linkmagico-widget';
                container.className = 'lm-widget-container';
                container.setAttribute('data-version', this.version);

                // Create widget HTML
                container.innerHTML = this.getWidgetHTML();

                // Reforçar conteúdos dinâmicos via propriedades DOM seguras (sem onerror inline)
                var titleEl = container.querySelector('.lm-chat-title');
                if (titleEl) {
                    titleEl.textContent = this.sanitizeDisplayText(this.config.robotName || 'Assistente IA', 120);
                }
                var welcomeEl = container.querySelector('.lm-welcome-message .lm-message-content');
                if (welcomeEl) {
                    welcomeEl.textContent = this.sanitizeDisplayText(this.config.welcomeMessage || 'Olá! 👋 Como posso te ajudar hoje?', 1000);
                }
                var msgInputEl = container.querySelector('#lm-message-input');
                if (msgInputEl) {
                    msgInputEl.placeholder = this.sanitizeDisplayText(this.config.placeholder || 'Digite sua pergunta...', 200);
                }
                var logoImg = container.querySelector('img.lm-logo-img');
                if (logoImg) {
                    logoImg.addEventListener('error', function () {
                        this.style.display = 'none';
                        if (this.nextElementSibling) {
                            this.nextElementSibling.style.display = 'flex';
                        }
                    });
                }

                // Add widget styles
                this.injectStyles();

                // Append to body
                document.body.appendChild(container);

                // Bind events
                this.bindEvents();

                // Auto-open if configured
                if (this.config.autoOpen) {
                    setTimeout(this.openChat.bind(this), this.config.openDelay);
                }

                // Track widget ready
                this.trackEvent('widget_ready');
                this.dispatchEvent('widgetReady');

            } catch (error) {
                console.error('LinkMagico Widget creation failed:', error);
                this.handleError('widget_creation_failed', error.message);
            }
        },

        // Generate widget HTML with enhanced security
        getWidgetHTML: function () {
            var positionClass = 'lm-position-' + this.sanitizePosition(this.config.position);
            var safeButtonIcon = this.sanitizeIconClass(this.config.buttonIcon, 'fas fa-comments');
            var safeLogoUrl = this.sanitizeAssetUrl(this.config.logoUrl);
            var safeRobotName = this.escapeHtml(this.sanitizeDisplayText(this.config.robotName || 'Assistente IA', 120));
            var safeWelcomeMessage = this.escapeHtml(this.sanitizeDisplayText(this.config.welcomeMessage || 'Olá! 👋 Como posso te ajudar hoje?', 1000));
            var safePlaceholder = this.escapeHtml(this.sanitizeDisplayText(this.config.placeholder || 'Digite sua pergunta...', 200));

            return `
                <div class="lm-widget-button ${positionClass}" id="lm-widget-button">
                    <i class="${safeButtonIcon}"></i>
                    ${this.config.showBadge ? '<span class="lm-widget-badge" id="lm-widget-badge">1</span>' : ''}
                </div>

                <div class="lm-widget-chat ${positionClass}" id="lm-widget-chat">
                    <div class="lm-chat-header">
                        <div class="lm-chat-info">
                            <div class="lm-chat-avatar">
                                ${safeLogoUrl ? `<img class="lm-logo-img" src="${this.escapeHtml(safeLogoUrl)}" alt="${safeRobotName}" style="width:40px;height:40px;border-radius:50%;object-fit:cover;"><i class="fas fa-robot" style="display:none;width:40px;height:40px;align-items:center;justify-content:center"></i>` : `<i class="fas fa-robot"></i>`}
                            </div>
                            <div class="lm-chat-details">
                                <div class="lm-chat-title">${safeRobotName}</div>
                                <div class="lm-chat-status">
                                    <span class="lm-status-dot"></span>
                                    <span class="lm-status-text">Online</span>
                                </div>
                            </div>
                        </div>
                        <div class="lm-chat-actions">
                            <button class="lm-chat-minimize" id="lm-chat-minimize" title="Minimizar">
                                <i class="fas fa-minus"></i>
                            </button>
                            <button class="lm-chat-close" id="lm-chat-close" title="Fechar">
                                <i class="fas fa-times"></i>
                            </button>
                        </div>
                    </div>

                    <div class="lm-chat-messages" id="lm-chat-messages">
                        <div class="lm-message lm-bot-message lm-welcome-message">
                            <div class="lm-message-avatar">
                                <i class="fas fa-robot"></i>
                            </div>
                            <div class="lm-message-content">
                                ${safeWelcomeMessage}
                            </div>
                        </div>

                        <!-- Lead Capture Form (hidden by default, shown by showLeadForm) -->
                        <div class="lm-lead-form" id="lm-lead-form" style="display: none;">
                            <div class="lm-lead-form-title">Para melhor atendê-lo, informe seus dados:</div>
                            <input type="text" id="lm-lead-name" class="lm-lead-input" placeholder="Seu nome *" required>
                            <input type="email" id="lm-lead-email" class="lm-lead-input" placeholder="Seu melhor email">
                            <input type="tel" id="lm-lead-phone" class="lm-lead-input" placeholder="WhatsApp (opcional)">
                            <button id="lm-lead-submit" class="lm-lead-submit">Continuar conversa →</button>
                        </div>
                    </div>

                    <div class="lm-typing-indicator" id="lm-typing-indicator">
                        <div class="lm-typing-avatar">
                            <i class="fas fa-robot"></i>
                        </div>
                        <div class="lm-typing-content">
                            <div class="lm-typing-dots">
                                <span></span>
                                <span></span>
                                <span></span>
                            </div>
                            <span class="lm-typing-text">Digitando...</span>
                        </div>
                    </div>

                    <div class="lm-chat-input">
                        <div class="lm-input-group">
                            <input type="file" id="lm-file-input" multiple accept="image/jpeg,image/png,image/webp,application/pdf" hidden>
                            <button id="lm-attach-button" class="lm-attach-button" title="Anexar arquivo"><i class="fas fa-paperclip"></i></button>
                            <textarea 
                                id="lm-message-input" 
                                class="lm-message-input"
                                placeholder="${safePlaceholder}"
                                maxlength="${this.security.maxMessageLength}"
                                rows="1"></textarea>
                            <button id="lm-send-button" class="lm-send-button" title="Enviar">
                                <i class="fas fa-paper-plane"></i>
                            </button>
                        </div>
                        <div class="lm-attach-preview" id="lm-attach-preview" style="display:none;"></div>
                        <div class="lm-input-footer">
                            <div class="lm-char-counter">
                                <span id="lm-char-count">0</span>/${this.security.maxMessageLength}
                            </div>
                            ${this.config.branding ? '<div class="lm-powered-by">Powered by <strong>LinkMágico</strong></div>' : ''}
                        </div>
                    </div>
                </div>

                <div class="lm-widget-overlay" id="lm-widget-overlay"></div>

                <div class="lm-error-message" id="lm-error-message" style="display: none;">
                    <div class="lm-error-content">
                        <i class="fas fa-exclamation-triangle"></i>
                        <span id="lm-error-text"></span>
                        <button class="lm-error-close" id="lm-error-close">&times;</button>
                    </div>
                </div>
            `;
        },

        // Enhanced CSS with commercial styling
        getWidgetCSS: function () {
            var rawConfig = this.config || {};
            var primaryColor = this.sanitizeCssColor(rawConfig.primaryColor, '#3b82f6');
            var secondaryColor = this.sanitizeCssColor(rawConfig.secondaryColor, '#1e40af');
            var successColor = this.sanitizeCssColor(rawConfig.successColor, '#10b981');
            var errorColor = this.sanitizeCssColor(rawConfig.errorColor, '#ef4444');
            var safeZIndex = this.sanitizeIntRange(rawConfig.zIndex, 1, 2147483000, 999999);
            var safeAnimSpeed = this.sanitizeIntRange(rawConfig.animationSpeed, 0, 5000, 300);
            var safeMobileBp = this.sanitizeIntRange(rawConfig.mobileBreakpoint, 240, 1920, 768);
            var safeFontFamily = this.sanitizeCssValue(rawConfig.fontFamily, '-apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif');
            var safeBorderRadius = this.sanitizeCssValue(rawConfig.borderRadius, '24px');
            var safeBoxShadow = this.sanitizeCssValue(rawConfig.boxShadow, '0 8px 32px rgba(0,0,0,0.12)');
            // CSS personalizado arbitrário desabilitado (P3.1.6): sempre ignorar customCSS
            var config = {
                zIndex: safeZIndex,
                fontFamily: safeFontFamily,
                borderRadius: safeBorderRadius,
                boxShadow: safeBoxShadow,
                animationSpeed: safeAnimSpeed,
                mobileBreakpoint: safeMobileBp,
                customCSS: ''
            };
            var isDark = rawConfig.theme === 'dark';
            var isMobile = window.innerWidth <= config.mobileBreakpoint;

            return `
                /* LinkMagico Commercial Widget Styles v${this.version} */
                .lm-widget-container {
                    all: initial;
                    position: fixed;
                    z-index: ${config.zIndex};
                    font-family: ${config.fontFamily};
                    font-size: 14px;
                    line-height: 1.4;
                    color: #333;
                    box-sizing: border-box;
                    pointer-events: none;
                    -webkit-text-size-adjust: 100%;
                }

                .lm-widget-container *,
                .lm-widget-container *::before,
                .lm-widget-container *::after {
                    box-sizing: border-box;
                }

                .lm-widget-container > * {
                    pointer-events: auto;
                }

                /* Position variants */
                .lm-position-bottom-right { bottom: 20px; right: 20px; }
                .lm-position-bottom-left { bottom: 20px; left: 20px; }
                .lm-position-top-right { top: 20px; right: 20px; }
                .lm-position-top-left { top: 20px; left: 20px; }

                /* Widget button with enhanced styling */
                .lm-widget-button {
                    width: 64px;
                    height: 64px;
                    background: linear-gradient(135deg, ${primaryColor}, ${secondaryColor});
                    border-radius: 50%;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    color: white;
                    font-size: 24px;
                    cursor: pointer;
                    box-shadow: ${config.boxShadow}, 0 0 0 0 rgba(59, 130, 246, 0.7);
                    transition: all ${config.animationSpeed}ms ease;
                    position: relative;
                    border: none;
                    outline: none;
                    animation: lm-pulse-ring 2s infinite;
                }

                @keyframes lm-pulse-ring {
                    0% { box-shadow: ${config.boxShadow}, 0 0 0 0 rgba(59, 130, 246, 0.7); }
                    70% { box-shadow: ${config.boxShadow}, 0 0 0 10px rgba(59, 130, 246, 0); }
                    100% { box-shadow: ${config.boxShadow}, 0 0 0 0 rgba(59, 130, 246, 0); }
                }

                .lm-widget-button:hover {
                    transform: scale(1.05);
                    box-shadow: 0 12px 40px rgba(0,0,0,0.2);
                }

                .lm-widget-button:active {
                    transform: scale(0.95);
                }

                .lm-widget-badge {
                    position: absolute;
                    top: -6px;
                    right: -6px;
                    background: ${errorColor};
                    color: white;
                    border-radius: 50%;
                    width: 24px;
                    height: 24px;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    font-size: 12px;
                    font-weight: bold;
                    animation: lm-badge-bounce 2s infinite;
                }

                @keyframes lm-badge-bounce {
                    0%, 100% { transform: scale(1); }
                    50% { transform: scale(1.1); }
                }

                /* Enhanced chat window */
                .lm-widget-chat {
                    position: absolute;
                    width: 380px;
                    height: 600px;
                    background: ${isDark ? '#1f2937' : 'white'};
                    border-radius: ${config.borderRadius};
                    box-shadow: ${config.boxShadow};
                    display: none;
                    flex-direction: column;
                    overflow: hidden;
                    transform: scale(0.8) translateY(20px);
                    opacity: 0;
                    transition: all ${config.animationSpeed}ms cubic-bezier(0.4, 0, 0.2, 1);
                    border: 1px solid rgba(0,0,0,0.1);
                }

                .lm-widget-chat.lm-position-bottom-right,
                .lm-widget-chat.lm-position-bottom-left { bottom: 84px; }
                .lm-widget-chat.lm-position-top-right,
                .lm-widget-chat.lm-position-top-left { top: 84px; }
                .lm-widget-chat.lm-position-bottom-left,
                .lm-widget-chat.lm-position-top-left { left: 0; }
                .lm-widget-chat.lm-position-bottom-right,
                .lm-widget-chat.lm-position-top-right { right: 0; }

                .lm-widget-chat.lm-chat-open {
                    display: flex;
                    transform: scale(1) translateY(0);
                    opacity: 1;
                }

                /* Mobile responsive enhancements */
                @media (max-width: ${config.mobileBreakpoint}px) {
                    .lm-widget-chat {
                        position: fixed !important;
                        top: 0 !important;
                        left: 0 !important;
                        right: 0 !important;
                        bottom: 0 !important;
                        width: 100% !important;
                        height: 100% !important;
                        border-radius: 0 !important;
                        transform: translateY(100%);
                        max-height: 100vh;
                    }

                    .lm-widget-chat.lm-chat-open {
                        transform: translateY(0);
                    }

                    .lm-widget-overlay {
                        display: block !important;
                    }
                }

                /* Enhanced chat header */
                .lm-chat-header {
                    background: linear-gradient(135deg, ${primaryColor}, ${secondaryColor});
                    color: white;
                    padding: 16px 20px;
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    box-shadow: 0 2px 10px rgba(0,0,0,0.1);
                }

                .lm-chat-info {
                    display: flex;
                    align-items: center;
                    gap: 12px;
                }

                .lm-chat-avatar {
                    width: 40px;
                    height: 40px;
                    background: rgba(255,255,255,0.2);
                    border-radius: 50%;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    font-size: 18px;
                }

                .lm-chat-title {
                    font-weight: 600;
                    font-size: 16px;
                    margin-bottom: 2px;
                }

                .lm-chat-status {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    font-size: 12px;
                    opacity: 0.9;
                }

                .lm-status-dot {
                    width: 8px;
                    height: 8px;
                    background: ${successColor};
                    border-radius: 50%;
                    animation: lm-status-pulse 2s infinite;
                }

                @keyframes lm-status-pulse {
                    0%, 100% { opacity: 1; }
                    50% { opacity: 0.5; }
                }

                .lm-chat-actions {
                    display: flex;
                    gap: 8px;
                }

                .lm-chat-minimize,
                .lm-chat-close {
                    background: rgba(255,255,255,0.1);
                    border: none;
                    color: white;
                    width: 32px;
                    height: 32px;
                    border-radius: 6px;
                    cursor: pointer;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    transition: all 0.2s ease;
                }

                .lm-chat-minimize:hover,
                .lm-chat-close:hover {
                    background: rgba(255,255,255,0.2);
                    transform: scale(1.1);
                }

                /* Enhanced messages area */
                .lm-chat-messages {
                    flex: 1;
                    padding: 20px;
                    overflow-y: auto;
                    background: ${isDark ? 'linear-gradient(to bottom, #111827, #1f2937)' : 'linear-gradient(to bottom, #f9fafb, white)'};
                    display: flex;
                    flex-direction: column;
                    gap: 16px;
                }

                .lm-chat-messages::-webkit-scrollbar {
                    width: 6px;
                }

                .lm-chat-messages::-webkit-scrollbar-track {
                    background: transparent;
                }

                .lm-chat-messages::-webkit-scrollbar-thumb {
                    background: rgba(0,0,0,0.1);
                    border-radius: 3px;
                }

                .lm-chat-messages::-webkit-scrollbar-thumb:hover {
                    background: rgba(0,0,0,0.2);
                }

                /* Enhanced message styling */
                .lm-message {
                    display: flex;
                    align-items: flex-end;
                    gap: 10px;
                    max-width: 85%;
                    animation: lm-message-appear 0.3s ease;
                }

                @keyframes lm-message-appear {
                    from { opacity: 0; transform: translateY(10px); }
                    to { opacity: 1; transform: translateY(0); }
                }

                .lm-user-message {
                    align-self: flex-end;
                    flex-direction: row-reverse;
                }

                .lm-bot-message {
                    align-self: flex-start;
                }

                .lm-message-avatar {
                    width: 32px;
                    height: 32px;
                    border-radius: 50%;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    font-size: 14px;
                    color: white;
                    flex-shrink: 0;
                    box-shadow: 0 2px 8px rgba(0,0,0,0.1);
                }

                .lm-bot-message .lm-message-avatar {
                    background: linear-gradient(135deg, ${primaryColor}, ${secondaryColor});
                }

                .lm-user-message .lm-message-avatar {
                    background: linear-gradient(135deg, ${successColor}, #059669);
                }

                .lm-message-content {
                    padding: 12px 16px;
                    border-radius: 18px;
                    font-size: 14px;
                    line-height: 1.5;
                    word-wrap: break-word;
                    white-space: pre-line;
                    position: relative;
                    box-shadow: 0 2px 8px rgba(0,0,0,0.1);
                    transition: all 0.2s ease;
                }

                .lm-message-content:hover {
                    box-shadow: 0 4px 16px rgba(0,0,0,0.15);
                }

                .lm-user-message .lm-message-content {
                    background: linear-gradient(135deg, ${primaryColor}, ${secondaryColor});
                    color: white;
                }

                .lm-bot-message .lm-message-content {
                    background: ${isDark ? '#374151' : 'white'};
                    color: ${isDark ? '#e5e7eb' : '#374151'};
                    border: 1px solid ${isDark ? '#4b5563' : '#e5e7eb'};
                }

                /* Enhanced CTA buttons */
                .lm-cta-button {
                    display: inline-block;
                    background: linear-gradient(135deg, ${successColor}, #059669);
                    color: white !important;
                    padding: 10px 18px;
                    border-radius: 20px;
                    text-decoration: none;
                    font-weight: 600;
                    font-size: 13px;
                    margin-top: 8px;
                    transition: all 0.3s ease;
                    box-shadow: 0 2px 8px rgba(16, 185, 129, 0.3);
                    border: none;
                    cursor: pointer;
                }

                .lm-cta-button:hover {
                    transform: translateY(-2px);
                    box-shadow: 0 6px 20px rgba(16, 185, 129, 0.4);
                    text-decoration: none;
                    color: white;
                }

                .lm-cta-button i {
                    margin-left: 6px;
                }

                /* Enhanced typing indicator */
                .lm-typing-indicator {
                    display: none;
                    padding: 0 20px 16px;
                    align-items: flex-end;
                    gap: 10px;
                }

                .lm-typing-avatar {
                    width: 32px;
                    height: 32px;
                    background: linear-gradient(135deg, ${primaryColor}, ${secondaryColor});
                    border-radius: 50%;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    font-size: 14px;
                    color: white;
                    flex-shrink: 0;
                    box-shadow: 0 2px 8px rgba(0,0,0,0.1);
                }

                .lm-typing-content {
                    background: ${isDark ? '#374151' : 'white'};
                    border: 1px solid ${isDark ? '#4b5563' : '#e5e7eb'};
                    padding: 12px 16px;
                    border-radius: 18px;
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    box-shadow: 0 2px 8px rgba(0,0,0,0.1);
                }

                .lm-typing-dots {
                    display: flex;
                    gap: 4px;
                }

                .lm-typing-dots span {
                    width: 6px;
                    height: 6px;
                    background: ${primaryColor};
                    border-radius: 50%;
                    animation: lm-typing 1.4s infinite ease-in-out;
                }

                .lm-typing-dots span:nth-child(1) { animation-delay: -0.32s; }
                .lm-typing-dots span:nth-child(2) { animation-delay: -0.16s; }
                .lm-typing-dots span:nth-child(3) { animation-delay: 0s; }

                @keyframes lm-typing {
                    0%, 80%, 100% {
                        transform: scale(0.8);
                        opacity: 0.5;
                    }
                    40% {
                        transform: scale(1.2);
                        opacity: 1;
                    }
                }

                .lm-typing-text {
                    font-size: 12px;
                    color: ${isDark ? '#9ca3af' : '#6b7280'};
                    font-style: italic;
                }

                /* Enhanced chat input */
                .lm-chat-input {
                    padding: 16px 20px;
                    background: ${isDark ? '#1f2937' : 'white'};
                    border-top: 1px solid ${isDark ? '#374151' : '#e5e7eb'};
                }

                .lm-input-group {
                    display: flex;
                    gap: 12px;
                    align-items: flex-end;
                }

                .lm-message-input {
                    flex: 1;
                    min-height: 44px;
                    max-height: 120px;
                    padding: 12px 16px;
                    border: 2px solid ${isDark ? '#374151' : '#e5e7eb'};
                    border-radius: 22px;
                    font-size: 14px;
                    line-height: 1.4;
                    font-family: inherit;
                    background: ${isDark ? '#374151' : '#f9fafb'};
                    color: ${isDark ? '#e5e7eb' : '#374151'};
                    resize: none;
                    outline: none;
                    transition: all 0.3s ease;
                }

                .lm-message-input:focus {
                    border-color: ${primaryColor};
                    background: ${isDark ? '#4b5563' : 'white'};
                    box-shadow: 0 0 0 3px ${primaryColor}20;
                }

                .lm-message-input::placeholder {
                    color: ${isDark ? '#9ca3af' : '#6b7280'};
                }

                .lm-send-button {
                    width: 44px;
                    height: 44px;
                    border: none;
                    border-radius: 50%;
                    background: linear-gradient(135deg, ${primaryColor}, ${secondaryColor});
                    color: white;
                    cursor: pointer;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    font-size: 16px;
                    transition: all 0.3s ease;
                    flex-shrink: 0;
                    box-shadow: 0 2px 8px rgba(59, 130, 246, 0.3);
                }

                .lm-send-button:hover:not(:disabled) {
                    transform: scale(1.05);
                    box-shadow: 0 4px 16px rgba(59, 130, 246, 0.4);
                }

                .lm-send-button:disabled {
                    opacity: 0.5;
                    cursor: not-allowed;
                    transform: none;
                }

                .lm-attach-button {
                    width: 40px;
                    height: 40px;
                    border: 1px solid ${isDark ? '#374151' : '#e5e7eb'};
                    border-radius: 50%;
                    background: ${isDark ? '#374151' : '#f9fafb'};
                    color: ${isDark ? '#e5e7eb' : '#6b7280'};
                    cursor: pointer;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    font-size: 16px;
                    flex-shrink: 0;
                    transition: all 0.2s ease;
                }

                .lm-attach-button:hover:not(:disabled) {
                    border-color: ${primaryColor};
                    color: ${primaryColor};
                    background: ${isDark ? '#4b5563' : 'white'};
                }

                .lm-attach-button:disabled {
                    opacity: 0.5;
                    cursor: not-allowed;
                }

                .lm-attach-preview {
                    display: flex;
                    flex-wrap: wrap;
                    gap: 8px;
                    margin: 6px 0 0 0;
                }

                .lm-chip {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    padding: 6px 10px;
                    border: 1px solid ${isDark ? '#374151' : '#e5e7eb'};
                    border-radius: 999px;
                    font-size: 12px;
                    background: ${isDark ? '#374151' : '#f8fafc'};
                    color: ${isDark ? '#e5e7eb' : '#374151'};
                    max-width: 160px;
                    overflow: hidden;
                }

                .lm-chip button {
                    border: none;
                    background: transparent;
                    cursor: pointer;
                    color: ${errorColor};
                    font-size: 16px;
                    padding: 0 4px;
                    line-height: 1;
                }

                .lm-chip img {
                    width: 20px;
                    height: 20px;
                    border-radius: 4px;
                    margin-right: 6px;
                    object-fit: cover;
                    flex-shrink: 0;
                }

                .lm-input-footer {
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    margin-top: 8px;
                    font-size: 11px;
                    color: ${isDark ? '#6b7280' : '#9ca3af'};
                }

                .lm-char-counter {
                    font-variant-numeric: tabular-nums;
                }

                .lm-powered-by {
                    font-size: 10px;
                    opacity: 0.7;
                }

                .lm-powered-by strong {
                    color: ${primaryColor};
                }

                /* Error message styling */
                .lm-error-message {
                    position: fixed;
                    bottom: 100px;
                    right: 20px;
                    background: ${errorColor};
                    color: white;
                    padding: 12px 16px;
                    border-radius: 12px;
                    box-shadow: 0 4px 16px rgba(239, 68, 68, 0.3);
                    z-index: ${config.zIndex + 1};
                    max-width: 300px;
                    animation: lm-error-appear 0.3s ease;
                }

                .lm-error-content {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    font-size: 13px;
                }

                .lm-error-close {
                    background: none;
                    border: none;
                    color: white;
                    cursor: pointer;
                    font-size: 18px;
                    margin-left: 8px;
                    opacity: 0.8;
                }

                .lm-error-close:hover {
                    opacity: 1;
                }

                @keyframes lm-error-appear {
                    from { opacity: 0; transform: translateY(10px); }
                    to { opacity: 1; transform: translateY(0); }
                }

                /* Overlay for mobile */
                .lm-widget-overlay {
                    display: none;
                    position: fixed;
                    top: 0;
                    left: 0;
                    width: 100%;
                    height: 100%;
                    background: rgba(0,0,0,0.5);
                    z-index: ${config.zIndex - 1};
                    backdrop-filter: blur(2px);
                }

                /* Dark theme adjustments */
                ${isDark ? `
                .lm-widget-chat {
                    border: 1px solid #374151;
                }
                .lm-chat-messages {
                    background: linear-gradient(to bottom, #111827, #1f2937);
                }
                ` : ''}

                /* Accessibility improvements */
                .lm-widget-button:focus,
                .lm-send-button:focus,
                .lm-message-input:focus,
                .lm-chat-minimize:focus,
                .lm-chat-close:focus {
                    outline: 2px solid ${primaryColor};
                    outline-offset: 2px;
                }

                /* High contrast mode */
                @media (prefers-contrast: high) {
                    .lm-message-content {
                        border: 2px solid currentColor;
                    }
                    
                    .lm-send-button,
                    .lm-widget-button {
                        border: 2px solid white;
                    }
                }

                /* Reduced motion */
                @media (prefers-reduced-motion: reduce) {
                    .lm-widget-chat,
                    .lm-widget-button,
                    .lm-message,
                    .lm-send-button,
                    .lm-chat-minimize,
                    .lm-chat-close {
                        transition: none;
                        animation: none;
                    }

                    .lm-widget-badge,
                    .lm-status-dot,
                    .lm-typing-dots span {
                        animation: none;
                    }
                }

                /* Lead capture form */
                .lm-lead-form {
                    background: #f8fafc;
                    border: 1px solid #e2e8f0;
                    border-radius: 12px;
                    padding: 16px;
                    margin: 8px 12px;
                    animation: lm-message-appear 0.3s ease;
                }

                .lm-lead-form-title {
                    font-size: 13px;
                    font-weight: 600;
                    color: #475569;
                    margin-bottom: 12px;
                    text-align: center;
                }

                .lm-lead-input {
                    width: 100%;
                    border: 1px solid #e2e8f0;
                    border-radius: 8px;
                    padding: 10px 14px;
                    font-size: 14px;
                    margin-bottom: 8px;
                    outline: none;
                    transition: border-color 0.2s ease;
                    font-family: inherit;
                    background: white;
                    color: #1e293b;
                    box-sizing: border-box;
                }

                .lm-lead-input:focus {
                    border-color: ${primaryColor};
                    box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.1);
                }

                .lm-lead-input::placeholder {
                    color: #94a3b8;
                }

                .lm-lead-submit {
                    width: 100%;
                    background: linear-gradient(135deg, ${primaryColor}, ${secondaryColor});
                    color: white;
                    border: none;
                    border-radius: 8px;
                    padding: 10px;
                    font-size: 14px;
                    font-weight: 600;
                    cursor: pointer;
                    transition: all 0.2s ease;
                    font-family: inherit;
                    margin-top: 4px;
                }

                .lm-lead-submit:hover {
                    opacity: 0.9;
                    transform: translateY(-1px);
                    box-shadow: 0 4px 12px rgba(59, 130, 246, 0.3);
                }

                .lm-lead-submit:disabled {
                    opacity: 0.6;
                    cursor: not-allowed;
                    transform: none;
                }

                /* CTA Button for links in bot messages */
                .lm-cta-button {
                    display: inline-block;
                    background: linear-gradient(135deg, ${primaryColor}, ${secondaryColor});
                    color: white !important;
                    text-decoration: none;
                    padding: 10px 20px;
                    border-radius: 25px;
                    font-weight: 600;
                    margin: 8px 4px;
                    transition: all 0.3s ease;
                    box-shadow: 0 4px 12px rgba(0,0,0,0.15);
                    cursor: pointer;
                    font-size: 13px;
                }

                .lm-cta-button:hover {
                    transform: translateY(-2px);
                    box-shadow: 0 6px 20px rgba(0,0,0,0.2);
                    opacity: 0.95;
                }

                .lm-cta-button i {
                    margin-left: 6px;
                    font-size: 11px;
                }

                /* ===== CALENDAR WIDGET STYLES (SAFE PATCH - CALENDAR-004) ===== */
                .lm-cal-container {
                    width: 100%;
                    max-height: 280px;
                    overflow-y: auto;
                    border-radius: 12px;
                    background: ${isDark ? '#1f2937' : '#f8fafc'};
                    border: 1px solid ${isDark ? '#374151' : '#e2e8f0'};
                }

                .lm-cal-container::-webkit-scrollbar {
                    width: 4px;
                }
                .lm-cal-container::-webkit-scrollbar-thumb {
                    background: rgba(0,0,0,0.15);
                    border-radius: 2px;
                }

                .lm-cal-loading {
                    text-align: center;
                    padding: 20px;
                    color: ${isDark ? '#9ca3af' : '#64748b'};
                    font-size: 13px;
                }

                .lm-cal-loading .lm-cal-spinner {
                    display: inline-block;
                    width: 20px;
                    height: 20px;
                    border: 2px solid ${primaryColor}40;
                    border-top-color: ${primaryColor};
                    border-radius: 50%;
                    animation: lm-cal-spin 0.8s linear infinite;
                    margin-bottom: 8px;
                }

                @keyframes lm-cal-spin {
                    to { transform: rotate(360deg); }
                }

                .lm-cal-day {
                    padding: 10px 12px;
                    border-bottom: 1px solid ${isDark ? '#374151' : '#e2e8f0'};
                }

                .lm-cal-day:last-child {
                    border-bottom: none;
                }

                .lm-cal-day-header {
                    font-weight: 600;
                    font-size: 12px;
                    color: ${primaryColor};
                    margin-bottom: 8px;
                    text-transform: uppercase;
                    letter-spacing: 0.5px;
                }

                .lm-cal-slots {
                    display: flex;
                    flex-wrap: wrap;
                    gap: 6px;
                }

                .lm-cal-slot {
                    padding: 6px 12px;
                    border: 1px solid ${isDark ? '#4b5563' : '#cbd5e1'};
                    border-radius: 20px;
                    background: ${isDark ? '#374151' : 'white'};
                    color: ${isDark ? '#e5e7eb' : '#334155'};
                    font-size: 12px;
                    font-weight: 500;
                    cursor: pointer;
                    transition: all 0.2s ease;
                    font-family: inherit;
                    line-height: 1;
                }

                .lm-cal-slot:hover {
                    background: ${primaryColor};
                    color: white;
                    border-color: ${primaryColor};
                    transform: scale(1.05);
                    box-shadow: 0 2px 8px ${primaryColor}40;
                }

                .lm-cal-slot:active {
                    transform: scale(0.95);
                }

                .lm-cal-slot.lm-cal-slot-selected {
                    background: ${primaryColor};
                    color: white;
                    border-color: ${primaryColor};
                }

                .lm-cal-confirm {
                    margin-top: 12px;
                    padding: 10px 16px;
                    background: linear-gradient(135deg, ${successColor}, #059669);
                    color: white;
                    border: none;
                    border-radius: 20px;
                    font-size: 13px;
                    font-weight: 600;
                    cursor: pointer;
                    width: 100%;
                    transition: all 0.2s ease;
                    font-family: inherit;
                    box-shadow: 0 2px 8px rgba(16,185,129,0.3);
                }

                .lm-cal-confirm:hover {
                    transform: translateY(-1px);
                    box-shadow: 0 4px 16px rgba(16,185,129,0.4);
                }

                .lm-cal-confirm:disabled {
                    opacity: 0.5;
                    cursor: not-allowed;
                    transform: none;
                }

                .lm-cal-error {
                    text-align: center;
                    padding: 16px;
                    color: ${isDark ? '#9ca3af' : '#64748b'};
                    font-size: 13px;
                }

                .lm-cal-success {
                    text-align: center;
                    padding: 16px;
                    color: ${successColor};
                    font-size: 14px;
                    font-weight: 600;
                }

                /* Custom CSS injection disabled (P3.1.6) */
            `;
        },

        // Inject CSS styles with enhanced error handling
        injectStyles: function () {
            if (document.getElementById('linkmagico-widget-styles')) {
                return; // Styles already injected
            }

            try {
                var styles = document.createElement('style');
                styles.id = 'linkmagico-widget-styles';
                styles.textContent = this.getWidgetCSS();
                document.head.appendChild(styles);
            } catch (error) {
                console.error('LinkMagico Widget: Failed to inject styles', error);
            }
        },

        // Enhanced event binding with error handling
        bindEvents: function () {
            var self = this;

            try {
                // Widget button click
                this.bindEvent('lm-widget-button', 'click', function () {
                    self.toggleChat();
                });

                // Close and minimize buttons
                this.bindEvent('lm-chat-close', 'click', function () {
                    self.closeChat();
                });

                this.bindEvent('lm-chat-minimize', 'click', function () {
                    self.minimizeChat();
                });

                // Send button and input events
                this.bindEvent('lm-send-button', 'click', function () {
                    self.sendMessage();
                });

                // Attach button and file input
                this.bindEvent('lm-attach-button', 'click', function () {
                    var fi = document.getElementById('lm-file-input');
                    if (fi) fi.click();
                });

                var fileInput = document.getElementById('lm-file-input');
                if (fileInput) {
                    fileInput.addEventListener('change', function () {
                        self.handleFileSelect(this.files);
                    });
                }

                var input = document.getElementById('lm-message-input');
                if (input) {
                    // Enter key handling
                    input.addEventListener('keydown', function (e) {
                        if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            self.sendMessage();
                        }
                    });

                    // Auto-resize and character count
                    input.addEventListener('input', function () {
                        self.autoResizeInput(this);
                        self.updateCharCounter(this);
                    });

                    // Focus handling
                    input.addEventListener('focus', function () {
                        self.hideBadge();
                    });
                }

                // Error message close
                this.bindEvent('lm-error-close', 'click', function () {
                    self.hideError();
                });

                // Overlay click to close on mobile
                this.bindEvent('lm-widget-overlay', 'click', function () {
                    self.closeChat();
                });

                // Global event listeners
                window.addEventListener('resize', function () {
                    self.handleResize();
                });

                // Handle visibility change for analytics
                document.addEventListener('visibilitychange', function () {
                    if (!document.hidden && self.isOpen) {
                        self.hideBadge();
                        self.trackEvent('widget_focused');
                    }
                });

                // SAFE PATCH - LEAD-002: Lead form submit binding
                this.bindEvent('lm-lead-submit', 'click', function () {
                    self.captureLead();
                });

                // Allow Enter key on lead form name field
                var leadNameInput = document.getElementById('lm-lead-name');
                if (leadNameInput) {
                    leadNameInput.addEventListener('keydown', function (e) {
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            self.captureLead();
                        }
                    });
                }

            } catch (error) {
                console.error('LinkMagico Widget event binding failed:', error);
            }
        },

        // Helper function for safe event binding
        bindEvent: function (elementId, eventType, handler) {
            var element = document.getElementById(elementId);
            if (element) {
                element.addEventListener(eventType, handler);
            }
        },

        // ===== SAFE PATCH - LEAD CAPTURE METHODS =====

        // Show the lead capture form
        showLeadForm: function () {
            try {
                var form = document.getElementById('lm-lead-form');
                if (form) {
                    form.style.display = 'block';
                    var nameInput = document.getElementById('lm-lead-name');
                    if (nameInput) {
                        setTimeout(function () { nameInput.focus(); }, 100);
                    }
                    // Hide the message input area while form is visible
                    var chatInput = document.querySelector('.lm-chat-input');
                    if (chatInput) {
                        chatInput.style.display = 'none';
                    }
                    this.trackEvent('lead_form_shown');
                }
            } catch (error) {
                console.error('LinkMagico Widget: Failed to show lead form:', error);
                // Fallback: allow chat without lead capture
                this.leadCaptured = true;
            }
        },

        // Capture lead data and send to API
        captureLead: function () {
            var self = this;
            try {
                var nameEl = document.getElementById('lm-lead-name');
                var emailEl = document.getElementById('lm-lead-email');
                var phoneEl = document.getElementById('lm-lead-phone');
                var submitBtn = document.getElementById('lm-lead-submit');

                var name = nameEl ? nameEl.value.trim() : '';
                var email = emailEl ? emailEl.value.trim() : '';
                var phone = phoneEl ? phoneEl.value.trim() : '';

                // Name is required
                if (!name) {
                    if (nameEl) { nameEl.focus(); nameEl.style.borderColor = '#ef4444'; }
                    return;
                }

                // Disable submit button while processing
                if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Enviando...'; }

                var payload = {
                    nome: name,
                    email: email || '',
                    telefone: phone || '',
                    url_origem: this.config.salesUrl || window.location.href,
                    robotName: this.config.robotName
                };
                var resolvedShortCode = this.config.shortCode || this.config.wlId || this.config.chatbotId || '';
                if (resolvedShortCode) payload.shortCode = resolvedShortCode;
                if (this.token) payload.widgetToken = this.token;
                if (this.config.apiKey) payload.apiKey = this.config.apiKey;

                fetch(this.config.apiBase + '/api/capture-lead', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                })
                    .then(function (response) { return response.json(); })
                    .then(function (data) {
                        if (data.success && data.lead && data.lead.id) {
                            self.leadId = data.lead.id;
                            self.storeLeadId(data.lead.id);
                            console.log('✅ LinkMagico Widget: Lead capturado:', data.lead.id);
                        }
                        self.leadCaptured = true;
                        self.onLeadCaptureComplete(name);

                        // Track and callback
                        self.trackEvent('lead_captured', { leadId: self.leadId });
                        if (self.config.onLeadCaptured) {
                            self.config.onLeadCaptured({ name: name, email: email, phone: phone, leadId: self.leadId });
                        }
                    })
                    .catch(function (error) {
                        console.error('LinkMagico Widget: Lead capture API error:', error);
                        // Fallback: allow chat even if API fails
                        self.leadCaptured = true;
                        self.onLeadCaptureComplete(name);
                        self.trackEvent('lead_capture_error', { error: error.message });
                    });

            } catch (error) {
                console.error('LinkMagico Widget: Lead capture failed:', error);
                // Fallback: allow chat
                this.leadCaptured = true;
                this.onLeadCaptureComplete('');
            }
        },

        // Handle post-capture UI transition
        onLeadCaptureComplete: function (name) {
            try {
                // Hide lead form
                var form = document.getElementById('lm-lead-form');
                if (form) { form.style.display = 'none'; }

                // Show message input area
                var chatInput = document.querySelector('.lm-chat-input');
                if (chatInput) { chatInput.style.display = ''; }

                // Add welcome message with name — usa welcomeMessage configurada (whitelabel/config)
                var baseGreeting = this.sanitizeDisplayText(this.config.welcomeMessage || 'Olá! Como posso ajudar?', 1000, true);
                var cleanName = name ? this.sanitizeDisplayText(name, 100) : '';
                if (cleanName && this.containsURL(baseGreeting)) {
                    this.addMessage('Olá ' + cleanName + '!', false, { allowLinks: false });
                    this.addMessage(baseGreeting, false);
                } else {
                    var greeting = cleanName ? ('Olá ' + cleanName + '! ' + baseGreeting) : baseGreeting;
                    this.addMessage(greeting, false, { allowLinks: !(cleanName && this.containsURL(cleanName)) });
                }

                // Focus input
                var input = document.getElementById('lm-message-input');
                if (input) { input.focus(); }
            } catch (error) {
                console.error('LinkMagico Widget: Post-capture UI error:', error);
            }
        },

        // localStorage helpers for lead persistence
        getStoredLeadId: function () {
            try {
                var idPart = this.config.shortCode || this.config.wlId || this.config.chatbotId || this.config.robotName || 'default';
                var key = 'lm_lead_' + idPart;
                return localStorage.getItem(key);
            } catch (e) { return null; }
        },

        storeLeadId: function (leadId) {
            try {
                var idPart = this.config.shortCode || this.config.wlId || this.config.chatbotId || this.config.robotName || 'default';
                var key = 'lm_lead_' + idPart;
                localStorage.setItem(key, leadId);
            } catch (e) { /* localStorage not available */ }
        },

        // ===== END LEAD CAPTURE METHODS =====

        // Enhanced chat control methods
        toggleChat: function () {
            if (this.isOpen) {
                this.closeChat();
            } else {
                this.openChat();
            }
        },

        openChat: function () {
            try {
                var chat = document.getElementById('lm-widget-chat');
                var overlay = document.getElementById('lm-widget-overlay');

                if (chat) {
                    chat.classList.add('lm-chat-open');
                    this.isOpen = true;
                    this.hideBadge();

                    // Show overlay on mobile
                    if (this.isMobile()) {
                        overlay.style.display = 'block';
                    }

                    // SAFE PATCH - LEAD-003: Show lead form on first open if captureLeads enabled
                    if (this.config.captureLeads && !this.leadCaptured) {
                        this.showLeadForm();
                    } else {
                        // Focus input after animation (original behavior)
                        var self = this;
                        setTimeout(function () {
                            var input = document.getElementById('lm-message-input');
                            if (input) {
                                input.focus();
                            }
                        }, this.config.animationSpeed);
                    }

                    // Track and callback
                    this.trackEvent('chat_opened');
                    this.dispatchEvent('chatOpened');

                    if (this.config.onOpen) {
                        this.config.onOpen();
                    }
                }
            } catch (error) {
                console.error('Failed to open chat:', error);
                this.handleError('chat_open_failed', error.message);
            }
        },

        closeChat: function () {
            try {
                var chat = document.getElementById('lm-widget-chat');
                var overlay = document.getElementById('lm-widget-overlay');

                if (chat) {
                    chat.classList.remove('lm-chat-open');
                    this.isOpen = false;

                    if (overlay) {
                        overlay.style.display = 'none';
                    }

                    // Track and callback
                    this.trackEvent('chat_closed', {
                        duration: Date.now() - this.startTime,
                        messageCount: this.messageCount
                    });

                    this.dispatchEvent('chatClosed');

                    if (this.config.onClose) {
                        this.config.onClose();
                    }
                }
            } catch (error) {
                console.error('Failed to close chat:', error);
            }
        },

        minimizeChat: function () {
            this.closeChat();
            this.trackEvent('chat_minimized');
        },

        // Enhanced message sending with security
        sendMessage: function () {
            var self = this;
            var input = document.getElementById('lm-message-input');
            var message = input ? input.value.trim() : '';

            if (!message && this.selectedAttachments.length === 0) return;

            // SAFE PATCH - LEAD-004: Block sending before lead capture
            if (this.config.captureLeads && !this.leadCaptured) {
                this.showLeadForm();
                return;
            }

            // Security checks
            if (message.length > this.security.maxMessageLength) {
                this.showError('Mensagem muito longa. Limite: ' + this.security.maxMessageLength + ' caracteres.');
                return;
            }

            if (!this.checkRateLimit()) {
                return; // Rate limit message already shown
            }

            try {
                // Upload attachments first (if any)
                this.uploadSelectedAttachments().then(function (attachIds) {
                    // Disable input during sending
                    self.setInputState(false);

                    // Add user message to chat with attachments
                    self.addMessage(message, true, {}, self.selectedAttachments);

                    // Clear input and attachments
                    input.value = '';
                    self.autoResizeInput(input);
                    self.updateCharCounter(input);
                    self.selectedAttachments = [];
                    self.renderAttachPreview();

                    // Show typing indicator
                    self.showTyping();

                    // Track message
                    self.trackEvent('message_sent', {
                        length: message.length,
                        messageCount: self.messageCount,
                        attachments: attachIds.length
                    });

                    // Send to API with retries
                    self.pendingAttachments = attachIds;
                    self.callAPI(message, 0);
                }).catch(function (err) {
                    console.error('Failed to upload attachments:', err);
                    self.setInputState(true);
                    self.hideTyping();
                    self.handleError('upload_failed', err.message || 'Falha ao enviar anexo');
                });

            } catch (error) {
                console.error('Failed to send message:', error);
                this.setInputState(true);
                this.hideTyping();
                this.handleError('message_send_failed', error.message);
            }
        },

        // Auth headers for chat-vendedor attachment endpoints
        _attachmentAuthHeaders: function () {
            var h = {};
            if (this.token) h['x-public-chat-token'] = this.token;
            var sc = this.config.shortCode || this.config.wlId || this.config.chatbotId || '';
            if (sc) h['x-short-code'] = sc;
            return h;
        },

        // Upload selected attachments to /api/chat-vendedor/attachment
        uploadSelectedAttachments: function () {
            var self = this;
            return new Promise(function (resolve, reject) {
                if (self.selectedAttachments.length === 0) return resolve([]);
                var uploaded = 0;
                var ids = [];
                var errors = [];
                self.selectedAttachments.forEach(function (att, idx) {
                    if (att.uploaded && att.id) { ids.push(att.id); uploaded++; if (uploaded === self.selectedAttachments.length) resolve(ids); return; }
                    var formData = new FormData();
                    formData.append('file', att.file, att.file.name);
                    fetch(self.config.apiBase + '/api/chat-vendedor/attachment', {
                        method: 'POST',
                        headers: Object.assign({
                            'x-visitor-id': self.visitorId,
                            'x-conversation-id': self.conversationId,
                            'x-filename': att.file.name || 'anexo'
                        }, self._attachmentAuthHeaders()),
                        body: formData
                    }).then(function (resp) {
                        return resp.json();
                    }).then(function (data) {
                        if (!data.success || !data.attachment || !data.attachment.id) throw new Error(data.error || 'Upload falhou');
                        att.uploaded = true;
                        att.id = data.attachment.id;
                        att.mime = data.attachment.mime || att.file.type;
                        att.name = data.attachment.name || att.file.name;
                        att.url = data.attachment.url || (self.config.apiBase + '/api/chat-vendedor/attachment/' + att.id + '?visitorId=' + encodeURIComponent(self.visitorId) + '&conversationId=' + encodeURIComponent(self.conversationId) + (self.token ? '&publicChatToken=' + encodeURIComponent(self.token) : (self.config.shortCode || self.config.wlId || self.config.chatbotId ? '&shortCode=' + encodeURIComponent(self.config.shortCode || self.config.wlId || self.config.chatbotId) : '')));
                        ids.push(att.id);
                        uploaded++;
                        if (uploaded === self.selectedAttachments.length) resolve(ids);
                    }).catch(function (err) {
                        errors.push(err);
                        uploaded++;
                        if (uploaded === self.selectedAttachments.length) {
                            if (errors.length > 0) reject(errors[0]); else resolve(ids);
                        }
                    });
                });
            });
        },

        // Handle file selection from input
        handleFileSelect: function (files) {
            if (!files || files.length === 0) return;
            var maxAttachments = 3;
            var maxFileSize = 10 * 1024 * 1024;
            if (this.selectedAttachments.length + files.length > maxAttachments) {
                this.showError('Máximo de ' + maxAttachments + ' anexos por mensagem.');
                return;
            }
            for (var i = 0; i < files.length; i++) {
                var file = files[i];
                if (file.size > maxFileSize) {
                    this.showError('Arquivo muito grande: ' + file.name + ' (máx. 10MB).');
                    continue;
                }
                this.selectedAttachments.push({ file: file, uploaded: false, id: null });
            }
            this.renderAttachPreview();
        },

        // Render attachment preview chips
        renderAttachPreview: function () {
            var preview = document.getElementById('lm-attach-preview');
            if (!preview) return;
            preview.innerHTML = '';
            if (this.selectedAttachments.length === 0) {
                preview.style.display = 'none';
                return;
            }
            preview.style.display = 'flex';
            this.selectedAttachments.forEach(function (att, idx) {
                var chip = document.createElement('div');
                chip.className = 'lm-chip';
                var isImage = att.file && att.file.type && att.file.type.indexOf('image/') === 0;
                var name = att.file ? att.file.name : (att.name || 'anexo');
                var html = '<span>' + this.escapeHtml(name) + '</span><button type="button" data-idx="' + idx + '">×</button>';
                chip.innerHTML = html;
                if (isImage && att.file) {
                    var img = document.createElement('img');
                    var url = URL.createObjectURL(att.file);
                    img.src = url;
                    img.alt = name;
                    chip.insertBefore(img, chip.firstChild);
                }
                chip.querySelector('button').addEventListener('click', function () {
                    var removeIdx = parseInt(this.getAttribute('data-idx'), 10);
                    if (!isNaN(removeIdx)) {
                        this.selectedAttachments.splice(removeIdx, 1);
                        this.renderAttachPreview();
                    }
                }.bind(this));
                preview.appendChild(chip);
            }.bind(this));
        },

        // Escape HTML for safe display
        escapeHtml: function (text) {
            if (text == null) return '';
            var div = document.createElement('div');
            div.textContent = String(text);
            return div.innerHTML;
        },

        // ════════════════════════════════════════════════════════
        // 🔍 V9.1/V9.2 — SMART CHECKOUT DETECTION
        // Analisa todos os links/botões da página e retorna o melhor candidato a checkout
        // ═══════════════════════════════════════════════════════
        extractBestCheckoutLink: function () {
            try {
                var elements = [];
                try { elements = Array.from(document.querySelectorAll('a, button')); } catch(_) { return null; }
                if (!elements.length) return null;

                var keywordsHigh   = ['comprar', 'buy', 'checkout', 'pagar', 'finalizar', 'adquirir', 'assinar'];
                var keywordsMedium = ['carrinho', 'cart', 'quero', 'garantir', 'inscrever', 'matricular'];
                var keywordsLow    = ['saiba', 'detalhes', 'ver mais', 'sobre', 'contato', 'blog'];

                // Domínios de plataformas de pagamento (bonus alto)
                var paymentDomains = ['hotmart', 'kiwify', 'eduzz', 'monetizze', 'pay.', 'checkout.', 'mercadopago', 'pagar.me', 'stripe', 'paypal', 'braip', 'herospark'];

                function scoreElement(el) {
                    var score = 0;
                    var text = (el.innerText || el.textContent || '').toLowerCase().trim();
                    var href = (el.href || '').toLowerCase();

                    // Peso por palavra-chave no texto/href
                    keywordsHigh.forEach(function(k) { if (text.includes(k) || href.includes(k)) score += 50; });
                    keywordsMedium.forEach(function(k) { if (text.includes(k) || href.includes(k)) score += 20; });
                    keywordsLow.forEach(function(k) { if (text.includes(k)) score -= 10; });

                    // Bonus: link para plataforma de pagamento
                    paymentDomains.forEach(function(d) { if (href.includes(d)) score += 60; });

                    // Link válido HTTP
                    if (href.startsWith('http')) score += 10;

                    // Penalizar anchors internos
                    if (href.includes('#') && !href.includes('http')) score -= 30;

                    // Penalizar links vazios ou auto-referentes
                    if (!href || href === 'javascript:void(0)') score -= 50;
                    try { if (href === window.location.href) score -= 30; } catch(_) {}

                    // Bonus: botão com atributo data-checkout
                    try { if (el.getAttribute('data-checkout')) score += 40; } catch(_) {}

                    // Bonus: onclick com URL de pagamento
                    try {
                        var onclick = el.getAttribute('onclick') || '';
                        if (onclick) {
                            paymentDomains.forEach(function(d) { if (onclick.includes(d)) score += 50; });
                        }
                    } catch(_) {}

                    return score;
                }

                var scored = elements.map(function(el) {
                    var href = el.href || null;
                    // Tentar extrair URL de onclick se não tem href
                    if (!href) {
                        try {
                            var onclick = el.getAttribute('onclick') || '';
                            var match = onclick.match(/https?:\/\/[^\s'"]+/);
                            if (match) href = match[0];
                        } catch(_) {}
                    }
                    return { el: el, score: scoreElement(el), href: href };
                }).filter(function(item) { return item.href && item.score > 0; });

                if (!scored.length) return null;

                scored.sort(function(a, b) { return b.score - a.score; });

                var best = scored[0];
                console.log('[SMART-CHECKOUT] Melhor link:', best.href, 'score:', best.score);
                if (scored.length > 1) {
                    console.log('[SMART-CHECKOUT] Top 3:', scored.slice(0, 3).map(function(s) { return s.href + ' (' + s.score + ')'; }));
                }

                return best.href;

            } catch (err) {
                console.warn('[SMART-CHECKOUT] Erro na detecção (fallback: null):', err.message || err);
                return null;
            }
        },

        // Enhanced API call with retry logic
        callAPI: function (message, retryCount) {
            var self = this;
            retryCount = retryCount || 0;

            // 🔍 V9.1: Auto-detect checkout link from page
            var detectedCheckoutLink = null;
            try { detectedCheckoutLink = this.extractBestCheckoutLink(); } catch(_) {}

            var payload = {
                message: message,
                robotName: this.config.robotName,
                instructions: this.config.instructions,
                salesUrl: this.config.salesUrl,
                salesMode: this.config.salesMode || 'auto',
                // SAFE PATCH - CAL-V4-001: Adicionar pageData para que o servidor detecte contexto
                // corretamente (incluindo intent de agendamento). Sem pageData, o Decision Engine
                // não injeta [CALENDAR_WIDGET] na resposta. Widget-v2 e link curto já enviam isso.
                pageData: {
                    url: this.config.salesUrl,
                    checkoutLink: detectedCheckoutLink  // 🔥 V9.1: checkout auto-detectado
                },
                conversationId: this.conversationId,
                // SAFE PATCH - LEAD-005: Include lead data in API call
                leadId: this.leadId || null,
                visitorId: this.visitorId,
                attachments: this.pendingAttachments || []
            };
            var resolvedShortCode = this.config.shortCode || this.config.wlId || this.config.chatbotId || '';
            if (resolvedShortCode) payload.shortCode = resolvedShortCode;
            if (this.token) payload.widgetToken = this.token;
            if (this.config.apiKey) payload.apiKey = this.config.apiKey;

            var headers = {
                'Content-Type': 'application/json',
                'X-Widget-Token': this.token
            };

            var controller = new AbortController();
            var timeoutId = setTimeout(() => controller.abort(), this.config.timeout);

            fetch(this.config.apiBase + '/api/process-chat-inteligente', {
                method: 'POST',
                headers: headers,
                body: JSON.stringify(payload),
                signal: controller.signal
            })
                .then(function (response) {
                    clearTimeout(timeoutId);

                    if (!response.ok) {
                        throw new Error('API request failed: ' + response.status + ' ' + response.statusText);
                    }
                    return response.json();
                })
                .then(function (data) {
                    self.hideTyping();
                    self.setInputState(true);
                    self.pendingAttachments = null;

                    if (data.success && data.response) {
                        // SAFE PATCH - CALENDAR-002: Armazenar hash do calendário para renderização
                        if (data.calendarHash) {
                            self.calendarHash = data.calendarHash;
                        }
                        self.addMessage(data.response, false, Array.isArray(data.attachments) ? data.attachments : []);

                        // Handle bonuses if present
                        if (data.bonuses_detected && data.bonuses_detected.length > 0) {
                            var bonusText = "🎁 Bônus inclusos: " + data.bonuses_detected.slice(0, 3).join(", ");
                            setTimeout(function () {
                                self.addMessage(bonusText, false);
                            }, 500);
                        }

                        // Track successful response
                        self.trackEvent('message_received', {
                            hasBonus: !!(data.bonuses_detected && data.bonuses_detected.length > 0)
                        });

                        // Callback
                        if (self.config.onMessage) {
                            self.config.onMessage(message, data.response);
                        }
                    } else {
                        throw new Error(data.error || 'Invalid response format');
                    }
                })
                .catch(function (error) {
                    clearTimeout(timeoutId);
                    self.hideTyping();
                    self.setInputState(true);

                    // Handle different error types
                    if (error.name === 'AbortError') {
                        self.handleError('request_timeout', 'Timeout - tente novamente');
                    } else if (error.message.includes('401')) {
                        self.handleError('auth_failed', 'Token inválido');
                    } else if (error.message.includes('403')) {
                        self.handleError('access_denied', 'Domínio não autorizado');
                    } else if (error.message.includes('429')) {
                        self.handleError('rate_limit', 'Muitas mensagens - aguarde');
                    } else if (retryCount < self.config.retryAttempts) {
                        // Retry with exponential backoff
                        var delay = Math.min(1000 * Math.pow(2, retryCount), 5000);
                        setTimeout(function () {
                            self.callAPI(message, retryCount + 1);
                        }, delay);
                        return;
                    } else {
                        self.handleError('api_failed', 'Erro de conexão');
                    }

                    // Track error
                    self.trackEvent('message_error', {
                        error: error.message,
                        retryCount: retryCount
                    });
                });
        },

        // Enhanced message display
        addMessage: function (content, isUser, options, attachments) {
            try {
                var messagesContainer = document.getElementById('lm-chat-messages');
                if (!messagesContainer) return;

                // Limit message history for performance
                this.limitMessages();

                var safeContent = this.sanitizeDisplayText(content, 10000, true);
                var allowLinks = !(options && options.allowLinks === false);

                var messageDiv = document.createElement('div');
                messageDiv.className = 'lm-message ' + (isUser ? 'lm-user-message' : 'lm-bot-message');

                var avatar = document.createElement('div');
                avatar.className = 'lm-message-avatar';
                var avatarIcon = document.createElement('i');
                avatarIcon.className = isUser ? 'fas fa-user' : 'fas fa-robot';
                avatar.appendChild(avatarIcon);

                var contentDiv = document.createElement('div');
                contentDiv.className = 'lm-message-content';

                // SAFE PATCH - CALENDAR-V3-001: Renderizar calendário visual inline
                // Normalizar marcador — tratar variações com espaços, colchetes HTML entities, etc.
                var calendarMarker = '[CALENDAR_WIDGET]';
                var hasCalMarker = false;
                if (!isUser && safeContent && typeof safeContent === 'string') {
                    hasCalMarker = safeContent.indexOf(calendarMarker) !== -1;
                    // Fallback: verificar variações comuns
                    if (!hasCalMarker) {
                        hasCalMarker = safeContent.indexOf('CALENDAR_WIDGET') !== -1;
                    }
                }

                if (hasCalMarker) {
                    console.log('📅 [CALENDAR-V3-001] Marcador detectado, renderizando calendário...');
                    try {
                        var textBefore = safeContent.split(calendarMarker)[0];
                        // Se split não separou (variação sem colchetes), tentar outra forma
                        if (textBefore === safeContent) {
                            textBefore = safeContent.split('CALENDAR_WIDGET')[0];
                        }
                        textBefore = textBefore.replace(/\*\*/g, '').replace(/\n+/g, ' ').trim();
                        if (textBefore) {
                            var textEl = document.createElement('div');
                            textEl.style.marginBottom = '12px';
                            textEl.style.fontWeight = '600';
                            textEl.textContent = textBefore;
                            contentDiv.appendChild(textEl);
                        }
                        var calContainer = this.renderCalendarWidget();
                        if (calContainer) {
                            contentDiv.appendChild(calContainer);
                        }
                        contentDiv.style.padding = '16px';
                        contentDiv.style.maxWidth = '100%';
                    } catch (calErr) {
                        console.error('⚠️ [CALENDAR-V3-001] Erro ao renderizar calendário:', calErr);
                        contentDiv.textContent = safeContent.replace(calendarMarker, '').replace('CALENDAR_WIDGET', '').trim() || '📅 Para agendar, entre em contato diretamente.';
                    }
                // Process content for URLs and CTAs
                } else if (!isUser && allowLinks && this.containsURL(safeContent)) {
                    contentDiv.appendChild(this.processMessageContent(safeContent));
                } else {
                    contentDiv.textContent = safeContent;
                }

                messageDiv.appendChild(avatar);
                messageDiv.appendChild(contentDiv);

                // Render attachment chips (user and bot messages)
                if (attachments && attachments.length > 0) {
                    var attachDiv = document.createElement('div');
                    attachDiv.className = 'lm-attach-preview';
                    attachments.forEach(function (att) {
                        var isImage = att.mime && att.mime.indexOf('image/') === 0;
                        var name = att.name || att.fileName || 'anexo';
                        var url = att.url || (att.id ? (this.config.apiBase + '/api/chat-vendedor/attachment/' + att.id + '?visitorId=' + encodeURIComponent(this.visitorId) + '&conversationId=' + encodeURIComponent(this.conversationId) + (this.token ? '&publicChatToken=' + encodeURIComponent(this.token) : (this.config.shortCode || this.config.wlId || this.config.chatbotId ? '&shortCode=' + encodeURIComponent(this.config.shortCode || this.config.wlId || this.config.chatbotId) : ''))) : '');
                        var chip = document.createElement('div');
                        chip.className = 'lm-chip';
                        if (isImage && url) {
                            chip.innerHTML = '<img src="' + this.escapeHtml(url) + '" alt="' + this.escapeHtml(name) + '"><span>' + this.escapeHtml(name) + '</span>';
                        } else if (url) {
                            chip.innerHTML = '<span style="margin-right:6px">ðŸ‡ªðŸ‡°</span><span>' + this.escapeHtml(name) + '</span><a href="' + this.escapeHtml(url) + '" target="_blank" rel="noopener" style="margin-left:6px;color:#3b82f6;text-decoration:underline;font-size:11px">Baixar</a>';
                        } else {
                            chip.innerHTML = '<span>' + this.escapeHtml(name) + '</span>';
                        }
                        attachDiv.appendChild(chip);
                    }.bind(this));
                    messageDiv.appendChild(attachDiv);
                }

                messagesContainer.appendChild(messageDiv);

                // Smooth scroll to bottom
                this.scrollToBottom();

                this.messageCount++;
                this.dispatchEvent('messageAdded', { content: safeContent, isUser: isUser });

            } catch (error) {
                console.error('Failed to add message:', error);
                this.handleError('message_display_failed', 'Erro ao exibir mensagem');
            }
        },

        // Process message content with enhanced URL handling
        // V15.6: Smart Social Links — labels e ícones contextuais
        processMessageContent: function (content) {
            var container = document.createElement('div');
            var rawText = String(content === null || content === undefined ? '' : content);
            var urlRegex = /(^|[\s])(https?:\/\/[^\s<>"']+)/gi;
            var lastIdx = 0;
            var match;

            while ((match = urlRegex.exec(rawText)) !== null) {
                var prefixStart = match.index;
                var prefixText = match[1] || '';
                var candidateUrl = match[2];

                if (prefixStart > lastIdx) {
                    var beforeText = rawText.slice(lastIdx, prefixStart);
                    if (beforeText) {
                        container.appendChild(document.createTextNode(beforeText));
                    }
                }
                if (prefixText) {
                    container.appendChild(document.createTextNode(prefixText));
                }

                var safeHref = this.sanitizeHttpUrl(candidateUrl);
                if (safeHref) {
                    // V15.6: Detectar tipo de link e usar label/ícone contextual
                    var smartInfo = this.getSmartLinkLabel(safeHref);

                    // Create enhanced CTA button for URL
                    var ctaLink = document.createElement('a');
                    ctaLink.href = safeHref;
                    ctaLink.target = '_blank';
                    ctaLink.rel = 'noopener noreferrer';
                    ctaLink.className = 'lm-cta-button';

                    // Construção pura em DOM sem innerHTML
                    ctaLink.appendChild(document.createTextNode(smartInfo.label + ' '));
                    var iconEl = document.createElement('i');
                    var iconPrefix = smartInfo.brand ? 'fab' : 'fas';
                    iconEl.className = iconPrefix + ' ' + smartInfo.icon;
                    ctaLink.appendChild(iconEl);

                    // Track CTA clicks
                    ctaLink.addEventListener('click', this.trackEvent.bind(this, 'cta_clicked', { url: safeHref, type: smartInfo.type || 'link' }));

                    container.appendChild(ctaLink);
                } else {
                    container.appendChild(document.createTextNode(candidateUrl));
                }

                lastIdx = match.index + match[0].length;
            }

            if (lastIdx < rawText.length) {
                container.appendChild(document.createTextNode(rawText.slice(lastIdx)));
            }

            return container;
        },

        // V15.6: Detecta tipo de link e retorna ícone + label contextual
        getSmartLinkLabel: function (url) {
            var u = (url || '').toLowerCase();
            if (u.includes('wa.me') || u.includes('whatsapp') || u.includes('api.whatsapp'))
                return { icon: 'fa-whatsapp', label: 'Falar no WhatsApp', brand: true, type: 'whatsapp' };
            if (u.includes('instagram.com'))
                return { icon: 'fa-instagram', label: 'Ver Instagram', brand: true, type: 'instagram' };
            if (u.includes('facebook.com') || u.includes('fb.com'))
                return { icon: 'fa-facebook', label: 'Ver Facebook', brand: true, type: 'facebook' };
            if (u.includes('youtube.com') || u.includes('youtu.be'))
                return { icon: 'fa-youtube', label: 'Ver no YouTube', brand: true, type: 'youtube' };
            if (u.includes('tiktok.com'))
                return { icon: 'fa-tiktok', label: 'Ver TikTok', brand: true, type: 'tiktok' };
            if (u.includes('t.me/') || u.includes('telegram.me'))
                return { icon: 'fa-telegram', label: 'Abrir Telegram', brand: true, type: 'telegram' };
            if (u.includes('linkedin.com'))
                return { icon: 'fa-linkedin', label: 'Ver LinkedIn', brand: true, type: 'linkedin' };
            if (u.includes('checkout') || u.includes('hotmart') || u.includes('kiwify') || u.includes('eduzz') || u.includes('monetizze') || u.includes('braip') || u.includes('herospark'))
                return { icon: 'fa-shopping-cart', label: 'Finalizar Compra', brand: false, type: 'checkout' };
            if (u.includes('forms.gle') || u.includes('docs.google.com/forms') || u.includes('typeform.com') || u.includes('jotform.com'))
                return { icon: 'fa-file-alt', label: 'Abrir Formulário', brand: false, type: 'formulario' };
            return { icon: 'fa-external-link-alt', label: 'Acessar agora', brand: false, type: 'link' };
        },

        // Enhanced error handling
        handleError: function (errorType, message) {
            console.error('LinkMagico Widget Error (' + errorType + '):', message);

            this.showError(message || 'Ocorreu um erro inesperado.');

            if (this.config.onError) {
                this.config.onError(errorType, message);
            }

            this.trackEvent('error_occurred', {
                type: errorType,
                message: message
            });
        },

        showError: function (message) {
            var errorElement = document.getElementById('lm-error-message');
            var errorText = document.getElementById('lm-error-text');

            if (errorElement && errorText) {
                errorText.textContent = message;
                errorElement.style.display = 'block';

                // Auto-hide after 5 seconds
                setTimeout(this.hideError.bind(this), 5000);
            }
        },

        hideError: function () {
            var errorElement = document.getElementById('lm-error-message');
            if (errorElement) {
                errorElement.style.display = 'none';
            }
        },

        // Utility methods
        showTyping: function () {
            var typingIndicator = document.getElementById('lm-typing-indicator');
            if (typingIndicator) {
                typingIndicator.style.display = 'flex';
                this.scrollToBottom();
            }
        },

        hideTyping: function () {
            var typingIndicator = document.getElementById('lm-typing-indicator');
            if (typingIndicator) {
                typingIndicator.style.display = 'none';
            }
        },

        autoResizeInput: function (input) {
            if (input) {
                input.style.height = 'auto';
                input.style.height = Math.min(input.scrollHeight, 120) + 'px';
            }
        },

        updateCharCounter: function (input) {
            var counter = document.getElementById('lm-char-count');
            if (counter && input) {
                counter.textContent = input.value.length;

                // Change color based on usage
                var usage = input.value.length / this.security.maxMessageLength;
                if (usage > 0.9) {
                    counter.style.color = '#ef4444';
                } else if (usage > 0.7) {
                    counter.style.color = '#f59e0b';
                } else {
                    counter.style.color = '';
                }
            }
        },

        setInputState: function (enabled) {
            var input = document.getElementById('lm-message-input');
            var button = document.getElementById('lm-send-button');

            if (input) input.disabled = !enabled;
            if (button) button.disabled = !enabled;
        },

        scrollToBottom: function () {
            var messagesContainer = document.getElementById('lm-chat-messages');
            if (messagesContainer) {
                messagesContainer.scrollTop = messagesContainer.scrollHeight;
            }
        },

        hideBadge: function () {
            var badge = document.getElementById('lm-widget-badge');
            if (badge) {
                badge.style.display = 'none';
            }
        },

        limitMessages: function () {
            var messagesContainer = document.getElementById('lm-chat-messages');
            if (!messagesContainer) return;

            var messages = messagesContainer.querySelectorAll('.lm-message:not(.lm-welcome-message)');
            if (messages.length >= this.config.maxMessages) {
                var toRemove = messages.length - this.config.maxMessages + 1;
                for (var i = 0; i < toRemove; i++) {
                    if (messages[i]) {
                        messages[i].remove();
                    }
                }
            }
        },

        containsURL: function (text) {
            if (typeof text !== 'string') return false;
            return /(?:^|[\s])https?:\/\/[^\s<>"']+/.test(text);
        },

        isMobile: function () {
            return window.innerWidth <= this.sanitizeIntRange(this.config.mobileBreakpoint, 240, 1920, 768);
        },

        handleResize: function () {
            if (this.isOpen && this.isMobile()) {
                var overlay = document.getElementById('lm-widget-overlay');
                if (overlay) {
                    overlay.style.display = 'block';
                }
            }
        },

        escapeHtml: function (text) {
            if (text === null || text === undefined) return '';
            return String(text)
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#39;');
        },

        sanitizeDisplayText: function (text, maxLen, preserveNewlines) {
            if (text === null || text === undefined) return '';
            var str = String(text);
            if (preserveNewlines) {
                str = str.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
            } else {
                str = str.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
            }
            if (maxLen && str.length > maxLen) {
                str = str.slice(0, maxLen);
            }
            return str;
        },

        sanitizeHttpUrl: function (rawUrl) {
            if (typeof rawUrl !== 'string') return null;
            var trimmed = rawUrl.trim();
            if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001F\u007F\s<>"'`\\]/.test(trimmed)) {
                return null;
            }
            try {
                var parsed = new URL(trimmed);
                if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                    return parsed.href;
                }
            } catch (_) {}
            return null;
        },

        sanitizeAssetUrl: function (rawUrl) {
            if (typeof rawUrl !== 'string') return '';
            var trimmed = rawUrl.trim();
            if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001F\u007F\s<>"'`\\]/.test(trimmed)) {
                return '';
            }
            if (trimmed.indexOf('//') === 0) return '';
            if (trimmed.charAt(0) === '/') {
                if (trimmed.indexOf('..') !== -1) return '';
                if (/^\/(?:public\/|assets\/)?[a-zA-Z0-9_\-\/]+\.(?:png|jpe?g|svg|webp|gif)$/i.test(trimmed)) {
                    return trimmed;
                }
                return '';
            }
            var validHttp = this.sanitizeHttpUrl(trimmed);
            return validHttp || '';
        },

        sanitizeCssColor: function (rawColor, fallback) {
            if (typeof rawColor !== 'string') return fallback;
            var trimmed = rawColor.trim();
            if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(trimmed)) {
                return trimmed;
            }
            return fallback;
        },

        sanitizePosition: function (pos) {
            var allowed = { 'bottom-right': true, 'bottom-left': true, 'top-right': true, 'top-left': true };
            var val = typeof pos === 'string' ? pos.trim() : '';
            return allowed[val] ? val : 'bottom-right';
        },

        sanitizeIconClass: function (iconClass, fallback) {
            if (typeof iconClass !== 'string') return fallback;
            var trimmed = iconClass.trim();
            if (/^(?:fas|fab|far)\s+fa-[a-z0-9-]+(?:\s+fa-[a-z0-9-]+)*$/i.test(trimmed)) {
                return trimmed;
            }
            return fallback;
        },

        sanitizeIntRange: function (val, min, max, fallback) {
            var num = Number(val);
            if (!isFinite(num) || Math.floor(num) !== num) return fallback;
            if (num < min || num > max) return fallback;
            return num;
        },

        sanitizeCssValue: function (val, fallback) {
            if (typeof val !== 'string') return fallback;
            var trimmed = val.trim();
            if (!trimmed || trimmed.length > 200) return fallback;
            if (/[\u0000-\u001F\u007F<>{};]|expression\s*\(|javascript\s*:|vbscript\s*:|@import|url\s*\(/i.test(trimmed)) {
                return fallback;
            }
            return trimmed;
        },

        sanitizeCustomCss: function (css) {
            if (typeof css !== 'string') return '';
            if (!css.trim() || css.length > 10000) return '';
            if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]|[<>]|@import|expression\s*\(|javascript\s*:|vbscript\s*:|-moz-binding|behavior\s*:|data\s*:\s*(?:text\/|application\/|image\/svg)/i.test(css)) {
                return '';
            }
            return css;
        },

        // Analytics and tracking
        trackEvent: function (eventName, data) {
            if (!this.config.analytics) return;

            try {
                var eventData = {
                    event: eventName,
                    timestamp: Date.now(),
                    conversationId: this.conversationId,
                    version: this.version,
                    url: window.location.href,
                    userAgent: navigator.userAgent,
                    ...data
                };

                // Send to analytics endpoint (fire and forget)
                if (navigator.sendBeacon) {
                    navigator.sendBeacon(
                        this.config.apiBase + '/api/widget/analytics',
                        JSON.stringify(eventData)
                    );
                } else {
                    // Fallback for older browsers
                    fetch(this.config.apiBase + '/api/widget/analytics', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(eventData),
                        keepalive: true
                    }).catch(function () {
                        // Ignore analytics failures
                    });
                }
            } catch (error) {
                // Ignore analytics errors
            }
        },

        // Event system
        dispatchEvent: function (eventName, data) {
            try {
                var event = new CustomEvent('linkmagico:' + eventName, {
                    detail: data || {}
                });
                window.dispatchEvent(event);
            } catch (error) {
                // Fallback for older browsers
                var event = document.createEvent('CustomEvent');
                event.initCustomEvent('linkmagico:' + eventName, false, false, data || {});
                window.dispatchEvent(event);
            }
        },

        log: function () {
            if (this.config.debug) {
                console.log.apply(console, arguments);
            }
        },

        // Public API methods
        open: function () {
            this.openChat();
        },

        close: function () {
            this.closeChat();
        },

        toggle: function () {
            this.toggleChat();
        },

        sendMessage: function (message) {
            if (message && typeof message === 'string') {
                var input = document.getElementById('lm-message-input');
                if (input) {
                    input.value = message;
                    this.sendMessage();
                }
            }
        },

        updateConfig: function (newConfig) {
            this.config = this.mergeConfig(this.config, newConfig);

            // Re-inject styles with new config
            var existingStyles = document.getElementById('linkmagico-widget-styles');
            if (existingStyles) {
                existingStyles.textContent = this.getWidgetCSS();
            }
        },

        getState: function () {
            return {
                initialized: this.initialized,
                isOpen: this.isOpen,
                messageCount: this.messageCount,
                conversationId: this.conversationId,
                version: this.version,
                uptime: Date.now() - this.startTime
            };
        },

        destroy: function () {
            try {
                // Track destruction
                this.trackEvent('widget_destroyed');

                // Remove widget elements
                var container = document.getElementById('linkmagico-widget');
                if (container) {
                    container.remove();
                }

                // Remove styles
                var styles = document.getElementById('linkmagico-widget-styles');
                if (styles) {
                    styles.remove();
                }

                // Reset state
                this.initialized = false;
                this.isOpen = false;
                this.messageCount = 0;

                this.dispatchEvent('widgetDestroyed');

            } catch (error) {
                console.error('Failed to destroy widget:', error);
            }
        },

        // ===== SAFE PATCH - CALENDAR-V3-002: Calendário Visual Inline (Reforçado) =====

        // Buscar e renderizar slots em um container existente (usado pelo fallback crypto)
        fetchAndRenderSlots: function (container, hash, apiBase) {
            var self = this;
            console.log('📅 [CALENDAR-V3-003] Buscando slots com hash:', hash);
            fetch(apiBase + '/api/public/availability/' + encodeURIComponent(hash), {
                method: 'GET',
                headers: { 'Content-Type': 'application/json' }
            })
            .then(function (response) {
                if (!response.ok) throw new Error('HTTP ' + response.status);
                return response.json();
            })
            .then(function (data) {
                if (!data.success || !data.slots || data.slots.length === 0) {
                    container.innerHTML = '<div class="lm-cal-error">😕 Nenhum horário disponível no momento.<br>Tente novamente mais tarde.</div>';
                    return;
                }
                self._buildCalendarUI(container, data.slots, hash);
            })
            .catch(function (error) {
                console.error('❌ [CALENDAR-V3-003] Erro ao buscar slots:', error);
                container.innerHTML = '<div class="lm-cal-error">⚠️ Não foi possível carregar os horários.<br>Tente novamente.</div>';
            });
        },

        // Renderizar widget de calendário interativo dentro da mensagem do bot
        renderCalendarWidget: function () {
            var self = this;
            var container = document.createElement('div');
            container.className = 'lm-cal-container';
            container.id = 'lm-cal-' + Date.now();

            // Estado de loading
            container.innerHTML = '<div class="lm-cal-loading"><div class="lm-cal-spinner"></div><br>Carregando horários...</div>';

            // Determinar hash: prefere o armazenado via API ou config pública
            var hash = this.calendarHash || this.config.calendarHash || null;
            console.log('📅 [CALENDAR-V3-002] renderCalendarWidget chamado. calendarHash:', hash, '| shortCode:', this.config.shortCode || this.config.chatbotId || 'legacy');

            if (!hash && this.config.apiKey) {
                // SAFE PATCH - CALENDAR-V3-004: Fallback — gerar hash client-side
                // Usa o mesmo algoritmo do scheduling-manager.js: sha256("calendar_" + apiKey).hex().substring(0,16)
                try {
                    var self2 = this;
                    var apiBase2 = this.config.apiBase;
                    crypto.subtle.digest('SHA-256', new TextEncoder().encode('calendar_' + this.config.apiKey))
                        .then(function (buf) {
                            var hashHex = Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
                            var clientHash = hashHex.substring(0, 16);
                            self2.calendarHash = clientHash;
                            console.log('📅 [CALENDAR-V3-004] Hash gerado client-side:', clientHash);
                            // Buscar slots com o hash gerado — usa fetchAndRenderSlots agora definida
                            self2.fetchAndRenderSlots(container, clientHash, apiBase2);
                        })
                        .catch(function (err) {
                            console.warn('⚠️ [CALENDAR-V3-004] Crypto fallback falhou:', err.message);
                            container.innerHTML = '<div class="lm-cal-error">📅 Para agendar, entre em contato diretamente.</div>';
                        });
                    return container;
                } catch (cryptoErr) {
                    console.warn('⚠️ [CALENDAR-V3-004] Web Crypto não disponível:', cryptoErr.message);
                    container.innerHTML = '<div class="lm-cal-error">📅 Para agendar, entre em contato diretamente.</div>';
                    return container;
                }
            }

            if (!hash) {
                // Fallback final: sem hash e sem apiKey
                container.innerHTML = '<div class="lm-cal-error">📅 Para agendar, entre em contato diretamente.</div>';
                return container;
            }

            // Buscar slots disponíveis via API pública — usa fetchAndRenderSlots
            this.fetchAndRenderSlots(container, hash, this.config.apiBase);
            return container;
        },

        // Construir UI do calendário a partir dos slots retornados (construção pura via DOM, sem innerHTML)
        _buildCalendarUI: function (container, slots, hash) {
            var self = this;
            var slotsToShow = Array.isArray(slots) ? slots.slice(0, 5) : [];
            container.textContent = '';

            slotsToShow.forEach(function (day) {
                var dayDiv = document.createElement('div');
                dayDiv.className = 'lm-cal-day';

                var dayHeader = document.createElement('div');
                dayHeader.className = 'lm-cal-day-header';
                var cleanDayName = self.sanitizeDisplayText(day && day.dayName, 60);
                var cleanDateText = self.sanitizeDisplayText(self.formatCalDate(day && day.date), 40);
                dayHeader.textContent = '📅 ' + cleanDayName + ' — ' + cleanDateText;
                dayDiv.appendChild(dayHeader);

                var slotsWrap = document.createElement('div');
                slotsWrap.className = 'lm-cal-slots';

                var rawTimes = (day && Array.isArray(day.times)) ? day.times : [];
                var timesToShow = rawTimes.slice(0, 6);
                timesToShow.forEach(function (time) {
                    var cleanTime = self.sanitizeDisplayText(time, 40);
                    var cleanRawDate = self.sanitizeDisplayText(day && day.date, 40);
                    var btn = document.createElement('button');
                    btn.className = 'lm-cal-slot';
                    btn.setAttribute('data-date', cleanRawDate);
                    btn.setAttribute('data-time', cleanTime);
                    btn.setAttribute('data-dayname', cleanDayName);
                    btn.textContent = cleanTime;
                    slotsWrap.appendChild(btn);
                });

                if (rawTimes.length > 6) {
                    var moreSpan = document.createElement('span');
                    moreSpan.style.cssText = 'font-size:11px;color:#94a3b8;padding:4px;';
                    moreSpan.textContent = '+' + (rawTimes.length - 6) + ' mais';
                    slotsWrap.appendChild(moreSpan);
                }

                dayDiv.appendChild(slotsWrap);
                container.appendChild(dayDiv);
            });

            var confirmButton = document.createElement('button');
            confirmButton.className = 'lm-cal-confirm';
            confirmButton.id = 'lm-cal-confirm-btn';
            confirmButton.disabled = true;
            confirmButton.textContent = 'Selecione um horário acima';
            container.appendChild(confirmButton);

            // Estado de seleção
            var selectedDate = null;
            var selectedTime = null;
            var selectedDayName = null;

            // Bind eventos nos slots
            var slotButtons = container.querySelectorAll('.lm-cal-slot');
            slotButtons.forEach(function (btn) {
                btn.addEventListener('click', function () {
                    // Desselecionar anterior
                    var prev = container.querySelector('.lm-cal-slot-selected');
                    if (prev) prev.classList.remove('lm-cal-slot-selected');

                    // Selecionar este
                    btn.classList.add('lm-cal-slot-selected');
                    selectedDate = btn.getAttribute('data-date');
                    selectedTime = btn.getAttribute('data-time');
                    selectedDayName = btn.getAttribute('data-dayname');

                    // Habilitar botão de confirmação
                    var confirmBtn = container.querySelector('#lm-cal-confirm-btn');
                    if (confirmBtn) {
                        confirmBtn.disabled = false;
                        confirmBtn.textContent = '✅ Confirmar ' + selectedDayName + ' às ' + selectedTime;
                    }
                });
            });

            // Bind botão de confirmação
            var confirmBtn = container.querySelector('#lm-cal-confirm-btn');
            if (confirmBtn) {
                confirmBtn.addEventListener('click', function () {
                    if (!selectedDate || !selectedTime) return;
                    self.bookSlot(hash, selectedDate, selectedTime, selectedDayName, container);
                });
            }

            self.scrollToBottom();
        },

        // Formatar data para exibição amigável (2026-03-31 → 31/03)
        formatCalDate: function (dateStr) {
            try {
                var parts = dateStr.split('-');
                return parts[2] + '/' + parts[1];
            } catch (e) {
                return dateStr;
            }
        },

        // Confirmar agendamento via API pública
        bookSlot: function (hash, date, time, dayName, container) {
            var self = this;
            var confirmBtn = container.querySelector('#lm-cal-confirm-btn');
            if (confirmBtn) {
                confirmBtn.disabled = true;
                confirmBtn.textContent = 'Agendando...';
            }

            var payload = {
                date: date,
                time: time,
                name: 'Visitante',
                email: '',
                phone: '',
                leadId: this.leadId || null,
                notes: 'Agendado via widget'
            };

            // Tentar pegar dados do lead capturado
            try {
                var nameEl = document.getElementById('lm-lead-name');
                var emailEl = document.getElementById('lm-lead-email');
                var phoneEl = document.getElementById('lm-lead-phone');
                if (nameEl && nameEl.value) payload.name = nameEl.value.trim();
                if (emailEl && emailEl.value) payload.email = emailEl.value.trim();
                if (phoneEl && phoneEl.value) payload.phone = phoneEl.value.trim();
            } catch (e) { /* campos não disponíveis */ }

            fetch(this.config.apiBase + '/api/public/book/' + encodeURIComponent(hash), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            })
            .then(function (response) {
                if (!response.ok) throw new Error('HTTP ' + response.status);
                return response.json();
            })
            .then(function (data) {
                if (data.success) {
                    container.textContent = '';
                    var successBox = document.createElement('div');
                    successBox.className = 'lm-cal-success';
                    successBox.appendChild(document.createTextNode('✅ Agendamento confirmado!'));
                    successBox.appendChild(document.createElement('br'));
                    successBox.appendChild(document.createTextNode('📅 ' + self.sanitizeDisplayText(dayName, 60) + ' às ' + self.sanitizeDisplayText(time, 40)));
                    successBox.appendChild(document.createElement('br'));
                    successBox.appendChild(document.createElement('br'));
                    var noteSpan = document.createElement('span');
                    noteSpan.style.cssText = 'font-size:12px;color:#64748b;';
                    noteSpan.textContent = 'Nossa equipe entrará em contato para confirmar.';
                    successBox.appendChild(noteSpan);
                    container.appendChild(successBox);
                    self.trackEvent('calendar_booked', { date: date, time: time });
                    self.scrollToBottom();
                } else {
                    throw new Error(data.error || 'Erro ao agendar');
                }
            })
            .catch(function (error) {
                console.error('❌ [CALENDAR] Erro ao confirmar agendamento:', error);
                if (confirmBtn) {
                    confirmBtn.disabled = false;
                    confirmBtn.textContent = '⚠️ Erro — Tente novamente';
                    confirmBtn.style.background = '#ef4444';
                }
                self.trackEvent('calendar_book_error', { error: error.message });
            });
        }
    };

    // Expose widget to global scope
    window.LinkMagicoWidget = LinkMagicoWidget;

    // Function to run auto-initialization
    function runAutoInit() {
        if (LinkMagicoWidget.initialized) return;

        // Priority 1: Check for window.LinkMagicoWidgetConfig (recommended method)
        if (window.LinkMagicoWidgetConfig) {
            try {
                console.log('LinkMagico Widget: Initializing with window.LinkMagicoWidgetConfig');
                // Support both apiKey and apikey (lowercase)
                const config = window.LinkMagicoWidgetConfig;
                if (!config.apiKey && config.apikey) config.apiKey = config.apikey;

                LinkMagicoWidget.init(config);
                return;
            } catch (error) {
                console.error('Failed to auto-initialize LinkMagico Widget from window config:', error);
            }
        }

        // Priority 2: Check for data attributes
        var scripts = document.querySelectorAll('script[data-linkmagico-config]');
        if (scripts.length > 0) {
            try {
                var configScript = scripts[0];
                var config = JSON.parse(configScript.getAttribute('data-linkmagico-config'));
                console.log('LinkMagico Widget: Initializing with data-linkmagico-config');
                LinkMagicoWidget.init(config);
            } catch (error) {
                console.error('Failed to auto-initialize LinkMagico Widget from data attribute:', error);
            }
        }

        // Priority 3: carregar o assistente a partir de ?assistant=/?shortCode=/?chatbotId=
        if (assistantShortCode) {
          fetch((detectedServerDomain || window.location.origin) + '/api/assistant-config/' + encodeURIComponent(assistantShortCode))
            .then(function (response) {
              if (!response.ok) throw new Error('HTTP ' + response.status);
              return response.json();
            })
            .then(function (data) {
              if (!data || !data.success || !data.config) throw new Error('Configuração do assistente não encontrada');
              const config = data.config;
              config.shortCode = assistantShortCode;
              config.apiBase = detectedServerDomain || window.location.origin;
              if (!config.calendarHash) config.calendarHash = '';
              console.log('LinkMagico Widget: Initializing with assistant configuration');
              LinkMagicoWidget.init(config);
            })
            .catch(function (error) {
              console.error('LinkMagico Widget: falha ao carregar configuração do assistente:', error.message);
            });
          return;
        }
    }

    // Auto-initialize if config is provided
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', runAutoInit);
    } else {
        // DOM already ready, run immediately
        runAutoInit();
    }

    // Track page unload for analytics
    window.addEventListener('beforeunload', function () {
        if (LinkMagicoWidget.initialized) {
            LinkMagicoWidget.trackEvent('page_unload', {
                uptime: Date.now() - LinkMagicoWidget.startTime,
                messageCount: LinkMagicoWidget.messageCount
            });
        }
    });

    // AMD/CommonJS compatibility
    if (typeof define === 'function' && define.amd) {
        define(function () {
            return LinkMagicoWidget;
        });
    } else if (typeof module !== 'undefined' && module.exports) {
        module.exports = LinkMagicoWidget;
    }

})(window, document);