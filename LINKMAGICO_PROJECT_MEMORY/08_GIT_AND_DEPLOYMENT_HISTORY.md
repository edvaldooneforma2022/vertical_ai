# 08 — HISTÓRICO GIT E DEPLOY

**Projeto:** LinkMágico  
**Período coberto:** 11/10/2026 — 25/11/2026  
**Atualizado em:** 28/11/2026

---

## 1. REPOSITÓRIOS

| Repositório | Caminho local | Branch | HEAD |
|---|---|---|---|
| **vertical_ai** (SaaS) | `C:\Users\edval\vertical_ai` | `main` | `70c1b95` |
| **site_repo** (Institucional) | `C:\Users\edval\Downloads\site_repo` | `main` | `4960f24` (ou `8f95d69` local não pushado) |

### URLs de produção

| Domínio | Finalidade |
|---|---|
| `https://linkmagico.app.br` | Plataforma SaaS |
| `https://site.linkmagico.app.br` | Site institucional |
| `https://demo.linkmagico.app.br` | Demonstração |

### Deploy

| Propriedade | Valor |
|---|---|
| **Plataforma** | Render |
| **Mecanismo** | Auto-deploy de `main` (push → build → deploy) |
| **SaaS** | Render Web Service (Node.js) |
| **Site** | Render Static Site |
| **Acesso ao Dashboard** | ❌ Não disponível nesta sessão |

---

## 2. COMMITS — VERTICAL_AI (36 commits)

| # | Hash | Data | Mensagem | Arquivos | Linhas |
|---|---|---|---|---|---|
| 1 | `7d57363` | 11/10 | feat(seo): sitemap.xml e robots.txt | 2 | +86 |
| 2 | `c033673` | 11/10 | feat(seo): rotas explícitas sitemap e robots | 1 | +8 |
| 3 | `a243324` | 11/10 | fix(seo): posicionar antes de requireApiKey | 1 | +9/−8 |
| 4 | `2d05f1d` | 17/10 | feat(seo): facebook-domain-verification | 2 | +2 |
| 5 | `bc32827` | 17/10 | feat(analytics): Meta Pixel | 3 | +51 |
| 6 | `b8e3a46` | 20/10 | security: npm audit fix 13 vulns | 1 | +467/−258 |
| 7 | `419bde1` | 22/10 | fix: remover LGPD consent duplicada | 1 | −10 |
| 8 | `ad50668` | 22/10 | fix: global fatal error handlers | 1 | +60 |
| 9 | `73248cb` | 22/10 | fix: PostgreSQL pool idle errors | 1 | +14 |
| 10 | `e1324ea` | 22/10 | fix: async init failures | 1 | +17/−7 |
| 11 | `4a66e36` | 27/10 | fix: Stripe billing hardening | 10 | +2.597/−171 |
| 12 | `71b98e7` | 01/11 | fix: harden admin API auth | 3 | +51/−16 |
| 13 | `834c1ba` | 06/11 | feat(identity): tenant-identity-helper (2C.2A) | 2 | +772 |
| 14 | `d3a7841` | 07/11 | feat(auth): canonical tenant identity (2C.1) | 4 | +2.621/−122 |
| 15 | `21a051b` | 07/11 | feat(scheduling): PostgreSQL booking isolation (2B) | 7 | +3.547/−73 |
| 16 | `05cae1f` | 07/11 | feat(identity): canonical wrapper (2C.2B-2) | 2 | +448 |
| 17 | `64efa26` | 07/11 | feat(identity): propagation (2C.2B-3) | 2 | +475/−24 |
| 18 | `07e4593` | 07/11 | feat(persistence): multi-tenant persistence (2C.3) | 6 | +1.585/−276 |
| 19 | `83b1232` | 07/11 | feat(whatsapp): Meta Cloud API + frontend | 5 | +8.343/−7.369 |
| 20 | `594a4d3` | 08/11 | feat(crm): WhatsApp live attendance | 3 | +599/−11 |
| 21 | `33ee764` | 08/11 | feat(whatsapp): durable async webhook | 3 | +2.100/−146 |
| 22 | `26ff6cd` | 08/11 | style: restore security-system formatting | 1 | +35/−8 |
| 23 | `23a91e7` | 08/11 | fix(test): 14 suites, 429 testes | 11 | +684/−721 |
| 24 | `82339b8` | 10/11 | fix(meta): fail-closed WhatsApp dispatch | 2 | +839/−36 |
| 25 | `3b92a29` | 11/11 | feat(core): operational shutdown WhatsApp | 17 | +442/−49 |
| 26 | `1d66321` | 12/11 | saneamento: WhatsApp, legais, sitemap | 12 | +56/−48 |
| 27 | `ab889eb` | 14/11 | fix(identity): UUID canônico dashboard/CRM | 3 | +98/−70 |
| 28 | `44f61f2` | 14/11 | fix(dashboard): loadDashboardStats unificado | 2 | +132/−83 |
| 29 | `c67d54a` | 14/11 | Fase 4: Analytics per-tenant | 2 | +187/−78 |
| 30 | `d463f17` | 15/11 | fix(analytics): race condition P-01 | 2 | +24/−4 |
| 31 | `e197b41` | 15/11 | fix(P-01): analytics Sistemas Avançados | 1 | +2 |
| 32 | `2da7251` | 15/11 | fix(P-01): observabilidade loadAnalytics | 1 | +7 |
| 33 | `9fc00ee` | 15/11 | fix(E.1): reordenar rota analytics/tenant | 1 | +149/−149 |
| 34 | `991ada4` | 15/11 | fix: remover vídeo QSV | 1 | +1/−109 |
| 35 | `9ae1650`→`fd4047a` | 16/11 | Sanitização editorial (7 commits) | ~8 | vários |
| 36 | `70c1b95` | 25/11 | fix(seo): remover raiz/curso sitemap | 1 | +4/−16 |

> **Nota:** Na linha 35, 7 commits de sanitização editorial (16/11) estão agrupados por pertencerem ao mesmo dia e módulo.

---

## 3. COMMITS — SITE_REPO (24 commits)

| # | Hash | Data | Mensagem |
|---|---|---|---|
| 1 | `dbdba86` | 03/10 | seo: lastmod sitemap |
| 2 | `f8e0ccf` | 03/10 | seo: bloquear URLs lixo robots.txt |
| 3 | `27dcf41` | 06/10 | feat: bloco bônus e-book |
| 4 | `250a52d` | 06/10 | feat: captura leads Google Sheets |
| 5 | `eccc8fc` | 06/10 | fix: CORS formulário e-book |
| 6 | `ce028ec` | 06/10 | fix: captura leads iframe |
| 7 | `982726e` | 07/10 | fix: captura leads Image GET CORS |
| 8 | `622e75e` | 07/10 | feat: /ebook com SEO |
| 9 | `8717e49` | 07/10 | feat: /ebook rota + sitemap |
| 10 | `c995cff` | 10/10 | fix: BreadcrumbList 21 páginas |
| 11 | `e63637b` | 18/10 | fix: link Facebook + breadcrumbs |
| 12 | `3cdabfa` | 19/10 | fix: controls no vídeo hero |
| 13 | `f851883` | 20/10 | feat: logo whitelabel |
| 14 | `eefb187` | 20/10 | fix: link curto vendedor |
| 15 | `fa27cb0` | 22/10 | fix: textos demonstração |
| 16 | `243d010` | 23/10 | fix: link demo Magia Instantânea |
| 17 | `82253db` | 23/10 | chore: lastmod homepage |
| 18 | `fef6c45` | 23/10 | fix: 7 links pricing quebrados |
| 19 | `7fadc53` | 12/11 | saneamento: 30 páginas |
| 20 | `1103538` | 21/11 | feat: redesign institucional |
| 21 | `5ef68bd` | 24/11 | fix: link vendedor + widget |
| 22 | `2caddc4` | 24/11 | fix: transição hero→coral |
| 23 | `4960f24` | 24/11 | feat: modal planos pagos |
| 24 | `8f95d69` | 25/11 | fix(seo): canonicals + 28 lastmods |

---

## 4. PUSH PRINCIPAL CONFIRMADO

O push mais significativo do período foi realizado em **11/11/2026**, contendo os commits #13 a #25 do vertical_ai (identidade multi-tenant, Meta Cloud API, testes, fail-closed e desligamento WhatsApp).

**Artefato de evidência:** `relatorio-final-execucao-push-github.md` (11/11/2026).

---

## 5. ESTADO ATUAL DO GIT

### vertical_ai (28/11/2026)

```
Branch: main
HEAD:   70c1b95 (fix(seo): remover raiz e curso do sitemap)
Status: M data/linkmagico.db
        M data/linkmagico.db-shm
        M data/linkmagico.db-wal
        ?? scratch_change5.py
        ?? LINKMAGICO_PROJECT_MEMORY/
```

### site_repo (28/11/2026)

```
Branch: main
HEAD:   4960f24 (feat: modal planos pagos)
        — ou 8f95d69 se commit local realizado
Status: ?? public/index.html.bak-fase5
```
