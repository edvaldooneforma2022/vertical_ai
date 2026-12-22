/**
 * 📚 SISTEMA DE GESTÃO DE CONHECIMENTO - Link Mágico
 * Permite adicionar múltiplas fontes de conhecimento além de URLs
 * 
 * SAFE PATCH - BUG-FAQ-003: Migrado para PostgreSQL como armazenamento principal
 * Mantém fallback para filesystem (compatibilidade com desenvolvimento local)
 * 
 * Fontes suportadas:
 * - URLs (web scraping)
 * - PDFs (upload)
 * - FAQs (CSV/JSON)
 * - Texto manual
 * - Documentos (TXT, MD)
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { assertSafeContainedPath } = require('./lib/chatbot-ownership');
const extract = require('extract-zip');

class KnowledgeBaseManager {
    constructor() {
        this.knowledgeBases = new Map();
        // Caminhos configuráveis via variável de ambiente, com fallback para o diretório local do projeto
        // Isso permite persistência em disco permanente do Render (Persistent Disk) ou outro armazenamento
        this.dataPath = process.env.LM_KNOWLEDGE_DATA_PATH || path.join(__dirname, 'data', 'knowledge');
        this.documentsPath = process.env.LM_DOCUMENTS_PATH || path.join(__dirname, 'data', 'documents');
        this.db = null;
        this.usePostgres = false;

        this.ensureDataDirectory();
        this.ensureDocumentsDirectory();

        // Tentar conectar ao PostgreSQL (lazy — será configurado pelo server.js)
        try {
            const { db, USE_POSTGRES } = require('./database');
            if (USE_POSTGRES && db) {
                this.db = db;
                this.usePostgres = true;
                console.log('📚 Knowledge Base: PostgreSQL conectado ✅');
            }
        } catch (err) {
            console.warn('📚 Knowledge Base: PostgreSQL não disponível, usando filesystem (fallback)');
        }

        // Carregar do filesystem como cache inicial (fallback)
        this.loadKnowledgeBases();

        console.log('📚 Sistema de Gestão de Conhecimento inicializado');
    }

    /**
     * Garantir que o diretório existe
     */
    ensureDataDirectory() {
        try {
            if (!fs.existsSync(this.dataPath)) {
                fs.mkdirSync(this.dataPath, { recursive: true });
            }
        } catch (err) {
            console.warn('📚 [Knowledge] Não foi possível criar diretório de dados:', err.message);
        }
    }

    /**
     * Garantir que o diretório de documentos existe (privado, não público)
     */
    ensureDocumentsDirectory() {
        try {
            if (!fs.existsSync(this.documentsPath)) {
                fs.mkdirSync(this.documentsPath, { recursive: true });
            }
        } catch (err) {
            console.warn('📚 [Knowledge] Não foi possível criar diretório de documentos:', err.message);
        }
    }

    /**
     * Carregar bases de conhecimento salvas (filesystem — fallback/cache)
     */
    loadKnowledgeBases() {
        try {
            if (!fs.existsSync(this.dataPath)) return;
            const files = fs.readdirSync(this.dataPath);

            for (const file of files) {
                if (file.endsWith('.json')) {
                    const filepath = path.join(this.dataPath, file);
                    const data = JSON.parse(fs.readFileSync(filepath, 'utf8'));
                    const chatbotId = file.replace('.json', '');
                    this.knowledgeBases.set(chatbotId, data);
                }
            }

            console.log(`📥 ${this.knowledgeBases.size} base(s) de conhecimento carregadas (filesystem)`);
        } catch (error) {
            console.error('❌ Erro ao carregar bases de conhecimento:', error);
        }
    }

    /**
     * === POSTGRESQL: Salvar KB no banco ===
     */
    async saveToPostgres(chatbotId) {
        if (!this.usePostgres || !this.db) return false;

        try {
            const kb = this.knowledgeBases.get(chatbotId);
            if (!kb) return false;

            const dataJson = JSON.stringify(kb);

            // UPSERT: INSERT ou UPDATE se já existe
            await this.db.query(
                `INSERT INTO tenant_knowledge (api_key, data, updated_at) 
                 VALUES ($1, $2, CURRENT_TIMESTAMP)
                 ON CONFLICT (api_key) 
                 DO UPDATE SET data = $2, updated_at = CURRENT_TIMESTAMP`,
                [chatbotId, dataJson]
            );

            console.log(`💾 [PostgreSQL] KB salva: ${chatbotId.substring(0, 8)}...`);
            return true;
        } catch (error) {
            console.error(`❌ [PostgreSQL] Erro ao salvar KB ${chatbotId.substring(0, 8)}:`, error.message);
            return false;
        }
    }

    /**
     * === POSTGRESQL: Carregar KB do banco ===
     */
    async loadFromPostgres(chatbotId) {
        if (!this.usePostgres || !this.db) return null;

        try {
            const result = await this.db.query(
                'SELECT data FROM tenant_knowledge WHERE api_key = $1',
                [chatbotId]
            );

            if (result.rows && result.rows.length > 0) {
                const data = typeof result.rows[0].data === 'string' 
                    ? JSON.parse(result.rows[0].data) 
                    : result.rows[0].data;
                
                // Atualizar cache em memória
                this.knowledgeBases.set(chatbotId, data);
                console.log(`📥 [PostgreSQL] KB carregada: ${chatbotId.substring(0, 8)}...`);
                return data;
            }
            return null;
        } catch (error) {
            console.error(`❌ [PostgreSQL] Erro ao carregar KB ${chatbotId.substring(0, 8)}:`, error.message);
            return null;
        }
    }

    /**
     * [FASE A.1] Resolver a chave de armazenamento real para uma chave de KB.
     * 
     * Suporta:
     * - Chave canônica "tenantUuid__assistantId" (novo padrão)
     * - Chave legada "shortCode" (compatibilidade com registros existentes)
     * 
     * Retorna a chave que deve ser usada para leitura/escrita no filesystem.
     * Para novas gravações, a chave canônica é sempre usada como fornecida.
     * Para leituras, tenta a chave canônica primeiro, depois a legada.
     */
    _resolveKbStorageKey(key) {
        if (typeof key !== 'string' || !key.trim()) {
            throw new Error('Identificador de KB inválido para resolução de armazenamento');
        }
        // Se já contém "__", é canônica — usar como está
        if (key.includes('__')) {
            return key;
        }
        // Verificar se arquivo legado existe para esta chave
        try {
            const legacyPath = path.join(this.dataPath, `${key}.json`);
            if (fs.existsSync(legacyPath)) {
                return key;
            }
        } catch (_) {}
        // Caso contrário, usar a chave como fornecida (pode ser nova canônica)
        return key;
    }

    /**
     * Validar e conter caminho de arquivo JSON da base de conhecimento em this.dataPath
     */
    _resolveSafeKbFilePath(chatbotId) {
        const storageKey = this._resolveKbStorageKey(chatbotId);
        if (typeof storageKey !== 'string' || !storageKey.trim()) {
            throw new Error('Identificador de chatbot inválido para base de conhecimento');
        }
        return assertSafeContainedPath(this.dataPath, `${storageKey}.json`);
    }

    _readKbFileSafely(chatbotId) {
        const filepath = this._resolveSafeKbFilePath(chatbotId);
        const noFollow = (fs.constants && typeof fs.constants.O_NOFOLLOW === 'number') ? fs.constants.O_NOFOLLOW : 0;
        const fd = fs.openSync(filepath, fs.constants.O_RDONLY | noFollow);
        try {
            return fs.readFileSync(fd, 'utf8');
        } finally {
            fs.closeSync(fd);
        }
    }

    _writeKbFileSafely(chatbotId, serializedJson) {
        this.ensureDataDirectory();
        const filepath = this._resolveSafeKbFilePath(chatbotId);
        const noFollow = (fs.constants && typeof fs.constants.O_NOFOLLOW === 'number') ? fs.constants.O_NOFOLLOW : 0;
        const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | noFollow;
        const fd = fs.openSync(filepath, flags, 0o600);
        try {
            fs.writeFileSync(fd, serializedJson, 'utf8');
        } finally {
            fs.closeSync(fd);
        }
    }

    /**
     * Recarregar base de conhecimento (PostgreSQL → filesystem → memória)
     */
    reloadKnowledgeBase(chatbotId) {
        try {
            this._resolveSafeKbFilePath(chatbotId);
        } catch (err) {
            console.warn('📚 [Knowledge] Caminho rejeitado no reloadKnowledgeBase:', err.message);
            return null;
        }

        // Prioridade 1: Tentar PostgreSQL (síncrono via cache — async no background)
        // Para manter compatibilidade com código síncrono existente, 
        // fazemos o load async em background e retornamos o cache
        if (this.usePostgres) {
            // Disparar reload async (atualiza cache para próxima chamada)
            this.loadFromPostgres(chatbotId).catch(err => {
                console.warn('📚 [Knowledge] Reload async falhou:', err.message);
            });
        }

        // Prioridade 2: Cache em memória (já carregado do PostgreSQL ou filesystem)
        if (this.knowledgeBases.has(chatbotId)) {
            return this.knowledgeBases.get(chatbotId);
        }

        // Prioridade 3: Filesystem (fallback seguro contra symlinks/traversal)
        try {
            const raw = this._readKbFileSafely(chatbotId);
            const data = JSON.parse(raw);
            this.knowledgeBases.set(chatbotId, data);
            return data;
        } catch (error) {
            if (!error || error.code !== 'ENOENT') {
                console.error(`❌ Erro ao recarregar base de conhecimento ${chatbotId}:`, error);
            }
        }

        return null;
    }

    /**
     * Salvar base de conhecimento (PostgreSQL + filesystem dual-write)
     */
    saveKnowledgeBase(chatbotId) {
        try {
            this._resolveSafeKbFilePath(chatbotId);
        } catch (err) {
            console.error('❌ [Knowledge] Caminho inválido bloqueado em saveKnowledgeBase:', err.message);
            return false;
        }

        const kb = this.knowledgeBases.get(chatbotId);
        if (!kb) return false;

        // Salvar no PostgreSQL (async, não bloqueia)
        if (this.usePostgres) {
            this.saveToPostgres(chatbotId).catch(err => {
                console.warn('📚 [Knowledge] Save PostgreSQL falhou, filesystem ok:', err.message);
            });
        }

        // Salvar no filesystem com revalidação de symlink e O_NOFOLLOW quando disponível
        try {
            this._writeKbFileSafely(chatbotId, JSON.stringify(kb, null, 2));
            return true;
        } catch (error) {
            console.warn('📚 [Knowledge] Save filesystem falhou:', error.message);
            return false;
        }
    }

    /**
     * Inicializar base de conhecimento para um chatbot
     */
    initializeKnowledgeBase(chatbotId, initialData = {}) {
        this._resolveSafeKbFilePath(chatbotId);
        if (!this.knowledgeBases.has(chatbotId)) {
            // SAFE PATCH - BUG-FAQ-002: Adicionar FAQs de exemplo na inicialização
            const exampleFaqs = [
                {
                    id: 'example_1',
                    question: 'Qual o horário de funcionamento?',
                    answer: 'Funcionamos de segunda a sexta, das 9h às 18h. Aos sábados, das 9h às 13h.',
                    category: 'geral',
                    addedAt: new Date().toISOString(),
                    active: true,
                    hits: 0,
                    isExample: true
                },
                {
                    id: 'example_2',
                    question: 'Quais as formas de pagamento aceitas?',
                    answer: 'Aceitamos PIX, cartão de crédito (até 12x), cartão de débito e boleto bancário.',
                    category: 'pagamento',
                    addedAt: new Date().toISOString(),
                    active: true,
                    hits: 0,
                    isExample: true
                },
                {
                    id: 'example_3',
                    question: 'Tem garantia ou política de reembolso?',
                    answer: 'Sim! Oferecemos garantia incondicional de 7 dias. Se não ficar satisfeito, devolvemos 100% do valor.',
                    category: 'garantia',
                    addedAt: new Date().toISOString(),
                    active: true,
                    hits: 0,
                    isExample: true
                }
            ];

            this.knowledgeBases.set(chatbotId, {
                chatbotId,
                sources: [],
                faqs: exampleFaqs,
                documents: [],
                manualEntries: [],
                lastUpdated: new Date().toISOString(),
                totalEntries: 3
            });

            console.log(`📚 [Knowledge] KB inicializada com 3 FAQs de exemplo para: ${chatbotId.substring(0, 8)}...`);
        }

        // Adicionar dados iniciais se fornecidos
        if (initialData.url) {
            this.addUrlSource(chatbotId, initialData.url, initialData.extractedData);
        }

        this.saveKnowledgeBase(chatbotId);
        return this.knowledgeBases.get(chatbotId);
    }

    /**
     * Adicionar fonte de URL
     */
    addUrlSource(chatbotId, url, extractedData) {
        this._resolveSafeKbFilePath(chatbotId);
        const kb = this.knowledgeBases.get(chatbotId);

        if (!kb) {
            this.initializeKnowledgeBase(chatbotId);
            return this.addUrlSource(chatbotId, url, extractedData);
        }

        const sourceId = crypto.randomBytes(8).toString('hex');

        const source = {
            id: sourceId,
            type: 'url',
            url,
            data: extractedData,
            addedAt: new Date().toISOString(),
            lastUpdated: new Date().toISOString(),
            active: true
        };

        kb.sources.push(source);
        kb.totalEntries++;
        kb.lastUpdated = new Date().toISOString();

        this.saveKnowledgeBase(chatbotId);

        console.log(`✅ URL adicionada à base de conhecimento: ${url}`);

        return source;
    }

    /**
     * Adicionar FAQ
     */
    addFAQ(chatbotId, question, answer, category = 'geral') {
        this._resolveSafeKbFilePath(chatbotId);
        const kb = this.knowledgeBases.get(chatbotId);

        if (!kb) {
            this.initializeKnowledgeBase(chatbotId);
            return this.addFAQ(chatbotId, question, answer, category);
        }

        const faqId = crypto.randomBytes(8).toString('hex');

        const faq = {
            id: faqId,
            question,
            answer,
            category,
            addedAt: new Date().toISOString(),
            active: true,
            hits: 0
        };

        kb.faqs.push(faq);
        kb.totalEntries++;
        kb.lastUpdated = new Date().toISOString();

        this.saveKnowledgeBase(chatbotId);

        console.log(`✅ FAQ adicionada: ${question.substring(0, 50)}...`);

        return faq;
    }

    /**
     * Adicionar múltiplas FAQs de uma vez
     */
    addMultipleFAQs(chatbotId, faqs) {
        this._resolveSafeKbFilePath(chatbotId);
        const addedFaqs = [];

        for (const faq of faqs) {
            const added = this.addFAQ(
                chatbotId,
                faq.question,
                faq.answer,
                faq.category || 'geral'
            );
            addedFaqs.push(added);
        }

        console.log(`✅ ${addedFaqs.length} FAQs adicionadas`);

        return addedFaqs;
    }

    /**
     * Adicionar documento de texto
     */
    addDocument(chatbotId, title, content, metadata = {}) {
        this._resolveSafeKbFilePath(chatbotId);
        const kb = this.knowledgeBases.get(chatbotId);

        if (!kb) {
            this.initializeKnowledgeBase(chatbotId);
            return this.addDocument(chatbotId, title, content, metadata);
        }

        const docId = crypto.randomBytes(8).toString('hex');

        const document = {
            id: docId,
            type: metadata.type || 'text',
            title,
            content,
            metadata,
            addedAt: new Date().toISOString(),
            active: true
        };

        kb.documents.push(document);
        kb.totalEntries++;
        kb.lastUpdated = new Date().toISOString();

        this.saveKnowledgeBase(chatbotId);

        console.log(`✅ Documento adicionado: ${title}`);

        return document;
    }

    /**
     * Adicionar entrada manual
     */
    addManualEntry(chatbotId, title, content, tags = []) {
        this._resolveSafeKbFilePath(chatbotId);
        const kb = this.knowledgeBases.get(chatbotId);

        if (!kb) {
            this.initializeKnowledgeBase(chatbotId);
            return this.addManualEntry(chatbotId, title, content, tags);
        }

        const entryId = crypto.randomBytes(8).toString('hex');

        const entry = {
            id: entryId,
            title,
            content,
            tags,
            addedAt: new Date().toISOString(),
            active: true
        };

        kb.manualEntries.push(entry);
        kb.totalEntries++;
        kb.lastUpdated = new Date().toISOString();

        this.saveKnowledgeBase(chatbotId);

        console.log(`✅ Entrada manual adicionada: ${title}`);

        return entry;
    }

    /**
     * Processar arquivo CSV de FAQs
     */
    parseFAQsFromCSV(csvContent) {
        const lines = csvContent.split('\n');
        const faqs = [];

        // Pular cabeçalho
        for (let i = 1; i < lines.length; i++) {
            const line = lines[i].trim();

            if (!line) continue;

            // Parse CSV simples (assumindo formato: pergunta,resposta,categoria)
            const parts = line.split(',');

            if (parts.length >= 2) {
                faqs.push({
                    question: parts[0].trim().replace(/^"|"$/g, ''),
                    answer: parts[1].trim().replace(/^"|"$/g, ''),
                    category: parts[2] ? parts[2].trim().replace(/^"|"$/g, '') : 'geral'
                });
            }
        }

        return faqs;
    }

    /**
     * Processar arquivo JSON de FAQs
     */
    parseFAQsFromJSON(jsonContent) {
        try {
            const data = JSON.parse(jsonContent);

            if (Array.isArray(data)) {
                return data;
            } else if (data.faqs && Array.isArray(data.faqs)) {
                return data.faqs;
            }

            return [];
        } catch (error) {
            console.error('❌ Erro ao parsear JSON:', error);
            return [];
        }
    }

    /**
     * Buscar na base de conhecimento
     */
    search(chatbotId, query, limit = 5) {
        const kb = this.knowledgeBases.get(chatbotId);

        if (!kb) {
            return [];
        }

        const results = [];
        const queryLower = query.toLowerCase();
        // ═══ FIX [KB-EXAMPLE-FILTER] — Não usar FAQs de exemplo como contexto ═══
        // FAQs genéricas (PIX, garantia 7 dias) contaminavam respostas de todos os tenants.
        // Feature flag: FEATURE_FILTER_EXAMPLE_FAQS (default: true)
        const _filterExamples = (process.env.FEATURE_FILTER_EXAMPLE_FAQS !== 'false');

        // Buscar em FAQs
        for (const faq of kb.faqs) {
            if (!faq.active) continue;
            if (_filterExamples && faq.isExample) continue;

            const questionLower = faq.question.toLowerCase();
            const answerLower = faq.answer.toLowerCase();

            if (questionLower.includes(queryLower) || answerLower.includes(queryLower)) {
                results.push({
                    type: 'faq',
                    score: this.calculateRelevanceScore(queryLower, questionLower),
                    data: faq
                });
            }
        }

        // Buscar em documentos
        for (const doc of kb.documents) {
            if (!doc.active) continue;

            const titleLower = doc.title.toLowerCase();
            const contentLower = doc.content.toLowerCase();

            if (titleLower.includes(queryLower) || contentLower.includes(queryLower)) {
                results.push({
                    type: 'document',
                    score: this.calculateRelevanceScore(queryLower, titleLower + ' ' + contentLower),
                    data: doc
                });
            }
        }

        // Buscar em entradas manuais
        for (const entry of kb.manualEntries) {
            if (!entry.active) continue;

            const titleLower = entry.title.toLowerCase();
            const contentLower = entry.content.toLowerCase();

            if (titleLower.includes(queryLower) || contentLower.includes(queryLower)) {
                results.push({
                    type: 'manual',
                    score: this.calculateRelevanceScore(queryLower, titleLower + ' ' + contentLower),
                    data: entry
                });
            }
        }

        // Ordenar por relevância e limitar resultados
        results.sort((a, b) => b.score - a.score);

        return results.slice(0, limit);
    }

    /**
     * 🔍 SAFE PATCH - KB-SMART-001: Busca inteligente por tokenização de palavras
     * Resolve o problema do search() original que usava .includes() com a frase inteira
     * e falhava com frases naturais como "o que é o link mágico?"
     * 
     * Algoritmo:
     * 1. Normaliza e tokeniza a mensagem do usuário em palavras individuais
     * 2. Normaliza e tokeniza as palavras-chave de cada FAQ
     * 3. Conta matches de palavras individuais
     * 4. Calcula score ponderado (match exato = 2pts, parcial = 1pt)
     * 5. Retorna resultados ordenados por score
     * 
     * @param {string} chatbotId
     * @param {string} query - Mensagem do usuário
     * @param {number} limit - Máximo de resultados
     * @returns {Array} Resultados com { type, score, data }
     */
    searchSmart(chatbotId, query, limit = 3) {
        try {
            const kb = this.knowledgeBases.get(chatbotId);
            if (!kb) return [];

            const results = [];

            // Normalizar: remover acentos, pontuação, lowercase
            const normalize = (str) => {
                return String(str || '')
                    .toLowerCase()
                    .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // remover acentos
                    .replace(/[^a-z0-9\s]/g, ' ') // remover pontuação
                    .replace(/\s+/g, ' ')
                    .trim();
            };

            // Tokenizar: separar em palavras, filtrar muito curtas
            const tokenize = (str) => {
                return normalize(str).split(' ').filter(w => w.length >= 2);
            };

            // Stop words em português (não contribuem para o match)
            const stopWords = new Set([
                'de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na', 'nos', 'nas',
                'um', 'uma', 'uns', 'umas', 'ou', 'se', 'ao', 'os', 'as',
                'por', 'para', 'com', 'que', 'me', 'te', 'eu', 'ele', 'ela',
                'voce', 'isso', 'esse', 'essa', 'ola', 'oi', 'bom', 'boa'
            ]);

            const queryTokens = tokenize(query).filter(w => !stopWords.has(w));

            if (queryTokens.length === 0) return [];

            // ═══ FIX [KB-EXAMPLE-FILTER] — Não usar FAQs de exemplo na busca inteligente ═══
            const _filterExamplesSmart = (process.env.FEATURE_FILTER_EXAMPLE_FAQS !== 'false');

            // Buscar em FAQs
            for (const faq of kb.faqs) {
                if (!faq.active) continue;
                if (_filterExamplesSmart && faq.isExample) continue;

                const questionTokens = tokenize(faq.question);
                const answerTokens = tokenize(faq.answer);

                let score = 0;
                let matchedWords = 0;

                for (const qToken of queryTokens) {
                    // Match exato na pergunta da FAQ = 3 pontos
                    if (questionTokens.includes(qToken)) {
                        score += 3;
                        matchedWords++;
                    }
                    // Match parcial na pergunta (token contém ou está contido) = 1.5 pontos
                    else if (questionTokens.some(qt => qt.includes(qToken) || qToken.includes(qt))) {
                        score += 1.5;
                        matchedWords++;
                    }
                    // Match na resposta = 0.5 pontos (menor peso)
                    else if (answerTokens.includes(qToken)) {
                        score += 0.5;
                    }
                }

                // Bonus: proporção de palavras do query que deram match
                const matchRatio = matchedWords / queryTokens.length;
                score = score * (0.5 + matchRatio * 0.5);

                // Bonus de especificidade: se uma palavra específica (>= 5 chars) deu match,
                // garante score mínimo de 3 (evita sub-pontuar "pagamento", "checkout", "whatsapp")
                if (matchedWords > 0 && score < 3) {
                    const hasSpecificMatch = queryTokens.some(qt => 
                        qt.length >= 5 && questionTokens.includes(qt)
                    );
                    if (hasSpecificMatch) {
                        score = Math.max(score, 3);
                    }
                }

                // Bonus de bigram: se 2+ palavras adjacentes do query AMBAS estão na FAQ,
                // isso indica intenção forte (ex: "link compra" → FAQ de checkout)
                for (let bi = 0; bi < queryTokens.length - 1; bi++) {
                    const w1InQ = questionTokens.includes(queryTokens[bi]) || 
                                  questionTokens.some(qt => qt.includes(queryTokens[bi]) || queryTokens[bi].includes(qt));
                    const w2InQ = questionTokens.includes(queryTokens[bi + 1]) || 
                                  questionTokens.some(qt => qt.includes(queryTokens[bi + 1]) || queryTokens[bi + 1].includes(qt));
                    if (w1InQ && w2InQ) {
                        score += 2;
                    }
                }

                if (score > 0) {
                    results.push({
                        type: 'faq',
                        score: Math.round(score * 100) / 100,
                        data: faq
                    });
                }
            }

            // Buscar em documentos
            for (const doc of kb.documents) {
                if (!doc.active) continue;

                const titleTokens = tokenize(doc.title);
                const contentTokens = tokenize(doc.content);

                let score = 0;
                for (const qToken of queryTokens) {
                    if (titleTokens.includes(qToken)) score += 2;
                    else if (contentTokens.includes(qToken)) score += 0.5;
                }

                if (score > 0) {
                    results.push({
                        type: 'document',
                        score: Math.round(score * 100) / 100,
                        data: doc
                    });
                }
            }

            // Buscar em entradas manuais
            for (const entry of kb.manualEntries) {
                if (!entry.active) continue;

                const titleTokens = tokenize(entry.title);
                const contentTokens = tokenize(entry.content);

                let score = 0;
                for (const qToken of queryTokens) {
                    if (titleTokens.includes(qToken)) score += 2;
                    else if (contentTokens.includes(qToken)) score += 0.5;
                }

                if (score > 0) {
                    results.push({
                        type: 'manual',
                        score: Math.round(score * 100) / 100,
                        data: entry
                    });
                }
            }

            // Ordenar por score decrescente
            results.sort((a, b) => b.score - a.score);

            console.log(`🔍 [KB-SMART] Query: "${query.substring(0, 50)}" → ${results.length} resultado(s), melhor score: ${results[0]?.score || 0}`);

            return results.slice(0, limit);

        } catch (err) {
            console.warn('⚠️ [KB-SMART] Erro na busca inteligente (fallback vazio):', err.message);
            return [];
        }
    }

    /**
     * Calcular score de relevância (simplificado)
     */
    calculateRelevanceScore(query, text) {
        const queryWords = query.split(/\s+/);
        let score = 0;

        for (const word of queryWords) {
            if (word.length < 3) continue;

            const regex = new RegExp(word, 'gi');
            const matches = text.match(regex);

            if (matches) {
                score += matches.length;
            }
        }

        return score;
    }

    /**
     * Obter toda a base de conhecimento
     */
    getKnowledgeBase(chatbotId) {
        return this.reloadKnowledgeBase(chatbotId) || null;
    }

    /**
     * Compilar contexto para o chatbot
     */
    compileContext(chatbotId, maxLength = 4000) {
        // Recarregar para garantir que pegamos as FAQs mais recentes
        const kb = this.reloadKnowledgeBase(chatbotId);

        if (!kb) {
            return '';
        }

        let context = '';

        // Adicionar FAQs
        // ═══ FIX [KB-EXAMPLE-FILTER] — Não compilar FAQs de exemplo no contexto da IA ═══
        const _filterExamplesCtx = (process.env.FEATURE_FILTER_EXAMPLE_FAQS !== 'false');
        const _activeFaqs = kb.faqs.filter(f => f.active && !(_filterExamplesCtx && f.isExample));

        if (_activeFaqs.length > 0) {
            context += '📋 PERGUNTAS FREQUENTES:\n\n';

            for (const faq of _activeFaqs) {
                const entry = `P: ${faq.question}\nR: ${faq.answer}\n\n`;

                if (context.length + entry.length > maxLength) break;

                context += entry;
            }
        }

        // Adicionar documentos
        if (kb.documents.length > 0 && context.length < maxLength) {
            context += '\n📄 DOCUMENTOS:\n\n';

            for (const doc of kb.documents.filter(d => d.active)) {
                const entry = `${doc.title}:\n${doc.content}\n\n`;

                if (context.length + entry.length > maxLength) break;

                context += entry;
            }
        }

        // Adicionar entradas manuais
        if (kb.manualEntries.length > 0 && context.length < maxLength) {
            context += '\n📝 INFORMAÇÕES ADICIONAIS:\n\n';

            for (const entry of kb.manualEntries.filter(e => e.active)) {
                const entryText = `${entry.title}:\n${entry.content}\n\n`;

                if (context.length + entryText.length > maxLength) break;

                context += entryText;
            }
        }

        // Adicionar dados de URLs
        if (kb.sources.length > 0 && context.length < maxLength) {
            context += '\n🌐 INFORMAÇÕES DO SITE:\n\n';

            for (const source of kb.sources.filter(s => s.active && s.type === 'url')) {
                if (source.data && source.data.textos) {
                    const textos = source.data.textos.slice(0, 10).join('\n');

                    if (context.length + textos.length > maxLength) break;

                    context += textos + '\n\n';
                }
            }
        }

        return context.substring(0, maxLength);
    }

    /**
     * Remover entrada
     */
    removeEntry(chatbotId, entryId, entryType) {
        this._resolveSafeKbFilePath(chatbotId);
        const kb = this.knowledgeBases.get(chatbotId) || this.reloadKnowledgeBase(chatbotId);

        if (!kb) return false;

        let removed = false;

        switch (entryType) {
            case 'faq':
                const faqIndex = kb.faqs.findIndex(f => f.id === entryId);
                if (faqIndex !== -1) {
                    kb.faqs.splice(faqIndex, 1);
                    removed = true;
                }
                break;

            case 'document':
                const docIndex = kb.documents.findIndex(d => d.id === entryId);
                if (docIndex !== -1) {
                    kb.documents.splice(docIndex, 1);
                    removed = true;
                }
                break;

            case 'manual':
                const entryIndex = kb.manualEntries.findIndex(e => e.id === entryId);
                if (entryIndex !== -1) {
                    kb.manualEntries.splice(entryIndex, 1);
                    removed = true;
                }
                break;

            case 'source':
                const sourceIndex = kb.sources.findIndex(s => s.id === entryId);
                if (sourceIndex !== -1) {
                    kb.sources.splice(sourceIndex, 1);
                    removed = true;
                }
                break;
        }

        if (removed) {
            kb.totalEntries--;
            kb.lastUpdated = new Date().toISOString();
            this.saveKnowledgeBase(chatbotId);
            console.log(`🗑️ Entrada removida: ${entryId}`);
        }

        return removed;
    }

    /**
     * Obter estatísticas
     */
    /**
     * Sanitizar nome de arquivo para prevenir path traversal
     */
    _safeFileName(name) {
        if (!name || typeof name !== 'string') return 'documento';
        const base = path.basename(name);
        return base.replace(/[^a-zA-Z0-9._-]/g, '_').substring(0, 100);
    }

    /**
     * Extrair texto de arquivo TXT
     */
    _extractTextFromTxt(buffer) {
        return buffer.toString('utf8');
    }

    /**
     * Extrair texto de arquivo PDF (extrator básico de streams de texto)
     * Não faz OCR — PDFs digitalizados (imagens) não terão texto extraível.
     */
    _extractTextFromPdf(buffer) {
        try {
            const content = buffer.toString('latin1');
            const textParts = [];
            // Buscar streams de texto entre ( ) ou [ ] no conteúdo PDF
            const textRegex = /\(([^()]{4,})/g;
            let match;
            while ((match = textRegex.exec(content)) !== null) {
                const candidate = match[1];
                // Filtrar apenas strings que parecem texto legível
                if (/^[\x20-\x7E\u00C0-\u024F\s.,;:!?\-"'()]+$/.test(candidate) && candidate.trim().length > 2) {
                    textParts.push(candidate.trim());
                }
            }
            if (textParts.length === 0) {
                return null; // Sem texto extraível (possível PDF digitalizado)
            }
            return textParts.join(' ');
        } catch (err) {
            console.warn('📚 [PDF] Erro na extração:', err.message);
            return null;
        }
    }

    /**
     * Extrair texto de arquivo DOCX (ZIP + document.xml)
     */
    async _extractTextFromDocx(buffer) {
        try {
            const tmpDir = fs.mkdtempSync(path.join(this.documentsPath, 'tmp-'));
            try {
                await extract(buffer, { dir: tmpDir });
                const docXmlPath = path.join(tmpDir, 'word', 'document.xml');
                if (!fs.existsSync(docXmlPath)) return null;
                const xml = fs.readFileSync(docXmlPath, 'utf8');
                // Extrair texto entre tags <w:t>...</w:t>
                const textMatches = xml.match(/<w:t[^>]*>([^<]*)<\/w:t>/g) || [];
                const texts = textMatches.map(m => {
                    const inner = m.replace(/<w:t[^>]*>/, '').replace(/<\/w:t>/, '');
                    return inner;
                });
                const result = texts.join(' ');
                return result || null;
            } finally {
                fs.rmSync(tmpDir, { recursive: true, force: true });
            }
        } catch (err) {
            console.warn('📚 [DOCX] Erro na extração:', err.message);
            return null;
        }
    }

    /**
     * Extrair texto de arquivo PPTX (ZIP + slide XMLs)
     */
    async _extractTextFromPptx(buffer) {
        try {
            const tmpDir = fs.mkdtempSync(path.join(this.documentsPath, 'tmp-'));
            try {
                await extract(buffer, { dir: tmpDir });
                const slidesDir = path.join(tmpDir, 'ppt', 'slides');
                if (!fs.existsSync(slidesDir)) return null;
                const slideFiles = fs.readdirSync(slidesDir).filter(f => f.endsWith('.xml'));
                let allText = [];
                for (const slideFile of slideFiles) {
                    const xml = fs.readFileSync(path.join(slidesDir, slideFile), 'utf8');
                    const textMatches = xml.match(/<a:t[^>]*>([^<]*)<\/a:t>/g) || [];
                    const texts = textMatches.map(m => {
                        const inner = m.replace(/<a:t[^>]*>/, '').replace(/<\/a:t>/, '');
                        return inner;
                    });
                    allText = allText.concat(texts);
                }
                const result = allText.join(' ');
                return result || null;
            } finally {
                fs.rmSync(tmpDir, { recursive: true, force: true });
            }
        } catch (err) {
            console.warn('📚 [PPTX] Erro na extração:', err.message);
            return null;
        }
    }

    /**
     * Extrair texto de arquivo baseado no MIME type
     * Retorna { texto, extraido: boolean, aviso: string|null }
     */
    async extractTextFromFile(buffer, mimeType, originalName) {
        const ext = path.extname(originalName || '').toLowerCase();
        let texto = null;
        let aviso = null;

        try {
            switch (mimeType) {
                case 'text/plain':
                case 'text/markdown':
                    texto = this._extractTextFromTxt(buffer);
                    break;
                case 'application/pdf':
                    texto = this._extractTextFromPdf(buffer);
                    if (!texto) aviso = 'PDF sem texto extraível (possível digitalização/imagem)';
                    break;
                case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
                    texto = await this._extractTextFromDocx(buffer);
                    break;
                case 'application/vnd.openxmlformats-officedocument.presentationml.presentation':
                    texto = await this._extractTextFromPptx(buffer);
                    break;
                default:
                    // Tentar por extensão se MIME não reconhecido
                    if (ext === '.txt' || ext === '.md') {
                        texto = this._extractTextFromTxt(buffer);
                    } else if (ext === '.pdf') {
                        texto = this._extractTextFromPdf(buffer);
                        if (!texto) aviso = 'PDF sem texto extraível';
                    } else if (ext === '.docx') {
                        texto = await this._extractTextFromDocx(buffer);
                    } else if (ext === '.pptx') {
                        texto = await this._extractTextFromPptx(buffer);
                    } else {
                        aviso = `Formato não suportado para extração automática: ${mimeType}`;
                    }
            }
        } catch (err) {
            aviso = `Erro ao extrair texto: ${err.message}`;
        }

        return { texto, extraido: !!texto && texto.length > 0, aviso };
    }

    /**
     * [FASE A.1] Validar e extrair texto de um arquivo enviado.
     * 
     * Validações de segurança:
     * - Tamanho máximo (10 MB)
     * - Extensão permitida
     * - MIME type informado pelo servidor
     * - Magic bytes/assinatura real do arquivo
     * - Estrutura interna compatível (ZIP para DOCX/PPTX)
     * - Proteção contra ZIP bomb (limites de descompactação)
     * 
     * Retorna { texto, extraido, aviso } ou lança erro se a validação falhar.
     */
    async _validateAndExtractFile(fileBuffer, originalName, mimeType, size) {
        // Validação de tamanho
        const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
        if (size > MAX_FILE_SIZE) {
            throw new Error(`Arquivo excede o limite de ${MAX_FILE_SIZE / (1024 * 1024)} MB`);
        }

        // Validação de extensão
        const allowedExtensions = ['.pdf', '.docx', '.pptx', '.txt', '.md'];
        const ext = path.extname(originalName || '').toLowerCase();
        if (!allowedExtensions.includes(ext)) {
            throw new Error(`Extensão não permitida: ${ext}. Formatos aceitos: ${allowedExtensions.join(', ')}`);
        }

        // Validação de MIME type
        const allowedMimeTypes = [
            'application/pdf',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            'text/plain',
            'text/markdown'
        ];
        if (!allowedMimeTypes.includes(mimeType)) {
            throw new Error(`Tipo MIME não permitido: ${mimeType}`);
        }

        // Validação de magic bytes / assinatura real do arquivo
        this._validateMagicBytes(fileBuffer, ext, mimeType, originalName);

        // Proteção contra ZIP bomb para DOCX/PPTX
        if (ext === '.docx' || ext === '.pptx') {
            this._validateZipBomb(fileBuffer);
        }

        // Extrair texto
        const { texto, extraido, aviso } = await this.extractTextFromFile(fileBuffer, mimeType, originalName);

        return { texto, extraido, aviso };
    }

    /**
     * [FASE A.1] Validar magic bytes / assinatura real do arquivo.
     * Rejeita arquivos falsificados (ex: .exe renomeado para .pdf).
     */
    _validateMagicBytes(buffer, ext, mimeType, originalName) {
        if (!buffer || buffer.length === 0) return; // Arquivo vazio é válido (será tratado na extração)

        const header = buffer.slice(0, 16);

        // PDF: %PDF-
        if (ext === '.pdf' || mimeType === 'application/pdf') {
            if (!header.toString('latin1').startsWith('%PDF')) {
                throw new Error(`Arquivo não é um PDF válido: magic bytes incompatíveis (${originalName})`);
            }
            return;
        }

        // DOCX/PPTX: ZIP (PK\x03\x04)
        if (ext === '.docx' || ext === '.pptx' ||
            mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
            mimeType === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') {
            const zipSignature = buffer.slice(0, 4);
            if (zipSignature[0] !== 0x50 || zipSignature[1] !== 0x4B ||
                zipSignature[2] !== 0x03 || zipSignature[3] !== 0x04) {
                throw new Error(`Arquivo não é um ZIP válido (DOCX/PPTX): magic bytes incompatíveis (${originalName})`);
            }
            return;
        }

        // TXT/MD: qualquer conteúdo é válido (texto)
        if (ext === '.txt' || ext === '.md' ||
            mimeType === 'text/plain' || mimeType === 'text/markdown') {
            return;
        }
    }

    /**
     * [FASE A.1] Validar proteção contra ZIP bomb para DOCX/PPTX.
     * Faz parsing básico dos headers ZIP locais para contar entradas
     * e estimar tamanho descompactado, sem dependências externas.
     */
    _validateZipBomb(buffer, maxEntries = 1000, maxUncompressedSize = 50 * 1024 * 1024) {
        // Assinatura ZIP local file header: PK\x03\x04
        if (buffer.length < 4) return;
        if (buffer[0] !== 0x50 || buffer[1] !== 0x4B ||
            buffer[2] !== 0x03 || buffer[3] !== 0x04) {
            return; // Não é ZIP, pular
        }

        let offset = 0;
        let entryCount = 0;
        let totalUncompressed = 0;

        try {
            while (offset + 30 <= buffer.length) {
                // Verificar assinatura do local file header
                if (buffer[offset] !== 0x50 || buffer[offset + 1] !== 0x4B ||
                    buffer[offset + 2] !== 0x03 || buffer[offset + 3] !== 0x04) {
                    break; // Fim dos headers locais ou não é ZIP válido
                }

                // Campos do local file header (little-endian):
                // offset+4: versão necessária
                // offset+6: flags (bit 3 = streaming, bit 11 = UTF-8)
                // offset+8: método de compressão (0 = store, 8 = deflate)
                // offset+10-13: data/hora
                // offset+14-17: CRC-32
                // offset+18-21: tamanho comprimido
                // offset+22-25: tamanho descompactado
                // offset+26-27: comprimento do nome do arquivo
                // offset+28-29: comprimento do campo extra

                const compressedSize = buffer.readUInt32LE(offset + 18);
                const uncompressedSize = buffer.readUInt32LE(offset + 22);
                const nameLength = buffer.readUInt16LE(offset + 26);
                const extraLength = buffer.readUInt16LE(offset + 28);

                entryCount++;
                if (entryCount > maxEntries) {
                    throw new Error(`ZIP excede limite de ${maxEntries} entradas`);
                }

                totalUncompressed += uncompressedSize;
                if (totalUncompressed > maxUncompressedSize) {
                    throw new Error(`ZIP excede limite de ${Math.floor(maxUncompressedSize / (1024 * 1024))} MB descompactado`);
                }

                // Avançar para o próximo local file header
                offset += 30 + nameLength + extraLength + compressedSize;
            }
        } catch (err) {
            if (err.message && err.message.includes('ZIP excede')) throw err;
            // Se der erro de parsing, não bloquear - a extração falhará depois
        }
    }

    /**
     * Adicionar documento a partir de arquivo enviado (upload)
     * Processa o arquivo, extrai texto e armazena na Knowledge Base.
     */
    async addDocumentFromFile(chatbotId, fileBuffer, originalName, mimeType, size) {
        this._resolveSafeKbFilePath(chatbotId);
        const kb = this.knowledgeBases.get(chatbotId);

        if (!kb) {
            this.initializeKnowledgeBase(chatbotId);
            return this.addDocumentFromFile(chatbotId, fileBuffer, originalName, mimeType, size);
        }

        // 1-4. Validar e extrair ANTES de gravar qualquer coisa
        const extraction = await this._validateAndExtractFile(fileBuffer, originalName, mimeType, size);

        // 5. Gravar arquivo fisicamente (privado)
        const safeName = this._safeFileName(originalName);
        const fileId = crypto.randomBytes(8).toString('hex');
        const storedFileName = `${fileId}_${safeName}`;
        const storedFilePath = path.join(this.documentsPath, storedFileName);
        try {
            fs.writeFileSync(storedFilePath, fileBuffer);
        } catch (writeErr) {
            throw new Error(`Falha ao armazenar arquivo: ${writeErr.message}`);
        }

        const docId = crypto.randomBytes(8).toString('hex');
        const document = {
            id: docId,
            type: 'document',
            title: this._safeFileName(originalName),
            content: extraction.texto || '',
            fileName: storedFileName,
            originalName: this._safeFileName(originalName),
            mimeType,
            size,
            extracted: extraction.extraido,
            extractionWarning: extraction.aviso || null,
            metadata: { source: 'upload' },
            addedAt: new Date().toISOString(),
            active: true
        };

        kb.documents.push(document);
        kb.totalEntries++;
        kb.lastUpdated = new Date().toISOString();

        this.saveKnowledgeBase(chatbotId);

        console.log(`✅ Documento processado: ${originalName} (extraído: ${extraction.extraido}, ${extraction.texto ? extraction.texto.length : 0} chars)`);

        return {
            document,
            textoExtraido: extraction.texto || null,
            extraido: extraction.extraido,
            aviso: extraction.aviso
        };
    }

    /**
     * Listar documentos de um assistente
     */
    getDocumentList(chatbotId) {
        const kb = this.knowledgeBases.get(chatbotId);
        if (!kb) return [];
        return kb.documents
            .filter(d => d.type === 'document' && d.active)
            .map(d => ({
                id: d.id,
                title: d.title,
                originalName: d.originalName,
                mimeType: d.mimeType,
                size: d.size,
                extracted: d.extracted,
                extractionWarning: d.extractionWarning,
                addedAt: d.addedAt,
                active: d.active
            }));
    }

    /**
     * Excluir documento de um assistente (remove arquivo físico e entrada da KB)
     */
    deleteDocument(chatbotId, docId) {
        this._resolveSafeKbFilePath(chatbotId);
        const kb = this.knowledgeBases.get(chatbotId);

        if (!kb) return false;

        const docIndex = kb.documents.findIndex(d => d.id === docId && d.type === 'document');
        if (docIndex === -1) return false;

        const doc = kb.documents[docIndex];

        // Remover arquivo físico se existir
        if (doc.fileName) {
            try {
                const filePath = path.join(this.documentsPath, doc.fileName);
                if (fs.existsSync(filePath)) {
                    fs.unlinkSync(filePath);
                }
            } catch (unlinkErr) {
                console.warn('📚 [Documento] Falha ao remover arquivo físico:', unlinkErr.message);
            }
        }

        kb.documents.splice(docIndex, 1);
        kb.totalEntries--;
        kb.lastUpdated = new Date().toISOString();

        this.saveKnowledgeBase(chatbotId);

        console.log(`🗑️ Documento removido: ${docId}`);
        return true;
    }

    /**
     * Substituir documento (excluir antigo + adicionar novo)
     */
    /**
     * [FASE A.1] Substituir documento de forma segura e atômica.
     * 
     * Fluxo obrigatório:
     * 1. Receber o novo arquivo
     * 2. Validar tamanho, extensão, MIME, magic bytes e estrutura
     * 3. Extrair o conteúdo
     * 4. Gravar o novo arquivo em caminho temporário seguro
     * 5. Persistir o novo registro na KB (memória + disco)
     * 6. Somente então remover o arquivo anterior
     * 
     * Se qualquer operação falhar antes da confirmação (passo 6):
     * - O documento anterior permanece disponível
     * - O conteúdo anterior continua recuperável
     * - O arquivo temporário é limpo
     * - A operação retorna erro claro
     */
    async replaceDocument(chatbotId, docId, fileBuffer, originalName, mimeType, size) {
        const kb = this.knowledgeBases.get(chatbotId);
        if (!kb) return null;

        const existingIndex = kb.documents.findIndex(d => d.id === docId && d.type === 'document');
        if (existingIndex === -1) return null;

        const existing = kb.documents[existingIndex];

        // 1-4. Validar e extrair o novo arquivo ANTES de tocar no anterior
        let newExtraction;
        try {
            newExtraction = await this._validateAndExtractFile(fileBuffer, originalName, mimeType, size);
        } catch (validationErr) {
            throw new Error(`Validação do novo documento falhou: ${validationErr.message}`);
        }

        // 5. Gravar novo arquivo em caminho temporário, depois renomear atomaticamente para o nome definitivo
        const fileId = crypto.randomBytes(8).toString('hex');
        const safeName = this._safeFileName(originalName);
        const finalFileName = `${fileId}_${safeName}`;
        const finalFilePath = path.join(this.documentsPath, finalFileName);
        const tmpFilePath = path.join(this.documentsPath, `tmp_${finalFileName}`);
        let tmpFileWritten = false;
        let finalFileWritten = false;
        try {
            fs.writeFileSync(tmpFilePath, fileBuffer);
            tmpFileWritten = true;
        } catch (writeErr) {
            throw new Error(`Falha ao gravar arquivo temporário: ${writeErr.message}`);
        }

        try {
            // Renomear temp -> definitivo (atômico no mesmo filesystem)
            try {
                fs.renameSync(tmpFilePath, finalFilePath);
                finalFileWritten = true;
            } catch (renameErr) {
                // Windows pode falhar se o destino já existe: copiar e remover o temp
                try {
                    fs.copyFileSync(tmpFilePath, finalFilePath);
                    fs.unlinkSync(tmpFilePath);
                    finalFileWritten = true;
                } catch (copyErr) {
                    throw new Error(`Falha ao promover arquivo temporário para definitivo: ${copyErr.message}`);
                }
            }
            tmpFileWritten = false; // temp já foi consumido pelo rename/copy+unlink

            // 6. Persistir novo registro na KB (memória)
            const newDocId = crypto.randomBytes(8).toString('hex');
            const newDocument = {
                id: newDocId,
                type: 'document',
                title: safeName,
                content: newExtraction.texto || '',
                fileName: finalFileName,
                originalName: this._safeFileName(originalName),
                mimeType,
                size,
                extracted: newExtraction.extraido,
                extractionWarning: newExtraction.aviso || null,
                metadata: { source: 'upload', replacedFrom: docId },
                addedAt: new Date().toISOString(),
                active: true
            };

            // Substituir na memória (até aqui, o anterior ainda está intacto)
            kb.documents[existingIndex] = newDocument;
            kb.lastUpdated = new Date().toISOString();

            // Salvar KB no disco
            try {
                this.saveKnowledgeBase(chatbotId);
            } catch (saveErr) {
                // Reverter memória se falhar ao salvar no disco
                kb.documents[existingIndex] = existing;
                // Tentar remover o arquivo definitivo recém-criado para não deixar órfão
                if (finalFileWritten) {
                    try { fs.unlinkSync(finalFilePath); } catch (_) {}
                }
                throw new Error(`Falha ao persistir KB no disco: ${saveErr.message}`);
            }

            // 7. Somente então remover o arquivo físico anterior
            if (existing.fileName && existing.fileName !== finalFileName) {
                try {
                    const oldFilePath = path.join(this.documentsPath, existing.fileName);
                    if (fs.existsSync(oldFilePath)) {
                        fs.unlinkSync(oldFilePath);
                    }
                } catch (unlinkErr) {
                    console.warn('📚 [Documento] Falha ao remover arquivo físico anterior:', unlinkErr.message);
                    // Não falhar a operação por isso - o novo já está persistido
                }
            }

            console.log(`🔄 Documento substituído com sucesso: ${docId} → ${newDocId}`);
            return {
                document: newDocument,
                textoExtraido: newExtraction.texto || null,
                extraido: newExtraction.extraido,
                aviso: newExtraction.aviso,
                replaced: true
            };
        } catch (persistErr) {
            // Limpar artefatos temporários em todos os caminhos de erro
            if (tmpFileWritten) {
                try { fs.unlinkSync(tmpFilePath); } catch (_) {}
            }
            if (finalFileWritten) {
                try { fs.unlinkSync(finalFilePath); } catch (_) {}
            }
            // Restaurar o documento anterior na memória se foi substituído
            if (kb.documents[existingIndex] && kb.documents[existingIndex].id !== docId) {
                kb.documents[existingIndex] = existing;
            }
            throw persistErr;
        }
    }

    getStats(chatbotId) {
        const kb = this.knowledgeBases.get(chatbotId);

        if (!kb) {
            return {
                totalEntries: 0,
                sources: 0,
                faqs: 0,
                documents: 0,
                manualEntries: 0
            };
        }

        return {
            totalEntries: kb.totalEntries,
            sources: kb.sources.filter(s => s.active).length,
            faqs: kb.faqs.filter(f => f.active).length,
            documents: kb.documents.filter(d => d.active).length,
            manualEntries: kb.manualEntries.filter(e => e.active).length,
            lastUpdated: kb.lastUpdated
        };
    }
}

// Instância global do gerenciador de conhecimento
const knowledgeBaseManager = new KnowledgeBaseManager();

module.exports = {
    knowledgeBaseManager
};
