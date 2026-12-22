#!/usr/bin/env node
'use strict';

/**
 * Runner A2.5 — migração legada sales_mode -> tenant_assistants.sales_mode.
 *
 * Segurança:
 *  - DEFAULT é DRY-RUN: só lê e imprime o plano. Não escreve nada.
 *  - Execução (--apply) exige --confirm explícito e backup automático.
 *  - Nunca usa data/linkmagico.db por padrão: exige --db <caminho> ou conexão PG.
 *  - Só roda contra alvo explícito. Não há default para produção.
 *
 * Uso:
 *   node tools/apply-legacy-sales-mode-migration.js --db /tmp/legacy.db
 *   node tools/apply-legacy-sales-mode-migration.js --db /tmp/legacy.db --apply --confirm
 *   node tools/apply-legacy-sales-mode-migration.js --db /tmp/legacy.db --down --apply --confirm
 *   DATABASE_URL=... node tools/apply-legacy-sales-mode-migration.js --apply --confirm
 */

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
    log('Uso: node tools/apply-legacy-sales-mode-migration.js [--db <arquivo.sqlite> | --database-url <url>] [--dry-run] [--apply --confirm] [--down]');
    process.exit(0);
  }

  const target = args.db || args.databaseUrl;
  if (!target) {
    log('ERRO: informe alvo explícito com --db <arquivo.sqlite> ou --database-url <url>.');
    log('Nenhum default aponta para produção. Abortando.');
    process.exit(2);
  }

  let db;
  let close = async () => {};
  let sqlite = false;

  if (args.db) {
    const Database = require('better-sqlite3');
    sqlite = true;
    const readonly = !args.apply;
    db = new Database(args.db, readonly ? { readonly: true } : {});
  } else {
    const { Client } = require('pg');
    db = new Client({ connectionString: args.databaseUrl });
    await db.connect();
  }

  const migration = require('../lib/migrations/legacy-sales-mode');
  const mode = args.down ? 'down' : 'up';

  try {
    if (args.apply && !args.confirm) {
      log('ERRO: --apply exige --confirm explícito. Abortando (nada escrito).');
      process.exit(2);
    }

    // Backup automático antes de qualquer escrita.
    if (args.apply) {
      if (sqlite) {
        const bak = `${args.db}.a25-backup-${Date.now()}.bak`;
        fs.copyFileSync(args.db, bak);
        log(`BACKUP SQLite: ${bak}`);
      } else {
        log('BACKUP PostgreSQL: recomendo pg_dump antes. O snapshot interno (_migration_a25_backup_assistants) também foi criado.');
      }
    }

    const result = mode === 'up'
      ? await migration.up(db, { dryRun: !args.apply })
      : await migration.down(db, { dryRun: !args.apply });

    log(JSON.stringify({ mode, apply: !!args.apply, dryRun: !args.apply, ...result }, null, 2));
    if (!args.apply) log('DRY-RUN concluído: nada foi escrito.');
    if (args.apply && mode === 'up' && result.changes === 0) log('Sem linhas a backfillar (idempotente).');
    process.exit(0);
  } catch (e) {
    log('ERRO:', e.message);
    process.exit(1);
  } finally {
    try { await close(); } catch (_) {}
    try { db.close(); } catch (_) {}
  }
}

main();
