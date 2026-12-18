# AUDITORIA DE ISOLAMENTO MULTI-TENANT — LeadCaptureSystem

**Projeto:** `C:\Users\edval\vertical_ai` | **Branch:** `main` | **Escopo:** LEITURA SOMENTE
**Data:** 2026-12-17 | **Auditor:** Kilo

---

## Resumo Executivo

O sistema de isolamento multi-tenant do `LeadCaptureSystem` está **parcialmente implementado**. A camada de validação de credencial (`api-key-manager.js` V2) e a função `generateAIResponse()` contêm defesa em profundidade com `tenantId` obrigatório (fail-closed). No entanto, existem **divergências críticas**: (1) ausência de constraint UNIQUE em `api_keys.key_value`/`key_hash`, permitindo chaves duplicadas entre tenants; (2) validação V1 usa `rows[0]` (primeira correspondência) sem detecção de ambiguidade; (3) caminhos de persistência JSON são indexados por `apiKey` e não por `tenantUuid`, o que permite colisão de arquivos entre tenants se houver chaves duplicadas; (4) `tenant_uuid` é coluna denormalizada e opcional em algumas tabelas; (5) `audit_logs` aceita `tenant_id` nulo sem FK de aplicação.

---

## Metodologia

Auditoria READ-ONLY em 7 blocos (A–G). Não houve edição de arquivos, execução de servidor, acesso a banco de dados ou ambiente de produção. Evidências extraídas exclusivamente por leitura estática de código-fonte. Classificações:

- **COMPROVADO** — evidência direta no código atende ao requisito de isolamento.
- **PARCIALMENTE COMPROVADO** — mecanismo existe mas possui lacunas ou depende de pré-condições não garantidas.
- **NÃO COMPROVADO** — mecanismo ausente ou insuficiente.
- **DIVERGÊNCIA** — comportamento observado contradiz o princípio de isolamento.

---

## Bloco A — Identidade Canônica do Tenant

**Classificação: COMPROVADO**

### Evidências

| Item | Arquivo:Linha | Descrição |
|------|--------------|-----------|
| Chave primária de tenant | `database.js:196-201` | `tenants.id` = UUID (Postgres) / TEXT (SQLite), PRIMARY KEY |
| Coluna tenant_uuid | `database.js:215-231` | `ALTER TABLE ... ADD COLUMN tenant_uuid ... REFERENCES tenants(id)` em todas as tabelas principais |
| Validação canônica | `api-key-manager.js:189-221` | `verifyCredentialAndTenantInDb()` valida credencial V1/V2 + status ativo em `tenants(id)` |
| Retorno de tenantId | `api-key-manager.js:362-373` | `validateKey()` retorna `tenantId` de `keyResult.tenantId` (canônico = `tenants.id`) |
| Adaptador server.js | `server.js:4087-4119` | `validateApiKey()` expõe `tenant.id = result.tenantId` |
| getLeadSystem fail-closed | `server.js:2364-2388` | Exige `apiKey` e `tenantId` não vazios; cache key `JSON.stringify([tenantId, apiKey])`; rejeita tenant divergente no cache (2379-2381) |
| generateAIResponse defesa | `server.js:6917-6921` | `tenantId` e `identityKey` obrigatórios; lança `IDENTITY_ERROR` se ausentes |

### Nota sobre tenant_uuid
`tenant_uuid` é uma **cópia denormalizada** criada via migrations (`ALTER TABLE ... ADD COLUMN tenant_uuid REFERENCES tenants(id)`), não um UUID independente. A identidade canônica permanece `tenants.id`.

---

## Bloco B — Arquitetura de Cache

**Classificação: PARCIALMENTE COMPROVADO**

### Evidências

| Item | Arquivo:Linha | Descrição |
|------|--------------|-----------|
| Cache por par [tenantId, apiKey] | `server.js:2372` | `cacheKey = JSON.stringify([tenantId, apiKey])` — isola por tenant+key |
| Rejeição de tenant divergente | `server.js:2376-2381` | Cache hit com `sys.tenantUuid !== tenantId` lança erro |
| recarregamento seletivo | `server.js:2397-2411` | `reloadTenantAppointmentsCache(tenantUuid)` atualiza apenas singletons com `tenantUuid` exato |
| Cache interno LeadCaptureSystem | `server.js:1822-1825` | `this._cache` com TTL 5s, mas não explicitamente chaveado por tenant (implícito via file path por apiKey) |
| Singleton compartilhado | `server.js:2385-2387` | `new LeadCaptureSystem(apiKey, tenantId)` — instância separada por par (tenantId, apiKey) |

### Lacuna
O `_cache` interno de `LeadCaptureSystem` é populado a partir de `leadsFilePath` (derivado de `apiKey`), não de `tenantUuid`. Se dois tenants compartilharem o mesmo `apiKey` (possível por falta de UNIQUE — veja Bloco F), compartilharão cache e arquivo JSON.

---

## Bloco C — generateAIResponse() Call Graph

**Classificação: COMPROVADO**

### Evidências

| Item | Arquivo:Linha | Descrição |
|------|--------------|-----------|
| Assinatura da função | `server.js:6917` | `generateAIResponse(userMessage, pageData, conversationHistory, instructions, leadId, apiKey, chatbotId, tenantId, identityKey)` |
| Defesa fail-closed | `server.js:6919-6921` | `if (!tenantId || !identityKey) throw new Error('IDENTITY_ERROR: tenantId e identityKey são obrigatórios')` |
| Call site 1 (chat-universal) | `server.js:9434` | `generateAIResponse(message, ..., apiKey, robotName, tenantId, identityKey)`; `tenantId = req.cliente?.id` (linha 9249, autenticado) |
| Call site 2 (process-chat-inteligente) | `server.js:10582` | `generateAIResponse(message, ..., apiKey, robotName, tenantId, identityKey)`; `tenantId = req.cliente?.id` (linha 10043, autenticado) |
| Outros arquivos (legado/cópia) | `server antes.js:476,714`; `server-melhorado.js:1742,2064,2150`; `server-new.js:1740,2062,2148` | Assinaturas antigas sem `tenantId`/`identityKey` — cópias não usadas pelo server principal |

### Fluxo de validação upstream
Ambos os call sites ativos derivam `tenantId` de `req.cliente?.id` (populado pelo middleware de autenticação anterior) e passam `apiKey` validado via `getLeadSystem(apiKey, tenantId)` (linhas 9254, 10050). O `generateAIResponse` revalida `tenantId` + `identityKey` internamente (defesa em profundidade).

---

## Bloco D — Caminhos de Persistência JSON

**Classificação: PARCIALMENTE COMPROVADO**

### Evidências

| Item | Arquivo:Linha | Descrição |
|------|--------------|-----------|
| Caminho de leads | `server.js:1795-1802` / `lib/leads/lead-capture.js:19-28` | `getTenantLeadsFilePath(apiKey)` → `data/tenants/leads-${apiKey}.json` |
| Caminho de agendamentos | `server.js:1805-1811` / `lib/leads/lead-capture.js:30-37` | `getTenantAppointmentsFilePath(apiKey)` → `data/tenants/appointments-${apiKey}.json` |
| Caminho de backup | `server.js:2419-2436` | `getTenantBackupDirPath(apiKey)` → `data/tenants/${apiKey}/backups` |
| saveLeads com tenantUuid | `lib/leads/lead-capture.js:161-178` | `saveLeads(tenantUuid = null)` passa `effectiveTenantUuid` apenas para PostgreSQL (`DatabaseHelpers.saveLead(..., effectiveTenantUuid)`); gravação JSON ignora tenantUuid |
| saveAppointments sem tenant | `lib/leads/lead-capture.js:350-369` | `saveAppointments()` não recebe `tenantUuid`; salva por `apiKey` em PostgreSQL e JSON |
| addLead/updateLeadConversation | `lib/leads/lead-capture.js:200-231` | Chamam `saveLeads()` sem tenantUuid → depende de `this.tenantUuid` do construtor |

### Lacuna crítica
Todos os caminhos de arquivo JSON são indexados por **`apiKey`**, não por `tenantUuid`. Se dois tenants possuírem o mesmo `apiKey` (possível por falta de UNIQUE — Bloco F), lerão/gravarão no **mesmo arquivo JSON**, violando o isolamento. O parâmetro `tenantUuid` existe em `saveLeads()` mas é ignorado na gravação JSON.

---

## Bloco E — Fonte de Verdade do Banco de Dados

**Classificação: PARCIALMENTE COMPROVADO**

### Evidências

| Item | Arquivo:Linha | Descrição |
|------|--------------|-----------|
| Seleção de engine | `database.js:16` | `USE_POSTGRES = process.env.DATABASE_URL || process.env.USE_POSTGRES === 'true'` |
| Driver PostgreSQL | `database.js:47-52` | `pg.Pool` com `connectionString: process.env.DATABASE_URL` |
| Driver SQLite | `database.js:83-121` | `better-sqlite3` com camada de compatibilidade (query/run) |
| tenant_uuid em tabelas | `database.js:215-231` | `ALTER TABLE ... ADD COLUMN tenant_uuid ... REFERENCES tenants(id)` em `api_keys`, `chatbots`, `whatsapp_settings`, `short_urls`, `tenant_leads`, `tenant_appointments`, `crm_*`, `audit_logs`, etc. |
| Abstração de consulta | `database.js:99-109` | `query()` unificado para pg e sqlite, retornando `{ rows: [...] }` |

### Limitação (READ-ONLY)
Não foi possível confirmar qual engine está ativa em **produção** (não há acesso a variáveis de ambiente `.env` nem ao ambiente de produção). O código suporta ambos, mas a seleção depende de `DATABASE_URL` / `USE_POSTGRES`.

---

## Bloco F — Unicidade e Concorrência de API Keys

**Classificação: NÃO COMPROVADO / DIVERGÊNCIA**

### Evidências

| Item | Arquivo:Linha | Descrição |
|------|--------------|-----------|
| Sem UNIQUE em api_keys | `database.js:203-212` | Tabela `api_keys`: `id`, `tenant_id`, `key_value`, `key_hash`, `active`, `created_at` — **nenhum UNIQUE constraint** em `key_value` ou `key_hash` |
| V1: primeira correspondência | `api-key-manager.js:103-120` | Consulta `SELECT * FROM api_keys WHERE key_value = $1` (ou hash); usa `rows[0]` (linha 120) — se houver duplicatas, valida apenas a primeira |
| V2: primeira correspondência | `api-key-manager.js:49-98` | Itera `rows` com `bcrypt.compare`; retorna no **primeiro match**; não detecta ambiguidade (múltiplas chaves válidas para o mesmo raw key) |
| createKey sem dup check | `api-key-manager.js:247-293` | `createKey()` não verifica existência de chave duplicada antes de inserir |
| Sem transação/lock | `api-key-manager.js:223-419` | Nenhuma transação ou bloqueio de banco em operações de criação/validação de chave |

### Impacto
Se duas linhas de `api_keys` tiverem o mesmo `key_value` (ou `key_hash`), a validação retorna o tenant da **primeira linha**. Uma requisição com aquela chave seria atendida com o contexto do tenant errado, permitindo **ataque de confundição de tenant (tenant confusion)**. Isso invalida diretamente o isolamento do Bloco D (arquivos JSON compartilhados por apiKey) e Bloco B (cache compartilhado).

---

## Bloco G — audit_logs

**Classificação: PARCIALMENTE COMPROVADO**

### Evidências

| Item | Arquivo:Linha | Descrição |
|------|--------------|-----------|
| Tabela audit_logs | `lib/audit-logger.js:134-151` | `id TEXT PRIMARY KEY`, `tenant_id TEXT`, `action TEXT NOT NULL`, ... |
| Índice por tenant | `lib/audit-logger.js:156` | `CREATE INDEX IF NOT EXISTS idx_audit_tenant ON audit_logs(tenant_id)` |
| tenant_id opcional | `lib/audit-logger.js:182-202` | `log(action, data)` aceita `data.tenantId`; `tenantId: data.tenantId || null` — pode ser nulo |
| tenant_uuid (DDL) | `database.js:231` | `ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS tenant_uuid ... REFERENCES tenants(id)` |
| Uso em LGPD | `lib/lgpd-consent.js:188-190, 337-339, 489-491` | Chama `auditLogger.log('lgpd.consent_recorded', { tenantId: ... })` com tenantId explícito |
| Uso em admin | `lib/admin-routes-v8.js:204-247` | `auditLogger.log('admin.flag_enabled/disabled', { ... })` — sem tenantId visível nos trechos lidos |

### Lacuna
`tenant_id` é **opcional** e pode ser `null` na gravação. Não há FK de aplicação nem validação que obrigue o preenchimento de `tenantId` em todas as chamadas de `log()`. Logs sem tenantId não são atribuíveis a um tenant específico, comprometendo a rastreabilidade multi-tenant de auditoria.

---

## Matriz de Riscos Consolidada

| Bloco | Classificação | Risco Principal | Severidade |
|-------|--------------|-----------------|------------|
| A — Identidade canônica | COMPROVADO | Nenhum identificado | Baixa |
| B — Cache | PARCIALMENTE COMPROVADO | Compartilhamento de cache se apiKey duplicado | Média |
| C — generateAIResponse | COMPROVADO | Nenhum identificado (call sites atuais validam tenantId) | Baixa |
| D — Persistência JSON | PARCIALMENTE COMPROVADO | Arquivos JSON compartilhados entre tenants com mesma apiKey | Alta |
| E — Fonte de verdade | PARCIALMENTE COMPROVADO | Engine de produção não confirmada; tenant_uuid opcional | Média |
| F — Unicidade de chave | NÃO COMPROVADO / DIVERGÊNCIA | Chaves duplicadas → confundição de tenant (ataque direto ao isolamento) | Crítica |
| G — audit_logs | PARCIALMENTE COMPROVADO | tenant_id nulo; logs não atribuíveis | Média |

---

## Conclusão

O isolamento multi-tenant do `LeadCaptureSystem` está **funcionalmente presente na camada de aplicação** (`getLeadSystem`, `validateApiKey` V2, `generateAIResponse` com `tenantId` obrigatório), mas **não está blindado na camada de dados**:

1. **Bloco F é o ponto mais crítico**: ausência de `UNIQUE` em `api_keys.key_value`/`key_hash` e validação `rows[0]` (V1) / primeiro match (V2) permitem que uma única chave seja associada a múltiplos tenants, quebrando o isolamento em toda a cadeia (cache, JSON, PostgreSQL).
2. **Bloco D agrava o problema**: caminhos de arquivo JSON indexados por `apiKey` (não `tenantUuid`) significam que chaves duplicadas → arquivos compartilhados → vazamento de leads/agendamentos entre tenants.
3. **Blocos B, E, G** têm lacunas menores que devem ser corrigidas em seguida.

**Recomendações prioritárias (não implementadas, escopo READ-ONLY):**
- Adicionar `UNIQUE` constraint em `api_keys.key_value` e `api_keys.key_hash`.
- Alterar validação V1 para rejeitar quando `rows.length > 1` (ambiguidade) e V2 para detectar múltiplos matches válidos.
- Alterar `getTenantLeadsFilePath` / `getTenantAppointmentsFilePath` / `getTenantBackupDirPath` para usar `tenantUuid` em vez de (ou além de) `apiKey`.
- Tornar `tenant_id` NOT NULL em `audit_logs` com validação de aplicação.
- Confirmar engine ativa em produção (`DATABASE_URL` / `USE_POSTGRES`).

---

## Arquivos Examinados (evidência direta)

- `server.js` — `getLeadSystem` (2364), `reloadTenantAppointmentsCache` (2397), `generateAIResponse` (6917), `validateApiKey` (4087), `requireApiKey` (4122), caminhos JSON (1795-1811, 2419-2436), call sites (9247-9434, 10041-10582)
- `api-key-manager.js` — `verifyApiKeyCredential` (28-145), `verifyCredentialAndTenantInDb` (189-221), `validateKey` (306-378), `createKey` (247-293)
- `database.js` — schema `tenants` (195-202), `api_keys` (203-212), `audit_logs` tenant_uuid (231), `USE_POSTGRES` (16)
- `lib/audit-logger.js` — `log()` (182-216), tabela `audit_logs` (134-151)
- `lib/leads/lead-capture.js` — caminhos arquivo (19-37), `saveLeads` (161-198), `saveAppointments` (350-369), construtor (41-67)
- `scheduling-manager.js` — `generatePublicHash` (49-51), `resolveApiKeyFromHash` (57-77) (referenciado, não analisado em profundidade)

---

**Fim da auditoria READ-ONLY.**
