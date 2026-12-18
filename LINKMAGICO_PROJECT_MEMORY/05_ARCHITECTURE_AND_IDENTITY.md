# 05 — ARQUITETURA E IDENTIDADE MULTI-TENANT

**Projeto:** LinkMágico  
**Versão da análise:** Commit `70c1b95` (vertical_ai) / `8f95d69` (site_repo)  
**Atualizado em:** 28/11/2026

---

## 1. VISÃO GERAL DA ARQUITETURA

### 1.1 Monólito Node.js

O LinkMágico é uma aplicação monolítica Node.js/Express.

| Componente | Descrição |
|---|---|
| **Arquivo principal** | `server.js` (~14.000 linhas) |
| **Framework** | Express.js |
| **Banco de dados** | SQLite (local/dev) + PostgreSQL (produção no Render) |
| **Deploy** | Render Web Service (auto-deploy de `main`) |
| **Runtime** | Node.js |
| **Gerenciador de pacotes** | npm |

### 1.2 Separação de Domínios (Permanente)

```
┌──────────────────────────────────────────────────────────────┐
│  site.linkmagico.app.br                                      │
│  ─────────────────────                                       │
│  Site institucional, blog, páginas públicas, SEO             │
│  Repositório: site_repo                                      │
│  Deploy: Render Static Site                                  │
└──────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────┐
│  linkmagico.app.br                                           │
│  ────────────────                                            │
│  Plataforma SaaS: autenticação, cadastro, CRM,              │
│  Chat-Vendedor, widget, links, APIs, billing                 │
│  Repositório: vertical_ai                                    │
│  Deploy: Render Web Service                                  │
└──────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────┐
│  demo.linkmagico.app.br                                      │
│  ─────────────────────                                       │
│  Ambiente de demonstração                                    │
│  Repositório: vertical_ai (mesma base, demo.html)            │
└──────────────────────────────────────────────────────────────┘
```

> [!IMPORTANT]
> A separação entre os três domínios é **permanente e inegociável** (DEC-003). Não existe redirecionamento global entre eles. Cada domínio tem finalidade distinta.

### 1.3 Estrutura de Diretórios Relevantes

```
vertical_ai/
├── server.js                    # ~14.000 linhas — monólito principal
├── routes.js                    # Rotas extraídas (analytics, etc.)
├── database.js                  # Camada de banco de dados
├── whatsapp-channel.js          # Canal WhatsApp (desligado operacionalmente)
├── whatsapp-integration.js      # Integração Meta Cloud API
├── whatsapp-routes.js           # Rotas HTTP WhatsApp
├── stripe-routes.js             # Rotas Stripe billing
├── billing-enforcement.js       # Enforcement de assinaturas
├── billing-migrations.js        # Migrações de billing
├── security-system.js           # Sistema de segurança
├── analytics.js                 # Analytics
├── api-key-manager.js           # Gestão de API keys
├── self-service-signup.js       # Auto-cadastro
├── affiliate-program.js         # Programa de afiliados
├── llm-optimizer.js             # Otimizador LLM
├── jest.config.js               # Configuração de testes
├── lib/
│   ├── tenant-identity-helper.js  # Helper de identidade canônica
│   ├── whatsapp-gate.js           # Gate de controle WhatsApp
│   ├── crm/
│   │   └── followup-manager.js    # Gerenciador de follow-up
│   ├── leads/
│   │   └── lead-capture.js        # Sistema de captura de leads
│   ├── booking-rate-limiter.js    # Rate limiter de agendamentos
│   └── conversation-state.js     # Estado de conversas
├── analytics/
│   ├── conversation-tracker.js
│   └── db-adapter.js
├── workers/
│   └── followUpWorker.js
├── public/
│   ├── widget.js                # Widget v6.0.0 (produção) — DOM Inline
│   ├── widget-v2.js             # Widget v2.0 (legado)
│   ├── widget-inline-generator.js # Gerador legado
│   ├── index.html               # Validação de API key (SaaS root)
│   ├── index_app.html           # Dashboard principal
│   ├── crm.html                 # Interface CRM
│   ├── sitemap.xml              # Sitemap SaaS
│   ├── robots.txt               # Robots SaaS
│   └── ...                      # ~30 páginas HTML
├── tests/
│   ├── unit/                    # 14 suites unitárias
│   └── integration/             # Testes de integração
└── data/
    └── linkmagico.db            # SQLite local
```

---

## 2. CADEIA DE MIDDLEWARES E ROTEAMENTO

### 2.1 Ordem de Execução no `server.js`

A ordem dos middlewares é **crítica** para entender o comportamento de produção:

```
L3955:  session          — Sessões
L3958:  helmet           — Headers de segurança
L3978:  cors             — CORS
L3990:  express.json     — Parsing JSON
L4002:  morgan           — Logging

L4205:  GET /sitemap.xml — ANTES do requireApiKey ✅
L4208:  GET /robots.txt  — ANTES do requireApiKey ✅

L4212:  requireApiKey    — ⚡ MIDDLEWARE GLOBAL DE AUTENTICAÇÃO

L4334+: Rotas autenticadas (dashboard, CRM, APIs, etc.)
L5343:  express.static /public (prefixo)
L5349:  express.static public (raiz)
L13726: catch-all 404 handler
```

### 2.2 Middleware `requireApiKey` (Linhas 4041–4190)

Este é o componente mais importante para entender o comportamento de produção:

1. **`publicPaths`** (linhas ~4055–4084): Array de rotas que **não** precisam de autenticação.
2. Se a rota **NÃO** está em `publicPaths`, o middleware verifica cookies/sessão.
3. Sem autenticação → redirect para `/` → serve `api_key_validation.html`.
4. **Consequência SEO:** Rotas não listadas em `publicPaths` retornam HTTP 302, não HTTP 404. O catch-all 404 (L13726) **nunca é alcançado** para visitantes não autenticados.

> [!WARNING]
> Adicionar uma rota ao `publicPaths` **expõe** essa rota publicamente. Cada adição deve ser analisada por impacto de segurança.

---

## 3. SISTEMA DE IDENTIDADE MULTI-TENANT

### 3.1 Conceitos Fundamentais

| Conceito | Definição | Exemplo |
|---|---|---|
| **tenantId** | UUID estável do tenant, coluna `tenants.id` | `a1b2c3d4-...` |
| **identityKey** | Chave canônica composta | `t:<UUID>:<tipo>:<localId>` |
| **apiKey** | Chave de API do tenant (pode ser rotacionada) | `lm_...` |
| **conversationId** | ID de conversa (gerado por `_makeConversationId`) | `conv_...` |

### 3.2 `tenant-identity-helper.js`

Implementado na Fase 2C.2A (commit `834c1ba`):

- **Localização:** `lib/tenant-identity-helper.js` (223 linhas)
- **Função:** Resolver, validar e compor `identityKey` canônica.
- **Regra:** `tenantId` = UUID estável da tabela `tenants`. API key ≠ identidade.
- **Testes:** 549 linhas (`tests/unit/phase-2c2a-identity-helper.test.js`).

### 3.3 Fases de Implementação Multi-Tenant

| Fase | Commit | Escopo | Testes |
|---|---|---|---|
| 2C.2A | `834c1ba` | Helper de identidade canônica | 549 linhas |
| 2C.1 | `d3a7841` | Auth canônica, proteção de chat endpoints | 1.697 linhas |
| 2B | `21a051b` | Isolamento PostgreSQL booking | 732+826 linhas |
| 2C.2B-2 | `05cae1f` | Wrapper de identidade canônica | 350 linhas |
| 2C.2B-3 | `64efa26` | Propagação de identidade em fluxos | 438 linhas |
| 2C.3 | `07e4593` | Persistência e isolamento de leads | 494 linhas |

---

## 4. WIDGET E CHAT-VENDEDOR

### 4.1 Widget de Produção (`public/widget.js`)

| Propriedade | Valor |
|---|---|
| **Versão** | 6.0.0 |
| **Tamanho** | 106.693 bytes (2.572 linhas) |
| **Mecanismo** | DOM Inline (Classificação C) |
| **iframe?** | ❌ NÃO |
| **window.open?** | ❌ NÃO |
| **postMessage?** | ❌ NÃO |
| **API endpoint** | `POST /api/process-chat-inteligente` |
| **Autenticação** | `widget-token.js` + API key |
| **Abertura/Fechamento** | Classe CSS `lm-chat-open` |

### 4.2 Arquitetura Canal ≠ Inteligência

```
Widget (DOM Inline)  ──→  /api/process-chat-inteligente  ←── Chat-Vendedor IA
Link Curto (/l/:code) ──→  /api/process-chat-inteligente
WhatsApp (desligado)  ──→  _callUnifiedBrain (loopback HTTP)
```

O Chat-Vendedor IA é o **motor central**. Os canais (Widget, Link Curto, WhatsApp) são **consumidores HTTP** independentes.

---

## 5. BANCO DE DADOS

### 5.1 Dual Database

| Ambiente | Engine | Uso |
|---|---|---|
| Local/Dev | SQLite (`data/linkmagico.db`) | Desenvolvimento e testes |
| Produção (Render) | PostgreSQL | Produção |

### 5.2 Tabelas Principais

- `tenants` — Cadastro de tenants (UUID como PK)
- `api_keys` — Chaves de API por tenant
- `tenant_leads` — Leads capturados (coluna `channel` DEFAULT 'widget')
- `tenant_appointments` — Agendamentos
- `tenant_availability` — Disponibilidade
- `tenant_blocked_dates` — Datas bloqueadas
- `wa_schedule_pending` — Agendamentos via WhatsApp (sem coluna `tenant_id` — isolamento via `api_key`)
- `whatsapp_messages` — Mensagens WhatsApp
- `whatsapp_settings` — Configurações WhatsApp por tenant

---

## 6. DEPLOY E INFRAESTRUTURA

| Propriedade | Valor |
|---|---|
| **Hosting** | Render |
| **SaaS** | Web Service (Node.js) |
| **Site** | Static Site |
| **Auto-deploy** | Sim (push em `main` → deploy automático) |
| **Banco produção** | PostgreSQL (Render managed) |
| **DNS** | Configurado no Render |
| **SSL** | Render managed (HTTPS automático) |
| **Variáveis de ambiente** | Configuradas no Render Dashboard |
