# 01_EXECUTIVE_PROJECT_HISTORY.md — História Executiva do LinkMágico

**Período coberto:** Outubro–Novembro 2026
**Atualizado em:** 2026-11-28

---

## 1. O QUE É O LINKMÁGICO

O LinkMágico é uma **plataforma SaaS de Chat-Vendedor IA** projetada para landing pages e sites comerciais. Permite que clientes (tenants) instalem um widget de chat inteligente em seus sites. O chat é alimentado por inteligência artificial que:

- Responde dúvidas de visitantes em tempo real.
- Direciona para links de checkout (Hotmart, Kiwify, Stripe, etc.) automaticamente.
- Captura leads (nome, e-mail, telefone).
- Detecta intenção de compra e adapta respostas.
- Oferece agendamento inline via calendário visual.
- Suporta personalização por cliente (whitelabel: cores, logo, nome).

## 2. ARQUITETURA GERAL

| Componente | Tecnologia |
|---|---|
| Backend | Node.js monolítico (`server.js` ~14.000 linhas) |
| Framework | Express.js |
| Banco (produção) | PostgreSQL (Render Managed) |
| Banco (fallback) | SQLite (`data/linkmagico.db`) |
| Deploy | Render (auto-deploy via GitHub webhook) |
| Frontend SaaS | HTML/CSS/JS estático servido pelo Express (`public/`) |
| Site institucional | Servidor Node.js separado (Express estático) |
| Widget | `public/widget.js` v6.0.0 — DOM inline, sem iframe |

**Arquivo principal:** `server.js` contém rotas, middleware, lógica de negócio, integração IA e configuração do Express em um único arquivo monolítico.

## 3. FUNCIONALIDADES PRINCIPAIS

### Chat-Vendedor IA
- Motor de chat inteligente com integração Groq/OpenAI.
- Decision Engine para detecção de intenção (checkout, agendamento, suporte).
- Smart Checkout Detection (V9.1) — varre links da página hospedeira.
- Smart Social Links (V15.6) — ícones contextuais para WhatsApp, Instagram, etc.

### CRM e Captura de Leads
- Formulário de captura no primeiro contato (nome, e-mail, telefone).
- Dashboard com cards de métricas (leads ativos, conversas, mensagens).
- Persistência de leadId via localStorage no widget.

### Widget Embarcável
- `public/widget.js` versão 6.0.0-commercial (106.693 bytes).
- Mecanismo DOM Inline — toda UI renderizada diretamente no DOM da página hospedeira.
- Configuração via `window.LinkMagicoWidgetConfig` ou `data-linkmagico-config`.
- Whitelabel: busca cores/logo do servidor via `/api/whitelabel-public/{chatbotId}`.

### Agendamento
- Calendário visual inline no chat.
- API pública: `GET /api/public/availability/{hash}`, `POST /api/public/book/{hash}`.
- Isolamento multi-tenant via hash derivado de apiKey.

### Analytics
- Analytics per-tenant via `/api/analytics/tenant`.
- Tracking de eventos via `navigator.sendBeacon` / `fetch`.
- Meta Pixel integrado nas páginas públicas.

### Billing (Stripe)
- Planos: Free, Starter, Pro, Business.
- Stripe Checkout com idempotência.
- Webhook hardened com lease fencing.
- `billing-enforcement.js` para controle de limites.

### WhatsApp (DESLIGADO OPERACIONALMENTE)
- Código Meta Cloud API existe (commits de Nov 2026).
- Desligado operacionalmente em 2026-11-11 (commit `3b92a29`).
- Dispatch fail-closed implementado (commit `82339b8`).
- Evolution Go/Central (infraestrutura Hetzner) completamente desativada.

### Multi-tenant
- `tenant-identity-helper.js` com identityKey canônica.
- UUID obrigatório em captura, dashboard e CRM.
- Isolamento de dados por tenant em todas as queries.

## 4. SEPARAÇÃO DOS DOMÍNIOS

| Domínio | Responsabilidade |
|---|---|
| `site.linkmagico.app.br` | Site institucional, SEO, blog, conteúdo público |
| `linkmagico.app.br` | Plataforma SaaS, login, dashboard, APIs, widget |
| `demo.linkmagico.app.br` | Demonstração do produto |

**Esta separação é uma decisão arquitetural permanente.** Não misturar funcionalidades entre domínios.

## 5. EVOLUÇÃO OUT-NOV 2026

### Outubro 2026
- **SEO inicial:** sitemap.xml, robots.txt, Meta Pixel, facebook-domain-verification.
- **Segurança:** npm audit fix (13 vulnerabilidades), error handlers globais, LGPD fix.
- **Stripe:** hardening de idempotência, billing enforcement, testes (1612 linhas).
- **PostgreSQL:** procedimentos de segurança de senha, auditoria de exposição.
- **WhatsApp:** auditoria de proposta Meta Cloud API, revisão de documentação.

### Novembro 2026 (semana 1)
- **Admin API:** hardening de autenticação.
- **Identidade multi-tenant:** 6 commits implementando helper, auth, scheduling, wrapper, propagation e persistence.
- **WhatsApp Meta Cloud API:** implementação completa (commit `83b1232`).
- **Testes:** normalização da suite (14 suítes, 429 testes).
- **CRM WhatsApp:** live attendance stream.

### Novembro 2026 (semana 2)
- **WhatsApp fail-closed:** dispatch seguro (commit `82339b8`).
- **Desligamento operacional WhatsApp:** decisão estratégica (commit `3b92a29`).
- **Saneamento editorial:** 30+ páginas corrigidas, documentos legais atualizados.
- **Dashboard:** unificação de cards, UUID canônico, Analytics per-tenant.
- **Route shadowing fix:** reordenação de rotas analytics.

### Novembro 2026 (semana 3)
- **Site institucional:** auditoria completa, especificação de redesign.
- **Redesign:** implementação Fases 4.3, 5 e 5.1 (commit `1103538`).
- **Correções visuais:** transições, navegação, hamburger menu.

### Novembro 2026 (semana 4)
- **Modal planos pagos:** orientação para signup (commit `4960f24`).
- **Auditoria SEO:** 3 fases completas (inventário, validação forense, plano de correções).
- **Auditoria widget:** classificação definitiva (C — DOM Inline).
- **Correções SEO lote A+B:** canonicals, lastmods, sitemap (commits `70c1b95`, `8f95d69`).

## 6. STATUS ATUAL (2026-11-28)

| Aspecto | Status |
|---|---|
| Plataforma SaaS | ✅ Estável em produção |
| Site institucional | ✅ Redesign concluído e publicado |
| Identidade multi-tenant | ✅ Implementada (helper, auth, propagation, persistence) |
| Stripe/Billing | ✅ Hardened com idempotência e testes |
| Widget | ✅ v6.0.0 ativo (DOM inline) — auditado |
| WhatsApp | ⏸️ Desligado operacionalmente — código existe |
| SEO | ⏳ Auditado — 6 correções aguardando autorização |
| Testes | ✅ 429 testes unitários normalizados |
| Dashboard/Analytics | ✅ Per-tenant implementado |

---

*Fonte: Histórico Git, artefatos de auditoria e transcript da sessão Antigravity IDE.*
