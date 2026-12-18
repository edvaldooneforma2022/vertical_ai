# 02_CHRONOLOGICAL_TIMELINE.md — Linha do Tempo Cronológica e Fases (Out–Nov 2026)

**Projeto:** LinkMágico (SaaS de Chat-Vendedor IA para landing pages)  
**Repositórios:** `vertical_ai` (SaaS) e `site_repo` (Site institucional)  
**Período coberto:** 2026-10-03 a 2026-11-25 (Outubro–Novembro 2026)  
**Sessão Antigravity IDE de origem:** `63bdd6b6-5c74-4090-b263-826967511694`  
**Gerado em:** 2026-11-28  

> [!NOTE]
> **Nota sobre contagem de commits:** Embora o inventário resumido inicial mencione 60 commits (36 `vertical_ai` + 24 `site_repo`), a listagem completa de Out–Nov 2026 fornecida e confirmada no `git log` de `vertical_ai` soma **66 commits** no total: **42 commits em `vertical_ai`** + **24 commits em `site_repo`**. Todos os **66 commits** estão registrados integralmente nas tabelas abaixo.

---

## 1. Resumo das Fases

| # | Fase | Período | `vertical_ai` | `site_repo` | Total | Status |
|---|---|---|---:|---:|---:|---|
| 1 | **SEO inicial** | 2026-10-03 a 2026-10-23 | 5 | 18 | **23** | ✅ Concluído |
| 2 | **Segurança** | 2026-10-20 a 2026-11-08 | 8 | 0 | **8** | ✅ Concluído |
| 3 | **Stripe** | 2026-10-27 | 1 | 0 | **1** | ✅ Concluído |
| 4 | **WhatsApp** | 2026-11-07 a 2026-11-11 | 5 | 0 | **5** | ✅ Implementado → Desligado |
| 5 | **Identidade** | 2026-11-06 a 2026-11-14 | 7 | 0 | **7** | ✅ Concluído |
| 6 | **Dashboard** | 2026-11-14 a 2026-11-15 | 6 | 0 | **6** | ✅ Concluído |
| 7 | **Saneamento** | 2026-11-12 a 2026-11-16 | 9 | 1 | **10** | ✅ Concluído |
| 8 | **Redesign** | 2026-11-21 a 2026-11-24 | 0 | 4 | **4** | ✅ Concluído |
| 9 | **SEO final** | 2026-11-25 | 1 | 1 | **2** | ✅ Concluído (lotes A+B / auditoria) |
| — | **Total Geral** | **2026-10-03 a 2026-11-25** | **42** | **24** | **66** | — |

---

## 2. Tabela Cronológica Unificada (Todos os 66 Commits)

Ordem cronológica estrita unificando `vertical_ai` e `site_repo` entre Outubro e Novembro de 2026.

| # | Data | Hash | Repo | Descrição | Fase |
|---:|---|---|---|---|---|
| 1 | 2026-10-03 | `f8e0ccf` | `site_repo` | seo: bloqueia URLs parametros lixo | SEO inicial |
| 2 | 2026-10-03 | `dbdba86` | `site_repo` | seo: atualiza lastmod | SEO inicial |
| 3 | 2026-10-06 | `250a52d` | `site_repo` | feat: bloco bônus e-book | SEO inicial |
| 4 | 2026-10-06 | `27dcf41` | `site_repo` | feat: bloco bônus e-book v2 | SEO inicial |
| 5 | 2026-10-06 | `eccc8fc` | `site_repo` | fix: CORS e-book Google Sheets | SEO inicial |
| 6 | 2026-10-06 | `ce028ec` | `site_repo` | fix: leads iframe Google Sheets | SEO inicial |
| 7 | 2026-10-07 | `982726e` | `site_repo` | fix: leads Image GET CORS | SEO inicial |
| 8 | 2026-10-07 | `622e75e` | `site_repo` | feat: pagina /ebook com SEO | SEO inicial |
| 9 | 2026-10-07 | `8717e49` | `site_repo` | feat: /ebook rota e sitemap | SEO inicial |
| 10 | 2026-10-10 | `c995cff` | `site_repo` | fix: BreadcrumbList schema 21 paginas | SEO inicial |
| 11 | 2026-10-11 | `7d57363` | `vertical_ai` | feat(seo): sitemap.xml e robots.txt | SEO inicial |
| 12 | 2026-10-11 | `c033673` | `vertical_ai` | feat(seo): rotas explicitas sitemap e robots | SEO inicial |
| 13 | 2026-10-11 | `a243324` | `vertical_ai` | fix(seo): posicionar sitemap antes de requireApiKey | SEO inicial |
| 14 | 2026-10-17 | `2d05f1d` | `vertical_ai` | feat(seo): facebook-domain-verification | SEO inicial |
| 15 | 2026-10-17 | `bc32827` | `vertical_ai` | feat(analytics): Meta Pixel | SEO inicial |
| 16 | 2026-10-18 | `e63637b` | `site_repo` | fix: link Facebook nova pagina | SEO inicial |
| 17 | 2026-10-19 | `3cdabfa` | `site_repo` | fix: video controls desmutar | SEO inicial |
| 18 | 2026-10-20 | `f851883` | `site_repo` | feat: logo whitelabel | SEO inicial |
| 19 | 2026-10-20 | `eefb187` | `site_repo` | fix: link vendedor automatico | SEO inicial |
| 20 | 2026-10-20 | `b8e3a46` | `vertical_ai` | security: npm audit fix 13 vulnerabilidades | Segurança |
| 21 | 2026-10-22 | `fa27cb0` | `site_repo` | fix: textos demonstração | SEO inicial |
| 22 | 2026-10-22 | `419bde1` | `vertical_ai` | fix: remove LGPD duplicada | Segurança |
| 23 | 2026-10-22 | `ad50668` | `vertical_ai` | fix: global fatal error handlers | Segurança |
| 24 | 2026-10-22 | `73248cb` | `vertical_ai` | fix: PostgreSQL pool idle errors | Segurança |
| 25 | 2026-10-22 | `e1324ea` | `vertical_ai` | fix: async initialization failures | Segurança |
| 26 | 2026-10-23 | `243d010` | `site_repo` | fix: link demo MAGIA INSTANTANEA | SEO inicial |
| 27 | 2026-10-23 | `82253db` | `site_repo` | chore: lastmod homepage | SEO inicial |
| 28 | 2026-10-23 | `fef6c45` | `site_repo` | fix: 7 links pricing quebrados | SEO inicial |
| 29 | 2026-10-27 | `4a66e36` | `vertical_ai` | fix: Stripe billing idempotency | Stripe |
| 30 | 2026-11-01 | `71b98e7` | `vertical_ai` | fix: harden admin API auth | Segurança |
| 31 | 2026-11-06 | `834c1ba` | `vertical_ai` | feat(identity): tenant-identity-helper (Phase 2C.2A) | Identidade |
| 32 | 2026-11-07 | `d3a7841` | `vertical_ai` | feat(auth): canonical tenant identity | Identidade |
| 33 | 2026-11-07 | `21a051b` | `vertical_ai` | feat(scheduling): multi-tenant booking isolation | Identidade |
| 34 | 2026-11-07 | `05cae1f` | `vertical_ai` | feat(identity): canonical tenant wrapper (Phase 2C.2B-2) | Identidade |
| 35 | 2026-11-07 | `64efa26` | `vertical_ai` | feat(identity): propagate identity (Phase 2C.2B-3) | Identidade |
| 36 | 2026-11-07 | `07e4593` | `vertical_ai` | feat(persistence): multi-tenant persistence (Phase 2C.3) | Identidade |
| 37 | 2026-11-07 | `83b1232` | `vertical_ai` | feat(whatsapp): Meta Cloud API integration | WhatsApp |
| 38 | 2026-11-08 | `23a91e7` | `vertical_ai` | fix(test): 14 suites 429 testes | Segurança |
| 39 | 2026-11-08 | `26ff6cd` | `vertical_ai` | style: security-system formatting | Segurança |
| 40 | 2026-11-08 | `594a4d3` | `vertical_ai` | feat(crm): whatsapp live attendance | WhatsApp |
| 41 | 2026-11-08 | `33ee764` | `vertical_ai` | feat(whatsapp): durable async webhook | WhatsApp |
| 42 | 2026-11-10 | `82339b8` | `vertical_ai` | fix(meta): fail-closed WhatsApp dispatch | WhatsApp |
| 43 | 2026-11-11 | `3b92a29` | `vertical_ai` | feat(core): operational shutdown whatsapp | WhatsApp |
| 44 | 2026-11-12 | `1d66321` | `vertical_ai` | saneamento: documentos legais | Saneamento |
| 45 | 2026-11-12 | `7fadc53` | `site_repo` | saneamento 30 paginas | Saneamento |
| 46 | 2026-11-14 | `ab889eb` | `vertical_ai` | fix(identity): UUID canônico Fase 1 | Identidade |
| 47 | 2026-11-14 | `44f61f2` | `vertical_ai` | fix(dashboard): unificar cards Fase 3 | Dashboard |
| 48 | 2026-11-14 | `c67d54a` | `vertical_ai` | Fase 4: Analytics per-tenant | Dashboard |
| 49 | 2026-11-15 | `d463f17` | `vertical_ai` | fix(analytics): race condition P-01 | Dashboard |
| 50 | 2026-11-15 | `e197b41` | `vertical_ai` | fix(P-01): carregar analytics | Dashboard |
| 51 | 2026-11-15 | `2da7251` | `vertical_ai` | fix(P-01): observabilidade loadAnalytics | Dashboard |
| 52 | 2026-11-15 | `9fc00ee` | `vertical_ai` | fix(E.1): reordenar rota analytics | Dashboard |
| 53 | 2026-11-15 | `991ada4` | `vertical_ai` | fix: remover video QSV | Saneamento |
| 54 | 2026-11-16 | `9ae1650` | `vertical_ai` | fix: link Termos de Uso | Saneamento |
| 55 | 2026-11-16 | `81cde86` | `vertical_ai` | fix: redirecionar termos-de-uso.html | Saneamento |
| 56 | 2026-11-16 | `9ebef5f` | `vertical_ai` | fix: rate limits API docs | Saneamento |
| 57 | 2026-11-16 | `177ff56` | `vertical_ai` | fix: claims nao comprovadas | Saneamento |
| 58 | 2026-11-16 | `c23ab85` | `vertical_ai` | Fase E: privacy.html dados reais | Saneamento |
| 59 | 2026-11-16 | `996b19e` | `vertical_ai` | Fase F: placeholder WhatsApp | Saneamento |
| 60 | 2026-11-16 | `fd4047a` | `vertical_ai` | fix: Instagram @linkmagicoai | Saneamento |
| 61 | 2026-11-21 | `1103538` | `site_repo` | feat: redesign institucional completo | Redesign |
| 62 | 2026-11-24 | `5ef68bd` | `site_repo` | fix: link vendedor e widget | Redesign |
| 63 | 2026-11-24 | `2caddc4` | `site_repo` | fix: transição hero coral | Redesign |
| 64 | 2026-11-24 | `4960f24` | `site_repo` | feat: modal planos pagos | Redesign |
| 65 | 2026-11-25 | `70c1b95` | `vertical_ai` | fix(seo): sitemap lotes A+B | SEO final |
| 66 | 2026-11-25 | `8f95d69` | `site_repo` | fix(seo): canonicals e lastmods | SEO final |

---

## 3. Agrupamento por Fases

### Fase 1: SEO inicial (2026-10-03 a 2026-10-23) — 23 commits
Indexação inicial no Google (`sitemap.xml`, `robots.txt` antes de `requireApiKey`), dados estruturados (`BreadcrumbList`), captação de leads/e-book no site institucional, verificação de domínio e Meta Pixel, além de ajustes de links e assets iniciais.

| Data | Hash | Repo | Descrição | Fase |
|---|---|---|---|---|
| 2026-10-03 | `f8e0ccf` | `site_repo` | seo: bloqueia URLs parametros lixo | SEO inicial |
| 2026-10-03 | `dbdba86` | `site_repo` | seo: atualiza lastmod | SEO inicial |
| 2026-10-06 | `250a52d` | `site_repo` | feat: bloco bônus e-book | SEO inicial |
| 2026-10-06 | `27dcf41` | `site_repo` | feat: bloco bônus e-book v2 | SEO inicial |
| 2026-10-06 | `eccc8fc` | `site_repo` | fix: CORS e-book Google Sheets | SEO inicial |
| 2026-10-06 | `ce028ec` | `site_repo` | fix: leads iframe Google Sheets | SEO inicial |
| 2026-10-07 | `982726e` | `site_repo` | fix: leads Image GET CORS | SEO inicial |
| 2026-10-07 | `622e75e` | `site_repo` | feat: pagina /ebook com SEO | SEO inicial |
| 2026-10-07 | `8717e49` | `site_repo` | feat: /ebook rota e sitemap | SEO inicial |
| 2026-10-10 | `c995cff` | `site_repo` | fix: BreadcrumbList schema 21 paginas | SEO inicial |
| 2026-10-11 | `7d57363` | `vertical_ai` | feat(seo): sitemap.xml e robots.txt | SEO inicial |
| 2026-10-11 | `c033673` | `vertical_ai` | feat(seo): rotas explicitas sitemap e robots | SEO inicial |
| 2026-10-11 | `a243324` | `vertical_ai` | fix(seo): posicionar sitemap antes de requireApiKey | SEO inicial |
| 2026-10-17 | `2d05f1d` | `vertical_ai` | feat(seo): facebook-domain-verification | SEO inicial |
| 2026-10-17 | `bc32827` | `vertical_ai` | feat(analytics): Meta Pixel | SEO inicial |
| 2026-10-18 | `e63637b` | `site_repo` | fix: link Facebook nova pagina | SEO inicial |
| 2026-10-19 | `3cdabfa` | `site_repo` | fix: video controls desmutar | SEO inicial |
| 2026-10-20 | `f851883` | `site_repo` | feat: logo whitelabel | SEO inicial |
| 2026-10-20 | `eefb187` | `site_repo` | fix: link vendedor automatico | SEO inicial |
| 2026-10-22 | `fa27cb0` | `site_repo` | fix: textos demonstração | SEO inicial |
| 2026-10-23 | `243d010` | `site_repo` | fix: link demo MAGIA INSTANTANEA | SEO inicial |
| 2026-10-23 | `82253db` | `site_repo` | chore: lastmod homepage | SEO inicial |
| 2026-10-23 | `fef6c45` | `site_repo` | fix: 7 links pricing quebrados | SEO inicial |

---

### Fase 2: Segurança (2026-10-20 a 2026-11-08) — 8 commits
Correção de vulnerabilidades de dependências (`npm audit fix`), remoção de inicialização LGPD duplicada, handlers globais de erro fatal/assíncrono e pool PostgreSQL, endurecimento de autenticação da API administrativa (`admin`) e normalização da suíte de testes de segurança (14 suítes, 429 testes).

| Data | Hash | Repo | Descrição | Fase |
|---|---|---|---|---|
| 2026-10-20 | `b8e3a46` | `vertical_ai` | security: npm audit fix 13 vulnerabilidades | Segurança |
| 2026-10-22 | `419bde1` | `vertical_ai` | fix: remove LGPD duplicada | Segurança |
| 2026-10-22 | `ad50668` | `vertical_ai` | fix: global fatal error handlers | Segurança |
| 2026-10-22 | `73248cb` | `vertical_ai` | fix: PostgreSQL pool idle errors | Segurança |
| 2026-10-22 | `e1324ea` | `vertical_ai` | fix: async initialization failures | Segurança |
| 2026-11-01 | `71b98e7` | `vertical_ai` | fix: harden admin API auth | Segurança |
| 2026-11-08 | `23a91e7` | `vertical_ai` | fix(test): 14 suites 429 testes | Segurança |
| 2026-11-08 | `26ff6cd` | `vertical_ai` | style: security-system formatting | Segurança |

---

### Fase 3: Stripe (2026-10-27) — 1 commit
Endurecimento de idempotência de cobrança e enforcement de assinaturas na integração ativa do Stripe (substituindo o fluxo legado Hotmart).

| Data | Hash | Repo | Descrição | Fase |
|---|---|---|---|---|
| 2026-10-27 | `4a66e36` | `vertical_ai` | fix: Stripe billing idempotency | Stripe |

---

### Fase 4: WhatsApp (2026-11-07 a 2026-11-11) — 5 commits
Implementação da integração oficial Meta Cloud API, stream de atendimento ao vivo no CRM e fila durável assíncrona, seguida por proteção fail-closed no disparo e pelo **desligamento operacional definitivo** do canal WhatsApp em 2026-11-11 (`3b92a29`), consolidando o posicionamento de Chat-Vendedor IA.

| Data | Hash | Repo | Descrição | Fase |
|---|---|---|---|---|
| 2026-11-07 | `83b1232` | `vertical_ai` | feat(whatsapp): Meta Cloud API integration | WhatsApp |
| 2026-11-08 | `594a4d3` | `vertical_ai` | feat(crm): whatsapp live attendance | WhatsApp |
| 2026-11-08 | `33ee764` | `vertical_ai` | feat(whatsapp): durable async webhook | WhatsApp |
| 2026-11-10 | `82339b8` | `vertical_ai` | fix(meta): fail-closed WhatsApp dispatch | WhatsApp |
| 2026-11-11 | `3b92a29` | `vertical_ai` | feat(core): operational shutdown whatsapp | WhatsApp |

---

### Fase 5: Identidade (2026-11-06 a 2026-11-14) — 7 commits
Construção e propagação da identidade canônica multi-tenant (`tenantId` UUID de `tenants.id` via `lib/tenant-identity-helper.js`, Fases 2C.2A a 2C.3), isolamento de agendamentos e persistência/propriedade de leads, culminando na obrigatoriedade do UUID canônico em captura, dashboard e CRM (Fase 1 de correções).

| Data | Hash | Repo | Descrição | Fase |
|---|---|---|---|---|
| 2026-11-06 | `834c1ba` | `vertical_ai` | feat(identity): tenant-identity-helper (Phase 2C.2A) | Identidade |
| 2026-11-07 | `d3a7841` | `vertical_ai` | feat(auth): canonical tenant identity | Identidade |
| 2026-11-07 | `21a051b` | `vertical_ai` | feat(scheduling): multi-tenant booking isolation | Identidade |
| 2026-11-07 | `05cae1f` | `vertical_ai` | feat(identity): canonical tenant wrapper (Phase 2C.2B-2) | Identidade |
| 2026-11-07 | `64efa26` | `vertical_ai` | feat(identity): propagate identity (Phase 2C.2B-3) | Identidade |
| 2026-11-07 | `07e4593` | `vertical_ai` | feat(persistence): multi-tenant persistence (Phase 2C.3) | Identidade |
| 2026-11-14 | `ab889eb` | `vertical_ai` | fix(identity): UUID canônico Fase 1 | Identidade |

---

### Fase 6: Dashboard (2026-11-14 a 2026-11-15) — 6 commits
Unificação dos cards do dashboard em `loadDashboardStats()` (Fase 3), criação de analytics profissional per-tenant em `/api/analytics/tenant` sem fallback global (Fase 4), resolução da race condition P-01 no carregamento de analytics, observabilidade e ordenação de rotas (`E.1`).

| Data | Hash | Repo | Descrição | Fase |
|---|---|---|---|---|
| 2026-11-14 | `44f61f2` | `vertical_ai` | fix(dashboard): unificar cards Fase 3 | Dashboard |
| 2026-11-14 | `c67d54a` | `vertical_ai` | Fase 4: Analytics per-tenant | Dashboard |
| 2026-11-15 | `d463f17` | `vertical_ai` | fix(analytics): race condition P-01 | Dashboard |
| 2026-11-15 | `e197b41` | `vertical_ai` | fix(P-01): carregar analytics | Dashboard |
| 2026-11-15 | `2da7251` | `vertical_ai` | fix(P-01): observabilidade loadAnalytics | Dashboard |
| 2026-11-15 | `9fc00ee` | `vertical_ai` | fix(E.1): reordenar rota analytics | Dashboard |

---

### Fase 7: Saneamento (2026-11-12 a 2026-11-16) — 10 commits
Limpeza editorial e jurídica abrangente nos dois repositórios: remoção de promessas de WhatsApp operacional, revisão de 30 páginas no site institucional, remoção do vídeo QSV obsoleto, alinhamento de planos/rate limits com Stripe (`billing.js`), correção de links mortos e redirecionamento de `termos-de-uso.html` (Hotmart) para `/termos`, atualização de `privacy.html` com dados reais do controlador e correção de canais/Instagram (`@linkmagicoai`).

| Data | Hash | Repo | Descrição | Fase |
|---|---|---|---|---|
| 2026-11-12 | `1d66321` | `vertical_ai` | saneamento: documentos legais | Saneamento |
| 2026-11-12 | `7fadc53` | `site_repo` | saneamento 30 paginas | Saneamento |
| 2026-11-15 | `991ada4` | `vertical_ai` | fix: remover video QSV | Saneamento |
| 2026-11-16 | `9ae1650` | `vertical_ai` | fix: link Termos de Uso | Saneamento |
| 2026-11-16 | `81cde86` | `vertical_ai` | fix: redirecionar termos-de-uso.html | Saneamento |
| 2026-11-16 | `9ebef5f` | `vertical_ai` | fix: rate limits API docs | Saneamento |
| 2026-11-16 | `177ff56` | `vertical_ai` | fix: claims nao comprovadas | Saneamento |
| 2026-11-16 | `c23ab85` | `vertical_ai` | Fase E: privacy.html dados reais | Saneamento |
| 2026-11-16 | `996b19e` | `vertical_ai` | Fase F: placeholder WhatsApp | Saneamento |
| 2026-11-16 | `fd4047a` | `vertical_ai` | fix: Instagram @linkmagicoai | Saneamento |

---

### Fase 8: Redesign (2026-11-21 a 2026-11-24) — 4 commits
Redesign institucional completo do `site_repo`, incluindo ajustes visuais da transição hero coral, links do vendedor/widget e modal de planos pagos.

| Data | Hash | Repo | Descrição | Fase |
|---|---|---|---|---|
| 2026-11-21 | `1103538` | `site_repo` | feat: redesign institucional completo | Redesign |
| 2026-11-24 | `5ef68bd` | `site_repo` | fix: link vendedor e widget | Redesign |
| 2026-11-24 | `2caddc4` | `site_repo` | fix: transição hero coral | Redesign |
| 2026-11-24 | `4960f24` | `site_repo` | feat: modal planos pagos | Redesign |

---

### Fase 9: SEO final (2026-11-25) — 2 commits
Ajustes pós-redesign nos sitemaps, canonicals e `lastmod` em ambos os repositórios (lotes A+B no SaaS e canonicals/lastmods no site institucional), precedendo as correções pendentes da Fase 3 (`FIX-01` a `FIX-06`).

| Data | Hash | Repo | Descrição | Fase |
|---|---|---|---|---|
| 2026-11-25 | `70c1b95` | `vertical_ai` | fix(seo): sitemap lotes A+B | SEO final |
| 2026-11-25 | `8f95d69` | `site_repo` | fix(seo): canonicals e lastmods | SEO final |
