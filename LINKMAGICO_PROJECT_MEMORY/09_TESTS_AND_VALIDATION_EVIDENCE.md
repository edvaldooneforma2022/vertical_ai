# 09 — TESTES E EVIDÊNCIAS DE VALIDAÇÃO

**Projeto:** LinkMágico  
**Data de referência:** 28/11/2026  
**Fonte:** Commits, artefatos de auditoria e validação

---

## 1. SUITE DE TESTES UNITÁRIOS

### 1.1 Normalização Definitiva (Commit `23a91e7` — 08/11/2026)

| Métrica | Valor |
|---|---|
| **Suites** | 14 |
| **Testes** | 429 |
| **Framework** | Jest |
| **Configuração** | `jest.config.js` |
| **Artefato** | `relatorio-normalizacao-suite-unitaria.md`, `conferencia-final-evidencias-normalizacao.md` |

### 1.2 Arquivos de Teste

| Suite | Arquivo | Escopo |
|---|---|---|
| 1 | `tests/unit/analytics/analytics.test.js` | Analytics |
| 2 | `tests/unit/crm/crm-manager.test.js` | CRM Manager |
| 3 | `tests/unit/crm/followup-manager.test.js` | Follow-up Manager |
| 4 | `tests/unit/llm/llm-optimizer.test.js` | LLM Optimizer |
| 5 | `tests/unit/security/input-validation.test.js` | Validação de input |
| 6 | `tests/unit/phase-2c2a-identity-helper.test.js` | Tenant identity helper |
| 7 | `tests/unit/phase-2c1-auth.test.js` | Auth canônica |
| 8 | `tests/unit/phase-2c2b-1-auth-endpoints.test.js` | Auth endpoints |
| 9 | `tests/unit/phase-2c2b-2-wrapper.test.js` | Identity wrapper |
| 10 | `tests/unit/phase-2c2b-3-propagation.test.js` | Propagação identidade |
| 11 | `tests/unit/phase-2b-scheduling.test.js` | Scheduling isolation |
| 12 | `tests/unit/phase-2c3-persistence.test.js` | Persistência multi-tenant |
| 13 | `tests/unit/meta-cloud-api.test.js` | Meta Cloud API / WhatsApp |
| 14 | `tests/unit/whatsapp-gate.test.js` | WhatsApp gate |
| — | `tests/unit/whatsapp-shutdown.test.js` | WhatsApp shutdown |
| — | `tests/stripe-billing.test.js` | Stripe billing (1.612 linhas) |
| — | `tests/integration/phase-2b-postgres.test.js` | Integração PostgreSQL |

> [!NOTE]
> As suites 14 e os testes de shutdown/billing podem ter contagem diferente da soma de 429, pois a normalização agrupou e removeu duplicações.

### 1.3 Script de Testes de Integração

- **Arquivo:** `run-phase2b-tests.ps1` (913 linhas)
- **Escopo:** Testes de integração Phase 2B com PostgreSQL local.
- **Requisito:** PostgreSQL local instalado e configurado.
- **Status:** Funcional (múltiplas correções documentadas em AUD-035, AUD-036).

---

## 2. VERIFICAÇÕES SHA-256

### 2.1 Widget Flutuante (AUD-081 — 26/11/2026)

| Arquivo | SHA-256 (início) | SHA-256 (fim) | Integridade |
|---|---|---|---|
| `public/widget.js` | `1D7AFA4D…24A21CA` | Idêntico | ✅ Preservado |
| `public/widget-v2.js` | `F078E652…54F194` | Idêntico | ✅ Preservado |
| `public/widget-inline-generator.js` | `FEAF48A5…41EC48` | Idêntico | ✅ Preservado |
| `widget.js` (raiz) | `BBE01247…29A4D5` | Idêntico | ✅ Preservado |
| `widget-token.js` | `400C15B0…C6F9DFF` | Idêntico | ✅ Preservado |

> [!IMPORTANT]
> Hashes registrados antes da auditoria e verificados idênticos após. Zero alterações.

---

## 3. VALIDAÇÕES EM PRODUÇÃO

### 3.1 Segurança (AUD-001 — 20/10/2026)

| Teste | Resultado |
|---|---|
| Security Headers (Helmet) | ✅ HTTP 200 + headers presentes |
| API sem chave (requireApiKey) | ✅ HTTP 302 (bloqueado) |
| API chave inválida | ✅ HTTP 401 |
| Admin sem chave | ✅ HTTP 401 |
| Admin chave errada | ✅ HTTP 401 |
| XSS Attempt | ✅ HTTP 302 (bloqueado) |
| SQL Injection | ✅ HTTP 403 (WAF) |

### 3.2 Pós-Deploy Resiliência (22–23/10/2026)

- **Artefatos:** `validacao-pos-deploy.md`, `verificacao-20h-pos-deploy.md`, `passo-a-passo-verificacao-24h.md`
- **Resultado:** Servidor estável após commits de segurança e resiliência.

### 3.3 Validações Visuais do Site Institucional (Nov 2026)

Realizadas via browser subagents durante as fases do redesign:

| Fase | Subagent | Resultado |
|---|---|---|
| Fase 4.3 | `86c15e92` | Validação visual |
| Fase 4.3 retest | `c571eda4` | Revalidação |
| Fase 4.3 final | `07bcb822` | Validação final |
| Fase 4.3 hamburger | `77a47baa` | Fix hamburger menu |
| Fase 4.3.2 nav | `8a1dd7e2` | Navegação |
| Fase 4.3.2 retest | `223a45b4` | Revalidação navegação |
| Hero visual | `d2ea351c` | Validação hero |

---

## 4. ARTEFATOS DE VALIDAÇÃO

Inventário dos artefatos com prefixo `validacao-` ou `verificacao-`:

| Artefato | Data | Escopo |
|---|---|---|
| `verificacao-controles-producao.md` | 20/10 | Controles em produção |
| `validacao-pos-deploy.md` | 22/10 | Pós-deploy resiliência |
| `verificacao-20h-pos-deploy.md` | 23/10 | 20h pós-deploy |
| `validacao-complementar-plano-correcao.md` | 31/10 | Complementar plano A |
| `validacao-rotacao-v2-e-isolamento.md` | 31/10 | Rotação v2 e isolamento |
| `validacao-final-pre-deploy.md` | 31/10 | Final pré-deploy |
| `validacao-previa-fase-2a.md` | 02/11 | Prévia Fase 2A |
| `validacao-final-consistencia-agendamento.md` | 02/11 | Agendamento |
| `validacao-contrato-correcao-meta-fail-closed.md` | 09/11 | Meta fail-closed |
| `validacao-final-sql-identidade-token-timeout.md` | 09/11 | SQL/identidade/token |
| `verificacao-final-autorizacao-api-key-moderna.md` | 10/11 | API key moderna |
| `verificacao-complementar-chamadores-e-sqlite.md` | 10/11 | Chamadores SQLite |
| `verificacao-final-escopo-git-status.md` | 05/11 | Git status |
| `verificacao-operacional-pre-execucao.md` | 05/11 | Pré-execução |
| `validacao-final-fase1-14nov2026.md` | 14/11 | Fase 1 identity |
| `validacao-fase3-dashboard-14nov2026.md` | 14/11 | Dashboard Fase 3 |
| `validacao-fase4-analytics-profissional-14nov2026.md` | 14/11 | Analytics |
| `verificacao-impacto-removeitem-15nov2026.md` | 15/11 | removeItem impact |

---

## 5. LACUNAS DE VALIDAÇÃO

| Lacuna | Impacto |
|---|---|
| Sem testes E2E automatizados | Regressões podem passar despercebidas |
| Sem acesso ao Render Dashboard | Não é possível confirmar qual commit está deployado |
| Sem acesso ao Google Search Console | Não é possível verificar indexação real |
| Testes de integração PostgreSQL requerem banco local | Não executáveis em CI sem configuração |
