/**
 * 🔐 SISTEMA DE BACKUP AUTOMÁTICO DE LEADS - Link Mágico V8.0
 * 
 * Módulo extraído da refatoração Fase 5.
 * Gerencia backups automáticos de leads com:
 * - Backup diário automático
 * - Limpeza de backups antigos
 * - Restauração de backups
 */

const fs = require('fs');
const path = require('path');

const TENANTS_BASE_DIR = (baseDir = __dirname) => {
    const projectRoot = baseDir.includes('lib') ? path.resolve(baseDir, '..', '..') : baseDir;
    return path.resolve(projectRoot, 'data', 'tenants');
};

function validateTenantUuid(tenantUuid) {
    if (!tenantUuid || typeof tenantUuid !== 'string') {
        throw new Error('tenantUuid é obrigatório e deve ser uma string não vazia');
    }
    const trimmed = tenantUuid.trim();
    if (trimmed.length === 0) {
        throw new Error('tenantUuid é obrigatório e deve ser uma string não vazia');
    }
    if (trimmed.includes('..') || trimmed.includes('\0') || trimmed.includes(path.sep) || trimmed.includes('/') || trimmed.includes('\\')) {
        throw new Error('tenantUuid contém caracteres não permitidos');
    }
    return trimmed;
}

function resolveTenantPath(tenantUuid, baseDir = __dirname, ...relativeParts) {
    const safeUuid = validateTenantUuid(tenantUuid);
    const baseResolved = path.resolve(TENANTS_BASE_DIR(baseDir));
    const resolved = path.resolve(baseResolved, safeUuid, ...relativeParts);
    if (!resolved.startsWith(baseResolved + path.sep) && resolved !== baseResolved) {
        throw new Error('Caminho resolvido fora do diretório autorizado de tenants');
    }
    // Proteção contra symlinks: verificar se o caminho real (após seguir symlinks)
    // permanece dentro do diretório autorizado.
    try {
        const realPath = fs.realpathSync(resolved);
        if (!realPath.startsWith(baseResolved + path.sep) && realPath !== baseResolved) {
            throw new Error('Caminho real (após symlinks) fora do diretório autorizado de tenants');
        }
    } catch (realpathErr) {
        // Se o caminho não existe ainda, verificar componentes intermediários com lstatSync
        // para detectar symlinks que apontam para fora do diretório autorizado.
        let checkPath = baseResolved;
        const parts = [safeUuid, ...relativeParts];
        for (const part of parts) {
            checkPath = path.join(checkPath, part);
            try {
                const stat = fs.lstatSync(checkPath);
                if (stat.isSymbolicLink()) {
                    const realTarget = fs.realpathSync(checkPath);
                    if (!realTarget.startsWith(baseResolved + path.sep) && realTarget !== baseResolved) {
                        throw new Error('Symlink detectado apontando para fora do diretório autorizado de tenants');
                    }
                }
            } catch (lstatErr) {
                // Componente não existe ainda — seguir adiante
            }
        }
    }
    return resolved;
}

// ===== FUNÇÕES AUXILIARES =====

function getTenantBackupDirPath(tenantUuid, apiKey = null, baseDir = __dirname) {
    const dir = resolveTenantPath(tenantUuid, baseDir);
    const backupDir = path.join(dir, "backups");
    if (!fs.existsSync(backupDir)) {
        fs.mkdirSync(backupDir, { recursive: true });
    }
    return backupDir;
}

// ===== CLASSE PRINCIPAL =====

class LeadBackupSystem {
    /**
     * @param {Object} leadSystem - Instância do LeadCaptureSystem
     * @param {string} apiKey - Chave da API do tenant
     * @param {Object} deps - Dependências injetadas
     * @param {string} deps.baseDir - Diretório base para arquivos
     */
    constructor(leadSystem, apiKey, deps = {}) {
        if (!apiKey || typeof apiKey !== 'string' || apiKey.trim().length === 0) {
            throw new Error('LeadBackupSystem: apiKey é obrigatório e deve ser uma string não vazia');
        }
        if (!deps.tenantUuid) {
            throw new Error('LeadBackupSystem: tenantUuid é obrigatório em deps');
        }
        this.leadSystem = leadSystem;
        this.apiKey = apiKey;
        this.tenantUuid = validateTenantUuid(deps.tenantUuid);
        this.baseDir = deps.baseDir || __dirname;
        this.backupDir = getTenantBackupDirPath(this.tenantUuid, this.apiKey, this.baseDir);
        this.ensureBackupDirectory();
        this.maxBackups = 7; // Manter últimos 7 dias
        this.backupInterval = 24 * 60 * 60 * 1000; // 24 horas
        console.log(`🔐 Sistema de Backup Inicializado`);
        console.log(`📁 Diretório de backups: ${this.backupDir}`);

        // Fazer backup inicial
        this.createBackup("startup");

        // Agendar backup diário
        this.scheduleAutomaticBackups();
    }

    ensureBackupDirectory() {
        try {
            if (!fs.existsSync(this.backupDir)) {
                fs.mkdirSync(this.backupDir, { recursive: true });
                console.log(`📁 Diretório de backups criado: ${this.backupDir}`);
            }
        } catch (error) {
            console.error("❌ Erro ao criar diretório de backups:", error);
        }
    }

    createBackup(type = "manual") {
        try {
            const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
            const filename = `leads-backup-${type}-${timestamp}.json`;
            const backupPath = path.join(this.backupDir, filename);

            const backupData = {
                timestamp: new Date().toISOString(),
                type: type,
                leadsCount: this.leadSystem.leads.length,
                leads: this.leadSystem.leads
            };

            fs.writeFileSync(backupPath, JSON.stringify(backupData, null, 2));
            console.log(`✅ Backup criado: ${filename} (${this.leadSystem.leads.length} leads)`);

            // Limpar backups antigos
            this.cleanOldBackups();

            return { success: true, filename, path: backupPath };
        } catch (error) {
            console.error("❌ Erro ao criar backup:", error);
            return { success: false, error: error.message };
        }
    }

    cleanOldBackups() {
        try {
            const files = fs.readdirSync(this.backupDir)
                .filter(f => f.startsWith("leads-backup-"))
                .map(f => ({
                    name: f,
                    path: path.join(this.backupDir, f),
                    time: fs.statSync(path.join(this.backupDir, f)).mtime.getTime()
                }))
                .sort((a, b) => b.time - a.time);

            // Manter apenas os últimos maxBackups
            if (files.length > this.maxBackups) {
                const filesToDelete = files.slice(this.maxBackups);
                filesToDelete.forEach(file => {
                    fs.unlinkSync(file.path);
                    console.log(`🗑️ Backup antigo removido: ${file.name}`);
                });
            }
        } catch (error) {
            console.error("❌ Erro ao limpar backups antigos:", error);
        }
    }

    listBackups() {
        try {
            const files = fs.readdirSync(this.backupDir)
                .filter(f => f.startsWith("leads-backup-"))
                .map(f => {
                    const filePath = path.join(this.backupDir, f);
                    const stats = fs.statSync(filePath);
                    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
                    return {
                        filename: f,
                        timestamp: data.timestamp,
                        type: data.type,
                        leadsCount: data.leadsCount,
                        size: stats.size,
                        created: stats.mtime
                    };
                })
                .sort((a, b) => new Date(b.created) - new Date(a.created));

            return files;
        } catch (error) {
            console.error("❌ Erro ao listar backups:", error);
            return [];
        }
    }

    restoreBackup(filename) {
        try {
            const backupPath = path.join(this.backupDir, filename);

            if (!fs.existsSync(backupPath)) {
                return { success: false, error: "Backup não encontrado" };
            }

            const backupData = JSON.parse(fs.readFileSync(backupPath, "utf8"));

            // Criar backup do estado atual antes de restaurar
            this.createBackup("pre-restore");

            // Restaurar leads
            this.leadSystem.leads = backupData.leads;
            this.leadSystem.saveLeads();

            console.log(`✅ Backup restaurado: ${filename} (${backupData.leadsCount} leads)`);

            return {
                success: true,
                leadsCount: backupData.leadsCount,
                timestamp: backupData.timestamp
            };
        } catch (error) {
            console.error("❌ Erro ao restaurar backup:", error);
            return { success: false, error: error.message };
        }
    }

    scheduleAutomaticBackups() {
        const timer = setInterval(() => {
            console.log("⏰ Executando backup automático diário...");
            this.createBackup("daily");
        }, this.backupInterval);
        // Não manter o processo vivo apenas por este timer (útil em testes/dev);
        // em produção o servidor mantém o event loop ativo.
        if (timer && typeof timer.unref === 'function') timer.unref();

        console.log(`⏰ Backup automático agendado (a cada 24 horas)`);
    }

    setupShutdownHook() {
        const shutdown = () => {
            console.log("🛑 Servidor encerrando - Criando backup final...");
            this.createBackup("shutdown");
            process.exit(0);
        };

        process.on("SIGTERM", shutdown);
        process.on("SIGINT", shutdown);
    }
}

// ===== FACTORY FUNCTIONS =====

function getBackupSystem(leadSystem, apiKey, deps = {}) {
    return new LeadBackupSystem(leadSystem, apiKey, deps);
}

// ===== EXPORTS =====
module.exports = {
    LeadBackupSystem,
    getBackupSystem,
    getTenantBackupDirPath
};
