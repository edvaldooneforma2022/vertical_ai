# 06 — DECISÕES TÉCNICAS E NÃO-NEGOCIÁVEIS

**Projeto:** LinkMágico  
**Período coberto:** Outubro–Novembro 2026  
**Atualizado em:** 28/11/2026

---

## CONVENÇÕES

- **DEC-NNN:** Decisão identificada e registrada.
- **Fonte:** Artefato, commit ou sessão de auditoria que originou a decisão.
- **Status:** `Vigente` | `Vigente — Implementada` | `Vigente — Parcial`.

---

## DECISÕES FUNDAMENTAIS

### DEC-001 — tenantId é UUID estável

| Campo | Valor |
|---|---|
| **Regra** | `tenantId` = UUID da coluna `tenants.id`. É o identificador estável e único do tenant. |
| **Fonte** | Fases 2C.1–2C.3 (commits `834c1ba` a `07e4593`) |
| **Implicação** | Toda query multi-tenant DEVE filtrar por `tenantId` ou derivado canônico. |
| **Status** | Vigente — Implementada |

### DEC-002 — API Key ≠ Identidade

| Campo | Valor |
|---|---|
| **Regra** | A API key pode ser rotacionada. Não usar API key como identificador de tenant em queries de dados históricos. |
| **Fonte** | AUD-029 (`proposta-isolamento-multi-tenant.md`) |
| **Implicação** | Tabelas que usam `api_key` como único identificador de tenant (ex: `wa_schedule_pending`) têm risco de perda de vínculo após rotação. |
| **Status** | Vigente — Implementada parcialmente (WhatsApp desligado mitiga risco) |

### DEC-003 — Separação permanente dos três domínios

| Campo | Valor |
|---|---|
| **Regra** | `site.linkmagico.app.br` (institucional), `linkmagico.app.br` (SaaS), `demo.linkmagico.app.br` (demo) são domínios separados, com finalidades distintas e permanentes. |
| **Proibição** | Não criar redirecionamentos globais entre domínios. Não transformar o institucional em SaaS nem vice-versa. |
| **Fonte** | Decisão do proprietário, reforçada em todas as auditorias. |
| **Status** | Vigente |

### DEC-004 — identityKey = formato canônico

| Campo | Valor |
|---|---|
| **Regra** | `identityKey` segue o formato `t:<UUID>:<tipo>:<localId>`. |
| **Fonte** | Fase 2C.2A — `tenant-identity-helper.js` |
| **Status** | Vigente — Implementada |

### DEC-005 — WhatsApp: apenas Meta Cloud API oficial

| Campo | Valor |
|---|---|
| **Regra** | O LinkMágico utiliza APENAS a Meta Cloud API oficial para WhatsApp. |
| **Proibição** | NÃO usar Evolution API, Evolution Go, Hetzner, proxies não-oficiais ou qualquer intermediário. |
| **Fonte** | AUD-026 (`auditoria-proposta-whatsapp-cloud-api.md`) |
| **Status** | Vigente — Implementada |

### DEC-006 — Cada cliente é dono da própria conta Meta

| Campo | Valor |
|---|---|
| **Regra** | Cada cliente do LinkMágico configura e gerencia sua própria conta Meta Business / WhatsApp Business. O LinkMágico não centraliza contas. |
| **Fonte** | AUD-026 |
| **Status** | Vigente |

### DEC-007 — WhatsApp DESLIGADO operacionalmente

| Campo | Valor |
|---|---|
| **Regra** | O canal WhatsApp está operacionalmente desligado desde 11/11/2026. O código permanece no repositório (preservado para auditoria e conformidade), mas o canal é bloqueado em runtime pelo `whatsapp-gate.js`. |
| **Proibição** | NÃO reativar sem auditoria de segurança completa e autorização explícita. |
| **Fonte** | AUD-060, commit `3b92a29` |
| **Status** | Vigente — Implementada |

### DEC-008 — NÃO reativar Evolution Go / Hetzner

| Campo | Valor |
|---|---|
| **Regra** | Código da Evolution Go e referências ao Hetzner NÃO devem ser reativados. |
| **Fonte** | AUD-058 (`auditoria-forense-reposicionamento-linkmagico.md`) |
| **Status** | Vigente |

### DEC-009 — Stripe é o gateway ativo de pagamentos

| Campo | Valor |
|---|---|
| **Regra** | Stripe é o único gateway de pagamento ativo. |
| **Fonte** | AUD-013/015/017, commit `4a66e36` |
| **Status** | Vigente — Implementada |

### DEC-010 — Hotmart é legado / desabilitado

| Campo | Valor |
|---|---|
| **Regra** | Hotmart é legado. Código pode existir no repositório, mas não é funcional. `termos-de-uso.html` (Hotmart/anual) redireciona para `/termos` (Stripe/mensal). |
| **Fonte** | Commit `81cde86` |
| **Status** | Vigente |

### DEC-011 — Auditoria antes de implementação

| Campo | Valor |
|---|---|
| **Regra** | Toda implementação significativa DEVE ser precedida por auditoria READ-ONLY documentada, com autorização explícita do proprietário. |
| **Fonte** | Padrão estabelecido desde AUD-001 |
| **Status** | Vigente |

### DEC-012 — Autorização explícita para qualquer alteração

| Campo | Valor |
|---|---|
| **Regra** | Nenhuma alteração de código, configuração, banco de dados ou infraestrutura pode ser executada sem autorização explícita e por escrito do proprietário. |
| **Fonte** | Todos os prompts de auditoria |
| **Status** | Vigente |

### DEC-013 — Canal ≠ Inteligência

| Campo | Valor |
|---|---|
| **Regra** | O Chat-Vendedor IA é o motor central. Os canais (Widget, Link Curto, WhatsApp) são consumidores HTTP independentes que invocam `/api/process-chat-inteligente`. |
| **Fonte** | AUD-060 |
| **Implicação** | Desligar um canal não afeta os outros. |
| **Status** | Vigente |

### DEC-014 — Widget DOM Inline (sem iframe, sem popup)

| Campo | Valor |
|---|---|
| **Regra** | O widget de produção (`public/widget.js` v6.0.0) utiliza DOM Inline. Não abre janelas, não cria iframes. |
| **Fonte** | AUD-081 (`auditoria-widget-flutuante.md`) |
| **Status** | Vigente — Verificada com SHA-256 |

### DEC-015 — `publicPaths` = exposição pública

| Campo | Valor |
|---|---|
| **Regra** | Adicionar uma rota ao array `publicPaths` (server.js ~L4055) a torna acessível sem autenticação. Cada adição deve ser avaliada por impacto de segurança. |
| **Fonte** | AUD-078/079/080 (SEO Fases 1–3) |
| **Status** | Vigente |

### DEC-016 — requireApiKey é intencional

| Campo | Valor |
|---|---|
| **Regra** | O middleware `requireApiKey` (server.js L4212) que intercepta rotas não-públicas e redireciona para `/` é **comportamento intencional por design**, não um bug. |
| **Fonte** | AUD-080 (SEO Fase 3) |
| **Implicação** | Problemas de SEO são resolvidos ajustando o sitemap, não alterando o middleware. |
| **Status** | Vigente |

### DEC-017 — Não deletar tabelas WhatsApp

| Campo | Valor |
|---|---|
| **Regra** | Tabelas `whatsapp_messages`, `whatsapp_settings`, `wa_schedule_pending` são preservadas integralmente mesmo com WhatsApp desligado. São necessárias para conformidade jurídica e auditoria. |
| **Fonte** | AUD-060 |
| **Status** | Vigente |

### DEC-018 — Planos: Free / Starter / Pro / Business

| Campo | Valor |
|---|---|
| **Regra** | Os planos oficiais são Free, Starter, Pro e Business. Não existe plano "Scale". |
| **Fonte** | Commit `9ebef5f` (correção API docs) |
| **Status** | Vigente |

### DEC-019 — Contato do controlador é email pessoal

| Campo | Valor |
|---|---|
| **Regra** | O email de contato do controlador (privacy/LGPD) é `linkmagicoia@gmail.com`, não `dpo@linkmagico.com`. |
| **Fonte** | Commit `c23ab85` |
| **Status** | Vigente — Implementada |

### DEC-020 — Preservação de dados de leads

| Campo | Valor |
|---|---|
| **Regra** | Dados históricos de leads, conversas e agendamentos nunca devem ser deletados sem autorização explícita. A tabela `tenant_leads` é fonte de verdade para o CRM. |
| **Fonte** | AUD-065, AUD-066 |
| **Status** | Vigente |

---

## RESUMO

| Métrica | Valor |
|---|---|
| Total de decisões registradas | 20 |
| Decisões implementadas | 14 |
| Decisões de restrição/proibição | 8 |
| Decisões arquiteturais | 6 |
| Decisões de processo | 2 |
