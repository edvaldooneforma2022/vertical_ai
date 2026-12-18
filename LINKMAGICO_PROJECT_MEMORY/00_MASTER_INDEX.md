# 00_MASTER_INDEX.md — Índice Mestre da Memória Técnica do LinkMágico

**Projeto:** LinkMágico
**Versão:** 1.0
**Gerado em:** 2026-11-28
**Fonte:** Google Antigravity IDE 2.35.2, sessão `63bdd6b6-5c74-4090-b263-826967511694`
**Destino:** Google Antigravity CLI 1.5.18

---

## 1. PROPÓSITO

Esta documentação consolida todo o conhecimento técnico e histórico produzido durante o desenvolvimento, auditorias e evolução do LinkMágico no período de outubro a novembro de 2026.

O objetivo é permitir que o Google Antigravity CLI assimile estes documentos como contexto de referência, evitando retrabalho e preservando decisões arquiteturais, achados de auditoria e o estado atual do projeto.

## 2. INSTRUÇÕES DE NAVEGAÇÃO

1. **Primeira leitura obrigatória:** `12_SESSION_BOOTSTRAP.md` — resumo compacto para iniciar qualquer sessão.
2. **Antes de qualquer alteração:** `06_DECISIONS_AND_NON_NEGOTIABLES.md` — decisões permanentes.
3. **Para contexto geral:** `01_EXECUTIVE_PROJECT_HISTORY.md`.
4. **Para tarefas específicas:** consulte o documento correspondente no índice abaixo.

## 3. ÍNDICE DOS DOCUMENTOS

| # | Arquivo | Descrição |
|---|---|---|
| 00 | `00_MASTER_INDEX.md` | Este índice — navegação, glossário e mapa |
| 01 | `01_EXECUTIVE_PROJECT_HISTORY.md` | História executiva e evolução do projeto |
| 02 | `02_CHRONOLOGICAL_TIMELINE.md` | Linha do tempo cronológica de 60 commits |
| 03 | `03_AUDIT_REGISTRY.md` | Registro de todas as auditorias realizadas |
| 04 | `04_IMPLEMENTATION_LEDGER.md` | Implementações, correções e commits |
| 05 | `05_ARCHITECTURE_AND_IDENTITY.md` | Arquitetura técnica e identidade multi-tenant |
| 06 | `06_DECISIONS_AND_NON_NEGOTIABLES.md` | Decisões permanentes e restrições |
| 07 | `07_OPEN_ISSUES_AND_RISKS.md` | Pendências abertas e riscos |
| 08 | `08_GIT_AND_DEPLOYMENT_HISTORY.md` | Histórico Git completo e deploy |
| 09 | `09_TESTS_AND_VALIDATION_EVIDENCE.md` | Testes e evidências de validação |
| 10 | `10_LEGACY_AND_DEPRECATED_COMPONENTS.md` | Componentes legados e desativados |
| 11 | `11_PROMPT_AND_AUDIT_ARCHIVE.md` | Inventário dos 269 artefatos gerados |
| 12 | `12_SESSION_BOOTSTRAP.md` | Memória compacta para novas sessões CLI |

## 4. GLOSSÁRIO

| Termo | Definição |
|---|---|
| `tenantId` | UUID da tabela `tenants.id` — identificador canônico do cliente multi-tenant |
| `identityKey` | Chave de identidade no formato `t:<tenantUUID>:<tipo>:<localId>` |
| `apiKey` | Credencial de acesso à API — **não** é identidade do tenant |
| `requireApiKey` | Middleware global de autenticação em `server.js` (~linha 4212) |
| `publicPaths` | Array de rotas que não exigem autenticação (~linhas 4055-4084 de server.js) |
| `SaaS` | Plataforma principal em `linkmagico.app.br` |
| `Site institucional` | Site público em `site.linkmagico.app.br` |
| `Widget` | Script embarcável (`public/widget.js` v6.0.0) que renderiza Chat-Vendedor IA em sites externos |
| `Chat-Vendedor IA` | Assistente de IA que responde visitantes, direciona para checkout e captura leads |
| `DOM Inline` | Mecanismo do widget — injeta HTML/CSS diretamente no DOM do host (sem iframe) |
| `Render` | Plataforma de hospedagem (PaaS) usada para deploy |
| `vertical_ai` | Repositório principal do SaaS |
| `site_repo` | Repositório do site institucional |
| `Saneamento` | Processo de limpeza editorial e correção de documentos legais/marketing |
| `Evolution Go` | Infraestrutura WhatsApp legada (Hetzner) — DESATIVADA |
| `Meta Cloud API` | API oficial do WhatsApp Business — código existe mas está DESLIGADO operacionalmente |

## 5. MAPA DE REPOSITÓRIOS E AMBIENTES

| Componente | Repositório GitHub | Deploy (Render) | URL Pública |
|---|---|---|---|
| **SaaS** | `edvaldooneforma2022/vertical_ai` | `vertical-ai-dktu` | `https://linkmagico.app.br` |
| **Site institucional** | `linkmagicobot-ia/site` | `linkmagico-site` | `https://site.linkmagico.app.br` |
| **Demo** | — | — | `https://demo.linkmagico.app.br` |

**Caminhos locais de desenvolvimento:**
- SaaS: `C:\Users\edval\vertical_ai`
- Site: `C:\Users\edval\Downloads\site_repo`

## 6. CONVENÇÕES

- Datas no formato ISO 8601 (YYYY-MM-DD).
- Caminhos de arquivos relativos à raiz do repositório respectivo.
- IDs de auditoria: `AUD-NNN`
- IDs de decisão: `DEC-NNN`
- IDs de pendência: `PEND-NNN`
- IDs de implementação: `IMP-NNN`
- Classificações de status padronizadas: CONCLUÍDO E VALIDADO, IMPLEMENTADO NÃO VALIDADO, AUDITADO SEM CORREÇÃO, PENDENTE, PARCIAL, SUPERADO, LEGADO, NÃO CONFIRMADO.

---

*Documento gerado automaticamente. Fonte: Google Antigravity IDE 2.35.2.*
