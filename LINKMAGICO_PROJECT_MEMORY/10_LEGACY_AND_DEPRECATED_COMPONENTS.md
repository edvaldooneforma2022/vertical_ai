# 10 — COMPONENTES LEGADOS E DEPRECIADOS

**Projeto:** LinkMágico  
**Data de referência:** 28/11/2026

---

## CONVENÇÕES

- **LEG-NNN:** Componente legado identificado.
- **Status:** `Presente — Inativo` | `Presente — Risco` | `Removido` | `Redirecionado`.

---

## COMPONENTES LEGADOS

### LEG-001 — Evolution Go / Evolution API

| Campo | Valor |
|---|---|
| **Descrição** | Integração WhatsApp via Evolution API (proxy não-oficial) com servidor Hetzner. |
| **Localização** | Referências dispersas em `whatsapp-channel.js`, `whatsapp-integration.js` |
| **Status** | Presente — Inativo. Canal WhatsApp inteiro desligado operacionalmente (DEC-007, DEC-008). |
| **Decisão** | NÃO reativar. Substituído pela Meta Cloud API oficial (DEC-005). |
| **Risco** | Nenhum enquanto desligado. |

### LEG-002 — Hotmart (Gateway de Pagamento)

| Campo | Valor |
|---|---|
| **Descrição** | Gateway de pagamento Hotmart com planos anuais. |
| **Localização** | Referências em código; `termos-de-uso.html` (documento legado). |
| **Status** | Presente — Inativo. Substituído por Stripe (DEC-009, DEC-010). |
| **Redirecionamento** | `termos-de-uso.html` → `/termos` (commit `81cde86`). |
| **Risco** | Nenhum. Código inativo e documento redirecionado. |

### LEG-003 — `widget.js` (raiz) — Versão 1.0.0 com iframe

| Campo | Valor |
|---|---|
| **Descrição** | Versão original do widget que usa `document.createElement("iframe")`. |
| **Localização** | `widget.js` na raiz do repositório (NÃO em `public/`). |
| **Tamanho** | 4.217 bytes (113 linhas) |
| **Status** | Presente — Risco. Pode ser servido via Express static se requisitado. |
| **Substituído por** | `public/widget.js` v6.0.0 (DOM Inline, DEC-014). |
| **SHA-256** | `BBE01247…29A4D5` |
| **Recomendação** | Avaliar remoção ou proteção de acesso (PEND-008). |

### LEG-004 — `public/widget-v2.js` — Versão 2.0

| Campo | Valor |
|---|---|
| **Descrição** | Widget v2.0 "Design Moderno Inline". DOM inline, sem iframe. |
| **Localização** | `public/widget-v2.js` (40.923 bytes) |
| **Status** | Presente — Inativo. Substituído por `public/widget.js` v6.0.0. |
| **apiBase** | Hardcoded `https://linkmagico.app.br` (linha 28). |
| **Risco** | Baixo. Acessível via static mas não referenciado. |

### LEG-005 — `public/widget-inline-generator.js`

| Campo | Valor |
|---|---|
| **Descrição** | Gerador server-side de script inline do widget v2.0. |
| **Localização** | `public/widget-inline-generator.js` (38.640 bytes) |
| **Status** | Presente — Inativo. Utilitário sem uso ativo. |
| **Risco** | Baixo. |

### LEG-006 — `termos-de-uso.html`

| Campo | Valor |
|---|---|
| **Descrição** | Termos de uso originais (referências Hotmart, planos anuais). |
| **Localização** | `public/termos-de-uso.html` |
| **Status** | Redirecionado. Rota redireciona para `/termos` (commit `81cde86`). |
| **Risco** | Nenhum. Redirect 301 implementado. |

### LEG-007 — Vídeo QSV "Ative seu vendedor automático em 3 passos"

| Campo | Valor |
|---|---|
| **Descrição** | Bloco de vídeo tutorial no dashboard com 110 linhas de HTML. |
| **Localização** | Removido de `public/index_app.html`. |
| **Status** | Removido (commit `991ada4`, 15/11/2026). |
| **Artefato** | `auditoria-remocao-video-qsv-15nov2026.md` |

### LEG-008 — Crawl4AI

| Campo | Valor |
|---|---|
| **Descrição** | Referências a ferramenta de crawling Crawl4AI. |
| **Status** | Referências residuais. Não utilizado ativamente. |
| **Risco** | Nenhum. |

### LEG-009 — Redis / Valkey

| Campo | Valor |
|---|---|
| **Descrição** | Referências a Redis/Valkey para caching ou filas. |
| **Localização** | Investigado na AUD-023 (`auditoria-redis-valkey.md`). |
| **Status** | Não implementado em produção. Referências existem no código. |
| **Risco** | Nenhum. Código condicional, sem dependência ativa. |

### LEG-010 — `server_backup.js`

| Campo | Valor |
|---|---|
| **Descrição** | Backup do server.js de versão anterior. |
| **Status** | Presente — Inativo. Arquivo de referência histórica. |
| **Risco** | Nenhum. Não é executado. |

### LEG-011 — `run-phase2b-tests.ps1`

| Campo | Valor |
|---|---|
| **Descrição** | Script PowerShell para testes de integração Phase 2B com PostgreSQL. |
| **Tamanho** | 913 linhas |
| **Status** | Presente — Funcional. Usado durante desenvolvimento da Fase 2B. |
| **Risco** | Nenhum. Script de desenvolvimento, não executado em produção. |

---

## RESUMO

| Métrica | Valor |
|---|---|
| Componentes legados identificados | 11 |
| Removidos | 1 (QSV vídeo) |
| Redirecionados | 1 (termos-de-uso.html) |
| Presentes e inativos | 7 |
| Presentes com risco | 1 (widget.js raiz) |
| Funcionais (dev) | 1 (run-phase2b-tests.ps1) |
