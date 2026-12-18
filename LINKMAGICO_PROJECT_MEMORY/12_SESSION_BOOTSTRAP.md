# 12_SESSION_BOOTSTRAP.md — Memória Compacta para Sessões do Antigravity CLI

**Projeto:** LinkMágico
**Gerado em:** 2026-11-28
**Fonte:** Google Antigravity IDE 2.35.2, Conversation ID `63bdd6b6-5c74-4090-b263-826967511694`
**Período coberto:** 01/10/2026 a 28/11/2026

---

## 1. O QUE É O LINKMÁGICO

Plataforma SaaS de **Chat-Vendedor IA** para landing pages e sites comerciais. Permite que clientes (tenants) instalem um widget de chat inteligente em seus sites. O chat é alimentado por IA que responde dúvidas, direciona para checkout e captura leads.

**Stack:** Node.js monolítico (`server.js` ~14.000 linhas), Express, PostgreSQL (produção), SQLite (fallback local), Render (deploy).

---

## 2. REPOSITÓRIOS E AMBIENTES

| Componente | Repositório | Deploy | URL |
|---|---|---|---|
| **SaaS** (plataforma) | `github.com/edvaldooneforma2022/vertical_ai.git` | Render (vertical-ai-dktu) | `https://linkmagico.app.br` |
| **Site institucional** | `github.com/linkmagicobot-ia/site` | Render (linkmagico-site) | `https://site.linkmagico.app.br` |
| **Demo** | — | — | `https://demo.linkmagico.app.br` |

**Caminhos locais:**
- SaaS: `C:\Users\edval\vertical_ai`
- Site: `C:\Users\edval\Downloads\site_repo`

---

## 3. DECISÕES INEGOCIÁVEIS — LEIA ANTES DE QUALQUER ALTERAÇÃO

### Identidade Multi-tenant
- `tenantId` = UUID de `tenants.id`. Não usar API key como identidade.
- `identityKey` = `t:<tenantUUID>:<tipo>:<localId>`.
- Identidade deriva de contexto autenticado, não de parâmetros de URL.
- Helper: `lib/tenant-identity-helper.js` (commit `834c1ba`).

### WhatsApp
- **DESLIGADO OPERACIONALMENTE** desde 2026-11-11 (commit `3b92a29`).
- Código Meta Cloud API existe mas **NÃO está ativo**.
- **Não reativar** Evolution Go, Evolution Central, Hetzner.
- Futura reativação: apenas via API oficial Meta Cloud, cada cliente com sua conta.

### Pagamentos
- **Stripe** é a plataforma ativa (commits `4a66e36`, etc.).
- **Hotmart é legado desativado** — código remanescente não é integração ativa.

### Domínios
- **Separação de 3 domínios é permanente**. Não misturar funções.
- `site.linkmagico.app.br` = institucional, SEO.
- `linkmagico.app.br` = SaaS, login, app.
- `demo.linkmagico.app.br` = demonstração.

### Segurança
- **Auditoria antes de implementação.** Sempre.
- Nenhuma alteração sem evidência técnica e autorização expressa.

**Documento completo:** `06_DECISIONS_AND_NON_NEGOTIABLES.md`

---

## 4. MIDDLEWARE REQUIREAPIKEY — ENTENDA ISTO

O middleware `requireApiKey` (linha ~4212 de `server.js`) é o portão global de autenticação:
- Intercepta TODAS as requisições.
- Verifica se a rota está em `publicPaths` (linhas ~4055-4084).
- Se NÃO está e o visitante não está autenticado → `res.redirect("/")`  → mostra `api_key_validation.html`.
- O handler 404 (linha ~13726) **nunca é alcançado** para requisições não autenticadas.
- Por isso, rotas como `/curso.html` mostram a tela de login em produção — não são 404, são redirecionamentos.

---

## 5. FASES CONCLUÍDAS (Out-Nov 2026)

| Fase | Período | Commits | Status |
|---|---|---|---|
| SEO inicial (sitemap, robots, Meta Pixel) | Out 2026 | `7d57363`..`bc32827` | ✅ CONCLUÍDO |
| Segurança e resiliência | 20-22 Out | `b8e3a46`..`e1324ea` | ✅ CONCLUÍDO |
| Stripe/Billing hardening | 27 Out | `4a66e36` | ✅ CONCLUÍDO |
| Admin API hardening | 01 Nov | `71b98e7` | ✅ CONCLUÍDO |
| Identidade Multi-tenant (Fases 2C.2A-2C.3) | 06-07 Nov | `834c1ba`..`07e4593` | ✅ CONCLUÍDO |
| WhatsApp Meta Cloud API | 07-08 Nov | `83b1232`..`33ee764` | ✅ IMPLEMENTADO → DESLIGADO |
| WhatsApp fail-closed | 10 Nov | `82339b8` | ✅ CONCLUÍDO |
| Desligamento operacional WhatsApp | 11 Nov | `3b92a29` | ✅ CONCLUÍDO |
| Saneamento editorial | 12-16 Nov | `1d66321`..`fd4047a` | ✅ CONCLUÍDO |
| Dashboard/Analytics per-tenant | 13-15 Nov | `ab889eb`..`9fc00ee` | ✅ CONCLUÍDO |
| Redesign site institucional | 16-24 Nov | `1103538`..`4960f24` | ✅ CONCLUÍDO |
| Auditoria SEO Fases 1-3 | 24-25 Nov | — | ✅ AUDITADO |
| Auditoria widget flutuante | 26 Nov | — | ✅ AUDITADO |
| Correções SEO (Fase 3 - FIX-01 a FIX-06) | Pendente | — | ⏳ AGUARDANDO AUTORIZAÇÃO |

---

## 6. PENDÊNCIAS ABERTAS

### SEO (do plano de correções Fase 3)
- **FIX-01/02:** Canonicals errados em 2 páginas blog (domínio `linkmagico.app.br` → `site.linkmagico.app.br`)
- **FIX-03:** `curso.html` não está em `publicPaths`
- **FIX-04:** Meta robots/sitemap do SaaS
- **FIX-05/06:** Sitemap e robots.txt do site institucional

### Código legado
- Código WhatsApp Meta Cloud API existe mas está desligado
- Código Hotmart existe mas não é ativo — Stripe é o atual
- `widget.js` na raiz (v1.0, iframe) é legado — `public/widget.js` (v6.0, DOM inline) é o ativo

**Documento completo:** `07_OPEN_ISSUES_AND_RISKS.md`

---

## 7. WIDGET FLUTUANTE — RESUMO

- **Arquivo ativo:** `public/widget.js` — versão 6.0.0-commercial (106.693 bytes)
- **Mecanismo:** DOM Inline (classificação C) — sem iframe, sem `window.open()`, sem `postMessage`
- **Abertura/Fechamento:** classe CSS `lm-chat-open` (display none ↔ flex)
- **API:** `POST /api/process-chat-inteligente` via `fetch()`
- **Isolamento:** `all: initial` (sem Shadow DOM)
- **Persistência:** `localStorage` apenas para `leadId`
- **Auditoria completa:** `auditoria-widget-flutuante.md` (artefato da conversa Antigravity IDE)

---

## 8. TESTES

- **Suite normalizada:** 14 suítes, 429 testes unitários (commit `23a91e7`, 2026-11-08)
- **Cobertura:** identidade multi-tenant, auth, scheduling, Stripe, propagação
- **Testes de integração:** existem scripts (`run-phase2b-tests.ps1`) mas dependem de banco PostgreSQL local

---

## 9. DOCUMENTOS PARA APROFUNDAMENTO

| Documento | Consultar quando |
|---|---|
| `01_EXECUTIVE_PROJECT_HISTORY.md` | Visão geral do projeto |
| `02_CHRONOLOGICAL_TIMELINE.md` | Ordem exata dos eventos |
| `03_AUDIT_REGISTRY.md` | Detalhes de auditorias específicas |
| `04_IMPLEMENTATION_LEDGER.md` | O que foi efetivamente implementado |
| `05_ARCHITECTURE_AND_IDENTITY.md` | Arquitetura técnica e multi-tenant |
| `06_DECISIONS_AND_NON_NEGOTIABLES.md` | Regras permanentes do projeto |
| `07_OPEN_ISSUES_AND_RISKS.md` | Problemas pendentes e riscos |
| `08_GIT_AND_DEPLOYMENT_HISTORY.md` | Commits e deploy detalhados |
| `09_TESTS_AND_VALIDATION_EVIDENCE.md` | Evidências de testes |
| `10_LEGACY_AND_DEPRECATED_COMPONENTS.md` | O que NÃO usar |
| `11_PROMPT_AND_AUDIT_ARCHIVE.md` | Inventário dos 269 artefatos |

---

## 10. FONTES DESTA DOCUMENTAÇÃO

| Fonte | Cobertura | Limitação |
|---|---|---|
| **Conversa Antigravity IDE** (63bdd6b6…) | Sessão única desde 2026-09-18, 21.013 linhas de transcript | Sessões anteriores a 2026-09-18 não acessíveis diretamente |
| **269 artefatos Markdown** | Relatórios, auditorias, planos, validações | Não substituem leitura direta do código |
| **Git log vertical_ai** | 36 commits Out-Nov 2026 | Commits anteriores a Out 2026 não cobertos neste documento |
| **Git log site_repo** | 24 commits Out-Nov 2026 | Idem |
| **Código-fonte** | Leitura direta durante auditorias | Estado pode mudar após 2026-11-28 |

---

## 11. COMO USAR ESTA MEMÓRIA NO CLI

1. **Primeira leitura:** Este documento (`12_SESSION_BOOTSTRAP.md`)
2. **Antes de qualquer alteração:** Ler `06_DECISIONS_AND_NON_NEGOTIABLES.md`
3. **Para entender o contexto:** Ler `01_EXECUTIVE_PROJECT_HISTORY.md`
4. **Para implementar correções SEO:** Ler `07_OPEN_ISSUES_AND_RISKS.md` + `plano-correcoes-controladas-fase3.md` (artefato original)
5. **Para trabalhar com identidade:** Ler `05_ARCHITECTURE_AND_IDENTITY.md`
6. **Para evitar regressões:** Ler `10_LEGACY_AND_DEPRECATED_COMPONENTS.md`
7. **Para verificar se algo já foi feito:** Consultar `04_IMPLEMENTATION_LEDGER.md` e `02_CHRONOLOGICAL_TIMELINE.md`

---

*Este documento foi gerado automaticamente a partir do histórico recuperado da conversa do Google Antigravity IDE 2.35.2 e deve ser tratado como a referência primária para inicialização de novas sessões do Antigravity CLI.*
