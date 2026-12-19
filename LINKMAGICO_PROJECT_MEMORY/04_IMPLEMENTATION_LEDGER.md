# 04 — REGISTRO DE IMPLEMENTAÇÕES

**Projeto:** LinkMágico  
**Período coberto:** 11/10/2026 — 19/12/2026  
**Fonte:** Git log de `vertical_ai` (45 commits) e `site_repo` (24 commits)  
**Atualizado em:** 19/12/2026

---

## CONVENÇÕES

- **IMP-NNN:** implementação no repositório `vertical_ai` (plataforma SaaS).
- **SITE-NNN:** implementação no repositório `site_repo` (site institucional).
- **Status:** `Commitado + Deployado` | `Commitado — Não Deployado` | `Commitado — Deploy Presumido`.
- Commits são listados com hash abreviado e data.

---

## PARTE 1 — PLATAFORMA SAAS (`vertical_ai`)

### Módulo: SEO e Indexação

| ID | Commit | Data | Descrição | Arquivos | Status |
|---|---|---|---|---|---|
| IMP-001 | `7d57363` | 11/10 | Adicionar `sitemap.xml` e `robots.txt` | 2 | Deploy presumido |
| IMP-002 | `c033673` | 11/10 | Rotas explícitas para sitemap e robots | 1 (`server.js`) | Deploy presumido |
| IMP-003 | `a243324` | 11/10 | Posicionar rotas antes do `requireApiKey` | 1 (`server.js`) | Deploy presumido |
| IMP-036 | `70c1b95` | 25/11 | Remover raiz e curso do sitemap, atualizar lastmods | 1 (`sitemap.xml`) | HEAD atual |

### Módulo: Facebook e Meta Pixel

| ID | Commit | Data | Descrição | Arquivos | Status |
|---|---|---|---|---|---|
| IMP-004 | `2d05f1d` | 17/10 | Facebook domain verification metatag | 2 | Deploy presumido |
| IMP-005 | `bc32827` | 17/10 | Meta Pixel 1094043433440163 | 3 | Deploy presumido |

### Módulo: Segurança e Resiliência

| ID | Commit | Data | Descrição | Arquivos | Status |
|---|---|---|---|---|---|
| IMP-006 | `b8e3a46` | 20/10 | npm audit fix — 13 vulnerabilidades | 1 (`package-lock.json`) | Deploy presumido |
| IMP-007 | `419bde1` | 22/10 | Remover LGPD consent duplicada | 1 (`server.js`) | Deploy presumido |
| IMP-008 | `ad50668` | 22/10 | Handlers globais de erro fatal | 1 (`server.js`) | Deploy presumido |
| IMP-009 | `73248cb` | 22/10 | PostgreSQL pool idle errors | 1 (`database.js`) | Deploy presumido |
| IMP-010 | `e1324ea` | 22/10 | Falhas de inicialização assíncrona | 1 (`server.js`) | Deploy presumido |

### Módulo: Stripe Billing

| ID | Commit | Data | Descrição | Arquivos | Status |
|---|---|---|---|---|---|
| IMP-011 | `4a66e36` | 27/10 | Hardening Stripe: idempotência, enforcement | 10 (2.597+/171−) | Deploy presumido |

### Módulo: Admin API

| ID | Commit | Data | Descrição | Arquivos | Status |
|---|---|---|---|---|---|
| IMP-012 | `71b98e7` | 01/11 | Harden admin API auth, remover rota v8 duplicada | 3 | Deploy presumido |

### Módulo: Identidade Multi-Tenant (Fase 2C)

| ID | Commit | Data | Descrição | Arquivos | Status |
|---|---|---|---|---|---|
| IMP-013 | `834c1ba` | 06/11 | Fase 2C.2A — tenant-identity-helper + testes | 2 (772+ linhas) | Deployado via push 11/11 |
| IMP-014 | `d3a7841` | 07/11 | Fase 2C.1 — Auth canônica, proteger chat endpoints | 4 (2.621+/122−) | Deployado via push 11/11 |
| IMP-015 | `21a051b` | 07/11 | Fase 2B — Isolamento PostgreSQL booking | 7 (3.547+/73−) | Deployado via push 11/11 |
| IMP-016 | `05cae1f` | 07/11 | Fase 2C.2B-2 — Wrapper identidade canônica | 2 (448+ linhas) | Deployado via push 11/11 |
| IMP-017 | `64efa26` | 07/11 | Fase 2C.2B-3 — Propagação identidade | 2 (475+/24−) | Deployado via push 11/11 |
| IMP-018 | `07e4593` | 07/11 | Fase 2C.3 — Persistência multi-tenant | 6 (1.585+/276−) | Deployado via push 11/11 |

### Módulo: WhatsApp Meta Cloud API

| ID | Commit | Data | Descrição | Arquivos | Status |
|---|---|---|---|---|---|
| IMP-019 | `83b1232` | 07/11 | Meta Cloud API + frontend operações | 5 (8.343+/7.369−) | Deployado via push 11/11 |
| IMP-020 | `594a4d3` | 08/11 | CRM WhatsApp live attendance + isolamento | 3 (599+/11−) | Deployado via push 11/11 |
| IMP-021 | `33ee764` | 08/11 | Durable async webhook, queue worker, lease fencing | 3 (2.100+/146−) | Deployado via push 11/11 |
| IMP-022 | `26ff6cd` | 08/11 | Restaurar formatação security-system | 1 | Deployado via push 11/11 |

### Módulo: Testes

| ID | Commit | Data | Descrição | Arquivos | Status |
|---|---|---|---|---|---|
| IMP-023 | `23a91e7` | 08/11 | Normalização: 14 suites, 429 testes | 11 (684+/721−) | Deployado via push 11/11 |

### Módulo: WhatsApp Fail-Closed e Desligamento

| ID | Commit | Data | Descrição | Arquivos | Status |
|---|---|---|---|---|---|
| IMP-024 | `82339b8` | 10/11 | Meta fail-closed WhatsApp dispatch | 2 (839+/36−) | Deployado via push 11/11 |
| IMP-025 | `3b92a29` | 11/11 | Desligamento operacional WhatsApp | 17 (442+/49−) | Deployado via push 11/11 |

### Módulo: Saneamento Editorial

| ID | Commit | Data | Descrição | Arquivos | Status |
|---|---|---|---|---|---|
| IMP-026 | `1d66321` | 12/11 | Saneamento: WhatsApp, legais, sitemap | 12 (56+/48−) | Deploy presumido |

### Módulo: Dashboard e Analytics

| ID | Commit | Data | Descrição | Arquivos | Status |
|---|---|---|---|---|---|
| IMP-027 | `ab889eb` | 14/11 | UUID canônico em captura, dashboard, CRM | 3 (98+/70−) | Deploy presumido |
| IMP-028 | `44f61f2` | 14/11 | Dashboard unificado — loadDashboardStats | 2 (132+/83−) | Deploy presumido |
| IMP-029 | `c67d54a` | 14/11 | Analytics profissional per-tenant | 2 (187+/78−) | Deploy presumido |
| IMP-030 | `d463f17` | 15/11 | Race condition P-01 | 2 (24+/4−) | Deploy presumido |
| IMP-031 | `e197b41` | 15/11 | Analytics ao abrir Sistemas Avançados | 1 | Deploy presumido |
| IMP-032 | `2da7251` | 15/11 | Observabilidade loadAnalytics | 1 | Deploy presumido |
| IMP-033 | `9fc00ee` | 15/11 | Route shadowing fix — reordenar rota analytics | 1 (`routes.js`, 298 linhas) | Deploy presumido |

### Módulo: Sanitização e Editorial (Nov 15–16)

| ID | Commit | Data | Descrição | Arquivos | Status |
|---|---|---|---|---|---|
| IMP-034 | `991ada4` | 15/11 | Remover vídeo QSV | 1 (1+/109−) | Deploy presumido |
| IMP-035a | `9ae1650` | 16/11 | Link Termos no rodapé Dashboard | 1 | Deploy presumido |
| IMP-035b | `81cde86` | 16/11 | Redirect termos-de-uso.html obsoleto | 1 (`server.js`) | Deploy presumido |
| IMP-035c | `9ebef5f` | 16/11 | Rate limits API docs — remover plano Scale | 1 | Deploy presumido |
| IMP-035d | `177ff56` | 16/11 | Claims não comprovadas na Central de Ajuda | 1 | Deploy presumido |
| IMP-035e | `c23ab85` | 16/11 | Privacy.html — dados reais do controlador | 1 | Deploy presumido |
| IMP-035f | `996b19e` | 16/11 | Placeholder WhatsApp → Telefone | 2 | Deploy presumido |
| IMP-035g | `fd4047a` | 16/11 | Instagram @linkmagicoai + privacy canais | 2 | Deploy presumido |

### Módulo: Fase 3 — Consolidação das Autoridades (Contrato 004/006/008)

| ID | Commit | Data | Descrição | Arquivos | Status |
|---|---|---|---|---|---|
| IMP-037 | `6141894` | 19/12 | Fase 3 — Checkout Authority (autoridade única de checkout) | `lib/checkout-authority.js` + testes (76) | Commitado + push |
| IMP-038 | `4160d78` | 19/12 | Fase 3 — CTA Authority (autoridade única de CTA) | `lib/cta-authority.js` + testes (38) | Commitado + push |
| IMP-039 | `75b15eb` | 19/12 | Fase 3 — Link Authority (resolução de links) | `lib/link-authority.js` + testes (50) | Commitado + push |
| IMP-040 | `facade6` | 19/12 | Fase 3 — Conversational Intent Authority (intenção) | `lib/conversational-intent-authority.js` + testes (85) | Commitado + push |
| IMP-041 | `da0dad5` | 19/12 | Fase 3.1 — Extraction Authority (pageData, V18) | `lib/extraction-authority.js` + testes (49) | Commitado + push |
| IMP-042 | `50895f9` | 19/12 | Fase 3.2 — Buyer Stage Authority (V19) | `lib/buyer-stage-authority.js` + testes (53) | Commitado + push |
| IMP-043 | `e6d97fd` | 19/12 | Fase 3.3 — Lead Capture Authority | `lib/lead-capture-authority.js` + testes (23) | Commitado + push |
| IMP-044 | `15b21bc` | 19/12 | Fase 3.4 — Knowledge Authority (contexto de conhecimento) | `lib/knowledge-authority.js` + testes (15) | Commitado + push |
| IMP-045 | `07fd689` | 19/12 | Fase 3.5 — Strategy Authority (Estratégia Conversacional, V17) | `lib/strategy-authority.js` + testes (17) | Commitado + push |

> Fase 3 consolida as autoridades ★★★★★/★★★★☆ da Matriz de Autoridade (03_MATRIZ_DE_AUTORIDADE.md): Intenção, Estratégia, CTA, Checkout, Links, Extração, Conhecimento, Buyer Stage e Lead Capture. Total: 9 autoridades, 406 testes, 0 regressões nas suítes relevantes (Jest: 32/34 suítes; 2 falhas pré-existentes — `meta-cloud-api`, `etapa3-scheduling-persistence`).

## PARTE 2 — SITE INSTITUCIONAL (`site_repo`)

| ID | Commit | Data | Descrição | Arquivos | Status |
|---|---|---|---|---|---|
| SITE-001 | `dbdba86` | 03/10 | Atualizar lastmod sitemap | — | Deploy presumido |
| SITE-002 | `f8e0ccf` | 03/10 | Bloquear URLs com parâmetros lixo no robots.txt | — | Deploy presumido |
| SITE-003 | `27dcf41` | 06/10 | Bloco bônus e-book + captura leads | — | Deploy presumido |
| SITE-004 | `250a52d` | 06/10 | Captura leads Google Sheets | — | Deploy presumido |
| SITE-005 | `eccc8fc` | 06/10 | Correção CORS formulário e-book | — | Deploy presumido |
| SITE-006 | `ce028ec` | 06/10 | Captura leads via iframe | — | Deploy presumido |
| SITE-007 | `982726e` | 07/10 | Captura leads via Image GET — CORS | — | Deploy presumido |
| SITE-008 | `622e75e` | 07/10 | Página /ebook com SEO | — | Deploy presumido |
| SITE-009 | `8717e49` | 07/10 | Rota /ebook no servidor + sitemap | — | Deploy presumido |
| SITE-010 | `c995cff` | 10/10 | BreadcrumbList schema — 21 páginas | — | Deploy presumido |
| SITE-011 | `e63637b` | 18/10 | Link Facebook + breadcrumbs | — | Deploy presumido |
| SITE-012 | `3cdabfa` | 19/10 | Controls no vídeo hero | — | Deploy presumido |
| SITE-013 | `f851883` | 20/10 | Logo whitelabel | — | Deploy presumido |
| SITE-014 | `eefb187` | 20/10 | Link curto vendedor automático | — | Deploy presumido |
| SITE-015 | `fa27cb0` | 22/10 | Textos demonstração | — | Deploy presumido |
| SITE-016 | `243d010` | 23/10 | Link demo Magia Instantânea | — | Deploy presumido |
| SITE-017 | `82253db` | 23/10 | Lastmod homepage | — | Deploy presumido |
| SITE-018 | `fef6c45` | 23/10 | 7 links pricing quebrados | — | Deploy presumido |
| SITE-019 | `7fadc53` | 12/11 | Saneamento 30 páginas | — | Deploy presumido |
| SITE-020 | `1103538` | 21/11 | Redesign institucional Fases 4.3, 5, 5.1 | — | Deployado |
| SITE-021 | `5ef68bd` | 24/11 | Link vendedor + widget institucional | — | Deployado |
| SITE-022 | `2caddc4` | 24/11 | Transição hero→coral | — | Deployado |
| SITE-023 | `4960f24` | 24/11 | Modal planos pagos | — | Deployado |
| SITE-024 | `8f95d69` | 25/11 | Canonicals, Instagram, 28 lastmods | — | HEAD atual |

---

## RESUMO

| Métrica | vertical_ai | site_repo | Total |
|---|---|---|---|
| Commits no período | 45 | 24 | 69 |
| Implementações registradas | 45 | 24 | 69 |
| Deployados confirmados | ~12 (push 11/11) | ~4 (Nov 21–24) | ~16 |
| Deploy presumido | ~23 | ~20 | ~43 |
| Commitado + push (Fase 3, 19/12) | 9 | — | 9 |
| HEAD atual (não deployado) | 0 | 1 (`8f95d69`) | 1 |

> [!NOTE]
> "Deploy presumido" significa que o commit foi feito em `main` e, pelo fluxo Render (auto-deploy), é razoável assumir que foi deployado. Não há acesso ao Dashboard do Render para confirmação.
