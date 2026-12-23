#!/usr/bin/env node
'use strict';



const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
    const a = { apply: false, confirm: false, down: false, db: null, databaseUrl: process.env.DATABASE_URL || null };
    for (let i = 0; i < argv.length; i++) {
        const k = argv[i];
        if (k === '--apply') a.apply = true;
        else if (k === '--confirm') a.confirm = true;
        else if (k === '--down') a.down = true;
        else if (k === '--db') a.db = argv[++i];
        else if (k === '--database-url') a.databaseUrl = argv[++i];
        else if (k === '--help' || k === '-h') a.help = true;
    }
    return a;
}

function log(...x) { console.log(...x); }

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        log('Uso: node tools/apply-canonical-assistants-migration.js [--db <arquivo.sqlite> | --database-url <url>] [--dry-run] [--apply --confirm] [--down]');
        process.exit(0);
    }

    const target = args.db || args.databaseUrl;
    if (!target) {
        log('ERRO: informe alvo explícito com --db <arquivo.sqlite> ou --database-url <url>.');
        log('Nenhum default aponta para produção. Abortando.');
        process.exit(2);
    }

    const migration = require('../lib/migrations/canonical-assistants');
    const mode = args.down ? 'down' : 'up';

    let db;
    let sqlite = false;

    try {
        if (args.db) {
            const Database = require('better-sqlite3');
            sqlite = true;
            db = new Database(args.db, { readonly: !args.apply });
        } else {
            const { Client } = require('pg');
            db = new Client({ connectionString: args.databaseUrl });
            await db.connect();
        }

        const migrationDb = sqlite
            ? {
                sqlite: db,
                query: async (text, params = []) => {
                    const sqliteQuery = text.replace(/\$(\d+)/g, '?');
                    const lower = sqliteQuery.toLowerCase().trimStart();
                    if (lower.startsWith('select') || lower.startsWith('pragma')) {
                        return { rows: db.prepare(sqliteQuery).all(params) };
                    }
                    const info = db.prepare(sqliteQuery).run(params);
                    return { rows: [{ id: info.lastInsertRowid }], changes: info.changes };
                }
            }
            : db;

        if (args.apply && !args.confirm) {
            log('ERRO: --apply exige --confirm explícito. Abortando (nada escrito).');
            process.exit(2);
        }

        if (args.apply && sqlite) {
            const bak = `${args.db}.canonical-backup-${Date.now()}.bak`;
            fs.copyFileSync(args.db, bak);
            log(`BACKUP SQLite: ${bak}`);
        } else if (args.apply && !sqlite) {
            log('BACKUP PostgreSQL: execute pg_dump antes. O snapshot interno também foi criado.');
        }

        let result;
        if (!args.apply && !sqlite) {
            await db.query('BEGIN TRANSACTION READ ONLY');
            try {
                result = mode === 'up'
                    ? await migration.up(migrationDb, { dryRun: true })
                    : await migration.down(migrationDb, { dryRun: true });
            } finally {
                try { await db.query('ROLLBACK'); } catch (_) {}
            }
        } else {
            result = mode === 'up'
                ? await migration.up(migrationDb, { dryRun: !args.apply })
                : await migration.down(migrationDb, { dryRun: !args.apply });
        }

        log(JSON.stringify({ mode, apply: !!args.apply, dryRun: !args.apply, ...result }, null, 2));
        if (!args.apply) log('DRY-RUN concluído: nada foi escrito.');
        if (args.apply && mode === 'up' && result.inserted === 0 && result.updated === 0 && result.attached === 0) {
            log('Sem linhas a backfillar (idempotente).');
        }
        process.exit(0);
    } catch (e) {
        log('ERRO:', e.message);
        process.exit(1);
    } finally {
        try {
            if (sqlite && db && typeof db.close === 'function') db.close();
            else if (db && typeof db.end === 'function') await db.end();
        } catch (_) {}
    }
}

main();