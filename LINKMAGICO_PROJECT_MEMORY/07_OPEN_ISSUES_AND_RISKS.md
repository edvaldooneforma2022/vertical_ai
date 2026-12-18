# 07 — PROBLEMAS ABERTOS E RISCOS

**Projeto:** LinkMágico  
**Data de referência:** 28/11/2026  
**Fonte:** Auditorias AUD-001 a AUD-081

---

## CONVENÇÕES

- **PEND-NNN:** Pendência identificada.
- **Prioridade:** `P0` (crítica) | `P1` (alta) | `P2` (média) | `P3` (baixa).
- **Status:** `Aguardando Autorização` | `Monitorar` | `Risco Aceito`.

---

## PENDÊNCIAS DE SEO (Fase 3)

### PEND-001 (FIX-01) — Remover `/` e `/curso.html` do sitemap SaaS

| Campo | Valor |
|---|---|
| **Prioridade** | P0 |
| **Arquivo** | `public/sitemap.xml` (vertical_ai) |
| **Problema** | O sitemap SaaS inclui URLs que retornam HTTP 302 para visitantes não autenticados (redirecionadas pelo `requireApiKey`). Google pode interpretar como soft-404. |
| **Correção proposta** | Remover as entradas de `/` e `/curso.html` do sitemap. |
| **Risco** | Baixo. Apenas remoção de linhas do XML. |
| **Status** | ✅ **Resolvido no commit `70c1b95`** (25/11/2026). Raiz e curso removidos do sitemap. |

### PEND-002 (FIX-02) — Corrigir canonicals de 2 blogs institucionais

| Campo | Valor |
|---|---|
| **Prioridade** | P1 |
| **Arquivo** | 2 arquivos HTML no site institucional (`site_repo`) |
| **Problema** | Canonical aponta para `linkmagico.app.br` em vez de `site.linkmagico.app.br`. |
| **Correção proposta** | Alterar o domínio no `<link rel="canonical">`. |
| **Risco** | Baixo. |
| **Status** | ✅ **Resolvido no commit `8f95d69`** (25/11/2026, site_repo). Canonicals e Instagram corrigidos em 28 páginas. |

### PEND-003 (FIX-03) — Meta robots e canonical em `/treinamento`

| Campo | Valor |
|---|---|
| **Prioridade** | P2 |
| **Arquivo** | `public/curso.html` (vertical_ai) |
| **Problema** | Página de treinamento (`/curso.html` servida como `/treinamento`) não está em `publicPaths` e não possui meta robots. |
| **Correção proposta** | Adicionar `<meta name="robots" content="noindex, nofollow">` e canonical se necessário. Avaliar se deve entrar em `publicPaths`. |
| **Risco** | Baixo. |
| **Status** | Aguardando autorização |

### PEND-004 (FIX-04) — Canonicals em páginas indexáveis do SaaS

| Campo | Valor |
|---|---|
| **Prioridade** | P1 |
| **Arquivo** | 3 arquivos HTML SaaS (pricing, demo, ajuda) |
| **Problema** | Páginas públicas indexáveis não possuem `<link rel="canonical">` explícito. |
| **Correção proposta** | Adicionar canonical com domínio correto. |
| **Risco** | Baixo. |
| **Status** | Aguardando autorização |

### PEND-005 (FIX-05) — Lastmod do sitemap institucional

| Campo | Valor |
|---|---|
| **Prioridade** | P1 |
| **Arquivo** | `public/sitemap.xml` (site_repo) |
| **Problema** | Datas de lastmod desatualizadas. |
| **Correção proposta** | Atualizar lastmods com base no `git log` de cada arquivo. |
| **Risco** | Baixo. |
| **Status** | ✅ **Resolvido no commit `8f95d69`** (25/11/2026). 28 lastmods atualizados. |

### PEND-006 (FIX-06) — Disallow de páginas noindex no robots.txt SaaS

| Campo | Valor |
|---|---|
| **Prioridade** | P2 |
| **Arquivo** | `public/robots.txt` (vertical_ai) |
| **Problema** | Páginas com `noindex` no meta robots poderiam ter `Disallow` explícito no robots.txt como reforço. |
| **Correção proposta** | Avaliar e adicionar `Disallow` para rotas internas que não devem ser indexadas. |
| **Risco** | Baixo. |
| **Status** | Aguardando autorização |

---

## PENDÊNCIAS TÉCNICAS

### PEND-007 — WhatsApp: código desligado permanece no repositório

| Campo | Valor |
|---|---|
| **Prioridade** | P3 |
| **Descrição** | O canal WhatsApp está desligado operacionalmente desde 11/11, mas todo o código (whatsapp-channel.js, whatsapp-integration.js, whatsapp-routes.js) permanece no repositório. |
| **Risco** | Baixo. O `whatsapp-gate.js` bloqueia em runtime. Preservação é intencional para conformidade. |
| **Ação** | Nenhuma ação imediata. Monitorar se o código desligado cria confusão. |
| **Status** | Risco Aceito (DEC-007, DEC-017) |

### PEND-008 — Widget legado (`widget.js` raiz) acessível via Express static

| Campo | Valor |
|---|---|
| **Prioridade** | P2 |
| **Descrição** | O arquivo `widget.js` na raiz do repositório (versão 1.0.0, usa iframe) pode ser servido pelo Express static se requisitado diretamente. |
| **Risco** | Médio. Alguém poderia usar a versão antiga sem saber. |
| **Ação** | Avaliar remoção ou proteção do acesso à versão legada. |
| **Status** | Monitorar |

### PEND-009 — Cobertura de testes

| Campo | Valor |
|---|---|
| **Prioridade** | P2 |
| **Descrição** | 14 suites com 429 testes unitários (commit `23a91e7`). Sem cobertura de integração end-to-end automatizada com banco real. |
| **Risco** | Médio. Testes unitários com mocks não garantem comportamento em produção. |
| **Ação** | Planejar testes de integração com SQLite (simular produção). |
| **Status** | Monitorar |

### PEND-010 — Shadow DOM ausente no widget

| Campo | Valor |
|---|---|
| **Prioridade** | P3 |
| **Descrição** | O widget DOM Inline (v6.0.0) injeta CSS e HTML diretamente no DOM da página hospedeira. Não usa Shadow DOM para encapsulamento. |
| **Risco** | Baixo-médio. CSS do site hospedeiro pode interferir com o widget e vice-versa. |
| **Ação** | Avaliar migração para Shadow DOM em versão futura. |
| **Status** | Monitorar |

### PEND-011 — CSP (Content-Security-Policy) em report-only

| Campo | Valor |
|---|---|
| **Prioridade** | P2 |
| **Descrição** | O header `content-security-policy` está em modo report-only, não enforcement (identificado na AUD-001). |
| **Risco** | Médio. XSS e injection podem não ser bloqueados pelo CSP. |
| **Ação** | Planejar enforcement após validação de compatibilidade. |
| **Status** | Monitorar |

### PEND-012 — `wa_schedule_pending` sem coluna `tenant_id`

| Campo | Valor |
|---|---|
| **Prioridade** | P3 (WhatsApp desligado) |
| **Descrição** | Tabela `wa_schedule_pending` usa `api_key` como identificador de tenant, que é instável (muda na rotação). Não possui coluna `tenant_id` estável. |
| **Risco** | Baixo enquanto WhatsApp estiver desligado. Alto se for reativado. |
| **Ação** | Corrigir antes de qualquer reativação do canal WhatsApp. |
| **Status** | Risco Aceito (canal desligado) |

---

## RESUMO

| Métrica | Valor |
|---|---|
| Total de pendências | 12 |
| Resolvidas (commits Nov 25) | 3 (PEND-001, PEND-002, PEND-005) |
| Aguardando autorização | 3 (PEND-003, PEND-004, PEND-006) |
| Risco aceito | 2 (PEND-007, PEND-012) |
| Monitorar | 4 (PEND-008 a PEND-011) |
